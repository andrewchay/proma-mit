/** 命令的只读投影。查询不加载确认、入队与派发入口。 */
import type { OwnerExecutionCommandRole, OwnerExecutionCommandView, OwnerTerminalEvidence } from '@gravitas/shared'
import * as store from './project-sqlite-store'
import { assertLocalActorEnabled } from './project-owner-local-actor'
import { parseOwnerExecutionSubject } from './project-owner-execution-input'
import { parseRoleBudgetCaps } from './project-owner-command-budget'
import { getOwnerTaskMaterializationRecord } from './project-owner-materialization-history'
import { listOwnerTechnicalReviewEvidence, type OwnerTechnicalReviewEvidence } from './project-owner-technical-review'
import { readOwnerQualityAction } from './project-owner-quality-actions'
import { readUnclaimedOwnerDevelopmentWorkspaceBlock } from './project-owner-execution-stop'
import { ownerTaskHasTextDelivery, readOwnerCommandFrozenSource } from './project-owner-employee-runtime'
import { readOwnerTextDelivery } from './project-owner-text-delivery'
import { ownerDevelopmentArtifactFromPrompt, ownerSnapshotSessionDirectory } from './project-owner-development-artifact'
import { readOwnerSnapshotLog, snapshotProgress } from './project-owner-snapshot-pages'
import { readOwnerTerminalEvidence } from './project-owner-terminal-evidence'

export function listOwnerExecutionCommands(rawSubject: unknown): OwnerExecutionCommandView[] {
  assertLocalActorEnabled()
  const subject = parseOwnerExecutionSubject(rawSubject)
  const rows = store.getProjectDb().prepare(`SELECT c.id AS command_id, c.grant_id, c.source_task_id AS task_id, t.title AS task_title,
      t.owner_step_link_id, c.source_step_link_id, l.materialization_id, l.step_key AS step_key,
      c.employee_id, c.role, c.budget_role_key, c.rework_ordinal, c.state, c.execution_id, e.status AS execution_status,
      CASE WHEN e.owner_command_id = c.id THEN e.result_summary ELSE NULL END AS execution_result_summary,
      c.reserved_cost_micros, c.actual_cost_micros, c.ack_fingerprint, c.created_at, c.updated_at,
      EXISTS (SELECT 1 FROM project_owner_document_review_retries d
        JOIN project_owner_execution_commands replacement ON replacement.id=d.reviewer_id
          AND replacement.project_id=c.project_id AND replacement.grant_id=c.grant_id
          AND replacement.role='reviewer' AND replacement.source_task_id=c.source_task_id
          AND replacement.source_step_link_id=c.source_step_link_id AND replacement.rework_ordinal=c.rework_ordinal
        WHERE d.previous_reviewer_id=c.id AND d.grant_id=c.grant_id AND d.task_id=c.source_task_id AND d.ordinal=c.rework_ordinal
      ) AS review_replaced,
      r.evidence_kind AS preflight_evidence_kind, r.reason_code AS preflight_reason_code,
      r.error_sha256 AS preflight_error_sha256, r.provider_console_checked_no_usage AS preflight_provider_checked,
      r.pre_reconciliation_usage_marker AS preflight_usage_marker,
      r.actor AS preflight_actor, r.created_at AS preflight_created_at,
      g.state AS grant_state, g.dispatch_mode AS grant_dispatch_mode, g.max_cost_micros AS grant_max_cost_micros,
      g.max_runs AS grant_max_runs, g.max_rework AS grant_max_rework, g.expires_at AS grant_expires_at, g.role_budgets_json AS grant_role_budgets_json
    FROM project_owner_execution_commands c JOIN tasks t ON t.id=c.source_task_id
    LEFT JOIN project_owner_task_step_links l ON l.id=c.source_step_link_id AND l.task_id=c.source_task_id AND l.project_id=c.project_id
    LEFT JOIN agent_executions e ON e.id=c.execution_id
    LEFT JOIN project_owner_execution_preflight_reconciliations r ON r.command_id=c.id
    LEFT JOIN project_owner_execution_grants g ON g.id=c.grant_id AND g.project_id=c.project_id
    WHERE c.project_id=? AND (? IS NULL OR c.source_task_id=?) ORDER BY c.created_at DESC`).all(subject.projectId, subject.taskId ?? null, subject.taskId ?? null) as Array<{
      command_id: string; grant_id: string; task_id: string; task_title: string; owner_step_link_id: string | null; source_step_link_id: string; materialization_id: string | null; step_key: string | null
      employee_id: string; role: OwnerExecutionCommandRole; budget_role_key: string | null; rework_ordinal: number
      state: string; execution_id: string | null; execution_status: string | null; execution_result_summary: string | null; reserved_cost_micros: number; actual_cost_micros: number | null
      ack_fingerprint: string; created_at: number; updated_at: number; review_replaced: number
      preflight_evidence_kind: 'typed_preflight' | 'legacy_operator_attested' | null; preflight_reason_code: string | null
      preflight_error_sha256: string | null; preflight_provider_checked: number | null; preflight_usage_marker: 'none' | 'runtime_unknown' | null
      preflight_actor: string | null; preflight_created_at: number | null
      grant_state: string | null; grant_dispatch_mode: string | null; grant_max_cost_micros: number | null; grant_max_runs: number | null
      grant_max_rework: number | null; grant_expires_at: number | null; grant_role_budgets_json: string | null
    }>
  const materializations = new Map<string, ReturnType<typeof getOwnerTaskMaterializationRecord>>()
  const technicalReviews = new Map<string, OwnerTechnicalReviewEvidence[]>()
  const actionApprovals = new Map<string, NonNullable<OwnerExecutionCommandView['actionApprovals']>>()
  const approvalRows = store.getProjectDb().prepare(`SELECT request_id, command_id, tool_name, action_fingerprint, status,
      requested_at, decided_at, decided_by, decision_reason, consumed_at, consumption_kind
    FROM project_owner_action_approvals WHERE project_id=? ORDER BY requested_at`).all(subject.projectId) as Array<{
      request_id: string; command_id: string; tool_name: string; action_fingerprint: string; status: string
      requested_at: number; decided_at: number | null; decided_by: string | null; decision_reason: string | null; consumed_at: number | null; consumption_kind: string | null
    }>
  for (const approval of approvalRows) {
    if (!/^[a-f0-9]{64}$/.test(approval.action_fingerprint) || !['pending', 'allowed', 'denied', 'invalidated'].includes(approval.status)
      || !Number.isSafeInteger(approval.requested_at) || (approval.decided_at !== null && !Number.isSafeInteger(approval.decided_at))
      || (approval.consumed_at !== null && (!Number.isSafeInteger(approval.consumed_at) || approval.status !== 'allowed' || !['claimed', 'legacy_unknown'].includes(approval.consumption_kind ?? '')))
      || (approval.consumed_at === null && approval.consumption_kind !== null)) {
      throw new Error('Owner动作审批审计无法核验')
    }
    const items = actionApprovals.get(approval.command_id) ?? []
    items.push({ requestId: approval.request_id, toolName: approval.tool_name, actionFingerprint: approval.action_fingerprint,
      status: approval.status as NonNullable<OwnerExecutionCommandView['actionApprovals']>[number]['status'],
      requestedAt: approval.requested_at, decidedAt: approval.decided_at, decidedBy: approval.decided_by, reason: approval.decision_reason, consumedAt: approval.consumed_at, consumptionKind: approval.consumption_kind as 'claimed' | 'legacy_unknown' | null })
    actionApprovals.set(approval.command_id, items)
  }
  const states = new Set<OwnerExecutionCommandView['state']>(['reserved', 'queued', 'running', 'settled', 'released', 'needs_reconcile', 'unknown', 'failed', 'cancelled'])
  return rows.map(row => {
    if (!states.has(row.state as OwnerExecutionCommandView['state'])) throw new Error('Owner命令包含未知状态，拒绝展示')
    if (!['active', 'paused', 'needs_reconcile', 'archived'].includes(String(row.grant_state))
      || (row.grant_dispatch_mode !== 'manual' && row.grant_dispatch_mode !== 'autonomous')
      || !Number.isSafeInteger(row.grant_max_cost_micros) || Number(row.grant_max_cost_micros) <= 0
      || !Number.isSafeInteger(row.grant_max_runs) || Number(row.grant_max_runs) <= 0
      || !Number.isSafeInteger(row.grant_max_rework) || Number(row.grant_max_rework) < 0
      || !Number.isSafeInteger(row.grant_expires_at) || typeof row.grant_role_budgets_json !== 'string') throw new Error('Owner命令关联授权缺失或损坏，拒绝展示')
    const roleBudgetCaps = parseRoleBudgetCaps(row.grant_role_budgets_json, Number(row.grant_max_cost_micros))
    const grantAuthorization = { grantState: row.grant_state as OwnerExecutionCommandView['grantAuthorization']['grantState'],
      dispatchMode: row.grant_dispatch_mode as OwnerExecutionCommandView['grantAuthorization']['dispatchMode'], maxCostMicros: Number(row.grant_max_cost_micros),
      maxRuns: Number(row.grant_max_runs), maxRework: Number(row.grant_max_rework), expiresAt: Number(row.grant_expires_at), roleBudgetCaps }
    if (!row.owner_step_link_id || row.source_step_link_id !== row.owner_step_link_id || !row.materialization_id) throw new Error('Owner命令缺少冻结步骤关联，拒绝展示审阅内容')
    let materialization = materializations.get(row.materialization_id)
    if (!materialization) {
      materialization = getOwnerTaskMaterializationRecord(subject.projectId, row.materialization_id)
      materializations.set(row.materialization_id, materialization)
    }
    const stepLink = materialization.links.find(link => link.id === row.source_step_link_id && link.taskId === row.task_id)
    if (!stepLink || stepLink.projectId !== subject.projectId || !Array.isArray(stepLink.projection.acceptanceCriteria)
      || stepLink.projection.acceptanceCriteria.some(item => typeof item !== 'string')) throw new Error('Owner命令冻结验收标准无法核验，拒绝展示')
    let taskReviews = technicalReviews.get(row.task_id)
    if (!taskReviews) {
      taskReviews = listOwnerTechnicalReviewEvidence(subject.projectId, row.task_id)
      technicalReviews.set(row.task_id, taskReviews)
    }
    const review = row.role === 'reviewer' ? taskReviews.find(item => item.reviewerCommandId === row.command_id
      && item.grantId === row.grant_id && item.stepLinkId === row.source_step_link_id && item.reworkOrdinal === row.rework_ordinal) : undefined
    let preflightReconciliation: OwnerExecutionCommandView['preflightReconciliation']
    if (row.preflight_evidence_kind !== null) {
      if ((row.preflight_evidence_kind !== 'typed_preflight' && row.preflight_evidence_kind !== 'legacy_operator_attested')
        || !row.preflight_reason_code || !/^[a-f0-9]{64}$/.test(row.preflight_error_sha256 ?? '')
        || row.preflight_provider_checked !== 1 || (row.preflight_usage_marker !== 'none' && row.preflight_usage_marker !== 'runtime_unknown')
        || row.preflight_actor !== 'local-user' || !Number.isSafeInteger(row.preflight_created_at)) throw new Error('Owner预发送对账审计无法核验')
      preflightReconciliation = { evidenceKind: row.preflight_evidence_kind, reasonCode: row.preflight_reason_code,
        errorSha256: row.preflight_error_sha256!, providerConsoleCheckedNoUsage: true,
        preReconciliationUsageMarker: row.preflight_usage_marker, actor: 'local-user', createdAt: row.preflight_created_at! }
    }
    const summary = row.execution_result_summary
    const executionResultSummary = summary
      ? summary.length > 32_000 ? `${summary.slice(0, 32_000)}\n（回报过长，界面仅显示前32,000字符）` : summary
      : undefined
    let ownerAccepted = false
    if (review?.artifactVerified && review.verdict === 'approved') {
      try {
        const action = readOwnerQualityAction(review.reviewerCommandId)
        ownerAccepted = action?.state === 'accepted' && action.artifactHash === review.artifactHash
          && action.projectId === subject.projectId && action.grantId === row.grant_id && action.taskId === row.task_id
          && action.reworkOrdinal === row.rework_ordinal
      } catch { /* 缺失或损坏的验收记录不能用于交付追溯。 */ }
    }
    let snapshotReading = review?.readScope
    if (row.role === 'reviewer' && row.state === 'running' && row.execution_status === 'running' && row.execution_id) {
      try {
        const execution = store.getAgentExecution(row.execution_id)
        const artifact = execution?.prompt && ownerDevelopmentArtifactFromPrompt(execution.prompt)
        if (execution?.sessionId && execution.ownerCommandId === row.command_id && artifact && artifact.snapshotBodySha256) {
          const log = readOwnerSnapshotLog(ownerSnapshotSessionDirectory(execution.sessionId), execution.id, artifact.snapshotBodySha256)
          const pending = actionApprovals.get(row.command_id)?.some(a => a.status === 'pending') ?? false
          snapshotReading = snapshotProgress(execution.startedAt,log.lastProgressAt,pending)
        }
      } catch { snapshotReading = '快照读取记录待核实' }
    }
    const technicalReview = review ? {
      ...(ownerAccepted ? { ownerAccepted: true } : {}),
      ...(review.artifactHash ? { artifactHash: review.artifactHash, artifactVerified: review.artifactVerified } : {}),
      verdict: review.verdict,
      summary: review.summary,
      criteria: review.criteria,
      findings: review.findings,
      blockerReason: review.blockerReason,
    } : undefined
    // command_id 是主键、每行唯一，不需要缓存；证据损坏时降级为不展示，不能拖垮整表。
    let terminalEvidence: OwnerTerminalEvidence | undefined
    try { terminalEvidence = readOwnerTerminalEvidence(row.command_id) ?? undefined }
    catch (cause) {
      // 证据是附加展示信息，损坏时降级而不是让整个命令列表不可用。
      console.warn(`[Owner命令] 终端证据无法核验，已降级展示: ${row.command_id}`, cause instanceof Error ? cause.message : cause)
    }
    return {
      commandId: row.command_id,
      grantId: row.grant_id,
      taskId: row.task_id,
      taskTitle: row.task_title,
      ...(row.step_key ? { stepKey: row.step_key } : {}),
      employeeId: row.employee_id,
      role: row.role,
      ...(row.review_replaced === 1 ? { reviewReplaced: true as const } : {}),
      ...(row.budget_role_key ? { budgetRoleKey: row.budget_role_key } : {}),
      reworkOrdinal: row.rework_ordinal,
      state: row.state as OwnerExecutionCommandView['state'],
      executionId: row.execution_id,
      executionStatus: row.execution_status,
      ...((row.state === 'needs_reconcile' || (row.state === 'queued' && row.grant_state === 'needs_reconcile'))
        && readUnclaimedOwnerDevelopmentWorkspaceBlock(subject.projectId, row.command_id) ? { workspaceBlocked: true as const } : {}),
      ...(executionResultSummary ? { executionResultSummary } : {}),
      ...(row.role === 'executor' ? { textDelivery: ownerTextDeliveryView(row.command_id) } : {}),
      ...(actionApprovals.has(row.command_id) ? { actionApprovals: actionApprovals.get(row.command_id)! } : {}),
      acceptanceCriteria: stepLink.projection.acceptanceCriteria,
      ...(review?.artifactVerified && review.executorCommandId && review.executorExecutionId
        ? { reviewedExecution: { commandId: review.executorCommandId, executionId: review.executorExecutionId } } : {}),
      ...(snapshotReading ? {snapshotReading} : {}),
      ...(technicalReview ? { technicalReview } : {}),
      ...(terminalEvidence ? { terminalEvidence } : {}),
      reservedCostMicros: row.reserved_cost_micros,
      actualCostMicros: row.actual_cost_micros,
      grantAuthorization,
      ...(preflightReconciliation ? { preflightReconciliation } : {}),
      ackFingerprint: row.ack_fingerprint,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }
  })
}

function ownerTextDeliveryView(commandId: string): OwnerExecutionCommandView['textDelivery'] {
  try {
    const { source: frozen, taskId } = readOwnerCommandFrozenSource(commandId)
    if (!ownerTaskHasTextDelivery(frozen, taskId)) return undefined
    const artifact = readOwnerTextDelivery(commandId)
    return artifact ? { state: 'available', detail: '完整正文已冻结；内容质量仍需独立检查。', artifact } : { state: 'unavailable', detail: '尚无已完成执行对应的完整文本成果；不从摘要补造。' }
  } catch { return { state: 'unavailable', detail: '完整文本成果缺失或完整性无法核验，保留命令与费用记录。' } }
}
