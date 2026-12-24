import { afterAll, beforeAll, describe, expect, mock, test } from 'bun:test'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentSendInput } from '@gravitas/shared'
import type { HeadlessAgentRunCallbacks } from './agent-headless-runner-registry'
import { buildElectronMock } from './testing/electron-mock'

const directory = mkdtempSync(join(tmpdir(), 'gravitas-collaboration-stop-'))
const originalConfig = process.env.PROMA_TEST_CONFIG_DIR
process.env.PROMA_TEST_CONFIG_DIR = join(directory, 'config')
mock.module('electron', () => buildElectronMock())

const { createChannel } = await import('./channel-manager')
const { appendAgentMessage, createAgentSession, getAgentSessionMeta, updateAgentSessionMeta } = await import('./agent-session-manager')
const store = await import('./project-sqlite-store')
const { createAgentWorkspace } = await import('./agent-workspace-manager')
const { createCollaborationDelegations, registerCollaborationEventBus, stopDelegation } = await import('./agent-collaboration-tools')
const { setAgentStopper, setHeadlessAgentRunner } = await import('./agent-headless-runner-registry')

const { AgentEventBus } = await import('./agent-event-bus')
const { bindWorkspaceToProject, unbindWorkspaceFromProject } = await import('./project-workspace-bindings')
const { listWorkspaceCollaborationRuns } = await import('./workspace-collaboration-runs')
const { beginFileMutation, settleFileMutation } = await import('./agent-runtime/file-mutation-journal')

const bus = new AgentEventBus()
const callbacksBySession = new Map<string, HeadlessAgentRunCallbacks>()
let activeRun: { input: AgentSendInput; callbacks: HeadlessAgentRunCallbacks } | undefined

beforeAll(async () => {
  await store.initProjectDb()
  registerCollaborationEventBus(bus)
  setHeadlessAgentRunner(async (input, callbacks) => {
    activeRun = { input, callbacks }
    callbacksBySession.set(input.sessionId, callbacks)
  })
  setAgentStopper((sessionId, expectedGeneration) => ({
    sessionId,
    expectedGeneration,
    activeGeneration: expectedGeneration,
    requestAccepted: true,
    stopped: false,
    reason: 'stop-request-accepted',
    processTermination: 'NOT_VERIFIED',
  }))
})

afterAll(() => {
  store.closeProjectDb()
  if (originalConfig === undefined) delete process.env.PROMA_TEST_CONFIG_DIR
  else process.env.PROMA_TEST_CONFIG_DIR = originalConfig
  rmSync(directory, { recursive: true, force: true })
})

describe('协作子会话停止真实性', () => {
  test('Given Runtime 只接受停止请求 When 停止委派 Then 不立即伪报 stopped/cancelled', () => {
    const channel = createChannel({
      name: '协作停止测试',
      provider: 'openai',
      baseUrl: 'https://example.invalid',
      apiKey: 'not-a-real-key',
      enabled: true,
      models: [{ id: 'model', name: 'model', enabled: true }],
    })
    const project = store.createProject({ title: '协作停止项目', description: '' })
    const workspace = createAgentWorkspace('协作停止工作区')
    const parent = createAgentSession('父会话', channel.id, workspace.id, 'model', 'claude')
    updateAgentSessionMeta(parent.id, { projectId: project.id })
    const created = createCollaborationDelegations(
      { sessionId: parent.id, channelId: channel.id, workspaceId: workspace.id, modelId: 'model', agentRuntime: 'pi', permissionMode: 'plan' },
      [{ title: '子任务', task: '执行一个等待停止的测试任务' }],
    )
    expect(created.failures).toEqual([])
    const delegation = created.delegations[0]!
    expect(activeRun?.input).toMatchObject({ sessionId: delegation.childSessionId, agentRuntime: 'pi', modelId: 'model' })
    expect(getAgentSessionMeta(delegation.childSessionId)?.agentRuntime).toBe('pi')

    expect(stopDelegation(parent.id, delegation.delegationId)).toMatchObject({
      stopped: false,
      stopRequested: true,
      stopConfirmation: {
        requestAccepted: true,
        stopped: false,
        processTermination: 'NOT_VERIFIED',
      },
    })
    expect(getAgentSessionMeta(delegation.childSessionId)?.delegationStatus).toBe('running')

    activeRun?.callbacks.onComplete([], { stoppedByUser: true })
    expect(getAgentSessionMeta(delegation.childSessionId)?.delegationStatus).toBe('cancelled')
  })
})

test('同一委派批次可回看等待原因、已落盘产物和会话，另一批及另一项目保持独立', async () => {
  const channel = createChannel({
    name: '协作回看测试', provider: 'openai', baseUrl: 'https://example.invalid', apiKey: 'not-a-real-key',
    enabled: true, models: [{ id: 'model', name: 'model', enabled: true }],
  })
  const project = store.createProject({ title: '协作回看', description: '' })
  const other = store.createProject({ title: '另一项目', description: '' })
  const root = realpathSync(directory)
  const workspace = createAgentWorkspace('协作回看工作区', root)
  bindWorkspaceToProject(project.id, workspace.id)
  bindWorkspaceToProject(other.id, workspace.id)
  const parent = createAgentSession('研究主会话', channel.id, workspace.id, 'model', 'pi')
  updateAgentSessionMeta(parent.id, { projectId: project.id })
  const context = { sessionId: parent.id, channelId: channel.id, workspaceId: workspace.id, modelId: 'model', agentRuntime: 'pi' as const }
  const batch = createCollaborationDelegations(context, [
    { title: '材料汇总', task: '整理材料到文件' }, { title: '核对引用', task: '向用户确认资料来源' },
  ], '并行研究')
  expect(batch.failures).toEqual([])
  const [completed, blocked] = batch.delegations.map((branch) => branch.childSessionId)
  if (!completed || !blocked) throw new Error('缺少两个并行分支')
  bus.emit(blocked, { kind: 'proma_event', event: {
    type: 'ask_user_request',
    request: { requestId: 'fixture', sessionId: blocked, questions: [{ question: '确认资料来源？', options: [] }], toolInput: {} },
  } })
  const read = (runId?: string) => listWorkspaceCollaborationRuns(project.id, workspace.id, { runId, isActive: () => false })
  const [live] = await read()
  expect(live).toMatchObject({ title: '并行研究', branches: [
    { sessionId: completed, status: 'running' }, { sessionId: blocked, status: 'blocked', blockers: ['确认资料来源？'] },
  ] })
  const file = join(root, '材料.md')
  const mutation = await beginFileMutation({ sessionId: completed, tool: 'Write', path: file })
  expect(mutation).toBeDefined()
  writeFileSync(file, '已汇总资料')
  await settleFileMutation(mutation, 'ok')
  const message = { id: 'result', role: 'assistant' as const, content: '材料已汇总', createdAt: Date.now() }
  appendAgentMessage(completed, message)
  callbacksBySession.get(completed)?.onComplete([message])
  callbacksBySession.get(blocked)?.onError('fixture failure')
  appendAgentMessage(completed, { ...message, id: 'follow-up', content: '后续会话回复' })
  const second = createCollaborationDelegations(context, [{ title: '复核', task: '再核对一次' }], '复核运行')
  expect(second.failures).toEqual([])
  const legacy = createAgentSession('历史分支', channel.id, workspace.id, 'model', 'pi')
  updateAgentSessionMeta(legacy.id, { parentSessionId: parent.id, sourceDelegationId: 'legacy', delegationStatus: 'running' })
  const runs = await read(live!.id)
  expect(runs).toHaveLength(3)
  expect(runs.find((run) => run.id === live!.id)).toMatchObject({ parentSessionId: parent.id, branches: [
    { sessionId: completed, status: 'completed', output: '材料已汇总', artifacts: ['材料.md'] },
    { sessionId: blocked, status: 'failed', blockers: [] },
  ] })
  expect(runs.find((run) => run.legacy)?.branches[0]?.status).toBe('interrupted')
  expect(await listWorkspaceCollaborationRuns(other.id, workspace.id, { isActive: () => false })).toEqual([])
  unbindWorkspaceFromProject(project.id, workspace.id)
  await expect(read()).rejects.toThrow('工作空间未绑定')
})
