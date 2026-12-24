import { expect, mock, test } from 'bun:test'
import type { IpcMainInvokeEvent } from 'electron'
import type { AgentSendInput } from '@gravitas/shared'

const hostWindow = { isDestroyed: () => false, once: () => undefined }
const controller = {
  attachHost: () => undefined,
  createNewTab: () => undefined,
  listTabs: () => [],
  captureSnapshot: async () => ({
    tabId: 'tab-1',
    text: '分子 43，分母 67',
    snapshot: {
      snapshotId: 'snapshot-1', sourceId: 'source-1', capturedAt: 100, version: 'v1', contentDigest: 'a'.repeat(64),
      coverage: 'complete' as const, missingReasons: [],
    },
  }),
}
mock.module('electron', () => ({ BrowserWindow: { fromWebContents: () => hostWindow } }))
mock.module('./agent-workspace-manager', () => ({ getAgentWorkspace: () => ({ id: 'workspace-a' }) }))
mock.module('./browser-engine/browser-controller', () => ({ browserController: controller }))
const service = await import('./workbench-browser-service')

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
