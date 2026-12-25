import { afterAll, describe, expect, mock, spyOn, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentGoalCheckpoint, AgentQueryInput, AgentProviderAdapter, AgentRuntime, AgentStreamPayload, SDKMessage } from '@gravitas/shared'
import type { ProviderAgnosticAgentQueryOptions } from './adapters/provider-agnostic-agent-adapter'
import type { PiAgentQueryOptions } from './adapters/pi-agent-adapter'
import { buildElectronMock } from './testing/electron-mock'

const originalConfig = process.env.PROMA_TEST_CONFIG_DIR
const directory = mkdtempSync(join(tmpdir(), 'gravitas-goal-run-'))
process.env.PROMA_TEST_CONFIG_DIR = directory
mock.module('electron', () => buildElectronMock())
const projectStore = await import('./project-sqlite-store')
await projectStore.initProjectDb()
const { AgentOrchestrator } = await import('./agent-orchestrator')
const { AgentEventBus } = await import('./agent-event-bus')
const { createElectronRuntimeServices } = await import('./agent-runtime/runtime-services')
const { createChannel } = await import('./channel-manager')
const { createAgentSession, getAgentSessionSDKMessages } = await import('./agent-session-manager')
const { createAgentWorkspace } = await import('./agent-workspace-manager')
const { GoalCoordinator } = await import('./goal-runtime/goal-coordinator')
const { ElectronGoalStore } = await import('./goal-runtime/goal-store')
const { permissionService } = await import('./agent-permission-service')

afterAll(async () => {
  // 本地异步审计写入结束后才还原配置环境。
  await Bun.sleep(20)
  projectStore.closeProjectDb()
  if (originalConfig === undefined) delete process.env.PROMA_TEST_CONFIG_DIR
  else process.env.PROMA_TEST_CONFIG_DIR = originalConfig
  rmSync(directory, { recursive: true, force: true })
})

const complete: AgentGoalCheckpoint = { outcome: 'complete', summary: 'fixture完成', completed: [], evidence: [] }
const callbacks = { onError: () => {}, onComplete: () => {}, onTitleUpdated: () => {} }

function fixture(runtime: Extract<AgentRuntime, 'ai-sdk' | 'pi'> = 'ai-sdk', terminal?: SDKMessage) {
  const channel = createChannel({ name: '离线fixture', provider: 'openai', baseUrl: 'https://fixture.invalid', apiKey: 'not-a-real-key', models: [], enabled: true })
  const workspace = createAgentWorkspace(`Goal fixture ${channel.id}`)
  const session = createAgentSession('Goal调用测试', channel.id, workspace.id, 'fixture-model', runtime)
  const c = new GoalCoordinator()
  const goal = c.create({ sessionId: session.id, runtime, workspaceId: workspace.id, objective: 'fixture' })
  const entries: Array<{ options: AgentQueryInput; checkpoint?: (input: AgentGoalCheckpoint) => Promise<void>; release: () => void }> = []
  const adapter: AgentProviderAdapter = {
    query(input) {
      const gate = Promise.withResolvers<void>()
      const checkpoint = runtime === 'pi'
        ? (input as PiAgentQueryOptions).toolContextOverrides?.onGoalCheckpoint
        : (input as ProviderAgnosticAgentQueryOptions).onGoalCheckpoint
      entries.push({ options: input, checkpoint, release: () => gate.resolve() })
      return {
        async *[Symbol.asyncIterator]() {
          await gate.promise
          yield terminal ?? ({ type: 'result', subtype: 'success' } as SDKMessage)
        },
      }
    },
    abort() {}, dispose() {},
  }
  let captures = 0
  let afterPrepared: (() => void) | undefined
  const bus = new AgentEventBus()
  const o = new AgentOrchestrator(adapter, bus, createElectronRuntimeServices(bus), (sid) => {
    captures++
    const run = c.captureRun(sid)
    if (!run) return undefined
    return { ...run, onPrepared: async (request) => { await run.onPrepared(request); afterPrepared?.() } }
  })
  const input = { sessionId: session.id, workspaceId: workspace.id, channelId: channel.id, modelId: 'fixture-model', agentRuntime: runtime, userMessage: '', startedAt: 123 }
  return { c, o, goal, entries, input, bus, captures: () => captures, setAfterPrepared: (hook: () => void) => { afterPrepared = hook } }
}

async function entry(w: ReturnType<typeof fixture>, index: number) {
  for (let i = 0; i < 100 && !w.entries[index]; i++) await Bun.sleep(5)
  const result = w.entries[index]
  if (!result) throw new Error('fixture未进入实际query边界')
  return result
}

describe('真实Orchestrator Goal闭包边界（离线adapter）', () => {
  test('Pi 正常结束迭代但末条 assistant 为错误时，回调报告失败', async () => {
    const w = fixture('pi', {
      type: 'assistant', message: { content: [], stop_reason: 'error' }, parent_tool_use_id: null,
      error: { message: '400: litellm.ContextWindowExceededError' },
    })
    let subtype: string | undefined
    const running = w.o.sendMessage({ ...w.input, userMessage: '分析' }, {
      ...callbacks, onComplete: (_, options) => { subtype = options?.resultSubtype },
    })
    const e = await entry(w, 0)
    e.release()
    await running
    expect(subtype).toBe('error_during_execution')
    const { listAgentTraces, readAgentTraceLedger } = await import('./agent-trace')
    const { runs } = await listAgentTraces(w.input.sessionId)
    const { rows } = await readAgentTraceLedger(w.input.sessionId, runs[0]!.traceId)
    expect(rows.at(-1)).toMatchObject({ kind: 'run_ended', outcome: 'failed' })
  })

  for (const runtime of ['ai-sdk', 'pi'] as const) {
    test(`Given 工作台冻结快照 When ${runtime} 接收请求 Then 仅发送已预览内容和问题`, async () => {
      const w = fixture(runtime)
      const running = w.o.sendMessage({
        ...w.input, sourceSnapshot: { sessionId: 'browser', snapshotId: 'snapshot' },
        runtimeInstruction: '冻结快照正文', userMessage: '解释选区', disableTools: true,
      }, callbacks)
      const e = await entry(w, 0)
      try {
        const options = e.options as PiAgentQueryOptions | ProviderAgnosticAgentQueryOptions
        expect(options.prompt).toBe('冻结快照正文\n\n解释选区')
        expect(options.disableTools).toBe(true)
        expect(options.historyMessages).toEqual([])
        expect(options.systemPrompt).toContain('仅依据本轮提供的资料')
        expect(options.systemPrompt).not.toContain(directory)
        if (runtime === 'ai-sdk') expect((options as ProviderAgnosticAgentQueryOptions).systemPromptMode).toBe('direct')
      } finally {
        e.release()
        await running
      }
    })

    test(`${runtime}普通运行在query前签发身份，并传入同一固定检查点闭包`, async () => {
      const w = fixture(runtime)
      const running = w.o.sendMessage(w.input, callbacks)
      const e = await entry(w, 0)
      try {
        expect(w.captures()).toBe(1)
        const runId = w.c.get(w.goal.id)?.activeRunId
        expect(runId).toBeDefined()
        expect(w.c.get(w.goal.id)?.invocationContext).toMatchObject({
          sourcePhase: 'prepared-request', runtime, workspaceId: w.input.workspaceId,
          channelId: w.input.channelId, provider: 'openai', requestedModelId: e.options.model,
          cwd: e.options.cwd, runId,
        })
        expect(e.checkpoint).toBeFunction()
        await e.checkpoint!(complete)
        expect(w.c.get(w.goal.id)?.checkpointRunId).toBe(runId)
      } finally { e.release(); await running }
      expect(w.c.get(w.goal.id)?.status).toBe('completed')
    })
  }

  for (const change of [
    { workspaceId: 'other' }, { channelId: 'other' }, { modelId: 'other' }, { runtime: 'pi' as const },
  ]) {
    test(`Goal配置不匹配不进入query：${JSON.stringify(change)}`, async () => {
      const w = fixture()
      new ElectronGoalStore().save({ ...w.goal, ...change })
      // red阶段旧实现可能进入query，释放离线gate，避免以挂死代替断言。
      const timer = setTimeout(() => { for (const e of w.entries) e.release() }, 100)
      try {
        await expect(w.o.sendMessage(w.input, callbacks)).rejects.toThrow('不一致')
        expect(w.entries).toHaveLength(0)
        expect(w.c.get(w.goal.id)?.invocationContext).toBeUndefined()
        expect(w.c.get(w.goal.id)?.status).toBe('waiting')
      } finally { clearTimeout(timer); for (const e of w.entries) e.release() }
    })
  }

  for (const runtime of ['ai-sdk', 'pi'] as const) {
    test(`${runtime}准备后停止，await间隙不能启动迟到query`, async () => {
      const w = fixture(runtime)
      w.setAfterPrepared(() => { w.o.stop(w.input.sessionId, 123) })
      const timer = setTimeout(() => { for (const e of w.entries) e.release() }, 100)
      try {
        await expect(w.o.sendMessage(w.input, callbacks)).rejects.toThrow('已失效')
        expect(w.entries).toHaveLength(0)
        expect(w.c.get(w.goal.id)?.status).toBe('waiting')
      } finally { clearTimeout(timer); for (const e of w.entries) e.release() }
    })
  }

  test('Pi使用session fallback的请求模型，而非原始缺失输入', async () => {
    const w = fixture('pi')
    const running = w.o.sendMessage({ ...w.input, modelId: undefined }, callbacks)
    const e = await entry(w, 0)
    try {
      expect(e.options.model).toBe('fixture-model')
      expect(w.c.get(w.goal.id)?.invocationContext?.requestedModelId).toBe(e.options.model)
      await e.checkpoint!(complete)
    } finally { e.release(); await running }
  })

  test('停止并开始同startedAt新run后，旧callback/finally不伤新槽位', async () => {
    const w = fixture()
    const first = w.o.sendMessage(w.input, callbacks)
    const old = await entry(w, 0)
    const clearRequests = spyOn(permissionService, 'clearSessionPending')
    let second: Promise<void> | undefined
    let next: Awaited<ReturnType<typeof entry>> | undefined
    try {
      expect(w.o.stop(w.input.sessionId, 123).requestAccepted).toBe(true)
      await expect(old.checkpoint!(complete)).rejects.toThrow('已失效')
      second = w.o.sendMessage(w.input, callbacks)
      next = await entry(w, 1)
      const runId = w.c.get(w.goal.id)?.activeRunId
      await expect(old.checkpoint!(complete)).rejects.toThrow('已失效')
      old.release()
      await first
      expect(w.o.getExecutingSessionIds()).toEqual([w.input.sessionId])
      expect(clearRequests).not.toHaveBeenCalled()
      expect(w.c.get(w.goal.id)?.activeRunId).toBe(runId)
      await next.checkpoint!(complete)
    } finally {
      old.release(); next?.release()
      await first; await second
      clearRequests.mockRestore()
    }
    expect(w.c.get(w.goal.id)?.status).toBe('completed')
  })

  test('停止后没有新run，结束仍清理旧权限请求并等待用户', async () => {
    const w = fixture()
    const running = w.o.sendMessage(w.input, callbacks)
    const e = await entry(w, 0)
    const clearRequests = spyOn(permissionService, 'clearSessionPending')
    try {
      w.o.stop(w.input.sessionId, 123)
      e.release(); await running
      expect(clearRequests).toHaveBeenCalledWith(w.input.sessionId)
      expect(w.c.get(w.goal.id)?.status).toBe('waiting')
      expect(w.c.get(w.goal.id)?.activeRunId).toBeUndefined()
    } finally { e.release(); await running; clearRequests.mockRestore() }
  })

  test('排队不预造Goal run；前一run退出后按真实query签发', async () => {
    const w = fixture()
    const first = w.o.sendMessage(w.input, callbacks)
    const old = await entry(w, 0)
    let next: Awaited<ReturnType<typeof entry>> | undefined
    try {
      expect(w.captures()).toBe(1)
      const runId = w.c.get(w.goal.id)?.activeRunId
      await w.o.sendMessage({ ...w.input, userMessage: 'queued', startedAt: 124 }, callbacks)
      expect(w.captures()).toBe(1)
      expect(w.c.get(w.goal.id)?.activeRunId).toBe(runId)
      old.release(); await first
      next = await entry(w, 1)
      expect(w.captures()).toBe(2)
      expect(w.c.get(w.goal.id)?.activeRunId).not.toBe(runId)
      await next.checkpoint!(complete)
    } finally { old.release(); next?.release(); await first }
    await Bun.sleep(20)
  })

  test('continue检查点之后已有用户排队，不插入自动续跑', async () => {
    const w = fixture()
    const requests: string[] = []
    w.c.setContinuationRunner(async ({ prompt }) => { requests.push(prompt); return true })
    const first = w.o.sendMessage(w.input, callbacks)
    const old = await entry(w, 0)
    let next: Awaited<ReturnType<typeof entry>> | undefined
    try {
      await old.checkpoint!({ outcome: 'continue', summary: '继续', completed: [], evidence: [], nextAction: '自动继续', wakeTrigger: { type: 'immediate' } })
      await w.o.sendMessage({ ...w.input, userMessage: '先处理用户输入', startedAt: 124 }, callbacks)
      old.release(); await first
      next = await entry(w, 1)
      expect(requests).toEqual([])
      await next.checkpoint!(complete)
    } finally { old.release(); next?.release(); await first }
    await Bun.sleep(20)
  })

  test('Codex OAuth 在非 Pi Runtime 请求 /compact 时返回提示且不进入 adapter', async () => {
    const channel = createChannel({ name: 'Codex OAuth fixture', provider: 'openai-codex', baseUrl: '', apiKey: 'oauth-placeholder', models: [], enabled: true })
    const workspace = createAgentWorkspace(`Codex compact fixture ${channel.id}`)
    const session = createAgentSession('Codex compact', channel.id, workspace.id, 'gpt-5.5', 'ai-sdk')
    const queried: AgentQueryInput[] = []
    const adapter: AgentProviderAdapter = {
      query(input) {
        queried.push(input)
        return { async *[Symbol.asyncIterator]() { yield { type: 'result', subtype: 'success' } as SDKMessage } }
      },
      abort() {}, dispose() {},
    }
    const bus = new AgentEventBus()
    const orchestrator = new AgentOrchestrator(adapter, bus, createElectronRuntimeServices(bus))
    const errors: string[] = []
    await orchestrator.sendMessage({
      sessionId: session.id, workspaceId: workspace.id, channelId: channel.id, modelId: 'gpt-5.5',
      agentRuntime: 'ai-sdk', userMessage: '/compact', startedAt: 124,
    }, { ...callbacks, onError: (error) => errors.push(error) })

    expect(queried).toHaveLength(0)
    expect(errors).toEqual(expect.arrayContaining([expect.stringContaining('不能转交给 AI SDK')]))
  })

  test('compact-only和渠道预检失败都不签发run或Goal工具', async () => {
    const w = fixture()
    await w.o.sendMessage({ ...w.input, channelId: 'absent' }, callbacks)
    expect(w.captures()).toBe(0)
    const running = w.o.sendMessage({ ...w.input, userMessage: '/compact' }, callbacks)
    const e = await entry(w, 0)
    try { expect(w.captures()).toBe(0); expect(e.checkpoint).toBeUndefined() }
    finally { e.release(); await running }
    expect(w.c.get(w.goal.id)?.status).toBe('active')
    expect(w.c.get(w.goal.id)?.activeRunId).toBeUndefined()
  })
})

test('Given 协作任务从后台启动 When 模型仍在运行 Then 用户任务已通过统一流发送并持久化', async () => {
  const w = fixture('pi')
  const events: AgentStreamPayload[] = []
  w.bus.on((sessionId, payload) => { if (sessionId === w.input.sessionId) events.push(payload) })
  const input = { ...w.input, userMessage: '执行子任务', triggeredBy: 'delegation' as const }
  const running = w.o.sendMessage(input, callbacks)
  const pending = await entry(w, 0)
  try {
    expect(w.o.getExecutingSessionIds()).toEqual([input.sessionId])
    expect(events[0]).toMatchObject({ kind: 'queue_state', event: { executing: true } })
    const sent = events.find((event) => event.kind === 'sdk_message' && event.message.type === 'user')
    expect(sent).toMatchObject({ runStartedAt: input.startedAt, message: { message: { content: [{ type: 'text', text: input.userMessage }] } } })
    if (sent?.kind !== 'sdk_message') throw new Error('未收到子会话用户消息')
    expect(getAgentSessionSDKMessages(input.sessionId)[0]).toEqual(sent.message)
  } finally {
    pending.release()
    await running
  }
  expect(w.o.getExecutingSessionIds()).toEqual([])
  expect(events.at(-1)).toMatchObject({ kind: 'queue_state', event: { executing: false } })
})
