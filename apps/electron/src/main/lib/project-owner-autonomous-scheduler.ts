import { isOwnerWaitingForLocalResources, OWNER_LOCAL_RESOURCE_LABELS, prepareOwnerLocalResourceSample, readOwnerLocalResourceWait, recheckOwnerLocalResources, type OwnerLocalResourceWait } from './project-owner-local-resources'
import { getStoreHandle } from './knowledge-index-service'
import { checkOwnerExecutionPrerequisites } from './project-owner-intervention-policy'
import { ownerExecutionToolNamesForScope } from './project-owner-execution-gates'
import { ownerSourceWaitEvent, readOwnerSuppliedSource } from './project-owner-source-recovery'
import { appendOwnerManagementMessage, getOwnerManagementMessage, getOwnerManager } from './project-owner-management-store'
import { readOwnerQualityAction, readOwnerQualityArtifact } from './project-owner-quality-actions'
import type { OwnerExecutionAutonomousScheduleStatus, OwnerExecutionCommandRole, OwnerExecutionNextAction, OwnerTechnicalReviewVerdict, ProjectOwnerGoalSubject } from '@gravitas/shared'
import { dispatchAutonomousOwnerCommandExecution } from './project-owner-execution-dispatcher'
import { getOwnerExecutionRevalidation } from './project-owner-execution-revalidation'
import { getOwnerTaskMaterializationRecord } from './project-owner-task-materialization'
import { reserveAndQueueAutonomousOwnerCommand } from './project-owner-execution-command'
import { getOwnerManagementDelegation, hasActiveOwnerManagementRequest, readOwnerProjectBudgetCheckpoint, reportOwnerProjectBudgetCheckpoint } from './project-owner-management-delegation'
import { readOwnerGrantUsage } from './project-owner-execution-settlement'
import { getPilotPolicy } from './project-pilot-policy'
import { onProjectChainChange } from './project-chain-service'
import { onOwnerAutonomousScheduleWake, requestOwnerAutonomousScheduleWake } from './project-owner-autonomous-scheduler-events'
import { readUnclaimedOwnerDevelopmentWorkspaceBlock } from './project-owner-execution-stop'
import { isCompletedStatus } from './task-status-logic'
import * as store from './project-sqlite-store'
import { listOwnerTechnicalReviewEvidence } from './project-owner-technical-review'
import { assertOwnerDispatchManagementCurrent, readOwnerDispatchControl } from './project-owner-dispatch-control'
import { BROWSER_CASE_PREFIX } from './owner-runtime-browser-case'
import { isBrowserVerificationCommand } from './owner-runtime-verification-command'
import { OWNER_ENDPOINT_CHECK_PREFIX } from './owner-runtime-endpoint-check'
import { OWNER_ACTION_APPROVAL_TTL_MS } from './project-owner-action-approval'
import { requestOwnerManagementChanged } from './project-owner-management-events'

export type OwnerAutonomousScheduleState =
  | 'no_grant'
  | 'manual'
  | 'paused'
  | 'needs_reconcile'
  | 'expired'
  | 'archived'
  | 'stale'
  | 'ready'
  | 'running'
  | 'waiting'

export type OwnerAutonomousScheduleStatus = OwnerExecutionAutonomousScheduleStatus
interface GrantRow {
  id: string
  project_id: string
  task_id: string | null
  owner_management_delegation_id: string | null
  dispatch_mode: string
  state: string
  revalidation_id: string
  revalidation_revision: number
  revalidation_integrity_hash: string
  materialization_id: string
  materialization_integrity_hash: string
  policy_revision: number
  expires_at: number
}
interface CommandRow {
  id: string
  state: string
  execution_id: string | null
  execution_status: string | null
  ack_fingerprint: string
  actual_cost_micros: number | null
  usage_evidence: string | null
}
type Action =
  | { kind: 'dispatch'; commandId: string; ackFingerprint: string; taskId: string; role: OwnerExecutionCommandRole }
  | { kind: 'queue'; subject: ProjectOwnerGoalSubject; input: { grantId: string; taskId: string; role: OwnerExecutionCommandRole; reworkOrdinal: number; expectedRevalidationRevision: number }; taskId: string; role: OwnerExecutionCommandRole }
  | { kind: 'validate'; commandId: string }
interface Evaluation {
  sourceWait?: { taskId: string; subjectTaskId?: string; kind: 'tool' | 'source' }
  status: OwnerAutonomousScheduleStatus
  action?: Action
}
function readTechnicalReview(projectId: string, grantId: string, taskId: string, stepLinkId: string, reworkOrdinal: number, reviewerCommandId?: string) {
  const reviews = listOwnerTechnicalReviewEvidence(projectId, taskId, reviewerCommandId ? [reviewerCommandId] : undefined).filter(review =>
    review.grantId === grantId && review.stepLinkId === stepLinkId && review.reworkOrdinal === reworkOrdinal)
  if (reviews.length > 1) throw new Error(`同一Owner Task/返工轮次存在多条技术评审证据（${taskId}/${reworkOrdinal}）`)
  if (reviews[0]?.artifactVerified === false) throw new Error('独立评审对应完整文本成果已缺失或变化，停止自动续派')
  return reviews[0] ?? null
}
interface OwnerAutonomousSchedulerDriver {
  queue: typeof reserveAndQueueAutonomousOwnerCommand
  dispatch: typeof dispatchAutonomousOwnerCommandExecution
}
const defaultDriver: OwnerAutonomousSchedulerDriver = { queue: reserveAndQueueAutonomousOwnerCommand, dispatch: dispatchAutonomousOwnerCommandExecution }
const inFlight = new Map<string, Promise<OwnerAutonomousScheduleStatus>>()
const rerunRequested = new Set<string>()
let lifecycleStarted = false
function withResourceWait(view: OwnerAutonomousScheduleStatus, reason: OwnerLocalResourceWait): OwnerAutonomousScheduleStatus {
  return { ...view, state: 'waiting', nextAction: 'await_local_resources', reason: `${OWNER_LOCAL_RESOURCE_LABELS[reason]}，资源恢复后会自动继续。` }
}

function status(projectId: string, state: OwnerAutonomousScheduleState, reason: string, details: Partial<OwnerAutonomousScheduleStatus> = {}): OwnerAutonomousScheduleStatus {
  return { projectId, state, reservedCostMicros: 0, committedCostMicros: 0, runReservations: 0, reason, ...details }
}
function usageDetails(grantId: string): Pick<OwnerAutonomousScheduleStatus, 'reservedCostMicros' | 'committedCostMicros' | 'runReservations'> {
  const database = store.getProjectDb()
  const usage = readOwnerGrantUsage(grantId)
  const row = database.prepare(`SELECT COALESCE(SUM(CASE WHEN state IN ('queued','running','needs_reconcile') THEN reserved_cost_micros ELSE 0 END),0) AS reserved
    FROM project_owner_execution_commands WHERE grant_id=?`).get(grantId) as { reserved: number }
  return { reservedCostMicros: row.reserved, committedCostMicros: usage.committedCostMicros, runReservations: usage.runReservations }
}
function getRoleCommand(projectId: string, grantId: string, taskId: string, role: OwnerExecutionCommandRole, reworkOrdinal: number): CommandRow | null {
  const rows = store.getProjectDb().prepare(`SELECT c.id, c.state, c.execution_id, c.ack_fingerprint, c.actual_cost_micros, c.usage_evidence,
      e.status AS execution_status
    FROM project_owner_execution_commands c LEFT JOIN agent_executions e ON e.id=c.execution_id
    WHERE c.project_id=? AND c.grant_id=? AND c.source_task_id=? AND c.role=? AND c.rework_ordinal=? ORDER BY c.created_at`)
    .all(projectId, grantId, taskId, role, reworkOrdinal) as CommandRow[]
  if (role === 'reviewer') {
    const { readOwnerDocumentReviewRetry } = require('./project-owner-document-review-retry') as typeof import('./project-owner-document-review-retry')
    const retry = readOwnerDocumentReviewRetry({ grantId, taskId, ordinal: reworkOrdinal })
    if (retry) {
      if (retry.projectId !== projectId || rows.some(row => row.id !== retry.previousReviewerId && row.id !== retry.reviewerId)) throw new Error('Markdown复核命令与原项目不匹配')
      return rows.find(row => row.id === retry.reviewerId) ?? null
    }
  }
  if (rows.length > 1) throw new Error(`同一Owner Task/角色/返工轮次存在多条命令（${taskId}/${role}/${reworkOrdinal}），拒绝自动续派`)
  return rows[0] ?? null
}
function hasSuccessfulKnownSettlement(command: CommandRow | null): boolean {
  return Boolean(command && command.state === 'settled' && command.actual_cost_micros !== null && command.usage_evidence !== null && command.execution_status === 'completed')
}
function roleContinuation(command: CommandRow | null, subject: ProjectOwnerGoalSubject, grantId: string, taskId: string, role: OwnerExecutionCommandRole, reworkOrdinal: number, expectedRevision: number): Evaluation | 'complete' {
  const { projectId } = subject
  const nextAction: OwnerExecutionNextAction = role === 'executor' ? (reworkOrdinal > 0 ? 'rework' : 'execute') : 'review'
  const details = { grantId, taskId, role, reworkOrdinal, nextAction, ...usageDetails(grantId) }
  if (!command) {
    return {
      status: status(projectId, 'ready', `等待自动安排${role === 'executor' ? 'Executor' : 'Reviewer'}（返工轮次 ${reworkOrdinal}）`, details),
      action: { kind: 'queue', subject, input: { grantId, taskId, role, reworkOrdinal, expectedRevalidationRevision: expectedRevision }, taskId, role },
    }
  }
  if (command.state === 'queued' && command.execution_id) {
    return {
      status: status(projectId, 'ready', `Owner ${role} 第 ${reworkOrdinal} 轮命令已排队，等待主进程启动`, details),
      action: { kind: 'dispatch', commandId: command.id, ackFingerprint: command.ack_fingerprint, taskId, role },
    }
  }
  if (command.state === 'running') return { status: status(projectId, 'running', `Owner ${role} 第 ${reworkOrdinal} 轮正在运行；不会并行启动下一角色`, details) }
  if (hasSuccessfulKnownSettlement(command)) return 'complete'
  if (command.state === 'needs_reconcile') {
    const reason = readUnclaimedOwnerDevelopmentWorkspaceBlock(projectId, command.id)
      ? '研发工作区有未提交的改动。请清理后在 Owner 对话中重新核对，继续原任务。'
      : `Owner ${role} 命令费用/停止状态需对账；预算保留，不自动重试`
    return { status: status(projectId, 'needs_reconcile', reason, details) }
  }
  if (command.state === 'released' || command.state === 'cancelled') return { status: status(projectId, 'waiting', `Owner ${role} 命令已取消/释放；不自动重试`, details) }
  return { status: status(projectId, 'waiting', `Owner ${role} 未以已知费用和成功终态收敛（command=${command.state}, execution=${command.execution_status ?? 'none'}）；停止自动续派`, details) }
}
function evaluate(projectId: string, taskId?: string, verifyBrowserWorktree = true): Evaluation {
  if (store.getProject(projectId)?.archivedAt != null) return { status: status(projectId, 'archived', '项目已归档，后续派工暂停。') }
  const now = Date.now()
  const grant = store.getProjectDb().prepare('SELECT * FROM project_owner_execution_grants WHERE project_id=? AND (? IS NULL OR task_id=?) ORDER BY issued_at DESC, rowid DESC LIMIT 1')
    .get(projectId, taskId ?? null, taskId ?? null) as GrantRow | undefined
  if (!grant) return { status: status(projectId, 'no_grant', '当前无Owner执行授权') }
  const usage = usageDetails(grant.id), details = { grantId: grant.id, ...usage }
  if (grant.state === 'archived') return { status: status(projectId, 'archived', '授权已过期并归档；unknown占额保留，不派发或释放', details) }
  if (grant.dispatch_mode !== 'autonomous') return { status: status(projectId, 'manual', '此授权为人工逐条确认模式；自主调度未启用', details) }
  if (grant.state === 'needs_reconcile') return { status: status(projectId, 'needs_reconcile', '授权处于needs_reconcile；不创建命令或重试', details) }
  if (grant.state !== 'active') return { status: status(projectId, 'paused', '自主授权已暂停；不派发新命令', details) }
  if (readOwnerDispatchControl(projectId, grant.id).paused) return { status: status(projectId, 'paused', '用户已暂停后续自主派工；运行中的执行继续，排队命令保留。', details) }
  if (grant.expires_at <= now) return { status: status(projectId, 'expired', '授权期限已过；不派发新命令', details) }
  const subject: ProjectOwnerGoalSubject = { projectId, ...(grant.task_id ? { taskId: grant.task_id } : {}) }
  const view = getOwnerExecutionRevalidation(subject)
  const record = view.revalidation
  const policy = getPilotPolicy(projectId)
  if (view.status !== 'current' || !record || record.id !== grant.revalidation_id || record.revision !== grant.revalidation_revision
    || record.integrityHash !== grant.revalidation_integrity_hash || record.source.materialization.id !== grant.materialization_id
    || record.source.materialization.integrityHash !== grant.materialization_integrity_hash || policy?.revision !== grant.policy_revision) {
    return { status: status(projectId, 'stale', `冻结来源或策略不再current（${view.status}）；撤权/重新验证前不续派`, details) }
  }
  try { assertOwnerDispatchManagementCurrent(projectId, grant.id) }
  catch { return { status: status(projectId, 'paused', '原项目管理授权已变化或失效；不派发新命令。', details) } }
  const pendingCommand = store.getProjectDb().prepare("SELECT source_task_id FROM project_owner_execution_commands WHERE grant_id=? AND state IN ('reserved','queued','running') ORDER BY created_at LIMIT 1").get(grant.id) as { source_task_id: string } | undefined
  const checkpoint = grant.owner_management_delegation_id && readOwnerProjectBudgetCheckpoint(projectId, subject.taskId)
  if (!pendingCommand && checkpoint) return { status: status(projectId, 'waiting', `项目预算已达到 ${checkpoint.percent}%，等待你在 Owner 对话中确认继续`, { ...details, nextAction: 'human_decision' }) }
  const budgetExhausted = !pendingCommand && (usage.runReservations >= record.source.budget.maxRuns || usage.committedCostMicros >= record.source.budget.maxCostMicros)
  const batch = getOwnerTaskMaterializationRecord(projectId, record.source.materialization.id)
  const links = new Map(batch.links.map(link => [link.id, link]))
  if (links.size !== record.source.tasks.length || record.source.tasks.some(task => links.get(task.linkId)?.taskId !== task.taskId)) {
    return { status: status(projectId, 'stale', '冻结Task/步骤集合与材料化记录不一致；拒绝续派', details) }
  }
  const blockers = new Map(store.listTaskBlockers(projectId).map(item => [item.taskId, item.reason]))
  const taskStatuses = store.listTaskStatuses(projectId)
  let latestApproved: { taskId: string; reworkOrdinal: number; summary: string } | undefined
  const waitingReason = '冻结任务的技术评审尚未完成'
  let dependencyWait: Evaluation | undefined
  let sourceWait: Evaluation | undefined
  // 来源关联只证明授权；索引里至少有一份文档，才视为有可读资料。
  const knowledge = getStoreHandle()?.knowledge
  const sourceNames = record.source.knowledgeSources.flatMap(source =>
    knowledge?.listDocumentsBySource(source.id).length ? [source.name] : [],
  )
  taskLoop: for (const frozenTask of record.source.tasks) {
    const task = store.getTask(frozenTask.taskId)
    if (!task || task.projectId !== projectId || task.ownerStepLinkId !== frozenTask.linkId) return { status: status(projectId, 'stale', `冻结Task ${frozenTask.taskId} 缺失或步骤关联变化`, details) }
    if (isCompletedStatus(task.status, taskStatuses)) {
      if (record.source.qualityManagementVersion === 1) {
        const accepted = store.getProjectDb().prepare('SELECT reviewer_command_id FROM project_owner_quality_actions WHERE grant_id=? AND task_id=? ORDER BY created_at DESC LIMIT 1').get(grant.id, task.id) as { reviewer_command_id: string } | undefined
        try {
          const action = accepted ? readOwnerQualityAction(accepted.reviewer_command_id) : null
          const artifact = action ? readOwnerQualityArtifact(action.reviewerCommandId) : null
          if (action?.state !== 'accepted' || artifact?.contentHash !== action.artifactHash) throw new Error('完成任务缺少Owner准确质量验收依据，停止续派')
        } catch (cause) { return { status: status(projectId, 'stale', cause instanceof Error ? cause.message : 'Owner验收依据无效', { ...details, taskId: task.id, nextAction: 'await_owner_quality' }) } }
        continue
      }

      const executor = getRoleCommand(projectId, grant.id, task.id, 'executor', 0)
      const reviewer = getRoleCommand(projectId, grant.id, task.id, 'reviewer', 0)
      if (!hasSuccessfulKnownSettlement(executor) || !hasSuccessfulKnownSettlement(reviewer)) {
        return { status: status(projectId, 'waiting', `Task ${task.id} 已完成，但缺少Executor/Reviewer成功与费用结算证据；不会自动补跑`, { ...details, taskId: task.id, nextAction: 'human_decision' }) }
      }
      continue
    }
    if (task.status !== 'paused') return { status: status(projectId, 'stale', `冻结Task ${task.id} 状态不再是暂停/完成终态`, details) }
    // 先完成在途角色；跳过一个受阻步骤不改变项目原有的串行派发约束。
    if (pendingCommand && pendingCommand.source_task_id !== task.id) continue
    const blocker = blockers.get(task.id)
    if (blocker) {
      dependencyWait ??= { status: status(projectId, 'waiting', `等待权威依赖解除：${blocker}`, { ...details, taskId: task.id, nextAction: 'human_decision', ...(latestApproved ? { reviewVerdict: 'approved', reworkOrdinal: latestApproved.reworkOrdinal, reviewSummary: latestApproved.summary } : {}) }) }
      continue
    }
    const link = links.get(frozenTask.linkId)!
    const tools = ownerExecutionToolNamesForScope(record.source.textDeliveryVersion === 1, Boolean(frozenTask.developmentScope))
    let approved = false
    for (let reworkOrdinal = 0; reworkOrdinal <= record.source.budget.maxRework; reworkOrdinal++) {
      const executor = getRoleCommand(projectId, grant.id, task.id, 'executor', reworkOrdinal)
      const prerequisite = !executor && reworkOrdinal === 0 ? checkOwnerExecutionPrerequisites({
        requirements: [link.projection.outcome, ...link.projection.acceptanceCriteria],
        sourceNames,
        hasUpstream: frozenTask.dependencies.some(edge => edge.taskId === task.id),
        suppliedSource: Boolean(readOwnerSuppliedSource(projectId, grant.id, task.id)),
        tools,
      }) : null
      if (prerequisite) {
        const reason = prerequisite.kind === 'source'
          ? `《${link.projection.title}》需要${prerequisite.requirement}，当前资料里还缺这一项。可以回复“这是原文：”并粘贴可核对的正文或摘录，或者提出调整交付范围。`
          : `《${link.projection.title}》需要${prerequisite.requirement}，当前授权的员工没有这项能力。请在对话里决定是否改用已授权的执行方式，或调整交付范围。`
        sourceWait ??= {
          status: status(projectId, 'waiting', reason, { ...details, taskId: task.id, nextAction: 'human_decision' }),
          sourceWait: { taskId: task.id, kind: prerequisite.kind, ...(grant.task_id ? { subjectTaskId: grant.task_id } : {}) },
        }
        continue taskLoop
      }
      const executorProgress = roleContinuation(executor, subject, grant.id, task.id, 'executor', reworkOrdinal, record.revision)
      if (executorProgress !== 'complete') {
        let progress = executorProgress
        if (reworkOrdinal > 0) {
          try {
            const previousReview = readTechnicalReview(projectId, grant.id, task.id, frozenTask.linkId, reworkOrdinal - 1)
            if (previousReview) progress = { ...executorProgress, status: { ...executorProgress.status, reviewVerdict: previousReview.verdict, reviewSummary: previousReview.summary, reviewFindings: previousReview.findings.slice(0, 8).map(finding => `${finding.severity}: ${finding.description} → ${finding.requestedChange}`) } }
          } catch (error) {
            return { status: status(projectId, 'stale', error instanceof Error ? error.message : '上一轮技术评审完整性错误；停止返工', { ...details, taskId: task.id, reworkOrdinal, nextAction: 'human_decision' }) }
          }
        }
        if (budgetExhausted && progress.action?.kind === 'queue') return { status: status(projectId, 'waiting', '授权费用或运行次数已耗尽；返工不派发，未自动增加额度', { ...progress.status, state: 'waiting', reason: '授权费用或运行次数已耗尽；返工不派发，未自动增加额度', nextAction: 'human_decision' }) }
        return progress
      }
      const reviewer = getRoleCommand(projectId, grant.id, task.id, 'reviewer', reworkOrdinal)
      if (frozenTask.developmentScope && executor) {
        const { isOwnerCommandFinalizing } = require('./agent-employee-service') as typeof import('./agent-employee-service')
        if (isOwnerCommandFinalizing(executor.id)) {
          return { status: status(projectId, 'running', '本轮研发验证仍在保存，结束后会继续核对评审派发条件。', { ...details, taskId: task.id, reworkOrdinal, nextAction: 'review' }) }
        }
        const commands = frozenTask.developmentScope.verificationCommands ?? []
        const endpointCommand = commands.find(command => command.startsWith(OWNER_ENDPOINT_CHECK_PREFIX))
        const localCommands = commands.filter(isBrowserVerificationCommand)
        if (!reviewer && executor.execution_id && localCommands.some(command => command.startsWith(BROWSER_CASE_PREFIX))
          && localCommands.length === commands.length - Number(Boolean(endpointCommand))) {
          const { readOwnerBrowserValidationContinuation } = require('./development-validation-service') as typeof import('./development-validation-service')
          const verification = readOwnerBrowserValidationContinuation({
            taskId: task.id, executionId: executor.execution_id, commandId: executor.id, commands: localCommands, verifyWorktree: verifyBrowserWorktree,
          })
          if (verification === 'ready') return {
            status: status(projectId, 'ready', '从原快照继续未完成的浏览器验证。', { ...details, taskId: task.id, reworkOrdinal, nextAction: 'review' }),
            action: { kind: 'validate', commandId: executor.id },
          }
          if (verification === 'unknown') return {
            status: status(projectId, 'waiting', '浏览器验证回执缺失或无法核对，已保留原成果与执行记录。', { ...details, taskId: task.id, reworkOrdinal, nextAction: 'human_decision' }),
          }
        }
        if (!reviewer && executor.execution_id && endpointCommand) {
          const { readOwnerEndpointValidation } = require('./development-validation-service') as typeof import('./development-validation-service')
          const endpoint = readOwnerEndpointValidation({
            taskId: task.id, executionId: executor.execution_id, commandId: executor.id, command: endpointCommand, verifyWorktree: verifyBrowserWorktree,
          })
          if (endpoint.state === 'reconcile') return {
            status: status(projectId, 'ready', '从原验证回执恢复接口检查记录。', { ...details, taskId: task.id, reworkOrdinal, nextAction: 'review' }),
            action: { kind: 'validate', commandId: executor.id },
          }
          if (endpoint.state !== 'complete') return {
            status: status(projectId, 'waiting', endpoint.state === 'waiting'
              ? '本轮需要你确认真实接口访问，当前成果和本机检查已保留。'
              : '真实接口回执尚未完成或无法核对，已保留原尝试。', {
              ...details, taskId: task.id, reworkOrdinal, nextAction: 'human_decision',
              ...(endpoint.state === 'waiting' ? { endpointApproval: endpoint.approval } : {}),
            }),
          }
        }
      }
      const reviewerProgress = roleContinuation(reviewer, subject, grant.id, task.id, 'reviewer', reworkOrdinal, record.revision)
      if (reviewerProgress !== 'complete') {
        if (budgetExhausted && reviewerProgress.action?.kind === 'queue') return { status: status(projectId, 'waiting', '授权费用或运行次数已耗尽；Reviewer 不派发，未自动增加额度', { ...reviewerProgress.status, state: 'waiting', reason: '授权费用或运行次数已耗尽；Reviewer 不派发，未自动增加额度', nextAction: 'human_decision' }) }
        return reviewerProgress
      }
      let review
      try {
        review = readTechnicalReview(projectId, grant.id, task.id, frozenTask.linkId, reworkOrdinal, reviewer!.id)
      }
      catch (error) { return { status: status(projectId, 'stale', error instanceof Error ? error.message : '技术评审证据完整性错误；停止续派', { ...details, taskId: task.id, reworkOrdinal, nextAction: 'human_decision' }) } }
      if (!review) return { status: status(projectId, 'waiting', `Reviewer 第 ${reworkOrdinal} 轮已结束，但缺少可核验的结构化技术评审；停止自动续派`, { ...details, taskId: task.id, role: 'reviewer', reworkOrdinal, nextAction: 'human_decision' }) }
      if (record.source.qualityManagementVersion === 1) {
        let action
        try { action = readOwnerQualityAction(review.reviewerCommandId) }
        catch (cause) { return { status: status(projectId, 'stale', cause instanceof Error ? cause.message : 'Owner质量决定无效', { ...details, taskId: task.id, nextAction: 'await_owner_quality' }) } }
        if (!action) return { status: status(projectId, 'waiting', '完整成果及独立检查已就绪，等待Owner质量判断；无需用户验收子任务', { ...details, taskId: task.id, role: 'reviewer', reworkOrdinal, nextAction: 'await_owner_quality' }) }
        if (action.state !== 'rework_authorized') return { status: status(projectId, 'waiting', action.detail, { ...details, taskId: task.id, role: 'reviewer', reworkOrdinal, nextAction: action.state === 'escalated' || action.state === 'blocked' ? 'human_decision' : 'await_owner_quality' }) }
        latestApproved = undefined
        continue
      }
      if (review.verdict === 'blocked') return { status: status(projectId, 'waiting', `Reviewer 报告卡点：${review.blockerReason ?? review.summary}；等待人工决策，未自动继续`, { ...details, taskId: task.id, role: 'reviewer', reworkOrdinal, reviewVerdict: 'blocked', reviewSummary: review.summary, nextAction: 'human_decision' }) }
      if (review.verdict === 'changes_requested') {
        if (reworkOrdinal >= record.source.budget.maxRework) return { status: status(projectId, 'waiting', `已达授权最大返工次数 ${record.source.budget.maxRework}；保留评审意见并等待人工决策`, { ...details, taskId: task.id, role: 'reviewer', reworkOrdinal, reviewVerdict: 'changes_requested', reviewSummary: review.summary, reviewFindings: review.findings.slice(0, 8).map(finding => `${finding.severity}: ${finding.description} → ${finding.requestedChange}`), nextAction: 'human_decision' }) }
        latestApproved = undefined
        continue
      }
      latestApproved = { taskId: task.id, reworkOrdinal, summary: review.summary }
      approved = true
      break
    }
    if (!approved) return { status: status(projectId, 'waiting', waitingReason, { ...details, taskId: task.id, nextAction: 'human_decision' }) }
  }
  const blocked = sourceWait ?? dependencyWait
  if (blocked) return blocked
  if (record.source.qualityManagementVersion === 1) return { status: status(projectId, 'waiting', '冻结子任务均已由Owner按标准验收；成果保留在项目对话，等待整体交付或约定的业务认可', { ...details, nextAction: 'none' }) }
  return { status: status(projectId, 'waiting', '技术评审通过；业务Task仍未验收或完成，等待人类业务验收', { ...details, ...(latestApproved ? { taskId: latestApproved.taskId, reworkOrdinal: latestApproved.reworkOrdinal, reviewVerdict: 'approved', reviewSummary: latestApproved.summary } : {}), nextAction: 'await_business_acceptance' }) }
}
function markDispatchUncertain(commandId: string, projectId: string): void {
  const database = store.getProjectDb()
  const command = database.prepare('SELECT grant_id FROM project_owner_execution_commands WHERE id=? AND project_id=?').get(commandId, projectId) as { grant_id: string } | undefined
  if (!command) return
  database.transaction(() => {
    const now = Date.now()
    database.prepare("UPDATE project_owner_execution_commands SET state='needs_reconcile', updated_at=? WHERE id=? AND state IN ('queued','running')").run(now, commandId)
    database.prepare("UPDATE project_owner_execution_grants SET state='needs_reconcile' WHERE id=? AND project_id=? AND state='active'").run(command.grant_id, projectId)
  })()
}
/** 仅在暂停已落库且命令尚未认领时保留排队；其他失败仍按未知启动处理。 */
function pausedBeforeClaim(commandId: string, projectId: string): boolean {
  const row = store.getProjectDb().prepare(`SELECT c.grant_id FROM project_owner_execution_commands c
    JOIN agent_executions e ON e.id=c.execution_id AND e.owner_command_id=c.id
    WHERE c.id=? AND c.project_id=? AND c.state='queued' AND e.status='queued' AND e.session_id=''
      AND NOT EXISTS (SELECT 1 FROM project_owner_execution_start_attempts a WHERE a.execution_id=e.id)`).get(commandId, projectId) as { grant_id: string } | undefined
  return Boolean(row && (store.getProject(projectId)?.archivedAt != null || readOwnerDispatchControl(projectId, row.grant_id).paused))
}

function readCurrentManagementBlocker(projectId: string, taskId?: string): string | undefined {
  const row = store.getProjectDb().prepare(`SELECT id,json_extract(payload,'$.kind') AS kind FROM project_owner_management_messages
    WHERE project_id=? AND json_extract(payload,'$.taskId') IS ?
      AND (json_extract(payload,'$.role')='user' OR json_extract(payload,'$.kind') IN
        ('attention','configuration_required','management_progress','execution_arranged','reply','delivery','planning_confirmation','plan_proposal','clarification'))
    ORDER BY rowid DESC LIMIT 1`).get(projectId, taskId ?? null) as { id: string; kind: string } | undefined
  if (row?.kind !== 'attention' && row?.kind !== 'configuration_required') return
  const message = getOwnerManagementMessage(projectId, row.id)
  if (message?.kind === 'configuration_required') {
    // 历史消息保留原文，当前阻塞原因随项目配置变化。
    const { ownerConfigurationReason } = require('./project-owner-runtime-binding') as typeof import('./project-owner-runtime-binding')
    const reason = ownerConfigurationReason(projectId)
    if (reason) return reason
    if (!getOwnerManagementDelegation(projectId, taskId).delegation) return '项目管理尚未授权。请确认项目预算和管理范围。'
    return
  }
  return message?.content.split('\n', 1)[0]?.slice(0, 420)
}

export function getOwnerAutonomousScheduleStatus(projectId: string, taskId?: string): OwnerAutonomousScheduleStatus {
  if (typeof projectId !== 'string' || !projectId.trim()) throw new Error('项目ID无效')
  if (taskId !== undefined && store.getTask(taskId)?.projectId !== projectId) throw new Error('Owner任务不属于当前项目')
  const evaluation = evaluate(projectId, taskId, false)
  const localWait = evaluation.action || (isOwnerWaitingForLocalResources(projectId) && (evaluation.status.state === 'no_grant' || evaluation.status.nextAction === 'await_owner_quality'))
    ? readOwnerLocalResourceWait() : null
  const execution = localWait ? withResourceWait(evaluation.status, localWait) : evaluation.status
  const { getOpenOwnerManagementQuestion } = require('./project-owner-management-questions') as typeof import('./project-owner-management-questions')
  const question = getOpenOwnerManagementQuestion(projectId, taskId)
  if (question) execution.waitingQuestion = question.taskId ? { taskId: question.taskId } : {}
  if (execution.grantId) {
    const db = store.getProjectDb()
    const published = db.prepare('SELECT 1 FROM project_owner_management_messages WHERE project_id=? AND event_id GLOB ? LIMIT 1')
      .get(projectId, `owner-delivery:${execution.grantId}:*`)
    if (published) return { ...execution, deliveryPublished: true }
    if (execution.state === 'waiting' && execution.nextAction === 'none') {
      const blocker = db.prepare('SELECT 1 FROM project_owner_management_messages WHERE project_id=? AND event_id=? LIMIT 1')
        .get(projectId, `owner-delivery-original-goal-blocked:${execution.grantId}`)
      if (blocker) return { ...execution, nextAction: 'human_decision', reason: '整体交付缺少原目标验收依据，请打开项目对话查看缺项。' }
    }
  }
  if (question || (execution.state !== 'no_grant' && !(execution.state === 'waiting' && execution.nextAction === 'await_owner_quality'))) return execution
  // 管理请求属于授权主体，调度状态的 taskId 可能是其材料化后的业务步骤。
  const grant = execution.grantId ? store.getProjectDb().prepare('SELECT task_id FROM project_owner_execution_grants WHERE id=?')
    .get(execution.grantId) as { task_id: string | null } | undefined : undefined
  const managementTaskId = grant ? grant.task_id ?? undefined : taskId
  const blocker = readCurrentManagementBlocker(projectId, managementTaskId)
  if (!blocker && execution.state !== 'no_grant') return execution
  const management = getOwnerManagementDelegation(projectId, managementTaskId)
  if (management.delegation && hasActiveOwnerManagementRequest(management.delegation.id)) {
    return { ...execution, state: 'waiting', reason: 'Owner 管理请求已排队或运行，等待结果。' }
  }
  if (management.initialPlanningRecovery) {
    return { ...execution, state: 'needs_reconcile', nextAction: 'human_decision', reason: '上次管理请求费用待核对。可在 Owner 对话确认重新规划，保留原费用预留。' }
  }
  if (blocker || management.state === 'attention') {
    return { ...execution, state: 'needs_reconcile', nextAction: 'human_decision', reason: blocker ?? management.attentionCheck?.outcomeDetail ?? management.detail }
  }
  if (execution.state === 'no_grant' && management.delegation) {
    if (management.state === 'active') return { ...execution, state: 'waiting', reason: '管理授权已生效，团队执行尚未获准。' }
    return { ...execution, state: 'waiting', nextAction: 'human_decision', reason: management.detail }
  }
  return execution
}

export async function approveOwnerEndpointCheck(subject: ProjectOwnerGoalSubject, validationId: string, credential?: string): Promise<boolean> {
  const { endpointApproval: approval, grantId } = evaluate(subject.projectId, subject.taskId).status
  if (approval?.validationId !== validationId || !grantId) throw new Error('真实接口确认已失效，请刷新后核对当前成果和授权')
  const grant = store.getProjectDb().prepare('SELECT * FROM project_owner_execution_grants WHERE id=? AND project_id=?').get(grantId, subject.projectId) as GrantRow
  const controlRevision = readOwnerDispatchControl(subject.projectId, grant.id).revision
  const expiresAt = Math.min(grant.expires_at, Date.now() + OWNER_ACTION_APPROVAL_TTL_MS)
  const recheckConfirmation = () => {
    const control = readOwnerDispatchControl(subject.projectId, grant.id)
    const latest = store.getProjectDb().prepare('SELECT id FROM project_owner_execution_grants WHERE project_id=? AND task_id IS ? ORDER BY issued_at DESC, rowid DESC LIMIT 1')
      .get(subject.projectId, grant.task_id) as { id: string } | undefined
    const current = getOwnerExecutionRevalidation({ projectId: subject.projectId, taskId: grant.task_id ?? undefined })
    if (Date.now() >= expiresAt || control.paused || control.revision !== controlRevision || latest?.id !== grant.id
      || current.status !== 'current' || current.revalidation?.id !== grant.revalidation_id
      || current.revalidation.revision !== grant.revalidation_revision || current.revalidation.integrityHash !== grant.revalidation_integrity_hash
      || getPilotPolicy(subject.projectId)?.revision !== grant.policy_revision) throw new Error('真实接口确认已失效')
  }
  const { runOwnerDevelopmentValidations } = await import('./development-validation-service')
  try {
    const results = await runOwnerDevelopmentValidations(approval.commandId, recheckConfirmation, { validationId, credential })
    return results.some(result => result.id === validationId && result.status === 'passed')
  } finally {
    requestOwnerManagementChanged({ projectId: subject.projectId }, () => true)
    requestOwnerAutonomousScheduleWake(subject.projectId)
  }
}
export async function runOwnerAutonomousSchedule(projectId: string, driver: OwnerAutonomousSchedulerDriver = defaultDriver): Promise<OwnerAutonomousScheduleStatus> {
  const pending = inFlight.get(projectId)
  if (pending) {
    rerunRequested.add(projectId)
    return pending
  }
  const task = (async (): Promise<OwnerAutonomousScheduleStatus> => {
    let evaluation = evaluate(projectId)
    const grantId = evaluation.status.grantId
    if (grantId) {
      const grant = store.getProjectDb().prepare('SELECT task_id, owner_management_delegation_id FROM project_owner_execution_grants WHERE id=?').get(grantId) as Pick<GrantRow, 'task_id' | 'owner_management_delegation_id'> | undefined
      if (grant?.owner_management_delegation_id) reportOwnerProjectBudgetCheckpoint(projectId, grant.task_id ?? undefined)
    }
    if (evaluation.status.state === 'paused') {
      try {
        const { recoverOwnerLateCompletions } = await import('./project-owner-late-completion-recovery')
        const { isAgentSessionActive } = await import('./agent-service')
        if (await recoverOwnerLateCompletions(projectId, isAgentSessionActive)) evaluation = evaluate(projectId)
      } catch (error) {
        console.warn('[Owner Scheduler] 迟到终态恢复检查失败，保留暂停:', error instanceof Error ? error.message : '未知错误')
      }
    }
    if (evaluation.status.state === 'waiting' && evaluation.status.nextAction === 'human_decision'
      && evaluation.status.role === 'reviewer' && evaluation.status.grantId && evaluation.status.taskId
      && evaluation.status.reworkOrdinal !== undefined) {
      try {
        const { grantId: reviewerGrantId, taskId, reworkOrdinal } = evaluation.status
        const reviewer = getRoleCommand(projectId, reviewerGrantId, taskId, 'reviewer', reworkOrdinal)
        const quality = reviewer ? readOwnerQualityAction(reviewer.id) : null
        const { recoverOwnerReviewEvidence } = await import('./project-owner-review-recovery')
        const { recoverOwnerCounterKeyboardEvidence } = await import('./project-owner-counter-supplement')
        if (recoverOwnerReviewEvidence(projectId, reviewerGrantId, taskId, reworkOrdinal)
          || (reviewer && (quality?.state === 'escalated' || quality?.state === 'blocked')
            && await recoverOwnerCounterKeyboardEvidence(projectId, reviewer.id))) {
          evaluation = evaluate(projectId)
          const { scanOwnerExecutionObservations } = await import('./project-owner-management-execution')
          scanOwnerExecutionObservations(projectId)
          requestOwnerAutonomousScheduleWake(projectId)
        }
      } catch (error) {
        console.warn('[Owner Scheduler] 评审原文恢复未通过核验，保留原记录:', error instanceof Error ? error.message : '未知错误')
      }
    }
    if (evaluation.sourceWait && getOwnerManager(projectId)?.status === 'active') {
      const { sourceWait, status: current } = evaluation
      appendOwnerManagementMessage({
        projectId, taskId: sourceWait.subjectTaskId, eventId: sourceWait.kind === 'source' ? ownerSourceWaitEvent(current.grantId!, sourceWait.taskId) : `owner-tool-wait:${current.grantId}:${sourceWait.taskId}`,
        role: 'assistant', kind: 'attention', content: current.reason,
      })
    }
    if (!evaluation.action) {
      const approval = evaluation.status.endpointApproval
      if (approval && grantId) {
        const scope = store.getProjectDb().prepare('SELECT task_id FROM project_owner_execution_grants WHERE project_id=? AND id=?')
          .get(projectId, grantId) as { task_id: string | null } | undefined
        appendOwnerManagementMessage({ projectId, taskId: scope?.task_id ?? undefined, eventId: `owner-endpoint-approval:${approval.validationId}`,
          role: 'assistant', kind: 'attention', content: '当前成果的本机检查已保留。请在项目对话确认本版本要访问的数据接口，之后我会继续验收。' })
      }
      return evaluation.status
    }
    const sample = prepareOwnerLocalResourceSample()
    if (sample) {
      await sample
      evaluation = evaluate(projectId)
      if (!evaluation.action) return evaluation.status
    }
    const localWait = readOwnerLocalResourceWait()
    if (localWait) {
      recheckOwnerLocalResources(projectId)
      return withResourceWait(evaluation.status, localWait)
    }
    if (evaluation.action.kind === 'validate') {
      const { runOwnerDevelopmentValidations } = await import('./development-validation-service')
      try { await runOwnerDevelopmentValidations(evaluation.action.commandId) }
      catch (error) {
        return { ...evaluation.status, state: 'waiting', nextAction: 'human_decision',
          reason: error instanceof Error ? error.message : '浏览器验证未能续接，已保留原成果。' }
      }
      const next = evaluate(projectId)
      if (!next.action || next.action.kind !== 'validate') rerunRequested.add(projectId)
      return next.status
    }
    if (evaluation.action.kind === 'dispatch') {
      try {
        const result = await driver.dispatch({ commandId: evaluation.action.commandId, ackFingerprint: evaluation.action.ackFingerprint, acknowledgeExecution: true })
        if (result.resourceBlocked) {
          recheckOwnerLocalResources(projectId)
          return withResourceWait(evaluate(projectId).status, readOwnerLocalResourceWait() ?? 'concurrency')
        }
        if (!result.started && !result.workspaceBlocked) {
          const execution = store.getAgentExecution(result.executionId)
          if (execution?.status === 'queued' && !pausedBeforeClaim(result.commandId, projectId)) markDispatchUncertain(result.commandId, projectId)
        }
      } catch {
        if (!pausedBeforeClaim(evaluation.action.commandId, projectId)) markDispatchUncertain(evaluation.action.commandId, projectId)
      }
      return evaluate(projectId).status
    }
    let queued: ReturnType<typeof reserveAndQueueAutonomousOwnerCommand>
    try {
      queued = driver.queue(evaluation.action.subject, evaluation.action.input)
    } catch (error) {
      return status(projectId, 'waiting', error instanceof Error ? error.message : 'Owner自主命令预留失败', { grantId: evaluation.status.grantId, ...usageDetails(evaluation.status.grantId ?? '') })
    }
    try {
      const result = await driver.dispatch({ commandId: queued.commandId, ackFingerprint: queued.ackFingerprint, acknowledgeExecution: true })
      if (result.resourceBlocked) {
        recheckOwnerLocalResources(projectId)
        return withResourceWait(evaluate(projectId).status, readOwnerLocalResourceWait() ?? 'concurrency')
      }
      if (!result.started && !result.workspaceBlocked && store.getAgentExecution(result.executionId)?.status === 'queued' && !pausedBeforeClaim(result.commandId, projectId)) markDispatchUncertain(result.commandId, projectId)
    } catch {
      if (!pausedBeforeClaim(queued.commandId, projectId)) markDispatchUncertain(queued.commandId, projectId)
    }
    return evaluate(projectId).status
  })()
  inFlight.set(projectId, task)
  try { return await task }
  finally {
    if (inFlight.get(projectId) === task) inFlight.delete(projectId)
    if (rerunRequested.delete(projectId)) {
      queueMicrotask(() => {
        void runOwnerAutonomousSchedule(projectId, driver).catch(error => {
          console.error('[Owner Scheduler] 合并唤醒调度失败:', error)
        })
      })
    }
  }
}
export function startOwnerAutonomousScheduler(): void {
  if (lifecycleStarted) return
  const projects = store.listProjects(false)
  lifecycleStarted = true
  onOwnerAutonomousScheduleWake(projectId => { void runOwnerAutonomousSchedule(projectId).catch(error => console.error('[Owner Scheduler] 事件调度失败:', error)) })
  onProjectChainChange(requestOwnerAutonomousScheduleWake)
  for (const project of projects) requestOwnerAutonomousScheduleWake(project.id)
}
