/**
 * HTML 文章 → 公众号正文的结构化解析。
 *
 * 与 wechat-markdown.ts 的分工：
 * - Markdown 导入处理「写作源文件」，语法简单，靠正则改写图片；
 * - HTML 导入处理「已排版成品」，必须走解析器，且需要按白名单重建标签。
 *
 * 安全边界：输入是用户本地文件，仍视为不可信。
 * - 只输出白名单标签，属性一律丢弃（避免 style 污染公众号编辑器、避免 on* 注入）；
 * - script/style/iframe/svg 之外的动态内容全部剥离；
 * - 链接只保留 http(s)，其余降级为纯文本。
 *
 * 图片与 SVG 处理：
 * - 内联 SVG 不能进正文（公众号会剥离），提取出来交给调用方渲染成 PNG；
 * - 正文里留下 nm-img:N 占位，与 Markdown 导入共用同一套替换链路。
 */
import { basename } from 'node:path'
import { parseDocument } from 'htmlparser2'
import { IMAGE_PLACEHOLDER_PREFIX } from './wechat-markdown'

/**
 * 最小化的 DOM 节点视图。
 *
 * 不从 domhandler 直接 import 类型：它只是 htmlparser2 的传递依赖，
 * 显式依赖会让打包与版本升级多一层耦合。这里按实际用到的字段声明结构类型，
 * htmlparser2 返回的节点在结构上完全兼容。
 */
interface DomNode {
  type: string
  name?: string
  data?: string
  attribs?: Record<string, string>
  children?: DomNode[]
}

type Element = DomNode & { type: 'tag'; name: string }

/** 单篇 HTML 大小上限；超出视为误选文件。 */
const MAX_HTML_BYTES = 5 * 1024 * 1024

/** 允许出现在公众号正文里的标签。其余标签只保留其文本内容。 */
const ALLOWED_TAGS = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'strong', 'em', 'b', 'i', 'blockquote', 'ol', 'ul', 'li', 'br', 'a', 'hr'])

/** 需要整棵子树丢弃的标签（内容也不保留）。 */
const DROP_WITH_SUBTREE = new Set(['script', 'style', 'nav', 'noscript', 'iframe', 'object', 'embed', 'form', 'input', 'button', 'select', 'textarea'])

/**
 * 文档头部容器：其中是封面/标题/目录等版式信息，公众号由平台自己渲染，
 * 重复带进来会出现「kicker + 大标题 + 副标题 + 目录」这样的排版残留。
 */
const DROP_DOC_HEADER = new Set(['doc-header', 'toc'])

/** 结构性容器：本身不输出标签，但需要继续遍历子节点。 */
const TRANSPARENT_CONTAINERS = new Set(['div', 'section', 'header', 'footer', 'main', 'article', 'aside', 'figure', 'figcaption', 'span', 'small', 'sup', 'sub', 'code', 'pre', 'table', 'thead', 'tbody', 'tr', 'td', 'th', 'g'])

export interface ParsedHtmlImage {
  index: number
  alt: string
  /** 图片来源类型；HTML 导入目前只产出 svg。 */
  kind: 'svg'
  /** 内联 SVG 源码（已通过安全校验）。 */
  svg: string
}

export interface ParsedHtmlArticle {
  title: string
  /** 图片引用已改写为 nm-img:N 的 HTML 正文（只含白名单标签）。 */
  body: string
  images: ParsedHtmlImage[]
  problems: string[]
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function textOf(node: DomNode): string {
  if (node.type === 'text') return node.data ?? ''
  if (Array.isArray(node.children)) return node.children.map(textOf).join('')
  return ''
}

function attrOf(element: Element, name: string): string | undefined {
  const value = element.attribs?.[name]
  return typeof value === 'string' ? value : undefined
}

/** 序列化任意节点为原始 HTML 源码，用于提取内联 SVG。 */
function serializeRaw(node: DomNode): string {
  if (node.type === 'text') return escapeHtml(node.data ?? '')
  if (node.type === 'comment') return ''
  const element = node as Element
  const name = element.name?.toLowerCase() ?? ''
  const attrs = Object.entries(element.attribs ?? {})
    .map(([key, value]) => ` ${key}="${escapeHtml(value)}"`)
    .join('')
  const children = (element.children ?? []).map(serializeRaw).join('')
  const selfClosing = ['line', 'rect', 'circle', 'path', 'polygon', 'polyline', 'br', 'hr', 'image', 'use'].includes(name)
  if (selfClosing && !children) return `<${name}${attrs}/>`
  return `<${name}${attrs}>${children}</${name}>`
}

/**
 * 内联 SVG 的安全校验。
 *
 * 与 director-design-renderer 的 validateDirectorSvg 口径一致，但这里先做一次，
 * 让「文件里有危险 SVG」在导入阶段就暴露，而不是渲染时才发现。
 */
export function assertSafeInlineSvg(svg: string): void {
  if (!/^\s*<svg\b/i.test(svg) || !/<\/svg>\s*$/i.test(svg)) throw new Error('内联 SVG 结构不完整')
  if (!/\bviewBox\s*=\s*["'][^"']+["']/i.test(svg)) throw new Error('内联 SVG 缺少 viewBox，无法确定尺寸')
  const withoutComments = svg.replace(/<!--[\s\S]*?-->/g, '')
  if (/<\s*(?:script|foreignObject|image|iframe|object|embed)\b|<!\[CDATA\[|\son[a-z]+\s*=|(?:href|xlink:href)\s*=\s*["']?(?:https?:|javascript:|data:)/i.test(withoutComments)) {
    throw new Error('内联 SVG 包含不支持的动态内容或外部资源')
  }
}

export interface ParseHtmlOptions {
  /** 标题兜底（通常是文件名）。 */
  title: string
  /**
   * 额外注入的正文章节。
   *
   * 用途：有些成品 HTML 把内容放在 <script> 的数据数组里（本站文章即如此），
   * DOM 中不存在。调用方提取后以 HTML 片段形式传入，插到正文末尾。
   */
  extraSections?: Array<{ heading: string; html: string }>
  /** 散点数据；提供时会把点补进内联 SVG（原文靠脚本画点）。 */
  svgDots?: readonly ExtractedScriptItem[]
}

/** 把 DOM 节点按白名单转成公众号正文 HTML。 */
interface RenderContext {
  images: ParsedHtmlImage[]
  problems: string[]
  svgDots?: readonly ExtractedScriptItem[]
}

function renderNodes(nodes: readonly DomNode[], context: RenderContext): string {
  const parts: string[] = []
  for (const node of nodes) {
    if (node.type === 'text') {
      const text = (node.data ?? '').replace(/\s+/g, ' ')
      if (text.trim()) parts.push(escapeHtml(text))
      continue
    }
    if (node.type !== 'tag' && node.type !== 'script' && node.type !== 'style') continue
    const element = node as Element
    const name = element.name?.toLowerCase() ?? ''

    if (DROP_WITH_SUBTREE.has(name)) continue

    // 版式容器（文档头、目录）整块丢弃：公众号有自己的一套。
    const classList = (attrOf(element, 'class') ?? '').split(/\s+/).filter(Boolean)
    if (classList.some((token) => DROP_DOC_HEADER.has(token))) continue

    if (name === 'svg') {
      // 原文的点由脚本绘制，静态 SVG 里是空的；先补点再校验。
      const svg = context.svgDots?.length ? injectSvgDots(serializeRaw(element), context.svgDots) : serializeRaw(element)
      try {
        assertSafeInlineSvg(svg)
        const index = context.images.length + 1
        context.images.push({ index, alt: attrOf(element, 'aria-label') ?? '', kind: 'svg', svg })
        // 图片单独成段，避免和相邻文字挤在一行。
        parts.push(`<p>![](${IMAGE_PLACEHOLDER_PREFIX}:${index})</p>`)
      } catch (error) {
        context.problems.push(`内联 SVG 已跳过：${error instanceof Error ? error.message : String(error)}`)
      }
      continue
    }

    if (name === 'img') {
      const src = attrOf(element, 'src') ?? ''
      context.problems.push(`正文图片需手动处理（当前仅支持内联 SVG 与本地文件）：${src || '无 src'}`)
      continue
    }

    if (name === 'h1') {
      // 文章主标题已单独提取，正文里的 h1 降级为 h2，避免与公众号标题重复。
      parts.push(`<h2>${renderNodes(element.children ?? [], context)}</h2>`)
      continue
    }

    if (name === 'a') {
      const href = attrOf(element, 'href') ?? ''
      const inner = renderNodes(element.children ?? [], context)
      // 公众号会清洗非常规协议；只放行 http(s)，其余退化为纯文本。
      parts.push(/^https?:\/\//i.test(href) ? `<a href="${escapeHtml(href)}">${inner}</a>` : inner)
      continue
    }

    if (TRANSPARENT_CONTAINERS.has(name)) {
      parts.push(renderNodes(element.children ?? [], context))
      continue
    }

    if (!ALLOWED_TAGS.has(name)) {
      parts.push(renderNodes(element.children ?? [], context))
      continue
    }

    const inner = renderNodes(element.children ?? [], context)
    if (!inner.trim()) continue
    // 空段落会渲染出多余间距问题；统一在输出阶段处理。
    parts.push(`<${name}>${inner}</${name}>`)
  }
  return parts.join('')
}

/** 压缩空白与空标签，让正文更接近手工排版结果。 */
function tidyHtml(html: string): string {
  return html
    .replace(/<(p|li|blockquote)>\s*<\/\1>/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/**
 * 中文正文里的直引号转成中文引号。
 *
 * 两个理由：
 * 1. 排版——中文文章用 “” 比 &quot; 更符合阅读习惯，公众号编辑器也不会再转一次；
 * 2. 长度——`&quot;` 占 6 个字符，中文引号只占 1 个。本文 150 处引号可省 750 字，
 *    对逼近 20000 上限的长文是决定性的。
 *
 * 只处理成对的直引号；落单的引号保持原样，避免把代码片段或英文缩写改坏。
 */
function normalizeChineseQuotes(html: string): string {
  // 跳过标签内部，只处理文本节点。
  return html.replace(/>([^<]*)</g, (_full, text: string) => {
    if (!text.includes('&quot;') && !text.includes('"')) return `>${text}<`
    let open = true
    const converted = text.replace(/&quot;|"/g, () => {
      const quote = open ? '“' : '”'
      open = !open
      return quote
    })
    return `>${converted}<`
  })
}

/** 从字符串直接解析（便于调用方先做大小检查）。 */
export function parseHtmlArticle(source: string, options: ParseHtmlOptions): ParsedHtmlArticle {
  const document = parseDocument(source)
  const images: ParsedHtmlImage[] = []
  const problems: string[] = []
  const context: RenderContext = { images, problems, svgDots: options.svgDots }

  const asNodes = (nodes: unknown): DomNode[] => [...((nodes ?? []) as DomNode[])]
  const documentRoots = asNodes(document.children)
  const htmlElement = documentRoots.find((node): node is Element => node.type === 'tag' && (node.name ?? '').toLowerCase() === 'html')
  const bodyElement = asNodes(htmlElement?.children)
    .find((node): node is Element => node.type === 'tag' && (node.name ?? '').toLowerCase() === 'body')
  const roots = bodyElement ? asNodes(bodyElement.children) : documentRoots

  const title = extractHtmlTitle(document, options.title)
  let content = renderNodes(roots, context)

  // 注入脚本里提取出的章节（DOM 中不存在的内容）。
  for (const section of options.extraSections ?? []) {
    const sectionRoots = [...parseDocument(section.html).children] as DomNode[]
    const rendered = renderNodes(sectionRoots, context)
    if (rendered.trim()) content += `<h2>${escapeHtml(section.heading)}</h2>${rendered}`
  }

  return { title, body: normalizeChineseQuotes(tidyHtml(content)), images, problems }
}

function extractHtmlTitle(document: ReturnType<typeof parseDocument>, fallback: string): string {
  // document.children 是 NodeList（不是数组），统一转成数组再遍历。
  const roots = [...((document.children ?? []) as DomNode[])]

  const findFirst = (nodes: readonly DomNode[], tag: string): Element | undefined => {
    for (const node of nodes) {
      if (node.type !== 'tag') continue
      const element = node as Element
      if ((element.name ?? '').toLowerCase() === tag) return element
      const nested = findFirst((element.children ?? []) as DomNode[], tag)
      if (nested) return nested
    }
    return undefined
  }

  // <title> 优先于 <h1>：前者是文档级标题，后者可能是章节标题。
  const titleElement = findFirst(roots, 'title')
  const fromTitle = titleElement ? textOf(titleElement).trim() : ''
  if (fromTitle) return fromTitle
  const headingElement = findFirst(roots, 'h1')
  const fromHeading = headingElement ? textOf(headingElement).trim() : ''
  if (fromHeading) return fromHeading
  return basename(fallback).replace(/\.html?$/i, '').trim() || '未命名文章'
}

/** 校验文件大小。 */
export function assertHtmlSize(byteLength: number): void {
  if (byteLength <= 0) throw new Error('HTML 文件为空')
  if (byteLength > MAX_HTML_BYTES) {
    throw new Error(`HTML 文件超过 ${MAX_HTML_BYTES / 1024 / 1024}MB，请检查是否选错文件`)
  }
}

/**
 * 从 <script> 里的数据数组提取结构化成败。
 *
 * 为什么不通用：这是针对「成品 HTML 把内容放在 JS 数组」这一具体形态的兜底，
 * 用受控的正则提取 id/name/tier 等字段，不做 JS 求值（求值等于执行不可信代码）。
 * 提取失败时返回空数组，让调用方按「无额外内容」继续，而不是整个导入失败。
 */
export interface ExtractedScriptItem {
  id: number
  name: string
  tag: string
  tier: string
  logic: string
  money: string
  moat: string
  risk: string
  /** 归一化坐标（0–1），用于在象限图上补点。 */
  x?: number
  y?: number
}

export interface ExtractedScriptItems {
  heading: string
  items: ExtractedScriptItem[]
}

/** 梯队配色；与原文脚本中的 TIERS 一致。 */
const TIER_COLORS: Record<string, string> = {
  t1: '#2c5fb3',
  t2: '#7a4fc4',
  t3: '#2e8b57',
  t4: '#c78a12',
}

/**
 * 把脚本里提取出的坐标补进 SVG 的散点层。
 *
 * 为什么必须补：原图的点由页面脚本在运行时写入 `<g id="dots">`，
 * 静态 SVG 里该容器是空的。微信正文不执行脚本，不补就是一张没有点的空坐标轴。
 *
 * 坐标换算：原脚本用归一化坐标（0–1），SVG 轴区为 x∈[40,440]、y∈[20,380]（y 轴向上）。
 */
export function injectSvgDots(svg: string, items: readonly ExtractedScriptItem[]): string {
  const points = items.filter((item) => typeof item.x === 'number' && typeof item.y === 'number')
  if (points.length === 0) return svg

  const dots = points.map((item) => {
    const cx = (40 + (item.x ?? 0) * 400).toFixed(1)
    const cy = (380 - (item.y ?? 0) * 360).toFixed(1)
    const color = TIER_COLORS[item.tier] ?? '#666666'
    return [
      `<circle cx="${cx}" cy="${cy}" r="11" fill="${color}" fill-opacity="0.14"/>`,
      `<circle cx="${cx}" cy="${cy}" r="5" fill="${color}"/>`,
      `<text x="${cx}" y="${Number(cy) - 14}" fill="${color}" font-size="11" text-anchor="middle" font-weight="600">${item.id}</text>`,
    ].join('')
  }).join('')

  // 容器存在则原地填充；不存在则追加到 </svg> 前，保证点一定被渲染。
  if (/<g\b[^>]*\bid\s*=\s*["']dots["'][^>]*>\s*<\/g>/i.test(svg)) {
    return svg.replace(/(<g\b[^>]*\bid\s*=\s*["']dots["'][^>]*>)\s*(<\/g>)/i, `$1${dots}$2`)
  }
  return svg.replace(/<\/svg>\s*$/i, `${dots}</svg>`)
}

export function extractScriptDataItems(source: string): ExtractedScriptItems | undefined {
  const scripts = [...source.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)].map((match) => match[1] ?? '')
  for (const script of scripts) {
    // 只在明显是「对象数组」的脚本里找，避免误触普通逻辑代码。
    if (!/\bname\s*:/.test(script) || !/\blogic\s*:/.test(script)) continue
    const items: ExtractedScriptItem[] = []
    // 逐条对象切分：以 { 开头、含 id 与 name 的块。
    for (const block of script.matchAll(/\{[^{}]*?\bid\s*:\s*(\d+)[^{}]*?\}/g)) {
      const text = block[0]
      const pick = (key: string): string => {
        const match = new RegExp(`\\b${key}\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`).exec(text)
        return match?.[1] ? match[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\') : ''
      }
      const pickNumber = (key: string): number | undefined => {
        const match = new RegExp(`\\b${key}\\s*:\\s*(-?[\\d.]+)`).exec(text)
        if (!match?.[1]) return undefined
        const value = Number(match[1])
        return Number.isFinite(value) ? value : undefined
      }
      const name = pick('name')
      if (!name) continue
      items.push({
        id: Number(block[1]),
        name,
        tag: pick('tag'),
        tier: pick('tier'),
        logic: pick('logic'),
        money: pick('money'),
        moat: pick('moat'),
        risk: pick('risk'),
        x: pickNumber('x'),
        y: pickNumber('y'),
      })
    }
    if (items.length > 0) return { heading: '创业方向清单', items }
  }
  return undefined
}

/** 把提取出的方向数据渲染成 HTML 片段（供 extraSections 使用）。 */
export function renderDirectionItems(data: ExtractedScriptItems): string {
  const tierLabel: Record<string, string> = {
    t1: '第一梯队 · 验证基础设施',
    t2: '第二梯队 · 封装与装罐',
    t3: '第三梯队 · 套利与取回',
    t4: '长线注 · 高赔率高周期',
  }
  return data.items.map((item) => [
    `<h3>${escapeHtml(`${item.id}. ${item.name}`)}</h3>`,
    item.tag ? `<p><strong>${escapeHtml(item.tag)}</strong></p>` : '',
    item.tier ? `<p>${escapeHtml(tierLabel[item.tier] ?? item.tier)}</p>` : '',
    item.logic ? `<p><strong>逻辑</strong>${escapeHtml(item.logic)}</p>` : '',
    item.money ? `<p><strong>怎么赚钱</strong>${escapeHtml(item.money)}</p>` : '',
    item.moat ? `<p><strong>护城河</strong>${escapeHtml(item.moat)}</p>` : '',
    item.risk ? `<p><strong>风险</strong>${escapeHtml(item.risk)}</p>` : '',
  ].join('')).join('')
}
