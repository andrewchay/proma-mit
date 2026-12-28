import { createHash } from 'node:crypto'
import { join } from 'node:path'
import type { OwnerFollowUpProposal, OwnerFollowUpWake, OwnerScheduledFollowUp, SaveOwnerFollowUpRequest } from '@gravitas/shared'
import { getProject, getProjectDb, getTask, listTaskStatuses } from './project-sqlite-store'
import { resolveStateGroup } from './task-status-logic'
import { getProjectOwnerGoalDraft } from './project-owner-goal-service'
import { getProjectOwnerPlanDraft } from './project-owner-plan-service'
import { getOwnerManagementDelegation } from './project-owner-management-delegation'
import { appendOwnerManagementMessage, getOwnerManager, recordOwnerConversationMessage } from './project-owner-management-store'
import { requestOwnerManagementChanged, requestOwnerManagementWake } from './project-owner-management-events'
import { readOwnerCommandFrozenSource } from './project-owner-employee-runtime'
import { getProjectFileChangePolicy } from './project-file-change-policy'
import { getOwnerRuntimeBinding } from './project-owner-runtime-binding'
import { getConfigDir } from './config-paths'
import { readJsonFileSafe, writeJsonFileAtomic } from './safe-file'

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
  file_watch_json?: string | null
  revision?: number
  last_request_id?: string | null
}

interface FileWatch {
  path: string
  workspaceId: string
  bindingRevision: number
  policyRevision: string
  since: number
}

function fileWatch(row: FollowUpRow): FileWatch | undefined {
  return row.file_watch_json ? JSON.parse(row.file_watch_json) as FileWatch : undefined
}

function read(projectId: string, id: string) {
  return getProjectDb().prepare('SELECT * FROM project_owner_followups WHERE project_id=? AND id=?').get(projectId, id) as FollowUpRow | undefined
}

function view(row: FollowUpRow): OwnerScheduledFollowUp {
  return { id: row.id, ...(row.subject_key ? { taskId: row.subject_key } : {}),
    dueAt: row.due_at, check: row.check_text, state: row.state,
    revision: row.revision ?? 1,
    ...(row.file_watch_json ? { filePath: fileWatch(row)!.path } : {}),
    ...(row.watch_execution_id ? { waitsForExecution: true } : {}),
    ...(row.wake_json ? { wake: JSON.parse(row.wake_json) as OwnerFollowUpWake } : {}) }
}

function followUpPreferencesPath() { return join(getConfigDir(), 'owner-followup-preferences.json') }

export function readOwnerFollowUpPreferredTime(): string | undefined {
  const time = readJsonFileSafe<{ time?: string }>(followUpPreferencesPath())?.time
  return typeof time === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time) ? time : undefined
}

export function saveOwnerFollowUp(request: SaveOwnerFollowUpRequest, now = Date.now()): OwnerScheduledFollowUp {
  if (!/^[a-f0-9-]{36}$/i.test(request.requestId) || !Number.isSafeInteger(request.dueAt)
    || request.dueAt <= now || request.dueAt > now + 7 * 24 * 60 * 60_000
    || !request.check.trim() || request.check.length > 4000) throw new Error('请填写有效的跟进内容和未来七天内的提醒时间')
  const db = getProjectDb()
  const id = request.id ?? createHash('sha256').update(JSON.stringify([request.projectId, request.taskId, request.requestId])).digest('hex')
  let saved: FollowUpRow | undefined
  let replay = false
  db.transaction(() => {
    const old = read(request.projectId, id)
    // 创建 ID 由请求派生。改期后的旧创建请求不能绕过编辑版本检查。
    if (old && (old.subject_key !== (request.taskId ?? '') || (!request.id && old.last_request_id !== request.requestId))) {
      throw new Error('跟进已更新，请重新加载')
    }
    if (old?.last_request_id === request.requestId) {
      if (old.due_at !== request.dueAt || old.check_text !== request.check.trim() || fileWatch(old)?.path !== request.filePath?.trim()) {
        throw new Error('该跟进请求已用于不同内容')
      }
      replay = true
      saved = old
      return
    }
    if (request.id && (!old || old.state !== 'scheduled' || old.revision !== request.expectedRevision || !hasCurrentScope(old))) throw new Error('跟进已更新或开始执行，请重新加载')
    if (!old && db.prepare("SELECT 1 FROM project_owner_followups WHERE project_id=? AND subject_key=? AND state IN ('scheduled','queued')")
      .get(request.projectId, request.taskId ?? '')) throw new Error('已有待跟进事项，请修改或取消后再安排')
    const project = getProject(request.projectId)
    const task = request.taskId ? getTask(request.taskId) : undefined
    if (!project || project.archivedAt != null || ['completed', 'cancelled'].includes(project.status)
      || (request.taskId && task?.projectId !== project.id) || getOwnerManager(project.id)?.status !== 'active') throw new Error('当前项目不能安排跟进')
    const goal = getProjectOwnerGoalDraft(project.id, request.taskId)
    const plan = getProjectOwnerPlanDraft(project.id, request.taskId)
    const delegation = getOwnerManagementDelegation(project.id, request.taskId)
    if (!goal || delegation.state !== 'active' || !delegation.delegation?.conversationEnabled) throw new Error('请先确认目标并启用 Owner 管理授权')
    if (request.avoidOverlap) {
      if (!old || request.dueAt >= delegation.delegation.expiresAt) throw new Error('改期须在本次管理授权到期前')
      const minute = Math.floor(request.dueAt / 60000) * 60000
      if (db.prepare(`SELECT 1 FROM project_owner_followups WHERE id<>? AND state IN ('scheduled','queued')
        AND due_at>=? AND due_at<? LIMIT 1`).get(old.id, minute, minute + 60000)) {
        throw new Error('已有其他跟进占用该分钟，请重新选择时间')
      }
    }
    let watch: FileWatch | undefined
    if (request.filePath !== undefined) {
      const path = request.filePath.trim()
      if (request.taskId || !path || path.length > 1000 || /[\\:\x00-\x1f]/.test(path)
        || path.split('/').some(part => !part || part === '.' || part === '..')) throw new Error('请使用项目已绑定工作区内的文件相对路径')
      const binding = getOwnerRuntimeBinding(project.id)
      const policy = binding && getProjectFileChangePolicy(project.id, binding.workspaceId)
      if (!binding || !policy || !delegation.delegation.autonomousExecution) throw new Error('请先给项目绑定工作区、开启文件变化授权并确认自主执行范围')
      const previous = old && fileWatch(old)
      const sameSource = previous?.path === path && previous.workspaceId === binding.workspaceId
        && previous.bindingRevision === binding.revision && previous.policyRevision === policy.revision
      watch = { path, workspaceId: binding.workspaceId, bindingRevision: binding.revision, policyRevision: policy.revision,
        since: sameSource && previous ? previous.since : now }
    }
    const watchJson = watch ? JSON.stringify(watch) : null
    if (old) {
      db.prepare("UPDATE project_owner_followups SET due_at=?, check_text=?, goal_revision=?, plan_revision=?, delegation_id=?, file_watch_json=?, watch_execution_id=?, revision=revision+1, last_request_id=? WHERE id=?")
        .run(request.dueAt, request.check.trim(), goal.revision, plan?.revision ?? 0, delegation.delegation.id, watchJson,
          watch ? null : old.watch_execution_id, request.requestId, id)
    } else {
      db.prepare(`INSERT INTO project_owner_followups (id,project_id,subject_key,goal_revision,plan_revision,delegation_id,due_at,check_text,remaining,state,file_watch_json,last_request_id)
        VALUES (?,?,?,?,?,?,?,?,0,'scheduled',?,?)`)
        .run(id, project.id, request.taskId ?? '', goal.revision, plan?.revision ?? 0, delegation.delegation.id, request.dueAt, request.check.trim(), watchJson, request.requestId)
    }
    saved = read(project.id, id)
    if (saved) appendOwnerManagementMessage({
      projectId: project.id, taskId: request.taskId, eventId: `owner-followup-saved:${id}:${saved.revision}`,
      role: 'assistant', kind: 'reply',
      content: watch
        ? `已${old ? '更新' : '安排'}持续跟进：等待 ${watch.path}。收到可读版本后在原目标和授权内续跑；如果到 ${new Date(request.dueAt).toLocaleString()} 仍未收到，将提醒你。改变目标、超出预算或对外发布仍需批准。`
        : `已${old ? '更新' : '安排'}跟进：${new Date(request.dueAt).toLocaleString()} 核对 ${request.check.trim()}。`,
    })
  })()
  if (!saved) throw new Error("跟进保存后无法读取")
  if (replay) return view(saved)
  if (request.rememberTime) {
    const time = new Date(request.dueAt)
    try { writeJsonFileAtomic(followUpPreferencesPath(), { time: `${String(time.getHours()).padStart(2, '0')}:${String(time.getMinutes()).padStart(2, '0')}` }) }
    catch (error) { console.warn('[Owner跟进] 无法保存提醒时间偏好', error) }
  }
  requestOwnerManagementChanged({ projectId: request.projectId }, () => true)
  requestOwnerManagementWake(request.projectId)
  return view(saved)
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
    if (db.prepare("SELECT 1 FROM project_owner_followups WHERE project_id=? AND subject_key=? AND (state='queued' OR (state='scheduled' AND last_request_id IS NOT NULL))").get(input.projectId, row.subject_key)) return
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

/** 只读项目日程，含任务级跟进。不要在渲染时调用对账或派发。 */
export function activeProjectFollowUps(projectId: string): OwnerScheduledFollowUp[] {
  return (getProjectDb().prepare(`SELECT * FROM project_owner_followups WHERE project_id=?
    AND state IN ('scheduled','queued') ORDER BY due_at, rowid`).all(projectId) as FollowUpRow[]).map(view)
}

export function getNextOwnerProjectFollowUp(projectId: string): OwnerScheduledFollowUp | undefined {
  const row = getProjectDb().prepare(`SELECT * FROM project_owner_followups
    WHERE project_id=? AND state IN ('scheduled','queued')
    ORDER BY (state='queued') DESC, due_at, rowid LIMIT 1`).get(projectId) as FollowUpRow | undefined
  if (!row) return undefined
  const delegation = getProjectDb().prepare(`SELECT CASE WHEN json_valid(payload) THEN json_extract(payload, '$.expiresAt') END AS expiry
    FROM project_owner_management_delegations WHERE id=? AND project_id=?`).get(row.delegation_id, projectId) as { expiry?: number } | undefined
  return { ...view(row), authorizationUntil: Number.isSafeInteger(delegation?.expiry) ? delegation!.expiry : 0 }
}

export function nextOwnerScheduledFollowUp(projectId: string): number {
  // 到期时间只用于唤醒。是否仍有授权由对账时的完整范围校验决定。
  const row = getProjectDb().prepare(`
    SELECT MIN(f.due_at) AS dueAt,
           MIN(CASE WHEN json_valid(d.payload) THEN json_extract(d.payload, '$.expiresAt') END) AS expiresAt
    FROM project_owner_followups f
    LEFT JOIN project_owner_management_delegations d ON d.id=f.delegation_id AND d.project_id=f.project_id
    WHERE f.project_id=? AND f.state='scheduled'
  `).get(projectId) as { dueAt: number | null; expiresAt: unknown }
  const expiresAt = typeof row.expiresAt === 'number' && Number.isSafeInteger(row.expiresAt) ? row.expiresAt : Infinity
  return Math.min(row.dueAt ?? Infinity, expiresAt)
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

function hasCurrentFileScope(row: FollowUpRow, watch: FileWatch): boolean {
  const projectId = row.project_id
  const binding = getOwnerRuntimeBinding(projectId)
  return hasCurrentScope(row) && getOwnerManagementDelegation(projectId).delegation?.autonomousExecution === true
    && binding?.workspaceId === watch.workspaceId && binding.revision === watch.bindingRevision
    && getProjectFileChangePolicy(projectId, watch.workspaceId)?.revision === watch.policyRevision
}

export function reconcileOwnerScheduledFollowUps(projectId: string, now = Date.now()): void {
  const db = getProjectDb()
  const pending = db.prepare("SELECT * FROM project_owner_followups WHERE project_id=? AND state IN ('scheduled','queued')").all(projectId) as FollowUpRow[]
  if (!pending.length || getOwnerManager(projectId)?.status !== 'active') return
  for (const row of pending) {
    const watch = fileWatch(row)
    if (watch) {
      if (!hasCurrentFileScope(row, watch)) {
        const authorization = getOwnerManagementDelegation(projectId, row.subject_key || undefined)
        completeOwnerScheduledFollowUp(projectId, row.id, 'skipped', authorization.state === 'expired'
          ? '管理授权已到期，已停止等待文件。本次没有发送模型请求。已保存的资料和跟进记录仍可查看。'
          : '目标、方案、工作区或文件跟进授权已变化。原跟进已停止，请核对后重新安排。')
        continue
      }
      if (row.due_at <= now) completeOwnerScheduledFollowUp(projectId, row.id, 'skipped', `已到提醒时间，尚未收到可用于续跑的 ${watch.path}。原资料、任务和授权记录已保留。`)
      continue
    }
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

export function cancelOwnerScheduledFollowUp(projectId: string, id: string, expectedRevision?: number): void {
  const db = getProjectDb()
  db.transaction(() => {
    const row = read(projectId, id)
    if (!row || (row.state !== 'queued' && row.state !== 'scheduled')) throw new Error('此跟进已结束或不可用')
    if (expectedRevision !== undefined && (row.revision ?? 1) !== expectedRevision) throw new Error('跟进已更新，请核对当前内容后再取消')
    if (row.message_id && readFollowUpRun(projectId, row.message_id)?.admitted) {
      throw new Error('Owner 已开始核对，不能取消本轮跟进')
    }
    db.prepare("UPDATE project_owner_followups SET state='cancelled', revision=revision+1 WHERE project_id=? AND id=?").run(projectId, id)
    if (row.last_request_id) appendOwnerManagementMessage({ projectId, taskId: row.subject_key || undefined,
      eventId: 'owner-followup-cancelled:' + id, role: 'assistant', kind: 'reply', content: '已取消这条跟进。已保存的项目资料和此前的记录仍可查看。' })
  })()
  requestOwnerManagementChanged({ projectId }, () => true)
  requestOwnerManagementWake(projectId)
}

/** 文件读取可耗时。交接时重新验证跟进版本、工作区、范围和当前授权。 */
export async function handleOwnerFollowUpFile(projectId: string, observationId: string): Promise<boolean> {
  const db = getProjectDb()
  const row = db.prepare("SELECT * FROM project_owner_followups WHERE project_id=? AND subject_key='' AND state='scheduled' AND file_watch_json IS NOT NULL")
    .get(projectId) as FollowUpRow | undefined
  const watch = row && fileWatch(row)
  if (!row || !watch) return false
  const { getAuthorizedProjectFileChangeObservation } = await import('./project-file-change-observations')
  const { getAgentWorkspace } = await import('./agent-workspace-manager')
  const manager = getOwnerManager(projectId)
  const root = getAgentWorkspace(watch.workspaceId)?.rootPath
  if (!manager || manager.status !== 'active' || !root) return false
  const isCurrent = () => {
    const current = read(projectId, row.id)
    const observation = getAuthorizedProjectFileChangeObservation(projectId, observationId)
    return current?.state === 'scheduled' && current.revision === row.revision && current.due_at > Date.now()
      && getOwnerManager(projectId)?.status === 'active' && hasCurrentFileScope(current, watch)
      && getAgentWorkspace(watch.workspaceId)?.rootPath === root
      && observation?.workspaceId === watch.workspaceId && observation.observedAt >= watch.since
      && observation.changes.some(change => change.path === watch.path && ['added', 'modified', 'renamed'].includes(change.kind))
  }
  if (!isCurrent()) return false
  const { withOwnerImportedFiles } = await import('./project-owner-message-files')
  const { answerOwnerManagementQuestion, listOwnerManagementQuestions } = await import('./project-owner-management-questions')
  const { readOwnerAwaitedFileWait } = await import('./project-owner-awaited-file')
  const { sendOwnerManagementMessage } = await import('./project-owner-management-conversation')
  return withOwnerImportedFiles(manager.conversationId, { referenced: { root, path: watch.path } }, files => {
    let consumed = false
    db.transaction(() => {
      if (!isCurrent() || !files.files.some(file => file.excerpts.length > 0)) return
      const questions = listOwnerManagementQuestions(projectId)
      const wait = readOwnerAwaitedFileWait(projectId, questions)
      const question = wait?.path === watch.path ? questions.find(item => item.id === wait.questionId) : undefined
      if (question) {
        const questionKey = question.questions[0]!.key
        answerOwnerManagementQuestion({
          projectId, questionId: question.id, requestId: `followup-file:${row.id}`,
          expectedGoalRevision: question.goalRevision, expectedContextFingerprint: question.contextFingerprint, answers: { [questionKey]: '' },
        }, { ...files, questionKey, observationId })
      } else {
        sendOwnerManagementMessage({
          projectId, conversationId: manager.conversationId, requestId: `followup-file:${row.id}`,
          expectedGoalRevision: row.goal_revision,
          content: `按我在项目里确认的持续跟进，已收到文件 ${watch.path}。请使用这次固定版本，在原目标和授权内继续。跟进要求：${row.check_text.slice(0, 2400)}`,
        }, files)
      }
      db.prepare("UPDATE project_owner_followups SET state='completed',revision=revision+1 WHERE id=?").run(row.id)
      appendOwnerManagementMessage({ projectId, eventId: 'owner-followup-reviewed:' + row.id,
        role: 'assistant', kind: 'management_progress', content: `已收到并保存 ${watch.path}。已交回 Owner 按原授权处理。` })
      consumed = true
    })()
    return { result: consumed, retained: consumed }
  })
}
