import type { OwnerFollowUpProposal, OwnerFollowUpWake, OwnerScheduledFollowUp } from '@gravitas/shared'
import { getProject, getProjectDb, getTask, listTaskStatuses } from './project-sqlite-store'
import { resolveStateGroup } from './task-status-logic'
import { getProjectOwnerGoalDraft } from './project-owner-goal-service'
import { getProjectOwnerPlanDraft } from './project-owner-plan-service'
import { getOwnerManagementDelegation } from './project-owner-management-delegation'
import { appendOwnerManagementMessage, getOwnerManager, recordOwnerConversationMessage } from './project-owner-management-store'
import { requestOwnerManagementChanged, requestOwnerManagementWake } from './project-owner-management-events'
import { readOwnerCommandFrozenSource } from './project-owner-employee-runtime'

interface FollowUpRow {
  id: string
  project_id: string
  subject_key: string
  goal_revision: number
  plan_revision: number
  delegation_id: string
  due_at: number
  check_text: string
  remaining: number
  state: OwnerScheduledFollowUp['state']
  message_id: string | null
  watch_execution_id: string | null
  wake_json: string | null
}

function read(projectId: string, id: string) {
  return getProjectDb().prepare('SELECT * FROM project_owner_followups WHERE project_id=? AND id=?').get(projectId, id) as FollowUpRow | undefined
}

function view(row: FollowUpRow): OwnerScheduledFollowUp {
  return { id: row.id, ...(row.subject_key ? { taskId: row.subject_key } : {}),
    dueAt: row.due_at, check: row.check_text, state: row.state,
    ...(row.watch_execution_id ? { waitsForExecution: true } : {}),
    ...(row.wake_json ? { wake: JSON.parse(row.wake_json) as OwnerFollowUpWake } : {}) }
}

interface WatchedExecution {
  commandId: string
  commandState: string
  status: 'queued' | 'running' | NonNullable<OwnerFollowUpWake['executionStatus']>
  completedAt: number | null
}

function readWatchedExecution(row: FollowUpRow): WatchedExecution | undefined {
  if (!row.watch_execution_id) return undefined
  return getProjectDb().prepare(`
    SELECT c.id AS commandId, c.state AS commandState, e.status, e.completed_at AS completedAt
    FROM agent_executions e
    JOIN project_owner_execution_commands c ON c.id=e.owner_command_id AND c.execution_id=e.id
      AND c.project_id=e.project_id AND c.source_task_id=e.entity_id AND c.employee_id=e.agent_id
    JOIN project_owner_execution_grants g ON g.id=c.grant_id AND g.project_id=c.project_id
    WHERE e.id=? AND e.project_id=? AND e.entity_type='task' AND g.task_id IS ? AND g.dispatch_mode='autonomous'
      AND e.status IN ('queued','running','completed','failed','cancelled','stale')
  `).get(row.watch_execution_id, row.project_id, row.subject_key || null) as WatchedExecution | undefined
}

function followUpWake(row: FollowUpRow, now: number): OwnerFollowUpWake | null {
  const execution = readWatchedExecution(row)
  // 等结算和执行终态都落盘后再唤醒，避免把半写入的结果当成完成。
  if (execution && ['settled', 'released', 'needs_reconcile'].includes(execution.commandState)
    && execution.status !== 'queued' && execution.status !== 'running'
    && execution.completedAt !== null && execution.completedAt <= now) {
    return {
      reason: execution.completedAt <= row.due_at ? 'execution_terminal' : 'deadline',
      executionStatus: execution.status,
    }
  }
  return row.due_at <= now ? { reason: 'deadline' } : null
}

function hasCurrentScope(row: FollowUpRow) {
  const taskId = row.subject_key || undefined
  const project = getProject(row.project_id)
  const task = taskId ? getTask(taskId) : null
  if (!project || project.archivedAt != null || ['completed', 'cancelled'].includes(project.status)
    || (taskId && (!task || task.projectId !== row.project_id))
    || (task && ['completed', 'cancelled'].includes(resolveStateGroup(task.status, listTaskStatuses(row.project_id))))) return false
  if (getProjectOwnerGoalDraft(row.project_id, taskId)?.revision !== row.goal_revision
    || (getProjectOwnerPlanDraft(row.project_id, taskId)?.revision ?? 0) !== row.plan_revision) return false
  const authorization = getOwnerManagementDelegation(row.project_id, taskId)
  // 已排队的核对可能已预留了最后一次额度，真正发出请求时仍由原有的预算闸口检查。
  return (authorization.state === 'active' || (row.state === 'queued' && authorization.state === 'exhausted'))
    && authorization.delegation?.id === row.delegation_id && authorization.delegation.conversationEnabled === true
    && (!row.watch_execution_id || authorization.delegation.executionFollowupEnabled === true)
}

export function recordOwnerScheduledFollowUp(input: {
  receiptId: string; projectId: string; taskId?: string; goalRevision: number; planRevision: number
  delegationId: string; capturedAt: number; parentId?: string; proposal: OwnerFollowUpProposal
}): boolean {
  if (read(input.projectId, input.receiptId)) return true
  const db = getProjectDb()
  let scheduled = false
  db.transaction(() => {
    const parent = input.parentId ? read(input.projectId, input.parentId) : undefined
    if (input.parentId && (!parent || parent.state !== 'completed' || parent.remaining <= 0)) return
    const remaining = parent ? parent.remaining - 1 : 2
    const row: FollowUpRow = {
      id: input.receiptId, project_id: input.projectId, subject_key: input.taskId ?? '',
      goal_revision: input.goalRevision, plan_revision: input.planRevision, delegation_id: input.delegationId,
      due_at: input.capturedAt + input.proposal.afterMinutes * 60_000, check_text: input.proposal.check,
      remaining, state: 'scheduled', message_id: null,
      watch_execution_id: input.proposal.executionId ?? null, wake_json: null,
    }
    if (!hasCurrentScope(row)) return
    if (row.watch_execution_id) {
      const execution = readWatchedExecution(row)
      if (!execution) return
      try {
        if (readOwnerCommandFrozenSource(execution.commandId).source.planRevision !== row.plan_revision) return
      } catch { return }
    }
    // 同一主体只保留一次待跟进。正在排队的核对保持原身份，由该轮结果决定下次时间。
    if (db.prepare("SELECT 1 FROM project_owner_followups WHERE project_id=? AND subject_key=? AND state='queued'").get(input.projectId, row.subject_key)) return
    db.prepare("UPDATE project_owner_followups SET state='cancelled' WHERE project_id=? AND subject_key=? AND state='scheduled'")
      .run(input.projectId, row.subject_key)
    db.prepare(`INSERT INTO project_owner_followups(id,project_id,subject_key,goal_revision,plan_revision,delegation_id,due_at,check_text,remaining,state,watch_execution_id)
      VALUES (?,?,?,?,?,?,?,?,?,'scheduled',?)`)
      .run(row.id, row.project_id, row.subject_key, row.goal_revision, row.plan_revision, row.delegation_id, row.due_at, row.check_text, row.remaining, row.watch_execution_id)
    scheduled = true
  })()
  if (scheduled) requestOwnerManagementWake(input.projectId)
  return scheduled
}

export function listOwnerScheduledFollowUps(projectId: string, taskId?: string): OwnerScheduledFollowUp[] {
  return (getProjectDb().prepare(`SELECT * FROM project_owner_followups WHERE project_id=? AND subject_key=?
    ORDER BY (state IN ('scheduled','queued')) DESC, rowid DESC LIMIT 12`).all(projectId, taskId ?? '') as FollowUpRow[]).map(view)
}

export function getNextOwnerProjectFollowUp(projectId: string): OwnerScheduledFollowUp | undefined {
  const row = getProjectDb().prepare(`SELECT * FROM project_owner_followups
    WHERE project_id=? AND state IN ('scheduled','queued')
    ORDER BY (state='queued') DESC, due_at, rowid LIMIT 1`).get(projectId) as FollowUpRow | undefined
  return row ? view(row) : undefined
}

export function nextOwnerScheduledFollowUp(projectId: string): number {
  const row = getProjectDb().prepare("SELECT MIN(due_at) AS at FROM project_owner_followups WHERE project_id=? AND state='scheduled'").get(projectId) as { at: number | null }
  return row.at ?? Infinity
}

function readFollowUpRun(projectId: string, messageId: string) {
  return getProjectDb().prepare(`SELECT e.status, a.execution_id AS admitted, o.execution_id AS outcome
    FROM project_owner_planning_links l
    JOIN agent_executions e ON e.entity_id=l.planning_task_id AND e.project_id=l.project_id
    LEFT JOIN project_owner_planning_admissions a ON a.execution_id=e.id
    LEFT JOIN project_owner_planning_run_outcomes o ON o.execution_id=e.id
    WHERE l.project_id=? AND json_extract(l.payload,'$.conversationMessageId')=?
    ORDER BY e.rowid DESC LIMIT 1`).get(projectId, messageId) as { status: string; admitted: string | null; outcome: string | null } | undefined
}

export function reconcileOwnerScheduledFollowUps(projectId: string, now = Date.now()): void {
  const db = getProjectDb()
  const pending = db.prepare("SELECT * FROM project_owner_followups WHERE project_id=? AND state IN ('scheduled','queued')").all(projectId) as FollowUpRow[]
  if (!pending.length || getOwnerManager(projectId)?.status !== 'active') return
  for (const row of pending) {
    const run = row.message_id ? readFollowUpRun(projectId, row.message_id) : undefined
    if (run?.outcome) continue
    if (run && !['queued', 'running'].includes(run.status)) {
      completeOwnerScheduledFollowUp(projectId, row.id, 'skipped', 'Owner 跟进中断，未取得可核对的结果。本次不会自动重试，请在项目中查看运行与费用记录。')
      continue
    }
    if (run?.admitted) continue
    if (!hasCurrentScope(row)) {
      const authorization = getOwnerManagementDelegation(projectId, row.subject_key || undefined)
      completeOwnerScheduledFollowUp(projectId, row.id, 'skipped', authorization.state === 'expired'
        ? '管理授权已到期，本次没有发送模型请求。原目标和已保存的资料都保留，可在项目对话确认新的期限。'
        : '原跟进条件已变化，本次没有发送模型请求。已保留跟进记录，当前项目会按最新目标与授权处理。', authorization.state === 'expired')
      continue
    }
    if (row.state !== 'scheduled') continue
    db.transaction(() => {
      const wake = followUpWake(row, now)
      if (!wake) return
      const changed = db.prepare("UPDATE project_owner_followups SET state='queued', wake_json=? WHERE id=? AND state='scheduled'")
        .run(row.watch_execution_id ? JSON.stringify(wake) : null, row.id)
      if (!changed.changes) return
      const message = recordOwnerConversationMessage({
        projectId, taskId: row.subject_key || undefined, eventId: 'owner-followup-due:' + row.id, role: 'assistant',
        kind: 'scheduled_followup', scheduledFollowUpId: row.id, goalRevision: row.goal_revision,
        content: (wake.reason === 'execution_terminal' ? '已收到所等运行的终态，核对事项：' : '到期核对事项：') + row.check_text,
      })
      db.prepare('UPDATE project_owner_followups SET message_id=? WHERE id=?').run(message.id, row.id)
    })()
  }
}

export function readOwnerFollowUpObservation(projectId: string, id: string, messageId: string) {
  const row = read(projectId, id)
  if (row?.state !== 'queued' || row.message_id !== messageId || !hasCurrentScope(row)) return null
  return { id, dueAt: row.due_at, check: row.check_text, remaining: row.remaining,
    ...(row.wake_json ? { wake: JSON.parse(row.wake_json) as OwnerFollowUpWake } : {}) }
}

export function completeOwnerScheduledFollowUp(projectId: string, id: string, state: 'completed' | 'skipped', detail?: string, requiresAttention = true): boolean {
  const db = getProjectDb()
  let transitioned = false
  db.transaction(() => {
    const row = read(projectId, id)
    if (!row || (row.state !== 'queued' && !(row.state === 'scheduled' && state === 'skipped'))) return
    db.prepare('UPDATE project_owner_followups SET state=? WHERE project_id=? AND id=?').run(state, projectId, id)
    transitioned = true
    if (state === 'skipped') {
      appendOwnerManagementMessage({
        projectId, taskId: row.subject_key || undefined, eventId: (requiresAttention ? 'owner-followup-skipped:' : 'owner-followup-superseded:') + id, role: 'assistant', kind: requiresAttention ? 'attention' : 'management_progress',
        content: detail ?? '已跳过原定跟进。请核对当前项目状态、目标、方案或管理授权。',
      })
    }
  })()
  return transitioned
}

export function cancelOwnerScheduledFollowUp(projectId: string, id: string): void {
  const db = getProjectDb()
  db.transaction(() => {
    const row = read(projectId, id)
    if (!row || (row.state !== 'queued' && row.state !== 'scheduled')) throw new Error('此跟进已结束或不可用')
    if (row.message_id && readFollowUpRun(projectId, row.message_id)?.admitted) {
      throw new Error('Owner 已开始核对，不能取消本轮跟进')
    }
    db.prepare("UPDATE project_owner_followups SET state='cancelled' WHERE project_id=? AND id=?").run(projectId, id)
  })()
  requestOwnerManagementChanged({ projectId }, () => true)
  requestOwnerManagementWake(projectId)
}
