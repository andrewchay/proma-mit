import { createHash } from 'node:crypto'
import type { StudioHistoricalWork, StudioMaterial, StudioProjectObservation, StudioWorkContinuity, StudioWorkObservation, StudioWorkVerification } from '@gravitas/shared'
import type { AgentExecution, Task, TaskStateGroup } from './project-types'

export type WorkEvidence = StudioWorkVerification & { workId: string; recordedAt: number }

export function observeWorkContinuity(
  work: StudioHistoricalWork,
  files: StudioMaterial[],
  observed: StudioWorkObservation,
  taskStates: Map<string, TaskStateGroup | undefined>,
  tasks: Map<string, Task>,
  blockers: Set<string>,
  executions: Map<string, AgentExecution>,
): StudioWorkContinuity {
  if (work.sources.some(source => !source.available) || observed.taskCounts.unknown) return { state:'unavailable' }
  if (work.status === 'paused') return { state:'waiting' }
  const now = observed.observedAt
  const open = [...taskStates].flatMap(([id, state]) => {
    const task = tasks.get(id)
    if (!task || state === 'completed' || state === 'cancelled') return []
    const execution = executions.get(id)
    const active = execution?.status === 'running' || execution?.status === 'queued'
    const plannedWait = task.status === 'paused' || blockers.has(id) || (task.startDate ?? 0) > now
    return [{ task, plannedWait, active }]
  })
  const overdue = open.filter(({ task, plannedWait, active }) => task.dueDate && task.dueDate < now && !plannedWait && !active)
  if (!overdue.length) {
    const waiting = open.length > 0 && open.every(({ task, plannedWait }) => plannedWait || (task.dueDate ?? 0) >= now)
    return { state:waiting ? 'waiting' : 'unconfirmed' }
  }
  // 仅从当前授权范围内可核对的修订、资料和执行回执计算观察指纹。
  const progress = [
    work.revision, observed.goals.map(goal => [goal.id,goal.revision,goal.criteria.map(criterion => [criterion.state,criterion.evidence?.checkedAt])]),
    files.flatMap(file => file.resume ? [file.resume.key + ':' + file.resume.version] : []).sort(),
    [...taskStates.keys()].sort().map(id => {
      const task = tasks.get(id)
      const last = executions.get(id)
      return [id,task?.dueDate,task?.status,task?.updatedAt,blockers.has(id),last?.id,last?.status,last?.lastHeartbeatAt]
    }),
  ]
  return {
    state:'overdue', dueAt:Math.min(...overdue.map(({ task })=>task.dueDate!)),
    progressKey:createHash('sha256').update(JSON.stringify(progress)).digest('hex'),
  }
}

export function countObservedTasks(taskGroups: (TaskStateGroup | undefined)[]): StudioWorkObservation['taskCounts'] {
  return {
    total:taskGroups.length, completed:taskGroups.filter(group=>group==='completed').length,
    cancelled:taskGroups.filter(group=>group==='cancelled').length, unknown:taskGroups.filter(group=>group===undefined).length,
  }
}

export function observeWork(
  work: StudioHistoricalWork, rows: StudioMaterial[], taskGroups: (TaskStateGroup | undefined)[], checks: WorkEvidence[], observedAt: number,
): StudioWorkObservation {
  const files = new Map(rows.flatMap(row => row.resume ? [[row.resume.key,row] as const] : []))
  const latest = new Map<string, WorkEvidence>()
  for (const record of checks) {
    if (record.workId === work.id) latest.set(JSON.stringify([record.goalId,record.criterionIndex]), record)
  }
  const goals = work.goals.map(goal => ({
    id:goal.id, title:goal.title, revision:goal.revision, available:goal.available,
    criteria:(goal.criteria ?? []).map((text,index): StudioWorkObservation['goals'][number]['criteria'][number] => {
      const checked = latest.get(JSON.stringify([goal.id,index]))
      if (!checked) return { text, state:'missing' }
      const file = files.get(checked.artifact.key)
      if (goal.revision !== checked.goalRevision || !file || file.resume?.version !== checked.artifact.version) {
        return { text, state:'stale' }
      }
      return { text, state:checked.verdict, evidence:{
        location:file.location, checkedAt:checked.recordedAt, note:checked.note, artifact:checked.artifact,
      } }
    }),
  }))
  const criteria = goals.flatMap(goal => goal.criteria)
  let suggestion: StudioWorkObservation['suggestion']
  if (!goals.length || goals.some(goal => !goal.available || !goal.criteria.length)) {
    suggestion = { kind:'goal', text:'先确认当前目标及验收标准，再核对目标差距。' }
  } else if (criteria.some(item => item.state === 'stale' || item.state === 'gap')) {
    suggestion = { kind:'recheck', text:'复核变化或未满足的验收项，核对当前版本后更新核验。' }
  } else if (criteria.some(item => item.state === 'missing')) {
    suggestion = { kind:'evidence', text:'为待核验的验收项补充当前材料，并记录人工核验结果。' }
  } else if (work.issue) {
    suggestion = { kind:'issue', text:'核对待解决问题是否已处理，再决定是否提交最终验收。' }
  } else {
    suggestion = { kind:'review', text:'当前验收项已有对应依据，请按目标的正式流程复核。' }
  }
  return {
    observedAt, workRevision:work.revision, workStatus:work.status, issue:work.issue, issueChange:work.issueChange, goals, suggestion,
    fileCount:rows.length, sourceCount:work.sources.filter(source=>source.available).length,
    taskCounts:countObservedTasks(taskGroups),
  }
}

export function observeProjectGoal(
  goal: StudioHistoricalWork['goals'][number] & { criteria: string[] },
  works: StudioProjectObservation['works'],
): StudioProjectObservation['goal'] {
  const current = works.flatMap(({ id,observation }) => {
    if (observation.workStatus === 'archived') return []
    const row = observation.goals.find(item=>item.available && item.id===goal.id && item.revision===goal.revision)
    return row ? [{ workId:id, criteria:row.criteria }] : []
  })
  return { revision:goal.revision, title:goal.objective || goal.title, criteria:goal.criteria.map((text,index) => {
    const sources = current.flatMap(({ workId,criteria })=>criteria[index] ? [{ workId,state:criteria[index].state }] : [])
    const states = new Set(sources.map(item=>item.state))
    if (states.has('gap')) return { text, sources, state:states.has('supported') ? 'conflict' : 'gap' }
    if (states.has('supported')) return { text, sources, state:'supported' }
    if (states.has('stale')) return { text, sources, state:'stale' }
    return { text, sources, state:states.has('missing') ? 'missing' : 'uncovered' }
  }) }
}
