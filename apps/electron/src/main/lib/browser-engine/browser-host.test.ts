import { beforeEach, expect, mock, test } from 'bun:test'
import type { BrowserWindow } from 'electron'

interface FakeViewOptions { webPreferences?: { partition?: string } }

class FakeWebContents {
  snapshotValues: Array<{ url: string; title: string; text: string; truncated: boolean; fullLength?: number; fullHash?: string; selection?: string }> = []
  lastExpression = ''
  locateExpression?: string
  readonly debugger = {
    attach: () => undefined,
    isAttached: () => true,
    sendCommand: (_method: string, params?: { expression?: string }) => {
      if (_method === 'DOM.performSearch') return Promise.resolve({ searchId: 'fixture', resultCount: 0 })
      if (_method.startsWith('DOM.')) return Promise.resolve({})
      if (params?.expression) this.lastExpression = params.expression
      // 快照登录检查也会遍历 DOM。仅对本例明确指定的定位脚本返回高亮结果。
      if (this.locateExpression && params?.expression === this.locateExpression) return Promise.resolve({ result: { value: true } })
      const value = this.snapshotValues.length > 1 ? this.snapshotValues.shift()! : this.snapshotValues[0]
      return Promise.resolve({ result: { value: value ? JSON.stringify(value) : undefined } })
    },
  }
  closed = false
  private handlers = new Map<string, () => void>()
  openWindow?: (input: { url: string }) => unknown
  session = {
    setPermissionCheckHandler: mock((_handler: () => boolean) => undefined),
    setPermissionRequestHandler: mock(() => undefined),
    setDevicePermissionHandler: mock(() => undefined),
    on: mock((_event: string, _handler: (event: { preventDefault(): void }) => void) => undefined),
  }
  setWindowOpenHandler(handler: (input: { url: string }) => unknown): void { this.openWindow = handler }
  on(event: string, handler: () => void): void { this.handlers.set(event, handler) }
  prevented(event: string, url: string): boolean {
    let denied = false
    const handler = this.handlers.get(event)
    if (!handler) throw new Error("未注册导航检查")
    Reflect.apply(handler, this, [{ preventDefault: () => { denied = true } }, url])
    return denied
  }
  close(): void { this.closed = true; this.handlers.get('destroyed')?.() }
  getURL(): string { return '' }
  getTitle(): string { return '' }
}

class FakeWebContentsView {
  static instances: FakeWebContentsView[] = []
  readonly webContents = new FakeWebContents()
  bounds: unknown
  visible = false
  constructor(readonly options: FakeViewOptions) { FakeWebContentsView.instances.push(this) }
  setBounds(bounds: unknown): void { this.bounds = bounds }
  setVisible(visible: boolean): void { this.visible = visible }
}

class FakeBrowserWindow {
  static instances: FakeBrowserWindow[] = []
  readonly contentView = { addChildView: () => undefined, removeChildView: () => undefined }
  destroyed = false
  private closedHandler?: () => void
  constructor() { FakeBrowserWindow.instances.push(this) }
  setMenuBarVisibility(): void {}
  show(): void {}
  isDestroyed(): boolean { return this.destroyed }
  once(event: string, handler: () => void): void { if (event === 'closed') this.closedHandler = handler }
  on(event: string, handler: () => void): void { this.once(event, handler) }
  close(): void { this.destroyed = true; this.closedHandler?.() }
  getContentBounds(): { x: number; y: number; width: number; height: number } { return { x: 0, y: 0, width: 1200, height: 800 } }
}

const question = mock(async () => ({ response: 0 }))
mock.module('electron', () => ({ dialog: { showMessageBox: question }, BrowserWindow: FakeBrowserWindow, WebContentsView: FakeWebContentsView }))
const { BrowserController, buildLocateQuoteExpression } = await import('./browser-controller')

beforeEach(() => {
  FakeWebContentsView.instances = []
  FakeBrowserWindow.instances = []
})

test('Given 内嵌工作台宿主 When 创建、调整并关闭标签 Then 使用指定分区且不误关主窗口', () => {
  const controller = new BrowserController()
  const host = new FakeBrowserWindow()
  controller.attachHost('embedded', host as unknown as BrowserWindow, {
    partition: 'gravitas-workbench-a', bounds: { x: 20, y: 30, width: 800, height: 500 },
  })
  controller.createNewTab('embedded')
  const view = FakeWebContentsView.instances[0]!
  expect(view.options.webPreferences?.partition).toBe('gravitas-workbench-a')
  expect(view.bounds).toEqual({ x: 20, y: 30, width: 800, height: 500 })

  controller.setBounds('embedded', { x: 40, y: 50, width: 600, height: 400 })
  expect(view.bounds).toEqual({ x: 40, y: 50, width: 600, height: 400 })
  controller.close('embedded')
  expect(view.webContents.closed).toBe(true)
  expect(host.isDestroyed()).toBe(false)
})

test('Given 旧 Agent 独立窗口 When 关闭会话 Then 保持原有宿主窗口释放行为', () => {
  const controller = new BrowserController()
  controller.createNewTab('legacy-agent')
  const host = FakeBrowserWindow.instances[0]!
  expect(FakeWebContentsView.instances[0]!.options.webPreferences?.partition).toBeUndefined()
  controller.close('legacy-agent')
  expect(host.isDestroyed()).toBe(true)
})

test('Given 已附着会话 When 更换宿主或分区 Then 拒绝混用', () => {
  const controller = new BrowserController()
  const host = new FakeBrowserWindow()
  controller.attachHost('stable', host as unknown as BrowserWindow, { partition: 'partition-a' })
  expect(() => controller.attachHost('stable', host as unknown as BrowserWindow, { partition: 'partition-b' })).toThrow('分区不一致')
})

test('Given 当前用户标签内容稳定 When 读取快照 Then 双读一致并生成同内容同版本', async () => {
  const controller = new BrowserController()
  const host = new FakeBrowserWindow()
  controller.attachHost('capture', host as unknown as BrowserWindow, { partition: 'partition-capture' })
  controller.createNewTab('capture')
  FakeWebContentsView.instances[0]!.webContents.snapshotValues = [
    { url: 'https://example.com/?filter=a', title: '看板', text: '64.2%', truncated: false },
  ]
  const first = await controller.captureSnapshot('capture')
  const second = await controller.captureSnapshot('capture')
  expect(first.snapshot.coverage).toBe('complete')
  expect(first.snapshot.sourceId).toContain('capture')
  expect(first.snapshot.version).toBe(second.snapshot.version)
  expect(first.snapshot.contentDigest).toMatch(/^[a-f0-9]{64}$/)
})

test('Given 页面连续异步变化 When 两次双读仍不一致 Then 拒绝返回快照', async () => {
  const controller = new BrowserController()
  const host = new FakeBrowserWindow()
  controller.attachHost('changing', host as unknown as BrowserWindow, { partition: 'partition-changing' })
  controller.createNewTab('changing')
  FakeWebContentsView.instances[0]!.webContents.snapshotValues = [
    { url: 'https://example.com/', title: '看板', text: 'A', truncated: false },
    { url: 'https://example.com/', title: '看板', text: 'B', truncated: false },
    { url: 'https://example.com/', title: '看板', text: 'C', truncated: false },
    { url: 'https://example.com/', title: '看板', text: 'D', truncated: false },
  ]
  await expect(controller.captureSnapshot('changing')).rejects.toThrow('页面仍在变化')
})

test('Given G47 实际回跳表达式 When 交给 JavaScript 解析器 Then 不包含 TypeScript 语法', async () => {
  const controller = new BrowserController()
  const host = new FakeBrowserWindow()
  controller.attachHost('syntax', host as unknown as BrowserWindow, { partition: 'partition-syntax' })
  const tab = controller.createNewTab('syntax')
  const expected = { url: 'https://example.com/', title: '原页', fullHash: 'abc' }
  FakeWebContentsView.instances[0]!.webContents.locateExpression = buildLocateQuoteExpression('证据', expected)
  expect(await controller.locateQuote('syntax', tab.tabId, '证据', expected)).toBe('located')
  const expression = FakeWebContentsView.instances[0]!.webContents.lastExpression
  expect(expression).toContain('createTreeWalker')
  expect(() => new Function(expression)).not.toThrow()
  expect(expression).not.toContain('matches[0]!')
})

test('Given 内嵌用户标签超过旧回收阈值 When 创建标签 Then 不按 Agent 标签自动回收', () => {
  const controller = new BrowserController()
  const host = new FakeBrowserWindow()
  controller.attachHost('user-tabs', host as unknown as BrowserWindow, { partition: 'partition-user' })
  for (let index = 0; index < 21; index += 1) controller.createNewTab('user-tabs')
  expect(controller.listTabs('user-tabs')).toHaveLength(21)
})

test('Given 截断前正文相同但全文指纹变化 When 双读 Then 仍识别为不稳定页面', async () => {
  const controller = new BrowserController()
  const host = new FakeBrowserWindow()
  controller.attachHost('full-hash', host as unknown as BrowserWindow, { partition: 'partition-full-hash' })
  controller.createNewTab('full-hash')
  FakeWebContentsView.instances[0]!.webContents.snapshotValues = [
    { url: 'https://example.com/', title: '看板', text: '相同前段', truncated: true, fullLength: 20000, fullHash: 'hash-a' },
    { url: 'https://example.com/', title: '看板', text: '相同前段', truncated: true, fullLength: 20000, fullHash: 'hash-b' },
    { url: 'https://example.com/', title: '看板', text: '相同前段', truncated: true, fullLength: 20000, fullHash: 'hash-c' },
    { url: 'https://example.com/', title: '看板', text: '相同前段', truncated: true, fullLength: 20000, fullHash: 'hash-d' },
  ]
  await expect(controller.captureSnapshot('full-hash')).rejects.toThrow('页面仍在变化')
})

test('同一页面双读之间选区改变时拒绝保存', async () => {
  const controller = new BrowserController()
  controller.attachHost('selection', new FakeBrowserWindow() as unknown as BrowserWindow, { partition: 'selection' })
  controller.createNewTab('selection')
  const page = { url: 'https://example.com/', title: '月份', text: '一月 二月', truncated: false }
  FakeWebContentsView.instances[0]!.webContents.snapshotValues = [
    { ...page, selection: '一月' }, { ...page, selection: '二月' },
  ]
  await expect(controller.captureSnapshot('selection', undefined, true)).rejects.toThrow('选区已变化')
})

test('Given 内嵌浏览 When 页面申请设备、下载或弹出外部页面 Then 默认拒绝且不影响普通 Agent', async () => {
  const controller = new BrowserController()
  controller.attachHost('g44', new FakeBrowserWindow() as unknown as BrowserWindow, { partition: 'isolated' })
  controller.createNewTab('g44')
  const contents = FakeWebContentsView.instances[0]!.webContents
  expect(contents.session.setPermissionCheckHandler.mock.calls[0]![0]()).toBe(false)
  expect(contents.session.setDevicePermissionHandler).toHaveBeenCalledTimes(1)
  const preventDefault = mock(() => undefined)
  contents.session.on.mock.calls[0]![1]({ preventDefault })
  expect(preventDefault).toHaveBeenCalledTimes(1)
  expect(contents.openWindow?.({ url: 'file:///tmp/fixture' })).toEqual({ action: 'deny' })
  expect(question).not.toHaveBeenCalled()
  contents.openWindow?.({ url: 'https://example.org/?private=hidden' })
  contents.openWindow?.({ url: 'https://example.org/other' })
  await Bun.sleep(0)
  expect(question).toHaveBeenCalledTimes(1)
  expect(controller.listTabs('g44')).toHaveLength(1)
  controller.close('g44')
})

test('独立和内嵌窗口共用协议限制，跳转和重定向均不能离开 HTTP(S)', () => {
  const controller = new BrowserController()
  controller.createNewTab('standalone')
  controller.attachHost('embedded', new FakeBrowserWindow() as unknown as BrowserWindow, { partition: 'fixture' })
  controller.createNewTab('embedded')
  for (const view of FakeWebContentsView.instances) {
    for (const event of ['will-redirect', 'will-navigate']) {
      expect(view.webContents.prevented(event, 'file:///tmp/test')).toBe(true)
      expect(view.webContents.prevented(event, 'https://example.com')).toBe(false)
    }
  }
  expect(FakeWebContentsView.instances.length).toBeGreaterThanOrEqual(2)
})
