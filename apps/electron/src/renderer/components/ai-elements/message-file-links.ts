import MarkdownIt from 'markdown-it'

const URI_SCHEME = /^[a-z][a-z\d+.-]*:/i
const WINDOWS_PATH = /^[a-z]:[\\/]/i
const FILE_NAME = /(?:^|[\\/])[^\\/]+\.[a-z\d]{1,12}(?::\d+(?::\d+)?)?$/i
const DOCUMENT_NAME = /\.(?:md|markdown|pdf|docx?|xlsx?|pptx?|html?|txt|csv|rtf|odt|ods|odp|ipynb|zip)$/i

/** 将消息中的本地链接还原为路径，访问权限由主进程核验。 */
export function getMessageFilePath(href: string): string | undefined {
  let path = href.trim()
  if (/^file:\/\//i.test(path)) {
    const url = URL.parse(path)
    if (!url || (url.hostname && url.hostname !== 'localhost')) return undefined
    path = url.pathname.replace(/^\/(?=[a-z]:\/)/i, '')
  } else if (/^sandbox:\//i.test(path)) {
    path = path.slice('sandbox:'.length)
  }
  path = path.replace(/#L\d+(?:-L\d+)?$/i, '')
  try {
    path = decodeURIComponent(path)
  } catch {
    // 本地路径也允许包含未编码的百分号。
  }
  if (!path || /[\u0000-\u001f]/.test(path) || /^(?:[\\/]{2}|#|\?)/.test(path)) return undefined
  if (WINDOWS_PATH.test(path) || path.startsWith('/')) return path
  if (URI_SCHEME.test(path.replace(/:\d+(?::\d+)?$/, ''))) return undefined
  return FILE_NAME.test(path) ? path : undefined
}

const markdown = new MarkdownIt()
const validateLink = markdown.validateLink
markdown.validateLink = (href) => Boolean(getMessageFilePath(href)) || validateLink(href)

/** 收集回复中明确列出的本地文件。代码块内的示例和网址不进入文件入口。 */
export function collectMessageFilePaths(text: string): string[] {
  if (!text.includes('[') && !text.includes('`')) return []
  const paths = new Set<string>()
  for (const block of markdown.parse(text, {})) {
    for (const token of block.children ?? []) {
      const href = token.type === 'link_open' ? token.attrGet('href') : undefined
      const inlinePath = token.type === 'code_inline' && DOCUMENT_NAME.test(token.content) ? token.content : undefined
      const path = getMessageFilePath(href ?? inlinePath ?? '')
      if (path) paths.add(path.replace(/:\d+(?::\d+)?$/, ''))
    }
  }
  return [...paths]
}
