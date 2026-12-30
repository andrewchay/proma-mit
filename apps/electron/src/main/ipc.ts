import { QuickTaskDelivery } from './lib/quick-task-delivery'
import { getConfigDir as quickProfile } from './lib/config-paths'
import { isQuickCommand } from '../types/window-events'
/**
 * IPC 处理器模块
 *
 * 负责注册主进程和渲染进程之间的通信处理器
 */

import { assertAnyMarketingCapability } from './lib/plugins/marketing-plugin'
import { createDockIcon } from './lib/dock-icon'
import { generatePairingCode } from './lib/companion-auth'
import { getCompanionStatus } from './lib/companion-server'
import { ipcMain, nativeTheme, shell, dialog, BrowserWindow, app } from 'electron'
import { join, resolve, sep, dirname } from 'node:path'
import { existsSync, realpathSync, rmSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { readScratchPad, writeScratchPad } from './lib/scratch-pad-storage'
import { tmpdir, networkInterfaces } from 'node:os'
import { buildHarnessPolicyState } from './lib/agent-runtime/harness-policy'
import { IPC_CHANNELS, CHANNEL_IPC_CHANNELS, CHAT_IPC_CHANNELS, AGENT_IPC_CHANNELS, ENVIRONMENT_IPC_CHANNELS, INSTALLER_IPC_CHANNELS, PROXY_IPC_CHANNELS, GITHUB_RELEASE_IPC_CHANNELS, SYSTEM_PROMPT_IPC_CHANNELS, MEMORY_IPC_CHANNELS, CHAT_TOOL_IPC_CHANNELS, FEISHU_IPC_CHANNELS, DINGTALK_IPC_CHANNELS, WECHAT_IPC_CHANNELS, isAgentRuntime, isRetiredAgentRuntime, isPromaPermissionMode, DYNAMIC_ISLAND_IPC_CHANNELS, PLUGIN_IPC_CHANNELS, HARNESS_POLICY_IPC_CHANNELS, type HarnessPolicyState, RUN_RECORD_IPC_CHANNELS, TOKEN_USAGE_IPC_CHANNELS, GOAL_IPC_CHANNELS, KNOWLEDGE_IPC_CHANNELS, ANALYSIS_IPC_CHANNELS, ACADEMIC_IPC_CHANNELS, TELEMETRY_IPC_CHANNELS, type DynamicIslandNotifyInput } from '@gravitas/shared'
import { TERMINAL_IPC_CHANNELS, TYPESAFE_JUDGMENT_IPC_CHANNELS, COMPANION_IPC_CHANNELS, VERIFIER_IPC_CHANNELS } from '@gravitas/shared'
import { CAMPAIGN_IPC_CHANNELS, CONTENT_AUDIT_IPC_CHANNELS, CONTENT_TRACKING_IPC_CHANNELS, PHASE_REPORT_IPC_CHANNELS, AB_TEST_IPC_CHANNELS, KOL_DATA_IPC_CHANNELS, VIDEO_ASSET_IPC_CHANNELS, OUTREACH_IPC_CHANNELS } from '@gravitas/shared'
import {
  listCampaigns,
  createCampaign,
  getCampaignById,
  updateCampaign,
  getPoolKOLs,
  importKOLsToPool,
  listAvailableKOLs,
  getBrief,
  saveBrief,
  generateBriefTemplate,
  advanceCampaignPhase,
  setCampaignArchived,
  deleteCampaign,
  restoreCampaign,
  purgeCampaign,
  listTrashedCampaigns,
  addCampaignBuildLog,
  listCampaignBuildLogs,
  listAllKOLs,
  updateKOL,
  deleteKOL,
  recalculateAllScores,
  listContentAudits,
  getContentAudit,
  createContentAudit,
  updateContentAuditStatus,
  ensureCampaignWorkspace,
  listContentTracking,
  getContentTracking,
  createContentTracking,
  updateContentTrackingData,
  updateContentTrackingAnalysis,
  addPaidData,
  deleteContentTracking,
  generatePhaseReport,
  listPhaseReports,
  getPhaseReport,
  updatePhaseReport,
  finalizePhaseReport,
  deletePhaseReport,
  createABTest,
  listABTests,
  getABTest,
  updateABTest,
  deleteABTest,
  getABTestResults,
  updateABTestResult,
  completeABTest,
  analyzeABTest,
} from './lib/campaign-manager'
import { listVideoAssets, deleteVideoAsset, renameVideoAsset } from './lib/video-asset-service'
import {
  loadCampaignWorkflow,
  updateWorkflowStep,
  advanceWorkflow,
  resetWorkflow,
  getStepAgentPrompt,
  getCurrentStep,
  getCompletedSteps,
  isWorkflowComplete,
  getWorkflowProgress,
} from './lib/campaign-workflow-service'
import * as outreachService from './lib/marketing/outreach-service'
import * as outreachDepsService from './lib/marketing/outreach-deps-service'
import * as wechatReadonlyService from './lib/marketing/wechat-readonly-service'
import * as outreachDraftService from './lib/marketing/outreach-draft-service'
import * as wechatHistoryService from './lib/marketing/wechat-history-service'
import * as outreachBrandContext from './lib/marketing/outreach-brand-context'
import type { CreateCampaignInput } from '@gravitas/shared'

import { createTerminal, getTerminalSnapshot, killTerminal, resizeTerminal, writeTerminal } from './lib/terminal-service'
import {
  clearTypeSafeApiKey,
  getTypeSafeJudgmentSettings,
  updateTypeSafeJudgmentSettings,
} from './lib/typesafe-judgment-config'
import { testTypeSafeConnection } from './lib/typesafe-judgment-service'
import { recordTypeSafeRecommendationFeedback } from './lib/typesafe-judgment-audit'
import { validateTypeSafeFeedback, validateTypeSafeSettingsInput } from './lib/typesafe-judgment-validation'
import { USER_PROFILE_IPC_CHANNELS, SETTINGS_IPC_CHANNELS, SCRATCH_PAD_IPC_CHANNELS, QUICK_TASK_IPC_CHANNELS, VOICE_DICTATION_IPC_CHANNELS, APP_ICON_IPC_CHANNELS, DOCK_BADGE_IPC_CHANNELS, STORAGE_IPC_CHANNELS, SUBSCRIPTION_IPC_CHANNELS } from '../types'
import type {
  VoiceDictationAudioChunkInput,
  VoiceDictationCommitInput,
  VoiceDictationCommitResult,
  VoiceDictationResizeInput,
  VoiceDictationSettings,
  VoiceDictationSettingsUpdate,
  VoiceDictationStartInput,
  VoiceDictationStopInput,
  VoiceDictationTestResult,
  MicPermissionResult,
} from '../types'
import type {
  RuntimeStatus,
  GitRepoStatus,
  Channel,
  ChannelCreateInput,
  ChannelUpdateInput,
  ChannelTestResult,
  FetchModelsInput,
  FetchModelsResult,
  ChannelPlanQuotaResult,
  ConversationMeta,
  ChatMessage,
  ChatSendInput,
  GenerateTitleInput,
  AttachmentSaveInput,
  AttachmentSaveResult,
  FileDialogResult,
  RecentMessagesResult,
  AgentSessionMeta,
  AgentRuntime,
  AgentSendInput,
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
  WorkspaceCapabilities,
  FileEntry,
  FileSearchResult,
  EnvironmentCheckResult,
  InstallerManifest,
  InstallerDownloadRequest,
  InstallerDownloadResult,
  ProxyConfig,
  SystemProxyDetectResult,
  GitHubRelease,
  GitHubReleaseListOptions,
  PermissionResponse,
  PromaPermissionMode,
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
  TypeSafeJudgmentSettings,
  TypeSafeConnectionTestResult,
  MoveSessionToWorkspaceInput,
  UpdateAgentSessionProjectInput,
  ForkSessionInput,
  RewindSessionInput,
  RewindSessionResult,
  AgentSessionReferenceSearchInput,
  FeishuConfigInput,
  FeishuConfig,
  FeishuBridgeState,
  FeishuTestResult,
  FeishuChatBinding,
  FeishuPresenceReport,
  FeishuNotifyMode,
  FeishuUpdateBindingInput,
  FeishuRegisterAppResult,
  FeishuRegisterAppQRCode,
  FeishuRegisterAppStatus,
  DingTalkConfigInput,
  DingTalkConfig,
  DingTalkBridgeState,
  DingTalkTestResult,
  WeChatConfig,
  WeChatBridgeState,
  SDKMessage,
  GetFileDiffInput,
  DetachedPreviewWindowInput,
  RevertFileInput,
  FileAccessOptions,
  ResolvedFileUrl,
} from '@gravitas/shared'
import { CONFIG_VERSION_IPC_CHANNELS } from '@gravitas/shared'
import { PROJECT_CHAIN_IPC } from '@gravitas/shared'
import { PROJECT_IPC_CHANNELS } from '@gravitas/shared'
import {
  getBoundLocalWorkspaceRoot,
  bindWorkspaceToProject,
  listProjectWorkspaceBindings,
  listWorkspaceProjectBindings,
  unbindWorkspaceFromProject,
} from './lib/project-workspace-bindings'
import { updateAgentSessionProjectContext } from './lib/agent-session-project-service'
import type { UserProfile, AppSettings } from '../types'
import { getRuntimeStatus, getGitRepoStatus, reinitializeRuntime } from './lib/runtime-init'
import { getUnstagedChanges, getFileDiff, getUntrackedContent, revertFile, getDiffContents } from './lib/git-diff-service'
import { registerPromaDirectoryPath, registerPromaFilePath } from './lib/local-file-protocol'
import { registerUpdaterIpc } from './lib/updater/updater-ipc'
import {
  listChannels,
  createChannel,
  updateChannel,
  deleteChannel,
  decryptApiKey,
  testChannel,
  testChannelDirect,
  fetchModels,
  getChannelPlanQuota,
} from './lib/channel-manager'
import {
  cancelGithubCopilotOAuthLogin,
  loginGithubCopilotOAuth,
} from './lib/github-copilot-oauth-service'
import {
  cancelCodexOAuthLogin,
  loginCodexOAuth,
} from './lib/codex-oauth-service'
import type { GithubCopilotOAuthDeviceCode } from '@gravitas/shared'
import { serializeCodexCredentials, serializeGithubCopilotCredentials } from '@gravitas/shared'
import {
  listConversations,
  createConversation,
  getConversationMessages,
  getRecentMessages,
  updateConversationMeta,
  deleteConversation,
  deleteMessage,
  truncateMessagesFrom,
  updateContextDividers,
  autoArchiveConversations,
  searchConversationMessages,
} from './lib/conversation-manager'
import { sendMessage, stopGeneration, generateTitle, executeQueuedMessage, withdrawQueuedMessage } from './lib/chat-service'
import {
  saveAttachment,
  readAttachmentAsBase64,
  deleteAttachment,
  openFileDialog,
} from './lib/attachment-service'
import { extractTextFromAttachment } from './lib/document-parser'
import { getTutorialContent, createWelcomeConversation } from './lib/tutorial-service'
import { getUserProfile, updateUserProfile } from './lib/user-profile-service'
import { getSettings, updateSettings, onSettingsChange } from './lib/settings-service'
import { isModuleVisible, resolveDevEnabledModules, resolveEffectiveModules } from './lib/feature-gate'
import { isDevUnlockEnabled } from './lib/dev-unlock'
import { setDockBadgeCount } from './lib/dock-badge-service'

import { checkEnvironment } from './lib/environment-checker'
import { fetchInstallerManifest, findInstallerSource } from './lib/installer-manifest'
import {
  cancelInstallerDownload,
  downloadInstaller,
  launchInstaller,
} from './lib/installer-downloader'
import { getProxySettings, saveProxySettings } from './lib/proxy-settings-service'
import { detectSystemProxy } from './lib/system-proxy-detector'
import {
  listAgentSessions,
  createAgentSession,
  getAgentSessionMeta,
  getAgentSessionSDKMessages,
  getAgentSessionTranscriptSDKMessages,
  updateAgentSessionMeta,
  deleteAgentSession,
  migrateChatToAgentSession,
  moveSessionToWorkspace,
  autoArchiveAgentSessions,
  searchAgentSessionMessages,
  searchAgentSessionReferences,
} from './lib/agent-session-manager'
import { runAgent, stopAgent, generateAgentTitle, saveFilesToAgentSession, saveFilesToWorkspaceFiles, isAgentSessionActive, getExecutingAgentSessionIds, queueAgentMessage, cancelQueuedAgentMessage, promoteQueuedAgentMessage, createAgentCollabDelegations, splitAndCreateCollabDelegations, updateAgentPermissionMode, rewindAgentSession, forkAgentSession, listAgentGoals, updateAgentGoalStatus, bindAgentGoalCompletionGate, createProactiveSchedule, updateProactiveSchedule, listProactiveSchedules, pauseProactiveSchedule, resumeProactiveSchedule, deleteProactiveSchedule, runProactiveScheduleNow, listProactiveTaskRuns } from './lib/agent-service'
import { webBridgeService } from './lib/web-bridge-service'
import { computerUseService } from './lib/computer-use-service'
import { exportAgentAuditEvents, listAgentAuditEvents } from './lib/agent-audit-service'
import { listPendingUnknownActionsForReview } from './lib/agent-runtime/unknown-action-store'
import { summarizePendingUnknownActions } from './lib/agent-runtime/unknown-action-review'
import { listAgentSpans } from './lib/agent-span-sink'
import { getContextCompactionMetrics } from './lib/context-compaction-audit-service'
import {
  createWorkspaceSnapshot,
  listWorkspaceSnapshots,
  getWorkspaceSnapshot,
  restoreWorkspaceSnapshot,
  deleteWorkspaceSnapshot,
} from './lib/workspace-config-version-service'
import { permissionService } from './lib/agent-permission-service'
import { handlePermissionResponse } from './lib/agent-permission-response'
import { askUserService } from './lib/agent-ask-user-service'
import { exitPlanService } from './lib/agent-exit-plan-service'
import { getAgentSessionWorkspacePath, getAgentWorkspacesDir, getWorkspaceSkillsDir, getWorkspaceFilesDir, getScratchPadPath } from './lib/config-paths'
import { getPreviewTempDir } from './lib/app-temp-paths'
import { APP_AUTOMATIC_SIDE_EFFECTS, APP_CHANNEL, APP_SERVICE_PORTS } from './lib/app-identity'
import { calculateStorageStats, cleanupStorage, cleanupTempFiles } from './lib/storage-service'
import type { CleanupOptions } from './lib/storage-service'
import {
  listAgentWorkspaces,
  createAgentWorkspace,
  getAgentWorkspaceCwd,
  updateAgentWorkspace,
  deleteAgentWorkspace,
  reorderAgentWorkspaces,
  togglePinAgentWorkspace,
  ensureDefaultWorkspace,
  getWorkspaceMcpConfig,
  saveWorkspaceMcpConfig,
  getAllWorkspaceSkills,
  getOtherWorkspaceSkills,
  getWorkspaceCapabilities,
  getAgentWorkspace,
  deleteWorkspaceSkill,
  importSkillFromWorkspace,
  updateSkillFromSource,
  readWorkspaceSkillContent,
  writeWorkspaceSkillContent,
  toggleWorkspaceSkill,
  toggleSkillSet,
  listSkillFiles,
  readSkillFile,
  writeSkillFile,
  createSkillEntry,
  deleteSkillEntry,
  renameSkillEntry,
  getWorkspaceAttachedDirectories,
  getWorkspaceAttachedFiles,
  attachWorkspaceDirectory,
  attachWorkspaceFile,
  detachWorkspaceDirectory,
  detachWorkspaceFile,
} from './lib/agent-workspace-manager'
import { getSkillMarketplace, installMarketplaceSkill } from "./lib/skill-marketplace-service"
import { getDynamicIslandService } from './lib/dynamic-island/dynamic-island-service'
import { agentEventBus } from './lib/agent-service'
import { getMemoryConfig, setMemoryConfig } from './lib/memory-service'
import { getAllToolInfos } from './lib/chat-tool-registry'
import { updateToolState, updateToolCredentials, getToolCredentials, addCustomTool, deleteCustomTool } from './lib/chat-tool-config'
import {
  getSystemPromptConfig,
  createSystemPrompt,
  updateSystemPrompt,
  deleteSystemPrompt,
  updateAppendSetting,
  setDefaultPrompt,
} from './lib/system-prompt-manager'
import {
  getLatestRelease,
  listReleases as listGitHubReleases,
  getReleaseByTag,
} from './lib/github-release-service'
import { listLocalReleases, mergeReleases } from './lib/local-release-notes'
import { watchAttachedDirectory, unwatchAttachedDirectory, syncProjectRootWatchers } from './lib/workspace-watcher'
import {
  getFeishuConfig,
  saveFeishuConfig,
  getDecryptedAppSecret,
  getFeishuMultiBotConfig,
  saveFeishuBotConfig,
  removeFeishuBot,
  getDecryptedBotAppSecret,
} from './lib/feishu-config'
import { feishuBridgeManager } from './lib/feishu-bridge-manager'
import { presenceService } from './lib/feishu-presence'
import { getDingTalkConfig, saveDingTalkConfig, getDecryptedClientSecret, getDingTalkMultiBotConfig, saveDingTalkBotConfig, removeDingTalkBot, getDecryptedBotClientSecret } from './lib/dingtalk-config'
import { dingtalkBridgeManager } from './lib/dingtalk-bridge-manager'
import { getWeChatConfig } from './lib/wechat-config'
import { wechatBridge } from './lib/wechat-bridge'
import { trackNoteOpened } from './lib/telemetry-tracking'

/** 文件浏览器中需要隐藏的系统文件 */
const HIDDEN_FS_ENTRIES = new Set(['.DS_Store', 'Thumbs.db'])

/** 已知可打开文件的应用白名单（macOS）。 */
const KNOWN_EDITORS = [
  'Visual Studio Code', 'Cursor', 'Sublime Text', 'Windsurf',
  'Zed', 'CotEditor', 'IntelliJ IDEA', 'Xcode', 'TextEdit', 'Archive Utility',
]

/** 常见浏览器（macOS，按 .app 名称匹配），供 HTML 等文件用浏览器打开 */
const KNOWN_BROWSERS = [
  'Safari', 'Google Chrome', 'Arc', 'Microsoft Edge', 'Firefox', 'Brave Browser',
]

/** 「打开方式」菜单允许的全部应用（编辑器 + 浏览器） */
const KNOWN_OPEN_WITH_APPS = [...KNOWN_EDITORS, ...KNOWN_BROWSERS]

/** 解析应用在 macOS 上的候选 .app 路径（按顺序取第一个存在的） */
function resolveAppSearchPaths(name: string, home: string): string[] {
  if (name === 'Archive Utility') {
    return ['/System/Library/CoreServices/Applications/Archive Utility.app']
  }
  // Safari 在较新系统中位于 /Applications，旧系统中由系统目录提供
  if (name === 'Safari') {
    return ['/Applications/Safari.app', '/System/Applications/Safari.app']
  }
  if (name === 'Xcode' || name === 'TextEdit') {
    return [`/Applications/${name}.app`]
  }
  return [`/Applications/${name}.app`, `${home}/Applications/${name}.app`]
}

/**
 * 检查路径是否在允许的目录范围内（解析 symlink）
 *
 * extraAllowedPaths 来自 renderer 的 basePaths（用户通过 UI 附加的目录），
 * 虽然 renderer 不可信，但附加目录功能本身就允许用户授权 workspaces 外的路径访问。
 * 攻击者需要先控制 renderer 才能伪造 basePaths，此时已有更大的攻击面。
 */
function realpathOrResolve(path: string): string {
  try {
    return realpathSync(resolve(path))
  } catch {
    return resolve(path)
  }
}

function getAuthorizedRoots(options?: FileAccessOptions): string[] {
  if (options?.projectWorkspace) {
    const { projectId, workspaceId } = options.projectWorkspace
    const root = getBoundLocalWorkspaceRoot(projectId, workspaceId)
    return root ? [root] : []
  }
  const roots: string[] = [
    getAgentWorkspacesDir(),
    getPreviewTempDir(),
  ]

  const workspaceSlugs = new Set<string>()

  if (options?.sessionId) {
    const meta = getAgentSessionMeta(options.sessionId)
    if (meta?.attachedDirectories) {
      roots.push(...meta.attachedDirectories)
    }
    if (meta?.attachedFiles) {
      roots.push(...meta.attachedFiles)
    }
    if (meta?.workspaceId) {
      const workspace = getAgentWorkspace(meta.workspaceId)
      if (workspace?.slug) {
        workspaceSlugs.add(workspace.slug)
        if (workspace.rootPath) roots.push(workspace.rootPath)
      }
    }
  }

  if (options?.workspaceSlug) {
    workspaceSlugs.add(options.workspaceSlug)
  }

  for (const slug of workspaceSlugs) {
    const workspace = listAgentWorkspaces().find((item) => item.slug === slug)
    if (workspace?.rootPath) roots.push(workspace.rootPath)
    roots.push(getWorkspaceFilesDir(slug))
    roots.push(...getWorkspaceAttachedDirectories(slug))
    roots.push(...getWorkspaceAttachedFiles(slug))
  }

  return roots
}

function isUnderRoot(resolvedPath: string, root: string): boolean {
  const resolvedRoot = realpathOrResolve(root)
  return resolvedPath === resolvedRoot || resolvedPath.startsWith(resolvedRoot + sep)
}

/** 校验并解析路径必须位于 Proma 工作区或用户明确选择的本地项目根目录下。 */
function resolveWorkspacePath(filePath: string): string {
  const safePath = realpathSync(resolve(filePath))
  const workspacesRoot = resolve(getAgentWorkspacesDir())
  const localProjectRoots = listAgentWorkspaces()
    .flatMap((workspace) => workspace.rootPath ? [workspace.rootPath] : [])
  if (!isUnderRoot(safePath, workspacesRoot) && !localProjectRoots.some((root) => isUnderRoot(safePath, root))) {
    throw new Error('访问路径超出 Agent 工作区范围')
  }
  return safePath
}

function isPathAllowed(filePath: string, options?: FileAccessOptions): boolean {
  let resolved: string
  try {
    resolved = realpathSync(resolve(filePath))
  } catch {
    return false
  }
  return getAuthorizedRoots(options).some((root) => isUnderRoot(resolved, root))
}

function normalizeFileAccessOptions(value?: FileAccessOptions | string[]): FileAccessOptions | undefined {
  if (!value || Array.isArray(value) || typeof value !== 'object') return undefined
  if (Object.hasOwn(value, 'projectWorkspace') && value.projectWorkspace !== undefined) {
    const scope = value.projectWorkspace
    return {
      projectWorkspace: {
        projectId: typeof scope?.projectId === 'string' ? scope.projectId : '',
        workspaceId: typeof scope?.workspaceId === 'string' ? scope.workspaceId : '',
      },
      exactPath: true,
    }
  }
  return {
    sessionId: typeof value.sessionId === 'string' ? value.sessionId : undefined,
    workspaceSlug: typeof value.workspaceSlug === 'string' ? value.workspaceSlug : undefined,
    exactPath: value.exactPath === true,
    candidateBasePaths: Array.isArray(value.candidateBasePaths)
      ? value.candidateBasePaths.filter((p): p is string => typeof p === 'string' && p.length > 0)
      : undefined,
  }
}

function getAllowedCandidateBasePaths(options?: FileAccessOptions): string[] | undefined {
  const allowed = options?.candidateBasePaths?.filter((p) => isPathAllowed(p, options)) ?? []
  if (allowed.length) return allowed
  if (!options?.exactPath || !options.sessionId) return undefined
  const workspaceId = getAgentSessionMeta(options.sessionId)?.workspaceId
  const workspace = workspaceId ? getAgentWorkspace(workspaceId) : undefined
  if (!workspace) return undefined
  try {
    const cwd = getAgentWorkspaceCwd(workspace, options.sessionId)
    return isPathAllowed(cwd, options) ? [cwd] : undefined
  } catch {
    return undefined
  }
}

function ensurePathAllowed(filePath: string, options?: FileAccessOptions): boolean {
  if (isPathAllowed(filePath, options)) return true
  console.warn('[IPC] 拒绝越界路径:', filePath)
  return false
}

/**
 * 注册 IPC 处理器
 *
 * 注册的通道：
 * - runtime:get-status: 获取运行时状态
 * - git:get-repo-status: 获取指定目录的 Git 仓库状态
 * - channel:*: 渠道管理相关
 * - chat:*: 对话管理 + 消息发送 + 流式事件
 */
/**
 * 打包内置资源目录
 * dev: __dirname/resources（build:resources 阶段拷贝）
 * prod: process.resourcesPath（electron-builder extraResources 产物）
 */
function getBundledResourcesDir(): string {
  return app.isPackaged ? process.resourcesPath : join(__dirname, 'resources')
}

/**
 * 解析应用图标变体的文件路径
 */
export function resolveAppIconPath(variantId: string): string | null {
  const resourcesDir = getBundledResourcesDir()
  if (!variantId || variantId === 'default') {
    return join(resourcesDir, 'icon.png')
  }
  const normalizedVariantId = normalizeAppIconVariantId(variantId)
  return join(resourcesDir, 'gravitas-logos', `gravitas-${normalizedVariantId}.png`)
}

function normalizeAppIconVariantId(variantId: string): string {
  const legacyVariantIds: Record<string, string> = {
    black: '02-black',
    white: '03-white',
    coral: '04-coral',
    blue: '05-brand-blue',
    'veri-peri': '06-periwinkle',
    periwinkle: '06-periwinkle',
    magenta: '07-viva-magenta',
    mocha: '08-mocha',
    emerald: '09-emerald',
    gradient: '10-gradient',
  }
  return legacyVariantIds[variantId] ?? variantId
}

/** 启动 Companion Server（忽略端口占用等错误，不阻塞主流程） */
async function safeStartCompanionServer(): Promise<void> {
  try {
    const { startCompanionServer } = await import('./lib/companion-server')
    await startCompanionServer({ port: APP_SERVICE_PORTS.companion })
  } catch (error) {
    console.error('[Companion] 启动失败:', error)
  }
}

export async function registerIpcHandlers(openPerformanceReview?: () => void): Promise<void> {
  console.log('[IPC] 正在注册 IPC 处理器...')
  const { registerPerformanceMonitor } = await import('./lib/performance-monitor')
  registerPerformanceMonitor(APP_AUTOMATIC_SIDE_EFFECTS, openPerformanceReview)
  const { registerAgentRetryReviewIpc } = await import('./lib/agent-retry-review-service')
  registerAgentRetryReviewIpc()
  const { registerAgentTraceIpc } = await import('./lib/agent-trace-ipc')
  registerAgentTraceIpc()

  // ===== 出海邮件（收发与同步，独立模块） =====
  const { registerOutboundMailIpcHandlers, restoreOutboundMailSchedule } = await import('./lib/outbound-mail/outbound-mail-ipc')
  registerOutboundMailIpcHandlers()
  if (APP_AUTOMATIC_SIDE_EFFECTS) restoreOutboundMailSchedule()

  // ===== 嵌入式终端 =====
  const assertMainTerminalRenderer = async (senderId: number): Promise<void> => {
    const { getMainWindow } = await import('./main-window')
    const mainWindow = getMainWindow()
    if (!mainWindow || mainWindow.webContents.id !== senderId) throw new Error('仅主窗口可以操作本地终端')
  }
  ipcMain.handle(TERMINAL_IPC_CHANNELS.CREATE, async (event, input) => {
    await assertMainTerminalRenderer(event.sender.id)
    return createTerminal(input)
  })
  ipcMain.handle(TERMINAL_IPC_CHANNELS.INPUT, async (event, input) => {
    await assertMainTerminalRenderer(event.sender.id)
    return writeTerminal(input)
  })
  ipcMain.handle(TERMINAL_IPC_CHANNELS.RESIZE, async (event, input) => {
    await assertMainTerminalRenderer(event.sender.id)
    return resizeTerminal(input)
  })
  ipcMain.handle(TERMINAL_IPC_CHANNELS.KILL, async (event, terminalId: string) => {
    await assertMainTerminalRenderer(event.sender.id)
    return killTerminal(terminalId)
  })
  ipcMain.handle(TERMINAL_IPC_CHANNELS.SNAPSHOT, async (event, terminalId: string) => {
    await assertMainTerminalRenderer(event.sender.id)
    return getTerminalSnapshot(terminalId)
  })

  // ===== 运行时相关 =====

  // 获取运行时状态
  ipcMain.handle(
    IPC_CHANNELS.GET_RUNTIME_STATUS,
    async (): Promise<RuntimeStatus | null> => {
      return getRuntimeStatus()
    }
  )

  // 重新初始化运行时（用户安装完 Git/Node 后触发，Windows 场景常用）
  ipcMain.handle(
    IPC_CHANNELS.REINIT_RUNTIME,
    async (): Promise<RuntimeStatus> => {
      return reinitializeRuntime()
    }
  )

  // 获取指定目录的 Git 仓库状态
  ipcMain.handle(
    IPC_CHANNELS.GET_GIT_REPO_STATUS,
    async (_, dirPath: string): Promise<GitRepoStatus | null> => {
      if (!dirPath || typeof dirPath !== 'string') {
        console.warn('[IPC] git:get-repo-status 收到无效的目录路径')
        return null
      }

      return getGitRepoStatus(dirPath)
    }
  )

  // 获取未暂存的变更文件列表
  ipcMain.handle(
    IPC_CHANNELS.GET_UNSTAGED_CHANGES,
    async (_, dirPath: string, sessionPath?: string, workspaceFilesPath?: string, extraPaths?: string[], sessionId?: string) => {
      if (!dirPath || typeof dirPath !== 'string') {
        console.warn('[IPC] git:get-unstaged-changes 收到无效的目录路径')
        return { isGitRepo: false, files: [], untrackedFiles: [], gitRootNames: [] }
      }
      const access = normalizeFileAccessOptions({ sessionId })
      if (!ensurePathAllowed(dirPath, access)) {
        return { isGitRepo: false, files: [], untrackedFiles: [], gitRootNames: [] }
      }
      const allowedSessionPath = sessionPath && isPathAllowed(sessionPath, access) ? sessionPath : undefined
      const allowedWorkspaceFilesPath = workspaceFilesPath && isPathAllowed(workspaceFilesPath, access) ? workspaceFilesPath : undefined
      const allowedExtraPaths = extraPaths?.filter((p) => isPathAllowed(p, access))
      return getUnstagedChanges(dirPath, allowedSessionPath, allowedWorkspaceFilesPath, allowedExtraPaths)
    }
  )

  // 获取单个文件的 diff
  ipcMain.handle(
    IPC_CHANNELS.GET_FILE_DIFF,
    async (_, input: GetFileDiffInput) => {
      const { dirPath, filePath, gitRoot, sessionId } = input
      if (!dirPath || !filePath || typeof dirPath !== 'string' || typeof filePath !== 'string') {
        console.warn('[IPC] git:get-file-diff 收到无效参数')
        return ''
      }
      const access = normalizeFileAccessOptions({ sessionId })
      if (!ensurePathAllowed(dirPath, access) || (gitRoot && !ensurePathAllowed(gitRoot, access))) return ''
      return getFileDiff(dirPath, filePath, gitRoot)
    }
  )

  // 获取未追踪文件内容
  ipcMain.handle(
    IPC_CHANNELS.GET_UNTRACKED_CONTENT,
    async (_, input: GetFileDiffInput) => {
      const { dirPath, filePath, gitRoot, sessionId } = input
      if (!dirPath || !filePath || typeof dirPath !== 'string' || typeof filePath !== 'string') {
        console.warn('[IPC] git:get-untracked-content 收到无效参数')
        return ''
      }
      const access = normalizeFileAccessOptions({ sessionId })
      if (!ensurePathAllowed(dirPath, access) || (gitRoot && !ensurePathAllowed(gitRoot, access))) return ''
      return getUntrackedContent(dirPath, filePath, gitRoot)
    }
  )

  // 还原文件变更
  ipcMain.handle(
    IPC_CHANNELS.REVERT_FILE,
    async (_, input: RevertFileInput) => {
      const { dirPath, filePath, gitRoot, sessionId } = input
      if (!dirPath || !filePath || typeof dirPath !== 'string' || typeof filePath !== 'string') {
        console.warn('[IPC] git:revert-file 收到无效参数')
        return
      }
      const access = normalizeFileAccessOptions({ sessionId })
      if (!ensurePathAllowed(dirPath, access) || (gitRoot && !ensurePathAllowed(gitRoot, access))) return
      await revertFile(dirPath, filePath, gitRoot)
    }
  )

  // 获取文件新旧版本内容
  ipcMain.handle(
    IPC_CHANNELS.GET_DIFF_CONTENTS,
    async (_, input: GetFileDiffInput) => {
      const { dirPath, filePath, gitRoot, sessionId } = input
      if (!dirPath || !filePath || typeof dirPath !== 'string' || typeof filePath !== 'string') {
        console.warn('[IPC] git:get-diff-contents 收到无效参数')
        return null
      }
      const access = normalizeFileAccessOptions({ sessionId })
      if (!ensurePathAllowed(dirPath, access) || (gitRoot && !ensurePathAllowed(gitRoot, access))) return null
      return getDiffContents(dirPath, filePath, gitRoot)
    }
  )

  // 打开独立预览窗口
  ipcMain.handle(
    IPC_CHANNELS.OPEN_DETACHED_PREVIEW,
    async (event, input: DetachedPreviewWindowInput): Promise<string | null> => {
      if (!input || typeof input.sessionId !== 'string' || typeof input.filePath !== 'string' || typeof input.dirPath !== 'string') {
        console.warn('[IPC] preview:open-detached 收到无效参数')
        return null
      }
      const { openDetachedPreviewWindow } = await import('./lib/detached-preview-window')
      const sourceWindow = BrowserWindow.fromWebContents(event.sender)
      return openDetachedPreviewWindow(input, sourceWindow)
    }
  )

  // 获取独立预览窗口数据
  ipcMain.handle(
    IPC_CHANNELS.GET_DETACHED_PREVIEW_DATA,
    async (_, previewId: string) => {
      if (!previewId || typeof previewId !== 'string') return null
      const { getDetachedPreviewWindowData } = await import('./lib/detached-preview-window')
      return getDetachedPreviewWindowData(previewId)
    }
  )

  // 截图导出
  ipcMain.handle(
    IPC_CHANNELS.SCREENSHOT_CAPTURE,
    async (_, input: { html: string; isDark: boolean; width?: number; mode: 'clipboard' | 'file'; css?: string; themeClass?: string }) => {
      const { captureScreenshot } = await import('./lib/screenshot-service')
      return captureScreenshot(input)
    }
  )

  // 在系统默认浏览器中打开外部链接
  ipcMain.handle(
    IPC_CHANNELS.OPEN_EXTERNAL,
    async (_, url: string): Promise<void> => {
      if (!url || typeof url !== 'string') {
        console.warn('[IPC] shell:open-external 收到无效的 URL')
        return
      }
      // 仅允许 http/https 协议，防止安全风险
      if (!url.startsWith('http://') && !url.startsWith('https://')) {
        console.warn('[IPC] shell:open-external 仅支持 http/https 协议:', url)
        return
      }
      await shell.openExternal(url)
    }
  )

  // 用系统默认应用打开任意文件（appName 需在 KNOWN_EDITORS 白名单内）
  ipcMain.handle(
    IPC_CHANNELS.SYSTEM_OPEN_FILE,
    async (_, filePath: string, appName?: string, access?: FileAccessOptions | string[]): Promise<void> => {
      const { resolve } = await import('node:path')
      const absPath = resolve(filePath)
      const options = normalizeFileAccessOptions(access)
      if (!isPathAllowed(absPath, options)) {
        console.warn('[IPC] shell:system-open-file 拒绝越界路径:', absPath)
        return
      }
      if (process.platform === 'darwin') {
        const { spawnSync } = await import('node:child_process')
        if (appName) {
          if (!KNOWN_OPEN_WITH_APPS.includes(appName)) {
            console.warn('[IPC] shell:system-open-file 拒绝未知应用:', appName)
            return
          }
          spawnSync('open', ['-a', appName, absPath], { timeout: 5000 })
        } else {
          spawnSync('open', [absPath], { timeout: 5000 })
        }
      } else {
        await shell.openPath(absPath)
      }
    }
  )

  // 扫描系统中的编辑器与浏览器应用（仅 macOS）
  ipcMain.handle(
    IPC_CHANNELS.SCAN_EDITORS,
    async (): Promise<import('@gravitas/shared').EditorApp[]> => {
      if (process.platform !== 'darwin') return []
      const { existsSync } = await import('node:fs')
      const { homedir } = await import('node:os')
      const home = homedir()

      const candidates: Array<{ name: string; kind: 'editor' | 'browser' }> = [
        ...KNOWN_EDITORS.map((name) => ({ name, kind: 'editor' as const })),
        ...KNOWN_BROWSERS.map((name) => ({ name, kind: 'browser' as const })),
      ]

      return candidates
        .map((candidate) => {
          const paths = resolveAppSearchPaths(candidate.name, home)
          return { ...candidate, path: paths.find((p) => existsSync(p)) }
        })
        .filter((candidate): candidate is { name: string; kind: 'editor' | 'browser'; path: string } => Boolean(candidate.path))
        .map((candidate) => ({ name: candidate.name, path: candidate.path, kind: candidate.kind }))
    }
  )

  // ===== 渠道管理相关 =====

  // 获取所有渠道（apiKey 保持加密态）
  ipcMain.handle(
    CHANNEL_IPC_CHANNELS.LIST,
    async (): Promise<Channel[]> => {
      return listChannels()
    }
  )

  // 创建渠道
  ipcMain.handle(
    CHANNEL_IPC_CHANNELS.CREATE,
    async (_, input: ChannelCreateInput): Promise<Channel> => {
      return createChannel(input)
    }
  )

  // 更新渠道
  ipcMain.handle(
    CHANNEL_IPC_CHANNELS.UPDATE,
    async (_, id: string, input: ChannelUpdateInput): Promise<Channel> => {
      return updateChannel(id, input)
    }
  )

  // 删除渠道
  ipcMain.handle(
    CHANNEL_IPC_CHANNELS.DELETE,
    async (_, id: string): Promise<void> => {
      return deleteChannel(id)
    }
  )

  // 解密 API Key（仅在用户查看时调用）
  ipcMain.handle(
    CHANNEL_IPC_CHANNELS.DECRYPT_KEY,
    async (_, channelId: string): Promise<string> => {
      return decryptApiKey(channelId)
    }
  )

  // 测试渠道连接
  ipcMain.handle(
    CHANNEL_IPC_CHANNELS.TEST,
    async (_, channelId: string): Promise<ChannelTestResult> => {
      return testChannel(channelId)
    }
  )

  // 直接测试连接（无需已保存渠道，传入明文凭证）
  ipcMain.handle(
    CHANNEL_IPC_CHANNELS.TEST_DIRECT,
    async (_, input: FetchModelsInput): Promise<ChannelTestResult> => {
      return testChannelDirect(input)
    }
  )

  // 从供应商拉取可用模型列表（直接传入凭证，无需已保存渠道）
  ipcMain.handle(
    CHANNEL_IPC_CHANNELS.FETCH_MODELS,
    async (_, input: FetchModelsInput): Promise<FetchModelsResult> => {
      return fetchModels(input)
    }
  )

  // ===== 渠道订阅 Plan 额度 =====

  // 查询渠道订阅 Plan 额度（DeepSeek 余额 / Kimi For Coding / GitHub Copilot 窗口）
  ipcMain.handle(
    CHANNEL_IPC_CHANNELS.GET_PLAN_QUOTA,
    async (_, channelId: string): Promise<ChannelPlanQuotaResult> => {
      return getChannelPlanQuota(channelId)
    }
  )

  // GitHub Copilot 设备流 OAuth 登录（凭据以 JSON 存入 Channel.apiKey，safeStorage 加密）
  ipcMain.handle(
    CHANNEL_IPC_CHANNELS.LOGIN_GITHUB_COPILOT,
    async (event): Promise<string> => {
      // 设备码通过 webContents 事件推送（contextBridge 不允许跨进程传函数）
      const sender = event.sender
      const credentials = await loginGithubCopilotOAuth({
        onDeviceCode: (deviceCode) => {
          sender.send(CHANNEL_IPC_CHANNELS.LOGIN_GITHUB_COPILOT, { type: 'device_code', deviceCode })
        },
      })
      return serializeGithubCopilotCredentials(credentials)
    }
  )

  // 取消进行中的 GitHub Copilot OAuth 登录
  ipcMain.handle(CHANNEL_IPC_CHANNELS.CANCEL_GITHUB_COPILOT_LOGIN, () => {
    cancelGithubCopilotOAuthLogin()
  })

  // ChatGPT (Codex) OAuth 登录（浏览器 :1455 回调或设备码；凭据 JSON 存入 Channel.apiKey）
  ipcMain.handle(
    CHANNEL_IPC_CHANNELS.LOGIN_OPENAI_CODEX,
    async (event): Promise<string> => {
      // 设备码/授权 URL 通过 webContents 事件推送（contextBridge 不允许跨进程传函数）
      const sender = event.sender
      const credentials = await loginCodexOAuth({
        onDeviceCode: (deviceCode) => {
          sender.send(CHANNEL_IPC_CHANNELS.LOGIN_OPENAI_CODEX, { type: 'device_code', deviceCode })
        },
        onAuthUrl: (url) => {
          sender.send(CHANNEL_IPC_CHANNELS.LOGIN_OPENAI_CODEX, { type: 'auth_url', url })
        },
      })
      return serializeCodexCredentials(credentials)
    }
  )

  // 取消进行中的 ChatGPT (Codex) OAuth 登录
  ipcMain.handle(CHANNEL_IPC_CHANNELS.CANCEL_OPENAI_CODEX_LOGIN, () => {
    cancelCodexOAuthLogin()
  })

  // ===== 对话管理相关 =====

  // 获取对话列表
  ipcMain.handle(
    CHAT_IPC_CHANNELS.LIST_CONVERSATIONS,
    async (): Promise<ConversationMeta[]> => {
      return listConversations()
    }
  )

  // 创建对话
  ipcMain.handle(
    CHAT_IPC_CHANNELS.CREATE_CONVERSATION,
    async (_, title?: string, modelId?: string, channelId?: string): Promise<ConversationMeta> => {
      return createConversation(title, modelId, channelId)
    }
  )

  // 获取对话消息
  ipcMain.handle(
    CHAT_IPC_CHANNELS.GET_MESSAGES,
    async (_, id: string): Promise<ChatMessage[]> => {
      return getConversationMessages(id)
    }
  )

  // 获取对话最近 N 条消息（分页加载）
  ipcMain.handle(
    CHAT_IPC_CHANNELS.GET_RECENT_MESSAGES,
    async (_, id: string, limit: number): Promise<RecentMessagesResult> => {
      return getRecentMessages(id, limit)
    }
  )

  // 更新对话标题
  ipcMain.handle(
    CHAT_IPC_CHANNELS.UPDATE_TITLE,
    async (_, id: string, title: string, expectedTitle?: string): Promise<ConversationMeta> => {
      if (expectedTitle !== undefined) {
        const current = listConversations().find((conversation) => conversation.id === id)
        if (current && current.title !== expectedTitle) return current
      }
      return updateConversationMeta(id, { title })
    }
  )

  // 更新对话使用的模型/渠道
  ipcMain.handle(
    CHAT_IPC_CHANNELS.UPDATE_MODEL,
    async (_, id: string, modelId: string, channelId: string): Promise<ConversationMeta> => {
      return updateConversationMeta(id, { modelId, channelId })
    }
  )

  // 删除对话
  ipcMain.handle(
    CHAT_IPC_CHANNELS.DELETE_CONVERSATION,
    async (_, id: string): Promise<void> => {
      return deleteConversation(id)
    }
  )

  // 切换对话置顶状态
  ipcMain.handle(
    CHAT_IPC_CHANNELS.TOGGLE_PIN,
    async (_, id: string): Promise<ConversationMeta> => {
      const conversations = listConversations()
      const current = conversations.find((c) => c.id === id)
      if (!current) throw new Error(`对话不存在: ${id}`)
      const newPinned = !current.pinned
      // 置顶时自动取消归档
      const updates: Partial<ConversationMeta> = { pinned: newPinned }
      if (newPinned && current.archived) {
        updates.archived = false
      }
      return updateConversationMeta(id, updates)
    }
  )

  // 切换对话归档状态
  ipcMain.handle(
    CHAT_IPC_CHANNELS.TOGGLE_ARCHIVE,
    async (_, id: string): Promise<ConversationMeta> => {
      const conversations = listConversations()
      const current = conversations.find((c) => c.id === id)
      if (!current) throw new Error(`对话不存在: ${id}`)
      const newArchived = !current.archived
      // 归档时自动取消置顶
      const updates: Partial<ConversationMeta> = { archived: newArchived }
      if (newArchived && current.pinned) {
        updates.pinned = false
      }
      return updateConversationMeta(id, updates)
    }
  )

  // 搜索对话消息内容
  ipcMain.handle(
    CHAT_IPC_CHANNELS.SEARCH_MESSAGES,
    async (_, query: string) => {
      return searchConversationMessages(query)
    }
  )

  // 获取教程内容
  ipcMain.handle(
    CHAT_IPC_CHANNELS.GET_TUTORIAL_CONTENT,
    async (): Promise<string | null> => {
      return getTutorialContent()
    }
  )

  // 创建欢迎对话（含教程附件）
  ipcMain.handle(
    CHAT_IPC_CHANNELS.CREATE_WELCOME_CONVERSATION,
    async (): Promise<ConversationMeta | null> => {
      return createWelcomeConversation()
    }
  )

  // 发送消息（触发 AI 流式响应）
  // 注意：通过 event.sender 获取 webContents 用于推送流式事件
  ipcMain.handle(
    CHAT_IPC_CHANNELS.SEND_MESSAGE,
    async (event, input: ChatSendInput): Promise<void> => {
      await sendMessage(input, event.sender)
    }
  )

  // 中止生成
  ipcMain.handle(
    CHAT_IPC_CHANNELS.STOP_GENERATION,
    async (_, conversationId: string): Promise<void> => {
      stopGeneration(conversationId)
    }
  )

  // 立即执行排队的消息（打断当前生成，插队执行）
  ipcMain.handle(
    CHAT_IPC_CHANNELS.EXECUTE_QUEUED,
    async (_: unknown, payload: { conversationId: string; queueId: string }): Promise<boolean> => {
      return executeQueuedMessage(payload.conversationId, payload.queueId)
    }
  )

  // 撤回排队中的消息
  ipcMain.handle(
    CHAT_IPC_CHANNELS.WITHDRAW_QUEUED,
    async (_: unknown, payload: { conversationId: string; queueId: string }): Promise<boolean> => {
      return withdrawQueuedMessage(payload.conversationId, payload.queueId)
    }
  )

  // 删除消息
  ipcMain.handle(
    CHAT_IPC_CHANNELS.DELETE_MESSAGE,
    async (_, conversationId: string, messageId: string): Promise<ChatMessage[]> => {
      return deleteMessage(conversationId, messageId)
    }
  )

  // 从指定消息开始截断（包含该消息）
  ipcMain.handle(
    CHAT_IPC_CHANNELS.TRUNCATE_MESSAGES_FROM,
    async (
      _,
      conversationId: string,
      messageId: string,
      preserveFirstMessageAttachments?: boolean,
    ): Promise<ChatMessage[]> => {
      return truncateMessagesFrom(
        conversationId,
        messageId,
        preserveFirstMessageAttachments ?? false,
      )
    }
  )

  // 更新上下文分隔线
  ipcMain.handle(
    CHAT_IPC_CHANNELS.UPDATE_CONTEXT_DIVIDERS,
    async (_, conversationId: string, dividers: string[]): Promise<ConversationMeta> => {
      return updateContextDividers(conversationId, dividers)
    }
  )

  // 生成对话标题
  ipcMain.handle(
    CHAT_IPC_CHANNELS.GENERATE_TITLE,
    async (_, input: GenerateTitleInput): Promise<string | null> => {
      return generateTitle(input)
    }
  )

  // ===== 附件管理相关 =====

  // 保存附件到本地
  ipcMain.handle(
    CHAT_IPC_CHANNELS.SAVE_ATTACHMENT,
    async (_, input: AttachmentSaveInput): Promise<AttachmentSaveResult> => {
      return saveAttachment(input)
    }
  )

  // 读取附件（返回 base64）
  ipcMain.handle(
    CHAT_IPC_CHANNELS.READ_ATTACHMENT,
    async (_, localPath: string): Promise<string> => {
      return readAttachmentAsBase64(localPath)
    }
  )

  // 另存图片到用户选择的位置（原生 Save As 对话框）
  ipcMain.handle(
    CHAT_IPC_CHANNELS.SAVE_IMAGE_AS,
    async (event, localPath: string, defaultFilename: string): Promise<boolean> => {
      const { dialog, BrowserWindow } = await import('electron')
      const { writeFileSync } = await import('node:fs')
      const { extname: pathExtname } = await import('node:path')

      const win = BrowserWindow.fromWebContents(event.sender)
      const ext = pathExtname(defaultFilename).replace('.', '').toLowerCase()
      const filterMap: Record<string, string> = { jpg: 'JPEG', jpeg: 'JPEG', png: 'PNG', gif: 'GIF', webp: 'WebP', bmp: 'BMP' }
      const filterName = filterMap[ext] ?? 'Image'

      const result = await dialog.showSaveDialog(win ?? BrowserWindow.getFocusedWindow()!, {
        defaultPath: defaultFilename,
        filters: [
          { name: `${filterName} 图片`, extensions: [ext || 'png'] },
          { name: '所有文件', extensions: ['*'] },
        ],
      })

      if (result.canceled || !result.filePath) return false

      const base64 = readAttachmentAsBase64(localPath)
      writeFileSync(result.filePath, Buffer.from(base64, 'base64'))
      return true
    }
  )

  // 保存应用内置资源文件到用户选择的位置（原生 Save As 对话框）
  ipcMain.handle(
    CHAT_IPC_CHANNELS.SAVE_RESOURCE_FILE_AS,
    async (event, resourceRelativePath: string, defaultFilename: string): Promise<boolean> => {
      const { dialog, BrowserWindow } = await import('electron')
      const { writeFileSync, readFileSync, existsSync } = await import('node:fs')
      const { join, normalize, sep, extname: pathExtname } = await import('node:path')

      // 解析到应用内置 resources 目录（dev 用 __dirname/resources，prod 用 process.resourcesPath）
      const resourcesDir = normalize(getBundledResourcesDir())
      const fullPath = normalize(join(resourcesDir, resourceRelativePath))

      // 安全校验：防止路径穿越（追加 sep 防止 resources-evil 绕过）
      if (!fullPath.startsWith(resourcesDir + sep)) {
        throw new Error('Path traversal not allowed')
      }
      if (!existsSync(fullPath)) {
        throw new Error(`Resource not found: ${resourceRelativePath}`)
      }

      const win = BrowserWindow.fromWebContents(event.sender)
      const ext = pathExtname(defaultFilename).replace('.', '').toLowerCase()
      const filterMap: Record<string, string> = { jpg: 'JPEG', jpeg: 'JPEG', png: 'PNG', gif: 'GIF', webp: 'WebP' }
      const filterName = filterMap[ext] ?? 'Image'

      const result = await dialog.showSaveDialog(win ?? BrowserWindow.getFocusedWindow()!, {
        defaultPath: defaultFilename,
        filters: [
          { name: `${filterName} 图片`, extensions: [ext || 'png'] },
          { name: '所有文件', extensions: ['*'] },
        ],
      })

      if (result.canceled || !result.filePath) return false

      writeFileSync(result.filePath, readFileSync(fullPath))
      return true
    }
  )

  // 删除附件
  ipcMain.handle(
    CHAT_IPC_CHANNELS.DELETE_ATTACHMENT,
    async (_, localPath: string): Promise<void> => {
      deleteAttachment(localPath)
    }
  )

  // 打开文件选择对话框
  ipcMain.handle(
    CHAT_IPC_CHANNELS.OPEN_FILE_DIALOG,
    async (): Promise<FileDialogResult> => {
      return openFileDialog()
    }
  )

  // 提取附件文档的文本内容
  ipcMain.handle(
    CHAT_IPC_CHANNELS.EXTRACT_ATTACHMENT_TEXT,
    async (_, localPath: string): Promise<string> => {
      return extractTextFromAttachment(localPath)
    }
  )

  // ===== 用户档案相关 =====

  // 获取用户档案
  ipcMain.handle(
    USER_PROFILE_IPC_CHANNELS.GET,
    async (): Promise<UserProfile> => {
      return getUserProfile()
    }
  )

  // 更新用户档案
  ipcMain.handle(
    USER_PROFILE_IPC_CHANNELS.UPDATE,
    async (_, updates: Partial<UserProfile>): Promise<UserProfile> => {
      return updateUserProfile(updates)
    }
  )

  // ===== 应用设置相关 =====

  // TypeSafe 判断服务：密钥仅由主进程接收和解密，renderer 只能读取脱敏状态。
  ipcMain.handle(
    TYPESAFE_JUDGMENT_IPC_CHANNELS.GET_SETTINGS,
    async (): Promise<TypeSafeJudgmentSettings> => getTypeSafeJudgmentSettings(),
  )
  ipcMain.handle(
    TYPESAFE_JUDGMENT_IPC_CHANNELS.UPDATE_SETTINGS,
    async (_event, input: unknown): Promise<TypeSafeJudgmentSettings> => (
      updateTypeSafeJudgmentSettings(validateTypeSafeSettingsInput(input))
    ),
  )
  ipcMain.handle(
    TYPESAFE_JUDGMENT_IPC_CHANNELS.CLEAR_API_KEY,
    async (): Promise<TypeSafeJudgmentSettings> => clearTypeSafeApiKey(),
  )
  ipcMain.handle(
    TYPESAFE_JUDGMENT_IPC_CHANNELS.TEST_CONNECTION,
    async (): Promise<TypeSafeConnectionTestResult> => testTypeSafeConnection(),
  )
  ipcMain.handle(
    TYPESAFE_JUDGMENT_IPC_CHANNELS.RECORD_FEEDBACK,
    async (_event, feedback: unknown): Promise<void> => {
      recordTypeSafeRecommendationFeedback(validateTypeSafeFeedback(feedback))
    },
  )

  // ===== Companion 远程访问（手机浏览器） =====

  /** 本机局域网地址提示（用于设置页展示手机访问 URL） */
  function resolveCompanionLanUrl(port: number): string | undefined {
    try {
      const interfaces = networkInterfaces()
      for (const list of Object.values(interfaces)) {
        for (const info of list ?? []) {
          if (info.family === 'IPv4' && !info.internal && /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(info.address)) {
            return `http://${info.address}:${port}/companion`
          }
        }
      }
    } catch {
      /* 忽略 */
    }
    return undefined
  }

  ipcMain.handle(COMPANION_IPC_CHANNELS.GENERATE_PAIRING_CODE, () => {
    if (!getSettings().companionServer?.enabled) {
      throw new Error('Companion 远程访问未启用')
    }
    return generatePairingCode()
  })

  ipcMain.handle(COMPANION_IPC_CHANNELS.GET_STATUS, async () => {
    const status = getCompanionStatus()
    const lanUrl = status.running ? resolveCompanionLanUrl(status.port) : undefined
    // 二维码在主进程生成（qrcode 为既有依赖），渲染层直接展示 dataURL
    const qrDataUrl = lanUrl
      ? await (await import('qrcode')).default.toDataURL(lanUrl, { width: 280, margin: 2, errorCorrectionLevel: 'M' })
      : undefined
    return { ...status, lanUrl, qrDataUrl }
  })

  // 设置变更时联动启停（开关切换无需重启应用）
  let companionServerDesired = APP_AUTOMATIC_SIDE_EFFECTS && (getSettings().companionServer?.enabled ?? false)
  onSettingsChange((settings) => {
    const desired = APP_AUTOMATIC_SIDE_EFFECTS && (settings.companionServer?.enabled ?? false)
    if (desired === companionServerDesired) return
    companionServerDesired = desired
    if (desired) {
      void safeStartCompanionServer()
    } else {
      void import('./lib/companion-server').then(({ stopCompanionServer }) => stopCompanionServer())
    }
  })

  // 获取应用设置
  ipcMain.handle(
    SETTINGS_IPC_CHANNELS.GET,
    async (): Promise<AppSettings> => {
      const settings = getSettings()
      // 门禁生效模块每次读取时计算，不落盘：它是派生结论，不是用户配置。
      // 渲染层据此决定入口是否展示，避免自己再维护一份发布状态导致漂移。
      return {
        ...settings,
        effectiveDevModules: resolveEffectiveModules({
          devEnabled: settings.enabledDevModules,
          isPackaged: app.isPackaged,
          channel: APP_CHANNEL,
        }),
        // 全能力调试放开同样是每次读取时计算的派生结论，不落盘。
        capabilitiesUnlocked: isDevUnlockEnabled({ isPackaged: app.isPackaged }),
      }
    }
  )

  // 更新应用设置
  ipcMain.handle(
    SETTINGS_IPC_CHANNELS.UPDATE,
    async (event, updates: Partial<AppSettings>): Promise<AppSettings> => {
      const result = await updateSettings(updates)

      // 营销订阅变化时，重新分发营销 skills 到所有工作区（下次会话生效）
      if (updates.marketingCapabilities !== undefined || updates.newMediaCapabilities !== undefined) {
        try {
          const { syncMarketingSkillsForAllWorkspaces } = await import('./lib/marketing-skills-sync')
          syncMarketingSkillsForAllWorkspaces()
        } catch (err) {
          console.warn('[IPC] 领域能力变更后同步 skills 失败:', err)
        }
      }

      // 领域订阅变化时，重新安装已启用领域包的随包 Workflow 模板
      if (updates.marketingCapabilities !== undefined || updates.domainCapabilities !== undefined) {
        try {
          const { ensureDomainWorkflowsForAllWorkspaces } = await import('./lib/domain-workflow-installer')
          ensureDomainWorkflowsForAllWorkspaces()
        } catch (err) {
          console.warn('[IPC] 领域订阅变更后安装领域工作流失败:', err)
        }
      }

      // 主题相关设置变化时，广播给所有窗口（跨窗口同步，如 Quick Task 面板）
      if (updates.themeMode !== undefined || updates.themeStyle !== undefined) {
        const payload = { themeMode: result.themeMode, themeStyle: result.themeStyle }
        BrowserWindow.getAllWindows().forEach((win) => {
          // 跳过发起者窗口，避免重复应用
          if (win.webContents.id !== event.sender.id) {
            win.webContents.send(SETTINGS_IPC_CHANNELS.ON_THEME_SETTINGS_CHANGED, payload)
          }
        })
      }

      return result
    }
  )

  // 同步更新应用设置（用于 beforeunload 场景）
  ipcMain.on(
    SETTINGS_IPC_CHANNELS.UPDATE_SYNC,
    (event, updates: Partial<AppSettings>) => {
      try {
        updateSettings(updates)
        event.returnValue = true
      } catch {
        event.returnValue = false
      }
    }
  )

  // ===== 订阅与权益相关 =====

  // 地址在每次请求时解析，这样用户在设置中修改后无需重启应用即可生效
  const createSubscriptionClient = async () => {
    const { SubscriptionApiClient } = await import('./lib/subscription/subscription-api-client')
    const { resolveSubscriptionServiceUrl } = await import('./lib/subscription/subscription-endpoint')
    const baseUrl = resolveSubscriptionServiceUrl()
    if (!baseUrl) {
      throw new Error('订阅服务地址未配置，请在设置中填写服务地址')
    }
    return new SubscriptionApiClient({ baseUrl })
  }

  // 使用真实实现，不再注入空壳。
  // 此前的空壳 load() 永远返回 undefined，导致令牌不落盘、
  // access token 无法续期、下单时必然报「未登录」。
  const { SubscriptionAuthService } = await import('./lib/subscription/subscription-auth-service')
  const { EntitlementCache } = await import('./lib/subscription/entitlement-cache')
  const { EntitlementService } = await import('./lib/subscription/entitlement-service')

  const subscriptionAuthService = new SubscriptionAuthService()
  const entitlementCache = new EntitlementCache()

  // 权益签名公钥：有则严格验签，无则拒绝接受任何已签名快照（开发签名除外）。
  // 这是防「改本地 JSON 白嫖」的关键。
  const entitlementPublicKeyPem = process.env.GRAVITAS_SUBSCRIPTION_ENTITLEMENT_PUBLIC_KEY_PEM ?? ''
  const entitlementService = new EntitlementService(
    // 传入轻量代理：每次调用时解析地址并构造客户端，避免地址变更后仍用旧实例
    {
      requestEmailOtp: async (input) => (await createSubscriptionClient()).requestEmailOtp(input),
      verifyEmailOtp: async (input) => (await createSubscriptionClient()).verifyEmailOtp(input),
      startOAuth: async (provider) => (await createSubscriptionClient()).startOAuth(provider),
      completeOAuth: async (input) => (await createSubscriptionClient()).completeOAuth(input),
      refresh: async (token) => (await createSubscriptionClient()).refresh(token),
      logout: async (token) => (await createSubscriptionClient()).logout(token),
      getEntitlements: async (token) => (await createSubscriptionClient()).getEntitlements(token),
      createCheckout: async (token, input) => (await createSubscriptionClient()).createCheckout(token, input),
      getOrder: async (token, orderId) => (await createSubscriptionClient()).getOrder(token, orderId),
      syncOrder: async (token, orderId) => (await createSubscriptionClient()).syncOrder(token, orderId),
    } as import('./lib/subscription/subscription-api-client').SubscriptionApiClient,
    subscriptionAuthService,
    entitlementCache,
    {
      entitlementPublicKeyPem,
      // 仅开发环境接受 dev 签名；打包后必须提供公钥
      allowDevSignature: !app.isPackaged,
    },
  )

  // 返回值统一剥掉 canUse：它是函数，结构化克隆会直接报错，导致渲染层拿不到状态。
  const { toSubscriptionStateView } = await import('./lib/subscription/entitlement-service')

  ipcMain.handle(
    SUBSCRIPTION_IPC_CHANNELS.GET_STATE,
    async () => toSubscriptionStateView(entitlementService.getState())
  )

  ipcMain.handle(
    SUBSCRIPTION_IPC_CHANNELS.REQUEST_EMAIL_CODE,
    async (_event, input: { email: string }) => entitlementService.requestEmailOtp(input)
  )

  ipcMain.handle(
    SUBSCRIPTION_IPC_CHANNELS.VERIFY_EMAIL_CODE,
    async (_event, input: { email: string; code: string; deviceId?: string }) =>
      toSubscriptionStateView(await entitlementService.verifyEmailOtp(input))
  )

  ipcMain.handle(
    SUBSCRIPTION_IPC_CHANNELS.START_OAUTH,
    async (_event, provider: 'github' | 'google') => entitleServiceStartOAuth(provider)
  )

  async function entitleServiceStartOAuth(provider: 'github' | 'google') {
    const client = await createSubscriptionClient()
    return client.startOAuth(provider)
  }

  ipcMain.handle(
    SUBSCRIPTION_IPC_CHANNELS.COMPLETE_OAUTH,
    async (_event, input: { provider: 'github' | 'google'; code: string; state: string; deviceId?: string }) =>
      toSubscriptionStateView(await entitlementService.completeOAuthLogin(input))
  )

  ipcMain.handle(
    SUBSCRIPTION_IPC_CHANNELS.LOGOUT,
    async () => entitlementService.logout()
  )

  ipcMain.handle(
    SUBSCRIPTION_IPC_CHANNELS.REFRESH,
    async () => toSubscriptionStateView(await entitlementService.refresh())
  )

  ipcMain.handle(
    SUBSCRIPTION_IPC_CHANNELS.GET_ENDPOINT,
    async () => {
      const { resolveSubscriptionServiceUrl } = await import('./lib/subscription/subscription-endpoint')
      return { url: resolveSubscriptionServiceUrl() ?? null }
    }
  )

  ipcMain.handle(
    SUBSCRIPTION_IPC_CHANNELS.SET_ENDPOINT,
    async (_event, url: string) => {
      const { setUserSubscriptionUrl, resolveSubscriptionServiceUrl } = await import(
        './lib/subscription/subscription-endpoint'
      )
      setUserSubscriptionUrl(url)
      return { url: resolveSubscriptionServiceUrl() ?? null }
    }
  )

  ipcMain.handle(
    SUBSCRIPTION_IPC_CHANNELS.CREATE_CHECKOUT,
    async (_event, input: { planId: string; provider: string; period: string }) => {
      const tokens = subscriptionAuthService.load()
      if (!tokens) throw new Error('未登录')
      const client = await createSubscriptionClient()
      return client.createCheckout(tokens.accessToken, input)
    }
  )

  ipcMain.handle(
    SUBSCRIPTION_IPC_CHANNELS.GET_ORDER,
    async (_event, orderId: string) => {
      const tokens = subscriptionAuthService.load()
      if (!tokens) throw new Error('未登录')
      const client = await createSubscriptionClient()
      return client.getOrder(tokens.accessToken, orderId)
    }
  )

  ipcMain.handle(
    SUBSCRIPTION_IPC_CHANNELS.SYNC_ORDER,
    async (_event, orderId: string) => {
      const tokens = subscriptionAuthService.load()
      if (!tokens) throw new Error('未登录')
      const client = await createSubscriptionClient()
      return client.syncOrder(tokens.accessToken, orderId)
    }
  )

  // 获取系统主题（是否深色模式）
  ipcMain.handle(
    SETTINGS_IPC_CHANNELS.GET_SYSTEM_THEME,
    async (): Promise<boolean> => {
      return nativeTheme.shouldUseDarkColors
    }
  )

  // 监听系统主题变化，推送给所有渲染进程窗口
  nativeTheme.on('updated', () => {
    const isDark = nativeTheme.shouldUseDarkColors
    console.log(`[设置] 系统主题变化: ${isDark ? '深色' : '浅色'}`)
    BrowserWindow.getAllWindows().forEach((win) => {
      win.webContents.send(SETTINGS_IPC_CHANNELS.ON_SYSTEM_THEME_CHANGED, isDark)
    })
  })

  // ===== Scratch Pad 持久化 =====

  // 从磁盘加载 scratch-pad.md
  ipcMain.handle(
    SCRATCH_PAD_IPC_CHANNELS.LOAD,
    () => readScratchPad(getScratchPadPath())
  )

  // 异步保存 scratch-pad.md
  ipcMain.handle(
    SCRATCH_PAD_IPC_CHANNELS.SAVE,
    async (_, content: string): Promise<boolean> => {
      const path = getScratchPadPath()
      try {
        writeScratchPad(path, content)
        return true
      } catch (err) {
        console.error('[ScratchPad] 保存失败:', err)
        return false
      }
    }
  )

  // 同步保存 scratch-pad.md（beforeunload 场景）
  ipcMain.on(
    SCRATCH_PAD_IPC_CHANNELS.SAVE_SYNC,
    (event, content: string) => {
      try {
        writeScratchPad(getScratchPadPath(), content)
        event.returnValue = true
      } catch (err) {
        console.error('[ScratchPad] 同步保存失败:', err)
        event.returnValue = false
      }
    }
  )

  // 导出为 Markdown 到指定目录
  ipcMain.handle(
    SCRATCH_PAD_IPC_CHANNELS.EXPORT,
    async (_, markdown: string, dirPath: string, filename: string): Promise<string> => {
      let filePath: string
      if (!filename) {
        // 完整文件路径模式（来自保存对话框）
        filePath = dirPath
        const dir = dirname(filePath)
        if (!existsSync(dir)) {
          mkdirSync(dir, { recursive: true })
        }
      } else {
        if (!existsSync(dirPath)) {
          mkdirSync(dirPath, { recursive: true })
        }
        filePath = join(dirPath, filename)
      }
      writeFileSync(filePath, markdown, 'utf-8')
      console.log('[ScratchPad] 已导出:', filePath)
      return filePath
    }
  )

  // 打开保存对话框，返回用户选择的路径
  ipcMain.handle(
    SCRATCH_PAD_IPC_CHANNELS.CHOOSE_EXPORT_PATH,
    async (_, defaultName: string): Promise<string | null> => {
      const win = BrowserWindow.getFocusedWindow()
      if (!win) return null
      const result = await dialog.showSaveDialog(win, {
        title: '导出 Scratch Pad 为 Markdown',
        defaultPath: defaultName,
        filters: [
          { name: 'Markdown', extensions: ['md'] },
          { name: '所有文件', extensions: ['*'] },
        ],
      })
      return result.canceled ? null : result.filePath
    }
  )

  // ===== 应用图标切换 =====

  ipcMain.handle(
    APP_ICON_IPC_CHANNELS.SET,
    async (_, variantId: string): Promise<boolean> => {
      try {
        // 解析图标文件路径
        const iconPath = resolveAppIconPath(variantId)
        if (!iconPath || !existsSync(iconPath)) {
          console.warn('[图标] 图标文件不存在:', iconPath)
          return false
        }

        // macOS: 设置 Dock 图标
        if (process.platform === 'darwin' && app.dock) {
          app.dock.setIcon(createDockIcon(iconPath))
        }

        // 持久化到设置
        await updateSettings({ appIconVariant: variantId })
        console.log(`[图标] 已切换到: ${variantId}`)
        return true
      } catch (error) {
        console.error('[图标] 切换失败:', error)
        return false
      }
    }
  )

  // ===== Dock/Launcher 角标 =====

  ipcMain.handle(
    DOCK_BADGE_IPC_CHANNELS.SET_COUNT,
    async (_, count: number): Promise<boolean> => {
      return setDockBadgeCount(count)
    }
  )

  // ===== 环境检测相关 =====

  // 执行环境检测
  ipcMain.handle(
    ENVIRONMENT_IPC_CHANNELS.CHECK,
    async (): Promise<EnvironmentCheckResult> => {
      const result = await checkEnvironment()
      // 自动保存检测结果到设置
      await updateSettings({
        lastEnvironmentCheck: result,
      })
      return result
    }
  )

  // ===== 第三方安装包（Git / Node.js）相关 =====

  ipcMain.handle(
    INSTALLER_IPC_CHANNELS.MANIFEST,
    async (): Promise<InstallerManifest> => {
      return fetchInstallerManifest()
    }
  )

  ipcMain.handle(
    INSTALLER_IPC_CHANNELS.DOWNLOAD,
    async (event, req: InstallerDownloadRequest): Promise<InstallerDownloadResult> => {
      const manifest = await fetchInstallerManifest()
      const source = findInstallerSource(manifest, req.id, req.arch)
      if (!source) {
        throw new Error(`未找到安装包：id=${req.id}, arch=${req.arch}`)
      }
      const window = BrowserWindow.fromWebContents(event.sender)
      if (!window) {
        throw new Error('发起下载的窗口已关闭')
      }
      const key = `${req.id}:${req.arch}`
      return downloadInstaller(source, key, window)
    }
  )

  ipcMain.handle(
    INSTALLER_IPC_CHANNELS.CANCEL,
    async (_event, key: string): Promise<boolean> => {
      return cancelInstallerDownload(key)
    }
  )

  ipcMain.handle(
    INSTALLER_IPC_CHANNELS.LAUNCH,
    async (_event, filePath: string): Promise<void> => {
      await launchInstaller(filePath)
    }
  )

  // ===== 代理配置相关 =====

  // 获取代理配置
  ipcMain.handle(
    PROXY_IPC_CHANNELS.GET_SETTINGS,
    async (): Promise<ProxyConfig> => {
      return getProxySettings()
    }
  )

  // 更新代理配置
  ipcMain.handle(
    PROXY_IPC_CHANNELS.UPDATE_SETTINGS,
    async (_, config: ProxyConfig): Promise<void> => {
      await saveProxySettings(config)
    }
  )

  // 检测系统代理
  ipcMain.handle(
    PROXY_IPC_CHANNELS.DETECT_SYSTEM,
    async (): Promise<SystemProxyDetectResult> => {
      return detectSystemProxy()
    }
  )

  // ===== Agent 会话管理相关 =====

  // 获取 Agent 会话列表
  ipcMain.handle(
    AGENT_IPC_CHANNELS.LIST_SESSIONS,
    async (): Promise<AgentSessionMeta[]> => {
      const sessions = listAgentSessions()
      // 启动所有已有附加目录的文件监听
      for (const session of sessions) {
        if (session.attachedDirectories) {
          for (const dir of session.attachedDirectories) {
            watchAttachedDirectory(dir)
          }
        }
      }
      const { listOwnerPlanningSessionProjects, hasOwnerBusinessSessionEvidence } = await import('./lib/project-owner-task-evidence')
      const planningProjects = listOwnerPlanningSessionProjects()
      return sessions.map(session => ({
        ...session,
        ownerReadOnly: hasOwnerBusinessSessionEvidence(session.id),
        ownerPlanningProjectId: planningProjects.get(session.id),
      }))
    }
  )

  // 创建 Agent 会话
  ipcMain.handle(
    AGENT_IPC_CHANNELS.CREATE_SESSION,
    async (_, title?: string, channelId?: string, workspaceId?: string, agentRuntime?: AgentRuntime): Promise<AgentSessionMeta> => {
      if (agentRuntime !== undefined && !isAgentRuntime(agentRuntime)) {
        throw new Error(`非法的 Agent runtime: ${String(agentRuntime)}`)
      }
      if (agentRuntime && isRetiredAgentRuntime(agentRuntime)) {
        throw new Error('Claude / Gravitas Runtime 已停止新建会话；已有会话仍可继续运行，请选择 Pi 或 AI SDK')
      }
      // 老设置保留原值供存量使用，但新会话不继承已下线的默认值。
      const configuredRuntime = getSettings().agentRuntime ?? 'pi'
      const selectedRuntime = agentRuntime ?? (isRetiredAgentRuntime(configuredRuntime) ? 'pi' : configuredRuntime)
      // modelId 缺省时兜底到全局默认模型，确保会话元数据始终带模型（子会话继承了会话模型）
      const fallbackModelId = getSettings().agentModelId || undefined
      return createAgentSession(title, channelId, workspaceId, fallbackModelId, selectedRuntime)
    }
  )

  // 获取 Agent 会话 SDKMessage（Phase 4 新格式）
  ipcMain.handle(
    AGENT_IPC_CHANNELS.GET_SDK_MESSAGES,
    async (_, id: string): Promise<SDKMessage[]> => {
      return getAgentSessionSDKMessages(id)
    }
  )

  // 展示完整会话原文；运行时仍使用压缩后的 SDKMessage 历史。
  ipcMain.handle(
    AGENT_IPC_CHANNELS.GET_SESSION_TRANSCRIPT,
    async (_, id: string): Promise<SDKMessage[]> => getAgentSessionTranscriptSDKMessages(id),
  )

  // 更新 Agent 会话标题
  ipcMain.handle(
    AGENT_IPC_CHANNELS.UPDATE_TITLE,
    async (_, id: string, title: string): Promise<AgentSessionMeta> => {
      return updateAgentSessionMeta(id, { title })
    }
  )

  // 更新 Agent 会话当前 Project：项目记忆/知识范围必须与工作空间绑定一致，不接受越权 projectId
  ipcMain.handle(
    AGENT_IPC_CHANNELS.UPDATE_SESSION_PROJECT,
    async (_, input: UpdateAgentSessionProjectInput): Promise<AgentSessionMeta> => {
      return updateAgentSessionProjectContext(input.sessionId, input.projectId, {
        isSessionActive: isAgentSessionActive,
      })
    }
  )

  // 更新 Agent 会话 Runtime
  ipcMain.handle(
    AGENT_IPC_CHANNELS.UPDATE_SESSION_AGENT_RUNTIME,
    async (_, sessionId: string, runtime: AgentRuntime): Promise<AgentSessionMeta> => {
      if (!isAgentRuntime(runtime)) {
        throw new Error(`非法的 Agent runtime: ${String(runtime)}`)
      }
      const current = getAgentSessionMeta(sessionId)
      if (!current) {
        throw new Error(`Agent 会话不存在: ${sessionId}`)
      }
      if (isAgentSessionActive(sessionId)) {
        throw new Error('Agent 正在运行，完成后再切换 Runtime')
      }
      if (isRetiredAgentRuntime(runtime) && current.agentRuntime !== runtime) {
        throw new Error('Claude / Gravitas Runtime 已停止切入；已有会话仍可继续运行')
      }

      const updates: Partial<Pick<AgentSessionMeta, 'agentRuntime' | 'sdkSessionId'>> = {
        agentRuntime: runtime,
      }
      if ((current.agentRuntime ?? 'claude') !== runtime) {
        updates.sdkSessionId = undefined
      }
      return updateAgentSessionMeta(sessionId, updates)
    }
  )

  // 生成 Agent 会话标题
  ipcMain.handle(
    AGENT_IPC_CHANNELS.GENERATE_TITLE,
    async (_, input: AgentGenerateTitleInput): Promise<string | null> => {
      return generateAgentTitle(input)
    }
  )

  // 删除 Agent 会话
  ipcMain.handle(
    AGENT_IPC_CHANNELS.DELETE_SESSION,
    async (_, id: string): Promise<void> => {
      const { assertOwnerSessionDeletionAllowed } = await import('./lib/project-owner-task-evidence')
      assertOwnerSessionDeletionAllowed(id)
      // 清理权限服务中该会话的白名单
      permissionService.clearSessionWhitelist(id)
      permissionService.clearSessionPending(id)
      // 清理 AskUser 服务中的待处理请求
      askUserService.clearSessionPending(id)
      // 清理 ExitPlanMode 服务中的待处理请求与已批准计划记录
      exitPlanService.clearSessionPending(id)
      exitPlanService.clearSessionPlan(id)
      return deleteAgentSession(id)
    }
  )

  // 迁移 Chat 对话记录到 Agent 会话
  ipcMain.handle(
    AGENT_IPC_CHANNELS.MIGRATE_CHAT_TO_AGENT,
    async (_, conversationId: string, agentSessionId: string): Promise<void> => {
      migrateChatToAgentSession(conversationId, agentSessionId)
    }
  )

  // 切换 Agent 会话置顶状态
  ipcMain.handle(
    AGENT_IPC_CHANNELS.TOGGLE_PIN,
    async (_, id: string): Promise<AgentSessionMeta> => {
      const sessions = listAgentSessions()
      const current = sessions.find((s) => s.id === id)
      if (!current) throw new Error(`Agent session not found: ${id}`)
      const newPinned = !current.pinned
      // 置顶时自动取消归档
      const updates: Partial<AgentSessionMeta> = { pinned: newPinned }
      if (newPinned && current.archived) {
        updates.archived = false
      }
      return updateAgentSessionMeta(id, updates)
    }
  )

  // 切换 Agent 会话手动工作中状态
  ipcMain.handle(
    AGENT_IPC_CHANNELS.TOGGLE_MANUAL_WORKING,
    async (_, id: string): Promise<AgentSessionMeta> => {
      const sessions = listAgentSessions()
      const current = sessions.find((s) => s.id === id)
      if (!current) throw new Error(`Agent session not found: ${id}`)
      const newManualWorking = !current.manualWorking
      const updates: Partial<AgentSessionMeta> = { manualWorking: newManualWorking }
      if (newManualWorking && current.archived) {
        updates.archived = false
      }
      return updateAgentSessionMeta(id, updates)
    }
  )

  // 切换 Agent 会话归档状态
  ipcMain.handle(
    AGENT_IPC_CHANNELS.TOGGLE_ARCHIVE,
    async (_, id: string): Promise<AgentSessionMeta> => {
      const sessions = listAgentSessions()
      const current = sessions.find((s) => s.id === id)
      if (!current) throw new Error(`Agent session not found: ${id}`)
      const newArchived = !current.archived
      // 归档时自动取消置顶
      const updates: Partial<AgentSessionMeta> = { archived: newArchived }
      if (newArchived && current.pinned) {
        updates.pinned = false
      }
      return updateAgentSessionMeta(id, updates)
    }
  )

  // 搜索 Agent 会话消息内容
  ipcMain.handle(
    AGENT_IPC_CHANNELS.SEARCH_MESSAGES,
    async (_, query: string) => {
      return searchAgentSessionMessages(query)
    }
  )

  // 搜索当前工作区可引用的 Agent 会话
  ipcMain.handle(
    AGENT_IPC_CHANNELS.SEARCH_SESSION_REFERENCES,
    async (_, input: AgentSessionReferenceSearchInput) => {
      return searchAgentSessionReferences(input)
    }
  )

  // 迁移 Agent 会话到另一个工作区
  ipcMain.handle(
    AGENT_IPC_CHANNELS.MOVE_SESSION_TO_WORKSPACE,
    async (_, input: MoveSessionToWorkspaceInput): Promise<AgentSessionMeta> => {
      // 渲染进程的 running 状态可能比主进程 activeSessions 清理更早变为 false
      // （STREAM_COMPLETE 在 finally 之前发送），短暂等待后重试一次
      if (isAgentSessionActive(input.sessionId)) {
        await new Promise((r) => setTimeout(r, 500))
        if (isAgentSessionActive(input.sessionId)) {
          throw new Error('会话正在运行中，请停止后再迁移')
        }
      }
      return moveSessionToWorkspace(input.sessionId, input.targetWorkspaceId)
    }
  )

  // 分叉 Agent 会话
  ipcMain.handle(
    AGENT_IPC_CHANNELS.FORK_SESSION,
    async (_, input: ForkSessionInput): Promise<AgentSessionMeta> => {
      const source = getAgentSessionMeta(input.sessionId)
      if (source?.agentRuntime && isRetiredAgentRuntime(source.agentRuntime)) {
        throw new Error('Claude / Gravitas Runtime 已停止新建分叉会话；原会话仍可继续运行')
      }
      return forkAgentSession(input)
    }
  )

  // 快照回退（同一会话内回退到指定点）
  ipcMain.handle(
    AGENT_IPC_CHANNELS.REWIND_SESSION,
    async (_, input: RewindSessionInput): Promise<RewindSessionResult> => {
      return rewindAgentSession(
        input.sessionId,
        input.assistantMessageUuid,
      )
    }
  )

  ipcMain.handle(
    AGENT_IPC_CHANNELS.LIST_GOALS,
    async (_, sessionId: string): Promise<import('@gravitas/shared').AgentGoal[]> => listAgentGoals(sessionId),
  )

  ipcMain.handle(
    AGENT_IPC_CHANNELS.UPDATE_GOAL_STATUS,
    async (_, input: import('@gravitas/shared').UpdateAgentGoalStatusInput): Promise<import('@gravitas/shared').AgentGoal> => {
      return updateAgentGoalStatus(input)
    },
  )

  ipcMain.handle(
    AGENT_IPC_CHANNELS.BIND_COMPLETION_GATE,
    async (_, input: import('@gravitas/shared').BindAgentGoalGateInput): Promise<import('@gravitas/shared').AgentGoal> => bindAgentGoalCompletionGate(input),
  )

  // ===== Agent 工作区管理相关 =====

  // 确保默认工作区存在
  ensureDefaultWorkspace()

  // 获取 Agent 工作区列表
  ipcMain.handle(
    AGENT_IPC_CHANNELS.LIST_WORKSPACES,
    async (): Promise<AgentWorkspace[]> => {
      return listAgentWorkspaces()
    }
  )

  // 创建 Agent 工作区
  ipcMain.handle(
    AGENT_IPC_CHANNELS.CREATE_WORKSPACE,
    async (_, name: string, rootPath?: string): Promise<AgentWorkspace> => {
      const workspace = createAgentWorkspace(name, rootPath)
      syncProjectRootWatchers()
      return workspace
    }
  )

  // 更新 Agent 工作区
  ipcMain.handle(
    AGENT_IPC_CHANNELS.UPDATE_WORKSPACE,
    async (_, id: string, updates: { name: string }): Promise<AgentWorkspace> => {
      return updateAgentWorkspace(id, updates)
    }
  )

  // 删除 Agent 工作区
  ipcMain.handle(
    AGENT_IPC_CHANNELS.DELETE_WORKSPACE,
    async (_, id: string): Promise<void> => {
      deleteAgentWorkspace(id)
      syncProjectRootWatchers()
    }
  )

  // 重排工作区顺序
  ipcMain.handle(
    AGENT_IPC_CHANNELS.REORDER_WORKSPACES,
    async (_, orderedIds: string[]): Promise<AgentWorkspace[]> => {
      return reorderAgentWorkspaces(orderedIds)
    }
  )

  // 切换工作区星标状态
  ipcMain.handle(
    AGENT_IPC_CHANNELS.TOGGLE_WORKSPACE_PINNED,
    async (_, id: string): Promise<AgentWorkspace> => {
      return togglePinAgentWorkspace(id)
    }
  )

  // ===== 工作区能力（MCP + Skill） =====

  // 获取工作区能力摘要
  ipcMain.handle(
    AGENT_IPC_CHANNELS.GET_CAPABILITIES,
    async (_, workspaceSlug: string): Promise<WorkspaceCapabilities> => {
      return getWorkspaceCapabilities(workspaceSlug)
    }
  )

  // 获取工作区 MCP 配置
  ipcMain.handle(
    AGENT_IPC_CHANNELS.GET_MCP_CONFIG,
    async (_, workspaceSlug: string): Promise<WorkspaceMcpConfig> => {
      // 编辑页读取失败时不得用空配置覆盖原文件。
      return getWorkspaceMcpConfig(workspaceSlug, true)
    }
  )

  // 保存工作区 MCP 配置
  ipcMain.handle(
    AGENT_IPC_CHANNELS.SAVE_MCP_CONFIG,
    async (_, workspaceSlug: string, config: WorkspaceMcpConfig): Promise<void> => {
      return saveWorkspaceMcpConfig(workspaceSlug, config)
    }
  )

  // 检查 MCP 配置，不建立协议连接
  ipcMain.handle(
    AGENT_IPC_CHANNELS.TEST_MCP_SERVER,
    async (_, name: string, entry: import('@gravitas/shared').McpServerEntry): Promise<{ success: boolean; message: string }> => {
      const { validateMcpServer } = await import('./lib/mcp-validator')
      const result = await validateMcpServer(name, entry)
      return {
        success: result.valid,
        message: result.valid ? '配置检查通过' : (result.reason || '配置检查失败'),
      }
    }
  )

  ipcMain.handle(
    AGENT_IPC_CHANNELS.CONNECT_MCP_SERVER,
    async (_, workspaceSlug: string, name: string): Promise<import('@gravitas/shared').McpConnectionResult> => {
      const workspace = listAgentWorkspaces().find((item) => item.slug === workspaceSlug)
      if (!workspace) return { status: 'failed', message: '找不到 MCP 所属的工作区' }
      const servers = getWorkspaceMcpConfig(workspaceSlug).servers
      const entry = Object.hasOwn(servers, name) ? servers[name] : undefined
      if (!entry || (entry.type !== 'http' && entry.type !== 'sse')) {
        return { status: 'failed', message: '请先保存 HTTP 或 SSE 服务器的配置' }
      }
      const { connectRemoteMcpServer } = await import('./lib/agent-runtime/mcp-client')
      return connectRemoteMcpServer(workspaceSlug, name, entry, workspace.rootPath ?? app.getPath('userData'))
    }
  )

  // 获取工作区 Skill 列表（含活跃和不活跃，设置页 UI 用）
  ipcMain.handle(
    AGENT_IPC_CHANNELS.GET_SKILLS,
    async (_, workspaceSlug: string): Promise<SkillMeta[]> => {
      return getAllWorkspaceSkills(workspaceSlug)
    }
  )

  // 获取工作区 Skills 目录绝对路径
  ipcMain.handle(
    AGENT_IPC_CHANNELS.GET_SKILLS_DIR,
    async (_, workspaceSlug: string): Promise<string> => {
      return getWorkspaceSkillsDir(workspaceSlug)
    }
  )

  // 删除工作区 Skill
  ipcMain.handle(
    AGENT_IPC_CHANNELS.DELETE_SKILL,
    async (_, workspaceSlug: string, skillSlug: string): Promise<void> => {
      return deleteWorkspaceSkill(workspaceSlug, skillSlug)
    }
  )

  // 切换工作区 Skill 启用/禁用
  ipcMain.handle(
    AGENT_IPC_CHANNELS.TOGGLE_SKILL,
    async (_, workspaceSlug: string, skillSlug: string, enabled: boolean): Promise<void> => {
      return toggleWorkspaceSkill(workspaceSlug, skillSlug, enabled)
    }
  )

  // 批量切换一个 Skill Set；按明确成员列表切换 Skills
  ipcMain.handle(
    AGENT_IPC_CHANNELS.TOGGLE_SKILL_SET,
    async (_, workspaceSlug: string, skillSlugs: string[], enabled: boolean): Promise<string[]> => {
      return toggleSkillSet(workspaceSlug, skillSlugs, enabled)
    }
  )

  // 获取 Skills 集市目录
  ipcMain.handle(
    AGENT_IPC_CHANNELS.GET_SKILL_MARKETPLACE,
    async (_, workspaceSlug: string) => getSkillMarketplace(workspaceSlug)
  )

  // 从 Skills 集市安装或更新；更新保留本地启用/禁用状态
  ipcMain.handle(
    AGENT_IPC_CHANNELS.INSTALL_MARKETPLACE_SKILL,
    async (_, workspaceSlug: string, source: import("./lib/skill-marketplace-service").MarketplaceSkillSource, skillSlug: string): Promise<SkillMeta> => {
      return installMarketplaceSkill(workspaceSlug, source, skillSlug)
    }
  )

  // 获取其他工作区的 Skill 列表
  ipcMain.handle(
    AGENT_IPC_CHANNELS.GET_OTHER_WORKSPACE_SKILLS,
    async (_, currentSlug: string) => {
      return getOtherWorkspaceSkills(currentSlug)
    }
  )

  // 从其他工作区导入 Skill
  ipcMain.handle(
    AGENT_IPC_CHANNELS.IMPORT_SKILL_FROM_WORKSPACE,
    async (_, targetSlug: string, sourceSlug: string, skillSlug: string): Promise<SkillMeta> => {
      return importSkillFromWorkspace(targetSlug, sourceSlug, skillSlug)
    }
  )

  // Port 外部 skill（GitHub / skills.sh / SKILL.md URL）到工作区（含安全审计）
  ipcMain.handle(
    AGENT_IPC_CHANNELS.PORT_SKILL,
    async (_event, workspaceSlug: string, spec: string, opts?: { rev?: string; subdir?: string; enabled?: boolean; force?: boolean }): Promise<import('./lib/agent-runtime/skill-porting/index').PortSkillResult> => {
      const { portSkill } = await import('./lib/agent-runtime/skill-porting/index')
      return portSkill(workspaceSlug, { spec, rev: opts?.rev, subdir: opts?.subdir, enabled: opts?.enabled }, { force: opts?.force })
    }
  )

  // 从源工作区同步更新已导入的 Skill
  ipcMain.handle(
    AGENT_IPC_CHANNELS.UPDATE_SKILL_FROM_SOURCE,
    async (_, targetSlug: string, skillSlug: string): Promise<SkillMeta> => {
      return updateSkillFromSource(targetSlug, skillSlug)
    }
  )

  // 团队 Skills 目录（PH2-A）：汇总从别处导入的 Skill
  ipcMain.handle(AGENT_IPC_CHANNELS.LIST_TEAM_SKILL_UPSTREAMS, async () => {
    const { listTeamSkillUpstreams, countTeamSkillUpdates } = await import('./lib/team-skill-directory-service')
    return { groups: listTeamSkillUpstreams(), pending: countTeamSkillUpdates() }
  })
  // 团队 Skills 目录：一键同步所有过期导入
  ipcMain.handle(AGENT_IPC_CHANNELS.SYNC_TEAM_SKILL_UPDATES, async () => {
    const { syncAllTeamSkillUpdates } = await import('./lib/team-skill-directory-service')
    return syncAllTeamSkillUpdates()
  })
  // 工作区文件共享事件流（PH2-A）
  ipcMain.handle(AGENT_IPC_CHANNELS.LIST_FILE_EVENTS, async (_ev, query: import('@gravitas/shared').FileEventQuery = {}) => {
    const { listFileEvents } = await import('./lib/workspace-file-event-service')
    return listFileEvents(query)
  })
  // Todo 事件流（PH2-A）
  ipcMain.handle(AGENT_IPC_CHANNELS.LIST_TODO_EVENTS, async (_ev, query: import('@gravitas/shared').TodoEventQuery = {}) => {
    const { listTodoEvents } = await import('./lib/todo-event-service')
    return listTodoEvents(query)
  })
  // 团队档案（PH2-A）
  ipcMain.handle(AGENT_IPC_CHANNELS.GET_TEAM_PROFILE, async (_ev, workspaceSlug: string) => {
    const { getTeamProfile } = await import('./lib/team-profile-service')
    return getTeamProfile(workspaceSlug)
  })
  ipcMain.handle(AGENT_IPC_CHANNELS.UPDATE_TEAM_PROFILE, async (_ev, workspaceSlug: string, patch: import('@gravitas/shared').TeamProfilePatch) => {
    const { updateTeamProfile } = await import('./lib/team-profile-service')
    return updateTeamProfile(workspaceSlug, patch)
  })
  // 团队收件箱（PH2-C）
  ipcMain.handle(AGENT_IPC_CHANNELS.LIST_MAILBOX, async () => {
    const { listMailboxItems } = await import('./lib/team-mailbox-service')
    return listMailboxItems()
  })
  ipcMain.handle(AGENT_IPC_CHANNELS.COUNT_MAILBOX_PENDING, async () => {
    const { countMailboxPending } = await import('./lib/team-mailbox-service')
    return countMailboxPending()
  })
  // 费用审计（PH2-C）
  ipcMain.handle(AGENT_IPC_CHANNELS.RUN_COST_AUDIT, async (_ev, input: import('@gravitas/shared').CostAuditInput = {}) => {
    const { runCostAudit, costAuditToText } = await import('./lib/cost-audit-service')
    const report = runCostAudit(input)
    return { report, text: costAuditToText(report) }
  })
  // Context Hub 工作图（PH2-D）
  ipcMain.handle(AGENT_IPC_CHANNELS.GET_CONTEXT_GRAPH, async (_ev, entityType: import('@gravitas/shared').ContextEntityType, entityId: string) => {
    const { getEntityGraph, graphToText } = await import('./lib/context-hub-service')
    const graph = getEntityGraph(entityType, entityId)
    return graph ? { graph, text: graphToText(graph) } : null
  })
  // 凭据统一治理（PH2-D）
  ipcMain.handle(AGENT_IPC_CHANNELS.LIST_CREDENTIAL_REGISTRY, async () => {
    const { listCredentials, credentialRegistryToText } = await import('./lib/credential-registry-service')
    const registry = await listCredentials()
    return { registry, text: credentialRegistryToText(registry) }
  })
  // Agent 互调请求（PH2-F）
  ipcMain.handle(AGENT_IPC_CHANNELS.SEND_AGENT_INVOKE, async (_ev, fromMemberId: string, toMemberId: string, task: string) => {
    const { sendAgentInvoke } = await import('./lib/agent-invoke-service')
    return sendAgentInvoke(fromMemberId, toMemberId, task)
  })
  ipcMain.handle(AGENT_IPC_CHANNELS.LIST_AGENT_INVOKES, async (_ev, toMemberId: string, status?: import('@gravitas/shared').InvokeRequestStatus) => {
    const { listIncomingInvokes } = await import('./lib/agent-invoke-service')
    return listIncomingInvokes(toMemberId, status)
  })
  ipcMain.handle(AGENT_IPC_CHANNELS.RESPOND_AGENT_INVOKE, async (_ev, id: string, status: import('@gravitas/shared').InvokeRequestStatus, result?: string) => {
    const { respondToInvoke } = await import('./lib/agent-invoke-service')
    return respondToInvoke(id, status, result)
  })

  ipcMain.handle(
    AGENT_IPC_CHANNELS.READ_SKILL_CONTENT,
    async (_, workspaceSlug: string, skillSlug: string): Promise<string> => {
      return readWorkspaceSkillContent(workspaceSlug, skillSlug)
    }
  )

  ipcMain.handle(
    AGENT_IPC_CHANNELS.WRITE_SKILL_CONTENT,
    async (_, workspaceSlug: string, skillSlug: string, content: string): Promise<void> => {
      writeWorkspaceSkillContent(workspaceSlug, skillSlug, content)
    }
  )

  // ===== Skill 子文件管理 =====

  ipcMain.handle(
    AGENT_IPC_CHANNELS.LIST_SKILL_FILES,
    async (_, workspaceSlug: string, skillSlug: string) => {
      return listSkillFiles(workspaceSlug, skillSlug)
    }
  )

  ipcMain.handle(
    AGENT_IPC_CHANNELS.READ_SKILL_FILE,
    async (_, workspaceSlug: string, skillSlug: string, relativePath: string) => {
      return readSkillFile(workspaceSlug, skillSlug, relativePath)
    }
  )

  ipcMain.handle(
    AGENT_IPC_CHANNELS.WRITE_SKILL_FILE,
    async (_, workspaceSlug: string, skillSlug: string, relativePath: string, content: string): Promise<void> => {
      writeSkillFile(workspaceSlug, skillSlug, relativePath, content)
    }
  )

  ipcMain.handle(
    AGENT_IPC_CHANNELS.CREATE_SKILL_ENTRY,
    async (_, workspaceSlug: string, skillSlug: string, relativePath: string, type: 'file' | 'directory'): Promise<void> => {
      createSkillEntry(workspaceSlug, skillSlug, relativePath, type)
    }
  )

  ipcMain.handle(
    AGENT_IPC_CHANNELS.DELETE_SKILL_ENTRY,
    async (_, workspaceSlug: string, skillSlug: string, relativePath: string): Promise<void> => {
      deleteSkillEntry(workspaceSlug, skillSlug, relativePath)
    }
  )

  ipcMain.handle(
    AGENT_IPC_CHANNELS.RENAME_SKILL_ENTRY,
    async (_, workspaceSlug: string, skillSlug: string, fromRelative: string, toRelative: string): Promise<void> => {
      renameSkillEntry(workspaceSlug, skillSlug, fromRelative, toRelative)
    }
  )

  // 发送 Agent 消息（触发 Agent SDK 流式响应）
  ipcMain.handle(
    AGENT_IPC_CHANNELS.SEND_MESSAGE,
    async (event, input: AgentSendInput): Promise<void> => {
      const { assertNoOwnerBusinessSession } = await import('./lib/project-owner-task-evidence')
      assertNoOwnerBusinessSession(input.sessionId)
      const current = getAgentSessionMeta(input.sessionId)
      if (input.agentRuntime && isRetiredAgentRuntime(input.agentRuntime)
        && current?.agentRuntime !== input.agentRuntime) {
        throw new Error('Claude / Gravitas Runtime 已停止切入；只能继续运行原有会话')
      }
      const resolvedInput = input.sourceSnapshot
        ? await (require('./lib/workbench-browser-service') as typeof import('./lib/workbench-browser-service')).resolveConfirmedSnapshot(event, input)
        : input
      await runAgent(resolvedInput, event.sender)
    }
  )

  // 中止 Agent 执行
  ipcMain.handle(
    AGENT_IPC_CHANNELS.STOP_AGENT,
    async (_, sessionId: string): Promise<void> => {
      stopAgent(sessionId)
    }
  )

  ipcMain.handle(AGENT_IPC_CHANNELS.GET_WEB_BRIDGE_STATUS, async (_, sessionId: string) => webBridgeService.getStatus(sessionId))
  ipcMain.handle(AGENT_IPC_CHANNELS.STOP_WEB_BRIDGE, async (_, sessionId: string): Promise<void> => { webBridgeService.close(sessionId) })
  ipcMain.handle(AGENT_IPC_CHANNELS.STOP_ALL_WEB_BRIDGES, async (): Promise<number> => webBridgeService.closeAll())
  ipcMain.handle(AGENT_IPC_CHANNELS.GET_COMPUTER_USE_CAPABILITIES, async () => computerUseService.getCapabilities())
  ipcMain.handle(AGENT_IPC_CHANNELS.GET_COMPUTER_USE_STATUS, async () => computerUseService.getStatus())
  ipcMain.handle(AGENT_IPC_CHANNELS.REQUEST_COMPUTER_USE_PERMISSIONS, async () => computerUseService.requestPermissions())
  ipcMain.handle(AGENT_IPC_CHANNELS.GET_COMPUTER_USE_SETTINGS, async () => {
    const settings = getSettings()
    return settings.computerUse ?? { enabled: true, readOnlyOnly: false }
  })
  ipcMain.handle(AGENT_IPC_CHANNELS.SET_COMPUTER_USE_SETTINGS, async (_event, updates: { enabled?: boolean; readOnlyOnly?: boolean }) => {
    const settings = getSettings()
    const next = updateSettings({ computerUse: { ...(settings.computerUse ?? {}), ...updates } })
    return next.computerUse ?? { enabled: true, readOnlyOnly: false }
  })
  ipcMain.handle(AGENT_IPC_CHANNELS.LIST_AUDIT_EVENTS, async (_, query: import('@gravitas/shared').AgentAuditQuery) => listAgentAuditEvents(query))
  ipcMain.handle(AGENT_IPC_CHANNELS.LIST_PENDING_UNKNOWN_ACTIONS, async () => summarizePendingUnknownActions(await listPendingUnknownActionsForReview()))
  ipcMain.handle(AGENT_IPC_CHANNELS.LIST_SESSION_SPANS, async (_, query: import('@gravitas/shared').AgentSpanQuery = {}) => listAgentSpans(query))
  ipcMain.handle(AGENT_IPC_CHANNELS.GET_CONTEXT_COMPACTION_METRICS, async () => getContextCompactionMetrics())
  ipcMain.handle(AGENT_IPC_CHANNELS.EXPORT_AUDIT_EVENTS, async (event, query: import('@gravitas/shared').AgentAuditQuery): Promise<{ canceled: boolean; count: number }> => {
    const result = await dialog.showSaveDialog(BrowserWindow.fromWebContents(event.sender) ?? BrowserWindow.getFocusedWindow()!, {
      title: '导出操作审计', defaultPath: 'proma-operation-audit.jsonl', filters: [{ name: 'JSON Lines', extensions: ['jsonl'] }],
    })
    if (result.canceled || !result.filePath) return { canceled: true, count: 0 }
    return { canceled: false, count: await exportAgentAuditEvents(result.filePath, query) }
  })

  // ===== 配置版本化（工作区配置快照）=====

  // 创建工作区配置快照
  ipcMain.handle(CONFIG_VERSION_IPC_CHANNELS.CREATE_SNAPSHOT, async (_, workspaceSlug: string, input: import('@gravitas/shared').CreateWorkspaceSnapshotInput) => {
    return createWorkspaceSnapshot(workspaceSlug, input)
  })

  // 列出工作区所有快照
  ipcMain.handle(CONFIG_VERSION_IPC_CHANNELS.LIST_SNAPSHOTS, async (_, workspaceSlug: string) => {
    return listWorkspaceSnapshots(workspaceSlug)
  })

  // 获取指定快照
  ipcMain.handle(CONFIG_VERSION_IPC_CHANNELS.GET_SNAPSHOT, async (_, workspaceSlug: string, snapshotId: string) => {
    return getWorkspaceSnapshot(workspaceSlug, snapshotId)
  })

  // 恢复快照
  ipcMain.handle(CONFIG_VERSION_IPC_CHANNELS.RESTORE_SNAPSHOT, async (_, workspaceSlug: string, snapshotId: string) => {
    return restoreWorkspaceSnapshot(workspaceSlug, snapshotId)
  })

  // 删除快照
  ipcMain.handle(CONFIG_VERSION_IPC_CHANNELS.DELETE_SNAPSHOT, async (_, workspaceSlug: string, snapshotId: string) => {
    return deleteWorkspaceSnapshot(workspaceSlug, snapshotId)
  })

  ipcMain.handle(AGENT_IPC_CHANNELS.LIST_PROACTIVE_SCHEDULES, async () => listProactiveSchedules())
  ipcMain.handle(AGENT_IPC_CHANNELS.LIST_PROACTIVE_RUNS, async () => listProactiveTaskRuns())
  ipcMain.handle(AGENT_IPC_CHANNELS.CREATE_PROACTIVE_SCHEDULE, async (_, input: import('@gravitas/shared').CreateProactiveScheduleInput) => {
    if (!input || (input.runtime !== 'proma' && input.runtime !== 'ai-sdk')) throw new Error('定时任务仅支持 Gravitas 或 AI SDK Runtime')
    return createProactiveSchedule(input)
  })
  ipcMain.handle(AGENT_IPC_CHANNELS.UPDATE_PROACTIVE_SCHEDULE, async (_, scheduleId: string, input: import('@gravitas/shared').UpdateProactiveScheduleInput) => {
    if (typeof scheduleId !== 'string' || !input || (input.runtime !== 'proma' && input.runtime !== 'ai-sdk')) throw new Error('定时任务参数无效')
    return updateProactiveSchedule(scheduleId, input)
  })
  ipcMain.handle(AGENT_IPC_CHANNELS.SET_PROACTIVE_SCHEDULE_ENABLED, async (_, scheduleId: string, enabled: boolean) => {
    if (typeof scheduleId !== 'string' || typeof enabled !== 'boolean') throw new Error('定时任务参数无效')
    return enabled ? resumeProactiveSchedule(scheduleId) : pauseProactiveSchedule(scheduleId)
  })
  ipcMain.handle(AGENT_IPC_CHANNELS.DELETE_PROACTIVE_SCHEDULE, async (_, scheduleId: string): Promise<void> => {
    if (typeof scheduleId !== 'string') throw new Error('定时任务 ID 无效')
    deleteProactiveSchedule(scheduleId)
  })
  ipcMain.handle(AGENT_IPC_CHANNELS.RUN_PROACTIVE_SCHEDULE, async (_, scheduleId: string) => {
    if (typeof scheduleId !== 'string') throw new Error('定时任务 ID 无效')
    return runProactiveScheduleNow(scheduleId)
  })

  // ===== Agent 队列消息 =====

  // 排队发送消息
  ipcMain.handle(
    AGENT_IPC_CHANNELS.QUEUE_MESSAGE,
    async (event, input: import('@gravitas/shared').AgentQueueMessageInput): Promise<string> => {
      return queueAgentMessage(input, event.sender)
    }
  )

  // 撤回排队消息
  ipcMain.handle(
    AGENT_IPC_CHANNELS.CANCEL_QUEUED_MESSAGE,
    async (_, payload: { sessionId: string; queueId: string }): Promise<boolean> => {
      return cancelQueuedAgentMessage(payload.sessionId, payload.queueId)
    }
  )

  // 立即执行排队消息（插队）
  ipcMain.handle(
    AGENT_IPC_CHANNELS.PROMOTE_QUEUED_MESSAGE,
    async (_, payload: { sessionId: string; queueId: string }): Promise<boolean> => {
      return promoteQueuedAgentMessage(payload.sessionId, payload.queueId)
    }
  )

  // 手动创建多个并行协作子会话（侧栏父子树面板）
  ipcMain.handle(
    AGENT_IPC_CHANNELS.CREATE_COLLAB_DELEGATIONS,
    async (_, input: import('@gravitas/shared').CreateCollabDelegationsInput): Promise<import('@gravitas/shared').CreateCollabDelegationsResult> => {
      return await createAgentCollabDelegations(input.parentSessionId, input.tasks)
    }
  )

  // 自动拆分子任务后创建协作子会话（侧栏父子树面板）
  ipcMain.handle(
    AGENT_IPC_CHANNELS.SPLIT_AND_CREATE_COLLAB,
    async (_, input: import('@gravitas/shared').SplitAndCreateCollabInput): Promise<import('@gravitas/shared').CreateCollabDelegationsResult> => {
      return splitAndCreateCollabDelegations(input.parentSessionId, input.mainTask)
    }
  )

  // ===== Agent 后台任务管理 =====

  // 获取任务输出（保留接口，供未来扩展）
  ipcMain.handle(
    AGENT_IPC_CHANNELS.GET_TASK_OUTPUT,
    async (_, input: GetTaskOutputInput): Promise<GetTaskOutputResult> => {
      try {
        // TODO: 实现通过 SDK 的 TaskOutput 获取任务输出
        console.warn('[IPC] GET_TASK_OUTPUT: 当前版本暂未实现，返回空输出')
        return {
          output: '',
          isComplete: false,
        }
      } catch (error) {
        console.error('[IPC] 获取任务输出失败:', error)
        throw error
      }
    }
  )

  // ===== Agent 权限系统 =====

  // 响应权限请求
  ipcMain.handle(
    AGENT_IPC_CHANNELS.PERMISSION_RESPOND,
    async (event, response: PermissionResponse): Promise<void> => {
      handlePermissionResponse(response, {
        respondToPermission: (requestId, behavior, alwaysAllow) => permissionService.respondToPermission(requestId, behavior, alwaysAllow),
        sendResolvedEvent: (sessionId, payload) => event.sender.send(AGENT_IPC_CHANNELS.STREAM_EVENT, { sessionId, payload }),
        emitResolvedEvent: (sessionId, payload) => agentEventBus.emit(sessionId, payload),
      })
    }
  )

  // 停止任务
  ipcMain.handle(
    AGENT_IPC_CHANNELS.STOP_TASK,
    async (_, input: StopTaskInput): Promise<void> => {
      try {
        if (input.type === 'shell') {
          console.warn('[IPC] STOP_TASK: Shell 任务停止功能待实现')
        } else {
          console.warn('[IPC] STOP_TASK: Agent 任务暂不支持单独停止')
        }
      } catch (error) {
        console.error('[IPC] 停止任务失败:', error)
        throw error
      }
    }
  )

  // 热切换指定会话的权限模式（运行中生效，不广播）
  ipcMain.handle(
    AGENT_IPC_CHANNELS.UPDATE_SESSION_PERMISSION_MODE,
    async (_, sessionId: string, mode: PromaPermissionMode): Promise<void> => {
      if (!isPromaPermissionMode(mode)) {
        throw new Error(`无效的权限模式: ${mode}`)
      }
      // 会话不存在时直接抛错（避免 updateAgentSessionMeta 的通用异常被降级为 warn）
      if (!getAgentSessionMeta(sessionId)) {
        throw new Error(`Agent 会话不存在: ${sessionId}`)
      }
      // 持久化到 session meta（重启后可恢复，即使 session 未运行也要写）。
      // 这里的 catch 仅用于兜底磁盘 I/O 类异常，不影响后续热切换。
      try {
        updateAgentSessionMeta(sessionId, { permissionMode: mode })
      } catch (err) {
        console.warn(`[IPC] 持久化 session 权限模式失败: sessionId=${sessionId}`, err)
      }
      // 若 session 正在跑，同步热切换运行时模式
      if (isAgentSessionActive(sessionId)) {
        await updateAgentPermissionMode(sessionId, mode).catch((err) => {
          console.warn(`[IPC] 运行中权限模式切换失败: sessionId=${sessionId}`, err)
          throw err
        })
      }
    }
  )

  // 全局记忆配置
  ipcMain.handle(
    MEMORY_IPC_CHANNELS.GET_CONFIG,
    async (): Promise<MemoryConfig> => {
      return getMemoryConfig()
    }
  )

  ipcMain.handle(
    MEMORY_IPC_CHANNELS.SET_CONFIG,
    async (_, config: MemoryConfig): Promise<void> => {
      setMemoryConfig(config)
    }
  )

  ipcMain.handle(
    MEMORY_IPC_CHANNELS.TEST_CONNECTION,
    async (): Promise<{ success: boolean; message: string }> => {
      const config = getMemoryConfig()
      if (!config.apiKey) {
        return { success: false, message: '请先填写 API Key' }
      }
      try {
        const { searchMemory } = await import('./lib/memos-client')
        const result = await searchMemory(
          { apiKey: config.apiKey, userId: config.userId?.trim() || 'proma-user', baseUrl: config.baseUrl },
          'test connection',
          1,
        )
        return { success: true, message: `连接成功，已检索到 ${result.facts.length} 条事实、${result.preferences.length} 条偏好` }
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error)
        return { success: false, message: `连接失败: ${msg}` }
      }
    }
  )

  // ===== Chat 工具管理 =====

  // 获取所有工具信息
  ipcMain.handle(
    CHAT_TOOL_IPC_CHANNELS.GET_ALL_TOOLS,
    async (): Promise<ChatToolInfo[]> => {
      return getAllToolInfos()
    }
  )

  // 获取工具凭据
  ipcMain.handle(
    CHAT_TOOL_IPC_CHANNELS.GET_TOOL_CREDENTIALS,
    async (_, toolId: string): Promise<Record<string, string>> => {
      return getToolCredentials(toolId)
    }
  )

  // 更新工具开关状态
  ipcMain.handle(
    CHAT_TOOL_IPC_CHANNELS.UPDATE_TOOL_STATE,
    async (_, toolId: string, state: ChatToolState): Promise<void> => {
      updateToolState(toolId, state)
    }
  )

  // 更新工具凭据
  ipcMain.handle(
    CHAT_TOOL_IPC_CHANNELS.UPDATE_TOOL_CREDENTIALS,
    async (_, toolId: string, credentials: Record<string, string>): Promise<void> => {
      updateToolCredentials(toolId, credentials)
    }
  )

  // 创建自定义工具
  ipcMain.handle(
    CHAT_TOOL_IPC_CHANNELS.CREATE_CUSTOM_TOOL,
    async (_, meta: ChatToolMeta): Promise<void> => {
      addCustomTool(meta)
    }
  )

  // 删除自定义工具
  ipcMain.handle(
    CHAT_TOOL_IPC_CHANNELS.DELETE_CUSTOM_TOOL,
    async (_, toolId: string): Promise<void> => {
      deleteCustomTool(toolId)
    }
  )

  // 测试工具连接
  ipcMain.handle(
    CHAT_TOOL_IPC_CHANNELS.TEST_TOOL,
    async (_, toolId: string): Promise<{ success: boolean; message: string }> => {
      // 记忆工具复用现有测试逻辑
      if (toolId === 'memory') {
        const config = getMemoryConfig()
        if (!config.apiKey) {
          return { success: false, message: '请先填写 API Key' }
        }
        try {
          const { searchMemory } = await import('./lib/memos-client')
          const result = await searchMemory(
            { apiKey: config.apiKey, userId: config.userId?.trim() || 'proma-user', baseUrl: config.baseUrl },
            'test connection',
            1,
          )
          return { success: true, message: `连接成功，已检索到 ${result.facts.length} 条事实、${result.preferences.length} 条偏好` }
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error)
          return { success: false, message: `连接失败: ${msg}` }
        }
      }
      // 联网搜索工具测试
      if (toolId === 'web-search') {
        const { getToolCredentials: getCredentials } = await import('./lib/chat-tool-config')
        const credentials = getCredentials('web-search')
        if (!credentials.apiKey) {
          return { success: false, message: '请先填写 Tavily API Key' }
        }
        try {
          const response = await fetch('https://api.tavily.com/search', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              api_key: credentials.apiKey,
              query: 'test connection',
              search_depth: 'basic',
              max_results: 1,
            }),
          })
          if (!response.ok) {
            const errorText = await response.text()
            return { success: false, message: `API 请求失败 (${response.status}): ${errorText}` }
          }
          return { success: true, message: '连接成功，Tavily 搜索 API 可用' }
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error)
          return { success: false, message: `连接失败: ${msg}` }
        }
      }
      // Nano Banana 生图工具测试
      if (toolId === 'nano-banana') {
        const { getToolCredentials: getCredentials } = await import('./lib/chat-tool-config')
        const credentials = getCredentials('nano-banana')
        if (!credentials.apiKey) {
          return { success: false, message: '请先填写 Gemini API Key' }
        }
        try {
          const baseUrl = credentials.baseUrl?.trim() || 'https://generativelanguage.googleapis.com'
          const model = credentials.model?.trim() || 'gemini-3.1-flash-image-preview'
          const url = `${baseUrl}/v1beta/models/${model}:generateContent?key=${credentials.apiKey}`
          const response = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: [{ role: 'user', parts: [{ text: 'Hi' }] }],
              generationConfig: { maxOutputTokens: 10 },
            }),
          })
          if (!response.ok) {
            const errorText = await response.text()
            return { success: false, message: `API 请求失败 (${response.status}): ${errorText.slice(0, 200)}` }
          }
          return { success: true, message: `连接成功，模型 ${model} 可用` }
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error)
          return { success: false, message: `连接失败: ${msg}` }
        }
      }
      return { success: false, message: `工具 ${toolId} 不支持测试` }
    }
  )

  // ===== AskUserQuestion 交互式问答 =====

  // 响应 AskUser 请求
  ipcMain.handle(
    AGENT_IPC_CHANNELS.ASK_USER_RESPOND,
    async (event, response: AskUserResponse): Promise<void> => {
      const { requestId, answers } = response
      const sessionId = askUserService.respondToAskUser(requestId, answers)

      if (!sessionId) throw new Error('该问题已失效，请将答案发送到会话中继续')
      const payload = { kind: 'proma_event', event: { type: 'ask_user_resolved', requestId } } as const
      event.sender.send(AGENT_IPC_CHANNELS.STREAM_EVENT, { sessionId, payload })
      agentEventBus.emit(sessionId, payload)
    }
  )

  // ===== ExitPlanMode 计划审批 =====

  // 响应 ExitPlanMode 请求
  ipcMain.handle(
    AGENT_IPC_CHANNELS.EXIT_PLAN_MODE_RESPOND,
    async (event, response: ExitPlanModeResponse): Promise<void> => {
      const result = exitPlanService.respondToExitPlanMode(response)

      if (result) {
        const { sessionId, targetMode, goalId } = result
        const payload = { kind: 'proma_event', event: { type: 'exit_plan_mode_resolved', requestId: response.requestId } } as const

        // 通知渲染进程和灵动岛（agentEventBus）请求已处理
        event.sender.send(AGENT_IPC_CHANNELS.STREAM_EVENT, { sessionId, payload })
        agentEventBus.emit(sessionId, payload)

        // 如果创建了 Goal，发送额外通知（使用 permission_mode_changed 事件类型，UI 可监听）
        if (goalId) {
          const goalPayload = {
            kind: 'proma_event' as const,
            event: {
              type: 'permission_mode_changed' as const,
              mode: targetMode ?? 'auto',
            },
          }
          event.sender.send(AGENT_IPC_CHANNELS.STREAM_EVENT, { sessionId, payload: goalPayload })
          agentEventBus.emit(sessionId, goalPayload)
        }

        // 如果用户选择了新的权限模式，通知渲染进程更新 UI
        if (targetMode) {
          const meta = getAgentSessionMeta(sessionId)
          // 持久化到 session meta，和 cycleMode 路径保持一致（重启后该 session 能恢复）
          if (meta) {
            try {
              updateAgentSessionMeta(sessionId, { permissionMode: targetMode })
            } catch (err) {
              console.warn(`[IPC] ExitPlanMode 持久化 session 权限模式失败: sessionId=${sessionId}`, err)
            }
          }
          event.sender.send(AGENT_IPC_CHANNELS.STREAM_EVENT, {
            sessionId,
            payload: { kind: 'proma_event', event: { type: 'permission_mode_changed', mode: targetMode } },
          })
          console.log(`[IPC] ExitPlanMode 权限模式切换: ${targetMode}`)
        }
      }
    }
  )

  // ===== 待处理请求恢复 =====

  // 获取所有待处理的交互请求快照（渲染进程重载后恢复状态）
  ipcMain.handle(
    AGENT_IPC_CHANNELS.GET_PENDING_REQUESTS,
    async (): Promise<import('@gravitas/shared').PendingRequestsSnapshot> => {
      return {
        executingSessionIds: getExecutingAgentSessionIds(),
        permissions: permissionService.getPendingRequests(),
        askUsers: askUserService.getPendingRequests(),
        exitPlans: exitPlanService.getPendingRequests(),
      }
    }
  )

  // ===== 跨会话持久化 Allowlist =====

  // 获取跨会话持久化 Allowlist（设置页展示）
  ipcMain.handle(
    AGENT_IPC_CHANNELS.GET_ALLOWLIST,
    async (): Promise<import('../types').AgentAllowlist> => {
      return permissionService.getPersistentAllowlist()
    }
  )

  // 移除一条跨会话持久化 Allowlist 记录（工具名或命令族）
  ipcMain.handle(
    AGENT_IPC_CHANNELS.REMOVE_ALLOWLIST_ENTRY,
    async (_event, entry: string): Promise<import('../types').AgentAllowlist> => {
      permissionService.removePersistentAllow(entry)
      return permissionService.getPersistentAllowlist()
    }
  )

  // ===== 评测 / 自演化 =====

  // 跑一次 Baseline 评测
  ipcMain.handle(
    AGENT_IPC_CHANNELS.EVAL_RUN_BASELINE,
    async (event, benchmarkId: string): Promise<import('./lib/agent-runtime/eval/commands').BaselineSummary> => {
      const { runEvalBaseline } = await import('./lib/agent-runtime/eval/eval-service')
      return runEvalBaseline(benchmarkId, {
        onProgress: (progress) => event.sender.send(AGENT_IPC_CHANNELS.EVAL_PROGRESS, progress),
      })
    }
  )

  // 跑一次 Improve 优化闭环
  // 安全：默认不 autoAdopt——Improve 只把被接受候选分数与 prompt 记入 scoreboard/返回，
  // 不自动写回内置 sub-agent 行为；是否采纳由 UI 的「审阅并采纳」显式触发。
  ipcMain.handle(
    AGENT_IPC_CHANNELS.EVAL_RUN_IMPROVE,
    async (event, benchmarkId: string): Promise<import('./lib/agent-runtime/eval/commands').ImproveSummary> => {
      const { runEvalImprove } = await import('./lib/agent-runtime/eval/eval-service')
      return runEvalImprove(benchmarkId, {
        autoAdopt: false,
        onProgress: (progress) => event.sender.send(AGENT_IPC_CHANNELS.EVAL_PROGRESS, progress),
      })
    }
  )

  // 采纳写回：给内置 sub-agent 或 toolset 持久化 prompt/TOOLS.md 覆盖
  // 支持两种调用方式：
  //   1. 旧兼容: adoptEvalPrompt(agentId, prompt) → 自动识别为 agent
  //   2. 新完整: adoptEvalPrompt({ type, targetId, content }) → 支持 agent/toolset
  ipcMain.handle(
    AGENT_IPC_CHANNELS.EVAL_ADOPT_PROMPT,
    async (_event, arg1: string | { type: 'agent' | 'toolset'; targetId: string; content: string }, arg2?: string): Promise<import('./lib/agent-runtime/eval/eval-service').AdoptResult> => {
      const { adoptEvalTarget, adoptBuiltinPrompt } = await import('./lib/agent-runtime/eval/eval-service')
      // 新格式：对象参数
      if (arg1 && typeof arg1 === 'object' && 'type' in arg1 && 'targetId' in arg1 && 'content' in arg1) {
        return adoptEvalTarget(arg1.type, arg1.targetId, arg1.content)
      }
      // 旧格式：字符串参数 (agentId, prompt)
      if (typeof arg1 === 'string' && typeof arg2 === 'string') {
        return adoptBuiltinPrompt(arg1, arg2)
      }
      return { agentId: String(arg1), applied: false, reason: '参数格式错误：需要 (agentId, prompt) 或 ({ type, targetId, content })' }
    }
  )

  // 清除内置 sub-agent 的持久化覆盖
  ipcMain.handle(
    AGENT_IPC_CHANNELS.EVAL_CLEAR_PROMPT,
    async (_event, agentId: string): Promise<import('./lib/agent-runtime/eval/eval-service').AdoptResult> => {
      const { clearBuiltinPrompt } = await import('./lib/agent-runtime/eval/eval-service')
      return clearBuiltinPrompt(agentId)
    }
  )

  // 列出所有内置 sub-agent 的持久化覆盖
  ipcMain.handle(
    AGENT_IPC_CHANNELS.EVAL_LIST_PROMPTS,
    async (): Promise<import('./lib/agent-runtime/eval/builtin-agent-overrides').BuiltinOverridesMap> => {
      const { listBuiltinPrompts } = await import('./lib/agent-runtime/eval/eval-service')
      return listBuiltinPrompts()
    }
  )

  // 列出所有已创建的 Benchmark
  ipcMain.handle(
    AGENT_IPC_CHANNELS.EVAL_LIST_BENCHMARKS,
    async () => {
      const { listBenchmarks } = await import('./lib/agent-runtime/eval/benchmark-store')
      return listBenchmarks()
    }
  )

  // 读取某个 Benchmark 的配置 + scoreboard
  ipcMain.handle(
    AGENT_IPC_CHANNELS.EVAL_GET_BENCHMARK,
    async (_event, benchmarkId: string) => {
      const { getBenchmarkDetail } = await import('./lib/agent-runtime/eval/benchmark-store')
      return getBenchmarkDetail(benchmarkId)
    }
  )

  // 创建一个 Benchmark（含 Cases）
  ipcMain.handle(
    AGENT_IPC_CHANNELS.EVAL_CREATE_BENCHMARK,
    async (_event, input: import('./lib/agent-runtime/eval/benchmark-store').CreateBenchmarkRequest) => {
      const { createBenchmarkForUI } = await import('./lib/agent-runtime/eval/benchmark-store')
      return createBenchmarkForUI(input)
    }
  )

  // 列出所有预置 Benchmark 模板
  ipcMain.handle(
    AGENT_IPC_CHANNELS.EVAL_LIST_TEMPLATES,
    async () => {
      const { getBuiltinTemplates } = await import('./lib/agent-runtime/eval/benchmark-store')
      return getBuiltinTemplates()
    }
  )

  // 从预置模板创建 Benchmark
  ipcMain.handle(
    AGENT_IPC_CHANNELS.EVAL_CREATE_FROM_TEMPLATE,
    async (_event, templateId: string, judgeRuntime?: import("./lib/agent-runtime/eval/types").EvalRuntimeRef) => {
      const { createBenchmarkFromTemplate } = await import("./lib/agent-runtime/eval/benchmark-store")
      return createBenchmarkFromTemplate(templateId, undefined, judgeRuntime)
    }
  )

  // 估算 Baseline 成本
  ipcMain.handle(
    AGENT_IPC_CHANNELS.EVAL_ESTIMATE_BASELINE_COST,
    async (_event, benchmarkId: string) => {
      const { estimateBaselineCost } = await import('./lib/agent-runtime/eval/cost-estimator')
      const { getBenchmarkDetail } = await import('./lib/agent-runtime/eval/benchmark-store')
      const detail = getBenchmarkDetail(benchmarkId)
      if (!detail) return null
      const rubricItems: Record<string, number> = {}
      for (const c of detail.cases) {
        if (c.statement) {
          rubricItems[c.caseId] = 5 // 默认 5 项
        }
      }
      return estimateBaselineCost(detail.config, rubricItems)
    }
  )

  // 估算 Improve 成本
  ipcMain.handle(
    AGENT_IPC_CHANNELS.EVAL_ESTIMATE_IMPROVE_COST,
    async (_event, benchmarkId: string, maxRounds?: number) => {
      const { estimateImproveCost } = await import('./lib/agent-runtime/eval/cost-estimator')
      const { getBenchmarkDetail } = await import('./lib/agent-runtime/eval/benchmark-store')
      const detail = getBenchmarkDetail(benchmarkId)
      if (!detail) return null
      const rubricItems: Record<string, number> = {}
      for (const c of detail.cases) {
        if (c.statement) {
          rubricItems[c.caseId] = 5 // 默认 5 项
        }
      }
      return estimateImproveCost(detail.config, maxRounds ?? 2, rubricItems)
    }
  )

  // 获取 benchmark 自动评测配置
  ipcMain.handle(
    AGENT_IPC_CHANNELS.EVAL_GET_AUTO_SCHEDULE,
    async (_event, benchmarkId: string) => {
      const { getBenchmarkAutoSchedule } = await import('./lib/agent-runtime/eval/eval-scheduler')
      return getBenchmarkAutoSchedule(benchmarkId)
    }
  )

  // 更新 benchmark 自动评测配置
  ipcMain.handle(
    AGENT_IPC_CHANNELS.EVAL_SET_AUTO_SCHEDULE,
    async (_event, benchmarkId: string, enabled: boolean, intervalDays?: number) => {
      const { updateBenchmarkAutoSchedule } = await import('./lib/agent-runtime/eval/eval-scheduler')
      return updateBenchmarkAutoSchedule(benchmarkId, { enabled, intervalDays })
    }
  )

  // 列出所有自动评测配置
  ipcMain.handle(
    AGENT_IPC_CHANNELS.EVAL_LIST_AUTO_SCHEDULES,
    async () => {
      const { listBenchmarkAutoSchedules } = await import('./lib/agent-runtime/eval/eval-scheduler')
      return listBenchmarkAutoSchedules()
    }
  )

  // ===== Agent 附件 =====

  // 保存文件到 Agent session 工作目录
  ipcMain.handle(
    AGENT_IPC_CHANNELS.SAVE_FILES_TO_SESSION,
    async (_, input: AgentSaveFilesInput): Promise<AgentSavedFile[]> => {
      return saveFilesToAgentSession(input)
    }
  )

  // 保存文件到工作区文件目录
  ipcMain.handle(
    AGENT_IPC_CHANNELS.SAVE_FILES_TO_WORKSPACE,
    async (_, input: AgentSaveWorkspaceFilesInput): Promise<AgentSavedFile[]> => {
      return saveFilesToWorkspaceFiles(input)
    }
  )

  // 获取工作区文件目录路径
  ipcMain.handle(
    AGENT_IPC_CHANNELS.GET_WORKSPACE_FILES_PATH,
    async (_, workspaceSlug: string): Promise<string> => {
      return getWorkspaceFilesDir(workspaceSlug)
    }
  )

  // 打开文件夹选择对话框
  ipcMain.handle(
    AGENT_IPC_CHANNELS.OPEN_FOLDER_DIALOG,
    async (): Promise<{ path: string; name: string } | null> => {
      const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
      if (!win) return null

      const result = await dialog.showOpenDialog(win, {
        properties: ['openDirectory'],
        title: '选择文件夹',
      })

      if (result.canceled || result.filePaths.length === 0) return null

      const folderPath = result.filePaths[0]!
      const name = folderPath.split('/').filter(Boolean).pop() || 'folder'
      return { path: folderPath, name }
    }
  )

  // 附加外部目录到 Agent 会话
  ipcMain.handle(
    AGENT_IPC_CHANNELS.ATTACH_DIRECTORY,
    async (_, input: AgentAttachDirectoryInput): Promise<string[]> => {
      const meta = getAgentSessionMeta(input.sessionId)
      if (!meta) throw new Error(`会话不存在: ${input.sessionId}`)

      const existing = meta.attachedDirectories ?? []
      if (existing.includes(input.directoryPath)) return existing

      const updated = [...existing, input.directoryPath]
      updateAgentSessionMeta(input.sessionId, { attachedDirectories: updated })
      // 启动附加目录文件监听
      watchAttachedDirectory(input.directoryPath)
      return updated
    }
  )

  // 移除会话的附加目录
  ipcMain.handle(
    AGENT_IPC_CHANNELS.DETACH_DIRECTORY,
    async (_, input: AgentAttachDirectoryInput): Promise<string[]> => {
      const meta = getAgentSessionMeta(input.sessionId)
      if (!meta) throw new Error(`会话不存在: ${input.sessionId}`)

      const existing = meta.attachedDirectories ?? []
      const updated = existing.filter((d) => d !== input.directoryPath)
      updateAgentSessionMeta(input.sessionId, { attachedDirectories: updated })
      // 停止附加目录文件监听
      unwatchAttachedDirectory(input.directoryPath)
      return updated
    }
  )

  // 附加外部文件到 Agent 会话
  ipcMain.handle(
    AGENT_IPC_CHANNELS.ATTACH_FILE,
    async (_, input: AgentAttachFileInput): Promise<string[]> => {
      const meta = getAgentSessionMeta(input.sessionId)
      if (!meta) throw new Error(`会话不存在: ${input.sessionId}`)

      const { realpathSync, statSync } = await import('node:fs')
      const { resolve } = await import('node:path')
      const safePath = realpathSync(resolve(input.filePath))
      const stats = statSync(safePath)
      if (!stats.isFile()) throw new Error('只能附加文件')

      const existing = meta.attachedFiles ?? []
      if (existing.includes(safePath)) return existing

      const updated = [...existing, safePath]
      updateAgentSessionMeta(input.sessionId, { attachedFiles: updated })
      return updated
    }
  )

  // 移除会话的附加文件
  ipcMain.handle(
    AGENT_IPC_CHANNELS.DETACH_FILE,
    async (_, input: AgentAttachFileInput): Promise<string[]> => {
      const meta = getAgentSessionMeta(input.sessionId)
      if (!meta) throw new Error(`会话不存在: ${input.sessionId}`)

      const existing = meta.attachedFiles ?? []
      const updated = existing.filter((f) => f !== input.filePath)
      updateAgentSessionMeta(input.sessionId, { attachedFiles: updated })
      return updated
    }
  )

  // 附加外部目录到工作区（所有会话可访问）
  ipcMain.handle(
    AGENT_IPC_CHANNELS.ATTACH_WORKSPACE_DIRECTORY,
    async (_, input: WorkspaceAttachDirectoryInput): Promise<string[]> => {
      const updated = attachWorkspaceDirectory(input.workspaceSlug, input.directoryPath)
      watchAttachedDirectory(input.directoryPath)
      return updated
    }
  )

  // 移除工作区的附加目录
  ipcMain.handle(
    AGENT_IPC_CHANNELS.DETACH_WORKSPACE_DIRECTORY,
    async (_, input: WorkspaceAttachDirectoryInput): Promise<string[]> => {
      const updated = detachWorkspaceDirectory(input.workspaceSlug, input.directoryPath)
      unwatchAttachedDirectory(input.directoryPath)
      return updated
    }
  )

  // 附加外部文件到工作区（所有会话可访问）
  ipcMain.handle(
    AGENT_IPC_CHANNELS.ATTACH_WORKSPACE_FILE,
    async (_, input: WorkspaceAttachFileInput): Promise<string[]> => {
      const { realpathSync, statSync } = await import('node:fs')
      const { resolve } = await import('node:path')
      const safePath = realpathSync(resolve(input.filePath))
      const stats = statSync(safePath)
      if (!stats.isFile()) throw new Error('只能附加文件')

      return attachWorkspaceFile(input.workspaceSlug, safePath)
    }
  )

  // 移除工作区的附加文件
  ipcMain.handle(
    AGENT_IPC_CHANNELS.DETACH_WORKSPACE_FILE,
    async (_, input: WorkspaceAttachFileInput): Promise<string[]> => {
      return detachWorkspaceFile(input.workspaceSlug, input.filePath)
    }
  )

  // 获取工作区附加目录列表
  ipcMain.handle(
    AGENT_IPC_CHANNELS.GET_WORKSPACE_DIRECTORIES,
    async (_, workspaceSlug: string): Promise<string[]> => {
      return getWorkspaceAttachedDirectories(workspaceSlug)
    }
  )

  // 获取工作区附加文件列表
  ipcMain.handle(
    AGENT_IPC_CHANNELS.GET_WORKSPACE_ATTACHED_FILES,
    async (_, workspaceSlug: string): Promise<string[]> => {
      return getWorkspaceAttachedFiles(workspaceSlug)
    }
  )

  // ===== Agent 文件系统操作 =====

  // 获取 session 工作路径
  ipcMain.handle(
    AGENT_IPC_CHANNELS.GET_SESSION_PATH,
    async (_, workspaceId: string, sessionId: string): Promise<string | null> => {
      const ws = getAgentWorkspace(workspaceId)
      if (!ws) return null
      return getAgentWorkspaceCwd(ws, sessionId)
    }
  )

  // 列出目录内容（浅层，安全校验）
  ipcMain.handle(
    AGENT_IPC_CHANNELS.LIST_DIRECTORY,
    async (_, dirPath: string): Promise<FileEntry[]> => {
      const { readdirSync, statSync } = await import('node:fs')
      const { resolve } = await import('node:path')

      // 安全校验：路径必须在 agent-workspaces 目录下（解析 symlink 并用路径分隔符防止前缀绕过）
      const safePath = resolveWorkspacePath(dirPath)

      const entries: FileEntry[] = []
      const items = readdirSync(safePath, { withFileTypes: true })

      for (const item of items) {
        if (HIDDEN_FS_ENTRIES.has(item.name)) continue
        const fullPath = resolve(safePath, item.name)
        const isDirectory = item.isDirectory()
        const size = isDirectory ? undefined : statSync(fullPath).size
        entries.push({
          name: item.name,
          path: fullPath,
          isDirectory,
          size,
        })
      }

      // 目录在前，文件在后；隐藏文件（.开头）排在同类末尾，各自按名称排序
      entries.sort((a, b) => {
        if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1
        const aHidden = a.name.startsWith('.')
        const bHidden = b.name.startsWith('.')
        if (aHidden !== bHidden) return aHidden ? 1 : -1
        return a.name.localeCompare(b.name)
      })

      return entries
    }
  )

  // 删除文件或目录
  ipcMain.handle(
    AGENT_IPC_CHANNELS.DELETE_FILE,
    async (_, filePath: string): Promise<void> => {
      const { rmSync } = await import('node:fs')

      // 安全校验：路径必须在 agent-workspaces 目录下（解析 symlink 并用路径分隔符防止前缀绕过）
      const safePath = resolveWorkspacePath(filePath)

      rmSync(safePath, { recursive: true, force: true })
      console.log(`[Agent 文件] 已删除: ${safePath}`)
    }
  )

  // 用系统默认应用打开文件
  ipcMain.handle(
    AGENT_IPC_CHANNELS.OPEN_FILE,
    async (_, filePath: string): Promise<void> => {
      const safePath = resolveWorkspacePath(filePath)
      await shell.openPath(safePath)
    }
  )

  // 将剪贴板文本写入临时预览文件
  ipcMain.handle(
    AGENT_IPC_CHANNELS.WRITE_CLIPBOARD_PREVIEW,
    async (_, filename: string, content: string): Promise<string> => {
      if (typeof filename !== 'string' || !filename) {
        throw new Error('filename 必须是非空字符串')
      }
      if (typeof content !== 'string') {
        throw new Error('content 必须是字符串')
      }

      const { isAbsolute, relative, resolve } = await import('node:path')
      const { existsSync, mkdirSync } = await import('node:fs')
      const { writeFile } = await import('node:fs/promises')

      const tmpDir = getPreviewTempDir()
      if (!existsSync(tmpDir)) {
        mkdirSync(tmpDir, { recursive: true })
      }

      // 安全文件名：替换路径分隔符和特殊字符，防止目录穿越
      const safeFilename = filename.replace(/[<>:"/\\|?*]/g, '_').replace(/^\.+/, '_')
      const tmpPath = resolve(tmpDir, safeFilename)

      // 确保 resolve 后的路径仍在 tmpDir 内，兼容 Windows 路径分隔符
      const relativePath = relative(tmpDir, tmpPath)
      if (!relativePath || relativePath.startsWith('..') || isAbsolute(relativePath)) {
        throw new Error('文件名越界')
      }

      await writeFile(tmpPath, content, 'utf-8')
      console.log(`[IPC] clipboard 预览文件已写入: ${tmpPath}`)
      return tmpPath
    }
  )

  // 在系统文件管理器中显示文件
  ipcMain.handle(
    AGENT_IPC_CHANNELS.SHOW_IN_FOLDER,
    async (_, filePath: string): Promise<void> => {
      const safePath = resolveWorkspacePath(filePath)
      shell.showItemInFolder(safePath)
    }
  )

  // 解析文件路径并读取内容（供内联预览使用）
  ipcMain.handle(
    'file:resolve-and-read',
    async (_, filePath: string, access?: FileAccessOptions | string[]): Promise<{ resolvedPath: string; content: string } | null> => {
      const { resolveAndReadFile, resolveFilePath } = await import('./lib/file-preview-service')
      const options = normalizeFileAccessOptions(access)
      const allowedBasePaths = getAllowedCandidateBasePaths(options)
      const resolved = resolveFilePath(filePath, allowedBasePaths, options?.exactPath)
      if (!resolved || !isPathAllowed(resolved, options)) {
        console.warn('[IPC] file:resolve-and-read 拒绝越界路径:', resolved ?? filePath)
        return null
      }
      const result = resolveAndReadFile(resolved, undefined, true)
      return result
    }
  )

  // 写入文本文件（供 Markdown 内联编辑使用）
  ipcMain.handle(
    'file:write-text',
    async (_, filePath: string, content: string, access?: FileAccessOptions | string[]): Promise<boolean> => {
      if (typeof content !== 'string') return false
      const { writeFileSync } = await import('node:fs')
      const { resolveFilePath } = await import('./lib/file-preview-service')
      const options = normalizeFileAccessOptions(access)
      if (options?.projectWorkspace) return false
      const allowedBasePaths = getAllowedCandidateBasePaths(options)
      const resolved = resolveFilePath(filePath, allowedBasePaths, options?.exactPath)
      if (!resolved || !isPathAllowed(resolved, options)) {
        console.warn('[IPC] file:write-text 拒绝越界路径:', resolved ?? filePath)
        return false
      }
      writeFileSync(resolved, content, 'utf-8')
      return true
    }
  )

  // 仅解析文件路径（供 PDF/图片等用 file:// 加载）
  ipcMain.handle(
    'file:resolve-path',
    async (_, filePath: string, access?: FileAccessOptions | string[]): Promise<ResolvedFileUrl | null> => {
      const { resolveFilePath } = await import('./lib/file-preview-service')
      const options = normalizeFileAccessOptions(access)
      const result = resolveFilePath(filePath, getAllowedCandidateBasePaths(options), options?.exactPath)
      if (result && !isPathAllowed(result, options)) {
        console.warn('[IPC] file:resolve-path 拒绝越界路径:', result)
        return null
      }
      return result ? { url: registerPromaFilePath(result), resolvedPath: result } : null
    }
  )

  // 解析 HTML 文件为受管内联预览 URL（iframe 渲染用）
  //
  // 父目录整体授权时注册「目录」URL，让 HTML 内的相对 CSS/JS/图片也能加载；
  // 单文件授权（如会话附件）只注册文件本身，避免因预览把权限扩张到整个父目录。
  ipcMain.handle(
    'file:resolve-html-preview-path',
    async (_, filePath: string, access?: FileAccessOptions | string[]): Promise<ResolvedFileUrl | null> => {
      const { basename } = await import('node:path')
      const { resolveFilePath } = await import('./lib/file-preview-service')
      const options = normalizeFileAccessOptions(access)
      const resolved = resolveFilePath(filePath, getAllowedCandidateBasePaths(options), options?.exactPath)
      if (!resolved || !isPathAllowed(resolved, options)) {
        console.warn('[IPC] file:resolve-html-preview-path 拒绝越界路径:', resolved ?? filePath)
        return null
      }
      const parentDir = dirname(resolved)
      try {
        if (isPathAllowed(parentDir, options)) {
          const directoryUrl = registerPromaDirectoryPath(parentDir)
          return { url: `${directoryUrl}/${encodeURIComponent(basename(resolved))}` }
        }
        return { url: registerPromaFilePath(resolved) }
      } catch (err) {
        console.warn(
          '[IPC] file:resolve-html-preview-path 无法注册预览路径:',
          resolved,
          err instanceof Error ? err.message : err
        )
        return null
      }
    }
  )

  // 为内联 PDF 预览生成临时 HTML 文件，返回文件路径
  ipcMain.handle(
    'file:prepare-pdf-preview',
    async (_, filePath: string, access?: FileAccessOptions | string[]): Promise<{ tmpHtmlUrl: string } | null> => {
      const { preparePdfPreview, resolveFilePath } = await import('./lib/file-preview-service')
      const options = normalizeFileAccessOptions(access)
      const allowedBasePaths = getAllowedCandidateBasePaths(options)
      const resolved = resolveFilePath(filePath, allowedBasePaths, options?.exactPath)
      if (!resolved || !isPathAllowed(resolved, options)) {
        console.warn('[IPC] file:prepare-pdf-preview 拒绝越界路径:', resolved ?? filePath)
        return null
      }
      const result = await preparePdfPreview(resolved, undefined, true)
      return result ? { tmpHtmlUrl: result.tmpHtmlUrl } : null
    }
  )

  // DOCX 转 HTML（内联预览使用 mammoth）
  ipcMain.handle(
    'file:docx-to-html',
    async (_, filePath: string, access?: FileAccessOptions | string[]): Promise<{ resolvedPath: string; html: string } | null> => {
      const { convertDocxToHtml, resolveFilePath } = await import('./lib/file-preview-service')
      const options = normalizeFileAccessOptions(access)
      const allowedBasePaths = getAllowedCandidateBasePaths(options)
      const resolved = resolveFilePath(filePath, allowedBasePaths, options?.exactPath)
      if (!resolved || !isPathAllowed(resolved, options)) {
        console.warn('[IPC] file:docx-to-html 拒绝越界路径:', resolved ?? filePath)
        return null
      }
      const result = await convertDocxToHtml(resolved, undefined, true)
      return result
    }
  )

  // XLSX/PPTX 转 HTML（内联预览使用 OOXML 解析）
  ipcMain.handle(
    'file:office-to-html',
    async (_, filePath: string, access?: FileAccessOptions | string[]): Promise<import('@gravitas/shared').OfficePreviewResult | null> => {
      const { convertOfficeToHtml, resolveFilePath } = await import('./lib/file-preview-service')
      const options = normalizeFileAccessOptions(access)
      const allowedBasePaths = getAllowedCandidateBasePaths(options)
      const resolved = resolveFilePath(filePath, allowedBasePaths, options?.exactPath)
      if (!resolved || !isPathAllowed(resolved, options)) {
        console.warn('[IPC] file:office-to-html 拒绝越界路径:', resolved ?? filePath)
        return null
      }
      return convertOfficeToHtml(resolved, undefined, true)
    }
  )

  // 读取文件为 base64（带路径校验，供内联图片预览等使用）
  ipcMain.handle(
    'file:read-binary-base64',
    async (_, filePath: string, access?: FileAccessOptions | string[], maxSize?: number): Promise<string | null> => {
      const { readFileSync, statSync } = await import('node:fs')
      const { resolveFilePath } = await import('./lib/file-preview-service')
      const options = normalizeFileAccessOptions(access)
      const resolved = resolveFilePath(filePath, getAllowedCandidateBasePaths(options), options?.exactPath)
      if (!resolved || !isPathAllowed(resolved, options)) return null
      const st = statSync(resolved)
      if (maxSize && st.size > maxSize) return null
      return readFileSync(resolved).toString('base64')
    }
  )

  // 重命名文件/目录
  ipcMain.handle(
    AGENT_IPC_CHANNELS.RENAME_FILE,
    async (_, filePath: string, newName: string): Promise<void> => {
      const { renameSync } = await import('node:fs')
      const { dirname, join, sep } = await import('node:path')

      if (newName.includes('/') || newName.includes('\\') || newName.includes('..') || newName.includes(sep)) {
        throw new Error('文件名不能包含路径分隔符或 ".."')
      }

      const safePath = resolveWorkspacePath(filePath)
      const newPath = join(dirname(safePath), newName)
      renameSync(safePath, newPath)
      console.log(`[Agent 文件] 已重命名: ${safePath} → ${newPath}`)
    }
  )

  // 移动文件/目录到目标目录
  ipcMain.handle(
    AGENT_IPC_CHANNELS.MOVE_FILE,
    async (_, filePath: string, targetDir: string): Promise<void> => {
      const { renameSync } = await import('node:fs')
      const { basename, join } = await import('node:path')

      const safePath = resolveWorkspacePath(filePath)
      const safeTarget = resolveWorkspacePath(targetDir)
      const newPath = join(safeTarget, basename(safePath))
      renameSync(safePath, newPath)
      console.log(`[Agent 文件] 已移动: ${safePath} → ${newPath}`)
    }
  )

  // 列出附加目录内容
  ipcMain.handle(
    AGENT_IPC_CHANNELS.LIST_ATTACHED_DIRECTORY,
    async (_, dirPath: string, access?: FileAccessOptions | string[]): Promise<FileEntry[]> => {
      const { readdirSync, statSync } = await import('node:fs')
      const { resolve } = await import('node:path')

      const safePath = resolve(dirPath)
      const options = normalizeFileAccessOptions(access)
      if (!isPathAllowed(safePath, options)) {
        throw new Error('访问路径不在允许范围内')
      }
      const entries: FileEntry[] = []
      const items = readdirSync(safePath, { withFileTypes: true })

      for (const item of items) {
        if (HIDDEN_FS_ENTRIES.has(item.name)) continue
        const fullPath = resolve(safePath, item.name)
        const isDirectory = item.isDirectory()
        const size = isDirectory ? undefined : statSync(fullPath).size
        entries.push({
          name: item.name,
          path: fullPath,
          isDirectory,
          size,
        })
      }

      // 目录在前，文件在后；隐藏文件（.开头）排在同类末尾
      entries.sort((a, b) => {
        if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1
        const aHidden = a.name.startsWith('.')
        const bHidden = b.name.startsWith('.')
        if (aHidden !== bHidden) return aHidden ? 1 : -1
        return a.name.localeCompare(b.name)
      })

      return entries
    }
  )

  // 读取附加目录文件内容为 base64（限制在已附加目录范围内，用于侧面板添加到聊天）
  ipcMain.handle(
    AGENT_IPC_CHANNELS.READ_ATTACHED_FILE,
    async (_, filePath: string, sessionId?: string, workspaceSlug?: string): Promise<string> => {
      if (!filePath || typeof filePath !== 'string') {
        throw new Error('无效的文件路径')
      }

      const { resolve, sep } = await import('node:path')
      const { readFile, stat, realpath } = await import('node:fs/promises')

      // 使用 realpath 解析符号链接，防止 symlink 绕过路径检查
      const safePath = await realpath(resolve(filePath)).catch(() => {
        throw new Error(`文件不存在: ${filePath}`)
      })

      // 收集所有允许的路径：会话/工作区附加目录、附加文件 + 工作区文件目录
      const allowedDirs: string[] = []
      const allowedFiles: string[] = []

      if (sessionId) {
        const meta = getAgentSessionMeta(sessionId)
        if (meta?.attachedDirectories) {
          allowedDirs.push(...meta.attachedDirectories)
        }
        if (meta?.attachedFiles) {
          allowedFiles.push(...meta.attachedFiles)
        }
      }
      if (workspaceSlug) {
        allowedDirs.push(...getWorkspaceAttachedDirectories(workspaceSlug))
        allowedFiles.push(...getWorkspaceAttachedFiles(workspaceSlug))
        allowedDirs.push(getWorkspaceFilesDir(workspaceSlug))
      }

      // 还允许访问 agent-workspaces 根目录下的文件（session 文件等）
      allowedDirs.push(getAgentWorkspacesDir())

      const resolvedAllowedDirs = await Promise.all(
        allowedDirs.map((dir) => realpath(resolve(dir)).catch(() => resolve(dir)))
      )
      const resolvedAllowedFiles = await Promise.all(
        allowedFiles.map((file) => realpath(resolve(file)).catch(() => resolve(file)))
      )
      const isAllowed = resolvedAllowedDirs.some((dir) => safePath.startsWith(dir + sep) || safePath === dir)
        || resolvedAllowedFiles.some((file) => safePath === file)
      if (!isAllowed) {
        throw new Error('访问路径不在允许范围内')
      }

      const MAX_FILE_SIZE = 20 * 1024 * 1024 // 20 MB
      const fileStat = await stat(safePath).catch(() => null)
      if (!fileStat) {
        throw new Error(`文件不存在: ${filePath}`)
      }
      if (fileStat.size > MAX_FILE_SIZE) {
        throw new Error(`文件过大（${Math.round(fileStat.size / 1024 / 1024)}MB），最大支持 20MB`)
      }

      const buffer = await readFile(safePath)
      return buffer.toString('base64')
    }
  )

  // 在文件管理器中显示附加目录文件
  ipcMain.handle(
    AGENT_IPC_CHANNELS.SHOW_ATTACHED_IN_FOLDER,
    async (_, filePath: string, access?: FileAccessOptions | string[]): Promise<void> => {
      const { resolve } = await import('node:path')
      const safePath = resolve(filePath)
      const options = normalizeFileAccessOptions(access)
      if (!isPathAllowed(safePath, options)) {
        console.warn('[IPC] show-attached-in-folder 拒绝越界路径:', safePath)
        return
      }
      shell.showItemInFolder(safePath)
    }
  )

  // 重命名附加目录文件/目录
  ipcMain.handle(
    AGENT_IPC_CHANNELS.RENAME_ATTACHED_FILE,
    async (_, filePath: string, newName: string, access?: FileAccessOptions | string[]): Promise<void> => {
      const { renameSync } = await import('node:fs')
      const { resolve, dirname, join, sep } = await import('node:path')

      if (newName.includes('/') || newName.includes('\\') || newName.includes('..') || newName.includes(sep)) {
        throw new Error('文件名不能包含路径分隔符或 ".."')
      }
      const safePath = resolve(filePath)
      const options = normalizeFileAccessOptions(access)
      if (!isPathAllowed(safePath, options)) {
        throw new Error('访问路径不在允许范围内')
      }
      const newPath = join(dirname(safePath), newName)
      renameSync(safePath, newPath)
      console.log(`[附加目录] 已重命名: ${safePath} → ${newPath}`)
    }
  )

  // 移动附加目录文件/目录
  ipcMain.handle(
    AGENT_IPC_CHANNELS.MOVE_ATTACHED_FILE,
    async (_, filePath: string, targetDir: string, access?: FileAccessOptions | string[]): Promise<void> => {
      const { renameSync } = await import('node:fs')
      const { resolve, basename, join } = await import('node:path')

      const safePath = resolve(filePath)
      const safeTarget = resolve(targetDir)
      const options = normalizeFileAccessOptions(access)
      if (!isPathAllowed(safePath, options) || !isPathAllowed(safeTarget, options)) {
        throw new Error('访问路径不在允许范围内')
      }
      const newPath = join(safeTarget, basename(safePath))
      renameSync(safePath, newPath)
      console.log(`[附加目录] 已移动: ${safePath} → ${newPath}`)
    }
  )

  // 检查路径类型（文件 or 目录），用于拖拽检测
  ipcMain.handle(
    AGENT_IPC_CHANNELS.CHECK_PATHS_TYPE,
    async (_, paths: string[]): Promise<{ directories: string[]; files: string[] }> => {
      const { statSync } = await import('node:fs')
      const directories: string[] = []
      const files: string[] = []
      for (const p of paths) {
        try {
          const stat = statSync(p)
          if (stat.isDirectory()) {
            directories.push(p)
          } else {
            files.push(p)
          }
        } catch {
          // 无法访问的路径忽略
        }
      }
      return { directories, files }
    }
  )

  // 搜索工作区文件（用于 @ 引用，递归扫描，支持附加目录）
  ipcMain.handle(
    AGENT_IPC_CHANNELS.SEARCH_WORKSPACE_FILES,
    async (_, rootPath: string, query: string, limit = 20, additionalPaths?: string[], sessionPaths?: string[]): Promise<FileSearchResult> => {
      const { readdirSync, statSync } = await import('node:fs')
      const { resolve, relative, basename } = await import('node:path')

      const safeRoot = resolve(rootPath)
      const ignoreDirs = new Set(['node_modules', '.git', 'dist', '.next', '__pycache__', '.venv', 'build', '.cache'])
      const ignoreFiles = new Set(['.DS_Store', '.Spotlight-V100', '.Trashes', 'Thumbs.db', 'desktop.ini'])
      const BROWSE_LIMIT_PER_GROUP = 2000
      const BROWSE_TOTAL_CAP = 3000

      // 按来源分组收集文件
      type Entry = { name: string; path: string; type: 'file' | 'dir'; source: 'session' | 'workspace' }
      const rootEntries: Entry[] = []
      const workspaceEntries: Entry[] = []

      function scan(
        dir: string,
        depth: number,
        baseRoot: string,
        target: Entry[],
        useAbsPath: boolean,
        source: 'session' | 'workspace',
      ): void {
        if (depth > 10) return
        try {
          const items = readdirSync(dir, { withFileTypes: true })
          for (const item of items) {
            if (ignoreFiles.has(item.name)) continue
            if (item.isDirectory() && ignoreDirs.has(item.name)) continue

            const fullPath = resolve(dir, item.name)
            const entryPath = useAbsPath ? fullPath : relative(baseRoot, fullPath)
            target.push({
              name: item.name,
              path: entryPath,
              type: item.isDirectory() ? 'dir' : 'file',
              source,
            })

            if (item.isDirectory()) {
              scan(fullPath, depth + 1, baseRoot, target, useAbsPath, source)
            }
          }
        } catch {
          // 忽略无权限的目录
        }
      }

      function addAttachedPath(pathValue: string, target: Entry[], source: 'session' | 'workspace'): void {
        try {
          const attachedPath = resolve(pathValue)
          const name = basename(attachedPath)
          if (ignoreFiles.has(name)) return

          const stats = statSync(attachedPath)
          if (stats.isFile()) {
            target.push({
              name,
              path: attachedPath,
              type: 'file',
              source,
            })
            return
          }

          if (!stats.isDirectory()) return
          if (ignoreDirs.has(name)) return

          target.push({
            name: name === 'workspace-files' ? '工作文件' : name,
            path: attachedPath,
            type: 'dir',
            source,
          })
          scan(attachedPath, 0, attachedPath, target, true, source)
        } catch {
          // 忽略不存在或无权限的附加路径
        }
      }

      // session 目录：相对路径
      scan(safeRoot, 0, safeRoot, rootEntries, false, 'session')

      // 会话级附加路径：绝对路径，标记为 session（归入会话文件分组）
      if (sessionPaths && sessionPaths.length > 0) {
        for (const sp of sessionPaths) {
          addAttachedPath(sp, rootEntries, 'session')
        }
      }

      // 工作区文件 + 工作区级附加路径：绝对路径，标记为 workspace
      if (additionalPaths && additionalPaths.length > 0) {
        for (const addPath of additionalPaths) {
          addAttachedPath(addPath, workspaceEntries, 'workspace')
        }
      }

      // 组内排序：目录优先，前缀匹配优先，路径短优先
      function sortGroup(entries: Entry[], q: string): void {
        entries.sort((a, b) => {
          const aStartsWith = a.name.toLowerCase().startsWith(q) ? 0 : 1
          const bStartsWith = b.name.toLowerCase().startsWith(q) ? 0 : 1
          if (aStartsWith !== bStartsWith) return aStartsWith - bStartsWith
          if (a.type === 'dir' && b.type !== 'dir') return -1
          if (a.type !== 'dir' && b.type === 'dir') return 1
          return a.path.length - b.path.length
        })
      }

      function matchEntries(entries: Entry[], q: string): Entry[] {
        return entries.filter((entry) => {
          const nameLower = entry.name.toLowerCase()
          const pathLower = entry.path.toLowerCase()
          if (nameLower.startsWith(q)) return true
          if (nameLower.includes(q) || pathLower.includes(q)) return true
          let qi = 0
          for (let i = 0; i < nameLower.length && qi < q.length; i++) {
            if (nameLower[i] === q[qi]) qi++
          }
          return qi === q.length
        })
      }

      // 目录优先排序：确保截断前所有目录（特别是顶层目录）排在前面
      function sortDirsFirst(entries: Entry[]): void {
        entries.sort((a, b) => {
          if (a.type === 'dir' && b.type !== 'dir') return -1
          if (a.type !== 'dir' && b.type === 'dir') return 1
          return a.path.length - b.path.length || a.name.localeCompare(b.name)
        })
      }

      const q = query.toLowerCase()

      if (!q) {
        // 空 query：目录优先排序后再截断，保证文件夹结构完整可见
        sortDirsFirst(rootEntries)
        sortDirsFirst(workspaceEntries)
        const maxPerGroup = Math.max(limit, BROWSE_LIMIT_PER_GROUP)
        const sessionSlice = rootEntries.slice(0, maxPerGroup)
        const workspaceSlice = workspaceEntries.slice(0, maxPerGroup)
        const combined = [...sessionSlice, ...workspaceSlice]
        const capped = combined.length > BROWSE_TOTAL_CAP ? combined.slice(0, BROWSE_TOTAL_CAP) : combined
        return {
          entries: capped,
          total: rootEntries.length + workspaceEntries.length,
          sessionEntries: sessionSlice,
          workspaceEntries: workspaceSlice,
        }
      }

      const sessionMatched = matchEntries(rootEntries, q)
      const workspaceMatched = matchEntries(workspaceEntries, q)
      sortGroup(sessionMatched, q)
      sortGroup(workspaceMatched, q)

      const totalMatched = sessionMatched.length + workspaceMatched.length
      let sessionSlice: Entry[]
      let workspaceSlice: Entry[]
      if (totalMatched <= limit) {
        sessionSlice = sessionMatched
        workspaceSlice = workspaceMatched
      } else {
        const sessionQuota = Math.max(
          sessionMatched.length > 0 ? 1 : 0,
          Math.round(limit * sessionMatched.length / totalMatched),
        )
        const workspaceQuota = Math.max(
          workspaceMatched.length > 0 ? 1 : 0,
          limit - sessionQuota,
        )
        sessionSlice = sessionMatched.slice(0, sessionQuota)
        workspaceSlice = workspaceMatched.slice(0, workspaceQuota)
      }

      return {
        entries: [...sessionSlice, ...workspaceSlice],
        total: sessionMatched.length + workspaceMatched.length,
        sessionEntries: sessionSlice,
        workspaceEntries: workspaceSlice,
      }
    }
  )

  // ===== Harness 策略（只读状态） =====
  ipcMain.handle(
    HARNESS_POLICY_IPC_CHANNELS.GET_STATE,
    async (): Promise<HarnessPolicyState> => {
      const { getHarnessSchedulerState } = await import('./lib/agent-runtime/harness-startup')
      return { ...buildHarnessPolicyState(), scheduler: getHarnessSchedulerState() }
    }
  )
  ipcMain.handle(HARNESS_POLICY_IPC_CHANNELS.SET_SCHEDULING, async (_, parallel: unknown): Promise<void> => {
    if (typeof parallel !== 'boolean') throw new Error('调度设置必须为布尔值')
    const { saveHarnessSchedulingForNextStartup } = await import('./lib/agent-runtime/harness-startup')
    const { getConfigDir } = await import('./lib/config-paths')
    await saveHarnessSchedulingForNextStartup(getConfigDir(), parallel)
  })

  // ===== 系统提示词管理 =====

  // 获取系统提示词配置
  ipcMain.handle(
    SYSTEM_PROMPT_IPC_CHANNELS.GET_CONFIG,
    async (): Promise<SystemPromptConfig> => {
      return getSystemPromptConfig()
    }
  )

  // 创建提示词
  ipcMain.handle(
    SYSTEM_PROMPT_IPC_CHANNELS.CREATE,
    async (_, input: SystemPromptCreateInput): Promise<SystemPrompt> => {
      return createSystemPrompt(input)
    }
  )

  // 更新提示词
  ipcMain.handle(
    SYSTEM_PROMPT_IPC_CHANNELS.UPDATE,
    async (_, id: string, input: SystemPromptUpdateInput): Promise<SystemPrompt> => {
      return updateSystemPrompt(id, input)
    }
  )

  // 删除提示词
  ipcMain.handle(
    SYSTEM_PROMPT_IPC_CHANNELS.DELETE,
    async (_, id: string): Promise<void> => {
      return deleteSystemPrompt(id)
    }
  )

  // 更新追加日期时间和用户名开关
  ipcMain.handle(
    SYSTEM_PROMPT_IPC_CHANNELS.UPDATE_APPEND_SETTING,
    async (_, enabled: boolean): Promise<void> => {
      return updateAppendSetting(enabled)
    }
  )

  // 设置默认提示词
  ipcMain.handle(
    SYSTEM_PROMPT_IPC_CHANNELS.SET_DEFAULT,
    async (_, id: string | null): Promise<void> => {
      return setDefaultPrompt(id)
    }
  )

  // ===== GitHub Release =====

  // 获取最新 Release
  ipcMain.handle(
    GITHUB_RELEASE_IPC_CHANNELS.GET_LATEST_RELEASE,
    async (): Promise<GitHubRelease | null> => {
      return getLatestRelease()
    }
  )

  // 获取 Release 列表：本地 release-notes 优先，GitHub Releases 作补充（fork 仓库可能未发布）
  ipcMain.handle(
    GITHUB_RELEASE_IPC_CHANNELS.LIST_RELEASES,
    async (_, options?: GitHubReleaseListOptions): Promise<GitHubRelease[]> => {
      const perPage = options?.perPage ?? 10
      const local = listLocalReleases()
      try {
        const github = await listGitHubReleases(options)
        return mergeReleases(local, github).slice(0, perPage)
      } catch (error) {
        console.warn('[版本历史] GitHub 拉取失败，仅展示本地版本历史:', error)
        return local.slice(0, perPage)
      }
    }
  )

  // 获取指定版本的 Release
  ipcMain.handle(
    GITHUB_RELEASE_IPC_CHANNELS.GET_RELEASE_BY_TAG,
    async (_, tag: string): Promise<GitHubRelease | null> => {
      return getReleaseByTag(tag)
    }
  )

  // ===== 飞书集成 =====

  // --- 旧 API（向后兼容，操作 bots[0]）---

  // 获取飞书配置
  ipcMain.handle(
    FEISHU_IPC_CHANNELS.GET_CONFIG,
    async (): Promise<FeishuConfig> => {
      return getFeishuConfig()
    }
  )

  // 获取解密后的 App Secret
  ipcMain.handle(
    FEISHU_IPC_CHANNELS.GET_DECRYPTED_SECRET,
    async (): Promise<string> => {
      return getDecryptedAppSecret()
    }
  )

  // 保存飞书配置（旧格式，操作 bots[0]）
  ipcMain.handle(
    FEISHU_IPC_CHANNELS.SAVE_CONFIG,
    async (_, input: FeishuConfigInput): Promise<FeishuConfig> => {
      const config = saveFeishuConfig(input)
      // 配置变更后，重启对应的 Bot
      const multi = getFeishuMultiBotConfig()
      const firstBot = multi.bots[0]
      if (firstBot) {
        if (input.enabled && input.appId && input.appSecret) {
          await feishuBridgeManager.restartBot(firstBot.id)
        } else if (!input.enabled) {
          feishuBridgeManager.stopBot(firstBot.id)
        }
      }
      return config
    }
  )

  // 启动飞书 Bridge（旧格式，启动所有 Bot）
  ipcMain.handle(
    FEISHU_IPC_CHANNELS.START_BRIDGE,
    async (): Promise<void> => {
      await feishuBridgeManager.startAll()
    }
  )

  // 停止飞书 Bridge（旧格式，停止所有 Bot）
  ipcMain.handle(
    FEISHU_IPC_CHANNELS.STOP_BRIDGE,
    async (): Promise<void> => {
      feishuBridgeManager.stopAll()
    }
  )

  // 获取飞书 Bridge 状态（旧格式，返回第一个 Bot 状态）
  ipcMain.handle(
    FEISHU_IPC_CHANNELS.GET_STATUS,
    async (): Promise<FeishuBridgeState> => {
      const states = feishuBridgeManager.getStates()
      const first = Object.values(states.bots)[0]
      return first ?? { status: 'disconnected', activeBindings: 0 }
    }
  )

  // --- 新 API（多 Bot v2）---

  // 获取多 Bot 配置
  ipcMain.handle(
    FEISHU_IPC_CHANNELS.GET_MULTI_CONFIG,
    async () => {
      return getFeishuMultiBotConfig()
    }
  )

  // 保存单个 Bot 配置
  ipcMain.handle(
    FEISHU_IPC_CHANNELS.SAVE_BOT_CONFIG,
    async (_, input: import('@gravitas/shared').FeishuBotConfigInput) => {
      const saved = saveFeishuBotConfig(input)
      // 配置变更后自动重启或停止（不阻塞保存结果）
      if (saved.enabled && saved.appId && saved.appSecret) {
        feishuBridgeManager.restartBot(saved.id).catch((err) => {
          console.error(`[飞书 IPC] Bot "${saved.name}" 重启失败:`, err)
        })
      } else {
        feishuBridgeManager.stopBot(saved.id)
      }
      // 若该 Bot 正被项目管理 Todo 使用且凭证已不完整，则关闭飞书 Todo，避免同步时静默失败
      const s = getSettings()
      if (s.feishuTodo?.enabled && s.feishuTodo.botId === saved.id && (!saved.enabled || !saved.appId || !saved.appSecret)) {
        updateSettings({ feishuTodo: { enabled: false, botId: saved.id } })
        console.warn(`[飞书 IPC] Todo 使用的 Bot "${saved.name}" 凭证不完整，飞书 Todo 同步已关闭`)
      }
      return saved
    }
  )

  // 删除 Bot
  ipcMain.handle(
    FEISHU_IPC_CHANNELS.REMOVE_BOT,
    async (_, botId: string) => {
      feishuBridgeManager.stopBot(botId)
      const removed = removeFeishuBot(botId)
      // 若被删除的 Bot 正被项目管理 Todo 使用，重置飞书 Todo 配置，避免悬空引用
      const settings = getSettings()
      if (settings.feishuTodo?.enabled && settings.feishuTodo.botId === botId) {
        updateSettings({ feishuTodo: { enabled: false } })
      }
      return removed
    }
  )

  // 获取单个 Bot 解密 Secret
  ipcMain.handle(
    FEISHU_IPC_CHANNELS.GET_BOT_DECRYPTED_SECRET,
    async (_, botId: string) => {
      return getDecryptedBotAppSecret(botId)
    }
  )

  // 启动单个 Bot
  ipcMain.handle(
    FEISHU_IPC_CHANNELS.START_BOT,
    async (_, botId: string) => {
      await feishuBridgeManager.startBot(botId)
    }
  )

  // 停止单个 Bot
  ipcMain.handle(
    FEISHU_IPC_CHANNELS.STOP_BOT,
    async (_, botId: string) => {
      feishuBridgeManager.stopBot(botId)
    }
  )

  // 获取多 Bot 状态
  ipcMain.handle(
    FEISHU_IPC_CHANNELS.GET_MULTI_STATUS,
    async () => {
      return feishuBridgeManager.getStates()
    }
  )

  // ===== 飞书扫码创建（注册）机器人 =====

  /** 当前进行中的注册流程 AbortController（同一时间只允许一个） */
  let activeRegisterAbort: AbortController | null = null

  // 启动扫码注册流程
  ipcMain.handle(
    FEISHU_IPC_CHANNELS.REGISTER_APP_START,
    async (event): Promise<FeishuRegisterAppResult> => {
      // 同一时间只允许一个注册流程；重复启动时先中断前一个
      if (activeRegisterAbort) {
        activeRegisterAbort.abort()
      }
      const abort = new AbortController()
      activeRegisterAbort = abort

      try {
        const lark = await import('@larksuiteoapi/node-sdk')
        const QRCode = (await import('qrcode')).default
        const result = await lark.registerApp({
          source: 'proma-mit',
          signal: abort.signal,
          onQRCodeReady: async (info) => {
            if (event.sender.isDestroyed()) return
            let dataUrl = ''
            try {
              dataUrl = await QRCode.toDataURL(info.url, { width: 280, margin: 2, errorCorrectionLevel: 'M' })
            } catch (err) {
              console.error('[飞书扫码注册] 二维码生成失败:', err)
            }
            if (event.sender.isDestroyed()) return
            const payload: FeishuRegisterAppQRCode = { url: info.url, dataUrl, expireIn: info.expireIn }
            event.sender.send(FEISHU_IPC_CHANNELS.REGISTER_APP_QRCODE, payload)
          },
          onStatusChange: (info) => {
            if (event.sender.isDestroyed()) return
            const payload: FeishuRegisterAppStatus = { status: info.status, interval: info.interval }
            event.sender.send(FEISHU_IPC_CHANNELS.REGISTER_APP_STATUS, payload)
          },
        })
        return {
          appId: result.client_id,
          appSecret: result.client_secret,
          tenantBrand: result.user_info?.tenant_brand,
          operatorOpenId: result.user_info?.open_id,
        }
      } finally {
        if (activeRegisterAbort === abort) {
          activeRegisterAbort = null
        }
      }
    }
  )

  // 取消扫码注册流程
  ipcMain.handle(
    FEISHU_IPC_CHANNELS.REGISTER_APP_CANCEL,
    async (): Promise<void> => {
      activeRegisterAbort?.abort()
      activeRegisterAbort = null
    }
  )

  // 测试飞书连接
  ipcMain.handle(
    FEISHU_IPC_CHANNELS.TEST_CONNECTION,
    async (_, appId: string, appSecret: string): Promise<FeishuTestResult> => {
      return feishuBridgeManager.testConnection(appId, appSecret)
    }
  )

  // 获取活跃绑定列表
  ipcMain.handle(
    FEISHU_IPC_CHANNELS.LIST_BINDINGS,
    async (): Promise<FeishuChatBinding[]> => {
      return feishuBridgeManager.listAllBindings()
    }
  )

  // 更新绑定（工作区/会话）
  ipcMain.handle(
    FEISHU_IPC_CHANNELS.UPDATE_BINDING,
    async (_, input: FeishuUpdateBindingInput): Promise<FeishuChatBinding | null> => {
      const bridge = feishuBridgeManager.findBridgeByChatId(input.chatId)
      return bridge?.updateBinding(input) ?? null
    }
  )

  // 移除绑定
  ipcMain.handle(
    FEISHU_IPC_CHANNELS.REMOVE_BINDING,
    async (_, chatId: string): Promise<boolean> => {
      const bridge = feishuBridgeManager.findBridgeByChatId(chatId)
      return bridge?.removeBinding(chatId) ?? false
    }
  )

  // 上报用户在场状态
  ipcMain.handle(
    FEISHU_IPC_CHANNELS.REPORT_PRESENCE,
    async (_, report: FeishuPresenceReport): Promise<void> => {
      presenceService.updatePresence(report)
    }
  )

  // 设置会话通知模式
  ipcMain.handle(
    FEISHU_IPC_CHANNELS.SET_SESSION_NOTIFY,
    async (_, sessionId: string, mode: FeishuNotifyMode): Promise<void> => {
      // 通知模式需要发到所有 Bridge（不确定哪个 Bridge 持有该 session）
      for (const bridge of feishuBridgeManager.getAllBridges().values()) {
        bridge.setSessionNotifyMode(sessionId, mode)
      }
    }
  )

  // ===== 钉钉集成 =====

  // 获取钉钉配置（旧 API，向后兼容）
  ipcMain.handle(
    DINGTALK_IPC_CHANNELS.GET_CONFIG,
    async (): Promise<DingTalkConfig> => {
      return getDingTalkConfig()
    }
  )

  // 获取解密后的 Client Secret（旧 API，向后兼容）
  ipcMain.handle(
    DINGTALK_IPC_CHANNELS.GET_DECRYPTED_SECRET,
    async (): Promise<string> => {
      return getDecryptedClientSecret()
    }
  )

  // 保存钉钉配置（旧 API，向后兼容）
  ipcMain.handle(
    DINGTALK_IPC_CHANNELS.SAVE_CONFIG,
    async (_, input: DingTalkConfigInput): Promise<DingTalkConfig> => {
      return saveDingTalkConfig(input)
    }
  )

  // 测试钉钉连接
  ipcMain.handle(
    DINGTALK_IPC_CHANNELS.TEST_CONNECTION,
    async (_, clientId: string, clientSecret: string): Promise<DingTalkTestResult> => {
      return dingtalkBridgeManager.testConnection(clientId, clientSecret)
    }
  )

  // 启动钉钉 Bridge（旧 API，启动第一个 Bot）
  ipcMain.handle(
    DINGTALK_IPC_CHANNELS.START_BRIDGE,
    async (): Promise<void> => {
      await dingtalkBridgeManager.startAll()
    }
  )

  // 停止钉钉 Bridge（旧 API，停止所有 Bot）
  ipcMain.handle(
    DINGTALK_IPC_CHANNELS.STOP_BRIDGE,
    async (): Promise<void> => {
      dingtalkBridgeManager.stopAll()
    }
  )

  // 获取钉钉 Bridge 状态（旧 API，返回第一个 Bot 状态）
  ipcMain.handle(
    DINGTALK_IPC_CHANNELS.GET_STATUS,
    async (): Promise<DingTalkBridgeState> => {
      const states = dingtalkBridgeManager.getStates()
      const first = Object.values(states.bots)[0]
      return first ?? { status: 'disconnected' }
    }
  )

  // --- 钉钉多 Bot v2 API ---

  // 获取多 Bot 配置
  ipcMain.handle(
    DINGTALK_IPC_CHANNELS.GET_MULTI_CONFIG,
    async () => {
      return getDingTalkMultiBotConfig()
    }
  )

  // 保存单个 Bot 配置
  ipcMain.handle(
    DINGTALK_IPC_CHANNELS.SAVE_BOT_CONFIG,
    async (_, input: import('@gravitas/shared').DingTalkBotConfigInput) => {
      const saved = saveDingTalkBotConfig(input)
      // 配置变更后自动重启或停止（不阻塞保存结果）
      if (saved.enabled && saved.clientId && saved.clientSecret) {
        dingtalkBridgeManager.restartBot(saved.id).catch((err) => {
          console.error(`[钉钉 IPC] Bot "${saved.name}" 重启失败:`, err)
        })
      } else {
        dingtalkBridgeManager.stopBot(saved.id)
      }
      // 若该 Bot 正被项目管理 Todo 使用，保存后校验凭证完整性
      const s = getSettings()
      if (s.dingtalkTodo?.enabled && s.dingtalkTodo.botId === saved.id) {
        try {
          const { syncProjectDingTalkTodoConfig } = await import('./lib/project-service')
          await syncProjectDingTalkTodoConfig()
        } catch (error) {
          console.error(`[项目钉钉 Todo] Bot "${saved.name}" 保存后校验失败:`, error)
        }
      }
      return saved
    }
  )

  // 删除 Bot
  ipcMain.handle(
    DINGTALK_IPC_CHANNELS.REMOVE_BOT,
    async (_, botId: string) => {
      dingtalkBridgeManager.stopBot(botId)
      const removed = removeDingTalkBot(botId)
      // 若被删除的 Bot 正被项目管理 Todo 使用，重置钉钉 Todo 配置，避免悬空引用
      const settings = getSettings()
      if (settings.dingtalkTodo?.enabled && settings.dingtalkTodo.botId === botId) {
        updateSettings({ dingtalkTodo: { enabled: false } })
      }
      return removed
    }
  )

  // 获取单个 Bot 解密 Secret
  ipcMain.handle(
    DINGTALK_IPC_CHANNELS.GET_BOT_DECRYPTED_SECRET,
    async (_, botId: string) => {
      return getDecryptedBotClientSecret(botId)
    }
  )

  // 启动单个 Bot
  ipcMain.handle(
    DINGTALK_IPC_CHANNELS.START_BOT,
    async (_, botId: string) => {
      await dingtalkBridgeManager.startBot(botId)
    }
  )

  // 停止单个 Bot
  ipcMain.handle(
    DINGTALK_IPC_CHANNELS.STOP_BOT,
    async (_, botId: string) => {
      dingtalkBridgeManager.stopBot(botId)
    }
  )

  // 获取多 Bot 状态
  ipcMain.handle(
    DINGTALK_IPC_CHANNELS.GET_MULTI_STATUS,
    async () => {
      return dingtalkBridgeManager.getStates()
    }
  )

  // ===== 微信集成 =====

  // 获取微信配置
  ipcMain.handle(
    WECHAT_IPC_CHANNELS.GET_CONFIG,
    async (): Promise<WeChatConfig> => {
      return getWeChatConfig()
    }
  )

  // 开始扫码登录
  ipcMain.handle(
    WECHAT_IPC_CHANNELS.START_LOGIN,
    async (): Promise<void> => {
      await wechatBridge.startLogin()
    }
  )

  // 登出
  ipcMain.handle(
    WECHAT_IPC_CHANNELS.LOGOUT,
    async (): Promise<void> => {
      wechatBridge.logout()
    }
  )

  // 启动 Bridge（用已有凭证）
  ipcMain.handle(
    WECHAT_IPC_CHANNELS.START_BRIDGE,
    async (): Promise<void> => {
      await wechatBridge.start()
    }
  )

  // 停止 Bridge
  ipcMain.handle(
    WECHAT_IPC_CHANNELS.STOP_BRIDGE,
    async (): Promise<void> => {
      wechatBridge.stop()
    }
  )

  // 获取 Bridge 状态
  ipcMain.handle(
    WECHAT_IPC_CHANNELS.GET_STATUS,
    async (): Promise<WeChatBridgeState> => {
      return wechatBridge.getStatus()
    }
  )

  console.log('[IPC] IPC 处理器注册完成')

  // 注册更新 IPC 处理器
  registerUpdaterIpc()

  // 启动时自动归档 + 每 24 小时定期检查
  const runAutoArchive = (): void => {
    try {
      const settings = getSettings()
      const days = settings.archiveAfterDays ?? 7
      if (days > 0) {
        const archivedChats = autoArchiveConversations(days)
        const archivedSessions = autoArchiveAgentSessions(days)
        if (archivedChats + archivedSessions > 0) {
          console.log(`[自动归档] 已归档 ${archivedChats} 个对话, ${archivedSessions} 个 Agent 会话`)
        }
      }
    } catch (error) {
      console.error('[自动归档] 自动归档失败:', error)
    }
  }

  runAutoArchive()
  setInterval(runAutoArchive, 24 * 60 * 60 * 1000)

  // ===== 存储管理 =====

  ipcMain.handle(STORAGE_IPC_CHANNELS.GET_STATS, async () => {
    return calculateStorageStats()
  })

  ipcMain.handle(STORAGE_IPC_CHANNELS.CLEANUP, async (_, options: CleanupOptions) => {
    return cleanupStorage(options)
  })

  ipcMain.handle(STORAGE_IPC_CHANNELS.CLEANUP_TEMP, async () => {
    return cleanupTempFiles()
  })

  // 迁移取消时清理临时解压目录
  ipcMain.handle('migration:cancelImport', async (_, tempDir: string) => {
    if (tempDir && existsSync(tempDir) && tempDir.includes('proma-import-')) {
      rmSync(tempDir, { recursive: true, force: true })
      console.log(`[迁移] 已清理临时目录: ${tempDir}`)
    }
  })

  // 启动时自动清理临时文件
  const runStartupCleanup = async (): Promise<void> => {
    try {
      const settings = getSettings()
      if (settings.autoCleanupTempOnStart !== false) {
        const result = await cleanupTempFiles()
        if (result.freedBytes > 0) {
          console.log(`[存储清理] 启动时清理了 ${(result.freedBytes / 1024 / 1024).toFixed(1)} MB 临时文件`)
        }
      }
      const archiveDays = settings.autoCleanupArchivedDays ?? 0
      if (archiveDays > 0) {
        const result = await cleanupStorage({
          categories: ['agent-sessions', 'sdk-config'],
          orphansOnly: false,
          archivedBeforeDays: archiveDays,
        })
        if (result.freedBytes > 0) {
          console.log(`[存储清理] 启动时清理了 ${(result.freedBytes / 1024 / 1024).toFixed(1)} MB 归档数据`)
        }
      }
    } catch (e) {
      console.error('[存储清理] 启动时清理失败:', e)
    }
  }
  runStartupCleanup()

  // ===== 快速任务窗口 =====

  const quick = new QuickTaskDelivery(quickProfile() + '/quick-tasks', (data, target) => {
    if (data.mode === 'chat') {
      return getConversationMessages(target).some(message => message.role === 'user'
        && message.content.trim() === data.text.trim()
        && (data.files ?? []).every((file, i) => message.attachments?.[i]?.filename === file.filename))
    }
    return getAgentSessionSDKMessages(target).some(row => {
      if (row.type !== 'user') return false
      const content = (row.message as { content?: unknown } | undefined)?.content
      if (!Array.isArray(content) && typeof content !== 'string') return false
      const text = typeof content === 'string' ? content
        : content.filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text).join('\n')
      return (data.files?.length ? text.trim().endsWith(data.text.trim()) : text.trim() === data.text.trim())
        && (data.files ?? []).every(file => text.includes('- ' + file.filename + ': '))
    })
  })
  let receiver: Electron.WebContents | undefined
  ipcMain.on(QUICK_TASK_IPC_CHANNELS.READY, (event, ready) => {
    const { getMainWindow } = require('./main-window') as typeof import('./main-window')
    if (event.sender !== getMainWindow()?.webContents || event.senderFrame !== event.sender.mainFrame) return
    receiver = ready === true ? event.sender : undefined
  })
  ipcMain.on(QUICK_TASK_IPC_CHANNELS.ACK, (event, id, accepted) => {
    if (event.sender === receiver && event.senderFrame === event.sender.mainFrame) quick.acknowledge(event.sender.id, id, accepted)
  })
  const requireQuickWindow = (event: Electron.IpcMainInvokeEvent) => {
    const panel = require('./lib/quick-task-window') as typeof import('./lib/quick-task-window')
    if (event.sender !== panel.getQuickTaskWindow()?.webContents || event.senderFrame !== event.sender.mainFrame) {
      throw Error('快速任务来源窗口无效')
    }
    return panel
  }
  ipcMain.handle(QUICK_TASK_IPC_CHANNELS.RESTORE, event => {
    requireQuickWindow(event)
    return quick.restore()
  })
  ipcMain.handle(QUICK_TASK_IPC_CHANNELS.SAVE, (event, input: unknown) => {
    requireQuickWindow(event)
    if (!isQuickCommand(input, true)) throw Error('草稿无效')
    quick.save(input)
  })
  ipcMain.handle(QUICK_TASK_IPC_CHANNELS.SUBMIT, async (event, input: unknown) => {
    if (!isQuickCommand(input)) throw Error('快速任务参数无效')
    const panel = requireQuickWindow(event)
    const { getMainWindow } = await import('./main-window')
    const target = getMainWindow()
    if (!target || target.isDestroyed() || receiver !== target.webContents || receiver.isLoadingMainFrame()) {
      throw Error('主窗口未就绪，草稿已保留')
    }
    await quick.send(input, receiver.id, () => target.webContents.send(QUICK_TASK_IPC_CHANNELS.OPEN_SESSION, input))
    panel.hideQuickTaskWindow()
    if (!target.isDestroyed()) { target.show(); target.focus() }
  })

  // 隐藏快速任务窗口
  ipcMain.handle(
    QUICK_TASK_IPC_CHANNELS.HIDE,
    async (): Promise<void> => {
      const { hideQuickTaskWindow } = await import('./lib/quick-task-window')
      hideQuickTaskWindow()
    }
  )

  // 重新注册全局快捷键（设置中修改快捷键后调用）
  ipcMain.handle(
    QUICK_TASK_IPC_CHANNELS.REREGISTER_GLOBAL_SHORTCUTS,
    async (): Promise<Record<string, boolean>> => {
      const { reregisterAllGlobalShortcuts } = await import('./lib/global-shortcut-service')
      return reregisterAllGlobalShortcuts()
    }
  )

  // ===== 语音输入 =====

  ipcMain.handle(
    VOICE_DICTATION_IPC_CHANNELS.GET_SETTINGS,
    async (): Promise<VoiceDictationSettings> => {
      const { getVoiceDictationSettings } = await import('./lib/voice-dictation-settings-service')
      return getVoiceDictationSettings()
    }
  )

  ipcMain.handle(
    VOICE_DICTATION_IPC_CHANNELS.UPDATE_SETTINGS,
    async (_, updates: VoiceDictationSettingsUpdate): Promise<VoiceDictationSettings> => {
      const { updateVoiceDictationSettings } = await import('./lib/voice-dictation-settings-service')
      return updateVoiceDictationSettings(updates)
    }
  )

  ipcMain.handle(
    VOICE_DICTATION_IPC_CHANNELS.TEST_CONNECTION,
    async (_, updates?: VoiceDictationSettingsUpdate): Promise<VoiceDictationTestResult> => {
      const { getVoiceDictationSettings } = await import('./lib/voice-dictation-settings-service')
      const { testDoubaoAsrConnection } = await import('./lib/doubao-asr-service')
      const settings = { ...getVoiceDictationSettings(), ...(updates ?? {}) }
      return testDoubaoAsrConnection(settings)
    }
  )

  ipcMain.handle(
    VOICE_DICTATION_IPC_CHANNELS.TOGGLE,
    async (event): Promise<void> => {
      const { toggleVoiceDictationWindow } = await import('./lib/voice-dictation-window')
      const sourceWindow = BrowserWindow.fromWebContents(event.sender)
      toggleVoiceDictationWindow({ targetIsProma: !!sourceWindow })
    }
  )

  ipcMain.handle(
    VOICE_DICTATION_IPC_CHANNELS.START,
    async (event, input: VoiceDictationStartInput): Promise<void> => {
      const { getVoiceDictationSettings } = await import('./lib/voice-dictation-settings-service')
      const { startDoubaoAsrSession } = await import('./lib/doubao-asr-service')
      const win = BrowserWindow.fromWebContents(event.sender)
      if (!win) throw new Error('语音输入窗口不存在')
      await startDoubaoAsrSession(input.sessionId, getVoiceDictationSettings(), win)
    }
  )

  ipcMain.handle(
    VOICE_DICTATION_IPC_CHANNELS.SEND_AUDIO,
    async (_, input: VoiceDictationAudioChunkInput): Promise<void> => {
      const { sendDoubaoAsrAudio } = await import('./lib/doubao-asr-service')
      sendDoubaoAsrAudio(input.sessionId, input.data)
    }
  )

  ipcMain.handle(
    VOICE_DICTATION_IPC_CHANNELS.STOP,
    async (_, input: VoiceDictationStopInput): Promise<void> => {
      const { stopDoubaoAsrSession } = await import('./lib/doubao-asr-service')
      await stopDoubaoAsrSession(input.sessionId)
    }
  )

  ipcMain.handle(
    VOICE_DICTATION_IPC_CHANNELS.CANCEL,
    async (_, input: VoiceDictationStopInput): Promise<void> => {
      const { cancelDoubaoAsrSession } = await import('./lib/doubao-asr-service')
      cancelDoubaoAsrSession(input.sessionId)
    }
  )

  ipcMain.handle(
    VOICE_DICTATION_IPC_CHANNELS.COMMIT,
    async (_, input: VoiceDictationCommitInput): Promise<VoiceDictationCommitResult> => {
      const { getVoiceDictationSettings } = await import('./lib/voice-dictation-settings-service')
      const { commitVoiceDictationText } = await import('./lib/text-output-service')
      return commitVoiceDictationText(input.text, getVoiceDictationSettings())
    }
  )

  ipcMain.handle(
    VOICE_DICTATION_IPC_CHANNELS.HIDE,
    async (): Promise<void> => {
      const { hideVoiceDictationWindow } = await import('./lib/voice-dictation-window')
      hideVoiceDictationWindow()
    }
  )

  ipcMain.handle(
    VOICE_DICTATION_IPC_CHANNELS.RESIZE,
    async (_, input: VoiceDictationResizeInput): Promise<void> => {
      const { resizeVoiceDictationWindow } = await import('./lib/voice-dictation-window')
      resizeVoiceDictationWindow(input.height)
    }
  )

  ipcMain.handle(
    VOICE_DICTATION_IPC_CHANNELS.CHECK_MIC_PERMISSION,
    async (): Promise<MicPermissionResult> => {
      const { checkMicrophonePermission } = await import('./lib/microphone-permission-service')
      return checkMicrophonePermission()
    }
  )

  ipcMain.handle(
    VOICE_DICTATION_IPC_CHANNELS.REQUEST_MIC_PERMISSION,
    async (): Promise<MicPermissionResult> => {
      const { requestMicrophonePermission } = await import('./lib/microphone-permission-service')
      return requestMicrophonePermission()
    }
  )

  // ===== 数据迁移 =====

  ipcMain.handle('migration:getExportPreview', async (_, workspaceId: string) => {
    const { getExportPreview } = await import('./lib/migration-service')
    return getExportPreview(workspaceId)
  })

  ipcMain.handle('migration:getShareExportPreview', async () => {
    const { getShareExportPreview } = await import('./lib/migration-service')
    return getShareExportPreview()
  })

  ipcMain.handle('migration:export', async (_, options) => {
    const { exportData } = await import('./lib/migration-service')
    return exportData(options)
  })

  ipcMain.handle('migration:exportV2', async (_, options) => {
    const { exportDataV2 } = await import('./lib/migration-service')
    return exportDataV2(options)
  })

  ipcMain.handle('migration:parseImportFile', async (_, filePath: string) => {
    const { parseImportFile } = await import('./lib/migration-service')
    return parseImportFile(filePath)
  })

  ipcMain.handle('migration:confirmImport', async (_, options) => {
    const { confirmImport } = await import('./lib/migration-service')
    return confirmImport(options)
  })

  ipcMain.handle('migration:openFileDialog', async () => {
    const { dialog } = await import('electron')
    const result = await dialog.showOpenDialog({
      title: '选择迁移文件',
      filters: [
        { name: 'Gravitas 迁移文件', extensions: ['gravi-backup', 'gravi-team'] },
        { name: '所有文件', extensions: ['*'] },
      ],
      properties: ['openFile'],
    })
    return result.canceled ? null : result.filePaths[0]
  })

  ipcMain.handle('migration:saveFileDialog', async (_, mode: string) => {
    const { dialog } = await import('electron')
    const ext = mode === 'personal' ? 'gravi-backup' : 'gravi-team'
    const defaultName = `gravitas-migration-${new Date().toISOString().slice(0, 10)}.${ext}`
    const result = await dialog.showSaveDialog({
      title: '保存迁移文件',
      defaultPath: defaultName,
      filters: [
        { name: mode === 'personal' ? 'Gravitas 个人备份' : 'Gravitas 团队包', extensions: [ext] },
      ],
    })
    return result.canceled ? null : result.filePath
  })

  // ===== 窗口控制（Windows 自定义标题栏按钮）=====

  ipcMain.handle(
    IPC_CHANNELS.WINDOW_MINIMIZE,
    async (event) => {
      const win = BrowserWindow.fromWebContents(event.sender)
      if (win && !win.isDestroyed()) win.minimize()
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.WINDOW_MAXIMIZE,
    async (event) => {
      const win = BrowserWindow.fromWebContents(event.sender)
      if (win && !win.isDestroyed()) {
        win.isMaximized() ? win.unmaximize() : win.maximize()
      }
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.WINDOW_CLOSE,
    async (event) => {
      const win = BrowserWindow.fromWebContents(event.sender)
      if (win && !win.isDestroyed()) win.close()
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.WINDOW_IS_MAXIMIZED,
    async (event) => {
      const win = BrowserWindow.fromWebContents(event.sender)
      return win && !win.isDestroyed() ? win.isMaximized() : false
    }
  )

  // ===== Workflow Mode IPC 处理器 =====
  const { registerWorkflowIpcHandlers } = require('./lib/workflow-ipc-handlers')
  registerWorkflowIpcHandlers()

  // ===== 主进程系统通知（P0-3a） =====
  const { registerSystemNotificationIpc } = require('./lib/system-notification-service')
  registerSystemNotificationIpc()

  // ===== 扩展管理（P1-2） =====
  const { listPluginStates, setPluginEnabled } = require('./lib/plugin-manager') as { listPluginStates: () => unknown[]; setPluginEnabled: (id: string, enabled: boolean) => Promise<unknown> }
  ipcMain.handle(PLUGIN_IPC_CHANNELS.LIST, async (): Promise<unknown[]> => listPluginStates())
  ipcMain.handle(PLUGIN_IPC_CHANNELS.SET_ENABLED, async (_event, id: string, enabled: boolean): Promise<unknown> => setPluginEnabled(id, enabled))
  ipcMain.handle(PLUGIN_IPC_CHANNELS.IMPORT, async (_event, manifest: import('@gravitas/shared').PluginManifest): Promise<boolean> =>{
    const { importPluginFromManifest } = await import('./lib/plugin-manager')
    return importPluginFromManifest(manifest)
  })
  ipcMain.handle(PLUGIN_IPC_CHANNELS.DELETE, async (_event, id: string): Promise<boolean> => {
    const { removePlugin } = await import('./lib/plugin-manager')
    return removePlugin(id)
  })

  // ===== 运行记录（P2-1） =====
  const { getRunStore } = require('./lib/run-store') as { getRunStore: () => { query: (q: import('@gravitas/shared').RunRecordQuery) => import('@gravitas/shared').RunRecord[]; clear: () => void; exportToFile: (p: string, q?: import('@gravitas/shared').RunRecordQuery) => number } }
  ipcMain.handle(RUN_RECORD_IPC_CHANNELS.LIST, async (_event, query: import('@gravitas/shared').RunRecordQuery = {}): Promise<import('@gravitas/shared').RunRecord[]> => getRunStore().query(query))
  ipcMain.handle(RUN_RECORD_IPC_CHANNELS.CLEAR, async (): Promise<void> => getRunStore().clear())
  ipcMain.handle(RUN_RECORD_IPC_CHANNELS.EXPORT, async (event, query: import('@gravitas/shared').RunRecordQuery = {}): Promise<{ ok: boolean; count?: number; canceled?: boolean; error?: string }> => {
    const { dialog, BrowserWindow } = await import('electron')
    const win = BrowserWindow.fromWebContents(event.sender) ?? BrowserWindow.getFocusedWindow()
    const result = await dialog.showSaveDialog(win!, {
      title: '导出运行记录',
      defaultPath: `runs-${new Date().toISOString().slice(0, 10)}.jsonl`,
      filters: [{ name: 'JSONL 运行记录', extensions: ['jsonl'] }],
    })
    if (result.canceled || !result.filePath) return { ok: false, canceled: true }
    try {
      const count = getRunStore().exportToFile(result.filePath, query)
      return { ok: true, count }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  })

  // ===== Token 消耗统计 =====
  const { tokenUsageService } = require('./lib/token-usage-service') as { tokenUsageService: { query: (q: import('@gravitas/shared').TokenUsageQuery) => import('@gravitas/shared').TokenUsageRecord[]; aggregate: (q: import('@gravitas/shared').TokenUsageQuery) => import('@gravitas/shared').TokenUsageAggregate; listSessions: () => import('@gravitas/shared').TokenUsageSessionSummary[]; clear: () => void; getCostMiniLedger: (q: import('@gravitas/shared').TokenUsageQuery) => import('@gravitas/shared').CostMiniLedger } }
  ipcMain.handle(TOKEN_USAGE_IPC_CHANNELS.LIST, async (_event, query: import('@gravitas/shared').TokenUsageQuery = {}): Promise<import('@gravitas/shared').TokenUsageRecord[]> => tokenUsageService.query(query))
  ipcMain.handle(TOKEN_USAGE_IPC_CHANNELS.AGGREGATE, async (_event, query: import('@gravitas/shared').TokenUsageQuery = {}): Promise<import('@gravitas/shared').TokenUsageAggregate> => tokenUsageService.aggregate(query))
  ipcMain.handle(TOKEN_USAGE_IPC_CHANNELS.LIST_SESSIONS, async (): Promise<import('@gravitas/shared').TokenUsageSessionSummary[]> => tokenUsageService.listSessions())
  ipcMain.handle(TOKEN_USAGE_IPC_CHANNELS.CLEAR, async (): Promise<void> => tokenUsageService.clear())
  ipcMain.handle(TOKEN_USAGE_IPC_CHANNELS.COST_MINI_LEDGER, async (_event, query: import('@gravitas/shared').TokenUsageQuery = {}): Promise<import('@gravitas/shared').CostMiniLedger> => tokenUsageService.getCostMiniLedger(query))

  // ===== 验证器设置（固定基线验证配置，受保护存储） =====
  const verifierSettingsSvc = require('./lib/verifier-settings-service') as {
    verifierSettingsService: {
      list: () => import('@gravitas/shared').VerifierSummary[]
      save: (input: import('@gravitas/shared').SaveVerifierInput) => import('@gravitas/shared').VerifierSummary
    }
  }
  ipcMain.handle(VERIFIER_IPC_CHANNELS.LIST, async (): Promise<import('@gravitas/shared').VerifierSummary[]> => verifierSettingsSvc.verifierSettingsService.list())
  ipcMain.handle(VERIFIER_IPC_CHANNELS.SAVE, async (_event, input: import('@gravitas/shared').SaveVerifierInput): Promise<import('@gravitas/shared').VerifierSummary> => verifierSettingsSvc.verifierSettingsService.save(input))

  // ===== Goal 状态层（P0） =====
  const goalSvc = require('./lib/goal-service') as {
    applyWorkCommand: typeof import('./lib/goal-service').applyWorkCommand
    createGoal: (input: import('@gravitas/shared').GoalCreateInput) => import('@gravitas/shared').Goal
    getGoal: (id: string) => import('@gravitas/shared').Goal | undefined
    listGoals: (query: import('@gravitas/shared').GoalQuery) => import('@gravitas/shared').Goal[]
    updateGoal: (id: string, input: import('@gravitas/shared').GoalUpdateInput) => import('@gravitas/shared').Goal
    deleteGoal: (id: string) => void
    upsertGoalTodo: (goalId: string, input: import('@gravitas/shared').UpsertTodoInput) => import('@gravitas/shared').Goal
    updateGoalTodoStatus: (goalId: string, todoId: string, status: import('@gravitas/shared').GoalTodo['status']) => import('@gravitas/shared').Goal
    addGoalGate: (goalId: string, question: string) => import('@gravitas/shared').Goal
    resolveGoalGate: (goalId: string, gateId: string, resolution: string) => import('@gravitas/shared').Goal
    appendGoalEvidence: (goalId: string, evidence: string) => import('@gravitas/shared').Goal
    shouldGoalRun: (goalId: string) => { shouldRun: boolean; reason?: string }
    canGoalSpend: (goalId: string, usd: number) => { allowed: boolean; reason?: string }
    spendGoalBudget: (goalId: string, usd: number) => import('@gravitas/shared').Goal
    bindSessionToGoal: (sessionId: string, goalId: string) => { sessionId: string; goalId: string }
    unbindSessionGoal: (sessionId: string) => { sessionId: string }
    getSessionGoal: (sessionId: string) => import('@gravitas/shared').Goal | undefined
    listGoalSessions: (goalId: string) => Array<{ sessionId: string; title: string }>
  }
  ipcMain.handle(GOAL_IPC_CHANNELS.WORK, (_, command: import('@gravitas/shared').WorkCommand) => goalSvc.applyWorkCommand(command))
  ipcMain.handle(GOAL_IPC_CHANNELS.CREATE, async (_event, input: import('@gravitas/shared').GoalCreateInput): Promise<import('@gravitas/shared').Goal> => goalSvc.createGoal(input))
  ipcMain.handle(GOAL_IPC_CHANNELS.GET, async (_event, id: string): Promise<import('@gravitas/shared').Goal | null> => goalSvc.getGoal(id) ?? null)
  ipcMain.handle(GOAL_IPC_CHANNELS.LIST, async (_event, query: import('@gravitas/shared').GoalQuery = {}): Promise<import('@gravitas/shared').Goal[]> => goalSvc.listGoals(query))
  ipcMain.handle(GOAL_IPC_CHANNELS.UPDATE, async (_event, id: string, input: import('@gravitas/shared').GoalUpdateInput): Promise<import('@gravitas/shared').Goal> => goalSvc.updateGoal(id, input))
  ipcMain.handle(GOAL_IPC_CHANNELS.DELETE, async (_event, id: string): Promise<void> => goalSvc.deleteGoal(id))
  ipcMain.handle(GOAL_IPC_CHANNELS.UPSERT_TODO, async (_event, goalId: string, input: import('@gravitas/shared').UpsertTodoInput): Promise<import('@gravitas/shared').Goal> => goalSvc.upsertGoalTodo(goalId, input))
  ipcMain.handle(GOAL_IPC_CHANNELS.UPDATE_TODO_STATUS, async (_event, goalId: string, todoId: string, status: import('@gravitas/shared').GoalTodo['status']): Promise<import('@gravitas/shared').Goal> => goalSvc.updateGoalTodoStatus(goalId, todoId, status))
  ipcMain.handle(GOAL_IPC_CHANNELS.ADD_GATE, async (_event, goalId: string, question: string): Promise<import('@gravitas/shared').Goal> => goalSvc.addGoalGate(goalId, question))
  ipcMain.handle(GOAL_IPC_CHANNELS.RESOLVE_GATE, async (_event, goalId: string, gateId: string, resolution: string): Promise<import('@gravitas/shared').Goal> => goalSvc.resolveGoalGate(goalId, gateId, resolution))
  ipcMain.handle(GOAL_IPC_CHANNELS.APPEND_EVIDENCE, async (_event, goalId: string, evidence: string): Promise<import('@gravitas/shared').Goal> => goalSvc.appendGoalEvidence(goalId, evidence))
  ipcMain.handle(GOAL_IPC_CHANNELS.SHOULD_RUN, async (_event, goalId: string): Promise<{ shouldRun: boolean; reason?: string }> => goalSvc.shouldGoalRun(goalId))
  ipcMain.handle(GOAL_IPC_CHANNELS.CAN_SPEND, async (_event, goalId: string, usd: number): Promise<{ allowed: boolean; reason?: string }> => goalSvc.canGoalSpend(goalId, usd))
  ipcMain.handle(GOAL_IPC_CHANNELS.SPEND_BUDGET, async (_event, goalId: string, usd: number): Promise<import('@gravitas/shared').Goal> => goalSvc.spendGoalBudget(goalId, usd))
  ipcMain.handle(GOAL_IPC_CHANNELS.BIND_SESSION, async (_event, sessionId: string, goalId: string): Promise<{ sessionId: string; goalId: string }> => goalSvc.bindSessionToGoal(sessionId, goalId))
  ipcMain.handle(GOAL_IPC_CHANNELS.UNBIND_SESSION, async (_event, sessionId: string): Promise<{ sessionId: string }> => goalSvc.unbindSessionGoal(sessionId))
  ipcMain.handle(GOAL_IPC_CHANNELS.GET_SESSION_GOAL, async (_event, sessionId: string): Promise<import('@gravitas/shared').Goal | null> => goalSvc.getSessionGoal(sessionId) ?? null)
  ipcMain.handle(GOAL_IPC_CHANNELS.LIST_SESSIONS, async (_event, goalId: string): Promise<Array<{ sessionId: string; title: string }>> => goalSvc.listGoalSessions(goalId))

  // ===== macOS 灵动岛通知 =======
  ipcMain.handle(DYNAMIC_ISLAND_IPC_CHANNELS.GET_STATE, async () => {
    return getDynamicIslandService().getState()
  })

  ipcMain.handle(DYNAMIC_ISLAND_IPC_CHANNELS.SET_ENABLED, async (_event, enabled: boolean) => {
    return getDynamicIslandService().setEnabled(Boolean(enabled))
  })

  ipcMain.handle(DYNAMIC_ISLAND_IPC_CHANNELS.DISMISS, async (_event, id: string) => {
    return getDynamicIslandService().dismiss(id)
  })

  ipcMain.handle(DYNAMIC_ISLAND_IPC_CHANNELS.TEST, async () => {
    return getDynamicIslandService().test()
  })

  ipcMain.handle(DYNAMIC_ISLAND_IPC_CHANNELS.NOTIFY, async (_event, input: DynamicIslandNotifyInput) => {
    return getDynamicIslandService().notify(input, 'ai')
  })

  ipcMain.handle(DYNAMIC_ISLAND_IPC_CHANNELS.GET_PROJECT_MUTED, async (_event, workspace?: string) => {
    return getDynamicIslandService().getProjectMuted(workspace)
  })

  ipcMain.handle(DYNAMIC_ISLAND_IPC_CHANNELS.SET_PROJECT_MUTED, async (_event, workspace: string, muted: boolean) => {
    return getDynamicIslandService().setProjectMuted(workspace, muted)
  })

  // 开发阶段门禁：未完成模块默认不注册任何 IPC，渲染层即使构造出请求也拿不到接口。
  // 打包环境忽略本地调试开关，避免改 settings.json 解锁未完成功能。
  const isDevModuleEnabled = (moduleId: string): boolean => isModuleVisible(moduleId, {
    isPackaged: app.isPackaged,
    channel: APP_CHANNEL,
    devEnabled: resolveDevEnabledModules(getSettings().enabledDevModules, { isPackaged: app.isPackaged }),
  })

  // ===== 工作模块（项目管理 / 日程管家 / 日历同步） =====
  const { registerWorkModuleIpcHandlers } = require('./lib/work-module-ipc-handlers') as { registerWorkModuleIpcHandlers: () => void }
  registerWorkModuleIpcHandlers()

  const studio = require('./lib/project-studio-service') as typeof import('./lib/project-studio-service')
  ipcMain.handle(PROJECT_CHAIN_IPC.STUDIO_LIBRARY, (_, request) => {
    if (!isDevModuleEnabled('knowledge')) throw new Error('当前版本未开放知识库')
    return studio.studioLibrary(request)
  })
  ipcMain.handle(PROJECT_CHAIN_IPC.STUDIO_AGENDA, (_, projectId) => studio.studioAgenda(projectId))
  ipcMain.handle(PROJECT_CHAIN_IPC.STUDIO_APPS, (_, request) => studio.studioApps(request, isDevModuleEnabled))

  // ===== Project ↔ AgentWorkspace 多对多绑定（仅授权，不自动共享资料） =====
  ipcMain.handle(PROJECT_IPC_CHANNELS.BIND_WORKSPACE, (_, projectId: string, workspaceId: string) =>
    bindWorkspaceToProject(projectId, workspaceId),
  )
  ipcMain.handle(PROJECT_IPC_CHANNELS.UNBIND_WORKSPACE, (_, projectId: string, workspaceId: string) =>
    unbindWorkspaceFromProject(projectId, workspaceId),
  )
  ipcMain.handle(PROJECT_IPC_CHANNELS.LIST_PROJECT_WORKSPACES, (_, projectId: string) =>
    listProjectWorkspaceBindings(projectId),
  )
  ipcMain.handle(PROJECT_IPC_CHANNELS.LIST_WORKSPACE_PROJECTS, (_, workspaceId: string) =>
    listWorkspaceProjectBindings(workspaceId),
  )

  ipcMain.handle(PROJECT_IPC_CHANNELS.LIST_WORKSPACE_FILE_CHANGES, async (_, projectId: string, workspaceId: string) => {
    const { getProjectWorkspaceFileChanges } = await import('./lib/project-file-changes-access')
    return getProjectWorkspaceFileChanges(projectId, workspaceId)
  })

  ipcMain.handle(PROJECT_IPC_CHANNELS.OPEN_WORKSPACE_FILE_PREVIEW, async (event, projectId: string, workspaceId: string, path: string) => {
    const { openDetachedPreviewWindow } = await import('./lib/detached-preview-window')
    const { resolveProjectWorkspaceFilePreview } = await import('./lib/project-file-changes-access')
    const target = resolveProjectWorkspaceFilePreview(projectId, workspaceId, path)
    openDetachedPreviewWindow({
      ...target,
      sessionId: JSON.stringify(['project-workspace-preview', projectId, workspaceId]), projectWorkspace: { projectId, workspaceId },
      previewOnly: true, readOnly: true, exactPath: true,
    }, BrowserWindow.fromWebContents(event.sender))
  })

  ipcMain.handle(PROJECT_IPC_CHANNELS.LIST_WORKSPACE_COLLABORATION_RUNS, async (_, projectId: string, workspaceId: string, runId?: string) => {
    const { listWorkspaceCollaborationRuns } = await import('./lib/workspace-collaboration-runs')
    return listWorkspaceCollaborationRuns(projectId, workspaceId, { runId, isActive: isAgentSessionActive })
  })

  ipcMain.handle(PROJECT_IPC_CHANNELS.GET_WORKSPACE_GIT_DIFF, async (_, projectId: string, workspaceId: string, path: string) => {
    const { getProjectWorkspaceGitDiff } = await import('./lib/project-file-git-diff')
    return getProjectWorkspaceGitDiff(projectId, workspaceId, path)
  })

  ipcMain.handle(PROJECT_IPC_CHANNELS.GET_FILE_CHANGE_POLICY, async (_, projectId: string, workspaceId: string) => {
    const { getProjectFileChangePolicy } = await import('./lib/project-file-change-policy')
    return getProjectFileChangePolicy(projectId, workspaceId)
  })
  ipcMain.handle(PROJECT_IPC_CHANNELS.SET_FILE_CHANGE_POLICY, async (_, projectId: string, workspaceId: string, enabled: boolean) => {
    const { setProjectFileChangePolicy } = await import('./lib/project-file-change-policy')
    return setProjectFileChangePolicy(projectId, workspaceId, enabled)
  })

  // ===== 智能提醒系统 =====
  const { registerReminderIpcHandlers } = require('./lib/reminder-ipc-handlers') as { registerReminderIpcHandlers: () => void }
  registerReminderIpcHandlers()

  // ===== Proactive Center（受开发阶段门禁管辖：未完成时整体不注册） =====
  if (isDevModuleEnabled('proactive')) {
    const { registerMonitorIPCHandlers } = require('./lib/monitor-service') as { registerMonitorIPCHandlers: () => void }
    registerMonitorIPCHandlers()
    const { registerRecommendationIPCHandlers } = require('./lib/recommendation-service') as { registerRecommendationIPCHandlers: () => void }
    registerRecommendationIPCHandlers()
    const { registerApprovalIPCHandlers } = require('./lib/approval-service') as { registerApprovalIPCHandlers: () => void }
    registerApprovalIPCHandlers()
    const { registerRoutineIPCHandlers } = require('./lib/routine-service') as { registerRoutineIPCHandlers: () => void }
    registerRoutineIPCHandlers()
    const { registerMemoryPluginIPCHandlers } = require('./lib/memory-plugin-service') as { registerMemoryPluginIPCHandlers: () => void }
    registerMemoryPluginIPCHandlers()
  }

  // ===== 知识库（受开发阶段门禁管辖：未完成时不注册） =====
  if (isDevModuleEnabled('knowledge')) {
  const knowledgeSvc = require('./lib/knowledge-service') as typeof import('./lib/knowledge-service')
  ipcMain.handle(KNOWLEDGE_IPC_CHANNELS.LIST_VAULTS, async () => knowledgeSvc.listKnowledgeVaults())
  ipcMain.handle(KNOWLEDGE_IPC_CHANNELS.CREATE_VAULT, async (_event, input) => knowledgeSvc.createKnowledgeVault(input))
  ipcMain.handle(KNOWLEDGE_IPC_CHANNELS.UPDATE_VAULT, async (_event, id, patch) => knowledgeSvc.updateKnowledgeVault(id, patch))
  ipcMain.handle(KNOWLEDGE_IPC_CHANNELS.DELETE_VAULT, async (_event, id) => knowledgeSvc.deleteKnowledgeVault(id))
  ipcMain.handle(KNOWLEDGE_IPC_CHANNELS.INDEX_VAULT, async (_event, vaultId) => knowledgeSvc.indexKnowledgeVault(vaultId))
  ipcMain.handle(KNOWLEDGE_IPC_CHANNELS.INDEX_ALL_VAULTS, async () => knowledgeSvc.indexAllVaults())
  ipcMain.handle(KNOWLEDGE_IPC_CHANNELS.SEARCH_NOTES, async (_event, query, vaultId) => knowledgeSvc.searchKnowledge(query, vaultId))
  ipcMain.handle(KNOWLEDGE_IPC_CHANNELS.SEARCH_NOTES_WITH_AVAILABILITY, async (_event, query, vaultId) => knowledgeSvc.searchKnowledgeWithAvailability(query, vaultId))
  ipcMain.handle(KNOWLEDGE_IPC_CHANNELS.SEARCH_BY_TAG, async (_event, tag, vaultId) => knowledgeSvc.searchByTag(tag, vaultId))
  ipcMain.handle(KNOWLEDGE_IPC_CHANNELS.GET_ALL_TAGS, async (_event, vaultId) => knowledgeSvc.getAllTags(vaultId))
  ipcMain.handle(KNOWLEDGE_IPC_CHANNELS.GET_NOTE, async (_event, id) => {
    const note = knowledgeSvc.getKnowledgeNote(id)
    // 采集：打开笔记（旁路观测，失败不影响返回）
    if (note) trackNoteOpened(note.id, note.vaultId)
    return note
  })
  ipcMain.handle(KNOWLEDGE_IPC_CHANNELS.LIST_NOTES, async (_event, vaultId) => knowledgeSvc.listKnowledgeNotes(vaultId))
  ipcMain.handle(KNOWLEDGE_IPC_CHANNELS.DELETE_NOTE, async (_event, id) => knowledgeSvc.deleteKnowledgeNote(id))
  ipcMain.handle(KNOWLEDGE_IPC_CHANNELS.GET_GRAPH, async (_event, vaultId) => knowledgeSvc.getKnowledgeGraph(vaultId))
  ipcMain.handle(KNOWLEDGE_IPC_CHANNELS.GET_LINK_SUGGESTIONS, async (_event, vaultId, threshold, limit) => knowledgeSvc.getKnowledgeLinkSuggestions(vaultId, threshold, limit))

  // --- K2-02 AOF 图谱（延迟初始化；AOF 缺失时返回 disabled 而非抛错） ---
  type GraphBuildService = import('./lib/knowledge-graph-build-service').KnowledgeGraphBuildService
  let graphBuildService: GraphBuildService | null = null
  void (require('./lib/knowledge-graph-build-service') as typeof import('./lib/knowledge-graph-build-service'))
    .createKnowledgeGraphBuildService()
    .then((svc: GraphBuildService | null) => { graphBuildService = svc })
    .catch(() => { /* AOF 不可用：保持 null，基础检索不受影响 */ })
  ipcMain.handle(KNOWLEDGE_IPC_CHANNELS.GET_GRAPH_BUILD_STATUS, async (_event, kbId: string) => {
    if (!graphBuildService) return { available: false }
    const record = graphBuildService.getBuild(kbId)
    return { available: true, queryable: graphBuildService.isQueryable(kbId), record: record ?? null }
  })
  ipcMain.handle(KNOWLEDGE_IPC_CHANNELS.BUILD_KNOWLEDGE_GRAPH, async (_event, kbId: string) => {
    if (!graphBuildService) return { available: false }
    try {
      const record = await graphBuildService.build(kbId)
      return { available: true, record }
    } catch (err) {
      return { available: true, error: err instanceof Error ? err.message : String(err), record: graphBuildService.getBuild(kbId) ?? null }
    }
  })
  ipcMain.handle(KNOWLEDGE_IPC_CHANNELS.QUERY_KNOWLEDGE_GRAPH, async (_event, kbId: string, query: string, limit?: number) => {
    if (!graphBuildService) return { available: false }
    try {
      return { available: true, hits: await graphBuildService.query(kbId, query, limit) }
    } catch (err) {
      return { available: true, error: err instanceof Error ? err.message : String(err) }
    }
  })
  ipcMain.handle(KNOWLEDGE_IPC_CHANNELS.GET_CONTEXT_FOR_AGENT, async (_event, query, maxTokens) => knowledgeSvc.getKnowledgeContextForAgent(query, maxTokens))

  // 知识库编辑（Knowledge Pro）：写盘服务内部对每个写操作做权益门禁
  const knowledgeWriteSvc = require('./lib/knowledge-write-service') as typeof import('./lib/knowledge-write-service')
  const { hasCapability } = require('./lib/entitlement-gate') as typeof import('./lib/entitlement-gate')
  ipcMain.handle(KNOWLEDGE_IPC_CHANNELS.GET_WRITE_PERMISSION, async () => hasCapability('knowledge-pro'))
  ipcMain.handle(KNOWLEDGE_IPC_CHANNELS.CREATE_NOTE, async (_event, input) => knowledgeWriteSvc.createNoteFile(input))
  ipcMain.handle(KNOWLEDGE_IPC_CHANNELS.UPDATE_NOTE, async (_event, input) => knowledgeWriteSvc.updateNoteFile(input))
  ipcMain.handle(KNOWLEDGE_IPC_CHANNELS.RENAME_NOTE, async (_event, input) => knowledgeWriteSvc.renameNoteFile(input))
  ipcMain.handle(KNOWLEDGE_IPC_CHANNELS.DELETE_NOTE_FILE, async (_event, vaultId, relativePath) => {
    const { deleteKnowledgeNoteAndSync } = require('./lib/knowledge-delete-service') as typeof import('./lib/knowledge-delete-service')
    await deleteKnowledgeNoteAndSync(vaultId, relativePath)
    return true
  })
  ipcMain.handle(KNOWLEDGE_IPC_CHANNELS.READ_NOTE_FILE, async (_event, vaultId, relativePath) => knowledgeWriteSvc.readNoteFile(vaultId, relativePath))
  ipcMain.handle(KNOWLEDGE_IPC_CHANNELS.STAT_NOTE_FILE, async (_event, vaultId, relativePath) => knowledgeWriteSvc.statNoteFile(vaultId, relativePath))
  ipcMain.handle(KNOWLEDGE_IPC_CHANNELS.NOTE_FILE_VERSION, async (_event, vaultId, relativePath) => knowledgeWriteSvc.noteFileVersion(vaultId, relativePath))

  // 知识目录（来源 / 知识库 / Project 关联）
  const knowledgeCatalogSvc = require('./lib/knowledge-catalog-service') as typeof import('./lib/knowledge-catalog-service')
  const knowledgeScopeSvc = require('./lib/knowledge-scope-service') as typeof import('./lib/knowledge-scope-service')
  ipcMain.handle(KNOWLEDGE_IPC_CHANNELS.READ_CATALOG, async () => knowledgeCatalogSvc.readCatalog())
  ipcMain.handle(KNOWLEDGE_IPC_CHANNELS.MIGRATE_LEGACY_VAULTS, async () => knowledgeCatalogSvc.migrateLegacyVaults())
  ipcMain.handle(KNOWLEDGE_IPC_CHANNELS.CREATE_SOURCE, async (_event, input, options) => knowledgeCatalogSvc.createSource(input, options))
  ipcMain.handle(KNOWLEDGE_IPC_CHANNELS.UPDATE_SOURCE, async (_event, id, patch, options) => knowledgeCatalogSvc.updateSource(id, patch, options))
  ipcMain.handle(KNOWLEDGE_IPC_CHANNELS.DELETE_SOURCE, async (_event, id, options) => { knowledgeCatalogSvc.deleteSource(id, options); return true })
  ipcMain.handle(KNOWLEDGE_IPC_CHANNELS.CREATE_KNOWLEDGE_BASE, async (_event, input, options) => knowledgeCatalogSvc.createKnowledgeBase(input, options))
  ipcMain.handle(KNOWLEDGE_IPC_CHANNELS.UPDATE_KNOWLEDGE_BASE, async (_event, id, patch, options) => knowledgeCatalogSvc.updateKnowledgeBase(id, patch, options))
  ipcMain.handle(KNOWLEDGE_IPC_CHANNELS.DELETE_KNOWLEDGE_BASE, async (_event, id, options) => { knowledgeCatalogSvc.deleteKnowledgeBase(id, options); return true })
  ipcMain.handle(KNOWLEDGE_IPC_CHANNELS.BIND_PROJECT, async (_event, input, options) => knowledgeCatalogSvc.bindProject(input, options))
  ipcMain.handle(KNOWLEDGE_IPC_CHANNELS.UNBIND_PROJECT, async (_event, input, options) => knowledgeCatalogSvc.unbindProject(input, options))
  ipcMain.handle(KNOWLEDGE_IPC_CHANNELS.LIST_PROJECT_KNOWLEDGE_BASES, async (_event, projectId) => knowledgeCatalogSvc.listProjectKnowledgeBases(projectId))
  // 范围解析：只传 sessionId 与持久化元数据，不接受调用方自报的 Project 授权
  ipcMain.handle(KNOWLEDGE_IPC_CHANNELS.RESOLVE_SESSION_SCOPE, async (_event, sessionId: string) => {
    const meta = getAgentSessionMeta(sessionId)
    if (!meta) return { sessionId, mode: 'none', knowledgeBaseIds: [], scopeRevision: 'missing' }
    return knowledgeScopeSvc.resolveRetrievableScope({ sessionId, sessionMeta: meta })
  })
  }

  // ===== 分析引擎（免费版基础能力） =====
  const analysisSvc = require('./lib/analysis-service') as typeof import('./lib/analysis-service')
  ipcMain.handle(ANALYSIS_IPC_CHANNELS.LIST_REPORTS, async (_event, type) => analysisSvc.listAnalysisReports(type))
  ipcMain.handle(ANALYSIS_IPC_CHANNELS.GET_REPORT, async (_event, id) => analysisSvc.getAnalysisReport(id))
  ipcMain.handle(ANALYSIS_IPC_CHANNELS.DELETE_REPORT, async (_event, id) => analysisSvc.deleteAnalysisReport(id))
  ipcMain.handle(ANALYSIS_IPC_CHANNELS.GENERATE_TIME_REPORT, async (_event, range) => analysisSvc.generateTimeReport(range))
  ipcMain.handle(ANALYSIS_IPC_CHANNELS.GENERATE_PRODUCTIVITY_REPORT, async (_event, range) => analysisSvc.generateProductivityReportService(range))
  ipcMain.handle(ANALYSIS_IPC_CHANNELS.GENERATE_COMPREHENSIVE_REPORT, async (_event, range) => analysisSvc.generateComprehensiveReportService(range))
  ipcMain.handle(ANALYSIS_IPC_CHANNELS.GENERATE_MONTHLY_REPORT, async (_event, month) => analysisSvc.generateMonthlyReport(month))
  ipcMain.handle(ANALYSIS_IPC_CHANNELS.GENERATE_WEEKLY_REPORT, async (_event, weekStart) => analysisSvc.generateWeeklyReport(weekStart))

  // ===== 学术助手（Pro 插件能力） =====
  // 注意：处理器无条件注册，能力门禁由 academic-plugin 的权益过滤与
  // 渲染层 selectCanUseCapability 控制，与营销插件保持一致的分层。
  const academicSvc = require('./lib/academic-service') as typeof import('./lib/academic-service')
  ipcMain.handle(ACADEMIC_IPC_CHANNELS.LIST_PAPERS, async () => academicSvc.listPapers())
  ipcMain.handle(ACADEMIC_IPC_CHANNELS.GET_PAPER, async (_event, id) => academicSvc.getPaper(id))
  ipcMain.handle(ACADEMIC_IPC_CHANNELS.CREATE_PAPER, async (_event, input) => academicSvc.createPaper(input))
  ipcMain.handle(ACADEMIC_IPC_CHANNELS.UPDATE_PAPER, async (_event, id, input) => academicSvc.updatePaper(id, input))
  ipcMain.handle(ACADEMIC_IPC_CHANNELS.DELETE_PAPER, async (_event, id) => academicSvc.deletePaper(id))
  ipcMain.handle(ACADEMIC_IPC_CHANNELS.ADVANCE_STAGE, async (_event, id) => academicSvc.advanceStage(id))
  ipcMain.handle(ACADEMIC_IPC_CHANNELS.REWIND_STAGE, async (_event, id, target) => academicSvc.rewindStage(id, target))
  ipcMain.handle(ACADEMIC_IPC_CHANNELS.GET_INTEGRITY_REPORT, async (_event, paperId) => academicSvc.getIntegrityReport(paperId))
  ipcMain.handle(ACADEMIC_IPC_CHANNELS.GET_PEER_REVIEW_REPORT, async (_event, paperId) => academicSvc.getPeerReviewReport(paperId))
  ipcMain.handle(ACADEMIC_IPC_CHANNELS.GET_REVISION_TRACKING, async (_event, paperId) => academicSvc.getRevisionTracking(paperId))

  // ===== G44 工作台浏览器：仅开放宿主、导航和标签操作 =====
  const workbenchBrowser = require('./lib/workbench-browser-service') as typeof import('./lib/workbench-browser-service')
  const workbenchBrowserChannels = require('@gravitas/shared').WORKBENCH_BROWSER_IPC_CHANNELS as typeof import('@gravitas/shared').WORKBENCH_BROWSER_IPC_CHANNELS
  ipcMain.handle(PROJECT_CHAIN_IPC.STUDIO_SOURCE, (event, request) =>
    workbenchBrowser.freezeStudioSource(event, request, () => isDevModuleEnabled('knowledge')))
  ipcMain.handle(workbenchBrowserChannels.DATA, (event, id, input) => workbenchBrowser.workbenchData(event, id, input))
  ipcMain.handle(workbenchBrowserChannels.WATCH, (event, id, input) => workbenchBrowser.workbenchWatch(event, id, input))
  ipcMain.handle(workbenchBrowserChannels.CONTROL, (event, action) => workbenchBrowser.workbenchControl(event, action))
  ipcMain.handle(workbenchBrowserChannels.READ, (event, id, input) => workbenchBrowser.readWorkbenchSource(event, id, input))
  ipcMain.handle(workbenchBrowserChannels.FILE_QUESTIONS, (event, id, key, turnId, citation) => workbenchBrowser.workbenchFileQuestions(event, id, key, turnId, citation))
  ipcMain.handle(workbenchBrowserChannels.LOCATE_ANSWER, (event, id, key, turnId, citation) => workbenchBrowser.locateAnswerQuote(event, id, key, turnId, citation))
  ipcMain.handle(workbenchBrowserChannels.VIDEO_IMPACT, (event, id, key) => workbenchBrowser.workbenchVideoImpact(event, id, key))
  ipcMain.handle(workbenchBrowserChannels.STORYBOARD, (event, id, input) => workbenchBrowser.saveWorkbenchStoryboard(event, id, input))
  ipcMain.handle(workbenchBrowserChannels.COMPARE, (event, id, picks, corrects) => workbenchBrowser.compareWorkbenchSources(event, id, picks, corrects))
  ipcMain.handle(workbenchBrowserChannels.REMOVE, (event, id, key) => workbenchBrowser.removeWorkbenchSource(event, id, key))
  ipcMain.handle(workbenchBrowserChannels.RESOURCES, (event, id, server) => workbenchBrowser.listWorkbenchResources(event, id, server))
  ipcMain.handle(workbenchBrowserChannels.LIBRARY, (_event, scope, action) => workbenchBrowser.workbenchLibrary(scope, action))
  ipcMain.handle(workbenchBrowserChannels.SYNC, (event, id) => workbenchBrowser.syncWorkbench(event, id))
  ipcMain.handle(workbenchBrowserChannels.BOOKMARK, (event, id) => workbenchBrowser.bookmarkWorkbench(event, id))
  ipcMain.handle(workbenchBrowserChannels.TRAVEL, (event, id, action) => workbenchBrowser.travelWorkbench(event, id, action))
  ipcMain.handle(workbenchBrowserChannels.OPEN, async (event, input) => workbenchBrowser.openWorkbenchBrowser(event, input))
  ipcMain.handle(workbenchBrowserChannels.NAVIGATE, async (event, sessionId, url) => workbenchBrowser.navigateWorkbenchBrowser(event, sessionId, url))
  ipcMain.handle(workbenchBrowserChannels.CREATE_TAB, async (event, sessionId, url) => workbenchBrowser.createWorkbenchBrowserTab(event, sessionId, url))
  ipcMain.handle(workbenchBrowserChannels.SELECT_TAB, async (event, sessionId, tabId) => workbenchBrowser.selectWorkbenchBrowserTab(event, sessionId, tabId))
  ipcMain.handle(workbenchBrowserChannels.CLOSE_TAB, async (event, sessionId, tabId) => workbenchBrowser.closeWorkbenchBrowserTab(event, sessionId, tabId))
  async function assertRoomWindow(event: import('electron').IpcMainInvokeEvent) {
    const {getMainWindow}=await import('./main-window')
    if (getMainWindow()?.webContents !== event.sender || event.senderFrame !== event.sender.mainFrame) {
      throw new Error('仅主窗口可访问项目协同')
    }
  }
  ipcMain.handle(workbenchBrowserChannels.REPORT_NOTICE, async (event, projectId, messageId, latest) => {
    await assertRoomWindow(event)
    const {readReportNotice} = await import('./lib/workspace-room-notice')
    return readReportNotice(projectId,messageId,latest)
  })
  ipcMain.handle(workbenchBrowserChannels.TEAM, async (event, scope, command) => {
    await assertRoomWindow(event)
    return workbenchBrowser.workspaceTeam(scope, command)
  })
  ipcMain.handle(workbenchBrowserChannels.ROOMS, async event => {
    await assertRoomWindow(event)
    return workbenchBrowser.listWorkbenchRooms()
  })
  ipcMain.handle(workbenchBrowserChannels.ROOM, async (event, id, command) => {
    await assertRoomWindow(event)
    return workbenchBrowser.workspaceRoom(event, id, command)
  })
  ipcMain.handle(workbenchBrowserChannels.PREVIEW, (event, input) => workbenchBrowser.previewCurrentSnapshot(event, input))
  ipcMain.handle(workbenchBrowserChannels.CAPTURE_SNAPSHOT, async (event, sessionId, mode) => workbenchBrowser.captureWorkbenchBrowserSnapshot(event, sessionId, mode))
  ipcMain.handle(workbenchBrowserChannels.CREATE_EVIDENCE, async (event, sessionId) => workbenchBrowser.createWorkbenchBrowserEvidence(event, sessionId))
  ipcMain.handle(workbenchBrowserChannels.LOCATE_EVIDENCE, async (event, sessionId, evidenceId) => workbenchBrowser.locateWorkbenchBrowserEvidence(event, sessionId, evidenceId))
  ipcMain.handle(workbenchBrowserChannels.SET_BOUNDS, async (event, sessionId, bounds) => workbenchBrowser.setWorkbenchBrowserBounds(event, sessionId, bounds))
  ipcMain.handle(workbenchBrowserChannels.CLOSE, async (event, sessionId) => workbenchBrowser.closeWorkbenchBrowser(event, sessionId))

  // ===== 研究工作台（M1：独立于旧论文 pipeline 的新领域模型） =====
  const { registerAcademicResearchIpcHandlers } = require('./lib/academic/academic-ipc-handlers') as typeof import('./lib/academic/academic-ipc-handlers')
  registerAcademicResearchIpcHandlers()

  // ===== 行为采集（为非免费版分析能力提供数据基础） =====
  const telemetrySvc = require('./lib/telemetry-service') as typeof import('./lib/telemetry-service')
  ipcMain.handle(TELEMETRY_IPC_CHANNELS.GET_SETTINGS, async () => telemetrySvc.getTelemetrySettings())
  ipcMain.handle(TELEMETRY_IPC_CHANNELS.UPDATE_SETTINGS, async (_event, patch) => telemetrySvc.updateTelemetrySettings(patch))
  ipcMain.handle(TELEMETRY_IPC_CHANNELS.GET_STATS, async () => telemetrySvc.getTelemetryStats())
  ipcMain.handle(TELEMETRY_IPC_CHANNELS.GET_OVERVIEW, async () => telemetrySvc.getTelemetryOverview())
  ipcMain.handle(TELEMETRY_IPC_CHANNELS.CLEAR_ALL, async () => { telemetrySvc.clearTelemetry(); return true })
  ipcMain.handle(TELEMETRY_IPC_CHANNELS.CLEAR_SENSITIVE, async () => { telemetrySvc.clearSensitiveTelemetry(); return true })
  ipcMain.handle(TELEMETRY_IPC_CHANNELS.LOG_MOOD, async (_event, input) => telemetrySvc.logMood(input))
  ipcMain.handle(TELEMETRY_IPC_CHANNELS.LIST_MOOD, async (_event, limit) => telemetrySvc.listRecentMood(limit))

  // ===== 企业版连接 =====
  const { connectToServer, disconnectFromServer, getActiveConnection, migrateLocalToServer } = require('./lib/server-connection-service') as {
    connectToServer: (config: { serverUrl: string; authMode: 'none' | 'local' | 'oidc'; username?: string; password?: string }) => Promise<{ serverUrl: string; authMode: string; scope: { tenantId: string; userId: string; roles: string[] } }>
    disconnectFromServer: () => void
    getActiveConnection: () => { serverUrl: string; authMode: string; scope: { tenantId: string; userId: string; roles: string[] } } | undefined
    migrateLocalToServer: (options: { serverUrl: string; authToken?: string; dryRun?: boolean }) => Promise<{ success: boolean; migrated: { channels: number; workspaces: number; sessions: number; messages: number; mcpConfigs: number }; errors: string[] }>
  }

  ipcMain.handle('enterprise:connect', async (_event, config) => {
    return connectToServer(config)
  })

  ipcMain.handle('enterprise:disconnect', async () => {
    disconnectFromServer()
  })

  ipcMain.handle('enterprise:getConnection', async () => {
    const conn = getActiveConnection()
    if (!conn) return null
    return {
      serverUrl: conn.serverUrl,
      authMode: conn.authMode,
      scope: conn.scope,
    }
  })

  ipcMain.handle('enterprise:migrate', async (_event, options: { phase: string; dryRun?: boolean }) => {
    const conn = getActiveConnection()
    if (!conn) throw new Error('未连接到服务端')
    // 简化：直接调用完整迁移
    const result = await migrateLocalToServer({
      serverUrl: conn.serverUrl,
      dryRun: options.dryRun,
    })
    return {
      success: result.success,
      migrated: result.migrated.channels + result.migrated.workspaces + result.migrated.sessions + result.migrated.messages + result.migrated.mcpConfigs,
      errors: result.errors,
    }
  })

  // ===== Campaign 项目管理 =====

  ipcMain.handle(
    CAMPAIGN_IPC_CHANNELS.LIST,
    async (): Promise<import('@gravitas/shared').Campaign[]> => {
      assertAnyMarketingCapability()
      // 返回全部 Campaign（含已归档），由 UI 侧「进行中 / 已归档」切换自行过滤
      return listCampaigns({ includeArchived: true })
    }
  )

  ipcMain.handle(
    CAMPAIGN_IPC_CHANNELS.CREATE,
    async (_, input: CreateCampaignInput): Promise<import('@gravitas/shared').Campaign> => {
      assertAnyMarketingCapability()
      return createCampaign(input)
    }
  )

  ipcMain.handle(
    CAMPAIGN_IPC_CHANNELS.GET,
    async (_, id: string): Promise<import('@gravitas/shared').Campaign | null> => {
      assertAnyMarketingCapability()
      return getCampaignById(id)
    }
  )

  ipcMain.handle(
    CAMPAIGN_IPC_CHANNELS.UPDATE,
    async (_, id: string, input: import('@gravitas/shared').UpdateCampaignInput): Promise<import('@gravitas/shared').Campaign | null> => {
      assertAnyMarketingCapability()
      return updateCampaign(id, input)
    }
  )

  ipcMain.handle(
    CAMPAIGN_IPC_CHANNELS.GET_POOL_KOLS,
    async (_, campaignId: string): Promise<import('@gravitas/shared').CampaignKOLPoolItem[]> => {
      assertAnyMarketingCapability()
      return getPoolKOLs(campaignId)
    }
  )

  ipcMain.handle(
    CAMPAIGN_IPC_CHANNELS.IMPORT_KOLS,
    async (_, input: import('@gravitas/shared').ImportKOLsToPoolInput): Promise<{ imported: number }> => {
      assertAnyMarketingCapability()
      return importKOLsToPool(input)
    }
  )

  ipcMain.handle(
    CAMPAIGN_IPC_CHANNELS.LIST_AVAILABLE_KOLS,
    async (_, filters?: { platform?: string; category?: string; keywords?: string[] }): Promise<import('@gravitas/shared').KOLSearchResult> => {
      assertAnyMarketingCapability()
      return listAvailableKOLs(filters)
    }
  )

  ipcMain.handle(
    CAMPAIGN_IPC_CHANNELS.GET_BRIEF,
    async (_, campaignId: string, kolId: string): Promise<import('@gravitas/shared').CampaignBrief | null> => {
      assertAnyMarketingCapability()
      return getBrief(campaignId, kolId)
    }
  )

  ipcMain.handle(
    CAMPAIGN_IPC_CHANNELS.SAVE_BRIEF,
    async (_, input: import('@gravitas/shared').SaveCampaignBriefInput): Promise<import('@gravitas/shared').CampaignBrief> => {
      assertAnyMarketingCapability()
      return saveBrief(input)
    }
  )

  ipcMain.handle(
    CAMPAIGN_IPC_CHANNELS.ADVANCE_PHASE,
    async (_, id: string): Promise<import('@gravitas/shared').Campaign | null> => {
      assertAnyMarketingCapability()
      return advanceCampaignPhase(id)
    }
  )

  ipcMain.handle(
    CAMPAIGN_IPC_CHANNELS.ARCHIVE,
    async (_, id: string, archived: boolean): Promise<import('@gravitas/shared').Campaign | null> => {
      assertAnyMarketingCapability()
      return setCampaignArchived(id, archived)
    }
  )

  ipcMain.handle(
    CAMPAIGN_IPC_CHANNELS.DELETE,
    async (_, id: string): Promise<boolean> => {
      assertAnyMarketingCapability()
      return deleteCampaign(id)
    }
  )

  ipcMain.handle(
    CAMPAIGN_IPC_CHANNELS.LIST_TRASHED,
    async (): Promise<import('@gravitas/shared').Campaign[]> => {
      assertAnyMarketingCapability()
      return listTrashedCampaigns()
    }
  )

  ipcMain.handle(
    CAMPAIGN_IPC_CHANNELS.RESTORE,
    async (_, id: string): Promise<import('@gravitas/shared').Campaign | null> => {
      assertAnyMarketingCapability()
      return restoreCampaign(id)
    }
  )

  ipcMain.handle(
    CAMPAIGN_IPC_CHANNELS.PURGE,
    async (_, id: string): Promise<boolean> => {
      assertAnyMarketingCapability()
      return purgeCampaign(id)
    }
  )

  ipcMain.handle(
    CAMPAIGN_IPC_CHANNELS.ADD_BUILD_LOG,
    async (_, input: import('@gravitas/shared').AddCampaignBuildLogInput): Promise<import('@gravitas/shared').CampaignBuildLog> => {
      assertAnyMarketingCapability()
      return addCampaignBuildLog(input)
    }
  )

  ipcMain.handle(
    CAMPAIGN_IPC_CHANNELS.LIST_BUILD_LOGS,
    async (_, campaignId: string): Promise<import('@gravitas/shared').CampaignBuildLog[]> => {
      assertAnyMarketingCapability()
      return listCampaignBuildLogs(campaignId)
    }
  )

  // 确保 Campaign Workspace 工具文件存在（旧 Campaign 兼容）
  ipcMain.handle(
    CAMPAIGN_IPC_CHANNELS.ENSURE_WORKSPACE,
    async (_, campaign: import('@gravitas/shared').Campaign): Promise<string> => {
      assertAnyMarketingCapability()
      return ensureCampaignWorkspace(campaign)
    }
  )

  // ===== Campaign 工作流 =====

  ipcMain.handle(
    CAMPAIGN_IPC_CHANNELS.GET_WORKFLOW,
    async (_, campaignId: string): Promise<import('@gravitas/shared').CampaignWorkflow> => {
      assertAnyMarketingCapability()
      return loadCampaignWorkflow(campaignId)
    }
  )

  ipcMain.handle(
    CAMPAIGN_IPC_CHANNELS.UPDATE_WORKFLOW_STEP,
    async (_, input: import('@gravitas/shared').UpdateWorkflowStepInput): Promise<import('@gravitas/shared').CampaignWorkflow> => {
      assertAnyMarketingCapability()
      return updateWorkflowStep(input)
    }
  )

  ipcMain.handle(
    CAMPAIGN_IPC_CHANNELS.RESET_WORKFLOW,
    async (_, campaignId: string): Promise<import('@gravitas/shared').CampaignWorkflow> => {
      assertAnyMarketingCapability()
      return resetWorkflow(campaignId)
    }
  )

  // ===== KOL 数据管理 =====

  ipcMain.handle(
    KOL_DATA_IPC_CHANNELS.LIST_ALL,
    async (): Promise<import('@gravitas/shared').KOLListItem[]> => {
      assertAnyMarketingCapability()
      return listAllKOLs()
    }
  )

  ipcMain.handle(
    KOL_DATA_IPC_CHANNELS.UPDATE,
    async (_, input: import('@gravitas/shared').UpdateKOLInput): Promise<boolean> => {
      assertAnyMarketingCapability()
      return updateKOL(input)
    }
  )

  ipcMain.handle(
    KOL_DATA_IPC_CHANNELS.DELETE,
    async (_, id: string): Promise<boolean> => {
      assertAnyMarketingCapability()
      return deleteKOL(id)
    }
  )

  ipcMain.handle(
    KOL_DATA_IPC_CHANNELS.RECALCULATE_SCORES,
    async (): Promise<{ updated: number }> => {
      assertAnyMarketingCapability()
      return recalculateAllScores()
    }
  )

  // ===== 内容审核流水线 =====

  ipcMain.handle(
    CONTENT_AUDIT_IPC_CHANNELS.LIST,
    async (_, campaignId: string): Promise<import('@gravitas/shared').ContentAudit[]> => {
      assertAnyMarketingCapability()
      return listContentAudits(campaignId)
    }
  )

  ipcMain.handle(
    CONTENT_AUDIT_IPC_CHANNELS.GET,
    async (_, auditId: string): Promise<import('@gravitas/shared').ContentAudit | null> => {
      assertAnyMarketingCapability()
      return getContentAudit(auditId)
    }
  )

  ipcMain.handle(
    CONTENT_AUDIT_IPC_CHANNELS.CREATE,
    async (_, input: import('@gravitas/shared').CreateContentAuditInput): Promise<import('@gravitas/shared').ContentAudit | null> => {
      assertAnyMarketingCapability()
      return createContentAudit(input)
    }
  )

  ipcMain.handle(
    CONTENT_AUDIT_IPC_CHANNELS.UPDATE_STATUS,
    async (_, auditId: string, status: 'pending' | 'reviewing' | 'passed' | 'failed'): Promise<boolean> => {
      assertAnyMarketingCapability()
      return updateContentAuditStatus(auditId, status)
    }
  )

  // ===== 内容数据追踪 =====

  ipcMain.handle(
    CONTENT_TRACKING_IPC_CHANNELS.LIST,
    async (_, campaignId: string): Promise<import('@gravitas/shared').KOLContentTracking[]> => {
      assertAnyMarketingCapability()
      return listContentTracking(campaignId)
    }
  )

  ipcMain.handle(
    CONTENT_TRACKING_IPC_CHANNELS.GET,
    async (_, id: string): Promise<import('@gravitas/shared').KOLContentTracking | null> => {
      assertAnyMarketingCapability()
      return getContentTracking(id)
    }
  )

  ipcMain.handle(
    CONTENT_TRACKING_IPC_CHANNELS.CREATE,
    async (_, input: import('@gravitas/shared').CreateContentTrackingInput): Promise<import('@gravitas/shared').KOLContentTracking | null> => {
      assertAnyMarketingCapability()
      return createContentTracking(input)
    }
  )

  ipcMain.handle(
    CONTENT_TRACKING_IPC_CHANNELS.UPDATE_DATA,
    async (_, input: import('@gravitas/shared').UpdateContentTrackingDataInput): Promise<import('@gravitas/shared').KOLContentTracking | null> => {
      assertAnyMarketingCapability()
      return updateContentTrackingData(input)
    }
  )

  ipcMain.handle(
    CONTENT_TRACKING_IPC_CHANNELS.UPDATE_ANALYSIS,
    async (_, input: import('@gravitas/shared').UpdateAnalysisInput): Promise<import('@gravitas/shared').KOLContentTracking | null> => {
      assertAnyMarketingCapability()
      return updateContentTrackingAnalysis(input)
    }
  )

  ipcMain.handle(
    CONTENT_TRACKING_IPC_CHANNELS.ADD_PAID_DATA,
    async (_, input: import('@gravitas/shared').AddPaidDataInput): Promise<import('@gravitas/shared').KOLContentTracking | null> => {
      assertAnyMarketingCapability()
      return addPaidData(input)
    }
  )

  ipcMain.handle(
    CONTENT_TRACKING_IPC_CHANNELS.DELETE,
    async (_, id: string): Promise<boolean> => {
      assertAnyMarketingCapability()
      return deleteContentTracking(id)
    }
  )

  // ===== 阶段复盘报告 =====

  ipcMain.handle(
    PHASE_REPORT_IPC_CHANNELS.LIST,
    async (_, campaignId: string): Promise<import('@gravitas/shared').CampaignPhaseReport[]> => {
      assertAnyMarketingCapability()
      return listPhaseReports(campaignId)
    }
  )

  ipcMain.handle(
    PHASE_REPORT_IPC_CHANNELS.GET,
    async (_, id: string): Promise<import('@gravitas/shared').CampaignPhaseReport | null> => {
      assertAnyMarketingCapability()
      return getPhaseReport(id)
    }
  )

  ipcMain.handle(
    PHASE_REPORT_IPC_CHANNELS.GENERATE,
    async (_, input: import('@gravitas/shared').GeneratePhaseReportInput): Promise<import('@gravitas/shared').CampaignPhaseReport> => {
      assertAnyMarketingCapability()
      return generatePhaseReport(input)
    }
  )

  ipcMain.handle(
    PHASE_REPORT_IPC_CHANNELS.UPDATE,
    async (_, id: string, updates: Partial<Pick<import('@gravitas/shared').CampaignPhaseReport, 'aiSummary' | 'aiFindings' | 'aiDecisions' | 'aiRecommendations' | 'aiScaleAdvice' | 'status'>>): Promise<import('@gravitas/shared').CampaignPhaseReport | null> => {
      assertAnyMarketingCapability()
      return updatePhaseReport(id, updates)
    }
  )

  ipcMain.handle(
    PHASE_REPORT_IPC_CHANNELS.FINALIZE,
    async (_, id: string): Promise<import('@gravitas/shared').CampaignPhaseReport | null> => {
      assertAnyMarketingCapability()
      return finalizePhaseReport(id)
    }
  )

  ipcMain.handle(
    PHASE_REPORT_IPC_CHANNELS.DELETE,
    async (_, id: string): Promise<boolean> => {
      assertAnyMarketingCapability()
      return deletePhaseReport(id)
    }
  )

  // ===== AB 测试 =====

  ipcMain.handle(
    AB_TEST_IPC_CHANNELS.LIST,
    async (_, campaignId: string): Promise<import('@gravitas/shared').CampaignABTest[]> => {
      assertAnyMarketingCapability()
      return listABTests(campaignId)
    }
  )

  ipcMain.handle(
    AB_TEST_IPC_CHANNELS.GET,
    async (_, id: string): Promise<import('@gravitas/shared').CampaignABTest | null> => {
      assertAnyMarketingCapability()
      return getABTest(id)
    }
  )

  ipcMain.handle(
    AB_TEST_IPC_CHANNELS.CREATE,
    async (_, input: import('@gravitas/shared').CreateABTestInput): Promise<import('@gravitas/shared').CampaignABTest> => {
      assertAnyMarketingCapability()
      return createABTest(input)
    }
  )

  ipcMain.handle(
    AB_TEST_IPC_CHANNELS.UPDATE,
    async (_, id: string, updates: Partial<Pick<import('@gravitas/shared').CampaignABTest, 'testName' | 'hypothesis' | 'variableType' | 'variableDescription' | 'controlGroupDefinition' | 'testGroupDefinition' | 'startDate' | 'endDate' | 'status' | 'winnerGroup' | 'winnerReason' | 'scaleRecommendation'>>): Promise<import('@gravitas/shared').CampaignABTest | null> => {
      assertAnyMarketingCapability()
      return updateABTest(id, updates)
    }
  )

  ipcMain.handle(
    AB_TEST_IPC_CHANNELS.COMPLETE,
    async (_, id: string, winnerGroup: string, winnerReason: string, scaleRecommendation: string): Promise<import('@gravitas/shared').CampaignABTest | null> => {
      assertAnyMarketingCapability()
      return completeABTest(id, winnerGroup, winnerReason, scaleRecommendation)
    }
  )

  ipcMain.handle(
    AB_TEST_IPC_CHANNELS.DELETE,
    async (_, id: string): Promise<boolean> => {
      assertAnyMarketingCapability()
      return deleteABTest(id)
    }
  )

  ipcMain.handle(
    AB_TEST_IPC_CHANNELS.GET_RESULTS,
    async (_, abTestId: string): Promise<import('@gravitas/shared').ABTestResult[]> => {
      assertAnyMarketingCapability()
      return getABTestResults(abTestId)
    }
  )

  ipcMain.handle(
    AB_TEST_IPC_CHANNELS.UPDATE_RESULT,
    async (_, input: import('@gravitas/shared').UpdateABTestResultInput): Promise<import('@gravitas/shared').ABTestResult> => {
      assertAnyMarketingCapability()
      return updateABTestResult(input)
    }
  )

  ipcMain.handle(
    AB_TEST_IPC_CHANNELS.ANALYZE,
    async (_, abTestId: string): Promise<{ success: boolean; result?: import('@gravitas/shared').CampaignABTest; error?: string }> => {
      assertAnyMarketingCapability()
      return analyzeABTest(abTestId)
    }
  )

  // ===== 达人触达记录 =====

  ipcMain.handle(
    OUTREACH_IPC_CHANNELS.LIST,
    async (_, input: import('@gravitas/shared').ListOutreachRecordsInput): Promise<import('@gravitas/shared').OutreachRecord[]> => {
      assertAnyMarketingCapability()
      return outreachService.listOutreachRecords(input ?? {})
    }
  )

  ipcMain.handle(
    OUTREACH_IPC_CHANNELS.CREATE,
    async (_, input: import('@gravitas/shared').CreateOutreachRecordInput): Promise<import('@gravitas/shared').OutreachRecord> => {
      assertAnyMarketingCapability()
      return outreachService.createOutreachRecord(input)
    }
  )

  ipcMain.handle(
    OUTREACH_IPC_CHANNELS.UPDATE,
    async (_, input: import('@gravitas/shared').UpdateOutreachRecordInput): Promise<import('@gravitas/shared').OutreachRecord> => {
      assertAnyMarketingCapability()
      return outreachService.updateOutreachRecord(input)
    }
  )

  ipcMain.handle(
    OUTREACH_IPC_CHANNELS.DELETE,
    async (_, id: string): Promise<{ success: boolean }> => {
      assertAnyMarketingCapability()
      return outreachService.deleteOutreachRecord(id)
    }
  )

  ipcMain.handle(
    OUTREACH_IPC_CHANNELS.STATS,
    async (_, campaignId?: string): Promise<import('../main/lib/marketing/outreach-service').OutreachStats> => {
      assertAnyMarketingCapability()
      return outreachService.getOutreachStats(campaignId)
    }
  )

  ipcMain.handle(
    OUTREACH_IPC_CHANNELS.CHECK_DEPS,
    async (): Promise<import('./lib/marketing/outreach-deps-service').DependencyReport> => {
      assertAnyMarketingCapability()
      return outreachDepsService.checkOutreachDependencies()
    }
  )

  ipcMain.handle(
    OUTREACH_IPC_CHANNELS.INSTALL_DEP,
    async (_, dependencyId: string): Promise<import('./lib/marketing/outreach-deps-service').InstallResult> => {
      assertAnyMarketingCapability()
      return outreachDepsService.installOutreachDependency(dependencyId)
    }
  )

  // ===== 微信只读 + 草稿（不提供自动发送）=====

  ipcMain.handle(
    OUTREACH_IPC_CHANNELS.WECHAT_SESSIONS,
    async (): Promise<import('./lib/marketing/wechat-readonly-service').WechatReadResult> => {
      assertAnyMarketingCapability()
      return wechatReadonlyService.listWechatSessions()
    }
  )

  ipcMain.handle(
    OUTREACH_IPC_CHANNELS.WECHAT_MESSAGES,
    async (_, contact: string, limit?: number): Promise<import('./lib/marketing/wechat-readonly-service').WechatReadResult> => {
      assertAnyMarketingCapability()
      return wechatReadonlyService.readWechatMessages(contact, limit ?? 12)
    }
  )

  ipcMain.handle(
    OUTREACH_IPC_CHANNELS.GENERATE_DRAFT,
    async (
      _,
      input: { contact: string; messages?: import('./lib/marketing/wechat-readonly-service').WechatMessage[]; workspaceSlug?: string },
    ): Promise<import('./lib/marketing/outreach-draft-service').OutreachDraft> => {
      assertAnyMarketingCapability()
      // 品牌侧信息由主进程从工作区 ma-kol-outreach 解析，
      // 渲染层只传 slug，不传具体品牌数据（避免 UI 侧篡改话术口径）
      const brandContext = input.workspaceSlug
        ? outreachBrandContext.formatBrandContext(outreachBrandContext.readBrandContext(input.workspaceSlug))
        : undefined

      // 上下文装配：优先用本地历史（按字符预算取最近一段 + 更早的摘要），
      // 历史为空时回退到调用方传入的 OCR 结果（首次使用、尚未落库）。
      // 预算可由设置覆盖（设置 → 达人触达），缺省 100k 字符。
      // 未配置或非法值（<=0）时传 undefined，让 buildConversationContext 用默认值
      const { getSettings } = await import('./lib/settings-service')
      const configured = getSettings().outreachContextCharBudget
      const charBudget = typeof configured === 'number' && configured > 0 ? configured : undefined
      const context = wechatHistoryService.buildConversationContext(input.contact, {
        charBudget,
      })
      const messages: import('./lib/marketing/wechat-readonly-service').WechatMessage[] =
        context.recent.length > 0
          ? context.recent.map((m) => ({ dir: m.direction, text: m.content, y: m.msgOrder }))
          : (input.messages ?? [])

      return outreachDraftService.generateOutreachDraft({
        contact: input.contact,
        messages,
        brandContext,
        earlierSummary: context.summary || undefined,
      })
    }
  )

  ipcMain.handle(
    OUTREACH_IPC_CHANNELS.WECHAT_HISTORY,
    async (_, contact: string, limit?: number): Promise<import('./lib/marketing/wechat-history-service').StoredWechatMessage[]> => {
      assertAnyMarketingCapability()
      return wechatHistoryService.getConversationHistory(contact, limit ?? 50)
    }
  )

  ipcMain.handle(
    OUTREACH_IPC_CHANNELS.SYNC_CONVERSATION,
    async (
      _,
      contact: string,
      messages: import('./lib/marketing/wechat-readonly-service').WechatMessage[],
    ): Promise<{ inserted: number }> => {
      assertAnyMarketingCapability()
      return { inserted: wechatHistoryService.syncConversation(contact, messages ?? []) }
    }
  )

  ipcMain.handle(
    OUTREACH_IPC_CHANNELS.WECHAT_CONVERSATIONS,
    async (): Promise<import('./lib/marketing/wechat-history-service').WechatConversationSummary[]> => {
      assertAnyMarketingCapability()
      return wechatHistoryService.listConversations()
    }
  )

  ipcMain.handle(
    OUTREACH_IPC_CHANNELS.MARK_REPLIED,
    async (_, contact: string): Promise<{ updated: number }> => {
      assertAnyMarketingCapability()
      return { updated: wechatHistoryService.markConversationReplied(contact) }
    }
  )

  ipcMain.handle(
    OUTREACH_IPC_CHANNELS.CLEAR_HISTORY,
    async (_, contact: string): Promise<{ success: boolean }> => {
      assertAnyMarketingCapability()
      wechatHistoryService.clearConversation(contact)
      return { success: true }
    }
  )

  ipcMain.handle(
    OUTREACH_IPC_CHANNELS.BRAND_CONTEXT,
    async (_, workspaceSlug: string): Promise<import('./lib/marketing/outreach-brand-context').BrandContext> => {
      assertAnyMarketingCapability()
      return outreachBrandContext.readBrandContext(workspaceSlug)
    }
  )


  // ===== 视频素材 =====

  ipcMain.handle(
    VIDEO_ASSET_IPC_CHANNELS.LIST,
    async (_, campaignId: string): Promise<import('./lib/video-asset-service').VideoAssetEntry[]> => {
      assertAnyMarketingCapability()
      return listVideoAssets(campaignId)
    }
  )

  ipcMain.handle(
    VIDEO_ASSET_IPC_CHANNELS.DELETE,
    async (_, campaignId: string, filePath: string): Promise<boolean> => {
      assertAnyMarketingCapability()
      try {
        return await deleteVideoAsset(campaignId, filePath)
      } catch (e) {
        console.error('[视频素材] 删除失败:', e)
        return false
      }
    }
  )

  ipcMain.handle(
    VIDEO_ASSET_IPC_CHANNELS.RENAME,
    async (_, campaignId: string, filePath: string, newName: string): Promise<{ success: boolean; path?: string; error?: string }> => {
      assertAnyMarketingCapability()
      try {
        const p = await renameVideoAsset(campaignId, filePath, newName)
        return { success: !!p, path: p ?? undefined }
      } catch (e) {
        return { success: false, error: e instanceof Error ? e.message : String(e) }
      }
    }
  )
}
