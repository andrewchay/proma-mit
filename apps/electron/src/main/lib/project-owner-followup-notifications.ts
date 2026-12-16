import type { OwnerManagementMessage, SystemNotificationInput } from '@gravitas/shared'
import { onOwnerManagementChanged } from './project-owner-management-events'
import { getProject, getProjectDb } from './project-sqlite-store'

interface FollowUpNotice {
  message_id: string
  project_id: string
  task_id: string | null
  outcome: 'reviewed' | 'skipped'
}

const RETRY_DELAYS = [15_000, 60_000]

/** 与对话结果同一事务。已有历史消息不会在升级后补发。 */
export function enqueueOwnerFollowUpNotice(message: OwnerManagementMessage): void {
  const outcome = message.eventId.startsWith('owner-followup-reviewed:') ? 'reviewed'
    : message.eventId.startsWith('owner-followup-skipped:') ? 'skipped' : undefined
  if (!outcome) return
  getProjectDb().prepare(`INSERT OR IGNORE INTO project_owner_followup_notifications
    (message_id, project_id, task_id, outcome, state, next_at) VALUES (?, ?, ?, ?, 'pending', ?)`)
    .run(message.id, message.projectId, message.taskId ?? null, outcome, message.createdAt)
}

type Deliver = (input: SystemNotificationInput) => 'submitted' | 'suppressed' | 'failed'

export function drainOwnerFollowUpNotices(deliver: Deliver, now = Date.now()): void {
  const db = getProjectDb()
  const due = db.prepare(`SELECT message_id, project_id, task_id, outcome, attempts FROM project_owner_followup_notifications
    WHERE state='pending' AND next_at<=? ORDER BY next_at, rowid LIMIT 20`).all(now) as Array<FollowUpNotice & { attempts: number }>
  for (const row of due) {
    if (!db.prepare("UPDATE project_owner_followup_notifications SET state='sending', attempts=attempts+1 WHERE message_id=? AND state='pending'").run(row.message_id).changes) continue
    const project = getProject(row.project_id)
    // 没有系统回执时只能记录“已提交”；进程在提交期间退出则保留未知发送记录。
    let result: ReturnType<Deliver> | 'unknown' = 'suppressed'
    if (project && project.archivedAt == null) {
      try {
        result = deliver({
          title: row.outcome === 'reviewed' ? 'Owner 已完成跟进核对' : 'Owner 跟进未完成',
          body: '在项目对话中查看核对结果。',
          force: true,
          callbackId: 'owner-followup:' + JSON.stringify([row.project_id, row.task_id, row.message_id]),
        })
      } catch (cause) {
        result = 'unknown'
        console.warn('[Owner通知] 无法确认系统通知是否已提交', cause)
      }
    }
    const delay = result === 'failed' ? RETRY_DELAYS[row.attempts] : undefined
    db.prepare("UPDATE project_owner_followup_notifications SET state=?, next_at=? WHERE message_id=? AND state='sending'")
      .run(delay === undefined ? result : 'pending', now + (delay ?? 0), row.message_id)
  }
}

export function startOwnerFollowUpNoticeDelivery(deliver: Deliver): () => void {
  const db = getProjectDb()
  db.prepare("UPDATE project_owner_followup_notifications SET state='unknown' WHERE state='sending'").run()
  const drain = () => {
    try { drainOwnerFollowUpNotices(deliver) }
    catch (cause) { console.warn('[Owner通知] 核对跟进通知失败', cause) }
  }
  const unsubscribe = onOwnerManagementChanged(change => { if (change.messageId) drain() })
  const timer = setInterval(drain, RETRY_DELAYS[0])
  timer.unref()
  drain()
  return () => { unsubscribe(); clearInterval(timer) }
}
