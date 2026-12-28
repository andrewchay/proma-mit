import { OwnerAuditConflictError, readOwnerAudit, saveOwnerAudit } from './project-owner-audit'
import { decideOwnerConversationChange } from './project-owner-management-changes'
import { sendOwnerManagementMessage, sendOwnerManagementMessageWithFiles } from './project-owner-management-conversation'
import { ownerMessageFileReferences, withOwnerImportedFiles } from './project-owner-message-files'
import { randomUUID } from 'node:crypto'
function managementDelegation(): typeof import('./project-owner-management-delegation') { return require('./project-owner-management-delegation') as typeof import('./project-owner-management-delegation') }
import { getOwnerManager, setOwnerManagerStatus } from './project-owner-management-store'
import { requestOwnerManagementWake } from './project-owner-management-events'
import { getOwnerManagementConversation, getOwnerManagementDeliveryDetails, answerOwnerManagementQuestion, answerOwnerManagementQuestionWithFiles } from './project-owner-management-questions'
import { assertLocalActorEnabled } from './project-owner-plan-service'
import { PROJECT_IPC_CHANNELS, type ProjectOwnerGoalResult } from '@gravitas/shared'
import { getProjectOwnerGoalDraft, ProjectOwnerGoalConflictError, saveProjectOwnerGoalDraft } from './project-owner-goal-service'
import { installOwnerDesignSystem, previewOwnerDesignSystemInstall } from './opendesign-install-service'

interface GoalIpcRegistrar {
  handle: (channel: string, handler: (event: unknown, request: unknown) => unknown) => void
}

function requestFields(input: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)
    || (Object.getPrototypeOf(input) !== Object.prototype && Object.getPrototypeOf(input) !== null)) {
    throw new Error('目标草案请求必须是 JSON 对象')
  }
  if (Object.keys(input).some((key) => !allowed.includes(key))) throw new Error('目标草案请求含有未知字段')
  const value = input as Record<string, unknown>
  if (typeof value.projectId !== 'string' || !value.projectId.trim()
    || (value.taskId !== undefined && (typeof value.taskId !== 'string' || !value.taskId.trim()))) {
    throw new Error('目标草案项目或任务身份无效')
  }
  return value
}

function result<T>(operation: () => T): ProjectOwnerGoalResult<T> {
  try { return { ok: true, value: operation() } }
  catch (cause) {
    return { ok: false, error: {
      code: cause instanceof ProjectOwnerGoalConflictError || cause instanceof OwnerAuditConflictError ? 'conflict' : 'failed',
      message: cause instanceof Error ? cause.message : '目标草案操作失败',
    } }
  }
}

function readAgentHandoffRequest(request: unknown, returning: boolean): { sessionId: string; evidence: string } {
  if (!request || typeof request !== 'object' || Array.isArray(request)) throw new Error('Owner 交接请求无效')
  const { sessionId, evidence, ...other } = request as Record<string, unknown>
  if (Object.keys(other).length || typeof sessionId !== 'string' || !/^[a-f0-9-]{36}$/i.test(sessionId)
    || (returning ? typeof evidence !== 'string' || evidence.length > 4000 : evidence !== undefined)) throw new Error('Owner 交接会话或证据无效')
  return { sessionId, evidence: typeof evidence === 'string' ? evidence : '' }
}

/** 仅供应用 IPC；无运行工具注册，不调用模型、任务/派发或授权服务。 */
export function registerProjectOwnerGoalIpcHandlers(ipc: GoalIpcRegistrar): void {
  ipc.handle(PROJECT_IPC_CHANNELS.PREVIEW_OWNER_MANAGEMENT_DELEGATION, (_, request) => result(() => managementDelegation().previewOwnerManagementDelegation(request)))
  ipc.handle(PROJECT_IPC_CHANNELS.CONFIRM_OWNER_MANAGEMENT_DELEGATION, (_, request) => result(() => managementDelegation().confirmOwnerManagementDelegation(request)))
  ipc.handle(PROJECT_IPC_CHANNELS.GET_OWNER_MANAGEMENT_DELEGATION, (_, request) => result(() => {
    const value = requestFields(request, ['projectId', 'taskId'])
    const delegation = managementDelegation().getOwnerManagementDelegation(value.projectId as string, value.taskId as string | undefined)
    // 用户打开Owner对话时立即对账；例如资料指纹刚变更，不能等到后台轮询才说明已暂停。
    if (delegation.state === 'stale') requestOwnerManagementWake(value.projectId as string)
    return delegation
  }))
  ipc.handle(PROJECT_IPC_CHANNELS.REVOKE_OWNER_MANAGEMENT_DELEGATION, (_, request) => result(() => {
    const value = requestFields(request, ['projectId', 'delegationId'])
    if (typeof value.delegationId !== 'string' || !value.delegationId.trim()) throw new Error('管理委托身份无效')
    return managementDelegation().revokeOwnerManagementDelegation(value.projectId as string, value.delegationId)
  }))
  ipc.handle(PROJECT_IPC_CHANNELS.GET_OWNER_MANAGER_PROFILE, (_, request) => result(() => {
    const value = requestFields(request, ['projectId'])
    return managementDelegation().getOwnerManagerProfile(value.projectId as string)
  }))
  ipc.handle(PROJECT_IPC_CHANNELS.SAVE_OWNER_MANAGER_PROFILE, (_, request) => result(() => {
    const value = requestFields(request, ['projectId', 'expectedRevision', 'input'])
    const input = value.input
    if (!input || typeof input !== 'object') throw new Error('Owner profile 内容无效')
    const { maxCostMicros, maxRequests, expiresInHours } = input as Record<string, unknown>
    if (typeof maxCostMicros !== 'number' || typeof maxRequests !== 'number' || typeof expiresInHours !== 'number') {
      throw new Error('Owner profile 额度或期限无效')
    }
    return managementDelegation().saveOwnerManagerProfile(
      value.projectId as string,
      value.expectedRevision as number,
      { maxCostMicros, maxRequests, expiresInHours },
    )
  }))
  ipc.handle(PROJECT_IPC_CHANNELS.DELETE_OWNER_MANAGER_PROFILE, (_, request) => result(() => {
    const value = requestFields(request, ['projectId', 'expectedRevision'])
    managementDelegation().deleteOwnerManagerProfile(value.projectId as string, value.expectedRevision as number)
    return null
  }))
  ipc.handle(PROJECT_IPC_CHANNELS.GET_OWNER_WORKBENCH, (_, request) => result(() => {
    const { projectId, visit } = requestFields(request, ['projectId', 'visit'])
    if (visit !== undefined && visit !== true) throw new Error('Owner 工作台访问参数无效')
    const workbench = require('./project-owner-workbench') as typeof import('./project-owner-workbench')
    return visit ? workbench.visitOwnerWorkbench(projectId as string) : workbench.readOwnerWorkbenchSnapshot(projectId as string)
  }))
  ipc.handle(PROJECT_IPC_CHANNELS.GET_OWNER_AUDIT, (_, request) => result(() => {
    const { projectId, kind } = requestFields(request, ['projectId', 'kind'])
    return readOwnerAudit(projectId as string, kind)
  }))
  ipc.handle(PROJECT_IPC_CHANNELS.SAVE_OWNER_AUDIT, (_, request) => result(() => {
    assertLocalActorEnabled()
    const { projectId, kind, expectedRevision, data, legacy } = requestFields(request, ['projectId', 'kind', 'expectedRevision', 'data', 'legacy'])
    return saveOwnerAudit(projectId as string, kind, expectedRevision, data, legacy)
  }))
  ipc.handle(PROJECT_IPC_CHANNELS.GET_OWNER_MANAGEMENT, (_, request) => result(() => {
    const { projectId, detail, deliveryReference, messageId, taskId } = requestFields(request, ['projectId', 'detail', 'deliveryReference', 'messageId', 'taskId'])
    if (taskId !== undefined && ((detail !== 'summary' && detail !== 'history' && detail !== 'rework') || typeof taskId !== 'string' || !taskId.trim() || taskId.length > 128)) throw new Error('Owner任务范围无效')
    if (messageId !== undefined && (detail !== 'notification' || typeof messageId !== 'string' || !/^[a-f0-9]{64}$/.test(messageId))) throw new Error('Owner通知消息身份无效')
    if (detail === 'delivery' && deliveryReference && typeof deliveryReference === 'object' && !Array.isArray(deliveryReference)) {
      const { messageId, stepKey, artifactHash, ...unknown } = deliveryReference as Record<string, unknown>
      if (Object.keys(unknown).length || typeof messageId !== 'string' || !messageId.trim()
        || (stepKey !== undefined && (typeof stepKey !== 'string' || !stepKey.trim()))
        || typeof artifactHash !== 'string' || !/^[a-f0-9]{64}$/.test(artifactHash)) throw new Error('Owner交付版本身份无效')
      return getOwnerManagementDeliveryDetails(projectId as string, { messageId, stepKey, artifactHash })
    }
    if (deliveryReference !== undefined || (detail !== undefined && detail !== 'summary' && detail !== 'history' && detail !== 'rework' && detail !== 'notification')) throw new Error('Owner读取范围无效')
    return getOwnerManagementConversation(projectId as string, detail, messageId as string | undefined, taskId as string | undefined)
  }))
  const replays = () => require('./project-owner-rework-replay') as typeof import('./project-owner-rework-replay')
  ipc.handle(PROJECT_IPC_CHANNELS.LIST_OWNER_REWORK_REPLAYS, (_, request) => result(() => {
    const value = requestFields(request, ['projectId'])
    return replays().listOwnerReworkReplays(value.projectId as string)
  }))
  ipc.handle(PROJECT_IPC_CHANNELS.RUN_OWNER_REWORK_REPLAY, async (_, request) => {
    try {
      assertLocalActorEnabled()
      const value = requestFields(request, ['projectId'])
      return { ok: true, value: await replays().runOwnerReworkReplay(value.projectId as string) }
    } catch (cause) { return result(() => { throw cause }) }
  })
  ipc.handle(PROJECT_IPC_CHANNELS.DECIDE_OWNER_REWORK_REPLAY, (_, request) => result(() => {
    assertLocalActorEnabled()
    const value = requestFields(request, ['projectId', 'id', 'decision'])
    if (typeof value.id !== 'string' || (value.decision !== 'adopted' && value.decision !== 'rolled_back')) throw new Error('复跑决定无效')
    replays().decideOwnerReworkReplay(value.projectId as string, value.id, value.decision)
    return null
  }))
  const publication = () => require('./project-owner-publication') as typeof import('./project-owner-publication')
  const parsePublication = (request: unknown, prepare: boolean) => {
    const value = requestFields(request, prepare ? ['projectId', 'reference', 'destinationId'] : ['projectId', 'reference'])
    const reference = value.reference as Partial<import('@gravitas/shared').OwnerManagementDeliveryReference> | undefined
    if (!reference || typeof reference.messageId !== 'string' || !/^[a-f0-9]{64}$/.test(reference.messageId)
      || typeof reference.artifactHash !== 'string' || !/^[a-f0-9]{64}$/.test(reference.artifactHash)
      || typeof reference.stepKey !== 'string' || !reference.stepKey.trim() || reference.stepKey.length > 100
      || Object.keys(reference).some(key => !['messageId', 'artifactHash', 'stepKey'].includes(key))) throw new Error('发布成果身份无效')
    return { projectId: value.projectId as string, reference: reference as import('@gravitas/shared').OwnerManagementDeliveryReference,
      destinationId: value.destinationId }
  }
  ipc.handle(PROJECT_IPC_CHANNELS.LIST_OWNER_PUBLICATIONS, (_, request) => result(() => {
    const input = parsePublication(request, false)
    return publication().listOwnerPublications(input.projectId, input.reference)
  }))
  ipc.handle(PROJECT_IPC_CHANNELS.PREPARE_OWNER_PUBLICATION, (_, request) => result(() => {
    assertLocalActorEnabled()
    const input = parsePublication(request, true)
    if (typeof input.destinationId !== 'string') throw new Error('请选择发布会话')
    return publication().prepareOwnerPublication(input.projectId, input.reference, input.destinationId)
  }))
  ipc.handle(PROJECT_IPC_CHANNELS.APPROVE_OWNER_PUBLICATION, async (_, request) => {
    try {
      assertLocalActorEnabled()
      const value = requestFields(request, ['projectId', 'id', 'approvalHash'])
      if (typeof value.id !== 'string' || !/^[a-f0-9]{64}$/.test(value.id)
        || typeof value.approvalHash !== 'string' || !/^[a-f0-9]{64}$/.test(value.approvalHash)) throw new Error('发布确认身份无效')
      return { ok: true, value: await publication().approveOwnerPublication(value.projectId as string, value.id, value.approvalHash) }
    } catch (cause) { return result(() => { throw cause }) }
  })
  ipc.handle(PROJECT_IPC_CHANNELS.PREVIEW_OWNER_DESIGN_SYSTEM_INSTALL, (_, request) => result(() => {
    const value = requestFields(request, ['projectId', 'brandId'])
    if (typeof value.brandId !== 'string') throw new Error('设计系统身份无效')
    return previewOwnerDesignSystemInstall(value.projectId as string, value.brandId)
  }))
  ipc.handle(PROJECT_IPC_CHANNELS.INSTALL_OWNER_DESIGN_SYSTEM, (_, request) => result(() => {
    const value = requestFields(request, ['projectId', 'brandId', 'expectedOwnerBindingRevision', 'expectedWorkspaceId', 'expectedReferenceRevision', 'confirmed'])
    if (typeof value.brandId !== 'string' || typeof value.expectedWorkspaceId !== 'string' || typeof value.expectedReferenceRevision !== 'string'
      || typeof value.expectedOwnerBindingRevision !== 'number' || value.confirmed !== true) throw new Error('OpenDesign 安装确认无效')
    assertLocalActorEnabled()
    return installOwnerDesignSystem({
      projectId: value.projectId as string,
      brandId: value.brandId,
      expectedOwnerBindingRevision: value.expectedOwnerBindingRevision,
      expectedWorkspaceId: value.expectedWorkspaceId,
      expectedReferenceRevision: value.expectedReferenceRevision,
      confirmed: true,
    })
  }))
  ipc.handle(PROJECT_IPC_CHANNELS.CONFIRM_OWNER_TEAM_WORKSPACE_ACCESS, (_, request) => result(() => {
    const access = require('./project-owner-team-workspace-access') as typeof import('./project-owner-team-workspace-access')
    return access.confirmOwnerTeamWorkspaceAccess(request)
  }))
  ipc.handle(PROJECT_IPC_CHANNELS.DECIDE_OWNER_CONVERSATION_CHANGE, (_, request) => result(() => decideOwnerConversationChange(request)))
  ipc.handle(PROJECT_IPC_CHANNELS.RETAKE_OWNER_ASSIGNMENT, (_, request) => result(() => {
    const retake = require('./project-owner-manual-retake') as typeof import('./project-owner-manual-retake')
    return retake.retakeOwnerManagementAssignment(request)
  }))
  ipc.handle(PROJECT_IPC_CHANNELS.SEND_OWNER_MANAGEMENT_MESSAGE, (_, request) => {
    const value = request as { fileInputs?: unknown; content?: unknown } | null
    try {
      if (value?.fileInputs !== undefined || typeof value?.content === 'string' && ownerMessageFileReferences(value.content).length) {
        return sendOwnerManagementMessageWithFiles(request).then(value => ({ ok: true, value }), cause => result(() => { throw cause }))
      }
      return result(() => sendOwnerManagementMessage(request))
    } catch (cause) { return result(() => { throw cause }) }
  })
  ipc.handle(PROJECT_IPC_CHANNELS.ANSWER_OWNER_MANAGEMENT_QUESTION, (_, request) => {
    const input = request as { fileInputs?: unknown; fileQuestionKey?: unknown } | null
    return input?.fileInputs !== undefined || input?.fileQuestionKey !== undefined
      ? answerOwnerManagementQuestionWithFiles(request).then(value => ({ ok: true, value }), cause => result(() => { throw cause }))
      : result(() => answerOwnerManagementQuestion(request))
  })
  ipc.handle(PROJECT_IPC_CHANNELS.CANCEL_OWNER_SCHEDULED_FOLLOW_UP, (_, request) => result(() => {
    assertLocalActorEnabled()
    const value = requestFields(request, ['projectId', 'id', 'expectedRevision'])
    if (typeof value.id !== 'string' || !/^[a-f0-9]{64}$/.test(value.id)
      || (value.expectedRevision !== undefined && !Number.isSafeInteger(value.expectedRevision))) throw new Error('计划跟进身份无效')
    const { cancelOwnerScheduledFollowUp } = require('./project-owner-followups') as typeof import('./project-owner-followups')
    cancelOwnerScheduledFollowUp(value.projectId as string, value.id, value.expectedRevision as number | undefined)
    return null
  }))
  ipc.handle(PROJECT_IPC_CHANNELS.SAVE_OWNER_FOLLOW_UP, (_, request) => result(() => {
    assertLocalActorEnabled()
    const value = requestFields(request, ['projectId', 'taskId', 'id', 'expectedRevision', 'requestId', 'dueAt', 'check', 'filePath', 'rememberTime', 'avoidOverlap'])
    if (typeof value.requestId !== 'string' || typeof value.dueAt !== 'number' || typeof value.check !== 'string'
      || (value.taskId !== undefined && (typeof value.taskId !== 'string' || !value.taskId.trim() || value.taskId.length > 128))
      || (value.id !== undefined && (typeof value.id !== 'string' || !/^[a-f0-9]{64}$/.test(value.id) || !Number.isSafeInteger(value.expectedRevision)))
      || (value.filePath !== undefined && typeof value.filePath !== 'string')
      || (value.avoidOverlap !== undefined && typeof value.avoidOverlap !== 'boolean')
      || (value.rememberTime !== undefined && typeof value.rememberTime !== 'boolean')) throw new Error('持续跟进请求无效')
    const { saveOwnerFollowUp } = require('./project-owner-followups') as typeof import('./project-owner-followups')
    return saveOwnerFollowUp(value as unknown as import('@gravitas/shared').SaveOwnerFollowUpRequest)
  }))
  ipc.handle(PROJECT_IPC_CHANNELS.OPEN_OWNER_AGENT_HANDOFF, (_, request) => result(() => {
    const value = requestFields(request, ['projectId', 'taskId', 'deliveryReference', 'questionId'])
    if (value.questionId !== undefined && (typeof value.questionId !== 'string' || !/^[a-f0-9]{64}$/.test(value.questionId))) throw new Error('交接问题身份无效')
    if (value.deliveryReference !== undefined) {
      if (!value.deliveryReference || typeof value.deliveryReference !== 'object' || Array.isArray(value.deliveryReference)) throw new Error('交接交付版本无效')
      const { messageId, artifactHash, stepKey, ...other } = value.deliveryReference as Record<string, unknown>
      if (Object.keys(other).length || typeof messageId !== 'string' || !/^[a-f0-9]{64}$/.test(messageId)
        || typeof artifactHash !== 'string' || !/^[a-f0-9]{64}$/.test(artifactHash) || typeof stepKey !== 'string' || !stepKey.trim()) throw new Error('交接交付版本无效')
    }
    const { openOwnerAgentHandoff } = require('./project-owner-agent-handoff') as typeof import('./project-owner-agent-handoff')
    return openOwnerAgentHandoff(value as unknown as import('@gravitas/shared').OpenOwnerAgentHandoffRequest)
  }))
  ipc.handle(PROJECT_IPC_CHANNELS.GET_OWNER_AGENT_HANDOFF, (_, request) => result(() => {
    const { sessionId } = readAgentHandoffRequest(request, false)
    const { getOwnerAgentHandoff } = require('./project-owner-agent-handoff') as typeof import('./project-owner-agent-handoff')
    return getOwnerAgentHandoff(sessionId)
  }))
  ipc.handle(PROJECT_IPC_CHANNELS.RETURN_OWNER_AGENT_HANDOFF, async (_, request) => {
    try {
      const { sessionId, evidence } = readAgentHandoffRequest(request, true)
      const { returnOwnerAgentHandoff } = await import('./project-owner-agent-handoff')
      return { ok: true, value: await returnOwnerAgentHandoff(sessionId, evidence) }
    } catch (error) {
      return { ok: false, error: { code: 'failed', message: error instanceof Error ? error.message : 'Agent 结果交回失败' } }
    }
  })
  ipc.handle(PROJECT_IPC_CHANNELS.SET_OWNER_MANAGEMENT_STATUS, (_, request) => result(() => {
    const value = requestFields(request, ['projectId', 'expectedRevision', 'status'])
    assertLocalActorEnabled()
    if (typeof value.expectedRevision !== 'number' || (value.status !== 'active' && value.status !== 'paused')) throw new Error('Owner管理状态请求无效')
    return setOwnerManagerStatus(value.projectId as string, value.expectedRevision, value.status)
  }))

  ipc.handle(PROJECT_IPC_CHANNELS.GET_OWNER_GOAL_DRAFT, (_, request) => result(() => {
    const value = requestFields(request, ['projectId', 'taskId'])
    return getProjectOwnerGoalDraft(value.projectId as string, value.taskId as string | undefined)
  }))
  ipc.handle(PROJECT_IPC_CHANNELS.SAVE_OWNER_GOAL_DRAFT, (_, request) => {
    try {
      const { projectId, taskId, expectedRevision, input, fileInputs, reprepare } = requestFields(request, ['projectId', 'taskId', 'expectedRevision', 'input', 'fileInputs', 'reprepare'])
      if (typeof expectedRevision !== 'number') throw new Error('目标草案修订版本无效')
      if (reprepare !== undefined && (reprepare !== true || fileInputs !== undefined)) throw new Error('重新准备请求无效')
      if (reprepare) assertLocalActorEnabled()
      if (fileInputs === undefined) return result(() => saveProjectOwnerGoalDraft(projectId as string, expectedRevision, input, taskId as string | undefined, { reprepare: reprepare === true }))
      assertLocalActorEnabled()
      const conversationId = getOwnerManager(projectId as string)?.conversationId ?? randomUUID()
      return withOwnerImportedFiles(conversationId, { raw: fileInputs }, files => ({
        result: saveProjectOwnerGoalDraft(projectId as string, expectedRevision, input, taskId as string | undefined, { files }), retained: true,
      })).then(value => ({ ok: true, value }), cause => result(() => { throw cause }))
    } catch (cause) { return result(() => { throw cause }) }
  })
}
