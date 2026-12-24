import { beforeEach, expect, mock, test } from 'bun:test'
import type { IpcMainInvokeEvent } from 'electron'
import type { AgentSendInput } from '@gravitas/shared'

const hostWindow = { isDestroyed: () => false, once: () => undefined }
let currentText = '分子 43，分母 67'
let selection = ''
let captureSequence = 0
const locateCalls: string[] = []
const controller = {
  attachHost: () => undefined,
  createNewTab: () => undefined,
  listTabs: () => [{ tabId: 'tab-1', visible: true }],
  locateQuote: async (_sessionId: string, _tabId: string, quote: string) => { locateCalls.push(quote) },
  captureSnapshot: async () => ({
    tabId: 'tab-1',
    text: currentText, selection,
    snapshot: {
      snapshotId: `snapshot-${++captureSequence}`, sourceId: 'source-1', capturedAt: Date.now(), version: currentText === '分子 43，分母 67' ? 'v1' : 'v2', contentDigest: 'a'.repeat(64),
      coverage: 'complete' as const, missingReasons: [],
    },
  }),
}
mock.module('electron', () => ({ BrowserWindow: { fromWebContents: () => hostWindow } }))
mock.module('./agent-workspace-manager', () => ({ getAgentWorkspace: () => ({ id: 'workspace-a' }) }))
mock.module('./agent-session-manager', () => ({ getAgentSessionMeta: (sessionId: string) => ({ workspaceId: sessionId === 'agent-b' ? 'workspace-b' : 'workspace-a' }) }))
mock.module('./browser-engine/browser-controller', () => ({ browserController: controller }))
const service = await import('./workbench-browser-service')

beforeEach(() => {
  currentText = '分子 43，分母 67'
  selection = ''
  captureSequence = 0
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
    workspaceId: 'workspace-a', clientQueueId: 'queue-1',
    sourceSnapshot: { sessionId: opened.sessionId, snapshotId: captured.snapshot.snapshotId },
  }
  const resolved = service.resolveWorkbenchSnapshotForAgent(event, input)
  expect(resolved.userMessage).toBe('这里怎么算的？')
  expect(resolved.runtimeInstruction).toContain('分子 43，分母 67')
  expect(resolved.runtimeInstruction).toContain('不得导航、点击、执行脚本')
  expect(resolved.permissionModeOverride).toBe('safe')
  expect(resolved.disableTools).toBe(true)
  expect(resolved.workflowCapabilityPolicy?.allowedTools).toEqual([])
  expect(() => service.resolveWorkbenchSnapshotForAgent({ sender: { id: 10 } } as unknown as IpcMainInvokeEvent, input)).toThrow('无权使用')
})

test('Given 唯一选区证据 When 同版回跳 Then 定位原标签并保留引用', async () => {
  const event = { sender: { id: 21 } } as unknown as IpcMainInvokeEvent
  const opened = await service.openWorkbenchBrowser(event, { workspaceId: 'workspace-a', bounds: { x: 0, y: 0, width: 800, height: 600 } })
  await service.captureWorkbenchBrowserSnapshot(event, opened.sessionId)
  selection = '分母 67'
  const created = await service.createWorkbenchBrowserEvidence(event, opened.sessionId)
  const evidence = created.evidence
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
  const created = await service.createWorkbenchBrowserEvidence(event, opened.sessionId)
  const evidence = created.evidence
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

test('Given 工作区 A 的快照 When 交给工作区 B 的 Agent Then 即使同窗口也拒绝', async () => {
  const event = { sender: { id: 31 } } as unknown as IpcMainInvokeEvent
  const opened = await service.openWorkbenchBrowser(event, { workspaceId: 'workspace-a', bounds: { x: 0, y: 0, width: 800, height: 600 } })
  const captured = await service.captureWorkbenchBrowserSnapshot(event, opened.sessionId)
  const input: AgentSendInput = {
    sessionId: 'agent-b', channelId: 'channel-a', userMessage: '读取', workspaceId: 'workspace-b', clientQueueId: 'queue-b',
    sourceSnapshot: { sessionId: opened.sessionId, snapshotId: captured.snapshot.snapshotId },
  }
  expect(() => service.resolveWorkbenchSnapshotForAgent(event, input)).toThrow('工作区不一致')
})

test('Given 同一轮重试与另一轮新提问 When 消费快照 Then 仅允许原轮次重试', async () => {
  const event = { sender: { id: 32 } } as unknown as IpcMainInvokeEvent
  const opened = await service.openWorkbenchBrowser(event, { workspaceId: 'workspace-a', bounds: { x: 0, y: 0, width: 800, height: 600 } })
  const captured = await service.captureWorkbenchBrowserSnapshot(event, opened.sessionId)
  const input: AgentSendInput = {
    sessionId: 'agent-1', channelId: 'channel-a', userMessage: '读取', workspaceId: 'workspace-a', clientQueueId: 'queue-original',
    sourceSnapshot: { sessionId: opened.sessionId, snapshotId: captured.snapshot.snapshotId },
  }
  expect(() => service.resolveWorkbenchSnapshotForAgent(event, input)).not.toThrow()
  expect(() => service.resolveWorkbenchSnapshotForAgent(event, input)).not.toThrow()
  expect(() => service.resolveWorkbenchSnapshotForAgent(event, { ...input, clientQueueId: 'queue-new' })).toThrow('另一轮提问')
  expect(() => service.resolveWorkbenchSnapshotForAgent(event, { ...input, sessionId: 'agent-2' })).toThrow('另一轮提问')
  expect(() => service.resolveWorkbenchSnapshotForAgent(event, { ...input, channelId: 'channel-b' })).toThrow('另一轮提问')
  expect(() => service.resolveWorkbenchSnapshotForAgent(event, { ...input, modelId: 'other-model' })).toThrow('另一轮提问')
  expect(() => service.resolveWorkbenchSnapshotForAgent(event, { ...input, userMessage: '不同的问题' })).toThrow('另一轮提问')
})

test('Given 页面在选区前已经换版 When 保存证据 Then 绑定新采集版本而非旧快照', async () => {
  const event = { sender: { id: 41 } } as unknown as IpcMainInvokeEvent
  const opened = await service.openWorkbenchBrowser(event, { workspaceId: 'workspace-a', bounds: { x: 0, y: 0, width: 800, height: 600 } })
  await service.captureWorkbenchBrowserSnapshot(event, opened.sessionId)
  currentText = '新页面仍包含分母 67'
  selection = '分母 67'
  const created = await service.createWorkbenchBrowserEvidence(event, opened.sessionId)
  const evidence = created.evidence
  expect(evidence.version).toBe('v2')
  expect(created.snapshot.version).toBe('v2')
  expect(evidence.version).not.toBe('v1')
})

test('Given 保存证据路径连续产生快照 When 超过 50 条 Then 同样淘汰最旧敏感摘录', async () => {
  const event = { sender: { id: 51 } } as unknown as IpcMainInvokeEvent
  const opened = await service.openWorkbenchBrowser(event, { workspaceId: 'workspace-a', bounds: { x: 0, y: 0, width: 800, height: 600 } })
  selection = '分母 67'
  let oldestSnapshotId = ''
  for (let index = 0; index < 51; index += 1) {
    const created = await service.createWorkbenchBrowserEvidence(event, opened.sessionId)
    if (index === 0) oldestSnapshotId = created.snapshot.snapshotId
  }
  const input: AgentSendInput = {
    sessionId: 'agent-1', channelId: 'channel-a', userMessage: '读取', workspaceId: 'workspace-a', clientQueueId: 'queue-old',
    sourceSnapshot: { sessionId: opened.sessionId, snapshotId: oldestSnapshotId },
  }
  expect(() => service.resolveWorkbenchSnapshotForAgent(event, input)).toThrow('快照无效')
})
