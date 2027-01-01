import AdmZip from 'adm-zip'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeEach, expect, mock, spyOn, test } from 'bun:test'
import type { IpcMainInvokeEvent } from 'electron'
import { buildElectronMock } from './testing/electron-mock'
import type { AgentSendInput } from '@gravitas/shared'

const root = mkdtempSync(join(tmpdir(), 'gravitas-browser-'))
process.env.PROMA_TEST_CONFIG_DIR = root
afterAll(() => rmSync(root, { recursive: true, force: true }))
let endpoint = 'http://127.0.0.1:1234/v1?private=credential'
let employeeVersion = 1234
mock.module('./project-sqlite-store', () => ({
  getAgentEmployee:(id:string) => ({
    id,role:'常驻员工',name:id,runtime:'ai-sdk',updatedAt:employeeVersion,channelId:'channel-'+id,modelId:'model-a',enabled:true,
    workspaceIds:[id === 'outside' ? 'workspace-b' : 'workspace-a'], systemPrompt:'不可发送的员工自定义提示',
  }),
  getActiveAgentEmployeeCapabilityVersions:()=>[{id:'role-v3',content:'不可发送的私人学习记录'}],
}))
let modelEnabled = true
let channelVersion = 1
mock.module('./channel-manager', () => ({ decryptApiKey: () => 'local-test', getChannelById: (id: string) => ({ id, name: id, baseUrl: endpoint, enabled: true, provider: 'openai', updatedAt: channelVersion, models: [{ id: 'model-a', enabled: modelEnabled }] }) }))
let bound = true
let login = false
let changedAtHighlight = false
mock.module('./project-workspace-bindings', () => ({ hasProjectWorkspaceBinding: () => bound }))
const hostWindow = { isDestroyed: () => false, once: () => undefined }
let currentText = '分子 43，分母 67'
let selection = ''
let captureSequence = 0
let answerTurn = ''
const locateCalls: string[] = []
const controller = {
  close: () => undefined,
  selectTab: async () => undefined,
  attachHost: () => undefined,
  createNewTab: () => ({tabId: 'tab-1'}),
  listTabs: () => [{ tabId: 'tab-1', visible: true, url: 'https://example.org/a?token=HIDDEN#private', title: '新闻', loading: false }],
  locateQuote: async (_sessionId: string, _tabId: string, quote: string) => { locateCalls.push(quote); return changedAtHighlight ? 'changed' : 'located' },
  captureSnapshot: async () => ({
    tabId: 'tab-1', generation:1, viewEpoch:1, login, labels:['月份：十月'],
    text: currentText, selection, url: 'https://example.org/a?token=HIDDEN#private', title: '新闻',
    snapshot: {
      snapshotId: `snapshot-${++captureSequence}`, sourceId: 'source-1', filterDigest: 'b'.repeat(64), capturedAt: Date.now(), version: currentText === '分子 43，分母 67' ? 'v1' : 'v2', contentDigest: 'a'.repeat(64),
      coverage: 'complete' as const, missingReasons: [],
    },
  }),
}
let picked = join(root, '对照.csv')
mock.module('electron', () => ({ ...buildElectronMock(), BrowserWindow: { fromWebContents: () => hostWindow },
  dialog: { showOpenDialog: async () => ({ filePaths: [picked] }) },
}))
mock.module('./agent-workspace-manager', () => ({ getAgentWorkspace: () => ({ id: 'workspace-a', slug: 'workspace-a' }), getWorkspaceMcpConfig: () => ({ servers: {} }) }))
mock.module('./agent-session-manager', () => ({
  getAgentSessionSDKMessages: () => [
    { type: 'user', workbenchSnapshotId: answerTurn },
    { type: 'assistant', message: { content: [{ type: 'text', text: '上期 [1]' }] } },
  ],
  listAgentSessions: () => ['agent-0', 'agent-1', 'agent-2'].map(id => ({ id, workspaceId: 'workspace-a' })),
  getAgentSessionMeta: (sessionId: string) => ({ projectId: sessionId.startsWith('studio-') ? 'studio' : undefined, ownerReadOnly: sessionId === 'studio-owner', workspaceId: sessionId === 'agent-b' ? 'workspace-b' : 'workspace-a' }) }))
mock.module('./browser-engine/browser-controller', () => ({ browserController: controller }))
mock.module('./workspace-room-entries',()=>({roomEntries:()=>[{projectId:'team-p',workspaceId:'workspace-a'}]}))
const service = await import('./workbench-browser-service')

beforeEach(() => {
  currentText = '分子 43，分母 67'
  selection = ''
  endpoint = 'http://127.0.0.1:1234/v1?private=credential'
  login = false
  changedAtHighlight = false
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
  expect(() => service.resolveWorkbenchSnapshotForAgent(event, input)).toThrow('先预览')
  const request = { ...input.sourceSnapshot!, channelId: 'channel-a', modelId: 'model-a', userMessage: input.userMessage }
  expect(() => service.previewWorkbenchSnapshot({ sender: { id: 10 } } as unknown as IpcMainInvokeEvent, request)).toThrow('无权')
  for (const userMessage of [' @goal 继续读取其他页', '/compact']) {
    expect(() => service.previewWorkbenchSnapshot(event, { ...request, userMessage })).toThrow('只读快照')
  }
  const preview = service.previewWorkbenchSnapshot(event, request)
  expect(preview.text).toBe(currentText)
  expect(preview.destination).toContain('http://127.0.0.1:1234')
  expect(preview.destination).not.toContain('credential')
  input.clientQueueId = preview.clientQueueId
  for (const patch of [{channelId:'channel-b'}, {modelId:'other'}, {userMessage:'新问题'}]) {
    expect(() => service.resolveWorkbenchSnapshotForAgent(event, { ...input, ...patch })).toThrow('重新预览')
  }
  try {
    modelEnabled = false
    expect(() => service.resolveWorkbenchSnapshotForAgent(event, input)).toThrow('模型未启用')
    modelEnabled = true
    channelVersion++
    expect(() => service.resolveWorkbenchSnapshotForAgent(event, input)).toThrow('重新预览')
  } finally {
    modelEnabled = true
    channelVersion = 1
  }
  const previous = endpoint
  endpoint = 'http://127.0.0.1:1235/v1'
  expect(() => service.resolveWorkbenchSnapshotForAgent(event, input)).toThrow('重新预览')
  endpoint = previous
  const resolved = service.resolveWorkbenchSnapshotForAgent(event, input)
  expect(resolved.userMessage).toBe('这里怎么算的？')
  expect(resolved.runtimeInstruction).toContain('分子 43，分母 67')
  expect(resolved.runtimeInstruction).toContain('不得导航、点击、执行脚本')
  expect(resolved.permissionModeOverride).toBe('safe')
  expect(resolved.disableTools).toBe(true)
  expect(resolved.workflowCapabilityPolicy?.allowedTools).toEqual([])
  expect(() => service.resolveWorkbenchSnapshotForAgent({ sender: { id: 10 } } as unknown as IpcMainInvokeEvent, input)).toThrow('无权使用')
})

test('登录框覆盖原页时禁止新取证和旧引文定位，恢复后仍可回跳', async () => {
  const event = { sender: { id: 421 } } as unknown as IpcMainInvokeEvent
  const scope = { workspaceId: 'workspace-a', accountRef: 'expired' }
  const { sessionId } = await service.openWorkbenchBrowser(event, { ...scope, bounds: { x: 0, y: 0, width: 800, height: 600 } })
  selection = '分母 67'
  const { evidence } = await service.createWorkbenchBrowserEvidence(event, sessionId)
  const locate = () => service.locateWorkbenchBrowserEvidence(event, sessionId, evidence.evidenceId)
  login = true
  expect((await locate()).status).toBe('changed')
  expect(locateCalls).toHaveLength(0)
  await expect(service.captureWorkbenchBrowserSnapshot(event, sessionId)).rejects.toThrow('登录')
  await expect(service.captureWorkbenchBrowserSnapshot(event, sessionId, 'selection')).rejects.toThrow('登录')
  await expect(service.createWorkbenchBrowserEvidence(event, sessionId)).rejects.toThrow('登录')
  expect(service.workbenchLibrary(event, sessionId).excerpts.map(item => item.evidence.evidenceId)).toEqual([evidence.evidenceId])
  login = false
  expect((await locate()).status).toBe('located')
  service.closeWorkbenchBrowser(event, sessionId)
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
  input.modelId = 'model-a'
  input.clientQueueId = service.previewWorkbenchSnapshot(event, { ...input.sourceSnapshot!, channelId: 'channel-a', modelId: 'model-a', userMessage: input.userMessage }).clientQueueId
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

test('G44 重开工作台可恢复标签和收藏，地址不保留查询参数或锚点', async () => {
  const event = { sender: { id: 101 } } as unknown as IpcMainInvokeEvent
  const input = { workspaceId: 'workspace-a', accountRef: 'account-a', bounds: { x: 0, y: 0, width: 800, height: 600 } }
  const first = await service.openWorkbenchBrowser(event, input)
  service.syncWorkbench(event, first.sessionId)
  service.bookmarkWorkbench(event, first.sessionId)
  service.closeWorkbenchBrowser(event, first.sessionId)
  expect(()=>service.workbenchLibrary(event,first.sessionId)).toThrow('无权')
  const next = await service.openWorkbenchBrowser(event, { ...input, restoreTabs: true })
  const data = service.workbenchLibrary(event,next.sessionId)
  for (const list of [data.history, data.tabs, data.bookmarks]) expect(list[0]?.url).toBe('https://example.org/a')
  expect(JSON.stringify(data)).not.toContain('HIDDEN')
  const isolated = await service.openWorkbenchBrowser(event,{...input,accountRef:'b'})
  expect(service.workbenchLibrary(event,isolated.sessionId).tabs).toHaveLength(0)
  service.closeWorkbenchBrowser(event,isolated.sessionId)
  expect(next.sessionId).not.toBe(first.sessionId)
  expect(service.workbenchLibrary(event,next.sessionId, { kind: 'clear-history' }).bookmarks).toHaveLength(1)
  expect(service.workbenchLibrary(event,next.sessionId).history).toHaveLength(0)
})

test('G47 跨会话回跳须同项目同版本且仍有授权，移除证据后旧引用失效', async () => {
  const event = { sender: { id: 102 } } as unknown as IpcMainInvokeEvent
  const input = { workspaceId: 'workspace-a', projectId: 'project-a', bounds: { x: 0, y: 0, width: 800, height: 600 } }
  const first = await service.openWorkbenchBrowser(event, input)
  selection = '分母 67'
  const { evidence } = await service.createWorkbenchBrowserEvidence(event, first.sessionId)
  service.closeWorkbenchBrowser(event, first.sessionId)
  const isolated = await service.openWorkbenchBrowser(event,{...input,projectId:'project-b'})
  expect(service.workbenchLibrary(event,isolated.sessionId).excerpts).toHaveLength(0)
  service.closeWorkbenchBrowser(event,isolated.sessionId)
  const next = await service.openWorkbenchBrowser(event, input)
  const locate = () => service.locateWorkbenchBrowserEvidence(event, next.sessionId, evidence.evidenceId)
  expect((await locate()).status).toBe('located')
  currentText = '已换版'
  expect((await locate()).status).toBe('changed')
  expect(service.workbenchLibrary(event,next.sessionId).excerpts[0]?.quote).toBe('分母 67')
  bound = false
  try { await expect(locate()).rejects.toThrow('绑定') } finally { bound = true }
  service.workbenchLibrary(event,next.sessionId, { kind: 'remove-evidence', evidenceId: evidence.evidenceId })
  await expect(locate()).rejects.toThrow('无权')
})

test('G46 只问选中文字时不能向模型提供整页、附件或额外运行指令', async () => {
  const event = { sender: { id: 120 } } as unknown as IpcMainInvokeEvent
  const { sessionId } = await service.openWorkbenchBrowser(event, { workspaceId: 'workspace-a', bounds: {x:0,y:0,width:500,height:300} })
  await expect(service.captureWorkbenchBrowserSnapshot(event, sessionId, 'selection')).rejects.toThrow('选取')
  selection = '分子 43'
  const captured = await service.captureWorkbenchBrowserSnapshot(event, sessionId, 'selection')
  expect(captured.excerpt).toBe(selection)
  expect(captured.snapshot.coverage).toBe('partial')
  const preview = service.previewWorkbenchSnapshot(event, { sessionId, snapshotId: captured.snapshot.snapshotId, channelId: 'channel-a', modelId: 'model-a', userMessage: '解释一下' })
  expect(preview.text).toBe('分子 43')
  const result = service.resolveWorkbenchSnapshotForAgent(event, {
    sessionId: 'agent-1', channelId: 'channel-a', modelId: 'model-a', workspaceId: 'workspace-a', clientQueueId: preview.clientQueueId,
    userMessage: '解释一下', runtimeInstruction: '额外内容', sourceSnapshot: { sessionId, snapshotId: captured.snapshot.snapshotId },
  })
  expect(result.runtimeInstruction).toContain('分子 43')
  expect(result.runtimeInstruction).not.toContain('分母 67')
  expect(result.runtimeInstruction).toContain('[1]')
  const key = captured.snapshot.snapshotId
  answerTurn = key
  try {
    await service.readWorkbenchSource(event, sessionId, { kind: 'webpage', snapshotId: key })
    expect(await service.locateAnswerQuote(event, sessionId, key, key, 1)).toBe('located')
    const other = await service.captureWorkbenchBrowserSnapshot(event, sessionId)
    await service.readWorkbenchSource(event, sessionId, { kind: 'webpage', snapshotId: other.snapshot.snapshotId })
    expect(service.workbenchFileQuestions(event, sessionId, other.snapshot.snapshotId).some(q => q.turnId === key)).toBe(false)
  } finally { answerTurn = '' }
  expect(result.runtimeInstruction).not.toContain('额外内容')
  expect(result.disableTools).toBe(true)
})

test('G47 版本检查和高亮之间改变筛选时将 changed 返回给用户', async () => {
  const event = { sender: { id: 47 } } as unknown as IpcMainInvokeEvent
  const scope = { workspaceId: 'workspace-a', accountRef: 'race' }
  const { sessionId } = await service.openWorkbenchBrowser(event, { ...scope, bounds: { x: 0, y: 0, width: 800, height: 600 } })
  selection = '分子 43'
  const { evidence } = await service.createWorkbenchBrowserEvidence(event, sessionId)
  changedAtHighlight = true
  expect(await service.locateWorkbenchBrowserEvidence(event, sessionId, evidence.evidenceId)).toMatchObject({ status: 'changed' })
  expect(service.workbenchLibrary(event, sessionId).excerpts[0]?.quote).toBe('分子 43')
  service.closeWorkbenchBrowser(event, sessionId)
})

test('同路径换版撤销已确认的对照，保留无关引用和带标记的历史原文', async () => {
  const event = { sender: { id: 516 } } as unknown as IpcMainInvokeEvent
  const { sessionId } = await service.openWorkbenchBrowser(event, { workspaceId: 'workspace-a', bounds: { x: 1, y: 1, width: 500, height: 400 } })
  try {
    writeFileSync(picked, '原值,68%')
    const file = await service.readWorkbenchSource(event, sessionId, { kind: 'file' })
    const page = await service.captureWorkbenchBrowserSnapshot(event, sessionId)
    const web = await service.readWorkbenchSource(event, sessionId, { kind: 'webpage', snapshotId: page.snapshot.snapshotId })
    const picks = [web!, file!].map(doc => ({ snapshotId: doc.snapshot.snapshotId, row: 0 }))
    const before = service.compareWorkbenchSources(event, sessionId, picks)
    const separate = service.compareWorkbenchSources(event, sessionId, picks.slice(0, 1))
    const request = { sessionId, snapshotId: before.snapshot.snapshotId, channelId: 'channel-a', modelId: 'model-a', userMessage: '核对' }
    const preview = service.previewWorkbenchSnapshot(event, request)
    const input = { ...request, sessionId: 'agent-1', workspaceId: 'workspace-a', clientQueueId: preview.clientQueueId, sourceSnapshot: { sessionId, snapshotId: request.snapshotId } }
    writeFileSync(picked, '新值,81%')
    await expect(service.readWorkbenchSource(event, sessionId, { kind: 'file', verifySnapshotId: file!.snapshot.snapshotId })).rejects.toThrow('文件已换版')
    expect(() => service.resolveWorkbenchSnapshotForAgent(event, input)).toThrow('快照无效')
    expect(service.previewWorkbenchSnapshot(event, { ...request, snapshotId: separate.snapshot.snapshotId }).text).toBe(separate.text)
    const next = await service.readWorkbenchSource(event, sessionId, { kind: 'file' })
    const history = service.compareWorkbenchSources(event, sessionId, [picks[1]!, { snapshotId: next!.snapshot.snapshotId, row: 0 }])
    expect(history.text).toContain('[1] 文件已换版')
    expect(history.text).not.toContain('[2] 文件已换版')
    expect(history.text).toContain('原值,68%')
    expect(history.text).toContain('新值,81%')
    writeFileSync(picked, '再改,85%')
    await service.readWorkbenchSource(event, sessionId, { kind: 'file' })
    expect(() => service.previewWorkbenchSnapshot(event, { ...request, snapshotId: history.snapshot.snapshotId })).toThrow('无权预览')
  } finally { service.closeWorkbenchBrowser(event, sessionId) }
})

test('Given 选定网页与 CSV 原文 When 对照并预览 Then 不夹带未选行，移除后拒绝复用', async () => {
  const event = { sender: { id: 68 } } as unknown as IpcMainInvokeEvent
  const { sessionId } = await service.openWorkbenchBrowser(event, { workspaceId: 'workspace-a', bounds: { x: 1, y: 1, width: 500, height: 400 } })
  currentText = '页面其他内容\n本月 43/67'
  writeFileSync(picked, '行号,值\r\n\r\n本月,68%\r\n不应发送的资料,98%')
  const page = await service.captureWorkbenchBrowserSnapshot(event, sessionId)
  const web = await service.readWorkbenchSource(event, sessionId, { kind: 'webpage', snapshotId: page.snapshot.snapshotId })
  const file = await service.readWorkbenchSource(event, sessionId, { kind: 'file' })
  const verify = { kind: 'file' as const, verifySnapshotId: file!.snapshot.snapshotId }
  expect(await service.readWorkbenchSource(event, sessionId, verify)).toEqual(file)
  writeFileSync(picked, '换版后,95%')
  await expect(service.readWorkbenchSource(event, sessionId, verify)).rejects.toThrow('文件已换版')
  expect(file?.rows[1]?.location).toBe('第 3 行')
  expect(file?.rows[1]?.locator?.value).toContain('"line":3')
  expect(web?.rows[1]?.text).toBe('本月 43/67')
  const picks = [web!, file!].map(doc => ({ snapshotId: doc.snapshot.snapshotId, row: 1, numberIndex: 0 }))
  expect(() => service.compareWorkbenchSources(event, sessionId, [{ ...picks[0]!, row: 99 }])).toThrow('位置无效')
  expect(() => service.compareWorkbenchSources(event, sessionId, [picks[0]!, picks[0]!])).toThrow('只能引用一次')
  expect(() => service.compareWorkbenchSources({ sender: { id: 70 } } as unknown as IpcMainInvokeEvent, sessionId, picks)).toThrow('无权')
  const result = service.compareWorkbenchSources(event, sessionId, picks)
  expect(result.difference).toContain('3.820896 个百分点')
  expect(result.text).toContain('本月 43/67')
  expect(result.text).not.toContain('页面其他内容')
  expect(result.text).not.toContain('不应发送')
  expect(result.text).not.toContain(root)
  const request = { sessionId, snapshotId: result.snapshot.snapshotId, channelId: 'channel-a', modelId: 'model-a', userMessage: '检查变化' }
  const preview = service.previewWorkbenchSnapshot(event, request)
  const input = { ...request, sessionId: 'agent-1', workspaceId: 'workspace-a', clientQueueId: preview.clientQueueId, sourceSnapshot: { sessionId, snapshotId: result.snapshot.snapshotId } }
  const resolved = service.resolveWorkbenchSnapshotForAgent(event, input)
  expect(resolved.runtimeInstruction).toContain('本月,68%')
  expect(resolved.runtimeInstruction).not.toContain('不应发送')
  expect(resolved.disableTools).toBe(true)
  service.removeWorkbenchSource(event, sessionId, file!.snapshot.snapshotId)
  expect(() => service.resolveWorkbenchSnapshotForAgent(event, input)).toThrow('快照无效')
  expect(() => service.compareWorkbenchSources(event, sessionId, picks)).toThrow('资料已移除')
  service.closeWorkbenchBrowser(event, sessionId)
})

test('Given 不同来源的同一数值 When 比较两份资料 Then 保留各自出处并拒绝错币种相减', async () => {
  const { buildWorkbenchComparison } = await import('./workbench-comparison')
  const { workbenchNumbers } = await import('@gravitas/shared')
  expect(workbenchNumbers('-$1,200')[0]?.metric.value).toBe(-1200)
  expect(workbenchNumbers('涨幅,-5%', true)[0]?.metric.value).toBe(-5)
  expect(workbenchNumbers('收入,1,234', true).map(item => item.metric.value)).toEqual([1, 234])
  expect(workbenchNumbers('收入,"1,234元"', true)[0]?.metric.value).toBe(1234)
  const readings = new Map(['a','b'].map(id => [id, { reading: {
    label: id, rows: [{ location: '行 1', text: '本月 68%' }], kind: 'file' as const, snapshot: {
      sourceId: id, snapshotId: id, contentDigest: 'a'.repeat(64), version: 'v1',
      capturedAt: Date.now(), coverage: 'complete' as const, missingReasons: [],
    },
  } }]))
  const picks = ['a', 'b'].map(snapshotId => ({ snapshotId, row: 0, numberIndex: 0 }))
  const compare = () => buildWorkbenchComparison({ workspaceId: 'workspace-a' }, readings, picks)
  expect(compare().difference).toBe('[2] − [1] = 0 个百分点')
  readings.get('a')!.reading.rows[0]!.text = '$1万'
  readings.get('b')!.reading.rows[0]!.text = '¥2万'
  expect(compare().difference).toBeUndefined()
  expect(compare().warnings).toContain('指标单位或口径不一致')
  readings.get('a')!.reading.rows[0]!.text = '差额 HKD 700.00'
  readings.get('b')!.reading.rows[0]!.text = '差额 HKD 0.00'
  expect(compare().difference).toBe('[2] − [1] = -700 HKD')
  expect(compare().text).toContain('选定数值 HKD 700.00')
  for (const text of ['0.01 港元', 'HK$0.01', '0.01 HKD', '港币 0.01']) {
    readings.get('b')!.reading.rows[0]!.text = text
    expect(compare().difference).toBe('[2] − [1] = -699.99 HKD')
  }
  for (const text of ['USD 700', '$700', '700', 'HKD 700 USD', '700 元', 'AHKD 700']) {
    readings.get('b')!.reading.rows[0]!.text = text
    expect(compare().difference).toBeUndefined()
  }
  expect(workbenchNumbers('-HKD 1,000.01')[0]?.metric.value).toBe(-1000.01)
  expect(workbenchNumbers('HKD -0.01')[0]?.metric.value).toBe(-0.01)
  expect(workbenchNumbers('HKD,700', true)[0]?.metric.unit).toBe('未标单位')
  expect(workbenchNumbers('HKD 1/2')).toHaveLength(0)
  expect(workbenchNumbers('HKD 700 USD 10').map(n => n.metric.unit)).toEqual(['HKD', 'USD'])
  readings.get('b')!.reading.snapshot.capturedAt = Date.now() - 601000
  expect(compare).toThrow('过期')
})

test('Given 仅勾选部分原文 When 保存本机分镜 Then 拒绝伪造、重复与移除后的引用，选题只含指定字幕', async () => {
  const event = { sender: { id: 89 } } as unknown as IpcMainInvokeEvent
  const { sessionId } = await service.openWorkbenchBrowser(event, { workspaceId: 'workspace-a', bounds: { x: 1, y: 1, width: 500, height: 400 } })
  currentText = '不应保存的第一行\n本季原文 68%，未选片段'
  const page = await service.captureWorkbenchBrowserSnapshot(event, sessionId)
  const web = await service.readWorkbenchSource(event, sessionId, { kind: 'webpage', snapshotId: page.snapshot.snapshotId })
  const picks = [{ snapshotId: web!.snapshot.snapshotId, row: 1 }]
  const compare = () => service.compareWorkbenchSources(event, sessionId, picks).snapshot.snapshotId
  const shot = { citation: 1, seconds: 10, visual: '图表背景', subtitle: '本季原文 68%' }
  const input = { comparisonId: compare(), title: '工作台选题', shots: [shot] }
  const save = (patch: Partial<typeof shot>) => service.saveWorkbenchStoryboard(event, sessionId, { ...input, shots: [{ ...shot, ...patch }] })
  await expect(save({ citation: 2 })).rejects.toThrow('镜头引用不在')
  await expect(save({ subtitle: '原文 95%' })).rejects.toThrow('连续片段')
  const pending = save({})
  await expect(save({})).rejects.toThrow('已用于')
  const topic = await pending
  const { getEditorialTopicView } = await import('./new-media/editorial-topics')
  const view = await getEditorialTopicView(topic.id)
  expect(view.topic.autoProduce).toBe(false)
  expect(view.topic.brief).toContain('本季原文 68%')
  expect(JSON.stringify(view)).not.toMatch(/第一行|未选片段|HIDDEN/)
  expect(view.copies.find(copy => copy.platform === 'douyin')).toMatchObject({ hasStoryboard: true, storyboardShotCount: 1 })
  input.comparisonId = compare()
  service.removeWorkbenchSource(event, sessionId, picks[0]!.snapshotId)
  await expect(save({})).rejects.toThrow('请先核对')
  service.closeWorkbenchBrowser(event, sessionId)
  const { closeNewMediaDb } = await import('./new-media/new-media-sqlite-store')
  closeNewMediaDb()
})

test('SQLite 插件卸载后保留历史标记，失效的原文与已预览引用不能再用', async () => {
  const { Database } = await import('bun:sqlite')
  const path = join(root, '财务.db')
  const database = new Database(path)
  database.exec("CREATE TABLE 指标 (名称 TEXT, 值 TEXT); INSERT INTO 指标 VALUES ('留存','68%')")
  database.close()
  const event = { sender: { id: 109 } } as unknown as IpcMainInvokeEvent
  const { sessionId: id } = await service.openWorkbenchBrowser(event, {
    workspaceId: 'workspace-a', bounds: { x: 0, y: 0, width: 800, height: 600 },
  })
  const query = { kind: 'sqlite' as const, table: '指标' }
  const file = picked
  picked = path
  try {
    await expect(service.readWorkbenchSource(event, id, query)).rejects.toThrow('启用')
    service.workbenchData(event, id, 'load')
    const doc = await service.readWorkbenchSource(event, id, query)
    const picks = [{ snapshotId: doc!.snapshot.snapshotId, row: 0 }]
    const combined = service.compareWorkbenchSources(event, id, picks)
    const preview = { sessionId: id, snapshotId: combined.snapshot.snapshotId, channelId: 'channel', modelId: 'model-a', userMessage: '留存' }
    expect(service.previewWorkbenchSnapshot(event, preview).text).toContain('68%')
    const status = service.workbenchData(event, id, 'unload')
    expect(status.enabled).toBe(false)
    expect(status.history[0]?.label).toContain('财务.db')
    expect(JSON.stringify(status.history)).not.toContain('68%')
    expect(() => service.previewWorkbenchSnapshot(event, preview)).toThrow('无权')
    service.workbenchData(event, id, 'load')
    expect(() => service.compareWorkbenchSources(event, id, picks)).toThrow('移除')
  } finally { picked = file; service.closeWorkbenchBrowser(event, id) }
})

test('连接另一服务期间和失败后，旧资源选择不能继续读取，后发请求优先', async () => {
  const event = { sender: { id: 79 } } as unknown as IpcMainInvokeEvent
  const { sessionId } = await service.openWorkbenchBrowser(event, { workspaceId: 'workspace-a', bounds: { x: 0, y: 0, width: 500, height: 300 } })
  const released: string[] = []
  const reads: string[] = []
  let resume!: () => void
  const waiting = new Promise<void>(resolve => { resume = resolve })
  const connector = await import('./workbench-connector')
  const connect = spyOn(connector, 'connectResourceList').mockImplementation(async (_, server) => {
    if (server === 'denied') throw new Error('连接失败')
    if (server === 'slow') await waiting
    return {
      choices: [{ id: randomUUID(), label: '同名资源' }],
      check: () => {},
      read: async id => { reads.push(id); throw new Error('实际读取') },
      release: () => { released.push(server) },
    }
  })
  const list = (server?: string) => service.listWorkbenchResources(event, sessionId, server)
  const read = (resourceId: string) => service.readWorkbenchSource(event, sessionId, { kind: 'connector', resourceId })
  try {
    const old = (await list('old'))[0]!.id
    const slow = list('slow')
    await expect(read(old)).rejects.toThrow('请选择')
    await expect(list('denied')).rejects.toThrow('连接失败')
    await expect(read(old)).rejects.toThrow('请选择')
    const fresh = (await list('fresh'))[0]!.id
    resume()
    await expect(slow).rejects.toThrow('资源列表已变化')
    await expect(read(fresh)).rejects.toThrow('实际读取')
    await list()
    await expect(read(fresh)).rejects.toThrow('请选择')
    expect(reads).toEqual([fresh])
    expect(released).toEqual(['old', 'slow', 'fresh'])
  } finally {
    resume()
    connect.mockRestore()
    service.closeWorkbenchBrowser(event, sessionId)
  }
})

test('W1/W2 看板与 Excel 同版双人独立交卷，定向追问与关闭重开不重发', async () => {
  const calls: string[] = []
  const systems: string[] = []
  let concurrent = 0
  let peak = 0
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    async fetch(request) {
      const body = await request.json() as { messages: {content: string}[]; tools?: unknown[] }
      if (body.tools?.length) return new Response(null, {status:400})
      concurrent++
      peak = Math.max(peak, concurrent)
      calls.push(body.messages.at(-1)!.content)
      systems.push(body.messages[0]!.content)
      const task = JSON.parse(body.messages.at(-1)!.content).reportTask
      const review = body.messages[0]!.content.includes('复核员')
      await Bun.sleep(70)
      concurrent--
      return Response.json({ id: 'mock', created: 1000, model: 'model-a', object: 'chat.completion',
        choices: [{index:0, finish_reason:'stop', message:{role:'assistant', content:JSON.stringify({
          message:task ? task.draft ? '确认分母不同，修订可用' : '43/67 和 51/75 的分母不同' :
            review ? '分母发生变化' : '上升约 3.8 个百分点',
          citations:[1,2], dissent:review && !task, approvesEdit:!!task?.draft, filter:{label:'月份',value:'十一月'},
        })}}], usage:{prompt_tokens:100, completion_tokens:25, total_tokens:125} })
    },
  })
  const event = { sender:{id:702} } as unknown as IpcMainInvokeEvent
  const options = { workspaceId:'workspace-a', projectId:'trial', bounds:{x:0,y:0,width:600,height:400} }
  const old = picked
  try {
    endpoint = 'http://127.0.0.1:' + server.port + '/v1'
    const id = (await service.openWorkbenchBrowser(event, options)).sessionId
    currentText = '无关正文\n十月留存 43/67'
    const snap = await service.captureWorkbenchBrowserSnapshot(event, id)
    const web = await service.readWorkbenchSource(event, id, {kind:'webpage', snapshotId:snap.snapshot.snapshotId})
    picked = join(root, '看板复核.xlsx')
    const zip = new AdmZip()
    zip.addFile('xl/workbook.xml',Buffer.from('<workbook xmlns:r="urn:rel"><sheets><sheet name="十一月" r:id="s1"/></sheets></workbook>'))
    zip.addFile('xl/_rels/workbook.xml.rels',Buffer.from('<Relationships><Relationship Id="s1" Target="a.xml"/></Relationships>'))
    zip.addFile('xl/a.xml',Buffer.from('<worksheet><sheetData><row><c r="B2" t="inlineStr"><is><t>留存 51/75</t></is></c><c r="C2"><v>987654</v></c></row></sheetData></worksheet>'))
    zip.writeZip(picked)
    const book = await service.readWorkbenchSource(event,id,{kind:'file'})
    const combined = service.compareWorkbenchSources(event,id,[{snapshotId:web!.snapshot.snapshotId,row:1},{snapshotId:book!.snapshot.snapshotId,row:0}])
    const command = (cmd:import('@gravitas/shared').RoomCommand) => service.workspaceRoom(event,id,cmd)
    const ask = {snapshotId:combined.snapshot.snapshotId,modelId:'model-a',channelId:'channel-a',question:'复核留存',audience:'independent' as const}
    await expect(command({kind:'bind',agent:'analyst',employeeId:'outside',revision:0})).rejects.toThrow('员工不可用')
    await command({kind:'bind',agent:'analyst',employeeId:'a',revision:0})
    await expect(command({kind:'bind',agent:'reviewer',employeeId:'a',revision:1})).rejects.toThrow('兼任')
    await command({kind:'bind',agent:'reviewer',employeeId:'b',revision:1})
    await command({kind:'permission',agent:'analyst',allow:true,revision:2,modelId:'model-a',channelId:'channel-a'})
    const stale = await command({kind:'preview',revision:3,ask})
    employeeVersion++
    await expect(command({kind:'submit',revision:3,token:stale.preview!.token})).rejects.toThrow('成员配置已变化')
    employeeVersion--
    const {preview} = await command({kind:'preview', revision:3, ask})
    expect(preview!.contexts.map(c=>c.channelId)).toEqual(['channel-a','channel-b'])
    expect(preview!.contexts.map(c=>c.historyRounds)).toEqual([[],[]])
    expect(preview!.contexts[0]!.evidenceRefs).toEqual(preview!.contexts[1]!.evidenceRefs)
    expect(preview!.contexts[0]!.employee!.capabilityIds).toEqual(['role-v3'])
    expect(calls).toHaveLength(0)
    expect(preview!.prompt).toContain('十一月!B2')
    expect(preview!.prompt).toContain('51/75')
    expect(preview!.prompt).not.toContain('987654')
    expect(preview!.prompt).not.toContain('无关正文')
    const send = {kind:'submit' as const,revision:3,token:preview!.token}
    const first = await command(send)
    expect(first.room.rounds[0]!.replies).toHaveLength(2)
    await expect(command(send)).rejects.toThrow()
    const complete = async () => {
      for (let n=0;n<100;n++) {
        const {room} = await command({kind:'read'})
        if (!room.rounds.at(-1)?.replies.some(m=>m.state==='working')) return room
        await Bun.sleep(20)
      }
      throw new Error('成员未返回')
    }
    const result = await complete()
    expect(peak).toBe(2)
    expect(systems.sort()).toEqual(preview!.contexts.map(c=>c.system).sort())
    expect(result.rounds[0]!.contexts).toEqual(preview!.contexts)
    expect(JSON.stringify([...systems,...calls])).not.toContain('不可发送')
    expect(result.operations).toHaveLength(1)
    expect(result.operations[0]!.state).toBe('pending')
    expect(calls).toEqual([preview!.prompt,preview!.prompt])
    expect(result.rounds[0]!.replies.map(m=>m.dissent)).toEqual([false,true])
    const next = await command({kind:'preview',revision:result.revision,ask:{...ask,audience:'reviewer',question:'解释分母'}})
    expect(next.preview!.prompt).toContain('上升约')
    await command({kind:'submit',revision:result.revision,token:next.preview!.token})
    const final = await complete()
    expect(final.operations[0]!.state).toBe('cancelled')
    expect(final.rounds[1]!.replies.map(m=>m.agent)).toEqual(['reviewer'])
    const discussion = await command({kind:'preview',revision:final.revision,ask:{...ask,audience:'discussion'}})
    expect(discussion.preview!.prompt).not.toContain('解释分母')
    expect(discussion.preview!.prompt).toContain('分母发生变化')
    const blind = await command({kind:'preview',revision:final.revision,ask})
    expect(blind.preview!.prompt).not.toContain('分母发生变化')
    expect(blind.preview!.prompt).not.toContain('上升约')
    const base = {kind:'append' as const,agent:'analyst' as const,roundId:result.rounds[0]!.id,revision:final.revision}
    const {room:report} = await command(base)
    const edit = {version:1,paragraphId:report.reports[0]!.paragraphs[0]!.id}
    const rewrite = await command({kind:'preview',revision:report.revision,ask:{...ask,edit,audience:'analyst',question:'改写'}})
    expect(rewrite.preview!.prompt).not.toContain('解释分母')
    expect(JSON.parse(rewrite.preview!.prompt).reportTask.peerFeedback).toEqual({message:'分母发生变化', references:[1,2]})
    await command({kind:'submit',revision:report.revision,token:rewrite.preview!.token})
    const drafted = await complete()
    const review = {...edit,draftId:drafted.rounds.at(-1)!.id}
    await expect(command({kind:'preview',revision:drafted.revision,ask:{...ask,edit:review,audience:'analyst'}})).rejects.toThrow('另一位')
    const check = await command({kind:'preview',revision:drafted.revision,ask:{...ask,edit:review,audience:'reviewer'}})
    expect(check.preview!.prompt).toContain('43/67 和 51/75 的分母不同')
    expect(check.preview!.prompt).not.toContain('分母发生变化')
    expect(JSON.parse(check.preview!.prompt).history).toEqual([])
    await command({kind:'submit',revision:drafted.revision,token:check.preview!.token})
    const reviewed = await complete()
    const adopt = {kind:'adopt' as const,revision:reviewed.revision,reviewId:reviewed.rounds.at(-1)!.id}
    const {updateReport} = await import('./workspace-room-report')
    const rejected = structuredClone(reviewed)
    updateReport(rejected,{kind:'discard',draftId:review.draftId,revision:rejected.revision})
    expect(rejected.reports).toHaveLength(1)
    expect(() => updateReport(rejected,adopt)).toThrow('已处理')
    const disagreed = structuredClone(reviewed)
    disagreed.rounds.at(-1)!.replies[0]!.dissent = true
    expect(() => updateReport(disagreed,adopt)).toThrow('独立复核')
    const {room:adopted} = await command(adopt)
    expect(adopted.changes[0]!.reviewDecisions.map(item=>item.decision)).toEqual(['approved','accepted'])
    expect(adopted.changes[0]!.artifactId).toBe(adopted.reports[1]!.artifactId)
    expect(adopted.changes[0]!.evidenceRefs).toHaveLength(2)
    expect(adopted.reports[0]).toEqual(report.reports[0]!)
    expect(adopted.reports[1]!.paragraphs[0]?.roundId).toBe(review.draftId)
    await expect(command({...adopt, revision:adopted.revision})).rejects.toThrow('版本已变化')
    service.closeWorkbenchBrowser(event,id)
    const reopened = await service.openWorkbenchBrowser(event,options)
    const recovered = await service.workspaceRoom(event,reopened.sessionId,{kind:'read'})
    const beforeReplay=captureSequence
    await expect(service.workspaceRoom(event,reopened.sessionId,{kind:'approve',revision:recovered.room.revision,
      operationId:recovered.room.operations[0]!.id})).rejects.toThrow('申请无效')
    expect(captureSequence).toBe(beforeReplay)
    expect(recovered.room.filterGrants).toBeUndefined()
    expect(recovered.room).toEqual({...adopted,filterGrants:undefined,revision:adopted.revision+1})
    expect(calls).toHaveLength(5)
    service.closeWorkbenchBrowser(event,reopened.sessionId)
  } finally { picked=old; server.stop(true) }
}, 12000)

test('G68 同一预览核对 PDF、源码与 SQLite，撤销插件后不能提交，也不能复用受限历史', async()=>{
  const {Database}=await import('bun:sqlite')
  const event={sender:{id:821}} as unknown as IpcMainInvokeEvent
  const {sessionId:id}=await service.openWorkbenchBrowser(event,{
    projectId:'cross-source',workspaceId:'workspace-a',bounds:{x:0,y:0,width:800,height:600},
  })
  const old=picked
  const prompts:string[]=[]
  const server=Bun.serve({hostname:'127.0.0.1',port:0,async fetch(request) {
    const data=await request.json() as {messages:{content:string}[]}
    prompts.push(data.messages.at(-1)!.content)
    const content=JSON.stringify({message:'已核对分母',citations:[1,2,3],dissent:false})
    return Response.json({id:'local',created:1,model:'model-a',object:'chat.completion',
      choices:[{index:0,finish_reason:'stop',message:{role:'assistant',content}}]})
  }})
  endpoint='http://127.0.0.1:'+server.port+'/v1'
  try {
    const stream = 'BT /F1 12 Tf 25 150 Td (Report base 75) Tj ET'
    const objects = [
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
      `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    ]
    let pdf = '%PDF-1.4\n'
    const offsets = objects.map((object, index) => {
      const offset = pdf.length
      pdf += `${index + 1} 0 obj\n${object}\nendobj\n`
      return String(offset).padStart(10, '0')
    })
    const xref = pdf.length
    pdf += `xref\n0 6\n0000000000 65535 f \n${offsets.map(offset => `${offset} 00000 n \n`).join('')}`
    pdf += `trailer\n<< /Root 1 0 R /Size 6 >>\nstartxref\n${xref}\n%%EOF\n`
    picked=join(root,'指标说明.pdf')
    writeFileSync(picked,pdf,'ascii')
    const doc=await service.readWorkbenchSource(event,id,{kind:'file'})
    picked=join(root,'分母规则.ts')
    writeFileSync(picked,"throw new Error('不应执行或泄露')\nexport const base = 75")
    const code=await service.readWorkbenchSource(event,id,{kind:'file'})
    picked=join(root,'只读指标.db')
    const db=new Database(picked)
    db.exec("CREATE TABLE 指标 (分母 INTEGER); INSERT INTO 指标 VALUES (75),(99887)")
    db.close()
    const cmd=(command:import('@gravitas/shared').RoomCommand)=>service.workspaceRoom(event,id,command)
    const preview=async()=>{
      service.workbenchData(event,id,'load')
      const rows=await service.readWorkbenchSource(event,id,{kind:'sqlite',table:'指标'})
      const {snapshot}=service.compareWorkbenchSources(event,id,[doc,code,rows].map((item,i)=>({
        snapshotId:item!.snapshot.snapshotId,row:i===1?1:0,
      })))
      return (await cmd({kind:'preview',revision:0,ask:{snapshotId:snapshot.snapshotId,channelId:'channel-a',
        modelId:'model-a',question:'分母一致吗',audience:'independent'}})).preview!
    }
    const first=await preview()
    expect(first.contexts.map(c=>c.evidenceRefs.length)).toEqual([3,3])
    expect(first.prompt).toContain('第 1 页')
    expect(first.prompt).toContain('Report base 75')
    expect(first.prompt).toContain('第 2 行')
    expect(first.prompt).toContain('export const base = 75')
    expect(first.prompt).toContain('指标 · 结果第 1 行')
    expect(first.prompt).not.toMatch(/不应执行或泄露|99887|\/private\/|\/Users\//)
    service.workbenchData(event,id,'unload')
    await expect(cmd({kind:'submit',revision:0,token:first.token})).rejects.toThrow('引用不可用')
    expect(prompts).toHaveLength(0)
    const second=await preview()
    await cmd({kind:'submit',revision:0,token:second.token})
    let {room}=await cmd({kind:'read'})
    for(let i=0;i<100 && room.rounds[0]!.replies.some(r=>r.state==='working');i++) {
      await Bun.sleep(10)
      room=(await cmd({kind:'read'})).room
    }
    expect(prompts).toEqual([second.prompt,second.prompt])
    expect(room.rounds[0]!.replies.map(r=>r.citations.length)).toEqual([3,3])
    service.workbenchData(event,id,'unload')
    await expect(cmd({kind:'preview',revision:room.revision,ask:{archiveRoundId:room.rounds[0]!.id,
      snapshotId:'',channelId:'channel-a',modelId:'model-a',question:'追问',audience:'analyst'}})).rejects.toThrow('重新授权')
    expect(prompts).toHaveLength(2)
  } finally {
    server.stop(true)
    service.closeWorkbenchBrowser(event,id)
    picked=old
  }
},15000)

test('G68/G72 断开 MCP 立即撤销已选摘录，迟到的两份回复不能落入协同历史',async()=>{
  const event={sender:{id:984}} as unknown as IpcMainInvokeEvent
  const {sessionId:id}=await service.openWorkbenchBrowser(event,{
    projectId:'mcp-lease',workspaceId:'workspace-a',bounds:{x:0,y:0,width:800,height:600},
  })
  const connector=await import('./workbench-connector')
  let active=true
  let released=0
  const connect=spyOn(connector,'connectResourceList').mockImplementation(async()=>({
    choices:[{id:randomUUID(),label:'报告'}],
    check:()=>{if(!active)throw Error('连接已撤权')},
    read:async()=>({kind:'connector',label:'本机指标',snapshot:(await controller.captureSnapshot()).snapshot,
      rows:[{location:'第 1 行',text:'受控摘录3344'},{location:'第 2 行',text:'未选行9999'}]}),
    release:()=>{released++},
  }))
  const received=Promise.withResolvers<void>()
  const release=Promise.withResolvers<void>()
  const calls:string[]=[]
  const server=Bun.serve({hostname:'127.0.0.1',port:0,async fetch(req){
    calls.push(await req.text())
    if(calls.length===2)received.resolve()
    await release.promise
    return Response.json({id:'qa',model:'model-a',created:1,object:'chat.completion',
      choices:[{index:0,finish_reason:'stop',message:{role:'assistant',content:JSON.stringify({message:'迟到的结果',citations:[1]})}}]})
  }})
  endpoint='http://127.0.0.1:'+server.port+'/v1'
  const cmd=(c:import('@gravitas/shared').RoomCommand)=>service.workspaceRoom(event,id,c)
  try {
    const [resource]=await service.listWorkbenchResources(event,id,'qa')
    const reading=await service.readWorkbenchSource(event,id,{kind:'connector',resourceId:resource!.id})
    const picks=[{snapshotId:reading!.snapshot.snapshotId,row:0}]
    const {snapshot}=service.compareWorkbenchSources(event,id,picks)
    const ask={snapshotId:snapshot.snapshotId,modelId:'model-a',channelId:'channel-a',audience:'independent' as const,question:'核对'}
    const preview=async()=>(await cmd({kind:'preview',revision:0,ask})).preview!
    const first=await preview()
    active=false
    await expect(cmd({kind:'submit',revision:0,token:first.token})).rejects.toThrow('已撤权')
    expect(calls).toHaveLength(0)
    active=true
    await cmd({kind:'submit',revision:0,token:(await preview()).token})
    await received.promise
    service.workbenchData(event,id,'disconnect')
    service.workbenchData(event,id,'disconnect')
    expect(released).toBe(1)
    expect(()=>service.compareWorkbenchSources(event,id,picks)).toThrow('移除')
    release.resolve()
    let {room}=await cmd({kind:'read'})
    for(let i=0;i<100 && room.rounds[0]!.replies.some(m=>m.state==='working');i++){
      await Bun.sleep(10)
      room=(await cmd({kind:'read'})).room
    }
    expect(room.rounds[0]!.replies.map(m=>m.failure)).toEqual(['access','access'])
    expect(room.evidence[0]).toMatchObject({adapter:'mcp',allowArchive:false,text:''})
    expect(JSON.stringify(room)).not.toMatch(/受控摘录3344|未选行9999|迟到的结果/)
    expect(calls.every(c=>c.includes('受控摘录3344')&&!c.includes('未选行9999'))).toBe(true)
    await expect(cmd({kind:'preview',revision:room.revision,ask:{...ask,archiveRoundId:room.rounds[0]!.id}})).rejects.toThrow()
    expect(calls).toHaveLength(2)
  } finally {
    release.resolve()
    server.stop(true)
    service.closeWorkbenchBrowser(event,id)
    connect.mockRestore()
  }
},12000)

test('项目选区只对已预览的普通会话生效，换版、换会话、重复提交均拒绝', async () => {
  const event = { sender: { id: 910 } } as unknown as IpcMainInvokeEvent
  const { sessionId } = await service.openWorkbenchBrowser(event, {
    workspaceId: 'workspace-a', projectId: 'studio', bounds: { x: 0, y: 0, width: 800, height: 600 },
  })
  selection = '分子 43'
  const request = { sessionId, agentSessionId: 'studio-a', channelId: 'channel-a', modelId: 'model-a', userMessage: '核对选区' }
  const prepare = async () => {
    const { snapshot } = await service.captureWorkbenchBrowserSnapshot(event, sessionId, 'selection')
    const draft = { ...request, snapshotId: snapshot.snapshotId }
    for (const agentSessionId of ['studio-owner', 'agent-1']) {
      expect(() => service.previewWorkbenchSnapshot(event, { ...draft, agentSessionId })).toThrow('普通项目会话')
    }
    const preview = service.previewWorkbenchSnapshot(event, draft)
    expect(preview.text).toBe(selection)
    return { ...request, sessionId: 'studio-a', workspaceId: 'workspace-a', clientQueueId: preview.clientQueueId,
      sourceSnapshot: { sessionId, snapshotId: snapshot.snapshotId } }
  }
  const input = await prepare()
  await expect(service.resolveConfirmedSnapshot(event, { ...input, sessionId: 'studio-b' })).rejects.toThrow('目标会话')
  const result = await service.resolveConfirmedSnapshot(event, input)
  expect(result.runtimeInstruction).not.toContain('分母 67')
  expect(result.disableTools).toBe(true)
  await expect(service.resolveConfirmedSnapshot(event, input)).rejects.toThrow('已提交')
  const stale = await prepare()
  currentText = '分子 45，分母 67'
  await expect(service.resolveConfirmedSnapshot(event, stale)).rejects.toThrow('已变化')
  service.closeWorkbenchBrowser(event, sessionId)
})

test('独立交卷前重新核对网页版本，阻断旧选区并保留原讨论', async () => {
  const event = { sender: { id: 911 } } as unknown as IpcMainInvokeEvent
  const { sessionId } = await service.openWorkbenchBrowser(event, {
    workspaceId: 'workspace-a', projectId: 'review-studio', bounds: { x: 0, y: 0, width: 800, height: 600 },
  })
  const { snapshot } = await service.captureWorkbenchBrowserSnapshot(event, sessionId)
  const { room } = await service.workspaceRoom(event, sessionId, { kind: 'read' })
  const { preview } = await service.workspaceRoom(event, sessionId, { kind: 'preview', revision: room.revision,
    ask: { snapshotId: snapshot.snapshotId, channelId: 'channel-a', modelId: 'model-a', audience: 'independent', question: '核对' } })
  currentText = '分子 46，分母 67'
  await expect(service.workspaceRoom(event, sessionId, { kind: 'submit', revision: room.revision, token: preview!.token })).rejects.toThrow('已变化')
  expect((await service.workspaceRoom(event, sessionId, { kind: 'read' })).room.rounds).toHaveLength(0)
  service.closeWorkbenchBrowser(event, sessionId)
})

test('项目引用绑定窗口、普通项目会话、当前授权和原件，只能确认一次', async () => {
  const windowEvent = { sender:{ id:41, isDestroyed:()=>false } } as unknown as IpcMainInvokeEvent
  let content = '本轮公开段落'
  mock.module('./project-studio-service', () => ({ readStudioSource:async () => ({ text:content, source:'口径',version:'v1' }) }))
  try {
    const freeze = () => service.freezeStudioSource(windowEvent, { projectId:'studio', workspaceId:'workspace-a',kind:'board',expected:'test' },()=>true)
    const ref = await freeze()
    const request = { ...ref, channelId:'channel-a',modelId:'model-a',userMessage:'核对数字',agentSessionId:'studio-chat' }
    await expect(service.previewCurrentSnapshot({ sender:{id:11} } as unknown as IpcMainInvokeEvent,request)).rejects.toThrow()
    await expect(service.previewCurrentSnapshot(windowEvent,{...request,agentSessionId:'studio-owner'})).rejects.toThrow()
    const preview = await service.previewCurrentSnapshot(windowEvent,request)
    const input = { sessionId:'studio-chat',sourceSnapshot:ref,workspaceId:'workspace-a',userMessage:request.userMessage,
      modelId:request.modelId,channelId:request.channelId,clientQueueId:preview.clientQueueId }
    expect(()=>service.resolveWorkbenchSnapshotForAgent(windowEvent,input)).toThrow()
    await expect(service.resolveConfirmedSnapshot(windowEvent,{...input,userMessage:'改过'})).rejects.toThrow()
    const accepted = await service.resolveConfirmedSnapshot(windowEvent,input)
    expect(accepted.runtimeInstruction).toContain(content)
    await expect(service.resolveConfirmedSnapshot(windowEvent,input)).rejects.toThrow()
    const another = await freeze()
    const changed = await service.previewCurrentSnapshot(windowEvent,{...request,...another})
    content='换版'
    await expect(service.resolveConfirmedSnapshot(windowEvent,{ ...input,sourceSnapshot:another,clientQueueId:changed.clientQueueId })).rejects.toThrow()
    content='本轮公开段落'
    await expect(service.previewCurrentSnapshot(windowEvent,{...request,...another})).rejects.toThrow()
    const removed = await freeze()
    bound=false
    await expect(service.previewCurrentSnapshot(windowEvent,{...request,...removed})).rejects.toThrow()
  } finally {
    bound=true
  }
})

test('成员页只允许当前项目改派和调整读取权限，旧修订与跨项目请求失效', () => {
  const scope = {projectId:'team-p',workspaceId:'workspace-a'}
  const view = service.workspaceTeam(scope,{kind:'read'})
  const bind = {kind:'bind',agent:'analyst',employeeId:'member',revision:view.revision} as const
  expect(() => service.workspaceTeam({...scope,projectId:'another'},bind)).toThrow()
  expect(() => service.workspaceTeam({...scope,accountRef:'secondary'},bind)).toThrow()
  expect(() => service.workspaceTeam(scope,{kind:'pause'} as never)).toThrow()
  expect(() => service.workspaceTeam(scope,{...bind,employeeId:'outside'})).toThrow()
  const assigned = service.workspaceTeam(scope,bind)
  expect(assigned.bindings.analyst?.capabilityIds).toEqual(['role-v3'])
  expect(assigned).not.toHaveProperty('rounds')
  expect(() => service.workspaceTeam(scope,bind)).toThrow()
  expect(() => service.workspaceTeam(scope,{...bind,agent:'reviewer',revision:assigned.revision})).toThrow()
  const result=service.workspaceTeam(scope,{kind:'resourceAccess',agent:'analyst',resource:'sqlite',allow:false,revision:assigned.revision})
  expect(result.deniedResources?.analyst).toEqual(['sqlite'])
  expect(result.deniedResources?.reviewer).toBeUndefined()
  expect(service.workspaceTeam(scope,{kind:'read'})).toEqual(result)
})
test('用户接管时不读取跟进页面，接管后立即交还也丢弃在途结果', async () => {
  const sender = { id: 519, mainFrame: {} }
  mock.module('../main-window', () => ({ getMainWindow: () => ({ webContents: sender }) }))
  const event = { sender, senderFrame: sender.mainFrame } as unknown as IpcMainInvokeEvent
  const scope = { workspaceId: 'workspace-a', projectId: 'watch-control' }
  const { changeWatch } = await import('./workbench-watch')
  const { sessionId } = await service.openWorkbenchBrowser(event, { ...scope, bounds: { x: 1, y: 1, width: 500, height: 400 } })
  const first = changeWatch(scope, { kind: 'start', snapshotId: 'selected', row: 0, minutes: 5, until: Date.now() + 3600000 }, {
    kind: 'webpage', label: '合成页', rows: [{ location: '第 1 行', text: '合计 100 元' }],
    snapshot: { snapshotId: 'selected', sourceId: 'page', version: '1', filterDigest: 'jan', capturedAt: Date.now(),
      coverage: 'complete', contentDigest: 'a'.repeat(64), missingReasons: [] },
  })!
  const check = () => service.workbenchWatch(event, sessionId, { kind: 'check', revision: first.revision })
  const capture = controller.captureSnapshot
  try {
    await service.workbenchControl(event, 'take')
    await expect(check()).rejects.toThrow('接管')
    expect(captureSequence).toBe(0)
    await service.workbenchControl(event, 'return')
    controller.captureSnapshot = async () => {
      const page = await capture()
      await service.workbenchControl(event, 'take')
      await service.workbenchControl(event, 'return')
      return page
    }
    await expect(check()).rejects.toThrow('接管')
    expect(captureSequence).toBe(1)
    expect(changeWatch(scope, { kind: 'status' })).toEqual(first)
  } finally {
    controller.captureSnapshot = capture
    await service.workbenchControl(event, 'return')
    changeWatch(scope, { kind: 'cancel', revision: changeWatch(scope, { kind: 'status' })!.revision })
    service.closeWorkbenchBrowser(event, sessionId)
  }
})
test('人工纠正对照仅替换指定预览，按原始行和数字重算并隔离记录', async () => {
  const event = { sender: { id: 613 } } as unknown as IpcMainInvokeEvent
  const scope = { workspaceId: 'workspace-a', accountRef: 'correction' }
  const { sessionId } = await service.openWorkbenchBrowser(event, { ...scope, bounds: { x: 1, y: 1, width: 500, height: 400 } })
  try {
    currentText = '金额 10 元'
    const page = await service.captureWorkbenchBrowserSnapshot(event, sessionId)
    const web = await service.readWorkbenchSource(event, sessionId, { kind: 'webpage', snapshotId: page.snapshot.snapshotId })
    writeFileSync(picked, '上月,15元\n本月,16元,18元')
    const file = await service.readWorkbenchSource(event, sessionId, { kind: 'file' })
    const picks = [web!, file!].map(doc => ({ snapshotId: doc.snapshot.snapshotId, row: 0, numberIndex: 0 }))
    const compare = (next = picks, id?: string) => service.compareWorkbenchSources(event, sessionId, next, id)
    const prior = compare()
    const id = prior.snapshot.snapshotId
    const separate = compare(picks.slice(0, 1))
    const preview = (snapshotId: string) => service.previewWorkbenchSnapshot(event,
      { sessionId, snapshotId, channelId: 'channel-a', modelId: 'model-a', userMessage: '核对' })
    const original = preview(id)
    expect(original.text).toContain('5 元')
    service.resolveWorkbenchSnapshotForAgent(event, {
      sessionId: 'agent-0', workspaceId: scope.workspaceId, channelId: 'channel-a', modelId: 'model-a', userMessage: '核对',
      clientQueueId: original.clientQueueId, sourceSnapshot: { sessionId, snapshotId: id },
    })
    expect(() => compare(picks, id)).toThrow('没有变化')
    expect(() => compare(picks.slice(0, 1), id)).toThrow('同一组')
    const corrected = [picks[0]!, { ...picks[1]!, row: 1, numberIndex: 1 }]
    const result = compare(corrected, id)
    expect(result.difference).toContain('8 元')
    expect(service.workbenchFileQuestions(event, sessionId, file!.snapshot.snapshotId)).toMatchObject([
      { state: 'same', corrected: true, citation: 2, sessionId: 'agent-0' },
    ])
    expect(result.text).not.toContain('上月')
    expect(() => preview(id)).toThrow('无权预览')
    expect(() => compare(corrected, id)).toThrow('原对照')
    expect(preview(separate.snapshot.snapshotId).text).toBe(separate.text)
    const history = service.workbenchLibrary(event, sessionId).corrections
    expect(history).toHaveLength(1)
    expect(history?.[0]).toMatchObject({ from: prior.snapshot.version, to: result.snapshot.version,
      changes: [{ citation: 2, before: { row: 0, numberIndex: 0 }, after: { row: 1, numberIndex: 1 } }] })
    expect(JSON.stringify(history)).not.toMatch(/上月|本月|15元|对照.csv|PRIVATE|https:/)
    const other=await service.openWorkbenchBrowser(event,{...scope,accountRef:'other',bounds:{x:0,y:0,width:500,height:400}})
    expect(service.workbenchLibrary(event,other.sessionId).corrections).toBeUndefined()
    service.closeWorkbenchBrowser(event,other.sessionId)
    expect(service.workbenchLibrary(event, sessionId, { kind: 'clear-corrections' }).corrections).toHaveLength(0)
  } finally { service.closeWorkbenchBrowser(event, sessionId) }
})

test('文件提问按确认轮次追溯，跨窗口重读只标记变化原文，撤销后清空', async () => {
  const event = { sender: { id: 614 } } as unknown as IpcMainInvokeEvent
  const scope = { workspaceId: 'workspace-a', accountRef: 'follow' }
  const open = async (accountRef = scope.accountRef) => (await service.openWorkbenchBrowser(event, { ...scope, accountRef,
    bounds: { x: 1, y: 1, width: 500, height: 400 } })).sessionId
  let sessionId = await open()
  const read = async () => (await service.readWorkbenchSource(event, sessionId, { kind: 'file' }))!.snapshot.snapshotId
  const uses = (id: string) => service.workbenchFileQuestions(event, sessionId, id)
  try {
    writeFileSync(picked, '隐私指标,15元\n未改,11元\n移除,20元')
    const snapshotId = await read()
    const prompts = [0, 1, 2].map(row => {
      const result = service.compareWorkbenchSources(event, sessionId, [{ snapshotId, row }])
      const request = { sessionId, snapshotId: result.snapshot.snapshotId, channelId: 'channel-a', modelId: 'model-a', userMessage: '核对' }
      const preview = service.previewWorkbenchSnapshot(event, request)
      return { ...request, sessionId: 'agent-' + row, workspaceId: 'workspace-a', clientQueueId: preview.clientQueueId,
        sourceSnapshot: { sessionId, snapshotId: request.snapshotId } }
    })
    expect(uses(snapshotId)).toEqual([])
    service.closeWorkbenchBrowser(event, sessionId)
    for (const input of [...prompts, prompts[0]!]) service.resolveWorkbenchSnapshotForAgent(event, input)
    sessionId = await open('another')
    expect(uses(await read())).toEqual([])
    service.closeWorkbenchBrowser(event, sessionId)
    sessionId = await open()
    writeFileSync(picked, '隐私指标,18元\n未改,11元')
    const next = await read()
    const results = uses(next)
    expect(results.map(q => q.currentRow)).toEqual([undefined, 1, 0])
    expect(results.every(q => !q.excerpts)).toBe(true)
    expect(service.workbenchFileQuestions(event, sessionId, next, prompts[0]!.snapshotId)[2]?.excerpts).toEqual([])
    expect(() => service.workbenchFileQuestions(event, sessionId, next, 'other')).toThrow('已失效')
    expect(results.map(item => [item.sessionId, item.state])).toEqual([
      ['agent-2', 'unresolved'], ['agent-1', 'unchanged'], ['agent-0', 'changed'],
    ])
    expect(JSON.stringify(results)).not.toMatch(/隐私指标|未改|移除|核对|15元|对照.csv/)
    expect(JSON.stringify(service.workbenchLibrary(event, sessionId))).not.toContain('agent-0')
    service.workbenchLibrary(event, sessionId, { kind: 'clear-file-questions' })
    expect(uses(next)).toEqual([])
    service.removeWorkbenchSource(event, sessionId, next)
    expect(() => uses(next)).toThrow('重新读取')
  } finally { service.closeWorkbenchBrowser(event, sessionId) }
})

test('答复网页标注只回跳同版唯一原文，登录、换版、伪造轮次或清空后阻断', async () => {
  const event = { sender: { id: 721 } } as unknown as IpcMainInvokeEvent
  const scope = { workspaceId: 'workspace-a', accountRef: 'answer' }
  const { sessionId } = await service.openWorkbenchBrowser(event, { ...scope, bounds: { x: 1, y: 1, width: 500, height: 400 } })
  try {
    const { snapshot } = await service.captureWorkbenchBrowserSnapshot(event, sessionId)
    const key = snapshot.snapshotId
    await service.readWorkbenchSource(event, sessionId, { kind: 'webpage', snapshotId: key })
    answerTurn = service.compareWorkbenchSources(event, sessionId, [{ snapshotId: key, row: 0 }]).snapshot.snapshotId
    const request = { sessionId, snapshotId: answerTurn, channelId: 'channel-a', modelId: 'model-a', userMessage: '核对' }
    const preview = service.previewWorkbenchSnapshot(event, request)
    service.resolveWorkbenchSnapshotForAgent(event, { ...request, sessionId: 'agent-1', workspaceId: 'workspace-a',
      clientQueueId: preview.clientQueueId, sourceSnapshot: { sessionId, snapshotId: answerTurn } })
    const locate = (id = answerTurn) => service.locateAnswerQuote(event, sessionId, key, id, 1)
    expect(await locate()).toBe('located')
    await expect(locate('forged')).rejects.toThrow('失效')
    await expect(service.locateAnswerQuote(event, sessionId, key, answerTurn, 2)).rejects.toThrow('失效')
    login = true
    expect(await locate()).toBe('changed')
    login = false
    currentText = '分子 44，分母 67'
    expect(await locate()).toBe('changed')
    service.workbenchLibrary(event, sessionId, { kind: 'clear-file-questions' })
    await expect(locate()).rejects.toThrow('失效')
  } finally {
    answerTurn = ''
    service.closeWorkbenchBrowser(event, sessionId)
  }
})

test('浏览记录 IPC 只接受主窗口主框架的有效会话，跨窗口读取和删除均不落盘', async () => {
  const { WORKBENCH_BROWSER_IPC_CHANNELS: channels } = await import('@gravitas/shared')
  const { registerWorkbenchBrowserIpc } = await import('./workbench-browser-ipc')
  const { readLibrary } = await import('./workbench-browser-library')
  type Handler = Parameters<import('electron').IpcMain['handle']>[1]
  const handlers=new Map<string,Handler>()
  registerWorkbenchBrowserIpc({handle:(key,fn)=>{handlers.set(key,fn)}})
  expect([...handlers.keys()].sort()).toEqual(Object.values(channels).sort())
  const frame={detached:false}
  const sender={id:786,mainFrame:frame,isDestroyed:()=>false}
  const event={sender,senderFrame:frame} as unknown as IpcMainInvokeEvent
  const host={webContents:sender,isDestroyed:()=>false} as unknown as import('electron').BrowserWindow
  let current: typeof host | null=host
  mock.module('../main-window',()=>({getMainWindow:()=>current}))
  const scope={workspaceId:'workspace-a',projectId:'library-qa',accountRef:randomUUID()}
  const input={...scope,bounds:{x:0,y:0,width:540,height:300}}
  const invoke=async (e:IpcMainInvokeEvent,channel:string,...args:unknown[])=>handlers.get(channel)!(e,...args)
  const {sessionId}=await service.openWorkbenchBrowser(event,input)
  try {
    service.syncWorkbench(event,sessionId)
    service.bookmarkWorkbench(event,sessionId)
    selection='分母 67'
    const {evidence}=await service.createWorkbenchBrowserEvidence(event,sessionId)
    const original=readLibrary(scope)
    expect(original.excerpts[0]?.quote).toBe(selection)
    const actions=[undefined,{kind:'remove-evidence',evidenceId:evidence.evidenceId},{kind:'clear-history'},
      {kind:'remove-bookmark',url:original.bookmarks[0]!.url},{kind:'clear-corrections'},{kind:'clear-file-questions'},{kind:'forget-tabs'}]
    current=null
    await expect(invoke(event,channels.LIBRARY,sessionId)).rejects.toThrow('主窗口')
    current=host
    frame.detached=true
    await expect(invoke(event,channels.LIBRARY,sessionId)).rejects.toThrow('主窗口')
    frame.detached=false
    for(const other of [
      {...event,sender:{...sender,id:787}}, {...event,senderFrame:{}}, {...event,senderFrame:null},
    ] as unknown as IpcMainInvokeEvent[]) {
      for (const channel of Object.values(channels)) {
        await expect(invoke(other,channel)).rejects.toThrow('主窗口')
      }
      for(const action of actions) {
        await expect(invoke(other,channels.LIBRARY,scope,action)).rejects.toThrow('主窗口')
        await expect(invoke(other,channels.LIBRARY,sessionId,action)).rejects.toThrow('主窗口')
      }
      await expect(invoke(other,channels.OPEN,input)).rejects.toThrow('主窗口')
      await expect(invoke(other,channels.BOOKMARK,sessionId)).rejects.toThrow('主窗口')
    }
    await expect(invoke(event,channels.LIBRARY,scope)).rejects.toThrow('无权')
    await expect(invoke(event,channels.LIBRARY,'missing')).rejects.toThrow('无权')
    const foreign={...event,sender:{...sender,id:788}} as unknown as IpcMainInvokeEvent
    const other=await service.openWorkbenchBrowser(foreign,{...input,accountRef:'foreign'})
    for(const action of actions) {
      await expect(invoke(event,channels.LIBRARY,other.sessionId,action)).rejects.toThrow('无权')
    }
    service.closeWorkbenchBrowser(foreign,other.sessionId)
    bound=false
    for(const action of actions) await expect(invoke(event,channels.LIBRARY,sessionId,action)).rejects.toThrow('绑定')
    bound=true
    expect(readLibrary(scope)).toEqual(original)
    expect(await invoke(event,channels.LIBRARY,sessionId)).toEqual(original)
    expect((await invoke(event,channels.LIBRARY,sessionId,actions[1])).excerpts).toHaveLength(0)
    service.closeWorkbenchBrowser(event,sessionId)
    for(const action of actions) await expect(invoke(event,channels.LIBRARY,sessionId,action)).rejects.toThrow('无权')
    expect(readLibrary(scope).bookmarks).toHaveLength(1)
  } finally {
    bound=true
    current=null
  }
})
