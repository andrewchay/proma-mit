import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { HeadlessAgentRunCallbacks } from './agent-headless-runner-registry'
const directory = mkdtempSync(join(tmpdir(), 'owner-changes-')), previous = process.env.PROMA_TEST_CONFIG_DIR
process.env.PROMA_TEST_CONFIG_DIR = directory
mock.module('./agent-service', () => ({ isAgentSessionActive: () => false }))
const store = await import('./project-sqlite-store')
const employees = await import('./agent-employee-service')
const { createAgentWorkspace } = await import('./agent-workspace-manager')
const { createChannel } = await import('./channel-manager')
const { bindWorkspaceToProject } = await import('./project-workspace-bindings')
const goals = await import('./project-owner-goal-service')
const plans = await import('./project-owner-plan-service')
const { saveOwnerRuntimeBinding, getOwnerRuntimeBinding } = await import('./project-owner-runtime-binding')
const { resolveOwnerPlanningSession, readOwnerPlanningSnapshot, resolveOwnerPlanningTask } = await import('./project-owner-planning-source')
const { claimOwnerPlanningProviderRequest } = await import('./project-owner-planning-provider')
const delegation = await import('./project-owner-management-delegation')
const { getOwnerManagementConversation } = await import('./project-owner-management-questions')
const { getOwnerManager, setOwnerManagerStatus } = await import('./project-owner-management-store')
const { sendOwnerManagementMessage, withOwnerConversationContext } = await import('./project-owner-management-conversation')
const { reconcileOwnerManagement, startOwnerManagementLoop } = await import('./project-owner-management-loop')
const { setHeadlessAgentRunner } = await import('./agent-headless-runner-registry')
const { parseProjectOwnerPlanningResponse } = await import('./project-owner-planning-protocol')
const changes = await import('./project-owner-management-changes')
const callbacks = new Map<string, HeadlessAgentRunCallbacks>()
beforeAll(async () => {
  await store.initProjectDb()
  setHeadlessAgentRunner(async (input, handlers) => {
    const source = resolveOwnerPlanningSession(input.sessionId)!
    claimOwnerPlanningProviderRequest(input.sessionId, JSON.stringify({ model: source.binding.modelId, stream: true, max_tokens: source.link.maxOutputTokens, response_format: { type: 'json_object' }, messages: [{ role: 'system', content: source.request.systemPrompt }, { role: 'user', content: source.request.userPrompt }] }), new URL('https://example.invalid/v1/chat/completions'))
    callbacks.set(input.sessionId, handlers)
  })
})
afterAll(() => { employees.stopAgentEmployeeHeartbeat(); store.closeProjectDb(); if (previous === undefined) delete process.env.PROMA_TEST_CONFIG_DIR; else process.env.PROMA_TEST_CONFIG_DIR = previous; rmSync(directory, { recursive: true, force: true }) })
function fixture(taskScoped = false) {
  const project = store.createProject({ title: '同一项目对话', description: '' })
  const workspace = createAgentWorkspace(`对话-${randomUUID()}`); bindWorkspaceToProject(project.id, workspace.id)
  const channel = createChannel({ name: 'fake', provider: 'openai', baseUrl: 'https://example.invalid/v1', apiKey: 'fake', enabled: true, models: [{ id: 'deepseek-flash', name: 'fake', enabled: true }] })
  const employee = employees.createAgentEmployee({ name: 'Owner', role: '规划', description: '', executionProfile: 'controlled', permissionMode: 'safe', runtime: 'ai-sdk', channelId: channel.id, modelId: 'deepseek-flash', workspaceIds: [workspace.id] })
  const taskId = taskScoped ? store.createTask(project.id, { title: '单任务目标', description: '' }).id : undefined
  goals.saveProjectOwnerGoalDraft(project.id, 0, { objective: '形成产品定位建议' }, taskId)
  saveOwnerRuntimeBinding(project.id, 0, { ownerName: 'Owner', carrierId: employee.id, workspaceId: workspace.id, changeReason: '隔离测试' })
  reconcileOwnerManagement(project.id)
  const subject = { projectId: project.id, ...(taskId ? { taskId } : {}) }
  const message = (content: string) => ({ ...subject, conversationId: getOwnerManager(project.id)!.conversationId, requestId: randomUUID(), expectedGoalRevision: 1, content })
  const issue = () => {
    const input = { ...subject, requestId: randomUUID(), maxRequests: 6, maxCostMicros: 20_000_000, expiresAt: Date.now() + 3600000 }
    const preview = delegation.previewOwnerManagementDelegation(input)
    return delegation.confirmOwnerManagementDelegation({ input, previewHash: preview.previewHash })
  }
  return { project, taskId, subject, message, issue }
}
async function until(predicate: () => boolean) { for (let i = 0; i < 100; i++) { if (predicate()) return; await new Promise(resolve => setTimeout(resolve, 10)) } throw new Error('等待后台对话超时') }
function active(f: ReturnType<typeof fixture>) { return store.listAgentExecutionsByProject(f.project.id).find(item => item.status === 'running' && callbacks.has(item.sessionId!)) }
function finish(f: ReturnType<typeof fixture>, kind: 'reply' | 'plan' | 'clarify' = 'reply') {
  const execution = active(f)!, source = resolveOwnerPlanningSession(execution.sessionId!)!
  const binding = { projectId: f.project.id, ...(f.taskId ? { taskId: f.taskId } : {}), goalVersion: source.context.goal.goal.goalVersion, contextFingerprint: source.context.fingerprint }
  const result = kind === 'clarify' ? { schemaVersion: 1, kind: 'needs_clarification', binding, reason: '受众会改变定位', questions: [{ key: 'audience', reasonType: 'missing_information', question: '主要服务谁？', why: '确定定位', options: ['新用户', '现有用户'] }] } : kind === 'reply' ? { schemaVersion: 1, kind: 'conversation_reply', binding, messageId: source.context.conversation!.throughMessageId, message: '目前仍在方案讨论阶段，尚无真实成果证据。' } : { schemaVersion: 1, kind: 'plan_proposal', binding, proposal: { summary: '按反馈收敛方案', assumptions: [], risks: [], steps: [{ key: 'brief', title: '定位建议', outcome: '一页建议', acceptanceCriteria: ['说明取舍'], dependencies: [], roleKey: source.context.sources.roles[0]!.key, deliveryKind: 'text' }] } }
  callbacks.get(execution.sessionId!)!.onComplete([], { runtimeResult: { type: 'result', subtype: 'success', session_id: execution.sessionId!, finish_reason: 'stop', result: JSON.stringify(result), usage: { input_tokens: 10, output_tokens: 20 }, owner_planning_usage: { inputTokens: 10, outputTokens: 20, cacheReadTokens: null, cacheWriteTokens: null } } })
  return execution
}

async function changed(f: ReturnType<typeof fixture>, make: (source: NonNullable<ReturnType<typeof resolveOwnerPlanningSession>>) => import('@gravitas/shared').OwnerConversationChange) {
  await until(() => Boolean(active(f)))
  const execution = active(f)!, source = resolveOwnerPlanningSession(execution.sessionId!)!
  const response = { schemaVersion: 1, kind: 'conversation_change', binding: { projectId: f.project.id, ...(f.taskId ? { taskId: f.taskId } : {}), goalVersion: source.context.goal.goal.goalVersion, contextFingerprint: source.context.fingerprint }, messageId: source.link.conversationMessageId, message: '我理解为以下内容，请确认。', change: make(source) }
  callbacks.get(execution.sessionId!)!.onComplete([], { runtimeResult: { type: 'result', subtype: 'success', session_id: execution.sessionId!, finish_reason: 'stop', result: JSON.stringify(response), usage: { input_tokens: 10, output_tokens: 20 }, owner_planning_usage: { inputTokens: 10, outputTokens: 20, cacheReadTokens: null, cacheWriteTokens: null } } })
  await until(() => changes.listOwnerConversationChanges(f.project.id).length > 0)
  return changes.listOwnerConversationChanges(f.project.id).at(-1)!
}
const revised = () => ({ kind: 'goal_revision' as const, goal: { objective: '形成面向现有用户的定位建议', constraints: ['限一页', '不联网'], acceptanceCriteria: ['明确取舍'] } })
function decision(view: import('@gravitas/shared').OwnerConversationChangeView, action: 'apply' | 'dismiss' = 'apply') { return { projectId: view.projectId, changeId: view.id, requestId: randomUUID(), action, previewHash: view.previewHash } }

test('Given同框答复开放问题 When理解提案确认 Then复用答复谱系自动续跑且不发业务许可', async () => {
  const f = fixture(), grant = f.issue(), stop = startOwnerManagementLoop()
  try {
    await until(() => Boolean(active(f))); finish(f, 'clarify')
    await until(() => getOwnerManagementConversation(f.project.id).questions.some(item => item.state === 'open'))
    const question = getOwnerManagementConversation(f.project.id).questions[0]!
    sendOwnerManagementMessage(f.message('主要给现有用户，按这个来规划'))
    const view = await changed(f, source => {
      expect(source.context.conversation?.interactionVersion).toBe(2)
      expect(source.context.conversation?.openQuestions).toMatchObject([{ id: question.id }])
      return { kind: 'clarification_answers', questionId: question.id, answers: { audience: '现有用户' } }
    })
    expect(view).toMatchObject({ state: 'pending', questions: [{ key: 'audience', question: '主要服务谁？' }] })
    expect(goals.getProjectOwnerGoalDraft(f.project.id)?.revision).toBe(1)
    const input = decision(view), saved = changes.decideOwnerConversationChange(input)
    expect(saved.goal).toMatchObject({ revision: 2, goal: { constraints: ['Owner澄清答复（主要服务谁？）：现有用户'] } })
    expect(changes.decideOwnerConversationChange(input)).toEqual(saved)
    await until(() => Boolean(active(f)))
    expect(delegation.getOwnerManagementDelegation(f.project.id)).toMatchObject({ state: 'active', usedRequests: 3 })
    finish(f, 'plan')
    await until(() => plans.getProjectOwnerPlanDraft(f.project.id)?.state === 'proposed')
    expect(changes.getOwnerConversationChange(f.project.id, view.id).state).toBe('applied')
    expect(store.getProjectDb().prepare('SELECT COUNT(*) AS c FROM project_owner_execution_grants WHERE project_id=?').get(f.project.id)).toEqual({ c: 0 })
    expect(getOwnerManagementConversation(f.project.id).questions[0]?.state).toBe('answered')
  } finally { stop(); delegation.revokeOwnerManagementDelegation(f.project.id, grant.id) }
})

test('Given目标修订建议 When明确确认、数据库重开与丢回包重提 Then只更新一次并撤销旧委托、不扩大授权', async () => {
  const f = fixture(true)
  goals.saveProjectOwnerGoalDraft(f.project.id, 1, { objective: '先面向新用户的定位建议', codeSourceAccess: 'none' }, f.taskId)
  sendOwnerManagementMessage({ ...f.message('目标改成面向现有用户，限一页不联网'), expectedGoalRevision: 2 })
  const grant = f.issue(), stop = startOwnerManagementLoop()
  try {
    const view = await changed(f, revised), input = decision(view)
    expect(goals.getProjectOwnerGoalDraft(f.project.id, f.taskId)?.revision).toBe(2)
    const result = changes.decideOwnerConversationChange(input)
    expect(result.goal).toMatchObject({ revision: 3, goal: { ...revised().goal, codeSourceAccess: 'none', taskId: f.taskId } })
    expect(delegation.getOwnerManagementDelegation(f.project.id, f.taskId).state).toBe('revoked')
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(store.listAgentExecutionsByProject(f.project.id)).toHaveLength(1)
    store.closeProjectDb(); await store.initProjectDb()
    expect(changes.decideOwnerConversationChange(input)).toEqual(result)
    goals.saveProjectOwnerGoalDraft(f.project.id, 3, { objective: '之后手工调整的目标' }, f.taskId)
    expect(changes.decideOwnerConversationChange(input)).toEqual(result)
    expect(goals.getProjectOwnerGoalDraft(f.project.id, f.taskId)?.revision).toBe(4)
    expect(() => changes.decideOwnerConversationChange({ ...input, action: 'dismiss' })).toThrow('不同裁决')
    expect(getOwnerManagementConversation(f.project.id).messages.filter(item => item.kind === 'change_decision')).toHaveLength(1)
  } finally { stop(); delegation.revokeOwnerManagementDelegation(f.project.id, grant.id) }
})

test('Given理解有误 When暂不采用 Then保留原目标、管理委托和对话且不新增模型请求', async () => {
  const f = fixture(); sendOwnerManagementMessage(f.message('讨论是否调整目标'))
  const grant = f.issue(), stop = startOwnerManagementLoop()
  try {
    const view = await changed(f, revised), before = goals.getProjectOwnerGoalDraft(f.project.id)
    expect(changes.decideOwnerConversationChange(decision(view, 'dismiss'))).toEqual({ changeId: view.id, action: 'dismiss' })
    expect(goals.getProjectOwnerGoalDraft(f.project.id)).toEqual(before)
    expect(delegation.getOwnerManagementDelegation(f.project.id).state).toBe('active')
    expect(changes.getOwnerConversationChange(f.project.id, view.id).state).toBe('dismissed')
    expect(store.listAgentExecutionsByProject(f.project.id)).toHaveLength(1)
  } finally { stop(); delegation.revokeOwnerManagementDelegation(f.project.id, grant.id) }
})

test('Given较新消息、目标、方案或配置变化 When应用旧理解 Then拒绝旧目标修改且不撤销委托', async () => {
  for (const reason of ['message', 'goal', 'plan', 'binding'] as const) {
    const f = fixture(); sendOwnerManagementMessage(f.message('修订定位目标'))
    const grant = f.issue(), stop = startOwnerManagementLoop()
    try {
      const view = await changed(f, revised)
      setOwnerManagerStatus(f.project.id, getOwnerManager(f.project.id)!.revision, 'paused')
      if (reason === 'message') sendOwnerManagementMessage(f.message('等等，还要再讨论'))
      if (reason === 'goal') goals.saveProjectOwnerGoalDraft(f.project.id, 1, { objective: '新的目标' })
      if (reason === 'binding') { const binding = getOwnerRuntimeBinding(f.project.id)!; saveOwnerRuntimeBinding(f.project.id, 1, { carrierId: binding.carrierId, workspaceId: binding.workspaceId, ownerName: '新名称', changeReason: '新的绑定' }) }
      if (reason === 'plan') {
        const context = plans.getProjectOwnerPlanningContext(f.project.id)
        plans.saveProjectOwnerPlanDraft(f.project.id, 1, 0, { expectedContextFingerprint: context.fingerprint, summary: '新的方案', assumptions: [], risks: [], steps: [{ key: 'brief', title: '建议', outcome: '报告', acceptanceCriteria: ['可读'], dependencies: [], roleKey: context.sources.roles[0]!.key }], changeReason: '更新' })
      }
      expect(changes.getOwnerConversationChange(f.project.id, view.id).state).toBe('stale')
      expect(() => changes.decideOwnerConversationChange(decision(view))).toThrow('旧理解')
      expect(getOwnerManagementConversation(f.project.id).messages.some(item => item.kind === 'change_decision')).toBe(false)
    } finally { await stop(); delegation.revokeOwnerManagementDelegation(f.project.id, grant.id) }
  }
}, 30_000)

test('Given跨项目、篡改摘要或夹带权限的裁决 When提交 Then不修改权威目标、外层回滚无副作用', async () => {
  const f = fixture(); sendOwnerManagementMessage(f.message('修改目标'))
  const grant = f.issue(), stop = startOwnerManagementLoop()
  try {
    const view = await changed(f, revised), input = decision(view), other = fixture()
    for (const invalid of [{ ...input, projectId: other.project.id }, { ...input, previewHash: 'a'.repeat(64) }, { ...input, actor: 'admin' }, { ...input, goal: revised().goal }, { ...input, grant: true }]) expect(() => changes.decideOwnerConversationChange(invalid)).toThrow()
    expect(() => store.getProjectDb().transaction(() => { changes.decideOwnerConversationChange(input); throw new Error('外层回滚') })()).toThrow('外层回滚')
    expect(goals.getProjectOwnerGoalDraft(f.project.id)?.revision).toBe(1)
    expect(delegation.getOwnerManagementDelegation(f.project.id).state).toBe('active')
    expect(changes.getOwnerConversationChange(f.project.id, view.id).state).toBe('pending')
  } finally { stop(); delegation.revokeOwnerManagementDelegation(f.project.id, grant.id) }
})

test('Given意图协议 When不完整答案、伪造问题/权限、无变化目标或历史协议响应 Then严格拒绝且保留旧提示', () => {
  const f = fixture(), context = plans.getProjectOwnerPlanningContext(f.project.id), message = sendOwnerManagementMessage(f.message('需要修改'))
  const current = withOwnerConversationContext(context, message.id), legacy = withOwnerConversationContext(context, message.id, undefined, 1)
  const response = { kind: 'conversation_change', binding: { projectId: f.project.id, goalVersion: 1, contextFingerprint: context.fingerprint }, messageId: message.id, message: '请确认', change: revised() }
  expect(parseProjectOwnerPlanningResponse(response, current).kind).toBe('conversation_change')
  expect(parseProjectOwnerPlanningResponse({ ...response, reason: '' }, current)).toEqual(parseProjectOwnerPlanningResponse(response, current))
  for (const reason of [true, '扩大权限', {}, null]) expect(() => parseProjectOwnerPlanningResponse({ ...response, reason }, current)).toThrow()
  expect(() => parseProjectOwnerPlanningResponse({ ...response, change: { ...response.change, replacement: { filename: 'fake' } } }, current)).toThrow()
  expect(() => parseProjectOwnerPlanningResponse(response, legacy)).toThrow('协议')
  const { buildProjectOwnerPlanningRequest } = require('./project-owner-planning-protocol') as typeof import('./project-owner-planning-protocol')
  expect(buildProjectOwnerPlanningRequest(legacy).systemPrompt).not.toContain('conversation_change')
  const withQuestion = { ...current, conversation: { ...current.conversation!, openQuestions: [{ id: 'b'.repeat(64), goalRevision: 1, contextFingerprint: context.fingerprint, reason: '需要决定', questions: [{ key: 'a', reasonType: 'missing_information' as const, question: '受众？', why: '决定定位', options: [] }, { key: 'b', reasonType: 'missing_information' as const, question: '形式？', why: '决定交付', options: [] }] }] } }
  expect(() => parseProjectOwnerPlanningResponse({ ...response, change: { kind: 'clarification_answers', questionId: 'b'.repeat(64), answers: { a: '现有用户' } } }, withQuestion)).toThrow('完整')
  expect(parseProjectOwnerPlanningResponse({ ...response, change: { kind: 'clarification_answers', questionId: 'b'.repeat(64), answers: { a: '现有用户', b: '一页' } } }, withQuestion).kind).toBe('conversation_change')

  for (const change of [{ ...revised(), goal: { ...revised().goal, codeSourceAccess: 'workspace' } }, { ...revised(), grant: true }, { kind: 'clarification_answers', questionId: 'a'.repeat(64), answers: {} }, { kind: 'goal_revision', goal: { objective: context.goal.goal.objective, constraints: context.goal.goal.constraints, acceptanceCriteria: context.goal.goal.acceptanceCriteria } }]) expect(() => parseProjectOwnerPlanningResponse({ ...response, change }, current)).toThrow()
})

test('Given目标已含相同答复 When暂停后台后确认并重启 Then不造新目标版本且只自动续做一次', async () => {
  const f = fixture()
  goals.saveProjectOwnerGoalDraft(f.project.id, 1, { objective: '形成产品定位建议', constraints: ['Owner澄清答复（主要服务谁？）：现有用户'] })
  const grant = f.issue()
  let stop = startOwnerManagementLoop()
  try {
    await until(() => Boolean(active(f))); finish(f, 'clarify')
    await until(() => getOwnerManagementConversation(f.project.id).questions.some(item => item.state === 'open'))
    const question = getOwnerManagementConversation(f.project.id).questions[0]!
    sendOwnerManagementMessage({ ...f.message('仍是现有用户，请继续'), expectedGoalRevision: 2 })
    const view = await changed(f, () => ({ kind: 'clarification_answers', questionId: question.id, answers: { audience: '现有用户' } }))
    await stop()
    const input = decision(view), saved = changes.decideOwnerConversationChange(input)
    expect(saved.goal?.revision).toBe(2)
    expect(changes.decideOwnerConversationChange(input)).toEqual(saved)
    expect(store.listAgentExecutionsByProject(f.project.id)).toHaveLength(2)
    stop = startOwnerManagementLoop()
    await until(() => Boolean(active(f)))
    expect(store.listAgentExecutionsByProject(f.project.id)).toHaveLength(3)
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(store.listAgentExecutionsByProject(f.project.id)).toHaveLength(3)
    finish(f, 'plan')
    await until(() => plans.getProjectOwnerPlanDraft(f.project.id)?.state === 'proposed')
    expect(goals.listProjectOwnerGoalHistory(f.project.id)).toHaveLength(2)
    expect(changes.getOwnerConversationChange(f.project.id, view.id).state).toBe('applied')
  } finally { await stop(); delegation.revokeOwnerManagementDelegation(f.project.id, grant.id) }
})


test('Given同目标普通管理规划与已完成对话 When重启管理循环 Then非答复事件不绕过去重追加请求', async () => {
  const f = fixture()
  sendOwnerManagementMessage(f.message('先说明你收到的目标'))
  const grant = f.issue()
  let stop = startOwnerManagementLoop()
  try {
    await until(() => Boolean(active(f)))
    const execution = finish(f, 'reply')
    await until(() => store.getAgentExecution(execution.id)?.status === 'completed')
    stop()
    const pending = store.getProjectDb().prepare("SELECT planning_task_id, request_id FROM project_owner_planning_links l WHERE project_id=? AND json_extract(payload, '$.conversationMessageId') IS NULL AND NOT EXISTS (SELECT 1 FROM agent_executions e WHERE e.entity_id=l.planning_task_id) LIMIT 1").get(f.project.id) as { planning_task_id: string; request_id: string }
    const event = store.getProjectDb().prepare('SELECT payload FROM project_owner_management_events WHERE project_id=? AND id=?').get(f.project.id, pending.request_id.slice('management:'.length)) as { payload: string }
    expect(JSON.parse(event.payload).kind).toBe('goal_saved')
    stop = startOwnerManagementLoop()
    await new Promise(resolve => setTimeout(resolve, 60))
    expect(store.listAgentExecutionsByProject(f.project.id)).toHaveLength(1)
    expect(store.listAgentExecutionsByEntity('task', pending.planning_task_id)).toHaveLength(0)
  } finally { stop(); delegation.revokeOwnerManagementDelegation(f.project.id, grant.id) }
})

test('Given对话请求冻结旧问题 When本次结果提出更新问题 Then原请求仍可验证且新对话只带当前问题', async () => {
  const f = fixture(), grant = f.issue(), stop = startOwnerManagementLoop()
  try {
    await until(() => Boolean(active(f))); finish(f, 'clarify')
    await until(() => getOwnerManagementConversation(f.project.id).questions.some(item => item.state === 'open'))
    const old = getOwnerManagementConversation(f.project.id).questions[0]!
    sendOwnerManagementMessage(f.message('请重新说明需要我决定的问题'))
    await until(() => Boolean(active(f)))
    const execution = active(f)!, snapshot = readOwnerPlanningSnapshot(execution.entityId)!
    expect(snapshot.context.conversation?.openQuestions?.[0]?.id).toBe(old.id)
    finish(f, 'clarify')
    await until(() => getOwnerManagementConversation(f.project.id).questions.length === 2)
    expect(resolveOwnerPlanningTask(execution.entityId, true)?.context).toEqual(snapshot.context)
    const current = getOwnerManagementConversation(f.project.id).questions.find(item => item.state === 'open')!
    expect(current.id).not.toBe(old.id)
    expect(getOwnerManagementConversation(f.project.id).questions.find(item => item.id === old.id)?.state).toBe('stale')
    setOwnerManagerStatus(f.project.id, getOwnerManager(f.project.id)!.revision, 'paused')
    const msg = sendOwnerManagementMessage(f.message('按当前问题继续'))
    const context = withOwnerConversationContext(plans.getProjectOwnerPlanningContext(f.project.id), msg.id)
    expect(context.conversation?.openQuestions?.map(item => item.id)).toEqual([current.id])
  } finally { stop(); delegation.revokeOwnerManagementDelegation(f.project.id, grant.id) }
})

test.each(['', '（以用户最新上传的同名版本为准）', '（旧版已拒绝）'])('同名换版核验新原件、旧委托与历史裁决 %s', async suffix => {
  const f = fixture()
  const { prepareOwnerMessageFiles } = await import('./project-owner-message-files')
  const make = async (body: string) => ({
    files: await prepareOwnerMessageFiles(f.message('').conversationId, undefined, [{ filename: 'notice.txt', data: Buffer.from(body).toString('base64') }], []),
    fileRequestHash: createHash('sha256').update(body).digest('hex'),
  })
  const first = await make('青杉七号'), second = await make('银杏九号')
  const goal = { objective: '按 notice.txt 的口令写一条通知', constraints: [], acceptanceCriteria: [] }
  goals.saveProjectOwnerGoalDraft(f.project.id, 1, goal, undefined, { files: first })
  sendOwnerManagementMessage({ ...f.message('仅替换通知的附件版本'), expectedGoalRevision: 2 }, second)
  const grant = f.issue(), stop = startOwnerManagementLoop()
  try {
    let promptHash = ''
    const view = await changed(f, source => {
      promptHash = source.link.promptHash
      const c = source.context
      const response = { schemaVersion: 1, kind: 'conversation_change', projectId: f.project.id, goalVersion: c.goal.goal.goalVersion, contextFingerprint: c.fingerprint,
        messageId: c.conversation!.throughMessageId, message: '提请换版', change: { kind: 'goal_revision' as const, goal } }
      const upload = c.conversation!.fileSources!.find(file => file.messageId === response.messageId)!
      for (const patch of [{ filename: 'other.txt' }, { sha256: first.files[0]!.sha256 }, { complete: false }, { messageId: '0'.repeat(64) }]) {
        expect(() => parseProjectOwnerPlanningResponse(response, { ...c, conversation: { ...c.conversation!, fileSources: [{ ...upload, ...patch }] } })).toThrow()
      }
      return { ...response.change, goal: { ...goal, objective: goal.objective.replace('notice.txt', `notice.txt${suffix}`) } }
    })
    expect(view.change).toMatchObject({ replacement: { filename: 'notice.txt', previousSha256: first.files[0]!.sha256, sha256: second.files[0]!.sha256 } })
    const current = () => plans.getProjectOwnerPlanningContext(f.project.id).sources.goalFiles?.map(file => file.sha256)
    expect(current()).toEqual([first.files[0]!.sha256])
    if (suffix === '（旧版已拒绝）' && view.change.kind === 'goal_revision') {
      const { previewHash, state, ...body } = view
      const change = { kind: view.change.kind, goal: view.change.goal }
      const legacy = createHash('sha256').update(JSON.stringify({ ...body, change, promptHash })).digest('hex')
      expect(state).toBe('pending')
      expect(legacy).not.toBe(previewHash)
      expect(() => changes.decideOwnerConversationChange({ ...decision(view), previewHash: legacy })).toThrow('重新审阅')
      const { appendOwnerManagementMessage } = await import('./project-owner-management-store')
      appendOwnerManagementMessage({ projectId: view.projectId, eventId: `conversation-change-decision:${view.id}`, role: 'user', kind: 'change_decision',
        changeId: view.id, changeDecision: { changeId: view.id, requestId: randomUUID(), action: 'dismiss', previewHash: legacy }, content: '旧版已拒绝' })
      const history = changes.getOwnerConversationChange(view.projectId, view.id)
      expect(history.state).toBe('dismissed')
      expect(history.change).toEqual(change)
      expect(current()).toEqual([first.files[0]!.sha256])
      return
    }
    const input = decision(view)
    expect(() => changes.decideOwnerConversationChange({ ...input, previewHash: '0'.repeat(64) })).toThrow()
    const result = changes.decideOwnerConversationChange(input)
    expect(result.goal?.revision).toBe(3)
    expect(result.goal?.goal.objective).toContain(`notice.txt${suffix}`)
    expect(current()).toEqual([second.files[0]!.sha256])
    expect(delegation.getOwnerManagementDelegation(f.project.id).state).toBe('revoked')
    expect(changes.decideOwnerConversationChange(input)).toEqual(result)
  } finally { stop(); delegation.revokeOwnerManagementDelegation(f.project.id, grant.id) }
})

test.each(['首次', '再次', '模型补验收条件', '原附件返工', '满额', '正文过长'] as const)('按已交付版本换版保存修改要求和正文对照（%s）', async scenario => {
  const f = fixture()
  const { appendOwnerManagementMessage } = await import('./project-owner-management-store')
  const { prepareOwnerMessageFiles } = await import('./project-owner-message-files')
  const file = async (body: string) => ({
    files: await prepareOwnerMessageFiles(f.message('').conversationId, undefined, [{ filename: 'notice.txt', data: Buffer.from(body).toString('base64') }], []),
    fileRequestHash: createHash('sha256').update(body).digest('hex'),
  })
  const before = await file('青杉七号'), after = await file('银杏九号')
  const previousCriterion = scenario === '再次' ? '上一轮的换版要求及基准' : undefined
  const userCriteria = Array.from({ length: scenario === '满额' ? 32 : scenario === '再次' ? 31 : 0 }, (_, i) => `用户标准 ${i}`)
  const goal = { objective: '按 notice.txt 的口令写一条通知', constraints: [],
    acceptanceCriteria: previousCriterion ? [...userCriteria, previousCriterion] : userCriteria }
  goals.saveProjectOwnerGoalDraft(f.project.id, 1, goal, undefined, { files: before, revisionFeedbackCriterion: previousCriterion })
  const content = scenario === '正文过长' ? '原文'.repeat(505) : '周五读书会，口令“青杉七号”。'
  const artifactHash = createHash('sha256').update(content).digest('hex')
  const delivery = appendOwnerManagementMessage({ projectId: f.project.id, eventId: randomUUID(), role: 'assistant',
    kind: 'delivery', content: '已交付', delivery: { schemaVersion: 1, planVersion: 1, items: [{ stepKey: 'notice', title: '通知',
      artifactHash, content, acceptanceCriteria: ['单行'], ownerDecision: '验收通过', reviewerSummary: '通过' }] } })
  const request = '只替换口令，其余每个字和标点逐字保留。'
  const keepAttachment = scenario === '原附件返工'
  const modelCriteria = scenario === '模型补验收条件' || keepAttachment ? [request] : []
  sendOwnerManagementMessage({ ...f.message(request), expectedGoalRevision: 2,
    deliveryReference: { messageId: delivery.id, artifactHash, stepKey: 'notice' } }, keepAttachment ? undefined : after)
  const grant = f.issue(), stop = startOwnerManagementLoop()
  try {
    const view = await changed(f, source => {
      expect(source.context.conversation?.deliveryFeedback?.content).toBe(content)
      return { kind: 'goal_revision', goal: { ...goal, acceptanceCriteria: [...goal.acceptanceCriteria, ...modelCriteria] } }
    })
    expect(view.change.kind).toBe('goal_revision')
    if (view.change.kind !== 'goal_revision') throw new Error('缺少目标换版提案')
    expect(view.change.replacement).toEqual(keepAttachment ? undefined : {
      filename: 'notice.txt', previousSha256: before.files[0]!.sha256, sha256: after.files[0]!.sha256,
    })
    if (scenario === '满额' || scenario === '正文过长') {
      expect(view.applyBlocker).toContain('容量')
      expect(() => changes.decideOwnerConversationChange(decision(view))).toThrow('容量')
      expect(goals.getProjectOwnerGoalDraft(f.project.id)?.revision).toBe(2)
      expect(plans.getProjectOwnerPlanningContext(f.project.id).sources.goalFiles?.[0]?.sha256).toBe(before.files[0]?.sha256)
      return
    }
    expect(view.change.goal.acceptanceCriteria).toEqual([
      ...userCriteria,
      ...modelCriteria,
      expect.stringContaining(`${request} 旧版交付正文仅作对照，按用户要求修改后再验收：${JSON.stringify(content)}`),
    ])
    const input = decision(view)
    const saved = changes.decideOwnerConversationChange(input)
    expect(saved.goal?.goal.acceptanceCriteria).toEqual(view.change.goal.acceptanceCriteria)
    expect(saved.goal?.revisionFeedbackCriterion).toBe(view.revisionFeedbackCriterion)
    const context = plans.getProjectOwnerPlanningContext(f.project.id)
    expect(context.goal.goal.acceptanceCriteria).toEqual(view.change.goal.acceptanceCriteria)
    expect(context.sources.goalFiles?.[0]?.sha256).toBe((keepAttachment ? before : after).files[0]?.sha256)
    const { buildProjectOwnerPlanningRequest, resolveProjectOwnerPlanningRequest } = await import('./project-owner-planning-protocol')
    const { assertOwnerRevisionCriterion } = await import('./project-owner-planning')
    const planningRequest = buildProjectOwnerPlanningRequest(context)
    expect(JSON.parse(planningRequest.userPrompt).confirmedRevisionCriterion).toBe(view.revisionFeedbackCriterion)
    expect(planningRequest.systemPrompt).toContain('不能把字段名“confirmedRevisionCriterion”当作标准')
    expect(planningRequest.systemPrompt).toContain('没有仓库源码时省略该字段')
    const previousRequest = { ...planningRequest, systemPrompt: planningRequest.systemPrompt.split('\n')
      .filter(line => !line.startsWith('请复制输入 JSON 中 confirmedRevisionCriterion')
        && !line.startsWith('已确认的换版标准也可在 criteriaTrace')).join('\n') }
    const previousHash = createHash('sha256').update(JSON.stringify(previousRequest)).digest('hex')
    expect(resolveProjectOwnerPlanningRequest(context, previousHash)).toEqual(previousRequest)
    const proposal = { steps: [
      { key: 'prepare', dependencies: [], acceptanceCriteria: [saved.goal!.revisionFeedbackCriterion!] },
      { key: 'deliver', dependencies: ['prepare'], acceptanceCriteria: ['单行'] },
    ] } as import('@gravitas/shared').ProjectOwnerPlanProposal
    expect(() => assertOwnerRevisionCriterion(context.goal.revisionFeedbackCriterion, proposal)).toThrow('缺少已确认的换版标准')
    proposal.steps[1]!.acceptanceCriteria.push(saved.goal!.revisionFeedbackCriterion!)
    expect(() => assertOwnerRevisionCriterion(context.goal.revisionFeedbackCriterion, proposal)).not.toThrow()

    expect(changes.decideOwnerConversationChange(input)).toEqual(saved)
  } finally { stop(); delegation.revokeOwnerManagementDelegation(f.project.id, grant.id) }
})
