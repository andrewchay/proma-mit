/**
 * G44 工作台浏览器宿主服务。
 * 只暴露打开、导航、标签与布局操作；不向渲染层开放 CDP、页面脚本或桌面条目。
 */
import { createHash, randomUUID } from 'node:crypto'
import type { IpcMainInvokeEvent } from 'electron'
import type { WorkbenchBrowserBounds, WorkbenchBrowserOpenInput, WorkbenchBrowserSessionState } from '@gravitas/shared'
import { getAgentWorkspace } from './agent-workspace-manager'
import { browserController } from './browser-engine/browser-controller'
import { assertSafeBrowserUrl } from './browser-engine/browser-policy'

/** 每个会话只能由创建它的 WebContents 操作。 */
const owners = new Map<string, number>()

export function workbenchBrowserPartition(workspaceId: string, accountRef?: string): string {
  if (!workspaceId.trim()) throw new Error('工作区不能为空')
  if (accountRef !== undefined && !accountRef.trim()) throw new Error('账户引用不能为空')
  // 首阶段使用内存分区，不持久化登录态；同一工作区与账户可恢复，不同组合隔离。
  const digest = createHash('sha256').update(JSON.stringify([workspaceId, accountRef ?? 'default'])).digest('hex').slice(0, 24)
  return `gravitas-workbench-${digest}`
}

export function normalizeWorkbenchBrowserUrl(rawUrl: string): string {
  const url = new URL(assertSafeBrowserUrl(rawUrl))
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('工作台浏览器只支持 HTTP 或 HTTPS 地址')
  return url.toString()
}

function normalizeBounds(bounds: WorkbenchBrowserBounds): WorkbenchBrowserBounds {
  const values = [bounds?.x, bounds?.y, bounds?.width, bounds?.height]
  if (values.some(value => typeof value !== 'number' || !Number.isFinite(value))) throw new Error('浏览器区域尺寸无效')
  const normalized = {
    x: Math.round(bounds.x), y: Math.round(bounds.y),
    width: Math.round(bounds.width), height: Math.round(bounds.height),
  }
  if (normalized.width < 0 || normalized.height < 0 || normalized.width > 10_000 || normalized.height > 10_000) {
    throw new Error('浏览器区域尺寸超出范围')
  }
  return normalized
}

function assertOwner(event: IpcMainInvokeEvent, sessionId: string): void {
  if (!sessionId || owners.get(sessionId) !== event.sender.id) throw new Error('无权操作该浏览器会话')
}

function state(sessionId: string): WorkbenchBrowserSessionState {
  return { sessionId, tabs: browserController.listTabs(sessionId) }
}

export async function openWorkbenchBrowser(
  event: IpcMainInvokeEvent,
  input: WorkbenchBrowserOpenInput,
): Promise<WorkbenchBrowserSessionState> {
  if (!input || typeof input !== 'object' || !getAgentWorkspace(input.workspaceId)) throw new Error('工作区不可用')
  const { BrowserWindow } = require('electron') as typeof import('electron')
  const hostWindow = BrowserWindow.fromWebContents(event.sender)
  if (!hostWindow || hostWindow.isDestroyed()) throw new Error('当前窗口无法承载浏览器')

  const sessionId = randomUUID()
  const partition = workbenchBrowserPartition(input.workspaceId, input.accountRef)
  const bounds = normalizeBounds(input.bounds)
  browserController.attachHost(sessionId, hostWindow, { partition, bounds })
  owners.set(sessionId, event.sender.id)
  hostWindow.once('closed', () => owners.delete(sessionId))
  try {
    browserController.createNewTab(sessionId, input.url ? normalizeWorkbenchBrowserUrl(input.url) : undefined)
    return state(sessionId)
  } catch (error) {
    browserController.close(sessionId)
    owners.delete(sessionId)
    throw error
  }
}

export async function navigateWorkbenchBrowser(event: IpcMainInvokeEvent, sessionId: string, url: string): Promise<WorkbenchBrowserSessionState> {
  assertOwner(event, sessionId)
  await browserController.navigate(sessionId, normalizeWorkbenchBrowserUrl(url))
  return state(sessionId)
}

export function createWorkbenchBrowserTab(event: IpcMainInvokeEvent, sessionId: string, url?: string): WorkbenchBrowserSessionState {
  assertOwner(event, sessionId)
  browserController.createNewTab(sessionId, url ? normalizeWorkbenchBrowserUrl(url) : undefined)
  return state(sessionId)
}

export async function selectWorkbenchBrowserTab(event: IpcMainInvokeEvent, sessionId: string, tabId: string): Promise<WorkbenchBrowserSessionState> {
  assertOwner(event, sessionId)
  await browserController.selectTab(sessionId, tabId)
  return state(sessionId)
}

export async function closeWorkbenchBrowserTab(event: IpcMainInvokeEvent, sessionId: string, tabId: string): Promise<WorkbenchBrowserSessionState> {
  assertOwner(event, sessionId)
  await browserController.closeTab(sessionId, tabId)
  return state(sessionId)
}

export async function captureWorkbenchBrowserSnapshot(event: IpcMainInvokeEvent, sessionId: string) {
  assertOwner(event, sessionId)
  return browserController.captureSnapshot(sessionId)
}

export function setWorkbenchBrowserBounds(event: IpcMainInvokeEvent, sessionId: string, bounds: WorkbenchBrowserBounds): void {
  assertOwner(event, sessionId)
  browserController.setBounds(sessionId, normalizeBounds(bounds))
}

export function closeWorkbenchBrowser(event: IpcMainInvokeEvent, sessionId: string): void {
  assertOwner(event, sessionId)
  browserController.close(sessionId)
  owners.delete(sessionId)
}
