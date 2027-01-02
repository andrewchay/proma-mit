import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAgentSession, updateAgentSessionMeta } from './agent-session-manager'
import { createAgentWorkspace } from './agent-workspace-manager'
import { applyWorkCommand, listGoals } from './goal-service'
import { studioHistoryWork, historyWorkSessions } from './project-history-work'
import { saveProjectOwnerGoalDraft } from './project-owner-goal-service'
import { closeProjectDb, createAgentExecution, createProject, createTask, createTaskDependency, deleteTaskDependency, getProjectDb, initProjectDb, listAgentExecutionsByProject, updateAgentExecution, updateTaskWithoutOwnerScheduleWake } from './project-sqlite-store'
import { bindWorkspaceToProject, unbindWorkspaceFromProject } from './project-workspace-bindings'
import { studioMaterials } from './project-materials'
import { observeProjectGoal } from './project-work-observation'
import { observeDueOwnerWork, studioOwnerWatch } from './project-owner-work-watch'
import { getAgentSessionWorkspacePath } from './config-paths'

const dir = mkdtempSync(join(tmpdir(),'history-work-'))
const original = process.env.PROMA_TEST_CONFIG_DIR
beforeAll(async () => {
  process.env.PROMA_TEST_CONFIG_DIR = dir
  await initProjectDb()
})
afterAll(() => {
  closeProjectDb()
  if (original === undefined) delete process.env.PROMA_TEST_CONFIG_DIR
  else process.env.PROMA_TEST_CONFIG_DIR = original
  rmSync(dir,{ recursive:true, force:true })
})

test('B2 的确认重放、目标换版、多来源、拆分与重开保留独立身份', async () => {
  const projectId = createProject({ title:'隔离 B2', description:'' }).id
  const workspaceId = createAgentWorkspace('隔离 B2').id
  const scope = { projectId, workspaceId }
  expect(bindWorkspaceToProject(projectId,workspaceId)).toBeTruthy()
  const sources = ['B2 原会话','B2 归档','后续研究','未采用'].map((title,index) => {
    const session = createAgentSession(title,undefined,workspaceId)
    updateAgentSessionMeta(session.id,{ projectId, archived:index===1 })
    return session.id
  })
  const otherProjectId = createProject({ title:'其他项目', description:'' }).id
  const foreign = createAgentSession('同名 B2',undefined,workspaceId)
  updateAgentSessionMeta(foreign.id,{ projectId:otherProjectId })
  const goal = applyWorkCommand({ ...scope, kind:'project-work', objective:'核对 B2 证明' })
  const goalSnapshot = listGoals()
  const projectGoal = { objective:'复核到账差额', constraints:[], acceptanceCriteria:['保留付款和贷项的原始依据'] }
  saveProjectOwnerGoalDraft(projectId,0,projectGoal,undefined,{ recordManagementMessage:false })
  const select = { ...scope, kind:'confirm' as const, title:'B2', sessionIds:sources.slice(0,2), requestId:randomUUID() }
  expect(() => studioHistoryWork({ ...select, sessionIds:[foreign.id] })).toThrow()
  const created = studioHistoryWork(select)
  const id = created.focusedWorkId!
  const continuation = { ...scope, kind:'source' as const, workId:id, sessionId:sources[0]! }
  expect(studioHistoryWork(continuation).source).toMatchObject({ workId:id, archived:false })
  expect(studioHistoryWork({ ...continuation, sessionId:sources[1]! }).source?.archived).toBe(true)
  expect(() => studioHistoryWork({ ...continuation, sessionId:foreign.id })).toThrow()
  const linkedSource = (sessionId: string) => studioHistoryWork({ ...scope,kind:'linked-source',sessionId }).source
  expect(linkedSource(sources[0]!)).toEqual(studioHistoryWork(continuation).source)
  expect(linkedSource(sources[1]!)).toMatchObject({ workId:id,archived:true })
  expect(linkedSource(sources[2]!)).toBeUndefined()
  expect(linkedSource(foreign.id)).toBeUndefined()
  expect(id).not.toBe(goal.id)
  expect(studioHistoryWork(select)).toEqual(created)
  expect(studioHistoryWork({ ...select, requestId:randomUUID() }).works).toHaveLength(1)
  expect(() => studioHistoryWork({ ...select, title:'其他工作' })).toThrow()
  expect(created.works[0]?.sources.map(row=>row.sessionId).sort()).toEqual(sources.slice(0,2).sort())
  const link = studioHistoryWork({ ...scope, kind:'link', workId:id, revision:1, requestId:randomUUID(), sessionIds:[sources[2]!] })
  expect(link.works[0]?.sources).toHaveLength(3)
  const reject = studioHistoryWork({ ...scope, kind:'reject', requestId:randomUUID(), sessionIds:[sources[3]!] })
  expect(reject.rejected).toEqual([sources[3]!])
  const saved = studioHistoryWork({ ...scope, kind:'review', workId:id, revision:2, requestId:randomUUID(),
    issue:'核对分期到账', goalIds:[goal.id,'project-goal:'+projectId] })
  expect(saved.works[0]?.goals).toHaveLength(2)
  const split = studioHistoryWork({ ...scope, kind:'split', workId:id, revision:3, title:'后续研究', requestId:randomUUID(), sessionIds:[sources[2]!] })
  expect(split.works).toHaveLength(2)
  expect(split.works.find(row=>row.id === id)?.sources).toHaveLength(2)
  expect(split.works[0]?.goals).toEqual([])
  expect(() => studioHistoryWork({ ...continuation, sessionId:sources[2]! })).toThrow()
  expect(linkedSource(sources[2]!)).toMatchObject({ workId:split.focusedWorkId })
  saveProjectOwnerGoalDraft(projectId,1,{ ...projectGoal, objective:'复核最终到账差额' },undefined,{ recordManagementMessage:false })
  updateAgentSessionMeta(sources[0]!,{ modelId:'replacement-model' })
  closeProjectDb()
  await initProjectDb()
  const reopened = studioHistoryWork({ ...scope, kind:'list' })
  const work = reopened.works.find(row=>row.id === id)!
  expect(work.issue).toBe('核对分期到账')
  expect(work.goals.find(row=>row.id === 'project-goal:'+projectId)?.revision).toBe(2)
  expect(historyWorkSessions(scope,id)).toEqual(new Set(sources.slice(0,2)))
  expect(listGoals()).toEqual(goalSnapshot)
  expect(listAgentExecutionsByProject(projectId)).toEqual([])
  unbindWorkspaceFromProject(projectId,workspaceId)
  expect(() => studioHistoryWork(select)).toThrow()
  expect(() => studioHistoryWork(continuation)).toThrow()
  expect(() => linkedSource(sources[0]!)).toThrow()
})

test('提交前中断回滚修改和回执，重试只落一次，重开后同一回执不重复推进', async () => {
  const projectId = createProject({ title:'隔离恢复', description:'' }).id
  const workspaceId = createAgentWorkspace('隔离恢复').id
  expect(bindWorkspaceToProject(projectId,workspaceId)).toBeTruthy()
  const session = createAgentSession('恢复样例',undefined,workspaceId)
  updateAgentSessionMeta(session.id,{ projectId })
  const scope = { projectId, workspaceId }
  const list = () => studioHistoryWork({ ...scope, kind:'list' })
  const confirm = { ...scope, kind:'confirm' as const, title:'隔离恢复', sessionIds:[session.id], requestId:randomUUID() }
  const interrupted = new Error('提交前中断')
  const before = list()
  expect(() => getProjectDb().transaction(() => {
    expect(studioHistoryWork(confirm).works).toHaveLength(1)
    throw interrupted
  },'immediate')()).toThrow(interrupted)
  expect(list()).toEqual(before)
  const committed = studioHistoryWork(confirm)
  const work = committed.works[0]!
  expect(work.revision).toBe(1)
  const update = { ...scope, kind:'review' as const, workId:work.id, revision:work.revision,
    requestId:randomUUID(), issue:'核对第二笔回执', goalIds:[] }
  expect(() => getProjectDb().transaction(() => {
    expect(studioHistoryWork(update).works[0]?.revision).toBe(2)
    throw interrupted
  },'immediate')()).toThrow(interrupted)
  expect(list().works[0]).toEqual(work)
  const updated = studioHistoryWork(update)
  expect(studioHistoryWork(update)).toEqual(updated)
  closeProjectDb()
  await initProjectDb()
  expect(studioHistoryWork(confirm).focusedWorkId).toBe(work.id)
  expect(studioHistoryWork(update)).toEqual(updated)
  expect(list().works).toEqual(updated.works)
})

test('任务完成不代替核验，人的证据按文件和目标修订复核', async () => {
  const projectId = createProject({ title:'B2 状态隔离', description:'' }).id
  const workspace = createAgentWorkspace('B2 状态隔离')
  const scope = { projectId, workspaceId:workspace.id }
  expect(bindWorkspaceToProject(projectId,workspace.id)).toBeTruthy()
  const session = createAgentSession('隔离 B2',undefined,workspace.id)
  updateAgentSessionMeta(session.id,{ projectId })
  const goal = { objective:'复核到账', constraints:[], acceptanceCriteria:['保留原始付款依据'] }
  saveProjectOwnerGoalDraft(projectId,0,goal,undefined,{recordManagementMessage:false})
  const task = createTask(projectId,{ title:'录入付款', description:'', workspaceId:workspace.id })
  const other = createTask(projectId,{ title:'人工复核', description:'', workspaceId:workspace.id })
  const unrelated = createTask(projectId,{ title:'其他环境任务', description:'', workspaceId:createAgentWorkspace('其他环境').id })
  updateTaskWithoutOwnerScheduleWake(task.id,{ status:'completed' })
  createAgentExecution({ id:randomUUID(), projectId, entityType:'task', entityId:task.id,
    agentId:'qa', sessionId:session.id, prompt:'', status:'completed' })
  const registered = studioHistoryWork({ ...scope, kind:'confirm', requestId:randomUUID(), title:'复算', sessionIds:[session.id] })
  const first = registered.works[0]!
  const goalId = 'project-goal:' + projectId
  const review = { ...scope, kind:'review' as const, requestId:randomUUID(), workId:first.id, revision:first.revision, issue:'待查另一笔回执', goalIds:[goalId] }
  expect(() => studioHistoryWork({ ...review, taskIds:[unrelated.id] })).toThrow()
  const setup = studioHistoryWork({ ...review, taskIds:[task.id,other.id] })
  const work = setup.works[0]!
  const args = { ...scope, kind:'work' as const, workId:work.id }
  const fetch = () => studioMaterials(args,()=>{})
  const empty = await fetch()
  expect(empty.observation?.taskCounts).toMatchObject({ total:2, completed:1 })
  expect(empty.observation?.issueChange).toMatchObject({ kind:'recorded', workRevision:work.revision })
  expect(empty.observation?.goals[0]?.criteria[0]?.state).toBe('missing')
  const file = join(realpathSync(getAgentSessionWorkspacePath(workspace.slug,session.id)),'proof.md')
  writeFileSync(file,'合成付款样本')
  const data = await fetch()
  const verification = { requestId:randomUUID(), workRevision:work.revision, goalId, goalRevision:1,
    criterionIndex:0, artifact:data.rows.find(row=>row.location==='proof.md')!.resume!, verdict:'supported' as const, note:'人工核对金额一致' }
  const saved = await studioMaterials({ ...args, verification },()=>{})
  expect(saved.observation?.goals[0]?.criteria[0]).toMatchObject({ state:'supported', evidence:{ note:verification.note, artifact:verification.artifact } })
  const agreed = saved.observation!
  const disagreed = { ...agreed, goals:agreed.goals.map(item=>({
    ...item, criteria:item.criteria.map(criterion=>({ ...criterion,state:'gap' as const })),
  })) }
  const goalRollup = observeProjectGoal({ ...work.goals[0]!,criteria:goal.acceptanceCriteria },[
    { id:work.id, title:work.title, observation:agreed },
    { id:'other-current', title:'另一份当期核验', observation:disagreed },
    { id:'archived', title:'已归档核验', observation:{ ...disagreed,workStatus:'archived' } },
    { id:'old', title:'旧版目标核验', observation:{ ...disagreed,goals:disagreed.goals.map(item=>({ ...item,revision:0 })) } },
  ])
  expect(goalRollup?.criteria[0]).toMatchObject({ state:'conflict', sources:[
    { workId:work.id,state:'supported' }, { workId:'other-current',state:'gap' },
  ] })
  expect(saved.observation?.suggestion.kind).toBe('issue')
  const retained = (await fetch()).rows.find(row=>row.location==='proof.md')!
  const beforeObservation = getProjectDb().prepare('SELECT payload FROM project_history_work WHERE project_id=?').get(projectId)
  const current = await studioMaterials({ ...args, kind:'observe-work' },()=>{})
  expect(current.rows).toEqual([])
  expect(current.observation?.goals).toEqual(saved.observation?.goals)
  expect(getProjectDb().prepare('SELECT payload FROM project_history_work WHERE project_id=?').get(projectId)).toEqual(beforeObservation)
  expect((await studioMaterials({ kind:'preview',projectId,id:retained.id },()=>{})).preview).toBe('合成付款样本')
  expect((await studioMaterials({ ...args, verification },()=>{})).observation?.goals).toEqual(saved.observation?.goals)
  writeFileSync(file,'替换后的原件')
  expect((await fetch()).observation?.goals[0]?.criteria[0]).toMatchObject({ state:'stale' })
  await expect(studioMaterials({ ...args, verification },()=>{})).rejects.toThrow()
  const replacement = (await fetch()).rows.find(row=>row.location==='proof.md')!.resume!
  await studioMaterials({ ...args, verification:{ ...verification, requestId:randomUUID(), artifact:replacement } },()=>{})
  saveProjectOwnerGoalDraft(projectId,1,{ ...goal, objective:'复核当前到账' },undefined,{recordManagementMessage:false})
  expect((await fetch()).observation?.goals[0]?.criteria[0]).toMatchObject({ state:'stale' })
  updateTaskWithoutOwnerScheduleWake(other.id,{ workspaceId:unrelated.workspaceId })
  const resolved = studioHistoryWork({ ...review, requestId:randomUUID(), revision:work.revision, issue:'' })
  expect(resolved.works[0]?.issueChange).toMatchObject({ kind:'resolved', workRevision:work.revision+1 })
  closeProjectDb()
  await initProjectDb()
  expect((await fetch()).observation).toMatchObject({
    issue:'', issueChange:resolved.works[0]?.issueChange, taskCounts:{ total:2, completed:1, unknown:1 },
  })
  const second = createAgentSession('同项目另一个来源',undefined,workspace.id)
  updateAgentSessionMeta(second.id,{ projectId })
  const added = studioHistoryWork({ ...scope, kind:'confirm', requestId:randomUUID(), title:'同项目另一个 Work', sessionIds:[second.id] })
  studioHistoryWork({ ...review, requestId:randomUUID(), workId:added.focusedWorkId!, revision:1, issue:'',
    goalIds:[], taskIds:[task.id] })
  const beforeSummary = getProjectDb().prepare('SELECT payload FROM project_history_work WHERE project_id=?').get(projectId)
  const summary = await studioMaterials({ projectId, kind:'observe-project' },()=>{})
  expect(summary.rows).toEqual([])
  expect(summary.projectObservation).toMatchObject({
    checkedWorkspaceCount:1, uncheckedWorkspaceCount:0,
    taskCounts:{ total:2, completed:1, unknown:1 },
    goal:{ revision:2, criteria:[{ state:'stale',sources:[{ workId:work.id,state:'stale' }] }] },
  })
  expect(summary.projectObservation?.works.map(entry=>entry.id).sort()).toEqual([work.id,added.focusedWorkId!].sort())
  expect(getProjectDb().prepare('SELECT payload FROM project_history_work WHERE project_id=?').get(projectId)).toEqual(beforeSummary)

  updateTaskWithoutOwnerScheduleWake(other.id,{ workspaceId:workspace.id })
  const watch = () => studioOwnerWatch({ projectId,kind:'read' })
  expect(await watch()).toMatchObject({ enabled:false, status:'inactive' })
  const enabled = await studioOwnerWatch({ projectId,kind:'set',enabled:true })
  expect(enabled.latest).toMatchObject({ coverage:'observed', openIssues:0, unresolvedCriteria:1, nextStep:'stale', goalRevision:2 })
  const nextAt = enabled.nextAt!
  const period = nextAt-enabled.latest!.checkedAt
  const recovery = nextAt+2*period
  const windowClock = spyOn(Date,'now').mockReturnValue(nextAt)
  try {
    expect(await watch()).toMatchObject({ status:'checking', latest:enabled.latest })
    windowClock.mockReturnValue(recovery)
    expect(await watch()).toMatchObject({ status:'overdue', latest:enabled.latest, lastSuccessAt:enabled.lastSuccessAt })
  } finally { windowClock.mockRestore() }
  await Promise.all([observeDueOwnerWork(recovery),observeDueOwnerWork(recovery)])
  const recovered = await watch()
  expect(recovered.latest).toMatchObject({ scheduledAt:nextAt, checkedAt:recovery, missedChecks:2 })
  expect(recovered.lastGap).toEqual({ since:nextAt,missedChecks:2 })
  expect(getProjectDb().prepare('SELECT payload FROM project_history_work WHERE project_id=?').get(projectId)).toEqual(beforeSummary)
  await studioOwnerWatch({ projectId,kind:'set',enabled:false })
  closeProjectDb()
  await initProjectDb()
  await observeDueOwnerWork(recovery+period*2)
  expect(await watch()).toMatchObject({ enabled:false, status:'paused', latest:recovered.latest, lastGap:recovered.lastGap })
  unbindWorkspaceFromProject(projectId,workspace.id)
  const withoutSources = await studioOwnerWatch({ projectId,kind:'set',enabled:true })
  expect(withoutSources.latest).toMatchObject({ coverage:'unavailable', nextStep:'sources' })
  expect(withoutSources.lastSuccessAt).toBe(recovered.lastSuccessAt)
  expect(listAgentExecutionsByProject(projectId)).toHaveLength(1)
})

test('等待与来源缺失不会产生停滞，逾期事实无变化才跨两轮确认', async () => {
  const projectId = createProject({ title:'B2 停滞隔离', description:'' }).id
  const workspaceId = createAgentWorkspace('B2 停滞隔离').id
  expect(bindWorkspaceToProject(projectId,workspaceId)).toBeTruthy()
  const session = createAgentSession('B2 检查来源',undefined,workspaceId)
  updateAgentSessionMeta(session.id,{ projectId })
  const scope = { projectId, workspaceId }
  const task = createTask(projectId,{ title:'定时核对', description:'', workspaceId })
  const work = studioHistoryWork({ ...scope, kind:'confirm', requestId:randomUUID(), title:'B2 停滞试点', sessionIds:[session.id] }).works[0]!
  studioHistoryWork({ ...scope, kind:'review', requestId:randomUUID(), workId:work.id, revision:work.revision,
    issue:'',goalIds:[],taskIds:[task.id] })
  updateTaskWithoutOwnerScheduleWake(task.id,{ startDate:Date.now()+3600_000, dueDate:Date.now()+7200_000 })
  const waiting = await studioOwnerWatch({ projectId,kind:'set',enabled:true })
  expect(waiting.latest?.continuity).toMatchObject({ waiting:1, stalled:0, overdue:[] })
  const past = Date.now()-60_000
  updateTaskWithoutOwnerScheduleWake(task.id,{ startDate:past-60_000, dueDate:past })
  const watch = () => studioOwnerWatch({ projectId,kind:'read' })
  const inspectAtNext = async () => {
    await observeDueOwnerWork((await watch()).nextAt!)
    return watch()
  }
  const prerequisite = createTask(projectId,{ title:'等待原凭证', description:'', workspaceId })
  const dependency = createTaskDependency(task.id,prerequisite.id)
  const blocked = await inspectAtNext()
  expect(blocked.latest?.continuity).toMatchObject({ waiting:1, stalled:0, overdue:[] })
  const projectContinuity = async () => (await studioMaterials({ projectId, kind:'observe-project' },()=>{}))
    .projectObservation?.works.find(item=>item.id===work.id)?.continuity
  expect(await projectContinuity()).toMatchObject({ state:'waiting',reasons:['dependency'] })
  expect(deleteTaskDependency(dependency.id)).toBe(true)
  const execution = createAgentExecution({ id:randomUUID(), projectId, entityType:'task', entityId:task.id,
    agentId:'合成运行', sessionId:session.id, prompt:'', status:'running' })
  const running = await inspectAtNext()
  expect(running.latest?.continuity).toMatchObject({ waiting:0, inFlight:1, unconfirmed:0, stalled:0, overdue:[] })
  expect(await projectContinuity()).toEqual({ state:'in-flight',taskCount:1 })
  updateAgentExecution(execution.id,{ status:'stale' })
  const unknown = await inspectAtNext()
  expect(unknown.latest).toMatchObject({ coverage:'partial',nextStep:'sources',continuity:{ unavailable:1,stalled:0,overdue:[] } })
  expect(await projectContinuity()).toEqual({ state:'unavailable',reason:'execution-reconciliation' })
  updateAgentExecution(execution.id,{ status:'failed' })
  const first = await inspectAtNext()
  expect(first.latest?.continuity).toMatchObject({ waiting:0, stalled:0, overdue:[{ workId:work.id, dueAt:past }] })
  expect(await projectContinuity()).toMatchObject({ state:'overdue',taskTitle:'定时核对',taskCount:1,dueAt:past })
  updateTaskWithoutOwnerScheduleWake(task.id,{ status:'in_progress' })
  const changed = await inspectAtNext()
  expect(changed.latest?.continuity).toMatchObject({ stalled:0, overdue:[{ observedSince:changed.latest?.checkedAt }] })
  const stalled = await inspectAtNext()
  expect(stalled.latest?.continuity).toMatchObject({ stalled:1, overdue:[{ observedSince:changed.latest?.checkedAt }] })
  const savedWatch = () => getProjectDb().prepare('SELECT * FROM project_owner_work_watch WHERE project_id=?').get(projectId)
  const savedStall = savedWatch()
  const rebindAt = stalled.nextAt!
  const bindingClock = spyOn(Date,'now').mockReturnValue(rebindAt-1)
  try {
    expect(unbindWorkspaceFromProject(projectId,workspaceId)).toBe(true)
    const withdrawn = await watch()
    expect(withdrawn).toMatchObject({ status:'limited', sourceScopeChanged:true, lastSuccessAt:stalled.lastSuccessAt, nextAt:stalled.nextAt })
    expect(withdrawn.latest?.checkedAt).toBe(stalled.latest?.checkedAt)
    expect(withdrawn.latest?.nextStep).toBeUndefined()
    expect(withdrawn.latest?.comparison).toBeUndefined()
    expect(withdrawn.latest?.continuity).toBeUndefined()
    expect(bindWorkspaceToProject(projectId,workspaceId)?.createdAt).toBe(rebindAt-1)
    expect(await watch()).toMatchObject({ sourceScopeChanged:true })
    expect(savedWatch()).toEqual(savedStall)
  } finally { bindingClock.mockRestore() }
  const rebound = await inspectAtNext()
  expect(rebound.sourceScopeChanged).toBeUndefined()
  expect(rebound.latest).toMatchObject({ coverage:'observed', comparison:{ kind:'scope-changed' },
    continuity:{ stalled:0, overdue:[{ observedSince:rebindAt }] } })
  const next = await inspectAtNext()
  expect(next.latest?.continuity).toMatchObject({ stalled:1 })
  const gap = next.nextAt! + 2*(next.nextAt! - next.latest!.checkedAt)
  await observeDueOwnerWork(gap)
  const afterGap = await watch()
  expect(afterGap.latest).toMatchObject({ missedChecks:2, continuity:{ stalled:0, overdue:[{ observedSince:gap }] } })
  const resumeAt = afterGap.nextAt!
  const pausedClock = spyOn(Date,'now').mockReturnValue(resumeAt)
  try {
    await studioOwnerWatch({ projectId,kind:'set',enabled:false })
    const resumed = await studioOwnerWatch({ projectId,kind:'set',enabled:true })
    expect(resumed.latest).toMatchObject({ coverage:'observed', continuity:{ stalled:0, overdue:[{ observedSince:resumeAt }] } })
  } finally { pausedClock.mockRestore() }
  const lastCovered = (await watch()).lastSuccessAt
  updateAgentSessionMeta(session.id,{ projectId:createProject({ title:'其他项目', description:'' }).id })
  const unavailable = await inspectAtNext()
  expect(unavailable.latest).toMatchObject({ coverage:'partial', nextStep:'sources', continuity:{ unavailable:1, stalled:0, overdue:[] } })
  expect(unavailable.lastSuccessAt).toBe(lastCovered)
  expect(listAgentExecutionsByProject(projectId).map(row=>[row.id,row.status])).toEqual([[execution.id,'failed']])
})

test('旧观察记录损坏或单项目落库失败时，保留缺口并继续其他项目', async () => {
  const damagedId = createProject({ title:'损坏回执隔离',description:'' }).id
  const healthyId = createProject({ title:'正常观察隔离',description:'' }).id
  for (const projectId of [damagedId,healthyId]) {
    expect(bindWorkspaceToProject(projectId,createAgentWorkspace(projectId).id)).toBeTruthy()
    await studioOwnerWatch({ projectId,kind:'set',enabled:true })
  }
  const db = getProjectDb()
  const read = (projectId: string) => studioOwnerWatch({ projectId,kind:'read' })
  const due = (projectId: string, at: number) => db.prepare('UPDATE project_owner_work_watch SET next_at=? WHERE project_id=?').run(at,projectId)
  const now = Date.now()
  const previousSuccess = (await read(damagedId)).lastSuccessAt
  db.prepare('UPDATE project_owner_work_watch SET receipt=?, last_gap=? WHERE project_id=?')
    .run('{', '[]', damagedId)
  due(damagedId,now-120_000)
  due(healthyId,now-60_000)
  expect(await read(damagedId)).toMatchObject({ historyUnavailable:true,status:'overdue',lastSuccessAt:previousSuccess })
  expect((await read(damagedId)).latest).toBeUndefined()

  db.exec(`CREATE TABLE failed_watch_project (id TEXT PRIMARY KEY);
    CREATE TRIGGER fail_watch_write BEFORE UPDATE ON project_owner_work_watch
    WHEN OLD.project_id IN (SELECT id FROM failed_watch_project)
    BEGIN SELECT RAISE(ABORT,'isolated watch write failure'); END;`)
  db.prepare('INSERT INTO failed_watch_project VALUES (?)').run(damagedId)
  try {
    await observeDueOwnerWork(now)
    expect((await read(healthyId)).latest).toMatchObject({ scheduledAt:now-60_000,coverage:'observed' })
    expect(await read(damagedId)).toMatchObject({ historyUnavailable:true, status:'overdue', lastSuccessAt:previousSuccess })
  } finally {
    db.exec('DROP TRIGGER fail_watch_write; DROP TABLE failed_watch_project')
  }
  await observeDueOwnerWork(now)
  const recovered = await read(damagedId)
  expect(recovered.latest).toMatchObject({ scheduledAt:now-120_000,coverage:'observed',previousReceiptUnavailable:true })
  expect(recovered.latest?.continuity?.stalled).toBe(0)
  expect(recovered.historyUnavailable).toBe(true)
  expect(recovered.lastGap).toBeUndefined()
  expect(listAgentExecutionsByProject(damagedId)).toHaveLength(0)
  expect(listAgentExecutionsByProject(healthyId)).toHaveLength(0)
})

test('当前项目目标换版或暂不可读时保留历史回执并收起旧建议', async () => {
  const projectId = createProject({ title:'B2 目标观察换版',description:'' }).id
  const workspaceId = createAgentWorkspace('B2 目标观察范围').id
  expect(bindWorkspaceToProject(projectId,workspaceId)).toBeTruthy()
  const goal = { objective:'核对分期到账', constraints:[], acceptanceCriteria:['保存复算依据'] }
  saveProjectOwnerGoalDraft(projectId,0,goal,undefined,{recordManagementMessage:false})
  const first = await studioOwnerWatch({ projectId,kind:'set',enabled:true })
  expect(first).toMatchObject({ status:'covered',latest:{ goalRevision:1, nextStep:'register-work' } })
  const db = getProjectDb()
  const savedWatch = () => db.prepare('SELECT * FROM project_owner_work_watch WHERE project_id=?').get(projectId)
  const before = savedWatch()
  const current = () => studioOwnerWatch({ projectId,kind:'read' })
  const updated = saveProjectOwnerGoalDraft(projectId,1,{ ...goal,objective:'核对最新一期到账' },undefined,{recordManagementMessage:false})
  const changed = await current()
  expect(changed).toMatchObject({ status:'limited',goalBasisIssue:'changed',lastSuccessAt:first.lastSuccessAt,
    nextAt:first.nextAt,latest:{ goalRevision:1, checkedAt:first.latest?.checkedAt } })
  expect(changed.latest?.nextStep).toBeUndefined()
  expect(changed.latest?.comparison).toBeUndefined()
  expect(savedWatch()).toEqual(before)

  const replaceGoal = (payload: string) => db.prepare(`UPDATE project_owner_revisions SET payload=?
    WHERE project_id=? AND subject_key='project' AND revision=?`).run(payload,projectId,updated.revision)
  replaceGoal('[]')
  try {
    expect(await current()).toMatchObject({ status:'limited', goalBasisIssue:'unavailable',lastSuccessAt:first.lastSuccessAt })
    expect(savedWatch()).toEqual(before)
  } finally { replaceGoal(JSON.stringify(updated)) }
  await observeDueOwnerWork(first.nextAt!)
  expect(await current()).toMatchObject({ status:'covered', latest:{ goalRevision:2,comparison:{ kind:'compared',goalChanged:true } } })
  expect((await current()).goalBasisIssue).toBeUndefined()
})

test('完整观察区分同数量问题变化与范围切换，部分覆盖保留最近完整基线', async () => {
  const projectId = createProject({ title:'B2 观察对照隔离',description:'' }).id
  const workspaceId = createAgentWorkspace('B2 对照原环境').id
  const scope = { projectId,workspaceId }
  expect(bindWorkspaceToProject(projectId,workspaceId)).toBeTruthy()
  const register = (title: string) => {
    const session = createAgentSession(title,undefined,workspaceId)
    updateAgentSessionMeta(session.id,{ projectId })
    return studioHistoryWork({ ...scope,kind:'confirm',title,requestId:randomUUID(),sessionIds:[session.id] }).focusedWorkId!
  }
  const firstWork = register('第一个 Work')
  const secondWork = register('第二个 Work')
  function issue(workId: string, text: string) {
    const current = studioHistoryWork({ ...scope,kind:'list' }).works.find(work=>work.id===workId)!
    studioHistoryWork({ ...scope,kind:'review',workId,revision:current.revision,issue:text,goalIds:[],requestId:randomUUID() })
  }
  issue(firstWork,'待核对第一个 Work')
  const baseline = await studioOwnerWatch({ projectId,kind:'set',enabled:true })
  expect(baseline.latest?.comparison).toEqual({ kind:'baseline' })
  expect(baseline.latest).not.toHaveProperty('lastComplete')
  issue(firstWork,'')
  issue(secondWork,'待核对第二个 Work')
  const read = () => studioOwnerWatch({ projectId,kind:'read' })
  const check = async () => {
    await observeDueOwnerWork((await read()).nextAt!)
    return read()
  }
  const swapped = await check()
  expect(swapped.latest?.openIssues).toBe(1)
  expect(swapped.latest?.comparison).toMatchObject({
    kind:'compared', previousAt:baseline.latest?.checkedAt, newIssues:1, clearedIssues:1, addedWork:0, removedWork:0,
  })
  expect(unbindWorkspaceFromProject(projectId,workspaceId)).toBe(true)
  const missing = await check()
  expect(missing.latest?.comparison).toEqual({ kind:'incomplete' })
  expect(missing.lastSuccessAt).toBe(swapped.lastSuccessAt)
  const rebindTime = spyOn(Date,'now').mockReturnValue(missing.latest!.checkedAt)
  try { expect(bindWorkspaceToProject(projectId,workspaceId)).toBeTruthy() }
  finally { rebindTime.mockRestore() }
  const restored = await check()
  expect(restored.latest?.comparison).toEqual({ kind:'scope-changed' })
  issue(secondWork,'需要核对两份原件')
  expect((await check()).latest?.comparison).toMatchObject({
    kind:'compared', previousAt:restored.latest?.checkedAt, interrupted:false, revisedIssues:1,
  })
  expect(unbindWorkspaceFromProject(projectId,workspaceId)).toBe(true)
  expect(bindWorkspaceToProject(projectId,createAgentWorkspace('B2 对照新环境').id)).toBeTruthy()
  const scopeChanged = await check()
  expect(scopeChanged.latest?.workspaceCount).toBe(restored.latest?.workspaceCount)
  expect(scopeChanged.latest?.comparison).toEqual({ kind:'scope-changed' })
})

test('自本人上次查看与自指定里程碑的对照按完整核对基线计算，可回查 Work 引用', async () => {
  const projectId = createProject({ title:'B2 变化对照基准', description:'' }).id
  const workspaceId = createAgentWorkspace('B2 对照基准环境').id
  const scope = { projectId, workspaceId }
  expect(bindWorkspaceToProject(projectId,workspaceId)).toBeTruthy()
  const register = (title: string) => {
    const session = createAgentSession(title,undefined,workspaceId)
    updateAgentSessionMeta(session.id,{ projectId })
    return studioHistoryWork({ ...scope,kind:'confirm',title,requestId:randomUUID(),sessionIds:[session.id] }).focusedWorkId!
  }
  const firstWork = register('基准第一个 Work')
  const secondWork = register('基准第二个 Work')
  const read = () => studioOwnerWatch({ projectId,kind:'read' })
  const markViewed = () => studioOwnerWatch({ projectId,kind:'mark-viewed' })
  const saveMilestone = (label: string) => studioOwnerWatch({ projectId,kind:'save-milestone',label })
  const deleteMilestone = (id: string) => studioOwnerWatch({ projectId,kind:'delete-milestone',id })
  const check = async () => {
    await observeDueOwnerWork((await read()).nextAt!)
    return read()
  }

  // 尚无完整核对基线时，不能保存查看或里程碑基准。
  const idle = await studioOwnerWatch({ projectId,kind:'set',enabled:true })
  expect(idle.latest?.comparison).toEqual({ kind:'baseline' })
  // 首次完整核对后即建立基线，可标记查看。
  const viewed = await markViewed()
  expect(viewed.viewedAt).toBeGreaterThanOrEqual(viewed.latest?.checkedAt ?? 0)
  expect(viewed.sinceViewed).toMatchObject({ kind:'compared', previousAt:viewed.latest?.checkedAt, addedWork:0, newIssues:0 })

  // 新增一个 Work 并挂上待解决问题后，再核对一次。
  const thirdWork = register('基准第三个 Work')
  const currentWork = studioHistoryWork({ ...scope,kind:'list' }).works.find(work=>work.id===thirdWork)!
  studioHistoryWork({ ...scope,kind:'review',workId:thirdWork,revision:currentWork.revision,issue:'待核对新问题',goalIds:[],requestId:randomUUID() })
  const afterAdd = await check()
  expect(afterAdd.sinceViewed).toMatchObject({ kind:'compared', addedWork:1, newIssues:1 })
  expect(afterAdd.sinceViewed?.kind === 'compared' && afterAdd.sinceViewed.addedWorks?.map(ref=>ref.id)).toEqual([thirdWork])
  expect(afterAdd.sinceViewed?.kind === 'compared' && afterAdd.sinceViewed.newIssueWorks?.map(ref=>ref.id)).toEqual([thirdWork])
  expect(afterAdd.sinceViewed?.kind === 'compared' && afterAdd.sinceViewed.newIssueWorks?.[0]?.sessionId).toBeTruthy()

  // 保存里程碑后再观察一次：基线冻结在保存时刻。
  const withMilestone = await saveMilestone('第一批交付')
  const milestone = withMilestone.milestones?.[0]
  expect(milestone).toMatchObject({ label:'第一批交付' })
  expect(milestone?.savedAt).toBeGreaterThan(0)
  expect(milestone?.comparison).toMatchObject({ kind:'compared', previousAt: afterAdd.latest?.checkedAt, addedWork:0 })

  // 问题清除后，里程碑对比显示 clearedIssues，且清除项的引用可回查。
  const latestThird = studioHistoryWork({ ...scope,kind:'list' }).works.find(work=>work.id===thirdWork)!
  studioHistoryWork({ ...scope,kind:'review',workId:thirdWork,revision:latestThird.revision,issue:'',goalIds:[],requestId:randomUUID() })
  const afterClear = await check()
  expect(afterClear.milestones?.[0]?.comparison).toMatchObject({ kind:'compared', clearedIssues:1 })
  expect(afterClear.milestones?.[0]?.comparison.kind === 'compared' && afterClear.milestones[0].comparison.clearedIssueWorks?.map(ref=>ref.id)).toEqual([thirdWork])

  // 删除里程碑后不再出现在列表。
  const removed = await deleteMilestone(milestone!.id)
  expect(removed.milestones ?? []).toEqual([])

  // 来源变化导致当前基线失效时，自上次查看的对照返回 incomplete，不拿旧基线比较。
  expect(unbindWorkspaceFromProject(projectId,workspaceId)).toBe(true)
  const invalid = await read()
  expect(invalid.sinceViewed).toEqual({ kind:'incomplete' })
  // 无有效完整核对基线时，保存里程碑应被拒绝。
  await expect(saveMilestone('无效基准')).rejects.toThrow('当前没有有效的完整核对基线')
  expect(firstWork).toBeTruthy()
  expect(secondWork).toBeTruthy()
})

test('基于过期版本的人工修改保留双方提案，冲突可采纳或放弃', async () => {
  const projectId = createProject({ title:'B2 并发冲突', description:'' }).id
  const workspaceId = createAgentWorkspace('B2 冲突环境').id
  const scope = { projectId, workspaceId }
  expect(bindWorkspaceToProject(projectId,workspaceId)).toBeTruthy()
  const session = createAgentSession('冲突来源',undefined,workspaceId)
  updateAgentSessionMeta(session.id,{ projectId })
  const created = studioHistoryWork({ ...scope,kind:'confirm',title:'并发冲突',sessionIds:[session.id],requestId:randomUUID() })
  const workId = created.focusedWorkId!
  const list = () => studioHistoryWork({ ...scope,kind:'list' }).works.find(item => item.id === workId)!

  // 第一个提交者基于 revision 1 修改问题。
  const first = studioHistoryWork({ ...scope,kind:'review',workId,revision:1,issue:'第一版问题',goalIds:[],requestId:randomUUID() })
  expect(first.works.find(item => item.id === workId)?.revision).toBe(2)

  // 第二个提交者仍基于 revision 1 修改：保留提案，不覆盖当前版本。
  const stale = studioHistoryWork({ ...scope,kind:'review',workId,revision:1,issue:'第二版问题',goalIds:[],requestId:randomUUID() })
  const conflicted = stale.works.find(item => item.id === workId)!
  expect(conflicted.revision).toBe(2)
  expect(conflicted.issue).toBe('第一版问题')
  expect(conflicted.conflicts).toHaveLength(1)
  const conflict = conflicted.conflicts![0]!
  expect(conflict.baseRevision).toBe(1)
  expect(conflict.currentRevision).toBe(2)
  expect(conflict.changedFields).toEqual(['issue'])
  expect(conflict.proposed.issue).toBe('第二版问题')

  // 同一过期请求重复提交不重复记录。
  const staleRequest = randomUUID()
  studioHistoryWork({ ...scope,kind:'review',workId,revision:1,issue:'重复提案',goalIds:[],requestId:staleRequest })
  const again = studioHistoryWork({ ...scope,kind:'review',workId,revision:1,issue:'重复提案',goalIds:[],requestId:staleRequest })
  expect(again.works.find(item => item.id === workId)?.conflicts).toHaveLength(2)

  // 放弃冲突：保留当前版本，冲突从列表移除。
  const kept = studioHistoryWork({ ...scope,kind:'resolve-conflict',workId,revision:2,conflictId:conflict.id,choice:'keep-current',requestId:randomUUID() })
  const afterKeep = kept.works.find(item => item.id === workId)!
  expect(afterKeep.issue).toBe('第一版问题')
  expect(afterKeep.revision).toBe(3)
  expect(afterKeep.conflicts).toHaveLength(1)

  // 采纳剩余冲突的提案：应用过期提案。
  const remaining = afterKeep.conflicts![0]!
  const accepted = studioHistoryWork({ ...scope,kind:'resolve-conflict',workId,revision:3,conflictId:remaining.id,choice:'accept-proposal',requestId:randomUUID() })
  const afterAccept = accepted.works.find(item => item.id === workId)!
  expect(afterAccept.issue).toBe('重复提案')
  expect(afterAccept.conflicts ?? []).toEqual([])
  expect(afterAccept.revision).toBe(4)
  expect(afterAccept.issueChange).toMatchObject({ kind:'recorded', workRevision:4 })

  // 冲突不存在或已处理时拒绝。
  expect(() => studioHistoryWork({ ...scope,kind:'resolve-conflict',workId,revision:4,conflictId:conflict.id,choice:'accept-proposal',requestId:randomUUID() })).toThrow('待解决冲突不存在或已处理')
  // 过期提案与当前版本无差异时不产生冲突。
  const noop = studioHistoryWork({ ...scope,kind:'review',workId,revision:3,issue:'重复提案',goalIds:[],requestId:randomUUID() })
  expect(noop.works.find(item => item.id === workId)?.conflicts ?? []).toEqual([])
  // 重开数据库后冲突仍保留；两次过期提案都基于 revision 3。
  studioHistoryWork({ ...scope,kind:'review',workId,revision:3,issue:'第三版问题',goalIds:[],requestId:randomUUID() })
  studioHistoryWork({ ...scope,kind:'review',workId,revision:3,issue:'第四版问题',goalIds:[],requestId:randomUUID() })
  closeProjectDb()
  await initProjectDb()
  const reopened = list()
  expect(reopened.conflicts).toHaveLength(2)
  expect(reopened.conflicts!.map(item => item.proposed.issue)).toEqual(['第三版问题','第四版问题'])
  expect(reopened.issue).toBe('重复提案')
})
