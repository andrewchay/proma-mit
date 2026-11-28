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

/** 整棵子树丢弃的标签（内容也不保留）。 */
const DROP_WITH_SUBTREE = new Set(['script', 'style', 'nav', 'noscript', 'iframe', 'object', 'embed', 'form', 'input', 'button', 'select', 'textarea'])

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
      const full = normalizeSpace(textOf(element))
      const title = chn && full.startsWith(chn) ? normalizeSpace(full.slice(chn.length)) : full
      out.push({ kind: 'heading', text: title, anchor: attrOf(element, 'id'), chapterNumber: chn })
      continue
    }

    if (name === 'blockquote' && classList(element).includes('core')) {
      const text = normalizeSpace(textOf(element))
      if (text) out.push({ kind: 'thesis', text })
      continue
    }

    if (name === 'p' || name === 'li' || name === 'h3' || name === 'h4') {
      const text = normalizeSpace(textOf(element))
      if (text) out.push({ kind: 'paragraph', text })
      continue
    }

    // 其余容器（section/div/article/...）透明穿透。
    if (element.children) flatten(element.children, out)
  }
  return out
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

export function extractConceptUnits(source: string): ConceptUnit[] {
  const document = parseDocument(source)
  const blocks = flatten([...((document.children ?? []) as DomNode[])])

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

  return sections
    .filter((section) => section.blocks.length > 0)
    .map((section, index) => {
      const text = section.blocks.map((block) => block.text).join('\n')
      const anchor = section.anchor ?? `section-${index}`
      return {
        id: `${anchor}-${hashText(text)}`,
        headingPath: section.headingPath,
        text,
        charCount: countChars(text),
        thesis: section.blocks.filter((block) => block.kind === 'thesis').map((block) => block.text),
        terms: [],
        sourceAnchor: anchor,
      }
    })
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
