import type { OwnerFollowUpProposal, OwnerScheduledFollowUp } from '@gravitas/shared'
import { getProject, getProjectDb, getTask, listTaskStatuses } from './project-sqlite-store'
import { resolveStateGroup } from './task-status-logic'
import { getProjectOwnerGoalDraft } from './project-owner-goal-service'
import { getProjectOwnerPlanDraft } from './project-owner-plan-service'
import { getOwnerManagementDelegation } from './project-owner-management-delegation'
import { appendOwnerManagementMessage, getOwnerManager, recordOwnerConversationMessage } from './project-owner-management-store'
import { requestOwnerManagementChanged, requestOwnerManagementWake } from './project-owner-management-events'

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
}

function read(projectId: string, id: string) {
  return getProjectDb().prepare('SELECT * FROM project_owner_followups WHERE project_id=? AND id=?').get(projectId, id) as FollowUpRow | undefined
}

function view(row: FollowUpRow): OwnerScheduledFollowUp {
  return { id: row.id, ...(row.subject_key ? { taskId: row.subject_key } : {}),
    dueAt: row.due_at, check: row.check_text, state: row.state }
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
    }
    if (!hasCurrentScope(row)) return
    // 同一主体只保留一次待跟进。正在排队的核对保持原身份，由该轮结果决定下次时间。
    if (db.prepare("SELECT 1 FROM project_owner_followups WHERE project_id=? AND subject_key=? AND state='queued'").get(input.projectId, row.subject_key)) return
    db.prepare("UPDATE project_owner_followups SET state='cancelled' WHERE project_id=? AND subject_key=? AND state='scheduled'")
      .run(input.projectId, row.subject_key)
    db.prepare(`INSERT INTO project_owner_followups(id,project_id,subject_key,goal_revision,plan_revision,delegation_id,due_at,check_text,remaining,state)
      VALUES (?,?,?,?,?,?,?,?,?,'scheduled')`)
      .run(row.id, row.project_id, row.subject_key, row.goal_revision, row.plan_revision, row.delegation_id, row.due_at, row.check_text, row.remaining)
    scheduled = true
  })()
  if (scheduled) requestOwnerManagementWake(input.projectId)
  return scheduled
}

export function listOwnerScheduledFollowUps(projectId: string, taskId?: string): OwnerScheduledFollowUp[] {
  return (getProjectDb().prepare(`SELECT * FROM project_owner_followups WHERE project_id=? AND subject_key=?
    ORDER BY (state IN ('scheduled','queued')) DESC, rowid DESC LIMIT 12`).all(projectId, taskId ?? '') as FollowUpRow[]).map(view)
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
      completeOwnerScheduledFollowUp(projectId, row.id, 'skipped')
      continue
    }
    if (row.state !== 'scheduled' || row.due_at > now) continue
    db.transaction(() => {
      const changed = db.prepare("UPDATE project_owner_followups SET state='queued' WHERE id=? AND state='scheduled'").run(row.id)
      if (!changed.changes) return
      const message = recordOwnerConversationMessage({
        projectId, taskId: row.subject_key || undefined, eventId: 'owner-followup-due:' + row.id, role: 'assistant',
        kind: 'scheduled_followup', scheduledFollowUpId: row.id, goalRevision: row.goal_revision,
        content: '到期核对事项：' + row.check_text,
      })
      db.prepare('UPDATE project_owner_followups SET message_id=? WHERE id=?').run(message.id, row.id)
    })()
  }
}

export function readOwnerFollowUpObservation(projectId: string, id: string, messageId: string) {
  const row = read(projectId, id)
  return row?.state === 'queued' && row.message_id === messageId && hasCurrentScope(row)
    ? { id, dueAt: row.due_at, check: row.check_text, remaining: row.remaining } : null
}

export function completeOwnerScheduledFollowUp(projectId: string, id: string, state: 'completed' | 'skipped', detail?: string): boolean {
  const db = getProjectDb()
  let transitioned = false
  db.transaction(() => {
    const row = read(projectId, id)
    if (!row || (row.state !== 'queued' && !(row.state === 'scheduled' && state === 'skipped'))) return
    db.prepare('UPDATE project_owner_followups SET state=? WHERE project_id=? AND id=?').run(state, projectId, id)
    transitioned = true
    if (state === 'skipped') {
      appendOwnerManagementMessage({
        projectId, taskId: row.subject_key || undefined, eventId: 'owner-followup-skipped:' + id, role: 'assistant', kind: 'attention',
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
