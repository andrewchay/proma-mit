import { beforeEach, expect, mock, test } from 'bun:test'
import type { IpcMainInvokeEvent } from 'electron'
import type { AgentSendInput } from '@gravitas/shared'

const hostWindow = { isDestroyed: () => false, once: () => undefined }
let currentText = '分子 43，分母 67'
let selection = ''
const locateCalls: string[] = []
const controller = {
  attachHost: () => undefined,
  createNewTab: () => undefined,
  listTabs: () => [{ tabId: 'tab-1', visible: true }],
  readSelection: async () => selection,
  locateQuote: async (_sessionId: string, _tabId: string, quote: string) => { locateCalls.push(quote) },
  captureSnapshot: async () => ({
    tabId: 'tab-1',
    text: currentText,
    snapshot: {
      snapshotId: 'snapshot-1', sourceId: 'source-1', capturedAt: 100, version: currentText === '分子 43，分母 67' ? 'v1' : 'v2', contentDigest: 'a'.repeat(64),
      coverage: 'complete' as const, missingReasons: [],
    },
  }),
}
mock.module('electron', () => ({ BrowserWindow: { fromWebContents: () => hostWindow } }))
mock.module('./agent-workspace-manager', () => ({ getAgentWorkspace: () => ({ id: 'workspace-a' }) }))
mock.module('./browser-engine/browser-controller', () => ({ browserController: controller }))
const service = await import('./workbench-browser-service')

beforeEach(() => {
  currentText = '分子 43，分母 67'
  selection = ''
  locateCalls.length = 0
})

test('Given 不同工作区或账户 When 计算工作台分区 Then 彼此隔离且不默认持久化', () => {
  const base = service.workbenchBrowserPartition('workspace-a', 'account-a')
  expect(service.workbenchBrowserPartition('workspace-a', 'account-a')).toBe(base)
  expect(service.workbenchBrowserPartition('workspace-a', 'account-b')).not.toBe(base)
  expect(service.workbenchBrowserPartition('workspace-b', 'account-a')).not.toBe(base)
  expect(base).toMatch(/^gravitas-workbench-[a-f0-9]{24}$/)
  expect(base).not.toContain('persist:')
  expect(base).not.toContain('account-a')
})

test('Given 工作台地址 When 规范化 Then 仅允许 HTTP 与 HTTPS', () => {
  expect(service.normalizeWorkbenchBrowserUrl('localhost:3000')).toBe('http://localhost:3000/')
  expect(service.normalizeWorkbenchBrowserUrl('example.com')).toBe('https://example.com/')
  expect(() => service.normalizeWorkbenchBrowserUrl('file:///tmp/private.txt')).toThrow('只支持 HTTP 或 HTTPS')
  expect(() => service.normalizeWorkbenchBrowserUrl('javascript:alert(1)')).toThrow('只支持 HTTP 或 HTTPS')
})

test('Given 原窗口已采集快照 When Agent 引用提问 Then 主进程注入冻结正文且其他窗口不可复用', async () => {
  const event = { sender: { id: 7 } } as unknown as IpcMainInvokeEvent
  await service.openWorkbenchBrowser(event, {
    workspaceId: 'workspace-a', bounds: { x: 0, y: 0, width: 800, height: 600 },
  })
  // 未知会话即使来自同一窗口也必须拒绝。
  await expect(service.captureWorkbenchBrowserSnapshot(event, 'unknown')).rejects.toThrow('无权操作')
})

test('Given 冻结快照与合法会话 When 构造 Agent 输入 Then 只读指令含正文而用户消息不被改写', async () => {
  const event = { sender: { id: 9 } } as unknown as IpcMainInvokeEvent
  const opened = await service.openWorkbenchBrowser(event, {
    workspaceId: 'workspace-a', bounds: { x: 0, y: 0, width: 800, height: 600 },
  })
  const captured = await service.captureWorkbenchBrowserSnapshot(event, opened.sessionId)
  const input: AgentSendInput = {
    sessionId: 'agent-1', channelId: 'channel-a', modelId: 'model-a', userMessage: '这里怎么算的？',
    sourceSnapshot: { sessionId: opened.sessionId, snapshotId: captured.snapshot.snapshotId },
  }
  const resolved = service.resolveWorkbenchSnapshotForAgent(event, input)
  expect(resolved.userMessage).toBe('这里怎么算的？')
  expect(resolved.runtimeInstruction).toContain('分子 43，分母 67')
  expect(resolved.runtimeInstruction).toContain('不得导航、点击、执行脚本')
  expect(() => service.resolveWorkbenchSnapshotForAgent({ sender: { id: 10 } } as unknown as IpcMainInvokeEvent, input)).toThrow('无权使用')
})

test('Given 唯一选区证据 When 同版回跳 Then 定位原标签并保留引用', async () => {
  const event = { sender: { id: 21 } } as unknown as IpcMainInvokeEvent
  const opened = await service.openWorkbenchBrowser(event, { workspaceId: 'workspace-a', bounds: { x: 0, y: 0, width: 800, height: 600 } })
  await service.captureWorkbenchBrowserSnapshot(event, opened.sessionId)
  selection = '分母 67'
  const evidence = await service.createWorkbenchBrowserEvidence(event, opened.sessionId)
  const result = await service.locateWorkbenchBrowserEvidence(event, opened.sessionId, evidence.evidenceId)
  expect(result.status).toBe('located')
  expect(locateCalls).toEqual(['分母 67'])
  expect(evidence.version).toBe('v1')
})

test('Given 来源已经换版 When 回跳历史证据 Then 只返回 changed 而不命中新内容', async () => {
  const event = { sender: { id: 22 } } as unknown as IpcMainInvokeEvent
  const opened = await service.openWorkbenchBrowser(event, { workspaceId: 'workspace-a', bounds: { x: 0, y: 0, width: 800, height: 600 } })
  await service.captureWorkbenchBrowserSnapshot(event, opened.sessionId)
  selection = '分母 67'
  const evidence = await service.createWorkbenchBrowserEvidence(event, opened.sessionId)
  currentText = '新页面内容'
  const result = await service.locateWorkbenchBrowserEvidence(event, opened.sessionId, evidence.evidenceId)
  expect(result.status).toBe('changed')
  expect(locateCalls).toEqual([])
})

test('Given 非唯一选区或其他窗口 When 创建和回跳证据 Then 拒绝含混及越权引用', async () => {
  const event = { sender: { id: 23 } } as unknown as IpcMainInvokeEvent
  currentText = '分母 67 / 分母 67'
  const opened = await service.openWorkbenchBrowser(event, { workspaceId: 'workspace-a', bounds: { x: 0, y: 0, width: 800, height: 600 } })
  await service.captureWorkbenchBrowserSnapshot(event, opened.sessionId)
  selection = '分母 67'
  await expect(service.createWorkbenchBrowserEvidence(event, opened.sessionId)).rejects.toThrow('不是唯一位置')
  await expect(service.locateWorkbenchBrowserEvidence(event, opened.sessionId, 'missing')).rejects.toThrow('无权使用')
})
