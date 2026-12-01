/**
 * 概念单元提取：把长文 HTML 切成互不重叠的语义块。
 *
 * 与 wechat-html.ts 的分工：
 * - wechat-html.ts 做「结构还原」，目标是让排版在公众号里看起来一样；
 * - 本模块做「语义切分」，目标是给 AI 组稿提供可追溯的原文片段。
 * 两者共用 htmlparser2，但规则完全不同，不合并。
 *
 * 纯函数：不读写文件、不调用 AI、不碰 Electron API。
 */
import { createHash } from 'node:crypto'
import { parseDocument } from 'htmlparser2'
import type { ConceptUnit } from '@gravitas/shared'

/** 最小化的 DOM 节点视图，与 wechat-html.ts 保持同样的结构类型声明。 */
interface DomNode {
  type: string
  name?: string
  data?: string
  attribs?: Record<string, string>
  children?: DomNode[]
}

type Element = DomNode & { type: 'tag'; name: string }

/**
 * 整棵子树丢弃的标签（内容也不保留）。
 *
 * svg 必须丢：图表里的 <text> 是坐标轴标签（「查表区」「预测区」），
 * 混进正文会变成没有上下文的碎片。
 * footer 与 header 同性质：文档元信息，不属于正文。
 */
const DROP_WITH_SUBTREE = new Set(['script', 'style', 'nav', 'noscript', 'iframe', 'object', 'embed', 'form', 'input', 'button', 'select', 'textarea', 'svg', 'footer'])

/** 版式容器：与正文重复，整块丢弃。 */
const DROP_CONTAINERS = new Set(['doc-header', 'toc'])

/** 拍平后的一行内容。 */
interface Block {
  /** heading 开启新章节；paragraph/thesis 是正文。 */
  kind: 'heading' | 'paragraph' | 'thesis'
  text: string
  /** h2 的 id，用作 sourceAnchor。 */
  anchor?: string
  /** heading 的编号部分（span.chn）。 */
  chapterNumber?: string
  /** 本块内被 <strong> 强调的术语（保序去重）。 */
  strongs: string[]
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

function classList(element: Element): string[] {
  return (attrOf(element, 'class') ?? '').split(/\s+/).filter(Boolean)
}

/** 递归收集节点内所有 <strong>/<b> 的文本，保序去重。 */
function collectStrongs(nodes: readonly DomNode[], out: string[] = []): string[] {
  for (const node of nodes) {
    if (node.type !== 'tag') continue
    const element = node as Element
    const name = element.name?.toLowerCase() ?? ''
    // 丢弃的子树里也可能有 strong（例如 nav 里的强调），不能收进 terms。
    if (DROP_WITH_SUBTREE.has(name)) continue
    if (name === 'strong' || name === 'b') {
      const text = normalizeSpace(textOf(element))
      if (text && !out.includes(text)) out.push(text)
      continue
    }
    if (element.children) collectStrongs(element.children, out)
  }
  return out
}

/**
 * 取元素内的纯文本，但跳过整棵丢弃的子树。
 *
 * 为什么不能直接用 textOf：`<p>正文<script>alert(1)</script>后文</p>` 是合法
 * HTML，textOf 会把脚本源码一起拼进来。同理 `<p>` 里的内联 `<svg>` 会把坐标轴
 * 标签混进正文。这两个都是真实成品 HTML 里会出现的形态。
 */
function textWithoutDropped(node: DomNode): string {
  if (node.type === 'text') return node.data ?? ''
  if (node.type !== 'tag') return ''
  const name = (node as Element).name?.toLowerCase() ?? ''
  if (DROP_WITH_SUBTREE.has(name)) return ''
  return (node.children ?? []).map(textWithoutDropped).join('')
}

/** 把 DOM 拍平成顺序的块列表，容器透明穿透。 */
function flatten(nodes: readonly DomNode[], out: Block[] = []): Block[] {
  for (const node of nodes) {
    if (node.type === 'text') continue
    if (node.type !== 'tag') continue
    const element = node as Element
    const name = element.name?.toLowerCase() ?? ''

    if (DROP_WITH_SUBTREE.has(name)) continue
    if (classList(element).some((token) => DROP_CONTAINERS.has(token))) continue

    if (name === 'h2') {
      // span.chn 是章节编号，单独取出，避免标题里混进「第五章」。
      const chn = (element.children ?? [])
        .filter((child): child is Element => child.type === 'tag' && (child.name ?? '').toLowerCase() === 'span' && classList(child as Element).includes('chn'))
        .map((child) => textOf(child).trim())
        .filter(Boolean)[0]
      const full = normalizeSpace(textWithoutDropped(element))
      const title = chn && full.startsWith(chn) ? normalizeSpace(full.slice(chn.length)) : full
      out.push({ kind: 'heading', text: title, anchor: attrOf(element, 'id'), chapterNumber: chn, strongs: [] })
      continue
    }

    if (name === 'blockquote' && classList(element).includes('core')) {
      const text = normalizeSpace(textWithoutDropped(element))
      if (text) out.push({ kind: 'thesis', text, strongs: collectStrongs(element.children ?? []) })
      continue
    }

    if (name === 'p' || name === 'li' || name === 'h3' || name === 'h4') {
      const text = normalizeSpace(textWithoutDropped(element))
      if (text) out.push({ kind: 'paragraph', text, strongs: collectStrongs(element.children ?? []) })
      continue
    }

    // 其余容器（section/div/article/...）：先把紧跟其下的行内内容聚成一段，
    // 再递归处理块级子节点。
    //
    // 为什么需要这一步：<div class="neg"><strong>反向清单</strong>：正文…</div>
    // 里的 strong 和裸文本都不是块级标签，直接递归会被静默丢弃，
    // 而这恰恰是真实正文。丢内容比多切一段更糟。
    collectInline(element, out)
  }
  return out
}

/**
 * 行内标签白名单。
 *
 * 不在名单里的标签一律交给 flatten 处理——那里有统一的丢弃规则
 * （DROP_WITH_SUBTREE / DROP_CONTAINERS）和容器穿透逻辑。
 * 用白名单而不是黑名单，是为了让「新出现的未知标签」默认走 flatten，
 * 而不是被误当成行内内容并进段落。
 */
const INLINE_TAGS = new Set(['strong', 'b', 'em', 'i', 'a', 'span', 'code', 'sub', 'sup', 'small', 'mark', 'u', 's', 'del', 'ins', 'abbr', 'time', 'kbd', 'samp', 'var', 'cite', 'q', 'dfn', 'ruby', 'rt', 'rp', 'bdi', 'wbr', 'font', 'big', 'tt', 'strike'])

/** 含这些后代就当块级处理——否则会把一整个段落并进行内聚合。 */
const BLOCK_DESCENDANTS = new Set(['p', 'div', 'section', 'article', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'ul', 'ol', 'li', 'table', 'pre', 'figure', 'header', 'footer', 'main', 'aside', 'svg', 'script', 'style', 'nav', 'iframe', 'object', 'embed', 'form'])

/**
 * 未知标签里只要没有块级后代，就当行内处理。
 *
 * 白名单能覆盖常见标签，但成品 HTML 里总会有 <font>、自定义元素这类东西。
 * 直接当块级会把一句话拆成几段（`前半\n重点\n后半`），读起来是断的。
 */
function isEffectivelyInline(element: Element): boolean {
  const name = element.name?.toLowerCase() ?? ''
  // 丢弃集合优先：<svg> 里的 <text> 是坐标轴标签，不能因为「没有块级后代」
  // 就被当成行内内容并进段落。
  if (DROP_WITH_SUBTREE.has(name)) return false
  if (INLINE_TAGS.has(name)) return true
  if (BLOCK_DESCENDANTS.has(name)) return false
  const walk = (nodes: readonly DomNode[]): boolean => nodes.every((node) => {
    if (node.type !== 'tag') return true
    const childName = (node as Element).name?.toLowerCase() ?? ''
    if (BLOCK_DESCENDANTS.has(childName)) return false
    return walk((node as Element).children ?? [])
  })
  return walk(element.children ?? [])
}

/**
 * 把一个容器元素的内容分成「行内段」与「块级子节点」两类，按出现顺序处理。
 *
 * - 连续的行内节点（文本、strong、em、a、span…）聚合成一个段落块；
 * - 遇到非行内标签就先 flush 当前聚合，再交给 flatten。
 */
function collectInline(container: Element, out: Block[]): void {
  let buffer: DomNode[] = []

  const flush = (): void => {
    if (buffer.length === 0) return
    const text = normalizeSpace(textOf({ type: 'fragment', children: buffer }))
    if (text) out.push({ kind: 'paragraph', text, strongs: collectStrongs(buffer) })
    buffer = []
  }

  for (const child of container.children ?? []) {
    if (child.type === 'text') {
      buffer.push(child)
      continue
    }
    if (child.type !== 'tag') continue
    if (isEffectivelyInline(child as Element)) {
      buffer.push(child)
      continue
    }
    // 非行内：先收口当前段落，再交给 flatten（它负责丢弃与穿透）。
    flush()
    flatten([child], out)
  }
  flush()
}

/** 压掉多余空白，保留中文之间的原始间隔语义。 */
function normalizeSpace(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

interface Section {
  headingPath: string[]
  anchor?: string
  blocks: Block[]
}

interface SectionChunk {
  headingPath: string[]
  anchor: string
  text: string
  thesis: string[]
  terms: string[]
}

/**
 * 尾块低于这个字数就并回前一块。
 *
 * 贪心打包会在章节末尾留下零头：真实原文第七章是 893 + 31 字，
 * 那 31 字是「所以值得给这张图补一句注释」，独立成篇毫无意义。
 * 宁可让前一块略微超过上限（组稿时还能再拆），也不要产出孤儿块。
 */
const MIN_TAIL_CHARS = 300

/**
 * 按段落边界把超长章节切成多块。
 *
 * 单个段落本身超限时不再硬切——宁可产出一个超长单元让上层阻断，
 * 也不要在句子中间下刀，那样切出来的两半都没法用。
 */
function splitSection(section: Section, maxChars: number, sectionIndex: number, hardSplit: boolean, hardSplitMaxChars: number): SectionChunk[] {
  // 没有 id 的章节用序号兜底。全部退化成 'section' 的话，sourceAnchor
  // 就没法定位到具体是哪一节了——它是下游回溯原文的唯一钩子。
  const anchor = section.anchor ?? `section-${sectionIndex}`
  const make = (blocks: Block[]): SectionChunk => ({
    headingPath: section.headingPath,
    anchor,
    text: blocks.map((block) => block.text).join('\n'),
    thesis: blocks.filter((block) => block.kind === 'thesis').map((block) => block.text),
    terms: [...new Set(blocks.flatMap((block) => block.strongs))],
  })

  const chunks: Block[][] = []
  let buffer: Block[] = []
  let bufferChars = 0

  for (const block of section.blocks) {
    const blockChars = countChars(block.text)
    if (buffer.length > 0 && bufferChars + blockChars > maxChars) {
      chunks.push(buffer)
      buffer = []
      bufferChars = 0
    }
    buffer.push(block)
    bufferChars += blockChars
  }
  if (buffer.length > 0) chunks.push(buffer)

  // 尾块过小就并回前一块。只在确实有前一块时才合并——
  // 单段超限的情况没有前一块，保持原样交给上层判断。
  if (chunks.length > 1) {
    const tail = chunks[chunks.length - 1]!
    const tailChars = tail.reduce((sum, block) => sum + countChars(block.text), 0)
    if (tailChars < MIN_TAIL_CHARS) {
      chunks[chunks.length - 2]!.push(...chunks.pop()!)
    }
  }

  // 硬切：把仍然超限的块按字符切开。只有调用方显式要求时才做。
  const hardSplitChunks: Block[][] = []
  for (const chunk of chunks) {
    const chunkChars = chunk.reduce((sum, block) => sum + countChars(block.text), 0)
    if (!hardSplit || chunkChars <= hardSplitMaxChars) {
      hardSplitChunks.push(chunk)
      continue
    }
    let buffer: Block[] = []
    let bufferChars = 0
    for (const block of chunk) {
      const blockChars = countChars(block.text)
      if (blockChars <= hardSplitMaxChars) {
        if (buffer.length > 0 && bufferChars + blockChars > maxChars) {
          hardSplitChunks.push(buffer)
          buffer = []
          bufferChars = 0
        }
        buffer.push(block)
        bufferChars += blockChars
        continue
      }
      // 单段超限：先收口，再按字符切。
      if (buffer.length > 0) {
        hardSplitChunks.push(buffer)
        buffer = []
        bufferChars = 0
      }
      const chars = [...block.text]
      for (let offset = 0; offset < chars.length; offset += hardSplitMaxChars) {
        hardSplitChunks.push([{ ...block, text: chars.slice(offset, offset + hardSplitMaxChars).join(''), strongs: [] }])
      }
    }
    if (buffer.length > 0) hardSplitChunks.push(buffer)
  }

  return hardSplitChunks.map(make)
}

export interface ExtractConceptUnitsOptions {
  /** 单单元字数上限，超过则按段落边界切分。默认 900（为小红书 1000 字上限留余量）。 */
  maxChars?: number
  /**
   * 硬切：单个段落本身超限时，按字符强制切开。
   *
   * 默认关闭——句子中间下刀切出来的两半都读不通。但组稿层需要它：
   * 真实原文里有 1031 / 1128 字的单段，不硬切就永远无法变成 ≤1000 字的笔记。
   * 调用方要为此承担可读性代价。
   */
  hardSplit?: boolean
  /**
   * 硬切的触发阈值，默认等于 maxChars。
   *
   * 需要与打包粒度分开：maxChars=900 是「尽量每块不超过 900」的装箱目标，
   * 而硬切只在「这块根本装不进一篇」时才该发生。950 字的段落装得进
   * 1000 字上限，硬切一刀反而把句子劈开了。
   */
  hardSplitMaxChars?: number
}

/**
 * 取 <body> 的子节点；没有 <body> 时退回文档根（处理 HTML 片段）。
 *
 * 必须从 body 开始：htmlparser2 会构造完整的 <head> 树，<title> 的文本
 * 不是正文，但它会通过 collectInline 变成一个正常段落。
 */
function findBodyChildren(document: ReturnType<typeof parseDocument>): DomNode[] {
  const roots = [...((document.children ?? []) as DomNode[])]
  const htmlElement = roots.find((node): node is Element => node.type === 'tag' && (node.name ?? '').toLowerCase() === 'html')
  const bodyElement = (htmlElement?.children ?? []).find((node): node is Element => node.type === 'tag' && (node.name ?? '').toLowerCase() === 'body')
  return bodyElement ? [...(bodyElement.children ?? [])] : roots
}

export function extractConceptUnits(source: string, options: ExtractConceptUnitsOptions = {}): ConceptUnit[] {
  const maxChars = options.maxChars ?? 900
  if (!Number.isInteger(maxChars) || maxChars <= 0) {
    throw new Error(`maxChars 必须是正数，收到 ${String(options.maxChars)}`)
  }
  const document = parseDocument(source)
  // 从 <body> 开始，不要从文档根开始：<head> 里的 <title> 会掉进正文，
  // 让「空页面必须报错」的守卫被一个标题骗过去。
  const blocks = flatten(findBodyChildren(document))

  const sections: Section[] = []
  let current: Section = { headingPath: [], blocks: [] }

  for (const block of blocks) {
    if (block.kind === 'heading') {
      if (current.blocks.length > 0 || current.headingPath.length > 0) sections.push(current)
      current = {
        headingPath: [block.chapterNumber, block.text].filter((part): part is string => Boolean(part)),
        anchor: block.anchor,
        blocks: [],
      }
      continue
    }
    current.blocks.push(block)
  }
  if (current.blocks.length > 0 || current.headingPath.length > 0) sections.push(current)

  // 先 filter 再 flatMap：序号要落在「有内容的章节」上，否则空章节会占号。
  const chunks = sections
    .filter((section) => section.blocks.length > 0)
    .flatMap((section, sectionIndex) => splitSection(section, maxChars, sectionIndex, options.hardSplit === true, options.hardSplitMaxChars ?? maxChars))

  // 空结果必须是错误，不能默默返回 []——调用方拿到空数组会以为「提取成功但没内容」，
  // 一路走到组稿才发现没东西可发。
  if (chunks.length === 0) {
    throw new Error('未找到可提取的正文结构：文件可能是空页、纯脚本页，或正文由前端动态渲染')
  }

  return chunks.map((chunk, index) => ({
    // 加 index 后缀：同一章节切出的多块文本可能相同（例如都是短段落），
    // 只靠文本 hash 会撞 id。
    id: `${chunk.anchor}-${hashText(chunk.text)}-${index}`,
    headingPath: chunk.headingPath,
    text: chunk.text,
    charCount: countChars(chunk.text),
    thesis: chunk.thesis,
    terms: chunk.terms,
    sourceAnchor: chunk.anchor,
  }))
}

/** 只数可见字符（含中英文与标点），用于和小红书字数上限对齐。 */
function countChars(text: string): number {
  return [...text.replace(/\s/g, '')].length
}

/** 稳定短 hash：只用于生成 id，不用于安全用途。 */
function hashText(text: string): string {
  let hash = 0
  for (let index = 0; index < text.length; index += 1) {
    hash = (Math.imul(hash, 31) + text.charCodeAt(index)) | 0
  }
  return (hash >>> 0).toString(36).padStart(7, '0').slice(0, 7)
}

/**
 * 源内容指纹。
 *
 * 只做去空白归一化——HTML 保存时会带出缩进和换行差异，
 * 但语义没变，不应让组稿方案失效。
 */
export function fingerprintSource(source: string): string {
  const normalized = source.replace(/\s+/g, ' ').trim()
  return createHash('sha256').update(normalized, 'utf8').digest('hex').slice(0, 16)
}
