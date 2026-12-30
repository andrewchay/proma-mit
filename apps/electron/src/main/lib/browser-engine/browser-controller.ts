/**
 * Browser Engine 控制器（垂直切片：S0-S3 骨架）
 *
 * 目标：在一个宿主窗口中用多个 WebContentsView 承载多标签页，每个标签通过
 * webContents.debugger (CDP) 驱动做结构化 AX 观察与真实输入，供爬虫等任务使用。
 *
 * 本文件是 vertical slice：验证「多标签切换 + CDP AX observe + CDP 真实输入」通路，
 * 暂不改动现有 web-bridge-service。后续再接入工具层与站点信任权限。
 */

import type { BrowserWindow, WebContentsView, NativeImage } from 'electron'
import type { Snapshot, WorkbenchBrowserBounds } from '@gravitas/shared'
import { createHash, randomUUID } from 'node:crypto'
import { withBrowserCdpTimeout, throwIfBrowserOperationAborted, BrowserOperationAbortedError, BROWSER_OBSERVE_TIMEOUT_MS, type CdpCommandFn } from './browser-cdp'
import { hasSensitiveControls } from './sensitive-controls'
import { regionPicker } from './browser-region-picker'
import { assertSafeBrowserUrl, isBrowserDestination } from './browser-policy'
import { parseBrowserPressAction } from './browser-key-policy'
import { resolveBrowserObserveMaxElements, prioritizeBrowserObservationCandidates, browserObservationNameLimit, type BrowserAxCandidate } from './browser-observation-policy'

const MAX_BROWSER_TABS = 20

export interface BrowserTabState {
  tabId: string
  url: string
  title: string
  loading: boolean
  visible: boolean
}

export interface BrowserObservation {
  tabId: string
  url: string
  title: string
  generation: number
  elements: Array<{ ref: string; role: string; name: string; editable: boolean }>
}

type CdpResponse = Record<string, unknown>

interface RefEntry {
  backendNodeId: number
  generation: number
  label: string
  editable: boolean
}

interface BrowserTab {
  tabId: string
  view: WebContentsView
  state: BrowserTabState
  refs: Map<string, RefEntry>
  /** 页面文档/观察代际；导航、关闭、调试器恢复后即失效。 */
  generation: number
  /** 防止同一 Tab 上命令交错下发。 */
  commandTail: Promise<void>
  /** 由 Agent 创建，用于超限时优先回收最久未用者。 */
  openedByAgent: boolean
  lastActivityAt: number
}

interface BrowserSession {
  hostWindow: BrowserWindow
  tabs: Map<string, BrowserTab>
  activeTabId: string
  viewEpoch?: number
  /** 内嵌宿主必须显式指定独立分区；旧 Agent 窗口保持原默认行为。 */
  partition?: string
  detachHost?: () => void
  embedded: boolean
  bounds?: WorkbenchBrowserBounds
}

export interface AttachBrowserHostOptions {
  partition: string
  bounds?: WorkbenchBrowserBounds
}

export class BrowserController {
  private sessions = new Map<string, BrowserSession>()
  private protectedPartitions = new WeakSet<Electron.Session>()
  private pendingPopups = new WeakSet<BrowserSession>()

  private protectPartition(partition: Electron.Session): void {
    if (this.protectedPartitions.has(partition)) return
    partition.setPermissionCheckHandler(() => false)
    partition.setPermissionRequestHandler((_contents, _permission, reply) => reply(false))
    partition.setDevicePermissionHandler(() => false)
    partition.on('will-download', event => event.preventDefault())
    this.protectedPartitions.add(partition)
  }

  /** 把浏览器附着到既有应用窗口；调用方负责校验窗口与来源归属。 */
  attachHost(sessionId: string, hostWindow: BrowserWindow, options: AttachBrowserHostOptions): void {
    if (!sessionId.trim() || !options.partition.trim()) throw new Error('浏览器会话与分区不能为空')
    if (hostWindow.isDestroyed()) throw new Error('宿主窗口已关闭')
    const existing = this.sessions.get(sessionId)
    if (existing) {
      if (existing.hostWindow !== hostWindow || existing.partition !== options.partition) {
        throw new Error('浏览器会话归属或分区不一致')
      }
      return
    }
    const session: BrowserSession = {
      hostWindow, tabs: new Map(), activeTabId: '', partition: options.partition,
      embedded: true, bounds: options.bounds,
    }
    this.sessions.set(sessionId, session)
    const release = () => this.close(sessionId)
    session.detachHost = () => hostWindow.removeListener?.('closed', release)
    hostWindow.once('closed', release)
  }

  /**
   * 创建一个宿主窗口。垂直切片阶段每个会话一个独立窗口，内部承载多 tab。
   */
  private getOrCreateSession(sessionId: string): BrowserSession {
    const existing = this.sessions.get(sessionId)
    if (existing && !existing.hostWindow.isDestroyed()) {
      if (!existing.embedded) existing.hostWindow.show()
      return existing
    }

    // 主进程打包为 CommonJS，创建宿主窗口时才加载 Electron。
    const { BrowserWindow } = require('electron') as typeof import('electron')
    const hostWindow = new BrowserWindow({
      width: 1200,
      height: 800,
      minWidth: 720,
      minHeight: 480,
      title: 'Gravitas Browser Engine',
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    })
    hostWindow.setMenuBarVisibility(false)
    hostWindow.on('closed', () => this.sessions.delete(sessionId))

    const session: BrowserSession = { hostWindow, tabs: new Map(), activeTabId: '', embedded: false }
    this.sessions.set(sessionId, session)
    return session
  }

  private emptyTabState(tabId: string): BrowserTabState {
    return { tabId, url: '', title: '新建标签页', loading: false, visible: false }
  }

  private createTab(session: BrowserSession, claimAsAgent = false): BrowserTab {
    const tabId = `tab-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    const { WebContentsView } = require('electron') as typeof import('electron')
    const view = new WebContentsView({
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        ...(session.partition ? { partition: session.partition } : {}),
      },
    })
    // 宿主窗口使用 contentView 承载多个标签；垂直切片这里每个 tab 都挂在 hostIndex 上。
    session.hostWindow.contentView.addChildView(view)
    this.setViewRect(session, view)

    const tab: BrowserTab = {
      tabId,
      view,
      state: this.emptyTabState(tabId),
      refs: new Map(),
      generation: 0,
      commandTail: Promise.resolve(),
      openedByAgent: claimAsAgent,
      lastActivityAt: Date.now(),
    }

    // 站外链接/新窗口：转成当前会话的新标签，不让新建不受管的 BrowserWindow。
    view.webContents.setWindowOpenHandler(({ url }) => {
      void this.openExternalLinkInTab(session, tab, url).catch(() => {
        console.warn('[工作台浏览] 新标签未能打开')
      })
      return { action: 'deny' }
    })

    if (session.embedded) this.protectPartition(view.webContents.session)
    const guard = (event: Electron.Event, url: string) => {
      if (!isBrowserDestination(url)) event.preventDefault()
    }
    view.webContents.on('will-redirect', guard)
    view.webContents.on('will-navigate', (event, url) => {
      this.invalidateTabDocument(tab)
      guard(event, url)
    })
    view.webContents.on('did-start-loading', () => { this.invalidateTabDocument(tab); this.updateTabState(session) })
    view.webContents.on('page-title-updated', () => this.updateTabState(session))
    view.webContents.on('did-navigate', () => { this.invalidateTabDocument(tab); this.updateTabState(session) })
    view.webContents.on('did-navigate-in-page', () => { this.invalidateTabDocument(tab); this.updateTabState(session) })
    view.webContents.on('destroyed', () => {
      if (session.tabs.has(tab.tabId)) session.tabs.delete(tab.tabId)
      if (session.activeTabId === tab.tabId) session.activeTabId = [...session.tabs.keys()][0] ?? ''
    })

    try { view.webContents.debugger.attach('1.3') } catch (error) {
      console.warn('[BrowserEngine] CDP attach 失败:', error)
    }

    session.tabs.set(tabId, tab)
    if (!session.activeTabId) session.activeTabId = tabId
    return tab
  }

  private setViewRect(session: BrowserSession, view: WebContentsView): void {
    const bounds = session.bounds ?? { ...session.hostWindow.getContentBounds(), x: 0, y: 0 }
    view.setBounds(bounds)
  }

  private updateTabState(session: BrowserSession): void {
    for (const tab of session.tabs.values()) {
      const url = tab.view.webContents.getURL()
      if (url) tab.state.url = url
      tab.state.title = tab.view.webContents.getTitle() || tab.state.title
      tab.state.visible = tab.tabId === session.activeTabId
    }
  }

  private invalidateTabDocument(tab: BrowserTab): void {
    tab.generation += 1
    tab.refs.clear()
  }

  private enqueueTab<T>(tab: BrowserTab, task: () => Promise<T>): Promise<T> {
    const run = tab.commandTail.then(task, task)
    tab.commandTail = run.then(() => undefined, () => undefined)
    return run
  }

  private async cdp(tab: BrowserTab, method: string, params?: Record<string, unknown>, timeoutMs?: number, signal?: AbortSignal): Promise<CdpResponse> {
    throwIfBrowserOperationAborted(signal)
    const debuggerClient = tab.view.webContents.debugger
    if (!debuggerClient.isAttached()) throw new Error('浏览器调试通道不可用。')
    try {
      return await withBrowserCdpTimeout(
        (() => debuggerClient.sendCommand(method, params)) as CdpCommandFn,
        method,
        timeoutMs,
        signal,
      ) as CdpResponse
    } catch (error) {
      // 超时则重连调试通道，避免命令卡住影响后续操作。
      if (error instanceof BrowserOperationAbortedError) throw error
      if (error instanceof Error && error.name === 'BrowserCdpTimeoutError') {
        console.error(`[BrowserEngine] CDP ${method} 超时，尝试重连调试通道。`)
        this.recoverDebugger(tab)
      }
      throw error
    }
  }

  private recoverDebugger(tab: BrowserTab): void {
    this.invalidateTabDocument(tab)
    const debuggerClient = tab.view.webContents.debugger
    try {
      if (debuggerClient.isAttached()) debuggerClient.detach()
      debuggerClient.attach('1.3')
      console.warn('[BrowserEngine] CDP 调试通道已重连。')
    } catch (error) {
      console.warn('[BrowserEngine] CDP 重连失败:', error)
    }
  }

  private assertCurrentDocument(tab: BrowserTab, generation: number): void {
    if (tab.generation !== generation) throw new Error('页面已变化或标签已关闭，请先重新观察。')
  }

  private hideAllTabsExcept(session: BrowserSession, targetTabId: string): void {
    session.viewEpoch = (session.viewEpoch ?? 0) + 1
    for (const tab of session.tabs.values()) {
      tab.view.setVisible(tab.tabId === targetTabId)
    }
  }

  /** 达到上限时回收最久未用的 Agent 标签，绝不关当前/工作标签。 */
  private reclaimExcessAgentTabs(session: BrowserSession): void {
    const candidates = [...session.tabs.values()]
      .filter((tab) => tab.openedByAgent && tab.tabId !== session.activeTabId)
      .sort((a, b) => a.lastActivityAt - b.lastActivityAt)
    while (session.tabs.size > MAX_BROWSER_TABS && candidates.length > 0) {
      const tab = candidates.shift()
      if (!tab || !session.tabs.has(tab.tabId)) continue
      this.disposeTab(session, tab)
    }
  }

  private disposeTab(session: BrowserSession, tab: BrowserTab): void {
    session.tabs.delete(tab.tabId)
    try { tab.view.webContents.close() } catch { /* 已销毁 */ }
    try { session.hostWindow.contentView.removeChildView(tab.view) } catch { /* 已销毁 */ }
  }

  // ---- 公开操作 ----

  /**
   * 新建 Agent 工作标签，并切换为可见（用户能看到接下来的操作）。
   */
  createNewTab(sessionId: string, url?: string, signal?: AbortSignal): BrowserTabState {
    const session = this.getOrCreateSession(sessionId)
    this.reclaimExcessAgentTabs(session)
    const tab = this.createTab(session, !session.embedded)
    session.activeTabId = tab.tabId
    this.hideAllTabsExcept(session, tab.tabId)
    if (url) void this.loadUrl(session, tab, url, signal).catch(() => {
      tab.state.title = '页面打开失败，请重新加载'
    })
    this.updateTabState(session)
    return { ...tab.state }
  }

  listTabs(sessionId: string): Array<BrowserTabState> {
    const session = this.getOrCreateSession(sessionId)
    return [...session.tabs.values()].map(tab => {
      const contents = tab.view.webContents
      return {
        ...tab.state,
        loading: contents.isLoading?.() ?? tab.state.loading,
        canGoBack: contents.navigationHistory?.canGoBack() ?? false,
        canGoForward: contents.navigationHistory?.canGoForward() ?? false,
      }
    })
  }

  travel(sessionId: string, action: 'back' | 'forward' | 'reload'): void {
    const session = this.sessions.get(sessionId)
    if (!session?.embedded) throw new Error('浏览器会话已关闭')
    const contents = this.getAgentTab(session).view.webContents
    const history = contents.navigationHistory
    if (action === 'reload') contents.reload()
    else if (action === 'back' && history.canGoBack()) history.goBack()
    else if (action === 'forward' && history.canGoForward()) history.goForward()
  }

  async selectTab(sessionId: string, tabId: string, signal?: AbortSignal): Promise<BrowserTabState> {
    const session = this.getOrCreateSession(sessionId)
    const tab = session.tabs.get(tabId)
    if (!tab) throw new Error(`未找到标签: ${tabId}`)
    tab.lastActivityAt = Date.now()
    session.activeTabId = tabId
    this.hideAllTabsExcept(session, tabId)
    this.updateTabState(session)
    return { ...tab.state }
  }

  async closeTab(sessionId: string, tabId: string, signal?: AbortSignal): Promise<void> {
    const session = this.getOrCreateSession(sessionId)
    const tab = session.tabs.get(tabId)
    if (!tab) return
    const wasActive = session.activeTabId === tabId
    this.disposeTab(session, tab)
    if (wasActive || !session.activeTabId || session.activeTabId === tabId) {
      session.activeTabId = [...session.tabs.keys()][0] ?? ''
      if (session.activeTabId) this.hideAllTabsExcept(session, session.activeTabId)
    }
    this.updateTabState(session)
  }

  private async loadUrl(session: BrowserSession, tab: BrowserTab, rawUrl: string, signal?: AbortSignal): Promise<void> {
    const url = assertSafeBrowserUrl(rawUrl)
    tab.lastActivityAt = Date.now()
    try {
      await this.cdp(tab, 'Page.navigate', { url })
    } catch (error) {
      throw error
    }
  }

  private getAgentTab(session: BrowserSession, tabId?: string): BrowserTab {
    if (tabId) {
      const tab = session.tabs.get(tabId)
      if (!tab) throw new Error('未找到指定标签。')
      return tab
    }
    const active = session.tabs.get(session.activeTabId)
    if (!active) throw new Error('当前会话没有可用标签。')
    return active
  }

  async navigate(sessionId: string, rawUrl: string, tabId?: string, signal?: AbortSignal): Promise<BrowserObservation> {
    const session = this.getOrCreateSession(sessionId)
    const tab = this.getAgentTab(session, tabId)
    return this.enqueueTab(tab, async () => {
      await this.loadUrl(session, tab, rawUrl, signal)
      this.updateTabState(session)
      return this.observeInternal(session, tab, undefined, signal)
    })
  }

  /**
   * 通过 CDP Accessibility.getFullAXTree 读取结构化元素列表，生成带代际的 ref。
   */
  async observe(sessionId: string, tabId?: string, requestedMaxElements?: number, signal?: AbortSignal): Promise<BrowserObservation> {
    const session = this.getOrCreateSession(sessionId)
    const tab = this.getAgentTab(session, tabId)
    return this.enqueueTab(tab, () => this.observeInternal(session, tab, requestedMaxElements, signal))
  }

  private async observeInternal(session: BrowserSession, tab: BrowserTab, requestedMaxElements?: number, signal?: AbortSignal): Promise<BrowserObservation> {
    throwIfBrowserOperationAborted(signal)
    const maxElements = resolveBrowserObserveMaxElements(requestedMaxElements)
    // 限制 AX 树深度避免整树序列化阻塞；垂直切片用固定深度 8。
    const response = await this.cdp(tab, 'Accessibility.getFullAXTree', { depth: 8 }, BROWSER_OBSERVE_TIMEOUT_MS, signal)
    const nodes = Array.isArray(response.nodes) ? response.nodes : []

    const candidates: BrowserAxCandidate[] = []
    for (const raw of nodes) {
      if (!raw || typeof raw !== 'object') continue
      const node = raw as Record<string, unknown>
      const backendNodeId = typeof node.backendDOMNodeId === 'number' ? node.backendDOMNodeId : 0
      const role = textValue(node.role)
      const name = textValue(node.name)
      const editable = isEditableAxNode(node)
      if (!backendNodeId || !role || (!name && !editable && !isCoreActionableRole(role))) continue
      candidates.push({ backendNodeId, role, name: name.slice(0, browserObservationNameLimit(role)), editable })
    }

    const selected = prioritizeBrowserObservationCandidates(candidates, maxElements)
    tab.generation += 1
    tab.refs.clear()
    const elements: BrowserObservation['elements'] = []
    for (const candidate of selected) {
      const ref = `r${tab.generation}-${elements.length + 1}`
      tab.refs.set(ref, {
        backendNodeId: candidate.backendNodeId,
        generation: tab.generation,
        label: candidate.name ? `${candidate.role}「${candidate.name.slice(0, 80)}」` : candidate.role,
        editable: candidate.editable,
      })
      elements.push({ ref, role: candidate.role, name: candidate.name, editable: candidate.editable })
    }
    this.updateTabState(session)
    return { tabId: tab.tabId, url: getWebUrl(tab), title: tab.state.title, generation: tab.generation, elements }
  }

  /**
   * 用 CDP Input.dispatchMouseEvent 做「真实」点击。
   */
  async click(sessionId: string, ref: string, tabId?: string, signal?: AbortSignal): Promise<BrowserObservation> {
    const session = this.getOrCreateSession(sessionId)
    const tab = this.getAgentTab(session, tabId)
    return this.enqueueTab(tab, async () => {
      const generation = tab.generation
      // 校验 ref 存在且代际有效；实际坐标由 centerForRef（内部也 resolveRef）取得。
      this.resolveRef(tab, ref)
      const { x, y } = await this.centerForRef(tab, ref, generation)
      this.assertCurrentDocument(tab, generation)
      await this.cdp(tab, 'Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 }, undefined, signal)
      this.assertCurrentDocument(tab, generation)
      await this.cdp(tab, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 }, undefined, signal)
      return this.observeInternal(session, tab, undefined, signal)
    })
  }

  /**
   * 用 CDP DOM.focus + Input.insertText 做「真实」填表（整段替换）。
   */
  async fill(sessionId: string, ref: string, text: string, tabId?: string, signal?: AbortSignal): Promise<BrowserObservation> {
    if (text.length > 10_000) throw new Error('单次输入不能超过 10000 个字符。')
    const session = this.getOrCreateSession(sessionId)
    const tab = this.getAgentTab(session, tabId)
    return this.enqueueTab(tab, async () => {
      const generation = tab.generation
      const target = this.resolveRef(tab, ref)
      if (!target.editable) throw new Error('目标元素不是可编辑字段，请重新观察。')
      await this.cdp(tab, 'DOM.scrollIntoViewIfNeeded', { backendNodeId: target.backendNodeId }, undefined, signal)
      this.assertCurrentDocument(tab, generation)
      await this.cdp(tab, 'DOM.focus', { backendNodeId: target.backendNodeId }, undefined, signal)
      this.assertCurrentDocument(tab, generation)
      // 平台相关的 select-all 修饰键：darwin=4(command), else=2(ctrl)
      const selectAllModifier = process.platform === 'darwin' ? 4 : 2
      await this.cdp(tab, 'Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', modifiers: selectAllModifier }, undefined, signal)
      this.assertCurrentDocument(tab, generation)
      await this.cdp(tab, 'Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', modifiers: selectAllModifier }, undefined, signal)
      this.assertCurrentDocument(tab, generation)
      await this.cdp(tab, 'Input.insertText', { text }, undefined, signal)
      return this.observeInternal(session, tab, undefined, signal)
    })
  }

  /**
   * Press：导航键走 Input.dispatchKeyEvent（带 windowsVirtualKeyCode），文本走 Input.insertText。
   */
  async press(sessionId: string, key: string, tabId?: string, signal?: AbortSignal): Promise<BrowserObservation> {
    const action = parseBrowserPressAction(key)
    const session = this.getOrCreateSession(sessionId)
    const tab = this.getAgentTab(session, tabId)
    return this.enqueueTab(tab, async () => {
      if (action.kind === 'key') {
        const keyEvent = { key: action.key, code: action.code, windowsVirtualKeyCode: action.windowsVirtualKeyCode }
        await this.cdp(tab, 'Input.dispatchKeyEvent', { type: 'rawKeyDown', ...keyEvent }, undefined, signal)
        await this.cdp(tab, 'Input.dispatchKeyEvent', { type: 'keyUp', ...keyEvent }, undefined, signal)
      } else {
        await this.cdp(tab, 'Input.insertText', { text: action.text }, undefined, signal)
      }
      return this.observeInternal(session, tab, undefined, signal)
    })
  }

  private resolveRef(tab: BrowserTab, ref: string): RefEntry {
    const entry = tab.refs.get(ref)
    if (!entry || entry.generation !== tab.generation) throw new Error('元素引用已失效，请先重新观察页面。')
    return entry
  }

  private async centerForRef(tab: BrowserTab, ref: string, generation: number): Promise<{ x: number; y: number }> {
    this.assertCurrentDocument(tab, generation)
    const { backendNodeId } = this.resolveRef(tab, ref)
    await this.cdp(tab, 'DOM.scrollIntoViewIfNeeded', { backendNodeId })
    this.assertCurrentDocument(tab, generation)
    const box = await this.cdp(tab, 'DOM.getBoxModel', { backendNodeId })
    this.assertCurrentDocument(tab, generation)
    const model = box.model as Record<string, unknown> | undefined
    const raw = Array.isArray(model?.content) ? model.content : []
    if (raw.length < 8 || !raw.every((v) => typeof v === 'number')) throw new Error('目标元素当前不可点击，请重新观察页面。')
    const quad = raw as number[]
    const x = (quad[0]! + quad[2]! + quad[4]! + quad[6]!) / 4
    const y = (quad[1]! + quad[3]! + quad[5]! + quad[7]!) / 4
    return { x, y }
  }

  /** 站外链接转为新 Agent 标签打开。 */
  private async openExternalLinkInTab(session: BrowserSession, sourceTab: BrowserTab, url: string): Promise<void> {
    if (!isBrowserDestination(url)) return
    if (session.embedded) {
      if (session.activeTabId !== sourceTab.tabId || this.pendingPopups.has(session)) return
      const generation = sourceTab.generation
      this.pendingPopups.add(session)
      try {
        const { dialog } = require('electron') as typeof import('electron')
        const result = await dialog.showMessageBox(session.hostWindow, {
          type: 'question', buttons: ['取消', '打开新标签'], defaultId: 0, cancelId: 0,
          message: '当前页面请求打开新标签', detail: new URL(url).origin,
        })
        if (result.response !== 1 || session.hostWindow.isDestroyed() || session.activeTabId !== sourceTab.tabId
          || session.tabs.get(sourceTab.tabId) !== sourceTab || generation !== sourceTab.generation) return
      } finally { this.pendingPopups.delete(session) }
    }
    const tab = this.createTab(session, !session.embedded)
    tab.generation = sourceTab.generation + 1
    session.activeTabId = tab.tabId
    this.hideAllTabsExcept(session, tab.tabId)
    await this.loadUrl(session, tab, url)
    this.updateTabState(session)
  }

  screenshot(sessionId: string, tabId?: string, signal?: AbortSignal): Promise<NativeImage> {
    const session = this.getOrCreateSession(sessionId)
    const tab = this.getAgentTab(session, tabId)
    throwIfBrowserOperationAborted(signal)
    return tab.view.webContents.capturePage()
  }

  /**
   * 滚动当前工作 tab。导航键无法滚动 SPA 内部容器时用于兜底。
   */
  async scroll(sessionId: string, direction: 'up' | 'down', amount: number, tabId?: string, signal?: AbortSignal): Promise<void> {
    const session = this.getOrCreateSession(sessionId)
    const tab = this.getAgentTab(session, tabId)
    const distance = clampScroll(browserNormalizeScrollAmount(amount)) * (direction === 'down' ? 1 : -1)
    return this.enqueueTab(tab, async () => {
      await this.cdp(tab, 'Runtime.evaluate', { expression: `window.scrollBy({ top: ${distance}, behavior: 'instant' })`, returnByValue: true }, undefined, signal)
    })
  }

  /**
   * DOM 快照：读取整页可见文本（保留给 WebBridgeSnapshot；Observe 走 AX）。
   */
  async snapshotDom(sessionId: string, tabId?: string, signal?: AbortSignal): Promise<{ url: string; title: string; text: string }> {
    const session = this.getOrCreateSession(sessionId)
    const tab = this.getAgentTab(session, tabId)
    return this.enqueueTab(tab, async () => {
      const expression = `JSON.stringify({ title: document.title, text: (document.body?.innerText || '').slice(0, 16000) })`
      const response = await this.cdp(tab, 'Runtime.evaluate', { expression, returnByValue: true }, undefined, signal)
      const result = response.result as Record<string, unknown> | undefined
      const value = result?.value
      let parsed: { title?: string; text?: string } = {}
      if (typeof value === 'string') { try { parsed = JSON.parse(value) as { title?: string; text?: string } } catch { parsed = {} } }
      return { url: getWebUrl(tab), title: parsed.title ?? tab.state.title, text: parsed.text ?? '' }
    })
  }

  private async readSnapshotDom(tab: BrowserTab, signal?: AbortSignal, includeSelection = false): Promise<{ url: string; title: string; text: string; truncated: boolean; fullLength: number; fullHash: string; selection: string; filters: string; login: boolean; labels: string[] }> {
    // 固定表达式只读取页面展示信息；全文指纹用于发现前段之外的异步变化，不用于安全校验。
    if (await hasSensitiveControls((method, params) => this.cdp(tab, method, params, undefined, signal))) {
      return { url: getWebUrl(tab), title: '', text: '', selection: '', filters: '', labels: [],
        login: true, truncated: false, fullLength: 0, fullHash: '' }
    }
    const expression = buildSnapshotDomExpression(includeSelection)
    const response = await this.cdp(tab, 'Runtime.evaluate', { expression, returnByValue: true }, undefined, signal)
    const result = response.result as Record<string, unknown> | undefined
    if (typeof result?.value !== 'string') throw new Error('当前页面无法读取快照。')
    const value = JSON.parse(result.value) as { url?: unknown; title?: unknown; text?: unknown; truncated?: unknown; fullLength?: unknown; fullHash?: unknown; selection?: unknown; filters?: unknown; login?: unknown; labels?: unknown }
    return {
      labels: Array.isArray(value.labels) ? value.labels.filter((s): s is string => typeof s === 'string').slice(0, 12) : [],
      url: typeof value.url === 'string' ? value.url : getWebUrl(tab),
      title: typeof value.title === 'string' ? value.title : tab.state.title,
      text: typeof value.text === 'string' ? value.text : '',
      truncated: value.truncated === true,
      filters: typeof value.filters === 'string' ? value.filters : '',
      login: value.login === true,
      selection: typeof value.selection === 'string' ? value.selection : '',
      fullLength: typeof value.fullLength === 'number' ? value.fullLength : 0,
      fullHash: typeof value.fullHash === 'string' ? value.fullHash : '',
    }
  }

  /** 只在用户明确框选时挂载一次性遮罩，不截屏，不读取表单值。 */
  async selectRegion(sessionId: string): Promise<{tabId: string; quote: string; generation: number}> {
    const session = this.sessions.get(sessionId)
    if (!session?.embedded) throw new Error('浏览器会话已关闭')
    const tab = this.getAgentTab(session)
    const generation = tab.generation
    tab.view.webContents.focus()
    const quote: unknown = await tab.view.webContents.executeJavaScriptInIsolatedWorld(447, [{ code: regionPicker }])
    if (generation !== tab.generation || session.activeTabId !== tab.tabId) throw new Error('框选时页面已变化')
    if (typeof quote !== 'string' || !quote) throw new Error('已取消框选或区域内没有可见文字')
    return { tabId: tab.tabId, quote, generation }
  }

  /** G45：对当前用户标签做双读一致性检查；同页变化最多重采一次。 */
  // 记录原生筛选控件的变更序号。控件值改回原值时，旧操作申请仍然失效。
  private async filterEpoch(tab:BrowserTab) {
    const contents=tab.view.webContents
    if (!contents.executeJavaScriptInIsolatedWorld) return undefined
    const epoch:unknown=await contents.executeJavaScriptInIsolatedWorld(447,[{code:buildRoomFilterEpochExpression()}])
    if (typeof epoch!=='string' || !epoch) throw new Error('无法确认筛选状态，请重新读取')
    return epoch
  }

  async captureSnapshot(sessionId: string, signal?: AbortSignal, includeSelection = false): Promise<{ tabId: string; snapshot: Snapshot; text: string; selection: string; url: string; title: string; generation: number; fullHash: string; login: boolean; viewEpoch: number; filterEpoch?: string; labels: string[] }> {
    const session = this.sessions.get(sessionId)
    if (!session) throw new Error('浏览器会话已关闭，请重新打开。')
    const tab = this.getAgentTab(session)
    return this.enqueueTab(tab, async () => {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const generation = tab.generation
        const viewEpoch = session.viewEpoch ?? 0
        const filterEpoch = session.embedded ? await this.filterEpoch(tab) : undefined
        const first = await this.readSnapshotDom(tab, signal, includeSelection)
        const capturedAt = Date.now()
        await new Promise(resolve => setTimeout(resolve, 40))
        const second = await this.readSnapshotDom(tab, signal, includeSelection)
        if (session.activeTabId !== tab.tabId || !session.tabs.has(tab.tabId)) throw new Error('活动标签已变化，请重新读取当前页')
        const unchanged = !filterEpoch || filterEpoch === await this.filterEpoch(tab)
        const consistent = unchanged && generation === tab.generation && viewEpoch === (session.viewEpoch ?? 0) && JSON.stringify(first.labels) === JSON.stringify(second.labels)
          && first.filters === second.filters && first.login === second.login
          && first.url === second.url && first.title === second.title && first.text === second.text
          && first.truncated === second.truncated && first.fullLength === second.fullLength && first.fullHash === second.fullHash
        if (includeSelection && (!consistent || first.selection !== second.selection)) throw new Error('页面或选区已变化，请重新选择证据')
        if (!consistent) continue

        const contentDigest = createHash('sha256').update(second.text).digest('hex')
        const version = createHash('sha256').update(JSON.stringify([second.url, second.title, contentDigest, second.fullHash])).digest('hex')
        return {
          tabId: tab.tabId,
          text: second.text,
          generation, viewEpoch, filterEpoch, labels: second.labels, login: second.login, selection: second.selection, url: second.url, title: second.title, fullHash: second.fullHash,
          snapshot: {
            snapshotId: randomUUID(),
            sourceId: `workbench:${sessionId}:${tab.tabId}`,
            capturedAt,
            version,
            filterDigest: createHash('sha256').update(JSON.stringify([second.url, second.filters])).digest('hex'),
            contentDigest,
            coverage: second.truncated ? 'partial' : 'complete',
            missingReasons: second.truncated ? ['正文超过 16000 字符，本次仅保留前段'] : [],
          },
        }
      }
      throw new Error('页面仍在变化，请在稳定后重新取样。')
    })
  }

  /** 只允许已预览的时间筛选。排队完成后再次检查活动标签、接管及页面版本。 */
  async applyRoomFilter(sessionId: string, page: Awaited<ReturnType<BrowserController['captureSnapshot']>>,
    filter: string, value: string, current: () => boolean): Promise<'cancelled' | 'verified' | 'unknown'> {
    const session = this.sessions.get(sessionId)
    const tab = session?.tabs.get(page.tabId)
    if (!session?.embedded || !tab || page.login || !page.filterEpoch) return 'cancelled'
    return this.enqueueTab(tab, async () => {
      const valid = () => this.sessions.get(sessionId) === session && session.activeTabId === tab.tabId &&
        tab.generation === page.generation && (session.viewEpoch ?? 0) === page.viewEpoch && current()
      if (!valid() || await hasSensitiveControls((method, params) => this.cdp(tab, method, params)) || !valid()) {
        return 'cancelled' as const
      }
      const result: unknown = await tab.view.webContents.executeJavaScriptInIsolatedWorld(447, [
        { code: buildRoomFilterExpression(page, filter, value) },
      ])
      if (result === 'cancelled') return 'cancelled' as const
      if (result !== 'verified' || !valid()) return 'unknown' as const
      await new Promise(resolve => setTimeout(resolve, 120))
      if (!valid()) return 'unknown' as const
      const after = await this.readSnapshotDom(tab)
      return valid() && !after.login && after.labels.includes(filter + '：' + value) ? 'verified' as const : 'unknown' as const
    })
  }

  /** 仅在调用方确认当前版本一致后定位并高亮唯一文本；不触发导航。 */
  async locateQuote(sessionId: string, tabId: string, quote: string, expected: PageFingerprint): Promise<'located' | 'changed'> {
    const session = this.sessions.get(sessionId)
    if (!session) throw new Error('浏览器会话已关闭。')
    const tab = session.tabs.get(tabId)
    if (!tab || session.activeTabId !== tabId) throw new Error('请先切换到证据所属标签。')
    return this.enqueueTab(tab, async () => {
      if (session.activeTabId !== tabId || !session.tabs.has(tabId)) throw new Error('活动标签已变化，请重新定位')
      if (await hasSensitiveControls((method, params) => this.cdp(tab, method, params))) return 'changed' as const
      if (this.sessions.get(sessionId) !== session || session.activeTabId !== tabId || session.tabs.get(tabId) !== tab) {
        return 'changed' as const
      }
      const expression = buildLocateQuoteExpression(quote, expected)
      const response = await this.cdp(tab, 'Runtime.evaluate', { expression, returnByValue: true })
      const result = response.result as Record<string, unknown> | undefined
      if (result?.value === 'changed') return 'changed' as const
      if (result?.value !== true) throw new Error('当前页面无法唯一定位该证据，请保留历史摘录并人工核对。')
      return 'located' as const
    })
  }

  /**
   * 向当前工作 tab 注入上传脚本（文件内容已由系统选择器取得，不落盘、不暴露路径）。
   */
  async setFileInput(sessionId: string, selector: string, files: Array<{ name: string; mimeType: string; base64: string; lastModified: number }>, tabId?: string, signal?: AbortSignal): Promise<void> {
    const session = this.getOrCreateSession(sessionId)
    const tab = this.getAgentTab(session, tabId)
    return this.enqueueTab(tab, async () => {
      const payload = JSON.stringify(files.map((f) => ({ name: f.name, type: f.mimeType, data: f.base64, lastModified: f.lastModified })))
      const script = buildUploadScript(selector, payload)
      const response = await this.cdp(tab, 'Runtime.evaluate', { expression: script, returnByValue: true }, undefined, signal)
      if (response.exceptionDetails) throw new Error('文件上传失败：未找到上传控件或写入失败')
    })
  }

  /**
   * 在当前页面上下文执行表达式并取回 JSON 值（垂直切片验证用途）。
   *
   * 注意：仅用于本地验证/受控脚本，生产接入时应受 browser-script-policy 约束，
   * 不执行页面文本或第三方提供的脚本。
   */
  async evaluateForTest(tabId: string, expression: string, signal?: AbortSignal): Promise<string | number | boolean | null> {
    for (const session of this.sessions.values()) {
      const tab = session.tabs.get(tabId)
      if (!tab) continue
      return this.enqueueTab(tab, async () => {
        const response = await this.cdp(tab, 'Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, undefined, signal)
        const result = response.result as Record<string, unknown> | undefined
        if (response.exceptionDetails) throw new Error('页面脚本执行失败')
        const value = result?.value
        if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' || value === null) return value
        return null
      })
    }
    throw new Error(`未找到标签: ${tabId}`)
  }

  /** 内嵌视图随布局重算边界；不会创建已关闭的会话。 */
  setBounds(sessionId: string, bounds: WorkbenchBrowserBounds): void {
    const session = this.sessions.get(sessionId)
    if (!session) return
    session.bounds = bounds
    for (const tab of session.tabs.values()) this.setViewRect(session, tab.view)
  }

  close(sessionId: string): void {
    const session = this.sessions.get(sessionId)
    if (!session) return
    session.detachHost?.()
    for (const tab of [...session.tabs.values()]) this.disposeTab(session, tab)
    // 内嵌模式只释放标签视图，绝不能误关承载工作台的宿主窗口。
    if (!session.embedded && !session.hostWindow.isDestroyed()) session.hostWindow.close()
    this.sessions.delete(sessionId)
  }
}

// ---- 辅助函数 ----

const snapshotControls = 'select,input[type="checkbox"],input[type="radio"],input[type="date"],input[type="month"],input[type="week"]'

/** 固定快照表达式：全文与选择控件共同形成变化指纹，不读取自由文本表单值。 */
export function buildSnapshotDomExpression(includeSelection = false): string {
  return `(() => {
    // 在开放组件和可见同源子页面中仅检查登录控件是否存在，不提取子页面内容。
    const hasLogin = () => {
      const roots = [document];
      const visible = node => node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden';
      for (const root of roots) {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if (node.localName === 'input' && (node.type === 'password'
            || node.matches('[autocomplete~="one-time-code" i],[autocomplete~="current-password" i],[autocomplete~="new-password" i]')) && visible(node)) return true;
          if (node.shadowRoot) roots.push(node.shadowRoot);
          if ((node.localName === 'iframe' || node.localName === 'frame') && visible(node)) {
            if (!node.contentDocument) return true;
            roots.push(node.contentDocument);
          }
        }
      }
      return false;
    };
    const full = document.body?.innerText || '';
    const selection = ${includeSelection} ? (window.getSelection()?.toString() || '').trim().slice(0, 1001) : '';
    const controls = [...document.querySelectorAll('${snapshotControls}')].map(element => {
      if (element.closest('[hidden],[aria-hidden="true"]')) return null;
      if (element instanceof HTMLSelectElement) return { kind: 'select', selected: [...element.selectedOptions].map(option => [option.index, option.value, option.label]) };
      if (['date', 'month', 'week'].includes(element.type)) {
        // 日期类控件仅参与本机版本和筛选摘要，不加入正文或可操作控件清单。
        if (!element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) || !element.getClientRects().length) return null;
        return { kind: element.type, value: element.value };
      }
      if (element.type === 'checkbox' || element.type === 'radio') return { kind: 'choice', value: element.value, checked: element.checked };
      return null;
    }).filter(Boolean);
    const state = full + '\\n' + JSON.stringify(controls);
    let hash = 2166136261;
    for (let index = 0; index < state.length; index += 1) hash = Math.imul(hash ^ state.charCodeAt(index), 16777619) >>> 0;
    return JSON.stringify({ url: location.href, title: document.title, text: full.slice(0, 16000), selection,
      labels: [...document.querySelectorAll('select[aria-label]')].filter(el => !el.multiple && !el.form && !el.matches(':disabled')
        && !el.closest('[hidden],[inert],[aria-hidden="true"]') && el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}) && el.getClientRects().length)
        .map(el => [el.getAttribute('aria-label'), el.selectedOptions[0]?.label])
        .filter(([k,v]) => /^(月份|日期|季度|年份|统计周期|地区|区域|渠道|分类|Month|Year|Quarter|Region|Channel|Category)$/i.test(k) && v && v.length <= 40)
        .map(([k,v]) => k + '：' + v),
      filters: JSON.stringify(controls),
      login: hasLogin(),
      truncated: full.length > 16000, fullLength: full.length, fullHash: hash.toString(16) });
  })()`
}

/** 仅在隔离世界中使用。监听事件，不收集控件值，不与页面脚本共享标记。 */
export function buildRoomFilterEpochExpression():string {
  return `(() => {
    if (!globalThis.__gravitasRoomControls) {
      const state = {id:${JSON.stringify(randomUUID())},revision:0};
      const changed = event => {
        if (event.target?.matches?.('${snapshotControls}')) state.revision++;
      };
      window.addEventListener('input',changed,true);
      window.addEventListener('change',changed,true);
      globalThis.__gravitasRoomControls=state;
    }
    const {id,revision}=globalThis.__gravitasRoomControls;
    return id + ':' + revision;
  })()`
}

export function buildRoomFilterExpression(page: PageFingerprint, filter: string, value: string): string {
  return `(() => {
    const now = JSON.parse(${buildSnapshotDomExpression()});
    const name = ${JSON.stringify(filter)}, next = ${JSON.stringify(value)};
    if (${JSON.stringify(page.filterEpoch)} !== ${buildRoomFilterEpochExpression()}) return 'cancelled';
    if (now.login || now.url !== ${JSON.stringify(page.url)} || now.title !== ${JSON.stringify(page.title)}
      || now.fullHash !== ${JSON.stringify(page.fullHash)} || !now.labels.some(s => s.startsWith(name + '：'))) return 'cancelled';
    const matches = [...document.querySelectorAll('select')].filter(s => s.getAttribute('aria-label') === name);
    const field = matches[0];
    if (matches.length !== 1 || field.form || field.multiple || field.closest('[hidden],[inert],[aria-hidden="true"]') || field.matches(':disabled') || !field.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})) return 'cancelled';
    const options = [...field.options].filter(o => o.label === next && !o.matches(':disabled') && !o.hidden);
    if (options.length !== 1 || options[0].selected) return 'cancelled';
    field.selectedIndex = options[0].index;
    field.dispatchEvent(new Event('change', {bubbles:true}));
    return field.isConnected && options[0].selected ? 'verified' : 'unknown';
  })()`
}

interface PageFingerprint { url: string; title: string; fullHash: string; filterEpoch?:string }

/** 在同一段同步脚本里重新核对页面及筛选状态，再定位可见唯一文本。 */
export function buildLocateQuoteExpression(quote: string, expected?: PageFingerprint): string {
  const guard = expected ? `
    const now = JSON.parse(${buildSnapshotDomExpression()});
    if (now.login || now.url !== ${JSON.stringify(expected.url)} || now.title !== ${JSON.stringify(expected.title)}
      || now.fullHash !== ${JSON.stringify(expected.fullHash)}) return 'changed';` : ''
  return `(() => {
    ${guard}
    const needle = ${JSON.stringify(quote)};
    if (!needle) return false;
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const nodes = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const element = node.parentElement;
      if (!element || element.closest('script,style,textarea,input,select,[contenteditable],[hidden],[aria-hidden="true"]')) continue;
      if (!element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
      const visibleRange = document.createRange();
      visibleRange.selectNodeContents(node);
      if (!visibleRange.getClientRects().length) continue;
      nodes.push(node);
    }
    const full = nodes.map(node => node.textContent || '').join('');
    const start = full.indexOf(needle);
    if (start < 0 || full.indexOf(needle, start + 1) >= 0) return false;
    let cursor = 0, startNode, startOffset = 0, endNode, endOffset = 0;
    const end = start + needle.length;
    for (const node of nodes) {
      const length = node.textContent.length;
      const next = cursor + length;
      if (!startNode && start >= cursor && start < next) { startNode = node; startOffset = start - cursor; }
      if (startNode && end > cursor && end <= next) { endNode = node; endOffset = end - cursor; break; }
      cursor = next;
    }
    if (!startNode || !endNode) return false;
    const range = document.createRange();
    range.setStart(startNode, startOffset); range.setEnd(endNode, endOffset);
    // 节点串联可能跨过换行或被排除的文字，浏览器实际呈现的范围也必须相同。
    if (range.toString() !== needle || !document.body.innerText.includes(needle)) return false;
    const selection = window.getSelection(); if (!selection) return false;
    selection.removeAllRanges(); selection.addRange(range);
    if (selection.toString() !== needle) { selection.removeAllRanges(); return false; }
    startNode.parentElement?.scrollIntoView({ block: 'center' });
    return true;
  })()`
}

function textValue(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (value && typeof value === 'object' && 'value' in value && typeof (value as Record<string, unknown>).value === 'string') {
    return (value as Record<string, unknown>).value as string
  }
  return ''
}

function isEditableAxNode(ax: Record<string, unknown>): boolean {
  const role = textValue(ax.role).toLowerCase()
  if (role === 'textbox' || role === 'searchbox') return true
  // Chromium 把 contenteditable 表示为 editable=true，也可能是 token: richtext/plaintext。
  const properties = Array.isArray(ax.properties) ? ax.properties : []
  return properties.some((property) => {
    if (!property || typeof property !== 'object') return false
    const record = property as Record<string, unknown>
    if (record.name !== 'editable' || !record.value || typeof record.value !== 'object') return false
    const value = (record.value as Record<string, unknown>).value
    return value === true || (typeof value === 'string' && value !== '' && value !== 'false')
  })
}

const CORE_ACTIONABLE_ROLES = new Set(['button', 'textbox', 'link', 'checkbox', 'combobox'])

function isCoreActionableRole(role: string): boolean {
  return CORE_ACTIONABLE_ROLES.has(role.toLowerCase())
}

function getWebUrl(tab: BrowserTab): string {
  try { return tab.view.webContents.getURL() } catch { return '' }
}

function clampScroll(value: number): number { return Math.min(Math.max(value, -2000), 2000) }
function browserNormalizeScrollAmount(amount: number): number { return Math.min(Math.max(amount, 100), 2000) }

/** 生成把文件注入到指定 file input 的脚本；data 按 base64 传，避免把路径/内容当代码执行。 */
function buildUploadScript(selector: string, payloadJson: string): string {
  return `(() => {
    const selector = ${JSON.stringify(selector)};
    const input = document.querySelector(selector);
    if (!(input instanceof HTMLInputElement) || input.type !== 'file') throw new Error('未找到文件上传控件');
    const uploads = ${payloadJson};
    if (!input.multiple && uploads.length > 1) throw new Error('目标上传控件仅支持单个文件');
    const transfer = new DataTransfer();
    for (const u of uploads) {
      const bytes = Uint8Array.from(atob(u.data), (c) => c.charCodeAt(0));
      transfer.items.add(new File([bytes], u.name, { type: u.type, lastModified: u.lastModified }));
    }
    input.files = transfer.files;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`
}

export const browserController = new BrowserController()
