/** Owner命令账本API（Stage B）：ack→reserve/queue；运行仅由独立显式dispatcher触发。 */
import { randomUUID } from 'node:crypto'
import type { OwnerExecutionCommandAckPreview, OwnerExecutionCommandRole, OwnerExecutionCommandView, ProjectOwnerGoalSubject } from '@gravitas/shared'
import type { Task } from './project-types'
import * as store from './project-sqlite-store'
import { assertLocalActorEnabled } from './project-owner-plan-service'
import { getOwnerExecutionRevalidation, parseOwnerExecutionRevalidationInput } from './project-owner-execution-revalidation'
import { getOwnerTaskMaterializationRecord, ownerTaskSpecificationHash } from './project-owner-task-materialization'
import { getOwnerExecutionGrant } from './project-owner-execution-grant-issue'
import { OwnerExecutionPreparationConflictError, ownerExecutionHash, ownerExecutionObject, parseOwnerExecutionSubject } from './project-owner-execution-source'

function fail(message: string): never {
  if (/已更新|已变化|已过期|指纹|版本|已存在|漂移|不足|超出|占用/.test(message)) throw new OwnerExecutionPreparationConflictError(`Owner命令：${message}`)
  throw new Error(`Owner命令：${message}`)
}
export function hashOwnerCommandSource(input: { taskId: string; taskSpecificationHash: string; linkIntegrityHash: string; dependencies: Array<{ id: string; dependsOnTaskId: string; type: string }> }): string {
  return ownerExecutionHash({ taskId: input.taskId, taskSpecificationHash: input.taskSpecificationHash, linkIntegrityHash: input.linkIntegrityHash, dependencies: input.dependencies.map(edge => ({ id: edge.id, dependsOnTaskId: edge.dependsOnTaskId })) })
}
interface CommandRow { id: string; project_id: string; grant_id: string; idempotency_key: string; source_task_id: string; source_step_link_id: string; source_version: number; source_hash: string; employee_id: string; role: string; rework_ordinal: number; reserved_cost_micros: number; actual_cost_micros: number | null; usage_evidence: string | null; usage_record_key: string | null; state: string; execution_id: string | null; ack_fingerprint: string; created_at: number; updated_at: number }
interface AckInput { grantId: string; taskId: string; role: OwnerExecutionCommandRole; reworkOrdinal: number; expectedRevalidationRevision: number }
function parseAckInput(raw: unknown): AckInput {
  const value = ownerExecutionObject(raw, ['grantId', 'taskId', 'role', 'reworkOrdinal', 'expectedRevalidationRevision'])
  for (const key of ['grantId', 'taskId'] as const) if (typeof value[key] !== 'string' || !value[key].trim()) fail('参数无效')
  if (value.role !== 'executor' && value.role !== 'reviewer') fail('角色无效')
  for (const key of ['reworkOrdinal', 'expectedRevalidationRevision'] as const) if (!Number.isSafeInteger(value[key]) || Number(value[key]) < 0) fail('版本或返工轮次无效')
  return value as unknown as AckInput
}
/** 权威链重建：不信任传入；漂移即拒。返回frozen锚与派生预留。 */
function resolveCommandChain(subject: ProjectOwnerGoalSubject, input: AckInput): { task: Task; linkId: string; sourceHash: string; sourceVersion: number; derivedReservationMicros: number; remainingCostMicros: number; remainingRuns: number; dispatchMode: 'manual' | 'autonomous'; record: NonNullable<ReturnType<typeof getOwnerExecutionRevalidation>['revalidation']> } {
  const view = getOwnerExecutionRevalidation(subject)
  if (view.status !== 'current' || !view.revalidation) fail(`重验证来源非current（${view.status}）`)
  const record = view.revalidation
  if (record.revision !== input.expectedRevalidationRevision) fail('重验证版本已更新')
  const grant = store.getProjectDb().prepare("SELECT * FROM project_owner_execution_grants WHERE id=? AND state='active' AND expires_at>?").get(input.grantId, Date.now()) as Record<string, unknown> | undefined
  if (!grant || grant.project_id !== subject.projectId || grant.revalidation_id !== record.id || grant.revalidation_integrity_hash !== record.integrityHash || grant.materialization_id !== record.source.materialization.id || grant.materialization_integrity_hash !== record.source.materialization.integrityHash) fail('授权与v2来源不一致或已失效')
  const dispatchMode = grant.dispatch_mode === 'autonomous' ? 'autonomous' : grant.dispatch_mode === 'manual' || grant.dispatch_mode === undefined ? 'manual' : fail('授权派发模式无效')
  const expectedEmployee = input.role === 'executor' ? record.source.executor.id : record.source.reviewer.id
  const employee = store.getAgentEmployee(expectedEmployee)
  if (!employee?.enabled) fail('冻结员工已停用')
  const frozenEmployee = input.role === 'executor' ? record.source.executor : record.source.reviewer
  if (ownerExecutionHash({ id: employee.id, enabled: employee.enabled, name: employee.name, role: employee.role, executionProfile: employee.executionProfile, runtime: employee.runtime, permissionMode: employee.permissionMode, workspaceId: employee.workspaceId, workspaceIds: employee.workspaceIds, channelId: employee.channelId, modelId: employee.modelId, workflowId: employee.workflowId, systemPrompt: employee.systemPrompt, skills: employee.skills, capabilityVersions: store.getActiveAgentEmployeeCapabilityVersions(employee.id, record.source.workspaceId) }) !== frozenEmployee.configurationHash) fail('员工配置已漂移，请重新验证')
  if (input.reworkOrdinal > (grant.max_rework as number)) fail('返工次数超出授权')
  const task = store.getTask(input.taskId)
  if (!task || task.projectId !== subject.projectId || !task.ownerStepLinkId) fail('任务不属于当前主体或无Owner标记')
  if (task.status !== 'paused') fail('Owner命令只允许针对仍处于暂停状态的冻结Task排队')
  const linkRow = store.getProjectDb().prepare('SELECT id, materialization_id, integrity_hash, payload FROM project_owner_task_step_links WHERE id=? AND task_id=?').get(task.ownerStepLinkId, task.id) as { id: string; materialization_id: string; integrity_hash: string; payload: string } | undefined
  if (!linkRow || linkRow.materialization_id !== record.source.materialization.id) fail('步骤关联与v2来源不一致')
  const linkFrozen = JSON.parse(linkRow.payload) as { taskSpecificationHash?: string }
  if (ownerTaskSpecificationHash(task) !== linkFrozen.taskSpecificationHash) fail('任务规格已漂移')
  const deps = store.listTaskDependencies(subject.projectId).filter(edge => edge.taskId === task.id || edge.dependsOnTaskId === task.id).map(({ id, taskId, dependsOnTaskId, type }) => ({ id, taskId, dependsOnTaskId, type }))
  const frozenTask = record.source.tasks.find(item => item.taskId === task.id)
  if (!frozenTask || ownerExecutionHash(deps.slice().sort((a, b) => a.id.localeCompare(b.id))) !== ownerExecutionHash(frozenTask.dependencies.slice().sort((a, b) => a.id.localeCompare(b.id)))) fail('依赖集合与v2冻结不一致')
  const sourceHash = hashOwnerCommandSource({ taskId: task.id, taskSpecificationHash: linkFrozen.taskSpecificationHash ?? '', linkIntegrityHash: linkRow.integrity_hash, dependencies: deps })
  if (input.reworkOrdinal === 0 && input.role === 'reviewer') {
    const settled = store.getProjectDb().prepare("SELECT 1 FROM project_owner_execution_commands WHERE grant_id=? AND source_task_id=? AND source_step_link_id=? AND role='executor' AND state='settled' LIMIT 1").get(input.grantId, task.id, task.ownerStepLinkId)
    if (!settled) fail('评审前置不满足：同任务同步骤无已结算执行命令')
  }
  if (store.listTaskBlockers(subject.projectId).some(blocker => blocker.taskId === task.id)) fail('任务依赖尚未解除')
  const activeCommand = store.getProjectDb().prepare("SELECT id FROM project_owner_execution_commands WHERE project_id=? AND source_task_id=? AND role=? AND state IN ('reserved','queued','running','needs_reconcile') LIMIT 1").get(subject.projectId, task.id, input.role)
  if (activeCommand) fail('任务已有未结命令')
  const usage = store.getProjectDb().prepare(`SELECT COALESCE(SUM(CASE WHEN state = 'released' THEN 0 ELSE 1 END), 0) AS runs, COALESCE(SUM(CASE WHEN state = 'released' THEN 0 WHEN state = 'settled' AND actual_cost_micros IS NOT NULL THEN actual_cost_micros WHEN actual_cost_micros > reserved_cost_micros THEN actual_cost_micros ELSE reserved_cost_micros END), 0) AS committed FROM project_owner_execution_commands WHERE grant_id = ?`).get(input.grantId) as { runs: number; committed: number }
  const remainingCostMicros = (grant.max_cost_micros as number) - usage.committed
  const remainingRuns = (grant.max_runs as number) - usage.runs
  const derivedReservationMicros = Math.ceil(remainingCostMicros / remainingRuns)
  if (usage.runs >= (grant.max_runs as number) || remainingCostMicros <= 0 || derivedReservationMicros <= 0) fail('费用或次数额度不足')
  return { task, linkId: linkRow.id, sourceHash, sourceVersion: record.source.materialization.revision, derivedReservationMicros, remainingCostMicros, remainingRuns, dispatchMode, record }
}
// 执行提示由已核验任务来源构造，调用方不能覆盖冻结任务规格。
function buildOwnerCommandPrompt(task: Task, role: OwnerExecutionCommandRole, reworkOrdinal: number): string {
  const roleInstruction = role === 'executor'
    ? '请完成下述任务，给出可核验的结果摘要与依据；不要自行修改项目任务状态、创建交付验收或启动其他员工。'
    : '请对执行结果进行独立技术评审，明确对照任务描述与验收标准给出通过或返工建议；不要自行修改项目任务状态、创建交付验收或启动其他员工。'
  return [
    `Owner业务任务；角色=${role === 'executor' ? 'executor' : 'reviewer'}；返工轮次=${reworkOrdinal}。`,
    `任务：${task.title}`,
    `任务描述：${task.description}`,
    roleInstruction,
  ].join('\n\n')
}
// 员工角色绑定由resolveCommandChain内expectedEmployee校验保证（输入无employeeId字段，防止任意员工注入）。
function buildCommandAckPreview(subject: ProjectOwnerGoalSubject, input: AckInput, expectedMode: 'manual' | 'autonomous'): OwnerExecutionCommandAckPreview {
  const chain = resolveCommandChain(subject, input)
  if (chain.dispatchMode !== expectedMode) fail(expectedMode === 'manual' ? '自主授权命令只能由主进程调度器消费' : '命令不属于自主授权模式')
  const grantApprovalRow = store.getProjectDb().prepare('SELECT approval_fingerprint FROM project_owner_execution_grants WHERE id=?').get(input.grantId) as { approval_fingerprint: string } | undefined
  if (!grantApprovalRow) fail('授权不存在或已失效')
  const ackFingerprint = ownerExecutionHash({ grantApproval: grantApprovalRow.approval_fingerprint, sourceHash: chain.sourceHash, role: input.role, reworkOrdinal: input.reworkOrdinal, derivedReservationMicros: chain.derivedReservationMicros })
  return { ...subject, grantId: input.grantId, taskId: input.taskId, stepLinkId: chain.linkId, role: input.role, reworkOrdinal: input.reworkOrdinal, sourceVersion: chain.sourceVersion, sourceHash: chain.sourceHash, derivedReservationMicros: chain.derivedReservationMicros, remainingCostMicros: chain.remainingCostMicros, remainingRuns: chain.remainingRuns, expiresAt: chain.record.source.budget.expiresAt, blockers: [], ackFingerprint }
}
export function previewOwnerExecutionCommandAck(rawSubject: unknown, rawInput: unknown): OwnerExecutionCommandAckPreview {
  assertLocalActorEnabled()
  return buildCommandAckPreview(parseOwnerExecutionSubject(rawSubject), parseAckInput(rawInput), 'manual')
}
export function acknowledgeOwnerExecutionCommand(rawSubject: unknown, rawRequest: unknown): { ok: true } {
  assertLocalActorEnabled()
  const subject = parseOwnerExecutionSubject(rawSubject)
  const value = ownerExecutionObject(rawRequest, ['input', 'preview', 'confirmedFingerprint', 'acknowledgeModelCosts'])
  const input = parseAckInput(value.input)
  const preview = value.preview as OwnerExecutionCommandAckPreview
  if (value.acknowledgeModelCosts !== true) fail('请明确确认本次模型费用；ack不等于执行授权，消耗在启动时发生')
  const chain = resolveCommandChain(subject, input)
  if (chain.dispatchMode !== 'manual') fail('自主授权命令只能由主进程调度器消费')
  const grantRow = store.getProjectDb().prepare('SELECT approval_fingerprint FROM project_owner_execution_grants WHERE id=?').get(input.grantId) as { approval_fingerprint: string } | undefined
  const rebuilt = ownerExecutionHash({ grantApproval: grantRow!.approval_fingerprint, sourceHash: chain.sourceHash, role: input.role, reworkOrdinal: input.reworkOrdinal, derivedReservationMicros: chain.derivedReservationMicros })
  if (value.confirmedFingerprint !== rebuilt || value.confirmedFingerprint !== preview.ackFingerprint) fail('ack指纹已更新，请重新预览')
  if (ownerExecutionHash({ ...preview, ackFingerprint: rebuilt }) !== ownerExecutionHash(preview)) fail('ack预览与当前来源不一致，请重新预览')
  return { ok: true }
}
export interface OwnerCommandReservationInput { commandId: string; grantId: string; taskId: string; role: OwnerExecutionCommandRole; reworkOrdinal: number; expectedRevalidationRevision: number; idempotencyKey: string }
function reserveAndQueueOwnerCommandForMode(rawSubject: unknown, rawInput: unknown, rawAck: unknown, rawQueue: unknown, expectedMode: 'manual' | 'autonomous'): { commandId: string; executionId: string } {
  assertLocalActorEnabled()
  const queue = ownerExecutionObject(rawQueue, ['executionId']) as { executionId: string }
  if (typeof queue.executionId !== 'string' || !queue.executionId.trim()) fail('executionId无效')
  const subject = parseOwnerExecutionSubject(rawSubject)
  const input = ownerExecutionObject(rawInput, ['commandId', 'grantId', 'taskId', 'role', 'reworkOrdinal', 'expectedRevalidationRevision', 'idempotencyKey']) as unknown as OwnerCommandReservationInput
  if (!input.commandId?.trim() || !input.idempotencyKey?.trim()) fail('命令或排队参数无效')
  const ack = ownerExecutionObject(rawAck, ['input', 'preview', 'confirmedFingerprint', 'acknowledgeModelCosts']) as { input: AckInput; preview: OwnerExecutionCommandAckPreview; confirmedFingerprint: string; acknowledgeModelCosts: boolean }
  if (ack.acknowledgeModelCosts !== true) fail('请明确确认本次模型费用；创建命令不等于执行授权')
  const database = store.getProjectDb()
  if (database.isTransactionActive()) fail('拒绝未提交外层事务')
  let result: { commandId: string; executionId: string } | null = null
  database.transaction(() => {
    const chain = resolveCommandChain(subject, input)
    if (chain.dispatchMode !== expectedMode) fail(expectedMode === 'manual' ? '自主授权命令只能由主进程调度器消费' : '命令不属于自主授权模式')
    const grantRow = database.prepare('SELECT approval_fingerprint, max_cost_micros, max_runs FROM project_owner_execution_grants WHERE id=? AND state=?').get(input.grantId, 'active') as { approval_fingerprint: string; max_cost_micros: number; max_runs: number } | undefined
    if (!grantRow) fail('授权不存在或已失效')
    // ack指纹全等重算：v2漂移/预算变化/命令内容变化→拒（不可预签下一轮）
    const rebuiltAck = ownerExecutionHash({ grantApproval: grantRow.approval_fingerprint, sourceHash: chain.sourceHash, role: input.role, reworkOrdinal: input.reworkOrdinal, derivedReservationMicros: chain.derivedReservationMicros })
    if (rebuiltAck !== ack.confirmedFingerprint || rebuiltAck !== ack.preview.ackFingerprint) fail('ack指纹已更新，请重新确认')
    const previous = database.prepare('SELECT * FROM project_owner_execution_commands WHERE grant_id=? AND idempotency_key=?').get(input.grantId, input.idempotencyKey) as CommandRow | undefined
    if (previous) {
      if (previous.id !== input.commandId || previous.source_task_id !== input.taskId || previous.role !== input.role || previous.rework_ordinal !== input.reworkOrdinal || previous.ack_fingerprint !== rebuiltAck) fail('命令幂等键已对应其他内容')
      if (previous.state === 'queued' && previous.execution_id === queue.executionId) { result = { commandId: previous.id, executionId: queue.executionId }; return }
      fail('命令幂等键已对应其他状态')
    }
    database.prepare(`INSERT INTO project_owner_execution_commands
      (id, project_id, grant_id, idempotency_key, source_task_id, source_step_link_id, source_version, source_hash,
       employee_id, role, rework_ordinal, reserved_cost_micros, actual_cost_micros, usage_evidence, usage_record_key,
       state, execution_id, ack_fingerprint, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,NULL,NULL,NULL,'reserved',NULL,?,?,?)`).run(
      input.commandId, subject.projectId, input.grantId, input.idempotencyKey, input.taskId, chain.linkId,
      chain.sourceVersion, chain.sourceHash, input.role === 'executor' ? chain.record.source.executor.id : chain.record.source.reviewer.id,
      input.role, input.reworkOrdinal, chain.derivedReservationMicros, rebuiltAck, Date.now(), Date.now())
    const updated = database.prepare("UPDATE project_owner_execution_commands SET state='queued', execution_id=?, updated_at=? WHERE id=? AND state='reserved' AND execution_id IS NULL").run(queue.executionId, Date.now(), input.commandId)
    if (updated.changes !== 1) fail('命令排队状态已变化')
    // 先写命令行+execution_id回写，再建execution（豁免依赖此顺序）
    store.createAgentExecution({ id: queue.executionId, projectId: subject.projectId, entityType: 'task', entityId: input.taskId, agentId: input.role === 'executor' ? chain.record.source.executor.id : chain.record.source.reviewer.id, sessionId: '', executor: 'headless', ownerCommandId: input.commandId, prompt: buildOwnerCommandPrompt(chain.task, input.role, input.reworkOrdinal), status: 'queued', startedAt: Date.now() })
    database.prepare('INSERT INTO project_owner_execution_command_links(command_id,project_id,execution_id,revalidation_revision,created_at) VALUES(?,?,?,?,?)').run(input.commandId, subject.projectId, queue.executionId, input.expectedRevalidationRevision, Date.now())
    result = { commandId: input.commandId, executionId: queue.executionId }
  })()
  if (!result) fail('命令排队未完成')
  return result
}

export function reserveAndQueueOwnerCommand(rawSubject: unknown, rawInput: unknown, rawAck: unknown, rawQueue: unknown): { commandId: string; executionId: string } {
  return reserveAndQueueOwnerCommandForMode(rawSubject, rawInput, rawAck, rawQueue, 'manual')
}

export interface OwnerAutonomousCommandQueueResult {
  commandId: string
  executionId: string
  ackFingerprint: string
  alreadyQueued: boolean
}
/** 仅供 main scheduler 使用；内部生成费用/启动确认，不接受来自 Renderer 的确认值。 */
export function reserveAndQueueAutonomousOwnerCommand(rawSubject: unknown, rawInput: unknown): OwnerAutonomousCommandQueueResult {
  assertLocalActorEnabled()
  const subject = parseOwnerExecutionSubject(rawSubject), input = parseAckInput(rawInput)
  if (input.reworkOrdinal !== 0) fail('AO-06自主调度不自动返工')
  const task = store.getTask(input.taskId)
  if (!task?.ownerStepLinkId || task.projectId !== subject.projectId) fail('自主调度Task/步骤关联无效')
  const idempotencyKey = `owner-auto-v1-${ownerExecutionHash({ grantId: input.grantId, taskId: task.id, stepLinkId: task.ownerStepLinkId, role: input.role, reworkOrdinal: input.reworkOrdinal, expectedRevalidationRevision: input.expectedRevalidationRevision })}`
  const existing = store.getProjectDb().prepare('SELECT id, execution_id, source_task_id, source_step_link_id, role, rework_ordinal, state, ack_fingerprint FROM project_owner_execution_commands WHERE grant_id=? AND idempotency_key=?').get(input.grantId, idempotencyKey) as { id: string; execution_id: string | null; source_task_id: string; source_step_link_id: string; role: string; rework_ordinal: number; state: string; ack_fingerprint: string } | undefined
  if (existing) {
    if (existing.source_task_id !== task.id || existing.source_step_link_id !== task.ownerStepLinkId || existing.role !== input.role || existing.rework_ordinal !== 0 || existing.state !== 'queued' || !existing.execution_id) fail('自主命令已有终态/未知记录，不自动重试')
    return { commandId: existing.id, executionId: existing.execution_id, ackFingerprint: existing.ack_fingerprint, alreadyQueued: true }
  }
  const preview = buildCommandAckPreview(subject, input, 'autonomous')
  const commandId = `owner-auto-command-${ownerExecutionHash({ idempotencyKey }).slice(0, 48)}`
  const executionId = `owner-auto-execution-${ownerExecutionHash({ idempotencyKey }).slice(0, 48)}`
  const queueResult = reserveAndQueueOwnerCommandForMode(subject, {
    commandId, grantId: input.grantId, taskId: input.taskId, role: input.role,
    reworkOrdinal: input.reworkOrdinal, expectedRevalidationRevision: input.expectedRevalidationRevision,
    idempotencyKey,
  }, {
    input, preview, confirmedFingerprint: preview.ackFingerprint, acknowledgeModelCosts: true,
  }, { executionId }, 'autonomous')
  return { ...queueResult, ackFingerprint: preview.ackFingerprint, alreadyQueued: false }
}

export function listOwnerExecutionCommands(rawSubject: unknown): OwnerExecutionCommandView[] {
  assertLocalActorEnabled()
  const subject = parseOwnerExecutionSubject(rawSubject)
  const rows = store.getProjectDb().prepare(`SELECT c.id AS command_id, c.grant_id, c.source_task_id AS task_id, t.title AS task_title,
      c.employee_id, c.role, c.rework_ordinal, c.state, c.execution_id, e.status AS execution_status,
      c.reserved_cost_micros, c.actual_cost_micros, c.ack_fingerprint, c.created_at, c.updated_at
    FROM project_owner_execution_commands c JOIN tasks t ON t.id=c.source_task_id
    LEFT JOIN agent_executions e ON e.id=c.execution_id
    WHERE c.project_id=? AND (? IS NULL OR c.source_task_id=?) ORDER BY c.created_at DESC`).all(subject.projectId, subject.taskId ?? null, subject.taskId ?? null) as Array<{
      command_id: string; grant_id: string; task_id: string; task_title: string; employee_id: string; role: OwnerExecutionCommandRole; rework_ordinal: number
      state: string; execution_id: string | null; execution_status: string | null; reserved_cost_micros: number; actual_cost_micros: number | null
      ack_fingerprint: string; created_at: number; updated_at: number
    }>
  const states = new Set<OwnerExecutionCommandView['state']>(['reserved', 'queued', 'running', 'settled', 'released', 'needs_reconcile', 'unknown', 'failed', 'cancelled'])
  return rows.map(row => {
    if (!states.has(row.state as OwnerExecutionCommandView['state'])) throw new Error('Owner命令包含未知状态，拒绝展示')
    return { commandId: row.command_id, grantId: row.grant_id, taskId: row.task_id, taskTitle: row.task_title, employeeId: row.employee_id, role: row.role, reworkOrdinal: row.rework_ordinal, state: row.state as OwnerExecutionCommandView['state'], executionId: row.execution_id, executionStatus: row.execution_status, reservedCostMicros: row.reserved_cost_micros, actualCostMicros: row.actual_cost_micros, ackFingerprint: row.ack_fingerprint, createdAt: row.created_at, updatedAt: row.updated_at }
  })
}
