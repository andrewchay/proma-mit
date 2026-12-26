import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildElectronMock } from './testing/electron-mock'
const directory = mkdtempSync(join(tmpdir(), 'owner-admission-'))
const previous = process.env.PROMA_TEST_CONFIG_DIR
process.env.PROMA_TEST_CONFIG_DIR = directory
let encrypted = false
const electron = { ...buildElectronMock(), safeStorage: { isEncryptionAvailable: () => encrypted, encryptString: (value: string) => Buffer.from(value, 'utf8'), decryptString: (value: Buffer) => value.toString('utf8') } }
mock.module('electron', () => electron)
mock.module('./agent-service', () => ({ isAgentSessionActive: () => false }))
const { ownerPlanningAdmissionHash } = await import('./project-owner-planning-provider')
const store = await import('./project-sqlite-store')
const employees = await import('./agent-employee-service')
const { createAgentWorkspace } = await import('./agent-workspace-manager')
const { createChannel } = await import('./channel-manager')
const { bindWorkspaceToProject } = await import('./project-workspace-bindings')
const { saveProjectOwnerGoalDraft } = await import('./project-owner-goal-service')
const { getProjectOwnerPlanningContext } = await import('./project-owner-plan-service')
const service = await import('./project-owner-runtime-binding')
const source = await import('./project-owner-planning-source')

beforeAll(async () => { await store.initProjectDb() })
afterAll(() => { employees.stopAgentEmployeeHeartbeat(); store.closeProjectDb(); if (previous === undefined) delete process.env.PROMA_TEST_CONFIG_DIR; else process.env.PROMA_TEST_CONFIG_DIR = previous; rmSync(directory, { recursive: true, force: true }) })
function fixture(provider: 'openai' | 'anthropic' | 'google' = 'openai', baseUrl = 'https://example.invalid') {
  const project = store.createProject({ title: 'Owner定位', description: '' })
  const workspace = createAgentWorkspace(`Owner-${randomUUID()}`)
  bindWorkspaceToProject(project.id, workspace.id)
  const channel = createChannel({ name: '假渠道', provider, baseUrl, apiKey: 'fake', enabled: true, models: [{ id: 'model', name: 'model', enabled: true }] })
  const employee = employees.createAgentEmployee({ name: '执行载体', role: '研究', description: '', executionProfile: 'controlled', permissionMode: 'safe', runtime: 'ai-sdk', channelId: channel.id, modelId: 'model', workspaceIds: [workspace.id] })
  const binding = { ownerName: '项目Owner', carrierId: employee.id, workspaceId: workspace.id, changeReason: '明确绑定既有载体' }
  saveProjectOwnerGoalDraft(project.id, 0, { objective: '提出可评审的定位建议' })
  return { project, employee, workspace, channel, binding }
}
function request(projectId: string, bindingRevision = 1) { const context = getProjectOwnerPlanningContext(projectId); return { requestId: randomUUID(), expectedBindingRevision: bindingRevision, expectedGoalRevision: context.goal.revision, expectedPlanRevision: 0, expectedContextFingerprint: context.fingerprint } }
function prepared(provider: 'openai' | 'anthropic' | 'google' = 'openai', baseUrl?: string) { const f = fixture(provider, baseUrl); service.saveOwnerRuntimeBinding(f.project.id, 0, f.binding); const link = service.prepareOwnerPlanning(f.project.id, request(f.project.id)); return { ...f, link } }
function running(f: ReturnType<typeof prepared>) {
  const sessionId = randomUUID(), executionId = randomUUID()
  store.createAgentExecution({ id: executionId, projectId: f.project.id, entityType: 'task', entityId: f.link.planningTaskId, agentId: f.employee.id, sessionId, status: 'running', prompt: '不能信任此角色原文' })
  store.getProjectDb().prepare('UPDATE controlled_task_preparations SET execution_id = ? WHERE task_id = ?').run(executionId, f.link.planningTaskId)
  return { executionId, sessionId }
}
const runService = await import('./project-owner-planning-run-service')
const plans = await import('./project-owner-plan-service')
const management = await import('./project-owner-management-store')
const { sendOwnerManagementMessage } = await import('./project-owner-management-conversation')
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
function accepted(f: ReturnType<typeof prepared>) {
  const run = running(f); const snapshot = source.readOwnerPlanningSnapshot(f.link.planningTaskId)!;
  // 只测试可信callback/生成链：显式假占位，不冒充真实费用授权或HTTP。
  store.getProjectDb().prepare('INSERT INTO project_owner_planning_admissions (link_id, execution_id, session_id, request_hash, source_snapshot, admitted_at) VALUES (?, ?, ?, ?, ?, ?)').run(f.link.id, run.executionId, run.sessionId, 'a'.repeat(64), JSON.stringify(snapshot.context), Date.now())
  const admission = store.getProjectDb().prepare('SELECT * FROM project_owner_planning_admissions WHERE execution_id=?').get(run.executionId) as import('./project-owner-planning-provider').OwnerPlanningAdmission
  store.getProjectDb().prepare('UPDATE project_owner_planning_admissions SET integrity_hash=? WHERE execution_id=?').run(ownerPlanningAdmissionHash(admission), admission.execution_id)
  const response = { schemaVersion: 1, kind: 'plan_proposal', projectId: f.project.id, goalVersion: snapshot.link.goalVersion, contextFingerprint: snapshot.context.fingerprint, proposal: { summary: '生成定位简报', assumptions: [], risks: [], steps: [{ key: 'brief', title: '定位研究', outcome: '定位简报', acceptanceCriteria: ['范围明确'], dependencies: [], roleKey: snapshot.context.sources.roles[0]!.key, deliveryKind: 'text' }] } }
  const result = { type: 'result' as const, subtype: 'success' as const, session_id: run.sessionId, result: JSON.stringify(response), finish_reason: 'stop', provider_request_id: 'provider-request-1', provider_response_id: 'provider-response-1', usage: { input_tokens: 0, output_tokens: 0 }, owner_planning_usage: { inputTokens: null, outputTokens: 4, cacheReadTokens: null, cacheWriteTokens: null } }
  return { ...f, ...run, response, result }
}
test('Given 可信Run When 完成 Then 先存原文/unknown费用，再generated proposed，不触业务DoD；重复幂等', () => {
  const f = accepted(prepared()); const before = store.listTasks(f.project.id).length
  const outcome = runService.recordOwnerPlanningRun(f.executionId, 'ai-sdk', f.result)!
  expect(outcome.state).toBe('proposed'); const receipt = runService.getOwnerPlanningRunReceipt(outcome.receiptId)!; expect(receipt).toMatchObject({ responseText: f.result.result, runtimeResult: { provider_request_id: 'provider-request-1', provider_response_id: 'provider-response-1' }, cost: { source: 'unknown', usd: null }, usage: { inputTokens: null, outputTokens: 4 } })
  expect(plans.getProjectOwnerPlanDraft(f.project.id)).toMatchObject({ state: 'proposed', actor: 'system:owner-planner', origin: 'generated', sourceRun: { executionId: f.executionId } }); expect(store.getTask(f.link.planningTaskId)?.status).toBe('paused'); expect(store.listTasks(f.project.id)).toHaveLength(before)
  expect(runService.recordOwnerPlanningRun(f.executionId, 'ai-sdk', f.result)).toEqual(outcome); expect(plans.listProjectOwnerPlanHistory(f.project.id)).toHaveLength(1)
})
test('Given generated提案 When 人工确认 Then local-user确认，不能客户端伪造origin或Run', () => {
  const f = accepted(prepared()); runService.recordOwnerPlanningRun(f.executionId, 'ai-sdk', f.result)
  expect(plans.confirmProjectOwnerPlanDraft(f.project.id, 1, 1)).toMatchObject({ state: 'confirmed', actor: 'local-user', origin: 'generated' }); expect(plans.listProjectOwnerPlanHistory(f.project.id)).toHaveLength(2)
  expect(() => plans.saveProjectOwnerPlanDraft(f.project.id, 1, 2, { ...f.response.proposal, origin: 'generated', changeReason: '伪造', expectedContextFingerprint: f.link.contextFingerprint })).toThrow('未知字段')
})
test('Given 规划回执请求用户确认 When 读取方案 Then 仅用户可确认，原回执完整保留', () => {
  const f = accepted(prepared())
  const result = { ...f.result, result: JSON.stringify({ ...f.response, needsUserConfirmation: true }) }
  const outcome = runService.recordOwnerPlanningRun(f.executionId, 'ai-sdk', result)!
  expect(outcome.state).toBe('proposed')
  expect(runService.getOwnerPlanningRunReceipt(outcome.receiptId)?.responseText).toBe(result.result)
  expect(plans.getProjectOwnerPlanDraft(f.project.id)?.proposal).not.toHaveProperty('needsUserConfirmation')
  expect(() => plans.confirmProjectOwnerPlanDraftForOwner(f.project.id, 1, 1)).toThrow('需要你确认')
  expect(plans.confirmProjectOwnerPlanDraft(f.project.id, 1, 1)).toMatchObject({ state: 'confirmed', actor: 'local-user' })
})
test('Given 来源或Plan期间变化 When 晚到终态 Then 原文/真实USD保存，不覆盖新内容', () => {
  const f = accepted(prepared()); saveProjectOwnerGoalDraft(f.project.id, 1, { objective: '新的定位目标' })
  const outcome = runService.recordOwnerPlanningRun(f.executionId, 'ai-sdk', { ...f.result, total_cost_usd: 0.12 })!; expect(outcome.state).toBe('stale'); expect(runService.getOwnerPlanningRunReceipt(outcome.receiptId)?.cost).toEqual({ source: 'runtime_reported', usd: 0.12 }); expect(plans.getProjectOwnerPlanDraft(f.project.id)).toBeNull()
})
test('Given 取消/网络unknown后晚到 When 返回原文token费用 Then 新证据不丢但不重新生成', () => {
  const f = accepted(prepared()); const first = runService.recordOwnerPlanningRun(f.executionId, 'ai-sdk', undefined, true)!
  expect(first.state).toBe('stopped'); expect(runService.recordOwnerPlanningRun(f.executionId, 'ai-sdk', { ...f.result, total_cost_usd: 0.2 })).toEqual(first)
  const rows = store.getProjectDb().prepare('SELECT payload FROM project_owner_planning_run_receipts WHERE execution_id = ?').all(f.executionId) as { payload: string }[]; expect(rows).toHaveLength(2)
  const costs = rows.map(({ payload }) => (JSON.parse(payload) as { cost: { usd: number | null } }).cost.usd)
  expect(costs).toContain(null); expect(costs).toContain(0.2); expect(plans.getProjectOwnerPlanDraft(f.project.id)).toBeNull()
})
test('未知终态后仅展示同一次请求的唯一完整迟到用量，不重做规划或释放预留', () => {
  const f = accepted(prepared())
  const first = runService.recordOwnerPlanningRun(f.executionId, 'unknown')!
  const receipt = runService.getOwnerPlanningRunReceipt(first.receiptId)!
  const read = () => runService.readLateOwnerPlanningUsage(receipt)
  expect(read()).toBeUndefined()
  const result = { ...f.result, usage: { input_tokens: 3170, output_tokens: 790 },
    owner_planning_usage: { inputTokens: 3170, outputTokens: 790, cacheReadTokens: 0, cacheWriteTokens: null } }
  for (let i = 0; i < 2; i++) expect(runService.recordOwnerPlanningRun(f.executionId, 'ai-sdk', result)).toEqual(first)
  expect(read()).toMatchObject({ inputTokens: 3170, outputTokens: 790, providerRequestId: 'provider-request-1', providerResponseId: 'provider-response-1' })
  const history = runService.readOwnerRunHistory(f.project.id)
  expect(history.entries[0]?.lateUsage).toMatchObject({ inputTokens: 3170, outputTokens: 790 })
  expect(history.entries[0]?.unknownCost).toBeTrue()
  expect(JSON.stringify(history)).not.toContain('provider-request-1')
  expect(runService.readLateOwnerPlanningUsage({ ...receipt, requestHash: 'b'.repeat(64) })).toBeUndefined()
  expect(runService.readLateOwnerPlanningUsage({ ...receipt, sessionId: 'unrelated' })).toBeUndefined()
  runService.recordOwnerPlanningRun(f.executionId, 'ai-sdk', { ...result, provider_response_id: 'conflict' })
  expect(read()).toBeUndefined()
  expect(runService.readOwnerRunHistory(f.project.id).entries[0]?.lateUsage).toBeUndefined()
  expect(runService.getOwnerPlanningRunOutcome(f.executionId)).toEqual(first)
  expect(plans.getProjectOwnerPlanDraft(f.project.id)).toBeNull()
})
test('Given 澄清 When 完成 Then 人答前无提案或补请求', () => {
  const f = accepted(prepared()); const { proposal: _proposal, ...binding } = f.response; const response = { ...binding, kind: 'needs_clarification', reason: '验收范围影响结果', questions: [{ key: 'audience', reasonType: 'source_conflict', question: '核心受众是谁？', why: '决定定位范围', options: [], sourceReferences: [{ sourceId: 'goal.objective', quote: '提出可评审的定位建议' }, { sourceId: 'project.title', quote: 'Owner定位' }] }] }
  const outcome = runService.recordOwnerPlanningRun(f.executionId, 'ai-sdk', { ...f.result, result: JSON.stringify(response) })!; expect(outcome.state).toBe('needs_clarification'); expect(outcome.clarification?.questions).toHaveLength(1); expect(outcome.clarification?.questions[0]?.sourceReferences).toEqual(response.questions[0]?.sourceReferences); expect(runService.getOwnerPlanningRunOutcome(f.executionId)?.clarification?.questions[0]?.sourceReferences).toEqual(response.questions[0]?.sourceReferences); expect(plans.getProjectOwnerPlanDraft(f.project.id)).toBeNull()
})
test.each([false, true])('Given 首轮澄清省略推荐选项且旧版本误拒（目标已变更=%s） When 重验原回执 Then 仅原目标可恢复提问', changed => {
  const f = accepted(prepared())
  const { proposal: _proposal, ...binding } = f.response
  const response = { ...binding, kind: 'needs_clarification', reason: '需要选择时段',
    questions: [{ key: 'shift', reasonType: 'missing_information', question: '甲还是乙？', why: '时段影响交接', options: ['甲', '乙'], recommended: null }] }
  const result = { ...f.result, result: JSON.stringify(response), usage: { input_tokens: 3, output_tokens: 4 },
    owner_planning_usage: { inputTokens: 3, outputTokens: 4, cacheReadTokens: null, cacheWriteTokens: null } }
  const first = runService.recordOwnerPlanningRun(f.executionId, 'ai-sdk', result)!
  expect(first.state).toBe('needs_clarification')
  expect(first.clarification!.questions[0]).not.toHaveProperty('recommended')
  const failed = { executionId: f.executionId, receiptId: first.receiptId, state: 'failed', detail: 'Owner规划澄清建议必须是字符串', protocolRejected: true }
  store.getProjectDb().prepare('UPDATE project_owner_planning_run_outcomes SET payload=? WHERE execution_id=?')
    .run(JSON.stringify({ ...failed, integrityHash: hash(failed) }), f.executionId)
  store.updateAgentExecution(f.executionId, { status: 'failed', error: failed.detail })
  if (changed) saveProjectOwnerGoalDraft(f.project.id, 1, { objective: '用户已自己选定新目标' })
  expect(runService.recoverInitialOwnerPlanningResponse(f.executionId)).toBe(!changed)
  expect(runService.recoverInitialOwnerPlanningResponse(f.executionId)).toBe(false)
  expect(runService.getOwnerPlanningRunOutcome(f.executionId)?.state).toBe(changed ? 'failed' : 'needs_clarification')
  expect(store.getAgentExecution(f.executionId)?.status).toBe('failed')
  expect(runService.getOwnerPlanningRunReceipt(first.receiptId)?.responseText).toBe(result.result)
  expect(plans.getProjectOwnerPlanDraft(f.project.id)).toBeNull()
  expect(store.listAgentExecutionsByEntity('task', f.link.planningTaskId)).toHaveLength(1)
})
test('Given 无占位/错session/非stop/坏JSON When callback Then 不生成；费用不从兼容usage估算', () => {
  for (const variation of ['no_admission', 'wrong_session', 'length', 'bad_json']) {
    const f = accepted(prepared()); if (variation === 'no_admission') store.getProjectDb().prepare('DELETE FROM project_owner_planning_admissions WHERE execution_id = ?').run(f.executionId)
    const result = { ...f.result, ...(variation === 'wrong_session' ? { session_id: 'wrong' } : variation === 'length' ? { finish_reason: 'length', subtype: 'error_during_execution' as const } : variation === 'bad_json' ? { result: 'not json' } : {}) }
    const outcome = runService.recordOwnerPlanningRun(f.executionId, 'ai-sdk', result)!; expect(outcome.state).not.toBe('proposed'); expect(plans.getProjectOwnerPlanDraft(f.project.id)).toBeNull(); expect(runService.getOwnerPlanningRunReceipt(outcome.receiptId)?.cost.source).toBe('unknown')
  }
})
test('Given 回执或origin数据被改 When 历史读取 Then fail closed而非信任generated标签', () => {
  const f = accepted(prepared()); const outcome = runService.recordOwnerPlanningRun(f.executionId, 'ai-sdk', f.result)!
  store.getProjectDb().prepare("UPDATE project_owner_planning_run_receipts SET payload = '{}' WHERE id = ?").run(outcome.receiptId)
  expect(() => plans.getProjectOwnerPlanDraft(f.project.id)).toThrow('计划记录格式无效')
})
test('Given 旧回执未声明交付类型且提示无法重建 When 读取归档方案 Then 原文可读且仍须匹配回执', () => {
  const f = accepted(prepared())
  const outcome = runService.recordOwnerPlanningRun(f.executionId, 'ai-sdk', f.result)!
  const plan = plans.getProjectOwnerPlanDraft(f.project.id)!
  const receipt = runService.getOwnerPlanningRunReceipt(outcome.receiptId)!
  const { deliveryKind: _deliveryKind, ...legacyStep } = f.response.proposal.steps[0]!
  const steps = [legacyStep]
  const responseText = JSON.stringify({ ...f.response, proposal: { ...f.response.proposal, steps } })
  const { id: _id, ...body } = receipt
  const legacyBody = { ...body, responseText, responseHash: hash(responseText), captureHash: hash(responseText + '历史回执'), runtimeResult: { ...f.result, result: responseText } }
  const legacyReceiptId = hash(legacyBody)
  const db = store.getProjectDb()
  db.prepare('INSERT INTO project_owner_planning_run_receipts (id, execution_id, capture_hash, payload) VALUES (?, ?, ?, ?)')
    .run(legacyReceiptId, f.executionId, legacyBody.captureHash, JSON.stringify({ id: legacyReceiptId, ...legacyBody }))
  db.prepare('UPDATE project_owner_planning_links SET payload=? WHERE id=?')
    .run(JSON.stringify({ ...f.link, promptHash: 'e'.repeat(64) }), f.link.id)
  const saveFixturePlan = (proposal: typeof plan.proposal) => {
    const { planVersion, goalRevision, contextFingerprint } = plan
    db.prepare('UPDATE project_owner_plan_revisions SET payload=? WHERE project_id=? AND revision=?').run(JSON.stringify({
      ...plan, proposal, planFingerprint: hash({ planVersion, goalRevision, contextFingerprint, proposal }),
      sourceRun: { receiptId: legacyReceiptId, executionId: f.executionId, responseHash: legacyBody.responseHash },
    }), f.project.id, plan.revision)
  }
  const proposal = { ...plan.proposal, steps }
  saveFixturePlan(proposal)
  store.archiveProject(f.project.id)
  expect(source.readOwnerPlanningSnapshot(f.link.planningTaskId, { allowUnknownPromptForHistory: true })?.sourceWarning).toBeTruthy()
  expect(plans.listProjectOwnerPlanHistory(f.project.id)[0]?.proposal).toEqual(proposal)
  saveFixturePlan({ ...proposal, summary: '篡改后的摘要' })
  expect(() => plans.listProjectOwnerPlanHistory(f.project.id)).toThrow('计划记录格式无效')
})
test('Given 无效JSON不是版本过时 When parser拒绝 Then failed而非stale，原文仍在', () => {
  const f = accepted(prepared()); const outcome = runService.recordOwnerPlanningRun(f.executionId, 'ai-sdk', { ...f.result, result: 'invalid-json' })!; expect(outcome.state).toBe('failed'); expect(runService.getOwnerPlanningRunReceipt(outcome.receiptId)?.responseText).toBe('invalid-json')
})
test('Given 失联stale后晚到可信响应 When 内部生成函数被直接调用 Then 不绕过终态Run限制', () => {
  const f = accepted(prepared()); store.updateAgentExecution(f.executionId, { status: 'stale' }); const outcome = runService.recordOwnerPlanningRun(f.executionId, 'ai-sdk', f.result)!
  expect(() => plans.appendGeneratedOwnerPlan(outcome.receiptId)).toThrow('运行中'); expect(plans.getProjectOwnerPlanDraft(f.project.id)).toBeNull()
})
test('Given Model期间已有新人工Plan When 返回 Then 双CAS保护新人工内容，原始Run仍保存', () => {
  const f = accepted(prepared()); plans.saveProjectOwnerPlanDraft(f.project.id, 1, 0, { expectedContextFingerprint: f.link.contextFingerprint, ...f.response.proposal, summary: '更新的人工作法', changeReason: '人工取舍变更' })
  expect(runService.recordOwnerPlanningRun(f.executionId, 'ai-sdk', f.result)?.state).toBe('stale'); expect(plans.getProjectOwnerPlanDraft(f.project.id)?.proposal.summary).toBe('更新的人工作法')
})
test('Given 载体绑定新revision When 旧Run晚到 Then 以冻结旧绑定存原文/已报告0USD但不覆盖Plan', () => {
  const f = accepted(prepared()); service.saveOwnerRuntimeBinding(f.project.id, 1, { ...f.binding, ownerName: '新的项目Owner名称', changeReason: '配置已变' })
  const outcome = runService.recordOwnerPlanningRun(f.executionId, 'ai-sdk', { ...f.result, total_cost_usd: 0 })!; expect(outcome.state).toBe('stale'); expect(runService.getOwnerPlanningRunReceipt(outcome.receiptId)).toMatchObject({ bindingRevision: 1, cost: { source: 'runtime_reported', usd: 0 } }); expect(plans.getProjectOwnerPlanDraft(f.project.id)).toBeNull()
})
test('Given 当前处理事务失败 When Run回调 Then receipt先提交保留，Plan/outcome回滚且不释放admission', () => {
  const f = accepted(prepared()); store.getProjectDb().exec("CREATE TRIGGER owner_outcome_failure BEFORE INSERT ON project_owner_planning_run_outcomes BEGIN SELECT RAISE(ABORT, 'fake outcome failure'); END")
  try { expect(() => runService.recordOwnerPlanningRun(f.executionId, 'ai-sdk', f.result)).toThrow('fake outcome failure'); expect(plans.getProjectOwnerPlanDraft(f.project.id)).toBeNull(); expect(runService.getOwnerPlanningRunOutcome(f.executionId)).toBeNull(); expect((store.getProjectDb().prepare('SELECT id FROM project_owner_planning_run_receipts WHERE execution_id = ?').all(f.executionId) as { id: string }[])).toHaveLength(1) } finally { store.getProjectDb().exec('DROP TRIGGER owner_outcome_failure') }
  expect(runService.recordOwnerPlanningRun(f.executionId, 'ai-sdk', f.result)?.state).toBe('proposed')
})
test('Given 已排队但session建立前失败 When 可信启动错误回调 Then 原用途仍可留unknown费用失败回执，不卡在queued', () => {
  const f = prepared(); const executionId = randomUUID(); store.createAgentExecution({ id: executionId, projectId: f.project.id, entityType: 'task', entityId: f.link.planningTaskId, agentId: f.employee.id, sessionId: '', status: 'queued', prompt: '' }); store.getProjectDb().prepare('UPDATE controlled_task_preparations SET execution_id = ? WHERE task_id = ?').run(executionId, f.link.planningTaskId)
  expect(runService.recordOwnerPlanningRun(executionId, 'unknown', undefined, false, 'session创建失败')?.state).toBe('failed'); expect(store.getAgentExecution(executionId)?.status).toBe('failed')
})
test('Given paused Owner准备 When 只读预检 Then 显示实际用途/全JSON资料/单请求未知成本，预检本身不授权启动', async () => {
  const f = prepared(); const { getControlledTaskStartPreview, startControlledTask } = await import('./controlled-project-task-service'); const preview = getControlledTaskStartPreview(f.link.planningTaskId)
  expect(preview.ownerPlanning).toMatchObject({ purpose: 'owner_planning', ownerName: f.binding.ownerName, bindingRevision: 1, goalRevision: 1, planRevision: 0, maxRequests: 1, maxOutputTokens: 8192, managementSupported: false, costs: 'unknown_no_hard_cap', context: { fingerprint: f.link.contextFingerprint } }); expect(preview.modelId).toBe(f.employee.modelId!)
  await expect(startControlledTask({ taskId: f.link.planningTaskId, previewHash: preview.previewHash, acknowledgeModelCosts: false })).rejects.toThrow('费用'); expect(store.listAgentExecutionsByEntity('task', f.link.planningTaskId)).toHaveLength(0)
})
test('Given 已持久停止意图但SDK晚到stop When 完成 Then 留原文USD但不能生成，不把abort接受当远端证明', () => {
  const f = accepted(prepared()); expect(runService.requestOwnerPlanningStop(f.executionId)).toBe(true)
  const outcome = runService.recordOwnerPlanningRun(f.executionId, 'ai-sdk', { ...f.result, total_cost_usd: 0.3 })!; expect(outcome.state).toBe('stopped'); expect(runService.getOwnerPlanningRunReceipt(outcome.receiptId)).toMatchObject({ stopped: true, cost: { source: 'runtime_reported', usd: 0.3 } }); expect(plans.getProjectOwnerPlanDraft(f.project.id)).toBeNull()
})
test('Given 已发送或完成的OwnerRun When 普通任务/项目删除 Then 不抹权威执行与收费证据，晚到仍可保存', () => {
  const f = accepted(prepared()); expect(() => store.deleteTask(f.link.planningTaskId)).toThrow('Owner'); expect(() => store.deleteProject(f.project.id)).toThrow('Owner'); expect(store.getAgentExecution(f.executionId)).not.toBeNull()
  const outcome = runService.recordOwnerPlanningRun(f.executionId, 'ai-sdk', { ...f.result, total_cost_usd: 0.4 })!; expect(outcome.state).toBe('proposed'); expect(() => store.deleteTask(f.link.planningTaskId)).toThrow('Owner'); expect(runService.getOwnerPlanningRunReceipt(outcome.receiptId)?.cost.usd).toBe(0.4)
})
test('Given 冻结关联/绑定损坏 When SDK费用终态回调 Then 严格拒绝生成前先隔离保留原始证据，不降级普通回写', () => {
  const f = accepted(prepared()); store.getProjectDb().prepare("UPDATE project_owner_runtime_revisions SET payload = '{}' WHERE project_id = ?").run(f.project.id)
  expect(() => runService.recordOwnerPlanningRun(f.executionId, 'ai-sdk', { ...f.result, total_cost_usd: 0.5 })).toThrow('记录无效'); const row = store.getProjectDb().prepare('SELECT payload FROM project_owner_planning_callback_evidence WHERE execution_id = ?').get(f.executionId) as { payload: string }; expect(JSON.parse(row.payload).runtimeResult.total_cost_usd).toBe(0.5); expect(plans.getProjectOwnerPlanDraft(f.project.id)).toBeNull()
})
test('Given 旧valid回执尚存在但新增stop意图 When 内部生成被误复用 Then 独立守卫拒绝旧回执生成', () => {
  const f = accepted(prepared()), outcome = runService.recordOwnerPlanningRun(f.executionId,'ai-sdk',f.result)!
  store.updateAgentExecution(f.executionId,{status:'running'});runService.requestOwnerPlanningStop(f.executionId)
  expect(() => plans.appendGeneratedOwnerPlan(outcome.receiptId)).toThrow('已经请求停止');expect(plans.getProjectOwnerPlanDraft(f.project.id)?.revision).toBe(1)
})

test('Given旧版完整对话回应因字段别名被持久拒绝 When新版本重验本地原文 Then追加恢复记录且不重发请求或改写原始失败', () => {
  const f = prepared(), manager = management.getOwnerManager(f.project.id)!
  const message = sendOwnerManagementMessage({ projectId: f.project.id, conversationId: manager.conversationId, requestId: randomUUID(), expectedGoalRevision: 1, content: '请说明当前计划如何继续' })
  const link = service.prepareOwnerPlanning(f.project.id, { ...request(f.project.id), conversationMessageId: message.id })
  const run = running({ ...f, link }), snapshot = source.readOwnerPlanningSnapshot(link.planningTaskId)!
  store.getProjectDb().prepare('INSERT INTO project_owner_planning_admissions (link_id, execution_id, session_id, request_hash, source_snapshot, admitted_at) VALUES (?, ?, ?, ?, ?, ?)').run(link.id, run.executionId, run.sessionId, 'c'.repeat(64), JSON.stringify(snapshot.context), Date.now())
  const admission = store.getProjectDb().prepare('SELECT * FROM project_owner_planning_admissions WHERE execution_id=?').get(run.executionId) as import('./project-owner-planning-provider').OwnerPlanningAdmission
  store.getProjectDb().prepare('UPDATE project_owner_planning_admissions SET integrity_hash=? WHERE execution_id=?').run(ownerPlanningAdmissionHash(admission), admission.execution_id)
  const legacy = JSON.stringify({ type: 'conversation_reply', binding: { projectId: f.project.id, goalVersion: snapshot.link.goalVersion, contextFingerprint: snapshot.context.fingerprint }, messageId: message.id, message: '我会按已确认的范围继续安排。', change: null })
  const result = { type: 'result' as const, subtype: 'success' as const, session_id: run.sessionId, result: JSON.stringify({ ...JSON.parse(legacy), unexpected: true }), finish_reason: 'stop', usage: { input_tokens: 3, output_tokens: 4 }, owner_planning_usage: { inputTokens: 3, outputTokens: 4, cacheReadTokens: null, cacheWriteTokens: null } }
  const failed = runService.recordOwnerPlanningRun(run.executionId, 'ai-sdk', result)!
  expect(failed).toMatchObject({ state: 'failed', detail: 'Owner规划响应包含未知字段' })

  // 重建旧版本已保存的原文形状；仅写入隔离测试库。
  const row = store.getProjectDb().prepare('SELECT id, payload FROM project_owner_planning_run_receipts WHERE execution_id=?').get(run.executionId) as { id: string; payload: string }
  const receipt = JSON.parse(row.payload) as import('./project-owner-planning-run-service').OwnerPlanningRunReceipt
  const runtimeResult = { ...receipt.runtimeResult!, result: legacy }
  const captureHash = hash({ runtimeSource: receipt.runtimeSource, runtimeResult, stopped: receipt.stopped, error: receipt.error })
  const { id: _oldId, ...body } = { ...receipt, runtimeResult, responseText: legacy, responseHash: hash(legacy), captureHash }
  const receiptId = hash(body), rewrittenReceipt = { id: receiptId, ...body }
  store.getProjectDb().prepare('UPDATE project_owner_planning_run_receipts SET id=?, capture_hash=?, payload=? WHERE id=?').run(receiptId, captureHash, JSON.stringify(rewrittenReceipt), row.id)
  const rewrittenOutcome = { ...failed, receiptId }
  store.getProjectDb().prepare('UPDATE project_owner_planning_run_outcomes SET receipt_id=?, payload=? WHERE execution_id=?').run(receiptId, JSON.stringify({ ...rewrittenOutcome, integrityHash: hash(rewrittenOutcome) }), run.executionId)

  const recovered = runService.recoverLegacyOwnerConversationReply(run.executionId)
  expect(recovered).toMatchObject({ state: 'replied', reply: '我会按已确认的范围继续安排。' })
  expect(runService.getOwnerPlanningRunOutcome(run.executionId)).toEqual(recovered)
  expect(runService.getOwnerPlanningRunReceipt(receiptId)?.cost).toEqual({ source: 'unknown', usd: null })
  expect(store.getProjectDb().prepare('SELECT json_extract(payload, "$.state") AS state FROM project_owner_planning_run_outcomes WHERE execution_id=?').get(run.executionId)).toEqual({ state: 'failed' })
  expect(store.getProjectDb().prepare('SELECT COUNT(*) AS count FROM project_owner_planning_run_recoveries WHERE execution_id=?').get(run.executionId)).toEqual({ count: 1 })
  expect(store.listAgentExecutionsByEntity('task', link.planningTaskId)).toHaveLength(1)
})

test.each([false, true])('Given 历史对话澄清因对象选项被拒 When 重启核对来源（已变化=%s） Then 只从仍有效的原回执恢复问题', async changed => {
  const { reconcileOwnerManagement } = await import('./project-owner-management-loop')
  const { getOwnerManagementConversation } = await import('./project-owner-management-questions')
  const f = prepared(), manager = management.getOwnerManager(f.project.id)!
  const message = sendOwnerManagementMessage({ projectId: f.project.id, conversationId: manager.conversationId,
    requestId: randomUUID(), expectedGoalRevision: 1, content: '请说明成果还缺什么。' })
  const link = service.prepareOwnerPlanning(f.project.id, { ...request(f.project.id), conversationMessageId: message.id })
  const run = accepted({ ...f, link })
  const response = {
    schemaVersion: 1, kind: 'needs_clarification',
    binding: { projectId: f.project.id, goalVersion: link.goalVersion, contextFingerprint: link.contextFingerprint },
    reason: '缺少作为分析依据的原始资料',
    questions: [{ key: 'source', reasonType: 'missing_information', question: '请补充原始资料', why: '验收需要核对原文',
      options: [{ label: '粘贴资料正文', recommended: true }, { label: '提供资料链接' }], recommended: '粘贴资料正文' }],
  }
  const result = { ...run.result, result: JSON.stringify(response), owner_planning_usage: { ...run.result.owner_planning_usage, inputTokens: 30 } }
  const outcome = runService.recordOwnerPlanningRun(run.executionId, 'ai-sdk', result)!
  expect(outcome.state).toBe('needs_clarification')

  // 模拟旧版写回的失败结论，可信回执保持原样。
  const failed = { executionId: run.executionId, receiptId: outcome.receiptId, state: 'failed',
    detail: 'Owner规划澄清选项必须是字符串', protocolRejected: true }
  const payload = JSON.stringify({ ...failed, integrityHash: hash(failed) })
  store.getProjectDb().prepare('UPDATE project_owner_planning_run_outcomes SET payload=? WHERE execution_id=?').run(payload, run.executionId)
  store.updateAgentExecution(run.executionId, { status: 'failed' })
  if (changed) saveProjectOwnerGoalDraft(f.project.id, 1, { objective: '替换为不同目标' })

  for (let i = 0; i < 3; i++) reconcileOwnerManagement(f.project.id)
  const questions = getOwnerManagementConversation(f.project.id).questions
  if (changed) expect(questions).toHaveLength(0)
  else expect(questions).toMatchObject([{ state: 'open', questions: [{ options: ['粘贴资料正文', '提供资料链接'] }] }])
  expect(runService.getOwnerPlanningRunOutcome(run.executionId)?.state).toBe(changed ? 'failed' : 'needs_clarification')
  expect(runService.getOwnerPlanningRunReceipt(outcome.receiptId)).toMatchObject({ responseText: result.result, cost: { source: 'unknown', usd: null } })
  expect(store.getProjectDb().prepare('SELECT payload FROM project_owner_planning_run_outcomes WHERE execution_id=?').get(run.executionId)).toEqual({ payload })
  expect(store.listAgentExecutionsByProject(f.project.id)).toHaveLength(1)
})

test('历史摘要只读降级，不暴露正文，不恢复旧权限，篡改与串项目均被拒', () => {
  const f = accepted(prepared())
  const outcome = runService.recordOwnerPlanningRun(f.executionId, 'ai-sdk', f.result)!
  const history = () => runService.readOwnerRunHistory(f.project.id)
  expect(history()).toMatchObject({ examined: 1, invalid: 0, entries: [{ verified: true, recorded: 'proposed' }] })
  expect(history().entries[0]?.route).toMatchObject({ purpose: 'owner_planning', group: 1 })
  const trialKey = history().entries[0]?.trialKey
  expect(trialKey).toMatch(/^[a-f0-9]{64}$/)
  expect(trialKey).not.toBe(outcome.receiptId)
  expect(history().entries[0]?.trialKey).toBe(trialKey)
  expect(JSON.stringify(history())).not.toContain(f.channel.id)
  expect(runService.readOwnerRunHistory('other').entries).toHaveLength(0)
  const db = store.getProjectDb()
  db.prepare('UPDATE project_owner_planning_run_outcomes SET payload=CAST(payload AS BLOB) WHERE execution_id=?').run(f.executionId)
  expect(runService.getOwnerPlanningRunOutcome(f.executionId)).toEqual(outcome)
  expect(history().entries[0]?.verified).toBe(true)
  const update = () => db.prepare('UPDATE project_owner_planning_run_outcomes SET payload=? WHERE execution_id=?')
  const legacy = { ...outcome, retiredField: '历史敏感原文' }
  const integrityHash = createHash('sha256').update(JSON.stringify(legacy)).digest('hex')
  update().run(JSON.stringify({ ...legacy, integrityHash }), f.executionId)
  expect(history()).toMatchObject({ unverified: 1, invalid: 0, entries: [{ recorded: 'proposed', verified: false }] })
  expect(history().entries[0]?.route).toBeUndefined()
  expect(JSON.stringify(history())).not.toContain('历史敏感原文')
  expect(() => runService.getOwnerPlanningRunOutcome(f.executionId)).toThrow('处理结论无效')
  update().run(JSON.stringify({ ...legacy, state: 'failed', integrityHash }), f.executionId)
  expect(history()).toMatchObject({ invalid: 1, entries: [] })
})
