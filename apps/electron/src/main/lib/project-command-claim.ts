import { getAgentExecution, getProjectDb } from './project-sqlite-store'

type Lane = 'owner' | 'pilot'

/** 两条调度路径共用一个事务内的认领点。原命令、执行和启动凭证共同提交，不新增第二份租约。 */
export function claimProjectCommand(lane: Lane, executionId: string, commandId: string, sessionId: string, now: number): void {
  const db = getProjectDb()
  if (!db.isTransactionActive() || !sessionId.trim()) throw new Error('缺少启动事务或会话')
  const execution = getAgentExecution(executionId)
  if (!execution || execution.entityType !== 'task' || execution.status !== 'queued' || execution.sessionId ||
    !db.prepare('SELECT 1 FROM projects WHERE id=? AND archived_at IS NULL').get(execution.projectId)) {
    throw new Error('项目已归档或执行已失效')
  }
  const { projectId, entityId } = execution
  const [own, other] = lane === 'owner' ? ['owner', 'pilot'] : ['pilot', 'owner']
  const prefix = lane === 'owner' ? 'project_owner_execution' : 'pilot'
  const attempts = lane === 'owner' ? 'project_owner_execution_start_attempts' : 'pilot_runtime_start_attempts'
  const rival = lane === 'owner' ? 'pilot_commands' : 'project_owner_execution_commands'
  // 旧路径留下的未知或在途记录只能先核账。不同任务的正常并行不互斥。
  const conflict = db.prepare(`SELECT 1 FROM ${rival}
    WHERE project_id=? AND source_task_id=? AND state IN ('reserved','queued','running','needs_reconcile') LIMIT 1`)
    .get(projectId, entityId)
  const occupied = db.prepare(`SELECT 1 FROM agent_executions WHERE id<>? AND (
    (session_id=? AND (project_id=? OR ${other}_command_id IS NOT NULL))
    OR (project_id=? AND entity_type='task' AND entity_id=? AND status='running')) LIMIT 1`)
    .get(executionId, sessionId, projectId, projectId, entityId)
  if (conflict || occupied) throw new Error('任务或会话已有其他领取记录，请先核账')
  const claimed = db.prepare(`UPDATE agent_executions SET status='running', session_id=?, last_heartbeat_at=?
    WHERE id=? AND ${own}_command_id=? AND ${other}_command_id IS NULL AND status='queued' AND session_id=''`)
    .run(sessionId, now, executionId, commandId)
  const command = db.prepare(`UPDATE ${prefix}_commands SET state='running', updated_at=?
    WHERE id=? AND execution_id=? AND project_id=? AND source_task_id=? AND state='queued'`)
    .run(now, commandId, executionId, projectId, entityId)
  if (claimed.changes !== 1 || command.changes !== 1) throw new Error('启动认领状态已变化')
  db.prepare(`INSERT INTO ${attempts}(execution_id,command_id,project_id,session_id,claimed_at) VALUES(?,?,?,?,?)`)
    .run(executionId, commandId, projectId, sessionId, now)
}
