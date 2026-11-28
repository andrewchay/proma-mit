/**
 * Markdown → 公众号正文的结构化解析。
 *
 * 职责边界：
 * - 这里只做「文本解析 + 图片引用改写」，不读文件内容之外的任何东西，也不出网。
 * - 图片在正文中统一改写为占位标识 `nm-img:N`，真正的上传发生在同步阶段
 *   （见 wechat-content-images.ts），这样草稿可以反复编辑而不会重复上传。
 * - 相对路径按 Markdown 文件所在目录解析；远程 URL 不下载（公众号只接受本地上传），
 *   作为问题项返回给用户处理，而不是静默丢弃。
 */
import { dirname, isAbsolute, resolve } from 'node:path'
import MarkdownIt from 'markdown-it'

/** 正文图片占位前缀；同步阶段按此正则定位并替换。 */
export const IMAGE_PLACEHOLDER_PREFIX = 'nm-img'
const PLACEHOLDER_PATTERN = new RegExp(`^${IMAGE_PLACEHOLDER_PREFIX}:(\\d+)$`)

/** 单篇 Markdown 的大小上限；超出视为误选文件。 */
const MAX_MARKDOWN_BYTES = 2 * 1024 * 1024

export interface ParsedMarkdownImage {
  /** 从 1 开始的序号，对应正文里的 nm-img:N。 */
  index: number
  alt: string
  /** 原始引用文本，用于向用户回报问题。 */
  rawRef: string
  /** 解析后的本地绝对路径；远程引用为 undefined。 */
  localPath?: string
}

export interface ParsedMarkdownArticle {
  title: string
  /** 图片引用已改写为 nm-img:N 的正文。 */
  body: string
  images: ParsedMarkdownImage[]
  /** 非致命问题（远程图片、空图片等），需要展示给用户。 */
  problems: string[]
}

/** 与公众号正文渲染对齐的 Markdown 实例：不信任原始 HTML，不自动 linkify。 */
const markdown = new MarkdownIt({ html: false, breaks: false, linkify: false, typographer: false })

/**
 * 扩展图片渲染：公众号正文需要显式宽度约束，否则大图会溢出。
 *
 * 只处理占位符与已替换的 http(s) 地址；其它协议（file/javascript 等）一律不输出 img，
 * 避免把本地路径写进对外可见的正文。
 */
markdown.renderer.rules.image = (tokens, idx, _options, _env, self) => {
  const token = tokens[idx]
  if (!token) return ''
  const src = token.attrGet('src') ?? ''
  const alt = self.renderInlineAsText(token.children ?? [], _options, _env)
  const escapedAlt = escapeHtml(alt)
  if (!PLACEHOLDER_PATTERN.test(src) && !/^https?:\/\//i.test(src)) {
    return escapedAlt ? `<p>${escapedAlt}</p>` : ''
  }
  return `<img src="${escapeHtml(src)}" alt="${escapedAlt}" style="max-width:100%;height:auto;display:block;margin:16px auto;" />`
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

/** 从 Markdown 文本推断标题：优先首个一级标题，否则回退文件名。 */
export function extractMarkdownTitle(source: string, fallback: string): string {
  for (const line of source.split(/\r?\n/)) {
    const match = /^#\s+(.+?)\s*#*\s*$/.exec(line)
    if (match?.[1]) return match[1].trim()
    // 遇到第一个非空、非标题行就停止，避免把正文里的 # 当成标题。
    if (line.trim()) break
  }
  return fallback.replace(/\.md$/i, '').trim() || '未命名文章'
}

/** 去掉首个一级标题行，避免正文重复出现大标题。 */
function stripLeadingTitle(source: string, title: string): string {
  const lines = source.split(/\r?\n/)
  let index = 0
  while (index < lines.length && !lines[index]?.trim()) index += 1
  const candidate = lines[index]
  if (candidate === undefined) return source
  const match = /^#\s+(.+?)\s*#*\s*$/.exec(candidate)
  if (!match || match[1]?.trim() !== title) return source
  return [...lines.slice(0, index), ...lines.slice(index + 1)].join('\n').replace(/^\s+/, '')
}

/**
 * 解析 Markdown 正文，把图片引用改写为占位标识。
 *
 * @param source Markdown 原文
 * @param options.title 标题兜底（通常是文件名）
 * @param options.baseDir 相对图片路径的解析基准目录
 */
export function parseMarkdownArticle(
  source: string,
  options: { title: string; baseDir: string },
): ParsedMarkdownArticle {
  const problems: string[] = []
  const images: ParsedMarkdownImage[] = []
  const title = extractMarkdownTitle(source, options.title)
  const body = stripLeadingTitle(source, title)

  // 只匹配行内图片语法；引用式图片（[img]: url）暂不支持，遇到时明确提示。
  const rewritten = body.replace(
    /!\[([^\]]*)\]\(\s*([^)\s]+)(?:\s+"[^"]*")?\s*\)/g,
    (_full, alt: string, rawRef: string) => {
      const trimmed = rawRef.trim()
      if (!trimmed) {
        problems.push('存在空的图片引用，已忽略')
        return ''
      }
      if (/^https?:\/\//i.test(trimmed)) {
        // 公众号只接受本地上传的图片，远程地址无法直接使用。
        problems.push(`远程图片无法直接上传，请下载到本地后重试：${trimmed}`)
        return ''
      }
      const index = images.length + 1
      const localPath = isAbsolute(trimmed) ? trimmed : resolve(options.baseDir, trimmed)
      images.push({ index, alt: alt.trim(), rawRef: trimmed, localPath })
      return `![${alt.trim()}](${IMAGE_PLACEHOLDER_PREFIX}:${index})`
    },
  )

  if (/^\[[^\]]+\]:\s*\S+/m.test(body)) {
    problems.push('检测到引用式图片定义（[name]: url），当前仅支持行内图片语法 ![](path)')
  }

  // 空引用（![](  )）不含非空白字符，匹配不到上面的替换正则，会被静默丢弃。
  // 这类笔误通常是路径没填，必须让用户看见。
  if (/!\[[^\]]*\]\(\s*\)/.test(body)) {
    problems.push('存在空的图片引用，已忽略')
  }

  return { title, body: rewritten.trim(), images, problems }
}

/** 把正文中的占位标识替换为真实可访问的 URL；缺失映射时抛错，避免发出坏图。 */
export function resolveImagePlaceholders(
  body: string,
  urls: ReadonlyMap<number, string>,
): string {
  return body.replace(
    new RegExp(`!\\[([^\\]]*)\\]\\(${IMAGE_PLACEHOLDER_PREFIX}:(\\d+)\\)`, 'g'),
    (full, alt: string, rawIndex: string) => {
      const index = Number(rawIndex)
      const url = urls.get(index)
      if (!url) throw new Error(`正文第 ${index} 张图片缺少上传结果，已中止同步`)
      return `![${alt}](${url})`
    },
  )
}

/** 渲染为公众号可接受的 HTML：段落 + 受控图片样式。 */
export function renderWechatHtml(body: string): string {
  return markdown.render(body).trim()
}

/** 校验文件大小，避免把误选的大文件读进内存。 */
export function assertMarkdownSize(byteLength: number): void {
  if (byteLength <= 0) throw new Error('Markdown 文件为空')
  if (byteLength > MAX_MARKDOWN_BYTES) {
    throw new Error(`Markdown 文件超过 ${MAX_MARKDOWN_BYTES / 1024 / 1024}MB，请拆分后再导入`)
  }
}

/** 供调用方解析 Markdown 文件所在目录（相对图片路径的基准）。 */
export function markdownBaseDir(filePath: string): string {
  return dirname(resolve(filePath))
}
