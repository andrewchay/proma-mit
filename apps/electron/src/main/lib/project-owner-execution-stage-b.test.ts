import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildElectronMock } from './testing/electron-mock'
const directory = mkdtempSync(join(tmpdir(), 'owner-stage-b-')), previous = process.env.PROMA_TEST_CONFIG_DIR
process.env.PROMA_TEST_CONFIG_DIR = directory
mock.module('electron', () => buildElectronMock())
mock.module('./agent-service', () => ({ isAgentSessionActive: () => false }))
const store = await import('./project-sqlite-store')
const employees = await import('./agent-employee-service')
const { createAgentWorkspace } = await import('./agent-workspace-manager')
const { createChannel, decryptApiKey } = await import('./channel-manager')
const { getAgentWorkspaceCwd } = await import('./agent-workspace-manager')
const boundary = await import('./controlled-provider-boundary')
const { resolveAgentRuntimeBaseUrl } = await import('@gravitas/shared')
const { bindWorkspaceToProject } = await import('./project-workspace-bindings')
const { saveProjectOwnerGoalDraft } = await import('./project-owner-goal-service')
const plans = await import('./project-owner-plan-service')
const prep = await import('./project-owner-execution-preparation')
const materialization = await import('./project-owner-task-materialization')
const revalidation = await import('./project-owner-execution-revalidation')
const grantIssue = await import('./project-owner-execution-grant-issue')
const command = await import('./project-owner-execution-command')
const dispatcher = await import('./project-owner-execution-dispatcher')
const settlement = await import('./project-owner-execution-settlement')
const requestExit = await import('./project-owner-execution-request-exit')
const requestEvidence = await import('./project-pilot-request-evidence')
const stopModule = await import('./project-owner-execution-stop')
const startModule = await import('./project-owner-execution-start')
const runnerRegistry = await import('./agent-headless-runner-registry')
const evidence = await import('./project-owner-execution-preparation-evidence')
const scheduler = await import('./project-owner-autonomous-scheduler')
let policy: typeof import('./project-pilot-policy')
beforeAll(async () => { await store.initProjectDb(); policy = await import('./project-pilot-policy') })
afterAll(() => { employees.stopAgentEmployeeHeartbeat(); store.closeProjectDb(); if (previous === undefined) delete process.env.PROMA_TEST_CONFIG_DIR; else process.env.PROMA_TEST_CONFIG_DIR = previous; rmSync(directory, { recursive: true, force: true }) })
function fixture(modelId = 'glm-5.3-flash', dispatchMode: 'manual' | 'autonomous' = 'manual', withDependentTask = false, baseUrl = 'https://example.invalid') {
  const project = store.createProject({ title: 'StageB fixture', description: '' })
  const workspace = createAgentWorkspace(`owner-stageb-${randomUUID()}`)
  bindWorkspaceToProject(project.id, workspace.id)
  const channel = createChannel({ name: 'fake', provider: 'openai', baseUrl, apiKey: 'fake', enabled: true, models: [{ id: modelId, name: modelId, enabled: true }] })
  const employee = (name: string) => employees.createAgentEmployee({ name, role: '研究', description: '', executionProfile: 'controlled', permissionMode: 'safe', runtime: 'ai-sdk', channelId: channel.id, modelId, workspaceIds: [workspace.id] })
  const executor = employee('执行者'), reviewer = employee('技术评审')
  saveProjectOwnerGoalDraft(project.id, 0, { objective: '目标' })
  const context = plans.getProjectOwnerPlanningContext(project.id)
  const steps = [
    { key: 'brief', title: '研究', outcome: '材料', acceptanceCriteria: ['范围'], dependencies: [] as string[], roleKey: context.sources.roles[0]!.key },
    ...(withDependentTask ? [{ key: 'delivery', title: '交付', outcome: '提交', acceptanceCriteria: ['完成'], dependencies: ['brief'], roleKey: context.sources.roles[0]!.key }] : []),
  ]
  plans.saveProjectOwnerPlanDraft(project.id, 1, 0, { expectedContextFingerprint: context.fingerprint, summary: '计划', assumptions: [], risks: [], steps, changeReason: '建立' })
  plans.confirmProjectOwnerPlanDraft(project.id, 1, 1)
  const subject = { projectId: project.id }
  const preparationInput = { requestId: randomUUID(), expectedPreparationRevision: 0, expectedPolicyRevision: null, expectedGoalRevision: 1, expectedPlanRevision: 2, selectedStepKeys: steps.map(step => step.key), executionKind: 'controlled' as const, executorEmployeeId: executor.id, reviewerEmployeeId: reviewer.id, workspaceId: workspace.id, knowledgeSourceIds: [], maxCostMicros: 1000000, maxRuns: steps.length * 2, maxRework: 0, expiresAt: Date.now() + 3600000, changeReason: '准备' }
  const pv = prep.previewOwnerExecutionPreparation(subject, preparationInput), preparation = prep.saveOwnerExecutionPreparation(subject, preparationInput, pv.previewFingerprint)
  const materialInput = { requestId: randomUUID(), expectedMaterializationRevision: 0, expectedPreparationId: preparation.id, expectedPreparationRevision: preparation.revision, expectedPreparationHash: preparation.integrityHash, expectedPolicyRevision: preparation.policyRevision }
  const mpv = materialization.previewOwnerTaskMaterialization(subject, materialInput), batch = materialization.materializeOwnerTasks(subject, materialInput, mpv.previewFingerprint)
  const revalInput = { requestId: randomUUID(), expectedRevalidationRevision: 0, expectedMaterializationId: batch.id, expectedMaterializationRevision: batch.revision, expectedMaterializationHash: batch.integrityHash, expectedPolicyRevision: batch.input.expectedPolicyRevision, changeReason: '重验证' }
  const rpv = revalidation.previewOwnerExecutionRevalidation(subject, revalInput), record = revalidation.saveOwnerExecutionRevalidation(subject, revalInput, rpv.previewFingerprint)
  const issueInput = { requestId: randomUUID(), expectedRevalidationRevision: record.revision, expectedPolicyRevision: policy.getPilotPolicy(project.id)!.revision, dispatchMode }
  const ip = grantIssue.previewOwnerExecutionGrantIssue(subject, issueInput), grant = grantIssue.confirmOwnerExecutionGrantIssue(subject, { input: issueInput, preview: ip, confirmedFingerprint: ip.approvalFingerprint })
  const tasks = store.listTasks(project.id), task = tasks[0]!
  return { project, subject, record, batch, grant, task, tasks, workspace, channel, executor, reviewer }
}
function ackFixture(f: ReturnType<typeof fixture>) {
  const input = { grantId: f.grant.grantId, taskId: f.task.id, role: 'executor' as const, reworkOrdinal: 0, expectedRevalidationRevision: f.record.revision }
  const preview = command.previewOwnerExecutionCommandAck(f.subject, input)
  const ack = { input, preview, confirmedFingerprint: preview.ackFingerprint, acknowledgeModelCosts: true }
  return { input, preview, ack }
}

test('Given Owner命令由真实AI SDK发起 When经loopback OpenAI SSE Then收到文本并逐请求结算', async () => {
  let transportCalls = 0, responseSequence = 0
  const requestBodies: Array<Record<string, unknown>> = []
  const server = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Uint8Array) => chunks.push(Buffer.from(chunk)))
    request.on('end', () => {
      transportCalls++
      responseSequence++
      requestBodies.push(JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>)
      const created = Math.floor(Date.now() / 1000)
      const chunk = (content: Record<string, unknown>, usage?: Record<string, unknown>) => ({
        id: `ao06-integration-${responseSequence}`, object: 'chat.completion.chunk', created,
        model: 'glm-5.3-flash', choices: [content], ...(usage ? { usage } : {}),
      })
      const events = [
        chunk({ index: 0, delta: { role: 'assistant', content: 'loopback fake result' }, finish_reason: null }),
        chunk({ index: 0, delta: {}, finish_reason: 'stop' }),
        { id: `ao06-integration-${responseSequence}`, object: 'chat.completion.chunk', created, model: 'glm-5.3-flash', choices: [], usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 } },
      ]
      response.writeHead(200, { 'content-type': 'text/event-stream', connection: 'close', 'cache-control': 'no-cache' })
      const sse = `${events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('')}data: [DONE]\n\n`
      response.end(sse)
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('loopback Fake Provider 未启动')
  const baseUrl = `http://127.0.0.1:${address.port}/v1`
  const f = fixture('glm-5.3-flash', 'manual', false, baseUrl)
  const { input, ack } = ackFixture(f)
  const commandId = randomUUID(), executionId = randomUUID(), sessionId = randomUUID()
  command.reserveAndQueueOwnerCommand(f.subject, { commandId, grantId: input.grantId, taskId: input.taskId, role: input.role, reworkOrdinal: 0, expectedRevalidationRevision: input.expectedRevalidationRevision, idempotencyKey: randomUUID() }, ack, { executionId })
  startModule.claimOwnerCommandStart(executionId, commandId, f.record.revision, sessionId)
  startModule.admitOwnerGateForClaim(executionId, sessionId)
  startModule.recordOwnerCommandHandoffIntent(executionId, commandId, sessionId)
  const { AISDKAgentAdapter } = await import('./adapters/ai-sdk-agent-adapter')
  const adapter = new AISDKAgentAdapter()
  const messages: import('@gravitas/shared').SDKMessage[] = []
  const runtimeEvents: import('@gravitas/shared').AgentEvent[] = []
  try {
    for await (const message of adapter.query({
      sessionId, prompt: '仅验证本机 fake 文本响应', provider: 'openai', apiKey: decryptApiKey(f.channel.id),
      baseUrl: f.channel.baseUrl, model: 'glm-5.3-flash', cwd: getAgentWorkspaceCwd(f.workspace, sessionId),
      agentRuntime: 'ai-sdk', permissionMode: 'safe', maxTurns: 1, maxRetries: 0,
      onAgentEvent: event => runtimeEvents.push(event),
    })) messages.push(message)
  } finally {
    adapter.dispose()
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
  expect(transportCalls).toBe(1)
  expect(requestBodies[0]).toMatchObject({ model: 'glm-5.3-flash', stream: true, stream_options: { include_usage: true } })
  expect([requestBodies[0]?.max_tokens, requestBodies[0]?.max_completion_tokens].some(value => typeof value === 'number' && value > 0)).toBe(true)
  expect(messages.some(message => message.type === 'assistant' && JSON.stringify(message).includes('loopback fake result'))).toBe(true)
  expect(store.getProjectDb().prepare('SELECT state, settled_cost_micros FROM project_owner_execution_request_reservations WHERE command_id=?').get(commandId)).toMatchObject({ state: 'settled', settled_cost_micros: expect.any(Number) })
})

test('Given自主grant When读取Scheduler Then只显示当前冻结Executor资格，Renderer人工ack/dispatch入口拒绝', async () => {
  const f = fixture('glm-5.3-flash', 'autonomous')
  expect(scheduler.getOwnerAutonomousScheduleStatus(f.project.id)).toMatchObject({ state: 'ready', taskId: f.task.id, role: 'executor', grantId: f.grant.grantId })
  const input = { grantId: f.grant.grantId, taskId: f.task.id, role: 'executor' as const, reworkOrdinal: 0, expectedRevalidationRevision: f.record.revision }
  expect(() => command.previewOwnerExecutionCommandAck(f.subject, input)).toThrow('自主授权命令只能由主进程调度器消费')
  const queued = command.reserveAndQueueAutonomousOwnerCommand(f.subject, input)
  await expect(dispatcher.dispatchOwnerCommandExecution({ commandId: queued.commandId, ackFingerprint: queued.ackFingerprint, acknowledgeExecution: true })).rejects.toThrow('自主命令只能由主进程Scheduler派发')
  expect(store.getAgentExecution(queued.executionId)?.status).toBe('queued')
})

test('Given自主授权与fake Provider When执行/评审依次结算 Then只运行冻结角色且等待权威业务完成', async () => {
  const f = fixture('glm-5.3-flash', 'autonomous')
  let transportCalls = 0
  const finished: Promise<void>[] = [], finishers: Array<() => void> = []
  runnerRegistry.setHeadlessAgentRunner(async (agentInput, callbacks) => {
    const done = new Promise<void>(resolve => { finishers.push(resolve) }); finished.push(done)
    callbacks.onRuntimeStarted?.()
    try {
      const baseUrl = resolveAgentRuntimeBaseUrl('openai', 'ai-sdk', f.channel.baseUrl)
      const fetch = Object.assign(async (_request: Parameters<typeof globalThis.fetch>[0], init?: Parameters<typeof globalThis.fetch>[1]) => {
        transportCalls++
        expect(init?.redirect).toBe('error')
        return new Response(JSON.stringify({ id: `fake-${transportCalls}`, choices: [{ message: { content: 'fake result' } }], usage: { prompt_tokens: 2, completion_tokens: 3 } }), { status: 200, headers: { 'content-type': 'application/json' } })
      }, { preconnect: () => {} }) as typeof globalThis.fetch
      const guarded = boundary.createControlledProviderFetch(agentInput.sessionId, () => ({ runtime: 'ai-sdk', cwd: getAgentWorkspaceCwd(f.workspace, agentInput.sessionId), modelId: agentInput.modelId ?? '', permissionMode: 'safe' }), fetch)
      await guarded(`${baseUrl.replace(/\/+$/, '')}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: agentInput.modelId ?? '', max_tokens: 100, messages: [{ role: 'user', content: 'fake-only' }] }) })
      callbacks.onComplete([{ id: randomUUID(), role: 'assistant', content: 'fake result', createdAt: Date.now() }])
    } catch (error) { callbacks.onError(error instanceof Error ? error.message : String(error)) }
    finally { finishers[finishers.length - 1]?.() }
  })
  expect((await scheduler.runOwnerAutonomousSchedule(f.project.id)).state).toBe('running')
  await finished[0]
  expect(store.getProjectDb().prepare('SELECT role, state FROM project_owner_execution_commands WHERE grant_id=?').all(f.grant.grantId)).toEqual([{ role: 'executor', state: 'settled' }])
  expect(scheduler.getOwnerAutonomousScheduleStatus(f.project.id)).toMatchObject({ state: 'ready', taskId: f.task.id, role: 'reviewer' })
  const reviewerStart = await scheduler.runOwnerAutonomousSchedule(f.project.id)
  // Reviewer在Executor已知结算后才被主进程安排。
  expect(reviewerStart).toMatchObject({ state: 'running' })
  await finished[1]
  expect(transportCalls).toBe(2)
  expect(store.getProjectDb().prepare('SELECT role, state FROM project_owner_execution_commands WHERE grant_id=? ORDER BY created_at').all(f.grant.grantId)).toEqual([{ role: 'executor', state: 'settled' }, { role: 'reviewer', state: 'settled' }])
  expect(store.getTask(f.task.id)?.status).toBe('paused')
  expect((await scheduler.runOwnerAutonomousSchedule(f.project.id)).state).toBe('waiting')
  expect(store.getProjectDb().prepare('SELECT COUNT(*) AS count FROM project_owner_execution_commands WHERE grant_id=?').get(f.grant.grantId)).toEqual({ count: 2 })
})

test('Given冻结Task有依赖 When前置角色完成但Task未完成 Then不越过blocker；权威完成后才选择下游', () => {
  const f = fixture('glm-5.3-flash', 'autonomous', true), dependency = store.listTaskDependencies(f.project.id)[0]!
  const upstream = f.tasks.find(task => task.id === dependency.dependsOnTaskId)!, downstream = f.tasks.find(task => task.id === dependency.taskId)!
  // 固定前置与下游Task，不依赖数据库列表排序。
  const settleRole = (role: 'executor' | 'reviewer'): void => {
    const input = { grantId: f.grant.grantId, taskId: upstream.id, role, reworkOrdinal: 0, expectedRevalidationRevision: f.record.revision }
    const queued = command.reserveAndQueueAutonomousOwnerCommand(f.subject, input), sessionId = randomUUID()
    startModule.claimOwnerCommandStart(queued.executionId, queued.commandId, f.record.revision, sessionId)
    store.updateAgentExecution(queued.executionId, { status: 'completed', completedAt: Date.now() })
    settlement.settleOwnerCommandUsage(queued.commandId, { source: 'traceable_estimate', priceSource: 'fixture', inputTokens: 1, outputTokens: 1, costMicros: 1, executionId: queued.executionId, sessionId, channelId: f.channel.id, modelId: 'glm-5.3-flash', capturedAt: Date.now() })
  }
  settleRole('executor'); settleRole('reviewer')
  expect(scheduler.getOwnerAutonomousScheduleStatus(f.project.id)).toMatchObject({ state: 'waiting', reason: expect.stringContaining('依赖') })
  expect(store.getTask(upstream.id)?.status).toBe('paused')
  store.updateTask(upstream.id, { status: 'completed' })
  expect(scheduler.getOwnerAutonomousScheduleStatus(f.project.id)).toMatchObject({ state: 'ready', taskId: downstream.id, role: 'executor' })
})

test('Given自主Scheduler When派发一次后状态未知 Then保留needs_reconcile且后续唤醒不重试', async () => {
  const f = fixture('glm-5.3-flash', 'autonomous')
  let dispatches = 0, sessionId = ''
  const driver = {
    queue: command.reserveAndQueueAutonomousOwnerCommand,
    dispatch: async (raw: unknown) => {
      dispatches++
      const { commandId } = raw as { commandId: string }
      const row = store.getProjectDb().prepare('SELECT execution_id FROM project_owner_execution_commands WHERE id=?').get(commandId) as { execution_id: string }
      sessionId = randomUUID()
      startModule.claimOwnerCommandStart(row.execution_id, commandId, f.record.revision, sessionId)
      return { commandId, executionId: row.execution_id, started: true }
    },
  }
  expect((await scheduler.runOwnerAutonomousSchedule(f.project.id, driver)).state).toBe('running')
  expect((await scheduler.runOwnerAutonomousSchedule(f.project.id, driver)).state).toBe('running')
  expect(dispatches).toBe(1)
  const row = store.getProjectDb().prepare('SELECT id, execution_id FROM project_owner_execution_commands WHERE grant_id=?').get(f.grant.grantId) as { id: string; execution_id: string }
  store.updateAgentExecution(row.execution_id, { status: 'stale', completedAt: Date.now() })
  settlement.settleOwnerCommandUsage(row.id, { source: 'unknown', reason: 'fake-only unknown terminal', executionId: row.execution_id, sessionId, channelId: f.channel.id, modelId: 'glm-5.3-flash', capturedAt: Date.now() })
  expect(scheduler.getOwnerAutonomousScheduleStatus(f.project.id).state).toBe('needs_reconcile')
  expect((await scheduler.runOwnerAutonomousSchedule(f.project.id, driver)).state).toBe('needs_reconcile')
  expect(dispatches).toBe(1)
})

test('Given ack+reserve/queue When 全链 Then 命令queued+execution豁免创建，普通start入口拒绝且boundary idle含commands+escalations', async () => {
  const f = fixture(), { input, preview, ack } = ackFixture(f)
  expect(preview.derivedReservationMicros).toBe(500000)
  command.acknowledgeOwnerExecutionCommand(f.subject, ack)
  const commandId = randomUUID(), executionId = randomUUID()
  const queued = command.reserveAndQueueOwnerCommand(f.subject, { commandId, grantId: input.grantId, taskId: input.taskId, role: input.role, reworkOrdinal: 0, expectedRevalidationRevision: input.expectedRevalidationRevision, idempotencyKey: randomUUID() }, ack, { executionId })
  expect(queued.commandId).toBe(commandId)
  const execution = store.getAgentExecution(executionId)!
  expect(execution.ownerCommandId).toBe(commandId)
  // 豁免收敛：不再被业务负向谓词限制
  expect(store.hasOwnerBusinessExecutionEvidence(executionId)).toBe(false)
  expect(await employees.tryStartExecution(executionId)).toBe(false)
  expect(() => evidence.assertOwnerExecutionBoundaryIdle(f.project.id)).toThrow('活动授权')
})
test('Given queued命令 When claim/start Then 单事务running+attempts行+handoff intent', () => {
  const f = fixture(), { input, ack } = ackFixture(f)
  const commandId = randomUUID(), executionId = randomUUID()
  command.reserveAndQueueOwnerCommand(f.subject, { commandId, grantId: input.grantId, taskId: input.taskId, role: input.role, reworkOrdinal: 0, expectedRevalidationRevision: input.expectedRevalidationRevision, idempotencyKey: randomUUID() }, ack, { executionId })
  const sessionId = randomUUID()
  const claimed = startModule.claimOwnerCommandStart(executionId, commandId, input.expectedRevalidationRevision, sessionId)
  expect(claimed.execution.status).toBe('running')
  expect(() => startModule.recordOwnerCommandHandoffIntent(executionId, commandId, 'wrong-session')).toThrow('会话与已认领执行不匹配')
  startModule.admitOwnerGateForClaim(executionId, sessionId)
  startModule.recordOwnerCommandHandoffIntent(executionId, commandId, sessionId)
  const attempt = store.getProjectDb().prepare('SELECT handoff_intent_at FROM project_owner_execution_start_attempts WHERE execution_id=?').get(executionId) as { handoff_intent_at: number }
  expect(attempt.handoff_intent_at).not.toBeNull()
  expect(startModule.isOwnerStartProven(executionId, commandId)).toBe(false)
  expect(() => startModule.recordOwnerRuntimeStarted(executionId, commandId, f.project.id, 'wrong-session', 'fake-runner', Date.now(), null)).toThrow('回执与已认领交接记录不匹配')
  expect(() => startModule.recordOwnerRuntimeStarted(executionId, commandId, f.project.id, sessionId, 'fake-runner', attempt.handoff_intent_at - 1, null, Date.now())).toThrow('回执与已认领交接记录不匹配')
  const startedAt = Date.now()
  startModule.recordOwnerRuntimeStarted(executionId, commandId, f.project.id, sessionId, 'fake-runner', startedAt, null, startedAt)
  expect(startModule.isOwnerStartProven(executionId, commandId)).toBe(true)
  expect(() => startModule.claimOwnerCommandStart(executionId, commandId, input.expectedRevalidationRevision, randomUUID())).toThrow()
})
test('Given排队后员工配置漂移 When claim启动 Then 拒绝偏离已确认快照', () => {
  const f = fixture(), { input, ack } = ackFixture(f)
  const commandId = randomUUID(), executionId = randomUUID()
  command.reserveAndQueueOwnerCommand(f.subject, { commandId, grantId: input.grantId, taskId: input.taskId, role: input.role, reworkOrdinal: 0, expectedRevalidationRevision: input.expectedRevalidationRevision, idempotencyKey: randomUUID() }, ack, { executionId })
  employees.updateAgentEmployee(f.executor.id, { name: '排队后漂移员工名' })
  expect(() => startModule.claimOwnerCommandStart(executionId, commandId, input.expectedRevalidationRevision, randomUUID())).toThrow(/Owner启动来源非current|员工配置与已确认版本不一致/)
})
test('Given queued命令后Task规格被篡改 When claim Then 不允许以旧ack启动新内容', () => {
  const f = fixture(), { input, ack } = ackFixture(f)
  const commandId = randomUUID(), executionId = randomUUID()
  command.reserveAndQueueOwnerCommand(f.subject, { commandId, grantId: input.grantId, taskId: input.taskId, role: input.role, reworkOrdinal: 0, expectedRevalidationRevision: input.expectedRevalidationRevision, idempotencyKey: randomUUID() }, ack, { executionId })
  store.getProjectDb().prepare('UPDATE tasks SET description=? WHERE id=?').run('改变后的内容', f.task.id)
  expect(() => startModule.claimOwnerCommandStart(executionId, commandId, input.expectedRevalidationRevision, randomUUID())).toThrow(/Task\/依赖\/步骤来源|Owner启动来源非current/)
  expect(store.getAgentExecution(executionId)?.status).toBe('queued')
})

test('Given running命令 When settle traceable_estimate Then settled按实结；超预留→双needs_reconcile', () => {
  const f = fixture(), { input, ack } = ackFixture(f)
  const commandId = randomUUID(), executionId = randomUUID()
  command.reserveAndQueueOwnerCommand(f.subject, { commandId, grantId: input.grantId, taskId: input.taskId, role: input.role, reworkOrdinal: 0, expectedRevalidationRevision: input.expectedRevalidationRevision, idempotencyKey: randomUUID() }, ack, { executionId })
  const sessionId = randomUUID()
  startModule.claimOwnerCommandStart(executionId, commandId, input.expectedRevalidationRevision, sessionId)
  store.updateAgentExecution(executionId, { status: 'completed', completedAt: Date.now() })
  const settled = settlement.settleOwnerCommandUsage(commandId, { source: 'traceable_estimate', priceSource: 'registry', inputTokens: 100, outputTokens: 50, costMicros: 5000, executionId, sessionId, channelId: f.channel.id, modelId: 'glm-5.3-flash', capturedAt: Date.now() })
  expect(settled.state).toBe('settled')
  expect(settled.actualCostMicros).toBe(5000)
  expect(settlement.readOwnerGrantUsage(input.grantId).committedCostMicros).toBe(5000)
  // 第二个命令超预留→needs_reconcile双写
  const input2 = { ...input, reworkOrdinal: 0 }
  const preview2 = command.previewOwnerExecutionCommandAck(f.subject, input2)
  const ack2 = { input: input2, preview: preview2, confirmedFingerprint: preview2.ackFingerprint, acknowledgeModelCosts: true }
  const commandId2 = randomUUID(), executionId2 = randomUUID()
  command.reserveAndQueueOwnerCommand(f.subject, { commandId: commandId2, grantId: input2.grantId, taskId: input2.taskId, role: input2.role, reworkOrdinal: 0, expectedRevalidationRevision: input2.expectedRevalidationRevision, idempotencyKey: randomUUID() }, ack2, { executionId: executionId2 })
  startModule.claimOwnerCommandStart(executionId2, commandId2, input2.expectedRevalidationRevision, randomUUID())
  store.updateAgentExecution(executionId2, { status: 'completed', completedAt: Date.now() })
  const over = settlement.settleOwnerCommandUsage(commandId2, { source: 'traceable_estimate', priceSource: 'registry', inputTokens: 100, outputTokens: 50, costMicros: 99999999, executionId: executionId2, sessionId: store.getAgentExecution(executionId2)!.sessionId, channelId: f.channel.id, modelId: 'glm-5.3-flash', capturedAt: Date.now() })
  expect(over.state).toBe('needs_reconcile')
  expect(over.grantNeedsReconcile).toBe(true)
  expect(store.getProjectDb().prepare("SELECT state FROM project_owner_execution_grants WHERE id=?").get(input.grantId)).toEqual({ state: 'needs_reconcile' })
})
test('Given 单命令请求预留已耗尽预算 When 再次预留 Then 在调用fake出口前拒绝', async () => {
  requestEvidence.registerPilotPriceEvidenceForTests({ evidenceId: 'owner-budget-fixture', providerKind: 'openai', model: 'glm-5.3-flash', inputMicrosPerMillion: 1_000_000_000, outputMicrosPerMillion: 1_000_000_000, extraCostCeilingMicros: 0, maxModelInputTokens: 1000, maxModelOutputTokens: 200, reviewedAt: '2026-10-09', source: 'test fixture' })
  const f = fixture(), { input, ack } = ackFixture(f)
  const commandId = randomUUID(), executionId = randomUUID(), sessionId = randomUUID()
  command.reserveAndQueueOwnerCommand(f.subject, { commandId, grantId: input.grantId, taskId: input.taskId, role: input.role, reworkOrdinal: 0, expectedRevalidationRevision: input.expectedRevalidationRevision, idempotencyKey: randomUUID() }, ack, { executionId })
  startModule.claimOwnerCommandStart(executionId, commandId, input.expectedRevalidationRevision, sessionId)
  const bodies = ['first', 'second'].map(text => JSON.stringify({ model: 'glm-5.3-flash', max_tokens: 200, messages: [{ role: 'user', content: text }] }))
  let sent = 0
  const baseFetch = Object.assign(async () => { sent++; return new Response(JSON.stringify({ usage: { prompt_tokens: 80, completion_tokens: 200 } }), { status: 200 }) }, { preconnect: () => {} })
  const ownerFetch = requestExit.createOwnerRequestFetch({ commandId, executionId, sessionId, priceEvidenceId: 'owner-budget-fixture', baseFetch })
  await ownerFetch('https://example.invalid/v1/chat/completions', { method: 'POST', body: bodies[0] })
  expect(store.getProjectDb().prepare('SELECT state FROM project_owner_execution_request_reservations WHERE command_id=?').get(commandId)).toEqual({ state: 'settled' })
  await expect(ownerFetch('https://example.invalid/v1/chat/completions', { method: 'POST', body: bodies[1] })).rejects.toThrow('超过命令授权额度')
  expect(sent).toBe(1)
})
test('Given Owner请求模型不匹配审核证据 When创建请求 Then 在预留与transport之前拒绝', async () => {
  const before = (store.getProjectDb().prepare('SELECT COUNT(*) AS count FROM project_owner_execution_request_reservations').get() as { count: number }).count
  let sent = 0
  const baseFetch = Object.assign(async () => { sent++; return new Response('{}', { status: 200 }) }, { preconnect: () => {} })
  const ownerFetch = requestExit.createOwnerRequestFetch({ commandId: randomUUID(), executionId: randomUUID(), sessionId: randomUUID(), baseFetch })
  await expect(ownerFetch('https://example.invalid/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model: 'ao06-fake-only-model', max_tokens: 32, messages: [{ role: 'user', content: 'fake only' }] }) })).rejects.toThrow('与价格证据不一致')
  expect(sent).toBe(0)
  expect((store.getProjectDb().prepare('SELECT COUNT(*) AS count FROM project_owner_execution_request_reservations').get() as { count: number }).count).toBe(before)
})
test('Given running命令 When stop escalation Then 同事务撤权+open escalation拒非unknown结算', () => {
  const f = fixture(), { input, ack } = ackFixture(f)
  const commandId = randomUUID(), executionId = randomUUID()
  command.reserveAndQueueOwnerCommand(f.subject, { commandId, grantId: input.grantId, taskId: input.taskId, role: input.role, reworkOrdinal: 0, expectedRevalidationRevision: input.expectedRevalidationRevision, idempotencyKey: randomUUID() }, ack, { executionId })
  const sessionId = randomUUID()
  startModule.claimOwnerCommandStart(executionId, commandId, input.expectedRevalidationRevision, sessionId)
  const escalation = stopModule.recordOwnerCommandStopEscalation(executionId, '用户要求停止', Date.now())
  expect(escalation.commandId).toBe(commandId)
  expect(store.getProjectDb().prepare('SELECT state FROM project_owner_execution_grants WHERE id=?').get(input.grantId)).toEqual({ state: 'paused' })
  // open escalation拒非unknown结算，unknown接受且占额保留
  store.updateAgentExecution(executionId, { status: 'stale', completedAt: Date.now() })
  expect(() => settlement.settleOwnerCommandUsage(commandId, { source: 'traceable_estimate', priceSource: 'r', inputTokens: 1, outputTokens: 1, costMicros: 1, executionId, sessionId, channelId: f.channel.id, modelId: 'glm-5.3-flash', capturedAt: Date.now() })).toThrow('对账')
  const unknown = settlement.settleOwnerCommandUsage(commandId, { source: 'unknown', reason: '停止后终态未知', executionId, sessionId, channelId: f.channel.id, modelId: 'glm-5.3-flash', capturedAt: Date.now() })
  expect(unknown.state).toBe('needs_reconcile')
})
test('Given 遗留running owner执行 When 恢复对称扫描 Then 撤权+stale+unknown结算+边界识别', async () => {
  const f = fixture(), { input, ack } = ackFixture(f)
  const commandId = randomUUID(), executionId = randomUUID()
  command.reserveAndQueueOwnerCommand(f.subject, { commandId, grantId: input.grantId, taskId: input.taskId, role: input.role, reworkOrdinal: 0, expectedRevalidationRevision: input.expectedRevalidationRevision, idempotencyKey: randomUUID() }, ack, { executionId })
  const sessionId = randomUUID()
  startModule.claimOwnerCommandStart(executionId, commandId, input.expectedRevalidationRevision, sessionId)
  store.closeProjectDb()
  await store.initProjectDb()
  // 模拟重启：无启动回执，execution遗留running。
  const results = stopModule.recoverInterruptedOwnerRuntimeExecutions()
  expect(results.some(item => item.executionId === executionId && item.state === 'unknown_recorded')).toBe(true)
  const after = store.getAgentExecution(executionId)!
  expect(after.status).toBe('stale')
  expect(store.getProjectDb().prepare("SELECT state FROM project_owner_execution_commands WHERE id=?").get(commandId)).toEqual({ state: 'needs_reconcile' })
})
test('Given owner命令运行中但session失联 When 普通heartbeat扫描 Then 走Owner unknown恢复而不走普通回写', () => {
  const f = fixture(), { input, ack } = ackFixture(f)
  const commandId = randomUUID(), executionId = randomUUID()
  command.reserveAndQueueOwnerCommand(f.subject, { commandId, grantId: input.grantId, taskId: input.taskId, role: input.role, reworkOrdinal: 0, expectedRevalidationRevision: input.expectedRevalidationRevision, idempotencyKey: randomUUID() }, ack, { executionId })
  startModule.claimOwnerCommandStart(executionId, commandId, input.expectedRevalidationRevision, randomUUID())
  employees.scanAgentEmployeeHeartbeat()
  expect(store.getAgentExecution(executionId)?.status).toBe('stale')
  expect(store.getProjectDb().prepare('SELECT state FROM project_owner_execution_commands WHERE id=?').get(commandId)).toEqual({ state: 'needs_reconcile' })
  expect(store.getProjectDb().prepare('SELECT state FROM project_owner_execution_grants WHERE id=?').get(input.grantId)).toEqual({ state: 'paused' })
})
test('Given Owner授权仍有queued命令 When 撤权 Then blockers暴露占额；先取消后才能撤权', () => {
  const f = fixture(), { input, ack } = ackFixture(f)
  const commandId = randomUUID(), executionId = randomUUID()
  command.reserveAndQueueOwnerCommand(f.subject, { commandId, grantId: input.grantId, taskId: input.taskId, role: input.role, reworkOrdinal: 0, expectedRevalidationRevision: input.expectedRevalidationRevision, idempotencyKey: randomUUID() }, ack, { executionId })
  const preview = grantIssue.previewOwnerExecutionGrantRevoke(f.subject, { grantId: input.grantId })
  expect(preview.impact.commandCount).toBe(1)
  expect(preview.blockers.join(' ')).toContain('未启动命令')
  expect(() => grantIssue.confirmOwnerExecutionGrantRevoke(f.subject, { grantId: input.grantId, confirmedFingerprint: preview.fingerprint })).toThrow('收敛未结命令')
  stopModule.cancelQueuedOwnerCommand(commandId)
  const settledPreview = grantIssue.previewOwnerExecutionGrantRevoke(f.subject, { grantId: input.grantId })
  expect(settledPreview.impact.commandCount).toBe(0)
  expect(settledPreview.blockers).toEqual([])
  expect(grantIssue.confirmOwnerExecutionGrantRevoke(f.subject, { grantId: input.grantId, confirmedFingerprint: settledPreview.fingerprint }).state).toBe('paused')
  expect(store.getAgentExecution(executionId)?.status).toBe('stale')
})

test('Given queued Owner命令 When 缺独立执行确认 Then 不claim；确认后经fake AI SDK请求结算', async () => {
  const f = fixture('glm-5.3-flash'), { input, ack } = ackFixture(f)
  const commandId = randomUUID(), executionId = randomUUID()
  command.reserveAndQueueOwnerCommand(f.subject, { commandId, grantId: input.grantId, taskId: input.taskId, role: input.role, reworkOrdinal: 0, expectedRevalidationRevision: input.expectedRevalidationRevision, idempotencyKey: randomUUID() }, ack, { executionId })
  let inputSeen: import('@gravitas/shared').AgentSendInput | undefined
  let transportCalls = 0, resolveRuntimeFinished!: () => void, runtimeError: string | undefined
  const runtimeFinished = new Promise<void>(resolve => { resolveRuntimeFinished = resolve })
  runnerRegistry.setHeadlessAgentRunner(async (agentInput, callbacks) => {
    inputSeen = agentInput
    callbacks.onRuntimeStarted?.()
    try {
      const baseUrl = resolveAgentRuntimeBaseUrl('openai', 'ai-sdk', f.channel.baseUrl)
      const fetch = Object.assign(async (_request: Parameters<typeof globalThis.fetch>[0], init?: Parameters<typeof globalThis.fetch>[1]) => {
        transportCalls++
        expect(init?.redirect).toBe('error')
        return new Response(JSON.stringify({ id: 'fake-response', choices: [{ message: { content: 'fake output' } }], usage: { prompt_tokens: 2, completion_tokens: 3 } }), { status: 200, headers: { 'content-type': 'application/json' } })
      }, { preconnect: () => {} }) as typeof globalThis.fetch
      const guarded = boundary.createControlledProviderFetch(agentInput.sessionId, () => ({ runtime: 'ai-sdk', cwd: getAgentWorkspaceCwd(f.workspace, agentInput.sessionId), modelId: agentInput.modelId ?? '', permissionMode: 'safe' }), fetch)
      await guarded(`${baseUrl.replace(/\/+$/, '')}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: agentInput.modelId ?? '', max_tokens: 100, messages: [{ role: 'user', content: 'fake' }] }) })
      callbacks.onComplete([{ id: randomUUID(), role: 'assistant', content: 'fake output', createdAt: Date.now() }])
    } catch (error) { runtimeError = error instanceof Error ? error.message : String(error); callbacks.onError(runtimeError) }
    finally { resolveRuntimeFinished() }
  })
  await expect(dispatcher.dispatchOwnerCommandExecution({ commandId, ackFingerprint: ack.preview.ackFingerprint, acknowledgeExecution: false })).rejects.toThrow('单独确认')
  expect(store.getAgentExecution(executionId)?.status).toBe('queued')
  const result = await dispatcher.dispatchOwnerCommandExecution({ commandId, ackFingerprint: ack.preview.ackFingerprint, acknowledgeExecution: true })
  expect(result).toEqual({ commandId, executionId, started: true })
  await runtimeFinished
  expect(runtimeError).toBeUndefined()
  expect(inputSeen).toMatchObject({ sessionId: store.getAgentExecution(executionId)?.sessionId, agentRuntime: 'ai-sdk', channelId: f.channel.id, modelId: 'glm-5.3-flash', permissionModeOverride: 'safe' })
  expect(store.getAgentExecution(executionId)?.status).toBe('completed')
  expect(transportCalls).toBe(1)
  const requestSettlement = store.getProjectDb().prepare('SELECT state, settled_cost_micros FROM project_owner_execution_request_reservations WHERE command_id=?').get(commandId) as { state: string; settled_cost_micros: number }
  expect(requestSettlement.state).toBe('settled')
  expect(requestSettlement.settled_cost_micros).toBe(2)
  expect(store.getProjectDb().prepare('SELECT state FROM project_owner_execution_commands WHERE id=?').get(commandId)).toEqual({ state: 'settled' })
})

test('Given两个并发dispatch同一Owner命令 When第二次claim竞争失败 Then不得把首次活动执行恢复为unknown', async () => {
  const f = fixture('glm-5.3-flash'), { input, ack } = ackFixture(f)
  const commandId = randomUUID(), executionId = randomUUID()
  command.reserveAndQueueOwnerCommand(f.subject, { commandId, grantId: input.grantId, taskId: input.taskId, role: input.role, reworkOrdinal: 0, expectedRevalidationRevision: input.expectedRevalidationRevision, idempotencyKey: randomUUID() }, ack, { executionId })
  let releaseRuntime!: () => void, signalEntered!: () => void
  const holdRuntime = new Promise<void>(resolve => { releaseRuntime = resolve })
  const enteredRuntime = new Promise<void>(resolve => { signalEntered = resolve })
  let invocations = 0
  runnerRegistry.setHeadlessAgentRunner(async (_agentInput, callbacks) => {
    invocations++
    callbacks.onRuntimeStarted?.()
    signalEntered()
    await holdRuntime
    callbacks.onComplete([{ id: randomUUID(), role: 'assistant', content: 'fake output', createdAt: Date.now() }])
  })
  const request = { commandId, ackFingerprint: ack.preview.ackFingerprint, acknowledgeExecution: true }
  const dispatches = [dispatcher.dispatchOwnerCommandExecution(request), dispatcher.dispatchOwnerCommandExecution(request)]
  await enteredRuntime
  await Promise.resolve()
  expect(store.getAgentExecution(executionId)?.status).toBe('running')
  expect(store.getProjectDb().prepare('SELECT state FROM project_owner_execution_grants WHERE id=?').get(input.grantId)).toEqual({ state: 'active' })
  releaseRuntime()
  const results = await Promise.allSettled(dispatches)
  expect(results.filter(result => result.status === 'fulfilled' && result.value.started)).toHaveLength(1)
  expect(invocations).toBe(1)
  expect(store.getAgentExecution(executionId)?.status).toBe('completed')
})

test('Given已结算执行命令且任务仍由executor负责 When显式派发reviewer命令 Then使用冻结reviewer身份启动', async () => {
  const f = fixture(), executor = ackFixture(f)
  const executorCommandId = randomUUID(), executorExecutionId = randomUUID(), executorSessionId = randomUUID()
  command.reserveAndQueueOwnerCommand(f.subject, { commandId: executorCommandId, grantId: executor.input.grantId, taskId: executor.input.taskId, role: 'executor', reworkOrdinal: 0, expectedRevalidationRevision: executor.input.expectedRevalidationRevision, idempotencyKey: randomUUID() }, executor.ack, { executionId: executorExecutionId })
  startModule.claimOwnerCommandStart(executorExecutionId, executorCommandId, f.record.revision, executorSessionId)
  store.updateAgentExecution(executorExecutionId, { status: 'completed', completedAt: Date.now() })
  settlement.settleOwnerCommandUsage(executorCommandId, { source: 'traceable_estimate', priceSource: 'fixture', inputTokens: 1, outputTokens: 1, costMicros: 1, executionId: executorExecutionId, sessionId: executorSessionId, channelId: f.channel.id, modelId: 'glm-5.3-flash', capturedAt: Date.now() })
  const input = { grantId: f.grant.grantId, taskId: f.task.id, role: 'reviewer' as const, reworkOrdinal: 0, expectedRevalidationRevision: f.record.revision }
  const preview = command.previewOwnerExecutionCommandAck(f.subject, input)
  const ack = { input, preview, confirmedFingerprint: preview.ackFingerprint, acknowledgeModelCosts: true }
  const commandId = randomUUID(), executionId = randomUUID()
  command.reserveAndQueueOwnerCommand(f.subject, { commandId, grantId: input.grantId, taskId: input.taskId, role: input.role, reworkOrdinal: 0, expectedRevalidationRevision: input.expectedRevalidationRevision, idempotencyKey: randomUUID() }, ack, { executionId })
  let invocations = 0
  runnerRegistry.setHeadlessAgentRunner(async (_agentInput, callbacks) => { invocations++; callbacks.onRuntimeStarted?.(); callbacks.onComplete([{ id: randomUUID(), role: 'assistant', content: 'fake review', createdAt: Date.now() }]) })
  const dispatched = await dispatcher.dispatchOwnerCommandExecution({ commandId, ackFingerprint: preview.ackFingerprint, acknowledgeExecution: true })
  expect(dispatched.started).toBe(true)
  expect(invocations).toBe(1)
})

test('Given fake Provider响应缺少usage When终态结算 Then请求与命令费用保持unknown且grant停在对账', async () => {
  const f = fixture('glm-5.3-flash'), { input, ack } = ackFixture(f)
  const commandId = randomUUID(), executionId = randomUUID()
  command.reserveAndQueueOwnerCommand(f.subject, { commandId, grantId: input.grantId, taskId: input.taskId, role: input.role, reworkOrdinal: 0, expectedRevalidationRevision: input.expectedRevalidationRevision, idempotencyKey: randomUUID() }, ack, { executionId })
  let resolveRuntimeFinished!: () => void
  const runtimeFinished = new Promise<void>(resolve => { resolveRuntimeFinished = resolve })
  runnerRegistry.setHeadlessAgentRunner(async (agentInput, callbacks) => {
    callbacks.onRuntimeStarted?.()
    const baseUrl = resolveAgentRuntimeBaseUrl('openai', 'ai-sdk', f.channel.baseUrl)
    let transportCalls = 0
    const fetch = Object.assign(async () => { transportCalls++; return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }) }, { preconnect: () => {} }) as typeof globalThis.fetch
    try {
      const guarded = boundary.createControlledProviderFetch(agentInput.sessionId, () => ({ runtime: 'ai-sdk', cwd: getAgentWorkspaceCwd(f.workspace, agentInput.sessionId), modelId: agentInput.modelId ?? '', permissionMode: 'safe' }), fetch)
      await guarded(`${baseUrl.replace(/\/+$/, '')}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: agentInput.modelId, max_tokens: 100, messages: [{ role: 'user', content: 'fake' }] }) })
      await expect(guarded(`${baseUrl.replace(/\/+$/, '')}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: agentInput.modelId, max_tokens: 100, messages: [{ role: 'user', content: 'different fake follow-up' }] }) })).rejects.toThrow('用量未知并需对账')
      expect(transportCalls).toBe(1)
      callbacks.onComplete([{ id: randomUUID(), role: 'assistant', content: 'fake result', createdAt: Date.now() }])
    } catch (error) { callbacks.onError(error instanceof Error ? error.message : String(error)) }
    finally { resolveRuntimeFinished() }
  })
  const result = await dispatcher.dispatchOwnerCommandExecution({ commandId, ackFingerprint: ack.preview.ackFingerprint, acknowledgeExecution: true })
  expect(result.started).toBe(true)
  await runtimeFinished
  expect(store.getProjectDb().prepare('SELECT state, settled_cost_micros FROM project_owner_execution_request_reservations WHERE command_id=?').get(commandId)).toEqual({ state: 'needs_reconcile', settled_cost_micros: null })
  expect(store.getProjectDb().prepare('SELECT state, actual_cost_micros FROM project_owner_execution_commands WHERE id=?').get(commandId)).toEqual({ state: 'needs_reconcile', actual_cost_micros: null })
  expect(store.getProjectDb().prepare('SELECT state FROM project_owner_execution_grants WHERE id=?').get(input.grantId)).toEqual({ state: 'needs_reconcile' })
})

test('Given运行中Owner命令 When Runtime停止未证实 Then escalation持久且后续回调仍unknown', async () => {
  const f = fixture('glm-5.3-flash'), { input, ack } = ackFixture(f)
  const commandId = randomUUID(), executionId = randomUUID()
  command.reserveAndQueueOwnerCommand(f.subject, { commandId, grantId: input.grantId, taskId: input.taskId, role: input.role, reworkOrdinal: 0, expectedRevalidationRevision: input.expectedRevalidationRevision, idempotencyKey: randomUUID() }, ack, { executionId })
  let enterRuntime!: () => void, finishRuntime!: () => void
  const entered = new Promise<void>(resolve => { enterRuntime = resolve })
  const release = new Promise<void>(resolve => { finishRuntime = resolve })
  runnerRegistry.setAgentStopper((sessionId, generation) => ({ sessionId, expectedGeneration: generation, activeGeneration: generation, requestAccepted: true, stopped: false, reason: 'stop-request-accepted', processTermination: 'NOT_VERIFIED' }))
  runnerRegistry.setHeadlessAgentRunner(async (_agentInput, callbacks) => {
    callbacks.onRuntimeStarted?.(); enterRuntime(); await release
    callbacks.onComplete([{ id: randomUUID(), role: 'assistant', content: 'fake result', createdAt: Date.now() }], { stoppedByUser: true })
  })
  const started = await dispatcher.dispatchOwnerCommandExecution({ commandId, ackFingerprint: ack.preview.ackFingerprint, acknowledgeExecution: true })
  expect(started.started).toBe(true)
  await entered
  const stop = employees.cancelAgentExecution(executionId)
  expect(stop).toMatchObject({ status: 'running', stopped: false, stopRequested: true, processTermination: 'NOT_VERIFIED' })
  expect(store.getProjectDb().prepare('SELECT state FROM project_owner_execution_grants WHERE id=?').get(input.grantId)).toEqual({ state: 'paused' })
  expect((store.getProjectDb().prepare('SELECT resolved_at FROM project_owner_execution_stop_escalations WHERE command_id=?').get(commandId) as { resolved_at: string | null } | undefined)?.resolved_at).toBeNull()
  finishRuntime()
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(store.getAgentExecution(executionId)?.status).toBe('cancelled')
  expect(store.getProjectDb().prepare('SELECT state, actual_cost_micros FROM project_owner_execution_commands WHERE id=?').get(commandId)).toEqual({ state: 'needs_reconcile', actual_cost_micros: null })
})

test('Given已claim Owner命令 When普通registry无Owner上下文调用Then拒绝；专用上下文完成handoff后才放行', async () => {
  const f = fixture(), { input, ack } = ackFixture(f)
  const commandId = randomUUID(), executionId = randomUUID(), sessionId = randomUUID()
  command.reserveAndQueueOwnerCommand(f.subject, { commandId, grantId: input.grantId, taskId: input.taskId, role: input.role, reworkOrdinal: 0, expectedRevalidationRevision: input.expectedRevalidationRevision, idempotencyKey: randomUUID() }, ack, { executionId })
  startModule.claimOwnerCommandStart(executionId, commandId, input.expectedRevalidationRevision, sessionId)
  startModule.admitOwnerGateForClaim(executionId, sessionId)
  let invocations = 0
  runnerRegistry.setHeadlessAgentRunner(async () => { invocations++ })
  const agentInput = { sessionId, userMessage: 'fixture', channelId: f.channel.id, modelId: 'glm-5.3-flash', agentRuntime: 'ai-sdk' as const }
  const callbacks = { onError: () => {}, onComplete: () => {}, onTitleUpdated: () => {} }
  await expect(runnerRegistry.runRegisteredHeadlessAgent(agentInput, callbacks)).rejects.toThrow('专用Runtime dispatcher')
  expect(invocations).toBe(0)
  await runnerRegistry.runRegisteredHeadlessAgent(agentInput, {
    ...callbacks,
    ownerExecution: { commandId, executionId },
    onRunnerInvoke: () => startModule.recordOwnerCommandHandoffIntent(executionId, commandId, sessionId),
  })
  expect(invocations).toBe(1)
})

test('Given legacy无关任务 When 全链 Then 不误封：普通dispatch/排队按原门禁', async () => {
  const f = fixture()
  const legacy = store.createTask(f.project.id, { title: '无关任务', description: '' })
  const legacyEmployee = employees.createAgentEmployee({ name: '普通员工', role: '研究', description: '', executionProfile: 'general', permissionMode: 'safe', runtime: 'ai-sdk', channelId: f.channel.id, modelId: 'glm-5.3-flash', workspaceIds: [f.workspace.id] })
  expect(store.hasOwnerBusinessTaskEvidence(legacy.id)).toBe(false)
  const queued = store.createAgentExecution({ id: randomUUID(), projectId: f.project.id, entityType: 'task', entityId: legacy.id, agentId: legacyEmployee.id, sessionId: '', prompt: '普通路径', status: 'queued' })
  expect(queued.status).toBe('queued')
})
