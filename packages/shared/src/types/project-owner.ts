import type { ProviderType } from './channel'
import type { AgentWorkspace } from './agent'

/** 项目 Owner 的规划元数据；不是任务、执行或授权账本。 */
export interface ProjectOwnerGoalSubject {
  projectId: string
  /** 缺省为项目目标；存在时必须是同项目的真实任务。 */
  taskId?: string
}

export interface ProjectOwnerGoalInput {
  objective: string
  constraints?: string[]
  acceptanceCriteria?: string[]
  /** 仅任务目标可选；明确允许在绑定工作区检索并向本次规划请求提供有界源码片段。 */
  codeSourceAccess?: 'none' | 'bound_workspace'
}

export interface ProjectOwnerGoalBrief extends ProjectOwnerGoalSubject {
  goalVersion: number
  objective: string
  constraints: string[]
  acceptanceCriteria: string[]
  codeSourceAccess?: 'none' | 'bound_workspace'
}

export interface ProjectOwnerGoalDraft {
  schemaVersion: 1
  revision: number
  state: 'draft'
  actor: 'local-user'
  savedAt: number
  goal: ProjectOwnerGoalBrief
  /** 仅由已关联交付的换版裁决生成。下一次换版可替换此条，保留用户定义的其他标准。 */
  revisionFeedbackCriterion?: string
}

export interface SaveProjectOwnerGoalRequest extends ProjectOwnerGoalSubject {
  /** 0 仅用于首次保存；主进程生成下一版本。 */
  expectedRevision: number
  input: ProjectOwnerGoalInput
  fileInputs?: import('./project-owner-management').OwnerMessageFileInput[]
  reprepare?: true
}

export interface ProjectOwnerGoalSuccess<T> {
  ok: true
  value: T
  /** 保存/确认成功但可读项目文档同步失败时的安全提示，不含本地绝对路径。 */
  archiveWarning?: string
}

export interface ProjectOwnerGoalFailure {
  ok: false
  error: {
    code: 'conflict' | 'failed'
    message: string
  }
}

/** Electron 会丢失 Error 自定义字段，失败显式编码，不依赖消息字符串判断冲突。 */
export type ProjectOwnerGoalResult<T> = ProjectOwnerGoalSuccess<T> | ProjectOwnerGoalFailure

export interface ProjectOwnerGoalApi {
  getOwnerGoalDraft: (subject: ProjectOwnerGoalSubject) => Promise<ProjectOwnerGoalResult<ProjectOwnerGoalDraft | null>>
  saveOwnerGoalDraft: (request: SaveProjectOwnerGoalRequest) => Promise<ProjectOwnerGoalResult<ProjectOwnerGoalDraft>>
}

/**
 * 目标硬要求的逐项追溯记录（可选）。
 *
 * 只描述「这条要求从哪来、由谁负责、怎么验」，不是验收结果，也不授予执行权限。
 * 冻结后由系统检查是否被后续环节遗漏；缺失时按未追溯处理，不阻断旧计划读取。
 */
export interface ProjectOwnerCriterionTrace {
  /** 稳定键，同一目标修订内唯一。 */
  key: string
  /** 判定来源：目标正文、约束数组或验收标准数组。 */
  source: 'objective' | 'constraint' | 'acceptance'
  /** 来源数组中的下标；source 为 objective 时固定 0。 */
  sourceIndex: number
  /** 来源原文片段，用于人工核对提取是否忠实。 */
  sourceText: string
  /** 关键性：关键项缺失不得标记可交付；非关键项记录理由。 */
  criticality: 'critical' | 'advisory'
  /** 承接该要求的计划步骤 key。 */
  stepKey: string
  /** 逐份要求的本步骤核验范围，仅检查该步骤自己的文本原件。 */
  verificationScope?: 'own_text'
  /** 检验方式；未配置验证器时如实记录为 unverified。 */
  verification: 'automated' | 'manual_review' | 'user_decision' | 'unverified'
  /** 执行时采用的默认条件（如纸张、边距、字号）；无则为空。 */
  assumptions: string[]
}

/** 计划内步骤不是权威任务，roleKey仅为岗位能力建议。 */
export interface ProjectOwnerPlanStep {
  key: string
  title: string
  outcome: string
  acceptanceCriteria: string[]
  dependencies: string[]
  roleKey: string
  /** 新方案可显式区分文本成果与需要修改文件的研发成果；旧方案保持缺省。 */
  deliveryKind?: 'text' | 'development'
  /** 模型引用的工作区代码定位证据；只指向本次冻结搜索命中的路径/行，不代表验证结论。 */
  sourceReferences?: { path: string; line: number; sha256: string }[]
  /** 指向规划时已提供的目标附件摘录。 */
  goalFileReferences?: { filename: string; line: number; sha256: string }[]
}

export interface ProjectOwnerPlanProposal extends ProjectOwnerGoalSubject {
  goalVersion: number
  mode: 'proposal_only'
  summary: string
  assumptions: string[]
  risks: string[]
  steps: ProjectOwnerPlanStep[]
  deliveryChangeAssessment?: ProjectOwnerDeliveryChangeAssessment
  deliveryFeedbackAssessment?: ProjectOwnerDeliveryFeedbackAssessment
  /** 目标硬要求的逐项追溯；缺省表示未提取，按未追溯处理。 */
  criteriaTrace?: ProjectOwnerCriterionTrace[]
}

/** 对旧交付的拟议差异；不是已实施变更或新授权。 */
export interface ProjectOwnerDeliveryChangeAssessment {
  summary: string
  commands: Array<{
    commandId: string
    changes: Array<{ criterion: string; disposition: 'addressed' | 'still_open' | 'not_applicable'; proposedChange: string }>
    authorizationImpact: 'unchanged' | 'additional_confirmation' | 'new_grant_required' | 'cannot_determine'
    authorizationRationale: string
  }>
}

/** 对话中针对已验收成果提出的修改建议；绑定准确反馈及原完成标准，不授予执行权限。 */
export interface ProjectOwnerDeliveryFeedbackAssessment {
  messageId: string
  artifactHash: string
  stepKey?: string
  summary: string
  changes: Array<{ criterion: string; disposition: 'addressed' | 'still_open' | 'not_applicable'; proposedChange: string }>
  authorizationImpact: 'within_confirmed_boundary' | 'additional_confirmation' | 'cannot_determine'
  authorizationRationale: string
}

export interface ProjectOwnerDeliveryAuthorizationContext {
  grantState: 'active' | 'paused' | 'needs_reconcile' | 'archived'
  dispatchMode: 'manual' | 'autonomous'
  maxCostMicros: number
  maxRuns: number
  maxRework: number
  expiresAt: number
  roleBudgetCaps: Array<{ roleKey: string; maxCostMicros: number }>
}

export interface ProjectOwnerRoleAdvice {
  key: string
  name: string
  version: string
  sourceSha256: string
  rulesSha256: string
}

export interface ProjectOwnerCodeExcerpt {
  path: string
  line: number
  text: string
}

export interface ProjectOwnerCodeFileMatch {
  path: string
  sha256: string
  matchedTerms: string[]
  excerpts: ProjectOwnerCodeExcerpt[]
}

export interface ProjectOwnerCodeSearchResult {
  workspaceId: string
  rootFingerprint: string
  filesScanned: number
  truncated: boolean
  files: ProjectOwnerCodeFileMatch[]
}

/** 反馈关联的只读交付证据；不构成成果真实性或执行授权证明。 */
export interface ProjectOwnerDeliveryContext {
  commandId: string
  grantId: string
  priorAuthorization: ProjectOwnerDeliveryAuthorizationContext
  taskId: string
  role: 'executor' | 'reviewer'
  reworkOrdinal: number
  state: string
  acceptanceCriteria: string[]
  executionResultSummary?: string
  technicalReview?: {
    verdict: 'approved' | 'changes_requested' | 'blocked'
    summary: string
    criteria: Array<{ criterion: string; status: 'met' | 'not_met' | 'not_verified'; evidence: string; quote?: string | null }>
    findings: Array<{ severity: 'low' | 'medium' | 'high'; description: string; requestedChange: string }>
    blockerReason: string | null
  }
  feedback: string
}

/** 冻结的是规划来源，不是员工实例、执行权限或外部成果证明。 */
export interface ProjectOwnerPlanSources {
  project: { id: string; title: string; description: string }
  task?: { id: string; projectId: string; title: string; description: string }
  roles: ProjectOwnerRoleAdvice[]
  /** 项目已绑定且启用的知识来源元信息；不表示已经读取原文。 */
  knowledgeSources?: Array<{ id: string; name: string }>
  code?: ProjectOwnerCodeSearchResult
  goalFiles?: NonNullable<OwnerPlanningConversationContext['fileSources']>
  awaitedFile?: string
  delivery?: ProjectOwnerDeliveryContext[]
}

/** 本次请求冻结的管理对话，与计划/授权来源指纹分离；仅是分析资料。 */
export interface OwnerPlanningConversationContext {
  /** 发送时固定的文件证据。未向模型提供本机地址或附件存储位置。 */
  fileSources?: Array<import('./project-owner-management').OwnerMessageFileEvidence & { messageId: string }>
  /** 用户本轮指定的 HTML。只读证据，不能用于扩大研发执行范围。 */
  localHtmlInspection?: OwnerLocalHtmlInspection
  /** 截至本次消息的最近一轮交付目录；目录不代表模型已读取各项正文或本地文件。 */
  deliveredArtifacts?: {
    version: 1 | 2
    messageId: string
    planVersion: number
    items: Array<{ stepKey: string; title: string; artifactHash: string; acceptanceCriteria?: string[] }>
  }
  /** 用户明确反馈所对应的已验收成果；正文仍是不可信资料，不构成执行许可。 */
  deliveryFeedback?: {
    version: 1
    messageId: string
    artifactHash: string
    stepKey?: string
    title: string
    acceptanceCriteria: string[]
    content: string
    ownerDecision: string
    reviewerSummary: string
  }
  /** 用户明确要求复核的未验收草稿，由当前阻断记录绑定，只作为任务资料。 */
  retainedDraft?: {
    ownerExecutionId: string
    reviewerCommandId: string
    artifactHash: string
    title: string
    content: string
  }
  /** v1按准确业务命令读取完整文本成果；缺省保持旧摘要上下文。 */
  deliveryReview?: OwnerManagementDeliveryReview
  /** v1由主进程绑定后台回应的消息身份；缺省保留历史模型回填契约。 */
  observationMessageBindingVersion?: 1
  /**
   * v1由主进程绑定成果反馈的消息身份与作品摘要；缺省保留历史模型回填契约。
   * 冻结后模型不再看到或输出64位标识，避免抄写截断造成修订阻断。
   */
  deliveryFeedbackBindingVersion?: 1
  /** 系统主动观察来源，不能伪装用户消息或授权。 */
  fileChangeObservation?: { id: string; projectId: string; workspaceId: string; policyRevision: string; observedAt: number; changes: import('./work-module').ProjectWorkspaceFileChange[]; retainedChanges: number; historyBounded: true; contentHash: string }
  /** 外部变化观察来源：只作材料，不构成执行授权；网页正文仍是不可信数据。 */
  webChangeObservation?: {
    id: string
    projectId: string
    runId: string
    judgment: 'record_only' | 'attention' | 'decision_required' | 'insufficient_evidence' | 'duplicate'
    facts: Array<{ title: string; url: string; sourceId: string; snippetDigest: string | null; publishedAt: string | null; quote: string; isInference: boolean }>
    impact: string | null
    suggestion: string | null
    question: string | null
    uncertainty: string | null
    failureReason: string | null
    createdAt: number
    contentHash: string
  }
  externalSourceObservation?: import('./work-module').OwnerExternalObservation
  /** 仅主动文件或文档观察支持无项目影响时静默落账。 */
  quietObservationVersion?: 1
  followUpVersion?: 1
  scheduledFollowUp?: { id: string; dueAt: number; check: string; remaining: number; wake?: import('./project-owner-management').OwnerFollowUpWake }
  executionObservation?: import('./project-owner-management').OwnerExecutionObservation
  /** v1员工待决事项快照；缺省保持旧冻结提示不变。 */
  employeeInteractionVersion?: 1
  employeeInteractions?: import('./project-owner-employee-interaction').OwnerEmployeeInteraction[]
  /** v2新增可确认的自然语言答复/目标修订；缺省保留历史提示原文。 */
  interactionVersion?: 2
  openQuestions?: Array<Pick<import('./project-owner-management').OwnerManagementQuestion, 'id' | 'goalRevision' | 'contextFingerprint' | 'reason' | 'questions'>>
  conversationId: string
  throughMessageId: string
  historyThroughMessageId: string
  messages: Array<{ id: string; role: 'user' | 'assistant'; content: string }>
  truncated: boolean
  currentPlan: { revision: number; state: string; proposal: ProjectOwnerPlanProposal } | null
  tasks: Array<{ id: string; title: string; status: string }>
  /** 对话准备时的员工运行事实，与任务业务状态独立。旧提示不包含此字段。 */
  activeTeamRuns?: Array<{ taskId: string; title: string; role: 'executor' | 'reviewer'; status: 'queued' | 'running'; executionId?: string }>
  tasksTruncated: boolean
}

export type OwnerLocalHtmlInspection =
  | { status: 'ready'; workspaceId: string; path: string; sha256: string; bytes: number; excerpts: ProjectOwnerCodeExcerpt[]; complete: boolean }
  | { status: 'outside_workspace' | 'unreadable' | 'unsupported' | 'too_large'; fileName: string }

export interface OwnerManagementDeliveryReview {
  version: 1
  qualityDecisionVersion?: 1
  /** 新质量请求的决定身份由同一冻结评审和成果绑定。 */
  qualityDecisionBindingVersion?: 1 | 2
  qualityLimits?: { maxRework: number; remainingRework: number; remainingRuns: number; remainingCostMicros: number }
  /** 只有阻断门槛出现新事实时才生成；触发重新判断，不构成恢复许可。 */
  qualityRecovery?: { previousExecutionId: string; conditionFingerprint: string; previousDetail: string }
  state: 'available' | 'unavailable' | 'legacy'
  detail: string
  artifact?: OwnerTextDelivery
  /** 代码执行的完整冻结快照及绑定的验证回执；与文本成果互斥。 */
  developmentArtifact?: OwnerDevelopmentDeliveryArtifact
  /** 续验时对同一成果补跑的原命令证据，保留原评审引用及其原始回执。 */
  validationRefresh?: OwnerDevelopmentDeliveryArtifact['validationEvidence']
  review?: {
    reviewerCommandId: string
    artifactHash: string
    verdict: string
    criteria: Array<{ criterion: string; status: string; evidence: string; quote: string | null }>
    findings: Array<{ severity: string; description: string; requestedChange: string }>
    validationEvidence?: OwnerDevelopmentValidationEvidence[]
  }
}

export interface OwnerDevelopmentValidationEvidence {
  command: string
  validationId: string
  attemptState: 'missing' | 'running' | 'completed'
  freshness?: 'fresh' | 'stale' | 'legacy' | 'unknown'
  status?: 'passed' | 'failed' | 'stale' | 'timeout'
  exitCode?: number | null
  timedOut?: boolean
  outputTail?: string
  outputTruncated?: boolean
  rawOutputSha256?: string
  rawOutputByteLength?: number
  /** 验证完成时间与过期标记：过期证据不得支撑评审通过或 Owner 验收。 */
  finishedAt?: number
  expired?: boolean
}

export interface OwnerDevelopmentDeliveryArtifact {
  projectId: string
  grantId: string
  taskId: string
  stepLinkId: string
  sourceHash: string
  planRevision: number
  reworkOrdinal: number
  executorCommandId: string
  executorExecutionId: string
  contentHash: string
  content: string
  /** 独立评审工具已提供的字节数，分别记录变更前后的覆盖范围。 */
  reviewReadCoverage?: { before: { read: number; total: number }; after: { read: number; total: number } }
  /** 管理对话只接收已核对的评审证据和回执时为真。 */
  evidenceOnly?: true
  validationEvidence: OwnerDevelopmentValidationEvidence[]
}
export interface ProjectOwnerPlanningContext {
  goal: ProjectOwnerGoalDraft
  sources: ProjectOwnerPlanSources
  fingerprint: string
  conversation?: OwnerPlanningConversationContext
}

export interface ProjectOwnerPlanInput {
  /** 从主进程取得的规划来源指纹；不能把晚到提案绑定到新来源。 */
  expectedContextFingerprint: string
  summary: string
  assumptions: string[]
  risks: string[]
  steps: ProjectOwnerPlanStep[]
  deliveryChangeAssessment?: ProjectOwnerDeliveryChangeAssessment
  changeReason: string
}

export interface ProjectOwnerPlanDraft extends ProjectOwnerGoalSubject {
  schemaVersion: 1
  revision: number
  planVersion: number
  goalRevision: number
  goalVersion: number
  /** stale由最新目标/来源派生，旧历史本身不被覆盖。 */
  state: 'proposed' | 'confirmed' | 'stale'
  actor: 'local-user' | 'system:owner-planner' | 'system:owner-manager'
  /** generated必须有主进程可信Run回执，不接受客户端自报。 */
  origin: 'manual' | 'generated'
  sourceRun?: { receiptId: string; executionId: string; responseHash: string }
  savedAt: number
  changeReason: string
  contextFingerprint: string
  /** 内容与来源校验值；不构成签名或执行授权。 */
  planFingerprint: string
  sources: ProjectOwnerPlanSources
  proposal: ProjectOwnerPlanProposal
}

export interface ProjectOwnerPlanVersionRequest extends ProjectOwnerGoalSubject {
  expectedGoalRevision: number
  expectedRevision: number
}

export interface SaveProjectOwnerPlanRequest extends ProjectOwnerPlanVersionRequest {
  input: ProjectOwnerPlanInput
}

/** 只保存/确认内容，不收费、不派发；与目标接口分离兼容旧调用方。 */
export interface ProjectOwnerPlanApi {
  getOwnerPlanningContext: (subject: ProjectOwnerGoalSubject) => Promise<ProjectOwnerGoalResult<ProjectOwnerPlanningContext>>
  getOwnerPlanDraft: (subject: ProjectOwnerGoalSubject) => Promise<ProjectOwnerGoalResult<ProjectOwnerPlanDraft | null>>
  listOwnerPlanHistory: (subject: ProjectOwnerGoalSubject) => Promise<ProjectOwnerGoalResult<ProjectOwnerPlanDraft[]>>
  saveOwnerPlanDraft: (request: SaveProjectOwnerPlanRequest) => Promise<ProjectOwnerGoalResult<ProjectOwnerPlanDraft>>
  confirmOwnerPlanDraft: (request: ProjectOwnerPlanVersionRequest) => Promise<ProjectOwnerGoalResult<ProjectOwnerPlanDraft>>
}

export interface OwnerRuntimeBinding {
  schemaVersion: 1
  projectId: string
  revision: number
  ownerRole: 'project_owner'
  ownerName: string
  carrierId: string
  workspaceId: string
  channelId: string
  modelId: string
  runtime: 'ai-sdk'
  carrierFingerprint: string
  /** 配置字段指纹；旧记录缺省时继续使用 carrierFingerprint 的历史算法核验。 */
  carrierConfigurationFingerprint?: string
  actor: 'local-user' | 'system:owner-manager'
  savedAt: number
  changeReason: string
}
export interface OwnerPlanningLink {
  schemaVersion: 1
  id: string
  projectId: string
  requestId: string
  planningTaskId: string
  targetTaskId?: string
  conversationMessageId?: string
  bindingRevision: number
  goalRevision: number
  goalVersion: number
  planRevision: number
  contextFingerprint: string
  carrierFingerprint: string
  /** v4固定DeepSeek JSON输出；v5固定GLM低推理强度与JSON输出，旧版本不补加参数。 */
  protocolVersion: '1' | '2' | '3' | '4' | '5' | '6'
  /** 新版人员安排输出额度契约；缺省表示历史安排协议（4096 token）。 */
  assignmentProtocolVersion?: '2'
  /** GLM-5.3 family Owner规划固定低推理强度，释放输出预算给可审阅正文。 */
  reasoningEffort?: 'low'
  promptHash: string
  purpose: 'owner_planning' | 'owner_execution_assignment'
  assignmentContextFingerprint?: string
  maxRequests: 1
  maxOutputTokens: 4096 | 8192 | 32768
  createdAt: number
}

export interface ProjectOwnerRunView {
  /** 可读项目文档未能同步时的安全提示；不含本地绝对路径。 */
  archiveWarning?: string
  /** 历史冻结提示格式未知时，记录只读展示并阻止继续执行。 */
  sourceWarning?: string
  link: OwnerPlanningLink
  executions: { id: string; sessionId: string; status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled' | 'stale'; summary: string | null }[]
  receipts: { id: string; executionId: string; capturedAt: number; responseText: string; responseHash: string; validTerminal: boolean; stopped: boolean; error: string | null; providerRequestId?: string; providerResponseId?: string; usage: { inputTokens: number | null; outputTokens: number | null; cacheReadTokens: number | null; cacheWriteTokens: number | null } | null; cost: { source: 'runtime_reported' | 'unknown'; usd: number | null } }[]
  outcomes: { executionId: string; receiptId: string; state: 'proposed' | 'needs_clarification' | 'replied' | 'stale' | 'failed' | 'unknown' | 'stopped'; detail: string; reply?: string; changeProposal?: import('./project-owner-management').OwnerConversationChange; planRevision?: number; assignmentProposal?: OwnerExecutionAssignmentProposal; clarification?: { projectId: string; taskId?: string; goalVersion: number; contextFingerprint: string; reason: string; questions: { key: string; reasonType: 'missing_information' | 'source_conflict'; question: string; why: string; options: string[]; recommended?: string; sourceReferences?: { sourceId: string; quote: string }[] }[] } }[]
}
/** 配置/准备/读取无费用；真正start仍走既有显式费用IPC，不新增自由Caller。 */
export interface ProjectOwnerRuntimeApi {
  getOwnerRuntimeBinding: (subject: { projectId: string }) => Promise<ProjectOwnerGoalResult<OwnerRuntimeBinding | null>>
  /** 由主进程按审核价格证据和项目已授权工作区自动建立首次Owner绑定；不发送模型请求。 */
  ensureOwnerRuntimeBinding: (subject: { projectId: string }) => Promise<ProjectOwnerGoalResult<OwnerRuntimeBinding | null>>
  /** 创建 Owner 专用工作区：在受管目录建立 Git 基线以支持绿地研发；Git 不可用时回退为无 rootPath 的托管工作区。 */
  createOwnerDedicatedWorkspace: (input: { name: string }) => Promise<ProjectOwnerGoalResult<AgentWorkspace>>
  saveOwnerRuntimeBinding: (request: { projectId: string; expectedRevision: number; input: { ownerName: string; carrierId: string; workspaceId: string; changeReason: string } }) => Promise<ProjectOwnerGoalResult<OwnerRuntimeBinding>>
  prepareOwnerPlanning: (request: { projectId: string; input: { requestId: string; taskId?: string; conversationMessageId?: string; expectedBindingRevision: number; expectedGoalRevision: number; expectedPlanRevision: number; expectedContextFingerprint: string } }) => Promise<ProjectOwnerGoalResult<OwnerPlanningLink>>
  listOwnerPlanningRuns: (subject: ProjectOwnerGoalSubject) => Promise<ProjectOwnerGoalResult<ProjectOwnerRunView[]>>
}

/** 每个计划岗位键显式绑定一个真实员工；模板建议不代表此映射或授权。 */
export interface OwnerExecutionRoleAssignment {
  roleKey: string
  employeeId: string
}
/** 可选岗位费用上限；仅收紧共享授权总额，不构成 Provider 侧硬停止。 */
export interface OwnerExecutionRoleBudgetCap {
  roleKey: string
  maxCostMicros: number
}
/** 业务执行范围准备：永久保持pending，不是授权、余额或派工命令。 */
export interface OwnerExecutionPreparationInput {
  requestId: string
  expectedPreparationRevision: number
  expectedPolicyRevision: number | null
  expectedGoalRevision: number
  expectedPlanRevision: number
  selectedStepKeys: string[]
  executionKind: 'development' | 'controlled'
  /** 缺省保留旧单模型批次；v2逐员工冻结模型、渠道和审核价格。 */
  employeeRuntimeVersion?: 2
  /** 新非代码批次以最终回复作为完整文本成果，独立评审绑定准确内容摘要。 */
  textDeliveryVersion?: 1
  /** 新确认明确委托Owner依据准确成果/独立检查决定子任务验收及有限返工。 */
  qualityManagementVersion?: 1
  /** 新授权允许在隔离研发工作树内修改冻结范围中的普通文件。 */
  autonomousWorkspaceEditVersion?: 1
  developmentScope?: import('./development-review').DevelopmentTaskScope
  /** 兼容旧准备；新输入同时提供按稳定 roleKey 显式绑定的数组。 */
  executorEmployeeId: string
  reviewerEmployeeId: string
  roleAssignments?: OwnerExecutionRoleAssignment[]
  /** 手动配置与有效Owner默认配置不同时，必须逐项明确确认并随准备快照冻结。 */
  acknowledgeOwnerConfigurationOverride?: boolean
  /** 手动工作区与有效Owner绑定工作区不同时，必须明确确认并随准备快照冻结。 */
  acknowledgeOwnerWorkspaceOverride?: boolean
  /** 未列出的岗位只受共享 maxCostMicros 限制；空数组按未配置处理。 */
  roleBudgetCaps?: OwnerExecutionRoleBudgetCap[]
  workspaceId: string
  knowledgeSourceIds: string[]
  maxCostMicros: number
  maxRuns: number
  maxRework: number
  expiresAt: number
  changeReason: string
}
export interface OwnerExecutionPreparationReference {
  schemaVersion: 1
  purpose: 'owner_business_execution_preparation'
  id: string
  revision: number
  integrityHash: string
  stage: 'pending_task_links'
}
/** 一个员工在本次批次的实际模型与审核价格来源；无凭据正文。 */
export interface OwnerEmployeeRuntime {
  employeeId: string
  employeeName: string
  channelId: string
  modelId: string
  runtime: 'ai-sdk' | 'pi'
  channelHash: string
  priceEvidenceId: string
  priceEvidenceHash: string
}
export interface OwnerExecutionPreparationSource extends ProjectOwnerGoalSubject {
  textDeliveryVersion?: 1
  /** 新确认明确委托Owner依据准确成果/独立检查决定子任务验收及有限返工。 */
  qualityManagementVersion?: 1
  /** 新授权允许在隔离研发工作树内修改冻结范围中的普通文件。 */
  autonomousWorkspaceEditVersion?: 1
  ownerBindingProvenance: { state: 'none' } | { state: 'bound'; bindingRevision: number; carrierId: string; carrierFingerprint: string; bindingHash: string }
  schemaVersion: 1
  stage: 'pending_task_links'
  goalRevision: number
  goalVersion: number
  planRevision: number
  planVersion: number
  planFingerprint: string
  contextFingerprint: string
  plan: ProjectOwnerPlanDraft
  selectedStepKeys: string[]
  /** 根据步骤文本与所选工作区能力元数据生成的可解释候选；不构成工具授权。 */
  toolRecommendations: import('../utils/project-owner-tool-recommendations').OwnerStepToolRecommendation[]
  /** 新版每个 roleKey 的实际员工及配置摘要；legacy 准备缺省并沿用单一 executor。 */
  roleAssignments?: Array<{ roleKey: string; employee: { id: string; name: string; roleTemplateId?: string; configurationHash: string } }>
  employeeRuntimes?: OwnerEmployeeRuntime[]
  /** 普通或研发员工按本次Owner许可收紧为controlled/safe时出现；原员工档案保持不变。 */
  employeeInvocations?: Array<{ employeeId: string; originalProfile: 'general' | 'development'; executionProfile: 'controlled'; permissionMode: 'safe' }>
  executor: { id: string; name: string; configurationHash: string }
  reviewer: { id: string; name: string; configurationHash: string }
  workspaceId: string
  workspaceName: string
  workspaceHash: string
  targetTaskHash?: string
  repositoryIdentityHash?: string
  channelId: string
  modelId: string
  runtime: string
  channelHash: string
  capabilityConfigurationHash: string
  developmentScope?: import('./development-review').DevelopmentTaskScope
  knowledgeSources: Array<{ id: string; name: string; knowledgeBaseIds: string[]; metadataHash: string; contentHash: null }>
  /** 资料清单未接执行侧fence；不冒充实际工具访问授权。 */
  blockers: string[]
}
export interface OwnerExecutionPreparationPreview extends OwnerExecutionPreparationSource {
  input: OwnerExecutionPreparationInput
  previewFingerprint: string
}
export interface OwnerExecutionPreparationRecord {
  schemaVersion: 1
  id: string
  projectId: string
  taskId?: string
  revision: number
  policyRevision: number
  stage: 'pending_task_links'
  actor: 'local-user'
  savedAt: number
  input: OwnerExecutionPreparationInput
  source: OwnerExecutionPreparationSource
  inputHash: string
  previousIntegrityHash: string | null
  integrityHash: string
}
export interface OwnerExecutionAssignmentCandidate {
  id: string
  name: string
  role?: string
  roleTemplateId?: string
  description?: string
  skills?: string[]
  totalTasks?: number
  completedTasks?: number
  failureCount?: number
  avgDurationMs?: number
  executionProfile: string
  ownerControlledCompatible?: true
  ownerMixedRuntimeCompatible?: true
  workspaceIds: string[]
  channelId: string
  modelId?: string
  runtime: string
  permissionMode?: 'safe' | 'auto'
  isOwnerCarrier?: boolean
}
export interface OwnerExecutionAssignmentProposal {
  schemaVersion: 1
  contextFingerprint: string
  selectedStepKeys: string[]
  scopeReason: string
  workspaceId: string
  workspaceReason: string
  executionKind: 'controlled' | 'development'
  executionKindReason: string
  assignments: Array<{ roleKey: string; employeeId: string; reason: string }>
  reviewerEmployeeId: string
  reviewerReason: string
  developmentScope?: {
    targetPaths: string[]
    allowedPaths: string[]
    verificationCommands: string[]
    reason: string
  }
}
export interface OwnerExecutionAssignmentContext {
  /** 缺省使用旧模板匹配；v2按能力分工且同模型；v3支持已核验的逐员工模型。 */
  teamContractVersion?: 2 | 3
  schemaVersion: 1
  projectId: string
  taskId?: string
  planRevision: number
  planFingerprint: string
  goalRevision: number
  sourceContextFingerprint: string
  bindingRevision: number
  contextFingerprint: string
  workspaces: Array<{ id: string; name: string; capabilities?: string[] }>
  executionKinds: Array<'controlled' | 'development'>
  ownerDefaults: { workspaceId: string; channelId: string; modelId: string; runtime: string }
  projectTitle: string
  projectDescription: string
  objective: string
  constraints: string[]
  acceptanceCriteria: string[]
  roles: Array<{ roleKey: string; name: string }>
  steps: Array<{ key: string; title: string; outcome: string; acceptanceCriteria: string[]; dependencies: string[]; roleKey: string; deliveryKind?: 'text' | 'development'; sourceReferences?: Array<{ path: string; line: number; sha256: string }> }>
  codeFiles?: Array<{ path: string; sha256: string; matchedTerms: string[] }>
  /** 绿地研发：项目没有既有代码候选，本次目标是要新建的文件。 */
  greenfieldDevelopment?: true
  candidates: OwnerExecutionAssignmentCandidate[]
  ownerCarrierId: string
  ownerName: string
  feedback?: string
}
export interface OwnerExecutionAssignmentInput {
  requestId: string
  expectedBindingRevision: number
  expectedGoalRevision: number
  expectedPlanRevision: number
  expectedPlanFingerprint: string
  expectedContextFingerprint: string
  feedback?: string
}
export interface OwnerExecutionAssignmentRunView {
  sourceStatus: 'current' | 'stale'
  sourceDetail?: string
  link: OwnerPlanningLink
  executions: Array<{ id: string; sessionId: string; status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled' | 'stale'; summary: string | null }>
  outcomes: Array<{ executionId: string; receiptId: string; state: 'proposed' | 'stale' | 'failed' | 'unknown' | 'stopped'; detail: string; assignmentProposal?: OwnerExecutionAssignmentProposal }>
}
export interface ProjectOwnerExecutionAssignmentApi {
  prepareOwnerExecutionAssignment: (request: ProjectOwnerGoalSubject & { input: OwnerExecutionAssignmentInput }) => Promise<ProjectOwnerGoalResult<OwnerPlanningLink>>
  listOwnerExecutionAssignmentRuns: (subject: ProjectOwnerGoalSubject) => Promise<ProjectOwnerGoalResult<OwnerExecutionAssignmentRunView[]>>
}
export interface OwnerExecutionPreparationView {
  choices: { employees: OwnerExecutionAssignmentCandidate[]; workspaces: Array<{ id: string; name: string }>; workspaceCapabilities: Array<{ workspaceId: string; mcpServers: Array<{ name: string; type: string }>; skills: Array<{ slug: string; name: string; description?: string }> }>; knowledgeSources: Array<{ id: string; name: string }> }
  workspaceRecommendation: { workspaceId?: string; source: 'owner_binding' | 'unique_project_workspace' | 'ambiguous' | 'none' | 'owner_binding_unavailable' }
  executionConfigurationRecommendation: { channelId: string; modelId: string; runtime: string; source: 'owner_binding' } | null
  executionConfigurationRecommendationState: 'current' | 'stale' | 'none'
  revision: number
  policyRevision: number | null
  ownerBindingRevision?: number
  preparation: OwnerExecutionPreparationRecord | null
  status: 'none' | 'current' | 'stale' | 'unapplied' | 'other_subject'
  blockers: string[]
}

export interface PreviewOwnerExecutionPreparationRequest extends ProjectOwnerGoalSubject { input: OwnerExecutionPreparationInput }
export interface SaveOwnerExecutionPreparationRequest extends PreviewOwnerExecutionPreparationRequest { previewFingerprint: string }
export interface ProjectOwnerExecutionPreparationApi {
  getOwnerExecutionPreparation: (subject: ProjectOwnerGoalSubject) => Promise<ProjectOwnerGoalResult<OwnerExecutionPreparationView>>
  listOwnerExecutionPreparationHistory: (subject: ProjectOwnerGoalSubject) => Promise<ProjectOwnerGoalResult<OwnerExecutionPreparationRecord[]>>
  previewOwnerExecutionPreparation: (request: PreviewOwnerExecutionPreparationRequest) => Promise<ProjectOwnerGoalResult<OwnerExecutionPreparationPreview>>
  saveOwnerExecutionPreparation: (request: SaveOwnerExecutionPreparationRequest) => Promise<ProjectOwnerGoalResult<OwnerExecutionPreparationRecord>>
}

/** AO06仅落地暂停Task，不代表准备、授权或已安排运行。 */
export interface OwnerTaskMaterializationInput {
  requestId: string
  expectedMaterializationRevision: number
  expectedPreparationId: string
  expectedPreparationRevision: number
  expectedPreparationHash: string
  expectedPolicyRevision: number
}
export interface OwnerTaskProjection {
  stepKey: string
  targetTaskId?: string
  title: string
  description: string
  roleKey: string
  deliveryKind?: 'text' | 'development'
  outcome: string
  acceptanceCriteria: string[]
  dependencies: string[]
  assignee: { userId: string; displayName: string }
  workspaceId: string
  developmentScope?: import('./development-review').DevelopmentTaskScope
  /** 更新为Agent负责人时清除旧成员目录键，不能沿用旧人类身份。 */
  clearAssigneeMemberId?: true
  previous?: { status: string; assignee?: { userId: string; displayName: string }; assigneeMemberId?: string; workspaceId?: string; developmentScope?: import('./development-review').DevelopmentTaskScope }
}
export interface OwnerTaskMaterializationPreview extends ProjectOwnerGoalSubject {
  input: OwnerTaskMaterializationInput
  preparation: OwnerExecutionPreparationRecord
  projections: OwnerTaskProjection[]
  targetTaskHash?: string
  targetDependenciesHash?: string
  previewFingerprint: string
  /**
   * 混合批次接替时被复用的已验收步骤。
   *
   * 这些步骤仍在 `preparation.source.selectedStepKeys` 里，但**不进入 `projections`**：
   * 旧任务与旧 link 原样保留，新批次不再为它们建可派发任务，因此不产生新的费用预留。
   * 记录旧任务与已验收成果哈希，供界面说明「B 使用了哪份已验收成果」。
   */
  retainedSteps?: Array<{
    stepKey: string
    taskId: string
    artifactHash: string
    /** 依赖该步骤的新批次步骤键；成果交接据此判断谁是它的下游。 */
    dependedOnBy: string[]
  }>
}
export interface OwnerTaskStepLink {
  id: string
  materializationId: string
  projectId: string
  subjectKey: string
  planFingerprint: string
  stepKey: string
  taskId: string
  kind: 'created' | 'existing_target'
  projection: OwnerTaskProjection
  taskSpecificationHash: string
  dependencies: Array<{ id: string; taskId: string; dependsOnTaskId: string; type: string }>
  integrityHash: string
}
export interface OwnerTaskMaterializationRecord extends ProjectOwnerGoalSubject {
  schemaVersion: 1
  purpose: 'owner_business_task_materialization'
  id: string
  revision: number
  actor: 'local-user'
  savedAt: number
  stage: 'paused_materialized_needs_revalidation'
  input: OwnerTaskMaterializationInput
  inputHash: string
  preview: OwnerTaskMaterializationPreview
  links: OwnerTaskStepLink[]
  previousIntegrityHash: string | null
  integrityHash: string
}
export interface OwnerTaskMaterializationView {
  revision: number
  materialization: OwnerTaskMaterializationRecord | null
  status: 'none' | 'needs_revalidation' | 'stale'
  blockers: string[]
}
export interface PreviewOwnerTaskMaterializationRequest extends ProjectOwnerGoalSubject { input: OwnerTaskMaterializationInput }
export interface MaterializeOwnerTasksRequest extends PreviewOwnerTaskMaterializationRequest { previewFingerprint: string }
export interface ProjectOwnerTaskMaterializationApi {
  getOwnerTaskMaterialization: (subject: ProjectOwnerGoalSubject) => Promise<ProjectOwnerGoalResult<OwnerTaskMaterializationView>>
  listOwnerTaskMaterializationHistory: (subject: ProjectOwnerGoalSubject) => Promise<ProjectOwnerGoalResult<OwnerTaskMaterializationRecord[]>>
  previewOwnerTaskMaterialization: (request: PreviewOwnerTaskMaterializationRequest) => Promise<ProjectOwnerGoalResult<OwnerTaskMaterializationPreview>>
  materializeOwnerTasks: (request: MaterializeOwnerTasksRequest) => Promise<ProjectOwnerGoalResult<OwnerTaskMaterializationRecord>>
}

/** 材料化后重新验证输入；预算/期限从v1原样携带，不重开授权窗口。 */
export interface OwnerExecutionRevalidationInput {
  requestId: string
  expectedRevalidationRevision: number
  expectedMaterializationId: string
  expectedMaterializationRevision: number
  expectedMaterializationHash: string
  expectedPolicyRevision: number
  /** 显式续期：追加继任再验证，不改写原准备；仅授权续期服务可在门禁内使用该字段。 */
  renewalExpiresAt?: number
  changeReason: string
}
export interface OwnerExecutionRevalidationTask {
  taskId: string
  stepKey: string
  deliveryKind?: 'text' | 'development'
  linkId: string
  linkKind: 'created' | 'existing_target'
  linkIntegrityHash: string
  taskSpecificationHash: string
  status: 'paused'
  assignee: { userId: string; displayName: string }
  /** 新版按步骤冻结的实际执行员工；legacy 任务缺省并沿用 source.executor。 */
  executor?: { id: string; name: string; roleKey: string; configurationHash: string }
  workspaceId: string
  developmentScope?: import('./development-review').DevelopmentTaskScope
  dependencies: Array<{ id: string; taskId: string; dependsOnTaskId: string; type: string }>
}
export interface OwnerExecutionRevalidationSource {
  textDeliveryVersion?: 1
  /** 新确认明确委托Owner依据准确成果/独立检查决定子任务验收及有限返工。 */
  qualityManagementVersion?: 1
  /** 新授权允许在隔离研发工作树内修改冻结范围中的普通文件。 */
  autonomousWorkspaceEditVersion?: 1
  schemaVersion: 2
  stage: 'paused_task_links'
  projectId: string
  taskId?: string
  materialization: { id: string; revision: number; integrityHash: string }
  originalPreparation: { id: string; revision: number; integrityHash: string; policyRevision: number }
  planRevision: number
  planVersion: number
  planFingerprint: string
  contextFingerprint: string
  selectedStepKeys: string[]
  tasks: OwnerExecutionRevalidationTask[]
  /**
   * 混合批次接替时复用的已验收步骤（跨批次上游成果）。
   *
   * 这些步骤不在 `tasks` 里（不重建、不派工），但下游步骤的成果交接
   * 必须能引用它们的已验收正文；否则跳过 A 就等于让 B 失去输入。
   * 启动前会按 artifactHash 重新核验，不只信这份冻结记录。
   */
  retainedSteps?: Array<{
    stepKey: string
    taskId: string
    artifactHash: string
    /** 依赖该步骤的新批次步骤键；成果交接据此判断谁是它的下游。 */
    dependedOnBy: string[]
  }>
  employeeRuntimes?: OwnerEmployeeRuntime[]
  employeeInvocations?: OwnerExecutionPreparationSource['employeeInvocations']
  executor: { id: string; name: string; configurationHash: string }
  reviewer: { id: string; name: string; configurationHash: string }
  workspaceId: string
  workspaceName: string
  workspaceHash: string
  channelId: string
  modelId: string
  runtime: string
  channelHash: string
  capabilityConfigurationHash: string
  repositoryIdentityHash?: string
  ownerBindingProvenance: OwnerExecutionPreparationSource['ownerBindingProvenance']
  knowledgeSources: OwnerExecutionPreparationSource['knowledgeSources']
  budget: { maxCostMicros: number; maxRuns: number; maxRework: number; expiresAt: number; roleBudgetCaps?: OwnerExecutionRoleBudgetCap[] }
  executionKind: 'development' | 'controlled'
  blockers: string[]
}
export interface OwnerExecutionRevalidationPreview extends ProjectOwnerGoalSubject {
  input: OwnerExecutionRevalidationInput
  source: OwnerExecutionRevalidationSource
  previewFingerprint: string
}
export interface OwnerExecutionRevalidationRecord extends ProjectOwnerGoalSubject {
  schemaVersion: 2
  purpose: 'owner_business_execution_revalidation'
  id: string
  revision: number
  policyRevision: number
  stage: 'paused_task_links'
  actor: 'local-user'
  savedAt: number
  input: OwnerExecutionRevalidationInput
  source: OwnerExecutionRevalidationSource
  inputHash: string
  previewFingerprint: string
  previousIntegrityHash: string | null
  integrityHash: string
}
export interface OwnerExecutionRevalidationView {
  revision: number
  revalidation: OwnerExecutionRevalidationRecord | null
  status: 'none' | 'needs_revalidation' | 'current' | 'stale' | 'unapplied'
  blockers: string[]
}
export interface OwnerExecutionRevalidationReference {
  schemaVersion: 1
  purpose: 'owner_business_execution_revalidation'
  id: string
  revision: number
  integrityHash: string
  stage: 'paused_task_links'
  materializationId: string
  materializationIntegrityHash: string
}
export interface PreviewOwnerExecutionRevalidationRequest extends ProjectOwnerGoalSubject { input: OwnerExecutionRevalidationInput }
export interface SaveOwnerExecutionRevalidationRequest extends PreviewOwnerExecutionRevalidationRequest { previewFingerprint: string }
export interface ProjectOwnerExecutionRevalidationApi {
  getOwnerExecutionRevalidation: (subject: ProjectOwnerGoalSubject) => Promise<ProjectOwnerGoalResult<OwnerExecutionRevalidationView>>
  listOwnerExecutionRevalidationHistory: (subject: ProjectOwnerGoalSubject) => Promise<ProjectOwnerGoalResult<OwnerExecutionRevalidationRecord[]>>
  previewOwnerExecutionRevalidation: (request: PreviewOwnerExecutionRevalidationRequest) => Promise<ProjectOwnerGoalResult<OwnerExecutionRevalidationPreview>>
  saveOwnerExecutionRevalidation: (request: SaveOwnerExecutionRevalidationRequest) => Promise<ProjectOwnerGoalResult<OwnerExecutionRevalidationRecord>>
}

/** Owner执行授权账本：发行记录是"允许按账本消费"的静态许可，不创建命令/执行/会话，不调用Provider。 */
export interface OwnerExecutionGrantBudget { maxCostMicros: number; maxRuns: number; maxRework: number; expiresAt: number; roleBudgetCaps?: OwnerExecutionRoleBudgetCap[] }
export type OwnerExecutionDispatchMode = 'manual' | 'autonomous'
export interface OwnerExecutionGrantIssuePreview extends ProjectOwnerGoalSubject {
  /** 自主Owner执行预算与已批准的项目管理总预算精确绑定。 */
  ownerManagementDelegationId?: string
  textDeliveryVersion?: 1
  /** 新确认明确委托Owner依据准确成果/独立检查决定子任务验收及有限返工。 */
  qualityManagementVersion?: 1
  /** 新授权允许在隔离研发工作树内修改冻结范围中的普通文件。 */
  autonomousWorkspaceEditVersion?: 1
  executionKind: 'controlled' | 'development'
  dispatchMode: OwnerExecutionDispatchMode
  policyRevision: number
  revalidationId: string
  revalidationRevision: number
  revalidationIntegrityHash: string
  materializationId: string
  materializationRevision: number
  materializationIntegrityHash: string
  sourceHash: string
  employeeRuntimes?: OwnerEmployeeRuntime[]
  /** grant范围内每个roleKey的冻结执行员工；sourceHash同时绑定其配置摘要。 */
  roleAssignments?: Array<{ roleKey: string; employeeId: string; employeeName: string }>
  executorEmployeeId: string
  reviewerEmployeeId: string
  workspaceId: string
  channelId: string
  modelId: string
  runtime: string
  budget: OwnerExecutionGrantBudget
  blockers: string[]
  approvalFingerprint: string
}
export interface OwnerExecutionGrant extends OwnerExecutionGrantIssuePreview {
  grantId: string
  state: 'active' | 'paused' | 'needs_reconcile' | 'archived'
  issuedAt: number
  /** 仅记录用户明确撤权的时间；其他暂停原因不填。 */
  revokedAt?: number
}
export interface OwnerExecutionGrantRevokePreview {
  grantId: string
  projectId: string
  fingerprint: string
  impact: { commandCount: number; runningCount: number; pendingRequestCount: number }
  blockers: string[]
}
export interface PreviewOwnerExecutionGrantIssueRequest extends ProjectOwnerGoalSubject {
  input: { requestId: string; expectedRevalidationRevision: number; expectedPolicyRevision: number; dispatchMode?: OwnerExecutionDispatchMode }
}
export interface ConfirmOwnerExecutionGrantIssueRequest extends PreviewOwnerExecutionGrantIssueRequest {
  preview: OwnerExecutionGrantIssuePreview
  confirmedFingerprint: string
}
export interface PreviewOwnerExecutionGrantRevokeRequest extends ProjectOwnerGoalSubject { grantId: string }
export interface ConfirmOwnerExecutionGrantRevokeRequest extends PreviewOwnerExecutionGrantRevokeRequest { confirmedFingerprint: string }
/** 执行授权续期：仅顺延授权期限，不改费用/次数/返工上限，不改写原任务、命令与结算证据。 */
export interface OwnerExecutionGrantRenewalPreview extends ProjectOwnerGoalSubject {
  grantId: string
  grantState: 'active'
  previousExpiresAt: number
  expiresAt: number
  budget: OwnerExecutionGrantBudget
  /** 续期前账本用量：续期不清零、不重置累计费用与运行次数。 */
  usage: { committedCostMicros: number; reservedCostMicros: number; runReservations: number }
  ownerManagementDelegationId?: string
  renewalFingerprint: string
}
export interface PreviewOwnerExecutionGrantRenewalRequest extends ProjectOwnerGoalSubject {
  input: { requestId: string; expiresAt: number }
}
export interface ConfirmOwnerExecutionGrantRenewalRequest extends PreviewOwnerExecutionGrantRenewalRequest {
  preview: OwnerExecutionGrantRenewalPreview
  confirmedFingerprint: string
}
export interface ProjectOwnerExecutionGrantApi {
  getOwnerExecutionGrant: (subject: ProjectOwnerGoalSubject) => Promise<ProjectOwnerGoalResult<OwnerExecutionGrant | null>>
  listOwnerExecutionGrantHistory: (subject: ProjectOwnerGoalSubject) => Promise<ProjectOwnerGoalResult<OwnerExecutionGrant[]>>
  previewOwnerExecutionGrantIssue: (request: PreviewOwnerExecutionGrantIssueRequest) => Promise<ProjectOwnerGoalResult<OwnerExecutionGrantIssuePreview>>
  confirmOwnerExecutionGrantIssue: (request: ConfirmOwnerExecutionGrantIssueRequest) => Promise<ProjectOwnerGoalResult<OwnerExecutionGrant>>
  previewOwnerExecutionGrantRevoke: (request: PreviewOwnerExecutionGrantRevokeRequest) => Promise<ProjectOwnerGoalResult<OwnerExecutionGrantRevokePreview>>
  confirmOwnerExecutionGrantRevoke: (request: ConfirmOwnerExecutionGrantRevokeRequest) => Promise<ProjectOwnerGoalResult<OwnerExecutionGrant>>
  previewOwnerExecutionGrantRenewal: (request: PreviewOwnerExecutionGrantRenewalRequest) => Promise<ProjectOwnerGoalResult<OwnerExecutionGrantRenewalPreview>>
  confirmOwnerExecutionGrantRenewal: (request: ConfirmOwnerExecutionGrantRenewalRequest) => Promise<ProjectOwnerGoalResult<OwnerExecutionGrant>>
}


/** Owner命令链（Stage B）：ack→reserve/queue→claim/start→逐请求→结算。默认无真实Provider。 */
export type OwnerExecutionCommandRole = 'executor' | 'reviewer'
export interface OwnerExecutionCommandAckPreview extends ProjectOwnerGoalSubject {
  grantId: string
  taskId: string
  stepLinkId: string
  employeeId: string
  employeeName: string
  roleKey?: string
  role: OwnerExecutionCommandRole
  reworkOrdinal: number
  sourceVersion: number
  sourceHash: string
  derivedReservationMicros: number
  remainingCostMicros: number
  remainingRuns: number
  roleBudgetCapMicros?: number
  remainingRoleCostMicros?: number
  expiresAt: number
  blockers: string[]
  ackFingerprint: string
}
export interface PreviewOwnerExecutionCommandAckRequest extends ProjectOwnerGoalSubject {
  input: { grantId: string; taskId: string; role: OwnerExecutionCommandRole; reworkOrdinal: number; expectedRevalidationRevision: number }
}
export interface AcknowledgeOwnerExecutionCommandRequest extends PreviewOwnerExecutionCommandAckRequest {
  preview: OwnerExecutionCommandAckPreview
  confirmedFingerprint: string
  acknowledgeModelCosts: boolean
}
export interface OwnerExecutionCommandReservationInput {
  requestId: string
  grantId: string
  taskId: string
  role: OwnerExecutionCommandRole
  reworkOrdinal: number
  expectedRevalidationRevision: number
}
export interface OwnerExecutionCommandAcknowledgement {
  input: PreviewOwnerExecutionCommandAckRequest['input']
  preview: OwnerExecutionCommandAckPreview
  confirmedFingerprint: string
  acknowledgeModelCosts: boolean
}
export interface QueueOwnerExecutionCommandRequest extends ProjectOwnerGoalSubject {
  input: OwnerExecutionCommandReservationInput
  acknowledgement: OwnerExecutionCommandAcknowledgement
}
export interface OwnerPreflightReconciliationAudit {
  evidenceKind: 'typed_preflight' | 'legacy_operator_attested'
  reasonCode: string
  errorSha256: string
  providerConsoleCheckedNoUsage: true
  preReconciliationUsageMarker: 'none' | 'runtime_unknown'
  actor: 'local-user'
  createdAt: number
}
export interface OwnerPreflightReconciliationPreview extends ProjectOwnerGoalSubject {
  commandId: string
  grantId: string
  executionId: string
  channelId: string
  modelId: string
  provider: ProviderType
  evidenceKind: 'typed_preflight' | 'legacy_operator_attested'
  reasonCode: string
  errorMessage: string
  errorSha256: string
  reservedCostMicros: number
  requestReservationCount: 0
  preReconciliationUsageMarker: 'none' | 'runtime_unknown'
  preReconciliationUsageEvidenceSha256: string | null
  preReconciliationUsageRecordKeySha256: string | null
  runReservationsReleased: 1
  grantWillPause: true
  providerConsoleAttestationRequired: true
  fingerprint: string
}
export interface OwnerPreflightReconciliationResult {
  commandId: string
  reconciliationId: string
  state: 'released'
  actualCostMicros: 0
  grantState: 'paused'
  evidenceKind: 'typed_preflight' | 'legacy_operator_attested'
  alreadyApplied: boolean
}
export interface OwnerPreflightReconciliationPreviewRequest extends ProjectOwnerGoalSubject {
  commandId: string
}
export interface ConfirmOwnerPreflightReconciliationRequest extends ProjectOwnerGoalSubject {
  commandId: string
  confirmedFingerprint: string
  providerConsoleCheckedNoUsage: boolean
}
export interface OwnerExecutionCommandView {
  snapshotReading?: string
  textDelivery?: { state: 'available' | 'unavailable'; detail: string; artifact?: OwnerTextDelivery }
  /** 已确认是认领前 Git 阻塞，尚未发送模型请求，可在清理工作区后续跑。 */
  workspaceBlocked?: true
  /** 已为同一成果启动替代评审，旧命令和费用仍可核对。 */
  reviewReplaced?: true
  commandId: string
  grantId: string
  taskId: string
  taskTitle: string
  stepKey?: string
  employeeId: string
  role: OwnerExecutionCommandRole
  reworkOrdinal: number
  state: 'reserved' | 'queued' | 'running' | 'settled' | 'released' | 'needs_reconcile' | 'unknown' | 'failed' | 'cancelled'
  executionId: string | null
  executionStatus: string | null
  /** 仅来自命令所绑定 execution 的回报摘要；属于执行者自述，不是独立验证结果。 */
  executionResultSummary?: string
  /** 本地逐次审批记录；只公开工具名、指纹与裁决，不包含工具参数正文。 */
  actionApprovals?: Array<{
    requestId: string
    toolName: string
    actionFingerprint: string
    status: 'pending' | 'allowed' | 'denied' | 'invalidated'
    requestedAt: number
    decidedAt: number | null
    decidedBy: string | null
    reason: string | null
    /** 批准不可再使用的时间；旧记录可能仅表示用途未知。 */
    consumedAt?: number | null
    consumptionKind?: 'claimed' | 'legacy_unknown' | null
  }>
  /** 从不可变 Owner step link 回读的冻结验收标准。 */
  acceptanceCriteria: string[]
  /** 从已核验的评审记录取得，用于定位本版交付的执行。 */
  reviewedExecution?: { commandId: string; executionId: string }
  /** 只含与本命令关联的、通过完整性核验的结构化技术评审。 */
  technicalReview?: {
    ownerAccepted?: boolean
    artifactHash?: string
    artifactVerified?: boolean
    verdict: 'approved' | 'changes_requested' | 'blocked'
    summary: string
    criteria: Array<{ criterion: string; status: 'met' | 'not_met' | 'not_verified'; evidence: string; quote?: string | null }>
    findings: Array<{ severity: 'low' | 'medium' | 'high'; description: string; requestedChange: string }>
    blockerReason: string | null
  }
  reservedCostMicros: number
  actualCostMicros: number | null
  grantAuthorization: ProjectOwnerDeliveryAuthorizationContext
  /** 命令归属的计划岗位；legacy 命令可能缺少。 */
  budgetRoleKey?: string
  preflightReconciliation?: OwnerPreflightReconciliationAudit
  ackFingerprint: string
  createdAt: number
  updatedAt: number
  /** 终态证据；旧命令可能没有。 */
  terminalEvidence?: OwnerTerminalEvidence
}

/** Owner命令终态证据：只含本地回执与脱敏摘要，不含正文、参数或凭据。 */
export interface OwnerTerminalEvidence {
  schemaVersion: 1
  executionId: string
  commandId: string
  role: 'executor' | 'reviewer'
  executionStatus: string
  /** Provider 原始终止原因；只来自 Runtime 回执。 */
  provider: { subtype: string | null; finishReason: string | null; requestId: string | null; responseId: string | null } | null
  /** 归一化原因；用于界面文案与恢复判定。 */
  reason: 'completed' | 'provider_stop' | 'output_limit' | 'tool_call_incomplete' | 'runtime_error' | 'stopped_by_user' | 'no_output' | 'unknown'
  /** 脱敏后的简短说明（长度受 `MAX_DETAIL_LENGTH` 限制）。 */
  detail: string
  tools: { calls: number; results: number; lastToolName: string | null; lastResultStatus: 'ok' | 'error' | 'missing' | null; incompleteBatch: boolean }
  cost: { state: 'settled' | 'unknown'; actualCostMicros: number | null; requestCount: number }
  /** 研发执行的工作树现场；非研发或不可核验时为 null。 */
  development: { worktreePath: string | null; baseCommit: string | null; changedFiles: string[]; untrackedFiles: string[] } | null
  capturedAt: number
}

/** 本机保存的完整文本成果，绑定准确的 Executor 最终回复及可选的单行插入提案。 */
export interface OwnerTextDelivery {
  schemaVersion: 1
  projectId: string
  grantId: string
  commandId: string
  executionId: string
  sessionId: string
  taskId: string
  stepLinkId: string
  sourceHash: string
  planRevision: number
  reworkOrdinal: number
  messageId: string
  /** 系统按提案定位原文并执行固定单行插入时，保留模型返回提案的摘要。 */
  insertionProposalSha256?: string
  content: string
  contentSha256: string
  byteLength: number
  capturedAt: number
  integrityHash: string
}
export interface DispatchOwnerExecutionCommandRequest {
  commandId: string
  ackFingerprint: string
  acknowledgeExecution: boolean
}
export type OwnerExecutionAutonomousScheduleState = 'no_grant' | 'manual' | 'paused' | 'needs_reconcile' | 'expired' | 'archived' | 'stale' | 'ready' | 'running' | 'waiting'
export type OwnerTechnicalReviewVerdict = 'approved' | 'changes_requested' | 'blocked'
export type OwnerExecutionNextAction = 'await_local_resources' | 'execute' | 'review' | 'rework' | 'await_owner_quality' | 'await_business_acceptance' | 'human_decision' | 'none'
export interface OwnerEndpointApproval {
  taskId: string
  commandId: string
  validationId: string
  snapshotHash: string
  url: string
  auth: 'none' | 'bearer'
  checks: Array<{ path: string; type: 'positive_number' | 'number' | 'string' | 'true' }>
}
export interface OwnerExecutionAutonomousScheduleStatus {
  projectId: string
  state: OwnerExecutionAutonomousScheduleState
  grantId?: string
  deliveryPublished?: true
  waitingQuestion?: { taskId?: string }
  taskId?: string
  role?: OwnerExecutionCommandRole
  reservedCostMicros: number
  committedCostMicros: number
  runReservations: number
  reason: string
  reworkOrdinal?: number
  reviewVerdict?: OwnerTechnicalReviewVerdict
  reviewSummary?: string
  reviewFindings?: string[]
  endpointApproval?: OwnerEndpointApproval
  nextAction?: OwnerExecutionNextAction
}
export interface OwnerDispatchControl { projectId: string; grantId: string; paused: boolean; revision: number; updatedAt: number | null }
export interface OwnerDispatchControlEvent { projectId: string; grantId: string; paused: boolean; revision: number; createdAt: number }
export interface SetOwnerDispatchControlRequest { projectId: string; grantId: string; paused: boolean; expectedRevision: number }
/** 「重新核对研发工作区」的结果：仅反映此刻的只读检查，不代表已恢复执行。 */
export type OwnerDevelopmentWorkspaceRecheck =
  | { state: 'clean' }
  | { state: 'blocked'; blocker: { kind: string; detail: string; trackedFiles: string[]; untrackedFiles: string[]; remedy: string } }
export interface ProjectOwnerExecutionCommandApi {
  getOwnerAutonomousScheduleStatus: (subject: ProjectOwnerGoalSubject) => Promise<ProjectOwnerGoalResult<OwnerExecutionAutonomousScheduleStatus>>
  approveOwnerEndpointCheck: (request: ProjectOwnerGoalSubject & { validationId: string; credential?: string }) => Promise<ProjectOwnerGoalResult<boolean>>
  getOwnerDispatchControl: (request: { projectId: string; grantId: string }) => Promise<ProjectOwnerGoalResult<OwnerDispatchControl>>
  setOwnerDispatchControl: (request: SetOwnerDispatchControlRequest) => Promise<ProjectOwnerGoalResult<OwnerDispatchControl>>
  listOwnerDispatchControlEvents: (subject: ProjectOwnerGoalSubject) => Promise<ProjectOwnerGoalResult<OwnerDispatchControlEvent[]>>
  previewOwnerExecutionCommandAck: (request: PreviewOwnerExecutionCommandAckRequest) => Promise<ProjectOwnerGoalResult<OwnerExecutionCommandAckPreview>>
  queueOwnerExecutionCommand: (request: QueueOwnerExecutionCommandRequest) => Promise<ProjectOwnerGoalResult<{ commandId: string; executionId: string }>>
  listOwnerExecutionCommands: (subject: ProjectOwnerGoalSubject) => Promise<ProjectOwnerGoalResult<OwnerExecutionCommandView[]>>
  dispatchOwnerExecutionCommand: (request: DispatchOwnerExecutionCommandRequest) => Promise<ProjectOwnerGoalResult<{ commandId: string; executionId: string; started: boolean; resourceBlocked?: true }>>
  cancelQueuedOwnerExecutionCommand: (request: { commandId: string }) => Promise<ProjectOwnerGoalResult<{ commandId: string }>>
  previewOwnerPreflightReconciliation: (request: OwnerPreflightReconciliationPreviewRequest) => Promise<ProjectOwnerGoalResult<OwnerPreflightReconciliationPreview>>
  confirmOwnerPreflightReconciliation: (request: ConfirmOwnerPreflightReconciliationRequest) => Promise<ProjectOwnerGoalResult<OwnerPreflightReconciliationResult>>
  /** 重新核对研发工作区；清理后调用可恢复「从未认领」的排队准备。 */
  refreshOwnerDeliveryBrowser: (request: ProjectOwnerGoalSubject & { messageId: string; stepKey: string; artifactHash: string; anchorId: string; failedValidationId?: string }) => Promise<ProjectOwnerGoalResult<{ status: 'passed' | 'failed' }>>
  retryOwnerQualityDecision: (request: { projectId: string; taskId?: string; executionId: string; failedValidationId?: string }) => Promise<ProjectOwnerGoalResult<{ planningTaskId: string } | { failedValidationId: string }>>
  retryOwnerMarkdownReview: (request: { projectId: string; reviewerCommandId: string }) => Promise<ProjectOwnerGoalResult<{ reviewerCommandId: string }>>
  supplementOwnerCounterReview: (request: { projectId: string; reviewerCommandId: string }) => Promise<ProjectOwnerGoalResult<import('./development-review').DevelopmentValidationResult>>
  recheckOwnerDevelopmentWorkspace: (request: ProjectOwnerGoalSubject & { executionId: string }) => Promise<ProjectOwnerGoalResult<OwnerDevelopmentWorkspaceRecheck>>
}

/** 用户在Owner结果卡确认后，主进程复验并一次完成授权与调度。 */
export interface ProjectOwnerExecutionLaunchApi {
  launchOwnerPreparedExecution: (request: MaterializeOwnerTasksRequest) => Promise<ProjectOwnerGoalResult<OwnerExecutionGrant>>
  saveOwnerExecutionStartIntent: (request: OwnerExecutionStartIntentRequest) => Promise<ProjectOwnerGoalResult<OwnerExecutionStartIntent>>
  resumeOwnerExecutionStartIntent: (request: ProjectOwnerGoalSubject & { intentId: string }) => Promise<ProjectOwnerGoalResult<OwnerExecutionGrant>>
}

/** 点击最终确认时先持久化的恢复凭据；它不单独创建任务、授权或派发。 */
export interface OwnerExecutionStartIntentRequest extends ProjectOwnerGoalSubject {
  intentId: string
  expectedGoalRevision: number
  expectedPlanRevision: number
  planFingerprint: string
  contextFingerprint: string
  input: OwnerExecutionPreparationInput
}
export interface OwnerExecutionStartIntent extends OwnerExecutionStartIntentRequest {
  state: 'pending' | 'completed'
  grantId?: string
  createdAt: number
  integrityHash: string
}


/** Owner的质量判断不是执行事实；须经当前业务授权核验并记录实际动作。 */
export interface OwnerQualityDecision {
  reviewerCommandId: string
  artifactHash: string
  verdict: 'accept' | 'rework' | 'escalate'
  reason: string
  criteria: Array<{ criterion: string; status: 'met' | 'not_met' | 'not_verified'; evidence: string; quote: string | null }>
  findings: Array<{ severity: 'low' | 'medium' | 'high'; description: string; requestedChange: string }>
}
