/** 仅核对用户在本轮点名的 HTML，不遍历目录、执行页面或取得写权限。 */
import { createHash } from 'node:crypto'
import { lstatSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { OwnerLocalHtmlInspection } from '@gravitas/shared'
import { readStableOwnerSourceFile, redactOwnerSourceLines } from './project-owner-code-locator'

const MAX_HTML_BYTES = 2 * 1024 * 1024
const MAX_EXCERPT_LENGTH = 1200
const MAX_EXCERPTS = 8
const INSPECTION_REQUEST = /优化|诊断|排查|审查|审阅|分析|评估|改进|检查|\b(?:optim[izs]e|diagnose|inspect|review|analyse|analyze|improve)\b/iu
const IGNORED_COMPONENTS = new Set(['node_modules', '__macosx'])

function isWorkspaceRelative(path: string): boolean {
  return Boolean(path) && !isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`)
}

function htmlPath(message: string, precedingRequest?: string): string | undefined {
  const standalone = message.trim().replace(/^(?:本地)?(?:文件)?(?:路径|地址)[：:]\s*/u, '').replace(/^`([^`]+)`$|^"([^"]+)"$|^“([^”]+)”$/u, '$1$2$3')
  const standalonePath = /^(?:\/{1,2}|[a-z]:[\\/]|~[\\/]|file:\/\/)[^\r\n`<>]+\.html?$/iu.test(standalone)
    || /^(?:[\p{L}\p{N}_.\\/-])+\.html?$/iu.test(standalone)
  if (!INSPECTION_REQUEST.test(message) && !(standalonePath && precedingRequest && INSPECTION_REQUEST.test(precedingRequest))) return
  const paths = new Set<string>()
  const references = /`([^`\r\n]+\.html?)`|"([^"\r\n]+\.html?)"|“([^”\r\n]+\.html?)”|<([^<>\r\n]+\.html?)>|(?:^|[\s(（：]|(?<!\w):|(?<=[\u3400-\u9fff]))((?:file:\/\/|~?\/|[A-Za-z]:[\\/])[^\r\n`"<>，。！？]*?\.html?)(?=$|[\s)）。，！？,!?])|(?:^|[\s(（：]|(?<!\w):)([\p{L}\p{N}_.\/\\-]+\.html?)(?=$|[\s)）。，！？,!?])/giu
  const candidates = standalonePath ? [standalone] : [...message.matchAll(references)].map(match => match.slice(1).find(Boolean)!)
  for (const candidate of candidates) {
    if (candidate.length > 1000 || /[\u0000-\u001f]/u.test(candidate) || /^(?!file:\/\/)[a-z]+:\/\//iu.test(candidate)) continue
    try { paths.add(/^file:\/\//iu.test(candidate) ? fileURLToPath(candidate) : candidate) } catch { /* 非本机文件地址 */ }
  }
  return paths.size === 1 ? [...paths][0] : undefined
}

export function htmlExcerpts(path: string, source: string) {
  const lines = source.split(/\r?\n/u)
  const redacted = redactOwnerSourceLines(lines)
  const content = redacted.join('\n')
  if (content.length <= MAX_EXCERPT_LENGTH) return { excerpts: [{ path, line: 1, text: content }], complete: redacted.every((line, index) => line === lines[index]) }

  // 长文件优先抽取结构、资源声明与交互实现附近，以行号定位，避免大段样式或数据占满预算。
  const points = [0]
  for (const signal of [/<head\b|<meta\b|<link\b/iu, /<main\b|<body\b|<section\b/iu, /<style\b|@media\b/iu, /<script\b/iu, /fetch\s*\(|XMLHttpRequest|WebSocket|EventSource/u, /addEventListener|setInterval\s*\(|requestAnimationFrame/u]) {
    const index = redacted.findIndex((line, index) => signal.test(line) && points.every(point => Math.abs(point - index) > 2))
    if (index >= 0) points.push(index)
  }
  if (points.every(point => Math.abs(point - (lines.length - 3)) > 2)) points.push(Math.max(0, lines.length - 3))
  const excerpts = points.sort((left, right) => left - right).slice(0, MAX_EXCERPTS).map(index => ({ path, line: index + 1, text: redacted.slice(index, index + 3).join('\n').slice(0, MAX_EXCERPT_LENGTH) })).filter(excerpt => excerpt.text.trim())
  return { excerpts, complete: false }
}

export function inspectOwnerLocalHtml(message: string, workspace?: { id: string; rootPath: string }, precedingRequest?: string): OwnerLocalHtmlInspection | undefined {
  const namedPath = htmlPath(message, precedingRequest)
  if (!namedPath) return
  const fileName = basename(namedPath.replaceAll('\\', '/'))
  if (!workspace) return { status: 'outside_workspace', fileName }
  if (namedPath.split(/[\\/]/u).includes('..')) return { status: 'outside_workspace', fileName }
  const rootPath = resolve(workspace.rootPath)
  const candidate = /^~[\\/]/u.test(namedPath) ? resolve(homedir(), namedPath.slice(2)) : resolve(rootPath, namedPath)
  let path = relative(rootPath, candidate)
  if (!isWorkspaceRelative(path)) {
    // macOS 的 /var、/tmp 等路径别名可能和工作区保存的真实目录写法不同。先核对父目录，范围外不打开目标文件。
    try { path = relative(rootPath, resolve(realpathSync(dirname(candidate)), fileName)) }
    catch { return { status: 'outside_workspace', fileName } }
    if (!isWorkspaceRelative(path)) return { status: 'outside_workspace', fileName }
  }
  const parts = path.split(sep)
  if (parts.some(part => part.startsWith('.') || IGNORED_COMPONENTS.has(part.toLowerCase()))) return { status: 'unsupported', fileName }

  try {
    if (!lstatSync(rootPath).isDirectory()) return { status: 'unreadable', fileName }
    if (realpathSync(rootPath) !== rootPath) return { status: 'unsupported', fileName }
    const filePath = resolve(rootPath, path)
    const stats = lstatSync(filePath)
    if (!stats.isFile() || stats.nlink !== 1 || realpathSync(filePath) !== filePath) return { status: 'unsupported', fileName }
    if (stats.size > MAX_HTML_BYTES) return { status: 'too_large', fileName }
    const bytes = readStableOwnerSourceFile(rootPath, filePath, stats, MAX_HTML_BYTES)
    const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    if (!source.trim() || source.includes('\u0000')) return { status: 'unsupported', fileName }
    const normalizedPath = parts.join('/')
    return { status: 'ready', workspaceId: workspace.id, path: normalizedPath, sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length, ...htmlExcerpts(normalizedPath, source) }
  } catch {
    return { status: 'unreadable', fileName }
  }
}
