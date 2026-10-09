/** Owner命令启动链：claim单事务+handoff intent+启动回执；独立链不经tryStartExecution。 */
import type { AgentExecution } from './project-types'
import * as store from './project-sqlite-store'
import { admitOwnerExecutionGateSession } from './project-owner-execution-gates'
import { getOwnerExecutionRevalidation } from './project-owner-execution-revalidation'
import { ownerExecutionHash, parseOwnerExecutionSubject } from './project-owner-execution-source'

function assertOwnerCommandStartRecordLocked(executionId: string, commandId: string, expectedRevalidationRevision: number, sessionId: string, now: number): void {
  const database = store.getProjectDb()
  const execution = store.getAgentExecution(executionId)
  const command = database.prepare('SELECT * FROM project_owner_execution_commands WHERE id=? AND project_id=?').get(commandId, execution?.projectId ?? '') as { grant_id: string; execution_id: string | null; state: string; source_task_id: string; employee_id: string } | undefined
  if (!execution || !execution.ownerCommandId || execution.ownerCommandId !== commandId || !command
    || command.execution_id !== executionId || !['queued', 'running'].includes(command.state)) {
    throw new Error('Owner启动归属或命令状态无法核验')
  }
  const grant = database.prepare('SELECT * FROM project_owner_execution_grants WHERE id=? AND project_id=?').get(command.grant_id, execution.projectId) as { state: string; revalidation_id: string; revalidation_revision: number; revalidation_integrity_hash: string; materialization_id: string; materialization_integrity_hash: string } | undefined
  if (!grant || grant.state !== 'active') throw new Error('Owner启动授权不存在或非活动')
  // 用grant冻结的上游三元组精确比对v2记录；expectedRevalidationRevision<=0时跳过revision数值校验（handoff intent场景）。
  const viewAny = getOwnerExecutionRevalidation(parseOwnerExecutionSubject({ projectId: execution.projectId }))
  if (viewAny.status !== 'current' || !viewAny.revalidation) throw new Error('Owner启动来源非current')
  const record = viewAny.revalidation
  if ((expectedRevalidationRevision > 0 && record.revision !== expectedRevalidationRevision) || record.id !== grant.revalidation_id
    || record.integrityHash !== grant.revalidation_integrity_hash
    || record.source.materialization.id !== grant.materialization_id
    || record.source.materialization.integrityHash !== grant.materialization_integrity_hash) {
    throw new Error('Owner启动冻结引用与当前v2不一致，请重新确认')
  }
  if (execution.agentId !== command.employee_id || execution.entityId !== command.source_task_id) throw new Error('Owner启动执行与命令不匹配')
  const frozenEmployee = record.source.executor.id === command.employee_id ? record.source.executor
    : record.source.reviewer.id === command.employee_id ? record.source.reviewer : null
  const employee = store.getAgentEmployee(command.employee_id)
  if (!frozenEmployee || !employee?.enabled
    || ownerExecutionHash({ id: employee.id, enabled: employee.enabled, name: employee.name, role: employee.role, executionProfile: employee.executionProfile, runtime: employee.runtime, permissionMode: employee.permissionMode, workspaceId: employee.workspaceId, workspaceIds: employee.workspaceIds, channelId: employee.channelId, modelId: employee.modelId, workflowId: employee.workflowId, systemPrompt: employee.systemPrompt, skills: employee.skills, capabilityVersions: store.getActiveAgentEmployeeCapabilityVersions(employee.id, record.source.workspaceId) }) !== frozenEmployee.configurationHash) {
    throw new Error('Owner启动员工配置与已确认版本不一致，请重新验证')
  }
}
export function claimOwnerCommandStart(executionId: string, commandId: string, expectedRevalidationRevision: number, sessionId: string, now = Date.now()): { execution: AgentExecution } {
  if (!Number.isSafeInteger(now) || now < 0) throw new Error('Owner启动时钟无效')
  if (!sessionId?.trim()) throw new Error('Owner启动会话无效')
  if (store.getProjectDb().isTransactionActive()) throw new Error('Owner启动认领不得嵌套未提交事务')
  const execution = store.getAgentExecution(executionId)
  if (!execution?.ownerCommandId || execution.ownerCommandId !== commandId) throw new Error('Owner执行归属或排队状态无法核验')
  const database = store.getProjectDb()
  let result: { execution: AgentExecution } | undefined
  database.transaction(() => {
    assertOwnerCommandStartRecordLocked(executionId, commandId, expectedRevalidationRevision, sessionId, now)
    const claimedExecution = database.prepare("UPDATE agent_executions SET status='running', session_id=?, last_heartbeat_at=? WHERE id=? AND owner_command_id=? AND status='queued' AND session_id=''").run(sessionId, now, executionId, commandId)
    const claimedCommand = database.prepare("UPDATE project_owner_execution_commands SET state='running', updated_at=? WHERE id=? AND execution_id=? AND state='queued'").run(now, commandId, executionId)
    if (claimedExecution.changes !== 1 || claimedCommand.changes !== 1) throw new Error('Owner启动认领状态已变化')
    database.prepare('INSERT INTO project_owner_execution_start_attempts(execution_id,command_id,project_id,session_id,claimed_at) VALUES(?,?,?,?,?)').run(executionId, commandId, execution.projectId, sessionId, now)
    const current = store.getAgentExecution(executionId)
    if (!current || current.status !== 'running' || current.sessionId !== sessionId) throw new Error('Owner启动认领回读失败')
    result = { execution: current }
  })()
  if (!result!) throw new Error('Owner启动认领未完成')
  return result!
}
export function recordOwnerCommandHandoffIntent(executionId: string, commandId: string, sessionId: string, now = Date.now()): void {
  if (!Number.isSafeInteger(now) || now < 0) throw new Error('Owner交接时钟无效')
  const database = store.getProjectDb()
  database.transaction(() => {
    const execution = store.getAgentExecution(executionId)
    const attempt = database.prepare('SELECT session_id FROM project_owner_execution_start_attempts WHERE execution_id=? AND command_id=?').get(executionId, commandId) as { session_id: string } | undefined
    if (!execution || execution.status !== 'running' || execution.ownerCommandId !== commandId || execution.sessionId !== sessionId || attempt?.session_id !== sessionId) {
      throw new Error('Owner交接意向会话与已认领执行不匹配')
    }
    assertOwnerCommandStartRecordLocked(executionId, commandId, 0, sessionId, now)
    const updated = database.prepare('UPDATE project_owner_execution_start_attempts SET handoff_intent_at=? WHERE execution_id=? AND command_id=? AND session_id=? AND handoff_intent_at IS NULL AND claimed_at<=?').run(now, executionId, commandId, sessionId, now)
    if (updated.changes !== 1) throw new Error('Owner交接意向状态已变化')
  })()
}
/** Runtime首条消息=启动事实成立；回执失败仅告警不中断（镜像pilot语义）。 */
export function recordOwnerRuntimeStarted(executionId: string, commandId: string, projectId: string, sessionId: string, runnerName: string, startedAt: number, processId: number | null, now = Date.now()): void {
  if (!Number.isSafeInteger(startedAt) || startedAt < 0 || !Number.isSafeInteger(now) || now < startedAt
    || !runnerName?.trim() || (processId !== null && (!Number.isSafeInteger(processId) || processId <= 0))) {
    throw new Error('Owner启动回执字段无效')
  }
  const database = store.getProjectDb()
  database.transaction(() => {
    const execution = store.getAgentExecution(executionId)
    const command = database.prepare('SELECT project_id, execution_id, state FROM project_owner_execution_commands WHERE id=?').get(commandId) as { project_id: string; execution_id: string; state: string } | undefined
    const attempt = database.prepare('SELECT project_id, session_id, claimed_at, handoff_intent_at FROM project_owner_execution_start_attempts WHERE execution_id=? AND command_id=?').get(executionId, commandId) as { project_id: string; session_id: string; claimed_at: number; handoff_intent_at: number | null } | undefined
    if (!execution || execution.ownerCommandId !== commandId || execution.projectId !== projectId || execution.sessionId !== sessionId || execution.status !== 'running'
      || !command || command.project_id !== projectId || command.execution_id !== executionId || command.state !== 'running'
      || !attempt || attempt.project_id !== projectId || attempt.session_id !== sessionId || attempt.handoff_intent_at === null
      || attempt.claimed_at > attempt.handoff_intent_at || attempt.handoff_intent_at > startedAt || startedAt > now) {
      throw new Error('Owner启动回执与已认领交接记录不匹配')
    }
    database.prepare('INSERT INTO project_owner_execution_start_receipts(execution_id,command_id,project_id,session_id,runner_name,process_id,started_at,received_at) VALUES(?,?,?,?,?,?,?,?)').run(executionId, commandId, projectId, sessionId, runnerName.trim(), processId, startedAt, now)
  })()
}
export function isOwnerStartProven(executionId: string, commandId: string): boolean {
  return Boolean(store.getProjectDb().prepare('SELECT 1 FROM project_owner_execution_start_receipts WHERE execution_id=? AND command_id=?').get(executionId, commandId))
}
/** claim后调Runtime前：准入gate session（兑现"仅供未来claim链调用"注释）。 */
export function admitOwnerGateForClaim(executionId: string, sessionId: string): void {
  admitOwnerExecutionGateSession(executionId, sessionId)
}
