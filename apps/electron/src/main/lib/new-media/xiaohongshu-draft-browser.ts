import { BrowserWindow } from 'electron'
import { getXiaohongshuBrowserDraft, readXiaohongshuHandoffCover, recordXiaohongshuDraftReadback, requireHandoffAccountId, LEGACY_XHS_ACCOUNT_ID } from './xiaohongshu-handoff'
import { runXiaohongshuDraftEditor, XHS_CREATOR_ORIGIN, XHS_IMAGE_EDITOR_PATH } from './xiaohongshu-draft-editor'
import { uploadCoverToWindow, uploadImagesToXiaohongshuWindow, writeCoverTempFile } from './xiaohongshu-cover-upload'

const EDITOR_URL = `${XHS_CREATOR_ORIGIN}${XHS_IMAGE_EDITOR_PATH}?target=image`

/** 每个账号一个创作窗口；不同账号的登录态互不影响。 */
export interface ActiveDraftWindow {
  handoffId: string
  window: BrowserWindow
}

const activeByAccount = new Map<string, ActiveDraftWindow>()
const editorialUploaded = new WeakMap<BrowserWindow, string>()

/**
 * 账号对应的 Electron session partition。
 *
 * 历史记录（哨兵值）继续用旧的共享 partition——它们创建时还没有账号概念，
 * 换 partition 会让用户丢失登录态。新建的交接按账号隔离。
 */
export function describePartition(accountId: string): string {
  const trimmed = accountId.trim()
  if (!trimmed) throw new Error('账号标识不能为空')
  if (trimmed === LEGACY_XHS_ACCOUNT_ID) return 'persist:gravitas-xiaohongshu-creator'
  // partition 最终会变成磁盘目录名。ipc 的 requireId 只拦控制字符，
  // 「../」能一路穿到 Electron 的资料目录之外——安全边界必须放在
  // 真正产生路径的这一层。
  if (!/^[A-Za-z0-9_-]+$/.test(trimmed)) {
    throw new Error('账号标识只能包含字母、数字、下划线和连字符')
  }
  return `persist:gravitas-xiaohongshu-creator-${trimmed}`
}

/** 按 handoffId 找窗口。找不到返回 undefined。 */
export function resolveHandoffWindow(
  windows: ReadonlyMap<string, ActiveDraftWindow>,
  handoffId: string,
): ActiveDraftWindow | undefined {
  for (const entry of windows.values()) {
    if (entry.handoffId === handoffId) return entry
  }
  return undefined
}

export function assertActive(handoffId: string): BrowserWindow {
  const entry = resolveHandoffWindow(activeByAccount, handoffId)
  if (!entry || entry.window.isDestroyed()) throw new Error('请先打开这篇草稿的小红书创作页。')
  return entry.window
}

export function revealXiaohongshuDraftBrowser(handoffId: string): void {
  const window = assertActive(handoffId)
  if (URL.parse(window.webContents.getURL())?.origin !== XHS_CREATOR_ORIGIN) throw new Error('请在创作窗口打开小红书官方页面。')
  // 接管说明在总监会话中显示，保持会话窗口的焦点。
  window.showInactive()
}

export async function openXiaohongshuDraftBrowser(handoffId: string): Promise<void> {
  await getXiaohongshuBrowserDraft(handoffId)
  // 账号从交接里读，不由调用方传——漏传一处就会串号。
  const { accountId } = await requireHandoffAccountId(handoffId)
  const existing = activeByAccount.get(accountId)
  if (existing && !existing.window.isDestroyed()) {
    if (existing.handoffId !== handoffId) {
      throw new Error(`账号 ${accountId} 的创作窗口正在处理另一篇草稿，请先完成并关闭。`)
    }
    existing.window.show()
    return
  }
  const window = new BrowserWindow({
    width: 1200,
    height: 820,
    title: `小红书官方创作平台 · ${accountId}`,
    autoHideMenuBar: true,
    webPreferences: {
      partition: describePartition(accountId),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  activeByAccount.set(accountId, { handoffId, window })
  window.on('closed', () => {
    if (activeByAccount.get(accountId)?.window === window) activeByAccount.delete(accountId)
  })
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  const allowOfficialOrigin = (event: Electron.Event, url: string) => {
    if (URL.parse(url)?.origin !== XHS_CREATOR_ORIGIN) event.preventDefault()
  }
  window.webContents.on('will-navigate', allowOfficialOrigin)
  window.webContents.on('will-redirect', (event, url, _isInPlace, isMainFrame) => {
    if (isMainFrame) allowOfficialOrigin(event, url)
  })
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  window.webContents.session.setPermissionCheckHandler(() => false)
  try {
    await window.loadURL(EDITOR_URL)
  } catch {
    if (!window.isDestroyed()) window.close()
    throw new Error('无法打开小红书创作平台，请检查网络后重试。')
  }
}

export async function operateXiaohongshuDraftBrowser(handoffId: string, action: 'fill' | 'verify', assertAllowed?: () => void): Promise<void> {
  const window = assertActive(handoffId)
  const { title, body } = await getXiaohongshuBrowserDraft(handoffId)
  assertAllowed?.()
  if (window !== assertActive(handoffId)) throw new Error('创作窗口已切换，请重新打开草稿。')
  const url = URL.parse(window.webContents.getURL())
  const matchesEditor = url?.origin === XHS_CREATOR_ORIGIN && url.pathname === XHS_IMAGE_EDITOR_PATH && url.searchParams.get('target') === 'image'
  const args = JSON.stringify([XHS_CREATOR_ORIGIN, XHS_IMAGE_EDITOR_PATH, { title, body }, action])
  const result: unknown = matchesEditor
    ? await window.webContents.executeJavaScriptInIsolatedWorld(1001, [
      { code: `(${runXiaohongshuDraftEditor.toString()})(...${args})` },
    ], true)
    : 'editor_unavailable'
  if (window !== assertActive(handoffId)) throw new Error('创作窗口已切换，请重新打开草稿。')
  assertAllowed?.()
  if (action === 'fill') window.show()
  if (action === 'verify') {
    if (result === 'verified' && window.webContents.getURL() === url?.href) {
      await recordXiaohongshuDraftReadback(handoffId, assertAllowed)
      return
    }
    if (result === 'mismatch') throw new Error('重开的草稿文案与这篇交接不一致，请核对打开的是哪篇草稿。')
    throw new Error('请先在小红书暂存，然后从官方创作页重新打开该草稿。')
  }
  if (result === 'filled') return
  if (result === 'occupied') throw new Error('编辑器已有内容。请先暂存当前内容，再新建空白图文。')
  if (result === 'editor_unavailable') throw new Error('未找到图文编辑字段。请先上传图片进入编辑器，或复制文案后手动填写。')
  throw new Error('无法确认文案已完整填入，请在小红书检查编辑器中的内容。')
}

/**
 * 把封面传到当前交接的创作窗口。
 *
 * 复用 assertActive 的窗口查找——账号从交接里读，调用方不传，
 * 避免传错账号把封面传到别人的窗口。
 */
export async function uploadXiaohongshuCover(handoffId: string): Promise<void> {
  // 先验交接和封面本身：交接不存在却说「请先打开创作页」会把用户引向错误的方向。
  const png = await readXiaohongshuHandoffCover(handoffId)
  const window = assertActive(handoffId)
  const coverPath = writeCoverTempFile(png, handoffId)
  if (window.isDestroyed()) throw new Error('创作窗口已关闭，请重新打开。')
  await uploadCoverToWindow(window, coverPath)
}

export async function fillXiaohongshuEditorialDraft(handoffId: string, images: Buffer[], assertCurrent: () => Promise<void>): Promise<void> {
  const window = assertActive(handoffId)
  if (editorialUploaded.get(window) !== handoffId) {
    await assertCurrent()
    const url = window.webContents.getURL()
    const args = JSON.stringify([XHS_CREATOR_ORIGIN, XHS_IMAGE_EDITOR_PATH, { title: '', body: '' }, 'check-blank'])
    const result: unknown = await window.webContents.executeJavaScriptInIsolatedWorld(1001, [
      { code: `(${runXiaohongshuDraftEditor.toString()})(...${args})` },
    ], true)
    if (result !== 'blank' || window.webContents.getURL() !== url) throw new Error('请在这个账号的官方创作页打开空白图文')
    await assertCurrent()
    const paths = images.map((image, index) => writeCoverTempFile(image, handoffId + '-' + index))
    await uploadImagesToXiaohongshuWindow(window, paths)
    editorialUploaded.set(window, handoffId)
  }
  // 上传后编辑器才出现。窗口切换和版本变更均会停止后续填写。
  for (let attempt = 0; attempt < 6; attempt++) {
    await assertCurrent()
    if (window !== assertActive(handoffId)) throw new Error('创作窗口已切换')
    try {
      await operateXiaohongshuDraftBrowser(handoffId, 'fill')
      return
    } catch (error) {
      if (!(error instanceof Error) || !error.message.startsWith('未找到图文编辑字段') || attempt === 5) throw error
      await new Promise(resolve => setTimeout(resolve, 500))
    }
  }
}
