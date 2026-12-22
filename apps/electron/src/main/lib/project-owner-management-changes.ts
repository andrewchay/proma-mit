/** 从可信Run派生待确认理解；用户裁决仍写入既有消息、目标及答复账本，无第二套目标真相。 */
import { createHash } from 'node:crypto'
import type { DecideOwnerConversationChangeRequest, OwnerConversationChangeDecision, OwnerConversationChangeResult, OwnerConversationChangeView, ProjectOwnerGoalDraft } from '@gravitas/shared'
import { getOwnerPlanningRunOutcome, getOwnerPlanningRunReceipt } from './project-owner-planning-run-service'
import { readOwnerPlanningSnapshot, resolveOwnerPlanningTask } from './project-owner-planning-source'
import { appendOwnerManagementMessage, getOwnerManagementMessage, getOwnerManager } from './project-owner-management-store'
import { answerOwnerManagementQuestion, listOwnerManagementQuestions } from './project-owner-management-questions'
import { getProjectOwnerGoalDraft, listProjectOwnerGoalHistory, saveProjectOwnerGoalDraft } from './project-owner-goal-service'
import { getOwnerManagementDelegation, revokeOwnerManagementDelegation } from './project-owner-management-delegation'
import { readOwnerMessageFileOriginal, type OwnerMessageFileBatch } from './project-owner-message-files'
import { ownerGoalFileReplacement } from './project-owner-planning-protocol'
import { OWNER_REVIEW_CRITERION_MAX_LENGTH } from './project-owner-criteria-trace'
import { assertLocalActorEnabled } from './project-owner-plan-service'
import * as store from './project-sqlite-store'

const hash = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const eventId = (id: string) => `conversation-change-decision:${id}`
function source(projectId: string, id: string) {
  const receipt = getOwnerPlanningRunReceipt(id), outcome = receipt ? getOwnerPlanningRunOutcome(receipt.executionId) : null
  const frozen = receipt ? readOwnerPlanningSnapshot(receipt.planningTaskId) : null
  if (!receipt || receipt.projectId !== projectId || receipt.purpose !== 'owner_planning' || outcome?.receiptId !== receipt.id || outcome.state !== 'replied' || !outcome.changeProposal || !outcome.reply || frozen?.context.conversation?.interactionVersion !== 2 || !frozen.link.conversationMessageId) throw new Error('Owner内容理解没有可信来源或不属于当前项目')
  const message = getOwnerManagementMessage(projectId, frozen.link.conversationMessageId)
  if (!message || message.role !== 'user' || message.kind !== 'conversation' || message.taskId !== frozen.link.targetTaskId || message.goalRevision !== frozen.link.goalRevision) throw new Error('Owner内容理解与原用户消息不一致')
  return { receipt, outcome, frozen, message, change: outcome.changeProposal }
}
function decisionMessage(view: OwnerConversationChangeView) {
  return getOwnerManagementMessage(view.projectId, hash({ eventId: eventId(view.id), role: 'user', kind: 'change_decision' }))
}
function readDecision(view: OwnerConversationChangeView, message: ReturnType<typeof decisionMessage>): { decision: OwnerConversationChangeDecision; goal?: ProjectOwnerGoalDraft } | null {
  if (!message) return null
  const value = message.changeDecision
  if (message.kind !== 'change_decision' || message.changeId !== view.id || message.taskId !== view.taskId || !value || value.changeId !== view.id || value.previewHash !== view.previewHash || !['apply', 'dismiss'].includes(value.action) || typeof value.requestId !== 'string' || !value.requestId.trim()) throw new Error('Owner理解裁决与原提案不一致')
  if (value.action === 'dismiss') {
    if (value.goalRevision !== undefined || value.goalHash !== undefined) throw new Error('未采用的理解不能夹带目标更新')
    return { decision: value }
  }
  const goal = listProjectOwnerGoalHistory(view.projectId, view.taskId).find(item => item.revision === value.goalRevision)
  if (!goal || (goal.revision !== view.goalRevision + 1 && !(view.change.kind === 'clarification_answers' && goal.revision === view.goalRevision)) || hash(goal) !== value.goalHash) throw new Error('Owner理解裁决缺少准确目标回执')
  return { decision: value, goal }
}
function isCurrent(view: OwnerConversationChangeView): boolean {
  if (getOwnerManager(view.projectId)?.conversationId !== view.conversationId || getProjectOwnerGoalDraft(view.projectId, view.taskId)?.revision !== view.goalRevision) return false
  try {
    const original = source(view.projectId, view.id)
    resolveOwnerPlanningTask(original.frozen.link.planningTaskId, true)
    const latest = store.getProjectDb().prepare("SELECT id FROM project_owner_management_messages WHERE project_id=? AND json_extract(payload, '$.kind')='conversation' AND json_extract(payload, '$.role')='user' AND COALESCE(json_extract(payload, '$.deliveryReviewDecision'), '') <> 'deferred' AND COALESCE(json_extract(payload, '$.chainReview.choice'), '') <> 'later' AND json_extract(payload, '$.taskId') IS ? ORDER BY rowid DESC LIMIT 1").get(view.projectId, view.taskId ?? null) as { id: string } | undefined
    if (latest?.id !== view.messageId) return false
    if (view.change.kind === 'clarification_answers') {
      const questionId = view.change.questionId
      const question = listOwnerManagementQuestions(view.projectId).find(item => item.id === questionId && item.state === 'open')
      if (!question || question.taskId !== view.taskId || question.goalRevision !== view.goalRevision || question.contextFingerprint !== original.frozen.link.contextFingerprint) return false
    }
    return true
  } catch { return false }
}
export function getOwnerConversationChange(projectId: string, id: string): OwnerConversationChangeView {
  const original = source(projectId, id), { frozen, change } = original, goal = frozen.context.goal.goal
  const question = change.kind === 'clarification_answers' ? frozen.context.conversation!.openQuestions?.find(item => item.id === change.questionId) : null
  const body = { id, projectId, ...(frozen.link.targetTaskId ? { taskId: frozen.link.targetTaskId } : {}), conversationId: frozen.context.conversation!.conversationId, messageId: frozen.link.conversationMessageId!, goalRevision: frozen.link.goalRevision, summary: original.outcome.reply!, change, currentGoal: { objective: goal.objective, constraints: goal.constraints, acceptanceCriteria: goal.acceptanceCriteria }, questions: question?.questions.map(({ key, question }) => ({ key, question })) ?? [] }
  const preview = (proposal: typeof change): OwnerConversationChangeView => ({
    ...body, change: proposal, previewHash: hash({ ...body, change: proposal, promptHash: frozen.link.promptHash }), state: 'pending',
  })
  let view = preview(change)
  const decision = decisionMessage(view)
  const feedback = frozen.context.conversation?.deliveryFeedback
  // 仅派生确认界面，不改写既有模型回执。已裁决的旧提案仍按最初看到的摘要核验。
  if (change.kind === 'goal_revision' && !change.replacement
    && (feedback || (JSON.stringify(change.goal.constraints) === JSON.stringify(goal.constraints)
      && JSON.stringify(change.goal.acceptanceCriteria) === JSON.stringify(goal.acceptanceCriteria)))) {
    const replacement = ownerGoalFileReplacement(frozen.context, change.goal.objective)
    if (replacement && decision?.changeDecision?.previewHash !== view.previewHash) view = preview({ ...change, replacement })
  }
  // 成果返修以原用户消息和冻结交付为准。保留旧裁决的预览摘要，避免升级后无法回读。
  if (view.change.kind === 'goal_revision' && feedback
    && (view.change.replacement || (view.change.goal.objective === goal.objective && frozen.context.sources.goalFiles?.length))
    && decision?.changeDecision?.previewHash !== view.previewHash) {
    const proposal = view.change
    const instruction = original.message.content.trim()
    const criterion = `核对修改后的成果满足以下用户换版要求：${instruction} 旧版交付正文仅作对照，按用户要求修改后再验收：${JSON.stringify(feedback.content)}`
    const previous = frozen.context.goal.revisionFeedbackCriterion
    const acceptanceCriteria = proposal.goal.acceptanceCriteria.filter(item => item !== previous)
    if (criterion.length > OWNER_REVIEW_CRITERION_MAX_LENGTH || (acceptanceCriteria.length >= 32 && !acceptanceCriteria.includes(criterion))) {
      view = { ...view, applyBlocker: '换版要求或对照正文超出目标验收标准容量。请缩小本次修改范围，或在目标中单列必要要求后再确认。' }
    } else {
      const generated = !acceptanceCriteria.includes(criterion)
      if (generated) acceptanceCriteria.push(criterion)
      view = { ...preview({ ...proposal, goal: { ...proposal.goal, acceptanceCriteria } }),
        ...(generated ? { revisionFeedbackCriterion: criterion } : {}) }
    }
  }
  const prior = readDecision(view, decision)
  return { ...view, state: prior ? prior.decision.action === 'apply' ? 'applied' : 'dismissed' : isCurrent(view) ? 'pending' : 'stale' }
}
export function listOwnerConversationChanges(projectId: string, warnings?: string[]): OwnerConversationChangeView[] {
  const rows = store.getProjectDb().prepare("SELECT o.receipt_id FROM project_owner_planning_run_outcomes o JOIN agent_executions e ON e.id=o.execution_id WHERE e.project_id=? AND json_extract(o.payload, '$.changeProposal') IS NOT NULL ORDER BY o.rowid DESC LIMIT 50").all(projectId) as { receipt_id: string }[]
  return rows.reverse().flatMap(row => {
    try { return [getOwnerConversationChange(projectId, row.receipt_id)] }
    catch {
      warnings?.push('有历史变更无法核验，原记录已保留。')
      return []
    }
  })
}
function parse(raw: unknown): DecideOwnerConversationChangeRequest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.getPrototypeOf(raw) !== Object.prototype) throw new Error('Owner理解裁决必须是JSON对象')
  const value = raw as Record<string, unknown>
  if (Object.keys(value).some(key => !['projectId', 'changeId', 'requestId', 'action', 'previewHash'].includes(key)) || ['projectId', 'requestId'].some(key => typeof value[key] !== 'string' || !value[key].trim() || value[key] !== value[key].trim() || value[key].length > 128) || [value.changeId, value.previewHash].some(item => typeof item !== 'string' || !/^[a-f0-9]{64}$/.test(item)) || !['apply', 'dismiss'].includes(String(value.action))) throw new Error('Owner理解裁决身份、指纹或动作无效')
  return value as unknown as DecideOwnerConversationChangeRequest
}
export function decideOwnerConversationChange(raw: unknown): OwnerConversationChangeResult {
  const input = parse(raw)
  let result: OwnerConversationChangeResult | undefined
  store.getProjectDb().transaction(() => {
    assertLocalActorEnabled()
    const view = getOwnerConversationChange(input.projectId, input.changeId)
    if (view.previewHash !== input.previewHash) throw new Error('Owner理解摘要已变化，请重新审阅')
    const collision = store.getProjectDb().prepare("SELECT payload FROM project_owner_management_messages WHERE project_id=? AND json_extract(payload, '$.kind')='change_decision' AND json_extract(payload, '$.changeDecision.requestId')=? LIMIT 1").get(input.projectId, input.requestId) as { payload: string } | undefined
    if (collision && (JSON.parse(collision.payload) as { changeId?: string }).changeId !== input.changeId) throw new Error('裁决请求ID已用于其他理解')
    const prior = readDecision(view, decisionMessage(view))
    if (prior) {
      if (prior.decision.action !== input.action) throw new Error('这份理解已有不同裁决，请继续在对话说明你的想法')
      result = { changeId: view.id, action: input.action, ...(prior.goal ? { goal: prior.goal } : {}) }; return
    }
    if (view.state !== 'pending') throw new Error('目标、问题、配置或较新消息已变化，旧理解不能应用；请继续当前对话')
    let goal: ProjectOwnerGoalDraft | undefined
    if (input.action === 'apply') {
      if (view.applyBlocker) throw new Error(view.applyBlocker)
      if (view.change.kind === 'clarification_answers') {
        const original = source(view.projectId, view.id)
        const change = view.change
        const question = original.frozen.context.conversation!.openQuestions!.find(item => item.id === change.questionId)!
        const files = original.message.files
        const fileQuestion = question.questions.length === 1 && question.questions[0]?.reasonType === 'missing_information' ? question.questions[0] : undefined
        const evidence = files?.some(file => file.excerpts.length) && original.message.fileRequestHash && fileQuestion
          ? { files, fileRequestHash: original.message.fileRequestHash, questionKey: fileQuestion.key } : undefined
        goal = answerOwnerManagementQuestion({ projectId: view.projectId, questionId: question.id, requestId: `conversation:${view.id}`, expectedGoalRevision: view.goalRevision, expectedContextFingerprint: question.contextFingerprint, answers: view.change.answers }, evidence)
      } else {
        const current = getProjectOwnerGoalDraft(view.projectId, view.taskId)!
        const delegation = getOwnerManagementDelegation(view.projectId, view.taskId).delegation
        let files: OwnerMessageFileBatch | undefined
        const replacement = view.change.replacement
        if (replacement) {
          const { message, frozen } = source(view.projectId, view.id)
          const file = message.files?.length === 1 ? message.files[0] : undefined
          if (!file || !message.fileRequestHash || file.filename !== replacement.filename || file.sha256 !== replacement.sha256
            || frozen.context.sources.goalFiles?.[0]?.sha256 !== replacement.previousSha256) throw new Error('换版资料与已审阅版本不一致')
          readOwnerMessageFileOriginal(file)
          files = { files: [file], fileRequestHash: message.fileRequestHash }
        } else if (current.goal.objective === view.change.goal.objective) {
          const { frozen } = source(view.projectId, view.id)
          const goalFiles = frozen.context.sources.goalFiles
          if (frozen.context.conversation?.deliveryFeedback && goalFiles?.length) {
            // 成果返修只改约束或验收项时，沿用冻结目标资料；普通对话附件不被带入。
            const retained = goalFiles.map(({ messageId, filename, sha256 }) => {
              const message = getOwnerManagementMessage(view.projectId, messageId)
              if (message?.role !== 'user' || message.fileChangeObservationId) {
                throw new Error('工作区观察资料不能随返修自动带入。请将对应文件作为目标资料重新提供。')
              }
              const file = message.files?.find(item => item.filename === filename && item.sha256 === sha256)
              if (!file) throw new Error('原目标附件与已审阅版本不一致')
              readOwnerMessageFileOriginal(file)
              return file
            })
            files = { files: retained, fileRequestHash: hash(goalFiles) }
          }
        }
        goal = saveProjectOwnerGoalDraft(view.projectId, view.goalRevision, { ...view.change.goal, codeSourceAccess: current.goal.codeSourceAccess ?? 'none' }, view.taskId, { files, ...(view.revisionFeedbackCriterion === undefined ? {} : { revisionFeedbackCriterion: view.revisionFeedbackCriterion }) })
        // 用户已明确确认新目标；旧管理委托仅收紧为撤销，不发行或扩展任何新许可。
        if (delegation) revokeOwnerManagementDelegation(view.projectId, delegation.id)
      }
    }
    const decision: OwnerConversationChangeDecision = { changeId: view.id, requestId: input.requestId, action: input.action, previewHash: view.previewHash, ...(goal ? { goalRevision: goal.revision, goalHash: hash(goal) } : {}) }
    appendOwnerManagementMessage({ projectId: view.projectId, ...(view.taskId ? { taskId: view.taskId } : {}), eventId: eventId(view.id), role: 'user', kind: 'change_decision', changeId: view.id, changeDecision: decision, content: input.action === 'dismiss' ? '这份理解不准确，暂不采用。我会继续说明。' : view.change.kind === 'clarification_answers' ? '答复理解正确，按此补充并继续规划。' : '目标修订理解正确，按此更新；旧管理委托不再使用，新范围再确认。' })
    result = { changeId: view.id, action: input.action, ...(goal ? { goal } : {}) }
  })()
  if (!result) throw new Error('Owner理解裁决尚未确认保存')
  return result
}
