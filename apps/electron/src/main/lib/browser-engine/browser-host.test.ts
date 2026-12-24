import { beforeEach, expect, mock, test } from 'bun:test'
import type { BrowserWindow } from 'electron'

interface FakeViewOptions { webPreferences?: { partition?: string } }

class FakeWebContents {
  readonly debugger = { attach: () => undefined }
  closed = false
  private handlers = new Map<string, () => void>()
  setWindowOpenHandler(): void {}
  on(event: string, handler: () => void): void { this.handlers.set(event, handler) }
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

mock.module('electron', () => ({ BrowserWindow: FakeBrowserWindow, WebContentsView: FakeWebContentsView }))
const { BrowserController } = await import('./browser-controller')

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
