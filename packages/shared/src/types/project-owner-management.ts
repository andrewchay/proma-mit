import type { OwnerQualityDecision, ProjectOwnerGoalDraft, ProjectOwnerGoalResult } from './project-owner'
import type { FileAttachment } from './chat'

export const OWNER_MESSAGE_FILE_LIMIT = 4
export const OWNER_MESSAGE_FILE_BYTES = 8 * 1024 * 1024

/** 明确选取或拖入的文件内容。消息里的路径引用由主进程单独核对。 */
export interface OwnerMessageFileInput { filename: string; data: string }

export interface OwnerMessageFileEvidence {
  filename: string
  sha256: string
  bytes: number
  complete: boolean
  excerpts: Array<{ line: number; text: string }>
}

export interface OwnerMessageFile extends OwnerMessageFileEvidence { attachment: FileAttachment }

/** 项目管理身份与业务执行/付费许可分开；创建身份不赋予任何执行权限。 */
export interface ProjectOwnerManager {
  schemaVersion: 1
  projectId: string
  ownerId: string
  conversationId: string
  revision: number
  status: 'active' | 'paused'
  createdAt: number
  updatedAt: number
}

export interface OwnerManagementEvent {
  id: string
  projectId: string
  kind: 'goal_saved' | 'binding_changed' | 'plan_confirmed' | 'delegation_confirmed' | 'assignment_recheck' | 'planning_result' | 'assignment_result' | 'message_received' | 'answer_saved' | 'execution_observed' | 'team_changed'
  taskId?: string
  sourceId?: string
  sourceRevision: number
  createdAt: number
  consumedAt: number | null
}

export interface OwnerManagementMessage {
  id: string
  projectId: string
  conversationId: string
  eventId: string
  role: 'user' | 'assistant'
  files?: OwnerMessageFile[]
  fileRequestHash?: string
  kind: 'goal' | 'configuration_required' | 'planning_confirmation' | 'attention' | 'clarification' | 'answer' | 'plan_proposal' | 'management_progress' | 'execution_arranged' | 'conversation' | 'reply' | 'change_proposal' | 'change_decision' | 'execution_observation' | 'file_change_observation' | 'web_change_observation' | 'external_source_observation' | 'scheduled_followup' | 'employee_interaction' | 'delivery'
  employeeInteraction?: import('./project-owner-employee-interaction').OwnerEmployeeInteraction
  /** 失败请求的结构化证据；只来自本地回执，不含账单确认。 */
  runEvidence?: OwnerRunEvidence
  fileChangeObservationId?: string
  /** 外部变化观察记录 id；只有 assistant 的 web_change_observation 才能携带。 */
  webChangeObservationId?: string
  externalSourceObservationId?: string
  scheduledFollowUpId?: string
  executionObservation?: OwnerExecutionObservation
  delivery?: OwnerManagementDelivery
  deliveryReference?: OwnerManagementDeliveryReference
  deliveryReviewDecision?: 'accepted' | 'changes_requested' | 'deferred'
  localTextAction?: true
  chainReview?: { requestHash: string; draftId: string; version: number; choice: 'accept' | 'reject' | 'later' }
  content: string
  taskId?: string
  goalRevision?: number
  planningTaskId?: string
  sourcePromptId?: string
  interventionTargetId?: string
  questionId?: string
  changeId?: string
  changeDecision?: OwnerConversationChangeDecision
  teamWorkspaceProposal?: OwnerTeamWorkspaceProposal
  teamWorkspaceApproval?: { sourceMessageId: string; workspaceId: string; scopeFingerprint: string }
  createdAt: number
}

export interface OwnerRunEvidence {
  inputTokens: number | null
  outputTokens: number | null
  costSource: 'runtime_reported' | 'unknown'
  costUsd: number | null
  stopped: boolean
  autoRetried: false
}

/** Owner提出的项目资料范围建议；只有用户确认后才会绑定工作区。 */
export interface OwnerTeamWorkspaceProposal {
  workspaceId: string
  workspaceName: string
  eligibleEmployeeCount: number
  scopeFingerprint: string
}
export interface ConfirmOwnerTeamWorkspaceAccessRequest {
  projectId: string
  taskId?: string
  messageId: string
  workspaceId: string
  scopeFingerprint: string
}

/** 用户修改意见明确指向的既有Owner验收成果。 */
export interface OwnerManagementDeliveryReference { messageId: string; artifactHash: string; stepKey?: string }

/** 经Owner验收后交回项目对话的成果快照；正文仍是员工原始交付，不代表外部事实已证实。 */
export interface OwnerManagementDelivery {
  schemaVersion: 1
  planVersion: number
  items: OwnerManagementDeliveryItem[]
  localTextRevisionOf?: string
  retainedReviewBindings?: Array<{ stepKey: string; reviewBinding: NonNullable<OwnerManagementDeliveryItem['reviewBinding']> }>
}
export interface OwnerManagementDeliveryItem {
  stepKey: string
  title: string
  acceptanceCriteria: string[]
  artifactHash: string
  content: string
  ownerDecision: string
  reviewerSummary: string
  /** 发布时冻结的实际执行与评审命令。历史交付可没有此字段。 */
  reviewBinding?: { executorCommandId: string; reviewerCommandId: string }
  /** 用户明确指定的单行插入；原评审归属原版本，新版本仅做本地差异核对。 */
  localTextRevision?: { requestMessageId: string; previousMessageId: string; baseMessageId: string; baseArtifactHash: string }
}

/** 从交付和独立评审账本重新核对的历史验证记录，不修改交付快照。 */
export interface OwnerDeliveryValidationRecord {
  messageId: string
  stepKey: string
  artifactHash: string
  checkedAt: number
  /** 与冻结成果关联的来源换版，仅投影版本指纹。 */
  sourceChanges?: Array<{ sourceId: string; original: string[]; current?: string }>
  /** 已识别研发交付，但无法重建完整验证来源。 */
  unavailable?: boolean
  browserRefresh?: { anchorId: string; failedValidationId?: string }
  browserRefreshBlocked?: string
  validations: Array<{ command: string; status: string; issue?: string; finishedAt?: number; expired: boolean; outputSha256: string; freshness: 'fresh' | 'stale' | 'legacy' | 'unknown'; method?: 'command' | 'browser_assertions'; checks?: import('./development-review').DevelopmentValidationCheck[] }>
}

/** 已记录的验证证据无法支持当前版本时，不得把它展示为可直接通过。 */
export function ownerDeliveryValidationBlocker(record?: OwnerDeliveryValidationRecord): string | null {
  if (record?.sourceChanges?.length) return '依赖来源已换版或无法核对，请复核受影响的成果。'
  if (record?.unavailable) return '当前成果的验证证据无法核对，需先检查交付来源。'
  if (!record?.validations.length) return null
  if (record.validations.some(validation => validation.status !== 'passed')) return '已记录的验证未通过，需先核对结果。'
  if (record.validations.some(validation => validation.expired)) return '当前成果的验证证据已过期，需先重新核对。'
  const issue = record.validations.find(validation => validation.issue)?.issue
  if (issue) return issue
  if (record.validations.some(validation => validation.freshness !== 'fresh')) return '验证证据与当前成果的来源无法确认，需先核对。'
  return null
}

export type OwnerManagementTracePhase = 'planning_run' | 'assignment_preparation' | 'assignment_run' | 'execution_start' | 'executor' | 'reviewer' | 'owner_quality' | 'owner_response'
export type OwnerManagementTraceState = 'started' | 'queued' | 'completed' | 'failed' | 'blocked' | 'waiting' | 'stalled' | 'expired'
export type OwnerManagementTraceDetailCode = 'team_check' | 'provider_pending' | 'result_ready' | 'start_verified' | 'no_update' | 'grant_expired' | 'decision_required' | 'authorization_changed' | 'claim_without_fact' | 'late_result_ignored'

/** 本地诊断白名单；eventId 对外呈现为单向摘要，禁止附带Prompt、模型回复、思维链、凭证或任意正文。 */
export interface OwnerManagementTraceEntry {
  eventId: string
  projectId: string
  taskId?: string
  phase: OwnerManagementTracePhase
  state: OwnerManagementTraceState
  createdAt: number
  detailCode?: OwnerManagementTraceDetailCode
}

export interface OwnerEndpointReceiptSummary {
  httpStatus: number | null
  outcome: 'passed' | 'contract_mismatch' | 'request_failed' | 'file_origin_denied'
  failedFields: string[]
}

export interface OwnerReviewHistory {
  id: string
  taskId?: string
  businessTaskId?: string
  title: string
  reworkOrdinal: number
  qualityState?: 'accepted' | 'rework_authorized' | 'escalated' | 'blocked'
  counterSupplementReviewerId?: string
  markdownRetryReviewerId?: string
  interruptedMarkdownReview?: true
  steps: Array<{ label: string; detail: string; at?: number }>
  audit?: {
    grantId: string
    grantIssuedAt: number
    grantExpiresAt: number
    workspaceId: string
    sourceHash: string
    artifactHash?: string
    workers: Array<{ role: 'executor' | 'reviewer'; employeeId: string; commandId: string; executionId?: string; state: string; startedAt?: number }>
    controls: Array<{ paused: boolean; at: number }>
    approvals: Array<{ toolName: string; fingerprint: string; status: string; requestedAt: number; decidedAt: number | null; consumedAt: number | null; reason: string | null }>
    validations: Array<{ id: string; kind: 'browser' | 'endpoint' | 'other'; state: string; at?: number; digest?: string; approvedAt?: number; interruptedBeforeStart?: number[]; endpoint?: OwnerEndpointReceiptSummary }>
  }
}

export interface OwnerReworkEvidence {
  roundId: string
  reviewerCommandId: string
  reworkOrdinal: number
  at: number
  outcome: 'rework' | 'blocked' | 'accepted' | 'escalated'
}

type OwnerReworkCriterionCheck = Pick<OwnerQualityDecision['criteria'][number], 'status' | 'evidence'>

export interface OwnerReworkRetest {
  status: 'passed' | 'failed' | 'inconclusive'
  round: OwnerReworkEvidence
  reviewer?: OwnerReworkCriterionCheck
  owner?: OwnerReworkCriterionCheck
}

export interface OwnerReworkTrial {
  queuedAt: number
  sameTask: boolean
  taskTitle: string
  ordinal: number
  executionEndedWithoutResult?: boolean
  result?: OwnerReworkRetest
  delivery?: { firstPass: boolean; reworkRounds?: number }
}

export interface OwnerHistoricalPolicyReplay {
  compared: number
  excluded: number
  disagreements: number
  baseline: { unsafeAccepts: number; heldAccepted: number }
  candidate: { unsafeAccepts: number; heldAccepted: number }
}

export interface OwnerReworkReport {
  id: string
  scopeTaskId?: string
  businessTaskId: string
  title: string
  reworkRounds: number
  failedRounds: number
  patterns: Array<{
    criterion: string
    firstObservedStage: 'review' | 'owner'
    failures: OwnerReworkEvidence[]
    accepted?: OwnerReworkEvidence
    retest?: OwnerReworkRetest
    trials?: OwnerReworkTrial[]
    requestedChange?: string
  }>
}

export interface OwnerTrialObservation {
  key: string
  count: number
  reason: 'none' | 'clarify' | 'approve' | 'correction' | 'other'
  minutes: number
  passed: boolean
  missed: boolean
}
export interface OwnerManualTrial {
  kind: 'reminder' | 'policy' | 'model'
  series: number
  before: OwnerTrialObservation
  after: OwnerTrialObservation
  matched: true
}
export interface OwnerAuditData {
  minutes: Record<string, number>
  trials: OwnerManualTrial[]
}
export type OwnerAuditKind = keyof OwnerAuditData
export type OwnerAuditSnapshot<K extends OwnerAuditKind> = { revision: number; data: OwnerAuditData[K] }

export interface OwnerHistorySummary {
  examined: number
  truncated: boolean
  invalid: number
  unverified: number
  late: number
  failures: number
  entries: Array<{
    at: number; recorded: string; verified: boolean; stopped: boolean; hasError: boolean; unknownCost: boolean
    lateUsage?: { capturedAt: number; inputTokens: number; outputTokens: number }
    /** 项目内绑定人工对照的摘要，不作授权，也不随统计导出。 */
    trialKey?: string
    /** 仅供当前项目本机对照。配置序号只在本次读取内有效，不导出模型与账号。 */
    route?: { group: number; model: string; purpose: 'owner_planning' | 'owner_execution_assignment'; reportedUsd: number | null }
  }>
}

export interface OwnerManagementView {
  runHistory?: OwnerHistorySummary
  decisionCharge?: { micros: number; source: 'reported' | 'rated' | 'reserved' }
  manager: ProjectOwnerManager | null
  messages: OwnerManagementMessage[]
  pendingEvents: number
  budgetCheckpointMessageIds?: string[]
  sourcePromptMessageIds?: string[]
  toolPromptMessageIds?: string[]
  scopePromptMessageIds?: string[]
  interventionReview?: { deliveryNotices: boolean; reported: { total: number; missed: number; late: number; unnecessary: number } }
  /** 仅持久审批账本中仍绑定运行中Owner执行的请求身份；参数只从实时权限队列读取。 */
  actionRequests?: Array<{ requestId: string; sessionId: string; taskId: string }>
  employeeInteractions?: import('./project-owner-employee-interaction').OwnerEmployeeInteraction[]
  /** 可重建状态投影摘要；只读展示，未出现待处理变化时不代表已调用模型。 */
  stateProjection?: { stateHash: string; dirtyDomains: string[]; lastReconciledAt: number }
  questions: OwnerManagementQuestion[]
  historyWarnings?: string[]
  waitingForFile?: { questionId: string; path: string }
  changes?: OwnerConversationChangeView[]
  trace?: OwnerManagementTraceEntry[]
  olderMessagesAvailable?: boolean
  followUps?: OwnerScheduledFollowUp[]
  preferredFollowUpTime?: string
  reviewHistory?: OwnerReviewHistory[]
  reworkReports?: OwnerReworkReport[]
  historicalPolicyReplay?: OwnerHistoricalPolicyReplay
  deliveryValidations?: OwnerDeliveryValidationRecord[]
}

export type OwnerManagementReadRequest = { projectId: string; detail?: 'summary' | 'history' | 'rework' | 'notification'; messageId?: string; taskId?: string }
  | { projectId: string; detail: 'delivery'; deliveryReference: OwnerManagementDeliveryReference }

export interface SendOwnerManagementMessageRequest {
  projectId: string
  taskId?: string
  conversationId: string
  requestId: string
  expectedGoalRevision: number
  content: string
  fileInputs?: OwnerMessageFileInput[]
  deliveryReference?: OwnerManagementDeliveryReference
  deliveryReviewDecision?: 'accepted' | 'changes_requested' | 'deferred'
}

export interface OwnerConversationGoalContent { objective: string; constraints: string[]; acceptanceCriteria: string[] }
export type OwnerConversationChange = { kind: 'clarification_answers'; questionId: string; answers: Record<string, string> }
  | { kind: 'goal_revision'; goal: OwnerConversationGoalContent; replacement?: { filename: string; previousSha256: string; sha256: string } }
export interface OwnerConversationChangeView {
  id: string
  projectId: string
  taskId?: string
  conversationId: string
  messageId: string
  goalRevision: number
  summary: string
  change: OwnerConversationChange
  currentGoal: OwnerConversationGoalContent
  questions: Array<{ key: string; question: string }>
  revisionFeedbackCriterion?: string
  applyBlocker?: string
  previewHash: string
  state: 'pending' | 'applied' | 'dismissed' | 'stale'
}
export interface OwnerConversationChangeDecision {
  changeId: string
  requestId: string
  action: 'apply' | 'dismiss'
  previewHash: string
  goalRevision?: number
  goalHash?: string
}
export interface DecideOwnerConversationChangeRequest {
  projectId: string
  changeId: string
  requestId: string
  action: 'apply' | 'dismiss'
  previewHash: string
}
export interface OwnerConversationChangeResult { changeId: string; action: 'apply' | 'dismiss'; goal?: ProjectOwnerGoalDraft }

export interface OwnerManagementApi {
  getOwnerAudit: <K extends OwnerAuditKind>(request: { projectId: string; kind: K }) => Promise<ProjectOwnerGoalResult<OwnerAuditSnapshot<K>>>
  saveOwnerAudit: <K extends OwnerAuditKind>(request: { projectId: string; kind: K; expectedRevision: number; data: OwnerAuditData[K]; legacy?: true }) => Promise<ProjectOwnerGoalResult<OwnerAuditSnapshot<K>>>
  decideOwnerConversationChange: (request: DecideOwnerConversationChangeRequest) => Promise<ProjectOwnerGoalResult<OwnerConversationChangeResult>>
  sendOwnerManagementMessage: (request: SendOwnerManagementMessageRequest) => Promise<ProjectOwnerGoalResult<OwnerManagementMessage>>
  previewOwnerManagementDelegation: (request: OwnerManagementDelegationInput) => Promise<ProjectOwnerGoalResult<OwnerManagementDelegationPreview>>
  confirmOwnerManagementDelegation: (request: { input: OwnerManagementDelegationInput; previewHash: string }) => Promise<ProjectOwnerGoalResult<OwnerManagementDelegation>>
  getOwnerManagementDelegation: (request: { projectId: string; taskId?: string }) => Promise<ProjectOwnerGoalResult<OwnerManagementDelegationView>>
  revokeOwnerManagementDelegation: (request: { projectId: string; delegationId: string }) => Promise<ProjectOwnerGoalResult<OwnerManagementDelegationView>>
  getOwnerManagerProfile: (request: { projectId: string }) => Promise<ProjectOwnerGoalResult<OwnerManagerProfile | null>>
  saveOwnerManagerProfile: (request: {
    projectId: string
    expectedRevision: number
    input: { maxCostMicros: number; maxRequests: number; expiresInHours: number }
  }) => Promise<ProjectOwnerGoalResult<OwnerManagerProfile>>
  deleteOwnerManagerProfile: (request: { projectId: string; expectedRevision: number }) => Promise<ProjectOwnerGoalResult<null>>
  onOwnerManagementChanged: (callback: (change: { projectId: string; messageId?: string; reviewerCommandId?: string }) => void) => () => void
  answerOwnerManagementQuestion: (request: AnswerOwnerManagementQuestionRequest) => Promise<ProjectOwnerGoalResult<ProjectOwnerGoalDraft>>
  getOwnerManagement: (request: OwnerManagementReadRequest) => Promise<ProjectOwnerGoalResult<OwnerManagementView>>
  /** 仅在已确认方案与有效授权下重排一次；请求ID保证幂等。 */
  retakeOwnerAssignment: (request: { projectId: string; taskId?: string; requestId: string }) => Promise<ProjectOwnerGoalResult<{ enqueued: boolean }>>
  confirmOwnerTeamWorkspaceAccess: (request: ConfirmOwnerTeamWorkspaceAccessRequest) => Promise<ProjectOwnerGoalResult<void>>
  /** 仅暂停/恢复管理循环，不代表撤销业务授权或停止已启动员工。 */
  setOwnerManagementStatus: (request: { projectId: string; expectedRevision: number; status: 'active' | 'paused' }) => Promise<ProjectOwnerGoalResult<ProjectOwnerManager>>
  previewOwnerDesignSystemInstall: (request: { projectId: string; brandId: string }) => Promise<ProjectOwnerGoalResult<ProjectOwnerDesignSystemInstallPreview>>
  installOwnerDesignSystem: (request: ProjectOwnerDesignSystemInstallRequest) => Promise<ProjectOwnerGoalResult<ProjectOwnerDesignSystemInstallResult>>
}

export interface ProjectOwnerDesignSystemInstallPreview {
  projectId: string
  brandId: string
  brandName: string
  referenceRevision: string
  ownerBindingRevision: number
  workspaceId: string
  workspaceName: string
  canInstall: boolean
  conflictNames: string[]
}

export interface ProjectOwnerDesignSystemInstallRequest {
  projectId: string
  brandId: string
  expectedOwnerBindingRevision: number
  expectedWorkspaceId: string
  expectedReferenceRevision: string
  confirmed: true
}

export interface ProjectOwnerDesignSystemInstallResult {
  brandId: string
  brandName: string
  referenceRevision: string
  workspaceId: string
  workspaceName: string
  fileHashes: { 'DESIGN.md': string; 'tokens.css': string }
}

/** 保存模型提出的完整问题与来源；状态从精确答复及当前来源派生。 */
export interface OwnerManagementQuestion {
  id: string
  projectId: string
  taskId?: string
  conversationId: string
  executionId: string
  receiptId: string
  planningTaskId: string
  goalRevision: number
  contextFingerprint: string
  reason: string
  questions: ProjectOwnerClarificationQuestion[]
  state: 'open' | 'answered' | 'stale'
}

export interface ProjectOwnerClarificationQuestion {
  key: string
  reasonType: 'missing_information' | 'source_conflict'
  question: string
  why: string
  options: string[]
  recommended?: string
  sourceReferences?: { sourceId: string; quote: string }[]
}

export interface AnswerOwnerManagementQuestionRequest {
  projectId: string
  questionId: string
  requestId: string
  expectedGoalRevision: number
  expectedContextFingerprint: string
  answers: Record<string, string>
  fileInputs?: OwnerMessageFileInput[]
  fileQuestionKey?: string
}

/** 管理委托只覆盖受限Owner推理；不授予员工执行或敏感操作许可。金额单位micro-USD。 */
export interface OwnerInitialPlanningRecovery {
  delegationId: string
  executionId: string
  receiptId: string
}

export interface OwnerManagementDelegationInput {
  /** 本次授权的自动员工派工上限，按项目统计历史。缺省沿用原有预算。 */
  dispatchLimits?: { starts24h: number; cost24hMicros: number; perStartMicros: number }
  projectId: string
  taskId?: string
  requestId: string
  maxRequests: number
  /** 新授权允许在项目总额内自主组织员工；旧委托缺省为 false，避免静默扩权。 */
  autonomousExecution?: true
  /** 新确认允许隔离工作树内按冻结范围自主修改普通文件。 */
  autonomousWorkspaceEditVersion?: 1
  maxCostMicros: number
  expiresAt: number
  initialPlanningRecovery?: OwnerInitialPlanningRecovery
  /** 旧版委托兼容字段；新授权不绑定单份方案。 */
  startApproval?: { expectedGoalRevision: number; expectedPlanRevision: number; planFingerprint: string; contextFingerprint: string }
}
export interface OwnerManagementDelegationPreview extends OwnerManagementDelegationInput {
  /** 新确认明确包含持续对话；旧委托不隐式扩权。 */
  conversationEnabled?: true
  /** 新委托明确覆盖业务执行结果及停滞的后台分析；不授予业务动作许可。 */
  executionFollowupEnabled?: true
  /** 新确认允许将准确完整文本成果及逐项评审送入Owner；旧委托不升级。 */
  fullDeliveryReviewEnabled?: true
  /** 允许Owner提出结构化质量决定；实际动作仍需当前业务授权。 */
  qualityDecisionEnabled?: true
  recoveryBudget?: { reservedMicros: number; remainingMicros: number }
  scopeHash: string
  goalContentHash: string
  previewHash: string
  bindingRevision: number
  goalRevision: number
  modelId: string
  workspaceName: string
  priceEvidenceId: string
  perRequestCeilingMicros: number
  /** 兼容旧授权记录（8192）与 GLM 长推理协议（32768）。 */
  maxOutputTokens: 8192 | 32768
}

/** 后台从准确Owner命令读取；回报与技术评审是分析资料，不是成果已验证的证明。 */
export interface OwnerExecutionObservation {
  executionId: string
  commandId: string
  grantId: string
  sourcePlanRevision: number
  businessTaskId: string
  taskTitle: string
  role: 'executor' | 'reviewer'
  trigger: 'terminal' | 'stalled' | 'expired'
  /** 停滞冻结最后心跳，到期冻结许可期限；恢复后再次停滞必须形成新观察。 */
  conditionTimestamp?: number
  executionStatus: string
  commandState: string
  grantState: string
  completedAt?: number
  resultSummary: string
  error: string
  actualCostMicros: number | null
  reservedCostMicros: number
  /** 该命令实际发出的模型请求数；为 0 表示失败发生在发送之前，没有产生模型费用。 */
  requestsSent?: number
  review?: { verdict: string; summary: string; findings: string[] }
}
/**
 * 长期 Owner profile：把「一次委托的额度与期限」固化成可复用的配置。
 *
 * 与委托的关系：profile 只是**续签模板**，不改变授权的产生方式。
 * 每次续签仍会重新走 `previewOwnerManagementDelegation` 完整校验（配置内容哈希、
 * 目标血缘、预算上界），profile 里的值一旦与当前配置不符就会拒绝续签。
 *
 * 安全边界：profile 的 `maxCostMicros` 是**单次续签窗口**的额度，不是生命周期总额。
 * 累计花费始终由 `historicalUsage` 按项目全量统计，因此续签不会凭空放大可用预算。
 */
export interface OwnerManagerProfile {
  schemaVersion: 1
  projectId: string
  revision: number
  /** 单次续签窗口的费用上限（micros）；受项目总预算与 Owner 占比上限双重约束 */
  maxCostMicros: number
  /** 单次续签窗口的管理请求次数上限 */
  maxRequests: number
  /** 每次续签授予的有效时长（小时），受 7 天上限约束 */
  expiresInHours: number
  createdAt: number
  updatedAt: number
}

export interface OwnerManagementDelegation extends OwnerManagementDelegationPreview {
  id: string
  issuedAt: number
}
export interface OwnerManagementAttentionCheck {
  /** 来自原请求的冻结上下文，旧记录缺失时保持未知。 */
  phase?: 'planning' | 'assignment' | 'conversation' | 'quality_decision'
  /** 只表示该次回执中有本地证据的终止方式，独立于费用核对。 */
  finishReason?: 'length'
  retryExecutionId?: string
  executionStatus: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled' | 'stale' | 'missing'
  outcomeState: 'proposed' | 'needs_clarification' | 'replied' | 'stale' | 'failed' | 'unknown' | 'stopped' | 'missing'
  reason: 'missing_execution' | 'missing_outcome' | 'non_continueable_outcome' | 'missing_receipt' | 'missing_usage' | 'invalid_usage' | 'output_limit'
  requestStartedAt: number | null
  receiptCapturedAt: number | null
  /** 只读对账线索，不改变原结论或授权余额。 */
  lateUsage?: {
    capturedAt: number
    inputTokens: number
    outputTokens: number
    providerRequestId?: string
    providerResponseId?: string
  }
  modelId?: string
  outcomeDetail?: string
  providerRequestId?: string
  providerResponseId?: string
  inputTokens: number | null
  outputTokens: number | null
  costSource: 'runtime_reported' | 'unknown' | 'missing'
  costUsd: number | null
}
export interface OwnerManagementDelegationView {
  delegation: OwnerManagementDelegation | null
  state: 'none' | 'active' | 'revoked' | 'expired' | 'stale' | 'exhausted' | 'attention'
  usedRequests: number
  reservedCostMicros: number
  detail: string
  /** 请求待核对时，后续授权也可能已撤销。 */
  revokedAt?: number
  attentionCheck?: OwnerManagementAttentionCheck
  initialPlanningRecovery?: OwnerInitialPlanningRecovery
  /** 仅反映当前委托中仍在排队或运行的请求，不能用作新增调用的许可。 */
  requestPending?: boolean
  /** Owner模型开销占项目总预算的占比上限用量；只读展示，不代表账单。 */
  ownerModelBudget?: { limitMicros: number; usedMicros: number; settledMicros: number; ratedUsageMicros?: number; inFlightMicros: number; remainingMicros: number; ratio: number }
}

export interface OwnerPublication {
  id: string
  destinationId: string
  chatId: string
  state: 'awaiting_approval' | 'sending' | 'sent' | 'needs_confirmation'
  approvalHash: string
  receipt?: string
}

export interface OwnerReworkReplay {
  syntheticPassed?: boolean
  rollbackAvailable?: boolean
  id: string
  createdAt: number
  benchmarkHash: string
  status: 'running' | 'completed' | 'interrupted'
  rounds?: Array<NonNullable<OwnerReworkReplay['outcomes']>>
  outcomes?: {
    baseline: OwnerReworkReplayMetrics
    candidate: OwnerReworkReplayMetrics
    heldOutBaseline: OwnerReworkReplayMetrics
    heldOutCandidate: OwnerReworkReplayMetrics
    heldOutPairing?: { improved: number; regressed: number; unchanged: number }
  }
  eligible?: boolean
  decision?: 'adopted' | 'rolled_back'
  active?: boolean
  suggestion?: { criterion: string; failures: number }
}

export interface OwnerReworkReplayMetrics {
  cases: number
  firstPass: number
  reworkRounds: number
  falseAcceptances: number
  verifiedDelivered: number
  msPerVerifiedDelivery: number | null
  costUsdPerVerifiedDelivery: number | null
}


export const OWNER_FOLLOW_UP_MIN_MINUTES = 5
export const OWNER_FOLLOW_UP_MAX_MINUTES = 7 * 24 * 60

export interface OwnerFollowUpProposal {
  afterMinutes: number
  check: string
  executionId?: string
}

export interface OwnerFollowUpWake {
  reason: 'execution_terminal' | 'deadline'
  executionStatus?: 'completed' | 'failed' | 'cancelled' | 'stale'
}

export interface OwnerScheduledFollowUp {
  authorizationUntil?: number
  id: string
  taskId?: string
  dueAt: number
  check: string
  state: 'scheduled' | 'queued' | 'completed' | 'cancelled' | 'skipped'
  waitsForExecution?: true
  wake?: OwnerFollowUpWake
  revision?: number
  filePath?: string
}

export interface SaveOwnerFollowUpRequest {
  avoidOverlap?: boolean
  projectId: string
  taskId?: string
  id?: string
  expectedRevision?: number
  requestId: string
  dueAt: number
  check: string
  filePath?: string
  rememberTime?: boolean
}

export interface OpenOwnerAgentHandoffRequest {
  projectId: string
  taskId?: string
  deliveryReference?: OwnerManagementDeliveryReference
  questionId?: string
}

export interface OwnerAgentHandoff {
  sessionId: string
  projectId: string
  taskId?: string
  projectTitle: string
  taskTitle?: string
  workspaceId: string
  workspaceName: string
  deliveryReference?: OwnerManagementDeliveryReference
  deliveryTitle?: string
  questionId?: string
  questions: string[]
  returnedMessageId?: string
}
