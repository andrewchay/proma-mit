import { join } from 'node:path'
import type { OwnerWorkbenchActivity, OwnerWorkbenchDecision, OwnerWorkbenchRun, OwnerWorkbenchSnapshot, OwnerWorkbenchTask } from '@gravitas/shared'
import { getProjectsDir } from './config-paths'
import { readJsonFileSafe, writeJsonFileAtomic } from './safe-file'
import { getOwnerAutonomousScheduleStatus } from './project-owner-autonomous-scheduler'
import { getProjectOwnerGoalDraft } from './project-owner-goal-service'
import { getOwnerManagementDelegation, readOwnerWorkbenchBudget } from './project-owner-management-delegation'
import { getNextOwnerProjectFollowUp } from './project-owner-followups'
import { getOwnerManagementConversation } from './project-owner-management-questions'
import { getLatestOwnerDeliveryMessageId, getOwnerManagementMessage, getOwnerManagementView } from './project-owner-management-store'
import { getProjectOwnerPlanDraft, listProjectOwnerPlanHistory } from './project-owner-plan-service'
import { listPendingOwnerPublications } from './project-owner-publication'
import { readOwnerGrantUsage } from './project-owner-execution-settlement'
import { readOwnerManagementFailure } from './project-owner-management-failures'
import * as store from './project-sqlite-store'
import { resolveStateGroup } from './task-status-logic'
import type { Task } from './project-types'

function readTasks(projectId: string, tasks: Task[]): OwnerWorkbenchTask[] {
  const statuses = store.listTaskStatuses(projectId)
  const blockers = new Map(store.listTaskBlockers(projectId).map(item => [item.taskId, item.reason]))
  const linked = new Set(store.listTaskDependencies(projectId).flatMap(edge => [edge.taskId, edge.dependsOnTaskId]))
  const members = new Map(store.listMembers().map(member => [member.memberId, member.kind]))
  const businessTasks: OwnerWorkbenchTask[] = tasks.map(task => {
    const group = resolveStateGroup(task.status, statuses)
    const state = group === 'completed' || group === 'cancelled' ? group
      : task.status === 'draft' ? 'draft' : task.status === 'paused' ? 'paused' : 'open'
    const kind = task.assigneeMemberId ? members.get(task.assigneeMemberId) : undefined
    const assignee = task.assignee?.displayName
    const responsibility = store.hasOwnerBusinessTaskEvidence(task.id) || kind === 'agent' || task.assignee?.userId.startsWith('agent-') ? 'owner'
      : kind === 'human' || assignee ? 'human' : 'unassigned'
    return { id: task.id, title: task.title, state, statusLabel: statuses.find(status => status.id === task.status)?.name ?? task.status,
      responsibility, assignee, assigneeId: task.assignee?.userId || (kind ? 'member:' + task.assigneeMemberId : undefined),
      hasDependencies: linked.has(task.id), parentId: task.parentId, blocker: blockers.get(task.id), updatedAt: task.updatedAt }
  })
  const parents = new Set(businessTasks.map(task => task.id))
  const children = store.getProjectDb().prepare(`SELECT s.id, s.task_id AS parentId, s.title, s.status,
    s.assignee_user_id AS assigneeId, s.assignee_display_name AS assignee, s.updated_at AS updatedAt
    FROM execution_subtasks s JOIN tasks t ON t.id=s.task_id WHERE t.project_id=? ORDER BY s.created_at`)
    .all(projectId) as Array<{ id: string; parentId: string; title: string; status: string; assigneeId: string | null; assignee: string | null; updatedAt: number }>
  for (const child of children) {
    if (!parents.has(child.parentId)) continue
    const state = child.status === 'completed' || child.status === 'paused' || child.status === 'draft' || child.status === 'cancelled' ? child.status : 'open'
    const responsibility = child.assigneeId?.startsWith('agent-') ? 'owner' : child.assigneeId ? 'human' : 'unassigned'
    businessTasks.push({ id: child.id, parentId: child.parentId, executionSubTask: true, title: child.title, state, responsibility,
      statusLabel: statuses.find(status => status.id === child.status)?.name ?? child.status, assignee: child.assignee ?? undefined,
      assigneeId: child.assigneeId ?? undefined, updatedAt: child.updatedAt })
  }
  return businessTasks
}

function readRuns(projectId: string, planningIds: Set<string>): OwnerWorkbenchRun[] {
  // 只读执行事实。摘要不传输 Prompt、模型输出或成果正文。
  const rows = store.getProjectDb().prepare(`SELECT e.id, e.entity_id AS taskId, e.status AS state,
    COALESCE(t.title, CASE WHEN parent.id IS NOT NULL THEN s.title END, '') AS title, e.error,
    COALESCE(e.completed_at, e.started_at) AS updatedAt
    FROM agent_executions e
    LEFT JOIN tasks t ON e.entity_type='task' AND t.id=e.entity_id AND t.project_id=e.project_id
    LEFT JOIN execution_subtasks s ON e.entity_type='subTask' AND s.id=e.entity_id
    LEFT JOIN tasks parent ON parent.id=s.task_id AND parent.project_id=e.project_id
    WHERE e.project_id=?
    ORDER BY (e.status IN ('running','queued')) DESC, updatedAt DESC LIMIT 30`)
    .all(projectId) as Array<OwnerWorkbenchRun>
  return rows.map(run => planningIds.has(run.taskId) || store.hasOwnerPlanningExecutionEvidence(run.id)
    ? { ...run, title: 'Owner 管理运行', management: true, error: run.error?.slice(0, 500) }
    : { ...run, title: run.title || '历史任务执行', error: run.error?.slice(0, 500) })
}

function readDelivery(projectId: string, goalRevision: number | undefined, planVersion: number | undefined): Pick<OwnerWorkbenchSnapshot, 'delivery' | 'latestDeliveryAt' | 'latestDeliveryId'> {
  const id = getLatestOwnerDeliveryMessageId(projectId)
  if (!id) return {}
  const delivery = getOwnerManagementMessage(projectId, id)
  if (!delivery?.delivery?.items.length) return {}
  const latestDeliveryAt = delivery.createdAt
  const latest = { latestDeliveryAt, latestDeliveryId: id }
  if (goalRevision === undefined || planVersion === undefined || delivery.delivery.planVersion !== planVersion
    || (delivery.goalRevision !== undefined && delivery.goalRevision !== goalRevision)) return latest
  const reviews = store.getProjectDb().prepare(`SELECT id FROM project_owner_management_messages WHERE project_id=?
    AND json_extract(payload,'$.deliveryReference.messageId')=? AND json_extract(payload,'$.deliveryReviewDecision') IS NOT NULL
    ORDER BY rowid DESC`).all(projectId, id) as Array<{ id: string }>
  const byItem = new Map<string, 'accepted' | 'changes_requested'>()
  for (const row of reviews) {
    const message = getOwnerManagementMessage(projectId, row.id)
    const reference = message?.deliveryReference
    const decision = message?.deliveryReviewDecision
    if (!message || !reference || message.taskId !== undefined || message.goalRevision !== goalRevision
      || (decision !== 'accepted' && decision !== 'changes_requested')) continue
    const item = delivery.delivery.items.find(value => value.artifactHash === reference.artifactHash
      && (reference.stepKey === undefined || reference.stepKey === value.stepKey))
    if (item && !byItem.has(item.stepKey)) byItem.set(item.stepKey, decision)
  }
  if ([...byItem.values()].includes('changes_requested')) return { delivery: 'changes_requested', ...latest }
  const accepted = delivery.delivery.items.every(item => byItem.get(item.stepKey) === 'accepted')
  return { delivery: accepted ? 'accepted' : 'delivered', ...latest }
}

function readDecisions(projectId: string): { decisions: OwnerWorkbenchDecision[]; paused?: boolean; updatedAt?: number; waitingForFile?: OwnerWorkbenchSnapshot['waitingForFile'] } {
  const view = getOwnerManagementConversation(projectId, 'notification')
  const updatedAt = view.messages.reduce((latest, message) => Math.max(latest, message.createdAt), view.manager?.updatedAt ?? 0)
  const paused = view.manager?.status === 'paused'
  if (paused) return { decisions: [], paused, updatedAt }
  const pending = new Map<string, string>([
    ...(view.budgetCheckpointMessageIds ?? []).map(id => [id, '确认是否继续使用项目预算'] as const),
    ...(view.sourcePromptMessageIds ?? []).map(id => [id, '补充任务所需原文'] as const),
    ...(view.toolPromptMessageIds ?? []).map(id => [id, '决定受阻任务的执行方式'] as const),
    ...(view.scopePromptMessageIds ?? []).map(id => [id, '确认新的交付范围'] as const),
  ])
  const decisions: OwnerWorkbenchDecision[] = view.messages.flatMap(message => {
    const title = pending.get(message.id)
    if (!title) return []
    const checkpoint = message.eventId.startsWith('owner-budget:') ? message.eventId.split(':').at(-1) : undefined
    return [{ id: message.id, taskId: message.taskId, target: { kind: 'message' as const, id: message.id }, title: checkpoint === '50' || checkpoint === '75' ? `确认继续使用预算（${checkpoint}%）` : title }]
  })
  for (const change of view.changes ?? []) {
    if (change.state === 'pending') decisions.push({ id: change.id, taskId: change.taskId, title: change.change.kind === 'goal_revision' ? '确认项目目标变更' : '审阅答复建议' })
  }
  for (const question of view.questions) {
    if (question.state === 'open' && question.id !== view.waitingForFile?.questionId) decisions.push({ id: question.id, taskId: question.taskId, title: '回答 Owner 的问题', target: { kind: 'question', id: question.id } })
  }
  for (const request of view.actionRequests ?? []) {
    const grant = store.getProjectDb().prepare(`SELECT g.task_id AS subjectTaskId FROM project_owner_action_approvals a
      JOIN project_owner_execution_commands c ON c.id=a.command_id AND c.project_id=a.project_id
      JOIN project_owner_execution_grants g ON g.id=c.grant_id AND g.project_id=c.project_id
      WHERE a.project_id=? AND a.request_id=?`).get(projectId, request.requestId) as { subjectTaskId: string | null } | undefined
    decisions.push({ id: request.requestId, taskId: grant?.subjectTaskId ?? undefined, title: '审阅员工操作' })
  }
  return { decisions, paused, updatedAt, waitingForFile: view.waitingForFile }
}

export function readOwnerWorkbenchSnapshot(projectId: string): OwnerWorkbenchSnapshot {
  const project = store.getProject(projectId)
  if (!project) throw new Error('项目不存在')
  const snapshot: OwnerWorkbenchSnapshot = { projectId, decisions: [], planChanges: [], errors: [] }
  const read = <T>(label: string, operation: () => T): T | undefined => {
    try { return operation() }
    catch (error) {
      snapshot.errors.push(`${label}读取失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }
  const planningIds = new Set<string>()
  snapshot.tasks = read('任务', () => {
    const tasks = store.listTasks(projectId, { includeSubTasks: true, includeDrafts: true })
    const businessTasks = tasks.filter(task => {
      if (!store.hasOwnerPlanningTaskEvidence(task.id)) return true
      planningIds.add(task.id)
      return false
    })
    return readTasks(projectId, businessTasks)
  })
  snapshot.runs = read('执行记录', () => readRuns(projectId, planningIds))
  if (!project.archivedAt) snapshot.schedule = read('调度状态', () => getOwnerAutonomousScheduleStatus(projectId))
  const grant = read('执行授权', () => {
    const grantId = snapshot.schedule?.grantId
    if (!grantId) return
    return store.getProjectDb().prepare('SELECT task_id AS taskId, max_cost_micros AS limitMicros FROM project_owner_execution_grants WHERE id=? AND project_id=?')
      .get(grantId, projectId) as { taskId: string | null; limitMicros: number } | undefined
  })
  snapshot.scheduleSubjectTaskId = grant?.taskId ?? undefined
  const management = read('决策', () => readDecisions(projectId))
  if (management?.waitingForFile) snapshot.waitingForFile = management.waitingForFile
  snapshot.paused = management?.paused
  if (project.archivedAt == null && project.status !== 'completed' && project.status !== 'cancelled') {
    snapshot.followUp = read('跟进状态', () => getNextOwnerProjectFollowUp(projectId))
    const failure = read('重试状态', () => readOwnerManagementFailure(projectId))
    if (!snapshot.paused && failure && failure.retryUntil > Date.now()) snapshot.retryAt = failure.retryUntil
  }
  snapshot.updatedAt = management?.updatedAt
  const goal = read('目标', () => getProjectOwnerGoalDraft(projectId))
  snapshot.objective = goal?.goal.objective
  const history = read('方案变化', () => listProjectOwnerPlanHistory(projectId))
  snapshot.planChanges = history?.slice(-20).reverse().map(plan => ({ version: plan.planVersion, state: plan.state, reason: plan.changeReason, createdAt: plan.savedAt })) ?? []
  const plan = history?.length ? read('当前方案', () => getProjectOwnerPlanDraft(projectId)) : undefined
  snapshot.planState = plan?.state
  const delivery = read('成果验收', () => readDelivery(projectId, goal?.revision, plan?.state === 'confirmed' ? plan.planVersion : undefined))
  snapshot.delivery = delivery?.delivery
  snapshot.latestDeliveryAt = delivery?.latestDeliveryAt
  snapshot.latestDeliveryId = delivery?.latestDeliveryId
  snapshot.budget = read('预算', () => {
    const budget = readOwnerWorkbenchBudget(projectId)
    if (budget) return budget
    if (grant && snapshot.schedule?.grantId) {
      return { scope: 'execution', limitMicros: grant.limitMicros, committedMicros: readOwnerGrantUsage(snapshot.schedule.grantId).committedCostMicros }
    }
  })
  if (!project.archivedAt) {
    snapshot.decisions = management?.decisions ?? []
    if (!snapshot.paused && (snapshot.schedule?.state === 'paused' || snapshot.runs?.some(run => run.management && run.state === 'failed'))) {
      const view = read('项目管理授权', () => getOwnerManagementDelegation(projectId))
      snapshot.qualityInterrupted = view?.state === 'attention' && view.attentionCheck?.phase === 'quality_decision' && view.attentionCheck.finishReason === 'length'
      // 历史规划失败仍保留在执行记录；当前没有执行许可时优先展示需要重新确认的管理授权。
      if (view?.delegation && !snapshot.schedule?.grantId && snapshot.runs?.[0]?.management
        && snapshot.runs[0].state === 'failed' && ['expired', 'revoked', 'stale', 'exhausted'].includes(view.state)) {
        snapshot.managementAuthorizationRequired = true
      }
    }
    if (!snapshot.paused && project.status !== 'cancelled') {
      if (plan?.state === 'proposed' && !snapshot.decisions.some(item => !item.taskId && item.title === '确认新的交付范围')) {
        snapshot.decisions.push({ id: `plan:${plan.revision}`, title: '审阅当前方案' })
      }
      const taskPlans = read('任务方案', () => {
        const proposed = store.getProjectDb().prepare(`SELECT t.id FROM tasks t JOIN project_owner_plan_revisions p
          ON p.project_id=t.project_id AND p.subject_key=('task:' || t.id)
          WHERE t.project_id=? AND json_extract(p.payload,'$.state')='proposed'
            AND p.revision=(SELECT MAX(r.revision) FROM project_owner_plan_revisions r WHERE r.project_id=p.project_id AND r.subject_key=p.subject_key)`)
          .all(projectId) as Array<{ id: string }>
        return proposed.flatMap(({ id }) => {
          if (snapshot.decisions.some(item => item.taskId === id && item.title === '确认新的交付范围')) return []
          const current = getProjectOwnerPlanDraft(projectId, id)
          return current?.state === 'proposed' ? [{ id: `plan:${id}:${current.revision}`, title: '审阅任务方案', taskId: id }] : []
        })
      })
      snapshot.decisions.push(...(taskPlans ?? []), ...(read('发布审批', () => listPendingOwnerPublications(projectId)) ?? []))
    }
  }
  return snapshot
}

/** 打开单个项目才推进阅读时间。后台批量刷新和读取失败均保留原进度。 */
export function visitOwnerWorkbench(projectId: string, through = Date.now()): OwnerWorkbenchSnapshot {
  const snapshot = readOwnerWorkbenchSnapshot(projectId)
  const path = join(getProjectsDir(), 'owner-workbench-visits.json')
  const stored = readJsonFileSafe<Record<string, number>>(path)
  const visits = Object.fromEntries(Object.entries(stored ?? {}).filter(([, at]) => Number.isSafeInteger(at) && at > 0))
  const previousAt = Object.hasOwn(visits, projectId) ? visits[projectId] : undefined
  const changes: OwnerWorkbenchActivity[] = [
    ...(snapshot.tasks ?? []).map(task => ({ kind: 'task' as const, id: task.id, title: `${task.title} · ${task.statusLabel}`, taskId: task.id, createdAt: task.updatedAt })),
    ...(snapshot.runs ?? []).map(run => ({ kind: 'run' as const, id: run.id, title: `${run.title} · ${run.state === 'completed' ? '执行结束' : run.state === 'failed' ? '执行失败' : run.state === 'running' ? '开始执行' : run.state === 'queued' ? '等待执行' : run.state === 'stale' ? '待核对' : '已取消'}`, taskId: run.management ? undefined : run.taskId, createdAt: run.updatedAt })),
    ...snapshot.planChanges.map(plan => ({ kind: 'plan' as const, id: `${plan.version}:${plan.state}:${plan.createdAt}`, title: `方案 v${plan.version} · ${plan.reason}`, createdAt: plan.createdAt })),
  ]
  if (snapshot.latestDeliveryAt && snapshot.latestDeliveryId) changes.push({
    kind: 'delivery', id: snapshot.latestDeliveryId, title: 'Owner 已交付成果', createdAt: snapshot.latestDeliveryAt,
    target: { kind: 'message', id: snapshot.latestDeliveryId },
  })
  try {
    for (const message of getOwnerManagementView(projectId, 'notification').messages) {
      if (message.createdAt <= (previousAt ?? 0) || changes.some(item => item.id === message.id)) continue
      const decision = snapshot.decisions.find(item => item.id === message.id || item.id === message.questionId)
      const titles: Partial<Record<typeof message.kind, string>> = {
        clarification: 'Owner 提出了需要核对的问题', change_proposal: 'Owner 提出了项目变更',
        attention: 'Owner 更新了关注事项', delivery: 'Owner 已交付成果',
      }
      const title = decision?.title ?? titles[message.kind]
        ?? (message.eventId.startsWith('owner-followup-reviewed:') ? 'Owner 已核对跟进事项'
          : message.eventId.startsWith(`conversation:${projectId}:agent-return:`) ? 'Agent 已交回本轮结果' : undefined)
      if (!title) continue
      changes.push({ id: message.id, taskId: message.taskId, title, createdAt: message.createdAt,
        kind: message.kind === 'delivery' ? 'delivery' : 'decision',
        target: message.questionId ? { kind: 'question', id: message.questionId } : { kind: 'message', id: message.id } })
    }
  } catch (error) {
    snapshot.errors.push(`会话动态读取失败：${error instanceof Error ? error.message : String(error)}`)
  }
  snapshot.visit = { previousAt, through, changes: changes
    .filter(item => item.createdAt > (previousAt ?? 0) && item.createdAt <= through)
    .sort((a, b) => b.createdAt - a.createdAt).slice(0, 12) }
  if (!snapshot.errors.length) {
    writeJsonFileAtomic(path, { ...visits, [projectId]: Math.max(through, previousAt ?? 0) })
  }
  return snapshot
}
