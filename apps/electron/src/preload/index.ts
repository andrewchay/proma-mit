import { isQuickCommand, isTrayOpen, isTrayCreate, subscribeWindowEvent } from '../types/window-events'
/**
 * Preload 脚本
 *
 * 通过 contextBridge 安全地将 API 暴露给渲染进程
 * 使用上下文隔离确保安全性
 */

import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { PROJECT_CHAIN_IPC, TERMINAL_IPC_CHANNELS, TYPESAFE_JUDGMENT_IPC_CHANNELS, COMPANION_IPC_CHANNELS, VERIFIER_IPC_CHANNELS } from '@gravitas/shared'
import { HARNESS_POLICY_IPC_CHANNELS, type HarnessPolicyState } from '@gravitas/shared'
import { AGENT_RETRY_REVIEW_IPC, type AgentRetryReview } from '../types/agent-retry-review'
import { AGENT_TRACE_IPC, type AgentTraceList, type WorkCheckRequest, type WorkCheckResult, type TraceReviewEvidence, type TraceReviewInput, type TraceReviewReceipt } from '../types/agent-trace'
import { PERFORMANCE_LATEST_REVIEW_CHANNEL, PERFORMANCE_REVIEW_CHANNEL, PERFORMANCE_REVIEW_UPDATED_CHANNEL } from '../types/performance-monitor'
import type { AutomaticPerformanceReviewStatus, PerformanceReviewReport } from '../types/performance-monitor'
import { IPC_CHANNELS, CHANNEL_IPC_CHANNELS, CHAT_IPC_CHANNELS, AGENT_IPC_CHANNELS, ENVIRONMENT_IPC_CHANNELS, INSTALLER_IPC_CHANNELS, PROXY_IPC_CHANNELS, GITHUB_RELEASE_IPC_CHANNELS, SYSTEM_PROMPT_IPC_CHANNELS, MEMORY_IPC_CHANNELS, CHAT_TOOL_IPC_CHANNELS, FEISHU_IPC_CHANNELS, DINGTALK_IPC_CHANNELS, WECHAT_IPC_CHANNELS, DYNAMIC_ISLAND_IPC_CHANNELS, SYSTEM_NOTIFICATION_IPC_CHANNELS, PLUGIN_IPC_CHANNELS, RUN_RECORD_IPC_CHANNELS, TOKEN_USAGE_IPC_CHANNELS, GOAL_IPC_CHANNELS, SCHEDULE_IPC_CHANNELS, CALENDAR_SYNC_IPC_CHANNELS, PROJECT_IPC_CHANNELS, AGENT_EMPLOYEE_IPC_CHANNELS, INFLUENCER_IPC_CHANNELS, PAID_MEDIA_IPC_CHANNELS, CREATIVE_IPC_CHANNELS, NEW_MEDIA_IPC_CHANNELS, CONFIG_VERSION_IPC_CHANNELS, VIDEO_ASSET_IPC_CHANNELS, CAMPAIGN_IPC_CHANNELS, CONTENT_AUDIT_IPC_CHANNELS, CONTENT_TRACKING_IPC_CHANNELS, PHASE_REPORT_IPC_CHANNELS, AB_TEST_IPC_CHANNELS, KOL_DATA_IPC_CHANNELS, OUTREACH_IPC_CHANNELS, WORKBENCH_BROWSER_IPC_CHANNELS } from '@gravitas/shared'

// Workflow IPC 通道常量本地副本：避免将 zod 等运行时依赖带入 sandbox 环境。
const WORKFLOW_IPC_CHANNELS = {
  LIST_DEFINITIONS: 'workflow:list-definitions',
  GET_DEFINITION: 'workflow:get-definition',
  SAVE_DEFINITION: 'workflow:save-definition',
  DELETE_DEFINITION: 'workflow:delete-definition',
  EXPORT_DEFINITION: 'workflow:export-definition',
  IMPORT_DEFINITION: 'workflow:import-definition',
  LIST_TEMPLATES: 'workflow:list-templates',
  PUBLISH_TEMPLATE: 'workflow:publish-template',
  DELETE_TEMPLATE: 'workflow:delete-template',
  INSTALL_TEMPLATE: 'workflow:install-template',
  INSTALL_TEMPLATE_BATCH: 'workflow:install-template-batch',
  UPGRADE_TEMPLATE: 'workflow:upgrade-template',
  PREVIEW_TEMPLATE_UPGRADE: 'workflow:preview-template-upgrade',
  ROLLBACK_TEMPLATE: 'workflow:rollback-template',
  RESOLVE_SIDE_EFFECT: 'workflow:resolve-side-effect',
  EXPORT_DEFINITION_FILE: 'workflow:export-definition-file',
  IMPORT_DEFINITION_FILE: 'workflow:import-definition-file',
  PUBLISH_DEFINITION: 'workflow:publish-definition',
  CREATE_RUN: 'workflow:create-run',
  GET_RUN: 'workflow:get-run',
  LIST_RUNS: 'workflow:list-runs',
  LIST_RUN_EVENTS: 'workflow:list-run-events',
  EXECUTE_AGENT_NODE: 'workflow:execute-agent-node',
  EXECUTE_DETERMINISTIC_NODE: 'workflow:execute-deterministic-node',
  EXECUTE_RUN: 'workflow:execute-run',
  SIMULATE_RUN: 'workflow:simulate-run',
  RESOLVE_APPROVAL: 'workflow:resolve-approval',
  CANCEL_RUN: 'workflow:cancel-run',
  STOP_RUN: 'workflow:stop-run',
  PROPOSE_PATCHES: 'workflow:propose-patches',
  GET_IDENTITY_DIRECTORY: 'workflow:get-identity-directory',
  SAVE_IDENTITY_DIRECTORY: 'workflow:save-identity-directory',
  TRIGGER_EVENT: 'workflow:trigger-event',
} as const
import { USER_PROFILE_IPC_CHANNELS, SETTINGS_IPC_CHANNELS, SCRATCH_PAD_IPC_CHANNELS, APP_ICON_IPC_CHANNELS, DOCK_BADGE_IPC_CHANNELS, STORAGE_IPC_CHANNELS, SUBSCRIPTION_IPC_CHANNELS, OUTBOUND_MAIL_IPC_CHANNELS, KNOWLEDGE_IPC_CHANNELS, ANALYSIS_IPC_CHANNELS, ACADEMIC_IPC_CHANNELS, ACADEMIC_RESEARCH_IPC_CHANNELS, TELEMETRY_IPC_CHANNELS } from '../types'
import type {
  Campaign,
  CampaignWorkflow,
  CreateCampaignInput,
  UpdateCampaignInput,
  UpdateWorkflowStepInput,
  RuntimeStatus,
  GitRepoStatus,
  Channel,
  ChannelCreateInput,
  ChannelUpdateInput,
  ChannelTestResult,
  FetchModelsInput,
  FetchModelsResult,
  ConversationMeta,
  ChatMessage,
  ChatSendInput,
  GenerateTitleInput,
  StreamChunkEvent,
  StreamReasoningEvent,
  StreamCompleteEvent,
  StreamErrorEvent,
  StreamToolActivityEvent,
  StreamQueueStateEvent,
  AttachmentSaveInput,
  AttachmentSaveResult,
  FileDialogResult,
  RecentMessagesResult,
  MessageSearchResult,
  AgentSessionMeta,
  AgentRuntime,
  SDKMessage,
  AgentSendInput,
  AgentStreamEvent,
  AgentStreamCompletePayload,
  AgentWorkspace,
  AgentGenerateTitleInput,
  AgentSaveFilesInput,
  AgentSaveWorkspaceFilesInput,
  AgentSavedFile,
  AgentAttachDirectoryInput,
  AgentAttachFileInput,
  WorkspaceAttachDirectoryInput,
  WorkspaceAttachFileInput,
  GetTaskOutputInput,
  GetTaskOutputResult,
  StopTaskInput,
  WorkspaceMcpConfig,
  SkillMeta,
  SkillMarketplaceItem,

  OtherWorkspaceSkillsGroup,
  WorkspaceCapabilities,
  FileEntry,
  FileSearchResult,
  EnvironmentCheckResult,
  InstallerManifest,
  InstallerDownloadRequest,
  InstallerDownloadResult,
  InstallerProgressPayload,
  ProxyConfig,
  SystemProxyDetectResult,
  GitHubRelease,
  GitHubReleaseListOptions,
  PermissionRequest,
  PermissionResponse,
  PromaPermissionMode,
  AskUserRequest,
  AskUserResponse,
  ExitPlanModeResponse,
  SystemPromptConfig,
  SystemPrompt,
  SystemPromptCreateInput,
  SystemPromptUpdateInput,
  MemoryConfig,
  ChatToolInfo,
  ChatToolState,
  ChatToolMeta,
  MoveSessionToWorkspaceInput,
  ForkSessionInput,
  RewindSessionInput,
  RewindSessionResult,
  AgentMessageSearchResult,
  AgentSessionReferenceSearchInput,
  AgentSessionReferenceSearchResult,
  AgentAuditEvent,
  AgentAuditQuery,
  PendingUnknownActionSummary,
  AgentSpanQuery,
  RuntimeSpan,
  ContextCompactionMetrics,
  CreateProactiveScheduleInput,
  UpdateProactiveScheduleInput,
  ProactiveSchedule,
  ProactiveTaskRun,
  DetachedPreviewWindowData,
  DetachedPreviewWindowInput,
  FeishuConfig,
  FeishuConfigInput,
  FeishuBridgeState,
  FeishuTestResult,
  FeishuChatBinding,
  FeishuPresenceReport,
  FeishuNotifyMode,
  FeishuNotificationSentPayload,
  FeishuUpdateBindingInput,
  DingTalkConfig,
  DingTalkConfigInput,
  DingTalkBridgeState,
  DingTalkTestResult,
  WeChatConfig,
  WeChatBridgeState,
  AgentQueueMessageInput,
  AgentQueueStateEvent,
  CreateCollabDelegationsInput,
  CreateCollabDelegationsResult,
  SplitAndCreateCollabInput,
  PendingRequestsSnapshot,
  TerminalCreateInput,
  TerminalInput,
  TerminalResizeInput,
  TerminalSnapshot,
  TerminalOutputEvent,
  TerminalExitEvent,
} from '@gravitas/shared'
import type {
  UserProfile,
  AppSettings,
  AgentAllowlist,
  QuickTaskOpenSessionData,
  VoiceDictationAudioChunkInput,
  VoiceDictationCommitInput,
  VoiceDictationCommitResult,
  VoiceDictationResizeInput,
  VoiceDictationSettings,
  VoiceDictationSettingsUpdate,
  VoiceDictationStartInput,
  VoiceDictationStateEvent,
  VoiceDictationStopInput,
  VoiceDictationTestResult,
  VoiceDictationTranscriptEvent,
  MicPermissionResult,
  TrayCreateSessionData,
  TrayOpenAgentSessionData,
} from '../types'
import { QUICK_TASK_IPC_CHANNELS, TRAY_IPC_CHANNELS, VOICE_DICTATION_IPC_CHANNELS } from '../types'

/** Benchmark Baseline 评测摘要（preload 本地形状，避免把 main 侧模块拉进 preload bundle）。 */
export interface EvalBaselineSummary {
  benchmarkId: string
  agentVersion: number
  score: number
  byCase: Array<{ caseId: string; score: number }>
  evaluationsBefore: number
}

/** Benchmark Improve 单轮对比报告（可比性、差值、资源门禁）。 */
export interface EvalImproveRoundReport {
  round: number
  accepted: boolean
  score: number
  comparable: boolean | null
  verdict: string | null
  meanDelta: number | null
  gate: string | null
  summary: string | null
}

/** Benchmark Improve 优化摘要。 */
export interface EvalImproveSummary {
  baselineScore: number
  finalScore: number
  acceptedRounds: number
  totalRounds: number
  finalVersion: number
  bestAcceptedPrompt?: string
  /** 每轮与 Reference 的对比报告；旧版本主进程不返回该字段。 */
  rounds?: EvalImproveRoundReport[]
}

/** 采纳写回结果（preload 本地形状）。 */
export interface AdoptPromptResult {
  agentId: string
  applied: boolean
  reason?: string
}

/** Benchmark 列表项（preload 本地形状）。 */
export interface EvalBenchmarkSummary {
  id: string
  title: string
  description: string
  targetAgentId: string
  targetScore: number
  latestScore: number | null
  lastEvaluationTime: string | null
  createdAt: string
  updatedAt: string
  cases: string[]
}

/** Benchmark 详情（配置 + scoreboard + cases）。 */
export interface EvalBenchmarkDetail {
  config: {
    id: string
    title: string
    description: string
    targetAgentId: string
    targetScore: number
    cases: string[]
  }
  scoreboard: {
    evaluations: Array<{
      time: string
      agentVersion: number
      score: number
      scoreStd?: number | null
      costUsd?: number | null
      durationMs?: number | null
      judge?: {
        kind: "rule" | "llm" | "injected"
        independent: boolean
        modelId?: string
      } | null
      cases: Array<{
        caseId: string
        score: number
        scoreStd?: number | null
        runs: Array<{ score: number; sessionId: string; tracePath?: string }>
      }>
    }>
  }
  cases: Array<{
    caseId: string
    statement: string | null
    rubric: { version: number; items: Array<{ name: string; points: number; check: string }> } | null
  }>
}

/** 创建 Benchmark 的请求（preload 本地形状）。 */
export interface EvalCreateBenchmarkRequest {
  id: string
  title: string
  description: string
  targetAgentId: string
  provider: string
  modelId: string
  channelId?: string
  judgeRuntime?: { provider: string; modelId: string; channelId?: string }
  targetScore: number
  cases: Array<{ caseId: string; statement: string; rubricItems: Array<{ name: string; points: number; check: string }> }>
}

/** Port 外部 skill 的选项。 */
export interface PortSkillOptions {
  rev?: string
  subdir?: string
  enabled?: boolean
  force?: boolean
}

/** Port skill 的结果类型（preload 本地形状）。 */
export interface PortSkillResult {
  workspaceSlug: string
  skillSlug: string
  audit: {
    verdict: 'safe' | 'review' | 'blocked'
    findings: Array<{ file: string; severity: string; rule: string; detail: string }>
    auditedFiles: number
  }
  installed: boolean
  installPath?: string
  pinnedRev?: string
  requestedSpec: string
}

/**
 * 暴露给渲染进程的 API 接口定义
 */
export interface ElectronAPI {
  workbenchBrowser: {
    read: (id: string, input: import('@gravitas/shared').WorkbenchReadRequest) => Promise<import('@gravitas/shared').WorkbenchReading | null>
    locateAnswer: (id: string, key: string, turnId: string, citation: number) => Promise<'located' | 'changed'>
    fileQuestions: (id: string, snapshotId: string, turnId?: string, citation?: number) => Promise<import('@gravitas/shared').WorkbenchFileQuestion[]>
    videoImpact: (id: string, snapshotId: string) => Promise<import('@gravitas/shared').WorkbenchVideoImpact[]>
    storyboard: (id: string, input: import('@gravitas/shared').WorkbenchStoryboardInput) => Promise<{ id: string; title: string }>
    compare: (id: string, picks: import('@gravitas/shared').WorkbenchPick[], corrects?: string) => Promise<import('@gravitas/shared').WorkbenchComparison>
    remove: (id: string, snapshotId: string) => Promise<void>
    data: (id: string, action: 'load' | 'unload' | 'status' | 'disconnect') => Promise<import('@gravitas/shared').WorkbenchDataStatus>
    watch: (id: string, action: import('@gravitas/shared').WorkbenchWatchAction) => Promise<import('@gravitas/shared').WorkbenchWatch | null>
    control: (action: 'take' | 'return' | 'status') => Promise<boolean>
    resources: (id: string, server?: string) => Promise<import('@gravitas/shared').WorkbenchResource[]>
    library: (sessionId: string, action?: import('@gravitas/shared').WorkbenchLibraryAction) => Promise<import('@gravitas/shared').WorkbenchLibrary>
    bookmark: (sessionId: string) => Promise<import('@gravitas/shared').WorkbenchLibrary>
    sync: (sessionId: string) => Promise<import('@gravitas/shared').WorkbenchBrowserSessionState>
    travel: (sessionId: string, action: 'back' | 'forward' | 'reload') => Promise<import('@gravitas/shared').WorkbenchBrowserSessionState>
    open: (input: import('@gravitas/shared').WorkbenchBrowserOpenInput) => Promise<import('@gravitas/shared').WorkbenchBrowserSessionState>
    navigate: (sessionId: string, url: string) => Promise<import('@gravitas/shared').WorkbenchBrowserSessionState>
    createTab: (sessionId: string, url?: string) => Promise<import('@gravitas/shared').WorkbenchBrowserSessionState>
    selectTab: (sessionId: string, tabId: string) => Promise<import('@gravitas/shared').WorkbenchBrowserSessionState>
    closeTab: (sessionId: string, tabId: string) => Promise<import('@gravitas/shared').WorkbenchBrowserSessionState>
    reportNotice: (projectId:string, messageId:string, latest:boolean) => Promise<import('@gravitas/shared').RoomReportView>
    rooms: () => Promise<import('@gravitas/shared').RoomEntry[]>
    team: (scope: Pick<import('@gravitas/shared').RoomEntry,'projectId'|'workspaceId'|'accountRef'>, command: import('@gravitas/shared').RoomTeamCommand) => Promise<import('@gravitas/shared').RoomTeam>
    room: (id: string, command: import('@gravitas/shared').RoomCommand) => Promise<import('@gravitas/shared').RoomResult>
    preview: (input: import('@gravitas/shared').WorkbenchPreviewRequest) => Promise<import('@gravitas/shared').WorkbenchPreview>
    captureSnapshot: (sessionId: string, mode?: import('@gravitas/shared').WorkbenchCaptureMode) => Promise<import('@gravitas/shared').WorkbenchBrowserSnapshotResult>
    createEvidence: (sessionId: string) => Promise<import('@gravitas/shared').WorkbenchEvidenceCreateResult>
    locateEvidence: (sessionId: string, evidenceId: string) => Promise<import('@gravitas/shared').WorkbenchEvidenceLocateResult>
    setBounds: (sessionId: string, bounds: import('@gravitas/shared').WorkbenchBrowserBounds) => Promise<void>
    close: (sessionId: string) => Promise<void>
  }
  getAgentRetryReview: (sessionId: string) => Promise<AgentRetryReview | null>
  onAgentRetryReview: (callback: (review: AgentRetryReview) => void) => () => void
  openPerformanceDiagnostics: () => Promise<void>
  reviewPerformanceHistory: () => Promise<PerformanceReviewReport>
  getAutomaticPerformanceReview: () => Promise<AutomaticPerformanceReviewStatus>
  onAutomaticPerformanceReview: (callback: () => void) => () => void
  saveAutomaticPerformanceSnapshot: (samples: import('../types/performance-monitor').PerformanceSample[], reason: 'main' | 'renderer') => Promise<void>
  onPerformanceMainStall: (callback: () => void) => () => void
  savePerformanceSnapshot: (samples: import('../types/performance-monitor').PerformanceSample[]) => Promise<import('../types/performance-monitor').PerformanceSnapshotResult>
  // ===== 运行时相关 =====

  /**
   * 获取运行时状态
   * @returns 运行时状态，包含 Bun、Git 等信息
   */
  getRuntimeStatus: () => Promise<RuntimeStatus | null>

  /**
   * 重新初始化运行时状态（重新跑 Node / Bun / Git / Shell 检测）
   * 用户安装完 Git / Node 后触发，强制刷新缓存
   */
  reinitRuntime: () => Promise<RuntimeStatus>

  createTerminal: (input: TerminalCreateInput) => Promise<import('@gravitas/shared').TerminalState>
  writeTerminal: (input: TerminalInput) => Promise<void>
  resizeTerminal: (input: TerminalResizeInput) => Promise<void>
  killTerminal: (terminalId: string) => Promise<void>
  getTerminalSnapshot: (terminalId: string) => Promise<TerminalSnapshot>
  onTerminalOutput: (callback: (event: TerminalOutputEvent) => void) => () => void
  onTerminalExit: (callback: (event: TerminalExitEvent) => void) => () => void

  /**
   * 获取指定目录的 Git 仓库状态
   * @param dirPath - 目录路径
   * @returns Git 仓库状态
   */
  getGitRepoStatus: (dirPath: string) => Promise<GitRepoStatus | null>

  /** 获取未暂存的变更文件列表 */
  getUnstagedChanges: (dirPath: string, sessionPath?: string, workspaceFilesPath?: string, extraPaths?: string[], sessionId?: string) => Promise<import('@gravitas/shared').UnstagedChangesResult>
  /** 获取单个文件的 diff */
  getFileDiff: (input: import('@gravitas/shared').GetFileDiffInput) => Promise<string>
  /** 获取未追踪文件内容 */
  getUntrackedContent: (input: import('@gravitas/shared').GetFileDiffInput) => Promise<string>
  /** 还原文件变更 */
  revertFile: (input: import('@gravitas/shared').RevertFileInput) => Promise<void>
  /** 获取文件新旧版本内容 */
  getDiffContents: (input: import('@gravitas/shared').GetFileDiffInput) => Promise<{ oldContent: string; newContent: string } | null>
  /** 在独立窗口打开当前文件预览 */
  openDetachedPreview: (input: DetachedPreviewWindowInput) => Promise<string | null>
  /** 获取独立预览窗口数据 */
  getDetachedPreviewData: (previewId: string) => Promise<DetachedPreviewWindowData | null>

  // ===== 通用工具 =====

  /** 在系统默认浏览器中打开外部链接 */
  openExternal: (url: string) => Promise<void>

  // ===== 窗口控制（Windows 自定义标题栏）=====

  /** 最小化窗口 */
  windowMinimize: () => Promise<void>
  /** 最大化/还原窗口 */
  windowMaximize: () => Promise<void>
  /** 关闭窗口 */
  windowClose: () => Promise<void>
  /** 窗口是否处于最大化状态 */
  windowIsMaximized: () => Promise<boolean>
  /** 订阅窗口最大化/还原事件 */
  onWindowResize: (callback: () => void) => () => void

  // ===== 渠道管理相关 =====

  /** 获取所有渠道列表（apiKey 保持加密态） */
  listChannels: () => Promise<Channel[]>

  // ===== Campaign 项目管理 =====

  /** 获取 Campaign 列表 */
  listCampaigns: () => Promise<Campaign[]>
  /** 获取单个 Campaign */
  getCampaignById: (id: string) => Promise<Campaign | null>
  /** 创建 Campaign */
  createCampaign: (input: CreateCampaignInput) => Promise<Campaign>
  /** 更新 Campaign */
  updateCampaign: (id: string, input: UpdateCampaignInput) => Promise<Campaign | null>

  // ===== KOL 候选池 =====

  /** 获取 Campaign 候选池 KOL */
  getPoolKOLs: (campaignId: string) => Promise<import('@gravitas/shared').CampaignKOLPoolItem[]>
  /** 导入 KOL 到候选池 */
  importKOLsToPool: (input: import('@gravitas/shared').ImportKOLsToPoolInput) => Promise<{ imported: number }>
  /** 获取 KOL 数据库中可用 KOL（用于导入弹窗） */
  listAvailableKOLs: (filters?: { platform?: string; category?: string; keywords?: string[]; limit?: number }) => Promise<import('@gravitas/shared').KOLSearchResult>

  // ===== Brief =====

  /** 获取 KOL Brief */
  getCampaignBrief: (campaignId: string, kolId: string) => Promise<import('@gravitas/shared').CampaignBrief | null>
  /** 保存 KOL Brief */
  saveCampaignBrief: (input: import('@gravitas/shared').SaveCampaignBriefInput) => Promise<import('@gravitas/shared').CampaignBrief>
  /** 推进 Campaign 到下一阶段 */
  advanceCampaignPhase: (id: string) => Promise<import('@gravitas/shared').Campaign | null>
  /** 归档 / 取消归档 Campaign */
  setCampaignArchived: (id: string, archived: boolean) => Promise<import('@gravitas/shared').Campaign | null>
  /** 删除 Campaign（移入回收站，软删除，可从回收站恢复） */
  deleteCampaign: (id: string) => Promise<boolean>
  /** 获取回收站中的 Campaign */
  listTrashedCampaigns: () => Promise<import('@gravitas/shared').Campaign[]>
  /** 从回收站恢复 Campaign */
  restoreCampaign: (id: string) => Promise<import('@gravitas/shared').Campaign | null>
  /** 彻底删除 Campaign（物理清除数据库记录与工作区目录，不可恢复） */
  purgeCampaign: (id: string) => Promise<boolean>
  /** 追加一条 Campaign 构建过程记录 */
  addCampaignBuildLog: (input: import('@gravitas/shared').AddCampaignBuildLogInput) => Promise<import('@gravitas/shared').CampaignBuildLog>
  /** 查询 Campaign 构建过程记录 */
  listCampaignBuildLogs: (campaignId: string) => Promise<import('@gravitas/shared').CampaignBuildLog[]>
  /** 确保 Campaign Workspace 工具文件存在（旧 Campaign 兼容） */
  ensureCampaignWorkspace: (campaign: import('@gravitas/shared').Campaign) => Promise<string>

  // ===== Campaign 工作流 =====

  /** 获取 Campaign 工作流 */
  getCampaignWorkflow: (campaignId: string) => Promise<CampaignWorkflow>
  /** 更新 Campaign 工作流步骤 */
  updateCampaignWorkflowStep: (input: UpdateWorkflowStepInput) => Promise<CampaignWorkflow>
  /** 重置 Campaign 工作流 */
  resetCampaignWorkflow: (campaignId: string) => Promise<CampaignWorkflow>

  // ===== KOL 数据管理 =====

  /** 获取所有 KOL */
  listAllKOLs: () => Promise<import('@gravitas/shared').KOLListItem[]>
  /** 更新 KOL */
  updateKOL: (input: import('@gravitas/shared').UpdateKOLInput) => Promise<boolean>
  /** 删除 KOL */
  deleteKOL: (id: string) => Promise<boolean>
  /** 重新计算所有 KOL 评分 */
  recalculateKOLScores: () => Promise<{ updated: number }>

  // ===== 内容审核流水线 =====

  /** 获取 Campaign 的审核记录 */
  listContentAudits: (campaignId: string) => Promise<import('@gravitas/shared').ContentAudit[]>
  /** 获取单个审核记录 */
  getContentAudit: (auditId: string) => Promise<import('@gravitas/shared').ContentAudit | null>
  /** 创建并执行内容审核 */
  createContentAudit: (input: import('@gravitas/shared').CreateContentAuditInput) => Promise<import('@gravitas/shared').ContentAudit | null>
  /** 更新审核状态 */
  updateContentAuditStatus: (auditId: string, status: 'pending' | 'reviewing' | 'passed' | 'failed') => Promise<boolean>

  // ===== 内容数据追踪 =====

  /** 获取 Campaign 的内容追踪记录 */
  listContentTracking: (campaignId: string) => Promise<import('@gravitas/shared').KOLContentTracking[]>
  /** 获取单条内容追踪记录 */
  getContentTracking: (id: string) => Promise<import('@gravitas/shared').KOLContentTracking | null>
  /** 创建内容追踪记录 */
  addContentTracking: (input: import('@gravitas/shared').CreateContentTrackingInput) => Promise<import('@gravitas/shared').KOLContentTracking | null>
  /** 更新内容数据 */
  updateContentTrackingData: (input: import('@gravitas/shared').UpdateContentTrackingDataInput) => Promise<import('@gravitas/shared').KOLContentTracking | null>
  /** 更新分析结果 */
  updateContentTrackingAnalysis: (input: import('@gravitas/shared').UpdateAnalysisInput) => Promise<import('@gravitas/shared').KOLContentTracking | null>
  /** 添加投流数据 */
  addContentPaidData: (input: import('@gravitas/shared').AddPaidDataInput) => Promise<import('@gravitas/shared').KOLContentTracking | null>
  /** 删除内容追踪记录 */
  deleteContentTracking: (id: string) => Promise<boolean>

  // ===== 阶段复盘报告 =====

  /** 列出 Campaign 的复盘报告 */
  listPhaseReports: (campaignId: string) => Promise<import('@gravitas/shared').CampaignPhaseReport[]>
  /** 获取单份复盘报告 */
  getPhaseReport: (id: string) => Promise<import('@gravitas/shared').CampaignPhaseReport | null>
  /** 生成复盘报告 */
  generatePhaseReport: (input: import('@gravitas/shared').GeneratePhaseReportInput) => Promise<import('@gravitas/shared').CampaignPhaseReport>
  /** 更新复盘报告 */
  updatePhaseReport: (id: string, updates: Partial<Pick<import('@gravitas/shared').CampaignPhaseReport, 'aiSummary' | 'aiFindings' | 'aiDecisions' | 'aiRecommendations' | 'aiScaleAdvice' | 'status'>>) => Promise<import('@gravitas/shared').CampaignPhaseReport | null>
  /** 定稿复盘报告 */
  finalizePhaseReport: (id: string) => Promise<import('@gravitas/shared').CampaignPhaseReport | null>
  /** 删除复盘报告 */
  deletePhaseReport: (id: string) => Promise<boolean>

  // ===== AB 测试 =====

  /** 列出 Campaign 的 AB 测试 */
  listABTests: (campaignId: string) => Promise<import('@gravitas/shared').CampaignABTest[]>
  /** 获取单个 AB 测试 */
  getABTest: (id: string) => Promise<import('@gravitas/shared').CampaignABTest | null>
  /** 创建 AB 测试 */
  createABTest: (input: import('@gravitas/shared').CreateABTestInput) => Promise<import('@gravitas/shared').CampaignABTest>
  /** 更新 AB 测试 */
  updateABTest: (id: string, updates: Partial<Pick<import('@gravitas/shared').CampaignABTest, 'testName' | 'hypothesis' | 'variableType' | 'variableDescription' | 'controlGroupDefinition' | 'testGroupDefinition' | 'startDate' | 'endDate' | 'status' | 'winnerGroup' | 'winnerReason' | 'scaleRecommendation'>>) => Promise<import('@gravitas/shared').CampaignABTest | null>
  /** 完成 AB 测试 */
  completeABTest: (id: string, winnerGroup: string, winnerReason: string, scaleRecommendation: string) => Promise<import('@gravitas/shared').CampaignABTest | null>
  /** 删除 AB 测试 */
  deleteABTest: (id: string) => Promise<boolean>
  /** 获取 AB 测试分组结果 */
  getABTestResults: (abTestId: string) => Promise<import('@gravitas/shared').ABTestResult[]>
  /** 更新 AB 测试分组结果 */
  updateABTestResult: (input: import('@gravitas/shared').UpdateABTestResultInput) => Promise<import('@gravitas/shared').ABTestResult>
  /** 分析 AB 测试并生成放量建议 */
  analyzeABTest: (abTestId: string) => Promise<{ success: boolean; result?: import('@gravitas/shared').CampaignABTest; error?: string }>

  // ===== 达人触达记录 =====
  /** 列出触达记录 */
  listOutreachRecords: (input?: import('@gravitas/shared').ListOutreachRecordsInput) => Promise<import('@gravitas/shared').OutreachRecord[]>
  /** 创建触达记录 */
  createOutreachRecord: (input: import('@gravitas/shared').CreateOutreachRecordInput) => Promise<import('@gravitas/shared').OutreachRecord>
  /** 更新触达记录 */
  updateOutreachRecord: (input: import('@gravitas/shared').UpdateOutreachRecordInput) => Promise<import('@gravitas/shared').OutreachRecord>
  /** 删除触达记录 */
  deleteOutreachRecord: (id: string) => Promise<{ success: boolean }>
  /** 触达统计 */
  getOutreachStats: (campaignId?: string) => Promise<import('../main/lib/marketing/outreach-service').OutreachStats>
  /** 检测触达依赖（Quartz / Vision / cliclick） */
  checkOutreachDeps: () => Promise<import('../main/lib/marketing/outreach-deps-service').DependencyReport>
  /** 安装单个触达依赖 */
  installOutreachDep: (dependencyId: string) => Promise<import('../main/lib/marketing/outreach-deps-service').InstallResult>
  /** 读取微信会话列表（只读） */
  listWechatSessions: () => Promise<import('../main/lib/marketing/wechat-readonly-service').WechatReadResult>
  /** 读取某达人对话（只读） */
  readWechatMessages: (contact: string, limit?: number) => Promise<import('../main/lib/marketing/wechat-readonly-service').WechatReadResult>
  /** 生成回复草稿（不发送） */
  generateOutreachDraft: (input: { contact: string; messages: import('../main/lib/marketing/wechat-readonly-service').WechatMessage[]; workspaceSlug?: string }) => Promise<import('../main/lib/marketing/outreach-draft-service').OutreachDraft>
  /** 读取对话历史（本地库） */
  getWechatHistory: (contact: string, limit?: number) => Promise<import('../main/lib/marketing/wechat-history-service').StoredWechatMessage[]>
  /** 把一次 OCR 快照同步进本地历史（去重） */
  syncWechatConversation: (contact: string, messages: import('../main/lib/marketing/wechat-readonly-service').WechatMessage[]) => Promise<{ inserted: number }>
  /** 列出已同步会话摘要 */
  listWechatConversations: () => Promise<import('../main/lib/marketing/wechat-history-service').WechatConversationSummary[]>
  /** 标记某达人未回复消息为已处理 */
  markWechatReplied: (contact: string) => Promise<{ updated: number }>
  /** 清空某达人对话历史 */
  clearWechatHistory: (contact: string) => Promise<{ success: boolean }>
  /** 读取品牌侧信息 */
  getBrandContext: (workspaceSlug: string) => Promise<import('../main/lib/marketing/outreach-brand-context').BrandContext>

  /** 列出 Campaign 的视频产物 */
  listVideoAssets: (campaignId: string) => Promise<import('../main/lib/video-asset-service').VideoAssetEntry[]>
  /** 删除视频产物 */
  deleteVideoAsset: (campaignId: string, filePath: string) => Promise<boolean>
  /** 重命名视频产物 */
  renameVideoAsset: (campaignId: string, filePath: string, newName: string) => Promise<{ success: boolean; path?: string; error?: string }>

  /** 创建渠道（apiKey 为明文，主进程加密） */
  createChannel: (input: ChannelCreateInput) => Promise<Channel>

  /** 更新渠道 */
  updateChannel: (id: string, input: ChannelUpdateInput) => Promise<Channel>

  /** 删除渠道 */
  deleteChannel: (id: string) => Promise<void>

  /** 解密获取明文 API Key（仅在用户查看时调用） */
  decryptApiKey: (channelId: string) => Promise<string>

  /** 测试渠道连接 */
  testChannel: (channelId: string) => Promise<ChannelTestResult>

  /** 直接测试连接（无需已保存渠道，传入明文凭证） */
  testChannelDirect: (input: FetchModelsInput) => Promise<ChannelTestResult>

  /** 从供应商拉取可用模型列表（直接传入凭证，无需已保存渠道） */
  fetchModels: (input: FetchModelsInput) => Promise<FetchModelsResult>

  /** 查询渠道订阅 Plan 额度（DeepSeek 余额 / Kimi For Coding / GitHub Copilot 窗口） */
  getChannelPlanQuota: (channelId: string) => Promise<import('@gravitas/shared').ChannelPlanQuotaResult>

  /** GitHub Copilot 设备流 OAuth 登录（返回凭据 JSON 字符串，存入 Channel.apiKey） */
  loginGithubCopilot: (onDeviceCode?: (deviceCode: import('@gravitas/shared').GithubCopilotOAuthDeviceCode) => void) => Promise<string>

  /** 取消进行中的 GitHub Copilot OAuth 登录 */
  cancelGithubCopilotLogin: () => Promise<void>

  /** 订阅 GitHub Copilot 登录设备码推送（主进程 webContents.send） */
  onGithubCopilotDeviceCode: (listener: (deviceCode: import('@gravitas/shared').GithubCopilotOAuthDeviceCode) => void) => () => void

  /** ChatGPT (Codex) OAuth 登录（返回凭据 JSON 字符串，存入 Channel.apiKey） */
  loginOpenAICodex: () => Promise<string>

  /** 取消进行中的 ChatGPT (Codex) OAuth 登录 */
  cancelOpenAICodexLogin: () => Promise<void>

  /** 订阅 ChatGPT (Codex) 登录事件推送（设备码 / 授权 URL） */
  onOpenAICodexLoginEvent: (listener: (event: { type: 'device_code'; deviceCode: import('@gravitas/shared').CodexOAuthDeviceCode } | { type: 'auth_url'; url: string }) => void) => () => void

  // ===== 对话管理相关 =====

  /** 获取对话列表 */
  listConversations: () => Promise<ConversationMeta[]>

  /** 创建对话 */
  createConversation: (title?: string, modelId?: string, channelId?: string) => Promise<ConversationMeta>

  /** 获取对话消息 */
  getConversationMessages: (id: string) => Promise<ChatMessage[]>

  /** 获取对话最近 N 条消息（分页加载） */
  getRecentMessages: (id: string, limit: number) => Promise<RecentMessagesResult>

  /** 更新对话标题 */
  updateConversationTitle: (id: string, title: string, expectedTitle?: string) => Promise<ConversationMeta>

  /** 更新对话使用的模型/渠道 */
  updateConversationModel: (id: string, modelId: string, channelId: string) => Promise<ConversationMeta>

  /** 删除对话 */
  deleteConversation: (id: string) => Promise<void>

  /** 切换对话置顶状态 */
  togglePinConversation: (id: string) => Promise<ConversationMeta>

  /** 切换对话归档状态 */
  toggleArchiveConversation: (id: string) => Promise<ConversationMeta>

  /** 搜索对话消息内容 */
  searchConversationMessages: (query: string) => Promise<MessageSearchResult[]>

  // ===== 教程 =====

  /** 获取教程内容 */
  getTutorialContent: () => Promise<string | null>

  /** 创建欢迎对话（含教程附件） */
  createWelcomeConversation: () => Promise<ConversationMeta | null>

  // ===== 消息发送 =====

  /** 发送消息（触发 AI 流式响应） */
  sendMessage: (input: ChatSendInput) => Promise<void>

  /** 中止生成（同时清空待发送队列） */
  stopGeneration: (conversationId: string) => Promise<void>

  /** 立即执行排队的消息（打断当前，插队执行） */
  executeQueuedMessage: (conversationId: string, queueId: string) => Promise<boolean>

  /** 撤回排队中的消息 */
  withdrawQueuedMessage: (conversationId: string, queueId: string) => Promise<boolean>

  /** 删除指定消息 */
  deleteMessage: (conversationId: string, messageId: string) => Promise<ChatMessage[]>

  /** 从指定消息开始截断（包含该消息） */
  truncateMessagesFrom: (
    conversationId: string,
    messageId: string,
    preserveFirstMessageAttachments?: boolean,
  ) => Promise<ChatMessage[]>

  /** 更新上下文分隔线 */
  updateContextDividers: (conversationId: string, dividers: string[]) => Promise<ConversationMeta>

  /** 生成对话标题 */
  generateTitle: (input: GenerateTitleInput) => Promise<string | null>

  // ===== 附件管理相关 =====

  /** 保存附件到本地 */
  saveAttachment: (input: AttachmentSaveInput) => Promise<AttachmentSaveResult>

  /** 读取附件（返回 base64 字符串） */
  readAttachment: (localPath: string) => Promise<string>

  /** 另存图片到用户选择的位置（原生 Save As 对话框） */
  saveImageAs: (localPath: string, defaultFilename: string) => Promise<boolean>

  /** 保存应用内置资源文件到用户选择的位置（原生 Save As 对话框） */
  saveResourceFileAs: (resourceRelativePath: string, defaultFilename: string) => Promise<boolean>

  /** 删除附件 */
  deleteAttachment: (localPath: string) => Promise<void>

  /** 打开文件选择对话框 */
  openFileDialog: () => Promise<FileDialogResult>

  /** 提取附件文档的文本内容 */
  extractAttachmentText: (localPath: string) => Promise<string>

  // ===== 用户档案相关 =====

  /** 获取用户档案 */
  getUserProfile: () => Promise<UserProfile>

  /** 更新用户档案 */
  updateUserProfile: (updates: Partial<UserProfile>) => Promise<UserProfile>

  // ===== 应用设置相关 =====

  /** 获取 TypeSafe 判断服务脱敏设置 */
  getTypeSafeJudgmentSettings: () => Promise<import('@gravitas/shared').TypeSafeJudgmentSettings>
  /** 更新 TypeSafe 判断服务设置；API Key 仅发送给主进程 */
  updateTypeSafeJudgmentSettings: (input: import('@gravitas/shared').UpdateTypeSafeJudgmentSettingsInput) => Promise<import('@gravitas/shared').TypeSafeJudgmentSettings>
  /** 清除 TypeSafe API Key */
  clearTypeSafeApiKey: () => Promise<import('@gravitas/shared').TypeSafeJudgmentSettings>
  /** 测试 TypeSafe 连接 */
  testTypeSafeConnection: () => Promise<import('@gravitas/shared').TypeSafeConnectionTestResult>
  /** 记录 TypeSafe 推荐反馈（仅写本地审计） */
  recordTypeSafeRecommendationFeedback: (feedback: import('@gravitas/shared').TypeSafeRecommendationFeedback) => Promise<void>

  /** 获取应用设置 */
  getSettings: () => Promise<AppSettings>

  /** Companion 远程访问（手机浏览器） */
  companion: {
    /** 生成一次性配对码（120 秒有效，单次使用） */
    generatePairingCode: () => Promise<string>
    /** 查询服务状态（是否运行、端口、局域网访问地址、配对二维码） */
    getStatus: () => Promise<{ running: boolean; port: number; lanUrl?: string; qrDataUrl?: string }>
  }

  /** 更新应用设置 */
  updateSettings: (updates: Partial<AppSettings>) => Promise<AppSettings>

  /** 同步更新应用设置（用于 beforeunload 场景） */
  updateSettingsSync: (updates: Partial<AppSettings>) => boolean

  /** 获取系统主题（是否深色模式） */
  getSystemTheme: () => Promise<boolean>

  /** 订阅系统主题变化事件（返回清理函数） */
  onSystemThemeChanged: (callback: (isDark: boolean) => void) => () => void

  /** 订阅用户手动切换主题事件（跨窗口同步，返回清理函数） */
  onThemeSettingsChanged: (callback: (payload: { themeMode: string; themeStyle: string }) => void) => () => void

  // ===== Scratch Pad =====

  /** 从磁盘加载 scratch-pad.md */
  loadScratchPad: () => Promise<string>

  /** 异步保存内容到 scratch-pad.md */
  saveScratchPad: (content: string) => Promise<boolean>

  /** 同步保存内容到 scratch-pad.md（beforeunload 场景） */
  saveScratchPadSync: (content: string) => boolean

  /** 导出 ScratchPad 内容为 Markdown 文件到指定目录 */
  exportScratchPad: (markdown: string, dirPath: string, filename: string) => Promise<string>

  /** 打开原生保存对话框，返回用户选择的路径 */
  chooseExportPath: (defaultName: string) => Promise<string | null>

  // ===== 应用图标切换 =====

  /** 设置应用图标变体（传入 variant ID，如 'blue'、'cyberpunk'，'default' 恢复默认） */
  setAppIcon: (variantId: string) => Promise<boolean>

  /** 设置 Dock/Launcher 角标数量（0 表示清除） */
  setDockBadgeCount: (count: number) => Promise<boolean>

  // ===== 环境检测相关 =====

  /** 执行环境检测 */
  checkEnvironment: () => Promise<EnvironmentCheckResult>

  // ===== 第三方安装包（Git / Node.js）相关 =====

  /** 获取安装包清单（远程，失败回退内置） */
  fetchInstallerManifest: () => Promise<InstallerManifest>

  /** 开始下载指定安装包，resolve 时文件已落地并通过 sha256 校验 */
  downloadInstaller: (req: InstallerDownloadRequest) => Promise<InstallerDownloadResult>

  /** 取消指定 key 的进行中下载 */
  cancelInstallerDownload: (key: string) => Promise<boolean>

  /** 拉起已下载的安装程序（等效双击） */
  launchInstaller: (filePath: string) => Promise<void>

  /** 订阅下载进度事件，返回取消订阅函数 */
  onInstallerProgress: (
    callback: (payload: InstallerProgressPayload) => void,
  ) => () => void

  // ===== 代理配置相关 =====

  /** 获取代理配置 */
  getProxySettings: () => Promise<ProxyConfig>

  /** 更新代理配置 */
  updateProxySettings: (config: ProxyConfig) => Promise<void>

  /** 检测系统代理 */
  detectSystemProxy: () => Promise<SystemProxyDetectResult>

  // ===== 流式事件订阅（返回清理函数） =====

  /** 订阅内容片段事件 */
  onStreamChunk: (callback: (event: StreamChunkEvent) => void) => () => void

  /** 订阅推理片段事件 */
  onStreamReasoning: (callback: (event: StreamReasoningEvent) => void) => () => void

  /** 订阅流式完成事件 */
  onStreamComplete: (callback: (event: StreamCompleteEvent) => void) => () => void

  /** 订阅流式错误事件 */
  onStreamError: (callback: (event: StreamErrorEvent) => void) => () => void

  /** 订阅流式工具活动事件 */
  onStreamToolActivity: (callback: (event: StreamToolActivityEvent) => void) => () => void

  /** 订阅会话发送队列状态（排队数量 / 是否执行中） */
  onStreamQueueState: (callback: (event: StreamQueueStateEvent) => void) => () => void

  /** 订阅 TypeSafe 产生的 Agent 模式推荐 */
  onTypeSafeAgentRecommendation: (callback: (event: import('@gravitas/shared').TypeSafeChatRecommendation) => void) => () => void

  // ===== Agent 会话管理相关 =====

  /** 获取 Agent 会话列表 */
  listAgentSessions: () => Promise<AgentSessionMeta[]>

  /** 创建 Agent 会话 */
  createAgentSession: (title?: string, channelId?: string, workspaceId?: string, agentRuntime?: AgentRuntime) => Promise<AgentSessionMeta>

  /** 获取 Agent 会话 SDKMessage（Phase 4 新格式） */
  getAgentSessionSDKMessages: (id: string) => Promise<SDKMessage[]>

  /** 获取完整会话展示历史，包含可恢复的压缩前原文 */
  getAgentSessionTranscript: (id: string) => Promise<SDKMessage[]>

  /** 更新 Agent 会话标题 */
  updateAgentSessionTitle: (id: string, title: string) => Promise<AgentSessionMeta>

  /** 更新 Agent 会话当前 Project（必须通过工作空间绑定授权；清空 projectId 则关闭项目范围） */
  updateAgentSessionProject: (input: import('@gravitas/shared').UpdateAgentSessionProjectInput) => Promise<AgentSessionMeta>

  /** 切换普通项目对话的渠道与模型，不修改全局设置。 */
  updateProjectSessionModel: (id: string, scope: import('../types/project-archive').ProjectArchiveScope, choice: import('../types/agent-runtime-channels').ModelChoice) => Promise<AgentSessionMeta>

  /** 更新 Agent 会话 Runtime */
  updateSessionAgentRuntime: (sessionId: string, runtime: AgentRuntime) => Promise<AgentSessionMeta>

  /** 删除 Agent 会话 */
  deleteAgentSession: (id: string) => Promise<void>

  /** 迁移 Chat 对话记录到 Agent 会话 */
  migrateChatToAgent: (conversationId: string, agentSessionId: string) => Promise<void>

  /** 切换 Agent 会话置顶状态 */
  togglePinAgentSession: (id: string) => Promise<AgentSessionMeta>

  /** 切换 Agent 会话手动工作中状态 */
  toggleManualWorkingAgentSession: (id: string) => Promise<AgentSessionMeta>

  /** 切换 Agent 会话归档状态 */
  toggleArchiveAgentSession: (id: string, restore?: import('../types/project-archive').ProjectArchiveScope) => Promise<AgentSessionMeta>

  /** 搜索 Agent 会话消息内容 */
  searchAgentSessionMessages: (query: string) => Promise<AgentMessageSearchResult[]>

  /** 搜索当前工作区可引用的 Agent 会话 */
  searchAgentSessionReferences: (input: AgentSessionReferenceSearchInput) => Promise<AgentSessionReferenceSearchResult[]>

  /** 迁移 Agent 会话到另一个工作区 */
  moveAgentSessionToWorkspace: (input: MoveSessionToWorkspaceInput) => Promise<AgentSessionMeta>

  /** 分叉 Agent 会话 */
  forkAgentSession: (input: ForkSessionInput) => Promise<AgentSessionMeta>

  /** 快照回退（同一会话内回退到指定点，恢复文件 + 截断对话） */
  rewindSession: (input: RewindSessionInput) => Promise<RewindSessionResult>

  /** 获取会话关联的 Goal */
  listAgentGoals: (sessionId: string) => Promise<import('@gravitas/shared').AgentGoal[]>
  /** 暂停、恢复、标记阻塞或取消 Goal */
  updateAgentGoalStatus: (input: import('@gravitas/shared').UpdateAgentGoalStatusInput) => Promise<import('@gravitas/shared').AgentGoal>

  /** 绑定 Goal 完成门禁（固定基线验证）；基线省略时取仓库当前 HEAD */
  bindAgentGoalGate: (input: import('@gravitas/shared').BindAgentGoalGateInput) => Promise<import('@gravitas/shared').AgentGoal>

  /** 生成 Agent 会话标题 */
  generateAgentTitle: (input: AgentGenerateTitleInput) => Promise<string | null>

  /** 发送 Agent 消息 */
  sendAgentMessage: (input: AgentSendInput) => Promise<void>

  /** 中止 Agent 执行 */
  stopAgent: (sessionId: string) => Promise<void>
  /** 读取当前会话的 Web Bridge 状态 */
  getWebBridgeStatus: (sessionId: string) => Promise<{ active: boolean; mode?: 'managed' | 'chrome-cdp'; url?: string; accessibilityAvailable: boolean }>
  /** 关闭当前会话的 Web Bridge */
  stopWebBridge: (sessionId: string) => Promise<void>
  /** 紧急关闭全部受管 Web Bridge 会话 */
  stopAllWebBridges: () => Promise<number>
  /** 读取 Computer Use 平台能力 */
  getComputerUseCapabilities: () => Promise<{ platform: string; screenshot: boolean; input: boolean; frontmostWindow: boolean; message: string }>
  /** 读取 Computer Use 系统授权状态 */
  getComputerUseStatus: () => Promise<{ supported: boolean; accessibility: boolean; screenRecording: boolean; message: string }>
  /** 请求 Computer Use 所需系统授权 */
  requestComputerUsePermissions: () => Promise<{ supported: boolean; accessibility: boolean; screenRecording: boolean; message: string }>
  /** 读取宿主 Computer Use 分档配置 */
  getComputerUseSettings: () => Promise<{ enabled: boolean; readOnlyOnly: boolean }>
  /** 写入宿主 Computer Use 分档配置 */
  setComputerUseSettings: (updates: { enabled?: boolean; readOnlyOnly?: boolean }) => Promise<{ enabled: boolean; readOnlyOnly: boolean }>
  /** 查询本地 Web Bridge / Computer Use 审计（不会上传） */
  listAgentAuditEvents: (query?: AgentAuditQuery) => Promise<AgentAuditEvent[]>
  /** 查询仍被重试门禁拦截的本地未知动作摘要，不含参数或错误详情 */
  listPendingUnknownActionsForReview: () => Promise<PendingUnknownActionSummary[]>
  /** 查询会话运行 span（瀑布图数据源；仅本机 JSONL） */
  listAgentSpans: (query?: AgentSpanQuery) => Promise<RuntimeSpan[]>
  checkAgentWork: (input: WorkCheckRequest) => Promise<WorkCheckResult>
  listAgentTraces: (sessionId: string) => Promise<AgentTraceList>
  authorizeNextAgentTrace: (sessionId: string) => Promise<number | null>
  exportAgentTraceOriginal: (sessionId: string, traceId: string, callId: string) => Promise<boolean>
  getAgentTraceReview: (sessionId: string, traceId: string) => Promise<TraceReviewEvidence>
  saveAgentTraceReview: (sessionId: string, traceId: string, input: TraceReviewInput) => Promise<TraceReviewReceipt | null>
  /** 将当前筛选结果导出为用户选择位置的 JSONL */
  exportAgentAuditEvents: (query?: AgentAuditQuery) => Promise<{ canceled: boolean; count: number }>
  /** 查询仅含元数据的本机上下文压缩指标 */
  getContextCompactionMetrics: () => Promise<ContextCompactionMetrics>
  /** 创建配置快照 */
  createWorkspaceSnapshot: (workspaceSlug: string, input?: import('@gravitas/shared').CreateWorkspaceSnapshotInput) => Promise<import('@gravitas/shared').WorkspaceConfigSnapshot>
  /** 列出工作区快照 */
  listWorkspaceSnapshots: (workspaceSlug: string) => Promise<import('@gravitas/shared').WorkspaceConfigSnapshot[]>
  /** 获取指定快照 */
  getWorkspaceSnapshot: (workspaceSlug: string, snapshotId: string) => Promise<import('@gravitas/shared').WorkspaceConfigSnapshot | null>
  /** 恢复快照 */
  restoreWorkspaceSnapshot: (workspaceSlug: string, snapshotId: string) => Promise<import('@gravitas/shared').RestoreSnapshotResult>
  /** 删除快照 */
  deleteWorkspaceSnapshot: (workspaceSlug: string, snapshotId: string) => Promise<boolean>
  /** 查询本地定时任务与运行记录 */
  listProactiveSchedules: () => Promise<ProactiveSchedule[]>
  listProactiveRuns: () => Promise<ProactiveTaskRun[]>
  /** 用户明确创建、暂停、恢复、删除或手动运行定时任务 */
  createProactiveSchedule: (input: CreateProactiveScheduleInput) => Promise<ProactiveSchedule>
  updateProactiveSchedule: (scheduleId: string, input: UpdateProactiveScheduleInput) => Promise<ProactiveSchedule>
  setProactiveScheduleEnabled: (scheduleId: string, enabled: boolean) => Promise<ProactiveSchedule>
  deleteProactiveSchedule: (scheduleId: string) => Promise<void>
  runProactiveSchedule: (scheduleId: string) => Promise<ProactiveTaskRun>

  // ===== Workflow Mode =====

  listWorkflowDefinitions: () => Promise<import('@gravitas/shared').WorkflowDefinition[]>
  getWorkflowDefinition: (workflowId: string) => Promise<import('@gravitas/shared').WorkflowDefinition | null>
  saveWorkflowDefinition: (input: unknown) => Promise<import('@gravitas/shared').WorkflowDefinition>
  deleteWorkflowDefinition: (workflowId: string) => Promise<{ deleted: boolean; reason?: string }>
  exportWorkflowDefinition: (workflowId: string) => Promise<import('@gravitas/shared').WorkflowExportFile>
  importWorkflowDefinition: (input: import('@gravitas/shared').WorkflowImportInput) => Promise<import('@gravitas/shared').WorkflowDefinition>
  listWorkflowTemplates: () => Promise<import('@gravitas/shared').WorkflowTemplate[]>
  publishWorkflowTemplate: (workflowId: string, input: import('@gravitas/shared').WorkflowTemplatePublishInput) => Promise<import('@gravitas/shared').WorkflowTemplate>
  deleteWorkflowTemplate: (templateId: string) => Promise<void>
  installWorkflowTemplate: (input: { templateId: string; workspaceId: string; workflowId?: string }) => Promise<import('@gravitas/shared').WorkflowDefinition>
  installWorkflowTemplateBatch: (input: { templateId: string; workspaceIds: string[] }) => Promise<import('@gravitas/shared').WorkflowTemplateBatchInstallResult>
  upgradeWorkflowTemplate: (workflowId: string) => Promise<import('@gravitas/shared').WorkflowDefinition>
  previewWorkflowTemplateUpgrade: (workflowId: string) => Promise<NonNullable<import('@gravitas/shared').WorkflowTemplateInstallation['pendingUpgrade']>>
  rollbackWorkflowTemplate: (workflowId: string) => Promise<import('@gravitas/shared').WorkflowDefinition>
  exportWorkflowDefinitionFile: (workflowId: string) => Promise<boolean>
  importWorkflowDefinitionFile: (workspaceId: string) => Promise<import('@gravitas/shared').WorkflowDefinition | null>
  resolveWorkflowSideEffect: (input: { workflowId: string; runId: string; nodeId: string; action: 'confirm' | 'retry' | 'compensate' | 'abandon' }) => Promise<import('@gravitas/shared').WorkflowRun>
  publishWorkflowDefinition: (workflowId: string, input: import('@gravitas/shared').WorkflowPublishInput) => Promise<import('@gravitas/shared').WorkflowDefinition>
  createWorkflowRun: (workflowId: string, input: Record<string, unknown>, trigger?: import('@gravitas/shared').WorkflowTriggerKind) => Promise<import('@gravitas/shared').WorkflowRun>
  getWorkflowRun: (workflowId: string, runId: string) => Promise<import('@gravitas/shared').WorkflowRun | null>
  listWorkflowRuns: (workflowId: string) => Promise<import('@gravitas/shared').WorkflowRun[]>
  simulateWorkflowRun: (workflowId: string, runId: string) => Promise<import('../main/lib/workflow-simulation-service').WorkflowSimulationResult>
  listWorkflowRunEvents: (workflowId: string, runId: string) => Promise<import('@gravitas/shared').WorkflowRunEvent[]>
  executeWorkflowAgentNode: (input: { workflowId: string; runId: string; nodeId: string; channelId: string; modelId?: string }) => Promise<import('@gravitas/shared').WorkflowRun>
  executeWorkflowDeterministicNode: (input: { workflowId: string; runId: string; nodeId: string }) => Promise<import('@gravitas/shared').WorkflowRun>
  executeWorkflowRun: (input: { workflowId: string; runId: string; channelId: string; modelId?: string }) => Promise<import('@gravitas/shared').WorkflowRun>
  resolveWorkflowApproval: (input: { workflowId: string; runId: string; approvalId: string; decision: { approved: boolean; comment?: string; editedOutput?: Record<string, unknown> } }) => Promise<import('@gravitas/shared').WorkflowRun>
  cancelWorkflowRun: (workflowId: string, runId: string) => Promise<import('@gravitas/shared').WorkflowRun>
  stopWorkflowRun: (workflowId: string, runId: string) => Promise<{ stopped: boolean; message?: string }>
  proposeWorkflowPatches: (input: { definition: import('@gravitas/shared').WorkflowDefinition; instruction: string; channelId: string; modelId?: string }) => Promise<import('@gravitas/shared').WorkflowPatchProposal>
  getWorkflowIdentityDirectory: () => Promise<import('@gravitas/shared').WorkflowIdentityDirectory>
  saveWorkflowIdentityDirectory: (directory: import('@gravitas/shared').WorkflowIdentityDirectory) => Promise<import('@gravitas/shared').WorkflowIdentityDirectory>
  triggerWorkflowEvent: (input: { eventName: string; payload: Record<string, unknown> }) => Promise<import('@gravitas/shared').WorkflowRun[]>

  // ===== Agent 队列消息 =====

  /** 流式追加发送 Agent 消息（Agent 运行中） */
  queueAgentMessage: (input: AgentQueueMessageInput) => Promise<string>

  /** 撤回排队中的 Agent 消息（未开始执行前移除） */
  cancelQueuedAgentMessage: (sessionId: string, queueId: string) => Promise<boolean>

  /** 立即执行排队中的 Agent 消息（插队到队首并打断当前生成） */
  promoteQueuedAgentMessage: (sessionId: string, queueId: string) => Promise<boolean>

  /** 监听 Agent 发送队列状态变化 */
  onAgentQueueMessageStatus: (callback: (event: AgentQueueStateEvent) => void) => () => void

  /** 手动创建多个并行协作子会话（侧栏父子树面板） */
  createCollabDelegations: (input: CreateCollabDelegationsInput) => Promise<CreateCollabDelegationsResult>

  /** 用模型自动拆主干任务为子任务并并行创建协作子会话 */
  splitAndCreateCollabDelegations: (input: SplitAndCreateCollabInput) => Promise<CreateCollabDelegationsResult>

  // ===== Agent 后台任务管理 =====

  /** 获取任务输出 */
  getTaskOutput: (input: GetTaskOutputInput) => Promise<GetTaskOutputResult>

  /** 停止任务 */
  stopTask: (input: StopTaskInput) => Promise<void>

  // ===== Agent 工作区管理相关 =====

  /** 获取 Agent 工作区列表 */
  listAgentWorkspaces: () => Promise<AgentWorkspace[]>

  /** 创建 Agent 工作区 */
  createAgentWorkspace: (name: string, rootPath?: string) => Promise<AgentWorkspace>

  /** 更新 Agent 工作区 */
  updateAgentWorkspace: (id: string, updates: { name: string; pinned?: boolean }) => Promise<AgentWorkspace>

  /** 切换 Agent 工作区星标状态 */
  togglePinAgentWorkspace: (id: string) => Promise<AgentWorkspace>

  /** 删除 Agent 工作区 */
  deleteAgentWorkspace: (id: string) => Promise<void>

  /** 重排工作区顺序 */
  reorderAgentWorkspaces: (orderedIds: string[]) => Promise<AgentWorkspace[]>

  // ===== 工作区能力（MCP + Skill） =====

  /** 获取工作区能力摘要 */
  getWorkspaceCapabilities: (workspaceSlug: string) => Promise<WorkspaceCapabilities>

  /** 获取工作区 MCP 配置 */
  getWorkspaceMcpConfig: (workspaceSlug: string) => Promise<WorkspaceMcpConfig>

  /** 保存工作区 MCP 配置 */
  saveWorkspaceMcpConfig: (workspaceSlug: string, config: WorkspaceMcpConfig) => Promise<void>

  /** 本地检查 MCP 配置 */
  testMcpServer: (name: string, entry: import('@gravitas/shared').McpServerEntry) => Promise<{ success: boolean; message: string }>

  connectMcpServer: (workspaceSlug: string, name: string) => Promise<import('@gravitas/shared').McpConnectionResult>

  /** 获取工作区 Skill 列表（含活跃和不活跃） */
  getWorkspaceSkills: (workspaceSlug: string) => Promise<SkillMeta[]>

  /** 获取工作区 Skills 目录绝对路径 */
  getWorkspaceSkillsDir: (workspaceSlug: string) => Promise<string>

  /** 删除工作区 Skill */
  deleteWorkspaceSkill: (workspaceSlug: string, skillSlug: string) => Promise<void>

  /** 切换工作区 Skill 启用/禁用 */
  toggleWorkspaceSkill: (workspaceSlug: string, skillSlug: string, enabled: boolean) => Promise<void>

  /** 批量切换一个 Skill Set；传入当前分组的 Skill slugs */
  toggleSkillSet: (workspaceSlug: string, skillSlugs: string[], enabled: boolean) => Promise<string[]>

  /** 获取 Skills 集市目录 */
  getSkillMarketplace: (workspaceSlug: string) => Promise<SkillMarketplaceItem[]>

  /** 从 Skills 集市安装或更新 Skill */
  installMarketplaceSkill: (workspaceSlug: string, source: { source: "builtin" | "workspace" | "personal" | "claude"; sourceWorkspaceSlug?: string; sourceRelativePath?: string }, skillSlug: string) => Promise<SkillMeta>

  /** 获取其他工作区的 Skill 列表 */
  getOtherWorkspaceSkills: (currentSlug: string) => Promise<OtherWorkspaceSkillsGroup[]>

  /** 从其他工作区导入 Skill */
  importSkillFromWorkspace: (targetSlug: string, sourceSlug: string, skillSlug: string) => Promise<SkillMeta>
  /** Port 外部 skill 到工作区（含安全审计） */
  portSkill: (workspaceSlug: string, spec: string, opts?: PortSkillOptions) => Promise<PortSkillResult>

  /** 从源工作区同步更新已导入的 Skill */
  updateSkillFromSource: (targetSlug: string, skillSlug: string) => Promise<SkillMeta>
  /** 团队 Skills 目录：汇总从别处导入的 Skill + 待同步数 */
  listTeamSkillUpstreams: () => Promise<{ groups: import('@gravitas/shared').TeamSkillUpstream[]; pending: number }>
  /** 团队 Skills 目录：一键同步所有过期导入 */
  syncTeamSkillUpdates: () => Promise<{ updated: string[]; failed: string[]; errors: string[] }>
  /** 工作区文件共享事件流（PH2-A） */
  listFileEvents: (query?: import('@gravitas/shared').FileEventQuery) => Promise<import('@gravitas/shared').WorkspaceFileEvent[]>
  /** Todo 事件流（PH2-A） */
  listTodoEvents: (query?: import('@gravitas/shared').TodoEventQuery) => Promise<import('@gravitas/shared').TodoEvent[]>
  /** 团队档案（PH2-A） */
  getTeamProfile: (workspaceSlug: string) => Promise<import('@gravitas/shared').TeamProfile>
  updateTeamProfile: (workspaceSlug: string, patch: import('@gravitas/shared').TeamProfilePatch) => Promise<import('@gravitas/shared').TeamProfile>
  /** 团队收件箱（PH2-C） */
  listMailbox: () => Promise<import('@gravitas/shared').MailboxItem[]>
  countMailboxPending: () => Promise<number>
  /** 费用审计（PH2-C） */
  runCostAudit: (input?: import('@gravitas/shared').CostAuditInput) => Promise<{ report: import('@gravitas/shared').CostAuditReport; text: string }>
  /** Context Hub 工作图（PH2-D） */
  getContextGraph: (entityType: import('@gravitas/shared').ContextEntityType, entityId: string) => Promise<{ graph: import('@gravitas/shared').ContextGraph; text: string } | null>
  /** 凭据统一治理（PH2-D） */
  listCredentialRegistry: () => Promise<{ registry: import('@gravitas/shared').CredentialRegistry; text: string }>
  /** Agent 互调请求（PH2-F） */
  sendAgentInvoke: (fromMemberId: string, toMemberId: string, task: string) => Promise<import('@gravitas/shared').AgentInvokeRequest>
  listAgentInvokes: (toMemberId: string, status?: import('@gravitas/shared').InvokeRequestStatus) => Promise<import('@gravitas/shared').AgentInvokeRequest[]>
  respondAgentInvoke: (id: string, status: import('@gravitas/shared').InvokeRequestStatus, result?: string) => Promise<import('@gravitas/shared').AgentInvokeRequest | null>

  /** 读取 SKILL.md 全文内容 */
  readSkillContent: (workspaceSlug: string, skillSlug: string) => Promise<string>

  /** 写入 SKILL.md 全文内容 */
  writeSkillContent: (workspaceSlug: string, skillSlug: string, content: string) => Promise<void>

  /** 列出 Skill 目录下的子文件树（不含 SKILL.md） */
  listSkillFiles: (workspaceSlug: string, skillSlug: string) => Promise<import('@gravitas/shared').SkillFileNode[]>

  /** 读取 Skill 目录下的子文件内容 */
  readSkillFile: (workspaceSlug: string, skillSlug: string, relativePath: string) => Promise<import('@gravitas/shared').SkillFileContent>

  /** 写入 Skill 目录下的子文件内容（文本） */
  writeSkillFile: (workspaceSlug: string, skillSlug: string, relativePath: string, content: string) => Promise<void>

  /** 在 Skill 目录下创建文件或目录 */
  createSkillEntry: (workspaceSlug: string, skillSlug: string, relativePath: string, type: 'file' | 'directory') => Promise<void>

  /** 删除 Skill 目录下的文件或目录 */
  deleteSkillEntry: (workspaceSlug: string, skillSlug: string, relativePath: string) => Promise<void>

  /** 重命名/移动 Skill 目录下的文件或目录 */
  renameSkillEntry: (workspaceSlug: string, skillSlug: string, fromRelative: string, toRelative: string) => Promise<void>

  /** 订阅 Agent 流式事件（返回清理函数） */
  onAgentStreamEvent: (callback: (event: AgentStreamEvent) => void) => () => void

  /** 订阅 Agent 流式完成事件 */
  onAgentStreamComplete: (callback: (data: AgentStreamCompletePayload) => void) => () => void

  /** 订阅 Agent 流式错误事件 */
  onAgentStreamError: (callback: (data: { sessionId: string; error: string }) => void) => () => void

  /** 订阅 Agent 标题自动更新事件 */
  onAgentTitleUpdated: (callback: (data: { sessionId: string; title: string }) => void) => () => void

  /** 订阅 MCP OAuth 授权完成事件 */
  onMcpAuthResolved: (callback: (data: import('@gravitas/shared').McpAuthResolution) => void) => () => void

  // ===== Agent 权限系统 =====

  /** 响应权限请求 */
  respondPermission: (response: PermissionResponse) => Promise<void>

  /** 热切换指定会话的权限模式（运行中生效，仅影响该 session） */
  updateSessionPermissionMode: (sessionId: string, mode: PromaPermissionMode) => Promise<void>

  /** 列出受保护验证器配置（含损坏标记） */
  verifierList: () => Promise<import('@gravitas/shared').VerifierSummary[]>

  /** 保存受保护验证器配置（递增修订；旧 Goal 需重建） */
  verifierSave: (input: import('@gravitas/shared').SaveVerifierInput) => Promise<import('@gravitas/shared').VerifierSummary>

  /** 获取全局记忆配置 */
  getMemoryConfig: () => Promise<MemoryConfig>

  /** 保存全局记忆配置 */
  setMemoryConfig: (config: MemoryConfig) => Promise<void>

  /** 测试记忆连接 */
  testMemoryConnection: () => Promise<{ success: boolean; message: string }>

  // ===== Chat 工具管理 =====

  /** 获取所有工具信息 */
  getChatTools: () => Promise<ChatToolInfo[]>

  /** 获取工具凭据 */
  getChatToolCredentials: (toolId: string) => Promise<Record<string, string>>

  /** 更新工具开关状态 */
  updateChatToolState: (toolId: string, state: ChatToolState) => Promise<void>

  /** 更新工具凭据 */
  updateChatToolCredentials: (toolId: string, credentials: Record<string, string>) => Promise<void>

  /** 创建自定义工具 */
  createCustomChatTool: (meta: ChatToolMeta) => Promise<void>

  /** 删除自定义工具 */
  deleteCustomChatTool: (toolId: string) => Promise<void>

  /** 监听自定义工具配置变更 */
  onCustomToolChanged: (callback: () => void) => () => void

  /** 测试工具连接 */
  testChatTool: (toolId: string) => Promise<{ success: boolean; message: string }>

  // ===== AskUserQuestion 交互式问答 =====

  /** 响应 AskUser 请求 */
  respondAskUser: (response: AskUserResponse) => Promise<void>

  // ===== ExitPlanMode 计划审批 =====

  /** 响应 ExitPlanMode 请求 */
  respondExitPlanMode: (response: ExitPlanModeResponse) => Promise<void>

  /** 获取所有待处理的交互请求快照（渲染进程重载后恢复状态） */
  getPendingRequests: () => Promise<PendingRequestsSnapshot>

  /** 获取跨会话持久化 Allowlist（设置页展示） */
  getAgentAllowlist: () => Promise<AgentAllowlist>

  /** 移除一条跨会话持久化 Allowlist 记录（工具名或命令族） */
  removeAgentAllowlistEntry: (entry: string) => Promise<AgentAllowlist>

  /** 跑一次 Benchmark Baseline 评测 */
  runEvalBaseline: (benchmarkId: string) => Promise<EvalBaselineSummary>

  /** 订阅 Baseline Case 级进度；返回取消订阅函数。 */
  onEvalProgress: (callback: (event: { benchmarkId: string; caseId: string; phase: 'case_start' | 'case_complete'; completedCases: number; totalCases: number; score?: number }) => void) => () => void

  /** 跑一次 Benchmark Improve 优化闭环 */
  runEvalImprove: (benchmarkId: string) => Promise<EvalImproveSummary>

  /** 采纳写回：给内置 sub-agent 持久化 prompt 覆盖 */
  adoptEvalPrompt: (agentId: string, prompt: string) => Promise<AdoptPromptResult>

  /** 清除内置 sub-agent 的持久化覆盖 */
  clearEvalPrompt: (agentId: string) => Promise<AdoptPromptResult>

  /** 列出所有内置 sub-agent 的持久化覆盖 */
  listEvalPrompts: () => Promise<Record<string, { prompt?: string }>>

  /** 列出所有已创建的 Benchmark */
  listEvalBenchmarks: () => Promise<Array<EvalBenchmarkSummary>>

  /** 读取某个 Benchmark 的配置 + scoreboard */
  getEvalBenchmark: (benchmarkId: string) => Promise<EvalBenchmarkDetail | null>

  /** 创建一个 Benchmark（含 Cases） */
  createEvalBenchmark: (input: EvalCreateBenchmarkRequest) => Promise<{ ok: boolean; error?: string; benchmarkId?: string }>

  /** 列出所有预置 Benchmark 模板 */
  listEvalTemplates: () => Promise<Array<{ id: string; title: string; description: string; targetAgentId: string }>>

  /** 从预置模板创建 Benchmark */
  createEvalBenchmarkFromTemplate: (templateId: string, judgeRuntime?: { provider: string; modelId: string; channelId?: string }) => Promise<{ ok: boolean; error?: string; benchmarkId?: string }>

  /** 估算 Baseline 成本 */
  estimateBaselineCost: (benchmarkId: string) => Promise<{ totalUsd: number; inputTokens: number; outputTokens: number; callCount: number; hasPricing: boolean; pricing?: { input: number; output: number }; fallbackUsd?: number } | null>

  /** 估算 Improve 成本 */
  estimateImproveCost: (benchmarkId: string, maxRounds?: number) => Promise<{ totalUsd: number; inputTokens: number; outputTokens: number; callCount: number; hasPricing: boolean; pricing?: { input: number; output: number }; fallbackUsd?: number } | null>

  /** 获取 benchmark 自动评测配置 */
  getBenchmarkAutoSchedule: (benchmarkId: string) => Promise<{ benchmarkId: string; enabled: boolean; intervalDays: number; lastRunAt?: string; nextRunAt?: string; proactiveScheduleId?: string }>

  /** 更新 benchmark 自动评测配置 */
  setBenchmarkAutoSchedule: (benchmarkId: string, enabled: boolean, intervalDays?: number) => Promise<{ benchmarkId: string; enabled: boolean; intervalDays: number; lastRunAt?: string; nextRunAt?: string; proactiveScheduleId?: string }>

  /** 列出所有自动评测配置 */
  listBenchmarkAutoSchedules: () => Promise<Array<{ benchmarkId: string; enabled: boolean; intervalDays: number; lastRunAt?: string; nextRunAt?: string; proactiveScheduleId?: string }>>

  // ===== Agent 附件 =====

  /** 保存文件到 Agent session 工作目录 */
  saveFilesToAgentSession: (input: AgentSaveFilesInput) => Promise<AgentSavedFile[]>

  /** 保存文件到工作区文件目录 */
  saveFilesToWorkspaceFiles: (input: AgentSaveWorkspaceFilesInput) => Promise<AgentSavedFile[]>

  /** 获取工作区文件目录路径 */
  getWorkspaceFilesPath: (workspaceSlug: string) => Promise<string>

  /** 打开文件夹选择对话框 */
  openFolderDialog: () => Promise<{ path: string; name: string } | null>

  /** 附加外部目录到 Agent 会话 */
  attachDirectory: (input: AgentAttachDirectoryInput) => Promise<string[]>

  /** 移除会话的附加目录 */
  detachDirectory: (input: AgentAttachDirectoryInput) => Promise<string[]>

  /** 附加外部文件到 Agent 会话 */
  attachFile: (input: AgentAttachFileInput) => Promise<string[]>

  /** 移除会话的附加文件 */
  detachFile: (input: AgentAttachFileInput) => Promise<string[]>

  /** 附加外部目录到工作区（所有会话可访问） */
  attachWorkspaceDirectory: (input: WorkspaceAttachDirectoryInput) => Promise<string[]>

  /** 移除工作区的附加目录 */
  detachWorkspaceDirectory: (input: WorkspaceAttachDirectoryInput) => Promise<string[]>

  /** 附加外部文件到工作区（所有会话可访问） */
  attachWorkspaceFile: (input: WorkspaceAttachFileInput) => Promise<string[]>

  /** 移除工作区的附加文件 */
  detachWorkspaceFile: (input: WorkspaceAttachFileInput) => Promise<string[]>

  /** 获取工作区附加目录列表 */
  getWorkspaceDirectories: (workspaceSlug: string) => Promise<string[]>

  /** 获取工作区附加文件列表 */
  getWorkspaceAttachedFiles: (workspaceSlug: string) => Promise<string[]>

  // ===== Agent 文件系统操作 =====

  /** 获取 session 工作路径 */
  getAgentSessionPath: (workspaceId: string, sessionId: string) => Promise<string | null>

  /** 列出目录内容 */
  listDirectory: (dirPath: string) => Promise<FileEntry[]>

  /** 删除文件/目录 */
  deleteFile: (filePath: string) => Promise<void>

  /** 用系统默认应用打开文件 */
  openFile: (filePath: string) => Promise<void>

  /** 将剪贴板文本写入临时预览文件并返回绝对路径 */
  writeClipboardPreview: (filename: string, content: string) => Promise<string>

  /** 用系统默认应用打开任意文件（无工作区限制） */
  systemOpenFile: (filePath: string, appName?: string, access?: import('@gravitas/shared').FileAccessOptions) => Promise<void>

  /** 扫描系统中可用的编辑器应用（仅 macOS） */
  scanEditors: () => Promise<import('@gravitas/shared').EditorApp[]>

  /** 在系统文件管理器中显示文件 */
  showInFolder: (filePath: string) => Promise<void>

  /** 解析文件路径并读取内容（供内联预览使用） */
  resolveAndReadFile: (filePath: string, access?: import('@gravitas/shared').FileAccessOptions) => Promise<{ resolvedPath: string; content: string } | null>

  /** 写入文本文件（供 Markdown 内联编辑使用） */
  writeTextFile: (filePath: string, content: string, access?: import('@gravitas/shared').FileAccessOptions) => Promise<boolean>

  /** 仅解析文件路径（供 PDF/图片等用 file:// 加载） */
  resolveFilePath: (filePath: string, access?: import('@gravitas/shared').FileAccessOptions) => Promise<import('@gravitas/shared').ResolvedFileUrl | null>

  /** 解析 HTML 文件的受管内联预览 URL（iframe 渲染） */
  resolveHtmlPreviewPath: (filePath: string, access?: import('@gravitas/shared').FileAccessOptions) => Promise<import('@gravitas/shared').ResolvedFileUrl | null>

  /** 为内联 PDF 预览生成临时 HTML 文件，返回文件路径 */
  preparePdfPreview: (filePath: string, access?: import('@gravitas/shared').FileAccessOptions) => Promise<{ tmpHtmlUrl: string } | null>

  /** 读取文件为 base64（带路径校验，供内联图片预览等） */
  readBinaryBase64: (filePath: string, access?: import('@gravitas/shared').FileAccessOptions, maxSize?: number) => Promise<string | null>

  /** DOCX 转 HTML（内联预览） */
  docxToHtml: (filePath: string, access?: import('@gravitas/shared').FileAccessOptions) => Promise<{ resolvedPath: string; html: string } | null>

  /** XLSX/PPTX 转 HTML（内联预览） */
  officeToHtml: (filePath: string, access?: import('@gravitas/shared').FileAccessOptions) => Promise<import('@gravitas/shared').OfficePreviewResult | null>

  /** 截图导出：将 HTML 渲染为 PNG 并复制到剪贴板或保存文件 */
  screenshotCapture: (input: { html: string; isDark: boolean; width?: number; mode: 'clipboard' | 'file'; css?: string; themeClass?: string }) => Promise<{ success: boolean; message: string; filePath?: string }>

  /** 重命名文件/目录 */
  renameFile: (filePath: string, newName: string) => Promise<void>

  /** 移动文件/目录到目标目录 */
  moveFile: (filePath: string, targetDir: string) => Promise<void>

  /** 列出附加目录内容 */
  listAttachedDirectory: (dirPath: string, access?: import('@gravitas/shared').FileAccessOptions) => Promise<FileEntry[]>

  /** 读取附加目录文件内容为 base64（限制在已附加目录范围内） */
  readAttachedFile: (filePath: string, sessionId?: string, workspaceSlug?: string) => Promise<string>

  /** 在文件管理器中显示附加目录文件 */
  showAttachedInFolder: (filePath: string, access?: import('@gravitas/shared').FileAccessOptions) => Promise<void>

  /** 重命名附加目录文件/目录（无工作区路径限制） */
  renameAttachedFile: (filePath: string, newName: string, access?: import('@gravitas/shared').FileAccessOptions) => Promise<void>

  /** 移动附加目录文件/目录（无工作区路径限制） */
  moveAttachedFile: (filePath: string, targetDir: string, access?: import('@gravitas/shared').FileAccessOptions) => Promise<void>

  /** 检查路径类型（文件 or 目录），用于拖拽检测 */
  checkPathsType: (paths: string[]) => Promise<{ directories: string[]; files: string[] }>

  /** 获取拖拽文件的本地路径（替代已废弃的 File.path） */
  getPathForFile: (file: File) => string

  /** 搜索工作区文件（用于 @ 引用，支持附加目录） */
  searchWorkspaceFiles: (rootPath: string, query: string, limit?: number, additionalPaths?: string[], sessionPaths?: string[]) => Promise<FileSearchResult>

  // ===== 系统提示词管理 =====

  /** 获取系统提示词配置 */
  getHarnessPolicyState: () => Promise<HarnessPolicyState>
  setHarnessSchedulingOnRestart: (parallel: boolean) => Promise<void>
  getSystemPromptConfig: () => Promise<SystemPromptConfig>

  /** 创建提示词 */
  createSystemPrompt: (input: SystemPromptCreateInput) => Promise<SystemPrompt>

  /** 更新提示词 */
  updateSystemPrompt: (id: string, input: SystemPromptUpdateInput) => Promise<SystemPrompt>

  /** 删除提示词 */
  deleteSystemPrompt: (id: string) => Promise<void>

  /** 更新追加日期时间和用户名开关 */
  updateAppendSetting: (enabled: boolean) => Promise<void>

  /** 设置默认提示词 */
  setDefaultPrompt: (id: string | null) => Promise<void>

  // ===== 自动更新 =====

  /** 更新 API */
  updater?: {
    checkForUpdates: () => Promise<void>
    getStatus: () => Promise<{
      status: 'idle' | 'checking' | 'available' | 'downloading' | 'downloaded' | 'not-available' | 'error'
      version?: string
      releaseNotes?: string
      progress?: { percent: number; transferred: number; total: number; bytesPerSecond: number }
      error?: string
    }>
    onStatusChanged: (callback: (status: {
      status: 'idle' | 'checking' | 'available' | 'downloading' | 'downloaded' | 'not-available' | 'error'
      version?: string
      releaseNotes?: string
      progress?: { percent: number; transferred: number; total: number; bytesPerSecond: number }
      error?: string
    }) => void) => () => void
    quitAndInstall: () => Promise<void>
  }

  // GitHub Release
  getLatestRelease: () => Promise<GitHubRelease | null>
  listReleases: (options?: GitHubReleaseListOptions) => Promise<GitHubRelease[]>
  getReleaseByTag: (tag: string) => Promise<GitHubRelease | null>

  // 工作区文件变化通知
  onCapabilitiesChanged: (callback: () => void) => () => void
  onWorkspaceFilesChanged: (callback: () => void) => () => void

  // ===== 飞书集成 =====

  /** 获取飞书配置 */
  getFeishuConfig: () => Promise<FeishuConfig>
  /** 获取解密后的 App Secret */
  getDecryptedFeishuSecret: () => Promise<string>
  /** 保存飞书配置（appSecret 为明文） */
  saveFeishuConfig: (input: FeishuConfigInput) => Promise<FeishuConfig>
  /** 测试飞书连接 */
  testFeishuConnection: (appId: string, appSecret: string) => Promise<FeishuTestResult>
  /** 启动飞书 Bridge */
  startFeishuBridge: () => Promise<void>
  /** 停止飞书 Bridge */
  stopFeishuBridge: () => Promise<void>
  /** 获取飞书 Bridge 状态 */
  getFeishuStatus: () => Promise<FeishuBridgeState>
  /** 获取活跃绑定列表 */
  listFeishuBindings: () => Promise<FeishuChatBinding[]>
  /** 更新绑定（修改工作区/会话） */
  updateFeishuBinding: (input: FeishuUpdateBindingInput) => Promise<FeishuChatBinding | null>
  /** 移除绑定 */
  removeFeishuBinding: (chatId: string) => Promise<boolean>
  /** 上报用户在场状态 */
  reportFeishuPresence: (report: FeishuPresenceReport) => Promise<void>
  /** 设置会话通知模式 */
  setFeishuSessionNotify: (sessionId: string, mode: FeishuNotifyMode) => Promise<void>
  /** 订阅飞书 Bridge 状态变化 */
  onFeishuStatusChanged: (callback: (state: FeishuBridgeState) => void) => () => void
  /** 订阅飞书通知已发送事件 */
  onFeishuNotificationSent: (callback: (payload: FeishuNotificationSentPayload) => void) => () => void

  // ===== 系统通知（P0-3a） =====

  /** 发送系统通知（委托主进程 Electron Notification） */
  sendSystemNotification: (input: import('@gravitas/shared').SystemNotificationInput) => Promise<boolean>
  /** 订阅系统通知点击事件 */
  onSystemNotificationClicked: (callback: (payload: import('@gravitas/shared').SystemNotificationClickedPayload) => void) => () => void
  /** 订阅主进程通知协调器触发提示音 */
  onSystemNotificationPlaySound: (callback: (payload: { soundType: string }) => void) => () => void

  // --- 多 Bot v2 API ---

  /** 获取多 Bot 配置 */
  getFeishuMultiConfig: () => Promise<import('@gravitas/shared').FeishuMultiBotConfig>
  /** 保存单个 Bot 配置 */
  saveFeishuBotConfig: (input: import('@gravitas/shared').FeishuBotConfigInput) => Promise<import('@gravitas/shared').FeishuBotConfig>
  /** 获取单个 Bot 解密后的 App Secret */
  getDecryptedFeishuBotSecret: (botId: string) => Promise<string>
  /** 删除 Bot */
  removeFeishuBot: (botId: string) => Promise<boolean>
  /** 启动单个 Bot */
  startFeishuBot: (botId: string) => Promise<void>
  /** 停止单个 Bot */
  stopFeishuBot: (botId: string) => Promise<void>
  /** 获取多 Bot 状态 */
  getFeishuMultiStatus: () => Promise<import('@gravitas/shared').FeishuMultiBridgeState>
  /** 启动飞书扫码创建（注册）机器人，返回创建的 App ID/Secret */
  startFeishuRegistration: () => Promise<import('@gravitas/shared').FeishuRegisterAppResult>
  /** 取消进行中的飞书扫码注册 */
  cancelFeishuRegistration: () => Promise<void>
  /** 订阅扫码注册二维码事件 */
  onFeishuRegisterQrCode: (callback: (qr: import('@gravitas/shared').FeishuRegisterAppQRCode) => void) => () => void
  /** 订阅扫码注册轮询状态事件 */
  onFeishuRegisterStatus: (callback: (status: import('@gravitas/shared').FeishuRegisterAppStatus) => void) => () => void

  // ===== 钉钉集成 =====

  /** 获取钉钉配置 */
  getDingTalkConfig: () => Promise<DingTalkConfig>
  /** 获取解密后的 Client Secret */
  getDecryptedDingTalkSecret: () => Promise<string>
  /** 保存钉钉配置（clientSecret 为明文） */
  saveDingTalkConfig: (input: DingTalkConfigInput) => Promise<DingTalkConfig>
  /** 测试钉钉连接 */
  testDingTalkConnection: (clientId: string, clientSecret: string) => Promise<DingTalkTestResult>
  /** 启动钉钉 Bridge */
  startDingTalkBridge: () => Promise<void>
  /** 停止钉钉 Bridge */
  stopDingTalkBridge: () => Promise<void>
  /** 获取钉钉 Bridge 状态 */
  getDingTalkStatus: () => Promise<DingTalkBridgeState>
  /** 订阅钉钉 Bridge 状态变化 */
  onDingTalkStatusChanged: (callback: (state: DingTalkBridgeState) => void) => () => void

  // --- 钉钉多 Bot v2 API ---

  /** 获取多 Bot 配置 */
  getDingTalkMultiConfig: () => Promise<import('@gravitas/shared').DingTalkMultiBotConfig>
  /** 保存单个 Bot 配置 */
  saveDingTalkBotConfig: (input: import('@gravitas/shared').DingTalkBotConfigInput) => Promise<import('@gravitas/shared').DingTalkBotConfig>
  /** 获取单个 Bot 解密后的 Client Secret */
  getDecryptedDingTalkBotSecret: (botId: string) => Promise<string>
  /** 删除 Bot */
  removeDingTalkBot: (botId: string) => Promise<boolean>
  /** 启动单个 Bot */
  startDingTalkBot: (botId: string) => Promise<void>
  /** 停止单个 Bot */
  stopDingTalkBot: (botId: string) => Promise<void>
  /** 获取多 Bot 状态 */
  getDingTalkMultiStatus: () => Promise<import('@gravitas/shared').DingTalkMultiBridgeState>

  // ===== 微信集成 =====

  /** 获取微信配置 */
  getWeChatConfig: () => Promise<WeChatConfig>
  /** 开始扫码登录 */
  startWeChatLogin: () => Promise<void>
  /** 登出微信 */
  logoutWeChat: () => Promise<void>
  /** 启动微信 Bridge（用已有凭证） */
  startWeChatBridge: () => Promise<void>
  /** 停止微信 Bridge */
  stopWeChatBridge: () => Promise<void>
  /** 获取微信 Bridge 状态 */
  getWeChatStatus: () => Promise<WeChatBridgeState>
  /** 订阅微信 Bridge 状态变化 */
  onWeChatStatusChanged: (callback: (state: WeChatBridgeState) => void) => () => void

  /** 订阅菜单关闭标签页事件（Cmd+W 被菜单拦截后转发） */
  onMenuCloseTab: (callback: () => void) => () => void
  /** 订阅菜单「专业订阅服务→领域能力包」事件（打开订阅面板） */
  onMenuOpenCapabilities: (callback: () => void) => () => void

  // ===== 快速任务窗口 =====

  /** 提交快速任务 */
  saveQuickTask: (input: QuickTaskOpenSessionData) => Promise<void>
  restoreQuickTasks: () => Promise<QuickTaskOpenSessionData[]>
  submitQuickTask: (input: QuickTaskOpenSessionData) => Promise<void>
  /** 隐藏快速任务窗口 */
  hideQuickTask: () => Promise<void>
  /** 重新注册全局快捷键（设置变更后） */
  reregisterGlobalShortcuts: () => Promise<Record<string, boolean>>
  /** 订阅快速任务窗口聚焦事件 */
  onQuickTaskFocus: (callback: () => void) => () => void
  /** 订阅快速任务打开会话事件（主窗口接收，由渲染进程负责创建会话） */
  onQuickTaskOpenSession: (callback: (data: QuickTaskOpenSessionData) => Promise<string | false>) => () => void

  // ===== 语音输入 =====

  /** 获取语音输入设置 */
  getVoiceDictationSettings: () => Promise<VoiceDictationSettings>
  /** 更新语音输入设置 */
  updateVoiceDictationSettings: (updates: VoiceDictationSettingsUpdate) => Promise<VoiceDictationSettings>
  /** 测试语音输入连接 */
  testVoiceDictationConnection: (updates?: VoiceDictationSettingsUpdate) => Promise<VoiceDictationTestResult>
  /** 唤起或停止语音输入浮窗 */
  toggleVoiceDictation: () => Promise<void>
  /** 开始语音输入会话 */
  startVoiceDictation: (input: VoiceDictationStartInput) => Promise<void>
  /** 发送语音音频分片 */
  sendVoiceDictationAudio: (input: VoiceDictationAudioChunkInput) => Promise<void>
  /** 停止语音输入会话 */
  stopVoiceDictation: (input: VoiceDictationStopInput) => Promise<void>
  /** 取消语音输入会话 */
  cancelVoiceDictation: (input: VoiceDictationStopInput) => Promise<void>
  /** 输出最终语音文本 */
  commitVoiceDictation: (input: VoiceDictationCommitInput) => Promise<VoiceDictationCommitResult>
  /** 隐藏语音输入窗口 */
  hideVoiceDictation: () => Promise<void>
  /** 调整语音输入窗口高度 */
  resizeVoiceDictation: (input: VoiceDictationResizeInput) => Promise<void>
  /** 订阅语音输入窗口显示事件 */
  onVoiceDictationShown: (callback: () => void) => () => void
  /** 订阅语音输入停止请求事件 */
  onVoiceDictationToggleStop: (callback: () => void) => () => void
  /** 订阅语音输入转写事件 */
  onVoiceDictationTranscript: (callback: (event: VoiceDictationTranscriptEvent) => void) => () => void
  /** 订阅语音输入状态事件 */
  onVoiceDictationState: (callback: (event: VoiceDictationStateEvent) => void) => () => void
  /** 订阅主窗口插入语音文本事件 */
  onVoiceDictationInsertText: (callback: (data: { text: string }) => void) => () => void

  /** 检查麦克风权限状态 */
  checkMicrophonePermission: () => Promise<MicPermissionResult>
  /** 请求麦克风权限（仅 macOS 有效） */
  requestMicrophonePermission: () => Promise<MicPermissionResult>

  // ===== 菜单栏 =====

  /** 订阅菜单栏打开 Agent 会话事件 */
  onTrayOpenAgentSession: (callback: (data: TrayOpenAgentSessionData) => void) => () => void
  /** 订阅菜单栏创建会话事件 */
  onTrayCreateSession: (callback: (data: TrayCreateSessionData) => void) => () => void

  // ===== 数据迁移 =====

  /** 获取工作区导出预览信息 */
  migrationGetExportPreview: (workspaceId: string) => Promise<unknown>
  /** 获取所有工作区的 Skills/MCP 预览（团队分发模式） */
  migrationGetShareExportPreview: () => Promise<unknown>
  /** 执行导出 */
  migrationExport: (options: unknown) => Promise<MigrationExportResult>
  /** 执行 v2 多工作区导出 */
  migrationExportV2: (options: unknown) => Promise<MigrationExportResult>
  /** 解析导入文件，返回预览信息 */
  migrationParseImportFile: (filePath: string) => Promise<unknown>
  /** 确认导入 */
  migrationConfirmImport: (options: unknown) => Promise<{ success: boolean }>
  /** 打开文件选择对话框（选择 .gravi-backup 或 .gravi-team） */
  migrationOpenFileDialog: () => Promise<string | null>
  /** 打开文件保存对话框（选择导出路径） */
  migrationSaveFileDialog: (mode: string) => Promise<string | null>
  /** 订阅双击迁移文件触发的导入事件 */
  onMigrationOpenImportFile: (callback: (data: { filePath: string }) => void) => () => void

  // ===== 存储管理 =====

  /** 获取各目录存储统计 */
  getStorageStats: () => Promise<unknown>
  /** 按选项清理存储 */
  cleanupStorage: (options: unknown) => Promise<unknown>
  /** 清理临时文件（快速） */
  cleanupTempStorage: () => Promise<unknown>
  /** 取消迁移导入（清理临时解压目录） */
  migrationCancelImport: (tempDir: string) => Promise<void>

  // ===== 订阅与权益 =====

  /** 获取当前订阅状态 */
  getSubscriptionState: () => Promise<import('../main/lib/subscription/entitlement-service').SubscriptionStateView>

  // ===== 知识库（免费版基础能力） =====
  knowledge: {
    // Vault 管理
    listVaults: () => Promise<import('@gravitas/shared').KnowledgeVault[]>
    createVault: (input: Omit<import('@gravitas/shared').KnowledgeVault, 'id' | 'createdAt' | 'lastIndexedAt'>) => Promise<import('@gravitas/shared').KnowledgeVault>
    updateVault: (id: string, patch: Partial<import('@gravitas/shared').KnowledgeVault>) => Promise<import('@gravitas/shared').KnowledgeVault | null>
    deleteVault: (id: string) => Promise<boolean>

    // 索引
    indexVault: (vaultId: string) => Promise<{ indexed: number; errors: string[] }>
    indexAllVaults: () => Promise<Array<{ vaultId: string; indexed: number; errors: string[] }>>

    // 搜索
    searchNotes: (query: string, vaultId?: string) => Promise<import('@gravitas/shared').KnowledgeSearchResult[]>
    searchNotesWithAvailability: (query: string, vaultId?: string) => Promise<{ results: import('@gravitas/shared').KnowledgeSearchResult[]; noteIds: string[] }>
    searchByTag: (tag: string, vaultId?: string) => Promise<import('@gravitas/shared').KnowledgeNote[]>
    getAllTags: (vaultId?: string) => Promise<Array<{ tag: string; count: number }>>

    // 笔记
    getNote: (id: string) => Promise<import('@gravitas/shared').KnowledgeNote | null>
    listNotes: (vaultId?: string) => Promise<import('@gravitas/shared').KnowledgeNote[]>
    deleteNote: (id: string) => Promise<boolean>

    // 图谱
    getGraph: (vaultId?: string) => Promise<import('@gravitas/shared').KnowledgeGraph>
    getLinkSuggestions: (vaultId?: string, threshold?: number, limit?: number) => Promise<import('@gravitas/shared').KnowledgeLinkSuggestion[]>
    buildKnowledgeGraph: (kbId: string) => Promise<{ available: boolean; record?: unknown; error?: string }>
    getGraphBuildStatus: (kbId: string) => Promise<{ available: boolean; queryable?: boolean; record?: unknown }>
    queryKnowledgeGraph: (kbId: string, query: string, limit?: number) => Promise<{ available: boolean; hits?: Array<{ resource_id: string; name: string; kind: string }>; error?: string }>

    // Agent 上下文
    getContextForAgent: (query: string, maxTokens?: number) => Promise<string>

    // 编辑（Knowledge Pro：写用户 Markdown 文件）
    getWritePermission: () => Promise<boolean>
    createNote: (input: { vaultId: string; title: string; directory?: string; fileName?: string; content?: string; frontmatter?: Record<string, unknown>; overwrite?: boolean }) => Promise<{ relativePath: string; absolutePath: string }>
    updateNote: (input: { vaultId: string; relativePath: string; content: string; frontmatter?: Record<string, unknown>; expectedVersion?: string; force?: boolean }) => Promise<{ absolutePath: string }>
    renameNote: (input: { vaultId: string; relativePath: string; newTitle: string; expectedVersion?: string; force?: boolean }) => Promise<{ relativePath: string }>
    deleteNoteFile: (vaultId: string, relativePath: string) => Promise<boolean>
    readNoteFile: (vaultId: string, relativePath: string) => Promise<{ rawContent: string; parsed: { content: string; title: string } & Record<string, unknown> } | null>
    statNoteFile: (vaultId: string, relativePath: string) => Promise<{ size: number; modifiedAt: string } | null>
    noteFileVersion: (vaultId: string, relativePath: string) => Promise<string | null>

    // 知识目录（来源 / 知识库 / Project 关联）
    readCatalog: () => Promise<import('@gravitas/shared').KnowledgeCatalog>
    migrateLegacyVaults: () => Promise<{ migrated: number; skipped: number }>
    createSource: (input: import('@gravitas/shared').KnowledgeSourceInput, options?: { expectedRevision?: number }) => Promise<import('@gravitas/shared').KnowledgeSource>
    updateSource: (id: string, patch: Partial<import('@gravitas/shared').KnowledgeSource>, options?: { expectedRevision?: number }) => Promise<import('@gravitas/shared').KnowledgeSource>
    deleteSource: (id: string, options?: { expectedRevision?: number }) => Promise<boolean>
    createKnowledgeBase: (input: { name: string; description?: string; sourceIds?: string[]; enabled?: boolean }, options?: { expectedRevision?: number }) => Promise<import('@gravitas/shared').KnowledgeBase>
    updateKnowledgeBase: (id: string, patch: Partial<import('@gravitas/shared').KnowledgeBase>, options?: { expectedRevision?: number }) => Promise<import('@gravitas/shared').KnowledgeBase>
    deleteKnowledgeBase: (id: string, options?: { expectedRevision?: number; force?: boolean }) => Promise<boolean>
    bindProject: (input: { projectId: string; knowledgeBaseId: string }, options?: { expectedRevision?: number }) => Promise<import('@gravitas/shared').ProjectKnowledgeBinding>
    unbindProject: (input: { projectId: string; knowledgeBaseId: string }, options?: { expectedRevision?: number }) => Promise<boolean>
    listProjectKnowledgeBases: (projectId: string) => Promise<import('@gravitas/shared').KnowledgeBase[]>
    resolveSessionScope: (sessionId: string) => Promise<{ sessionId: string; mode: 'project' | 'explicit' | 'none'; knowledgeBaseIds: string[]; scopeRevision: string; sources?: import('@gravitas/shared').KnowledgeSource[]; knowledgeBases?: import('@gravitas/shared').KnowledgeBase[] }>
  }

  // ===== 分析引擎（免费版基础能力） =====
  analysis: {
    // 报告管理
    listReports: (type?: string) => Promise<import('@gravitas/shared').AnalysisReport[]>
    getReport: (id: string) => Promise<import('@gravitas/shared').AnalysisReport | null>
    deleteReport: (id: string) => Promise<boolean>

    // 报告生成
    generateTimeReport: (range: { startDate: string; endDate: string }) => Promise<import('@gravitas/shared').AnalysisReport>
    generateProductivityReport: (range: { startDate: string; endDate: string }) => Promise<import('@gravitas/shared').AnalysisReport>
    generateComprehensiveReport: (range: { startDate: string; endDate: string }) => Promise<import('@gravitas/shared').AnalysisReport>

    // 快捷查询
    generateMonthlyReport: (month: string) => Promise<import('@gravitas/shared').AnalysisReport>
    generateWeeklyReport: (weekStart?: string) => Promise<import('@gravitas/shared').AnalysisReport>
  }

  // ===== 学术助手（Pro 插件能力） =====
  academic: {
    // 论文项目管理
    listPapers: () => Promise<import('@gravitas/shared').AcademicPaperSummary[]>
    getPaper: (id: string) => Promise<import('@gravitas/shared').AcademicPaper | null>
    createPaper: (input: { title: string; abstract?: string; field?: string; content?: string; keywords?: string[]; targetJournal?: string }) => Promise<import('@gravitas/shared').AcademicPaper>
    updatePaper: (id: string, input: { title?: string; abstract?: string; field?: string; content?: string; keywords?: string[]; targetJournal?: string }) => Promise<import('@gravitas/shared').AcademicPaper>
    deletePaper: (id: string) => Promise<boolean>

    // Pipeline
    advanceStage: (id: string) => Promise<import('@gravitas/shared').AcademicAdvanceResult>
    rewindStage: (id: string, target: import('@gravitas/shared').AcademicStage) => Promise<import('@gravitas/shared').AcademicPaper>

    // 阶段产出物
    getIntegrityReport: (paperId: string) => Promise<import('@gravitas/shared').IntegrityReport | null>
    getPeerReviewReport: (paperId: string) => Promise<import('@gravitas/shared').PeerReviewReport | null>
    getRevisionTracking: (paperId: string) => Promise<import('@gravitas/shared').RevisionTracking | null>
  }

  // ===== 研究工作台（M1：研究领域模型） =====
  academicResearch: {
    listProjects: () => Promise<import('@gravitas/shared').ResearchProject[]>
    getProject: (id: string) => Promise<import('@gravitas/shared').ResearchProject | null>
    createProject: (input: import('@gravitas/shared').CreateResearchProjectInput) => Promise<import('@gravitas/shared').ResearchProject>
    updateBrief: (id: string, brief: import('@gravitas/shared').ResearchBrief, changeReason: string) => Promise<import('@gravitas/shared').ResearchProject>
    changeStatus: (id: string, to: import('@gravitas/shared').ResearchProjectStatus, reason?: string) => Promise<import('@gravitas/shared').ResearchProject>
    archiveProject: (id: string, reason?: string) => Promise<import('@gravitas/shared').ResearchProject>
    migrationDryRun: () => Promise<import('@gravitas/shared').MigrationDryRunReport>
    // M2：文献与检索
    listSources: (projectId: string) => Promise<import('@gravitas/shared').Source[]>
    importBibliography: (projectId: string, format: 'ris' | 'bibtex', text: string) => Promise<import('@gravitas/shared').Source[]>
    searchSources: (projectId: string, query: string, databaseIds: string[], options: { limit: number; filters?: Record<string, string> }) => Promise<import('@gravitas/shared').SearchRunRecord>
    listSearchRuns: (projectId: string) => Promise<import('@gravitas/shared').SearchRunRecord[]>
    dedupCandidates: (projectId: string) => Promise<{ kind: string; versionIds: string[]; sourceIds: string[]; detail: string }[]>
    recordScreening: (projectId: string, input: { sourceId: string; round: 'title-abstract' | 'full-text'; decision: 'include' | 'exclude' | 'maybe'; reason: string }) => Promise<import('@gravitas/shared').ScreeningDecision>
    listScreening: (projectId: string) => Promise<import('@gravitas/shared').ScreeningDecision[]>
    // M2 第二批：证据
    listEvidence: (projectId: string) => Promise<import('@gravitas/shared').EvidenceExcerpt[]>
    extractEvidence: (projectId: string, input: { sourceId: string; sourceVersionId: string; text: string; locator: import('@gravitas/shared').EvidenceLocator; note?: string; extractionMode?: 'manual' | 'agent-suggested' }) => Promise<import('@gravitas/shared').EvidenceExcerpt>
    // M2.6：Zotero 只读导入（apiKey 不落盘）
    getZoteroConfig: () => Promise<{ baseUrl: string; libraryId: string; libraryType: 'users' | 'groups'; collectionKey?: string; local: boolean } | null>
    saveZoteroConfig: (input: { baseUrl?: string; libraryId: string; libraryType?: 'users' | 'groups'; collectionKey?: string; local?: boolean }) => Promise<{ baseUrl: string; libraryId: string; libraryType: 'users' | 'groups'; collectionKey?: string; local: boolean }>
    importFromZotero: (projectId: string, options?: { apiKey?: string; limit?: number }) => Promise<{ imported: import('@gravitas/shared').Source[]; errors: string[]; total: number }>
    // M3：协议（批准 actor 由主进程确定，渲染层不能指定）
    listProtocols: (projectId: string) => Promise<import('@gravitas/shared').ResearchProtocol[]>
    createProtocol: (projectId: string, input: { methodPath: import('@gravitas/shared').ResearchMethodPath; fields: Record<string, string> }) => Promise<import('@gravitas/shared').ResearchProtocol>
    approveProtocol: (projectId: string, version: number, input: { acknowledgedChecks: string[]; note?: string }) => Promise<import('@gravitas/shared').ResearchProtocol>
    reviseProtocol: (projectId: string, input: { changeReason: string; methodPath: import('@gravitas/shared').ResearchMethodPath; fields: Record<string, string> }) => Promise<import('@gravitas/shared').ResearchProtocol>
    getDomainProfile: () => Promise<{ profiles: Array<{ domain: string; label: string; protocolFields: Array<{ key: string; label: string; type: string; required: boolean; hint?: string; options?: string[] }>; checks: Array<{ id: string; description: string }>; allowedMethodPaths: string[]; defaultMethodPath: string }> }>
    // M3.2：选题候选
    listTopics: (projectId: string) => Promise<Array<import('@gravitas/shared').TopicProposal & { recordednessGaps: string[] }>>
    createTopic: (projectId: string, draft: import('@gravitas/core/services/academic').TopicProposalDraft) => Promise<import('@gravitas/shared').TopicProposal>
    selectTopic: (projectId: string, proposalId: string, input?: { reason?: string; force?: boolean }) => Promise<import('@gravitas/shared').TopicProposal>
    rejectTopic: (projectId: string, proposalId: string, reason: string) => Promise<{ proposalId: string; status: 'rejected' }>
    // M4：研究运行
    listRuns: (projectId: string) => Promise<import('@gravitas/shared').ResearchRun[]>
    createRun: (projectId: string, request: { kind: import('@gravitas/shared').ResearchRunKind; title: string; input: import('@gravitas/shared').RunInputManifest; budget?: Partial<import('@gravitas/shared').RunBudget>; protocolVersion?: number }) => Promise<import('@gravitas/shared').ResearchRun>
    cancelRun: (projectId: string, runId: string) => Promise<import('@gravitas/shared').ResearchRun>
    recordObservation: (projectId: string, input: { runId: string; text: string }) => Promise<import('@gravitas/shared').RunObservation>
    listObservations: (projectId: string) => Promise<import('@gravitas/shared').RunObservation[]>
    listArtifacts: (projectId: string) => Promise<import('@gravitas/shared').RunArtifact[]>
    getAllowedInterpreters: () => Promise<{ interpreters: string[] }>
    reconcileRuns: (projectId: string) => Promise<{ reconciled: string[] }>
    readRunLog: (projectId: string, runId: string, options?: { maxBytes?: number }) => Promise<{ content: string; truncated: boolean; totalBytes: number; exists: boolean }>
    recordArtifact: (projectId: string, input: { runId: string; ref: string; note?: string }) => Promise<import('@gravitas/shared').RunArtifact>
    // M6.2：外部运行与 DVC 指针
    importExternalRuns: (projectId: string, input: { tool: string; toolProjectId: string; runs: Array<{ id: string; status?: string; exitCode?: number; command?: string; commitSha?: string; endedAt?: number }> }) => Promise<{ imported: import('@gravitas/shared').ResearchRun[]; skipped: number }>
    registerDvcPointer: (projectId: string, input: { runId: string; pointerPath: string; pointerContent: string; note?: string }) => Promise<import('@gravitas/shared').RunArtifact>
    fetchExternalRuns: (orxProjectId: string) => Promise<{ runs: Array<{ id: string; projectId?: string; status?: string; command?: string; exitCode?: number; commitSha?: string; endedAt?: number }> }>
    // M7.3：审查发现与修订回复
    recordRuleFinding: (projectId: string, input: { message: string; rule: string; measured: string; expected?: string; severity?: 'error' | 'warning' | 'info'; location?: string }) => Promise<import('@gravitas/shared').ReviewFinding>
    recordLlmFinding: (projectId: string, input: { message: string; model: string; rationale: string; severity?: 'error' | 'warning' | 'info'; location?: string; promptRef?: string }) => Promise<import('@gravitas/shared').ReviewFinding>
    listReviewFindings: (projectId: string) => Promise<{ findings: import('@gravitas/shared').ReviewFinding[]; summary: { ruleLint: { error: number; warning: number; info: number }; llmSuggestions: number } }>
    recordReviewerComment: (projectId: string, input: { reviewerName: string; content: string; severity: 'major' | 'minor' | 'suggestion'; targetSection?: string }) => Promise<import('@gravitas/shared').ExternalReviewerComment>
    respondToReviewerComment: (projectId: string, input: { commentId: string; status: import('@gravitas/shared').RevisionResponseStatus; response: string; manuscriptVersionId?: string; claimIds?: string[] }) => Promise<import('@gravitas/shared').RevisionResponse>
    listReviewerComments: (projectId: string) => Promise<import('@gravitas/shared').ExternalReviewerComment[]>
    buildResponseDraft: (projectId: string) => Promise<{ items: Array<{ commentId: string; reviewerName: string; comment: string; severity: string; status: string; response?: string; manuscriptVersionId?: string }>; pendingCount: number; disclaimer: string }>
    manuscriptDiff: (projectId: string, fromId: string, toId: string) => Promise<{ fromVersion: number; toVersion: number; sections: Array<{ heading: string; change: string; claimsAdded: string[]; claimsRemoved: string[] }>; claimsAdded: string[]; claimsRemoved: string[] }>


    // M5：主张与稿件
    listClaims: (projectId: string) => Promise<Array<import('@gravitas/shared').Claim & { links: import('@gravitas/shared').EvidenceLink[]; summary: { supports: number; opposes: number; qualifies: number; canBeVerified: boolean } }>>
    createClaim: (projectId: string, input: { text: string; type: import('@gravitas/shared').ClaimType; scope?: string; sectionRef?: string }) => Promise<import('@gravitas/shared').Claim>
    linkEvidence: (projectId: string, input: { claimId: string; relation: import('@gravitas/shared').EvidenceRelation; evidenceId?: string; artifactId?: string; runId?: string; observationId?: string; note?: string }) => Promise<import('@gravitas/shared').EvidenceLink>
    setClaimStatus: (projectId: string, claimId: string, status: import('@gravitas/shared').ClaimStatus, options?: { note?: string; staleReason?: string }) => Promise<import('@gravitas/shared').Claim>
    propagateInvalidation: (projectId: string, change: { evidenceIds?: string[]; artifactIds?: string[]; runIds?: string[]; observationIds?: string[]; reason: string }) => Promise<{ affectedClaimIds: string[] }>
    listManuscripts: (projectId: string) => Promise<import('@gravitas/shared').ManuscriptVersion[]>
    createManuscriptVersion: (projectId: string, draft: { title: string; sections: Array<{ heading: string; content: string; claimIds?: string[]; citationRefs?: string[] }>; changeReason?: string }) => Promise<import('@gravitas/shared').ManuscriptVersion>
    exportPreflight: (projectId: string) => Promise<{ ok: boolean; items: Array<{ claimId: string; text: string; status: string; issue: string }> }>
    // M6：外部工具集成（不内置上游产物，需用户自行安装）
    probeExternalTools: () => Promise<Array<{ descriptor: import('@gravitas/shared').ExternalToolDescriptor; config: import('@gravitas/shared').ExternalToolConfig; status: import('@gravitas/shared').ExternalToolStatus; detectedVersion?: string; detail?: string }>>
    listExternalTools: () => Promise<{ descriptors: import('@gravitas/shared').ExternalToolDescriptor[]; configs: import('@gravitas/shared').ExternalToolConfig[] }>
    setExternalTool: (input: { toolId: string; enabled: boolean; licenseAcknowledged?: boolean; pinnedVersion?: string }) => Promise<import('@gravitas/shared').ExternalToolConfig>
    // M7.2：可追溯导出包
    exportResearchBundle: (projectId: string, options?: { outputDir?: string }) => Promise<{ directory: string; manifestPath: string; reportPath: string; manifest: { gaps: string[]; counts: Record<string, number>; excluded: string[] } }>
  }

  // ===== 行为采集（为专业版分析能力提供数据基础） =====
  telemetry: {
    // 采集设置
    getSettings: () => Promise<import('@gravitas/shared').TelemetrySettings>
    updateSettings: (patch: Partial<import('@gravitas/shared').TelemetrySettings>) => Promise<import('@gravitas/shared').TelemetrySettings>
    getStats: () => Promise<import('@gravitas/shared').TelemetryStats>
    getOverview: () => Promise<import('@gravitas/shared').TelemetryOverview>
    clearAll: () => Promise<boolean>
    clearSensitive: () => Promise<boolean>

    // 主动打卡
    logMood: (input: import('@gravitas/shared').MoodCheckinInput) => Promise<import('@gravitas/shared').TelemetryEvent>
    listMood: (limit?: number) => Promise<import('@gravitas/shared').TelemetryEvent[]>
  }

  // ===== 出海邮件（收发与同步） =====
  outboundMail: {
    getConfig: () => Promise<import('@gravitas/shared').OutboundMailboxConfigView | null>
    saveConfig: (input: { label?: string; email: string; imapHost?: string; imapPort?: number; imapTls?: boolean; smtpHost?: string; smtpPort?: number; smtpTls?: boolean; fromName?: string; password?: string; syncIntervalMinutes?: number }) => Promise<import('@gravitas/shared').OutboundMailboxConfigView>
    testConnection: () => Promise<import('@gravitas/shared').OutboundMailTestResult>
    listInbox: (query?: import('@gravitas/shared').OutboundInboxQuery) => Promise<import('@gravitas/shared').OutboundInboxListResult>
    syncNow: () => Promise<import('@gravitas/shared').OutboundSyncResult>
    listOutbox: () => Promise<import('@gravitas/shared').OutboundOutboxItem[]>
    queueEmail: (input: { to: string; subject: string; body: string; inReplyTo?: string | null; references?: string[]; source?: 'agent' | 'manual'; replyToInboxId?: string | null }) => Promise<import('@gravitas/shared').OutboundOutboxItem>
    approveSend: (input: { id: string; edited?: { to?: string; subject?: string; body?: string } }) => Promise<import('@gravitas/shared').OutboundOutboxItem>
    rejectEmail: (input: { id: string; note?: string }) => Promise<import('@gravitas/shared').OutboundOutboxItem>
    getMetrics: () => Promise<import('../main/lib/outbound-mail/outreach-metrics-service').OutreachMetrics>
    onSynced: (callback: (payload: import('@gravitas/shared').OutboundSyncResult) => void) => () => void
    onOutboxChanged: (callback: (payload: { id: string; status: string }) => void) => () => void
  }

  /** 请求邮箱验证码 */
  requestSubscriptionEmailCode: (input: { email: string }) => Promise<{ ok: true; expiresInSeconds: number }>
  /** 校验邮箱验证码并登录 */
  verifySubscriptionEmailCode: (input: { email: string; code: string; deviceId?: string }) => Promise<import('../main/lib/subscription/entitlement-service').SubscriptionStateView>
  /** 获取第三方登录授权地址 */
  startSubscriptionOAuth: (provider: 'github' | 'google') => Promise<{ authorizeUrl: string; state: string }>
  /** 用授权码完成第三方登录 */
  completeSubscriptionOAuth: (input: { provider: 'github' | 'google'; code: string; state: string; deviceId?: string }) => Promise<import('../main/lib/subscription/entitlement-service').SubscriptionStateView>
  /** 登出订阅账号 */
  logoutSubscription: () => Promise<void>
  /** 刷新订阅权益 */
  refreshSubscription: () => Promise<import('../main/lib/subscription/entitlement-service').SubscriptionStateView>
  /** 读取当前订阅服务地址 */
  getSubscriptionEndpoint: () => Promise<{ url: string | null }>
  /** 设置订阅服务地址，传空字符串表示清除自定义 */
  setSubscriptionEndpoint: (url: string) => Promise<{ url: string | null }>
  /** 创建支付订单 */
  createSubscriptionCheckout: (input: { planId: string; provider: string; period: string }) => Promise<import('../main/lib/subscription/subscription-api-client').SubscriptionCheckoutResponse>
  /** 查询订单状态 */
  getSubscriptionOrder: (orderId: string) => Promise<{ order: { id: string; status: string } }>
  /** 主动同步订单状态（回调丢失时的兜底） */
  syncSubscriptionOrder: (orderId: string) => Promise<import('../main/lib/subscription/subscription-api-client').SubscriptionOrderView>

  // ===== macOS 灵动岛通知 =====

  /** 获取灵动岛状态（支持/运行中/开关/最近通知） */
  getDynamicIslandState: () => Promise<import('@gravitas/shared').DynamicIslandState>

  // ===== 扩展管理（P1-2） =====

  /** 列出所有插件状态 */
  listPluginStates: () => Promise<unknown[]>
  /** 启用/停用插件 */
  setPluginEnabled: (pluginId: string, enabled: boolean) => Promise<unknown>
  /** 导入第三方插件（PH2-F） */
  importPlugin: (manifest: import('@gravitas/shared').PluginManifest) => Promise<boolean>
  /** 删除/卸载第三方插件（仅 local；内置不可删） */
  deletePlugin: (pluginId: string) => Promise<boolean>

  // ===== 运行记录（P2-1） =====

  /** 查询运行记录 */
  listRunRecords: (query?: import('@gravitas/shared').RunRecordQuery) => Promise<import('@gravitas/shared').RunRecord[]>
  /** 清空运行记录 */
  clearRunRecords: () => Promise<void>
  /** 导出运行记录（弹保存框，返回导出条数） */
  exportRunRecords: (query?: import('@gravitas/shared').RunRecordQuery) => Promise<{ ok: boolean; count?: number; canceled?: boolean; error?: string }>

  // ===== Token 消耗统计 =====

  /** 查询 Token 使用明细 */
  listTokenUsageRecords: (query?: import('@gravitas/shared').TokenUsageQuery) => Promise<import('@gravitas/shared').TokenUsageRecord[]>
  /** 查询 Token 聚合统计 */
  aggregateTokenUsage: (query?: import('@gravitas/shared').TokenUsageQuery) => Promise<import('@gravitas/shared').TokenUsageAggregate>
  /** 查询 Token 会话汇总 */
  listTokenUsageSessions: () => Promise<import('@gravitas/shared').TokenUsageSessionSummary[]>
  /** 清空 Token 使用记录 */
  clearTokenUsageRecords: () => Promise<void>
  /** 统一成本记账小账本（PH2-D） */
  getCostMiniLedger: (query?: import('@gravitas/shared').TokenUsageQuery) => Promise<import('@gravitas/shared').CostMiniLedger>

  // ===== Goal 状态层（P0） =====

  applyWorkCommand: (command: import('@gravitas/shared').WorkCommand) => Promise<import('@gravitas/shared').Goal>
  /** 创建 Goal */
  createGoal: (input: import('@gravitas/shared').GoalCreateInput) => Promise<import('@gravitas/shared').Goal>
  /** 读取单个 Goal */
  getGoal: (id: string) => Promise<import('@gravitas/shared').Goal | null>
  /** 列表查询 Goal */
  listGoals: (query?: import('@gravitas/shared').GoalQuery) => Promise<import('@gravitas/shared').Goal[]>
  /** 更新 Goal 字段 */
  updateGoal: (id: string, input: import('@gravitas/shared').GoalUpdateInput) => Promise<import('@gravitas/shared').Goal>
  /** 删除 Goal */
  deleteGoal: (id: string) => Promise<void>
  /** 新增/更新 todo */
  upsertGoalTodo: (goalId: string, input: import('@gravitas/shared').UpsertTodoInput) => Promise<import('@gravitas/shared').Goal>
  /** 更新 todo 状态 */
  updateGoalTodoStatus: (goalId: string, todoId: string, status: import('@gravitas/shared').GoalTodo['status']) => Promise<import('@gravitas/shared').Goal>
  /** 新增门控 */
  addGoalGate: (goalId: string, question: string) => Promise<import('@gravitas/shared').Goal>
  /** 解决门控 */
  resolveGoalGate: (goalId: string, gateId: string, resolution: string) => Promise<import('@gravitas/shared').Goal>
  /** 追加证据 */
  appendGoalEvidence: (goalId: string, evidence: string) => Promise<import('@gravitas/shared').Goal>
  /** 判断 Goal 当前是否应推进 */
  goalShouldRun: (goalId: string) => Promise<{ shouldRun: boolean; reason?: string }>
  /** 检查是否允许花费 */
  goalCanSpend: (goalId: string, usd: number) => Promise<{ allowed: boolean; reason?: string }>
  /** 记录 Goal 花费 */
  goalSpendBudget: (goalId: string, usd: number) => Promise<import('@gravitas/shared').Goal>
  /** 绑定会话到 Goal */
  goalBindSession: (sessionId: string, goalId: string) => Promise<{ sessionId: string; goalId: string }>
  /** 解绑会话 */
  goalUnbindSession: (sessionId: string) => Promise<{ sessionId: string }>
  /** 查询会话绑定的 Goal */
  goalGetSessionGoal: (sessionId: string) => Promise<import('@gravitas/shared').Goal | null>
  /** 查询绑定到 Goal 的会话列表 */
  goalListSessions: (goalId: string) => Promise<Array<{ sessionId: string; title: string }>>

  /** 设置灵动岛总开关 */
  setDynamicIslandEnabled: (enabled: boolean) => Promise<import('@gravitas/shared').DynamicIslandState>
  /** 关闭某条通知 */
  dismissDynamicIsland: (id: string) => Promise<import('@gravitas/shared').DynamicIslandActionResult>
  /** 发送测试通知 */
  testDynamicIsland: () => Promise<import('@gravitas/shared').DynamicIslandActionResult>
  /** AI/外部调用 notify（渲染进程侧暂不直接暴露，保留接口给桥接场景） */
  notifyDynamicIsland: (input: import('@gravitas/shared').DynamicIslandNotifyInput) => Promise<import('@gravitas/shared').DynamicIslandActionResult>
  /** 查询项目是否静音 */
  getDynamicIslandProjectMuted: (workspace?: string) => Promise<import('@gravitas/shared').DynamicIslandProjectMutedResult>
  /** 设置/取消项目静音 */
  setDynamicIslandProjectMuted: (workspace: string, muted: boolean) => Promise<import('@gravitas/shared').DynamicIslandProjectMutedResult>

  // ===== 工作模块（项目管理 / 日程管家 / 日历同步） =====
  paa: {
    // --- 日程管家 ---
    schedule: {
      listEvents: (filter?: unknown) => Promise<import('@gravitas/shared').ScheduleEventResult[]>
      getEvent: (id: string) => Promise<unknown | null>
      createEvent: (input: unknown) => Promise<unknown>
      updateEvent: (id: string, patch: unknown) => Promise<unknown | null>
      deleteEvent: (id: string) => Promise<boolean>
      bulkCreateEvents: (inputs: unknown[]) => Promise<unknown[]>
      getUpcomingEvents: (minutesAhead?: number) => Promise<unknown[]>
      agentQuery: (query: string, context: unknown) => Promise<string>
      // 任务管理
      listTasks: (filter?: unknown) => Promise<unknown[]>
      getTask: (id: string) => Promise<unknown | null>
      createTask: (input: unknown) => Promise<unknown>
      updateTask: (id: string, patch: unknown) => Promise<unknown | null>
      updateTaskStatus: (id: string, status: string) => Promise<unknown | null>
      deleteTask: (id: string) => Promise<boolean>
      // 冲突检测
      detectConflicts: (event: unknown, excludeId?: string) => Promise<unknown>
      listEventsExpanded: (filter?: unknown, maxInstances?: number) => Promise<unknown[]>
      // NLP 自然语言解析
      parseNlp: (text: string) => Promise<unknown>
      createFromNlp: (text: string) => Promise<unknown>
    }
    // --- 日历同步 ---
    calendarSync: {
      listSources: () => Promise<unknown[]>
      getSource: (id: string) => Promise<unknown | null>
      createSource: (input: unknown) => Promise<unknown>
      updateSource: (id: string, patch: unknown) => Promise<unknown | null>
      deleteSource: (id: string) => Promise<boolean>
      syncSource: (sourceId: string) => Promise<unknown>
      syncAll: () => Promise<unknown[]>
      resolveConflict: (eventId: string, strategy: string) => Promise<unknown>
      getLastSync: (sourceId: string) => Promise<unknown>
      checkPermission: () => Promise<unknown>
      requestPermission: () => Promise<unknown>
      readSystemCalendar: (options: unknown) => Promise<unknown>
      syncFromSystem: (options: unknown) => Promise<unknown>
    }
    // --- 项目管理 ---
    project: {
      studioSource: (request: import('@gravitas/shared').StudioSourceRequest) => Promise<import('@gravitas/shared').StudioSourceRef>
      studioMaterials: (request: import('@gravitas/shared').StudioMaterialsRequest) => Promise<import('@gravitas/shared').StudioMaterialsResult>
      studioHistoryWork: (request: import('@gravitas/shared').StudioWorkRequest) => Promise<import('@gravitas/shared').StudioWorkResult>
      studioOwnerWatch: (request: import('@gravitas/shared').StudioOwnerWatchRequest) => Promise<import('@gravitas/shared').StudioOwnerWatch>
      studioLibrary: (request: import('@gravitas/shared').StudioLibraryRequest) => Promise<import('@gravitas/shared').StudioPassage[]>
      studioAgenda: (projectId: string) => Promise<import('@gravitas/shared').StudioDeadline[]>
      studioApps: (request: import('@gravitas/shared').StudioAppsRequest) => Promise<import('@gravitas/shared').StudioDomain[]>
      projectInsights: (request: import('@gravitas/shared').ProjectInsightRequest) => Promise<import('@gravitas/shared').ProjectInsights>
      getChain: (projectId: string) => Promise<import('@gravitas/shared').ProjectChain>
      updateChain: (projectId: string, revision: number, command: import('@gravitas/shared').ProjectChainCommand) => Promise<import('@gravitas/shared').ProjectChain>
      decideOwnerChainDelivery: (request: import('@gravitas/shared').OwnerChainDecisionRequest) => Promise<import('@gravitas/shared').ProjectOwnerGoalResult<import('@gravitas/shared').ProjectChain>>
      listProjects: (includeArchived?: boolean) => Promise<unknown[]>
      getProject: (id: string) => Promise<unknown | null>
      getOwnerTaskMaterialization: import('@gravitas/shared').ProjectOwnerTaskMaterializationApi['getOwnerTaskMaterialization']
      listOwnerTaskMaterializationHistory: import('@gravitas/shared').ProjectOwnerTaskMaterializationApi['listOwnerTaskMaterializationHistory']
      previewOwnerTaskMaterialization: import('@gravitas/shared').ProjectOwnerTaskMaterializationApi['previewOwnerTaskMaterialization']
      materializeOwnerTasks: import('@gravitas/shared').ProjectOwnerTaskMaterializationApi['materializeOwnerTasks']
      launchOwnerPreparedExecution: import('@gravitas/shared').ProjectOwnerExecutionLaunchApi['launchOwnerPreparedExecution']
      saveOwnerExecutionStartIntent: import('@gravitas/shared').ProjectOwnerExecutionLaunchApi['saveOwnerExecutionStartIntent']
      resumeOwnerExecutionStartIntent: import('@gravitas/shared').ProjectOwnerExecutionLaunchApi['resumeOwnerExecutionStartIntent']
      refreshOwnerDeliveryBrowser: import('@gravitas/shared').ProjectOwnerExecutionCommandApi['refreshOwnerDeliveryBrowser']
      retryOwnerQualityDecision: import('@gravitas/shared').ProjectOwnerExecutionCommandApi['retryOwnerQualityDecision']
      retryOwnerMarkdownReview: import('@gravitas/shared').ProjectOwnerExecutionCommandApi['retryOwnerMarkdownReview']
      supplementOwnerCounterReview: import('@gravitas/shared').ProjectOwnerExecutionCommandApi['supplementOwnerCounterReview']
      recheckOwnerDevelopmentWorkspace: import('@gravitas/shared').ProjectOwnerExecutionCommandApi['recheckOwnerDevelopmentWorkspace']
      getOwnerExecutionPreparation: import('@gravitas/shared').ProjectOwnerExecutionPreparationApi['getOwnerExecutionPreparation']
      listOwnerExecutionPreparationHistory: import('@gravitas/shared').ProjectOwnerExecutionPreparationApi['listOwnerExecutionPreparationHistory']
      previewOwnerExecutionPreparation: import('@gravitas/shared').ProjectOwnerExecutionPreparationApi['previewOwnerExecutionPreparation']
      saveOwnerExecutionPreparation: import('@gravitas/shared').ProjectOwnerExecutionPreparationApi['saveOwnerExecutionPreparation']
      prepareOwnerExecutionAssignment: import('@gravitas/shared').ProjectOwnerExecutionAssignmentApi['prepareOwnerExecutionAssignment']
      listOwnerExecutionAssignmentRuns: import('@gravitas/shared').ProjectOwnerExecutionAssignmentApi['listOwnerExecutionAssignmentRuns']
      getOwnerAutonomousScheduleStatus: import('@gravitas/shared').ProjectOwnerExecutionCommandApi['getOwnerAutonomousScheduleStatus']
      approveOwnerEndpointCheck: import('@gravitas/shared').ProjectOwnerExecutionCommandApi['approveOwnerEndpointCheck']
      getOwnerDispatchControl: import('@gravitas/shared').ProjectOwnerExecutionCommandApi['getOwnerDispatchControl']
      setOwnerDispatchControl: import('@gravitas/shared').ProjectOwnerExecutionCommandApi['setOwnerDispatchControl']
      listOwnerDispatchControlEvents: import('@gravitas/shared').ProjectOwnerExecutionCommandApi['listOwnerDispatchControlEvents']
      previewOwnerExecutionCommandAck: import('@gravitas/shared').ProjectOwnerExecutionCommandApi['previewOwnerExecutionCommandAck']
      queueOwnerExecutionCommand: import('@gravitas/shared').ProjectOwnerExecutionCommandApi['queueOwnerExecutionCommand']
      listOwnerExecutionCommands: import('@gravitas/shared').ProjectOwnerExecutionCommandApi['listOwnerExecutionCommands']
      dispatchOwnerExecutionCommand: import('@gravitas/shared').ProjectOwnerExecutionCommandApi['dispatchOwnerExecutionCommand']
      cancelQueuedOwnerExecutionCommand: import('@gravitas/shared').ProjectOwnerExecutionCommandApi['cancelQueuedOwnerExecutionCommand']
      previewOwnerPreflightReconciliation: import('@gravitas/shared').ProjectOwnerExecutionCommandApi['previewOwnerPreflightReconciliation']
      confirmOwnerPreflightReconciliation: import('@gravitas/shared').ProjectOwnerExecutionCommandApi['confirmOwnerPreflightReconciliation']
      getOwnerExecutionRevalidation: import('@gravitas/shared').ProjectOwnerExecutionRevalidationApi['getOwnerExecutionRevalidation']
      listOwnerExecutionRevalidationHistory: import('@gravitas/shared').ProjectOwnerExecutionRevalidationApi['listOwnerExecutionRevalidationHistory']
      previewOwnerExecutionRevalidation: import('@gravitas/shared').ProjectOwnerExecutionRevalidationApi['previewOwnerExecutionRevalidation']
      saveOwnerExecutionRevalidation: import('@gravitas/shared').ProjectOwnerExecutionRevalidationApi['saveOwnerExecutionRevalidation']
      getOwnerExecutionGrant: import('@gravitas/shared').ProjectOwnerExecutionGrantApi['getOwnerExecutionGrant']
      listOwnerExecutionGrantHistory: import('@gravitas/shared').ProjectOwnerExecutionGrantApi['listOwnerExecutionGrantHistory']
      previewOwnerExecutionGrantIssue: import('@gravitas/shared').ProjectOwnerExecutionGrantApi['previewOwnerExecutionGrantIssue']
      confirmOwnerExecutionGrantIssue: import('@gravitas/shared').ProjectOwnerExecutionGrantApi['confirmOwnerExecutionGrantIssue']
      previewOwnerExecutionGrantRevoke: import('@gravitas/shared').ProjectOwnerExecutionGrantApi['previewOwnerExecutionGrantRevoke']
      confirmOwnerExecutionGrantRevoke: import('@gravitas/shared').ProjectOwnerExecutionGrantApi['confirmOwnerExecutionGrantRevoke']
      previewOwnerExecutionGrantRenewal: import('@gravitas/shared').ProjectOwnerExecutionGrantApi['previewOwnerExecutionGrantRenewal']
      confirmOwnerExecutionGrantRenewal: import('@gravitas/shared').ProjectOwnerExecutionGrantApi['confirmOwnerExecutionGrantRenewal']
      getOwnerRuntimeBinding: import('@gravitas/shared').ProjectOwnerRuntimeApi['getOwnerRuntimeBinding']
      ensureOwnerRuntimeBinding: import('@gravitas/shared').ProjectOwnerRuntimeApi['ensureOwnerRuntimeBinding']
      createOwnerDedicatedWorkspace: import('@gravitas/shared').ProjectOwnerRuntimeApi['createOwnerDedicatedWorkspace']
      saveOwnerRuntimeBinding: import('@gravitas/shared').ProjectOwnerRuntimeApi['saveOwnerRuntimeBinding']
      prepareOwnerPlanning: import('@gravitas/shared').ProjectOwnerRuntimeApi['prepareOwnerPlanning']
      listOwnerPlanningRuns: import('@gravitas/shared').ProjectOwnerRuntimeApi['listOwnerPlanningRuns']
      getOwnerPlanningContext: import('@gravitas/shared').ProjectOwnerPlanApi['getOwnerPlanningContext']
      getOwnerPlanDraft: import('@gravitas/shared').ProjectOwnerPlanApi['getOwnerPlanDraft']
      listOwnerPlanHistory: import('@gravitas/shared').ProjectOwnerPlanApi['listOwnerPlanHistory']
      saveOwnerPlanDraft: import('@gravitas/shared').ProjectOwnerPlanApi['saveOwnerPlanDraft']
      confirmOwnerPlanDraft: import('@gravitas/shared').ProjectOwnerPlanApi['confirmOwnerPlanDraft']
      onOwnerManagementChanged: import('@gravitas/shared').OwnerManagementApi['onOwnerManagementChanged']
      decideOwnerConversationChange: import('@gravitas/shared').OwnerManagementApi['decideOwnerConversationChange']
      sendOwnerManagementMessage: import('@gravitas/shared').OwnerManagementApi['sendOwnerManagementMessage']
      retakeOwnerAssignment: import('@gravitas/shared').OwnerManagementApi['retakeOwnerAssignment']
      answerOwnerManagementQuestion: import('@gravitas/shared').OwnerManagementApi['answerOwnerManagementQuestion']
      previewOwnerManagementDelegation: import('@gravitas/shared').OwnerManagementApi['previewOwnerManagementDelegation']
      confirmOwnerManagementDelegation: import('@gravitas/shared').OwnerManagementApi['confirmOwnerManagementDelegation']
      getOwnerManagementDelegation: import('@gravitas/shared').OwnerManagementApi['getOwnerManagementDelegation']
      revokeOwnerManagementDelegation: import('@gravitas/shared').OwnerManagementApi['revokeOwnerManagementDelegation']
      getOwnerManagerProfile: import('@gravitas/shared').OwnerManagementApi['getOwnerManagerProfile']
      saveOwnerManagerProfile: import('@gravitas/shared').OwnerManagementApi['saveOwnerManagerProfile']
      deleteOwnerManagerProfile: import('@gravitas/shared').OwnerManagementApi['deleteOwnerManagerProfile']
      getOwnerWorkbench: (request: { projectId: string; visit?: true }) => Promise<import('@gravitas/shared').ProjectOwnerGoalResult<import('@gravitas/shared').OwnerWorkbenchSnapshot>>
      getOwnerAudit: import('@gravitas/shared').OwnerManagementApi['getOwnerAudit']
      saveOwnerAudit: import('@gravitas/shared').OwnerManagementApi['saveOwnerAudit']
      getOwnerManagement: import('@gravitas/shared').OwnerManagementApi['getOwnerManagement']
      listOwnerReworkReplays: (request: { projectId: string }) => Promise<import('@gravitas/shared').ProjectOwnerGoalResult<import('@gravitas/shared').OwnerReworkReplay[]>>
      runOwnerReworkReplay: (request: { projectId: string }) => Promise<import('@gravitas/shared').ProjectOwnerGoalResult<import('@gravitas/shared').OwnerReworkReplay>>
      decideOwnerReworkReplay: (request: { projectId: string; id: string; decision: 'adopted' | 'rolled_back' }) => Promise<import('@gravitas/shared').ProjectOwnerGoalResult<null>>
      listOwnerPublications: (request: { projectId: string; reference: import('@gravitas/shared').OwnerManagementDeliveryReference }) => Promise<import('@gravitas/shared').ProjectOwnerGoalResult<{ destinations: Array<{ id: string; chatId: string }>; publications: import('@gravitas/shared').OwnerPublication[] }>>
      prepareOwnerPublication: (request: { projectId: string; reference: import('@gravitas/shared').OwnerManagementDeliveryReference; destinationId: string }) => Promise<import('@gravitas/shared').ProjectOwnerGoalResult<import('@gravitas/shared').OwnerPublication>>
      approveOwnerPublication: (request: { projectId: string; id: string; approvalHash: string }) => Promise<import('@gravitas/shared').ProjectOwnerGoalResult<import('@gravitas/shared').OwnerPublication>>
      previewOwnerDesignSystemInstall: import('@gravitas/shared').OwnerManagementApi['previewOwnerDesignSystemInstall']
      installOwnerDesignSystem: import('@gravitas/shared').OwnerManagementApi['installOwnerDesignSystem']
      confirmOwnerTeamWorkspaceAccess: import('@gravitas/shared').OwnerManagementApi['confirmOwnerTeamWorkspaceAccess']
      cancelOwnerScheduledFollowUp: (request: { projectId: string; id: string; expectedRevision?: number }) => Promise<import('@gravitas/shared').ProjectOwnerGoalResult<null>>
      saveOwnerFollowUp: (request: import('@gravitas/shared').SaveOwnerFollowUpRequest) => Promise<import('@gravitas/shared').ProjectOwnerGoalResult<import('@gravitas/shared').OwnerScheduledFollowUp>>
      openOwnerAgentHandoff: (request: import('@gravitas/shared').OpenOwnerAgentHandoffRequest) => Promise<import('@gravitas/shared').ProjectOwnerGoalResult<{ session: import('@gravitas/shared').AgentSessionMeta; handoff: import('@gravitas/shared').OwnerAgentHandoff }>>
      getOwnerAgentHandoff: (request: { sessionId: string }) => Promise<import('@gravitas/shared').ProjectOwnerGoalResult<import('@gravitas/shared').OwnerAgentHandoff | null>>
      returnOwnerAgentHandoff: (request: { sessionId: string; evidence: string }) => Promise<import('@gravitas/shared').ProjectOwnerGoalResult<import('@gravitas/shared').OwnerManagementMessage>>
      setOwnerManagementStatus: import('@gravitas/shared').OwnerManagementApi['setOwnerManagementStatus']
      getOwnerExternalSources: (projectId: string) => Promise<import('@gravitas/shared').OwnerExternalSourcesView>
      getOwnerExternalObservation: (projectId: string, id: string) => Promise<import('@gravitas/shared').OwnerExternalObservation | null>
      addOwnerExternalSource: (projectId: string, input: import('@gravitas/shared').OwnerExternalSourceInput) => Promise<string>
      removeOwnerExternalSource: (projectId: string, id: string) => Promise<void>
      checkOwnerExternalDocument: (projectId: string, id: string) => Promise<void>
      setOwnerDocumentWebhook: (projectId: string, id: string, enabled: boolean) => Promise<{ url: string; token: string } | null>
      getWebWatch: (projectId: string) => Promise<unknown>
      saveWebWatch: (input: { projectId: string; enabled: boolean; topics: string[]; localTime: string; sources?: import('@gravitas/shared').WebWatchSource[] } | { projectId: string; pauseOnly: true }) => Promise<unknown>
      runWebWatch: (projectId: string) => Promise<unknown>
      listWebWatchRuns: (projectId: string) => Promise<unknown>
      getWebChangeObservation: (projectId: string, id: string) => Promise<unknown>
      recordWebObservationFeedback: (input: { projectId: string; observationId: string; verdict: 'helpful' | 'irrelevant' | 'snooze'; reason?: string | null }) => Promise<unknown>
      getWebObservationQuality: (projectId: string, since?: number) => Promise<unknown>
      getOwnerGoalDraft: import('@gravitas/shared').ProjectOwnerGoalApi['getOwnerGoalDraft']
      saveOwnerGoalDraft: import('@gravitas/shared').ProjectOwnerGoalApi['saveOwnerGoalDraft']
      observePilot: (projectId: string) => Promise<import('@gravitas/shared').PilotObservation>
      getPilotOverview: (projectId: string) => Promise<import('@gravitas/shared').PilotOverviewSnapshot>
      listPilotInbox: (projectId: string) => Promise<import('@gravitas/shared').PilotInboxEntry[]>
      resolvePilotApproval: (projectId: string, taskId: string, decision: 'approved' | 'rejected', sourceVersion: number, note: string) => Promise<void>
      getPilotControl: (projectId: string) => Promise<import('@gravitas/shared').PilotControlSnapshot>
      savePilotPolicyDraft: (projectId: string, input: import('@gravitas/shared').PilotPolicyDraftInput, expectedRevision: number | null) => Promise<import('@gravitas/shared').PilotControlSnapshot>
      previewPilotGrant: (projectId: string, policyRevision: number) => Promise<import('@gravitas/shared').PilotGrantIssuePreview>
      confirmPilotGrant: (preview: import('@gravitas/shared').PilotGrantIssuePreview, confirmedFingerprint: string) => Promise<import('@gravitas/shared').PilotRuntimeGrant>
      previewPilotGrantPause: (grantId: string) => Promise<import('@gravitas/shared').PilotGrantPauseImpact>
      confirmPilotGrantPause: (preview: import('@gravitas/shared').PilotGrantPauseImpact, choices: import('@gravitas/shared').PilotRunningChoice[]) => Promise<import('@gravitas/shared').PilotGrantPauseWithStopsResult>
      createProject: (input: unknown) => Promise<unknown>
      updateProject: (id: string, patch: unknown) => Promise<unknown | null>
      archiveProject: (id: string) => Promise<unknown | null>
      restoreProject: (id: string) => Promise<unknown | null>
      listTaskArrangementSuggestions: () => Promise<unknown[]>
      applyTaskArrangementSuggestion: (input: unknown) => Promise<unknown>
      deleteProject: (id: string) => Promise<boolean>
      reorderProjects: (orderedIds: string[]) => Promise<boolean>
      listTasks: (projectId: string, filter?: unknown) => Promise<unknown[]>
      getTask: (id: string) => Promise<unknown | null>
      createTask: (projectId: string, input: unknown) => Promise<unknown>
      createSubTask: (parentId: string, input: unknown) => Promise<unknown | null>
      listSubTasks: (parentId: string) => Promise<unknown[]>
      createExecutionSubTask: (taskId: string, input: unknown) => Promise<unknown | null>
      listExecutionSubTasks: (taskId: string) => Promise<unknown[]>
      updateExecutionSubTask: (id: string, patch: unknown) => Promise<unknown | null>
      deleteExecutionSubTask: (id: string) => Promise<boolean>
      listDingTalkTodoRetries: (projectId: string) => Promise<unknown[]>
      retryDingTalkTodo: (eventId: string) => Promise<boolean>
      /** 丢弃一条卡死/孤儿的重试（PH2 修复） */
      dismissRetryTodo: (eventId: string) => Promise<boolean>
      listTaskDependencies: (projectId: string) => Promise<unknown[]>
      createTaskDependency: (taskId: string, dependsOnTaskId: string, type?: string) => Promise<unknown>
      deleteTaskDependency: (id: string) => Promise<boolean>
      listTaskBlockers: (projectId: string) => Promise<unknown[]>
      listProjectWorkItems: (projectId: string) => Promise<unknown[]>
      listMyWork: (assigneeUserId: string) => Promise<unknown[]>
      /** PH2-⑤：我发起/指派的任务 */
      listTasksCreatedBy: (creatorUserId: string) => Promise<unknown[]>
      /** 日程视图：跨项目轻量任务（有 dueDate 且未完成） */
      listAllProjectTasksLite: () => Promise<unknown[]>
      /** 订阅 AI 员工执行活动变化（main→renderer，用于刷新任务/看板） */
      onProjectActivityChanged: (callback: (payload: { projectId?: string; action?: string; summary?: string }) => void) => () => void
      onPollStatusChanged: (callback: (payload: { projectId?: string; platform?: string; taskId?: string; newStatus?: string | null }) => void) => () => void
      listProjectAlerts: (projectId: string) => Promise<unknown[]>
      listProjectActivities: (projectId: string) => Promise<unknown[]>
      generateProjectSummary: (projectId: string) => Promise<unknown>
      listProjectTemplates: () => Promise<unknown[]>
      createProjectTemplate: (projectId: string, name: string, description?: string) => Promise<unknown>
      applyProjectTemplate: (templateId: string, projectName: string) => Promise<unknown>
      sendProjectSummaryToDingTalk: (projectId: string) => Promise<unknown>
      sendProjectSummaryToFeishu: (projectId: string, chatId: string) => Promise<unknown>
      updateTask: (id: string, patch: unknown) => Promise<unknown | null>
      deleteTask: (id: string) => Promise<boolean>
      createTaskDraft: (projectId: string, input: unknown) => Promise<unknown>
      confirmTaskDraft: (id: string) => Promise<unknown | null>
      rejectTaskDraft: (id: string) => Promise<boolean>
      importMeetingNote: (projectId: string, input: unknown) => Promise<unknown>
      listMeetingNotes: (projectId: string) => Promise<unknown[]>
      getMeetingNote: (id: string) => Promise<unknown | null>
      importAndExtract: (projectId: string, title: string, content: string) => Promise<unknown>
      fetchDingTalkDoc: (projectId: string, docUrl: string) => Promise<unknown>
      fetchFeishuDoc: (projectId: string, docUrl: string) => Promise<unknown>
      listBriefReceipts: (projectId: string) => Promise<unknown[]>
      listBriefReceiptsByTask: (taskId: string) => Promise<unknown[]>
      sendBrief: (taskId: string) => Promise<unknown>
      testDingTalkConnection: (sendTestMessage?: boolean) => Promise<unknown>
      testFeishuConnection: () => Promise<unknown>
      getKanbanBoard: (projectId: string) => Promise<unknown>
      getProjectProgress: (projectId: string) => Promise<unknown>
      listTaskStatuses: (projectId: string) => Promise<unknown[]>
      createTaskStatus: (projectId: string, input: unknown) => Promise<unknown>
      updateTaskStatusDef: (projectId: string, statusId: string, patch: unknown) => Promise<unknown | null>
      deleteTaskStatus: (projectId: string, statusId: string, migrateToStatusId: string) => Promise<boolean>
      reorderTaskStatuses: (projectId: string, orderedIds: string[]) => Promise<unknown[]>
      reorderTask: (id: string, input: unknown) => Promise<unknown>
      getTaskTokenUsage: (taskId: string) => Promise<{ taskId: string; totalTokens: number; totalCostUsd: number; activeSessionTokens: number; sessions: Array<{ sessionId: string; status: string; tokens: number; costUsd: number; startedAt: number }> }>
      getProjectAiCost: (projectId: string) => Promise<unknown>
      saveUserMapping: (input: unknown) => Promise<unknown>
      getUserMapping: (paaUserId: string) => Promise<unknown | null>
      listUserMappings: () => Promise<unknown[]>
      deleteUserMapping: (paaUserId: string) => Promise<boolean>
      syncTask: (taskId: string, platform: 'feishu' | 'dingtalk') => Promise<unknown>
      getSyncStatus: (taskId: string, platform: 'feishu' | 'dingtalk') => Promise<unknown>
      assessTaskRisk: (taskId: string) => Promise<unknown>
      saveCompletionNotes: (taskId: string, notes: string) => Promise<unknown>
      startPolling: (projectId: string, platform: 'feishu' | 'dingtalk', intervalMs?: number) => Promise<unknown>
      stopPolling: (projectId: string, platform: 'feishu' | 'dingtalk') => Promise<unknown>
      generateRiskReport: (projectId: string) => Promise<unknown>
      searchContactsAll: (keyword?: string) => Promise<unknown>
      syncMembersAll: () => Promise<import('@gravitas/shared').MemberSyncAllResult>
      syncMembersFeishu: () => Promise<import('@gravitas/shared').MemberSyncResult>
      syncMembersDingtalk: () => Promise<import('@gravitas/shared').MemberSyncResult>
      listMembers: (filter?: { kind?: string; q?: string; activeOnly?: boolean }) => Promise<import('@gravitas/shared').MemberResult[]>
      /** 按名字确保成员存在（不存在则建 human 成员），供任务指派统一写 member_id */
      ensureMemberByName: (displayName: string) => Promise<import('@gravitas/shared').MemberResult>
      getMember: (memberId: string) => Promise<import('@gravitas/shared').MemberResult | null>
      listMemberDirectory: (filter?: { kind?: string; q?: string; activeOnly?: boolean }) => Promise<import('@gravitas/shared').MemberResult[]>
      countMemberDirectory: () => Promise<{ human: number; agent: number; bot: number }>
    }
    /** Project ↔ AgentWorkspace 多对多绑定（仅授权，不自动共享资料） */
    projectWorkspace: {
      bind: (projectId: string, workspaceId: string) => Promise<import('@gravitas/shared').ProjectWorkspaceBinding | null>
      unbind: (projectId: string, workspaceId: string) => Promise<boolean>
      listByProject: (projectId: string) => Promise<import('@gravitas/shared').ProjectWorkspaceBinding[]>
      listByWorkspace: (workspaceId: string) => Promise<import('@gravitas/shared').ProjectWorkspaceBinding[]>
      listCollaborationRuns: (projectId: string, workspaceId: string, runId?: string) => Promise<import('@gravitas/shared').WorkspaceCollaborationRun[]>
      listFileChanges: (projectId: string, workspaceId: string) => Promise<import('@gravitas/shared').ProjectWorkspaceFileChangesView>
      openFilePreview: (projectId: string, workspaceId: string, path: string) => Promise<void>
      getGitDiff: (projectId: string, workspaceId: string, path: string) => Promise<import('@gravitas/shared').ProjectWorkspaceGitDiff>
      getFileChangePolicy: (projectId: string, workspaceId: string) => Promise<import('@gravitas/shared').ProjectFileChangePolicy | null>
      setFileChangePolicy: (projectId: string, workspaceId: string, enabled: boolean) => Promise<import('@gravitas/shared').ProjectFileChangePolicy | null>
    }
    // --- AI 员工（Agent Employee） ---
    agentEmployees: {
      list: () => Promise<import('@gravitas/shared').AgentEmployeeResult[]>
      get: (id: string) => Promise<import('@gravitas/shared').AgentEmployeeResult | null>
      create: (input: import('@gravitas/shared').CreateAgentEmployeeInput) => Promise<import('@gravitas/shared').AgentEmployeeResult>
      update: (id: string, patch: import('@gravitas/shared').UpdateAgentEmployeeInput) => Promise<import('@gravitas/shared').AgentEmployeeResult | null>
      delete: (id: string) => Promise<boolean>
      listExecutionsByEntity: (entityType: 'task' | 'subTask', entityId: string) => Promise<import('@gravitas/shared').AgentExecutionResult[]>
      listExecutionsByAgent: (agentId: string, limit?: number) => Promise<import('@gravitas/shared').AgentExecutionResult[]>
      /** 研发 Review：任务评审汇总 */
      getTaskReview: (taskId: string) => Promise<import('@gravitas/shared').TaskReviewSummary>
      /** AI 任务前置检查：只读返回用户可读阻塞列表与阶段（R-P0-08） */
      getTaskReadiness: (taskId: string) => Promise<import('@gravitas/shared').ProjectTaskReadiness>
      /** 研发 Review：冻结快照单文件新旧内容 */
      getSnapshotDiff: (executionId: string, filePath: string) => Promise<import('@gravitas/shared').DevelopmentSnapshotDiff>
      /** 文件委派：新建或关联任务（不派发执行） */
      prepareControlledTask: (input: import('@gravitas/shared').PrepareControlledTaskInput) => Promise<{ taskId: string; created: boolean }>
      getControlledTaskStartPreview: (taskId: string) => Promise<import('@gravitas/shared').ControlledTaskStartPreview>
      startControlledTask: (input: import('@gravitas/shared').StartControlledTaskInput) => Promise<import('@gravitas/shared').ControlledTaskStartResult>
      prepareFileDelegation: (input: import('@gravitas/shared').PrepareFileDelegationInput) => Promise<{ taskId: string; created: boolean }>
      /** 研发返工：记录意见并幂等派发 */
      requestChanges: (taskId: string, comment: string) => Promise<{ taskId: string } | null>
      /** 人工验收通过（local-user 必须是登记验收人） */
      acceptDelivery: (taskId: string, deliveryId: string, input: { evidence: string; completedCriteria?: string[]; expectedVersion?: number }) => Promise<unknown>
      /** 人工退回 */
      rejectDelivery: (taskId: string, deliveryId: string, comment: string, reasonCode?: import('@gravitas/shared').ProjectJudgmentReasonCode, expectedVersion?: number) => Promise<unknown>
      /** 研发验证：运行白名单命令并采集真实退出码 */
      runValidation: (taskId: string, command: string) => Promise<import('@gravitas/shared').DevelopmentValidationResult>
      /** 研发验证：列出验证记录 */
      listValidations: (taskId: string) => Promise<import('@gravitas/shared').DevelopmentValidationResult[]>
      /** 确认应用：预检并下发操作清单（不写入） */
      prepareApply: (taskId: string) => Promise<import('@gravitas/shared').DevelopmentApplyManifest>
      /** 确认应用：二次校验后字节级写入（保留为未提交改动） */
      confirmApply: (operationId: string) => Promise<import('@gravitas/shared').DevelopmentApplyOperation & { taskCompleted: boolean; taskError?: string }>
      rejectApply: (operationId: string) => Promise<import('@gravitas/shared').DevelopmentApplyOperation>
      /** 确认应用：查询操作状态与恢复分类 */
      getApplyStatus: (taskId: string) => Promise<import('@gravitas/shared').DevelopmentApplyStatusInfo>
      cancelExecution: (executionId: string) => Promise<import('@gravitas/shared').CancelAgentExecutionResult>
      listCapabilityVersions: (agentId: string) => Promise<unknown[]>
      listLearningSamples: (agentId: string) => Promise<unknown[]>
      excludeLearningSample: (sampleId: string) => Promise<unknown | null>
      reviewLearningSample: (sampleId: string, evidenceSummary: string) => Promise<unknown | null>
      getCapabilityObservations: (agentId: string) => Promise<import('@gravitas/shared').AgentEmployeeCapabilityObservationResult[]>
      rollbackCapabilityVersion: (agentId: string, versionId: string, reason: string) => Promise<import('@gravitas/shared').AgentEmployeeCapabilityRollbackAuditResult>
      listCapabilityRollbackAudits: (agentId: string) => Promise<import('@gravitas/shared').AgentEmployeeCapabilityRollbackAuditResult[]>
      listCapabilityApprovals: () => Promise<import('@gravitas/shared').ProactiveApproval[]>
      resolveCapabilityApproval: (id: string, decision: 'approve' | 'reject', reason?: string) => Promise<import('@gravitas/shared').ProactiveApproval | null>
      runCapabilityEvaluation: (input: import('@gravitas/shared').RunAgentEmployeeCapabilityEvaluationInput) => Promise<import('@gravitas/shared').AgentEmployeeCapabilityEvaluationResult>
      getCapabilityHealth: (agentId: string, windowDays?: number) => Promise<import('@gravitas/shared').AgentEmployeeCapabilityHealthResult[]>
      listCapabilityCanary: (agentId: string) => Promise<import('@gravitas/shared').AgentEmployeeCanaryConfigResult[]>
      enableCapabilityCanary: (input: { agentId: string; scope: 'role' | 'workspace'; workspaceId?: string; candidateVersionId: string; percent: number; maxFailureRate?: number; maxReworkRate?: number }) => Promise<import('@gravitas/shared').AgentEmployeeCanaryConfigResult>
      disableCapabilityCanary: (agentId: string, scope: 'role' | 'workspace', reason?: string) => Promise<import('@gravitas/shared').AgentEmployeeCanaryConfigResult | undefined>
      getCapabilityDependencyGraph: (agentId: string) => Promise<import('@gravitas/shared').AgentEmployeeCapabilityDependencyGraphResult>
      previewCapabilityConflicts: (input: { roleContent?: string; workspaceContent?: string }) => Promise<import('@gravitas/shared').CapabilityConflictFindingResult[]>
      getGovernancePolicy: () => Promise<import('@gravitas/shared').EmployeeCapabilityGovernancePolicyResult>
      updateGovernancePolicy: (patch: Partial<import('@gravitas/shared').EmployeeCapabilityGovernancePolicyResult>) => Promise<{ policy: import('@gravitas/shared').EmployeeCapabilityGovernancePolicyResult; audits: import('@gravitas/shared').EmployeeCapabilityGovernanceAuditResult[] }>
      listGovernanceAudits: () => Promise<import('@gravitas/shared').EmployeeCapabilityGovernanceAuditResult[]>
      previewSampleRetention: (agentId: string, retentionDays: number | null) => Promise<import('@gravitas/shared').AgentEmployeeSampleRetentionPreviewResult>
      deleteLearningSamples: (ids: string[]) => Promise<number>
      getEvolutionLedger: (agentIds?: string[], windowDays?: number) => Promise<import('@gravitas/shared').AgentEmployeeEvolutionLedgerResult>
      exportEvolutionPackage: (agentIds?: string[]) => Promise<unknown>
      validateEvolutionPackage: (input: unknown) => Promise<import('@gravitas/shared').EvolutionPackageValidationResult>
      previewCapabilityRollback: (agentId: string, versionId: string) => Promise<import('@gravitas/shared').AgentEmployeeCapabilityRollbackPreviewResult>
      getCapabilityAlerts: (agentId: string, windowDays?: number) => Promise<import('@gravitas/shared').AgentEmployeeCapabilityAlertResult[]>
      scanSampleContent: (text: string) => Promise<import('@gravitas/shared').SampleSensitiveFindingResult[]>
      listBenchmarkVersionHistory: (benchmarkId: string) => Promise<import('@gravitas/shared').BenchmarkVersionHistoryEntryResult[]>
      getScanSchedule: () => Promise<import('@gravitas/shared').EmployeeCapabilityScanScheduleResult>
      updateScanSchedule: (input: { enabled: boolean; intervalHours?: number }) => Promise<import('@gravitas/shared').EmployeeCapabilityScanScheduleResult>
      runScanIfDue: () => Promise<{ ran: boolean; created: number; skipped: number }>
    }

    // --- 新媒体运营本地工作台 ---
    newMedia: {
      editorial: {
        createVideoSample: () => Promise<import('@gravitas/shared').EditorialTopic>
        createTopic: (input: import('@gravitas/shared').EditorialTopicInput) => Promise<import('@gravitas/shared').EditorialTopic>
        listTopics: () => Promise<import('@gravitas/shared').EditorialTopic[]>
        startProduction: (topicId: string) => Promise<boolean>
        getTopic: (topicId: string) => Promise<import('@gravitas/shared').EditorialTopicView>
        review: (input: import('@gravitas/shared').EditorialReviewInput) => Promise<import('@gravitas/shared').EditorialReview>
        generateImage: (input: import('@gravitas/shared').EditorialImageInput) => Promise<void>
        getSeedanceBudget: (selection: import('@gravitas/shared').EditorialVideoSelection, mode?: import('@gravitas/shared').EditorialSeedanceBudgetMode) => Promise<import('@gravitas/shared').EditorialSeedanceBudgetStatus>
        saveSeedanceBudget: (selection: import('@gravitas/shared').EditorialVideoSelection, input: import('@gravitas/shared').EditorialSeedanceBudgetInput, mode?: import('@gravitas/shared').EditorialSeedanceBudgetMode) => Promise<import('@gravitas/shared').EditorialSeedanceBudgetStatus>
        listVideoTasks: (topicId: string) => Promise<import('@gravitas/shared').EditorialVideoTask[]>
        queryVideoTask: (topicId: string, receiptId: string) => Promise<import('@gravitas/shared').EditorialVideoProviderStatus>
        listVideoOptions: () => Promise<import('@gravitas/shared').EditorialVideoOption[]>
        generateVideo: (input: import('@gravitas/shared').EditorialCopyReference, engine: import('@gravitas/shared').EditorialVideoEngine | import('@gravitas/shared').EditorialVideoSelection, shot?: import('@gravitas/shared').EditorialVideoShotRevision, withFirstFrame?: boolean) => Promise<void>
        revokeSeedance: (input: import('@gravitas/shared').EditorialCopyReference) => Promise<void>
        assetUrl: (input: import('@gravitas/shared').EditorialCopyReference, assetId: string) => Promise<string>
        exportVideo: (input: import('@gravitas/shared').EditorialCopyReference, assetId?: string) => Promise<boolean>
        prepareVideoOwnerReview: (input: import('@gravitas/shared').EditorialCopyReference, assetId: string, projectId: string) => Promise<import('@gravitas/shared').OwnerMessageFileInput>
        getVideoOwnerReviews: (input: import('@gravitas/shared').EditorialVideoOwnerReviewMessage) => Promise<import('@gravitas/shared').EditorialVideoOwnerReviewView[]>
        decideVideoOwnerReview: (input: import('@gravitas/shared').EditorialVideoOwnerReviewDecision) => Promise<import('@gravitas/shared').EditorialVideoOwnerAcceptance>
        replaceVideoNarration: (input: import('@gravitas/shared').EditorialCopyReference) => Promise<boolean>
        publishWechat: (input: import('@gravitas/shared').EditorialPublishInput & { confirmed: true }) => Promise<void>
        refreshWechat: (topicId: string) => Promise<void>
        publishDouyin: (input: import('@gravitas/shared').EditorialPublishInput & { confirmed: true }) => Promise<void>
        reconcileDouyin: (topicId: string, itemId: string) => Promise<void>
        importDouyinAuthorization: (accountId: string) => Promise<boolean>
        refreshFeedback: (topicId: string) => Promise<void>
        prepareXiaohongshu: (input: import('@gravitas/shared').EditorialPublishInput & { fill?: boolean }) => Promise<void>
        recordXiaohongshu: (input: import('@gravitas/shared').EditorialXhsFeedbackInput) => Promise<void>
      }
      douyin: {
        saveDraft: (input: import('@gravitas/shared').DouyinDraftInput) => Promise<import('@gravitas/shared').NewMediaContentDraft>
        listPublications: () => Promise<import('@gravitas/shared').DouyinPublication[]>
        planPublication: (input: import('@gravitas/shared').DouyinPublicationPlanInput) => Promise<import('@gravitas/shared').DouyinPublication>
        recordPublication: (draftId: string, accountId: string, url: string, digest: string) => Promise<import('@gravitas/shared').DouyinPublication>
        recordMetrics: (input: import('@gravitas/shared').DouyinMetricsInput) => Promise<import('@gravitas/shared').DouyinPublication>
        exportCover: (draftId: string, assetId: string) => Promise<boolean>
      }
      content: {
        listDrafts: () => Promise<import('@gravitas/shared').NewMediaContentDraft[]>
        createDraft: (sourceText: string, platforms: import('@gravitas/shared').NewMediaPlatform[]) => Promise<import('@gravitas/shared').NewMediaContentDraft>
        getDirectorDesignPreview: (draftId: string) => Promise<{ assetId: string; dataUrl: string } | null>
        syncWechatDraft: (input: { draftId: string; accountId: string; assetId: string }) => Promise<import('@gravitas/shared').WechatDraftRecord>
        getWechatSyncStatus: (input: { draftId: string; accountId: string }) => Promise<'uploading' | 'creating' | 'upload_failed' | 'not_created' | 'synced' | null>
        getWechatSyncDetail: (input: { draftId: string; accountId: string }) => Promise<{ status: 'uploading' | 'creating' | 'upload_failed' | 'not_created' | 'synced'; remoteDraftId?: string } | null>
        confirmWechatNotCreated: (input: { draftId: string; accountId: string; confirmed: true }) => Promise<void>
        listPublicationJobs: () => Promise<import('@gravitas/shared').NewMediaPublicationJob[]>
        schedulePublication: (input: { draftId: string; platform: import('@gravitas/shared').NewMediaPlatform; accountId: string; scheduledAt: number }) => Promise<import('@gravitas/shared').NewMediaPublicationJob>
      }
      community: {
        listEngagements: () => Promise<import('@gravitas/shared').NewMediaEngagementItem[]>
        ingestEngagement: (input: { platform: import('@gravitas/shared').NewMediaPlatform; channel: 'comment' | 'direct-message'; author: string; text: string }) => Promise<import('@gravitas/shared').NewMediaEngagementItem>
        createReplyDraft: (engagementId: string) => Promise<import('@gravitas/shared').NewMediaReplyDraft>
      }
      listening: {
        listQueries: () => Promise<import('@gravitas/shared').NewMediaListeningQuery[]>
        createQuery: (keywords: string[]) => Promise<import('@gravitas/shared').NewMediaListeningQuery>
        listMentions: (queryId?: string) => Promise<import('@gravitas/shared').NewMediaMention[]>
        ingestMention: (input: { queryId: string; platform: import('@gravitas/shared').NewMediaPlatform; sourceUrl: string; text: string }) => Promise<import('@gravitas/shared').NewMediaMention>
        getDigest: (queryId: string) => Promise<import('@gravitas/shared').NewMediaListeningDigest>
      }
      analytics: {
        listSnapshots: () => Promise<import('@gravitas/shared').NewMediaMetricSnapshot[]>
        ingestSnapshot: (input: Omit<import('@gravitas/shared').NewMediaMetricSnapshot, 'id'>) => Promise<import('@gravitas/shared').NewMediaMetricSnapshot>
        getReport: (periodStart: number, periodEnd: number) => Promise<import('@gravitas/shared').NewMediaSocialReport>
        listTrends: () => Promise<import('@gravitas/shared').NewMediaTrendItem[]>
        ingestTrend: (input: Omit<import('@gravitas/shared').NewMediaTrendItem, 'id'>) => Promise<import('@gravitas/shared').NewMediaTrendItem>
        getTrendOpportunities: (keywords: string[]) => Promise<import('@gravitas/shared').NewMediaTrendOpportunity[]>
      }
      controlledOutbound: {
        list: () => Promise<import('@gravitas/shared').NewMediaControlledAction[]>
        request: (input: { kind: 'publish' | 'send-reply'; platform: import('@gravitas/shared').NewMediaPlatform; targetId: string; summary: string; accountId?: string }) => Promise<import('@gravitas/shared').NewMediaControlledAction>
        approve: (actionId: string) => Promise<import('@gravitas/shared').NewMediaControlledAction>
        reject: (actionId: string, reason: string) => Promise<import('@gravitas/shared').NewMediaControlledAction>
        simulate: (actionId: string) => Promise<import('@gravitas/shared').NewMediaControlledAction>
        execute: (actionId: string) => Promise<import('@gravitas/shared').NewMediaControlledAction>
        reconcile: (input: { actionId: string; platformAccepted: boolean; note: string }) => Promise<import('@gravitas/shared').NewMediaControlledAction>
        retry: (actionId: string) => Promise<import('@gravitas/shared').NewMediaControlledAction>
        listExecutors: () => Promise<Array<{ kind: string; platform: import('@gravitas/shared').NewMediaPlatform; description: string }>>
        audit: (actionId: string) => Promise<import('@gravitas/shared').NewMediaAuditEntry[]>
      }
      accounts: {
        list: () => Promise<import('@gravitas/shared').NewMediaConnectedAccount[]>
        create: (input: { platform: import('@gravitas/shared').NewMediaPlatform; displayName: string; douyinHandle?: string }) => Promise<import('@gravitas/shared').NewMediaConnectedAccount>
        updateDouyin: (accountId: string, input: { displayName: string; douyinHandle?: string }) => Promise<import('@gravitas/shared').NewMediaConnectedAccount>
        beginAuthorization: (accountId: string) => Promise<import('@gravitas/shared').NewMediaAuthorizationStart>
        validate: (accountId: string) => Promise<import('@gravitas/shared').NewMediaConnectedAccount>
        disconnect: (accountId: string) => Promise<import('@gravitas/shared').NewMediaConnectedAccount>
        remove: (accountId: string) => Promise<void>
        audit: (accountId: string) => Promise<import('@gravitas/shared').NewMediaAccountAuditEntry[]>
        getAdapterInfo: (platform: import('@gravitas/shared').NewMediaPlatform) => Promise<import('@gravitas/shared').NewMediaAdapterInfo>
        getCapabilities: (accountId: string) => Promise<{ capabilities: import('@gravitas/shared').WechatDirectCapabilityState[]; profile: import('@gravitas/shared').WechatDirectAccountProfile | null }>
        connect: (accountId: string) => Promise<import('@gravitas/shared').NewMediaConnectedAccount>
        importCredential: (input: { accountId: string; accountType: 'subscription' | 'service' | 'test'; verificationStatus: 'verified' | 'unverified'; ipWhitelistConfigured: boolean }) => Promise<{ canceled: boolean; account?: import('@gravitas/shared').NewMediaConnectedAccount }>
      }
      publish: {
        list: (accountId?: string) => Promise<import('@gravitas/shared').WechatPublishRecord[]>
        poll: (publishRecordId: string) => Promise<import('@gravitas/shared').WechatPublishRecord>
        reconcileSubmit: (input: { publishRecordId: string; platformAccepted: boolean; publishId?: string; note: string }) => Promise<import('@gravitas/shared').WechatPublishRecord>
      }
      wechatAnalytics: {
        syncUser: (input: { accountId: string; source: 'usersummary' | 'usercumulate'; beginDate: string; endDate: string }) => Promise<import('@gravitas/shared').WechatAnalyticsSyncResult>
        syncArticle: (input: { accountId: string; source: 'articletotal' | 'articlesummary'; beginDate: string; endDate: string }) => Promise<import('@gravitas/shared').WechatAnalyticsSyncResult>
        overview: (accountId: string) => Promise<import('@gravitas/shared').WechatAnalyticsOverview>
      }
      comments: {
        sync: (input: { accountId: string; msgDataId: string; articleIndex?: number; limit?: number }) => Promise<import('@gravitas/shared').WechatCommentSyncResult>
        list: (input: { accountId: string; msgDataId?: string }) => Promise<import('@gravitas/shared').WechatCommentRecord[]>
      }
      automation: {
        listRules: () => Promise<import('@gravitas/shared').NewMediaAutomationRule[]>
        createRule: (input: { accountId: string; platform: import('@gravitas/shared').NewMediaPlatform; kind: 'publish' | 'send-reply'; targetId: string; summaryTemplate: string; cadence: import('@gravitas/shared').NewMediaAutomationCadence; firstRunAt?: number }) => Promise<import('@gravitas/shared').NewMediaAutomationRule>
        setEnabled: (ruleId: string, enabled: boolean, reason?: string) => Promise<import('@gravitas/shared').NewMediaAutomationRule>
        deleteRule: (ruleId: string) => Promise<boolean>
        listRuns: (ruleId?: string) => Promise<import('@gravitas/shared').NewMediaAutomationRun[]>
        tick: () => Promise<{ triggered: number; created: number; failed: number; skipped: number }>
      }
      schema: {
        getInfo: () => Promise<import('@gravitas/shared').NewMediaSchemaInfo>
      }
      reportImport: {
        listContracts: () => Promise<readonly import('@gravitas/shared').NewMediaImportContract[]>
        pickAndPreview: (input: { sourceKind: import('@gravitas/shared').NewMediaImportSourceKind; accountId: string }) => Promise<import('@gravitas/shared').NewMediaImportPickResult>
        cancelPreview: (token: string) => Promise<void>
        commit: (input: { token: string; confirmed: boolean; importedBy: string; allowDuplicateFile?: boolean }) => Promise<import('@gravitas/shared').NewMediaReportImportBatch>
        listBatches: () => Promise<import('@gravitas/shared').NewMediaReportImportBatch[]>
        listRows: (batchId?: string) => Promise<import('@gravitas/shared').NewMediaImportedReportRow[]>
        getInsightReport: (periodStart: number, periodEnd: number) => Promise<import('@gravitas/shared').NewMediaInsightReport>
      }
      seriesPlan: {
        list: () => Promise<import('@gravitas/shared').SeriesPlan[]>
        confirm: (planId: string) => Promise<import('@gravitas/shared').SeriesPlan>
      }
      xiaohongshuHandoff: {
        list: () => Promise<import('@gravitas/shared').XiaohongshuHandoff[]>
        prepare: (draftId: string, accountId: string, expectedDesignAssetId?: string | null) => Promise<import('@gravitas/shared').XiaohongshuHandoff>
        openDraftBrowser: (handoffId: string) => Promise<void>
        fillDraftBrowser: (handoffId: string) => Promise<void>
        verifyDraftBrowser: (handoffId: string) => Promise<void>
        exportCover: (handoffId: string) => Promise<boolean>
        uploadCover: (handoffId: string) => Promise<void>
        exportPackage: (handoffId: string) => Promise<import('@gravitas/shared').XiaohongshuHandoffExportResult>
        confirmPublished: (handoffId: string, actor: string) => Promise<import('@gravitas/shared').XiaohongshuHandoff>
        audit: (handoffId: string) => Promise<import('@gravitas/shared').XiaohongshuHandoffAuditEntry[]>
      }
    }

    // --- 营销能力包 ---
    marketing: {
      // 共享素材
      creative: {
        listProjects: () => Promise<import('@gravitas/shared').CreativeProject[]>
        createProject: (input: unknown) => Promise<import('@gravitas/shared').CreativeProject>
        listAssets: () => Promise<import('@gravitas/shared').CreativeAsset[]>
        createAsset: (input: unknown) => Promise<import('@gravitas/shared').CreativeAsset>
        deleteAsset: (id: string) => Promise<void>
        // 视频生成
        genStoryboard: (input: unknown) => Promise<unknown>
        runPipeline: (options: unknown) => Promise<unknown>
        probeAsset: (videoPath: string) => Promise<unknown>
        checkCredential: (engine: string) => Promise<unknown>
      }
      // 达人 influencer
      influencer: {
        listTalents: () => Promise<import('@gravitas/shared').InfluencerTalent[]>
        getTalent: (id: string) => Promise<import('@gravitas/shared').InfluencerTalent | null>
        createTalent: (input: unknown) => Promise<import('@gravitas/shared').InfluencerTalent>
        updateTalent: (id: string, patch: unknown) => Promise<import('@gravitas/shared').InfluencerTalent | null>
        deleteTalent: (id: string) => Promise<void>
        listBriefs: () => Promise<import('@gravitas/shared').InfluencerBrief[]>
        createBrief: (input: unknown) => Promise<import('@gravitas/shared').InfluencerBrief>
        listDrafts: () => Promise<import('@gravitas/shared').InfluencerDraft[]>
        getDraft: (id: string) => Promise<import('@gravitas/shared').InfluencerDraft | null>
        createDraft: (input: unknown) => Promise<import('@gravitas/shared').InfluencerDraft>
        updateDraft: (id: string, patch: unknown) => Promise<import('@gravitas/shared').InfluencerDraft | null>
        deleteDraft: (id: string) => Promise<void>
      }
      // 广告投放 paid-media
      paidMedia: {
        listCampaigns: () => Promise<import('@gravitas/shared').PaidCampaign[]>
        getCampaign: (id: string) => Promise<import('@gravitas/shared').PaidCampaign | null>
        createCampaign: (input: unknown) => Promise<import('@gravitas/shared').PaidCampaign>
        updateCampaign: (id: string, patch: unknown) => Promise<import('@gravitas/shared').PaidCampaign | null>
        deleteCampaign: (id: string) => Promise<void>
        listControlActions: () => Promise<import('@gravitas/shared').PaidControlAction[]>
        createControlAction: (input: unknown) => Promise<import('@gravitas/shared').PaidControlAction>
        updateControlAction: (id: string, patch: unknown) => Promise<import('@gravitas/shared').PaidControlAction | null>
        listRules: () => Promise<import('@gravitas/shared').PaidRule[]>
        createRule: (input: unknown) => Promise<import('@gravitas/shared').PaidRule>
        updateRule: (id: string, patch: unknown) => Promise<import('@gravitas/shared').PaidRule | null>
      }
    }
  }

  // ===== Proactive Center =====
  proactive: {
    // Schedules
    listSchedules: () => Promise<import('@gravitas/shared').ProactiveSchedule[]>
    listRuns: () => Promise<import('@gravitas/shared').ProactiveTaskRun[]>
    // Monitors
    listMonitors: () => Promise<import('@gravitas/shared').ProactiveMonitor[]>
    createMonitor: (input: unknown) => Promise<import('@gravitas/shared').ProactiveMonitor>
    updateMonitor: (id: string, updates: unknown) => Promise<import('@gravitas/shared').ProactiveMonitor | null>
    deleteMonitor: (id: string) => Promise<boolean>
    setMonitorEnabled: (id: string, enabled: boolean) => Promise<boolean>
    // Recommendations
    listRecommendations: () => Promise<import('@gravitas/shared').ProactiveRecommendation[]>
    getPendingRecommendations: () => Promise<import('@gravitas/shared').ProactiveRecommendation[]>
    refreshRecommendations: () => Promise<import('@gravitas/shared').ProactiveRecommendation[]>
    scanEmployeeCapabilityRecommendations: () => Promise<Array<{ agentId: string; scope: 'role' | 'workspace'; workspaceId?: string; skipped?: string; recommendationId?: string }>>
    acceptRecommendation: (id: string) => Promise<import('@gravitas/shared').ProactiveRecommendation | null>
    dismissRecommendation: (id: string) => Promise<import('@gravitas/shared').ProactiveRecommendation | null>
    deleteRecommendation: (id: string) => Promise<boolean>
    // Approvals
    listApprovals: () => Promise<import('@gravitas/shared').ProactiveApproval[]>
    getPendingApprovals: () => Promise<import('@gravitas/shared').ProactiveApproval[]>
    createTestMemoryApproval: () => Promise<import('@gravitas/shared').ProactiveApproval>
    approveApproval: (id: string, decisionReason?: string) => Promise<import('@gravitas/shared').ProactiveApproval | null>
    rejectApproval: (id: string) => Promise<import('@gravitas/shared').ProactiveApproval | null>
    // Routines
    listRoutineManifests: () => Promise<unknown[]>
    listRoutineInstances: () => Promise<unknown[]>
    createRoutineInstance: (input: { manifestId: string; title: string; inputs?: Record<string, unknown> }) => Promise<unknown | null>
    deleteRoutineInstance: (instanceId: string) => Promise<boolean>
    setRoutineInstanceEnabled: (instanceId: string, enabled: boolean) => Promise<boolean>
    runRoutineInstance: (instanceId: string, target: import('@gravitas/shared').ProactiveExecutionTarget) => Promise<import('@gravitas/shared').ProactiveTaskRun>
    submitSOPCandidate: (candidate: { id: string; title: string; description: string; steps: string[]; sourceSessionId?: string; createdAt: number }, workspaceId: string) => Promise<{ approvalId: string } | null>
    // 验证器设置（固定基线验证配置）
    verifierList: () => Promise<import('@gravitas/shared').VerifierSummary[]>
    verifierSave: (input: import('@gravitas/shared').SaveVerifierInput) => Promise<import('@gravitas/shared').VerifierSummary>
    // Memory Plugin
    listMemoryItems: (kind?: string) => Promise<unknown[]>
    searchMemoryItems: (query: string) => Promise<unknown[]>
    getMemoryStats: () => Promise<unknown>
  }

  // ===== 企业版连接 =====
  /** 连接到企业版服务端 */
  connectToServer: (config: { serverUrl: string; authMode: 'none' | 'local' | 'oidc'; username?: string; password?: string }) => Promise<{ serverUrl: string; authMode: string; scope: { tenantId: string; userId: string; roles: string[] } }>
  /** 断开企业版服务端连接 */
  disconnectFromServer: () => Promise<void>
  /** 获取当前企业版连接状态 */
  getServerConnection: () => Promise<{ serverUrl: string; authMode: string; scope: { tenantId: string; userId: string; roles: string[] } } | null>
  /** 迁移本地数据到服务端 */
  migrateToServer: (options: { phase: string; dryRun?: boolean }) => Promise<{ success: boolean; migrated: number; errors: string[] }>
}

interface MigrationExportResult {
  success: boolean
  filePath: string
  warnings?: string[]
}

/**
 * 实现 ElectronAPI 接口
 */
const electronAPI: ElectronAPI = {
  workbenchBrowser: {
    read: (id, input) => ipcRenderer.invoke(WORKBENCH_BROWSER_IPC_CHANNELS.READ, id, input),
    locateAnswer: (id, key, turnId, citation) => ipcRenderer.invoke(WORKBENCH_BROWSER_IPC_CHANNELS.LOCATE_ANSWER, id, key, turnId, citation),
    fileQuestions: (id, key, turnId, citation) => ipcRenderer.invoke(WORKBENCH_BROWSER_IPC_CHANNELS.FILE_QUESTIONS, id, key, turnId, citation),
    videoImpact: (id, key) => ipcRenderer.invoke(WORKBENCH_BROWSER_IPC_CHANNELS.VIDEO_IMPACT, id, key),
    storyboard: (id, input) => ipcRenderer.invoke(WORKBENCH_BROWSER_IPC_CHANNELS.STORYBOARD, id, input),
    compare: (id, picks, corrects) => ipcRenderer.invoke(WORKBENCH_BROWSER_IPC_CHANNELS.COMPARE, id, picks, corrects),
    remove: (id, snapshotId) => ipcRenderer.invoke(WORKBENCH_BROWSER_IPC_CHANNELS.REMOVE, id, snapshotId),
    data: (id, action) => ipcRenderer.invoke(WORKBENCH_BROWSER_IPC_CHANNELS.DATA, id, action),
    watch: (id, action) => ipcRenderer.invoke(WORKBENCH_BROWSER_IPC_CHANNELS.WATCH, id, action),
    control: (action) => ipcRenderer.invoke(WORKBENCH_BROWSER_IPC_CHANNELS.CONTROL, action),
    resources: (id, server) => ipcRenderer.invoke(WORKBENCH_BROWSER_IPC_CHANNELS.RESOURCES, id, server),
    library: (sessionId, action) => ipcRenderer.invoke(WORKBENCH_BROWSER_IPC_CHANNELS.LIBRARY, sessionId, action),
    bookmark: id => ipcRenderer.invoke(WORKBENCH_BROWSER_IPC_CHANNELS.BOOKMARK, id),
    sync: id => ipcRenderer.invoke(WORKBENCH_BROWSER_IPC_CHANNELS.SYNC, id),
    travel: (id, action) => ipcRenderer.invoke(WORKBENCH_BROWSER_IPC_CHANNELS.TRAVEL, id, action),
    open: input => ipcRenderer.invoke(WORKBENCH_BROWSER_IPC_CHANNELS.OPEN, input),
    navigate: (sessionId, url) => ipcRenderer.invoke(WORKBENCH_BROWSER_IPC_CHANNELS.NAVIGATE, sessionId, url),
    createTab: (sessionId, url) => ipcRenderer.invoke(WORKBENCH_BROWSER_IPC_CHANNELS.CREATE_TAB, sessionId, url),
    selectTab: (sessionId, tabId) => ipcRenderer.invoke(WORKBENCH_BROWSER_IPC_CHANNELS.SELECT_TAB, sessionId, tabId),
    closeTab: (sessionId, tabId) => ipcRenderer.invoke(WORKBENCH_BROWSER_IPC_CHANNELS.CLOSE_TAB, sessionId, tabId),
    reportNotice: (projectId,messageId,latest) => ipcRenderer.invoke(WORKBENCH_BROWSER_IPC_CHANNELS.REPORT_NOTICE,projectId,messageId,latest),
    team: (scope, command) => ipcRenderer.invoke(WORKBENCH_BROWSER_IPC_CHANNELS.TEAM, scope, command),
    rooms: () => ipcRenderer.invoke(WORKBENCH_BROWSER_IPC_CHANNELS.ROOMS),
    room: (id, command) => ipcRenderer.invoke(WORKBENCH_BROWSER_IPC_CHANNELS.ROOM, id, command),
    preview: input => ipcRenderer.invoke(WORKBENCH_BROWSER_IPC_CHANNELS.PREVIEW, input),
    captureSnapshot: (sessionId, mode) => ipcRenderer.invoke(WORKBENCH_BROWSER_IPC_CHANNELS.CAPTURE_SNAPSHOT, sessionId, mode),
    createEvidence: sessionId => ipcRenderer.invoke(WORKBENCH_BROWSER_IPC_CHANNELS.CREATE_EVIDENCE, sessionId),
    locateEvidence: (sessionId, evidenceId) => ipcRenderer.invoke(WORKBENCH_BROWSER_IPC_CHANNELS.LOCATE_EVIDENCE, sessionId, evidenceId),
    setBounds: (sessionId, bounds) => ipcRenderer.invoke(WORKBENCH_BROWSER_IPC_CHANNELS.SET_BOUNDS, sessionId, bounds),
    close: sessionId => ipcRenderer.invoke(WORKBENCH_BROWSER_IPC_CHANNELS.CLOSE, sessionId),
  },
  getAgentRetryReview: sessionId => ipcRenderer.invoke(AGENT_RETRY_REVIEW_IPC.GET, sessionId),
  onAgentRetryReview: callback => {
    const listener = (_event: Electron.IpcRendererEvent, review: AgentRetryReview): void => callback(review)
    ipcRenderer.on(AGENT_RETRY_REVIEW_IPC.UPDATED, listener)
    return () => ipcRenderer.removeListener(AGENT_RETRY_REVIEW_IPC.UPDATED, listener)
  },
  openPerformanceDiagnostics: () => ipcRenderer.invoke('performance-monitor:open-folder'),
  reviewPerformanceHistory: () => ipcRenderer.invoke(PERFORMANCE_REVIEW_CHANNEL),
  getAutomaticPerformanceReview: () => ipcRenderer.invoke(PERFORMANCE_LATEST_REVIEW_CHANNEL),
  onAutomaticPerformanceReview: (callback) => {
    const listener = (): void => callback()
    ipcRenderer.on(PERFORMANCE_REVIEW_UPDATED_CHANNEL, listener)
    return () => ipcRenderer.removeListener(PERFORMANCE_REVIEW_UPDATED_CHANNEL, listener)
  },
  saveAutomaticPerformanceSnapshot: (samples, reason) => ipcRenderer.invoke('performance-monitor:auto', samples, reason),
  onPerformanceMainStall: (callback) => {
    const listener = (): void => callback()
    ipcRenderer.on('performance-monitor:main-stall', listener)
    return () => ipcRenderer.removeListener('performance-monitor:main-stall', listener)
  },
  savePerformanceSnapshot: (samples) => ipcRenderer.invoke('performance-monitor:save', samples),
  // 运行时
  getRuntimeStatus: () => {
    return ipcRenderer.invoke(IPC_CHANNELS.GET_RUNTIME_STATUS)
  },

  reinitRuntime: () => {
    return ipcRenderer.invoke(IPC_CHANNELS.REINIT_RUNTIME)
  },

  createTerminal: (input) => ipcRenderer.invoke(TERMINAL_IPC_CHANNELS.CREATE, input),
  writeTerminal: (input) => ipcRenderer.invoke(TERMINAL_IPC_CHANNELS.INPUT, input),
  resizeTerminal: (input) => ipcRenderer.invoke(TERMINAL_IPC_CHANNELS.RESIZE, input),
  killTerminal: (terminalId) => ipcRenderer.invoke(TERMINAL_IPC_CHANNELS.KILL, terminalId),
  getTerminalSnapshot: (terminalId) => ipcRenderer.invoke(TERMINAL_IPC_CHANNELS.SNAPSHOT, terminalId),
  onTerminalOutput: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: TerminalOutputEvent): void => callback(payload)
    ipcRenderer.on(TERMINAL_IPC_CHANNELS.OUTPUT, listener)
    return () => ipcRenderer.removeListener(TERMINAL_IPC_CHANNELS.OUTPUT, listener)
  },
  onTerminalExit: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: TerminalExitEvent): void => callback(payload)
    ipcRenderer.on(TERMINAL_IPC_CHANNELS.EXIT, listener)
    return () => ipcRenderer.removeListener(TERMINAL_IPC_CHANNELS.EXIT, listener)
  },

  getGitRepoStatus: (dirPath: string) => {
    return ipcRenderer.invoke(IPC_CHANNELS.GET_GIT_REPO_STATUS, dirPath)
  },

  getUnstagedChanges: (dirPath: string, sessionPath?: string, workspaceFilesPath?: string, extraPaths?: string[], sessionId?: string) => {
    return ipcRenderer.invoke(IPC_CHANNELS.GET_UNSTAGED_CHANGES, dirPath, sessionPath, workspaceFilesPath, extraPaths, sessionId)
  },

  getFileDiff: (input: import('@gravitas/shared').GetFileDiffInput) => {
    return ipcRenderer.invoke(IPC_CHANNELS.GET_FILE_DIFF, input)
  },

  getUntrackedContent: (input: import('@gravitas/shared').GetFileDiffInput) => {
    return ipcRenderer.invoke(IPC_CHANNELS.GET_UNTRACKED_CONTENT, input)
  },

  revertFile: (input: import('@gravitas/shared').RevertFileInput) => {
    return ipcRenderer.invoke(IPC_CHANNELS.REVERT_FILE, input)
  },

  getDiffContents: (input: import('@gravitas/shared').GetFileDiffInput) => {
    return ipcRenderer.invoke(IPC_CHANNELS.GET_DIFF_CONTENTS, input)
  },

  openDetachedPreview: (input: DetachedPreviewWindowInput) => {
    return ipcRenderer.invoke(IPC_CHANNELS.OPEN_DETACHED_PREVIEW, input) as Promise<string | null>
  },

  getDetachedPreviewData: (previewId: string) => {
    return ipcRenderer.invoke(IPC_CHANNELS.GET_DETACHED_PREVIEW_DATA, previewId) as Promise<DetachedPreviewWindowData | null>
  },

  // 通用工具
  openExternal: (url: string) => {
    return ipcRenderer.invoke(IPC_CHANNELS.OPEN_EXTERNAL, url)
  },

  // 窗口控制
  windowMinimize: () => {
    return ipcRenderer.invoke(IPC_CHANNELS.WINDOW_MINIMIZE)
  },

  windowMaximize: () => {
    return ipcRenderer.invoke(IPC_CHANNELS.WINDOW_MAXIMIZE)
  },

  windowClose: () => {
    return ipcRenderer.invoke(IPC_CHANNELS.WINDOW_CLOSE)
  },

  windowIsMaximized: () => {
    return ipcRenderer.invoke(IPC_CHANNELS.WINDOW_IS_MAXIMIZED)
  },

  onWindowResize: (callback: () => void) => {
    const handler = (): void => callback()
    window.addEventListener('resize', handler)
    return () => window.removeEventListener('resize', handler)
  },

  // 渠道管理
  listChannels: () => {
    return ipcRenderer.invoke(CHANNEL_IPC_CHANNELS.LIST)
  },

  // ===== Campaign 项目管理 =====

  listCampaigns: () => {
    return ipcRenderer.invoke(CAMPAIGN_IPC_CHANNELS.LIST)
  },

  createCampaign: (input: CreateCampaignInput) => {
    return ipcRenderer.invoke(CAMPAIGN_IPC_CHANNELS.CREATE, input)
  },

  getCampaignById: (id: string) => {
    return ipcRenderer.invoke(CAMPAIGN_IPC_CHANNELS.GET, id)
  },

  updateCampaign: (id: string, input: UpdateCampaignInput) => {
    return ipcRenderer.invoke(CAMPAIGN_IPC_CHANNELS.UPDATE, id, input)
  },

  getPoolKOLs: (campaignId: string) => {
    return ipcRenderer.invoke(CAMPAIGN_IPC_CHANNELS.GET_POOL_KOLS, campaignId)
  },

  importKOLsToPool: (input: import('@gravitas/shared').ImportKOLsToPoolInput) => {
    return ipcRenderer.invoke(CAMPAIGN_IPC_CHANNELS.IMPORT_KOLS, input)
  },

  listAvailableKOLs: (filters?: { platform?: string; category?: string; keywords?: string[] }) => {
    return ipcRenderer.invoke(CAMPAIGN_IPC_CHANNELS.LIST_AVAILABLE_KOLS, filters)
  },

  getCampaignBrief: (campaignId: string, kolId: string) => {
    return ipcRenderer.invoke(CAMPAIGN_IPC_CHANNELS.GET_BRIEF, campaignId, kolId)
  },

  saveCampaignBrief: (input: import('@gravitas/shared').SaveCampaignBriefInput) => {
    return ipcRenderer.invoke(CAMPAIGN_IPC_CHANNELS.SAVE_BRIEF, input)
  },

  advanceCampaignPhase: (id: string) => {
    return ipcRenderer.invoke(CAMPAIGN_IPC_CHANNELS.ADVANCE_PHASE, id)
  },

  setCampaignArchived: (id: string, archived: boolean) => {
    return ipcRenderer.invoke(CAMPAIGN_IPC_CHANNELS.ARCHIVE, id, archived)
  },

  deleteCampaign: (id: string) => {
    return ipcRenderer.invoke(CAMPAIGN_IPC_CHANNELS.DELETE, id)
  },

  listTrashedCampaigns: () => {
    return ipcRenderer.invoke(CAMPAIGN_IPC_CHANNELS.LIST_TRASHED)
  },

  restoreCampaign: (id: string) => {
    return ipcRenderer.invoke(CAMPAIGN_IPC_CHANNELS.RESTORE, id)
  },

  purgeCampaign: (id: string) => {
    return ipcRenderer.invoke(CAMPAIGN_IPC_CHANNELS.PURGE, id)
  },

  addCampaignBuildLog: (input: import('@gravitas/shared').AddCampaignBuildLogInput) => {
    return ipcRenderer.invoke(CAMPAIGN_IPC_CHANNELS.ADD_BUILD_LOG, input)
  },

  listCampaignBuildLogs: (campaignId: string) => {
    return ipcRenderer.invoke(CAMPAIGN_IPC_CHANNELS.LIST_BUILD_LOGS, campaignId)
  },

  ensureCampaignWorkspace: (campaign: import('@gravitas/shared').Campaign) => {
    return ipcRenderer.invoke(CAMPAIGN_IPC_CHANNELS.ENSURE_WORKSPACE, campaign)
  },

  // ===== Campaign 工作流 =====

  getCampaignWorkflow: (campaignId: string) => {
    return ipcRenderer.invoke(CAMPAIGN_IPC_CHANNELS.GET_WORKFLOW, campaignId)
  },

  updateCampaignWorkflowStep: (input: import('@gravitas/shared').UpdateWorkflowStepInput) => {
    return ipcRenderer.invoke(CAMPAIGN_IPC_CHANNELS.UPDATE_WORKFLOW_STEP, input)
  },

  resetCampaignWorkflow: (campaignId: string) => {
    return ipcRenderer.invoke(CAMPAIGN_IPC_CHANNELS.RESET_WORKFLOW, campaignId)
  },

  analyzeABTest: (abTestId: string) => {
    return ipcRenderer.invoke(AB_TEST_IPC_CHANNELS.ANALYZE, abTestId)
  },

  // ===== 达人触达记录 =====

  listOutreachRecords: (input?: import('@gravitas/shared').ListOutreachRecordsInput) => {
    return ipcRenderer.invoke(OUTREACH_IPC_CHANNELS.LIST, input) as Promise<
      import('@gravitas/shared').OutreachRecord[]
    >
  },

  createOutreachRecord: (input: import('@gravitas/shared').CreateOutreachRecordInput) => {
    return ipcRenderer.invoke(OUTREACH_IPC_CHANNELS.CREATE, input) as Promise<
      import('@gravitas/shared').OutreachRecord
    >
  },

  updateOutreachRecord: (input: import('@gravitas/shared').UpdateOutreachRecordInput) => {
    return ipcRenderer.invoke(OUTREACH_IPC_CHANNELS.UPDATE, input) as Promise<
      import('@gravitas/shared').OutreachRecord
    >
  },

  deleteOutreachRecord: (id: string) => {
    return ipcRenderer.invoke(OUTREACH_IPC_CHANNELS.DELETE, id) as Promise<{ success: boolean }>
  },

  getOutreachStats: (campaignId?: string) => {
    return ipcRenderer.invoke(OUTREACH_IPC_CHANNELS.STATS, campaignId)
  },

  checkOutreachDeps: () => {
    return ipcRenderer.invoke(OUTREACH_IPC_CHANNELS.CHECK_DEPS)
  },

  installOutreachDep: (dependencyId: string) => {
    return ipcRenderer.invoke(OUTREACH_IPC_CHANNELS.INSTALL_DEP, dependencyId)
  },

  listWechatSessions: () => {
    return ipcRenderer.invoke(OUTREACH_IPC_CHANNELS.WECHAT_SESSIONS)
  },

  readWechatMessages: (contact: string, limit?: number) => {
    return ipcRenderer.invoke(OUTREACH_IPC_CHANNELS.WECHAT_MESSAGES, contact, limit)
  },

  generateOutreachDraft: (input: { contact: string; messages: import('../main/lib/marketing/wechat-readonly-service').WechatMessage[]; workspaceSlug?: string }) => {
    return ipcRenderer.invoke(OUTREACH_IPC_CHANNELS.GENERATE_DRAFT, input)
  },

  getWechatHistory: (contact: string, limit?: number) => {
    return ipcRenderer.invoke(OUTREACH_IPC_CHANNELS.WECHAT_HISTORY, contact, limit)
  },

  syncWechatConversation: (contact: string, messages: import('../main/lib/marketing/wechat-readonly-service').WechatMessage[]) => {
    return ipcRenderer.invoke(OUTREACH_IPC_CHANNELS.SYNC_CONVERSATION, contact, messages)
  },

  listWechatConversations: () => {
    return ipcRenderer.invoke(OUTREACH_IPC_CHANNELS.WECHAT_CONVERSATIONS)
  },

  markWechatReplied: (contact: string) => {
    return ipcRenderer.invoke(OUTREACH_IPC_CHANNELS.MARK_REPLIED, contact)
  },

  clearWechatHistory: (contact: string) => {
    return ipcRenderer.invoke(OUTREACH_IPC_CHANNELS.CLEAR_HISTORY, contact)
  },

  getBrandContext: (workspaceSlug: string) => {
    return ipcRenderer.invoke(OUTREACH_IPC_CHANNELS.BRAND_CONTEXT, workspaceSlug)
  },

  // ===== KOL 数据管理 =====

  listAllKOLs: () => {
    return ipcRenderer.invoke(KOL_DATA_IPC_CHANNELS.LIST_ALL)
  },

  updateKOL: (input: import('@gravitas/shared').UpdateKOLInput) => {
    return ipcRenderer.invoke(KOL_DATA_IPC_CHANNELS.UPDATE, input)
  },

  deleteKOL: (id: string) => {
    return ipcRenderer.invoke(KOL_DATA_IPC_CHANNELS.DELETE, id)
  },

  recalculateKOLScores: () => {
    return ipcRenderer.invoke(KOL_DATA_IPC_CHANNELS.RECALCULATE_SCORES)
  },

  // ===== 内容审核流水线 =====

  listContentAudits: (campaignId: string) => {
    return ipcRenderer.invoke(CONTENT_AUDIT_IPC_CHANNELS.LIST, campaignId)
  },

  getContentAudit: (auditId: string) => {
    return ipcRenderer.invoke(CONTENT_AUDIT_IPC_CHANNELS.GET, auditId)
  },

  createContentAudit: (input: import('@gravitas/shared').CreateContentAuditInput) => {
    return ipcRenderer.invoke(CONTENT_AUDIT_IPC_CHANNELS.CREATE, input)
  },

  updateContentAuditStatus: (auditId: string, status: 'pending' | 'reviewing' | 'passed' | 'failed') => {
    return ipcRenderer.invoke(CONTENT_AUDIT_IPC_CHANNELS.UPDATE_STATUS, auditId, status)
  },

  // 内容数据追踪
  listContentTracking: (campaignId: string) => {
    return ipcRenderer.invoke(CONTENT_TRACKING_IPC_CHANNELS.LIST, campaignId)
  },

  getContentTracking: (id: string) => {
    return ipcRenderer.invoke(CONTENT_TRACKING_IPC_CHANNELS.GET, id)
  },

  addContentTracking: (input: import('@gravitas/shared').CreateContentTrackingInput) => {
    return ipcRenderer.invoke(CONTENT_TRACKING_IPC_CHANNELS.CREATE, input)
  },

  updateContentTrackingData: (input: import('@gravitas/shared').UpdateContentTrackingDataInput) => {
    return ipcRenderer.invoke(CONTENT_TRACKING_IPC_CHANNELS.UPDATE_DATA, input)
  },

  updateContentTrackingAnalysis: (input: import('@gravitas/shared').UpdateAnalysisInput) => {
    return ipcRenderer.invoke(CONTENT_TRACKING_IPC_CHANNELS.UPDATE_ANALYSIS, input)
  },

  addContentPaidData: (input: import('@gravitas/shared').AddPaidDataInput) => {
    return ipcRenderer.invoke(CONTENT_TRACKING_IPC_CHANNELS.ADD_PAID_DATA, input)
  },

  deleteContentTracking: (id: string) => {
    return ipcRenderer.invoke(CONTENT_TRACKING_IPC_CHANNELS.DELETE, id)
  },

  // 阶段复盘报告
  listPhaseReports: (campaignId: string) => {
    return ipcRenderer.invoke(PHASE_REPORT_IPC_CHANNELS.LIST, campaignId)
  },

  getPhaseReport: (id: string) => {
    return ipcRenderer.invoke(PHASE_REPORT_IPC_CHANNELS.GET, id)
  },

  generatePhaseReport: (input: import('@gravitas/shared').GeneratePhaseReportInput) => {
    return ipcRenderer.invoke(PHASE_REPORT_IPC_CHANNELS.GENERATE, input)
  },

  updatePhaseReport: (id: string, updates: Partial<Pick<import('@gravitas/shared').CampaignPhaseReport, 'aiSummary' | 'aiFindings' | 'aiDecisions' | 'aiRecommendations' | 'aiScaleAdvice' | 'status'>>) => {
    return ipcRenderer.invoke(PHASE_REPORT_IPC_CHANNELS.UPDATE, id, updates)
  },

  finalizePhaseReport: (id: string) => {
    return ipcRenderer.invoke(PHASE_REPORT_IPC_CHANNELS.FINALIZE, id)
  },

  deletePhaseReport: (id: string) => {
    return ipcRenderer.invoke(PHASE_REPORT_IPC_CHANNELS.DELETE, id)
  },

  // ===== AB 测试 =====

  listABTests: (campaignId: string) => {
    return ipcRenderer.invoke(AB_TEST_IPC_CHANNELS.LIST, campaignId)
  },

  getABTest: (id: string) => {
    return ipcRenderer.invoke(AB_TEST_IPC_CHANNELS.GET, id)
  },

  createABTest: (input: import('@gravitas/shared').CreateABTestInput) => {
    return ipcRenderer.invoke(AB_TEST_IPC_CHANNELS.CREATE, input)
  },

  updateABTest: (id: string, updates: Partial<Pick<import('@gravitas/shared').CampaignABTest, 'testName' | 'hypothesis' | 'variableType' | 'variableDescription' | 'controlGroupDefinition' | 'testGroupDefinition' | 'startDate' | 'endDate' | 'status' | 'winnerGroup' | 'winnerReason' | 'scaleRecommendation'>>) => {
    return ipcRenderer.invoke(AB_TEST_IPC_CHANNELS.UPDATE, id, updates)
  },

  completeABTest: (id: string, winnerGroup: string, winnerReason: string, scaleRecommendation: string) => {
    return ipcRenderer.invoke(AB_TEST_IPC_CHANNELS.COMPLETE, id, winnerGroup, winnerReason, scaleRecommendation)
  },

  deleteABTest: (id: string) => {
    return ipcRenderer.invoke(AB_TEST_IPC_CHANNELS.DELETE, id)
  },

  listVideoAssets: (campaignId: string) => {
    return ipcRenderer.invoke(VIDEO_ASSET_IPC_CHANNELS.LIST, campaignId)
  },

  deleteVideoAsset: (campaignId: string, filePath: string) => {
    return ipcRenderer.invoke(VIDEO_ASSET_IPC_CHANNELS.DELETE, campaignId, filePath)
  },

  renameVideoAsset: (campaignId: string, filePath: string, newName: string) => {
    return ipcRenderer.invoke(VIDEO_ASSET_IPC_CHANNELS.RENAME, campaignId, filePath, newName)
  },

  getABTestResults: (abTestId: string) => {
    return ipcRenderer.invoke(AB_TEST_IPC_CHANNELS.GET_RESULTS, abTestId)
  },

  updateABTestResult: (input: import('@gravitas/shared').UpdateABTestResultInput) => {
    return ipcRenderer.invoke(AB_TEST_IPC_CHANNELS.UPDATE_RESULT, input)
  },

  createChannel: (input: ChannelCreateInput) => {
    return ipcRenderer.invoke(CHANNEL_IPC_CHANNELS.CREATE, input)
  },

  updateChannel: (id: string, input: ChannelUpdateInput) => {
    return ipcRenderer.invoke(CHANNEL_IPC_CHANNELS.UPDATE, id, input)
  },

  deleteChannel: (id: string) => {
    return ipcRenderer.invoke(CHANNEL_IPC_CHANNELS.DELETE, id)
  },

  decryptApiKey: (channelId: string) => {
    return ipcRenderer.invoke(CHANNEL_IPC_CHANNELS.DECRYPT_KEY, channelId)
  },

  testChannel: (channelId: string) => {
    return ipcRenderer.invoke(CHANNEL_IPC_CHANNELS.TEST, channelId)
  },

  testChannelDirect: (input: FetchModelsInput) => {
    return ipcRenderer.invoke(CHANNEL_IPC_CHANNELS.TEST_DIRECT, input)
  },

  fetchModels: (input: FetchModelsInput) => {
    return ipcRenderer.invoke(CHANNEL_IPC_CHANNELS.FETCH_MODELS, input)
  },

  getChannelPlanQuota: (channelId: string) => {
    return ipcRenderer.invoke(CHANNEL_IPC_CHANNELS.GET_PLAN_QUOTA, channelId)
  },

  loginGithubCopilot: () => {
    return ipcRenderer.invoke(CHANNEL_IPC_CHANNELS.LOGIN_GITHUB_COPILOT)
  },

  cancelGithubCopilotLogin: () => {
    return ipcRenderer.invoke(CHANNEL_IPC_CHANNELS.CANCEL_GITHUB_COPILOT_LOGIN)
  },

  onGithubCopilotDeviceCode: (listener: (deviceCode: import('@gravitas/shared').GithubCopilotOAuthDeviceCode) => void) => {
    const handler = (_event: unknown, payload: { type: string; deviceCode: import('@gravitas/shared').GithubCopilotOAuthDeviceCode }) => {
      if (payload?.type === 'device_code') listener(payload.deviceCode)
    }
    ipcRenderer.on(CHANNEL_IPC_CHANNELS.LOGIN_GITHUB_COPILOT, handler as never)
    return () => {
      ipcRenderer.removeListener(CHANNEL_IPC_CHANNELS.LOGIN_GITHUB_COPILOT, handler as never)
    }
  },

  loginOpenAICodex: () => {
    return ipcRenderer.invoke(CHANNEL_IPC_CHANNELS.LOGIN_OPENAI_CODEX)
  },

  cancelOpenAICodexLogin: () => {
    return ipcRenderer.invoke(CHANNEL_IPC_CHANNELS.CANCEL_OPENAI_CODEX_LOGIN)
  },

  onOpenAICodexLoginEvent: (listener: (event: { type: 'device_code'; deviceCode: import('@gravitas/shared').CodexOAuthDeviceCode } | { type: 'auth_url'; url: string }) => void) => {
    const handler = (_event: unknown, payload: { type: string; deviceCode?: import('@gravitas/shared').CodexOAuthDeviceCode; url?: string }) => {
      if (payload?.type === 'device_code' && payload.deviceCode) {
        listener({ type: 'device_code', deviceCode: payload.deviceCode })
      } else if (payload?.type === 'auth_url' && payload.url) {
        listener({ type: 'auth_url', url: payload.url })
      }
    }
    ipcRenderer.on(CHANNEL_IPC_CHANNELS.LOGIN_OPENAI_CODEX, handler as never)
    return () => {
      ipcRenderer.removeListener(CHANNEL_IPC_CHANNELS.LOGIN_OPENAI_CODEX, handler as never)
    }
  },

  // 对话管理
  listConversations: () => {
    return ipcRenderer.invoke(CHAT_IPC_CHANNELS.LIST_CONVERSATIONS)
  },

  createConversation: (title?: string, modelId?: string, channelId?: string) => {
    return ipcRenderer.invoke(CHAT_IPC_CHANNELS.CREATE_CONVERSATION, title, modelId, channelId)
  },

  getConversationMessages: (id: string) => {
    return ipcRenderer.invoke(CHAT_IPC_CHANNELS.GET_MESSAGES, id)
  },

  getRecentMessages: (id: string, limit: number) => {
    return ipcRenderer.invoke(CHAT_IPC_CHANNELS.GET_RECENT_MESSAGES, id, limit)
  },

  updateConversationTitle: (id: string, title: string, expectedTitle?: string) => {
    return ipcRenderer.invoke(CHAT_IPC_CHANNELS.UPDATE_TITLE, id, title, expectedTitle)
  },

  updateConversationModel: (id: string, modelId: string, channelId: string) => {
    return ipcRenderer.invoke(CHAT_IPC_CHANNELS.UPDATE_MODEL, id, modelId, channelId)
  },

  deleteConversation: (id: string) => {
    return ipcRenderer.invoke(CHAT_IPC_CHANNELS.DELETE_CONVERSATION, id)
  },

  togglePinConversation: (id: string) => {
    return ipcRenderer.invoke(CHAT_IPC_CHANNELS.TOGGLE_PIN, id)
  },

  toggleArchiveConversation: (id: string) => {
    return ipcRenderer.invoke(CHAT_IPC_CHANNELS.TOGGLE_ARCHIVE, id)
  },

  searchConversationMessages: (query: string) => {
    return ipcRenderer.invoke(CHAT_IPC_CHANNELS.SEARCH_MESSAGES, query)
  },

  // 教程
  getTutorialContent: () => {
    return ipcRenderer.invoke(CHAT_IPC_CHANNELS.GET_TUTORIAL_CONTENT)
  },

  createWelcomeConversation: () => {
    return ipcRenderer.invoke(CHAT_IPC_CHANNELS.CREATE_WELCOME_CONVERSATION)
  },

  // 消息发送
  sendMessage: (input: ChatSendInput) => {
    return ipcRenderer.invoke(CHAT_IPC_CHANNELS.SEND_MESSAGE, input)
  },

  stopGeneration: (conversationId: string) => {
    return ipcRenderer.invoke(CHAT_IPC_CHANNELS.STOP_GENERATION, conversationId)
  },

  executeQueuedMessage: (conversationId: string, queueId: string) => {
    return ipcRenderer.invoke(CHAT_IPC_CHANNELS.EXECUTE_QUEUED, { conversationId, queueId })
  },

  withdrawQueuedMessage: (conversationId: string, queueId: string) => {
    return ipcRenderer.invoke(CHAT_IPC_CHANNELS.WITHDRAW_QUEUED, { conversationId, queueId })
  },

  deleteMessage: (conversationId: string, messageId: string) => {
    return ipcRenderer.invoke(CHAT_IPC_CHANNELS.DELETE_MESSAGE, conversationId, messageId)
  },

  truncateMessagesFrom: (
    conversationId: string,
    messageId: string,
    preserveFirstMessageAttachments = false,
  ) => {
    return ipcRenderer.invoke(
      CHAT_IPC_CHANNELS.TRUNCATE_MESSAGES_FROM,
      conversationId,
      messageId,
      preserveFirstMessageAttachments,
    )
  },

  updateContextDividers: (conversationId: string, dividers: string[]) => {
    return ipcRenderer.invoke(CHAT_IPC_CHANNELS.UPDATE_CONTEXT_DIVIDERS, conversationId, dividers)
  },

  generateTitle: (input: GenerateTitleInput) => {
    return ipcRenderer.invoke(CHAT_IPC_CHANNELS.GENERATE_TITLE, input)
  },

  // 附件管理
  saveAttachment: (input: AttachmentSaveInput) => {
    return ipcRenderer.invoke(CHAT_IPC_CHANNELS.SAVE_ATTACHMENT, input)
  },

  readAttachment: (localPath: string) => {
    return ipcRenderer.invoke(CHAT_IPC_CHANNELS.READ_ATTACHMENT, localPath)
  },

  saveImageAs: (localPath: string, defaultFilename: string) => {
    return ipcRenderer.invoke(CHAT_IPC_CHANNELS.SAVE_IMAGE_AS, localPath, defaultFilename)
  },

  saveResourceFileAs: (resourceRelativePath: string, defaultFilename: string) => {
    return ipcRenderer.invoke(CHAT_IPC_CHANNELS.SAVE_RESOURCE_FILE_AS, resourceRelativePath, defaultFilename)
  },

  deleteAttachment: (localPath: string) => {
    return ipcRenderer.invoke(CHAT_IPC_CHANNELS.DELETE_ATTACHMENT, localPath)
  },

  openFileDialog: () => {
    return ipcRenderer.invoke(CHAT_IPC_CHANNELS.OPEN_FILE_DIALOG)
  },

  extractAttachmentText: (localPath: string) => {
    return ipcRenderer.invoke(CHAT_IPC_CHANNELS.EXTRACT_ATTACHMENT_TEXT, localPath)
  },

  // 用户档案
  getUserProfile: () => {
    return ipcRenderer.invoke(USER_PROFILE_IPC_CHANNELS.GET)
  },

  updateUserProfile: (updates: Partial<UserProfile>) => {
    return ipcRenderer.invoke(USER_PROFILE_IPC_CHANNELS.UPDATE, updates)
  },

  // TypeSafe 判断服务
  getTypeSafeJudgmentSettings: () => ipcRenderer.invoke(TYPESAFE_JUDGMENT_IPC_CHANNELS.GET_SETTINGS),
  updateTypeSafeJudgmentSettings: (input: import('@gravitas/shared').UpdateTypeSafeJudgmentSettingsInput) => (
    ipcRenderer.invoke(TYPESAFE_JUDGMENT_IPC_CHANNELS.UPDATE_SETTINGS, input)
  ),
  clearTypeSafeApiKey: () => ipcRenderer.invoke(TYPESAFE_JUDGMENT_IPC_CHANNELS.CLEAR_API_KEY),
  testTypeSafeConnection: () => ipcRenderer.invoke(TYPESAFE_JUDGMENT_IPC_CHANNELS.TEST_CONNECTION),
  recordTypeSafeRecommendationFeedback: (feedback: import('@gravitas/shared').TypeSafeRecommendationFeedback) => (
    ipcRenderer.invoke(TYPESAFE_JUDGMENT_IPC_CHANNELS.RECORD_FEEDBACK, feedback)
  ),

  // Companion 远程访问（手机浏览器）
  companion: {
    /** 生成一次性配对码（120 秒有效，单次使用） */
    generatePairingCode: (): Promise<string> => {
      return ipcRenderer.invoke(COMPANION_IPC_CHANNELS.GENERATE_PAIRING_CODE)
    },
    /** 查询服务状态（是否运行、端口、局域网访问地址） */
    getStatus: (): Promise<{ running: boolean; port: number; lanUrl?: string }> => {
      return ipcRenderer.invoke(COMPANION_IPC_CHANNELS.GET_STATUS)
    },
  },

  // 应用设置
  getSettings: () => {
    return ipcRenderer.invoke(SETTINGS_IPC_CHANNELS.GET)
  },

  updateSettings: (updates: Partial<AppSettings>) => {
    return ipcRenderer.invoke(SETTINGS_IPC_CHANNELS.UPDATE, updates)
  },

  updateSettingsSync: (updates: Partial<AppSettings>) => {
    return ipcRenderer.sendSync(SETTINGS_IPC_CHANNELS.UPDATE_SYNC, updates)
  },

  // 订阅与权益
  getSubscriptionState: () => {
    return ipcRenderer.invoke(SUBSCRIPTION_IPC_CHANNELS.GET_STATE)
  },

  // ===== 知识库（免费版基础能力） =====
  knowledge: {
    // Vault 管理
    listVaults: () => ipcRenderer.invoke(KNOWLEDGE_IPC_CHANNELS.LIST_VAULTS) as Promise<import('@gravitas/shared').KnowledgeVault[]>,
    createVault: (input: Omit<import('@gravitas/shared').KnowledgeVault, 'id' | 'createdAt' | 'lastIndexedAt'>) => ipcRenderer.invoke(KNOWLEDGE_IPC_CHANNELS.CREATE_VAULT, input) as Promise<import('@gravitas/shared').KnowledgeVault>,
    updateVault: (id: string, patch: Partial<import('@gravitas/shared').KnowledgeVault>) => ipcRenderer.invoke(KNOWLEDGE_IPC_CHANNELS.UPDATE_VAULT, id, patch) as Promise<import('@gravitas/shared').KnowledgeVault | null>,
    deleteVault: (id: string) => ipcRenderer.invoke(KNOWLEDGE_IPC_CHANNELS.DELETE_VAULT, id) as Promise<boolean>,

    // 索引
    indexVault: (vaultId: string) => ipcRenderer.invoke(KNOWLEDGE_IPC_CHANNELS.INDEX_VAULT, vaultId) as Promise<{ indexed: number; errors: string[] }>,
    indexAllVaults: () => ipcRenderer.invoke(KNOWLEDGE_IPC_CHANNELS.INDEX_ALL_VAULTS) as Promise<Array<{ vaultId: string; indexed: number; errors: string[] }>>,

    // 搜索
    searchNotes: (query: string, vaultId?: string) => ipcRenderer.invoke(KNOWLEDGE_IPC_CHANNELS.SEARCH_NOTES, query, vaultId) as Promise<import('@gravitas/shared').KnowledgeSearchResult[]>,
    searchNotesWithAvailability: (query, vaultId) => ipcRenderer.invoke(KNOWLEDGE_IPC_CHANNELS.SEARCH_NOTES_WITH_AVAILABILITY, query, vaultId),
    searchByTag: (tag: string, vaultId?: string) => ipcRenderer.invoke(KNOWLEDGE_IPC_CHANNELS.SEARCH_BY_TAG, tag, vaultId) as Promise<import('@gravitas/shared').KnowledgeNote[]>,
    getAllTags: (vaultId?: string) => ipcRenderer.invoke(KNOWLEDGE_IPC_CHANNELS.GET_ALL_TAGS, vaultId) as Promise<Array<{ tag: string; count: number }>>,

    // 笔记
    getNote: (id: string) => ipcRenderer.invoke(KNOWLEDGE_IPC_CHANNELS.GET_NOTE, id) as Promise<import('@gravitas/shared').KnowledgeNote | null>,
    listNotes: (vaultId?: string) => ipcRenderer.invoke(KNOWLEDGE_IPC_CHANNELS.LIST_NOTES, vaultId) as Promise<import('@gravitas/shared').KnowledgeNote[]>,
    deleteNote: (id: string) => ipcRenderer.invoke(KNOWLEDGE_IPC_CHANNELS.DELETE_NOTE, id) as Promise<boolean>,

    // 图谱
    getGraph: (vaultId?: string) => ipcRenderer.invoke(KNOWLEDGE_IPC_CHANNELS.GET_GRAPH, vaultId) as Promise<import('@gravitas/shared').KnowledgeGraph>,
    getLinkSuggestions: (vaultId?: string, threshold?: number, limit?: number) => ipcRenderer.invoke(KNOWLEDGE_IPC_CHANNELS.GET_LINK_SUGGESTIONS, vaultId, threshold, limit) as Promise<import('@gravitas/shared').KnowledgeLinkSuggestion[]>,
    buildKnowledgeGraph: (kbId: string) => ipcRenderer.invoke(KNOWLEDGE_IPC_CHANNELS.BUILD_KNOWLEDGE_GRAPH, kbId) as Promise<{ available: boolean; record?: unknown; error?: string }>,
    getGraphBuildStatus: (kbId: string) => ipcRenderer.invoke(KNOWLEDGE_IPC_CHANNELS.GET_GRAPH_BUILD_STATUS, kbId) as Promise<{ available: boolean; queryable?: boolean; record?: unknown }>,
    queryKnowledgeGraph: (kbId: string, query: string, limit?: number) => ipcRenderer.invoke(KNOWLEDGE_IPC_CHANNELS.QUERY_KNOWLEDGE_GRAPH, kbId, query, limit) as Promise<{ available: boolean; hits?: Array<{ resource_id: string; name: string; kind: string }>; error?: string }>,

    // Agent 上下文
    getContextForAgent: (query: string, maxTokens?: number) => ipcRenderer.invoke(KNOWLEDGE_IPC_CHANNELS.GET_CONTEXT_FOR_AGENT, query, maxTokens) as Promise<string>,

    // 编辑（Knowledge Pro：写用户 Markdown 文件）
    getWritePermission: () => ipcRenderer.invoke(KNOWLEDGE_IPC_CHANNELS.GET_WRITE_PERMISSION) as Promise<boolean>,
    createNote: (input: { vaultId: string; title: string; directory?: string; fileName?: string; content?: string; frontmatter?: Record<string, unknown>; overwrite?: boolean }) => ipcRenderer.invoke(KNOWLEDGE_IPC_CHANNELS.CREATE_NOTE, input) as Promise<{ relativePath: string; absolutePath: string }>,
    updateNote: (input: { vaultId: string; relativePath: string; content: string; frontmatter?: Record<string, unknown>; expectedVersion?: string; force?: boolean }) => ipcRenderer.invoke(KNOWLEDGE_IPC_CHANNELS.UPDATE_NOTE, input) as Promise<{ absolutePath: string }>,
    renameNote: (input: { vaultId: string; relativePath: string; newTitle: string; expectedVersion?: string; force?: boolean }) => ipcRenderer.invoke(KNOWLEDGE_IPC_CHANNELS.RENAME_NOTE, input) as Promise<{ relativePath: string }>,
    deleteNoteFile: (vaultId: string, relativePath: string) => ipcRenderer.invoke(KNOWLEDGE_IPC_CHANNELS.DELETE_NOTE_FILE, vaultId, relativePath) as Promise<boolean>,
    readNoteFile: (vaultId: string, relativePath: string) => ipcRenderer.invoke(KNOWLEDGE_IPC_CHANNELS.READ_NOTE_FILE, vaultId, relativePath) as Promise<{ rawContent: string; parsed: { content: string; title: string } & Record<string, unknown> } | null>,
    statNoteFile: (vaultId: string, relativePath: string) => ipcRenderer.invoke(KNOWLEDGE_IPC_CHANNELS.STAT_NOTE_FILE, vaultId, relativePath) as Promise<{ size: number; modifiedAt: string } | null>,
    noteFileVersion: (vaultId: string, relativePath: string) => ipcRenderer.invoke(KNOWLEDGE_IPC_CHANNELS.NOTE_FILE_VERSION, vaultId, relativePath) as Promise<string | null>,

    // 知识目录（来源 / 知识库 / Project 关联）
    readCatalog: () => ipcRenderer.invoke(KNOWLEDGE_IPC_CHANNELS.READ_CATALOG) as Promise<import('@gravitas/shared').KnowledgeCatalog>,
    migrateLegacyVaults: () => ipcRenderer.invoke(KNOWLEDGE_IPC_CHANNELS.MIGRATE_LEGACY_VAULTS) as Promise<{ migrated: number; skipped: number }>,
    createSource: (input: import('@gravitas/shared').KnowledgeSourceInput, options?: { expectedRevision?: number }) => ipcRenderer.invoke(KNOWLEDGE_IPC_CHANNELS.CREATE_SOURCE, input, options) as Promise<import('@gravitas/shared').KnowledgeSource>,
    updateSource: (id: string, patch: Partial<import('@gravitas/shared').KnowledgeSource>, options?: { expectedRevision?: number }) => ipcRenderer.invoke(KNOWLEDGE_IPC_CHANNELS.UPDATE_SOURCE, id, patch, options) as Promise<import('@gravitas/shared').KnowledgeSource>,
    deleteSource: (id: string, options?: { expectedRevision?: number }) => ipcRenderer.invoke(KNOWLEDGE_IPC_CHANNELS.DELETE_SOURCE, id, options) as Promise<boolean>,
    createKnowledgeBase: (input: { name: string; description?: string; sourceIds?: string[]; enabled?: boolean }, options?: { expectedRevision?: number }) => ipcRenderer.invoke(KNOWLEDGE_IPC_CHANNELS.CREATE_KNOWLEDGE_BASE, input, options) as Promise<import('@gravitas/shared').KnowledgeBase>,
    updateKnowledgeBase: (id: string, patch: Partial<import('@gravitas/shared').KnowledgeBase>, options?: { expectedRevision?: number }) => ipcRenderer.invoke(KNOWLEDGE_IPC_CHANNELS.UPDATE_KNOWLEDGE_BASE, id, patch, options) as Promise<import('@gravitas/shared').KnowledgeBase>,
    deleteKnowledgeBase: (id: string, options?: { expectedRevision?: number; force?: boolean }) => ipcRenderer.invoke(KNOWLEDGE_IPC_CHANNELS.DELETE_KNOWLEDGE_BASE, id, options) as Promise<boolean>,
    bindProject: (input: { projectId: string; knowledgeBaseId: string }, options?: { expectedRevision?: number }) => ipcRenderer.invoke(KNOWLEDGE_IPC_CHANNELS.BIND_PROJECT, input, options) as Promise<import('@gravitas/shared').ProjectKnowledgeBinding>,
    unbindProject: (input: { projectId: string; knowledgeBaseId: string }, options?: { expectedRevision?: number }) => ipcRenderer.invoke(KNOWLEDGE_IPC_CHANNELS.UNBIND_PROJECT, input, options) as Promise<boolean>,
    listProjectKnowledgeBases: (projectId: string) => ipcRenderer.invoke(KNOWLEDGE_IPC_CHANNELS.LIST_PROJECT_KNOWLEDGE_BASES, projectId) as Promise<import('@gravitas/shared').KnowledgeBase[]>,
    resolveSessionScope: (sessionId: string) => ipcRenderer.invoke(KNOWLEDGE_IPC_CHANNELS.RESOLVE_SESSION_SCOPE, sessionId) as Promise<{ sessionId: string; mode: 'project' | 'explicit' | 'none'; knowledgeBaseIds: string[]; scopeRevision: string; sources?: import('@gravitas/shared').KnowledgeSource[]; knowledgeBases?: import('@gravitas/shared').KnowledgeBase[] }>,
  },

  // ===== 分析引擎（免费版基础能力） =====
  analysis: {
    // 报告管理
    listReports: (type?: string) => ipcRenderer.invoke(ANALYSIS_IPC_CHANNELS.LIST_REPORTS, type) as Promise<import('@gravitas/shared').AnalysisReport[]>,
    getReport: (id: string) => ipcRenderer.invoke(ANALYSIS_IPC_CHANNELS.GET_REPORT, id) as Promise<import('@gravitas/shared').AnalysisReport | null>,
    deleteReport: (id: string) => ipcRenderer.invoke(ANALYSIS_IPC_CHANNELS.DELETE_REPORT, id) as Promise<boolean>,

    // 报告生成
    generateTimeReport: (range: { startDate: string; endDate: string }) => ipcRenderer.invoke(ANALYSIS_IPC_CHANNELS.GENERATE_TIME_REPORT, range) as Promise<import('@gravitas/shared').AnalysisReport>,
    generateProductivityReport: (range: { startDate: string; endDate: string }) => ipcRenderer.invoke(ANALYSIS_IPC_CHANNELS.GENERATE_PRODUCTIVITY_REPORT, range) as Promise<import('@gravitas/shared').AnalysisReport>,
    generateComprehensiveReport: (range: { startDate: string; endDate: string }) => ipcRenderer.invoke(ANALYSIS_IPC_CHANNELS.GENERATE_COMPREHENSIVE_REPORT, range) as Promise<import('@gravitas/shared').AnalysisReport>,

    // 快捷查询
    generateMonthlyReport: (month: string) => ipcRenderer.invoke(ANALYSIS_IPC_CHANNELS.GENERATE_MONTHLY_REPORT, month) as Promise<import('@gravitas/shared').AnalysisReport>,
    generateWeeklyReport: (weekStart?: string) => ipcRenderer.invoke(ANALYSIS_IPC_CHANNELS.GENERATE_WEEKLY_REPORT, weekStart) as Promise<import('@gravitas/shared').AnalysisReport>,
  },

  // ===== 学术助手（Pro 插件能力） =====
  academic: {
    // 论文项目管理
    listPapers: () => ipcRenderer.invoke(ACADEMIC_IPC_CHANNELS.LIST_PAPERS) as Promise<import('@gravitas/shared').AcademicPaperSummary[]>,
    getPaper: (id: string) => ipcRenderer.invoke(ACADEMIC_IPC_CHANNELS.GET_PAPER, id) as Promise<import('@gravitas/shared').AcademicPaper | null>,
    createPaper: (input: { title: string; abstract?: string; field?: string; content?: string; keywords?: string[]; targetJournal?: string }) => ipcRenderer.invoke(ACADEMIC_IPC_CHANNELS.CREATE_PAPER, input) as Promise<import('@gravitas/shared').AcademicPaper>,
    updatePaper: (id: string, input: { title?: string; abstract?: string; field?: string; content?: string; keywords?: string[]; targetJournal?: string }) => ipcRenderer.invoke(ACADEMIC_IPC_CHANNELS.UPDATE_PAPER, id, input) as Promise<import('@gravitas/shared').AcademicPaper>,
    deletePaper: (id: string) => ipcRenderer.invoke(ACADEMIC_IPC_CHANNELS.DELETE_PAPER, id) as Promise<boolean>,

    // Pipeline
    advanceStage: (id: string) => ipcRenderer.invoke(ACADEMIC_IPC_CHANNELS.ADVANCE_STAGE, id) as Promise<import('@gravitas/shared').AcademicAdvanceResult>,
    rewindStage: (id: string, target: import('@gravitas/shared').AcademicStage) => ipcRenderer.invoke(ACADEMIC_IPC_CHANNELS.REWIND_STAGE, id, target) as Promise<import('@gravitas/shared').AcademicPaper>,

    // 阶段产出物
    getIntegrityReport: (paperId: string) => ipcRenderer.invoke(ACADEMIC_IPC_CHANNELS.GET_INTEGRITY_REPORT, paperId) as Promise<import('@gravitas/shared').IntegrityReport | null>,
    getPeerReviewReport: (paperId: string) => ipcRenderer.invoke(ACADEMIC_IPC_CHANNELS.GET_PEER_REVIEW_REPORT, paperId) as Promise<import('@gravitas/shared').PeerReviewReport | null>,
    getRevisionTracking: (paperId: string) => ipcRenderer.invoke(ACADEMIC_IPC_CHANNELS.GET_REVISION_TRACKING, paperId) as Promise<import('@gravitas/shared').RevisionTracking | null>,
  },

  // ===== 研究工作台（M1：研究领域模型） =====
  academicResearch: {
    listProjects: () => ipcRenderer.invoke(ACADEMIC_RESEARCH_IPC_CHANNELS.LIST_PROJECTS) as Promise<import('@gravitas/shared').ResearchProject[]>,
    getProject: (id: string) => ipcRenderer.invoke(ACADEMIC_RESEARCH_IPC_CHANNELS.GET_PROJECT, id) as Promise<import('@gravitas/shared').ResearchProject | null>,
    createProject: (input: import('@gravitas/shared').CreateResearchProjectInput) => ipcRenderer.invoke(ACADEMIC_RESEARCH_IPC_CHANNELS.CREATE_PROJECT, input) as Promise<import('@gravitas/shared').ResearchProject>,
    updateBrief: (id: string, brief: import('@gravitas/shared').ResearchBrief, changeReason: string) => ipcRenderer.invoke(ACADEMIC_RESEARCH_IPC_CHANNELS.UPDATE_BRIEF, id, brief, changeReason) as Promise<import('@gravitas/shared').ResearchProject>,
    changeStatus: (id: string, to: import('@gravitas/shared').ResearchProjectStatus, reason?: string) => ipcRenderer.invoke(ACADEMIC_RESEARCH_IPC_CHANNELS.CHANGE_STATUS, id, to, reason) as Promise<import('@gravitas/shared').ResearchProject>,
    archiveProject: (id: string, reason?: string) => ipcRenderer.invoke(ACADEMIC_RESEARCH_IPC_CHANNELS.ARCHIVE_PROJECT, id, reason) as Promise<import('@gravitas/shared').ResearchProject>,
    migrationDryRun: () => ipcRenderer.invoke(ACADEMIC_RESEARCH_IPC_CHANNELS.MIGRATION_DRY_RUN) as Promise<import('@gravitas/shared').MigrationDryRunReport>,

    // M2：文献与检索
    listSources: (projectId: string) => ipcRenderer.invoke(ACADEMIC_RESEARCH_IPC_CHANNELS.LIST_SOURCES, projectId) as Promise<import('@gravitas/shared').Source[]>,
    importBibliography: (projectId: string, format: 'ris' | 'bibtex', text: string) => ipcRenderer.invoke(ACADEMIC_RESEARCH_IPC_CHANNELS.IMPORT_BIBLIOGRAPHY, projectId, format, text) as Promise<import('@gravitas/shared').Source[]>,
    searchSources: (projectId: string, query: string, databaseIds: string[], options: { limit: number; filters?: Record<string, string> }) => ipcRenderer.invoke(ACADEMIC_RESEARCH_IPC_CHANNELS.SEARCH_SOURCES, projectId, query, databaseIds, options) as Promise<import('@gravitas/shared').SearchRunRecord>,
    listSearchRuns: (projectId: string) => ipcRenderer.invoke(ACADEMIC_RESEARCH_IPC_CHANNELS.LIST_SEARCH_RUNS, projectId) as Promise<import('@gravitas/shared').SearchRunRecord[]>,
    dedupCandidates: (projectId: string) => ipcRenderer.invoke(ACADEMIC_RESEARCH_IPC_CHANNELS.DEDUP_CANDIDATES, projectId) as Promise<{ kind: string; versionIds: string[]; sourceIds: string[]; detail: string }[]>,
    recordScreening: (projectId: string, input: { sourceId: string; round: 'title-abstract' | 'full-text'; decision: 'include' | 'exclude' | 'maybe'; reason: string }) => ipcRenderer.invoke(ACADEMIC_RESEARCH_IPC_CHANNELS.RECORD_SCREENING, projectId, input) as Promise<import('@gravitas/shared').ScreeningDecision>,
    listScreening: (projectId: string) => ipcRenderer.invoke(ACADEMIC_RESEARCH_IPC_CHANNELS.LIST_SCREENING, projectId) as Promise<import('@gravitas/shared').ScreeningDecision[]>,

    // M2 第二批：证据
    listEvidence: (projectId: string) => ipcRenderer.invoke(ACADEMIC_RESEARCH_IPC_CHANNELS.LIST_EVIDENCE, projectId) as Promise<import('@gravitas/shared').EvidenceExcerpt[]>,
    extractEvidence: (projectId: string, input: { sourceId: string; sourceVersionId: string; text: string; locator: import('@gravitas/shared').EvidenceLocator; note?: string; extractionMode?: 'manual' | 'agent-suggested' }) => ipcRenderer.invoke(ACADEMIC_RESEARCH_IPC_CHANNELS.EXTRACT_EVIDENCE, projectId, input) as Promise<import('@gravitas/shared').EvidenceExcerpt>,

    // M2.6：Zotero 只读导入
    getZoteroConfig: () => ipcRenderer.invoke(ACADEMIC_RESEARCH_IPC_CHANNELS.GET_ZOTERO_CONFIG) as Promise<{ baseUrl: string; libraryId: string; libraryType: 'users' | 'groups'; collectionKey?: string; local: boolean } | null>,
    saveZoteroConfig: (input: { baseUrl?: string; libraryId: string; libraryType?: 'users' | 'groups'; collectionKey?: string; local?: boolean }) => ipcRenderer.invoke(ACADEMIC_RESEARCH_IPC_CHANNELS.SAVE_ZOTERO_CONFIG, input) as Promise<{ baseUrl: string; libraryId: string; libraryType: 'users' | 'groups'; collectionKey?: string; local: boolean }>,
    importFromZotero: (projectId: string, options?: { apiKey?: string; limit?: number }) => ipcRenderer.invoke(ACADEMIC_RESEARCH_IPC_CHANNELS.IMPORT_FROM_ZOTERO, projectId, options) as Promise<{ imported: import('@gravitas/shared').Source[]; errors: string[]; total: number }>,

    // M3：协议
    listProtocols: (projectId: string) => ipcRenderer.invoke(ACADEMIC_RESEARCH_IPC_CHANNELS.LIST_PROTOCOLS, projectId) as Promise<import('@gravitas/shared').ResearchProtocol[]>,
    createProtocol: (projectId: string, input: { methodPath: import('@gravitas/shared').ResearchMethodPath; fields: Record<string, string> }) => ipcRenderer.invoke(ACADEMIC_RESEARCH_IPC_CHANNELS.CREATE_PROTOCOL, projectId, input) as Promise<import('@gravitas/shared').ResearchProtocol>,
    approveProtocol: (projectId: string, version: number, input: { acknowledgedChecks: string[]; note?: string }) => ipcRenderer.invoke(ACADEMIC_RESEARCH_IPC_CHANNELS.APPROVE_PROTOCOL, projectId, version, input) as Promise<import('@gravitas/shared').ResearchProtocol>,
    reviseProtocol: (projectId: string, input: { changeReason: string; methodPath: import('@gravitas/shared').ResearchMethodPath; fields: Record<string, string> }) => ipcRenderer.invoke(ACADEMIC_RESEARCH_IPC_CHANNELS.REVISE_PROTOCOL, projectId, input) as Promise<import('@gravitas/shared').ResearchProtocol>,
    getDomainProfile: () => ipcRenderer.invoke(ACADEMIC_RESEARCH_IPC_CHANNELS.GET_DOMAIN_PROFILE) as Promise<{ profiles: Array<{ domain: string; label: string; protocolFields: Array<{ key: string; label: string; type: string; required: boolean; hint?: string; options?: string[] }>; checks: Array<{ id: string; description: string }>; allowedMethodPaths: string[]; defaultMethodPath: string }> }>,

    // M3.2：选题候选
    listTopics: (projectId: string) => ipcRenderer.invoke(ACADEMIC_RESEARCH_IPC_CHANNELS.LIST_TOPICS, projectId) as Promise<Array<import('@gravitas/shared').TopicProposal & { recordednessGaps: string[] }>>,
    createTopic: (projectId: string, draft: import('@gravitas/core/services/academic').TopicProposalDraft) => ipcRenderer.invoke(ACADEMIC_RESEARCH_IPC_CHANNELS.CREATE_TOPIC, projectId, draft) as Promise<import('@gravitas/shared').TopicProposal>,
    selectTopic: (projectId: string, proposalId: string, input?: { reason?: string; force?: boolean }) => ipcRenderer.invoke(ACADEMIC_RESEARCH_IPC_CHANNELS.SELECT_TOPIC, projectId, proposalId, input) as Promise<import('@gravitas/shared').TopicProposal>,
    rejectTopic: (projectId: string, proposalId: string, reason: string) => ipcRenderer.invoke(ACADEMIC_RESEARCH_IPC_CHANNELS.REJECT_TOPIC, projectId, proposalId, reason) as Promise<{ proposalId: string; status: 'rejected' }>,

    // M4：研究运行
    listRuns: (projectId: string) => ipcRenderer.invoke(ACADEMIC_RESEARCH_IPC_CHANNELS.LIST_RUNS, projectId) as Promise<import('@gravitas/shared').ResearchRun[]>,
    createRun: (projectId: string, request: { kind: import('@gravitas/shared').ResearchRunKind; title: string; input: import('@gravitas/shared').RunInputManifest; budget?: Partial<import('@gravitas/shared').RunBudget>; protocolVersion?: number }) => ipcRenderer.invoke(ACADEMIC_RESEARCH_IPC_CHANNELS.CREATE_RUN, projectId, request) as Promise<import('@gravitas/shared').ResearchRun>,
    cancelRun: (projectId: string, runId: string) => ipcRenderer.invoke(ACADEMIC_RESEARCH_IPC_CHANNELS.CANCEL_RUN, projectId, runId) as Promise<import('@gravitas/shared').ResearchRun>,
    recordObservation: (projectId: string, input: { runId: string; text: string }) => ipcRenderer.invoke(ACADEMIC_RESEARCH_IPC_CHANNELS.RECORD_OBSERVATION, projectId, input) as Promise<import('@gravitas/shared').RunObservation>,
    listObservations: (projectId: string) => ipcRenderer.invoke(ACADEMIC_RESEARCH_IPC_CHANNELS.LIST_OBSERVATIONS, projectId) as Promise<import('@gravitas/shared').RunObservation[]>,
    listArtifacts: (projectId: string) => ipcRenderer.invoke(ACADEMIC_RESEARCH_IPC_CHANNELS.LIST_ARTIFACTS, projectId) as Promise<import('@gravitas/shared').RunArtifact[]>,
    getAllowedInterpreters: () => ipcRenderer.invoke(ACADEMIC_RESEARCH_IPC_CHANNELS.GET_ALLOWED_INTERPRETERS) as Promise<{ interpreters: string[] }>,
    reconcileRuns: (projectId: string) => ipcRenderer.invoke(ACADEMIC_RESEARCH_IPC_CHANNELS.RECONCILE_RUNS, projectId) as Promise<{ reconciled: string[] }>,
    readRunLog: (projectId: string, runId: string, options?: { maxBytes?: number }) => ipcRenderer.invoke(ACADEMIC_RESEARCH_IPC_CHANNELS.READ_RUN_LOG, projectId, runId, options) as Promise<{ content: string; truncated: boolean; totalBytes: number; exists: boolean }>,
    recordArtifact: (projectId: string, input: { runId: string; ref: string; note?: string }) => ipcRenderer.invoke(ACADEMIC_RESEARCH_IPC_CHANNELS.RECORD_ARTIFACT, projectId, input) as Promise<import('@gravitas/shared').RunArtifact>,

    // M6.2：外部运行与 DVC 指针
    importExternalRuns: (projectId: string, input: { tool: string; toolProjectId: string; runs: Array<{ id: string; status?: string; exitCode?: number; command?: string; commitSha?: string; endedAt?: number }> }) => ipcRenderer.invoke(ACADEMIC_RESEARCH_IPC_CHANNELS.IMPORT_EXTERNAL_RUNS, projectId, input) as Promise<{ imported: import('@gravitas/shared').ResearchRun[]; skipped: number }>,
    registerDvcPointer: (projectId: string, input: { runId: string; pointerPath: string; pointerContent: string; note?: string }) => ipcRenderer.invoke(ACADEMIC_RESEARCH_IPC_CHANNELS.IMPORT_DVC_POINTER, projectId, input) as Promise<import('@gravitas/shared').RunArtifact>,
    fetchExternalRuns: (orxProjectId: string) => ipcRenderer.invoke('academic-research:fetch-external-runs', orxProjectId) as Promise<{ runs: Array<{ id: string; projectId?: string; status?: string; command?: string; exitCode?: number; commitSha?: string; endedAt?: number }> }>,

    // M7.3：审查发现与修订回复
    recordRuleFinding: (projectId: string, input: { message: string; rule: string; measured: string; expected?: string; severity?: 'error' | 'warning' | 'info'; location?: string }) => ipcRenderer.invoke(ACADEMIC_RESEARCH_IPC_CHANNELS.RECORD_RULE_FINDING, projectId, input) as Promise<import('@gravitas/shared').ReviewFinding>,
    recordLlmFinding: (projectId: string, input: { message: string; model: string; rationale: string; severity?: 'error' | 'warning' | 'info'; location?: string; promptRef?: string }) => ipcRenderer.invoke(ACADEMIC_RESEARCH_IPC_CHANNELS.RECORD_LLM_FINDING, projectId, input) as Promise<import('@gravitas/shared').ReviewFinding>,
    listReviewFindings: (projectId: string) => ipcRenderer.invoke(ACADEMIC_RESEARCH_IPC_CHANNELS.LIST_REVIEW_FINDINGS, projectId) as Promise<{ findings: import('@gravitas/shared').ReviewFinding[]; summary: { ruleLint: { error: number; warning: number; info: number }; llmSuggestions: number } }>,
    recordReviewerComment: (projectId: string, input: { reviewerName: string; content: string; severity: 'major' | 'minor' | 'suggestion'; targetSection?: string }) => ipcRenderer.invoke(ACADEMIC_RESEARCH_IPC_CHANNELS.RECORD_REVIEWER_COMMENT, projectId, input) as Promise<import('@gravitas/shared').ExternalReviewerComment>,
    respondToReviewerComment: (projectId: string, input: { commentId: string; status: import('@gravitas/shared').RevisionResponseStatus; response: string; manuscriptVersionId?: string; claimIds?: string[] }) => ipcRenderer.invoke(ACADEMIC_RESEARCH_IPC_CHANNELS.RESPOND_TO_REVIEWER_COMMENT, projectId, input) as Promise<import('@gravitas/shared').RevisionResponse>,
    listReviewerComments: (projectId: string) => ipcRenderer.invoke(ACADEMIC_RESEARCH_IPC_CHANNELS.LIST_REVIEWER_COMMENTS, projectId) as Promise<import('@gravitas/shared').ExternalReviewerComment[]>,
    buildResponseDraft: (projectId: string) => ipcRenderer.invoke(ACADEMIC_RESEARCH_IPC_CHANNELS.BUILD_RESPONSE_DRAFT, projectId) as Promise<{ items: Array<{ commentId: string; reviewerName: string; comment: string; severity: string; status: string; response?: string; manuscriptVersionId?: string }>; pendingCount: number; disclaimer: string }>,
    manuscriptDiff: (projectId: string, fromId: string, toId: string) => ipcRenderer.invoke(ACADEMIC_RESEARCH_IPC_CHANNELS.MANUSCRIPT_DIFF, projectId, fromId, toId) as Promise<{ fromVersion: number; toVersion: number; sections: Array<{ heading: string; change: string; claimsAdded: string[]; claimsRemoved: string[] }>; claimsAdded: string[]; claimsRemoved: string[] }>,

    // M5：主张与稿件
    listClaims: (projectId: string) => ipcRenderer.invoke(ACADEMIC_RESEARCH_IPC_CHANNELS.LIST_CLAIMS, projectId) as Promise<Array<import('@gravitas/shared').Claim & { links: import('@gravitas/shared').EvidenceLink[]; summary: { supports: number; opposes: number; qualifies: number; canBeVerified: boolean } }>>,
    createClaim: (projectId: string, input: { text: string; type: import('@gravitas/shared').ClaimType; scope?: string; sectionRef?: string }) => ipcRenderer.invoke(ACADEMIC_RESEARCH_IPC_CHANNELS.CREATE_CLAIM, projectId, input) as Promise<import('@gravitas/shared').Claim>,
    linkEvidence: (projectId: string, input: { claimId: string; relation: import('@gravitas/shared').EvidenceRelation; evidenceId?: string; artifactId?: string; runId?: string; observationId?: string; note?: string }) => ipcRenderer.invoke(ACADEMIC_RESEARCH_IPC_CHANNELS.LINK_EVIDENCE, projectId, input) as Promise<import('@gravitas/shared').EvidenceLink>,
    setClaimStatus: (projectId: string, claimId: string, status: import('@gravitas/shared').ClaimStatus, options?: { note?: string; staleReason?: string }) => ipcRenderer.invoke(ACADEMIC_RESEARCH_IPC_CHANNELS.SET_CLAIM_STATUS, projectId, claimId, status, options) as Promise<import('@gravitas/shared').Claim>,
    propagateInvalidation: (projectId: string, change: { evidenceIds?: string[]; artifactIds?: string[]; runIds?: string[]; observationIds?: string[]; reason: string }) => ipcRenderer.invoke(ACADEMIC_RESEARCH_IPC_CHANNELS.PROPAGATE_INVALIDATION, projectId, change) as Promise<{ affectedClaimIds: string[] }>,
    listManuscripts: (projectId: string) => ipcRenderer.invoke(ACADEMIC_RESEARCH_IPC_CHANNELS.LIST_MANUSCRIPTS, projectId) as Promise<import('@gravitas/shared').ManuscriptVersion[]>,
    createManuscriptVersion: (projectId: string, draft: { title: string; sections: Array<{ heading: string; content: string; claimIds?: string[]; citationRefs?: string[] }>; changeReason?: string }) => ipcRenderer.invoke(ACADEMIC_RESEARCH_IPC_CHANNELS.CREATE_MANUSCRIPT_VERSION, projectId, draft) as Promise<import('@gravitas/shared').ManuscriptVersion>,
    exportPreflight: (projectId: string) => ipcRenderer.invoke(ACADEMIC_RESEARCH_IPC_CHANNELS.EXPORT_PREFLIGHT, projectId) as Promise<{ ok: boolean; items: Array<{ claimId: string; text: string; status: string; issue: string }> }>,

    // M6：外部工具集成
    probeExternalTools: () => ipcRenderer.invoke(ACADEMIC_RESEARCH_IPC_CHANNELS.PROBE_EXTERNAL_TOOLS) as Promise<Array<{ descriptor: import('@gravitas/shared').ExternalToolDescriptor; config: import('@gravitas/shared').ExternalToolConfig; status: import('@gravitas/shared').ExternalToolStatus; detectedVersion?: string; detail?: string }>>,
    listExternalTools: () => ipcRenderer.invoke(ACADEMIC_RESEARCH_IPC_CHANNELS.LIST_EXTERNAL_TOOLS) as Promise<{ descriptors: import('@gravitas/shared').ExternalToolDescriptor[]; configs: import('@gravitas/shared').ExternalToolConfig[] }>,
    setExternalTool: (input: { toolId: string; enabled: boolean; licenseAcknowledged?: boolean; pinnedVersion?: string }) => ipcRenderer.invoke(ACADEMIC_RESEARCH_IPC_CHANNELS.SET_EXTERNAL_TOOL, input) as Promise<import('@gravitas/shared').ExternalToolConfig>,

    // M7.2：可追溯导出包
    exportResearchBundle: (projectId: string, options?: { outputDir?: string }) => ipcRenderer.invoke(ACADEMIC_RESEARCH_IPC_CHANNELS.EXPORT_RESEARCH_BUNDLE, projectId, options) as Promise<{ directory: string; manifestPath: string; reportPath: string; manifest: { gaps: string[]; counts: Record<string, number>; excluded: string[] } }>,
  },

  // ===== 行为采集（为专业版分析能力提供数据基础） =====
  telemetry: {
    // 采集设置
    getSettings: () => ipcRenderer.invoke(TELEMETRY_IPC_CHANNELS.GET_SETTINGS) as Promise<import('@gravitas/shared').TelemetrySettings>,
    updateSettings: (patch: Partial<import('@gravitas/shared').TelemetrySettings>) => ipcRenderer.invoke(TELEMETRY_IPC_CHANNELS.UPDATE_SETTINGS, patch) as Promise<import('@gravitas/shared').TelemetrySettings>,
    getStats: () => ipcRenderer.invoke(TELEMETRY_IPC_CHANNELS.GET_STATS) as Promise<import('@gravitas/shared').TelemetryStats>,
    getOverview: () => ipcRenderer.invoke(TELEMETRY_IPC_CHANNELS.GET_OVERVIEW) as Promise<import('@gravitas/shared').TelemetryOverview>,
    clearAll: () => ipcRenderer.invoke(TELEMETRY_IPC_CHANNELS.CLEAR_ALL) as Promise<boolean>,
    clearSensitive: () => ipcRenderer.invoke(TELEMETRY_IPC_CHANNELS.CLEAR_SENSITIVE) as Promise<boolean>,

    // 主动打卡
    logMood: (input: import('@gravitas/shared').MoodCheckinInput) => ipcRenderer.invoke(TELEMETRY_IPC_CHANNELS.LOG_MOOD, input) as Promise<import('@gravitas/shared').TelemetryEvent>,
    listMood: (limit?: number) => ipcRenderer.invoke(TELEMETRY_IPC_CHANNELS.LIST_MOOD, limit) as Promise<import('@gravitas/shared').TelemetryEvent[]>,
  },

  // ===== 出海邮件（收发与同步） =====
  outboundMail: {
    getConfig: () => ipcRenderer.invoke(OUTBOUND_MAIL_IPC_CHANNELS.GET_CONFIG) as Promise<import('@gravitas/shared').OutboundMailboxConfigView | null>,
    saveConfig: (input: { label?: string; email: string; imapHost?: string; imapPort?: number; imapTls?: boolean; smtpHost?: string; smtpPort?: number; smtpTls?: boolean; fromName?: string; password?: string; syncIntervalMinutes?: number }) => ipcRenderer.invoke(OUTBOUND_MAIL_IPC_CHANNELS.SAVE_CONFIG, input) as Promise<import('@gravitas/shared').OutboundMailboxConfigView>,
    testConnection: () => ipcRenderer.invoke(OUTBOUND_MAIL_IPC_CHANNELS.TEST_CONNECTION) as Promise<import('@gravitas/shared').OutboundMailTestResult>,
    listInbox: (query?: import('@gravitas/shared').OutboundInboxQuery) => ipcRenderer.invoke(OUTBOUND_MAIL_IPC_CHANNELS.LIST_INBOX, query) as Promise<import('@gravitas/shared').OutboundInboxListResult>,
    syncNow: () => ipcRenderer.invoke(OUTBOUND_MAIL_IPC_CHANNELS.SYNC_NOW) as Promise<import('@gravitas/shared').OutboundSyncResult>,
    listOutbox: () => ipcRenderer.invoke(OUTBOUND_MAIL_IPC_CHANNELS.LIST_OUTBOX) as Promise<import('@gravitas/shared').OutboundOutboxItem[]>,
    queueEmail: (input: { to: string; subject: string; body: string; inReplyTo?: string | null; references?: string[]; source?: 'agent' | 'manual'; replyToInboxId?: string | null }) => ipcRenderer.invoke(OUTBOUND_MAIL_IPC_CHANNELS.QUEUE_EMAIL, input) as Promise<import('@gravitas/shared').OutboundOutboxItem>,
    approveSend: (input: { id: string; edited?: { to?: string; subject?: string; body?: string } }) => ipcRenderer.invoke(OUTBOUND_MAIL_IPC_CHANNELS.APPROVE_SEND, input) as Promise<import('@gravitas/shared').OutboundOutboxItem>,
    rejectEmail: (input: { id: string; note?: string }) => ipcRenderer.invoke(OUTBOUND_MAIL_IPC_CHANNELS.REJECT_EMAIL, input) as Promise<import('@gravitas/shared').OutboundOutboxItem>,
    getMetrics: () => ipcRenderer.invoke(OUTBOUND_MAIL_IPC_CHANNELS.GET_METRICS) as Promise<import('../main/lib/outbound-mail/outreach-metrics-service').OutreachMetrics>,
    onSynced: (callback: (payload: import('@gravitas/shared').OutboundSyncResult) => void) => {
      const listener = (_event: unknown, payload: import('@gravitas/shared').OutboundSyncResult) => callback(payload)
      ipcRenderer.on(OUTBOUND_MAIL_IPC_CHANNELS.ON_SYNCED, listener as never)
      return () => { ipcRenderer.removeListener(OUTBOUND_MAIL_IPC_CHANNELS.ON_SYNCED, listener as never) }
    },
    onOutboxChanged: (callback: (payload: { id: string; status: string }) => void) => {
      const listener = (_event: unknown, payload: { id: string; status: string }) => callback(payload)
      ipcRenderer.on(OUTBOUND_MAIL_IPC_CHANNELS.ON_OUTBOX_CHANGED, listener as never)
      return () => { ipcRenderer.removeListener(OUTBOUND_MAIL_IPC_CHANNELS.ON_OUTBOX_CHANGED, listener as never) }
    },
  },

  requestSubscriptionEmailCode: (input: { email: string }) => {
    return ipcRenderer.invoke(SUBSCRIPTION_IPC_CHANNELS.REQUEST_EMAIL_CODE, input)
  },

  verifySubscriptionEmailCode: (input: { email: string; code: string; deviceId?: string }) => {
    return ipcRenderer.invoke(SUBSCRIPTION_IPC_CHANNELS.VERIFY_EMAIL_CODE, input)
  },

  startSubscriptionOAuth: (provider: 'github' | 'google') => {
    return ipcRenderer.invoke(SUBSCRIPTION_IPC_CHANNELS.START_OAUTH, provider)
  },

  completeSubscriptionOAuth: (input: {
    provider: 'github' | 'google'
    code: string
    state: string
    deviceId?: string
  }) => {
    return ipcRenderer.invoke(SUBSCRIPTION_IPC_CHANNELS.COMPLETE_OAUTH, input)
  },

  logoutSubscription: () => {
    return ipcRenderer.invoke(SUBSCRIPTION_IPC_CHANNELS.LOGOUT)
  },

  refreshSubscription: () => {
    return ipcRenderer.invoke(SUBSCRIPTION_IPC_CHANNELS.REFRESH)
  },

  getSubscriptionEndpoint: () => {
    return ipcRenderer.invoke(SUBSCRIPTION_IPC_CHANNELS.GET_ENDPOINT)
  },

  setSubscriptionEndpoint: (url: string) => {
    return ipcRenderer.invoke(SUBSCRIPTION_IPC_CHANNELS.SET_ENDPOINT, url)
  },

  createSubscriptionCheckout: (input: { planId: string; provider: string; period: string }) => {
    return ipcRenderer.invoke(SUBSCRIPTION_IPC_CHANNELS.CREATE_CHECKOUT, input)
  },

  getSubscriptionOrder: (orderId: string) => {
    return ipcRenderer.invoke(SUBSCRIPTION_IPC_CHANNELS.GET_ORDER, orderId)
  },

  syncSubscriptionOrder: (orderId: string) => {
    return ipcRenderer.invoke(SUBSCRIPTION_IPC_CHANNELS.SYNC_ORDER, orderId)
  },

  getSystemTheme: () => {
    return ipcRenderer.invoke(SETTINGS_IPC_CHANNELS.GET_SYSTEM_THEME)
  },

  onSystemThemeChanged: (callback: (isDark: boolean) => void) => {
    const listener = (_: unknown, isDark: boolean): void => callback(isDark)
    ipcRenderer.on(SETTINGS_IPC_CHANNELS.ON_SYSTEM_THEME_CHANGED, listener)
    return () => { ipcRenderer.removeListener(SETTINGS_IPC_CHANNELS.ON_SYSTEM_THEME_CHANGED, listener) }
  },

  onThemeSettingsChanged: (callback: (payload: { themeMode: string; themeStyle: string }) => void) => {
    const listener = (_: unknown, payload: { themeMode: string; themeStyle: string }): void => callback(payload)
    ipcRenderer.on(SETTINGS_IPC_CHANNELS.ON_THEME_SETTINGS_CHANGED, listener)
    return () => { ipcRenderer.removeListener(SETTINGS_IPC_CHANNELS.ON_THEME_SETTINGS_CHANGED, listener) }
  },

  // Scratch Pad 持久化
  loadScratchPad: () => {
    return ipcRenderer.invoke(SCRATCH_PAD_IPC_CHANNELS.LOAD)
  },

  saveScratchPad: (content: string) => {
    return ipcRenderer.invoke(SCRATCH_PAD_IPC_CHANNELS.SAVE, content)
  },

  saveScratchPadSync: (content: string) => {
    return ipcRenderer.sendSync(SCRATCH_PAD_IPC_CHANNELS.SAVE_SYNC, content)
  },

  exportScratchPad: (markdown: string, dirPath: string, filename: string) => {
    return ipcRenderer.invoke(SCRATCH_PAD_IPC_CHANNELS.EXPORT, markdown, dirPath, filename)
  },

  chooseExportPath: (defaultName: string) => {
    return ipcRenderer.invoke(SCRATCH_PAD_IPC_CHANNELS.CHOOSE_EXPORT_PATH, defaultName)
  },

  // 应用图标切换
  setAppIcon: (variantId: string) => {
    return ipcRenderer.invoke(APP_ICON_IPC_CHANNELS.SET, variantId)
  },

  // Dock/Launcher 角标
  setDockBadgeCount: (count: number) => {
    return ipcRenderer.invoke(DOCK_BADGE_IPC_CHANNELS.SET_COUNT, count)
  },

  // 环境检测
  checkEnvironment: () => {
    return ipcRenderer.invoke(ENVIRONMENT_IPC_CHANNELS.CHECK)
  },

  // 第三方安装包（Git / Node.js）
  fetchInstallerManifest: () => {
    return ipcRenderer.invoke(INSTALLER_IPC_CHANNELS.MANIFEST)
  },
  downloadInstaller: (req: InstallerDownloadRequest) => {
    return ipcRenderer.invoke(INSTALLER_IPC_CHANNELS.DOWNLOAD, req)
  },
  cancelInstallerDownload: (key: string) => {
    return ipcRenderer.invoke(INSTALLER_IPC_CHANNELS.CANCEL, key)
  },
  launchInstaller: (filePath: string) => {
    return ipcRenderer.invoke(INSTALLER_IPC_CHANNELS.LAUNCH, filePath)
  },
  onInstallerProgress: (callback: (payload: InstallerProgressPayload) => void) => {
    const listener = (_: unknown, payload: InstallerProgressPayload) => callback(payload)
    ipcRenderer.on(INSTALLER_IPC_CHANNELS.PROGRESS, listener)
    return () => ipcRenderer.off(INSTALLER_IPC_CHANNELS.PROGRESS, listener)
  },

  // 代理配置
  getProxySettings: () => {
    return ipcRenderer.invoke(PROXY_IPC_CHANNELS.GET_SETTINGS)
  },

  updateProxySettings: (config: ProxyConfig) => {
    return ipcRenderer.invoke(PROXY_IPC_CHANNELS.UPDATE_SETTINGS, config)
  },

  detectSystemProxy: () => {
    return ipcRenderer.invoke(PROXY_IPC_CHANNELS.DETECT_SYSTEM)
  },

  // 流式事件订阅
  onStreamChunk: (callback: (event: StreamChunkEvent) => void) => {
    const listener = (_: unknown, event: StreamChunkEvent): void => callback(event)
    ipcRenderer.on(CHAT_IPC_CHANNELS.STREAM_CHUNK, listener)
    return () => { ipcRenderer.removeListener(CHAT_IPC_CHANNELS.STREAM_CHUNK, listener) }
  },

  onStreamReasoning: (callback: (event: StreamReasoningEvent) => void) => {
    const listener = (_: unknown, event: StreamReasoningEvent): void => callback(event)
    ipcRenderer.on(CHAT_IPC_CHANNELS.STREAM_REASONING, listener)
    return () => { ipcRenderer.removeListener(CHAT_IPC_CHANNELS.STREAM_REASONING, listener) }
  },

  onStreamComplete: (callback: (event: StreamCompleteEvent) => void) => {
    const listener = (_: unknown, event: StreamCompleteEvent): void => callback(event)
    ipcRenderer.on(CHAT_IPC_CHANNELS.STREAM_COMPLETE, listener)
    return () => { ipcRenderer.removeListener(CHAT_IPC_CHANNELS.STREAM_COMPLETE, listener) }
  },

  onStreamError: (callback: (event: StreamErrorEvent) => void) => {
    const listener = (_: unknown, event: StreamErrorEvent): void => callback(event)
    ipcRenderer.on(CHAT_IPC_CHANNELS.STREAM_ERROR, listener)
    return () => { ipcRenderer.removeListener(CHAT_IPC_CHANNELS.STREAM_ERROR, listener) }
  },

  onStreamToolActivity: (callback: (event: StreamToolActivityEvent) => void) => {
    const listener = (_: unknown, event: StreamToolActivityEvent): void => callback(event)
    ipcRenderer.on(CHAT_IPC_CHANNELS.STREAM_TOOL_ACTIVITY, listener)
    return () => { ipcRenderer.removeListener(CHAT_IPC_CHANNELS.STREAM_TOOL_ACTIVITY, listener) }
  },

  onStreamQueueState: (callback: (event: StreamQueueStateEvent) => void) => {
    const listener = (_: unknown, event: StreamQueueStateEvent): void => callback(event)
    ipcRenderer.on(CHAT_IPC_CHANNELS.STREAM_QUEUE_STATE, listener)
    return () => { ipcRenderer.removeListener(CHAT_IPC_CHANNELS.STREAM_QUEUE_STATE, listener) }
  },

  onTypeSafeAgentRecommendation: (callback: (event: import('@gravitas/shared').TypeSafeChatRecommendation) => void) => {
    const listener = (_: unknown, event: import('@gravitas/shared').TypeSafeChatRecommendation): void => callback(event)
    ipcRenderer.on(CHAT_IPC_CHANNELS.STREAM_AGENT_RECOMMENDATION, listener)
    return () => { ipcRenderer.removeListener(CHAT_IPC_CHANNELS.STREAM_AGENT_RECOMMENDATION, listener) }
  },

  // Agent 会话管理
  listAgentSessions: () => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.LIST_SESSIONS)
  },

  createAgentSession: (title?: string, channelId?: string, workspaceId?: string, agentRuntime?: AgentRuntime) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.CREATE_SESSION, title, channelId, workspaceId, agentRuntime)
  },

  getAgentSessionSDKMessages: (id: string) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.GET_SDK_MESSAGES, id)
  },

  getAgentSessionTranscript: (id: string) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.GET_SESSION_TRANSCRIPT, id)
  },

  updateAgentSessionTitle: (id: string, title: string) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.UPDATE_TITLE, id, title)
  },

  updateAgentSessionProject: (input) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.UPDATE_SESSION_PROJECT, input)
  },

  updateProjectSessionModel: (id, scope, choice) => ipcRenderer.invoke(AGENT_IPC_CHANNELS.UPDATE_PROJECT_MODEL, id, scope, choice),

  updateSessionAgentRuntime: (sessionId: string, runtime: AgentRuntime) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.UPDATE_SESSION_AGENT_RUNTIME, sessionId, runtime)
  },

  deleteAgentSession: (id: string) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.DELETE_SESSION, id)
  },

  migrateChatToAgent: (conversationId: string, agentSessionId: string) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.MIGRATE_CHAT_TO_AGENT, conversationId, agentSessionId)
  },

  togglePinAgentSession: (id: string) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.TOGGLE_PIN, id)
  },

  toggleManualWorkingAgentSession: (id: string) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.TOGGLE_MANUAL_WORKING, id)
  },

  toggleArchiveAgentSession: (id: string, restore?: import('../types/project-archive').ProjectArchiveScope) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.TOGGLE_ARCHIVE, id, restore)
  },

  searchAgentSessionMessages: (query: string) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.SEARCH_MESSAGES, query)
  },

  searchAgentSessionReferences: (input: AgentSessionReferenceSearchInput) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.SEARCH_SESSION_REFERENCES, input)
  },

  moveAgentSessionToWorkspace: (input: MoveSessionToWorkspaceInput) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.MOVE_SESSION_TO_WORKSPACE, input)
  },

  forkAgentSession: (input: ForkSessionInput) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.FORK_SESSION, input)
  },

  rewindSession: (input: RewindSessionInput) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.REWIND_SESSION, input)
  },
  listAgentGoals: (sessionId: string) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.LIST_GOALS, sessionId)
  },
  updateAgentGoalStatus: (input: import('@gravitas/shared').UpdateAgentGoalStatusInput) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.UPDATE_GOAL_STATUS, input)
  },

  bindAgentGoalGate: (input: import('@gravitas/shared').BindAgentGoalGateInput) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.BIND_COMPLETION_GATE, input)
  },

  generateAgentTitle: (input: AgentGenerateTitleInput) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.GENERATE_TITLE, input)
  },

  sendAgentMessage: (input: AgentSendInput) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.SEND_MESSAGE, input)
  },

  stopAgent: (sessionId: string) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.STOP_AGENT, sessionId)
  },
  getWebBridgeStatus: (sessionId: string) => ipcRenderer.invoke(AGENT_IPC_CHANNELS.GET_WEB_BRIDGE_STATUS, sessionId),
  stopWebBridge: (sessionId: string) => ipcRenderer.invoke(AGENT_IPC_CHANNELS.STOP_WEB_BRIDGE, sessionId),
  stopAllWebBridges: () => ipcRenderer.invoke(AGENT_IPC_CHANNELS.STOP_ALL_WEB_BRIDGES),
  getComputerUseCapabilities: () => ipcRenderer.invoke(AGENT_IPC_CHANNELS.GET_COMPUTER_USE_CAPABILITIES),
  getComputerUseStatus: () => ipcRenderer.invoke(AGENT_IPC_CHANNELS.GET_COMPUTER_USE_STATUS),
  requestComputerUsePermissions: () => ipcRenderer.invoke(AGENT_IPC_CHANNELS.REQUEST_COMPUTER_USE_PERMISSIONS),
  getComputerUseSettings: () => ipcRenderer.invoke(AGENT_IPC_CHANNELS.GET_COMPUTER_USE_SETTINGS),
  setComputerUseSettings: (updates: { enabled?: boolean; readOnlyOnly?: boolean }) => ipcRenderer.invoke(AGENT_IPC_CHANNELS.SET_COMPUTER_USE_SETTINGS, updates),
  listAgentAuditEvents: (query: AgentAuditQuery = {}) => ipcRenderer.invoke(AGENT_IPC_CHANNELS.LIST_AUDIT_EVENTS, query),
  listPendingUnknownActionsForReview: () => ipcRenderer.invoke(AGENT_IPC_CHANNELS.LIST_PENDING_UNKNOWN_ACTIONS),
  listAgentSpans: (query: AgentSpanQuery = {}) => ipcRenderer.invoke(AGENT_IPC_CHANNELS.LIST_SESSION_SPANS, query),
  checkAgentWork: (input) => ipcRenderer.invoke(AGENT_TRACE_IPC.CHECK, input),
  listAgentTraces: (sessionId) => ipcRenderer.invoke(AGENT_TRACE_IPC.LIST, sessionId),
  authorizeNextAgentTrace: (sessionId) => ipcRenderer.invoke(AGENT_TRACE_IPC.AUTHORIZE_NEXT, sessionId),
  exportAgentTraceOriginal: (sessionId, traceId, callId) => ipcRenderer.invoke(AGENT_TRACE_IPC.EXPORT_ORIGINAL, sessionId, traceId, callId),
  getAgentTraceReview: (sessionId, traceId) => ipcRenderer.invoke(AGENT_TRACE_IPC.REVIEW, sessionId, traceId),
  saveAgentTraceReview: (sessionId, traceId, input) => ipcRenderer.invoke(AGENT_TRACE_IPC.SAVE_REVIEW, sessionId, traceId, input),
  exportAgentAuditEvents: (query: AgentAuditQuery = {}) => ipcRenderer.invoke(AGENT_IPC_CHANNELS.EXPORT_AUDIT_EVENTS, query),
  getContextCompactionMetrics: () => ipcRenderer.invoke(AGENT_IPC_CHANNELS.GET_CONTEXT_COMPACTION_METRICS),

  // ===== 配置版本化（工作区配置快照）=====
  createWorkspaceSnapshot: (workspaceSlug: string, input: import('@gravitas/shared').CreateWorkspaceSnapshotInput = {}) => ipcRenderer.invoke(CONFIG_VERSION_IPC_CHANNELS.CREATE_SNAPSHOT, workspaceSlug, input),
  listWorkspaceSnapshots: (workspaceSlug: string) => ipcRenderer.invoke(CONFIG_VERSION_IPC_CHANNELS.LIST_SNAPSHOTS, workspaceSlug),
  getWorkspaceSnapshot: (workspaceSlug: string, snapshotId: string) => ipcRenderer.invoke(CONFIG_VERSION_IPC_CHANNELS.GET_SNAPSHOT, workspaceSlug, snapshotId),
  restoreWorkspaceSnapshot: (workspaceSlug: string, snapshotId: string) => ipcRenderer.invoke(CONFIG_VERSION_IPC_CHANNELS.RESTORE_SNAPSHOT, workspaceSlug, snapshotId),
  deleteWorkspaceSnapshot: (workspaceSlug: string, snapshotId: string) => ipcRenderer.invoke(CONFIG_VERSION_IPC_CHANNELS.DELETE_SNAPSHOT, workspaceSlug, snapshotId),

  listProactiveSchedules: () => ipcRenderer.invoke(AGENT_IPC_CHANNELS.LIST_PROACTIVE_SCHEDULES),
  listProactiveRuns: () => ipcRenderer.invoke(AGENT_IPC_CHANNELS.LIST_PROACTIVE_RUNS),
  createProactiveSchedule: (input: CreateProactiveScheduleInput) => ipcRenderer.invoke(AGENT_IPC_CHANNELS.CREATE_PROACTIVE_SCHEDULE, input),
  updateProactiveSchedule: (scheduleId: string, input: UpdateProactiveScheduleInput) => ipcRenderer.invoke(AGENT_IPC_CHANNELS.UPDATE_PROACTIVE_SCHEDULE, scheduleId, input),
  setProactiveScheduleEnabled: (scheduleId: string, enabled: boolean) => ipcRenderer.invoke(AGENT_IPC_CHANNELS.SET_PROACTIVE_SCHEDULE_ENABLED, scheduleId, enabled),
  deleteProactiveSchedule: (scheduleId: string) => ipcRenderer.invoke(AGENT_IPC_CHANNELS.DELETE_PROACTIVE_SCHEDULE, scheduleId),
  runProactiveSchedule: (scheduleId: string) => ipcRenderer.invoke(AGENT_IPC_CHANNELS.RUN_PROACTIVE_SCHEDULE, scheduleId),

  listWorkflowDefinitions: () => ipcRenderer.invoke(WORKFLOW_IPC_CHANNELS.LIST_DEFINITIONS),
  getWorkflowDefinition: (workflowId: string) => ipcRenderer.invoke(WORKFLOW_IPC_CHANNELS.GET_DEFINITION, workflowId),
  saveWorkflowDefinition: (input: unknown) => ipcRenderer.invoke(WORKFLOW_IPC_CHANNELS.SAVE_DEFINITION, input),
  deleteWorkflowDefinition: (workflowId: string) => ipcRenderer.invoke(WORKFLOW_IPC_CHANNELS.DELETE_DEFINITION, workflowId),
  exportWorkflowDefinition: (workflowId: string) => ipcRenderer.invoke(WORKFLOW_IPC_CHANNELS.EXPORT_DEFINITION, workflowId),
  importWorkflowDefinition: (input: import('@gravitas/shared').WorkflowImportInput) => ipcRenderer.invoke(WORKFLOW_IPC_CHANNELS.IMPORT_DEFINITION, input),
  listWorkflowTemplates: () => ipcRenderer.invoke(WORKFLOW_IPC_CHANNELS.LIST_TEMPLATES),
  publishWorkflowTemplate: (workflowId: string, input: import('@gravitas/shared').WorkflowTemplatePublishInput) => ipcRenderer.invoke(WORKFLOW_IPC_CHANNELS.PUBLISH_TEMPLATE, workflowId, input),
  deleteWorkflowTemplate: (templateId: string) => ipcRenderer.invoke(WORKFLOW_IPC_CHANNELS.DELETE_TEMPLATE, templateId),
  installWorkflowTemplate: (input: { templateId: string; workspaceId: string; workflowId?: string }) => ipcRenderer.invoke(WORKFLOW_IPC_CHANNELS.INSTALL_TEMPLATE, input),
  installWorkflowTemplateBatch: (input: { templateId: string; workspaceIds: string[] }) => ipcRenderer.invoke(WORKFLOW_IPC_CHANNELS.INSTALL_TEMPLATE_BATCH, input),
  upgradeWorkflowTemplate: (workflowId: string) => ipcRenderer.invoke(WORKFLOW_IPC_CHANNELS.UPGRADE_TEMPLATE, workflowId),
  previewWorkflowTemplateUpgrade: (workflowId: string) => ipcRenderer.invoke(WORKFLOW_IPC_CHANNELS.PREVIEW_TEMPLATE_UPGRADE, workflowId),
  rollbackWorkflowTemplate: (workflowId: string) => ipcRenderer.invoke(WORKFLOW_IPC_CHANNELS.ROLLBACK_TEMPLATE, workflowId),
  exportWorkflowDefinitionFile: (workflowId: string) => ipcRenderer.invoke(WORKFLOW_IPC_CHANNELS.EXPORT_DEFINITION_FILE, workflowId),
  importWorkflowDefinitionFile: (workspaceId: string) => ipcRenderer.invoke(WORKFLOW_IPC_CHANNELS.IMPORT_DEFINITION_FILE, workspaceId),
  resolveWorkflowSideEffect: (input: { workflowId: string; runId: string; nodeId: string; action: 'confirm' | 'retry' | 'compensate' | 'abandon' }) => ipcRenderer.invoke(WORKFLOW_IPC_CHANNELS.RESOLVE_SIDE_EFFECT, input),
  publishWorkflowDefinition: (workflowId: string, input: import('@gravitas/shared').WorkflowPublishInput) => ipcRenderer.invoke(WORKFLOW_IPC_CHANNELS.PUBLISH_DEFINITION, workflowId, input),
  createWorkflowRun: (workflowId: string, input: Record<string, unknown>, trigger?: import('@gravitas/shared').WorkflowTriggerKind) => ipcRenderer.invoke(WORKFLOW_IPC_CHANNELS.CREATE_RUN, workflowId, input, trigger),
  getWorkflowRun: (workflowId: string, runId: string) => ipcRenderer.invoke(WORKFLOW_IPC_CHANNELS.GET_RUN, workflowId, runId),
  simulateWorkflowRun: (workflowId: string, runId: string) => ipcRenderer.invoke(WORKFLOW_IPC_CHANNELS.SIMULATE_RUN, workflowId, runId),
  listWorkflowRuns: (workflowId: string) => ipcRenderer.invoke(WORKFLOW_IPC_CHANNELS.LIST_RUNS, workflowId),
  listWorkflowRunEvents: (workflowId: string, runId: string) => ipcRenderer.invoke(WORKFLOW_IPC_CHANNELS.LIST_RUN_EVENTS, workflowId, runId),
  executeWorkflowAgentNode: (input: { workflowId: string; runId: string; nodeId: string; channelId: string; modelId?: string }) => ipcRenderer.invoke(WORKFLOW_IPC_CHANNELS.EXECUTE_AGENT_NODE, input),
  executeWorkflowDeterministicNode: (input: { workflowId: string; runId: string; nodeId: string }) => ipcRenderer.invoke(WORKFLOW_IPC_CHANNELS.EXECUTE_DETERMINISTIC_NODE, input),
  executeWorkflowRun: (input: { workflowId: string; runId: string; channelId: string; modelId?: string }) => ipcRenderer.invoke(WORKFLOW_IPC_CHANNELS.EXECUTE_RUN, input),
  resolveWorkflowApproval: (input: { workflowId: string; runId: string; approvalId: string; decision: { approved: boolean; comment?: string; editedOutput?: Record<string, unknown> } }) => ipcRenderer.invoke(WORKFLOW_IPC_CHANNELS.RESOLVE_APPROVAL, input),
  cancelWorkflowRun: (workflowId: string, runId: string) => ipcRenderer.invoke(WORKFLOW_IPC_CHANNELS.CANCEL_RUN, workflowId, runId),
  stopWorkflowRun: (workflowId: string, runId: string) => ipcRenderer.invoke(WORKFLOW_IPC_CHANNELS.STOP_RUN, workflowId, runId),
  proposeWorkflowPatches: (input: { definition: import('@gravitas/shared').WorkflowDefinition; instruction: string; channelId: string; modelId?: string }) => ipcRenderer.invoke(WORKFLOW_IPC_CHANNELS.PROPOSE_PATCHES, input),
  getWorkflowIdentityDirectory: () => ipcRenderer.invoke(WORKFLOW_IPC_CHANNELS.GET_IDENTITY_DIRECTORY),
  saveWorkflowIdentityDirectory: (directory: import('@gravitas/shared').WorkflowIdentityDirectory) => ipcRenderer.invoke(WORKFLOW_IPC_CHANNELS.SAVE_IDENTITY_DIRECTORY, directory),
  triggerWorkflowEvent: (input: { eventName: string; payload: Record<string, unknown> }) => ipcRenderer.invoke(WORKFLOW_IPC_CHANNELS.TRIGGER_EVENT, input),

  // Agent 队列消息
  queueAgentMessage: (input: AgentQueueMessageInput) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.QUEUE_MESSAGE, input)
  },
  cancelQueuedAgentMessage: (sessionId: string, queueId: string) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.CANCEL_QUEUED_MESSAGE, { sessionId, queueId })
  },
  promoteQueuedAgentMessage: (sessionId: string, queueId: string) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.PROMOTE_QUEUED_MESSAGE, { sessionId, queueId })
  },
  onAgentQueueMessageStatus: (callback: (event: AgentQueueStateEvent) => void) => {
    const listener = (_: unknown, event: AgentQueueStateEvent): void => callback(event)
    ipcRenderer.on(AGENT_IPC_CHANNELS.QUEUED_MESSAGE_STATUS, listener)
    return () => { ipcRenderer.removeListener(AGENT_IPC_CHANNELS.QUEUED_MESSAGE_STATUS, listener) }
  },
  createCollabDelegations: (input: CreateCollabDelegationsInput) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.CREATE_COLLAB_DELEGATIONS, input)
  },
  splitAndCreateCollabDelegations: (input: SplitAndCreateCollabInput) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.SPLIT_AND_CREATE_COLLAB, input)
  },

  // Agent 后台任务管理
  getTaskOutput: (input: GetTaskOutputInput) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.GET_TASK_OUTPUT, input)
  },

  stopTask: (input: StopTaskInput) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.STOP_TASK, input)
  },

  // Agent 工作区管理
  listAgentWorkspaces: () => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.LIST_WORKSPACES)
  },

  createAgentWorkspace: (name: string, rootPath?: string) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.CREATE_WORKSPACE, name, rootPath)
  },

  updateAgentWorkspace: (id: string, updates: { name: string; pinned?: boolean }) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.UPDATE_WORKSPACE, id, updates)
  },

  togglePinAgentWorkspace: (id: string) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.TOGGLE_WORKSPACE_PINNED, id)
  },

  deleteAgentWorkspace: (id: string) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.DELETE_WORKSPACE, id)
  },

  reorderAgentWorkspaces: (orderedIds: string[]) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.REORDER_WORKSPACES, orderedIds)
  },

  // 工作区能力（MCP + Skill）
  getWorkspaceCapabilities: (workspaceSlug: string) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.GET_CAPABILITIES, workspaceSlug)
  },

  getWorkspaceMcpConfig: (workspaceSlug: string) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.GET_MCP_CONFIG, workspaceSlug)
  },

  saveWorkspaceMcpConfig: (workspaceSlug: string, config: WorkspaceMcpConfig) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.SAVE_MCP_CONFIG, workspaceSlug, config)
  },

  testMcpServer: (name: string, entry: import('@gravitas/shared').McpServerEntry) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.TEST_MCP_SERVER, name, entry) as Promise<{ success: boolean; message: string }>
  },

  connectMcpServer: (workspaceSlug: string, name: string) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.CONNECT_MCP_SERVER, workspaceSlug, name)
  },

  getWorkspaceSkills: (workspaceSlug: string) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.GET_SKILLS, workspaceSlug)
  },

  getWorkspaceSkillsDir: (workspaceSlug: string) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.GET_SKILLS_DIR, workspaceSlug)
  },

  deleteWorkspaceSkill: (workspaceSlug: string, skillSlug: string) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.DELETE_SKILL, workspaceSlug, skillSlug)
  },

  toggleWorkspaceSkill: (workspaceSlug: string, skillSlug: string, enabled: boolean) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.TOGGLE_SKILL, workspaceSlug, skillSlug, enabled)
  },

  toggleSkillSet: (workspaceSlug: string, skillSlugs: string[], enabled: boolean) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.TOGGLE_SKILL_SET, workspaceSlug, skillSlugs, enabled)
  },

  getSkillMarketplace: (workspaceSlug: string) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.GET_SKILL_MARKETPLACE, workspaceSlug)
  },

  installMarketplaceSkill: (workspaceSlug: string, source: { source: "builtin" | "workspace" | "personal" | "claude"; sourceWorkspaceSlug?: string; sourceRelativePath?: string }, skillSlug: string) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.INSTALL_MARKETPLACE_SKILL, workspaceSlug, source, skillSlug)
  },

  getOtherWorkspaceSkills: (currentSlug: string) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.GET_OTHER_WORKSPACE_SKILLS, currentSlug)
  },

  importSkillFromWorkspace: (targetSlug: string, sourceSlug: string, skillSlug: string) => {
    return ipcRenderer.invoke(
      AGENT_IPC_CHANNELS.IMPORT_SKILL_FROM_WORKSPACE,
      targetSlug,
      sourceSlug,
      skillSlug,
    )
  },

  portSkill: (workspaceSlug: string, spec: string, opts?: PortSkillOptions) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.PORT_SKILL, workspaceSlug, spec, opts ?? {})
  },

  updateSkillFromSource: (targetSlug: string, skillSlug: string) => {
    return ipcRenderer.invoke(
      AGENT_IPC_CHANNELS.UPDATE_SKILL_FROM_SOURCE,
      targetSlug,
      skillSlug,
    )
  },

  listTeamSkillUpstreams: () => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.LIST_TEAM_SKILL_UPSTREAMS)
  },

  syncTeamSkillUpdates: () => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.SYNC_TEAM_SKILL_UPDATES)
  },

  listFileEvents: (query?: import('@gravitas/shared').FileEventQuery) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.LIST_FILE_EVENTS, query)
  },

  listTodoEvents: (query?: import('@gravitas/shared').TodoEventQuery) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.LIST_TODO_EVENTS, query)
  },

  getTeamProfile: (workspaceSlug: string) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.GET_TEAM_PROFILE, workspaceSlug)
  },

  updateTeamProfile: (workspaceSlug: string, patch: import('@gravitas/shared').TeamProfilePatch) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.UPDATE_TEAM_PROFILE, workspaceSlug, patch)
  },

  listMailbox: () => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.LIST_MAILBOX)
  },

  countMailboxPending: () => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.COUNT_MAILBOX_PENDING)
  },

  runCostAudit: (input?: import('@gravitas/shared').CostAuditInput) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.RUN_COST_AUDIT, input)
  },

  getContextGraph: (entityType: import('@gravitas/shared').ContextEntityType, entityId: string) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.GET_CONTEXT_GRAPH, entityType, entityId)
  },

  listCredentialRegistry: () => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.LIST_CREDENTIAL_REGISTRY)
  },

  sendAgentInvoke: (fromMemberId: string, toMemberId: string, task: string) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.SEND_AGENT_INVOKE, fromMemberId, toMemberId, task)
  },

  listAgentInvokes: (toMemberId: string, status?: import('@gravitas/shared').InvokeRequestStatus) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.LIST_AGENT_INVOKES, toMemberId, status)
  },

  respondAgentInvoke: (id: string, status: import('@gravitas/shared').InvokeRequestStatus, result?: string) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.RESPOND_AGENT_INVOKE, id, status, result)
  },

  readSkillContent: (workspaceSlug: string, skillSlug: string) => {
    return ipcRenderer.invoke(
      AGENT_IPC_CHANNELS.READ_SKILL_CONTENT,
      workspaceSlug,
      skillSlug,
    )
  },

  writeSkillContent: (workspaceSlug: string, skillSlug: string, content: string) => {
    return ipcRenderer.invoke(
      AGENT_IPC_CHANNELS.WRITE_SKILL_CONTENT,
      workspaceSlug,
      skillSlug,
      content,
    )
  },

  listSkillFiles: (workspaceSlug: string, skillSlug: string) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.LIST_SKILL_FILES, workspaceSlug, skillSlug)
  },

  readSkillFile: (workspaceSlug: string, skillSlug: string, relativePath: string) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.READ_SKILL_FILE, workspaceSlug, skillSlug, relativePath)
  },

  writeSkillFile: (workspaceSlug: string, skillSlug: string, relativePath: string, content: string) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.WRITE_SKILL_FILE, workspaceSlug, skillSlug, relativePath, content)
  },

  createSkillEntry: (workspaceSlug: string, skillSlug: string, relativePath: string, type: 'file' | 'directory') => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.CREATE_SKILL_ENTRY, workspaceSlug, skillSlug, relativePath, type)
  },

  deleteSkillEntry: (workspaceSlug: string, skillSlug: string, relativePath: string) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.DELETE_SKILL_ENTRY, workspaceSlug, skillSlug, relativePath)
  },

  renameSkillEntry: (workspaceSlug: string, skillSlug: string, fromRelative: string, toRelative: string) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.RENAME_SKILL_ENTRY, workspaceSlug, skillSlug, fromRelative, toRelative)
  },

  onAgentStreamEvent: (callback: (event: AgentStreamEvent) => void) => {
    const listener = (_: unknown, event: AgentStreamEvent): void => callback(event)
    ipcRenderer.on(AGENT_IPC_CHANNELS.STREAM_EVENT, listener)
    return () => { ipcRenderer.removeListener(AGENT_IPC_CHANNELS.STREAM_EVENT, listener) }
  },

  onAgentStreamComplete: (callback: (data: AgentStreamCompletePayload) => void) => {
    const listener = (_: unknown, data: AgentStreamCompletePayload): void => callback(data)
    ipcRenderer.on(AGENT_IPC_CHANNELS.STREAM_COMPLETE, listener)
    return () => { ipcRenderer.removeListener(AGENT_IPC_CHANNELS.STREAM_COMPLETE, listener) }
  },

  onAgentStreamError: (callback: (data: { sessionId: string; error: string }) => void) => {
    const listener = (_: unknown, data: { sessionId: string; error: string }): void => callback(data)
    ipcRenderer.on(AGENT_IPC_CHANNELS.STREAM_ERROR, listener)
    return () => { ipcRenderer.removeListener(AGENT_IPC_CHANNELS.STREAM_ERROR, listener) }
  },

  // 标题自动更新通知
  onAgentTitleUpdated: (callback: (data: { sessionId: string; title: string }) => void) => {
    const listener = (_: unknown, data: { sessionId: string; title: string }): void => callback(data)
    ipcRenderer.on(AGENT_IPC_CHANNELS.TITLE_UPDATED, listener)
    return () => { ipcRenderer.removeListener(AGENT_IPC_CHANNELS.TITLE_UPDATED, listener) }
  },

  // MCP OAuth 授权完成通知
  onMcpAuthResolved: (callback: (data: import('@gravitas/shared').McpAuthResolution) => void) => {
    const listener = (_: unknown, data: import('@gravitas/shared').McpAuthResolution): void => callback(data)
    ipcRenderer.on(AGENT_IPC_CHANNELS.MCP_AUTH_RESOLVED, listener)
    return () => { ipcRenderer.removeListener(AGENT_IPC_CHANNELS.MCP_AUTH_RESOLVED, listener) }
  },

  // Agent 权限系统
  respondPermission: (response: PermissionResponse) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.PERMISSION_RESPOND, response)
  },

  updateSessionPermissionMode: (sessionId: string, mode: PromaPermissionMode) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.UPDATE_SESSION_PERMISSION_MODE, sessionId, mode)
  },

  verifierList: () => {
    return ipcRenderer.invoke(VERIFIER_IPC_CHANNELS.LIST)
  },

  verifierSave: (input: import('@gravitas/shared').SaveVerifierInput) => {
    return ipcRenderer.invoke(VERIFIER_IPC_CHANNELS.SAVE, input)
  },

  getMemoryConfig: () => {
    return ipcRenderer.invoke(MEMORY_IPC_CHANNELS.GET_CONFIG)
  },

  setMemoryConfig: (config: MemoryConfig) => {
    return ipcRenderer.invoke(MEMORY_IPC_CHANNELS.SET_CONFIG, config)
  },

  testMemoryConnection: () => {
    return ipcRenderer.invoke(MEMORY_IPC_CHANNELS.TEST_CONNECTION)
  },

  // Chat 工具管理
  getChatTools: () => {
    return ipcRenderer.invoke(CHAT_TOOL_IPC_CHANNELS.GET_ALL_TOOLS)
  },

  getChatToolCredentials: (toolId: string) => {
    return ipcRenderer.invoke(CHAT_TOOL_IPC_CHANNELS.GET_TOOL_CREDENTIALS, toolId)
  },

  updateChatToolState: (toolId: string, state: ChatToolState) => {
    return ipcRenderer.invoke(CHAT_TOOL_IPC_CHANNELS.UPDATE_TOOL_STATE, toolId, state)
  },

  updateChatToolCredentials: (toolId: string, credentials: Record<string, string>) => {
    return ipcRenderer.invoke(CHAT_TOOL_IPC_CHANNELS.UPDATE_TOOL_CREDENTIALS, toolId, credentials)
  },

  createCustomChatTool: (meta: ChatToolMeta) => {
    return ipcRenderer.invoke(CHAT_TOOL_IPC_CHANNELS.CREATE_CUSTOM_TOOL, meta)
  },

  deleteCustomChatTool: (toolId: string) => {
    return ipcRenderer.invoke(CHAT_TOOL_IPC_CHANNELS.DELETE_CUSTOM_TOOL, toolId)
  },

  onCustomToolChanged: (callback: () => void) => {
    const listener = (): void => callback()
    ipcRenderer.on(CHAT_TOOL_IPC_CHANNELS.CUSTOM_TOOL_CHANGED, listener)
    return () => { ipcRenderer.removeListener(CHAT_TOOL_IPC_CHANNELS.CUSTOM_TOOL_CHANGED, listener) }
  },

  testChatTool: (toolId: string) => {
    return ipcRenderer.invoke(CHAT_TOOL_IPC_CHANNELS.TEST_TOOL, toolId)
  },

  // AskUserQuestion 交互式问答
  respondAskUser: (response: AskUserResponse) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.ASK_USER_RESPOND, response)
  },

  // ExitPlanMode 计划审批
  respondExitPlanMode: (response: ExitPlanModeResponse) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.EXIT_PLAN_MODE_RESPOND, response)
  },

  // 待处理请求恢复
  getPendingRequests: () => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.GET_PENDING_REQUESTS)
  },

  // 跨会话持久化 Allowlist
  getAgentAllowlist: () => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.GET_ALLOWLIST)
  },

  removeAgentAllowlistEntry: (entry: string) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.REMOVE_ALLOWLIST_ENTRY, entry)
  },

  // 评测 / 自演化
  runEvalBaseline: (benchmarkId: string) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.EVAL_RUN_BASELINE, benchmarkId)
  },

  onEvalProgress: (callback: (event: { benchmarkId: string; caseId: string; phase: 'case_start' | 'case_complete'; completedCases: number; totalCases: number; score?: number }) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, progress: { benchmarkId: string; caseId: string; phase: 'case_start' | 'case_complete'; completedCases: number; totalCases: number; score?: number }) => callback(progress)
    ipcRenderer.on(AGENT_IPC_CHANNELS.EVAL_PROGRESS, listener)
    return () => ipcRenderer.removeListener(AGENT_IPC_CHANNELS.EVAL_PROGRESS, listener)
  },

  runEvalImprove: (benchmarkId: string) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.EVAL_RUN_IMPROVE, benchmarkId)
  },

  adoptEvalPrompt: (arg1: string | { type: 'agent' | 'toolset'; targetId: string; content: string }, arg2?: string) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.EVAL_ADOPT_PROMPT, arg1, arg2)
  },

  clearEvalPrompt: (agentId: string) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.EVAL_CLEAR_PROMPT, agentId)
  },

  listEvalPrompts: () => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.EVAL_LIST_PROMPTS)
  },

  listEvalBenchmarks: () => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.EVAL_LIST_BENCHMARKS)
  },

  getEvalBenchmark: (benchmarkId: string) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.EVAL_GET_BENCHMARK, benchmarkId)
  },

  createEvalBenchmark: (input) => {
    return ipcRenderer
      .invoke(AGENT_IPC_CHANNELS.EVAL_CREATE_BENCHMARK, input)
      .then((benchmark) => ({ ok: true, benchmarkId: (benchmark as { id?: string } | null)?.id }))
      .catch((error: unknown) => ({ ok: false, error: String(error instanceof Error ? error.message : error) }))
  },

  /** 列出所有预置 Benchmark 模板 */
  listEvalTemplates: () => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.EVAL_LIST_TEMPLATES)
  },

  /** 从预置模板创建 Benchmark */
  createEvalBenchmarkFromTemplate: (templateId: string, judgeRuntime?: { provider: string; modelId: string; channelId?: string }) => {
    return ipcRenderer
      .invoke(AGENT_IPC_CHANNELS.EVAL_CREATE_FROM_TEMPLATE, templateId, judgeRuntime)
      .then((benchmark) => ({ ok: true, benchmarkId: (benchmark as { id?: string } | null)?.id }))
      .catch((error: unknown) => ({ ok: false, error: String(error instanceof Error ? error.message : error) }))
  },

  /** 估算 Baseline 成本 */
  estimateBaselineCost: (benchmarkId: string) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.EVAL_ESTIMATE_BASELINE_COST, benchmarkId)
  },

  /** 估算 Improve 成本 */
  estimateImproveCost: (benchmarkId: string, maxRounds?: number) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.EVAL_ESTIMATE_IMPROVE_COST, benchmarkId, maxRounds)
  },

  /** 获取 benchmark 自动评测配置 */
  getBenchmarkAutoSchedule: (benchmarkId: string) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.EVAL_GET_AUTO_SCHEDULE, benchmarkId)
  },

  /** 更新 benchmark 自动评测配置 */
  setBenchmarkAutoSchedule: (benchmarkId: string, enabled: boolean, intervalDays?: number) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.EVAL_SET_AUTO_SCHEDULE, benchmarkId, enabled, intervalDays)
  },

  /** 列出所有自动评测配置 */
  listBenchmarkAutoSchedules: () => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.EVAL_LIST_AUTO_SCHEDULES)
  },

  // 工作区文件变化通知
  onCapabilitiesChanged: (callback: () => void) => {
    const listener = (): void => callback()
    ipcRenderer.on(AGENT_IPC_CHANNELS.CAPABILITIES_CHANGED, listener)
    return () => { ipcRenderer.removeListener(AGENT_IPC_CHANNELS.CAPABILITIES_CHANGED, listener) }
  },

  onWorkspaceFilesChanged: (callback: () => void) => {
    const listener = (): void => callback()
    ipcRenderer.on(AGENT_IPC_CHANNELS.WORKSPACE_FILES_CHANGED, listener)
    return () => { ipcRenderer.removeListener(AGENT_IPC_CHANNELS.WORKSPACE_FILES_CHANGED, listener) }
  },

  // Agent 附件
  saveFilesToAgentSession: (input: AgentSaveFilesInput) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.SAVE_FILES_TO_SESSION, input)
  },

  saveFilesToWorkspaceFiles: (input: AgentSaveWorkspaceFilesInput) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.SAVE_FILES_TO_WORKSPACE, input)
  },

  getWorkspaceFilesPath: (workspaceSlug: string) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.GET_WORKSPACE_FILES_PATH, workspaceSlug)
  },

  openFolderDialog: () => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.OPEN_FOLDER_DIALOG)
  },

  attachDirectory: (input: AgentAttachDirectoryInput) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.ATTACH_DIRECTORY, input)
  },

  detachDirectory: (input: AgentAttachDirectoryInput) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.DETACH_DIRECTORY, input)
  },

  attachFile: (input: AgentAttachFileInput) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.ATTACH_FILE, input)
  },

  detachFile: (input: AgentAttachFileInput) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.DETACH_FILE, input)
  },

  attachWorkspaceDirectory: (input: WorkspaceAttachDirectoryInput) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.ATTACH_WORKSPACE_DIRECTORY, input)
  },

  detachWorkspaceDirectory: (input: WorkspaceAttachDirectoryInput) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.DETACH_WORKSPACE_DIRECTORY, input)
  },

  attachWorkspaceFile: (input: WorkspaceAttachFileInput) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.ATTACH_WORKSPACE_FILE, input)
  },

  detachWorkspaceFile: (input: WorkspaceAttachFileInput) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.DETACH_WORKSPACE_FILE, input)
  },

  getWorkspaceDirectories: (workspaceSlug: string) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.GET_WORKSPACE_DIRECTORIES, workspaceSlug)
  },

  getWorkspaceAttachedFiles: (workspaceSlug: string) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.GET_WORKSPACE_ATTACHED_FILES, workspaceSlug)
  },

  // Agent 文件系统操作
  getAgentSessionPath: (workspaceId: string, sessionId: string) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.GET_SESSION_PATH, workspaceId, sessionId)
  },

  listDirectory: (dirPath: string) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.LIST_DIRECTORY, dirPath)
  },

  deleteFile: (filePath: string) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.DELETE_FILE, filePath)
  },

  openFile: (filePath: string) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.OPEN_FILE, filePath)
  },

  writeClipboardPreview: (filename: string, content: string) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.WRITE_CLIPBOARD_PREVIEW, filename, content)
  },

  systemOpenFile: (filePath: string, appName?: string, access?: import('@gravitas/shared').FileAccessOptions) => {
    return ipcRenderer.invoke(IPC_CHANNELS.SYSTEM_OPEN_FILE, filePath, appName, access)
  },

  scanEditors: () => {
    return ipcRenderer.invoke(IPC_CHANNELS.SCAN_EDITORS)
  },

  showInFolder: (filePath: string) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.SHOW_IN_FOLDER, filePath)
  },

  resolveAndReadFile: (filePath: string, access?: import('@gravitas/shared').FileAccessOptions) => {
    return ipcRenderer.invoke('file:resolve-and-read', filePath, access) as Promise<{ resolvedPath: string; content: string } | null>
  },

  writeTextFile: (filePath: string, content: string, access?: import('@gravitas/shared').FileAccessOptions) => {
    return ipcRenderer.invoke('file:write-text', filePath, content, access) as Promise<boolean>
  },

  resolveFilePath: (filePath: string, access?: import('@gravitas/shared').FileAccessOptions) => {
    return ipcRenderer.invoke('file:resolve-path', filePath, access) as Promise<import('@gravitas/shared').ResolvedFileUrl | null>
  },

  resolveHtmlPreviewPath: (filePath: string, access?: import('@gravitas/shared').FileAccessOptions) => {
    return ipcRenderer.invoke('file:resolve-html-preview-path', filePath, access) as Promise<import('@gravitas/shared').ResolvedFileUrl | null>
  },

  preparePdfPreview: (filePath: string, access?: import('@gravitas/shared').FileAccessOptions) => {
    return ipcRenderer.invoke('file:prepare-pdf-preview', filePath, access) as Promise<{ tmpHtmlUrl: string } | null>
  },

  readBinaryBase64: (filePath: string, access?: import('@gravitas/shared').FileAccessOptions, maxSize?: number) => {
    return ipcRenderer.invoke('file:read-binary-base64', filePath, access, maxSize) as Promise<string | null>
  },

  docxToHtml: (filePath: string, access?: import('@gravitas/shared').FileAccessOptions) => {
    return ipcRenderer.invoke('file:docx-to-html', filePath, access) as Promise<{ resolvedPath: string; html: string } | null>
  },

  officeToHtml: (filePath: string, access?: import('@gravitas/shared').FileAccessOptions) => {
    return ipcRenderer.invoke('file:office-to-html', filePath, access) as Promise<import('@gravitas/shared').OfficePreviewResult | null>
  },

  screenshotCapture: (input: { html: string; isDark: boolean; width?: number; mode: 'clipboard' | 'file'; css?: string; themeClass?: string }) => {
    return ipcRenderer.invoke(IPC_CHANNELS.SCREENSHOT_CAPTURE, input) as Promise<{ success: boolean; message: string; filePath?: string }>
  },

  renameFile: (filePath: string, newName: string) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.RENAME_FILE, filePath, newName)
  },

  moveFile: (filePath: string, targetDir: string) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.MOVE_FILE, filePath, targetDir)
  },

  listAttachedDirectory: (dirPath: string, access?: import('@gravitas/shared').FileAccessOptions) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.LIST_ATTACHED_DIRECTORY, dirPath, access)
  },

  readAttachedFile: (filePath: string, sessionId?: string, workspaceSlug?: string) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.READ_ATTACHED_FILE, filePath, sessionId, workspaceSlug)
  },

  showAttachedInFolder: (filePath: string, access?: import('@gravitas/shared').FileAccessOptions) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.SHOW_ATTACHED_IN_FOLDER, filePath, access)
  },

  renameAttachedFile: (filePath: string, newName: string, access?: import('@gravitas/shared').FileAccessOptions) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.RENAME_ATTACHED_FILE, filePath, newName, access)
  },

  moveAttachedFile: (filePath: string, targetDir: string, access?: import('@gravitas/shared').FileAccessOptions) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.MOVE_ATTACHED_FILE, filePath, targetDir, access)
  },

  checkPathsType: (paths: string[]) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.CHECK_PATHS_TYPE, paths)
  },

  getPathForFile: (file: File) => {
    return webUtils.getPathForFile(file)
  },

  searchWorkspaceFiles: (rootPath: string, query: string, limit = 20, additionalPaths?: string[], sessionPaths?: string[]) => {
    return ipcRenderer.invoke(AGENT_IPC_CHANNELS.SEARCH_WORKSPACE_FILES, rootPath, query, limit, additionalPaths, sessionPaths)
  },

  // Harness 策略（只读）
  getHarnessPolicyState: () => {
    return ipcRenderer.invoke(HARNESS_POLICY_IPC_CHANNELS.GET_STATE)
  },
  setHarnessSchedulingOnRestart: (parallel: boolean) => {
    return ipcRenderer.invoke(HARNESS_POLICY_IPC_CHANNELS.SET_SCHEDULING, parallel)
  },

  // 系统提示词管理
  getSystemPromptConfig: () => {
    return ipcRenderer.invoke(SYSTEM_PROMPT_IPC_CHANNELS.GET_CONFIG)
  },

  createSystemPrompt: (input: SystemPromptCreateInput) => {
    return ipcRenderer.invoke(SYSTEM_PROMPT_IPC_CHANNELS.CREATE, input)
  },

  updateSystemPrompt: (id: string, input: SystemPromptUpdateInput) => {
    return ipcRenderer.invoke(SYSTEM_PROMPT_IPC_CHANNELS.UPDATE, id, input)
  },

  deleteSystemPrompt: (id: string) => {
    return ipcRenderer.invoke(SYSTEM_PROMPT_IPC_CHANNELS.DELETE, id)
  },

  updateAppendSetting: (enabled: boolean) => {
    return ipcRenderer.invoke(SYSTEM_PROMPT_IPC_CHANNELS.UPDATE_APPEND_SETTING, enabled)
  },

  setDefaultPrompt: (id: string | null) => {
    return ipcRenderer.invoke(SYSTEM_PROMPT_IPC_CHANNELS.SET_DEFAULT, id)
  },

  // 自动更新
  updater: {
    checkForUpdates: () => ipcRenderer.invoke('updater:check'),
    getStatus: () => ipcRenderer.invoke('updater:get-status'),
    onStatusChanged: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, status: Parameters<typeof callback>[0]): void => callback(status)
      ipcRenderer.on('updater:status-changed', listener)
      return () => { ipcRenderer.removeListener('updater:status-changed', listener) }
    },
    quitAndInstall: () => ipcRenderer.invoke('updater:quit-and-install'),
  },

  // GitHub Release
  getLatestRelease: () => {
    return ipcRenderer.invoke(GITHUB_RELEASE_IPC_CHANNELS.GET_LATEST_RELEASE)
  },

  listReleases: (options) => {
    return ipcRenderer.invoke(GITHUB_RELEASE_IPC_CHANNELS.LIST_RELEASES, options)
  },

  getReleaseByTag: (tag) => {
    return ipcRenderer.invoke(GITHUB_RELEASE_IPC_CHANNELS.GET_RELEASE_BY_TAG, tag)
  },

  // ===== 飞书集成 =====

  getFeishuConfig: () => {
    return ipcRenderer.invoke(FEISHU_IPC_CHANNELS.GET_CONFIG)
  },

  getDecryptedFeishuSecret: () => {
    return ipcRenderer.invoke(FEISHU_IPC_CHANNELS.GET_DECRYPTED_SECRET)
  },

  saveFeishuConfig: (input: FeishuConfigInput) => {
    return ipcRenderer.invoke(FEISHU_IPC_CHANNELS.SAVE_CONFIG, input)
  },

  testFeishuConnection: (appId: string, appSecret: string) => {
    return ipcRenderer.invoke(FEISHU_IPC_CHANNELS.TEST_CONNECTION, appId, appSecret)
  },

  startFeishuBridge: () => {
    return ipcRenderer.invoke(FEISHU_IPC_CHANNELS.START_BRIDGE)
  },

  stopFeishuBridge: () => {
    return ipcRenderer.invoke(FEISHU_IPC_CHANNELS.STOP_BRIDGE)
  },

  getFeishuStatus: () => {
    return ipcRenderer.invoke(FEISHU_IPC_CHANNELS.GET_STATUS)
  },

  listFeishuBindings: () => {
    return ipcRenderer.invoke(FEISHU_IPC_CHANNELS.LIST_BINDINGS)
  },

  updateFeishuBinding: (input: FeishuUpdateBindingInput) => {
    return ipcRenderer.invoke(FEISHU_IPC_CHANNELS.UPDATE_BINDING, input)
  },

  removeFeishuBinding: (chatId: string) => {
    return ipcRenderer.invoke(FEISHU_IPC_CHANNELS.REMOVE_BINDING, chatId)
  },

  reportFeishuPresence: (report: FeishuPresenceReport) => {
    return ipcRenderer.invoke(FEISHU_IPC_CHANNELS.REPORT_PRESENCE, report)
  },

  setFeishuSessionNotify: (sessionId: string, mode: FeishuNotifyMode) => {
    return ipcRenderer.invoke(FEISHU_IPC_CHANNELS.SET_SESSION_NOTIFY, sessionId, mode)
  },

  onFeishuStatusChanged: (callback: (state: FeishuBridgeState) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, state: FeishuBridgeState): void => callback(state)
    ipcRenderer.on(FEISHU_IPC_CHANNELS.STATUS_CHANGED, listener)
    return () => { ipcRenderer.removeListener(FEISHU_IPC_CHANNELS.STATUS_CHANGED, listener) }
  },

  onFeishuNotificationSent: (callback: (payload: FeishuNotificationSentPayload) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: FeishuNotificationSentPayload): void => callback(payload)
    ipcRenderer.on(FEISHU_IPC_CHANNELS.NOTIFICATION_SENT, listener)
    return () => { ipcRenderer.removeListener(FEISHU_IPC_CHANNELS.NOTIFICATION_SENT, listener) }
  },

  sendSystemNotification: (input: import('@gravitas/shared').SystemNotificationInput) => {
    return ipcRenderer.invoke(SYSTEM_NOTIFICATION_IPC_CHANNELS.NOTIFY, input)
  },

  onSystemNotificationClicked: (callback: (payload: import('@gravitas/shared').SystemNotificationClickedPayload) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: import('@gravitas/shared').SystemNotificationClickedPayload): void => callback(payload)
    ipcRenderer.on(SYSTEM_NOTIFICATION_IPC_CHANNELS.CLICKED, listener)
    return () => { ipcRenderer.removeListener(SYSTEM_NOTIFICATION_IPC_CHANNELS.CLICKED, listener) }
  },

  onSystemNotificationPlaySound: (callback: (payload: { soundType: string }) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: { soundType: string }): void => callback(payload)
    ipcRenderer.on('system-notification:play-sound', listener)
    return () => { ipcRenderer.removeListener('system-notification:play-sound', listener) }
  },

  // --- 多 Bot v2 API ---

  getFeishuMultiConfig: () => {
    return ipcRenderer.invoke(FEISHU_IPC_CHANNELS.GET_MULTI_CONFIG)
  },

  saveFeishuBotConfig: (input: import('@gravitas/shared').FeishuBotConfigInput) => {
    return ipcRenderer.invoke(FEISHU_IPC_CHANNELS.SAVE_BOT_CONFIG, input)
  },

  getDecryptedFeishuBotSecret: (botId: string) => {
    return ipcRenderer.invoke(FEISHU_IPC_CHANNELS.GET_BOT_DECRYPTED_SECRET, botId)
  },

  removeFeishuBot: (botId: string) => {
    return ipcRenderer.invoke(FEISHU_IPC_CHANNELS.REMOVE_BOT, botId)
  },

  startFeishuBot: (botId: string) => {
    return ipcRenderer.invoke(FEISHU_IPC_CHANNELS.START_BOT, botId)
  },

  stopFeishuBot: (botId: string) => {
    return ipcRenderer.invoke(FEISHU_IPC_CHANNELS.STOP_BOT, botId)
  },

  getFeishuMultiStatus: () => {
    return ipcRenderer.invoke(FEISHU_IPC_CHANNELS.GET_MULTI_STATUS)
  },

  startFeishuRegistration: () => {
    return ipcRenderer.invoke(FEISHU_IPC_CHANNELS.REGISTER_APP_START)
  },

  cancelFeishuRegistration: () => {
    return ipcRenderer.invoke(FEISHU_IPC_CHANNELS.REGISTER_APP_CANCEL)
  },

  onFeishuRegisterQrCode: (callback: (qr: import('@gravitas/shared').FeishuRegisterAppQRCode) => void) => {
    const listener = (_e: Electron.IpcRendererEvent, qr: import('@gravitas/shared').FeishuRegisterAppQRCode): void => callback(qr)
    ipcRenderer.on(FEISHU_IPC_CHANNELS.REGISTER_APP_QRCODE, listener)
    return () => { ipcRenderer.removeListener(FEISHU_IPC_CHANNELS.REGISTER_APP_QRCODE, listener) }
  },

  onFeishuRegisterStatus: (callback: (status: import('@gravitas/shared').FeishuRegisterAppStatus) => void) => {
    const listener = (_e: Electron.IpcRendererEvent, status: import('@gravitas/shared').FeishuRegisterAppStatus): void => callback(status)
    ipcRenderer.on(FEISHU_IPC_CHANNELS.REGISTER_APP_STATUS, listener)
    return () => { ipcRenderer.removeListener(FEISHU_IPC_CHANNELS.REGISTER_APP_STATUS, listener) }
  },

  // ===== 微信集成 =====

  getWeChatConfig: () => {
    return ipcRenderer.invoke(WECHAT_IPC_CHANNELS.GET_CONFIG)
  },

  startWeChatLogin: () => {
    return ipcRenderer.invoke(WECHAT_IPC_CHANNELS.START_LOGIN)
  },

  logoutWeChat: () => {
    return ipcRenderer.invoke(WECHAT_IPC_CHANNELS.LOGOUT)
  },

  startWeChatBridge: () => {
    return ipcRenderer.invoke(WECHAT_IPC_CHANNELS.START_BRIDGE)
  },

  stopWeChatBridge: () => {
    return ipcRenderer.invoke(WECHAT_IPC_CHANNELS.STOP_BRIDGE)
  },

  getWeChatStatus: () => {
    return ipcRenderer.invoke(WECHAT_IPC_CHANNELS.GET_STATUS)
  },

  onWeChatStatusChanged: (callback: (state: WeChatBridgeState) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, state: WeChatBridgeState): void => callback(state)
    ipcRenderer.on(WECHAT_IPC_CHANNELS.STATUS_CHANGED, listener)
    return () => { ipcRenderer.removeListener(WECHAT_IPC_CHANNELS.STATUS_CHANGED, listener) }
  },

  // ===== 钉钉集成 =====

  getDingTalkConfig: () => {
    return ipcRenderer.invoke(DINGTALK_IPC_CHANNELS.GET_CONFIG)
  },

  getDecryptedDingTalkSecret: () => {
    return ipcRenderer.invoke(DINGTALK_IPC_CHANNELS.GET_DECRYPTED_SECRET)
  },

  saveDingTalkConfig: (input: DingTalkConfigInput) => {
    return ipcRenderer.invoke(DINGTALK_IPC_CHANNELS.SAVE_CONFIG, input)
  },

  testDingTalkConnection: (clientId: string, clientSecret: string) => {
    return ipcRenderer.invoke(DINGTALK_IPC_CHANNELS.TEST_CONNECTION, clientId, clientSecret)
  },

  startDingTalkBridge: () => {
    return ipcRenderer.invoke(DINGTALK_IPC_CHANNELS.START_BRIDGE)
  },

  stopDingTalkBridge: () => {
    return ipcRenderer.invoke(DINGTALK_IPC_CHANNELS.STOP_BRIDGE)
  },

  getDingTalkStatus: () => {
    return ipcRenderer.invoke(DINGTALK_IPC_CHANNELS.GET_STATUS)
  },

  onDingTalkStatusChanged: (callback: (state: DingTalkBridgeState) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, state: DingTalkBridgeState): void => callback(state)
    ipcRenderer.on(DINGTALK_IPC_CHANNELS.STATUS_CHANGED, listener)
    return () => { ipcRenderer.removeListener(DINGTALK_IPC_CHANNELS.STATUS_CHANGED, listener) }
  },

  // --- 钉钉多 Bot v2 API ---

  getDingTalkMultiConfig: () => {
    return ipcRenderer.invoke(DINGTALK_IPC_CHANNELS.GET_MULTI_CONFIG)
  },

  saveDingTalkBotConfig: (input: import('@gravitas/shared').DingTalkBotConfigInput) => {
    return ipcRenderer.invoke(DINGTALK_IPC_CHANNELS.SAVE_BOT_CONFIG, input)
  },

  getDecryptedDingTalkBotSecret: (botId: string) => {
    return ipcRenderer.invoke(DINGTALK_IPC_CHANNELS.GET_BOT_DECRYPTED_SECRET, botId)
  },

  removeDingTalkBot: (botId: string) => {
    return ipcRenderer.invoke(DINGTALK_IPC_CHANNELS.REMOVE_BOT, botId)
  },

  startDingTalkBot: (botId: string) => {
    return ipcRenderer.invoke(DINGTALK_IPC_CHANNELS.START_BOT, botId)
  },

  stopDingTalkBot: (botId: string) => {
    return ipcRenderer.invoke(DINGTALK_IPC_CHANNELS.STOP_BOT, botId)
  },

  getDingTalkMultiStatus: () => {
    return ipcRenderer.invoke(DINGTALK_IPC_CHANNELS.GET_MULTI_STATUS)
  },

  onMenuCloseTab: (callback: () => void) => {
    const listener = (): void => callback()
    ipcRenderer.on('menu:close-tab', listener)
    return () => { ipcRenderer.removeListener('menu:close-tab', listener) }
  },
  onMenuOpenCapabilities: (callback: () => void) => {
    const listener = (): void => callback()
    ipcRenderer.on('menu:open-capabilities', listener)
    return () => { ipcRenderer.removeListener('menu:open-capabilities', listener) }
  },

  // ===== 快速任务窗口 =====

  saveQuickTask: input => ipcRenderer.invoke(QUICK_TASK_IPC_CHANNELS.SAVE, input),
  restoreQuickTasks: () => ipcRenderer.invoke(QUICK_TASK_IPC_CHANNELS.RESTORE),
  submitQuickTask: (input: QuickTaskOpenSessionData) => {
    return ipcRenderer.invoke(QUICK_TASK_IPC_CHANNELS.SUBMIT, input)
  },

  hideQuickTask: () => {
    return ipcRenderer.invoke(QUICK_TASK_IPC_CHANNELS.HIDE)
  },

  reregisterGlobalShortcuts: () => {
    return ipcRenderer.invoke(QUICK_TASK_IPC_CHANNELS.REREGISTER_GLOBAL_SHORTCUTS)
  },

  onQuickTaskFocus: (callback: () => void) => {
    return subscribeWindowEvent(ipcRenderer, QUICK_TASK_IPC_CHANNELS.FOCUS, (v): v is undefined => v === undefined, callback)
  },

  onQuickTaskOpenSession: (callback: (data: QuickTaskOpenSessionData) => Promise<string | false>) => {
    const stop = subscribeWindowEvent(ipcRenderer, QUICK_TASK_IPC_CHANNELS.OPEN_SESSION, isQuickCommand, async data => {
      let accepted: string | false = false
      try { accepted = await callback(data) }
      finally { ipcRenderer.send(QUICK_TASK_IPC_CHANNELS.ACK, data.commandId, accepted) }
    })
    ipcRenderer.send(QUICK_TASK_IPC_CHANNELS.READY, true)
    return () => { stop(); ipcRenderer.send(QUICK_TASK_IPC_CHANNELS.READY, false) }
  },

  // ===== 语音输入 =====

  getVoiceDictationSettings: () => {
    return ipcRenderer.invoke(VOICE_DICTATION_IPC_CHANNELS.GET_SETTINGS)
  },

  updateVoiceDictationSettings: (updates: VoiceDictationSettingsUpdate) => {
    return ipcRenderer.invoke(VOICE_DICTATION_IPC_CHANNELS.UPDATE_SETTINGS, updates)
  },

  testVoiceDictationConnection: (updates?: VoiceDictationSettingsUpdate) => {
    return ipcRenderer.invoke(VOICE_DICTATION_IPC_CHANNELS.TEST_CONNECTION, updates)
  },

  toggleVoiceDictation: () => {
    return ipcRenderer.invoke(VOICE_DICTATION_IPC_CHANNELS.TOGGLE)
  },

  startVoiceDictation: (input: VoiceDictationStartInput) => {
    return ipcRenderer.invoke(VOICE_DICTATION_IPC_CHANNELS.START, input)
  },

  sendVoiceDictationAudio: (input: VoiceDictationAudioChunkInput) => {
    return ipcRenderer.invoke(VOICE_DICTATION_IPC_CHANNELS.SEND_AUDIO, input)
  },

  stopVoiceDictation: (input: VoiceDictationStopInput) => {
    return ipcRenderer.invoke(VOICE_DICTATION_IPC_CHANNELS.STOP, input)
  },

  cancelVoiceDictation: (input: VoiceDictationStopInput) => {
    return ipcRenderer.invoke(VOICE_DICTATION_IPC_CHANNELS.CANCEL, input)
  },

  commitVoiceDictation: (input: VoiceDictationCommitInput) => {
    return ipcRenderer.invoke(VOICE_DICTATION_IPC_CHANNELS.COMMIT, input)
  },

  hideVoiceDictation: () => {
    return ipcRenderer.invoke(VOICE_DICTATION_IPC_CHANNELS.HIDE)
  },

  resizeVoiceDictation: (input: VoiceDictationResizeInput) => {
    return ipcRenderer.invoke(VOICE_DICTATION_IPC_CHANNELS.RESIZE, input)
  },

  onVoiceDictationShown: (callback: () => void) => {
    const listener = (): void => callback()
    ipcRenderer.on(VOICE_DICTATION_IPC_CHANNELS.SHOWN, listener)
    return () => { ipcRenderer.removeListener(VOICE_DICTATION_IPC_CHANNELS.SHOWN, listener) }
  },

  onVoiceDictationToggleStop: (callback: () => void) => {
    const listener = (): void => callback()
    ipcRenderer.on(VOICE_DICTATION_IPC_CHANNELS.TOGGLE_STOP, listener)
    return () => { ipcRenderer.removeListener(VOICE_DICTATION_IPC_CHANNELS.TOGGLE_STOP, listener) }
  },

  onVoiceDictationTranscript: (callback: (event: VoiceDictationTranscriptEvent) => void) => {
    const listener = (_: unknown, event: VoiceDictationTranscriptEvent): void => callback(event)
    ipcRenderer.on(VOICE_DICTATION_IPC_CHANNELS.TRANSCRIPT, listener)
    return () => { ipcRenderer.removeListener(VOICE_DICTATION_IPC_CHANNELS.TRANSCRIPT, listener) }
  },

  onVoiceDictationState: (callback: (event: VoiceDictationStateEvent) => void) => {
    const listener = (_: unknown, event: VoiceDictationStateEvent): void => callback(event)
    ipcRenderer.on(VOICE_DICTATION_IPC_CHANNELS.STATE, listener)
    return () => { ipcRenderer.removeListener(VOICE_DICTATION_IPC_CHANNELS.STATE, listener) }
  },

  onVoiceDictationInsertText: (callback: (data: { text: string }) => void) => {
    const listener = (_: unknown, data: { text: string }): void => callback(data)
    ipcRenderer.on(VOICE_DICTATION_IPC_CHANNELS.INSERT_TEXT, listener)
    return () => { ipcRenderer.removeListener(VOICE_DICTATION_IPC_CHANNELS.INSERT_TEXT, listener) }
  },

  checkMicrophonePermission: () => {
    return ipcRenderer.invoke(VOICE_DICTATION_IPC_CHANNELS.CHECK_MIC_PERMISSION)
  },

  requestMicrophonePermission: () => {
    return ipcRenderer.invoke(VOICE_DICTATION_IPC_CHANNELS.REQUEST_MIC_PERMISSION)
  },

  onTrayOpenAgentSession: (callback: (data: TrayOpenAgentSessionData) => void) => {
    return subscribeWindowEvent(ipcRenderer, TRAY_IPC_CHANNELS.OPEN_AGENT_SESSION, isTrayOpen, callback)
  },

  onTrayCreateSession: (callback: (data: TrayCreateSessionData) => void) => {
    return subscribeWindowEvent(ipcRenderer, TRAY_IPC_CHANNELS.CREATE_SESSION, isTrayCreate, callback)
  },

  migrationGetExportPreview: (workspaceId: string) => {
    return ipcRenderer.invoke('migration:getExportPreview', workspaceId)
  },

  migrationGetShareExportPreview: () => {
    return ipcRenderer.invoke('migration:getShareExportPreview')
  },

  migrationExport: (options: unknown) => {
    return ipcRenderer.invoke('migration:export', options)
  },

  migrationExportV2: (options: unknown) => {
    return ipcRenderer.invoke('migration:exportV2', options)
  },

  migrationParseImportFile: (filePath: string) => {
    return ipcRenderer.invoke('migration:parseImportFile', filePath)
  },

  migrationConfirmImport: (options: unknown) => {
    return ipcRenderer.invoke('migration:confirmImport', options)
  },

  migrationOpenFileDialog: () => {
    return ipcRenderer.invoke('migration:openFileDialog')
  },

  migrationSaveFileDialog: (mode: string) => {
    return ipcRenderer.invoke('migration:saveFileDialog', mode)
  },

  onMigrationOpenImportFile: (callback: (data: { filePath: string }) => void) => {
    const listener = (_: unknown, data: { filePath: string }): void => callback(data)
    ipcRenderer.on('migration:open-import-file', listener)
    return () => { ipcRenderer.removeListener('migration:open-import-file', listener) }
  },

  // ===== 存储管理 =====

  getStorageStats: () => {
    return ipcRenderer.invoke(STORAGE_IPC_CHANNELS.GET_STATS)
  },

  cleanupStorage: (options: unknown) => {
    return ipcRenderer.invoke(STORAGE_IPC_CHANNELS.CLEANUP, options)
  },

  cleanupTempStorage: () => {
    return ipcRenderer.invoke(STORAGE_IPC_CHANNELS.CLEANUP_TEMP)
  },

  migrationCancelImport: (tempDir: string) => {
    return ipcRenderer.invoke('migration:cancelImport', tempDir)
  },

  // ===== macOS 灵动岛通知 =====

  getDynamicIslandState: () => {
    return ipcRenderer.invoke(DYNAMIC_ISLAND_IPC_CHANNELS.GET_STATE)
  },

  listPluginStates: () => {
    return ipcRenderer.invoke(PLUGIN_IPC_CHANNELS.LIST)
  },

  setPluginEnabled: (pluginId: string, enabled: boolean) => {
    return ipcRenderer.invoke(PLUGIN_IPC_CHANNELS.SET_ENABLED, pluginId, enabled)
  },

  importPlugin: (manifest: import('@gravitas/shared').PluginManifest) => {
    return ipcRenderer.invoke(PLUGIN_IPC_CHANNELS.IMPORT, manifest)
  },
  deletePlugin: (pluginId: string) => {
    return ipcRenderer.invoke(PLUGIN_IPC_CHANNELS.DELETE, pluginId)
  },

  listRunRecords: (query?: import('@gravitas/shared').RunRecordQuery) => {
    return ipcRenderer.invoke(RUN_RECORD_IPC_CHANNELS.LIST, query)
  },

  clearRunRecords: () => {
    return ipcRenderer.invoke(RUN_RECORD_IPC_CHANNELS.CLEAR)
  },

  exportRunRecords: (query?: import('@gravitas/shared').RunRecordQuery) => {
    return ipcRenderer.invoke(RUN_RECORD_IPC_CHANNELS.EXPORT, query)
  },

  // ===== Token 消耗统计 =====

  listTokenUsageRecords: (query?: import('@gravitas/shared').TokenUsageQuery) => {
    return ipcRenderer.invoke(TOKEN_USAGE_IPC_CHANNELS.LIST, query)
  },

  aggregateTokenUsage: (query?: import('@gravitas/shared').TokenUsageQuery) => {
    return ipcRenderer.invoke(TOKEN_USAGE_IPC_CHANNELS.AGGREGATE, query)
  },

  listTokenUsageSessions: () => {
    return ipcRenderer.invoke(TOKEN_USAGE_IPC_CHANNELS.LIST_SESSIONS)
  },

  clearTokenUsageRecords: () => {
    return ipcRenderer.invoke(TOKEN_USAGE_IPC_CHANNELS.CLEAR)
  },

  getCostMiniLedger: (query?: import('@gravitas/shared').TokenUsageQuery) => {
    return ipcRenderer.invoke(TOKEN_USAGE_IPC_CHANNELS.COST_MINI_LEDGER, query)
  },

  // ===== Goal 状态层（P0） =====

  applyWorkCommand: (command) => ipcRenderer.invoke(GOAL_IPC_CHANNELS.WORK, command),
  createGoal: (input: import('@gravitas/shared').GoalCreateInput) => {
    return ipcRenderer.invoke(GOAL_IPC_CHANNELS.CREATE, input)
  },

  getGoal: (id: string) => {
    return ipcRenderer.invoke(GOAL_IPC_CHANNELS.GET, id)
  },

  listGoals: (query?: import('@gravitas/shared').GoalQuery) => {
    return ipcRenderer.invoke(GOAL_IPC_CHANNELS.LIST, query)
  },

  updateGoal: (id: string, input: import('@gravitas/shared').GoalUpdateInput) => {
    return ipcRenderer.invoke(GOAL_IPC_CHANNELS.UPDATE, id, input)
  },

  deleteGoal: (id: string) => {
    return ipcRenderer.invoke(GOAL_IPC_CHANNELS.DELETE, id)
  },

  upsertGoalTodo: (goalId: string, input: import('@gravitas/shared').UpsertTodoInput) => {
    return ipcRenderer.invoke(GOAL_IPC_CHANNELS.UPSERT_TODO, goalId, input)
  },

  updateGoalTodoStatus: (goalId: string, todoId: string, status: import('@gravitas/shared').GoalTodo['status']) => {
    return ipcRenderer.invoke(GOAL_IPC_CHANNELS.UPDATE_TODO_STATUS, goalId, todoId, status)
  },

  addGoalGate: (goalId: string, question: string) => {
    return ipcRenderer.invoke(GOAL_IPC_CHANNELS.ADD_GATE, goalId, question)
  },

  resolveGoalGate: (goalId: string, gateId: string, resolution: string) => {
    return ipcRenderer.invoke(GOAL_IPC_CHANNELS.RESOLVE_GATE, goalId, gateId, resolution)
  },

  appendGoalEvidence: (goalId: string, evidence: string) => {
    return ipcRenderer.invoke(GOAL_IPC_CHANNELS.APPEND_EVIDENCE, goalId, evidence)
  },

  goalShouldRun: (goalId: string) => {
    return ipcRenderer.invoke(GOAL_IPC_CHANNELS.SHOULD_RUN, goalId)
  },

  goalCanSpend: (goalId: string, usd: number) => {
    return ipcRenderer.invoke(GOAL_IPC_CHANNELS.CAN_SPEND, goalId, usd)
  },

  goalSpendBudget: (goalId: string, usd: number) => {
    return ipcRenderer.invoke(GOAL_IPC_CHANNELS.SPEND_BUDGET, goalId, usd)
  },

  goalBindSession: (sessionId: string, goalId: string) => {
    return ipcRenderer.invoke(GOAL_IPC_CHANNELS.BIND_SESSION, sessionId, goalId)
  },

  goalUnbindSession: (sessionId: string) => {
    return ipcRenderer.invoke(GOAL_IPC_CHANNELS.UNBIND_SESSION, sessionId)
  },

  goalGetSessionGoal: (sessionId: string) => {
    return ipcRenderer.invoke(GOAL_IPC_CHANNELS.GET_SESSION_GOAL, sessionId)
  },

  goalListSessions: (goalId: string) => {
    return ipcRenderer.invoke(GOAL_IPC_CHANNELS.LIST_SESSIONS, goalId)
  },

  setDynamicIslandEnabled: (enabled: boolean) => {
    return ipcRenderer.invoke(DYNAMIC_ISLAND_IPC_CHANNELS.SET_ENABLED, enabled)
  },

  dismissDynamicIsland: (id: string) => {
    return ipcRenderer.invoke(DYNAMIC_ISLAND_IPC_CHANNELS.DISMISS, id)
  },

  testDynamicIsland: () => {
    return ipcRenderer.invoke(DYNAMIC_ISLAND_IPC_CHANNELS.TEST)
  },

  notifyDynamicIsland: (input: import('@gravitas/shared').DynamicIslandNotifyInput) => {
    return ipcRenderer.invoke(DYNAMIC_ISLAND_IPC_CHANNELS.NOTIFY, input)
  },

  getDynamicIslandProjectMuted: (workspace?: string) => {
    return ipcRenderer.invoke(DYNAMIC_ISLAND_IPC_CHANNELS.GET_PROJECT_MUTED, workspace)
  },

  setDynamicIslandProjectMuted: (workspace: string, muted: boolean) => {
    return ipcRenderer.invoke(DYNAMIC_ISLAND_IPC_CHANNELS.SET_PROJECT_MUTED, workspace, muted)
  },

  // ===== 工作模块（项目管理 / 日程管家 / 日历同步） =====
  paa: {
    // --- 日程管家 ---
    schedule: {
      listEvents: (filter) => ipcRenderer.invoke(SCHEDULE_IPC_CHANNELS.LIST_EVENTS, filter),
      getEvent: (id) => ipcRenderer.invoke(SCHEDULE_IPC_CHANNELS.GET_EVENT, id),
      createEvent: (input) => ipcRenderer.invoke(SCHEDULE_IPC_CHANNELS.CREATE_EVENT, input),
      updateEvent: (id, patch) => ipcRenderer.invoke(SCHEDULE_IPC_CHANNELS.UPDATE_EVENT, id, patch),
      deleteEvent: (id) => ipcRenderer.invoke(SCHEDULE_IPC_CHANNELS.DELETE_EVENT, id),
      bulkCreateEvents: (inputs) => ipcRenderer.invoke(SCHEDULE_IPC_CHANNELS.BULK_CREATE_EVENTS, inputs),
      getUpcomingEvents: (minutesAhead) => ipcRenderer.invoke(SCHEDULE_IPC_CHANNELS.GET_UPCOMING_EVENTS, minutesAhead),
      agentQuery: (query, context) => ipcRenderer.invoke(SCHEDULE_IPC_CHANNELS.AGENT_QUERY, query, context),
      listTasks: (filter) => ipcRenderer.invoke(SCHEDULE_IPC_CHANNELS.LIST_TASKS, filter),
      getTask: (id) => ipcRenderer.invoke(SCHEDULE_IPC_CHANNELS.GET_TASK, id),
      createTask: (input) => ipcRenderer.invoke(SCHEDULE_IPC_CHANNELS.CREATE_TASK, input),
      updateTask: (id, patch) => ipcRenderer.invoke(SCHEDULE_IPC_CHANNELS.UPDATE_TASK, id, patch),
      updateTaskStatus: (id, status) => ipcRenderer.invoke(SCHEDULE_IPC_CHANNELS.UPDATE_TASK_STATUS, id, status),
      deleteTask: (id) => ipcRenderer.invoke(SCHEDULE_IPC_CHANNELS.DELETE_TASK, id),
      detectConflicts: (event, excludeId) => ipcRenderer.invoke(SCHEDULE_IPC_CHANNELS.DETECT_CONFLICTS, event, excludeId),
      listEventsExpanded: (filter, maxInstances) => ipcRenderer.invoke(SCHEDULE_IPC_CHANNELS.LIST_EVENTS_EXPANDED, filter, maxInstances),
      parseNlp: (text) => ipcRenderer.invoke(SCHEDULE_IPC_CHANNELS.PARSE_NLP, text),
      createFromNlp: (text) => ipcRenderer.invoke(SCHEDULE_IPC_CHANNELS.CREATE_FROM_NLP, text),
    },
    // --- 日历同步 ---
    calendarSync: {
      listSources: () => ipcRenderer.invoke(CALENDAR_SYNC_IPC_CHANNELS.LIST_SOURCES),
      getSource: (id) => ipcRenderer.invoke(CALENDAR_SYNC_IPC_CHANNELS.GET_SOURCE, id),
      createSource: (input) => ipcRenderer.invoke(CALENDAR_SYNC_IPC_CHANNELS.CREATE_SOURCE, input),
      updateSource: (id, patch) => ipcRenderer.invoke(CALENDAR_SYNC_IPC_CHANNELS.UPDATE_SOURCE, id, patch),
      deleteSource: (id) => ipcRenderer.invoke(CALENDAR_SYNC_IPC_CHANNELS.DELETE_SOURCE, id),
      syncSource: (sourceId) => ipcRenderer.invoke(CALENDAR_SYNC_IPC_CHANNELS.SYNC_SOURCE, sourceId),
      syncAll: () => ipcRenderer.invoke(CALENDAR_SYNC_IPC_CHANNELS.SYNC_ALL),
      resolveConflict: (eventId, strategy) => ipcRenderer.invoke(CALENDAR_SYNC_IPC_CHANNELS.RESOLVE_CONFLICT, eventId, strategy),
      getLastSync: (sourceId) => ipcRenderer.invoke(CALENDAR_SYNC_IPC_CHANNELS.GET_LAST_SYNC, sourceId),
      checkPermission: () => ipcRenderer.invoke(CALENDAR_SYNC_IPC_CHANNELS.CHECK_PERMISSION),
      requestPermission: () => ipcRenderer.invoke(CALENDAR_SYNC_IPC_CHANNELS.REQUEST_PERMISSION),
      readSystemCalendar: (options) => ipcRenderer.invoke(CALENDAR_SYNC_IPC_CHANNELS.READ_SYSTEM_CALENDAR, options),
      syncFromSystem: (options) => ipcRenderer.invoke(CALENDAR_SYNC_IPC_CHANNELS.SYNC_FROM_SYSTEM, options),
    },
    // --- 项目管理 ---
    project: {
      listProjects: (includeArchived) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.LIST_PROJECTS, includeArchived),
      studioSource: request => ipcRenderer.invoke(PROJECT_CHAIN_IPC.STUDIO_SOURCE, request),
      studioMaterials: request => ipcRenderer.invoke(PROJECT_CHAIN_IPC.STUDIO_MATERIALS, request),
      studioHistoryWork: request => ipcRenderer.invoke(PROJECT_CHAIN_IPC.STUDIO_HISTORY_WORK, request),
      studioOwnerWatch: request => ipcRenderer.invoke(PROJECT_CHAIN_IPC.STUDIO_OWNER_WORK_WATCH, request),
      studioLibrary: request => ipcRenderer.invoke(PROJECT_CHAIN_IPC.STUDIO_LIBRARY, request),
      studioAgenda: projectId => ipcRenderer.invoke(PROJECT_CHAIN_IPC.STUDIO_AGENDA, projectId),
      studioApps: request => ipcRenderer.invoke(PROJECT_CHAIN_IPC.STUDIO_APPS, request),
      projectInsights: (request) => ipcRenderer.invoke(PROJECT_CHAIN_IPC.INSIGHTS, request),
      getChain: (projectId) => ipcRenderer.invoke(PROJECT_CHAIN_IPC.GET, projectId),
      updateChain: (projectId, revision, command) => ipcRenderer.invoke(PROJECT_CHAIN_IPC.APPLY, projectId, revision, command),
      decideOwnerChainDelivery: (request) => ipcRenderer.invoke(PROJECT_CHAIN_IPC.OWNER_DECIDE, request),
      getProject: (id) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.GET_PROJECT, id),
      getOwnerTaskMaterialization: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.GET_OWNER_TASK_MATERIALIZATION, request),
      listOwnerTaskMaterializationHistory: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.LIST_OWNER_TASK_MATERIALIZATION_HISTORY, request),
      previewOwnerTaskMaterialization: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.PREVIEW_OWNER_TASK_MATERIALIZATION, request),
      materializeOwnerTasks: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.MATERIALIZE_OWNER_TASKS, request),
      launchOwnerPreparedExecution: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.LAUNCH_OWNER_PREPARED_EXECUTION, request),
      saveOwnerExecutionStartIntent: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.SAVE_OWNER_EXECUTION_START_INTENT, request),
      resumeOwnerExecutionStartIntent: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.RESUME_OWNER_EXECUTION_START_INTENT, request),
      refreshOwnerDeliveryBrowser: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.REFRESH_OWNER_DELIVERY_BROWSER, request),
      retryOwnerQualityDecision: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.RETRY_OWNER_QUALITY_DECISION, request),
      retryOwnerMarkdownReview: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.RETRY_OWNER_MARKDOWN_REVIEW, request),
      supplementOwnerCounterReview: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.SUPPLEMENT_OWNER_COUNTER_REVIEW, request),
      recheckOwnerDevelopmentWorkspace: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.RECHECK_OWNER_DEVELOPMENT_WORKSPACE, request),
      getOwnerExecutionPreparation: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.GET_OWNER_EXECUTION_PREPARATION, request),
      listOwnerExecutionPreparationHistory: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.LIST_OWNER_EXECUTION_PREPARATION_HISTORY, request),
      previewOwnerExecutionPreparation: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.PREVIEW_OWNER_EXECUTION_PREPARATION, request),
      saveOwnerExecutionPreparation: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.SAVE_OWNER_EXECUTION_PREPARATION, request),
      prepareOwnerExecutionAssignment: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.PREPARE_OWNER_EXECUTION_ASSIGNMENT, request),
      listOwnerExecutionAssignmentRuns: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.LIST_OWNER_EXECUTION_ASSIGNMENT_RUNS, request),
      getOwnerAutonomousScheduleStatus: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.GET_OWNER_AUTONOMOUS_SCHEDULE_STATUS, request),
      approveOwnerEndpointCheck: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.APPROVE_OWNER_ENDPOINT_CHECK, request),
      getOwnerDispatchControl: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.GET_OWNER_DISPATCH_CONTROL, request),
      setOwnerDispatchControl: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.SET_OWNER_DISPATCH_CONTROL, request),
      listOwnerDispatchControlEvents: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.LIST_OWNER_DISPATCH_CONTROL_EVENTS, request),
      previewOwnerExecutionCommandAck: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.PREVIEW_OWNER_EXECUTION_COMMAND_ACK, request),
      queueOwnerExecutionCommand: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.QUEUE_OWNER_EXECUTION_COMMAND, request),
      listOwnerExecutionCommands: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.LIST_OWNER_EXECUTION_COMMANDS, request),
      dispatchOwnerExecutionCommand: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.DISPATCH_OWNER_EXECUTION_COMMAND, request),
      cancelQueuedOwnerExecutionCommand: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.CANCEL_QUEUED_OWNER_EXECUTION_COMMAND, request),
      previewOwnerPreflightReconciliation: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.PREVIEW_OWNER_PREFLIGHT_RECONCILIATION, request),
      confirmOwnerPreflightReconciliation: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.CONFIRM_OWNER_PREFLIGHT_RECONCILIATION, request),
      getOwnerExecutionRevalidation: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.GET_OWNER_EXECUTION_REVALIDATION, request),
      listOwnerExecutionRevalidationHistory: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.LIST_OWNER_EXECUTION_REVALIDATION_HISTORY, request),
      previewOwnerExecutionRevalidation: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.PREVIEW_OWNER_EXECUTION_REVALIDATION, request),
      saveOwnerExecutionRevalidation: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.SAVE_OWNER_EXECUTION_REVALIDATION, request),
      getOwnerExecutionGrant: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.GET_OWNER_EXECUTION_GRANT, request),
      listOwnerExecutionGrantHistory: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.LIST_OWNER_EXECUTION_GRANT_HISTORY, request),
      previewOwnerExecutionGrantIssue: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.PREVIEW_OWNER_EXECUTION_GRANT_ISSUE, request),
      confirmOwnerExecutionGrantIssue: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.CONFIRM_OWNER_EXECUTION_GRANT_ISSUE, request),
      previewOwnerExecutionGrantRevoke: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.PREVIEW_OWNER_EXECUTION_GRANT_REVOKE, request),
      confirmOwnerExecutionGrantRevoke: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.CONFIRM_OWNER_EXECUTION_GRANT_REVOKE, request),
      previewOwnerExecutionGrantRenewal: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.PREVIEW_OWNER_EXECUTION_GRANT_RENEWAL, request),
      confirmOwnerExecutionGrantRenewal: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.CONFIRM_OWNER_EXECUTION_GRANT_RENEWAL, request),
      getOwnerRuntimeBinding: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.GET_OWNER_RUNTIME_BINDING, request),
      ensureOwnerRuntimeBinding: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.ENSURE_OWNER_RUNTIME_BINDING, request),
      createOwnerDedicatedWorkspace: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.CREATE_OWNER_DEDICATED_WORKSPACE, request),
      saveOwnerRuntimeBinding: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.SAVE_OWNER_RUNTIME_BINDING, request),
      prepareOwnerPlanning: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.PREPARE_OWNER_PLANNING, request),
      listOwnerPlanningRuns: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.LIST_OWNER_PLANNING_RUNS, request),
      getOwnerPlanningContext: (subject) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.GET_OWNER_PLANNING_CONTEXT, subject),
      getOwnerPlanDraft: (subject) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.GET_OWNER_PLAN_DRAFT, subject),
      listOwnerPlanHistory: (subject) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.LIST_OWNER_PLAN_HISTORY, subject),
      saveOwnerPlanDraft: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.SAVE_OWNER_PLAN_DRAFT, request),
      confirmOwnerPlanDraft: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.CONFIRM_OWNER_PLAN_DRAFT, request),
      onOwnerManagementChanged: (callback) => {
        const listener = (_event: unknown, change: Parameters<typeof callback>[0]) => callback(change)
        ipcRenderer.on(PROJECT_IPC_CHANNELS.OWNER_MANAGEMENT_CHANGED, listener)
        return () => ipcRenderer.removeListener(PROJECT_IPC_CHANNELS.OWNER_MANAGEMENT_CHANGED, listener)
      },
      decideOwnerConversationChange: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.DECIDE_OWNER_CONVERSATION_CHANGE, request),
      sendOwnerManagementMessage: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.SEND_OWNER_MANAGEMENT_MESSAGE, request),
      retakeOwnerAssignment: (request: { projectId: string; taskId?: string; requestId: string }) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.RETAKE_OWNER_ASSIGNMENT, request),
      answerOwnerManagementQuestion: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.ANSWER_OWNER_MANAGEMENT_QUESTION, request),
      previewOwnerManagementDelegation: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.PREVIEW_OWNER_MANAGEMENT_DELEGATION, request),
      confirmOwnerManagementDelegation: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.CONFIRM_OWNER_MANAGEMENT_DELEGATION, request),
      getOwnerManagementDelegation: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.GET_OWNER_MANAGEMENT_DELEGATION, request),
      revokeOwnerManagementDelegation: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.REVOKE_OWNER_MANAGEMENT_DELEGATION, request),
      getOwnerManagerProfile: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.GET_OWNER_MANAGER_PROFILE, request),
      saveOwnerManagerProfile: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.SAVE_OWNER_MANAGER_PROFILE, request),
      deleteOwnerManagerProfile: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.DELETE_OWNER_MANAGER_PROFILE, request),
      getOwnerWorkbench: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.GET_OWNER_WORKBENCH, request),
      getOwnerAudit: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.GET_OWNER_AUDIT, request),
      saveOwnerAudit: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.SAVE_OWNER_AUDIT, request),
      getOwnerManagement: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.GET_OWNER_MANAGEMENT, request),
      listOwnerReworkReplays: request => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.LIST_OWNER_REWORK_REPLAYS, request),
      runOwnerReworkReplay: request => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.RUN_OWNER_REWORK_REPLAY, request),
      decideOwnerReworkReplay: request => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.DECIDE_OWNER_REWORK_REPLAY, request),
      listOwnerPublications: request => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.LIST_OWNER_PUBLICATIONS, request),
      prepareOwnerPublication: request => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.PREPARE_OWNER_PUBLICATION, request),
      approveOwnerPublication: request => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.APPROVE_OWNER_PUBLICATION, request),
      previewOwnerDesignSystemInstall: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.PREVIEW_OWNER_DESIGN_SYSTEM_INSTALL, request),
      installOwnerDesignSystem: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.INSTALL_OWNER_DESIGN_SYSTEM, request),
      confirmOwnerTeamWorkspaceAccess: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.CONFIRM_OWNER_TEAM_WORKSPACE_ACCESS, request),
      cancelOwnerScheduledFollowUp: request => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.CANCEL_OWNER_SCHEDULED_FOLLOW_UP, request),
      saveOwnerFollowUp: request => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.SAVE_OWNER_FOLLOW_UP, request),
      openOwnerAgentHandoff: request => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.OPEN_OWNER_AGENT_HANDOFF, request),
      getOwnerAgentHandoff: request => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.GET_OWNER_AGENT_HANDOFF, request),
      returnOwnerAgentHandoff: request => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.RETURN_OWNER_AGENT_HANDOFF, request),
      setOwnerManagementStatus: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.SET_OWNER_MANAGEMENT_STATUS, request),
      getOwnerExternalSources: (projectId) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.GET_OWNER_EXTERNAL_SOURCES, projectId),
      getOwnerExternalObservation: (projectId, id) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.GET_OWNER_EXTERNAL_OBSERVATION, projectId, id),
      addOwnerExternalSource: (projectId, input) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.ADD_OWNER_EXTERNAL_SOURCE, projectId, input),
      removeOwnerExternalSource: (projectId, id) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.REMOVE_OWNER_EXTERNAL_SOURCE, projectId, id),
      checkOwnerExternalDocument: (projectId, id) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.CHECK_OWNER_EXTERNAL_DOCUMENT, projectId, id),
      setOwnerDocumentWebhook: (projectId, id, enabled) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.SET_OWNER_DOCUMENT_WEBHOOK, projectId, id, enabled),
      getWebWatch: (projectId) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.GET_WEB_WATCH, projectId),
      saveWebWatch: (input) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.SAVE_WEB_WATCH, input),
      runWebWatch: (projectId) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.RUN_WEB_WATCH, projectId),
      listWebWatchRuns: (projectId) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.LIST_WEB_WATCH_RUNS, projectId),
      getWebChangeObservation: (projectId, id) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.GET_WEB_CHANGE_OBSERVATION, projectId, id),
      recordWebObservationFeedback: (input) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.RECORD_WEB_OBSERVATION_FEEDBACK, input),
      getWebObservationQuality: (projectId, since) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.GET_WEB_OBSERVATION_QUALITY, projectId, since),
      getOwnerGoalDraft: (subject) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.GET_OWNER_GOAL_DRAFT, subject),
      saveOwnerGoalDraft: (request) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.SAVE_OWNER_GOAL_DRAFT, request),
      observePilot: (projectId) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.OBSERVE_PILOT, projectId),
      getPilotOverview: (projectId) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.GET_PILOT_OVERVIEW, projectId),
      listPilotInbox: (projectId) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.LIST_PILOT_INBOX, projectId),
      resolvePilotApproval: (projectId, taskId, decision, sourceVersion, note) =>
        ipcRenderer.invoke(PROJECT_IPC_CHANNELS.RESOLVE_PILOT_APPROVAL, projectId, taskId, decision, sourceVersion, note),
      getPilotControl: (projectId) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.GET_PILOT_CONTROL, projectId),
      savePilotPolicyDraft: (projectId, input, expectedRevision) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.SAVE_PILOT_POLICY_DRAFT, projectId, input, expectedRevision),
      previewPilotGrant: (projectId, policyRevision) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.PREVIEW_PILOT_GRANT, projectId, policyRevision),
      confirmPilotGrant: (preview, confirmedFingerprint) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.CONFIRM_PILOT_GRANT, preview, confirmedFingerprint),
      previewPilotGrantPause: (grantId) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.PREVIEW_PILOT_GRANT_PAUSE, grantId),
      confirmPilotGrantPause: (preview, choices) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.CONFIRM_PILOT_GRANT_PAUSE, preview, choices),
      createProject: (input) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.CREATE_PROJECT, input),
      updateProject: (id, patch) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.UPDATE_PROJECT, id, patch),
      archiveProject: (id) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.ARCHIVE_PROJECT, id),
      restoreProject: (id) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.RESTORE_PROJECT, id),
      listTaskArrangementSuggestions: () => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.LIST_TASK_ARRANGEMENT_SUGGESTIONS),
      applyTaskArrangementSuggestion: (input) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.APPLY_TASK_ARRANGEMENT_SUGGESTION, input),
      deleteProject: (id) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.DELETE_PROJECT, id),
      reorderProjects: (orderedIds) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.REORDER_PROJECTS, orderedIds),
      listTasks: (projectId, filter) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.LIST_TASKS, projectId, filter),
      getTask: (id) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.GET_TASK, id),
      createTask: (projectId, input) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.CREATE_TASK, projectId, input),
      createSubTask: (parentId, input) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.CREATE_SUB_TASK, parentId, input),
      listSubTasks: (parentId) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.LIST_SUB_TASKS, parentId),
      createExecutionSubTask: (taskId, input) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.CREATE_EXECUTION_SUB_TASK, taskId, input),
      listExecutionSubTasks: (taskId) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.LIST_EXECUTION_SUB_TASKS, taskId),
      updateExecutionSubTask: (id, patch) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.UPDATE_EXECUTION_SUB_TASK, id, patch),
      deleteExecutionSubTask: (id) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.DELETE_EXECUTION_SUB_TASK, id),
      listDingTalkTodoRetries: (projectId) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.LIST_DINGTALK_TODO_RETRIES, projectId),
      retryDingTalkTodo: (eventId) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.RETRY_DINGTALK_TODO, eventId),
      dismissRetryTodo: (eventId) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.DISMISS_OUTBOX_EVENT, eventId),
      listTaskDependencies: (projectId) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.LIST_TASK_DEPENDENCIES, projectId),
      createTaskDependency: (taskId, dependsOnTaskId, type) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.CREATE_TASK_DEPENDENCY, taskId, dependsOnTaskId, type),
      deleteTaskDependency: (id) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.DELETE_TASK_DEPENDENCY, id),
      listTaskBlockers: (projectId) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.LIST_TASK_BLOCKERS, projectId),
      listProjectWorkItems: (projectId) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.LIST_PROJECT_WORK_ITEMS, projectId),
      listMyWork: (assigneeUserId) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.LIST_MY_WORK, assigneeUserId),
      listTasksCreatedBy: (creatorUserId) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.LIST_TASKS_CREATED_BY, creatorUserId),
      listAllProjectTasksLite: () => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.LIST_ALL_PROJECT_TASKS_LITE),
      onProjectActivityChanged: (callback) => {
        const listener = (_event: unknown, payload: { projectId?: string; action?: string; summary?: string }) => callback(payload)
        ipcRenderer.on(PROJECT_IPC_CHANNELS.TASK_ACTIVITY_CHANGED, listener)
        return () => ipcRenderer.removeListener(PROJECT_IPC_CHANNELS.TASK_ACTIVITY_CHANGED, listener)
      },
      onPollStatusChanged: (callback) => {
        const listener = (_event: unknown, payload: { projectId?: string; platform?: string; taskId?: string; newStatus?: string | null }) => callback(payload)
        ipcRenderer.on(PROJECT_IPC_CHANNELS.POLL_STATUS_CHANGED, listener)
        return () => ipcRenderer.removeListener(PROJECT_IPC_CHANNELS.POLL_STATUS_CHANGED, listener)
      },
      listProjectAlerts: (projectId) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.LIST_PROJECT_ALERTS, projectId),
      listProjectActivities: (projectId) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.LIST_PROJECT_ACTIVITIES, projectId),
      generateProjectSummary: (projectId) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.GENERATE_PROJECT_SUMMARY, projectId),
      listProjectTemplates: () => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.LIST_PROJECT_TEMPLATES),
      createProjectTemplate: (projectId, name, description) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.CREATE_PROJECT_TEMPLATE, projectId, name, description),
      applyProjectTemplate: (templateId, projectName) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.APPLY_PROJECT_TEMPLATE, templateId, projectName),
      sendProjectSummaryToDingTalk: (projectId) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.SEND_PROJECT_SUMMARY_DINGTALK, projectId),
      sendProjectSummaryToFeishu: (projectId, chatId) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.SEND_PROJECT_SUMMARY_FEISHU, projectId, chatId),
      updateTask: (id, patch) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.UPDATE_TASK, id, patch),
      deleteTask: (id) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.DELETE_TASK, id),
      createTaskDraft: (projectId, input) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.CREATE_TASK_DRAFT, projectId, input),
      confirmTaskDraft: (id) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.CONFIRM_TASK_DRAFT, id),
      rejectTaskDraft: (id) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.REJECT_TASK_DRAFT, id),
      importMeetingNote: (projectId, input) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.IMPORT_MEETING_NOTE, projectId, input),
      listMeetingNotes: (projectId) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.LIST_MEETING_NOTES, projectId),
      getMeetingNote: (id) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.GET_MEETING_NOTE, id),
      importAndExtract: (projectId, title, content) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.IMPORT_AND_EXTRACT, projectId, title, content),
      fetchDingTalkDoc: (projectId, docUrl) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.FETCH_DINGTALK_DOC, projectId, docUrl),
      fetchFeishuDoc: (projectId, docUrl) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.FETCH_FEISHU_DOC, projectId, docUrl),
      listBriefReceipts: (projectId) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.LIST_BRIEF_RECEIPTS, projectId),
      listBriefReceiptsByTask: (taskId) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.LIST_BRIEF_RECEIPTS_BY_TASK, taskId),
      sendBrief: (taskId) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.SEND_BRIEF, taskId),
      testDingTalkConnection: (sendTestMessage) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.TEST_DINGTALK_CONNECTION, sendTestMessage),
      testFeishuConnection: () => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.TEST_FEISHU_CONNECTION),
      getKanbanBoard: (projectId) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.GET_KANBAN_BOARD, projectId),
      getProjectProgress: (projectId) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.GET_PROJECT_PROGRESS, projectId),
      listTaskStatuses: (projectId) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.LIST_TASK_STATUSES, projectId),
      createTaskStatus: (projectId, input) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.CREATE_TASK_STATUS, projectId, input),
      updateTaskStatusDef: (projectId, statusId, patch) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.UPDATE_TASK_STATUS, projectId, statusId, patch),
      deleteTaskStatus: (projectId, statusId, migrateToStatusId) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.DELETE_TASK_STATUS, projectId, statusId, migrateToStatusId),
      reorderTaskStatuses: (projectId, orderedIds) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.REORDER_TASK_STATUSES, projectId, orderedIds),
      reorderTask: (id, input) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.REORDER_TASK, id, input),
      getTaskTokenUsage: (taskId) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.GET_TASK_TOKEN_USAGE, taskId),
      getProjectAiCost: (projectId) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.GET_PROJECT_AI_COST, projectId),
      saveUserMapping: (input) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.SAVE_USER_MAPPING, input),
      getUserMapping: (paaUserId) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.GET_USER_MAPPING, paaUserId),
      listUserMappings: () => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.LIST_USER_MAPPINGS),
      deleteUserMapping: (paaUserId) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.DELETE_USER_MAPPING, paaUserId),
      syncTask: (taskId, platform) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.SYNC_TASK, taskId, platform),
      getSyncStatus: (taskId, platform) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.GET_SYNC_STATUS, taskId, platform),
      assessTaskRisk: (taskId) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.ASSESS_TASK_RISK, taskId),
      saveCompletionNotes: (taskId, notes) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.SAVE_COMPLETION_NOTES, taskId, notes),
      startPolling: (projectId, platform, intervalMs) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.POLL_START, projectId, platform, intervalMs),
      stopPolling: (projectId, platform) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.POLL_STOP, projectId, platform),
      generateRiskReport: (projectId) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.GENERATE_RISK_REPORT, projectId),
      searchContactsAll: (keyword) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.SEARCH_CONTACTS_ALL, keyword),
      // 成员同步（PH1-A）
      syncMembersAll: () => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.SYNC_MEMBERS_ALL),
      syncMembersFeishu: () => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.SYNC_MEMBERS_FEISHU),
      syncMembersDingtalk: () => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.SYNC_MEMBERS_DINGTALK),
      listMembers: (filter) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.LIST_MEMBERS, filter),
      ensureMemberByName: (displayName) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.ENSURE_MEMBER_BY_NAME, displayName),
      getMember: (memberId) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.GET_MEMBER, memberId),
      listMemberDirectory: (filter) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.LIST_MEMBER_DIRECTORY, filter),
      countMemberDirectory: () => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.COUNT_MEMBER_DIRECTORY),
    },
    // --- Project ↔ AgentWorkspace 绑定 ---
    projectWorkspace: {
      bind: (projectId, workspaceId) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.BIND_WORKSPACE, projectId, workspaceId),
      unbind: (projectId, workspaceId) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.UNBIND_WORKSPACE, projectId, workspaceId),
      listByProject: (projectId) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.LIST_PROJECT_WORKSPACES, projectId),
      listByWorkspace: (workspaceId) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.LIST_WORKSPACE_PROJECTS, workspaceId),
      listFileChanges: (projectId, workspaceId) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.LIST_WORKSPACE_FILE_CHANGES, projectId, workspaceId),
      openFilePreview: (projectId, workspaceId, path) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.OPEN_WORKSPACE_FILE_PREVIEW, projectId, workspaceId, path),
      listCollaborationRuns: (projectId, workspaceId, runId) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.LIST_WORKSPACE_COLLABORATION_RUNS, projectId, workspaceId, runId),
      getGitDiff: (projectId, workspaceId, path) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.GET_WORKSPACE_GIT_DIFF, projectId, workspaceId, path),
      getFileChangePolicy: (projectId, workspaceId) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.GET_FILE_CHANGE_POLICY, projectId, workspaceId),
      setFileChangePolicy: (projectId, workspaceId, enabled) => ipcRenderer.invoke(PROJECT_IPC_CHANNELS.SET_FILE_CHANGE_POLICY, projectId, workspaceId, enabled),
    },
    // --- AI 员工（Agent Employee） ---
    agentEmployees: {
      list: () => ipcRenderer.invoke(AGENT_EMPLOYEE_IPC_CHANNELS.LIST_EMPLOYEES),
      get: (id) => ipcRenderer.invoke(AGENT_EMPLOYEE_IPC_CHANNELS.GET_EMPLOYEE, id),
      create: (input) => ipcRenderer.invoke(AGENT_EMPLOYEE_IPC_CHANNELS.CREATE_EMPLOYEE, input),
      update: (id, patch) => ipcRenderer.invoke(AGENT_EMPLOYEE_IPC_CHANNELS.UPDATE_EMPLOYEE, id, patch),
      delete: (id) => ipcRenderer.invoke(AGENT_EMPLOYEE_IPC_CHANNELS.DELETE_EMPLOYEE, id),
      listExecutionsByEntity: (entityType, entityId) => ipcRenderer.invoke(AGENT_EMPLOYEE_IPC_CHANNELS.LIST_EXECUTIONS_BY_ENTITY, entityType, entityId),
      listExecutionsByAgent: (agentId, limit) => ipcRenderer.invoke(AGENT_EMPLOYEE_IPC_CHANNELS.LIST_EXECUTIONS_BY_AGENT, agentId, limit),
      cancelExecution: (executionId) => ipcRenderer.invoke(AGENT_EMPLOYEE_IPC_CHANNELS.CANCEL_EXECUTION, executionId),
      getTaskReview: (taskId) => ipcRenderer.invoke(AGENT_EMPLOYEE_IPC_CHANNELS.GET_TASK_REVIEW, taskId),
      getTaskReadiness: (taskId) => ipcRenderer.invoke(AGENT_EMPLOYEE_IPC_CHANNELS.GET_TASK_READINESS, taskId),
      getSnapshotDiff: (executionId, filePath) => ipcRenderer.invoke(AGENT_EMPLOYEE_IPC_CHANNELS.GET_SNAPSHOT_DIFF, executionId, filePath),
      prepareControlledTask: (input) => ipcRenderer.invoke(AGENT_EMPLOYEE_IPC_CHANNELS.PREPARE_CONTROLLED_TASK, input),
      getControlledTaskStartPreview: (taskId) => ipcRenderer.invoke(AGENT_EMPLOYEE_IPC_CHANNELS.PREVIEW_CONTROLLED_TASK_START, taskId),
      startControlledTask: (input) => ipcRenderer.invoke(AGENT_EMPLOYEE_IPC_CHANNELS.START_CONTROLLED_TASK, input),
      prepareFileDelegation: (input) => ipcRenderer.invoke(AGENT_EMPLOYEE_IPC_CHANNELS.PREPARE_FILE_DELEGATION, input),
      requestChanges: (taskId, comment) => ipcRenderer.invoke(AGENT_EMPLOYEE_IPC_CHANNELS.REQUEST_CHANGES, taskId, comment),
      acceptDelivery: (taskId, deliveryId, input) => ipcRenderer.invoke(AGENT_EMPLOYEE_IPC_CHANNELS.ACCEPT_DELIVERY, taskId, deliveryId, input),
      rejectDelivery: (taskId, deliveryId, comment, reasonCode, expectedVersion) => ipcRenderer.invoke(AGENT_EMPLOYEE_IPC_CHANNELS.REJECT_DELIVERY, taskId, deliveryId, comment, reasonCode, expectedVersion),
      runValidation: (taskId, command) => ipcRenderer.invoke(AGENT_EMPLOYEE_IPC_CHANNELS.RUN_VALIDATION, taskId, command),
      listValidations: (taskId) => ipcRenderer.invoke(AGENT_EMPLOYEE_IPC_CHANNELS.LIST_VALIDATIONS, taskId),
      prepareApply: (taskId) => ipcRenderer.invoke(AGENT_EMPLOYEE_IPC_CHANNELS.PREPARE_APPLY, taskId),
      confirmApply: (operationId) => ipcRenderer.invoke(AGENT_EMPLOYEE_IPC_CHANNELS.CONFIRM_APPLY, operationId),
      rejectApply: (operationId) => ipcRenderer.invoke(AGENT_EMPLOYEE_IPC_CHANNELS.REJECT_APPLY, operationId),
      getApplyStatus: (taskId) => ipcRenderer.invoke(AGENT_EMPLOYEE_IPC_CHANNELS.GET_APPLY_STATUS, taskId),
      listCapabilityVersions: (agentId) => ipcRenderer.invoke(AGENT_EMPLOYEE_IPC_CHANNELS.LIST_CAPABILITY_VERSIONS, agentId),
      listLearningSamples: (agentId) => ipcRenderer.invoke(AGENT_EMPLOYEE_IPC_CHANNELS.LIST_LEARNING_SAMPLES, agentId),
      excludeLearningSample: (sampleId) => ipcRenderer.invoke(AGENT_EMPLOYEE_IPC_CHANNELS.EXCLUDE_LEARNING_SAMPLE, sampleId),
      reviewLearningSample: (sampleId, evidenceSummary) => ipcRenderer.invoke(AGENT_EMPLOYEE_IPC_CHANNELS.REVIEW_LEARNING_SAMPLE, sampleId, evidenceSummary),
      getCapabilityObservations: (agentId) => ipcRenderer.invoke(AGENT_EMPLOYEE_IPC_CHANNELS.GET_CAPABILITY_OBSERVATIONS, agentId),
      rollbackCapabilityVersion: (agentId, versionId, reason) => ipcRenderer.invoke(AGENT_EMPLOYEE_IPC_CHANNELS.ROLLBACK_CAPABILITY_VERSION, agentId, versionId, reason),
      listCapabilityRollbackAudits: (agentId) => ipcRenderer.invoke(AGENT_EMPLOYEE_IPC_CHANNELS.LIST_CAPABILITY_ROLLBACK_AUDITS, agentId),
      listCapabilityApprovals: () => ipcRenderer.invoke(AGENT_EMPLOYEE_IPC_CHANNELS.LIST_CAPABILITY_APPROVALS),
      resolveCapabilityApproval: (id, decision, reason) => ipcRenderer.invoke(AGENT_EMPLOYEE_IPC_CHANNELS.RESOLVE_CAPABILITY_APPROVAL, id, decision, reason),
      runCapabilityEvaluation: (input) => ipcRenderer.invoke(AGENT_EMPLOYEE_IPC_CHANNELS.RUN_CAPABILITY_EVALUATION, input),
      getCapabilityHealth: (agentId, windowDays) => ipcRenderer.invoke(AGENT_EMPLOYEE_IPC_CHANNELS.GET_CAPABILITY_HEALTH, agentId, windowDays),
      listCapabilityCanary: (agentId) => ipcRenderer.invoke(AGENT_EMPLOYEE_IPC_CHANNELS.LIST_CAPABILITY_CANARY, agentId),
      enableCapabilityCanary: (input) => ipcRenderer.invoke(AGENT_EMPLOYEE_IPC_CHANNELS.ENABLE_CAPABILITY_CANARY, input),
      disableCapabilityCanary: (agentId, scope, reason) => ipcRenderer.invoke(AGENT_EMPLOYEE_IPC_CHANNELS.DISABLE_CAPABILITY_CANARY, agentId, scope, reason),
      getCapabilityDependencyGraph: (agentId) => ipcRenderer.invoke(AGENT_EMPLOYEE_IPC_CHANNELS.GET_CAPABILITY_DEPENDENCY_GRAPH, agentId),
      previewCapabilityConflicts: (input) => ipcRenderer.invoke(AGENT_EMPLOYEE_IPC_CHANNELS.PREVIEW_CAPABILITY_CONFLICTS, input),
      getGovernancePolicy: () => ipcRenderer.invoke(AGENT_EMPLOYEE_IPC_CHANNELS.GET_GOVERNANCE_POLICY),
      updateGovernancePolicy: (patch) => ipcRenderer.invoke(AGENT_EMPLOYEE_IPC_CHANNELS.UPDATE_GOVERNANCE_POLICY, patch),
      listGovernanceAudits: () => ipcRenderer.invoke(AGENT_EMPLOYEE_IPC_CHANNELS.LIST_GOVERNANCE_AUDITS),
      previewSampleRetention: (agentId, retentionDays) => ipcRenderer.invoke(AGENT_EMPLOYEE_IPC_CHANNELS.PREVIEW_SAMPLE_RETENTION, agentId, retentionDays),
      deleteLearningSamples: (ids) => ipcRenderer.invoke(AGENT_EMPLOYEE_IPC_CHANNELS.DELETE_LEARNING_SAMPLES, ids),
      getEvolutionLedger: (agentIds, windowDays) => ipcRenderer.invoke(AGENT_EMPLOYEE_IPC_CHANNELS.GET_EVOLUTION_LEDGER, agentIds, windowDays),
      exportEvolutionPackage: (agentIds) => ipcRenderer.invoke(AGENT_EMPLOYEE_IPC_CHANNELS.EXPORT_EVOLUTION_PACKAGE, agentIds),
      validateEvolutionPackage: (input) => ipcRenderer.invoke(AGENT_EMPLOYEE_IPC_CHANNELS.VALIDATE_EVOLUTION_PACKAGE, input),
      previewCapabilityRollback: (agentId, versionId) => ipcRenderer.invoke(AGENT_EMPLOYEE_IPC_CHANNELS.PREVIEW_CAPABILITY_ROLLBACK, agentId, versionId),
      getCapabilityAlerts: (agentId, windowDays) => ipcRenderer.invoke(AGENT_EMPLOYEE_IPC_CHANNELS.GET_CAPABILITY_ALERTS, agentId, windowDays),
      scanSampleContent: (text) => ipcRenderer.invoke(AGENT_EMPLOYEE_IPC_CHANNELS.SCAN_SAMPLE_CONTENT, text),
      listBenchmarkVersionHistory: (benchmarkId) => ipcRenderer.invoke(AGENT_EMPLOYEE_IPC_CHANNELS.LIST_BENCHMARK_VERSION_HISTORY, benchmarkId),
      getScanSchedule: () => ipcRenderer.invoke(AGENT_EMPLOYEE_IPC_CHANNELS.GET_SCAN_SCHEDULE),
      updateScanSchedule: (input) => ipcRenderer.invoke(AGENT_EMPLOYEE_IPC_CHANNELS.UPDATE_SCAN_SCHEDULE, input),
      runScanIfDue: () => ipcRenderer.invoke(AGENT_EMPLOYEE_IPC_CHANNELS.RUN_SCAN_IF_DUE),
    },
    // --- 新媒体运营本地工作台 ---
    newMedia: {
      content: {
        listDrafts: () => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.LIST_DRAFTS),
        createDraft: (sourceText, platforms) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.CREATE_DRAFT, sourceText, platforms),
        getDirectorDesignPreview: (draftId) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.GET_DIRECTOR_DESIGN_PREVIEW, draftId),
        syncWechatDraft: (input) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.SYNC_DIRECTOR_WECHAT_DRAFT, input),
        getWechatSyncStatus: (input) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.GET_DIRECTOR_WECHAT_SYNC_STATUS, input),
        getWechatSyncDetail: (input) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.GET_DIRECTOR_WECHAT_SYNC_DETAIL, input),
        confirmWechatNotCreated: (input) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.CONFIRM_DIRECTOR_WECHAT_NOT_CREATED, input),
        listPublicationJobs: () => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.LIST_PUBLICATION_JOBS),
        schedulePublication: (input) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.SCHEDULE_PUBLICATION, input),
      },
      editorial: {
        createVideoSample: () => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.CREATE_EDITORIAL_VIDEO_SAMPLE),
        createTopic: (input) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.CREATE_EDITORIAL_TOPIC, input),
        listTopics: () => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.LIST_EDITORIAL_TOPICS),
        startProduction: (topicId) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.START_EDITORIAL_PRODUCTION, topicId),
        getTopic: (topicId) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.GET_EDITORIAL_TOPIC, topicId),
        review: (input) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.REVIEW_EDITORIAL_COPY, input),
        generateImage: (input) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.GENERATE_EDITORIAL_IMAGE, input),
        getSeedanceBudget: (selection, mode) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.GET_EDITORIAL_SEEDANCE_BUDGET, selection, mode),
        saveSeedanceBudget: (selection, input, mode) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.SAVE_EDITORIAL_SEEDANCE_BUDGET, selection, input, mode),
        listVideoTasks: (topicId) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.LIST_EDITORIAL_VIDEO_TASKS, topicId),
        queryVideoTask: (topicId, receiptId) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.QUERY_EDITORIAL_VIDEO_TASK, topicId, receiptId),
        listVideoOptions: () => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.LIST_EDITORIAL_VIDEO_OPTIONS),
        generateVideo: (input, engine, shot, withFirstFrame) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.GENERATE_EDITORIAL_VIDEO, input, engine, shot, withFirstFrame),
        revokeSeedance: (input) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.REVOKE_EDITORIAL_SEEDANCE, input),
        assetUrl: (input, assetId) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.GET_EDITORIAL_ASSET_URL, input, assetId),
        exportVideo: (input, assetId) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.EXPORT_EDITORIAL_VIDEO, input, assetId),
        prepareVideoOwnerReview: (input, assetId, projectId) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.PREPARE_EDITORIAL_VIDEO_OWNER_REVIEW, input, assetId, projectId),
        getVideoOwnerReviews: (input) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.GET_EDITORIAL_VIDEO_OWNER_REVIEWS, input),
        decideVideoOwnerReview: (input) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.DECIDE_EDITORIAL_VIDEO_OWNER_REVIEW, input),
        replaceVideoNarration: (input) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.REPLACE_EDITORIAL_VIDEO_NARRATION, input),
        publishWechat: (input) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.PUBLISH_EDITORIAL_WECHAT, input),
        refreshWechat: (topicId) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.REFRESH_EDITORIAL_WECHAT, topicId),
        publishDouyin: (input) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.PUBLISH_EDITORIAL_DOUYIN, input),
        reconcileDouyin: (topicId, itemId) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.RECONCILE_EDITORIAL_DOUYIN, topicId, itemId),
        importDouyinAuthorization: (accountId) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.IMPORT_EDITORIAL_DOUYIN_AUTH, accountId),
        refreshFeedback: (topicId) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.REFRESH_EDITORIAL_FEEDBACK, topicId),
        prepareXiaohongshu: (input) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.PREPARE_EDITORIAL_XHS, input),
        recordXiaohongshu: (input) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.RECORD_EDITORIAL_XHS_FEEDBACK, input),
      },
      douyin: {
        saveDraft: (input) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.SAVE_DOUYIN_DRAFT, input),
        listPublications: () => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.LIST_DOUYIN_PUBLICATIONS),
        planPublication: (input) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.PLAN_DOUYIN_PUBLICATION, input),
        recordPublication: (draftId, accountId, url, digest) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.RECORD_DOUYIN_PUBLICATION, draftId, accountId, url, digest),
        recordMetrics: (input) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.RECORD_DOUYIN_METRICS, input),
        exportCover: (draftId, assetId) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.EXPORT_DOUYIN_COVER, draftId, assetId),
      },
      community: {
        listEngagements: () => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.LIST_ENGAGEMENTS),
        ingestEngagement: (input) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.INGEST_ENGAGEMENT, input),
        createReplyDraft: (engagementId) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.CREATE_REPLY_DRAFT, engagementId),
      },
      listening: {
        listQueries: () => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.LIST_LISTENING_QUERIES),
        createQuery: (keywords) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.CREATE_LISTENING_QUERY, keywords),
        listMentions: (queryId) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.LIST_MENTIONS, queryId),
        ingestMention: (input) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.INGEST_MENTION, input),
        getDigest: (queryId) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.GET_LISTENING_DIGEST, queryId),
      },
      analytics: {
        listSnapshots: () => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.LIST_METRIC_SNAPSHOTS),
        ingestSnapshot: (input) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.INGEST_METRIC_SNAPSHOT, input),
        getReport: (periodStart, periodEnd) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.GET_SOCIAL_REPORT, periodStart, periodEnd),
        listTrends: () => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.LIST_TRENDS),
        ingestTrend: (input) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.INGEST_TREND, input),
        getTrendOpportunities: (keywords) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.GET_TREND_OPPORTUNITIES, keywords),
      },
      controlledOutbound: {
        list: () => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.LIST_CONTROLLED_ACTIONS),
        request: (input) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.REQUEST_CONTROLLED_ACTION, input),
        approve: (actionId) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.APPROVE_CONTROLLED_ACTION, actionId),
        reject: (actionId, reason) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.REJECT_CONTROLLED_ACTION, actionId, reason),
        simulate: (actionId) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.SIMULATE_CONTROLLED_ACTION, actionId),
        execute: (actionId) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.EXECUTE_CONTROLLED_ACTION, actionId),
        reconcile: (input) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.RECONCILE_CONTROLLED_EXECUTION, input),
        retry: (actionId) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.RETRY_CONTROLLED_EXECUTION, actionId),
        listExecutors: () => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.LIST_CONTROLLED_EXECUTORS),
        audit: (actionId) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.GET_CONTROLLED_ACTION_AUDIT, actionId),
      },
      accounts: {
        list: () => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.LIST_ACCOUNTS),
        create: (input) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.CREATE_ACCOUNT, input),
        updateDouyin: (accountId, input) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.UPDATE_DOUYIN_ACCOUNT, accountId, input),
        beginAuthorization: (accountId) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.BEGIN_ACCOUNT_AUTHORIZATION, accountId),
        validate: (accountId) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.VALIDATE_ACCOUNT, accountId),
        disconnect: (accountId) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.DISCONNECT_ACCOUNT, accountId),
        remove: (accountId) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.REMOVE_ACCOUNT, accountId),
        audit: (accountId) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.GET_ACCOUNT_AUDIT, accountId),
        getAdapterInfo: (platform) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.GET_ADAPTER_INFO, platform),
        getCapabilities: (accountId) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.GET_ACCOUNT_CAPABILITIES, accountId),
        connect: (accountId) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.CONNECT_WECHAT_DIRECT, accountId),
        importCredential: (input) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.IMPORT_WECHAT_CREDENTIAL, input),
      },
      publish: {
        list: (accountId) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.LIST_WECHAT_PUBLISHES, accountId),
        poll: (publishRecordId) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.POLL_WECHAT_PUBLISH, publishRecordId),
        reconcileSubmit: (input) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.RECONCILE_WECHAT_SUBMIT, input),
      },
      wechatAnalytics: {
        syncUser: (input) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.SYNC_WECHAT_USER_METRICS, input),
        syncArticle: (input) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.SYNC_WECHAT_ARTICLE_METRICS, input),
        overview: (accountId) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.GET_WECHAT_ANALYTICS_OVERVIEW, accountId),
      },
      comments: {
        sync: (input) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.SYNC_WECHAT_COMMENTS, input),
        list: (input) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.LIST_WECHAT_COMMENTS, input),
      },
      automation: {
        listRules: () => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.LIST_AUTOMATION_RULES),
        createRule: (input) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.CREATE_AUTOMATION_RULE, input),
        setEnabled: (ruleId, enabled, reason) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.SET_AUTOMATION_RULE_ENABLED, ruleId, enabled, reason),
        deleteRule: (ruleId) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.DELETE_AUTOMATION_RULE, ruleId),
        listRuns: (ruleId) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.LIST_AUTOMATION_RUNS, ruleId),
        tick: () => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.TICK_AUTOMATIONS),
      },
      schema: {
        getInfo: () => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.GET_SCHEMA_INFO),
      },
      reportImport: {
        listContracts: () => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.LIST_IMPORT_CONTRACTS),
        pickAndPreview: (input) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.PICK_REPORT_FILE, input),
        cancelPreview: (token) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.CANCEL_IMPORT_PREVIEW, token),
        commit: (input) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.COMMIT_REPORT_IMPORT, input),
        listBatches: () => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.LIST_IMPORT_BATCHES),
        listRows: (batchId) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.LIST_IMPORTED_ROWS, batchId),
        getInsightReport: (periodStart, periodEnd) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.GET_INSIGHT_REPORT, periodStart, periodEnd),
      },
      seriesPlan: {
        list: () => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.LIST_SERIES_PLANS) as Promise<import('@gravitas/shared').SeriesPlan[]>,
        confirm: (planId) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.CONFIRM_SERIES_PLAN, planId) as Promise<import('@gravitas/shared').SeriesPlan>,
      },
      xiaohongshuHandoff: {
        list: () => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.LIST_XHS_HANDOFFS),
        prepare: (draftId, accountId, expectedDesignAssetId) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.PREPARE_XHS_HANDOFF, draftId, accountId, expectedDesignAssetId),
        openDraftBrowser: (handoffId) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.OPEN_XHS_DRAFT_BROWSER, handoffId),
        fillDraftBrowser: (handoffId) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.FILL_XHS_DRAFT_BROWSER, handoffId),
        verifyDraftBrowser: (handoffId) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.VERIFY_XHS_DRAFT_BROWSER, handoffId),
        exportCover: (handoffId) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.EXPORT_XHS_COVER, handoffId),
        uploadCover: (handoffId) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.UPLOAD_XHS_COVER, handoffId) as Promise<void>,
        exportPackage: (handoffId) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.EXPORT_XHS_HANDOFF, handoffId),
        confirmPublished: (handoffId, actor) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.CONFIRM_XHS_PUBLISHED, handoffId, actor),
        audit: (handoffId) => ipcRenderer.invoke(NEW_MEDIA_IPC_CHANNELS.GET_XHS_HANDOFF_AUDIT, handoffId),
      },
    },
    // --- 营销能力包 ---
    marketing: {
      creative: {
        listProjects: () => ipcRenderer.invoke(CREATIVE_IPC_CHANNELS.LIST_PROJECTS),
        createProject: (input) => ipcRenderer.invoke(CREATIVE_IPC_CHANNELS.CREATE_PROJECT, input),
        listAssets: () => ipcRenderer.invoke(CREATIVE_IPC_CHANNELS.LIST_ASSETS),
        createAsset: (input) => ipcRenderer.invoke(CREATIVE_IPC_CHANNELS.CREATE_TASK, input),
        deleteAsset: (id) => ipcRenderer.invoke(CREATIVE_IPC_CHANNELS.DELETE_ASSET, id),
        genStoryboard: (input) => ipcRenderer.invoke(CREATIVE_IPC_CHANNELS.GEN_STORYBOARD, input),
        runPipeline: (options) => ipcRenderer.invoke(CREATIVE_IPC_CHANNELS.RUN_PIPELINE, options),
        probeAsset: (videoPath) => ipcRenderer.invoke(CREATIVE_IPC_CHANNELS.PROBE_ASSET, videoPath),
        checkCredential: (engine) => ipcRenderer.invoke(CREATIVE_IPC_CHANNELS.CHECK_CREDENTIAL, engine),
      },
      influencer: {
        listTalents: () => ipcRenderer.invoke(INFLUENCER_IPC_CHANNELS.LIST_TALENTS),
        getTalent: (id) => ipcRenderer.invoke(INFLUENCER_IPC_CHANNELS.GET_TALENT, id),
        createTalent: (input) => ipcRenderer.invoke(INFLUENCER_IPC_CHANNELS.CREATE_TALENT, input),
        updateTalent: (id, patch) => ipcRenderer.invoke(INFLUENCER_IPC_CHANNELS.UPDATE_TALENT, id, patch),
        deleteTalent: (id) => ipcRenderer.invoke(INFLUENCER_IPC_CHANNELS.DELETE_TALENT, id),
        listBriefs: () => ipcRenderer.invoke(INFLUENCER_IPC_CHANNELS.LIST_BRIEFS),
        createBrief: (input) => ipcRenderer.invoke(INFLUENCER_IPC_CHANNELS.CREATE_BRIEF, input),
        listDrafts: () => ipcRenderer.invoke(INFLUENCER_IPC_CHANNELS.LIST_DRAFTS),
        getDraft: (id) => ipcRenderer.invoke(INFLUENCER_IPC_CHANNELS.GET_DRAFT, id),
        createDraft: (input) => ipcRenderer.invoke(INFLUENCER_IPC_CHANNELS.CREATE_DRAFT, input),
        updateDraft: (id, patch) => ipcRenderer.invoke(INFLUENCER_IPC_CHANNELS.UPDATE_DRAFT, id, patch),
        deleteDraft: (id) => ipcRenderer.invoke(INFLUENCER_IPC_CHANNELS.DELETE_DRAFT, id),
      },
      paidMedia: {
        listCampaigns: () => ipcRenderer.invoke(PAID_MEDIA_IPC_CHANNELS.LIST_CAMPAIGNS),
        getCampaign: (id) => ipcRenderer.invoke(PAID_MEDIA_IPC_CHANNELS.GET_CAMPAIGN, id),
        createCampaign: (input) => ipcRenderer.invoke(PAID_MEDIA_IPC_CHANNELS.CREATE_CAMPAIGN, input),
        updateCampaign: (id, patch) => ipcRenderer.invoke(PAID_MEDIA_IPC_CHANNELS.UPDATE_CAMPAIGN, id, patch),
        deleteCampaign: (id) => ipcRenderer.invoke(PAID_MEDIA_IPC_CHANNELS.DELETE_CAMPAIGN, id),
        listControlActions: () => ipcRenderer.invoke(PAID_MEDIA_IPC_CHANNELS.LIST_CONTROL_ACTIONS),
        createControlAction: (input) => ipcRenderer.invoke(PAID_MEDIA_IPC_CHANNELS.CREATE_CONTROL_ACTION, input),
        updateControlAction: (id, patch) => ipcRenderer.invoke(PAID_MEDIA_IPC_CHANNELS.UPDATE_CONTROL_ACTION, id, patch),
        listRules: () => ipcRenderer.invoke(PAID_MEDIA_IPC_CHANNELS.LIST_RULES),
        createRule: (input) => ipcRenderer.invoke(PAID_MEDIA_IPC_CHANNELS.CREATE_RULE, input),
        updateRule: (id, patch) => ipcRenderer.invoke(PAID_MEDIA_IPC_CHANNELS.UPDATE_RULE, id, patch),
      },
    },
  },

  // ===== Proactive Center =====
  proactive: {
    // Schedules (复用 AGENT_IPC_CHANNELS)
    listSchedules: () => ipcRenderer.invoke(AGENT_IPC_CHANNELS.LIST_PROACTIVE_SCHEDULES),
    listRuns: () => ipcRenderer.invoke(AGENT_IPC_CHANNELS.LIST_PROACTIVE_RUNS),
    // Monitors
    listMonitors: () => ipcRenderer.invoke('proactive:listMonitors'),
    createMonitor: (input: unknown) => ipcRenderer.invoke('proactive:createMonitor', input),
    updateMonitor: (id: string, updates: unknown) => ipcRenderer.invoke('proactive:updateMonitor', id, updates),
    deleteMonitor: (id: string) => ipcRenderer.invoke('proactive:deleteMonitor', id),
    setMonitorEnabled: (id: string, enabled: boolean) => ipcRenderer.invoke('proactive:setMonitorEnabled', id, enabled),
    // Recommendations
    listRecommendations: () => ipcRenderer.invoke('proactive:listRecommendations'),
    getPendingRecommendations: () => ipcRenderer.invoke('proactive:getPendingRecommendations'),
    refreshRecommendations: () => ipcRenderer.invoke('proactive:refreshRecommendations'),
    scanEmployeeCapabilityRecommendations: () => ipcRenderer.invoke('proactive:scanEmployeeCapabilityRecommendations'),
    acceptRecommendation: (id: string) => ipcRenderer.invoke('proactive:acceptRecommendation', id),
    dismissRecommendation: (id: string) => ipcRenderer.invoke('proactive:dismissRecommendation', id),
    deleteRecommendation: (id: string) => ipcRenderer.invoke('proactive:deleteRecommendation', id),
    // Approvals
    listApprovals: () => ipcRenderer.invoke('proactive:listApprovals'),
    getPendingApprovals: () => ipcRenderer.invoke('proactive:getPendingApprovals'),
    createTestMemoryApproval: () => ipcRenderer.invoke('proactive:createTestMemoryApproval'),
    approveApproval: (id: string, decisionReason?: string) => ipcRenderer.invoke('proactive:approveApproval', id, decisionReason),
    rejectApproval: (id: string) => ipcRenderer.invoke('proactive:rejectApproval', id),
    // Routines
    listRoutineManifests: () => ipcRenderer.invoke('proactive:listRoutineManifests'),
    listRoutineInstances: () => ipcRenderer.invoke('proactive:listRoutineInstances'),
    createRoutineInstance: (input: { manifestId: string; title: string; inputs?: Record<string, unknown> }) => ipcRenderer.invoke('proactive:createRoutineInstance', input),
    deleteRoutineInstance: (instanceId: string) => ipcRenderer.invoke('proactive:deleteRoutineInstance', instanceId),
    setRoutineInstanceEnabled: (instanceId: string, enabled: boolean) => ipcRenderer.invoke('proactive:setRoutineInstanceEnabled', instanceId, enabled),
    runRoutineInstance: (instanceId: string, target: import('@gravitas/shared').ProactiveExecutionTarget) => ipcRenderer.invoke('proactive:runRoutineInstance', instanceId, target),
    submitSOPCandidate: (candidate: { id: string; title: string; description: string; steps: string[]; sourceSessionId?: string; createdAt: number }, workspaceId: string) => ipcRenderer.invoke('proactive:submitSOPCandidate', candidate, workspaceId),
    // 验证器设置（固定基线验证配置）
    verifierList: () => ipcRenderer.invoke(VERIFIER_IPC_CHANNELS.LIST),
    verifierSave: (input: import('@gravitas/shared').SaveVerifierInput) => ipcRenderer.invoke(VERIFIER_IPC_CHANNELS.SAVE, input),
    // Memory Plugin
    listMemoryItems: (kind?: string) => ipcRenderer.invoke('memory:listItems', kind),
    searchMemoryItems: (query: string) => ipcRenderer.invoke('memory:searchItems', query),
    getMemoryStats: () => ipcRenderer.invoke('memory:getStats'),
  },

  // 企业版连接
  connectToServer: (config) => ipcRenderer.invoke('enterprise:connect', config),
  disconnectFromServer: () => ipcRenderer.invoke('enterprise:disconnect'),
  getServerConnection: () => ipcRenderer.invoke('enterprise:getConnection'),
  migrateToServer: (options) => ipcRenderer.invoke('enterprise:migrate', options),
}

// 将 API 暴露到渲染进程的 window 对象上
contextBridge.exposeInMainWorld('electronAPI', electronAPI)

// 扩展 Window 接口的类型定义
declare global {
  interface Window {
    electronAPI: ElectronAPI
  }
}
