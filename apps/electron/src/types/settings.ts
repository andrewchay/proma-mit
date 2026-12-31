/**
 * 应用设置类型
 *
 * 主题模式、IPC 通道等设置相关定义。
 */

import type { AgentRuntime, EnvironmentCheckResult, ThinkingConfig, AgentEffort, TelemetrySettings } from '@gravitas/shared'

/** 通知音场景类型 */
export type NotificationSoundType = 'taskComplete' | 'permissionRequest' | 'exitPlanMode'

/** 可选通知音 ID */
export type NotificationSoundId = 'ding' | 'ding-dong' | 'discord' | 'done' | 'down-power' | 'food' | 'lite' | 'quiet' | 'none'

/** 各场景通知音配置 */
export interface NotificationSoundSettings {
  /** 任务完成 */
  taskComplete?: NotificationSoundId
  /** 权限审批（含 AskUser） */
  permissionRequest?: NotificationSoundId
  /** 计划审批 */
  exitPlanMode?: NotificationSoundId
}

/** 语音输入供应商 */
export type VoiceDictationProvider = 'doubao'

/** 豆包 ASR 连接模式 */
export type VoiceDictationEndpointMode = 'async' | 'duplex'

/** 语音输入输出方式 */
export type VoiceDictationOutputMode = 'auto' | 'clipboard' | 'proma-input'

/** 语音输入浮窗位置 */
export interface VoiceDictationWindowPosition {
  x: number
  y: number
}

/** 语音输入设置（设置页读取掩码，语音浮窗仅读取开关） */
export interface VoiceDictationSettings {
  /** 是否启用语音输入 */
  enabled: boolean
  /** 语音识别供应商 */
  provider: VoiceDictationProvider
  /** 豆包 APP ID，对应 X-Api-App-Key 请求头 */
  appId: string
  /** 豆包 Access Token，对应 X-Api-Access-Key 请求头 */
  accessToken: string
  /** 豆包 Resource ID */
  resourceId: string
  /** 语言，空字符串表示自动 */
  language: string
  /** WebSocket 端点模式 */
  endpointMode: VoiceDictationEndpointMode
  /** 输出方式 */
  outputMode: VoiceDictationOutputMode
  /** 自定义热词，按行或逗号分隔，启动识别时直传给豆包 ASR */
  customHotwords: string
  /** 语音输入浮窗上次拖动后的位置 */
  windowPosition?: VoiceDictationWindowPosition
}

/** 语音输入设置更新 */
export type VoiceDictationSettingsUpdate = Partial<VoiceDictationSettings>

/** 落盘配置，保留旧字段用于从 MVP 早期版本平滑迁移 */
export interface VoiceDictationPersistedSettings extends Partial<VoiceDictationSettings> {
  /** @deprecated 使用 appId */
  appKey?: string
  /** @deprecated 使用 accessToken */
  accessKey?: string
}

/** 语音输入转写事件 */
export interface VoiceDictationTranscriptEvent {
  sessionId: string
  text: string
  isFinal: boolean
}

/** 语音输入状态事件 */
export interface VoiceDictationStateEvent {
  sessionId?: string
  status: 'idle' | 'connecting' | 'recording' | 'stopping' | 'completed' | 'error'
  message?: string
}

/** 开始语音输入会话参数 */
export interface VoiceDictationStartInput {
  sessionId: string
}

/** 语音音频分片 */
export interface VoiceDictationAudioChunkInput {
  sessionId: string
  data: ArrayBuffer
}

/** 结束语音输入会话参数 */
export interface VoiceDictationStopInput {
  sessionId: string
}

/** 输出语音输入文本参数 */
export interface VoiceDictationCommitInput {
  text: string
}

/** 调整语音输入浮窗尺寸参数 */
export interface VoiceDictationResizeInput {
  height: number
}

/** 输出语音输入文本结果 */
export interface VoiceDictationCommitResult {
  mode: 'proma-input' | 'cursor' | 'clipboard'
  success: boolean
  message: string
}

/** 语音输入测试结果 */
export interface VoiceDictationTestResult {
  success: boolean
  message: string
}

/** 麦克风权限检查结果 */
export interface MicPermissionResult {
  status: 'granted' | 'denied' | 'not-determined' | 'unsupported'
  platform: NodeJS.Platform
}

/**
 * 用户自定义快捷键覆盖（持久化到 settings.json）
 *
 * 字段三态语义：
 * - `undefined`（字段缺失）→ 使用默认快捷键
 * - 非空字符串 → 使用该自定义 accelerator
 * - `null` → 用户已主动禁用此平台的快捷键，不注册任何监听
 */
export interface ShortcutOverrides {
  [shortcutId: string]: {
    mac?: string | null
    win?: string | null
  }
}

/** 主题模式 */
export type ThemeMode = 'light' | 'dark' | 'system' | 'special'

/** 特殊风格主题 */
export type ThemeStyle = 'default' | 'ocean-light' | 'ocean-dark' | 'forest-light' | 'forest-dark' | 'slate-light' | 'slate-dark' | 'ember-light' | 'ember-dark' | 'porcelain' | 'landscape' | 'sage' | 'peach' | 'lavender' | 'landscape-night' | 'vermeer-night' | 'caravaggio-night' | 'vangogh-night' | 'synthwave-night'

/** 默认主题模式 */
export const DEFAULT_THEME_MODE: ThemeMode = 'dark'

/** 默认特殊风格 */
export const DEFAULT_THEME_STYLE: ThemeStyle = 'default'

/** Markdown 预览字号档位 */
/**
 * 用户自定义 Agent 斜杠命令
 * name 为命令名（斜杠后输入的单词），prompt 为插入输入框的完整提示词
 */
export interface AgentCustomCommand {
  name: string
  prompt: string
}

export type MarkdownFontSize = 'small' | 'medium' | 'large'

/** 默认 Markdown 字号档位 */
export const DEFAULT_MARKDOWN_FONT_SIZE: MarkdownFontSize = 'medium'

/**
 * 持久化 Allowlist（用户主动选择「始终允许」后的跨会话白名单）。
 *
 * 与会话级白名单（AgentPermissionService 的 SessionWhitelist）互补：
 * - 会话级：本次会话内不再询问，会话结束即清除；
 * - 持久化：用户点「始终允许」后跨会话沿用，写入 settings.json。
 *
 * 安全边界：危险 Bash 命令（rm / sudo / chmod / mv / curl 等，由 @gravitas/shared 的
 * isDangerousCommand 判定）、Computer Use 与 Web Bridge 上传/下载始终逐次确认，
 * 绝不进入这里——持久化白名单命中前一律过危险命令/逐次确认拦截。
 */
export interface AgentAllowlist {
  /** 总是允许的工具名（如 'Write'、'Edit'、'WebBridgeNavigate'） */
  allowedTools: string[]
  /** 总是允许的 Bash 命令族（如 'bun'、'git'、'npm'、'ls'） */
  allowedBashCommands: string[]
  /** 受信任的 Web Bridge 站点域名（域名下的导航/点击/输入/下载在本机自动放行） */
  trustedWebBridgeHosts: string[]
}

/** 空的持久化 Allowlist（读不到或未配置时使用） */
export const DEFAULT_AGENT_ALLOWLIST: AgentAllowlist = {
  allowedTools: [],
  allowedBashCommands: [],
  trustedWebBridgeHosts: [],
}

/** 应用设置 */
export interface AppSettings {
  /** 主题模式 */
  themeMode: ThemeMode
  /** 特殊风格主题 */
  themeStyle?: ThemeStyle
  /** 已在 2.0 外观页明确选择主题。旧配置保留原风格供重新选择。 */
  studioThemeSelected?: boolean
  /** Agent 默认渠道 ID（仅限 Anthropic 渠道） — 当前选中的渠道 */
  agentChannelId?: string
  /** Agent 默认模型 ID */
  agentModelId?: string
  /** Agent 默认运行时 */
  agentRuntime?: AgentRuntime
  /** Agent 启用的渠道 ID 列表（多选，Switch 开关） */
  agentChannelIds?: string[]
  /** Agent 当前工作区 ID */
  agentWorkspaceId?: string
  /** 是否已完成 Onboarding 流程 */
  onboardingCompleted?: boolean
  /** 是否跳过了环境检测 */
  environmentCheckSkipped?: boolean
  /** 最后一次环境检测结果（缓存） */
  lastEnvironmentCheck?: EnvironmentCheckResult
  /** 是否启用桌面通知 */
  notificationsEnabled?: boolean
  /** 是否启用通知提示音（阻塞 Hook 触发时播放） */
  notificationSoundEnabled?: boolean
  /** 各场景通知音选择 */
  notificationSounds?: NotificationSoundSettings
  /** 当前会话持久化状态（重启恢复） */
  lastSession?: PersistedSessionState
  /** 旧版多标签持久化状态（只读，用于升级迁移） */
  tabState?: PersistedTabSettings
  /** Agent 思考模式 */
  agentThinking?: ThinkingConfig
  /** Agent 推理深度 */
  agentEffort?: AgentEffort
  /** Pi runtime 会话级思考级别（AgentThinkingLevel；仅 reasoning 模型生效，缺省 off） */
  agentThinkingLevel?: import('@gravitas/shared').AgentThinkingLevel
  /** Agent 最大预算（美元/次） */
  agentMaxBudgetUsd?: number
  /** Agent 最大轮次（0 或 undefined = SDK 默认） */
  agentMaxTurns?: number
  /** STE 简化写作插件配置（com.gravitas.ste-writing）；缺省 enabled=true（每会话注入输出风格底线规则） */
  steWriting?: { enabled?: boolean }
  /**
   * 本地调试开关：显式打开尚未发布的模块（见 main/lib/feature-gate.ts）。
   *
   * 仅在非打包环境生效；打包产物会忽略该字段，避免改 settings.json 就能
   * 解锁未完成功能。留空即全部按门禁默认状态处理。
   */
  enabledDevModules?: string[]
  /**
   * 门禁计算后的生效模块清单（只读，由主进程下发，不读回 settings.json）。
   *
   * 渲染层据此决定入口与视图是否展示，避免自己再维护一份发布状态。
   */
  effectiveDevModules?: string[]
  /**
   * 全能力调试放开是否生效（只读，由主进程下发，不读回 settings.json）。
   *
   * 为 true 时渲染层把全部业务包视为本地已开启，无需用户在能力中心逐个打开。
   * 仅在非打包环境且显式设置 GRAVITAS_UNLOCK_ALL_CAPABILITIES=1 时为 true，
   * 详见 main/lib/dev-unlock.ts。
   */
  capabilitiesUnlocked?: boolean
  /** 教程推荐横幅是否已关闭 */
  tutorialBannerDismissed?: boolean
  /** 自动归档天数（0 = 禁用，默认 7） */
  archiveAfterDays?: number
  /** 发送消息快捷键模式：true = Cmd/Ctrl+Enter 发送，false(默认) = Enter 发送 */
  sendWithCmdEnter?: boolean
  /** 用户自定义 Agent 斜杠命令（命令菜单中一键插入高频提示词） */
  agentCustomCommands?: AgentCustomCommand[]
  /** 用户自定义快捷键覆盖 */
  shortcutOverrides?: ShortcutOverrides
  /** 是否显示用户消息悬浮置顶条（默认 true） */
  stickyUserMessageEnabled?: boolean
  /** Markdown 预览字号档位（默认 'medium'，对应 15px） */
  markdownFontSize?: MarkdownFontSize
  /** 文件树视图状态（按会话与文件来源隔离，用于重启恢复） */
  fileTreeViewState?: Record<string, {
    expandedPaths: string[]
    scrollTop: number
  }>
  /** 旧版 Scratch Pad 激活标记（已由 lastSession.mode === 'scratch' 取代，只读兼容） */
  scratchPadActive?: boolean
  /** 应用图标变体 ID（dock + window icon），'default' 或 logo 变体 id */
  appIconVariant?: string
  /** 已订阅的营销领域业务包 id（如 influencer / paid-media）。空数组 = 未启用营销，此时营销工具与指令不注入 Agent */
  marketingCapabilities?: string[]
  /** 已订阅的通用业务领域包 id（如 outbound-sourcing）。 */
  domainCapabilities?: string[]
  /** 已启用的新媒体运营能力；仅控制本地 Skills/Tools，不连接真实平台。 */
  newMediaCapabilities?: string[]
  /**
   * 达人触达：生成回复草稿时带入的历史对话预算。
   * 缺省 100_000 字符（约 100k token），覆盖真实对话 3 倍余量。
   * 调大能减少摘要折叠，但会稀释模型对最近几轮的注意力。
   */
  outreachContextCharBudget?: number
  /**
   * 行为采集设置（为专业版分析能力提供数据基础）。
   * 缺省时按 TELEMETRY_DEFAULT_ENABLED 处理：被动采集开启、情绪打卡关闭。
   */
  telemetry?: TelemetrySettings
  /** 语音输入设置（Access Token 以加密态存储，由专用服务解密后返回渲染进程） */
  voiceDictation?: VoiceDictationPersistedSettings
  /** 启动时自动清理临时文件（gravitas-preview、gravitas-installers），默认 true */
  autoCleanupTempOnStart?: boolean
  /** 自动清理 N 天前已归档会话的 SDK 数据（0 = 禁用，默认 0） */
  autoCleanupArchivedDays?: number
  /** 主窗口状态（大小、位置、是否最大化） */
  mainWindowState?: MainWindowState
  /** 视觉助手（Vision Relay）：为兼容的 Pi 文本模型指定图片中转渠道 */
  visionRelay?: VisionRelayConfig
  /**
   * Computer Use 宿主分档配置（host-level gate）。
   * 决定本机 Agent 会话实际可用的 Computer Use 级别；与插件 manifest 声明的上限配合：
   * manifest 声明「插件能力上限」，此处是「宿主实际放行级别」，取两者交集。
   */
  computerUse?: {
    /** 是否全局启用 Computer Use（false 则不注册任何 CU 工具） */
    enabled?: boolean
    /** 仅只读子集（Status/Capabilities/FrontmostApp/Window/Displays）；true 时禁用写操作 */
    readOnlyOnly?: boolean
  }
  /**
   * 持久化 Allowlist（用户主动「始终允许」的跨会话白名单）。
   * 仅存放经安全守卫过滤后的工具/命令族/WebBridge 站点；高危操作不落地。
   */
  agentAllowlist?: AgentAllowlist
  /** 飞书 Todo 同步配置（项目管理模块外部同步） */
  feishuTodo?: {
    enabled: boolean
    /** 使用哪个 Bot 的凭证（Bot ID） */
    botId?: string
  }
  /** 钉钉 Todo 同步配置（项目管理模块外部同步） */
  dingtalkTodo?: {
    enabled: boolean
    /** 用于项目 Todo 的钉钉 Bot。凭证只保存在钉钉 Bot 的安全存储中，不在 settings.json 重复保存。 */
    botId?: string
    /** 群机器人 Webhook（发送项目摘要等通知）；加签版需同时配置 robotWebhookSecret */
    robotWebhook?: string
    /** 群机器人加签密钥（选填，未配置则按未加签 webhook 发送） */
    robotWebhookSecret?: string
    /** @deprecated 仅兼容旧版本配置，新的配置不可再写入。 */
    appKey?: string
    /** @deprecated 仅兼容旧版本配置，新的配置不可再写入。 */
    appSecret?: string
  }
  /** 本地上下文存储配置 */
  localContextStore?: {
    /** 是否启用本地上下文存储（默认 true） */
    enabled: boolean
  }
  /** Brief 回执服务配置 */
  briefCallback?: {
    /** 内网穿透后的公网地址（如 https://xxx.trycloudflare.com） */
    tunnelUrl?: string
    /** 本地监听端口，默认 8765 */
    port?: number
  }
  /** Companion 远程访问（手机浏览器）配置 */
  companionServer?: {
    /** 是否启用（启用后主进程自动启动监听） */
    enabled?: boolean
    /** 监听端口，默认 8790 */
    port?: number
    /** 监听地址，默认 0.0.0.0（局域网）；建议填 Tailscale IP 以缩小暴露面 */
    bindAddress?: string
    /** 长期访问 token 的 SHA-256 hash（绝不存明文） */
    tokenHash?: string
    /** Web Push VAPID 公钥（首次启用推送时自动生成） */
    vapidPublicKey?: string
    /** Web Push VAPID 私钥（绝不外泄，仅用于主进程签名推送） */
    vapidPrivateKey?: string
  }
}

/** 视觉助手（Vision Relay）配置 */
export interface VisionRelayConfig {
  /** 是否启用 */
  enabled: boolean
  /** 支持视觉输入的渠道 ID */
  channelId: string
  /** 视觉渠道的模型 ID */
  modelId: string
}

/** 主窗口大小、位置和最大化状态 */
export interface MainWindowState {
  width: number
  height: number
  x: number
  y: number
  isMaximized: boolean
}

/** 持久化的会话状态（主区只渲染一个会话） */
export interface PersistedSessionState {
  mode: 'chat' | 'agent'
  conversationId: string | null
  agentSessionId: string | null
}

/**
 * 旧版多标签持久化结构。
 * 仅保留读取能力用于升级迁移；新版本不再写入。
 */
export interface PersistedTabSettings {
  tabs: Array<{ id: string; type: string; sessionId: string; title: string; preview?: boolean }>
  activeTabId: string | null
}

/** 设置 IPC 通道 */
export const SETTINGS_IPC_CHANNELS = {
  GET: 'settings:get',
  UPDATE: 'settings:update',
  UPDATE_SYNC: 'settings:update-sync',
  GET_SYSTEM_THEME: 'settings:get-system-theme',
  ON_SYSTEM_THEME_CHANGED: 'settings:system-theme-changed',
  /** 用户手动切换主题时广播给所有窗口 */
  ON_THEME_SETTINGS_CHANGED: 'settings:theme-settings-changed',
} as const

/** Scratch Pad IPC 通道 */
export const SCRATCH_PAD_IPC_CHANNELS = {
  /** 从磁盘加载 scratch-pad.md 内容 */
  LOAD: 'scratch-pad:load',
  /** 保存内容到 scratch-pad.md */
  SAVE: 'scratch-pad:save',
  /** 同步保存（beforeunload 场景） */
  SAVE_SYNC: 'scratch-pad:save-sync',
  /** 导出为 Markdown 到指定目录 */
  EXPORT: 'scratch-pad:export',
  /** 打开保存对话框选择导出路径 */
  CHOOSE_EXPORT_PATH: 'scratch-pad:choose-export-path',
} as const

/** 应用图标 IPC 通道 */
export const APP_ICON_IPC_CHANNELS = {
  /** 设置应用图标（variant ID） */
  SET: 'app-icon:set',
} as const

/** Dock/Launcher 角标 IPC 通道 */
export const DOCK_BADGE_IPC_CHANNELS = {
  /** 设置系统应用角标数量 */
  SET_COUNT: 'dock-badge:set-count',
} as const

/** 快速任务窗口 IPC 通道 */
export const QUICK_TASK_IPC_CHANNELS = {
  /** 提交快速任务（渲染进程 → 主进程） */
  SUBMIT: 'quick-task:submit',
  OPEN_SESSION: 'quick-task:open-session',
  ACK: 'quick-task:ack',
  READY: 'quick-task:ready',
  SAVE: 'quick-task:save',
  RESTORE: 'quick-task:restore',
  /** 隐藏快速任务窗口 */
  HIDE: 'quick-task:hide',
  /** 通知渲染进程聚焦输入框 */
  FOCUS: 'quick-task:focus',
  /** 重新注册全局快捷键（设置变更后） */
  REREGISTER_GLOBAL_SHORTCUTS: 'quick-task:reregister-global-shortcuts',
} as const

/** 语音输入 IPC 通道 */
export const VOICE_DICTATION_IPC_CHANNELS = {
  /** 获取语音输入设置 */
  GET_SETTINGS: 'voice-dictation:get-settings',
  /** 更新语音输入设置 */
  UPDATE_SETTINGS: 'voice-dictation:update-settings',
  /** 测试豆包 ASR 连接 */
  TEST_CONNECTION: 'voice-dictation:test-connection',
  /** 唤起或停止语音输入浮窗 */
  TOGGLE: 'voice-dictation:toggle',
  /** 开始语音输入会话 */
  START: 'voice-dictation:start',
  /** 发送音频分片 */
  SEND_AUDIO: 'voice-dictation:send-audio',
  /** 停止语音输入会话 */
  STOP: 'voice-dictation:stop',
  /** 取消语音输入会话 */
  CANCEL: 'voice-dictation:cancel',
  /** 输出最终文本 */
  COMMIT: 'voice-dictation:commit',
  /** 隐藏语音输入窗口 */
  HIDE: 'voice-dictation:hide',
  /** 调整语音输入窗口高度 */
  RESIZE: 'voice-dictation:resize',
  /** 窗口显示后通知渲染进程开始 */
  SHOWN: 'voice-dictation:shown',
  /** 全局快捷键请求当前录音停止 */
  TOGGLE_STOP: 'voice-dictation:toggle-stop',
  /** 转写文本事件 */
  TRANSCRIPT: 'voice-dictation:transcript',
  /** 状态事件 */
  STATE: 'voice-dictation:state',
  /** 主窗口插入文本 */
  INSERT_TEXT: 'voice-dictation:insert-text',
  /** 检查麦克风权限状态 */
  CHECK_MIC_PERMISSION: 'voice-dictation:check-mic-permission',
  /** 请求麦克风权限 */
  REQUEST_MIC_PERMISSION: 'voice-dictation:request-mic-permission',
} as const

/** 快速任务提交输入 */
export interface QuickTaskSubmitInput {
  /** 任务文本内容 */
  text: string
  /** 目标模式 */
  mode: 'chat' | 'agent'
  /** 附件列表（base64 编码或本地路径引用） */
  files?: QuickTaskFile[]
}

/** 快速任务附件 */
export interface QuickTaskFile {
  filename: string
  mediaType: string
  base64?: string
  sourcePath?: string
  size: number
}

/** 主窗口接收的快速任务打开会话数据 */
export type QuickTaskOpenSessionData = QuickTaskSubmitInput & { commandId: string }

/** 菜单栏打开 Agent 会话事件 */
export interface TrayOpenAgentSessionData {
  /** Agent 会话 ID */
  sessionId: string
  /** 标签页标题 */
  title: string
}

/** 菜单栏创建会话事件 */
export interface TrayCreateSessionData {
  /** 目标模式 */
  mode: 'chat' | 'agent'
}

/** 菜单栏 IPC 事件通道 */
export const TRAY_IPC_CHANNELS = {
  /** 打开已有 Agent 会话 */
  OPEN_AGENT_SESSION: 'tray:open-agent-session',
  /** 创建新会话 */
  CREATE_SESSION: 'tray:create-session',
} as const

/** 存储管理 IPC 通道 */
export const STORAGE_IPC_CHANNELS = {
  /** 计算各目录存储统计 */
  GET_STATS: 'storage:get-stats',
  /** 按选项清理存储 */
  CLEANUP: 'storage:cleanup',
  /** 仅清理临时文件（启动时/快速清理） */
  CLEANUP_TEMP: 'storage:cleanup-temp',
} as const
