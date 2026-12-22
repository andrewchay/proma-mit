import type { OwnerHistoricalPolicyReplay, OwnerReviewHistory, OwnerReworkReport } from '@gravitas/shared'
import { readOwnerQualityAction } from './project-owner-quality-actions'
import { listOwnerTechnicalReviewEvidence } from './project-owner-technical-review'
import { canRetryOwnerMarkdownReview, readInterruptedOwnerMarkdownReview } from './project-owner-document-review-retry'
import { canSupplementOwnerCounterReview, readOwnerCounterSupplement } from './project-owner-counter-supplement'
import { isOwnerValidationEvidenceExpired } from './development-validation-acceptance'
import * as store from './project-sqlite-store'
import { replayOwnerAcceptancePolicy, summarizeOwnerRework } from './project-owner-rework-review'
import { attachOwnerReworkTrials } from './project-owner-rework-trial'
import { readOwnerDevelopmentValidationAudit, readOwnerEndpointApprovalAudit } from './development-validation-service'
import { OWNER_ACTION_APPROVAL_TTL_MS } from './project-owner-action-approval'
import { OWNER_ENDPOINT_CHECK_PREFIX, readOwnerEndpointReceiptSummary } from './owner-runtime-endpoint-check'

interface ReviewRound {
  id: string
  reviewer_id: string | null
  task_id: string
  scope_id: string | null
  ordinal: number
  state: string | null
  execution_status: string | null
  executor_status: string | null
  executor_state: string | null
  executor_delivery_hash: string | null
  executor_completed_at: number | null
  review_completed_at: number | null
  grant_id: string
  grant_issued_at: number
  grant_expires_at: number
  workspace_id: string
  source_hash: string
  executor_employee: string
  reviewer_employee: string | null
  executor_execution_id: string | null
  review_execution_id: string | null
  executor_started_at: number | null
  review_started_at: number | null
}

/** 从同一任务、授权和返工轮次的权威记录构造解释。 */
export function readOwnerReviewHistory(projectId: string, mode: 'full' | 'summary' | 'rework' = 'full', taskId?: string): { history: OwnerReviewHistory[]; reworkReports: OwnerReworkReport[]; historicalPolicyReplay?: OwnerHistoricalPolicyReplay } {
  const db = store.getProjectDb()
  const rounds = db.prepare(`WITH recent_trials AS (
    SELECT executor_command_id, source_round_id, prior_round_id FROM project_owner_rework_trials WHERE project_id=?
    ORDER BY queued_at DESC, executor_command_id LIMIT 20
  ), trial_rounds(id) AS (
    SELECT executor_command_id FROM recent_trials UNION SELECT source_round_id FROM recent_trials UNION SELECT prior_round_id FROM recent_trials
  )
  SELECT x.id, r.id AS reviewer_id, x.source_task_id AS task_id, g.task_id AS scope_id,
    x.rework_ordinal AS ordinal, r.state, re.status AS execution_status, ee.status AS executor_status,
    x.state AS executor_state, x.text_delivery_hash AS executor_delivery_hash,
    g.id AS grant_id, g.issued_at AS grant_issued_at, g.expires_at AS grant_expires_at, g.workspace_id, x.source_hash,
    x.employee_id AS executor_employee, r.employee_id AS reviewer_employee, ee.id AS executor_execution_id, re.id AS review_execution_id,
    ee.started_at AS executor_started_at, re.started_at AS review_started_at,
    ee.completed_at AS executor_completed_at, re.completed_at AS review_completed_at
    FROM project_owner_execution_commands x
    JOIN project_owner_execution_grants g ON g.id=x.grant_id AND g.project_id=x.project_id
    LEFT JOIN project_owner_execution_commands r ON r.project_id=x.project_id AND r.grant_id=x.grant_id
      AND r.source_task_id=x.source_task_id AND r.source_step_link_id=x.source_step_link_id AND r.rework_ordinal=x.rework_ordinal AND r.role='reviewer'
      AND NOT EXISTS (SELECT 1 FROM project_owner_document_review_retries d
        JOIN project_owner_execution_commands q ON q.id=d.reviewer_id WHERE d.previous_reviewer_id=r.id)
    LEFT JOIN agent_executions re ON re.id=r.execution_id AND re.project_id=r.project_id AND re.owner_command_id=r.id
    LEFT JOIN agent_executions ee ON ee.id=x.execution_id AND ee.project_id=x.project_id AND ee.owner_command_id=x.id
    WHERE x.project_id=? AND x.role='executor' AND (
      (? AND (x.id IN (SELECT id FROM trial_rounds)
        OR x.id IN (SELECT recent.id FROM project_owner_execution_commands recent
          WHERE recent.project_id=x.project_id AND recent.role='executor' ORDER BY recent.created_at DESC, recent.id LIMIT 12)))
      OR x.id=(SELECT latest.id FROM project_owner_execution_commands latest
        WHERE latest.project_id=x.project_id AND latest.source_task_id=x.source_task_id AND latest.role='executor'
        ORDER BY latest.created_at DESC, latest.id LIMIT 1)
    )
    ORDER BY x.created_at DESC, x.id LIMIT ?`).all(projectId, projectId, Number(mode !== 'summary'), mode === 'summary' ? 12 : -1) as ReviewRound[]
  if (!rounds.length) return { history: [], reworkReports: [] }
  let reviews: ReturnType<typeof listOwnerTechnicalReviewEvidence>
  try { reviews = listOwnerTechnicalReviewEvidence(projectId, undefined, rounds.flatMap(round => round.reviewer_id ? [round.reviewer_id] : []), false) } catch { reviews = [] }
  const reviewByCommand = new Map(reviews.map(review => [review.reviewerCommandId, review]))
  const reworkEvidence: Parameters<typeof summarizeOwnerRework>[0] = []
  const history: OwnerReviewHistory[] = rounds.map((round, index) => {
    const review = round.reviewer_id ? reviewByCommand.get(round.reviewer_id) : undefined
    const verified = review?.artifactVerified === true
    const title = store.getTask(round.task_id)?.title ?? '项目任务'
    const steps: OwnerReviewHistory['steps'] = [
      { label: '员工交付', ...(round.executor_completed_at === null ? {} : { at: round.executor_completed_at }), detail: round.executor_status === 'completed' && round.executor_state === 'settled'
        ? verified || round.executor_delivery_hash ? '成果版本已保存。' : '员工执行已结束，完整成果版本待核对。'
        : round.executor_status === 'running' ? '员工正在执行。'
        : round.executor_status === 'queued' ? '等待员工开始。' : '员工成果或结算待核对。' },
      { label: '独立评审', ...(round.review_completed_at === null ? {} : { at: round.review_completed_at }), detail: round.state === 'needs_reconcile' ? '评审运行或费用待核对。'
        : verified ? `${review.verdict === 'approved' ? '通过' : review.verdict === 'changes_requested' ? '建议返工' : '存在阻塞'}。\n${review.blockerReason ?? review.summary}`
        : round.execution_status === 'completed' ? '评审运行已结束，回执或成果版本待核对。'
        : round.execution_status === 'running' ? '正在评审。' : '等待可核验的评审回执。' },
    ]
    let decision = verified ? '等待 Owner 根据本轮评审作出决定。' : '等待独立评审及成果证据通过核对。'
    let decidedAt: number | undefined
    let qualityState: OwnerReviewHistory['qualityState']
    try {
      const action = round.reviewer_id ? readOwnerQualityAction(round.reviewer_id) : null
      if (action) { decision = `${action.detail}\n${action.decision.reason}`; decidedAt = action.createdAt; qualityState = action.state }
      if (action && review && round.state === 'settled' && round.execution_status === 'completed'
        && round.executor_state === 'settled' && round.executor_status === 'completed') {
        reworkEvidence.push({ id: round.id, scopeTaskId: round.scope_id ?? undefined, title, action, review })
      }
    } catch { decision = 'Owner 决定记录待核对。' }
    let counterSupplementReviewerId: string | undefined
    if (review && ['blocked', 'escalated'].includes(qualityState ?? '') && canSupplementOwnerCounterReview(review)) {
      try {
        const supplement = readOwnerCounterSupplement(review.reviewerCommandId)
        if (!supplement || isOwnerValidationEvidenceExpired(supplement.validation)) counterSupplementReviewerId = review.reviewerCommandId
        else steps.push({ label: '浏览器补测', detail: '原成果已通过初值、加一和重置验证，等待 Owner 核对。', at: supplement.validation.finishedAt })
      } catch { steps.push({ label: '浏览器补测', detail: '补测记录需要核对。' }) }
    }
    const markdownRetry = review && ['blocked', 'escalated'].includes(qualityState ?? '') && canRetryOwnerMarkdownReview(review)
      && !store.getProjectDb().prepare(`SELECT 1 FROM project_owner_document_review_retries retry
        JOIN project_owner_execution_commands c ON c.id=retry.reviewer_id WHERE retry.previous_reviewer_id=?`).get(review.reviewerCommandId)
      ? review.reviewerCommandId : undefined
    let interruptedMarkdownReview = false
    if (round.reviewer_id && round.state === 'needs_reconcile' && round.execution_status === 'failed') {
      try { interruptedMarkdownReview = Boolean(readInterruptedOwnerMarkdownReview(projectId, round.reviewer_id)) } catch { /* 证据无法核验时保留原暂停状态。 */ }
    }
    steps.push({ label: 'Owner 决定', detail: decision, ...(decidedAt === undefined ? {} : { at: decidedAt }) })
    const audit = mode === 'full' && index < 12 ? readRoundAudit(projectId, round, review) : undefined
    return { id: round.id, ...(round.scope_id ? { taskId: round.scope_id } : {}), businessTaskId: round.task_id, ...(qualityState ? { qualityState } : {}), ...(counterSupplementReviewerId ? { counterSupplementReviewerId } : {}), ...(markdownRetry || interruptedMarkdownReview ? { markdownRetryReviewerId: markdownRetry ?? round.reviewer_id! } : {}), ...(interruptedMarkdownReview ? { interruptedMarkdownReview: true as const } : {}), title, reworkOrdinal: round.ordinal, steps, ...(audit ? { audit } : {}) }
  })
  if (mode === 'summary') return { history, reworkReports: [] }
  const reworkReports = summarizeOwnerRework(reworkEvidence)
  attachOwnerReworkTrials(projectId, reworkReports, reworkEvidence)
  return { history, reworkReports, historicalPolicyReplay: replayOwnerAcceptancePolicy(reworkEvidence, taskId) }
}

function readRoundAudit(projectId: string, round: ReviewRound, review: ReturnType<typeof listOwnerTechnicalReviewEvidence>[number] | undefined): NonNullable<OwnerReviewHistory['audit']> {
  const db = store.getProjectDb()
  const workers: NonNullable<OwnerReviewHistory['audit']>['workers'] = [{
    role: 'executor', employeeId: round.executor_employee, commandId: round.id,
    executionId: round.executor_execution_id ?? undefined, state: round.executor_status ?? round.executor_state ?? 'unknown',
    startedAt: round.executor_status === 'queued' ? undefined : round.executor_started_at ?? undefined,
  }]
  if (round.reviewer_id && round.reviewer_employee) workers.push({
    role: 'reviewer', employeeId: round.reviewer_employee, commandId: round.reviewer_id,
    executionId: round.review_execution_id ?? undefined, state: round.execution_status ?? round.state ?? 'unknown',
    startedAt: round.execution_status === 'queued' ? undefined : round.review_started_at ?? undefined,
  })
  const approvals = db.prepare(`SELECT tool_name AS toolName, action_fingerprint AS fingerprint,
    CASE WHEN status='pending' AND requested_at<=? THEN 'expired' ELSE status END AS status, requested_at AS requestedAt,
    decided_at AS decidedAt, consumed_at AS consumedAt, decision_reason AS reason
    FROM project_owner_action_approvals WHERE project_id=?
    AND ((command_id=? AND execution_id=?) OR (command_id=? AND execution_id=?))
    ORDER BY requested_at DESC LIMIT 16`)
    .all(Date.now() - OWNER_ACTION_APPROVAL_TTL_MS, projectId, round.id, round.executor_execution_id,
      round.reviewer_id, round.review_execution_id) as NonNullable<OwnerReviewHistory['audit']>['approvals']
  const controls = db.prepare(`SELECT paused, created_at AS at FROM project_owner_dispatch_control_events
    WHERE project_id=? AND grant_id=? AND actor='local-user' ORDER BY revision DESC LIMIT 12`)
    .all(projectId, round.grant_id) as Array<{ paused: number; at: number }>
  const savedChecks = review?.executorCommandId === round.id && review.executorExecutionId === round.executor_execution_id
    && review.artifactVerified && review.validationEvidenceVerified ? review.validationEvidence : undefined
  const validation = !savedChecks && round.executor_status === 'completed' && round.executor_execution_id
    ? readOwnerDevelopmentValidationAudit(round.task_id, round.executor_execution_id, round.id) : undefined
  const artifactHash = (review?.artifactVerified ? review.artifactHash : undefined) ?? validation?.artifactHash ?? round.executor_delivery_hash ?? undefined
  const validations: NonNullable<OwnerReviewHistory['audit']>['validations'] = savedChecks?.map(item => {
    const kind = item.command.startsWith(OWNER_ENDPOINT_CHECK_PREFIX) ? 'endpoint' : item.command.startsWith('browser:') ? 'browser' : 'other'
    const approval = kind === 'endpoint' && artifactHash && round.executor_execution_id ? readOwnerEndpointApprovalAudit({
      taskId: round.task_id, executionId: round.executor_execution_id, commandId: round.id, snapshotHash: artifactHash,
      command: item.command, validationId: item.validationId,
    }) : {}
    return { id: item.validationId, kind, state: item.status ?? item.attemptState, at: item.finishedAt, digest: item.rawOutputSha256, ...approval,
      ...(kind === 'endpoint' ? { endpoint: readOwnerEndpointReceiptSummary(item.outputTail) } : {}) }
  }) ?? validation?.checks ?? []
  return {
    grantId: round.grant_id, grantIssuedAt: round.grant_issued_at, grantExpiresAt: round.grant_expires_at,
    workspaceId: round.workspace_id, sourceHash: round.source_hash,
    artifactHash,
    workers, controls: controls.map(item => ({ ...item, paused: item.paused === 1 })), approvals,
    validations,
  }
}

export function listOwnerReviewHistory(projectId: string): OwnerReviewHistory[] {
  return readOwnerReviewHistory(projectId).history
}
