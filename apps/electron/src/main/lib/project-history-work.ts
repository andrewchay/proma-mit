import { randomUUID } from 'node:crypto'
import type { StudioHistoricalWork, StudioWorkConflict, StudioWorkConflictField, StudioWorkIssueChange, StudioWorkProposal, StudioWorkRequest, StudioWorkResult, StudioWorkVerification } from '@gravitas/shared'
import { isProjectConversation } from '../../types/project-archive'
import { listAgentSessions } from './agent-session-manager'
import { listGoals } from './goal-service'
import { getProject, getProjectDb, listTasks } from './project-sqlite-store'
import { hasProjectWorkspaceBinding } from './project-workspace-bindings'
import { getProjectOwnerGoalDraft } from './project-owner-goal-service'
import type { WorkEvidence } from './project-work-observation'

type Scope = Pick<StudioWorkRequest, 'projectId' | 'workspaceId'>
type Work = Pick<StudioHistoricalWork, 'id' | 'title' | 'issue' | 'revision' | 'status'> & {
  sessionIds: string[]
  goalIds: string[]
  taskIds?: string[]
  issueChanges?: StudioWorkIssueChange[]
  conflicts?: StudioWorkConflict[]
}

/** 比较提案与当前版本，列出真正不同的字段。 */
function conflictFields(work: Work, proposal: StudioWorkProposal): StudioWorkConflictField[] {
  const fields: StudioWorkConflictField[] = []
  if (proposal.issue.trim() !== work.issue) fields.push('issue')
  if (JSON.stringify([...proposal.goalIds].sort()) !== JSON.stringify([...work.goalIds].sort())) fields.push('goalIds')
  if (proposal.taskIds !== undefined
    && JSON.stringify([...proposal.taskIds].sort()) !== JSON.stringify([...(work.taskIds ?? [])].sort())) fields.push('taskIds')
  if (proposal.status !== undefined && proposal.status !== work.status) fields.push('status')
  return fields
}
type Registry = {
  works: Work[]
  rejected: string[]
  receipts: { id: string; command: string; workId?: string }[]
  evidence?: WorkEvidence[]
}

function registry(scope: Scope): Registry {
  const row = getProjectDb().prepare('SELECT payload FROM project_history_work WHERE project_id=? AND workspace_id=?')
    .get(scope.projectId, scope.workspaceId) as { payload: string } | undefined
  return row ? JSON.parse(row.payload) as Registry : { works: [], rejected: [], receipts: [] }
}

function saveRegistry(scope: Scope, state: Registry) {
  getProjectDb().prepare(`INSERT INTO project_history_work(project_id,workspace_id,payload) VALUES (?,?,?)
    ON CONFLICT(project_id,workspace_id) DO UPDATE SET payload=excluded.payload`)
    .run(scope.projectId, scope.workspaceId, JSON.stringify(state))
}

function assertScope(scope: Scope) {
  const project = typeof scope.projectId === 'string' && getProject(scope.projectId)
  if (!project || project.archivedAt || typeof scope.workspaceId !== 'string'
    || !hasProjectWorkspaceBinding(scope.projectId, scope.workspaceId)) throw Error('项目与工作空间绑定已变化')
}

function scopedSessions(scope: Scope) {
  return new Map(listAgentSessions().filter(row => isProjectConversation(row, scope)).map(row => [row.id, row]))
}

function goalView(scope: Scope) {
  const all = listGoals()
  const legacy = new Set(all.flatMap(goal => {
    const source = goal.work?.source
    return source && 'sessionId' in source && source.sessionId ? [source.sessionId] : []
  }))
  const project = all.filter(goal => goal.work?.projectId === scope.projectId
    && (!goal.workspaceId || goal.workspaceId === scope.workspaceId))
  const available = new Map<string, StudioHistoricalWork['goals'][number]>(project.map(goal => [goal.id, {
    id: goal.id, title: goal.title, revision: goal.work!.goalRevision, available: true, objective: goal.objective,
  }]))
  const draft = getProjectOwnerGoalDraft(scope.projectId)
  if (draft) {
    const id = 'project-goal:' + scope.projectId
    available.set(id, { id, title: '项目目标', revision: draft.revision, available: true,
      objective: draft.goal.objective, criteria: draft.goal.acceptanceCriteria })
  }
  return { legacy, available }
}

function identifiers(input: unknown, allowEmpty = false): string[] {
  if (!Array.isArray(input) || input.length > 100 || (!allowEmpty && !input.length)
    || input.some(id => typeof id !== 'string' || !id || id.length > 128)) throw Error('请选择有效的来源或目标')
  return [...new Set<string>(input)].sort()
}

function titleOf(title: unknown) {
  if (typeof title !== 'string' || !title.trim() || title.trim().length > 120) throw Error('请输入 1–120 字的工作名称')
  return title.trim()
}

export function registeredHistorySessions(scope: Scope) {
  const state = registry(scope)
  return {
    linked: new Set(state.works.flatMap(work => work.sessionIds)),
    rejected: new Set(state.rejected),
  }
}

export function historyWorkSessions(scope: Scope, workId: string) {
  assertScope(scope)
  const item = registry(scope).works.find(work => work.id === workId)
  if (!item) throw Error('工作已移动或不可用')
  return new Set(item.sessionIds)
}

export function historyWorkObservationInput(scope: Scope, workId: string) {
  const work = studioHistoryWork({ ...scope, kind:'list' }).works.find(row=>row.id===workId)
  if (!work) throw Error('工作已移动或不可用')
  const evidence = (registry(scope).evidence ?? []).filter(record => record.workId === workId)
  return { work, evidence }
}

export function historyWorkObservationInputs(scope: Scope) {
  const { works } = studioHistoryWork({ ...scope, kind:'list' })
  const byWork = new Map<string, WorkEvidence[]>()
  for (const record of registry(scope).evidence ?? []) {
    const records = byWork.get(record.workId) ?? []
    records.push(record)
    byWork.set(record.workId, records)
  }
  return works.map(work => ({ work, evidence:byWork.get(work.id) ?? [] }))
}

/** 资料入口已按本轮项目材料及文件版本核对原件。这里在提交前重新核对目标和工作修订。 */
export function recordHistoryVerification(scope: Scope, workId: string, input: StudioWorkVerification) {
  const { requestId, workRevision, goalId, goalRevision, criterionIndex, artifact, verdict, note } = input
  if (typeof requestId !== 'string' || !/^[a-z0-9-]{16,80}$/i.test(requestId)
    || !Number.isInteger(criterionIndex) || criterionIndex < 0 || (verdict !== 'supported' && verdict !== 'gap')
    || typeof note !== 'string' || !note.trim() || note.length > 600
    || !artifact || typeof artifact.key !== 'string' || typeof artifact.version !== 'string'
    || !/^[a-f0-9]{64}$/.test(artifact.key) || !/^[a-f0-9]{64}$/.test(artifact.version)) throw Error('请填写有效的人工核验依据')
  getProjectDb().transaction(() => {
    const { work } = historyWorkObservationInput(scope,workId)
    const goal = work.goals.find(item=>item.id===goalId)
    if (work.revision !== workRevision || !goal?.available || goal.revision !== goalRevision || !goal.criteria?.[criterionIndex]) {
      throw Error('目标或工作已换版，请刷新后重新核验')
    }
    const snapshot = registry(scope)
    const records = snapshot.evidence ??= []
    const evidence = { workId, requestId, workRevision, goalId, goalRevision, criterionIndex,
      artifact:{ key:artifact.key, version:artifact.version }, verdict, note:note.trim() }
    const previous = records.find(record=>record.requestId===requestId)
    if (previous) {
      const { recordedAt, ...prior } = previous
      if (JSON.stringify(prior) !== JSON.stringify(evidence)) throw Error('本次核验标识已用于不同的内容')
      return
    }
    records.push({ ...evidence, recordedAt:Date.now() })
    saveRegistry(scope,snapshot)
  },'immediate')()
}

type GoalView = ReturnType<typeof goalView>
type TaskMap = Map<string, { id: string; title: string; available: boolean }>

/** 校验并归一化一次人工修改提案；过期版本下同样复用这套校验。 */
function reviewProposal(
  request: Extract<StudioWorkRequest, { kind: 'review' }>,
  work: Work,
  goals: GoalView,
  tasks: TaskMap,
): StudioWorkProposal {
  const goalIds = identifiers(request.goalIds, true)
  if (goalIds.some(id => !goals.available.has(id) && !work.goalIds.includes(id))) throw Error('目标不在本项目范围内')
  if (typeof request.issue !== 'string' || request.issue.length > 2000) throw Error('请填写 2000 字以内的待解决问题')
  if (request.status !== undefined && !['active','paused','archived'].includes(request.status)) throw Error('工作状态无效')
  let taskIds: string[] | undefined
  if (request.taskIds !== undefined) {
    taskIds = identifiers(request.taskIds, true)
    if (taskIds.some(id => !tasks.has(id) && !work.taskIds?.includes(id))) throw Error('任务不在当前项目或执行环境内')
  }
  return {
    issue: request.issue.trim(), goalIds,
    ...(taskIds !== undefined ? { taskIds } : {}),
    ...(request.status !== undefined ? { status: request.status } : {}),
  }
}

function applyProposal(work: Work, proposal: StudioWorkProposal) {
  if (proposal.status !== undefined) work.status = proposal.status
  work.goalIds = proposal.goalIds
  if (proposal.taskIds !== undefined) work.taskIds = proposal.taskIds
  if (proposal.issue !== work.issue) {
    (work.issueChanges ??= []).push({ kind: proposal.issue ? 'recorded' : 'resolved', workRevision: work.revision + 1, recordedAt: Date.now() })
    work.issue = proposal.issue
  }
}

export function studioHistoryWork(request: StudioWorkRequest): StudioWorkResult {
  assertScope(request)
  const context = scopedSessions(request)
  if (request.kind === 'linked-source') {
    const { projectId,workspaceId,sessionId } = request
    const session = context.get(sessionId)
    const matches = session ? registry(request).works.filter(work=>work.status !== 'archived' && work.sessionIds.includes(sessionId)) : []
    return { works:[],goals:[],rejected:[], source:session && matches.length===1
      ? { projectId,workspaceId,sessionId,workId:matches[0]!.id,archived:!!session.archived }
      : undefined }
  }
  if (request.kind === 'source') {
    const { projectId, workspaceId, workId, sessionId } = request
    const row = context.get(sessionId)
    if (!row || !historyWorkSessions(request, workId).has(sessionId)) throw Error('来源已转移或失去访问权限，请检查原工作')
    return { works: [], goals: [], rejected: [], source: { projectId, workspaceId, workId, sessionId, archived: !!row.archived } }
  }
  const goals = goalView(request)
  const tasks = new Map(listTasks(request.projectId, { includeSubTasks:true })
    .filter(task => !task.workspaceId || task.workspaceId === request.workspaceId)
    .map(task => [task.id,{ id:task.id, title:task.title, available:true }]))
  let snapshot!: Registry
  let focusedWorkId: string | undefined
  if (request.kind === 'list') snapshot = registry(request)
  else {
    if (typeof request.requestId !== 'string' || !/^[a-z0-9-]{16,80}$/i.test(request.requestId)) throw Error('操作标识无效')
    const database = getProjectDb()
    database.transaction(() => {
      assertScope(request)
      snapshot = registry(request)
      const { requestId, ...operation } = request
      const command = JSON.stringify(operation)
      const receipt = snapshot.receipts.find(row => row.id === requestId)
      if (receipt) {
        if (receipt.command !== command) throw Error('操作已用于不同的内容，请重新确认')
        focusedWorkId = receipt.workId
        return
      }
      const confirmable = (id: string) => {
        const current = context.get(id)
        if (!current || current.goalId || goals.legacy.has(id)) throw Error('来源会话已关联旧工作、移除或转移')
      }
      const insert = (title: string, sessionIds: string[]) => {
        const record: Work = { id: 'work-' + randomUUID(), title, sessionIds, goalIds: [], issue: '', revision: 1, status:'active' }
        snapshot.works.unshift(record)
        return record.id
      }
      const unused = (id: string) => {
        confirmable(id)
        if (snapshot.works.some(work => work.sessionIds.includes(id))) throw Error('来源已登记，请打开原工作')
      }
      switch (request.kind) {
        case 'confirm': {
          const ids = identifiers(request.sessionIds)
          const title = titleOf(request.title)
          ids.forEach(confirmable)
          const existing = snapshot.works.find(work => work.title === title
            && work.sessionIds.length === ids.length && ids.every(id => work.sessionIds.includes(id)))
          if (!existing) ids.forEach(unused)
          focusedWorkId = existing?.id ?? insert(title, ids)
          snapshot.rejected = snapshot.rejected.filter(id => !ids.includes(id))
          break
        }
        case 'reject': {
          const ids = identifiers(request.sessionIds)
          ids.forEach(unused)
          snapshot.rejected = [...new Set([...snapshot.rejected, ...ids])]
          break
        }
        case 'link':
        case 'split':
        case 'review':
        case 'resolve-conflict': {
          const work = snapshot.works.find(row => row.id === request.workId)
          if (!work) throw Error('工作已变化，请重新核对')
          if (request.kind === 'resolve-conflict') {
            if (work.revision !== request.revision) throw Error('工作已变化，请重新核对')
            focusedWorkId = work.id
            const conflicts = work.conflicts ?? []
            const conflict = conflicts.find(item => item.id === request.conflictId)
            if (!conflict) throw Error('待解决冲突不存在或已处理')
            if (request.choice === 'accept-proposal') {
              applyProposal(work, conflict.proposed)
            }
            work.conflicts = conflicts.filter(item => item.id !== conflict.id)
            work.revision++
            break
          }
          // 人工修改基于过期版本：保留双方提案，等待人工选择，不静默覆盖。
          if (work.revision !== request.revision) {
            if (request.kind !== 'review') throw Error('工作已变化，请重新核对')
            const proposal = reviewProposal(request, work, goals, tasks)
            const changedFields = conflictFields(work, proposal)
            focusedWorkId = work.id
            if (changedFields.length) {
              const conflicts = work.conflicts ??= []
              const duplicate = conflicts.some(item => item.baseRevision === request.revision
                && JSON.stringify(item.proposed) === JSON.stringify(proposal))
              if (!duplicate) conflicts.push({ id: 'conflict-' + randomUUID(), baseRevision: request.revision,
                currentRevision: work.revision, proposed: proposal, changedFields, recordedAt: Date.now() })
            }
            break
          }
          focusedWorkId = work.id
          if (request.kind === 'link') {
            const ids = identifiers(request.sessionIds).filter(id => !work.sessionIds.includes(id))
            ids.forEach(unused)
            work.sessionIds = [...work.sessionIds, ...ids]
            snapshot.rejected = snapshot.rejected.filter(id => !ids.includes(id))
          } else if (request.kind === 'split') {
            const ids = identifiers(request.sessionIds)
            if (ids.length >= work.sessionIds.length || ids.some(id => !work.sessionIds.includes(id))) {
              throw Error('拆分至少保留一条原来源')
            }
            ids.forEach(confirmable)
            const title = titleOf(request.title)
            work.sessionIds = work.sessionIds.filter(id => !ids.includes(id))
            focusedWorkId = insert(title, ids)
          } else {
            applyProposal(work, reviewProposal(request, work, goals, tasks))
          }
          work.revision++
          break
        }
        default: throw Error('未知的历史工作操作')
      }
      snapshot.receipts.push({ id: requestId, command, workId: focusedWorkId })
      saveRegistry(request,snapshot)
    }, 'immediate')()
  }
  return {
    works: snapshot.works.map(work => ({
      id: work.id, title: work.title, revision: work.revision, issue: work.issue, status:work.status,
      issueChange: work.issueChanges?.at(-1),
      tasks: (work.taskIds ?? []).map(id => tasks.get(id) ?? { id, title:'关联任务待核对', available:false }),
      sources: work.sessionIds.map(sessionId => {
        const row = context.get(sessionId)
        return { sessionId, title: row?.title ?? '来源待核对', archived: !!row?.archived, available: !!row }
      }),
      goals: work.goalIds.map(id => goals.available.get(id) ?? { id, revision: 0, title: '目标待核对', available: false }),
      ...(work.conflicts?.length ? { conflicts: work.conflicts } : {}),
    })),
    goals: [...goals.available.values()], tasks:[...tasks.values()], rejected: snapshot.rejected, focusedWorkId,
  }
}
