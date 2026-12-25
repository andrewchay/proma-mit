import { afterAll, beforeAll, beforeEach, expect, mock, spyOn, test } from 'bun:test'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { HeadlessAgentRunCallbacks } from './agent-headless-runner-registry'
import type { ProviderType } from '@gravitas/shared'
import { buildElectronMock } from './testing/electron-mock'
const directory = mkdtempSync(join(tmpdir(), 'owner-delegation-'))
const previous = process.env.PROMA_TEST_CONFIG_DIR
process.env.PROMA_TEST_CONFIG_DIR = directory
mock.module('electron', () => buildElectronMock())
mock.module('./agent-service', () => ({ isAgentSessionActive: () => false }))
const store = await import('./project-sqlite-store')
const employees = await import('./agent-employee-service')
const { createAgentWorkspace } = await import('./agent-workspace-manager')
const { createChannel, getChannelById } = await import('./channel-manager')
const { bindWorkspaceToProject } = await import('./project-workspace-bindings')
const { saveProjectOwnerGoalDraft } = await import('./project-owner-goal-service')
const plans = await import('./project-owner-plan-service')
const { saveOwnerRuntimeBinding } = await import('./project-owner-runtime-binding')
const { resolveOwnerPlanningSession, readOwnerPlanningSnapshot } = await import('./project-owner-planning-source')
const { claimOwnerPlanningProviderRequest } = await import('./project-owner-planning-provider')
const { startDelegatedOwnerPlanningTask, assertControlledPreparedExecution } = await import('./controlled-project-task-service')
const service = await import('./project-owner-management-delegation')
const managementStore = await import('./project-owner-management-store')
const { getOwnerManagementConversation, answerOwnerManagementQuestion } = await import('./project-owner-management-questions')
const { reconcileOwnerManagement, startOwnerManagementLoop } = await import('./project-owner-management-loop')
const { registerProjectOwnerGoalIpcHandlers } = await import('./project-owner-goal-ipc')
const { PROJECT_IPC_CHANNELS } = await import('@gravitas/shared')
const { setHeadlessAgentRunner } = await import('./agent-headless-runner-registry')
const callbacks = new Map<string, HeadlessAgentRunCallbacks>()
let calls = 0
let localConfigurationError: string | null = null
beforeAll(async () => {
  await store.initProjectDb()
  // 真实产品排队/claim/准入，终端runner及HTTP为替身，不访问Provider。
  setHeadlessAgentRunner(async (input, handlers) => {
    calls++
    if (localConfigurationError) throw new Error(localConfigurationError)
    const source = resolveOwnerPlanningSession(input.sessionId)!
    const body = JSON.stringify({ model: source.binding.modelId, stream: true, max_tokens: source.link.maxOutputTokens, ...(source.link.reasoningEffort ? { reasoning_effort: source.link.reasoningEffort } : {}), response_format: { type: 'json_object' }, messages: [{ role: 'system', content: source.request.systemPrompt }, { role: 'user', content: source.request.userPrompt }] })
    claimOwnerPlanningProviderRequest(input.sessionId, body, new URL(getChannelById(source.binding.channelId)!.baseUrl + '/chat/completions'))
    callbacks.set(input.sessionId, handlers)
  })
})
beforeEach(() => {
  // 每个用例独立。重启管理循环时不再扫描或续跑先前用例的历史项目。
  store.getProjectDb().prepare('UPDATE projects SET archived_at=? WHERE archived_at IS NULL').run(Date.now())
  // 上一个场景的模拟运行不能占用下一个独立场景的本机并发名额。
  store.getProjectDb().prepare("UPDATE agent_executions SET status='cancelled', completed_at=? WHERE status='running'").run(Date.now())
})
afterAll(() => { employees.stopAgentEmployeeHeartbeat(); store.closeProjectDb(); if (previous === undefined) delete process.env.PROMA_TEST_CONFIG_DIR; else process.env.PROMA_TEST_CONFIG_DIR = previous; rmSync(directory, { recursive: true, force: true }) })
function fixture(modelId = 'deepseek-flash', provider: ProviderType = 'openai', apiKey = 'fake', goal: unknown = { objective: '形成产品定位建议', constraints: [] }, baseUrl = 'https://example.invalid/v1', root?: string) {
  const project = store.createProject({ title: '委托项目', description: '' })
  const workspace = createAgentWorkspace(`委托-${randomUUID()}`, root); bindWorkspaceToProject(project.id, workspace.id)
  const channel = createChannel({ name: 'fake', provider, baseUrl, apiKey, enabled: true, models: [{ id: modelId, name: modelId, enabled: true }] })
  const employee = employees.createAgentEmployee({ name: 'Owner', role: '规划', description: '', executionProfile: 'controlled', permissionMode: 'safe', runtime: 'ai-sdk', channelId: channel.id, modelId, workspaceIds: [workspace.id] })
  saveProjectOwnerGoalDraft(project.id, 0, goal)
  saveOwnerRuntimeBinding(project.id, 0, { ownerName: 'Owner', carrierId: employee.id, workspaceId: workspace.id, changeReason: '隔离测试' })
  reconcileOwnerManagement(project.id)
  const taskId = getOwnerManagementConversation(project.id).messages.findLast(item => item.planningTaskId)?.planningTaskId!
  const input = { projectId: project.id, requestId: randomUUID(), maxRequests: 3, maxCostMicros: 20_000_000, expiresAt: Date.now() + 3600000 }
  return { project, workspace, employee, taskId, input }
}
function issue(f: ReturnType<typeof fixture>) {
  const preview = service.previewOwnerManagementDelegation(f.input)
  return service.confirmOwnerManagementDelegation({ input: f.input, previewHash: preview.previewHash })
}
/** 把已签发委托的到期时间改到过去，模拟自然到期（并重算完整性哈希）。 */
function expireDelegation(delegationId: string) {
  const db = store.getProjectDb()
  const row = db.prepare('SELECT payload FROM project_owner_management_delegations WHERE id = ?').get(delegationId) as { payload: string }
  const payload = JSON.parse(row.payload) as Record<string, unknown>
  payload.expiresAt = Date.now() - 1000
  const text = JSON.stringify(payload)
  db.prepare('UPDATE project_owner_management_delegations SET payload = ?, integrity_hash = ? WHERE id = ?')
    .run(text, createHash('sha256').update(text).digest('hex'), delegationId)
}
// 按墙钟截止时间等待：CPU 繁忙时固定次数的短 sleep 会因单次 sleep 拉长而提前耗尽次数。
async function until(predicate: () => boolean, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  if (predicate()) return
  throw new Error('等待后台行为超时')
}
function clarify(taskId: string, knownUsage = true) {
  const execution = store.listAgentExecutionsByEntity('task', taskId)[0]!
  const source = resolveOwnerPlanningSession(execution.sessionId!)!
  const text = JSON.stringify({ schemaVersion: 1, kind: 'needs_clarification', projectId: source.link.projectId, goalVersion: source.context.goal.goal.goalVersion, contextFingerprint: source.context.fingerprint, reason: '需要受众信息', questions: [{ key: 'audience', reasonType: 'missing_information', question: '主要服务谁？', why: '确定方案取舍', options: ['现有用户', '新用户'] }] })
  callbacks.get(execution.sessionId!)!.onComplete([], { runtimeResult: { type: 'result', subtype: 'success', session_id: execution.sessionId!, finish_reason: 'stop', result: text, usage: { input_tokens: 10, output_tokens: 20 }, ...(knownUsage ? { owner_planning_usage: { inputTokens: 10, outputTokens: 20, cacheReadTokens: null, cacheWriteTokens: null } } : {}) } })
}

test('Given 明确范围与预算 When 预览确认并重提 Then 持久同一委托，发行本身不调用模型', async () => {
  const f = fixture(), before = calls, grant = issue(f)
  expect(issue(f)).toEqual(grant)
  expect(service.getOwnerManagementDelegation(f.project.id)).toMatchObject({ state: 'active', usedRequests: 0, reservedCostMicros: 0 })
  expect(calls).toBe(before)
  store.closeProjectDb(); await store.initProjectDb()
  expect(service.getOwnerManagementDelegation(f.project.id).delegation).toEqual(grant)
  service.revokeOwnerManagementDelegation(f.project.id, grant.id)
})

test('Given自主研发修改范围 When确认管理授权 Then新许可冻结该范围而旧许可不扩权', () => {
  const f = fixture()
  expect(() => service.previewOwnerManagementDelegation({ ...f.input, autonomousWorkspaceEditVersion: 1 })).toThrow('额度或期限无效')
  const input = { ...f.input, autonomousExecution: true as const, autonomousWorkspaceEditVersion: 1 as const }
  const preview = service.previewOwnerManagementDelegation(input)
  expect(preview.autonomousWorkspaceEditVersion).toBe(1)
  expect(() => service.confirmOwnerManagementDelegation({ input: { ...input, autonomousWorkspaceEditVersion: undefined }, previewHash: preview.previewHash })).toThrow()
  const grant = service.confirmOwnerManagementDelegation({ input, previewHash: preview.previewHash })
  const legacy = fixture(), legacyGrant = issue(legacy)
  try {
    expect(grant.autonomousWorkspaceEditVersion).toBe(1)
    expect(legacyGrant.autonomousWorkspaceEditVersion).toBeUndefined()
  } finally {
    service.revokeOwnerManagementDelegation(f.project.id, grant.id)
    service.revokeOwnerManagementDelegation(legacy.project.id, legacyGrant.id)
  }
})

test('Given 配置了DeepSeek V4 Pro When 核对项目管理预算 Then按官方峰时上界通过预览且不发送请求', () => {
  const f = fixture('deepseek-v4-pro'), before = calls
  const preview = service.previewOwnerManagementDelegation(f.input)
  expect(preview.priceEvidenceId).toBe('deepseek-v4-pro-0813-2026-10-22')
  expect(preview.perRequestCeilingMicros).toBeGreaterThan(1_300_000)
  expect(preview.perRequestCeilingMicros).toBeLessThan(1_400_000)
  expect(calls).toBe(before)
})

test.each([
  { baseUrl: 'https://api.z.ai/api/paas/v4', knownUsage: true, rated: true },
  { baseUrl: 'https://open.bigmodel.cn/api/paas/v4', knownUsage: true, rated: true },
  { baseUrl: 'https://open.bigmodel.cn/api/paas/v4', knownUsage: false, rated: false },
  { baseUrl: 'https://example.invalid/v1', knownUsage: true, rated: false },
])('Given GLM 规划完成 When 核对渠道与用量 %j Then 只按可核验费率上界计入额度', async ({ baseUrl, knownUsage, rated }) => {
  const f = fixture('glm-5.3-flash', 'zhipu', 'fake', undefined, baseUrl)
  f.input.maxCostMicros = 650000
  const grant = issue(f)
  try {
    await startDelegatedOwnerPlanningTask(f.taskId)
    await until(() => Boolean(store.listAgentExecutionsByProject(f.project.id)[0]?.sessionId && callbacks.has(store.listAgentExecutionsByProject(f.project.id)[0]!.sessionId)))
    expect(service.getOwnerModelBudgetUsage(f.project.id, grant.maxCostMicros).ownerModelInFlightMicros).toBe(grant.perRequestCeilingMicros)
    clarify(f.taskId, knownUsage)
    await until(() => store.listAgentExecutionsByProject(f.project.id)[0]?.status === 'completed')
    const expected = rated ? 12 : grant.perRequestCeilingMicros
    expect(service.getOwnerModelBudgetUsage(f.project.id, grant.maxCostMicros)).toMatchObject({
      ownerModelMicros: expected, ownerModelSettledMicros: 0, ownerModelRatedUsageMicros: rated ? expected : 0,
      ownerModelInFlightMicros: rated ? 0 : grant.perRequestCeilingMicros,
    })
    expect(service.getOwnerManagementDelegation(f.project.id).reservedCostMicros).toBe(expected)
    if (rated) {
      const runs = await import('./project-owner-planning-run-service')
      const execution = store.listAgentExecutionsByProject(f.project.id)[0]!
      const outcome = runs.getOwnerPlanningRunOutcome(execution.id)!
      const first = runs.getOwnerPlanningRunReceipt(outcome.receiptId)!
      const runtimeResult = first.runtimeResult!
      expect(runs.recordOwnerPlanningRun(execution.id, 'ai-sdk', {
        ...runtimeResult, usage: { ...runtimeResult.usage, input_tokens: 1, output_tokens: 1 },
        owner_planning_usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: null, cacheWriteTokens: null },
      })?.receiptId).toBe(first.id)
      expect(service.getOwnerModelBudgetUsage(f.project.id, grant.maxCostMicros)).toMatchObject({
        ownerModelMicros: grant.perRequestCeilingMicros, ownerModelRatedUsageMicros: 0,
      })
    }
  } finally {
    service.revokeOwnerManagementDelegation(f.project.id, grant.id)
  }
})

test('Given GLM项目总预算1.40美元 When采用64KiB发送硬包络 Then预留可覆盖多轮管理但不把估价称为结算', () => {
  const f = fixture('glm-5.3-flash', 'zhipu')
  f.input.maxCostMicros = 1_400_000
  const preview = service.previewOwnerManagementDelegation(f.input)
  expect(preview.perRequestCeilingMicros).toBe(26_368)
  expect(preview.perRequestCeilingMicros * 7).toBeLessThan(service.ownerModelBudgetLimit(f.input.maxCostMicros))
  expect(preview.maxOutputTokens).toBe(32768)
})

test('Given完整2048需求 When准备真实Owner规划上下文 Then七项标准与命令进入同一冻结请求且不超发送包络', async () => {
  const { owner2048SmokeGoal, OWNER_2048_SMOKE_COMMAND } = await import('./owner-2048-smoke-contract')
  const { readOwnerPlanningSnapshot } = await import('./project-owner-planning-source')
  const { assertOwnerPlanningRequestEnvelope } = await import('./project-owner-planning-envelope')
  const before = calls
  const f = fixture('glm-5.3-flash', 'zhipu', 'fake', owner2048SmokeGoal())
  const source = readOwnerPlanningSnapshot(f.taskId)!
  const body = JSON.stringify({ model: 'glm-5.3-flash', max_tokens: source.link.maxOutputTokens,
    messages: [{ role: 'system', content: source.request.systemPrompt }, { role: 'user', content: source.request.userPrompt }] })
  expect(source.context.goal.goal.acceptanceCriteria).toHaveLength(7)
  expect(body).toContain(OWNER_2048_SMOKE_COMMAND)
  expect(() => assertOwnerPlanningRequestEnvelope(body, 'glm-5.3-flash', 'zhipu')).not.toThrow()
  expect(calls).toBe(before)
})

test('Given DeepSeek渠道的Flash模型 When预览持续管理 Then支持预算上界且不发送请求', () => {
  const f = fixture('deepseek-flash', 'deepseek'), before = calls
  expect(service.previewOwnerManagementDelegation(f.input).priceEvidenceId).toBe('deepseek-flash-2026-10-17')
  expect(calls).toBe(before)
})

test('Given渠道密钥为空 When预览管理授权 Then在创建执行或占额前指出API Key缺失', () => {
  const f = fixture('deepseek-flash', 'deepseek', ''), before = calls
  expect(() => service.previewOwnerManagementDelegation(f.input)).toThrow('API Key')
  expect(calls).toBe(before)
  expect(store.listAgentExecutionsByProject(f.project.id)).toHaveLength(0)
})

test('Given旧版本地参数失败且没有发送准入 When核对并重新确认 Then保留失败及预留并允许新授权但不自动重发', async () => {
  const f = fixture(), grant = issue(f)
  localConfigurationError = 'AI SDK Runtime 需要 provider、apiKey、baseUrl、model、cwd'
  try {
    await startDelegatedOwnerPlanningTask(f.taskId)
    await until(() => store.listAgentExecutionsByProject(f.project.id)[0]?.status === 'failed')
  } finally { localConfigurationError = null }
  const before = calls
  expect(service.getOwnerManagementDelegation(f.project.id)).toMatchObject({ state: 'stale', usedRequests: 1, reservedCostMicros: grant.perRequestCeilingMicros, detail: expect.stringContaining('本地配置') })
  expect(store.getProjectDb().prepare('SELECT COUNT(*) AS n FROM project_owner_planning_admissions WHERE execution_id=?').get(store.listAgentExecutionsByProject(f.project.id)[0]!.id)).toEqual({ n: 0 })
  const input = { ...f.input, requestId: randomUUID() }, preview = service.previewOwnerManagementDelegation(input)
  const next = service.confirmOwnerManagementDelegation({ input, previewHash: preview.previewHash })
  expect(next.id).not.toBe(grant.id)
  expect(calls).toBe(before)
  expect(store.listAgentExecutionsByProject(f.project.id)[0]?.status).toBe('failed')
  service.revokeOwnerManagementDelegation(f.project.id, next.id)
})

test('Given已有发送准入但错误文本与本地参数错误相同 When核对 Then仍暂停核对不能按未发送恢复', async () => {
  const f = fixture(), grant = issue(f)
  await startDelegatedOwnerPlanningTask(f.taskId)
  const execution = store.listAgentExecutionsByProject(f.project.id)[0]!
  callbacks.get(execution.sessionId!)!.onError('AI SDK Runtime 需要 provider、apiKey、baseUrl、model、cwd')
  expect(service.getOwnerManagementDelegation(f.project.id).state).toBe('attention')
  service.revokeOwnerManagementDelegation(f.project.id, grant.id)
})

test('Given硬上限错误已有准入或只有泛化无输出错误 When核对 Then仍禁止按未发送失败恢复', async () => {
  const withAdmission = fixture(), grantWithAdmission = issue(withAdmission)
  await startDelegatedOwnerPlanningTask(withAdmission.taskId)
  const admittedExecution = store.listAgentExecutionsByProject(withAdmission.project.id)[0]!
  callbacks.get(admittedExecution.sessionId!)!.onError('No output generated. Check the stream for errors.；流错误：Error: 真实冒烟请求次数边界无效')
  expect(service.getOwnerManagementDelegation(withAdmission.project.id).state).toBe('attention')
  service.revokeOwnerManagementDelegation(withAdmission.project.id, grantWithAdmission.id)

  const generic = fixture(), genericGrant = issue(generic)
  localConfigurationError = 'No output generated. Check the stream for errors.'
  try {
    await startDelegatedOwnerPlanningTask(generic.taskId)
    await until(() => store.listAgentExecutionsByProject(generic.project.id)[0]?.status === 'failed')
  } finally { localConfigurationError = null }
  expect(service.getOwnerManagementDelegation(generic.project.id).state).toBe('attention')
  service.revokeOwnerManagementDelegation(generic.project.id, genericGrant.id)
})

test.each(['到期', '撤销'])('Given首次规划无输出且授权%s When 确认恢复后重启 Then 仅启动一次新规划并保留历史预留', async (oldState) => {
  const f = fixture('glm-5.3-flash', 'zhipu'), grant = issue(f)
  await startDelegatedOwnerPlanningTask(f.taskId)
  const original = store.listAgentExecutionsByProject(f.project.id)[0]!
  callbacks.get(original.sessionId!)!.onError('No output generated. Check the stream for errors.')
  await until(() => store.getAgentExecution(original.id)?.status === 'failed')
  expireDelegation(grant.id)
  if (oldState === '撤销') service.revokeOwnerManagementDelegation(f.project.id, grant.id)
  const blocked = service.getOwnerManagementDelegation(f.project.id)
  expect(blocked.state).toBe('attention')
  const { getOwnerAutonomousScheduleStatus } = await import('./project-owner-autonomous-scheduler')
  expect(getOwnerAutonomousScheduleStatus(f.project.id)).toMatchObject({
    state: 'needs_reconcile', nextAction: 'human_decision', reason: expect.stringContaining('可在 Owner 对话确认重新规划'),
  })
  const recovery = blocked.initialPlanningRecovery!
  expect(recovery).toMatchObject({ executionId: original.id, delegationId: grant.id })
  const { sendOwnerManagementMessage } = await import('./project-owner-management-conversation')
  const manager = managementStore.getOwnerManager(f.project.id)!
  const oldMessage = sendOwnerManagementMessage({ projectId: f.project.id, conversationId: manager.conversationId,
    expectedGoalRevision: grant.goalRevision, requestId: randomUUID(), content: '继续' })
  reconcileOwnerManagement(f.project.id)
  const input = { ...f.input, requestId: randomUUID(), initialPlanningRecovery: recovery }
  expect(() => service.previewOwnerManagementDelegation({ ...input, maxCostMicros: grant.perRequestCeilingMicros })).toThrow('预算不足')
  expect(() => service.previewOwnerManagementDelegation({ ...input, initialPlanningRecovery: { ...recovery, executionId: randomUUID() } })).toThrow('恢复来源已变化')
  const preview = service.previewOwnerManagementDelegation(input)
  expect(preview.recoveryBudget?.reservedMicros).toBe(grant.perRequestCeilingMicros)
  const confirm = { input, previewHash: preview.previewHash }
  const next = service.confirmOwnerManagementDelegation(confirm)
  expect(service.confirmOwnerManagementDelegation(confirm)).toEqual(next)
  expect(() => service.confirmOwnerManagementDelegation({ ...confirm, input: { ...input, requestId: randomUUID() } })).toThrow('恢复来源已变化')
  await store.closeProjectDb()
  await store.initProjectDb()
  let stop = startOwnerManagementLoop()
  try {
    await until(() => store.listAgentExecutionsByProject(f.project.id).some(run => run.id !== original.id && callbacks.has(run.sessionId!)))
    const retried = store.listAgentExecutionsByProject(f.project.id).find(run => run.id !== original.id)!
    expect(service.getOwnerManagementClaim(retried.entityId)?.delegationId).toBe(next.id)
    expect(resolveOwnerPlanningSession(retried.sessionId!)?.link.conversationMessageId).toBeUndefined()
    const admitted = calls
    await stop()
    await store.closeProjectDb()
    await store.initProjectDb()
    stop = startOwnerManagementLoop()
    reconcileOwnerManagement(f.project.id)
    expect(store.listAgentExecutionsByProject(f.project.id)).toHaveLength(2)
    expect(calls).toBe(admitted)
    clarify(retried.entityId)
    await until(() => getOwnerManagementConversation(f.project.id).questions.some(q => q.state === 'open'))
    reconcileOwnerManagement(f.project.id)
    expect(store.listAgentExecutionsByProject(f.project.id)).toHaveLength(2)
    expect(service.getOwnerModelBudgetUsage(f.project.id, next.maxCostMicros).ownerModelInFlightMicros).toBe(grant.perRequestCeilingMicros + next.perRequestCeilingMicros)
    expect(getOwnerManagementConversation(f.project.id).messages.some(message => message.id === oldMessage.id)).toBe(true)
  } finally {
    await stop()
    service.revokeOwnerManagementDelegation(f.project.id, next.id)
  }
}, 15_000)

test.each([false, true])('Given 旧版拒绝含待确认标记的对话方案（有新消息=%s） When 核对原回执 Then 只恢复仍适用的方案', async (superseded) => {
  const f = fixture()
  const projectId = f.project.id
  const { fingerprint, sources } = plans.getProjectOwnerPlanningContext(projectId)
  const step = { key: 'brief', title: '形成建议', outcome: '定位建议', acceptanceCriteria: ['核验数据来源'], dependencies: [], roleKey: sources.roles[0]!.key, deliveryKind: 'text' }
  plans.saveProjectOwnerPlanDraft(projectId, 1, 0, { expectedContextFingerprint: fingerprint, summary: '交付定位建议', assumptions: [], risks: [], steps: [step], changeReason: '确定初版交付' })
  plans.confirmProjectOwnerPlanDraft(projectId, 1, 1)
  const input = { ...f.input, autonomousExecution: true as const }
  const grant = issue({ ...f, input })
  const { sendOwnerManagementMessage, preparePendingOwnerConversation } = await import('./project-owner-management-conversation')
  const runs = await import('./project-owner-planning-run-service')
  const protocol = await import('./project-owner-planning-protocol')
  try {
    const manager = managementStore.getOwnerManager(projectId)!
    const message = sendOwnerManagementMessage({ projectId, conversationId: manager.conversationId, requestId: randomUUID(), expectedGoalRevision: 1, content: '1' })
    expect(preparePendingOwnerConversation(projectId)).toBe(true)
    const link = store.getProjectDb().prepare('SELECT planning_task_id FROM project_owner_planning_links WHERE project_id=? AND request_id=?')
      .get(projectId, `conversation:${message.id}`) as { planning_task_id: string } | undefined
    const planningTaskId = link?.planning_task_id
    expect(planningTaskId).toBeDefined()
    await startDelegatedOwnerPlanningTask(planningTaskId!)
    const execution = store.listAgentExecutionsByEntity('task', planningTaskId!)[0]!
    const snapshot = resolveOwnerPlanningSession(execution.sessionId!)!
    const response = { kind: 'plan_proposal', schemaVersion: 1, needsUserConfirmation: true,
      binding: { projectId, goalVersion: snapshot.link.goalVersion, contextFingerprint: snapshot.context.fingerprint },
      proposal: { summary: '交付定位建议和用户核验步骤', assumptions: [], risks: [], steps: [{ ...step, acceptanceCriteria: ['注明待用户核验的数据来源'] }] },
    }
    const legacy = spyOn(protocol, 'parseProjectOwnerPlanningResponse').mockImplementationOnce(() => { throw new Error('Owner规划响应包含未知字段') })
    try {
      callbacks.get(execution.sessionId!)!.onComplete([], {
        runtimeResult: { type: 'result', subtype: 'success', session_id: execution.sessionId!, finish_reason: 'stop', result: JSON.stringify(response),
          usage: { input_tokens: 10, output_tokens: 20 }, owner_planning_usage: { inputTokens: 10, outputTokens: 20, cacheReadTokens: null, cacheWriteTokens: null } },
      })
      await until(() => store.getAgentExecution(execution.id)?.status === 'failed')
    } finally { legacy.mockRestore() }
    const failure = runs.getOwnerPlanningRunOutcome(execution.id)!
    const before = calls
    if (superseded) {
      sendOwnerManagementMessage({ projectId, conversationId: manager.conversationId, requestId: randomUUID(), expectedGoalRevision: 1, content: '暂时保留原方案' })
      expect(runs.recoverInitialOwnerPlanningResponse(execution.id)).toBe(false)
      expect(runs.getOwnerPlanningRunOutcome(execution.id)).toEqual(failure)
      expect(plans.getProjectOwnerPlanDraft(projectId)).toMatchObject({ state: 'confirmed', revision: 2 })
      expect(calls).toBe(before)
      return
    }
    expect(runs.recoverInitialOwnerPlanningResponse(execution.id)).toBe(true)
    expect(runs.recoverInitialOwnerPlanningResponse(execution.id)).toBe(false)
    reconcileOwnerManagement(projectId)
    expect(runs.getOwnerPlanningRunOutcome(execution.id)).toMatchObject({ state: 'proposed', receiptId: failure.receiptId, planRevision: 3 })
    expect(plans.getProjectOwnerPlanDraft(projectId)).toMatchObject({ state: 'proposed', revision: 3 })
    expect(getOwnerManagementConversation(projectId).messages.some(message => message.eventId.startsWith('owner-delivery-scope:'))).toBe(true)
    expect(store.getAgentExecution(execution.id)?.status).toBe('failed')
    expect(calls).toBe(before)
  } finally { service.revokeOwnerManagementDelegation(projectId, grant.id) }
})

test.each(['unchanged', 'revoked', 'replaced_after_recovery'] as const)('Given 首次规划结构被旧版拒绝（授权=%s） When 重复核对 Then 只在原授权内复用回执', async (authorization) => {
  const f = fixture()
  const input = { ...f.input, autonomousExecution: true as const }
  let grant = issue({ ...f, input })
  const runs = await import('./project-owner-planning-run-service')
  const protocol = await import('./project-owner-planning-protocol')
  try {
    await startDelegatedOwnerPlanningTask(f.taskId)
    const execution = store.listAgentExecutionsByProject(f.project.id)[0]!
    const snapshot = resolveOwnerPlanningSession(execution.sessionId!)!
    const raw = {
      kind: 'plan_proposal', schemaVersion: 1,
      binding: { projectId: f.project.id, goalVersion: snapshot.link.goalVersion, contextFingerprint: snapshot.context.fingerprint },
      proposal: { summary: '交付产品定位建议', assumptions: [], risks: [] },
      steps: [{ key: 'step-1', title: '形成建议', outcome: '可供审阅的定位建议', acceptanceCriteria: ['有明确的定位依据'], dependencies: [], roleKey: snapshot.context.sources.roles[0]!.key, deliveryKind: 'text' }],
    }
    const legacy = spyOn(protocol, 'parseProjectOwnerPlanningResponse').mockImplementationOnce(() => { throw new Error('Owner规划响应包含未知字段') })
    try {
      callbacks.get(execution.sessionId!)!.onComplete([], {
        runtimeResult: { type: 'result', subtype: 'success', session_id: execution.sessionId!, finish_reason: 'stop', result: JSON.stringify(raw),
          usage: { input_tokens: 10, output_tokens: 20 }, owner_planning_usage: { inputTokens: 10, outputTokens: 20, cacheReadTokens: null, cacheWriteTokens: null } },
      })
      await until(() => store.getAgentExecution(execution.id)?.status === 'failed')
    } finally { legacy.mockRestore() }
    const failure = runs.getOwnerPlanningRunOutcome(execution.id)!
    const receipt = runs.getOwnerPlanningRunReceipt(failure.receiptId)
    const priorBudget = service.getOwnerManagementDelegation(f.project.id).reservedCostMicros
    const dispatched = calls
    if (authorization === 'replaced_after_recovery') {
      expect(runs.recoverInitialOwnerPlanningResponse(execution.id)).toBe(true)
      expect(plans.getProjectOwnerPlanDraft(f.project.id)?.state).toBe('proposed')
    }
    if (authorization !== 'unchanged') service.revokeOwnerManagementDelegation(f.project.id, grant.id)
    if (authorization === 'replaced_after_recovery') {
      grant = issue({ ...f, input: { ...input, requestId: randomUUID() } })
    }
    reconcileOwnerManagement(f.project.id)
    reconcileOwnerManagement(f.project.id)
    expect(calls).toBe(dispatched)
    expect(store.getAgentExecution(execution.id)?.status).toBe('failed')
    expect(runs.getOwnerPlanningRunReceipt(failure.receiptId)).toEqual(receipt)
    expect(service.getOwnerManagementDelegation(f.project.id).reservedCostMicros).toBe(priorBudget)
    const recovered = runs.getOwnerPlanningRunOutcome(execution.id)
    if (authorization === 'revoked') {
      expect(recovered).toEqual(failure)
      expect(plans.getProjectOwnerPlanDraft(f.project.id)).toBeNull()
    } else if (authorization === 'replaced_after_recovery') {
      expect(recovered).toMatchObject({ state: 'proposed', receiptId: failure.receiptId, planRevision: 1 })
      expect(plans.listProjectOwnerPlanHistory(f.project.id).map(plan => plan.state)).toEqual(['proposed'])
    } else {
      expect(recovered).toMatchObject({ state: 'proposed', receiptId: failure.receiptId, planRevision: 1 })
      expect(plans.listProjectOwnerPlanHistory(f.project.id).map(plan => plan.state)).toEqual(['proposed', 'confirmed'])
      expect(getOwnerManagementConversation(f.project.id).messages.filter(message => message.kind === 'plan_proposal')).toHaveLength(1)
    }
  } finally { if (authorization !== 'revoked') service.revokeOwnerManagementDelegation(f.project.id, grant.id) }
})

test.each([
  { knownCost: false, replaceGrant: false },
  { knownCost: true, replaceGrant: false },
  { knownCost: true, replaceGrant: true },
])('Given 规划改写目标原文 %j When 重复核对 Then 原授权最多准备一轮可计费纠正', async ({ knownCost, replaceGrant }) => {
  const f = fixture()
  const input = { ...f.input, autonomousExecution: true as const }
  let grant = issue({ ...f, input })
  const runs = await import('./project-owner-planning-run-service')
  const failPlanning = async (taskId: string) => {
    await startDelegatedOwnerPlanningTask(taskId)
    const execution = store.listAgentExecutionsByEntity('task', taskId)[0]!
    const source = resolveOwnerPlanningSession(execution.sessionId!)!
    const result = JSON.stringify({
      kind: 'plan_proposal', binding: { projectId: f.project.id, goalVersion: source.link.goalVersion, contextFingerprint: source.context.fingerprint },
      proposal: { summary: '定位建议', assumptions: [], risks: [],
        steps: [{ key: 'step-1', title: '写建议', outcome: '完整建议', acceptanceCriteria: ['有明确依据'], dependencies: [], deliveryKind: 'text', roleKey: source.context.sources.roles[0]!.key }],
        criteriaTrace: [{ key: 'criterion-1', source: 'objective', sourceIndex: 0, sourceText: '改写用户目标', criticality: 'critical', stepKey: 'step-1', verification: 'manual_review' }],
      },
    })
    callbacks.get(execution.sessionId!)!.onComplete([], { runtimeResult: {
      type: 'result', subtype: 'success', session_id: execution.sessionId!, finish_reason: 'stop', result,
      ...(knownCost ? { total_cost_usd: 0.0001 } : {}),
      usage: { input_tokens: 10, output_tokens: 20 }, owner_planning_usage: { inputTokens: 10, outputTokens: 20, cacheReadTokens: null, cacheWriteTokens: null },
    } })
    await until(() => store.getAgentExecution(execution.id)?.status === 'failed')
    expect(runs.getOwnerPlanningRunOutcome(execution.id)?.detail).toContain('追溯来源原文与目标不符')
  }
  const queued = () => store.getProjectDb().prepare("SELECT planning_task_id FROM project_owner_planning_links WHERE project_id=? AND json_extract(payload,'$.requestId') LIKE 'owner-initial-plan-retry:%'")
    .all(f.project.id) as { planning_task_id: string }[]
  try {
    await failPlanning(f.taskId)
    reconcileOwnerManagement(f.project.id)
    reconcileOwnerManagement(f.project.id)
    expect(queued()).toHaveLength(knownCost ? 1 : 0)
    if (knownCost) {
      const retryTaskId = queued()[0]!.planning_task_id
      const { startControlledTask, getControlledTaskStartPreview } = await import('./controlled-project-task-service')
      const preview = getControlledTaskStartPreview(retryTaskId)
      await expect(startControlledTask({ taskId: retryTaskId, previewHash: preview.previewHash, acknowledgeModelCosts: true })).rejects.toThrow('原项目管理授权')
      if (replaceGrant) {
        service.revokeOwnerManagementDelegation(f.project.id, grant.id)
        grant = issue({ ...f, input: { ...input, requestId: randomUUID() } })
        await expect(startDelegatedOwnerPlanningTask(retryTaskId)).rejects.toThrow('原授权已变化')
        expect(store.listAgentExecutionsByEntity('task', retryTaskId)).toHaveLength(0)
        return
      }
      await failPlanning(retryTaskId)
      reconcileOwnerManagement(f.project.id)
      expect(queued()).toHaveLength(1)
      expect(store.listAgentExecutionsByProject(f.project.id)).toHaveLength(2)
    }
  } finally { service.revokeOwnerManagementDelegation(f.project.id, grant.id) }
})

test('Given失败回执使委托保持attention且用户已撤销 When确认新委托 Then持久撤销标记优先且不重发旧请求', async () => {
  const f = fixture(), grant = issue(f), before = calls
  await startDelegatedOwnerPlanningTask(f.taskId)
  const execution = store.listAgentExecutionsByProject(f.project.id)[0]!
  callbacks.get(execution.sessionId!)!.onError('AI SDK Runtime 需要 provider、apiKey、baseUrl、model、cwd')
  expect(service.getOwnerManagementDelegation(f.project.id).state).toBe('attention')
  service.revokeOwnerManagementDelegation(f.project.id, grant.id)
  const input = { ...f.input, requestId: randomUUID() }, preview = service.previewOwnerManagementDelegation(input)
  const next = service.confirmOwnerManagementDelegation({ input, previewHash: preview.previewHash })
  expect(next.id).not.toBe(grant.id)
  expect(calls).toBe(before + 1)
  service.revokeOwnerManagementDelegation(f.project.id, next.id)
})

test('Given本地失败之后出现运行结果或损坏回调 When重新核对 Then证据矛盾仍进入核对门禁', async () => {
  for (const evidence of ['runtime_result', 'broken_json']) {
    const f = fixture(), grant = issue(f)
    localConfigurationError = 'AI SDK Runtime 需要 provider、apiKey、baseUrl、model、cwd'
    try {
      await startDelegatedOwnerPlanningTask(f.taskId)
      await until(() => store.listAgentExecutionsByProject(f.project.id)[0]?.status === 'failed')
    } finally { localConfigurationError = null }
    const execution = store.listAgentExecutionsByProject(f.project.id)[0]!
    expect(service.getOwnerManagementDelegation(f.project.id).state).toBe('stale')
    if (evidence === 'runtime_result') {
      const runs = await import('./project-owner-planning-run-service')
      runs.recordOwnerPlanningRun(execution.id, 'ai-sdk', { type: 'result', subtype: 'success', session_id: execution.sessionId!, finish_reason: 'stop', result: '无法解释的运行结果', usage: { input_tokens: 10, output_tokens: 20 } })
    } else {
      store.getProjectDb().prepare('INSERT INTO project_owner_planning_callback_evidence (id,execution_id,payload) VALUES (?,?,?)').run(randomUUID(), execution.id, '{broken')
    }
    expect(service.getOwnerManagementDelegation(f.project.id).state).toBe('attention')
    service.revokeOwnerManagementDelegation(f.project.id, grant.id)
  }
})

test('Given已添加DeepSeek但Owner仍绑定Kimi When预览持续管理 Then提示实际模型与更换入口且不静默切换', () => {
  const f = fixture('kimi-for-coding', 'kimi-coding'), before = calls
  createChannel({ name: 'DeepSeek', provider: 'deepseek', baseUrl: 'https://example.invalid', apiKey: 'fake', enabled: true, models: [{ id: 'deepseek-flash', name: 'deepseek-flash', enabled: true }] })
  expect(() => service.previewOwnerManagementDelegation(f.input)).toThrow('kimi-for-coding')
  expect(() => service.previewOwnerManagementDelegation(f.input)).toThrow('更换 Owner 模型')
  expect(calls).toBe(before)
})

test('Given 首次授权前已有待审方案且项目员工被停用 When 用户确认管理范围 Then 明确说明阻塞原因且不启动员工', async () => {
  const f = fixture()
  const disabled = employees.createAgentEmployee({ name: '已停用员工', role: '业务', description: '', executionProfile: 'controlled', permissionMode: 'safe', runtime: 'ai-sdk', channelId: f.employee.channelId, modelId: f.employee.modelId, workspaceIds: [f.workspace.id] })
  employees.updateAgentEmployee(disabled.id, { enabled: false })
  const context = plans.getProjectOwnerPlanningContext(f.project.id)
  plans.saveProjectOwnerPlanDraft(f.project.id, context.goal.revision, 0, {
    expectedContextFingerprint: context.fingerprint, summary: '按目标完成可审阅成果', assumptions: [], risks: [],
    steps: [{ key: 'brief', title: '形成建议', outcome: '可审阅建议', acceptanceCriteria: ['说明依据'], dependencies: [], roleKey: context.sources.roles[0]!.key }], changeReason: '先完成方案供用户审阅',
  })
  const preview = service.previewOwnerManagementDelegation(f.input), before = calls
  const grant = service.confirmOwnerManagementDelegation({ input: f.input, previewHash: preview.previewHash })
  expect(managementStore.listPendingOwnerManagementEvents(f.project.id)).toContainEqual(expect.objectContaining({ kind: 'delegation_confirmed', sourceId: grant.id }))
  const stop = startOwnerManagementLoop()
  try {
    await until(() => getOwnerManagementConversation(f.project.id).messages.some(message => message.kind === 'attention' && message.content.includes('没有能承担')))
    expect(calls).toBe(before)
    expect(store.listAgentExecutionsByProject(f.project.id)).toHaveLength(0)
    expect(getOwnerManagementConversation(f.project.id).messages.some(message => message.kind === 'attention' && message.content.includes('管理调用尚未继续'))).toBe(false)
  } finally {
    await stop()
    service.revokeOwnerManagementDelegation(f.project.id, grant.id)
  }
}, 10000)

test('Given待审方案的团队安排失败且管理资料随后变化 When Owner对账 Then即使没有可继续Run也在对话提醒重新确认', async () => {
  const f = fixture(), context = plans.getProjectOwnerPlanningContext(f.project.id)
  plans.saveProjectOwnerPlanDraft(f.project.id, context.goal.revision, 0, {
    expectedContextFingerprint: context.fingerprint, summary: '按目标完成可审阅成果', assumptions: [], risks: [],
    steps: [{ key: 'brief', title: '形成建议', outcome: '可审阅建议', acceptanceCriteria: ['说明依据'], dependencies: [], roleKey: context.sources.roles[0]!.key }], changeReason: '先完成方案供用户审阅',
  })
  const grant = issue(f)
  store.updateProject(f.project.id, { description: '补充了新的项目资料' })
  const stop = startOwnerManagementLoop()
  try {
    await until(() => getOwnerManagementConversation(f.project.id).messages.some(message => message.kind === 'attention' && message.content.includes('旧授权不会用于新请求')))
    const messages = getOwnerManagementConversation(f.project.id).messages.filter(message => message.content.includes('旧授权不会用于新请求'))
    expect(messages).toHaveLength(1)
    expect(service.getOwnerManagementDelegation(f.project.id)).toMatchObject({ state: 'stale', delegation: { id: grant.id } })
    expect(store.listAgentExecutionsByProject(f.project.id)).toHaveLength(0)
  } finally { stop(); service.revokeOwnerManagementDelegation(f.project.id, grant.id) }
}, 20_000)

test('Given资料变化后Owner对话重新读取管理许可 When许可已stale Then立即唤醒对账并在原对话解释暂停', async () => {
  const f = fixture(), grant = issue(f), stop = startOwnerManagementLoop(), handlers = new Map<string, (event: unknown, request: unknown) => unknown>()
  registerProjectOwnerGoalIpcHandlers({ handle: (channel, handler) => { handlers.set(channel, handler) } })
  try {
    store.updateProject(f.project.id, { description: 'Owner授权后新增的资料' })
    expect(service.getOwnerManagementDelegation(f.project.id).state).toBe('stale')
    expect(getOwnerManagementConversation(f.project.id).messages.some(message => message.content.includes('旧授权不会用于新请求'))).toBe(false)
    const callsBeforeWake = calls
    const handler = handlers.get(PROJECT_IPC_CHANNELS.GET_OWNER_MANAGEMENT_DELEGATION)
    expect(handler).toBeDefined()
    expect(handler!({}, { projectId: f.project.id })).toMatchObject({ ok: true, value: { state: 'stale', delegation: { id: grant.id } } })
    await until(() => getOwnerManagementConversation(f.project.id).messages.some(message => message.kind === 'attention' && message.content.includes('旧授权不会用于新请求')))
    expect(getOwnerManagementConversation(f.project.id).messages.filter(message => message.content.includes('旧授权不会用于新请求'))).toHaveLength(1)
    expect(calls).toBe(callsBeforeWake)
  } finally { stop(); service.revokeOwnerManagementDelegation(f.project.id, grant.id) }
})

test('Given 待审方案 When 用户确认方案与管理预算 Then 原子确认准确方案并允许确认请求安全重提', () => {
  const f = fixture(), context = plans.getProjectOwnerPlanningContext(f.project.id)
  const proposed = plans.saveProjectOwnerPlanDraft(f.project.id, context.goal.revision, 0, {
    expectedContextFingerprint: context.fingerprint, summary: '按目标完成定位建议', assumptions: [], risks: [],
    steps: [{ key: 'brief', title: '形成建议', outcome: '可审阅建议', acceptanceCriteria: ['说明依据'], dependencies: [], roleKey: context.sources.roles[0]!.key }], changeReason: '测试待审提案',
  })
  const input = { ...f.input, startApproval: { expectedGoalRevision: proposed.goalRevision, expectedPlanRevision: proposed.revision, planFingerprint: proposed.planFingerprint, contextFingerprint: proposed.contextFingerprint } }
  const preview = service.previewOwnerManagementDelegation(input)
  const grant = service.confirmOwnerManagementDelegation({ input, previewHash: preview.previewHash })
  expect(plans.getProjectOwnerPlanDraft(f.project.id)?.state).toBe('confirmed')
  expect(service.confirmOwnerManagementDelegation({ input: { ...input, startApproval: { ...input.startApproval } }, previewHash: preview.previewHash })).toEqual(grant)
  service.revokeOwnerManagementDelegation(f.project.id, grant.id)
})

test.each([false, true])('Given Owner规划因并发满额排队 When 腾出位置（经历重启=%s） Then 启动原执行一次并沿用原占额', async restart => {
  const f = fixture(), grant = issue(f), before = calls
  const occupied = Array.from({ length: employees.GLOBAL_CONCURRENCY_LIMIT }, () => store.createAgentExecution({
    id: randomUUID(), projectId: store.createProject({ title: '占用并发位置', description: '' }).id, entityType: 'task', entityId: randomUUID(), agentId: f.employee.id,
    sessionId: '', executor: 'headless', prompt: '占用并发位置', status: 'running', startedAt: Date.now(),
  }))
  const queued = await startDelegatedOwnerPlanningTask(f.taskId)
  expect(queued.status).toBe('queued')
  expect(calls).toBe(before)
  const originalClaim = service.getOwnerManagementClaim(f.taskId)
  if (restart) {
    store.closeProjectDb()
    await store.initProjectDb()
    store.updateAgentExecution(occupied[0]!.id, { status: 'completed', completedAt: Date.now() })
  }
  const attempt = spyOn(employees, 'tryStartExecution')
  const stop = startOwnerManagementLoop()
  try {
    if (!restart) {
      await until(() => attempt.mock.calls.some(([id]) => id === queued.executionId))
      expect(store.getAgentExecution(queued.executionId)?.status).toBe('queued')
      store.updateAgentExecution(occupied[0]!.id, { status: 'completed', completedAt: Date.now() })
      const { requestOwnerManagementWake } = await import('./project-owner-management-events')
      requestOwnerManagementWake(occupied[0]!.projectId)
    }
    await until(() => calls === before + 1 && store.getAgentExecution(queued.executionId)?.status === 'running')
    const running = store.getAgentExecution(queued.executionId)!
    await until(() => callbacks.has(running.sessionId))
    expect(service.getOwnerManagementClaim(f.taskId)).toEqual(originalClaim)
    expect(store.listAgentExecutionsByEntity('task', f.taskId).map(run => run.id)).toEqual([queued.executionId])
    clarify(f.taskId)
    await until(() => store.getAgentExecution(queued.executionId)?.status === 'completed')
    expect(calls).toBe(before + 1)
  } finally {
    await stop()
    attempt.mockRestore()
    for (const run of occupied) store.updateAgentExecution(run.id, { status: 'completed', completedAt: Date.now() })
    service.revokeOwnerManagementDelegation(f.project.id, grant.id)
  }
}, 20_000)

test('Given 无委托 When 内部入口启动 Then 排队与准备状态一起回滚，不调用runner', async () => {
  const f = fixture(), before = calls
  await expect(startDelegatedOwnerPlanningTask(f.taskId)).rejects.toThrow('委托')
  expect(store.listAgentExecutionsByEntity('task', f.taskId)).toHaveLength(0)
  expect(store.getTask(f.taskId)?.status).toBe('paused')
  expect(calls).toBe(before)
})

test('Given 已确认委托 When 后台启动、收到澄清并答复 Then 自动第二轮且不要求逐次费用确认', async () => {
  const f = fixture(), before = calls, grant = issue(f), stop = startOwnerManagementLoop()
  try {
    await until(() => callbacks.has(store.listAgentExecutionsByEntity('task', f.taskId)[0]?.sessionId ?? ''))
    expect(calls).toBe(before + 1)
    expect(service.hasActiveOwnerManagementRequest(grant.id)).toBe(true)
    await startDelegatedOwnerPlanningTask(f.taskId)
    expect(calls).toBe(before + 1)
    clarify(f.taskId)
    await until(() => getOwnerManagementConversation(f.project.id).questions.length === 1)
    expect(service.hasActiveOwnerManagementRequest(grant.id)).toBe(false)
    const question = getOwnerManagementConversation(f.project.id).questions[0]!
    answerOwnerManagementQuestion({ projectId: f.project.id, questionId: question.id, requestId: randomUUID(), expectedGoalRevision: question.goalRevision, expectedContextFingerprint: question.contextFingerprint, answers: { audience: '现有用户' } })
    await until(() => calls === before + 2)
    expect(service.getOwnerManagementDelegation(f.project.id)).toMatchObject({ usedRequests: 2, reservedCostMicros: grant.perRequestCeilingMicros * 2 })
    const last = store.listAgentExecutionsByProject(f.project.id).find(item => item.status === 'running')!
    expect(() => assertControlledPreparedExecution(last.id, 'provider')).not.toThrow()
    service.revokeOwnerManagementDelegation(f.project.id, grant.id)
    expect(() => assertControlledPreparedExecution(last.id, 'provider')).toThrow('撤销')
  } finally {
    try { await stop() } finally { service.revokeOwnerManagementDelegation(f.project.id, grant.id) }
  }
}, 15_000)

test('Given 澄清后方案漏掉原目标追溯 When 回执可计费 Then 用同一目标及答复自主补正一次', async () => {
  const objective = '用库存原表计算缺货量并交付核对表'
  const f = fixture('glm-5.3-flash', 'zhipu', 'fake', { objective }, 'https://open.bigmodel.cn/api/paas/v4')
  const input = { ...f.input, autonomousExecution: true as const }
  const grant = service.confirmOwnerManagementDelegation({ input, previewHash: service.previewOwnerManagementDelegation(input).previewHash })
  const stop = startOwnerManagementLoop()
  const ready = (n: number) => store.listAgentExecutionsByProject(f.project.id).filter(item => callbacks.has(item.sessionId))
    .sort((left, right) => left.startedAt - right.startedAt)[n]
  const answerRun = (index: number, includeObjective: boolean) => {
    const run = ready(index)!
    const source = readOwnerPlanningSnapshot(run.entityId)!
    const goal = source.context.goal.goal
    const trace = [{ key: 'source', source: 'constraint', sourceIndex: 0, sourceText: goal.constraints[0], criticality: 'critical', stepKey: 'stock', verification: 'manual_review' }]
    if (includeObjective) trace.push({ ...trace[0]!, key: 'root', source: 'objective', sourceText: objective })
    const result = JSON.stringify({ schemaVersion: 1, kind: 'plan_proposal', binding: { projectId: f.project.id, goalVersion: goal.goalVersion, contextFingerprint: source.context.fingerprint }, proposal: {
      summary: '按已给定范围核对原表', assumptions: [], risks: [], steps: [{ key: 'stock', title: '库存核对', outcome: '缺货量核对表', acceptanceCriteria: ['逐项计算缺货量'], dependencies: [], roleKey: source.context.sources.roles[0]!.key, deliveryKind: 'text' }], criteriaTrace: trace,
    } })
    callbacks.get(run.sessionId)!.onComplete([], { runtimeResult: { type: 'result', subtype: 'success', session_id: run.sessionId, finish_reason: 'stop', result,
      total_cost_usd: 0.0001, usage: { input_tokens: 20, output_tokens: 50 }, owner_planning_usage: { inputTokens: 20, outputTokens: 50, cacheReadTokens: null, cacheWriteTokens: null } } })
  }
  try {
    await until(() => Boolean(ready(0)))
    clarify(ready(0)!.entityId)
    await until(() => getOwnerManagementConversation(f.project.id).questions.some(question => question.state === 'open'))
    const question = getOwnerManagementConversation(f.project.id).questions.find(item => item.state === 'open')!
    const answer = answerOwnerManagementQuestion({ projectId: f.project.id, questionId: question.id, requestId: randomUUID(), expectedGoalRevision: question.goalRevision, expectedContextFingerprint: question.contextFingerprint, answers: { audience: '现有用户' } })
    await until(() => Boolean(ready(1)))
    answerRun(1, false)
    await until(() => Boolean(ready(2)))
    const retry = readOwnerPlanningSnapshot(ready(2)!.entityId)!
    expect(retry.link.requestId).toContain('owner-initial-plan-retry:')
    expect(retry.context.goal).toEqual(answer)
    expect(retry.request?.systemPrompt).toContain('不得用它替代目标正文')
    answerRun(2, true)
    await until(() => Boolean(plans.getProjectOwnerPlanDraft(f.project.id)))
    expect(plans.getProjectOwnerPlanDraft(f.project.id)?.proposal.criteriaTrace?.map(item => item.source)).toEqual(['constraint', 'objective'])
    expect(getOwnerManagementConversation(f.project.id).messages.filter(message => message.kind === 'answer')).toHaveLength(1)
    expect(store.getProjectDb().prepare('SELECT count(*) AS count FROM project_owner_planning_links WHERE project_id=? AND request_id LIKE ?').get(f.project.id, 'owner-initial-plan-retry:%')).toEqual({ count: 1 })
  } finally { stop(); service.revokeOwnerManagementDelegation(f.project.id, grant.id) }
}, 15000)

test('Given 只余一次请求或一次预算 When 再占额 Then 拒绝并回滚第二个执行', async () => {
  const f = fixture(); f.input.maxRequests = 1; const grant = issue(f)
  await startDelegatedOwnerPlanningTask(f.taskId)
  clarify(f.taskId); reconcileOwnerManagement(f.project.id)
  const q = getOwnerManagementConversation(f.project.id).questions[0]!
  answerOwnerManagementQuestion({ projectId: f.project.id, questionId: q.id, requestId: randomUUID(), expectedGoalRevision: q.goalRevision, expectedContextFingerprint: q.contextFingerprint, answers: { audience: '现有用户' } })
  reconcileOwnerManagement(f.project.id)
  const next = getOwnerManagementConversation(f.project.id).messages.findLast(item => item.planningTaskId)?.planningTaskId!
  await expect(startDelegatedOwnerPlanningTask(next)).rejects.toThrow('用尽')
  expect(service.getOwnerManagementDelegation(f.project.id)).toMatchObject({ state: 'exhausted', usedRequests: 1, reservedCostMicros: grant.perRequestCeilingMicros })
  service.revokeOwnerManagementDelegation(f.project.id, grant.id)
})

test('Given 原运行失联后真实用量晚到 When 查看核对卡 Then 分列迟到用量，仍暂停且不释放预留', async () => {
  const f = fixture('glm-5.3-flash', 'zhipu', 'fake', undefined, 'https://open.bigmodel.cn/api/paas/v4')
  const grant = issue(f)
  await startDelegatedOwnerPlanningTask(f.taskId)
  const run = store.listAgentExecutionsByEntity('task', f.taskId)[0]!
  const { recordOwnerPlanningRun } = await import('./project-owner-planning-run-service')
  recordOwnerPlanningRun(run.id, 'unknown')
  const before = service.getOwnerManagementDelegation(f.project.id)
  expect(before.state).toBe('attention')
  expect(before.attentionCheck?.lateUsage).toBeUndefined()
  const sent = calls
  recordOwnerPlanningRun(run.id, 'ai-sdk', {
    type: 'result', subtype: 'success', session_id: run.sessionId!, result: '{}', finish_reason: 'stop',
    provider_request_id: 'qa-request', provider_response_id: 'qa-response',
    usage: { input_tokens: 10848, output_tokens: 846 },
    owner_planning_usage: { inputTokens: 10848, outputTokens: 846, cacheReadTokens: 0, cacheWriteTokens: null },
  })
  const after = service.getOwnerManagementDelegation(f.project.id)
  expect(after).toMatchObject({ state: 'attention', usedRequests: 1, reservedCostMicros: grant.perRequestCeilingMicros,
    attentionCheck: { reason: 'missing_usage', inputTokens: null, costSource: 'unknown',
      lateUsage: { inputTokens: 10848, outputTokens: 846, providerRequestId: 'qa-request', providerResponseId: 'qa-response' } } })
  expect(after.ownerModelBudget).toEqual(before.ownerModelBudget)
  expect(calls).toBe(sent)
  service.revokeOwnerManagementDelegation(f.project.id, grant.id)
})

test('Given 请求用量未知 When 澄清终态返回 Then 停等核对而不自动续调并给出本地诊断', async () => {
  const f = fixture(), grant = issue(f)
  await startDelegatedOwnerPlanningTask(f.taskId); clarify(f.taskId, false)
  expect(service.getOwnerManagementDelegation(f.project.id)).toMatchObject({ state: 'attention', attentionCheck: { executionStatus: 'completed', outcomeState: 'needs_clarification', reason: 'missing_usage', modelId: grant.modelId, inputTokens: null, outputTokens: null, costSource: 'unknown' } })
  service.revokeOwnerManagementDelegation(f.project.id, grant.id)
})

test('Given 模型正常终止且用量完整但规划JSON未通过协议校验 When 核对管理授权 Then保留原费用预留并允许新用户消息在总预算内继续', async () => {
  const f = fixture(), grant = issue(f)
  await startDelegatedOwnerPlanningTask(f.taskId)
  const execution = store.listAgentExecutionsByEntity('task', f.taskId)[0]!
  callbacks.get(execution.sessionId!)!.onComplete([], { runtimeResult: {
    type: 'result', subtype: 'success', session_id: execution.sessionId!, finish_reason: 'stop',
    result: '{"schemaVersion":1,"kind":"plan_proposal","proposal":{"steps":[{"acceptanceCriteria ["broken"]}]}}',
    usage: { input_tokens: 3222, output_tokens: 461 },
    owner_planning_usage: { inputTokens: 3222, outputTokens: 461, cacheReadTokens: null, cacheWriteTokens: null },
  } })
  expect(service.getOwnerManagementDelegation(f.project.id)).toMatchObject({
    state: 'active', usedRequests: 1, reservedCostMicros: grant.perRequestCeilingMicros,
    detail: expect.stringContaining('费用未知仍按保守预留占用项目额度'),
  })
  // 隔离夹具模拟同样的完整终态被旧质量引用解析器拒绝；原回执与费用不变。
  const row=store.getProjectDb().prepare('SELECT payload FROM project_owner_planning_run_outcomes WHERE execution_id=?').get(execution.id) as {payload:string}
  const { integrityHash:_integrityHash,...outcome }=JSON.parse(row.payload) as Record<string,unknown>
  const rejected={...outcome,detail:'Owner质量决定未按准确标准逐项判断或引用不符'}
  store.getProjectDb().prepare('UPDATE project_owner_planning_run_outcomes SET payload=? WHERE execution_id=?').run(JSON.stringify({...rejected,integrityHash:createHash('sha256').update(JSON.stringify(rejected)).digest('hex')}),execution.id)
  expect(service.getOwnerManagementDelegation(f.project.id)).toMatchObject({state:'active',reservedCostMicros:grant.perRequestCeilingMicros})
  service.revokeOwnerManagementDelegation(f.project.id, grant.id)
  expect(service.getOwnerManagementDelegation(f.project.id)).toMatchObject({state:'revoked',reservedCostMicros:grant.perRequestCeilingMicros})
  const { readOwnerWorkbenchSnapshot } = await import('./project-owner-workbench')
  const { buildProjectViewModel } = await import('../../renderer/components/projects/project-owner-workbench-model')
  const snapshot = readOwnerWorkbenchSnapshot(f.project.id)
  expect(snapshot.runs?.[0]).toMatchObject({ state: 'failed', management: true })
  expect(buildProjectViewModel(f.project, { snapshot })).toMatchObject({ blocker: '项目管理授权需要确认', next: '查看授权设置' })
})

test('Given历史冻结提示指纹因提示文案升级不属于当前格式 When重验既有Run结论与委托 Then容忍读取恢复对账且仍禁止据此新发送', async () => {
  const f = fixture(), grant = issue(f)
  await startDelegatedOwnerPlanningTask(f.taskId)
  const execution = store.listAgentExecutionsByEntity('task', f.taskId)[0]!
  const source = resolveOwnerPlanningSession(execution.sessionId!)!
  const proposal = { schemaVersion: 1, kind: 'plan_proposal', projectId: f.project.id, goalVersion: source.context.goal.goal.goalVersion, contextFingerprint: source.context.fingerprint, proposal: { summary: '可审阅定位建议', assumptions: [], risks: [], steps: [{ key: 'brief', title: '形成建议', outcome: '可审阅建议', acceptanceCriteria: ['说明依据'], dependencies: [], roleKey: source.context.sources.roles[0]!.key, deliveryKind: 'text' }] } }
  callbacks.get(execution.sessionId!)!.onComplete([], { runtimeResult: {
    type: 'result', subtype: 'success', session_id: execution.sessionId!, finish_reason: 'stop',
    result: JSON.stringify(proposal),
    usage: { input_tokens: 10, output_tokens: 20 },
    owner_planning_usage: { inputTokens: 10, outputTokens: 20, cacheReadTokens: null, cacheWriteTokens: null },
  } })
  const runs = await import('./project-owner-planning-run-service')
  expect(runs.getOwnerPlanningRunOutcome(execution.id)).toMatchObject({ state: 'proposed' })
  // 模拟提示文案升级：历史冻结快照的 promptHash 不再属于当前已知格式。
  const db = store.getProjectDb()
  const row = db.prepare('SELECT payload FROM project_owner_planning_links WHERE planning_task_id = ?').get(f.taskId) as { payload: string }
  const legacy = { ...JSON.parse(row.payload), promptHash: createHash('sha256').update('owner-prompt-v-next').digest('hex') }
  db.prepare('UPDATE project_owner_planning_links SET payload = ? WHERE planning_task_id = ?').run(JSON.stringify(legacy), f.taskId)
  // 严格读取仍拒绝；历史格式失配不能给旧快照授予新发送许可。
  expect(() => resolveOwnerPlanningSession(execution.sessionId!)).toThrow('Owner规划来源记录无效')
  // 历史重验路径容忍降级：结论、委托视图与对账都不再因格式升级死循环。
  expect(readOwnerPlanningSnapshot(f.taskId, { allowUnknownPromptForHistory: true })?.link.id).toBe(source.link.id)
  expect(runs.getOwnerPlanningRunOutcome(execution.id)).toMatchObject({ state: 'proposed' })
  expect(() => service.getOwnerManagementDelegation(f.project.id)).not.toThrow()
  expect(() => reconcileOwnerManagement(f.project.id)).not.toThrow()
  expect(service.getOwnerManagementDelegation(f.project.id)).toMatchObject({ delegation: { id: grant.id } })
  service.revokeOwnerManagementDelegation(f.project.id, grant.id)
})

test('Given模型输出达到请求上限且委托资料已变化 When读取管理状态 Then显示截断原因与费用核对而不自动续跑', async () => {
  const f = fixture(), grant = issue(f)
  await startDelegatedOwnerPlanningTask(f.taskId)
  const execution = store.listAgentExecutionsByEntity('task', f.taskId)[0]!
  const source = resolveOwnerPlanningSession(execution.sessionId!)!
  store.updateProject(f.project.id, { description: '资料配置已变化' })
  callbacks.get(execution.sessionId!)!.onComplete([], { runtimeResult: {
    type: 'result', subtype: 'error_during_execution', session_id: execution.sessionId!, finish_reason: 'length',
    result: '{"schemaVersion":1', usage: { input_tokens: 10, output_tokens: source.link.maxOutputTokens },
    owner_planning_usage: { inputTokens: 10, outputTokens: source.link.maxOutputTokens, cacheReadTokens: null, cacheWriteTokens: null },
  } })
  expect(service.getOwnerManagementDelegation(f.project.id)).toMatchObject({
    state: 'attention', detail: expect.stringContaining('不会自动重试'),
    attentionCheck: { phase: 'planning', finishReason: 'length', executionStatus: 'failed', outcomeState: 'failed', reason: 'output_limit', costSource: 'unknown' },
  })
  service.revokeOwnerManagementDelegation(f.project.id, grant.id)
})

test('Given 已确认委托 When 人工改目标、资料变更或删除单个占额证据 Then 旧委托拒绝发送而非降级', async () => {
  const f = fixture(), grant = issue(f)
  await startDelegatedOwnerPlanningTask(f.taskId)
  const execution = store.listAgentExecutionsByEntity('task', f.taskId)[0]!
  const db = store.getProjectDb()
  expect(() => db.transaction(() => { db.prepare('DELETE FROM project_owner_management_claims WHERE task_id = ?').run(f.taskId); assertControlledPreparedExecution(execution.id, 'provider') })()).toThrow('证据缺失')
  saveProjectOwnerGoalDraft(f.project.id, 1, { objective: '改成另外的目标' })
  expect(service.getOwnerManagementDelegation(f.project.id).state).toBe('stale')
  expect(() => assertControlledPreparedExecution(execution.id, 'provider')).toThrow()
  service.revokeOwnerManagementDelegation(f.project.id, grant.id)
})

test('Given 项目管理调用已有预算预留 When 来源变化后重新确认 Then 新授权保留项目累计次数和费用', async () => {
  const f = fixture(), grant = issue(f)
  await startDelegatedOwnerPlanningTask(f.taskId)
  clarify(f.taskId)
  store.updateProject(f.project.id, { description: '新资料需要重新确认' })
  expect(service.getOwnerManagementDelegation(f.project.id)).toMatchObject({ state: 'stale', usedRequests: 1, reservedCostMicros: grant.perRequestCeilingMicros })
  const stop = startOwnerManagementLoop()
  try {
    await until(() => getOwnerManagementConversation(f.project.id).messages.some(message => message.kind === 'attention' && message.content.includes('旧授权不会用于新请求')))
    expect(getOwnerManagementConversation(f.project.id).messages.filter(message => message.content.includes('旧授权不会用于新请求'))).toHaveLength(1)
    const requestId = randomUUID()
    expect(() => service.previewOwnerManagementDelegation({ ...f.input, requestId, maxCostMicros: grant.perRequestCeilingMicros })).toThrow('历史预留')
    expect(() => service.previewOwnerManagementDelegation({ ...f.input, requestId, maxRequests: 1 })).toThrow('累计管理请求次数')
    const input = { ...f.input, requestId }
    const preview = service.previewOwnerManagementDelegation(input)
    const previousCalls = calls
    const replacement = service.confirmOwnerManagementDelegation({ input, previewHash: preview.previewHash })
    expect(replacement.id).not.toBe(grant.id)
    expect(store.getProjectDb().prepare('SELECT revoked_at FROM project_owner_management_delegations WHERE id = ?').get(grant.id)).toMatchObject({ revoked_at: expect.any(Number) })
    // 等待新授权关联到实际已准备的规划任务，避免取到旧授权的任务。
    await until(() => {
      const messages = getOwnerManagementConversation(f.project.id).messages
      const lastPlanned = messages.findLast(message => message.planningTaskId)
      return messages.some(message => message.kind === 'management_progress' && message.content.includes('规划请求已准备，等待启动'))
        && lastPlanned?.planningTaskId !== undefined && lastPlanned.planningTaskId !== f.taskId
    })
    const conversation = getOwnerManagementConversation(f.project.id)
    const nextTaskId = conversation.messages.findLast(message => message.planningTaskId)?.planningTaskId!
    expect(nextTaskId).not.toBe(f.taskId)
    await until(() => calls > previousCalls)
    clarify(nextTaskId)
    await until(() => getOwnerManagementConversation(f.project.id).questions.some(question => question.state === 'open'))
    expect(service.getOwnerManagementDelegation(f.project.id)).toMatchObject({ state: 'active', usedRequests: 2, reservedCostMicros: grant.perRequestCeilingMicros * 2 })
  } finally { stop() }
}, 20_000)

test('Given委托失效或已撤销但旧请求仍在运行 When重新发行委托 Then先核对旧请求且不允许并行请求', async () => {
  const f = fixture(), grant = issue(f)
  await startDelegatedOwnerPlanningTask(f.taskId)
  store.updateProject(f.project.id, { description: '资料已变化' })
  const input = { ...f.input, requestId: randomUUID() }, preview = service.previewOwnerManagementDelegation(input)
  expect(() => service.confirmOwnerManagementDelegation({ input, previewHash: preview.previewHash })).toThrow('上次管理请求仍在运行')
  service.revokeOwnerManagementDelegation(f.project.id, grant.id)
  const afterRevoke = service.previewOwnerManagementDelegation(input)
  expect(() => service.confirmOwnerManagementDelegation({ input, previewHash: afterRevoke.previewHash })).toThrow('上次管理请求仍在运行')
})

test('Given 预算、字段、确认来源无效 When 预览发行 Then 拒绝且不落委托', () => {
  const f = fixture()
  expect(() => service.previewOwnerManagementDelegation({ ...f.input, maxCostMicros: 1 })).toThrow('预算不足')
  expect(() => service.previewOwnerManagementDelegation({ ...f.input, maxRequests: 0 })).toThrow()
  expect(() => service.previewOwnerManagementDelegation({ ...f.input, maxRequests: 13 })).toThrow()
  expect(() => service.previewOwnerManagementDelegation({ ...f.input, actor: 'model' })).toThrow()
  const p = service.previewOwnerManagementDelegation(f.input)
  saveProjectOwnerGoalDraft(f.project.id, 1, { objective: '新的目标' })
  expect(() => service.confirmOwnerManagementDelegation({ input: f.input, previewHash: p.previewHash })).toThrow('已变化')
  expect(service.getOwnerManagementDelegation(f.project.id).state).toBe('none')
})

test('Given 旧版本委托超过当前内部请求上限 When 重开授权 Then 标记待重确认并阻止新请求', async () => {
  const f = fixture(), grant = issue(f), db = store.getProjectDb(), row = db.prepare('SELECT payload FROM project_owner_management_delegations WHERE id = ?').get(grant.id) as { payload: string }
  const legacy = { ...JSON.parse(row.payload), maxRequests: 13 }
  const payload = JSON.stringify(legacy), integrityHash = createHash('sha256').update(payload).digest('hex')
  db.prepare('UPDATE project_owner_management_delegations SET payload = ?, integrity_hash = ? WHERE id = ?').run(payload, integrityHash, grant.id)
  const before = calls
  expect(service.getOwnerManagementDelegation(f.project.id)).toMatchObject({ state: 'stale', detail: '管理委托超过当前调用安全上限，请重新确认预算与期限' })
  await expect(startDelegatedOwnerPlanningTask(f.taskId)).rejects.toThrow('重新确认')
  expect(store.listAgentExecutionsByEntity('task', f.taskId)).toHaveLength(0)
  expect(calls).toBe(before)
})

test('Given 升级前已排队的高额度管理请求 When 到达发送门禁 Then 拒绝旧请求', async () => {
  const f = fixture(), grant = issue(f)
  await startDelegatedOwnerPlanningTask(f.taskId)
  const execution = store.listAgentExecutionsByEntity('task', f.taskId)[0]!, db = store.getProjectDb()
  const row = db.prepare('SELECT payload FROM project_owner_management_delegations WHERE id = ?').get(grant.id) as { payload: string }
  const legacy = { ...JSON.parse(row.payload), maxRequests: 13 }
  const payload = JSON.stringify(legacy), integrityHash = createHash('sha256').update(payload).digest('hex')
  db.prepare('UPDATE project_owner_management_delegations SET payload = ?, integrity_hash = ? WHERE id = ?').run(payload, integrityHash, grant.id)
  expect(() => assertControlledPreparedExecution(execution.id, 'provider')).toThrow('超过当前调用安全上限')
})


test('Given 预算只能覆盖一次但次数尚余 When 请求完成 Then 预算耗尽且未知费用不退款', async () => {
  const f = fixture()
  f.input.maxCostMicros = service.previewOwnerManagementDelegation(f.input).perRequestCeilingMicros * 5
  const grant = issue(f)
  await Promise.all([startDelegatedOwnerPlanningTask(f.taskId), startDelegatedOwnerPlanningTask(f.taskId)])
  expect(store.listAgentExecutionsByEntity('task', f.taskId)).toHaveLength(1)
  expect(service.getOwnerManagementDelegation(f.project.id)).toMatchObject({ state: 'exhausted', requestPending: true })
  clarify(f.taskId)
  expect(service.getOwnerManagementDelegation(f.project.id).requestPending).toBeUndefined()
  expect(service.getOwnerManagementDelegation(f.project.id)).toMatchObject({ state: 'exhausted', usedRequests: 1, reservedCostMicros: grant.perRequestCeilingMicros })
  service.revokeOwnerManagementDelegation(f.project.id, grant.id)
})

test('Given 有效委托 When 到期或项目资料变更 Then 发送前拒绝，跨项目撤销也拒绝', async () => {
  const f = fixture(), grant = issue(f)
  await startDelegatedOwnerPlanningTask(f.taskId)
  const execution = store.listAgentExecutionsByEntity('task', f.taskId)[0]!
  const clock = spyOn(Date, 'now').mockReturnValue(grant.expiresAt + 1)
  try {
    expect(service.getOwnerManagementDelegation(f.project.id).state).toBe('expired')
    expect(() => assertControlledPreparedExecution(execution.id, 'provider')).toThrow('过期')
  } finally { clock.mockRestore() }
  const other = store.createProject({ title: '其他', description: '' })
  expect(() => service.revokeOwnerManagementDelegation(other.id, grant.id)).toThrow('不属于')
  store.updateProject(f.project.id, { description: '增加未经确认的资料' })
  expect(service.getOwnerManagementDelegation(f.project.id).state).toBe('stale')
  expect(() => assertControlledPreparedExecution(execution.id, 'provider')).toThrow()
  service.revokeOwnerManagementDelegation(f.project.id, grant.id)
})

test('Given 项目总预算 When 计算Owner模型占比上限 Then按20%向下取整且不接受无效输入', () => {
  expect(service.ownerModelBudgetLimit(2_000_000)).toBe(400_000)
  expect(service.ownerModelBudgetLimit(1)).toBe(0)
  expect(service.ownerModelBudgetLimit(999_999)).toBe(199_999)
  expect(() => service.ownerModelBudgetLimit(0)).toThrow('项目总预算无效')
  expect(() => service.ownerModelBudgetLimit(1.5)).toThrow('项目总预算无效')
})

test('Given Owner模型已占额 When 达到20% Then明确拒绝并要求增量授权', () => {
  expect(() => service.assertOwnerModelBudgetAvailable({ projectBudgetMicros: 3_000_000, ownerModelMicros: 929_493, nextReservedMicros: 309_831 })).toThrow('至少 $6.20')
  expect(() => service.assertOwnerModelBudgetAvailable({ projectBudgetMicros: 2_000_000, ownerModelMicros: 399_999, nextReservedMicros: 2 })).toThrow('20%上限')
  expect(() => service.assertOwnerModelBudgetAvailable({ projectBudgetMicros: 2_000_000, ownerModelMicros: 399_999, nextReservedMicros: 1 })).not.toThrow()
  expect(() => service.assertOwnerModelBudgetAvailable({ projectBudgetMicros: 2_000_000, ownerModelMicros: 0, nextReservedMicros: 400_001 })).toThrow('20%上限')
  expect(() => service.assertOwnerModelBudgetAvailable({ projectBudgetMicros: 2_000_000, ownerModelMicros: 0, nextReservedMicros: -1 })).toThrow('预留无效')
  expect(() => service.assertOwnerModelBudgetAvailable({ projectBudgetMicros: 2_000_000, ownerModelMicros: 399_999, nextReservedMicros: 0 })).not.toThrow()
  expect(() => service.assertOwnerModelBudgetAvailable({ projectBudgetMicros: 2_000_000, ownerModelMicros: 400_000, nextReservedMicros: 0 })).toThrow('20%上限')
  expect(() => service.assertOwnerModelBudgetAvailable({ projectBudgetMicros: 2_000_000, ownerModelMicros: 900_000, nextReservedMicros: 0 })).toThrow('20%上限')
  expect(() => service.assertOwnerModelBudgetAvailable({ projectBudgetMicros: 2_000_000, ownerModelMicros: -1, nextReservedMicros: 0 })).toThrow('占额记录无效')
})

test('Given 已预留Owner模型请求 When 读取占比用量 Then只累计管理占额且不混入员工执行', async () => {
  const f = fixture(), grant = issue(f), hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
  let ordinal = 0
  const claim = (executionId: string, reservedCostMicros: number) => {
    const taskId = `claim-task-${++ordinal}`
    const value = { taskId, executionId, delegationId: grant.id, reservedCostMicros }
    store.getProjectDb().prepare('INSERT INTO project_owner_management_claims (task_id, delegation_id, execution_id, payload, integrity_hash) VALUES (?, ?, ?, ?, ?)').run(taskId, grant.id, executionId, JSON.stringify(value), hash(value))
  }
  const before = service.getOwnerModelBudgetUsage(f.project.id, 2_000_000)
  expect(before).toMatchObject({ projectBudgetMicros: 2_000_000, ownerModelLimitMicros: 400_000, ownerModelMicros: 0, ownerModelSettledMicros: 0, ownerModelInFlightMicros: 0, executionMicros: 0, remainingOwnerModelMicros: 400_000 })
  claim(randomUUID(), 150_000)
  claim(randomUUID(), 150_000)
  const after = service.getOwnerModelBudgetUsage(f.project.id, 2_000_000)
  expect(after).toMatchObject({ ownerModelMicros: 300_000, ownerModelSettledMicros: 0, ownerModelInFlightMicros: 300_000, remainingOwnerModelMicros: 100_000 })
  expect(() => service.assertOwnerModelBudgetAvailable({ projectBudgetMicros: 2_000_000, ownerModelMicros: after.ownerModelMicros, nextReservedMicros: 0 })).not.toThrow()
  expect(service.getOwnerManagementDelegation(f.project.id).ownerModelBudget).toMatchObject({ limitMicros: 4_000_000, usedMicros: 300_000, settledMicros: 0, inFlightMicros: 300_000, ratio: 0.2 })
  claim(randomUUID(), 100_000)
  expect(() => service.assertOwnerModelBudgetAvailable({ projectBudgetMicros: 2_000_000, ownerModelMicros: service.getOwnerModelBudgetUsage(f.project.id, 2_000_000).ownerModelMicros, nextReservedMicros: 0 })).toThrow('20%上限')
  service.revokeOwnerManagementDelegation(f.project.id, grant.id)
})



function budgetReceipt(cost: { source: 'unknown' | 'runtime_reported'; usd: number | null }) {
  const f = fixture(), grant = issue(f), executionId = randomUUID(), taskId = randomUUID()
  const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
  const claim = { taskId, executionId, delegationId: grant.id, reservedCostMicros: grant.perRequestCeilingMicros }
  store.getProjectDb().prepare('INSERT INTO project_owner_management_claims(task_id,delegation_id,execution_id,payload,integrity_hash) VALUES(?,?,?,?,?)').run(taskId, grant.id, executionId, JSON.stringify(claim), digest(claim))
  const body = { schemaVersion: 1, executionId, sessionId: randomUUID(), projectId: f.project.id, planningTaskId: taskId,
    captureHash: 'a'.repeat(64), responseText: '', responseHash: digest(''), validTerminal: false, requestHash: null,
    usage: { inputTokens: 10, outputTokens: 20 }, modelId: 'deepseek-flash', cost }
  const receipt = { ...body, id: digest(body) }
  store.getProjectDb().prepare('INSERT INTO project_owner_planning_run_receipts(id,execution_id,capture_hash,payload) VALUES(?,?,?,?)').run(receipt.id, executionId, receipt.captureHash, JSON.stringify(receipt))
  return { f, grant, receipt }
}

test('Given回执只有token但费用未知 When统计Owner占比 Then完整保留预留且不标为已结算', () => {
  const { f, grant } = budgetReceipt({ source: 'unknown', usd: null })
  expect(service.getOwnerModelBudgetUsage(f.project.id, f.input.maxCostMicros)).toMatchObject({
    ownerModelMicros: grant.perRequestCeilingMicros, ownerModelSettledMicros: 0,
    ownerModelInFlightMicros: grant.perRequestCeilingMicros,
  })
})

test('Given可信实际费用超出原预留 When统计 Then不截断报告金额也不保留重复占额', () => {
  const { f, receipt } = budgetReceipt({ source: 'runtime_reported', usd: 2 })
  expect(service.getOwnerModelBudgetUsage(f.project.id, f.input.maxCostMicros)).toMatchObject({
    ownerModelMicros: 2_000_000, ownerModelSettledMicros: 2_000_000, ownerModelInFlightMicros: 0,
  })
  expect(receipt.cost.source).toBe('runtime_reported')
})

test('Given已保存回执被篡改为已知金额 When统计Owner占比 Then完整性校验阻止释放未知预留', () => {
  const { f, grant, receipt } = budgetReceipt({ source: 'unknown', usd: null })
  receipt.cost = { source: 'runtime_reported', usd: 0 }
  store.getProjectDb().prepare('UPDATE project_owner_planning_run_receipts SET payload=? WHERE id=?').run(JSON.stringify(receipt), receipt.id)
  expect(service.getOwnerModelBudgetUsage(f.project.id, f.input.maxCostMicros)).toMatchObject({ ownerModelMicros: grant.perRequestCeilingMicros, ownerModelSettledMicros: 0 })
})


test('Given下一笔预留无法装入Owner占比 When实际排队 Then事务回滚且无请求发送', async () => {
  const { f, grant, receipt } = budgetReceipt({ source: 'unknown', usd: null })
  const priorTask = store.createTask(f.project.id, { title: '在途旧请求', description: '' })
  store.createAgentExecution({ id: receipt.executionId, projectId: f.project.id, entityType: 'task', entityId: priorTask.id, agentId: f.employee.id, sessionId: receipt.sessionId, prompt: '只保留在途占额', status: 'queued' })
  // 冻结一笔占额，使剩余额度比下一笔保守预留少 1 micros。
  const claimRow = store.getProjectDb().prepare('SELECT payload FROM project_owner_management_claims WHERE delegation_id=?').get(grant.id) as { payload: string }
  const claim = JSON.parse(claimRow.payload) as { taskId: string; reservedCostMicros: number }
  claim.reservedCostMicros = service.ownerModelBudgetLimit(f.input.maxCostMicros) - grant.perRequestCeilingMicros + 1
  const payload = JSON.stringify(claim), digest = createHash('sha256').update(payload).digest('hex')
  store.getProjectDb().prepare('UPDATE project_owner_management_claims SET payload=?,integrity_hash=? WHERE task_id=?').run(payload, digest, claim.taskId)
  const beforeCalls = calls
  await expect(startDelegatedOwnerPlanningTask(f.taskId)).rejects.toThrow('20%上限')
  expect(store.listAgentExecutionsByEntity('task', f.taskId)).toHaveLength(0)
  expect(service.getOwnerManagementClaim(f.taskId)).toBeNull()
  expect(calls).toBe(beforeCalls)
  expect(service.getOwnerManagementDelegation(f.project.id).state).toBe('exhausted')
})

test('Given 已签发管理委托 When 渠道服务地址或模型变化 Then 委托失效并要求重新确认', () => {
  const f = fixture(), grant = issue(f)
  expect(service.getOwnerManagementDelegation(f.project.id).state).toBe('active')
  const channelId = (service.getOwnerManagementDelegation(f.project.id).delegation)!.modelId
  expect(channelId).toBeTruthy()
  // 改服务地址：受控目标变化，委托必须失效。
  const channels = require('./channel-manager') as typeof import('./channel-manager')
  const binding = (require('./project-owner-runtime-binding') as typeof import('./project-owner-runtime-binding')).getOwnerRuntimeBinding(f.project.id)!
  channels.updateChannel(binding.channelId, { baseUrl: 'https://changed.invalid/v1' })
  const after = service.getOwnerManagementDelegation(f.project.id)
  expect(after.state).not.toBe('active')
  expect(() => service.claimOwnerManagementTask(f.taskId, 'exec-x')).toThrow()
  service.revokeOwnerManagementDelegation(f.project.id, grant.id)
})

  test('Given 未配置 profile When 委托到期 Then 保持 expired，不自动续签', () => {
    const f = fixture()
    const grant = issue(f)
    expireDelegation(grant.id)
    expect(service.renewExpiredOwnerManagementDelegation(f.project.id)).toBeNull()
    expect(service.getOwnerManagementDelegation(f.project.id).state).toBe('expired')
  })

  test('Given 已配置 profile When 委托到期 Then 按 profile 续签并保持 active', () => {
    const f = fixture()
    service.saveOwnerManagerProfile(f.project.id, 0, {
      maxCostMicros: f.input.maxCostMicros,
      maxRequests: f.input.maxRequests,
      expiresInHours: 24,
    })
    const grant = issue(f)

    // 把委托的到期时间改到过去，模拟自然到期。
    expireDelegation(grant.id)
    expect(service.getOwnerManagementDelegation(f.project.id).state).toBe('expired')

    const renewed = service.renewExpiredOwnerManagementDelegation(f.project.id)

    expect(renewed).not.toBeNull()
    expect(renewed!.expiresAt).toBeGreaterThan(Date.now())
    expect(renewed!.id).not.toBe(grant.id)
    expect(service.getOwnerManagementDelegation(f.project.id).state).toBe('active')
  })

  test('Given 已配置 profile When 续签 Then 生命周期预算上限不被抬高', () => {
    const f = fixture()
    service.saveOwnerManagerProfile(f.project.id, 0, {
      maxCostMicros: f.input.maxCostMicros,
      maxRequests: f.input.maxRequests,
      expiresInHours: 24,
    })
    const grant = issue(f)
    expireDelegation(grant.id)

    const renewed = service.renewExpiredOwnerManagementDelegation(f.project.id)!

    // 续签只顺延期限：额度与请求数上限必须与 profile 完全一致，不得因续签而叠加。
    expect(renewed.maxCostMicros).toBe(f.input.maxCostMicros)
    expect(renewed.maxRequests).toBe(f.input.maxRequests)
  })

  test('Given 委托尚未到期 When 调用续签 Then 不产生新委托', () => {
    const f = fixture()
    service.saveOwnerManagerProfile(f.project.id, 0, {
      maxCostMicros: f.input.maxCostMicros,
      maxRequests: f.input.maxRequests,
      expiresInHours: 24,
    })
    const grant = issue(f)

    expect(service.renewExpiredOwnerManagementDelegation(f.project.id)).toBeNull()
    expect(service.getOwnerManagementDelegation(f.project.id).delegation!.id).toBe(grant.id)
  })

  test('Given 委托被撤销 When 调用续签 Then 不复活', () => {
    const f = fixture()
    service.saveOwnerManagerProfile(f.project.id, 0, {
      maxCostMicros: f.input.maxCostMicros,
      maxRequests: f.input.maxRequests,
      expiresInHours: 24,
    })
    const grant = issue(f)
    service.revokeOwnerManagementDelegation(f.project.id, grant.id)

    expect(service.renewExpiredOwnerManagementDelegation(f.project.id)).toBeNull()
    expect(service.getOwnerManagementDelegation(f.project.id).state).toBe('revoked')
  })

  test('Given 配置已漂移 When 委托到期 Then 不自动续签（必须人工重新确认）', () => {
    const f = fixture()
    service.saveOwnerManagerProfile(f.project.id, 0, {
      maxCostMicros: f.input.maxCostMicros,
      maxRequests: f.input.maxRequests,
      expiresInHours: 24,
    })
    const grant = issue(f)
    expireDelegation(grant.id)

    // 改服务地址 → 配置漂移。此时自动续签会掩盖漂移，必须拒绝。
    const channels = require('./channel-manager') as typeof import('./channel-manager')
    const binding = (require('./project-owner-runtime-binding') as typeof import('./project-owner-runtime-binding')).getOwnerRuntimeBinding(f.project.id)!
    channels.updateChannel(binding.channelId, { baseUrl: 'https://drifted.invalid/v1' })

    expect(service.renewExpiredOwnerManagementDelegation(f.project.id)).toBeNull()
  })

test('Given 已配置 profile 且委托到期 When 管理循环核对 Then 自动续签并保持 active', () => {
  const f = fixture()
  service.saveOwnerManagerProfile(f.project.id, 0, {
    maxCostMicros: f.input.maxCostMicros,
    maxRequests: f.input.maxRequests,
    expiresInHours: 24,
  })
  const grant = issue(f)
  expireDelegation(grant.id)
  expect(service.getOwnerManagementDelegation(f.project.id).state).toBe('expired')

  // 走真实核对入口，而不是直接调续签函数。
  reconcileOwnerManagement(f.project.id)

  const after = service.getOwnerManagementDelegation(f.project.id)
  expect(after.state).toBe('active')
  expect(after.delegation!.id).not.toBe(grant.id)
})

test('Given 未配置 profile 且委托到期 When 管理循环核对 Then 保持 expired 不自动续签', () => {
  const f = fixture()
  const grant = issue(f)
  expireDelegation(grant.id)

  reconcileOwnerManagement(f.project.id)

  expect(service.getOwnerManagementDelegation(f.project.id).state).toBe('expired')
})

test('Given 委托到期且目标被人工修改 When 自动续签 Then 保持原委托不变', () => {
  const f = fixture()
  service.saveOwnerManagerProfile(f.project.id, 0, { maxCostMicros: f.input.maxCostMicros, maxRequests: f.input.maxRequests, expiresInHours: 24 })
  const grant = issue(f)
  expireDelegation(grant.id)
  saveProjectOwnerGoalDraft(f.project.id, 1, { objective: '新的目标', constraints: [] })
  expect(service.renewExpiredOwnerManagementDelegation(f.project.id)).toBeNull()
  expect(service.getOwnerManagementDelegation(f.project.id).delegation?.id).toBe(grant.id)
})

test('Given 等指定工作区报价文件 When 文件到达、重开并重复观察 Then 原授权内只补料一次并续开规划', async () => {
  const { setProjectFileChangePolicy } = await import('./project-file-change-policy')
  const { reconcileProjectFileChangeObservations } = await import('./project-file-change-observations')
  const { scanProjectFileChanges } = await import('./project-file-changes')
  const root = realpathSync(mkdtempSync(join(directory, 'quoted-file-')))
  const f = fixture('glm-5.3-flash', 'zhipu', 'fake', { objective: '等「quote.csv」到了，计算报价总额。' }, 'https://open.bigmodel.cn/api/paas/v4', root)
  await scanProjectFileChanges(f.workspace.id, root)
  setProjectFileChangePolicy(f.project.id, f.workspace.id, true)
  const input = { ...f.input, autonomousExecution: true as const }
  const grant = service.confirmOwnerManagementDelegation({ input, previewHash: service.previewOwnerManagementDelegation(input).previewHash })
  let stop = startOwnerManagementLoop()
  try {
    const ready = () => store.listAgentExecutionsByProject(f.project.id).filter(run => callbacks.has(run.sessionId))
    await until(() => ready().length === 1)
    const first = ready()[0]!, source = readOwnerPlanningSnapshot(first.entityId)!
    expect(source.context.sources.awaitedFile).toBe('quote.csv')
    const result = JSON.stringify({ schemaVersion: 1, kind: 'needs_clarification', binding: {
      projectId: f.project.id, goalVersion: 1, contextFingerprint: source.context.fingerprint,
    }, reason: '缺少报价原表', questions: [{ key: 'quote', reasonType: 'missing_information', question: '请提供 quote.csv 原表。', why: '金额来自该文件', options: [] }] })
    callbacks.get(first.sessionId)!.onComplete([], { runtimeResult: {
      type: 'result', subtype: 'success', session_id: first.sessionId, finish_reason: 'stop', result, total_cost_usd: 0.0001,
      usage: { input_tokens: 10, output_tokens: 20 }, owner_planning_usage: { inputTokens: 10, outputTokens: 20, cacheReadTokens: null, cacheWriteTokens: null },
    } })
    await until(() => getOwnerManagementConversation(f.project.id).questions.some(item => item.state === 'open'))
    expect(getOwnerManagementConversation(f.project.id).waitingForFile?.path).toBe('quote.csv')
    await stop()
    writeFileSync(join(root, 'quote.csv'), 'item,amount\nA,19\n')
    store.closeProjectDb(); await store.initProjectDb()
    expect(await scanProjectFileChanges(f.workspace.id, root)).toMatchObject([{ path: 'quote.csv', kind: 'added' }])
    await reconcileProjectFileChangeObservations(f.workspace.id, root)
    await reconcileProjectFileChangeObservations(f.workspace.id, root)
    expect(store.getProjectDb().prepare(`SELECT COUNT(*) as n FROM project_owner_management_messages WHERE project_id=?
      AND json_extract(payload, '$.kind')='file_change_observation'`).get(f.project.id)).toEqual({ n: 0 })
    expect(service.getOwnerManagementDelegation(f.project.id)).toMatchObject({ state: 'active', delegation: { id: grant.id } })
    stop = startOwnerManagementLoop()
    await until(() => ready().length === 2)
    const second = ready().find(run => run.id !== first.id)!
    expect(readOwnerPlanningSnapshot(second.entityId)?.context.sources.goalFiles?.[0]).toMatchObject({ filename: 'quote.csv', excerpts: [{ line: 1, text: 'item,amount' }, { line: 2, text: 'A,19' }] })
    expect(getOwnerManagementConversation(f.project.id).messages.filter(message => message.kind === 'answer' && message.role === 'assistant')).toHaveLength(1)
    setProjectFileChangePolicy(f.project.id, f.workspace.id, false)
    expect(service.getOwnerManagementDelegation(f.project.id).state).toBe('stale')
  } finally {
    await stop()
    service.revokeOwnerManagementDelegation(f.project.id, grant.id)
  }
}, 15_000)
