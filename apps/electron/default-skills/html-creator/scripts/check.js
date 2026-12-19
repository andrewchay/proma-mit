// 只用 Bun 检查结构。浏览器检查独立加载，缺少运行环境时返回非零。
export function inspectHtml(html) {
  const issues = new Set()
  // 只报告类别，避免日志再次泄露明文。
  if (/(?:api[_-]?key|access[_-]?token|secret|password)["']?\s*[:=]\s*["']?[^\s"'`<>]{10,}|\bBearer\s+[\w.-]{12,}|\bsk-[\w-]{16,}|-----BEGIN [\w ]*PRIVATE KEY-----/i.test(html)) {
    issues.add('疑似内嵌凭据，请移除并核查')
  }
  const ids = new Set()
  const links = []
  const tags = new Set()
  let text = ''
  const clean = new HTMLRewriter()
    .on('script,style,template', { element(el) { el.remove() } })
    .transform(html)
  new HTMLRewriter()
    .on('*', { element(el) {
      tags.add(el.tagName)
      const id = el.getAttribute('id')
      if (id && ids.has(id)) issues.add('重复 id: ' + id)
      if (id) ids.add(id)
      const href = el.getAttribute('href')
      if (href?.startsWith('#')) links.push(href)
      if (el.tagName === 'meta') {
        if (el.hasAttribute('charset')) tags.add('charset')
        if (el.getAttribute('name') === 'viewport' && el.getAttribute('content')) tags.add('viewport')
      }
      if (el.tagName === 'img' && !el.hasAttribute('alt')) issues.add('图片缺少 alt')
    } })
    .transform(clean)
  const visible = new HTMLRewriter()
    .on('[hidden]', { element(el) { el.remove() } })
    .transform(clean)
  new HTMLRewriter().on('body', { text(chunk) { text += chunk.text } }).transform(visible)
  if (!/<!doctype\s+html\s*>/i.test(clean)) issues.add('缺少 doctype')
  for (const tag of ['html','head','title','body','charset','viewport']) {
    if (!tags.has(tag)) issues.add('缺少 ' + tag)
  }
  if (!text.trim()) issues.add('缺少静态正文')
  if (/［填入：|\{\{[^}]+\}\}/.test(clean)) issues.add('存在未替换占位符')
  for (const href of links) {
    try {
      if (!ids.has(decodeURIComponent(href.slice(1)))) issues.add('断链 ' + href)
    } catch { issues.add('无效锚点 ' + href) }
  }
  return [...issues]
}

if (import.meta.main) {
  const [path, mode] = Bun.argv.slice(2)
  if (!path || (mode && mode !== '--browser')) {
    console.error('用法：bun check.js 文件.html [--browser]')
    process.exit(2)
  }
  const html = await Bun.file(path).text()
  const issues = inspectHtml(html)
  let browser = '未运行'
  if (mode) {
    try {
      const { checkBrowser } = await import('./browser.js')
      issues.push(...await checkBrowser(html))
      browser = '已运行'
    } catch (error) {
      browser = '未完成'
      issues.push(String(error).split('\n')[0])
    }
  }
  console.log(JSON.stringify({ path, browser, issues }, null, 2))
  process.exitCode = issues.length ? 1 : 0
}
