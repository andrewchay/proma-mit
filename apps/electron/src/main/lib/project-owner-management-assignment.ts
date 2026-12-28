import { supportsOwnerExecutionKind, supportsOwnerMixedTeam } from '@gravitas/shared'
/** 将Owner方案接入现有团队；成果反馈形成的新方案须经用户确认后才启动。 */
import { createHash, randomUUID } from 'node:crypto'
import type { OwnerExecutionPreparationInput, OwnerManagementEvent, OwnerTeamWorkspaceProposal } from '@gravitas/shared'
import { getProjectOwnerPlanDraft, getProjectOwnerPlanningContext, isOwnerRevisionCurrentForAutomation, ownerPlanRequestsUserConfirmation } from './project-owner-plan-service'
import { getOwnerRuntimeBinding } from './project-owner-runtime-binding'
import { getCurrentOwnerExecutionAssignmentContext } from './project-owner-execution-assignment-context-service'
import { OwnerExecutionAssignmentCapabilityError, ownerAssignmentContextMatchesApprovalTransition, ownerAssignmentContextsEquivalent, parseOwnerExecutionAssignmentContext } from './project-owner-execution-assignment-context'
import { listOwnerExecutionAssignmentRuns, prepareOwnerExecutionAssignment } from './project-owner-execution-assignment-service'
import { getOwnerExecutionPreparation } from './project-owner-execution-preparation'
import { getOwnerManagementClaim, getOwnerManagementDelegation } from './project-owner-management-delegation'
import { getOwnerPlanningRunOutcome, getOwnerPlanningRunReceipt, recoverLegacyOwnerAssignmentProposal } from './project-owner-planning-run-service'
import { readOwnerPlanningSnapshot, resolveOwnerPlanningTask } from './project-owner-planning-source'
import { appendOwnerManagementMessage, appendOwnerManagementTrace, findOwnerWorkspaceSuggestion, listPendingOwnerManagementEvents, recordOwnerManagementAssignmentProtocolRetry } from './project-owner-management-store'
import { getPilotPolicy } from './project-pilot-policy'
import { getOwnerTeamWorkspaceProposal } from './project-owner-team-workspace-access'
import { ensureOwnerDefaultTeam } from './project-owner-default-team'
import { saveOwnerExecutionStartIntent } from './project-owner-execution-start-intent'
import { hasCompleteOwnerManagementDelivery } from './project-owner-management-delivery'
import { MARKDOWN_BROWSER_VERIFICATION_MISMATCH, MILES_CONVERSION_VERIFICATION_MISSING, OWNER_BROWSER_BEHAVIOR_MISSING, OWNER_BROWSER_FIXTURE_MISSING, OWNER_CONTROLLED_DEVELOPMENT_SCOPE_REJECTION, OWNER_ENDPOINT_CHECK_MISSING, OWNER_ENDPOINT_SOURCE_MISMATCH, OWNER_UNKNOWN_REVIEWER_REJECTION } from './project-owner-execution-assignment-protocol'
import { OWNER_BROWSER_CASE_INVALID } from './owner-runtime-browser-case'
import { OWNER_ENDPOINT_CHECK_INVALID } from './owner-runtime-endpoint-check'
import * as store from './project-sqlite-store'

export function isRecoverableOwnerAssignmentRejection(detail: string): boolean {
  // 仅对已知可纠正的模型协议错误在原预算内重排。
  return ['Owner安排必须由未承担执行岗位的独立评审员审核', 'Owner人员安排必须完整覆盖所选步骤的全部岗位', 'Owner人员安排提案格式无效或夹带未授权字段', 'Owner绿地研发允许范围必须覆盖全部目标文件', OWNER_CONTROLLED_DEVELOPMENT_SCOPE_REJECTION, OWNER_UNKNOWN_REVIEWER_REJECTION, MARKDOWN_BROWSER_VERIFICATION_MISMATCH, MILES_CONVERSION_VERIFICATION_MISSING, OWNER_BROWSER_BEHAVIOR_MISSING, OWNER_BROWSER_FIXTURE_MISSING, OWNER_BROWSER_CASE_INVALID, OWNER_ENDPOINT_CHECK_MISSING, OWNER_ENDPOINT_CHECK_INVALID, OWNER_ENDPOINT_SOURCE_MISMATCH].includes(detail)
}

export { ownerAssignmentFailureReason } from './project-owner-failure-reason'
import { ownerAssignmentFailureReason } from './project-owner-failure-reason'

/** 仅完整、成功终态且仅被已知岗位覆盖、独立评审或绿地写入范围协议拒绝的安排，允许在原预算内续跑一次。 */
export function queueOwnerAssignmentProtocolRetry(projectId: string, taskId: string | undefined, executionId: string): boolean {
  const outcome = getOwnerPlanningRunOutcome(executionId)
  const receipt = outcome ? getOwnerPlanningRunReceipt(outcome.receiptId) : null
  if (!outcome || outcome.state !== 'failed' || !isRecoverableOwnerAssignmentRejection(outcome.detail)
    || !receipt || receipt.projectId !== projectId || receipt.executionId !== executionId || receipt.purpose !== 'owner_execution_assignment'
    || !receipt.validTerminal || receipt.stopped || receipt.error || receipt.runtimeResult?.subtype !== 'success' || receipt.runtimeResult.finish_reason !== 'stop'
    || !receipt.usage || !Number.isSafeInteger(receipt.usage.inputTokens) || receipt.usage.inputTokens === null || receipt.usage.inputTokens < 0
    || !Number.isSafeInteger(receipt.usage.outputTokens) || receipt.usage.outputTokens === null || receipt.usage.outputTokens < 0) return false
  if (outcome.detail === OWNER_CONTROLLED_DEVELOPMENT_SCOPE_REJECTION && recoverLegacyOwnerAssignmentProposal(executionId)?.state === 'proposed') return true
  const source = readOwnerPlanningSnapshot(receipt.planningTaskId)
  const claim = getOwnerManagementClaim(receipt.planningTaskId)
  const plan = getProjectOwnerPlanDraft(projectId, taskId)
  const delegation = getOwnerManagementDelegation(projectId, taskId)
  if (!source || source.link.projectId !== projectId || source.link.targetTaskId !== taskId || !source.assignmentContext
    || !plan || plan.state !== 'confirmed' || source.link.planRevision < plan.revision - 1 || source.link.planRevision > plan.revision
    || delegation.state !== 'active' || !delegation.delegation?.autonomousExecution
    || claim?.executionId !== executionId || claim.delegationId !== delegation.delegation.id) return false
  const binding = getOwnerRuntimeBinding(projectId)
  const planningContext = getProjectOwnerPlanningContext(projectId, taskId)
  if (!binding) return false
  const current = getCurrentOwnerExecutionAssignmentContext({ projectId, ...(taskId ? { taskId } : {}) }, {
    requestId: `protocol-retry-check:${executionId}`, expectedBindingRevision: binding.revision,
    expectedGoalRevision: planningContext.goal.revision, expectedPlanRevision: plan.revision,
    expectedPlanFingerprint: plan.planFingerprint, expectedContextFingerprint: planningContext.fingerprint,
  })
  if (!ownerAssignmentContextsEquivalent(source.assignmentContext, current.context)
    && !ownerAssignmentContextMatchesApprovalTransition(source.assignmentContext, current.context)) return false
  const previousRetry = store.getProjectDb().prepare("SELECT 1 FROM project_owner_management_events WHERE project_id = ? AND json_extract(payload, '$.kind') = 'assignment_recheck' AND json_extract(payload, '$.taskId') IS ? AND json_extract(payload, '$.sourceRevision') = ? AND json_extract(payload, '$.sourceId') LIKE 'protocol-retry:%' LIMIT 1").get(projectId, taskId ?? null, plan.revision)
  if (previousRetry) return false
  const retry = recordOwnerManagementAssignmentProtocolRetry(projectId, plan.revision, executionId, taskId)
  appendOwnerManagementMessage({ projectId, eventId: `assignment-protocol-retry-progress:${executionId}`, ...(taskId ? { taskId } : {}), role: 'assistant', kind: 'management_progress', planningTaskId: receipt.planningTaskId, content: '上一条团队安排有完整运行记录，但未通过团队或研发范围校验。我已在当前项目授权和预算内重新安排一次；原记录保留，不会循环重试。' })
  return retry.kind === 'assignment_recheck'
}

function assignmentConversationEvent(event: OwnerManagementEvent, eventId: string) {
  // 任务消息使用新的事件标识，保留旧版已写到项目对话的历史记录。
  return { projectId: event.projectId, ...(event.taskId ? { taskId: event.taskId, eventId: `${eventId}:task-owner` } : { eventId }) }
}

export function hasMaterializedOwnerPlan(projectId: string, taskId: string | undefined, fingerprint: string): boolean {
  return Boolean(store.getProjectDb().prepare('SELECT 1 FROM project_owner_task_step_links WHERE project_id=? AND subject_key=? AND plan_fingerprint=? LIMIT 1')
    .get(projectId, taskId ? `task:${taskId}` : 'project', fingerprint))
}

function hasArrangedMessage(projectId: string, planningTaskId: string): boolean {
  return Boolean(store.getProjectDb().prepare("SELECT id FROM project_owner_management_messages WHERE project_id = ? AND json_extract(payload, '$.planningTaskId') = ? AND json_extract(payload, '$.kind') = 'execution_arranged' LIMIT 1").get(projectId, planningTaskId))
}

export function prepareOwnerManagementAssignment(event: OwnerManagementEvent): void {
  const view = event.kind === 'delegation_confirmed' ? getOwnerManagementDelegation(event.projectId, event.taskId) : null
  if (view && (view.state !== 'active' || !view.delegation || view.delegation.id !== event.sourceId)) return
  const plan = getProjectOwnerPlanDraft(event.projectId, event.taskId)
  if (!plan || !['proposed', 'confirmed'].includes(plan.state)
    || event.kind === 'planning_result' && (plan.state !== 'proposed' || plan.sourceRun?.executionId !== event.sourceId || plan.goalRevision !== event.sourceRevision)
    || event.kind === 'plan_confirmed' && (plan.state !== 'confirmed' || plan.revision !== event.sourceRevision)
    || event.kind === 'assignment_recheck' && (plan.revision !== event.sourceRevision || (plan.state !== 'proposed' && !(plan.state === 'confirmed' && (event.sourceId?.startsWith('protocol-retry:') || event.sourceId?.startsWith('manual-retry:')))))
    || event.kind === 'team_changed' && plan.revision !== event.sourceRevision
    || event.kind === 'team_changed' && plan.state !== 'confirmed' && !(plan.state === 'proposed' && event.sourceId?.startsWith('team-access:') && getOwnerManagementDelegation(event.projectId, event.taskId).state === 'active')
    || !['planning_result', 'plan_confirmed', 'team_changed', 'delegation_confirmed', 'assignment_recheck'].includes(event.kind)) return
  // 任务建立后，迟到的方案确认、团队变更和授权事件都不能为同一版本再请求安排。
  if (event.kind !== 'assignment_recheck' && plan.state === 'confirmed' && hasMaterializedOwnerPlan(event.projectId, event.taskId, plan.planFingerprint)) return
  if ((plan.state === 'proposed' && ownerPlanRequestsUserConfirmation(plan))
    || !isOwnerRevisionCurrentForAutomation(plan) || hasCompleteOwnerManagementDelivery(event.projectId, event.taskId, plan)) return
  const binding = getOwnerRuntimeBinding(event.projectId)
  if (!binding) throw new Error('Owner安排缺少有效模型绑定')
  // 默认建队优先于外部工作区建议：项目已授权工作区内能按方案自动补齐团队时，不要求扩大项目资料范围。
  ensureOwnerDefaultTeam(event.projectId, binding, plan.proposal.steps.map(step => step.roleKey), plan.proposal.steps.some(step => step.deliveryKind === 'development'))
  const context = getProjectOwnerPlanningContext(event.projectId, event.taskId)
  const requestKey = createHash('sha256').update(event.id).digest('hex').slice(0, 32)
  const input = { requestId: `management-assignment:${requestKey}`, expectedBindingRevision: binding.revision, expectedGoalRevision: context.goal.revision, expectedPlanRevision: plan.revision, expectedPlanFingerprint: plan.planFingerprint, expectedContextFingerprint: context.fingerprint }
  const subject = `${event.projectId}:${event.taskId ?? 'project'}:${plan.revision}`
  const assignmentEventId = (fingerprint: string) => event.kind === 'team_changed'
    ? `team-assignment:${subject}:${fingerprint}` : event.id
  const trace = (phase: 'assignment_preparation' | 'assignment_run', state: 'started' | 'queued' | 'completed' | 'failed' | 'blocked', detailCode: 'team_check' | 'provider_pending' | 'result_ready' | 'decision_required', suffix: string) => appendOwnerManagementTrace({ eventId: `owner-trace:${phase}:${assignmentEventId(suffix)}:${state}`, projectId: event.projectId, ...(event.taskId ? { taskId: event.taskId } : {}), phase, state, createdAt: Date.now(), detailCode })
  const reportCapability = (reason: string, content: string, proposal?: OwnerTeamWorkspaceProposal) => {
    trace('assignment_preparation', 'blocked', 'team_check', reason)
    // 范围指纹已绑定方案、授权、工作区和团队。兼容旧消息的不同事件前缀及授权后缀，保留原确认入口。
    let fingerprint: string
    if (proposal) {
      const prior = findOwnerWorkspaceSuggestion(event.projectId, event.taskId, proposal.scopeFingerprint)
      if (prior?.teamWorkspaceProposal?.workspaceId === proposal.workspaceId) return
      fingerprint = `workspace:${proposal.scopeFingerprint}`
    } else {
      // 无候选时，规划上下文不含授权。换一次授权要重新说明缺员，同一次授权的复查则复用原提示。
      const grant = view ?? getOwnerManagementDelegation(event.projectId, event.taskId)
      fingerprint = `${reason}:${input.expectedContextFingerprint}`
      if (grant.state === 'active' && grant.delegation) fingerprint += `:${grant.delegation.id}`
    }
    appendOwnerManagementMessage({
      ...assignmentConversationEvent(event, `owner-capability:${subject}:${fingerprint}`),
      role: 'assistant', kind: 'attention', content, ...(proposal ? { teamWorkspaceProposal: proposal } : {}),
    })
  }
  trace('assignment_preparation', 'started', 'team_check', String(plan.revision))
  let source: ReturnType<typeof getCurrentOwnerExecutionAssignmentContext>
  try { source = getCurrentOwnerExecutionAssignmentContext({ projectId: event.projectId, ...(event.taskId ? { taskId: event.taskId } : {}) }, input) }
  catch (cause) {
    const reason = cause instanceof Error ? cause.message : ''
    const prefix = plan.state === 'proposed' ? '目标和方案已保留，方案仍待你确认；' : '目标和已确认方案已保留；'
    const genericNextStep = '我暂时找不到可承担这项工作的合格团队，所以工作尚未开始。目标和方案已保留。我会在团队配置发生变化时自动重新核对；如需调整交付目标或验收标准，会先回来和你商量。'
    const message = cause instanceof OwnerExecutionAssignmentCapabilityError
      ? cause.reason === 'no-executable-employee'
        ? `当前获准用于本项目的工作区里没有能承担这项工作的员工，因此这部分工作还没有派工。${prefix}${genericNextStep}`
        : `当前团队不足以同时完成执行和独立检查，因此这部分工作还没有派工。${prefix}${genericNextStep}`
      : (reason.includes('没有符合岗位模板的独立评审员') || reason.includes('缺少可独立检查成果的另一位员工')) ? `当前团队没有可独立检查成果的员工，因此这部分工作还没有派工。${prefix}${genericNextStep}`
        : reason.includes('没有可用执行人员') ? `当前获准用于本项目的工作区里没有可用执行员工，因此这部分工作还没有派工。${prefix}${genericNextStep}`
          : null
    if (!message) throw cause
    const teamWorkspaceProposal = getOwnerTeamWorkspaceProposal(event.projectId, event.taskId) ?? undefined
    const nextStep = teamWorkspaceProposal
      ? `为推进当前方案，我建议将“${teamWorkspaceProposal.workspaceName}”工作区纳入本项目资料范围；其中的资料、技能和配置会用于后续工作。确认后我会继续安排团队。`
      : genericNextStep
    const actionableMessage = message.replace(genericNextStep, nextStep)
    reportCapability(cause instanceof OwnerExecutionAssignmentCapabilityError ? cause.reason : reason, actionableMessage, teamWorkspaceProposal)
    return
  }
  trace('assignment_preparation', 'completed', 'team_check', source.context.contextFingerprint)
  // 计划只发生确认版本变化时，复用原团队候选；实际写入范围仍由主进程核对。
  const independentlyConfirmedNarrowing = plan.actor === 'system:owner-manager' && plan.proposal.deliveryFeedbackAssessment?.authorizationImpact === 'additional_confirmation'
  const grant = view?.delegation
  // 仅续期管理（未授权启动）时，旧提案阶段已生成的安排在方案确认后仍然可用。
  const reuseArranged = grant && !grant.startApproval && !grant.autonomousExecution
  if (event.kind === 'plan_confirmed' || reuseArranged) {
    const prepared = store.getProjectDb().prepare("SELECT planning_task_id, assignment_snapshot FROM project_owner_planning_links WHERE project_id = ? AND json_extract(payload, '$.purpose') = 'owner_execution_assignment' AND json_extract(payload, '$.targetTaskId') IS ? AND json_extract(payload, '$.planRevision') = ? ORDER BY rowid DESC").all(event.projectId, event.taskId ?? null, plan.revision - 1) as Array<{ planning_task_id: string; assignment_snapshot: string | null }>
    const reusable = prepared.find(row => {
      if (!row.assignment_snapshot || (reuseArranged && !hasArrangedMessage(event.projectId, row.planning_task_id))) return false
      try {
        const previous = parseOwnerExecutionAssignmentContext(JSON.parse(row.assignment_snapshot))
        if (!ownerAssignmentContextMatchesApprovalTransition(previous, source.context)) return false
        const resolved = resolveOwnerPlanningTask(row.planning_task_id, true)
        return Boolean(resolved?.assignmentContext && ownerAssignmentContextMatchesApprovalTransition(resolved.assignmentContext, source.context))
      } catch { return false }
    })
    if (reusable) {
      if (independentlyConfirmedNarrowing && !reuseArranged) {
        const execution = store.listAgentExecutionsByEntity('task', reusable.planning_task_id).at(0)
        const outcome = execution ? getOwnerPlanningRunOutcome(execution.id) : null
        if (outcome) projectOwnerManagementAssignmentResult({
          ...event, id: `narrowed-assignment:${outcome.executionId}`, kind: 'assignment_result', sourceId: outcome.executionId,
        })
        else if (execution && !['queued', 'running'].includes(execution.status)) appendOwnerManagementMessage({
          projectId: event.projectId, ...(event.taskId ? { taskId: event.taskId } : {}),
          eventId: `narrowed-assignment-missing:${execution.id}`, role: 'assistant', kind: 'attention',
          content: '已核对修订范围。原团队安排已经结束，但缺少可用结论，需要先核对原运行记录。',
        })
      }
      return
    }
  }
  const roles = [...new Set(source.context.steps.map(step => step.roleKey))]
  const completeTeam = source.context.workspaces.some(workspace => source.context.candidates.some(reviewer => {
    if ((source.context.teamContractVersion === undefined && !['reviewer', 'delivery-verifier'].includes(reviewer.roleTemplateId ?? '')) || !reviewer.workspaceIds.includes(workspace.id)) return false
    const typed = source.context.steps.every(step => step.deliveryKind !== undefined)
    const kindForStep = (step: typeof source.context.steps[number]) => step.deliveryKind === 'development' ? 'development' : 'controlled'
    const reviewerKinds = [...new Set(source.context.steps.map(kindForStep))]
    if (typed && reviewerKinds.some(kind => !supportsOwnerExecutionKind(reviewer, kind))) return false
    return roles.every(role => source.context.candidates.some(employee => employee.id !== reviewer.id && (source.context.teamContractVersion !== undefined || employee.roleTemplateId === role)
      && employee.workspaceIds.includes(workspace.id) && (typed
        ? source.context.steps.filter(step => step.roleKey === role).every(step => supportsOwnerExecutionKind(employee, kindForStep(step)))
        : source.context.executionKinds.some(kind => supportsOwnerExecutionKind(employee, kind) && supportsOwnerExecutionKind(reviewer, kind)))
      && (source.context.teamContractVersion === 3 ? supportsOwnerMixedTeam([employee, reviewer]) : employee.channelId === reviewer.channelId && employee.modelId === reviewer.modelId && employee.runtime === reviewer.runtime)))
  }))
  if (!completeTeam) {
    const prefix = plan.state === 'proposed' ? '目标和方案已保留，方案仍待你确认；' : '目标和已确认方案已保留；'
    const teamWorkspaceProposal = getOwnerTeamWorkspaceProposal(event.projectId, event.taskId) ?? undefined
    const nextStep = teamWorkspaceProposal
      ? `为推进当前方案，我建议将“${teamWorkspaceProposal.workspaceName}”工作区纳入本项目资料范围；其中的资料、技能和配置会用于后续工作。确认后我会继续安排团队。`
      : '我暂时找不到可承担这项工作的合格团队，所以工作尚未开始；扩大项目资料范围也不能解决当前团队配置问题。目标和方案已保留。我会在团队配置发生变化时自动重新核对；如需调整交付目标或验收标准，会先回来和你商量。'
    reportCapability('team-contract-incomplete', `当前团队不足以覆盖方案需要的执行岗位和独立检查，因此这部分工作还没有派工。${prefix}${nextStep}`, teamWorkspaceProposal)
    return
  }
  // 只复用同一已确认方案和完整候选快照，人工旧入口也不能导致重复准备。
  const existing = store.getProjectDb().prepare("SELECT planning_task_id FROM project_owner_planning_links WHERE project_id = ? AND json_extract(payload, '$.purpose') = 'owner_execution_assignment' AND json_extract(payload, '$.targetTaskId') IS ? AND json_extract(payload, '$.assignmentContextFingerprint') = ? ORDER BY rowid DESC LIMIT 1").get(event.projectId, event.taskId ?? null, source.context.contextFingerprint) as { planning_task_id: string } | undefined
  const startApproval = (view ?? getOwnerManagementDelegation(event.projectId, event.taskId)).delegation?.startApproval
  if (existing && event.kind === 'plan_confirmed' && !startApproval) return
  if (existing && event.kind === 'delegation_confirmed' && !startApproval) {
    if (hasArrangedMessage(event.projectId, existing.planning_task_id)) return
    const execution = store.getProjectDb().prepare("SELECT status FROM agent_executions WHERE entity_type = 'task' AND entity_id = ? ORDER BY started_at DESC LIMIT 1").get(existing.planning_task_id) as { status: string } | undefined
    // 已准备但尚未派发的安排仍待后台调度，不是已结束且缺少结论。
    if (!execution || ['queued', 'running'].includes(execution.status)) return
    if (listPendingOwnerManagementEvents(event.projectId).some(pending => pending.kind === 'assignment_result' && pending.taskId === event.taskId)) return
    const previousRun = listOwnerExecutionAssignmentRuns({ projectId: event.projectId, ...(event.taskId ? { taskId: event.taskId } : {}) }).find(run => run.link.planningTaskId === existing.planning_task_id && run.sourceStatus === 'current')
    const previousOutcome = previousRun?.outcomes.at(-1)
    if (previousOutcome) {
      projectOwnerManagementAssignmentResult({ id: `assignment-replay:${previousOutcome.executionId}`, projectId: event.projectId, kind: 'assignment_result', ...(event.taskId ? { taskId: event.taskId } : {}), sourceRevision: plan.revision, sourceId: previousOutcome.executionId, createdAt: Date.now(), consumedAt: null })
      return
    }
    appendOwnerManagementMessage({ ...assignmentConversationEvent(event, assignmentEventId(`existing-terminal:${existing.planning_task_id}`)), role: 'assistant', kind: 'attention', planningTaskId: existing.planning_task_id, content: '我找到此前为当前方案准备的人员安排，但它已结束且没有可展示的安排结论。我没有重复发送请求；需要先核对原运行记录，再决定是否重新安排。' })
    return
  }
  const planningTaskId = prepareOwnerExecutionAssignment({ projectId: event.projectId, ...(event.taskId ? { taskId: event.taskId } : {}) }, input).planningTaskId
  trace('assignment_run', 'queued', 'provider_pending', source.context.contextFingerprint)
  appendOwnerManagementMessage({ ...assignmentConversationEvent(event, assignmentEventId(source.context.contextFingerprint)), role: 'assistant', kind: 'management_progress', planningTaskId, content: plan.state === 'proposed' ? '我正在依据已授权的项目目标和预算准备团队安排；完成后会继续执行和独立检查。如遇到范围外事项，我会回来与你商量。' : '我正在依据已确认方案和项目授权推进团队安排；完成后会继续执行和独立检查。如遇到范围外事项，我会回来与你商量。' })
}

export function projectOwnerManagementAssignmentResult(event: OwnerManagementEvent): void {
  if (!event.sourceId) throw new Error('Owner安排结论缺少准确运行来源')
  const outcome = getOwnerPlanningRunOutcome(event.sourceId)
  const receipt = outcome ? getOwnerPlanningRunReceipt(outcome.receiptId) : null
  const source = receipt ? readOwnerPlanningSnapshot(receipt.planningTaskId) : null
  if (!outcome || !receipt || receipt.projectId !== event.projectId || receipt.executionId !== event.sourceId || receipt.purpose !== 'owner_execution_assignment' || source?.link.targetTaskId !== event.taskId) throw new Error('Owner安排结论与当前项目身份不一致')
  if (outcome.state === 'failed' && queueOwnerAssignmentProtocolRetry(event.projectId, event.taskId, event.sourceId)) return
  try { resolveOwnerPlanningTask(receipt.planningTaskId, true) }
  catch {
    if (queueOwnerAssignmentProtocolRetry(event.projectId, event.taskId, event.sourceId)) return
    const plan = getProjectOwnerPlanDraft(event.projectId, event.taskId)
    if (!plan || !['proposed', 'confirmed'].includes(plan.state)) return
    const nextEvent: OwnerManagementEvent = plan.state === 'proposed' && plan.sourceRun
      ? { ...event, id: `${event.id}:plan:${plan.planFingerprint}`, kind: 'planning_result', sourceId: plan.sourceRun.executionId, sourceRevision: plan.goalRevision }
      : { ...event, id: `${event.id}:plan:${plan.planFingerprint}`, kind: 'plan_confirmed', sourceRevision: plan.revision }
    prepareOwnerManagementAssignment(nextEvent)
    return
  }
  if (outcome.state !== 'proposed' || !outcome.assignmentProposal) {
    appendOwnerManagementTrace({ eventId: `owner-trace:assignment-result:${event.id}:failed`, projectId: event.projectId, ...(event.taskId ? { taskId: event.taskId } : {}), phase: 'assignment_run', state: outcome.state === 'needs_clarification' ? 'waiting' : 'failed', createdAt: Date.now(), detailCode: outcome.state === 'needs_clarification' ? 'decision_required' : 'result_ready' })
    // 把可核对的失败原因写进对话，Owner 才能如实回答“需要核对什么”，而不是含糊其辞。
    const reason = ownerAssignmentFailureReason(outcome.detail)
    appendOwnerManagementMessage({ ...assignmentConversationEvent(event, event.id), role: 'assistant', kind: 'attention', content: `这次人员安排没有得到可继续使用的结果。${reason ? `原因：${reason}。` : ''}我已保留原记录；除非确认可以修复，否则不会自动重复调用。` })
    return
  }
  appendOwnerManagementTrace({ eventId: `owner-trace:assignment-result:${event.id}:completed`, projectId: event.projectId, ...(event.taskId ? { taskId: event.taskId } : {}), phase: 'assignment_run', state: 'completed', createdAt: Date.now(), detailCode: 'result_ready' })
  const latest = store.getProjectDb().prepare("SELECT planning_task_id FROM project_owner_planning_links WHERE project_id = ? AND json_extract(payload, '$.purpose') = 'owner_execution_assignment' AND json_extract(payload, '$.targetTaskId') IS ? ORDER BY rowid DESC LIMIT 1").get(event.projectId, event.taskId ?? null) as { planning_task_id: string } | undefined
  if (latest?.planning_task_id !== receipt.planningTaskId) return
  const resolved = resolveOwnerPlanningTask(receipt.planningTaskId, true)
  if (!resolved) throw new Error('Owner安排来源无法核验')
  const plan = getProjectOwnerPlanDraft(event.projectId, event.taskId)
  const subject = { projectId: event.projectId, ...(event.taskId ? { taskId: event.taskId } : {}) }
  if (plan && !isOwnerRevisionCurrentForAutomation(plan)) {
    appendOwnerManagementMessage({ ...assignmentConversationEvent(event, `${event.id}:revision-changed`), role: 'assistant',
      kind: 'attention', content: '团队安排结果已保留。最新意见、交付版本或授权已变化，本次未按旧修订启动员工。' })
    return
  }
  const delegationView = getOwnerManagementDelegation(event.projectId, event.taskId)
  const delegation = delegationView.delegation
  const startApproval = delegation?.startApproval
  const narrowedAssignment = plan?.actor === 'system:owner-manager' && delegation?.autonomousWorkspaceEditVersion === 1
    && plan.proposal.deliveryFeedbackAssessment?.authorizationImpact === 'additional_confirmation'
    && resolved.link.planRevision === plan.revision - 1
  const matchesStartApproval = Boolean(startApproval && plan?.state === 'confirmed'
    && plan.revision === startApproval.expectedPlanRevision + 1 && plan.goalRevision === startApproval.expectedGoalRevision
    && plan.planFingerprint === startApproval.planFingerprint && plan.contextFingerprint === startApproval.contextFingerprint
    && resolved.link.planRevision === plan.revision)
  const withinAutonomousProjectGrant = Boolean(delegation?.autonomousExecution && delegationView.state === 'active'
    && plan?.state === 'confirmed' && (resolved.link.planRevision === plan.revision || narrowedAssignment))
  if (startApproval && (!matchesStartApproval || delegationView.state !== 'active' || !delegation)) {
    appendOwnerManagementMessage({ projectId: event.projectId, eventId: `${event.id}:approved-start-stale`, role: 'assistant', kind: 'attention', ...(event.taskId ? { taskId: event.taskId } : {}), content: delegationView.state === 'active'
      ? '我发现已确认的目标或方案来源发生变化，因此没有启动团队。原方案、安排和预算记录都已保留；请在这里重新核对结果范围。'
      : `已确认的工作安排仍保留，但持续管理预算${delegationView.state === 'exhausted' ? '已用尽' : '已失效或需要核对'}，所以我没有启动团队。请在这里核对预算或授权状态后再继续。` })
    return
  }
  if (delegation?.autonomousExecution && delegationView.state !== 'active') {
    const reason = delegationView.state === 'exhausted' ? '项目管理预算预留不足' : '项目管理授权需要核对'
    appendOwnerManagementMessage({ projectId: event.projectId, eventId: `${event.id}:autonomous-start-blocked`, role: 'assistant', kind: 'attention', ...(event.taskId ? { taskId: event.taskId } : {}), content: `团队安排已完成，但${reason}，员工尚未启动。已有方案和费用记录都已保留；请在项目对话中核对授权后继续。` })
    return
  }
  if ((matchesStartApproval || withinAutonomousProjectGrant) && plan && delegation && delegationView.state === 'active') {
    const selectedSteps = plan.proposal.steps.filter(step => outcome.assignmentProposal!.selectedStepKeys.includes(step.key))
    // 执行准备按稳定roleKey排序并要求首个岗位员工与executor一致；这里先统一排序再确定主执行员工。
    const roleAssignments = outcome.assignmentProposal.assignments
      .map(({ roleKey, employeeId }) => ({ roleKey, employeeId }))
      .sort((left, right) => left.roleKey.localeCompare(right.roleKey))
    const firstExecutor = roleAssignments.find(item => selectedSteps.some(step => step.roleKey === item.roleKey))
    const roles = [...new Set(selectedSteps.map(step => step.roleKey))].sort()
    const assignedRoles = [...new Set(roleAssignments.map(item => item.roleKey))].sort()
    const policy = getPilotPolicy(event.projectId)
    const remainingCost = delegation.maxCostMicros - delegationView.reservedCostMicros
    const executionPreparation = getOwnerExecutionPreparation(subject)
    if (!selectedSteps.length || !firstExecutor || JSON.stringify(roles) !== JSON.stringify(assignedRoles)
      || selectedSteps.length !== outcome.assignmentProposal.selectedStepKeys.length
      || selectedSteps.some(step => !step.dependencies.every(dependency => outcome.assignmentProposal!.selectedStepKeys.includes(dependency)))) {
      appendOwnerManagementMessage({ projectId: event.projectId, eventId: `${event.id}:approved-start-invalid`, role: 'assistant', kind: 'attention', ...(event.taskId ? { taskId: event.taskId } : {}), content: '我已完成团队安排，但无法将它完整映射到你确认的方案步骤，因此没有启动员工。方案与安排已保留，需核对后再继续。' })
      return
    }
    if (!Number.isSafeInteger(remainingCost) || remainingCost < 1) {
      appendOwnerManagementMessage({ projectId: event.projectId, eventId: `${event.id}:approved-start-budget`, role: 'assistant', kind: 'attention', ...(event.taskId ? { taskId: event.taskId } : {}), content: '团队安排已完成，但管理费用额度已无可用余额，因此我没有启动员工。方案和安排都已保留；请核对已用额度后再决定是否继续。' })
      return
    }
    let developmentScope = outcome.assignmentProposal.developmentScope
    if (plan.proposal.deliveryFeedbackAssessment && (developmentScope || narrowedAssignment)) {
      const { readOwnerDevelopmentRevisionLimit } = require('./project-owner-development-artifact') as typeof import('./project-owner-development-artifact')
      try {
        const limit = readOwnerDevelopmentRevisionLimit(plan, outcome.assignmentProposal.workspaceId, plan.actor === 'system:owner-manager')
        if (plan.actor === 'system:owner-manager' && plan.proposal.deliveryFeedbackAssessment.authorizationImpact === 'additional_confirmation'
          && (!limit?.onlyNarrowing || limit.delegationId !== delegation.id
            || getOwnerManagementClaim(receipt.planningTaskId)?.delegationId !== delegation.id)) {
          throw new Error('当前反馈或团队安排不能核验为原授权内的单文件修订')
        }
        if (limit) {
          const commands = new Set(limit.commands)
          if (!developmentScope?.targetPaths.includes(limit.path)
            || !developmentScope.verificationCommands.every(command => commands.has(command))
            || developmentScope.verificationCommands.length !== commands.size) throw new Error('安排的目标或验证命令不符合用户的修订范围')
          developmentScope = { ...developmentScope, targetPaths: [limit.path], allowedPaths: [limit.path] }
        }
      } catch (cause) {
        appendOwnerManagementMessage({ projectId: event.projectId, eventId: `${event.id}:revision-path-blocked`, ...(event.taskId ? { taskId: event.taskId } : {}),
          role: 'assistant', kind: 'attention', content: cause instanceof Error ? cause.message : '无法核对研发修订路径，员工尚未启动。' })
        return
      }
    }
    // 团队安排是受控运行，executionId 已是稳定的 UUID；启动意图复用该身份去重。
    const requestId = narrowedAssignment ? receipt.executionId : randomUUID()
    if (narrowedAssignment && store.getProjectDb().prepare('SELECT 1 FROM project_owner_execution_start_intents WHERE id=? AND project_id=?').get(requestId, event.projectId)) return
    const input: OwnerExecutionPreparationInput = {
      requestId, expectedPreparationRevision: executionPreparation.revision,
      expectedPolicyRevision: policy?.revision ?? null, expectedGoalRevision: plan.goalRevision, expectedPlanRevision: plan.revision,
      selectedStepKeys: [...outcome.assignmentProposal.selectedStepKeys], executionKind: outcome.assignmentProposal.executionKind,
      employeeRuntimeVersion: 2,
      qualityManagementVersion: 1,
      ...(delegation.autonomousWorkspaceEditVersion === 1 && outcome.assignmentProposal.executionKind === 'development' && outcome.assignmentProposal.developmentScope ? { autonomousWorkspaceEditVersion: 1 as const } : {}),
      // 代码任务按文件交付：带研发范围时不再强制完整文本交付，否则 Write/Edit 会被移出工具集，员工只能把代码写在回复里。
      ...(outcome.assignmentProposal.executionKind === 'controlled' && !outcome.assignmentProposal.developmentScope ? { textDeliveryVersion: 1 as const } : {}),
      // 自主管理额度仅覆盖当前项目已绑定工作区；该绑定来自项目预设或用户刚批准的团队范围。
      // 将其作为工作区覆盖确认，避免启动门禁再次要求用户批准同一资料/团队边界。
      ...(withinAutonomousProjectGrant ? { acknowledgeOwnerWorkspaceOverride: true } : {}),
      ...(developmentScope ? { developmentScope: { workspaceId: outcome.assignmentProposal.workspaceId, targetPaths: developmentScope.targetPaths, allowedPaths: developmentScope.allowedPaths, verificationCommands: developmentScope.verificationCommands } } : {}),
      executorEmployeeId: firstExecutor.employeeId, reviewerEmployeeId: outcome.assignmentProposal.reviewerEmployeeId, roleAssignments,
      workspaceId: outcome.assignmentProposal.workspaceId, knowledgeSourceIds: executionPreparation.choices.knowledgeSources.map(source => source.id), maxCostMicros: remainingCost,
      // 研发每轮需为读取/写入/收尾与独立评审留额，覆盖首轮及两轮返工；费用仍由原总额约束。
      maxRuns: Math.max(1, selectedSteps.length) * (outcome.assignmentProposal.executionKind === 'development' ? 12 : 6), maxRework: 2, expiresAt: delegation.expiresAt,
      changeReason: withinAutonomousProjectGrant ? '用户已确认项目目标、资料范围和总额度；Owner在授权内自主组织执行' : '用户已在项目对话确认结果方案与持续管理边界；Owner按确认方案自主组织执行',
    }
    const intent = saveOwnerExecutionStartIntent({ ...subject, intentId: input.requestId, expectedGoalRevision: plan.goalRevision,
      expectedPlanRevision: plan.revision, planFingerprint: plan.planFingerprint, contextFingerprint: plan.contextFingerprint, input })
    appendOwnerManagementMessage({ projectId: event.projectId, eventId: `${event.id}:approved-start:${intent.intentId}`, role: 'assistant', kind: 'management_progress', planningTaskId: resolved.link.planningTaskId, ...(event.taskId ? { taskId: event.taskId } : {}), content: '安排已完成。我正在按你确认的方案和预算核验工作范围并启动团队；如果执行前发现目标、资料或授权变化，我会暂停并在这里说明。' })
    return
  }
  appendOwnerManagementMessage({ ...assignmentConversationEvent(event, event.id), role: 'assistant', kind: 'execution_arranged', planningTaskId: receipt.planningTaskId, content: '结果方案的内部安排已准备好，员工尚未启动。请审阅方案及明确展示的结果/执行边界；确认开始后，Owner会负责组织执行。' })
}
