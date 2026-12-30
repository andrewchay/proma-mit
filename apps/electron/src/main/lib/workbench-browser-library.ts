import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { WorkbenchBrowserTab, WorkbenchCorrection, WorkbenchExcerpt, WorkbenchLibrary, WorkbenchLibraryAction, WorkbenchPage, WorkbenchScope } from '@gravitas/shared'
import { writeFileAtomic } from '@gravitas/shared/utils/node'
import { getConfigDir } from './config-paths'

// 不记录登录凭据、查询串或锚点。恢复地址只是入口，原始版本仍须通过完整页面指纹验证。
export function libraryPage(tab: Pick<WorkbenchBrowserTab, 'url' | 'title'>): WorkbenchPage | undefined {
  if (!URL.canParse(tab.url)) return
  const url = new URL(tab.url)
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return
  const privateUrl = !!(url.search || url.hash)
  url.search = ''
  url.hash = ''
  if (url.href.length > 2048) return
  return { url: url.href, title: !privateUrl && tab.title && !tab.title.includes('://') ? tab.title.slice(0, 160) : url.hostname, at: Date.now() }
}

function libraryPath(scope: WorkbenchScope): string {
  const key = createHash('sha256').update(JSON.stringify([scope.workspaceId, scope.projectId ?? null, scope.accountRef ?? null])).digest('hex')
  return join(getConfigDir(), 'workbench-browser', key + '.json')
}

export function readLibrary(scope: WorkbenchScope): WorkbenchLibrary {
  try {
    const data = JSON.parse(readFileSync(libraryPath(scope), 'utf8')) as WorkbenchLibrary
    if (![data.history, data.bookmarks, data.tabs, data.excerpts, data.corrections ?? []].every(Array.isArray)) throw new Error('记录格式无效')
    return data
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('浏览记录读取失败，已保留原文件。')
    return { history: [], bookmarks: [], excerpts: [], tabs: [], active: 0 }
  }
}

function save(scope: WorkbenchScope, data: WorkbenchLibrary): WorkbenchLibrary {
  writeFileAtomic(libraryPath(scope), JSON.stringify(data))
  return data
}

export function editLibrary(scope: WorkbenchScope, action: WorkbenchLibraryAction): WorkbenchLibrary {
  const data = readLibrary(scope)
  switch (action.kind) {
    case 'clear-corrections': data.corrections = []; break
    case 'clear-history': data.history = []; break
    case 'forget-tabs': data.tabs = []; data.active = 0; break
    case 'remove-bookmark': data.bookmarks = data.bookmarks.filter(item => item.url !== action.url); break
    case 'remove-evidence': data.excerpts = data.excerpts.filter(item => item.evidence.evidenceId !== action.evidenceId); break
    default: throw new Error('未知浏览记录操作')
  }
  return save(scope, data)
}

export function saveCorrection(scope: WorkbenchScope, record: WorkbenchCorrection): void {
  const data = readLibrary(scope)
  data.corrections = [record, ...(data.corrections ?? [])].slice(0, 50)
  save(scope, data)
}

export function saveExcerpt(scope: WorkbenchScope, entry: WorkbenchExcerpt): void {
  const data = readLibrary(scope)
  data.excerpts = data.excerpts.filter(item => item.evidence.version !== entry.evidence.version || item.quote !== entry.quote)
  if (data.excerpts.length >= 500) throw new Error('已保存 500 条证据，请先整理历史证据')
  data.excerpts.unshift(entry)
  save(scope, data)
}

export function bookmarkPage(scope: WorkbenchScope, tab: WorkbenchBrowserTab): WorkbenchLibrary {
  const page = libraryPage(tab)
  if (!page) throw new Error('请先打开可收藏的网页')
  const data = readLibrary(scope)
  data.bookmarks = data.bookmarks.filter(item => item.url !== page.url)
  data.bookmarks.unshift(page)
  return save(scope, data)
}

export function saveTabs(scope: WorkbenchScope, tabs: WorkbenchBrowserTab[], visit: boolean): void {
  const data = readLibrary(scope)
  const pages = tabs.flatMap(tab => {
    const page = libraryPage(tab)
    return page ? [{ page, visible: tab.visible }] : []
  })
  data.tabs = pages.map(entry => entry.page)
  data.active = Math.max(0, pages.findIndex(entry => entry.visible))
  const current = pages.find(entry => entry.visible)?.page
  if (visit && current) data.history = [current, ...data.history.filter(item => item.url !== current.url)].slice(0, 100)
  save(scope, data)
}
