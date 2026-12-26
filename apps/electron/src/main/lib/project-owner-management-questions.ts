import { withOwnerImportedFiles, type OwnerMessageFileBatch } from './project-owner-message-files'
import { completeOwnerScheduledFollowUp, getNextOwnerProjectFollowUp, listOwnerScheduledFollowUps, readOwnerFollowUpPreferredTime, recordOwnerScheduledFollowUp } from './project-owner-followups'
import { requestOwnerAutonomousScheduleWake } from './project-owner-autonomous-scheduler-events'
import { readOwnerReviewHistory } from './project-owner-review-history'
import { readOwnerInterventionReview } from './project-owner-intervention-review'
import { listPendingOwnerSourcePrompts } from './project-owner-source-recovery'
import { applyOwnerQualityDecision, readOwnerQualityAction } from './project-owner-quality-actions'
import { readOwnerClaimFacts, stripUnsupportedClaims } from './project-owner-claim-audit'
import { createHash } from 'node:crypto'
import { applyOwnerClarificationAnswers, type AnswerOwnerManagementQuestionRequest, type OwnerManagementDeliveryReference, type OwnerManagementQuestion, type ProjectOwnerGoalDraft, type OwnerManagementView } from '@gravitas/shared'
import { getOwnerPlanningRunOutcome, getOwnerPlanningRunReceipt, readOwnerRunHistory } from './project-owner-planning-run-service'
import { OWNER_OBSERVATION_NO_REPLY } from './project-owner-planning-protocol'
import { OwnerPlanningSourceChangedError, readOwnerPlanningSnapshot, resolveOwnerPlanningTask } from './project-owner-planning-source'
import { appendOwnerManagementMessage, appendOwnerManagementTrace, findOwnerWorkspaceSuggestion, recordOwnerManagementAnswer, getOwnerManager, getOwnerManagementMessage, getOwnerManagementView } from './project-owner-management-store'
import { getProjectOwnerGoalDraft, saveProjectOwnerGoalDraft } from './project-owner-goal-service'
import { assertLocalActorEnabled, getProjectOwnerPlanDraft, ownerPlanNeedsDeliveryScopeConfirmation, ownerPlanRequestsUserConfirmation } from './project-owner-plan-service'
import { getOwnerManagementDelegation, readOwnerDecisionCharge, readOwnerProjectBudgetCheckpoint } from './project-owner-management-delegation'
import { getOwnerTeamWorkspaceProposal } from './project-owner-team-workspace-access'
import * as store from './project-sqlite-store'

interface PayloadRow { payload: string; integrity_hash: string }
interface AnswerReceipt { questionId: string; projectId: string; requestId: string; answers: Record<string, string>; goal: ProjectOwnerGoalDraft; fileRequestHash?: string; observationId?: string }
const digest = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex')
function parse<T>(row: PayloadRow): T {
  const value: unknown = JSON.parse(row.payload)
  if (!value || typeof value !== 'object' || digest(value) !== row.integrity_hash) throw new Error('Owner问题记录完整性无效，请保留数据核查')
  return value as T
}
function readQuestion(projectId: string, id: string, historical = false) {
  const row = store.getProjectDb().prepare('SELECT payload, integrity_hash FROM project_owner_management_questions WHERE project_id = ? AND id = ?').get(projectId, id) as PayloadRow | undefined
  if (!row) throw new Error('Owner问题不存在或不属于当前项目')
  const question = parse<OwnerManagementQuestion>(row)
  const manager = getOwnerManager(projectId)
  const outcome = getOwnerPlanningRunOutcome(question.executionId)
  const receipt = getOwnerPlanningRunReceipt(question.receiptId)
  const snapshot = receipt ? historical
    ? readOwnerPlanningSnapshot(receipt.planningTaskId, { allowUnknownPromptForHistory: true })
    : readOwnerPlanningSnapshot(receipt.planningTaskId) : null
  if (!manager || question.id !== id || question.projectId !== projectId || question.conversationId !== manager.conversationId
    || question.state !== 'open' || receipt?.projectId !== projectId || receipt.executionId !== question.executionId || receipt.planningTaskId !== question.planningTaskId
    || snapshot?.link.purpose !== 'owner_planning' || snapshot.link.targetTaskId !== question.taskId || snapshot.link.goalRevision !== question.goalRevision || snapshot.context.fingerprint !== question.contextFingerprint
    || outcome?.state !== 'needs_clarification' || outcome.receiptId !== question.receiptId || outcome.clarification?.reason !== question.reason || JSON.stringify(outcome.clarification.questions) !== JSON.stringify(question.questions)) throw new Error('Owner问题与权威来源不一致')
  return { question, snapshot }
}
function existingAnswer(question: OwnerManagementQuestion): AnswerReceipt | null {
  const row = store.getProjectDb().prepare('SELECT payload, integrity_hash FROM project_owner_management_answers WHERE question_id = ?').get(question.id) as PayloadRow | undefined
  if (!row) return null
  const receipt = parse<AnswerReceipt>(row)
  const goalRow = store.getProjectDb().prepare('SELECT payload FROM project_owner_revisions WHERE project_id = ? AND subject_key = ? AND revision = ?').get(question.projectId, question.taskId ? `task:${question.taskId}` : 'project', receipt.goal.revision) as { payload: string } | undefined
  if (receipt.questionId !== question.id || receipt.projectId !== question.projectId || receipt.goal.goal.projectId !== question.projectId || receipt.goal.goal.taskId !== question.taskId || !goalRow || goalRow.payload !== JSON.stringify(receipt.goal)) throw new Error('Owner答复回执与已保存目标不一致')
  return receipt
}
function assertQuestionCurrent(question: OwnerManagementQuestion): void {
  resolveOwnerPlanningTask(question.planningTaskId, true)
  const latest = store.getProjectDb().prepare("SELECT l.planning_task_id FROM project_owner_planning_links l WHERE l.project_id = ? AND json_extract(l.payload, '$.purpose') = 'owner_planning' AND json_extract(l.payload, '$.targetTaskId') IS ? AND (json_extract(l.payload, '$.conversationMessageId') IS NULL OR l.planning_task_id = ? OR EXISTS (SELECT 1 FROM project_owner_management_questions q WHERE q.project_id = l.project_id AND json_extract(q.payload, '$.planningTaskId') = l.planning_task_id)) ORDER BY l.rowid DESC LIMIT 1").get(question.projectId, question.taskId ?? null, question.planningTaskId) as { planning_task_id: string } | undefined
  if (latest?.planning_task_id !== question.planningTaskId) throw new OwnerPlanningSourceChangedError('Owner已有更新的问题或规划请求，不能套用旧答复')
}
function visibleQuestionRows(projectId: string, taskId?: string): Array<{ id: string; position: number; answered: number }> {
  return store.getProjectDb().prepare(`SELECT q.id,q.rowid AS position,
    EXISTS (SELECT 1 FROM project_owner_management_answers a WHERE a.question_id = q.id) AS answered
    FROM project_owner_management_questions q WHERE q.project_id = ? AND (? IS NULL OR json_extract(q.payload, '$.taskId') = ?)
    ORDER BY answered,position DESC LIMIT 50`)
    .all(projectId, taskId ?? null, taskId ?? null) as Array<{ id: string; position: number; answered: number }>
}
export function listOwnerManagementQuestions(projectId: string, warnings?: string[]): OwnerManagementQuestion[] {
  return visibleQuestionRows(projectId).sort((left, right) => left.position - right.position).flatMap(({ id }) => {
    try {
      const { question, snapshot } = readQuestion(projectId, id, true)
      if (existingAnswer(question)) return [{ ...question, state: 'answered' as const }]
      if (snapshot.sourceWarning) return [{ ...question, state: 'stale' as const }]
      try {
        assertQuestionCurrent(question)
        return [question]
      } catch {
        return [{ ...question, state: 'stale' as const }]
      }
    } catch {
      warnings?.push('有历史问题无法核验，原记录已保留。')
      return []
    }
  })
}

/** 项目列表核对所有任务，任务详情只核对本任务尚无答复的问题。 */
export function getOpenOwnerManagementQuestion(projectId: string, taskId?: string): OwnerManagementQuestion | undefined {
  for (const { id, answered } of visibleQuestionRows(projectId, taskId)) {
    if (answered) break
    const { question, snapshot } = readQuestion(projectId, id, true)
    // 历史提示无法重建时保留问题供查看，调度只识别可核验的待答问题。
    if (snapshot.sourceWarning) continue
    if (getProjectOwnerGoalDraft(projectId, question.taskId)?.revision !== question.goalRevision) continue
    try { assertQuestionCurrent(question); return question }
    catch (error) { if (!(error instanceof OwnerPlanningSourceChangedError)) throw error }
  }
}
export function getOwnerManagementDeliveryDetails(projectId: string, reference: OwnerManagementDeliveryReference): OwnerManagementView {
  const message = getOwnerManagementMessage(projectId, reference.messageId)
  if (message?.kind !== 'delivery' || !message.delivery?.items.some(item => item.artifactHash === reference.artifactHash
    && (reference.stepKey === undefined || item.stepKey === reference.stepKey))) throw new Error('Owner交付版本已不可用')
  const { listOwnerDeliveryValidations } = require('./project-owner-management-delivery') as typeof import('./project-owner-management-delivery')
  const deliveryValidations = listOwnerDeliveryValidations(projectId, [message]).filter(record => record.artifactHash === reference.artifactHash
    && (reference.stepKey === undefined || record.stepKey === reference.stepKey))
  const matches = message.delivery.items.filter(item => item.artifactHash === reference.artifactHash &&
    (reference.stepKey === undefined || item.stepKey === reference.stepKey))
  const item = matches.length === 1 ? matches[0] : undefined
  let decisionCharge: OwnerManagementView['decisionCharge']
  if (item?.reviewBinding && !item.localTextRevision) {
    try {
      const action = readOwnerQualityAction(item.reviewBinding.reviewerCommandId)
      if (action?.projectId === projectId && action.state === 'accepted' && action.artifactHash === item.artifactHash
        && action.createdAt <= message.createdAt) {
        decisionCharge = readOwnerDecisionCharge(projectId, action.ownerExecutionId, action.ownerReceiptId)
      }
    } catch { /* 费用缺失不改变交付验收结论。 */ }
  }
  return { manager: getOwnerManager(projectId), messages: [], pendingEvents: 0, questions: [], deliveryValidations, decisionCharge }
}

export function getOwnerManagementConversation(projectId: string, detail?: 'summary' | 'history' | 'rework' | 'notification', messageId?: string, taskId?: string): OwnerManagementView {
  if (detail === 'rework' && taskId && store.getTask(taskId)?.projectId !== projectId) throw new Error('Owner任务范围无效')
  if (detail && !getOwnerManager(projectId)) return { manager: null, messages: [], pendingEvents: 0, questions: [] }
  if (detail === 'history' || detail === 'rework') {
    const { history, reworkReports, historicalPolicyReplay } = readOwnerReviewHistory(projectId, detail === 'rework' ? 'rework' : 'full', taskId)
    return { ...(detail === 'history' ? getOwnerManagementView(projectId, 'full', undefined, taskId) : { manager: getOwnerManager(projectId), messages: [], pendingEvents: 0, questions: [] }),
      ...(detail === 'history' && !taskId ? { runHistory: readOwnerRunHistory(projectId) } : {}),
      reworkReports: taskId ? reworkReports.filter(report => report.scopeTaskId === taskId) : reworkReports, historicalPolicyReplay, ...(detail === 'history' ? { reviewHistory: history } : {}) }
  }
  const changes = require('./project-owner-management-changes') as typeof import('./project-owner-management-changes')
  const { history: reviewHistory, reworkReports, historicalPolicyReplay } = detail === 'notification' ? { history: [], reworkReports: [], historicalPolicyReplay: undefined }
    : readOwnerReviewHistory(projectId, detail === 'summary' ? 'summary' : 'full', taskId)
  const view = getOwnerManagementView(projectId, detail === 'summary' || detail === 'notification' ? detail : 'full', messageId, taskId)
  const historyWarnings: string[] = []
  // 长对话仍需保留可确认的原建议。范围变化、授权失效或已纳入项目的工作区不能重新置顶。
  if (view.olderMessagesAvailable && view.manager?.status === 'active'
    && !view.messages.some(m => m.taskId === taskId && m.teamWorkspaceProposal)) {
    try {
      const previous = findOwnerWorkspaceSuggestion(projectId, taskId)
      if (previous?.teamWorkspaceProposal) {
        const current = getOwnerTeamWorkspaceProposal(projectId, taskId)
        if (current?.scopeFingerprint === previous.teamWorkspaceProposal.scopeFingerprint) view.messages.unshift(previous)
      }
    } catch {
      historyWarnings.push('无法核对更早的团队工作区建议，请检查当前方案和工作区范围。')
    }
  }
  const deliveryMessages = detail === 'notification' ? [] : detail === 'summary'
    ? [...new Map(view.messages.filter(message => message.kind === 'delivery').map(message => [message.taskId, message])).values()]
    : view.messages
  const deliveryValidations = deliveryMessages.length
    ? (require('./project-owner-management-delivery') as typeof import('./project-owner-management-delivery')).listOwnerDeliveryValidations(projectId, deliveryMessages)
    : []
  const subjects = view.manager ? store.getProjectDb().prepare(
    "SELECT DISTINCT json_extract(payload, '$.taskId') AS taskId FROM project_owner_management_delegations WHERE project_id = ?",
  ).all(projectId) as { taskId: string | null }[] : []
  const checkpoints = subjects.flatMap(({ taskId }) => {
    const message = readOwnerProjectBudgetCheckpoint(projectId, taskId ?? undefined)?.prompt
    return message && message.taskId === (taskId ?? undefined) ? [message] : []
  })
  const sourcePrompts = view.manager?.status === 'active' ? listPendingOwnerSourcePrompts(projectId) : []
  const toolPrompts = view.manager?.status === 'active' ? listPendingOwnerSourcePrompts(projectId, 'tool') : []
  const scopePrompts = view.manager?.status === 'active' ? view.messages.filter(message => {
    if (!message.eventId.startsWith('owner-delivery-scope:')) return false
    const plan = getProjectOwnerPlanDraft(projectId, message.taskId)
    return plan?.state === 'proposed' && message.eventId === `owner-delivery-scope:${projectId}:${message.taskId ?? 'project'}:${plan.revision}`
  }) : []
  if (detail === 'summary' && view.manager) view.preferredFollowUpTime = readOwnerFollowUpPreferredTime()
  const nextFollowUp = detail === 'notification' && view.manager ? getNextOwnerProjectFollowUp(projectId) : undefined
  const followUps = detail === 'notification' ? (nextFollowUp ? [nextFollowUp] : [])
    : view.manager ? listOwnerScheduledFollowUps(projectId, taskId) : undefined
  const messageIds = new Set(view.messages.map(message => message.id))
  const messages = [...[...checkpoints, ...sourcePrompts, ...toolPrompts].filter(message => !messageIds.has(message.id)), ...view.messages]
  const questions = listOwnerManagementQuestions(projectId, historyWarnings)
  const waitingForFile = questions.some(question => !question.taskId && question.state === 'open')
    ? (require('./project-owner-awaited-file') as typeof import('./project-owner-awaited-file')).readOwnerAwaitedFileWait(projectId, questions)
    : undefined
  const conversationChanges = changes.listOwnerConversationChanges(projectId, historyWarnings)
  return { ...view, messages, ...(waitingForFile ? { waitingForFile } : {}), ...(historyWarnings.length ? { historyWarnings: [...new Set(historyWarnings)] } : {}), ...(followUps?.length ? { followUps } : {}), budgetCheckpointMessageIds: checkpoints.map(message => message.id), sourcePromptMessageIds: sourcePrompts.map(message => message.id), toolPromptMessageIds: toolPrompts.map(message => message.id), scopePromptMessageIds: scopePrompts.map(message => message.id), ...(view.manager ? { interventionReview: readOwnerInterventionReview(projectId) } : {}), ...(reviewHistory.length ? { reviewHistory } : {}), ...(reworkReports.length ? { reworkReports } : {}), ...(historicalPolicyReplay ? { historicalPolicyReplay } : {}), ...(deliveryValidations.length ? { deliveryValidations } : {}), questions, changes: conversationChanges }
}

/** 仅从真实处理结论重建问题，不接受Renderer提供问题文本或模型自述的授权。 */
export function projectOwnerManagementRunResult(projectId: string, executionId: string, eventId: string): void {
  const outcome = getOwnerPlanningRunOutcome(executionId)
  const receipt = outcome ? getOwnerPlanningRunReceipt(outcome.receiptId) : null
  const manager = getOwnerManager(projectId)
  if (!outcome || !receipt || !manager || receipt.projectId !== projectId || receipt.executionId !== executionId || receipt.purpose !== 'owner_planning') throw new Error('Owner管理运行结论身份不一致')
  // 这里只按冻结关联/资料回落消息，不授予新发送；新请求仍由严格来源解析把关。
  const snapshot = readOwnerPlanningSnapshot(receipt.planningTaskId, { allowUnknownPromptForHistory: true })
  if (!snapshot || snapshot.link.projectId !== projectId) throw new Error('Owner问题缺少冻结来源')
  if (!snapshot.link.conversationMessageId) {
    const state = outcome.state === 'proposed' ? 'completed' : outcome.state === 'needs_clarification' ? 'waiting' : 'failed'
    appendOwnerManagementTrace({
      eventId: `${eventId}:planning-result`, projectId, taskId: snapshot.link.targetTaskId, phase: 'planning_run', state,
      createdAt: receipt.capturedAt, detailCode: state === 'completed' ? 'result_ready' : 'decision_required',
    })
  }
  const timer = snapshot.context.conversation?.scheduledFollowUp
  const goalCurrent = getProjectOwnerGoalDraft(projectId, snapshot.link.targetTaskId)?.revision === snapshot.link.goalRevision
  if (timer) {
    const planCurrent = (getProjectOwnerPlanDraft(projectId, snapshot.link.targetTaskId)?.revision ?? 0) === snapshot.link.planRevision
    const accepted = outcome.state === 'replied' && goalCurrent && planCurrent
    const failure = outcome.state === 'stopped' || outcome.state === 'failed' || outcome.state === 'unknown'
      ? 'Owner 到期跟进未完成。本次不会自动重试，请在项目中查看运行与费用记录。' : undefined
    if (!completeOwnerScheduledFollowUp(projectId, timer.id, accepted ? 'completed' : 'skipped', failure) || !accepted) return
    // 跟进只提供结果，真正可执行的状态交给原调度器按当前门禁处理。
    requestOwnerAutonomousScheduleWake(projectId)
    void import('./project-owner-awaited-file').then(service => service.resumeOwnerAwaitedFile(projectId))
      .catch(cause => console.warn('[Owner资料] 跟进后的文件复查未完成:', cause))
  }
  if (outcome.employeeDecision) {
    if (!snapshot.link.conversationMessageId || getProjectOwnerGoalDraft(projectId, snapshot.link.targetTaskId)?.revision !== snapshot.link.goalRevision) return
    const interactions = require('./project-owner-employee-interactions') as typeof import('./project-owner-employee-interactions')
    const current = interactions.getOwnerEmployeeInteraction(projectId, outcome.employeeDecision.interactionId)
    if (!(current?.state === 'resolved' && current.decision?.sourceMessageId === receipt.id)) {
      interactions.deliverOwnerEmployeeDecision({ projectId, decision: outcome.employeeDecision, sourceMessageId: receipt.id })
    }
    appendOwnerManagementMessage({ projectId, eventId, ...(snapshot.link.targetTaskId ? { taskId: snapshot.link.targetTaskId } : {}), role: 'assistant', kind: 'reply', planningTaskId: receipt.planningTaskId, content: `${outcome.reply}\n决定已回传原员工请求，员工可继续工作。` })
    return
  }
  if (outcome.qualityDecision) {
    const observation = snapshot.context.conversation?.executionObservation
    const prior = observation ? readOwnerQualityAction(observation.commandId) : null
    if (prior && prior.ownerExecutionId !== executionId
      && !snapshot.context.conversation?.deliveryReview?.qualityRecovery
      && observation?.role === 'reviewer' && prior.projectId === projectId && prior.grantId === observation.grantId
      && prior.taskId === observation.businessTaskId && prior.reviewerCommandId === outcome.qualityDecision.reviewerCommandId
      && prior.artifactHash === outcome.qualityDecision.artifactHash && Number.isSafeInteger(receipt.usage?.inputTokens) && Number.isSafeInteger(receipt.usage?.outputTokens)) {
      appendOwnerManagementMessage({ projectId, eventId, ...(snapshot.link.targetTaskId ? { taskId: snapshot.link.targetTaskId } : {}), role: 'assistant', kind: prior.state === 'blocked' || prior.state === 'escalated' ? 'attention' : 'reply', planningTaskId: receipt.planningTaskId, content: prior.state === 'blocked' ? '此前该成果的质量决定仍被阻断；重复结果未应用，原阻断和恢复条件保留。' : prior.state === 'escalated' ? `${prior.detail}\n判断依据：${prior.decision.reason}` : '此前已对该成果和独立评审作出质量决定；重复结果未应用，原记录保留。' })
      return
    }
    const action = applyOwnerQualityDecision(projectId, executionId)
    // escalated/blocked 表示Owner把事项交回用户决定，必须写成 attention 才会进入「需要你决定」；
    // 写成 reply 会让界面显示"暂无待你决定的事项"，用户看不到任何待办，项目静默停住。
    // accepted/rework_authorized 由系统继续推进，保持 reply 不打扰用户。
    const needsUserDecision = action.state === 'escalated' || action.state === 'blocked'
    appendOwnerManagementMessage({ projectId, eventId, ...(snapshot.link.targetTaskId ? { taskId: snapshot.link.targetTaskId } : {}), role: 'assistant', kind: needsUserDecision ? 'attention' : 'reply', planningTaskId: receipt.planningTaskId, content: `${action.detail}\n判断依据：${action.decision.reason}` })
    return
  }
  if (outcome.state === 'replied' && outcome.reply) {
    if (!snapshot.link.conversationMessageId || getProjectOwnerGoalDraft(projectId, snapshot.link.targetTaskId)?.revision !== snapshot.link.goalRevision) return
    if (snapshot.context.conversation?.quietObservationVersion === 1 && outcome.reply === OWNER_OBSERVATION_NO_REPLY) {
      appendOwnerManagementTrace({ eventId: `${eventId}:reply-completed`, projectId, taskId: snapshot.link.targetTaskId,
        phase: 'owner_response', state: 'completed', createdAt: receipt.capturedAt, detailCode: 'no_update' })
      return
    }
    if (!timer && !outcome.changeProposal && snapshot.context.conversation?.employeeInteractions?.length) {
      const interactions = require('./project-owner-employee-interactions') as typeof import('./project-owner-employee-interactions')
      interactions.markOwnerEmployeeDiscussion(projectId, snapshot.context.conversation.employeeInteractions)
    }
    // 模型可能声称“正在后台复查”，但本地没有排队任务或运行中执行；这类说法在写入前按事实剔除。
    const claims = stripUnsupportedClaims(outcome.reply, readOwnerClaimFacts(projectId))
    if (claims.removed.length > 0) {
      appendOwnerManagementTrace({ eventId: `${eventId}:claim-trace`, projectId, ...(snapshot.link.targetTaskId ? { taskId: snapshot.link.targetTaskId } : {}), phase: 'owner_response', state: 'completed', createdAt: Date.now(), detailCode: 'claim_without_fact' })
    }
    const documentObservation = snapshot.context.conversation?.externalSourceObservation
    const messageEventId = timer ? `owner-followup-reviewed:${timer.id}` : documentObservation?.kind === 'document' ? `owner-document-reviewed:${documentObservation.id}` : eventId
    let followUpUnavailable = false
    if (outcome.followUp) {
      const { getOwnerManagementClaim } = require('./project-owner-management-delegation') as typeof import('./project-owner-management-delegation')
      const claim = getOwnerManagementClaim(receipt.planningTaskId)
      const scheduled = claim?.executionId === executionId && recordOwnerScheduledFollowUp({
        receiptId: receipt.id, projectId, taskId: snapshot.link.targetTaskId, goalRevision: snapshot.link.goalRevision,
        planRevision: snapshot.link.planRevision, delegationId: claim.delegationId, capturedAt: receipt.capturedAt, parentId: timer?.id, proposal: outcome.followUp,
      })
      followUpUnavailable = !scheduled
    }
    appendOwnerManagementMessage({ projectId, eventId: messageEventId, ...(snapshot.link.targetTaskId ? { taskId: snapshot.link.targetTaskId } : {}), role: 'assistant', kind: outcome.changeProposal ? 'change_proposal' : 'reply', ...(outcome.changeProposal ? { changeId: receipt.id } : {}), planningTaskId: receipt.planningTaskId, content: followUpUnavailable ? `${claims.content}\n\n未安排下一次跟进。请在项目中核对当前授权和跟进状态。` : claims.content })
    appendOwnerManagementTrace({ eventId: `${eventId}:reply-completed`, projectId, ...(snapshot.link.targetTaskId ? { taskId: snapshot.link.targetTaskId } : {}), phase: 'owner_response', state: 'completed', createdAt: Date.now(), detailCode: 'result_ready' })
    return
  }
  if (outcome.state === 'needs_clarification' && outcome.clarification) {
    const id = digest({ projectId, executionId, receiptId: receipt.id })
    const question: OwnerManagementQuestion = { id, projectId, ...(snapshot.link.targetTaskId ? { taskId: snapshot.link.targetTaskId } : {}), conversationId: manager.conversationId, executionId, receiptId: receipt.id, planningTaskId: receipt.planningTaskId, goalRevision: snapshot.link.goalRevision, contextFingerprint: snapshot.link.contextFingerprint, reason: outcome.clarification.reason, questions: outcome.clarification.questions, state: 'open' }
    try { assertQuestionCurrent(question) }
    catch (cause) {
      if (!(cause instanceof OwnerPlanningSourceChangedError)) throw cause
      appendOwnerManagementTrace({ projectId, eventId: `${eventId}:stale-question`, ...(question.taskId ? { taskId: question.taskId } : {}), phase: 'owner_response', state: 'blocked', createdAt: Date.now(), detailCode: 'no_update' })
      return
    }
    const existing = store.getProjectDb().prepare('SELECT payload, integrity_hash FROM project_owner_management_questions WHERE id = ?').get(id) as PayloadRow | undefined
    if (existing) {
      if (JSON.stringify(parse<OwnerManagementQuestion>(existing)) !== JSON.stringify(question)) throw new Error('Owner问题已有不同记录')
    } else store.getProjectDb().prepare('INSERT INTO project_owner_management_questions (id, project_id, execution_id, payload, integrity_hash) VALUES (?, ?, ?, ?, ?)').run(id, projectId, executionId, JSON.stringify(question), digest(question))
    appendOwnerManagementMessage({ projectId, eventId, ...(snapshot.link.targetTaskId ? { taskId: snapshot.link.targetTaskId } : {}), role: 'assistant', kind: 'clarification', questionId: id, content: [question.reason, ...question.questions.map(item => `${item.question}\n${item.why}${item.recommended ? `\n建议：${item.recommended}` : ''}`)].join('\n\n') })
    if (!question.taskId && question.questions.length === 1 && question.questions[0]?.reasonType === 'missing_information') {
      void import('./project-owner-awaited-file').then(service => service.resumeOwnerAwaitedFile(projectId))
        .catch(cause => console.warn('[Owner资料] 等待文件复查未完成:', cause))
    }
  } else if (outcome.state === 'proposed') {
    const plan = getProjectOwnerPlanDraft(projectId, snapshot.link.targetTaskId)
    if (plan?.state === 'stale' || plan?.sourceRun?.executionId !== executionId) return
    const delegation = getOwnerManagementDelegation(projectId, snapshot.link.targetTaskId)
    const content = delegation.state === 'exhausted'
      ? `方案已保存。${plan.proposal.summary}\n当前预算不足以预留下一次 Owner 请求；我没有安排团队或启动员工。${safeFailureDetail(delegation.detail)}`
      : delegation.state !== 'active' || !delegation.delegation
        ? `方案已保存。${plan.proposal.summary}\n当前持续管理授权已失效；我没有安排团队或启动员工。重新核对并确认项目授权后，我会继续。`
        : (delegation.delegation.autonomousExecution ? ownerPlanNeedsDeliveryScopeConfirmation(plan) : ownerPlanRequestsUserConfirmation(plan))
          ? `新方案已准备好。${plan.proposal.summary}\n交付范围或验收标准有变化，等你确认后再安排团队。`
          : delegation.delegation.autonomousExecution
            ? `方案已准备好。${plan.proposal.summary}\n我会在已确认范围内自动安排团队并推进，不需要你批准普通计划或再次点击开工。`
            : `方案已准备好。${plan.proposal.summary}\n我正在为方案准备内部安排，不会提前启动员工。请审阅结果与完成标准；需要调整时直接告诉我，确认开始后我会负责执行。`
    appendOwnerManagementMessage({ projectId, eventId, ...(snapshot.link.targetTaskId ? { taskId: snapshot.link.targetTaskId } : {}), role: 'assistant', kind: 'plan_proposal', content })
  } else {
    const qualityReview = snapshot.context.conversation?.deliveryReview?.qualityDecisionVersion === 1
    const reason = receipt.runtimeResult?.finish_reason === 'length'
      ? '模型输出达到上限，响应被截断'
      : safeFailureDetail(outcome.detail)
    const progress = qualityReview
      ? '成果验收没有得到可使用的结论，已有成果和独立检查记录已保留。'
      : '这次规划未得到可继续使用的结果。我已保留记录。'
    if (snapshot.link.conversationMessageId) appendOwnerManagementTrace({
      eventId: `${eventId}:response-failed`, projectId, taskId: snapshot.link.targetTaskId,
      phase: 'owner_response', state: 'failed', createdAt: Date.now(), detailCode: 'decision_required',
    })
    appendOwnerManagementMessage({ projectId, eventId, ...(snapshot.link.targetTaskId ? { taskId: snapshot.link.targetTaskId } : {}), role: 'assistant', kind: 'attention', runEvidence: buildOwnerRunEvidence(receipt), content: `${progress}${reason ? `失败原因：${reason}。` : ''}${ownerRunEvidenceSummary(receipt)}费用或运行状态未知时不会自动重复调用。请在此回复你希望如何继续，例如补充资料、调整范围，或先核对运行记录。` })
  }
}

/** 结构化证据：与文本摘要同源，供UI只读展开。 */
export function buildOwnerRunEvidence(receipt: { usage: { inputTokens: number | null; outputTokens: number | null } | null; cost: { source: string; usd: number | null }; stopped: boolean }): import('@gravitas/shared').OwnerRunEvidence {
  return {
    inputTokens: typeof receipt.usage?.inputTokens === 'number' ? receipt.usage.inputTokens : null,
    outputTokens: typeof receipt.usage?.outputTokens === 'number' ? receipt.usage.outputTokens : null,
    costSource: receipt.cost.source === 'runtime_reported' ? 'runtime_reported' : 'unknown',
    costUsd: receipt.cost.source === 'runtime_reported' && typeof receipt.cost.usd === 'number' ? receipt.cost.usd : null,
    stopped: receipt.stopped, autoRetried: false,
  }
}

/** 失败请求的证据摘要：只用本地回执，不推断账单，也不宣称已停止。 */
export function ownerRunEvidenceSummary(receipt: { usage: { inputTokens: number | null; outputTokens: number | null } | null; cost: { source: string; usd: number | null }; stopped: boolean }): string {
  const usage = receipt.usage
  const tokens = usage && (typeof usage.inputTokens === 'number' || typeof usage.outputTokens === 'number')
    ? `本轮用量：输入 ${usage.inputTokens ?? '未知'} / 输出 ${usage.outputTokens ?? '未知'} tokens；`
    : ''
  const cost = receipt.cost.source === 'runtime_reported' && typeof receipt.cost.usd === 'number'
    ? `费用回执：${receipt.cost.usd} 美元（服务商报告）；`
    : '费用回执：尚未取得可信成本，按未知保留预留；'
  const stopped = receipt.stopped ? '该请求已被请求停止，但停止是否生效仍需原运行记录确认；' : ''
  return `${tokens}${cost}${stopped}这次没有自动重试。`
}

function safeFailureDetail(detail: string): string {
  return detail.replace(/Bearer\s+[^\s,;]+/gi, 'Bearer [已隐藏]')
    .replace(/(api[_-]?key|authorization|access[_-]?token)\s*[:=]\s*[^,\s;]+/gi, '$1=[已隐藏]')
    .replace(/\bsk-[A-Za-z0-9_-]{12,}\b/g, '[已隐藏凭据]')
    .replace(/[\r\n\t]+/g, ' ').slice(0, 300)
}

export async function answerOwnerManagementQuestionWithFiles(raw: unknown): Promise<ProjectOwnerGoalDraft> {
  if (!raw || typeof raw !== 'object' || Object.getPrototypeOf(raw) !== Object.prototype) throw new Error('Owner答复必须是对象')
  const { fileInputs, fileQuestionKey, ...answer } = raw as Record<string, unknown>
  if (fileInputs === undefined && fileQuestionKey === undefined) return answerOwnerManagementQuestion(raw)
  assertLocalActorEnabled()
  if (typeof answer.projectId !== 'string' || typeof answer.questionId !== 'string' || typeof fileQuestionKey !== 'string') throw new Error('请指定附件回答的具体问题')
  const { question } = readQuestion(answer.projectId, answer.questionId)
  return withOwnerImportedFiles(question.conversationId, { raw: fileInputs }, files => {
    const previous = existingAnswer(question)
    return { result: answerOwnerManagementQuestion(answer, { ...files, questionKey: fileQuestionKey }), retained: !previous }
  })
}

export function answerOwnerManagementQuestion(raw: unknown, fileInput?: OwnerMessageFileBatch & { questionKey: string; observationId?: string }): ProjectOwnerGoalDraft {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || (Object.getPrototypeOf(raw) !== Object.prototype && Object.getPrototypeOf(raw) !== null)) throw new Error('Owner答复必须是对象')
  const value = raw as Record<string, unknown>
  if (Object.keys(value).some(key => !['projectId', 'questionId', 'requestId', 'expectedGoalRevision', 'expectedContextFingerprint', 'answers'].includes(key))
    || [value.projectId, value.questionId, value.requestId].some(id => typeof id !== 'string' || !id.trim() || id !== id.trim() || id.length > 128)
    || !Number.isSafeInteger(value.expectedGoalRevision) || Number(value.expectedGoalRevision) < 1 || typeof value.expectedContextFingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(value.expectedContextFingerprint)
    || !value.answers || typeof value.answers !== 'object' || Array.isArray(value.answers)) throw new Error('Owner答复字段或版本无效')
  const input = value as unknown as AnswerOwnerManagementQuestionRequest
  let result: ProjectOwnerGoalDraft | undefined
  store.getProjectDb().transaction(() => {
    assertLocalActorEnabled()
    const { question } = readQuestion(input.projectId, input.questionId)
    const keys = question.questions.map(item => item.key)
    const fileAnswer = fileInput && question.questions.find(item => item.key === fileInput.questionKey && item.reasonType === 'missing_information')
    if (fileInput && (!fileAnswer || !fileInput.files.some(file => file.excerpts.length > 0))) throw new Error('附件需关联一个缺资料的问题，并至少包含一份可读正文。')
    if (Object.keys(input.answers).length !== keys.length || Object.keys(input.answers).some(key => !keys.includes(key)) || keys.some(key => typeof input.answers[key] !== 'string' || key !== fileAnswer?.key && !input.answers[key]!.trim())) throw new Error('请完整答复当前问题，不附加其他问题的答案')
    const answers = Object.fromEntries(keys.map(key => {
      const text = input.answers[key]!.trim().replace(/\s+/g, ' ')
      return [key, key === fileAnswer?.key && fileInput
        ? `本次提交资料：${fileInput.files.map(file => `${file.filename}（${file.sha256.slice(0, 12)}${file.complete ? '，全文' : file.excerpts.length ? '，摘录' : '，未提取正文'}）`).join('、')}${text ? `。补充说明：${text}` : ''}`
        : text]
    }))
    const collision = store.getProjectDb().prepare('SELECT question_id FROM project_owner_management_answers WHERE project_id = ? AND request_id = ?').get(input.projectId, input.requestId) as { question_id: string } | undefined
    if (collision && collision.question_id !== question.id) throw new Error('此答复请求ID已经用于其他问题')
    const old = existingAnswer(question)
    if (old) {
      if (old.fileRequestHash !== fileInput?.fileRequestHash || JSON.stringify(old.answers) !== JSON.stringify(answers) || input.expectedGoalRevision !== question.goalRevision || input.expectedContextFingerprint !== question.contextFingerprint) throw new Error('此Owner问题已有不同答复，请使用当前问题继续沟通')
      result = old.goal
      return
    }
    if (input.expectedGoalRevision !== question.goalRevision || input.expectedContextFingerprint !== question.contextFingerprint) throw new Error('Owner问题来源已变化，请读取当前对话')
    assertQuestionCurrent(question)
    const current = getProjectOwnerGoalDraft(input.projectId, question.taskId)
    if (!current || current.revision !== question.goalRevision) throw new Error('Owner目标已变化，不能套用旧问题答复')
    const applied = applyOwnerClarificationAnswers(current.goal.constraints, question.questions, answers)
    if (!applied.ok && applied.reason === 'source_required') throw new Error('请填写实际资料，例如正文、要点或可访问的链接。')
    if (!applied.ok) throw new Error('答复无法完整写入目标：请核对问题是否重复，并精简长度和约束数量')
    result = saveProjectOwnerGoalDraft(input.projectId, current.revision, { objective: current.goal.objective, constraints: applied.constraints, acceptanceCriteria: current.goal.acceptanceCriteria, ...(current.goal.codeSourceAccess ? { codeSourceAccess: current.goal.codeSourceAccess } : {}) }, question.taskId, { recordManagementMessage: false })
    const saved: AnswerReceipt = { questionId: question.id, projectId: input.projectId, requestId: input.requestId, answers, goal: result, ...(fileInput ? { fileRequestHash: fileInput.fileRequestHash } : {}), ...(fileInput?.observationId ? { observationId: fileInput.observationId } : {}) }
    store.getProjectDb().prepare('INSERT INTO project_owner_management_answers (question_id, project_id, request_id, payload, integrity_hash) VALUES (?, ?, ?, ?, ?)').run(question.id, input.projectId, input.requestId, JSON.stringify(saved), digest(saved))
    if (result.revision === current.revision) recordOwnerManagementAnswer(result, question.id)
    appendOwnerManagementMessage({ projectId: input.projectId, eventId: `answer:${question.id}`, ...(question.taskId ? { taskId: question.taskId } : {}), role: fileInput?.observationId ? 'assistant' : 'user', kind: 'answer', questionId: question.id, ...(fileInput?.observationId ? { fileChangeObservationId: fileInput.observationId } : {}), ...(fileInput ? { files: fileInput.files, fileRequestHash: fileInput.fileRequestHash, goalRevision: result.revision } : {}), content: (fileInput?.observationId ? '已收到约定的工作区文件，将按现有授权继续。\n' : '') + question.questions.map(item => `${item.question}：${answers[item.key]}`).join('\n') })
  })()
  if (!result) throw new Error('Owner答复未保存')
  return result
}


/** 截至冻结历史边界的必要问题资料；不递归调用完整来源重建，也不授予答复许可。 */
export function getOwnerConversationQuestionSources(context: import('@gravitas/shared').ProjectOwnerPlanningContext, historyThroughMessageId: string): NonNullable<import('@gravitas/shared').OwnerPlanningConversationContext['openQuestions']> {
  const projectId = context.goal.goal.projectId, taskId = context.goal.goal.taskId
  const rows = store.getProjectDb().prepare("SELECT DISTINCT q.id FROM project_owner_management_questions q JOIN project_owner_management_messages m ON json_extract(m.payload, '$.questionId') = q.id AND json_extract(m.payload, '$.kind') = 'clarification' WHERE q.project_id = ? AND json_extract(q.payload, '$.taskId') IS ? AND json_extract(q.payload, '$.goalRevision') = ? AND json_extract(q.payload, '$.contextFingerprint') = ? AND m.project_id = q.project_id AND m.rowid <= (SELECT rowid FROM project_owner_management_messages WHERE id = ?) ORDER BY q.rowid DESC LIMIT 50").all(projectId, taskId ?? null, context.goal.revision, context.fingerprint, historyThroughMessageId) as { id: string }[]
  const binding = require('./project-owner-runtime-binding') as typeof import('./project-owner-runtime-binding')
  const plan = getProjectOwnerPlanDraft(projectId, taskId), currentBinding = binding.getOwnerRuntimeBinding(projectId)
  for (const row of rows) {
    const { question, snapshot: source } = readQuestion(projectId, row.id, true)
    if (existingAnswer(question) || !source.request) continue
    if (source.link.planRevision !== (plan?.revision ?? 0) || source.link.bindingRevision !== currentBinding?.revision) continue
    return [{ id: question.id, goalRevision: question.goalRevision, contextFingerprint: question.contextFingerprint, reason: question.reason, questions: question.questions }]
  }
  return []
}

/** 相同答复也可解除问题；重验精确回执后准备一次新规划，不重放上次Run。 */
export function prepareOwnerUnchangedAnswer(event: import('@gravitas/shared').OwnerManagementEvent): void {
  if (event.kind !== 'answer_saved' || !event.sourceId) throw new Error('Owner答复事件缺少来源')
  const { question } = readQuestion(event.projectId, event.sourceId)
  const answer = existingAnswer(question)
  const current = getProjectOwnerGoalDraft(event.projectId, event.taskId)
  if (!answer || question.taskId !== event.taskId || answer.goal.revision !== event.sourceRevision) throw new Error('Owner答复事件与回执不一致')
  if (!current || digest(current) !== digest(answer.goal)) return
  try { assertQuestionCurrent(question) }
  catch (cause) {
    if (!(cause instanceof OwnerPlanningSourceChangedError)) throw cause
    appendOwnerManagementTrace({ projectId: event.projectId, eventId: `${event.id}:stale-answer`, ...(event.taskId ? { taskId: event.taskId } : {}), phase: 'owner_response', state: 'blocked', createdAt: Date.now(), detailCode: 'no_update' })
    return
  }
  const binding = require('./project-owner-runtime-binding') as typeof import('./project-owner-runtime-binding')
  const owner = binding.getOwnerRuntimeBinding(event.projectId)!, plan = getProjectOwnerPlanDraft(event.projectId, event.taskId)
  const link = binding.prepareOwnerPlanning(event.projectId, { requestId: `management:${event.id}`, ...(event.taskId ? { taskId: event.taskId } : {}), expectedBindingRevision: owner.revision, expectedGoalRevision: current.revision, expectedPlanRevision: plan?.revision ?? 0, expectedContextFingerprint: question.contextFingerprint })
  appendOwnerManagementMessage({ projectId: event.projectId, eventId: event.id, ...(event.taskId ? { taskId: event.taskId } : {}), role: 'assistant', kind: 'planning_confirmation', planningTaskId: link.planningTaskId, content: '答复已确认，已有目标内容保持不变。我会在有效管理额度内继续规划。' })
}
