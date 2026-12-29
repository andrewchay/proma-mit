import { deliveryContentMatchesArtifact, ownerTextLineCount, parseOwnerExactTextInsertion } from './project-owner-delivery-content'
import { findOwnerFeedbackTarget } from './project-owner-intervention-review'
import { confirmsOwnerBudget, ownerSuppliedSourceText, parseOwnerDeliveryNoticePreference, parseOwnerInterventionFeedback } from './project-owner-intervention-policy'
import { listPendingOwnerSourcePrompts, OWNER_SOURCE_REPLY_PREFIX } from './project-owner-source-recovery'
import { readOwnerManagementDelivery } from './project-owner-management-delivery'
import { findOwnerCounterSupplementValidation } from './project-owner-counter-supplement'
/** 持续对话只产生管理资料与受控规划请求；不把自然语言当作授权或权威目标修改。 */
import { createHash } from 'node:crypto'
import { ownerDeliveryValidationBlocker, type OwnerManagementMessage, type OwnerMessageFile, type ProjectOwnerPlanningContext, type SendOwnerManagementMessageRequest } from '@gravitas/shared'
import { appendOwnerManagementMessage, getOwnerManagementMessage, getOwnerManagementView, getOwnerManager, recordOwnerConversationMessage, recordStaleOwnerManagementTrace } from './project-owner-management-store'
import { getProjectOwnerGoalDraft } from './project-owner-goal-service'
import { assertLocalActorEnabled, getProjectOwnerPlanDraft, getProjectOwnerPlanningContext } from './project-owner-plan-service'
import { getOwnerRuntimeBinding, prepareOwnerPlanning } from './project-owner-runtime-binding'
import * as store from './project-sqlite-store'
import { readOwnerExecutionObservation } from './project-owner-management-execution'
import { getOwnerInitialPlanningRecoveryCutoff, getOwnerManagementClaim, getOwnerManagementDelegation, readOwnerProjectBudgetCheckpoint, reportOwnerProjectBudgetCheckpoint } from './project-owner-management-delegation'
import { decideAttentionCarryover } from './project-owner-attention-carryover-policy'
import { getAgentWorkspace } from './agent-workspace-manager'
import { inspectOwnerLocalHtml } from './project-owner-local-html'
import { hasProjectWorkspaceBinding } from './project-workspace-bindings'
import { ownerMessageFileReferences, parseOwnerMessageFileInputs, prepareOwnerMessageFiles } from './project-owner-message-files'

import { requestOwnerManagementWake } from './project-owner-management-events'
import { requestOwnerAutonomousScheduleWake } from './project-owner-autonomous-scheduler-events'

const hash = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex')

type RetainedDraft = NonNullable<NonNullable<ProjectOwnerPlanningContext['conversation']>['retainedDraft']>
const draftReviewRequest = /(?:复核|复查|核对|重新评审|重新验收)[^。！？\n]{0,18}(?:已有|现有|原稿|原成果|原版本|上一版)|(?:已有|现有|原稿|原成果|原版本|上一版)[^。！？\n]{0,18}(?:复核|复查|重新核对|重新评审|重新验收)/

export function readOwnerRetainedDraft(projectId: string, ownerExecutionId: string): RetainedDraft | undefined {
  const { readOwnerQualityActionByExecution } = require('./project-owner-quality-actions') as typeof import('./project-owner-quality-actions')
  const action = readOwnerQualityActionByExecution(ownerExecutionId)
  if (!action || action.projectId !== projectId || (action.state !== 'blocked' && action.state !== 'escalated')) return
  const { assertOwnerReviewerTextDelivery } = require('./project-owner-text-delivery') as typeof import('./project-owner-text-delivery')
  const artifact = assertOwnerReviewerTextDelivery(action.reviewerCommandId)
  const task = artifact && store.getTask(artifact.taskId)
  if (!artifact || !task || artifact.contentSha256 !== action.artifactHash) return
  return { ownerExecutionId, reviewerCommandId: action.reviewerCommandId, artifactHash: action.artifactHash, title: task.title, content: artifact.content }
}

/** 仅绑定紧邻本次用户复核请求、且仍属于同一目标和方案的阻断草稿。 */
export function withOwnerRetainedDraft(context: ProjectOwnerPlanningContext): ProjectOwnerPlanningContext {
  const conversation = context.conversation
  if (!conversation || conversation.deliveryFeedback || conversation.executionObservation) return context
  const { projectId, taskId } = context.goal.goal
  const input = getOwnerManagementMessage(projectId, conversation.throughMessageId)
  if (input?.role !== 'user' || !draftReviewRequest.test(input.content)) return context
  const previous = store.getProjectDb().prepare(`SELECT id FROM project_owner_management_messages
    WHERE project_id=? AND json_extract(payload,'$.taskId') IS ?
      AND json_extract(payload,'$.role')='assistant' AND json_extract(payload,'$.kind')<>'execution_observation'
      AND rowid < (SELECT rowid FROM project_owner_management_messages WHERE id=?) ORDER BY rowid DESC LIMIT 1`)
    .get(projectId, taskId ?? null, input.id) as { id: string } | undefined
  const message = previous && getOwnerManagementMessage(projectId, previous.id)
  if (message?.kind !== 'attention' || !message.planningTaskId) return context
  const claim = getOwnerManagementClaim(message.planningTaskId)
  if (!claim) return context
  const { readOwnerPlanningSnapshot } = require('./project-owner-planning-source') as typeof import('./project-owner-planning-source')
  const snapshot = readOwnerPlanningSnapshot(message.planningTaskId)
  if (snapshot?.link.projectId !== projectId || snapshot.link.targetTaskId !== taskId
    || snapshot.link.goalRevision !== context.goal.revision || snapshot.link.planRevision !== conversation.currentPlan?.revision) return context
  const retainedDraft = readOwnerRetainedDraft(projectId, claim.executionId)
  if (!retainedDraft) return context
  const result = { ...context, conversation: { ...conversation, retainedDraft } }
  if (JSON.stringify(result).length > 280000) throw new Error('复核原稿与对话合计过长，请精简当前资料后继续')
  return result
}
function parse(raw: unknown): SendOwnerManagementMessageRequest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.getPrototypeOf(raw) !== Object.prototype) throw new Error('Owner消息必须是JSON对象')
  const value = raw as Record<string, unknown>
  if (Object.keys(value).some(key => !['projectId', 'taskId', 'conversationId', 'requestId', 'expectedGoalRevision', 'content', 'deliveryReference', 'deliveryReviewDecision'].includes(key))
    || ['projectId', 'conversationId', 'requestId', ...(value.taskId === undefined ? [] : ['taskId'])].some(key => typeof value[key] !== 'string' || !value[key].trim() || value[key] !== value[key].trim() || value[key].length > 128)
    || !Number.isSafeInteger(value.expectedGoalRevision) || Number(value.expectedGoalRevision) < 1
    || typeof value.content !== 'string' || !value.content.trim() || value.content.length > 4000) throw new Error('Owner消息身份、目标版本或内容无效')
  if (value.deliveryReference !== undefined) {
    const reference = value.deliveryReference as Record<string, unknown>
    if (!reference || typeof reference !== 'object' || Array.isArray(reference) || Object.getPrototypeOf(reference) !== Object.prototype
      || Object.keys(reference).some(key => !['messageId', 'artifactHash', 'stepKey'].includes(key))
      || typeof reference.messageId !== 'string' || !/^[a-f0-9]{64}$/.test(reference.messageId)
      || typeof reference.artifactHash !== 'string' || !/^[a-f0-9]{64}$/.test(reference.artifactHash)
      || (reference.stepKey !== undefined && (typeof reference.stepKey !== 'string' || !reference.stepKey.trim() || reference.stepKey.length > 100))) throw new Error('Owner交付引用无效')
  }
  if (value.deliveryReviewDecision !== undefined && (!value.deliveryReference || typeof value.deliveryReviewDecision !== 'string' || !['accepted', 'changes_requested', 'deferred'].includes(value.deliveryReviewDecision))) throw new Error('业务审阅决定必须关联准确成果版本')
  return { ...value, content: value.content.trim() } as unknown as SendOwnerManagementMessageRequest
}
/** 只由 IPC 导入附件。保留原发送接口的事务和重发语义。 */
export async function sendOwnerManagementMessageWithFiles(raw: unknown): Promise<OwnerManagementMessage> {
  if (!raw || typeof raw !== 'object' || Object.getPrototypeOf(raw) !== Object.prototype) throw new Error('Owner消息必须是JSON对象')
  const { fileInputs, ...input } = raw as Record<string, unknown>
  const request = parse(input)
  const inputs = fileInputs === undefined ? [] : parseOwnerMessageFileInputs(fileInputs)
  const paths = ownerMessageFileReferences(request.content, inputs.length === 0)
  if (!paths.length && !inputs.length) return sendOwnerManagementMessage(request)
  if (request.deliveryReviewDecision === 'deferred') throw new Error('稍后决定不附加文件，请将附件作为普通消息发送')
  assertLocalActorEnabled()
  const manager = getOwnerManager(request.projectId)
  if (manager?.conversationId !== request.conversationId) throw new Error('Owner会话已更新，请重新读取')
  const fileRequestHash = hash({ inputs, paths })
  const eventId = `conversation:${request.projectId}:${request.requestId}`
  const existing = getOwnerManagementMessage(request.projectId, hash({ eventId, role: 'user', kind: 'conversation' }))
  if (existing) return sendOwnerManagementMessage(request, { fileRequestHash, files: existing.files ?? [] })
  if (getProjectOwnerGoalDraft(request.projectId, request.taskId)?.revision !== request.expectedGoalRevision) throw new Error('Owner目标已更新，请重新读取')

  const binding = paths.length ? getOwnerRuntimeBinding(request.projectId) : null
  const workspace = binding && hasProjectWorkspaceBinding(request.projectId, binding.workspaceId) ? getAgentWorkspace(binding.workspaceId) : undefined
  const { deleteAttachment } = await import('./attachment-service')
  const files = await prepareOwnerMessageFiles(request.conversationId, workspace?.rootPath, inputs, paths)
  try {
    if (paths.length && (!binding || getOwnerRuntimeBinding(request.projectId)?.revision !== binding.revision
      || !hasProjectWorkspaceBinding(request.projectId, binding.workspaceId)
      || getAgentWorkspace(binding.workspaceId)?.rootPath !== workspace?.rootPath)) throw new Error('文件读取后工作区绑定已更新，请重新确认后发送')
    const message = sendOwnerManagementMessage(request, { fileRequestHash, files })
    const savedPaths = new Set(message.files?.map(file => file.attachment.localPath))
    for (const file of files) if (!savedPaths.has(file.attachment.localPath)) deleteAttachment(file.attachment.localPath)
    return message
  } catch (cause) {
    files.forEach(file => deleteAttachment(file.attachment.localPath))
    throw cause
  }
}

export function sendOwnerManagementMessage(raw: unknown, fileInput?: { fileRequestHash: string; files: OwnerMessageFile[] }): OwnerManagementMessage {
  const input = parse(raw), eventId = `conversation:${input.projectId}:${input.requestId}`
  let saved: OwnerManagementMessage | undefined
  store.getProjectDb().transaction(() => {
    assertLocalActorEnabled()
    const manager = getOwnerManager(input.projectId)
    if (!manager || manager.conversationId !== input.conversationId) throw new Error('Owner会话已变化，请读取当前项目对话')
    const budgetReplyEventId = `budget-reply:${eventId}`
    const sourceReplyEventId = `${OWNER_SOURCE_REPLY_PREFIX}${eventId}`
    const feedbackEventId = `owner-feedback:${eventId}`
    const preferenceEventId = `owner-notice-preference:${eventId}`
    const old = [eventId, budgetReplyEventId, sourceReplyEventId, feedbackEventId, preferenceEventId].map(id => getOwnerManagementMessage(input.projectId, hash({ eventId: id, role: 'user', kind: 'conversation' }))).find(Boolean)
    if (old) {
      if (old.content !== input.content || old.taskId !== input.taskId || old.goalRevision !== input.expectedGoalRevision || JSON.stringify(old.deliveryReference) !== JSON.stringify(input.deliveryReference) || old.deliveryReviewDecision !== input.deliveryReviewDecision || old.fileRequestHash !== fileInput?.fileRequestHash) throw new Error('消息请求ID已用于不同内容、文件、交付或目标')
      saved = old; return
    }
    const goal = getProjectOwnerGoalDraft(input.projectId, input.taskId)
    if (!goal || goal.revision !== input.expectedGoalRevision) throw new Error('目标已更新，请读取当前对话后再发送；输入已保留')
    if (input.deliveryReference) {
      const feedback = readOwnerManagementDeliveryFeedback(input.projectId, manager.conversationId, input.taskId, input.deliveryReference)
      if ((!input.deliveryReviewDecision || input.deliveryReviewDecision === 'changes_requested')
        && createHash('sha256').update(feedback.content, 'utf8').digest('hex') === feedback.artifactHash) {
        const insertion = parseOwnerExactTextInsertion(input.content)
        if (insertion?.maxLines !== undefined && ownerTextLineCount(feedback.content) + 1 > insertion.maxLines) {
          throw new Error(`按要求保留原文并追加一行会超过 ${insertion.maxLines} 行（含空行）。请放宽行数或允许压缩原文。`)
        }
      }
      if (input.deliveryReviewDecision === 'accepted') {
        // 在同一写事务内按实际交付项查询全部历史，避免被会话分页或省略 stepKey 绕过。
        const returned = store.getProjectDb().prepare(`
          SELECT id FROM project_owner_management_messages
          WHERE project_id = ? AND json_extract(payload, '$.deliveryReviewDecision') = 'changes_requested'
            AND json_extract(payload, '$.deliveryReference.messageId') = ?
            AND json_extract(payload, '$.deliveryReference.artifactHash') = ?
            AND (json_extract(payload, '$.deliveryReference.stepKey') IS NULL
              OR ? IS NULL OR json_extract(payload, '$.deliveryReference.stepKey') = ?)
          LIMIT 1
        `).get(input.projectId, feedback.messageId, feedback.artifactHash, feedback.stepKey ?? null, feedback.stepKey ?? null) as { id: string } | undefined
        if (returned) {
          const decision = getOwnerManagementMessage(input.projectId, returned.id)
          if (decision?.deliveryReviewDecision !== 'changes_requested') throw new Error('无法核实原审阅决定，请重新检查')
          throw new Error('该交付版本已退回，请核对修订稿后再采纳')
        }
        const source = getOwnerManagementMessage(input.projectId, input.deliveryReference.messageId)!
        const item = source.delivery!.items.find(entry => entry.artifactHash === feedback.artifactHash
          && (!feedback.stepKey || entry.stepKey === feedback.stepKey))!
        if (item.localTextRevision) {
          const local = require('./project-owner-local-text-revision') as typeof import('./project-owner-local-text-revision')
          if (local.readOwnerRevisionDecision(input.projectId, input.taskId ?? null, item) === 'returned') {
            throw new Error('该交付版本已退回，请核对修订稿后再采纳')
          }
        }
        const records = (require('./project-owner-management-delivery') as typeof import('./project-owner-management-delivery')).listOwnerDeliveryValidations(input.projectId, [source])
        const blocker = ownerDeliveryValidationBlocker(records.find(record => record.messageId === source.id && record.artifactHash === feedback.artifactHash && (!feedback.stepKey || record.stepKey === feedback.stepKey)))
        if (blocker) throw new Error(blocker)
      }
    }
    if (fileInput) {
      saved = recordOwnerConversationMessage({ projectId: input.projectId, taskId: input.taskId, eventId,
        role: 'user', kind: 'conversation', goalRevision: goal.revision, content: input.content, ...fileInput,
        ...(input.deliveryReference ? { deliveryReference: input.deliveryReference } : {}),
        ...(input.deliveryReviewDecision ? { deliveryReviewDecision: input.deliveryReviewDecision } : {}),
      })
      return
    }
    const preference = !input.taskId && !input.deliveryReference ? parseOwnerDeliveryNoticePreference(input.content) : null
    const feedback = !input.deliveryReference ? parseOwnerInterventionFeedback(input.content) : null
    const target = feedback ? findOwnerFeedbackTarget(getOwnerManagementView(input.projectId).messages, input.taskId, feedback) : undefined
    if (preference !== null || (feedback && target)) {
      const localEventId = preference !== null ? preferenceEventId : feedbackEventId
      saved = appendOwnerManagementMessage({
        projectId: input.projectId, taskId: input.taskId, eventId: localEventId,
        role: 'user', kind: 'conversation', goalRevision: goal.revision, content: input.content,
        ...(target ? { interventionTargetId: target.id } : {}),
      })
      appendOwnerManagementMessage({
        projectId: input.projectId, taskId: input.taskId, eventId: `${localEventId}:recorded`,
        role: 'assistant', kind: 'reply',
        content: preference === null ? '已把这次反馈关联到对应事项，供项目改进提醒时机。'
          : preference ? '本项目交付完成时也会主动提醒你。' : '本项目的交付结果将保留在对话记录里。',
      })
      return
    }
    const checkpoint = !input.deliveryReference && /预算|检查点/u.test(input.content)
      ? readOwnerProjectBudgetCheckpoint(input.projectId, input.taskId) : null
    if (checkpoint?.prompt && checkpoint.prompt.taskId === input.taskId && manager.status === 'active' && confirmsOwnerBudget(input.content, checkpoint.percent)) {
      saved = appendOwnerManagementMessage({ projectId: input.projectId, taskId: input.taskId, eventId: budgetReplyEventId, role: 'user', kind: 'conversation', goalRevision: goal.revision, content: input.content })
      appendOwnerManagementMessage({
        projectId: input.projectId, taskId: input.taskId, eventId: `${checkpoint.eventId}:continued`, role: 'assistant', kind: 'reply',
        content: `已记录你在 ${checkpoint.percent}% 检查点的确认。后续工作仍按当前授权和剩余预算安排。`,
      })
      requestOwnerManagementWake(input.projectId)
      requestOwnerAutonomousScheduleWake(input.projectId)
      return
    }
    const source = !input.deliveryReference ? ownerSuppliedSourceText(input.content) : null
    if (source !== null) {
      const options = listPendingOwnerSourcePrompts(input.projectId).filter(item => item.taskId === input.taskId)
      const waiting = options[0]
      if (manager.status !== 'active' || options.length !== 1 || !waiting) throw new Error('未找到唯一有效的原文请求，请先读取 Owner 最新进展')
      if (!source || /^https?:\/\/\S+$/u.test(source)) throw new Error('请粘贴可核对的正文或摘录，只有网址无法继续')
      saved = appendOwnerManagementMessage({
        projectId: input.projectId, taskId: input.taskId, eventId: sourceReplyEventId,
        role: 'user', kind: 'conversation', goalRevision: goal.revision, content: input.content, sourcePromptId: waiting.id,
      })
      appendOwnerManagementMessage({
        projectId: input.projectId, taskId: input.taskId, eventId: `${waiting.eventId}:supplied`,
        role: 'assistant', kind: 'reply', content: '已收到原文，并记录到受阻步骤。Owner 会按当前授权和剩余预算判断何时可以继续。',
      })
      requestOwnerAutonomousScheduleWake(input.projectId)
      return
    }
    const message = { projectId: input.projectId, eventId, role: 'user' as const, kind: 'conversation' as const, ...(input.taskId ? { taskId: input.taskId } : {}), ...(input.deliveryReference ? { deliveryReference: input.deliveryReference } : {}), ...(input.deliveryReviewDecision ? { deliveryReviewDecision: input.deliveryReviewDecision } : {}), goalRevision: goal.revision, content: input.content }
    // 稍后决定只保存事实，不触发管理请求或新派工。
    const local = require('./project-owner-local-text-revision') as typeof import('./project-owner-local-text-revision')
    saved = local.tryApplyOwnerLocalTextEdit(input, message)
      ?? (input.deliveryReviewDecision === 'deferred' ? appendOwnerManagementMessage(message) : recordOwnerConversationMessage(message))
  })()
  if (!saved) throw new Error('Owner消息未确认保存')
  return saved
}

function readOwnerManagementDeliveryFeedback(projectId: string, conversationId: string, taskId: string | undefined, reference: NonNullable<OwnerManagementMessage['deliveryReference']>): NonNullable<NonNullable<ProjectOwnerPlanningContext['conversation']>['deliveryFeedback']> {
  const source = getOwnerManagementMessage(projectId, reference.messageId)
  if (!source || source.conversationId !== conversationId || source.role !== 'assistant' || source.kind !== 'delivery'
    || source.taskId !== taskId || !source.delivery) throw new Error('反馈所指向的项目成果不存在或已变化')
  const matches = source.delivery.items.filter(item => item.artifactHash === reference.artifactHash && (!reference.stepKey || item.stepKey === reference.stepKey))
  if (matches.length !== 1) throw new Error('反馈所指向的成果版本不存在或不唯一')
  const item = matches[0]!
  if (!deliveryContentMatchesArtifact(item.content, reference.artifactHash)) throw new Error('反馈所指向的成果正文完整性校验失败')
  return { version: 1, messageId: source.id, artifactHash: item.artifactHash, ...(reference.stepKey ? { stepKey: item.stepKey } : {}), title: item.title,
    acceptanceCriteria: [...item.acceptanceCriteria], content: item.content, ownerDecision: item.ownerDecision, reviewerSummary: item.reviewerSummary }
}
/** 每次仅取本主体、截至准确用户消息的有界历史；随后消息不会改变在途请求。 */
export function withOwnerConversationContext(context: ProjectOwnerPlanningContext, messageId: string, historyThroughMessageId?: string, interactionVersion: 1 | 2 = 2, deliveryVersion: 0 | 1 = 0, messageBindingVersion: 0 | 1 = 1, employeeInteractionVersion: 0 | 1 = 0, frozenEmployeeInteractions?: import('@gravitas/shared').OwnerEmployeeInteraction[], includeDeliveryCatalog = true, frozenDeliveryReview?: import('@gravitas/shared').OwnerManagementDeliveryReview, deliveryCatalogVersion: 1 | 2 = 1, deliveryFeedbackBindingVersion: 0 | 1 = 0, activeTeamRunSnapshot: NonNullable<ProjectOwnerPlanningContext['conversation']>['activeTeamRuns'] | true = undefined, enableFollowUp = false, enableQuietObservation = false, inspectionWorkspaceId?: string): ProjectOwnerPlanningContext {
  const projectId = context.goal.goal.projectId, taskId = context.goal.goal.taskId
  const manager = getOwnerManager(projectId), message = getOwnerManagementMessage(projectId, messageId)
  const employee = message?.kind === 'employee_interaction' && message.role === 'assistant' ? message.employeeInteraction : undefined
  const fileObservation = message?.kind === 'file_change_observation' && message.role === 'assistant' && message.fileChangeObservationId ? (require('./project-file-change-observations') as typeof import('./project-file-change-observations')).getAuthorizedProjectFileChangeObservation(projectId, message.fileChangeObservationId) : null
  if (message?.kind === 'file_change_observation' && !fileObservation) {
    const { OwnerPlanningSourceChangedError } = require('./project-owner-planning-source') as typeof import('./project-owner-planning-source')
    throw new OwnerPlanningSourceChangedError('文件变化观察的授权已失效')
  }
  const webObservation = message?.kind === 'web_change_observation' && message.role === 'assistant' && message.webChangeObservationId
    ? (require('./project-web-change-observations') as typeof import('./project-web-change-observations')).getAuthorizedProjectWebChangeObservation(projectId, message.webChangeObservationId)
    : null
  if (message?.kind === 'web_change_observation' && !webObservation) throw new Error('外部变化观察的账本记录已失效')
  const externalObservation = message?.kind === 'external_source_observation' && message.externalSourceObservationId
    ? (require('./project-owner-external-sources') as typeof import('./project-owner-external-sources')).getAuthorizedOwnerExternalObservation(projectId, message.externalSourceObservationId)
    : null
  if (message?.kind === 'external_source_observation' && !externalObservation) {
    const { OwnerPlanningSourceChangedError } = require('./project-owner-planning-source') as typeof import('./project-owner-planning-source')
    throw new OwnerPlanningSourceChangedError('项目外部来源已解绑、停用或目标已变化')
  }
  const scheduledFollowUp = message?.scheduledFollowUpId
    ? (require('./project-owner-followups') as typeof import('./project-owner-followups')).readOwnerFollowUpObservation(projectId, message.scheduledFollowUpId, messageId)
    : null
  if (message?.kind === 'scheduled_followup' && !scheduledFollowUp) {
    const { OwnerPlanningSourceChangedError } = require('./project-owner-planning-source') as typeof import('./project-owner-planning-source')
    throw new OwnerPlanningSourceChangedError('计划跟进已取消或授权已变化')
  }
  const observation = message?.kind === 'execution_observation' && message.role === 'assistant' ? message.executionObservation : undefined
  if (!manager || !message || (!employee && !observation && !fileObservation && !webObservation && !externalObservation && !scheduledFollowUp && (message.role !== 'user' || message.kind !== 'conversation')) || message.taskId !== taskId || message.goalRevision !== context.goal.revision) throw new Error('Owner对话来源与当前目标不一致')
  if (employee) {
    const current = (require('./project-owner-employee-interactions') as typeof import('./project-owner-employee-interactions')).getOwnerEmployeeInteraction(projectId, employee.id)
    if (!current || current.requestHash !== employee.requestHash) throw new Error('员工待决事项已更新')
  }
  if (observation) {
    const current = readOwnerExecutionObservation(projectId, observation.executionId, observation.trigger)
    if (current.taskId !== taskId || JSON.stringify(current.observation) !== JSON.stringify(observation)) throw new Error('Owner业务观察来源已变化')
  }
  const historyEnd = historyThroughMessageId ? getOwnerManagementMessage(projectId, historyThroughMessageId) : null
  if (historyThroughMessageId && (!historyEnd || historyEnd.taskId !== taskId)) throw new Error('Owner对话历史边界无效')
  const latest = historyEnd ?? (observation || employee || fileObservation || webObservation || scheduledFollowUp ? message : (() => {
    // 触发消息与历史尾部可以不同（上一轮的回复可能稍晚到达）。
    // 以后一条用户消息为排他上界，避免新输入混入本轮，也不靠时间戳区分同毫秒写入。
    const row = store.getProjectDb().prepare(`
      WITH boundary AS (
        SELECT MIN(rowid) AS next_input FROM project_owner_management_messages
        WHERE project_id=? AND json_extract(payload,'$.taskId') IS ?
          AND json_extract(payload,'$.role')='user'
          AND rowid > (SELECT rowid FROM project_owner_management_messages WHERE id=?)
      )
      SELECT m.id FROM project_owner_management_messages m CROSS JOIN boundary b
      WHERE m.project_id=? AND json_extract(m.payload,'$.taskId') IS ?
        AND COALESCE(json_extract(m.payload,'$.deliveryReviewDecision'),'') <> 'deferred'
        AND COALESCE(json_extract(m.payload,'$.chainReview.choice'),'') <> 'later'
        AND json_extract(m.payload,'$.sourcePromptId') IS NULL
        AND (b.next_input IS NULL OR m.rowid < b.next_input)
      ORDER BY m.rowid DESC LIMIT 1
    `).get(projectId,taskId??null,messageId,projectId,taskId??null) as {id:string}|undefined
    return row ? getOwnerManagementMessage(projectId, row.id) : null
  })())
  if (!latest) throw new Error('Owner对话历史为空')
  // 反馈只绑定一项成果；同时保留同轮目录，避免把最后一份说明当成全部交付。
  const deliveryRow = includeDeliveryCatalog && !observation && !employee && !fileObservation && !webObservation ? store.getProjectDb().prepare("SELECT id FROM project_owner_management_messages WHERE project_id = ? AND json_extract(payload, '$.taskId') IS ? AND json_extract(payload, '$.kind') = 'delivery' AND json_extract(payload, '$.sourcePromptId') IS NULL AND rowid <= (SELECT rowid FROM project_owner_management_messages WHERE id = ?) ORDER BY rowid DESC LIMIT 1").get(projectId, taskId ?? null, latest.id) as { id: string } | undefined : undefined
  const deliveryMessage = deliveryRow ? getOwnerManagementMessage(projectId, deliveryRow.id) : null
  const deliveredArtifacts = deliveryMessage?.delivery ? { version: deliveryCatalogVersion, messageId: deliveryMessage.id, planVersion: deliveryMessage.delivery.planVersion,
    items: deliveryMessage.delivery.items.map(({ stepKey, title, artifactHash, acceptanceCriteria }) => ({ stepKey, title, artifactHash, ...(deliveryCatalogVersion === 2 ? { acceptanceCriteria } : {}) })) } : undefined
  const deliveryFeedback = message.deliveryReference
    ? readOwnerManagementDeliveryFeedback(projectId, manager.conversationId, taskId, message.deliveryReference)
    : undefined
  const rows = store.getProjectDb().prepare("SELECT id FROM project_owner_management_messages WHERE project_id = ? AND json_extract(payload, '$.taskId') IS ? AND COALESCE(json_extract(payload, '$.deliveryReviewDecision'), '') <> 'deferred' AND COALESCE(json_extract(payload, '$.chainReview.choice'), '') <> 'later' AND json_extract(payload, '$.sourcePromptId') IS NULL AND rowid <= (SELECT rowid FROM project_owner_management_messages WHERE id = ?) ORDER BY rowid DESC LIMIT 25").all(projectId, taskId ?? null, latest.id) as { id: string }[]
  const messages: NonNullable<ProjectOwnerPlanningContext['conversation']>['messages'] = []
  let characters = 0
  let reachedTrigger = false
  let attachmentMessage: OwnerManagementMessage | undefined
  for (const row of rows.slice(0, 24)) {
    const item = getOwnerManagementMessage(projectId, row.id)!
    if (characters + item.content.length > 24000) break
    reachedTrigger ||= item.id === messageId
    if (reachedTrigger && !attachmentMessage && item.kind === 'conversation' && item.role === 'user' && item.goalRevision === message.goalRevision && item.files?.length) attachmentMessage = item
    messages.push({ id: item.id, role: item.role, content: item.content }); characters += item.content.length
  }
  if (!reachedTrigger || messages[0]?.id!==latest.id ||
      (message.role==='user' && messages.find(item=>item.role==='user')?.id!==messageId)) {
    throw new Error('Owner 对话历史未覆盖指定消息或已跨入下一轮，请重新核对来源')
  }
  const plan = getProjectOwnerPlanDraft(projectId, taskId)
  const tasks = store.listTasks(projectId).filter(task => (!taskId || task.id === taskId) && !store.hasOwnerPlanningTaskEvidence(task.id))
  const questionSources = require('./project-owner-management-questions') as typeof import('./project-owner-management-questions')
  const employeeInteractions = employeeInteractionVersion === 1
    ? frozenEmployeeInteractions ?? (require('./project-owner-employee-interactions') as typeof import('./project-owner-employee-interactions')).listOwnerEmployeeInteractions(projectId).filter(item => ['pending_owner', 'discussing_user'].includes(item.state))
    : undefined
  // 重建既有提示时使用原运行快照。重新查询会把正常的员工进展误判为对话来源变化。
  let activeTeamRuns = activeTeamRunSnapshot === true ? undefined : activeTeamRunSnapshot
  if (activeTeamRunSnapshot === true && (message.role === 'user' || scheduledFollowUp)) {
    activeTeamRuns = store.getProjectDb().prepare(`
      SELECT c.source_task_id AS taskId, t.title, c.role, e.status,
        CASE WHEN g.dispatch_mode='autonomous' THEN e.id END AS executionId
      FROM project_owner_execution_commands c
      JOIN project_owner_execution_grants g ON g.id=c.grant_id AND g.project_id=c.project_id
      JOIN agent_executions e ON e.id=c.execution_id AND e.project_id=c.project_id AND e.owner_command_id=c.id
      JOIN tasks t ON t.id=c.source_task_id AND t.project_id=c.project_id
      WHERE c.project_id=? AND g.task_id IS ? AND c.role IN ('executor','reviewer')
        AND c.state IN ('queued','running') AND e.status IN ('queued','running')
      ORDER BY (e.status='running') DESC,c.created_at,c.id LIMIT 30
    `).all(projectId, taskId ?? null).map(item => {
      const { executionId, ...run } = item as NonNullable<NonNullable<ProjectOwnerPlanningContext['conversation']>['activeTeamRuns']>[number]
      return executionId ? { ...run, executionId } : run
    })
  }
  const frozenCounterSupplement = findOwnerCounterSupplementValidation(frozenDeliveryReview?.review)?.validationId ?? false
  let deliveryReview = observation && deliveryVersion === 1
    ? readOwnerManagementDelivery(projectId, observation, frozenDeliveryReview === undefined ? undefined : {
      qualityRecovery: frozenDeliveryReview.qualityRecovery, qualityDecisionBindingVersion: frozenDeliveryReview.qualityDecisionBindingVersion,
      counterSupplement: frozenCounterSupplement,
    }) : undefined
  if (deliveryReview && message.eventId.startsWith('owner-quality-retry:')) {
    const { applyOwnerQualityBrowserRefresh } = require('./project-owner-quality-retry') as typeof import('./project-owner-quality-retry')
    deliveryReview = applyOwnerQualityBrowserRefresh(deliveryReview, message.eventId,
      frozenDeliveryReview ? frozenDeliveryReview.validationRefresh?.[0]?.validationId ?? false : undefined)
  }
  const result = { ...context, conversation: { ...(enableFollowUp && !fileObservation && !webObservation && !externalObservation && !employee && !deliveryReview ? { followUpVersion: 1 as const } : {}), ...(scheduledFollowUp ? { scheduledFollowUp } : {}), ...(externalObservation ? { externalSourceObservation: externalObservation } : {}), ...(fileObservation ? { fileChangeObservation: fileObservation } : {}), ...(webObservation ? { webChangeObservation: { id: webObservation.id, projectId: webObservation.projectId, runId: webObservation.runId, judgment: webObservation.judgment, facts: webObservation.facts.map(({ title, url, sourceId, snippetDigest, publishedAt, quote, isInference }) => ({ title, url, sourceId, snippetDigest, publishedAt, quote, isInference })), impact: webObservation.impact, suggestion: webObservation.suggestion, question: webObservation.question, uncertainty: webObservation.uncertainty, failureReason: webObservation.failureReason, createdAt: webObservation.createdAt, contentHash: webObservation.contentHash } } : {}), ...(deliveredArtifacts ? { deliveredArtifacts } : {}), ...(employeeInteractions ? { employeeInteractionVersion: 1 as const, employeeInteractions } : {}), ...(deliveryFeedback ? { deliveryFeedback, ...(deliveryFeedbackBindingVersion === 1 ? { deliveryFeedbackBindingVersion: 1 as const } : {}) } : {}), ...(observation ? { executionObservation: observation, ...(messageBindingVersion === 1 ? { observationMessageBindingVersion: 1 as const } : {}), ...(deliveryReview ? { deliveryReview } : {}) } : interactionVersion === 2 ? { interactionVersion: 2 as const, openQuestions: questionSources.getOwnerConversationQuestionSources(context, latest.id) } : {}), conversationId: manager.conversationId, throughMessageId: messageId, historyThroughMessageId: latest.id, messages: messages.reverse(), truncated: messages.length < rows.length, currentPlan: plan ? { revision: plan.revision, state: plan.state, proposal: plan.proposal } : null, tasks: tasks.slice(0, 30).map(({ id, title, status }) => ({ id, title, status })), tasksTruncated: tasks.length > 30, ...(activeTeamRuns === undefined ? {} : { activeTeamRuns }) } }
  if (message.role === 'user' && message.kind === 'conversation' && attachmentMessage?.files?.length) {
    // 最近带附件的用户消息为续谈提供同一份文件快照，读取旧运行时使用原有的对话边界。
    const sourceId = attachmentMessage.id
    const fileSources = attachmentMessage.files.map(({ filename, sha256, bytes, complete, excerpts }) => ({ messageId: sourceId, filename, sha256, bytes, complete, excerpts }))
    Object.assign(result.conversation, { fileSources })
  }
  if (inspectionWorkspaceId && message.role === 'user' && !message.deliveryReference && !('fileSources' in result.conversation)) {
    const workspace = getAgentWorkspace(inspectionWorkspaceId)
    const precedingUserMessage = messages.slice(0, messages.findIndex(item => item.id === messageId)).findLast(item => item.role === 'user')
    const precedingRequest = precedingUserMessage && getOwnerManagementMessage(projectId, precedingUserMessage.id)
    const inspection = inspectOwnerLocalHtml(message.content, workspace?.rootPath ? { id: workspace.id, rootPath: workspace.rootPath } : undefined,
      precedingRequest?.goalRevision === message.goalRevision ? precedingRequest?.content : undefined)
    if (inspection) Object.assign(result.conversation, { localHtmlInspection: inspection })
  }
  const completeFileBatch = fileObservation && fileObservation.retainedChanges === fileObservation.changes.length
  const completeDocumentDelta = externalObservation?.kind === 'document' && !externalObservation.truncated
  if (enableQuietObservation && (completeFileBatch || completeDocumentDelta)) {
    Object.assign(result.conversation, { quietObservationVersion: 1 as const })
  }
  if (JSON.stringify(result).length > 280000) throw new Error('Owner对话与资料合计过长，请精简当前资料后继续')
  return result
}
/**
 * 选择下一轮要准备的来源。用户消息默认优先，但上一轮已经是用户对话时，
 * 先处理员工待决事项，避免连续对话把员工问题永久饿死。
 */
export function chooseOwnerPendingSource(input: { hasUser: boolean; userPrepared: boolean; hasObservation: boolean; previousKind?: string }): 'user' | 'observation' | null {
  if (input.hasObservation && (input.previousKind === 'conversation' || !input.hasUser || input.userPrepared)) return 'observation'
  if (input.hasUser && !input.userPrepared) return 'user'
  return input.hasObservation ? 'observation' : null
}

/** 同一业务任务在两次人工输入之间最多触发八轮自动分析。计数只从已落库的运行得出。 */
export function findOwnerFollowupFuse(projectId: string, messageId: string): string | null {
  const source = getOwnerManagementMessage(projectId, messageId)
  const businessTaskId = source?.executionObservation?.businessTaskId ?? source?.employeeInteraction?.taskId
  if (!source || !businessTaskId) return null
  const database = store.getProjectDb()
  const boundary = database.prepare(`SELECT MAX(rowid) AS rowId FROM project_owner_management_messages
    WHERE project_id=? AND json_extract(payload, '$.role')='user' AND COALESCE(json_extract(payload, '$.deliveryReviewDecision'), '') <> 'deferred' AND COALESCE(json_extract(payload, '$.chainReview.choice'), '') <> 'later'
    AND json_extract(payload, '$.taskId') IS ?
    AND rowid < (SELECT rowid FROM project_owner_management_messages WHERE id=?)
  `).get(projectId, source.taskId ?? null, messageId) as { rowId: number | null }
  const count = database.prepare(`SELECT COUNT(DISTINCT e.id) AS count
    FROM project_owner_management_messages m
    JOIN project_owner_planning_links l ON l.project_id=m.project_id AND json_extract(l.payload, '$.conversationMessageId')=m.id
    JOIN agent_executions e ON e.project_id=l.project_id AND e.entity_type='task' AND e.entity_id=l.planning_task_id
    WHERE m.project_id=? AND m.rowid>? AND json_extract(l.payload, '$.goalRevision')=?
      AND json_extract(m.payload, '$.taskId') IS ?
      AND COALESCE(json_extract(m.payload, '$.executionObservation.businessTaskId'), json_extract(m.payload, '$.employeeInteraction.taskId'))=?
  `).get(projectId, boundary.rowId ?? 0, source.goalRevision ?? null, source.taskId ?? null, businessTaskId) as { count: number }
  return count.count >= 8 ? hash({ projectId, businessTaskId, goalRevision: source.goalRevision, boundary: boundary.rowId }) : null
}

/** 已落库但尚未建立 Owner 请求的观察和到期跟进，重启后仍须补齐交接。 */
function pendingOwnerObservation(projectId: string, taskId: string | undefined, cutoff: number): { id: string } | undefined {
  return store.getProjectDb().prepare(`SELECT m.id FROM project_owner_management_messages m
    WHERE m.project_id=? AND json_extract(m.payload, '$.taskId') IS ?
    AND ((json_extract(m.payload, '$.kind') IN ('execution_observation','employee_interaction','file_change_observation','web_change_observation','external_source_observation')
      AND json_extract(m.payload, '$.createdAt') > ?)
      OR EXISTS (SELECT 1 FROM project_owner_followups f WHERE f.id=json_extract(m.payload, '$.scheduledFollowUpId')
        AND f.project_id=m.project_id AND f.message_id=m.id AND f.state='queued'))
    AND NOT COALESCE(json_extract(m.payload, '$.executionObservation.trigger')='terminal'
      AND json_extract(m.payload, '$.executionObservation.executionStatus')<>'completed'
      AND (json_extract(m.payload, '$.executionObservation.commandState')='needs_reconcile'
        OR json_type(m.payload, '$.executionObservation.actualCostMicros')='null'), 0)
    AND NOT EXISTS (SELECT 1 FROM project_owner_management_messages ignored WHERE ignored.project_id=m.project_id AND ignored.event_id='conversation-stale:' || m.id)
    AND NOT EXISTS (SELECT 1 FROM project_owner_planning_links l WHERE l.project_id=m.project_id AND json_extract(l.payload, '$.conversationMessageId')=m.id)
    ORDER BY m.rowid LIMIT 1`).get(projectId, taskId ?? null, cutoff) as { id: string } | undefined
}

function pendingOwnerUserMessage(projectId: string, taskId: string | undefined, cutoff: number): { id: string } | undefined {
  return store.getProjectDb().prepare("SELECT id FROM project_owner_management_messages WHERE project_id = ? AND json_extract(payload, '$.kind') = 'conversation' AND json_extract(payload, '$.role') = 'user' AND COALESCE(json_extract(payload, '$.deliveryReviewDecision'), '') <> 'deferred' AND COALESCE(json_extract(payload, '$.chainReview.choice'), '') <> 'later' AND json_extract(payload, '$.teamWorkspaceApproval') IS NULL AND event_id NOT LIKE 'budget-reply:%' AND event_id NOT LIKE 'owner-feedback:%' AND event_id NOT LIKE 'owner-notice-preference:%' AND json_extract(payload, '$.sourcePromptId') IS NULL AND json_extract(payload, '$.taskId') IS ? AND json_extract(payload, '$.createdAt') > ? AND NOT EXISTS (SELECT 1 FROM project_owner_management_messages ignored WHERE ignored.project_id=project_owner_management_messages.project_id AND ignored.event_id IN ('conversation-stale:' || project_owner_management_messages.id, 'conversation-resumed:' || project_owner_management_messages.id)) AND json_extract(payload, '$.localTextAction') IS NULL ORDER BY rowid DESC LIMIT 1").get(projectId, taskId ?? null, cutoff) as { id: string } | undefined
}

/** 新消息串行交给同一管理主体；运行期间只落消息，结果回调后再准备后续批次。 */
export function preparePendingOwnerConversation(projectId: string, taskId?: string): boolean {
  if (reportOwnerProjectBudgetCheckpoint(projectId, taskId)) return false
  const database = store.getProjectDb()
  const cutoff = getOwnerInitialPlanningRecoveryCutoff(projectId, taskId) ?? 0
  const user = pendingOwnerUserMessage(projectId, taskId, cutoff)
  const prepared = (id: string) => Boolean(database.prepare("SELECT 1 FROM project_owner_planning_links WHERE project_id=? AND json_extract(payload, '$.conversationMessageId')=? LIMIT 1").get(projectId, id))
  const observation = pendingOwnerObservation(projectId, taskId, cutoff)
  // 公平性：上一轮若处理的是用户对话，下一轮优先员工待决事项，避免连续对话把员工问题永久饿死。
  const previous = database.prepare("SELECT json_extract(payload, '$.conversationMessageId') AS messageId FROM project_owner_planning_links WHERE project_id = ? AND json_extract(payload, '$.targetTaskId') IS ? ORDER BY rowid DESC LIMIT 1").get(projectId, taskId ?? null) as { messageId: string | null } | undefined
  const previousKind = previous?.messageId
    ? (database.prepare("SELECT json_extract(payload, '$.kind') AS kind FROM project_owner_management_messages WHERE project_id = ? AND id = ?").get(projectId, previous.messageId) as { kind: string } | undefined)?.kind
    : undefined
  const source = chooseOwnerPendingSource({ hasUser: Boolean(user), userPrepared: Boolean(user && prepared(user.id)), hasObservation: Boolean(observation), ...(previousKind ? { previousKind } : {}) })
  // 没有明确偏好时保留旧行为：仍回落到用户消息，供既有续接/陈旧提示路径判断。
  const row = source === 'observation' ? observation : user ?? observation
  if (!row) return false
  const message = getOwnerManagementMessage(projectId, row.id)!, goal = getProjectOwnerGoalDraft(projectId, taskId)
  const links = store.getProjectDb().prepare("SELECT planning_task_id, payload FROM project_owner_planning_links WHERE project_id = ? AND json_extract(payload, '$.targetTaskId') IS ? ORDER BY rowid DESC").all(projectId, taskId ?? null) as { planning_task_id: string; payload: string }[]
  if (!goal || goal.revision !== message.goalRevision) {
    const runs = require('./project-owner-planning-run-service') as typeof import('./project-owner-planning-run-service')
    const handled = links.filter(link => (JSON.parse(link.payload) as { conversationMessageId?: string }).conversationMessageId === message.id).some(link => store.listAgentExecutionsByEntity('task', link.planning_task_id).some(execution => {
      const outcome = runs.getOwnerPlanningRunOutcome(execution.id)
      return outcome && ['replied', 'proposed', 'needs_clarification'].includes(outcome.state)
    }))
    if (handled) return false
    appendOwnerManagementMessage({ projectId, eventId: `conversation-stale:${message.id}`, role: 'assistant', kind: 'attention', ...(taskId ? { taskId } : {}), content: message.kind === 'file_change_observation' ? '文件变化观察记录后项目目标已更新，我不会把旧观察套用到新目标。' : message.externalSourceObservationId || message.kind === 'web_change_observation' ? '外部变化观察记录后项目目标已更新，我不会把旧观察套用到新目标。' : '这条消息保存后，项目目标已更新。我保留了原文，但不会把它套用到新目标；请在当前目标下补充你的想法。' })
    return false
  }
  // 已完成的消息无需再次检查授权。授权可能在响应后耗尽或撤销，
  // 此时再次报告“没有发送”会与已经保存的规划结果矛盾。
  const previousLink = links.find(link => (JSON.parse(link.payload) as { conversationMessageId?: string }).conversationMessageId === message.id)
  const previousExecutions = previousLink ? store.listAgentExecutionsByEntity('task', previousLink.planning_task_id) : []
  const runs = require('./project-owner-planning-run-service') as typeof import('./project-owner-planning-run-service')
  if (previousExecutions.some(execution => {
    const outcome = runs.getOwnerPlanningRunOutcome(execution.id)
    return outcome && ['replied', 'proposed', 'needs_clarification'].includes(outcome.state)
  })) return true
  if (message.kind === 'file_change_observation' && (!message.fileChangeObservationId || !(require('./project-file-change-observations') as typeof import('./project-file-change-observations')).getAuthorizedProjectFileChangeObservation(projectId, message.fileChangeObservationId))) {
    appendOwnerManagementMessage({ projectId, eventId: `conversation-stale:${message.id}`, role: 'assistant', kind: 'attention', content: '文件变化分析授权已撤销，未启动该观察的模型分析。' })
    return false
  }
  if (message.kind === 'web_change_observation' && (!message.webChangeObservationId || !(require('./project-web-change-observations') as typeof import('./project-web-change-observations')).getAuthorizedProjectWebChangeObservation(projectId, message.webChangeObservationId))) {
    appendOwnerManagementMessage({ projectId, eventId: `conversation-stale:${message.id}`, role: 'assistant', kind: 'attention', content: '外部变化观察的账本记录已失效，未启动该观察的模型分析。' })
    return false
  }
  if (message.externalSourceObservationId && !(require('./project-owner-external-sources') as typeof import('./project-owner-external-sources')).getAuthorizedOwnerExternalObservation(projectId, message.externalSourceObservationId)) {
    appendOwnerManagementMessage({ projectId, eventId: `conversation-stale:${message.id}`, role: 'assistant', kind: 'attention', content: '项目外部来源已解绑，未启动该观察的分析。' })
    return false
  }
  if (message.scheduledFollowUpId && !(require('./project-owner-followups') as typeof import('./project-owner-followups')).readOwnerFollowUpObservation(projectId, message.scheduledFollowUpId, message.id)) {
    appendOwnerManagementMessage({ projectId, eventId: `conversation-stale:${message.id}`, role: 'assistant', kind: 'attention', content: '原定跟进已取消或授权已变化，已结束本次核对。' })
    return false
  }
  const delegation = getOwnerManagementDelegation(projectId, taskId)
  // 上次请求的"结论不可继续"（例如 Owner 回复未通过协议校验）不该永久冻结项目：
  // 旧请求保持保守预留与未知费用记录，不重试、不补造用量；新消息按新请求处理。
  const attentionDecision = decideAttentionCarryover(delegation)
  const recoverableAttention = attentionDecision === 'proceed'
  if (attentionDecision === 'budget_blocked') {
    appendOwnerManagementMessage({
      projectId, eventId: `conversation-attention-budget:${message.id}`, role: 'assistant', kind: 'attention',
      ...(taskId ? { taskId } : {}),
      content: '上一条请求的结论无法继续且费用未知，已按保守上界占用额度；剩余预算不足以再发一次请求。我没有发送模型请求。请先核对上次请求费用，或提高项目预算与请求次数上限后再继续。',
    })
    return true
  }
  if (recoverableAttention) {
    appendOwnerManagementMessage({
      projectId, eventId: `conversation-attention-carryover:${message.id}`, role: 'assistant', kind: 'management_progress',
      ...(taskId ? { taskId } : {}),
      content: '上一条请求的结论无法继续，我不会重试它；它的费用仍按保守预留占用、记为未知，不会补造用量。你现在这条消息会作为新的请求处理。若预算预留已不足，我会在这里说明而不是继续发送。',
    })
  }
  if ((delegation.state !== 'active' || !delegation.delegation) && !recoverableAttention) {
    if (delegation.state === 'stale' && delegation.delegation) recordStaleOwnerManagementTrace(projectId, delegation.delegation.id, taskId)
    const detail = delegation.state === 'attention'
      ? '上一条请求的运行或费用状态需要核对'
      : delegation.state === 'stale'
        ? `管理授权已失效：${delegation.detail}`
        : delegation.state === 'exhausted'
          ? '管理请求次数或预算预留已用尽'
          : delegation.state === 'expired'
            ? '管理授权已到期'
            : delegation.state === 'revoked'
              ? '管理授权已撤销'
              : '当前没有有效的持续管理授权'
    const recovery = delegation.initialPlanningRecovery ? ' 可在原对话授权并重新规划一次，原费用预留仍会计入预算。' : delegation.state === 'attention'
      ? '重新确认授权范围不会解除这次暂停；请先核对上次请求的运行和费用状态。当前应用不能登记外部账单核对结果并恢复授权。'
      : '请在项目对话中的Owner授权卡核对当前范围并重新确认；确认后我会自动继续处理这条消息。'
    appendOwnerManagementMessage({ projectId, eventId: `conversation-blocked:${message.id}:${delegation.state}:${hash(delegation.detail)}`, role: 'assistant', kind: 'attention', ...(taskId ? { taskId } : {}), content: `${message.kind === 'file_change_observation' ? '文件变化观察已保存' : '你的消息已保存'}，但我暂停了后续处理：${detail}。我没有为这条消息发送模型请求。${recovery}已有预算预留只是保守上界，不是实际账单。` })
    return true
  }
  if (links.some(link => store.listAgentExecutionsByEntity('task', link.planning_task_id).some(execution => ['queued', 'running'].includes(execution.status)))) {
    const content = message.scheduledFollowUpId
      ? '跟进已排队等待核对。Owner 正在处理另一条请求。'
      : '已收到这条补充。我正在完成当前回复，随后会继续处理你的新消息；你无需重复发送。'
    appendOwnerManagementMessage({ projectId, eventId: `conversation-waiting:${message.id}`, role: 'assistant', kind: 'management_progress', ...(taskId ? { taskId } : {}), content })
    return true
  }
  // 已发送的请求不因回调或重启再次生成；未启动的链接仅在来源过期时重建。
  if (previousExecutions.length) return true
  const binding = getOwnerRuntimeBinding(projectId)
  if (!binding) {
    appendOwnerManagementMessage({ projectId, eventId: `conversation-config:${message.id}`, role: 'assistant', kind: 'configuration_required', ...(taskId ? { taskId } : {}), content: '你的消息已保存。确认本项目使用的模型和工作位置后，我会继续；暂未调用模型。' })
    return true
  }
  if (message.executionObservation) {
    try {
      const current = readOwnerExecutionObservation(projectId, message.executionObservation.executionId, message.executionObservation.trigger)
      if (current.taskId !== taskId || JSON.stringify(current.observation) !== JSON.stringify(message.executionObservation)) throw new Error('观察已变化')
    } catch {
      appendOwnerManagementMessage({ projectId, eventId: `conversation-stale:${message.id}`, role: 'assistant', kind: 'attention', ...(taskId ? { taskId } : {}), content: '执行情况已有更新。我保留了之前的观察，不会按过时结果发起分析；将核对最新记录后继续。' })
      return false
    }
  }
  const context = getProjectOwnerPlanningContext(projectId, taskId), plan = getProjectOwnerPlanDraft(projectId, taskId)
  if (previousLink) {
    const source = JSON.parse(previousLink.payload) as { bindingRevision?: number; goalRevision?: number; planRevision?: number; contextFingerprint?: string }
    if (source.bindingRevision === binding.revision && source.goalRevision === goal.revision
      && source.planRevision === (plan?.revision ?? 0) && source.contextFingerprint === context.fingerprint) return true
  }
  const link = prepareOwnerPlanning(projectId, { requestId: `conversation:${message.id}${previousLink ? `:recovered:${binding.revision}:${goal.revision}:${plan?.revision ?? 0}` : ''}`, ...(taskId ? { taskId } : {}), conversationMessageId: message.id, expectedBindingRevision: binding.revision, expectedGoalRevision: goal.revision, expectedPlanRevision: plan?.revision ?? 0, expectedContextFingerprint: context.fingerprint })
  // 普通用户消息不再落“已保存/处理中”占位回复：处理状态由运行 trace 与界面指示呈现，对话里只保留真实结果。
  if (message.kind !== 'conversation') {
    appendOwnerManagementMessage({ projectId, eventId: `conversation-ready:${message.id}:${link.planningTaskId}`, role: 'assistant', kind: message.executionObservation || message.kind === 'file_change_observation' ? 'management_progress' : 'planning_confirmation', ...(taskId ? { taskId } : {}), planningTaskId: link.planningTaskId, content: message.kind === 'file_change_observation' ? '文件变化观察已记录。我会在已确认的管理范围内分析可能影响；许可不可用时保留观察并停等。' : message.externalSourceObservationId || message.kind === 'web_change_observation' ? '外部变化观察已记录。我会在已确认的管理范围内分析可能影响；许可不可用时保留观察并停等。' : '员工的最新情况已记录。我会在已确认的管理范围内分析进展与问题；许可不可用时保留结果并停等。' })
  }
  return true
}

/** 重启或旧版本遗留的消息链接尚未创建执行时，允许在恢复授权后重新准备。 */
export function hasUnstartedOwnerConversation(projectId: string, taskId?: string): boolean {
  const cutoff = getOwnerInitialPlanningRecoveryCutoff(projectId, taskId) ?? 0
  if (pendingOwnerObservation(projectId, taskId, cutoff)) return true
  const row = pendingOwnerUserMessage(projectId, taskId, cutoff)
  if (!row) return false
  const link = store.getProjectDb().prepare("SELECT planning_task_id, payload FROM project_owner_planning_links WHERE project_id = ? AND json_extract(payload, '$.conversationMessageId') = ? ORDER BY rowid DESC LIMIT 1").get(projectId, row.id) as { planning_task_id: string; payload: string } | undefined
  if (!link) return true
  return store.listAgentExecutionsByEntity('task', link.planning_task_id).length === 0
}
