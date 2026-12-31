/**
 * Agent 相关类型定义
 *
 * 包含 Agent SDK 集成所需的事件类型、会话管理、消息持久化和 IPC 通道常量。
 */

import type { FileAttachment } from './chat'
import type { ProviderType } from './channel'

// ===== 记忆配置 =====

/** 全局记忆配置（MemOS Cloud） */
export interface MemoryConfig {
  /** 是否启用记忆功能 */
  enabled: boolean
  /** MemOS Cloud API Key */
  apiKey: string
  /** 用户标识 */
  userId: string
  /** 自定义 API 地址（可选，默认 MemOS Cloud） */
  baseUrl?: string
}

/**
 * 全局记忆配置 IPC 通道常量
 */
export const MEMORY_IPC_CHANNELS = {
  /** 获取全局记忆配置 */
  GET_CONFIG: 'memory:get-config',
  /** 保存全局记忆配置 */
  SET_CONFIG: 'memory:set-config',
  /** 测试记忆连接 */
  TEST_CONNECTION: 'memory:test-connection',
} as const

/** 配置变更审计事件 */
export interface ConfigAuditEvent {
  at: string
  category: string
  action: string
  actor: string
  targetId: string
  targetName?: string
  beforeSnapshot?: Record<string, unknown>
  afterSnapshot?: Record<string, unknown>
  metadata?: Record<string, unknown>
}

/** 配置变更审计查询 */
export interface ConfigAuditQuery {
  category?: string
  action?: string
  targetId?: string
  limit?: number
}

/** 本地自动化与外部消息入口的审计记录。 */
export interface AgentAuditEvent {
  at: string
  sessionId: string
  source: 'web-bridge' | 'computer-use' | 'external-bridge' | 'config'
  action: string
  detail: Record<string, unknown>
  /** 执行者成员归属（PH1-C/D：memberId=paa-<name>/agent-<id>/bot:<平台>:<id>） */
  memberId?: string
}

/** 本机未知动作待核对队列的安全摘要，不包含参数、动作指纹或错误详情。 */
export interface PendingUnknownActionSummary {
  id: string
  sessionId: string
  tool: string
  createdAt: string
  acknowledgedAt?: string
  /** 应用在派发后中断的时间；存在表示这条记录来自上一次运行，不是本次会话产生。 */
  interruptedAt?: string
}

export interface AgentAuditQuery {
  source?: AgentAuditEvent['source'] | 'all'
  sessionId?: string
  action?: string
  limit?: number
}

/** 会话运行 span 查询条件；返回类型复用 RuntimeSpan（runtime-span.ts）。 */
export interface AgentSpanQuery {
  /** 按会话过滤（省略 = 全部会话） */
  sessionId?: string
  /** 只返回 startedAt >= sinceMs 的 span */
  sinceMs?: number
  /** 最多返回条数（默认 500，读取按时间倒序裁剪后返回升序） */
  limit?: number
}

/** 上下文压缩的本机聚合指标；不包含会话正文、摘要或工具结果。 */
export interface ContextCompactionMetrics {
  total: number
  byRuntime: Array<{ key: 'proma' | 'ai-sdk' | 'pi' | 'claude'; count: number }>
  byTrigger: Array<{ key: 'automatic' | 'manual' | 'overflow_recovery' | 'native'; count: number }>
  latestAt?: string
}

// ===== Agent 工作区 =====

/** Agent 工作区 */
export interface AgentWorkspace {
  /** 工作区唯一标识 */
  id: string
  /** 显示名称 */
  name: string
  /** URL-safe 目录名（创建后不可变） */
  slug: string
  /** 是否星标（项目列表置顶收藏） */
  pinned?: boolean
  /** 所属 Team；旧工作区迁移时自动归入 personal。 */
  teamId?: string
  /** 已有本地项目的根目录；未设置时使用 Proma 管理的隔离工作区 */
  rootPath?: string
  /** 创建时间戳 */
  createdAt: number
  /** 更新时间戳 */
  updatedAt: number
}

// ===== SDK 新增类型声明（0.2.52 ~ 0.2.63） =====

/**
 * 思考模式配置
 *
 * 控制 Claude 的推理/思考行为：
 * - adaptive: Claude 自行决定何时以及思考多少（Opus 4.6+ 默认）
 * - enabled: 固定思考 Token 预算（旧模型）
 * - disabled: 不使用扩展思考
 */
export type ThinkingConfig =
  | { type: 'adaptive' }
  | { type: 'enabled'; budgetTokens: number }
  | { type: 'disabled' }

/**
 * 推理深度等级
 *
 * 与 adaptive thinking 配合使用，引导思考深度：
 * - low: 最少思考，最快响应
 * - medium: 适度思考
 * - high: 深度推理（默认）
 * - max: 最大深度（仅 Opus 4.6）
 */
export type AgentEffort = 'low' | 'medium' | 'high' | 'max'

/** Agent 会话级思考级别（Pi runtime 支持，上游对齐） */
export type AgentThinkingLevel = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'

/**
 * 自定义子代理定义
 *
 * 通过 SDK 的 agents 选项注册可被 Agent 工具调用的自定义子代理。
 */
export interface AgentDefinition {
  /** 自然语言描述，说明何时使用该代理 */
  description: string
  /** 允许使用的工具名称列表，省略则继承父级所有工具 */
  tools?: string[]
  /** 明确禁止使用的工具名称列表 */
  disallowedTools?: string[]
  /** 自定义系统提示词 */
  prompt?: string
  /** 使用的模型（覆盖父级） */
  model?: string
  /** 最大轮次（覆盖父级） */
  maxTurns?: number
}

/**
 * SDK 会话信息（listSessions 返回）
 *
 * SDK 0.2.53 新增，用于发现和列出历史会话。
 */
export interface SDKSessionInfo {
  /** 会话 ID */
  sessionId: string
  /** 项目路径 */
  projectPath?: string
  /** 会话标题（从 transcript 提取） */
  title?: string
  /** 创建时间 ISO 字符串 */
  createdAt?: string
  /** 最后更新时间 ISO 字符串 */
  lastUpdatedAt?: string
  /** 消息计数概要 */
  messageCount?: number
}

/**
 * SDK 会话消息（getSessionMessages 返回）
 *
 * SDK 0.2.59 新增，用于读取会话的完整对话历史。
 */
export interface SDKSessionMessage {
  /** 消息类型（SDK 原始类型标识） */
  type: string
  /** 消息角色 */
  role?: 'user' | 'assistant'
  /** 消息内容 */
  content?: unknown
  /** 时间戳 */
  timestamp?: string
}

/**
 * SDK Beta 特性标识
 *
 * 当前支持：
 * - context-1m-2025-08-07: 启用 1M token 上下文窗口（Claude Sonnet 4+ / Opus 4.6+、DeepSeek V4 系列）
 */
export type SdkBeta = 'context-1m-2025-08-07'

/**
 * JSON Schema 输出格式
 *
 * 用于指定结构化输出，Agent 将返回符合 Schema 的 JSON 数据。
 */
export interface JsonSchemaOutputFormat {
  type: 'json_schema'
  /** JSON Schema 定义 */
  schema: Record<string, unknown>
  /** Schema 名称（可选） */
  name?: string
  /** Schema 描述（可选） */
  description?: string
}

// ===== SDK 消息类型（直接透传，不再翻译） =====

/** SDK 文本内容块 */
export interface SDKTextBlock {
  type: 'text'
  text: string
}

/** SDK 工具调用内容块 */
export interface SDKToolUseBlock {
  type: 'tool_use'
  id: string
  name: string
  input: Record<string, unknown>
}

/** SDK 思考内容块 */
export interface SDKThinkingBlock {
  type: 'thinking'
  thinking: string
}

/** SDK 内容块联合类型 */
export type SDKContentBlock =
  | SDKTextBlock
  | SDKToolUseBlock
  | SDKThinkingBlock
  | { type: string; [key: string]: unknown }

/** SDK tool_result 内容块（在 user 消息中） */
export interface SDKToolResultBlock {
  type: 'tool_result'
  tool_use_id: string
  content?: unknown
  is_error?: boolean
}

/** SDK user 消息内容块联合类型 */
export type SDKUserContentBlock =
  | SDKToolResultBlock
  | SDKTextBlock
  | { type: string; [key: string]: unknown }

/** SDK assistant 消息 */
export interface SDKAssistantMessage {
  type: 'assistant'
  message: {
    content: SDKContentBlock[]
    usage?: {
      input_tokens: number
      output_tokens?: number
      cache_read_input_tokens?: number
      cache_creation_input_tokens?: number
    }
    model?: string
    stop_reason?: string
  }
  parent_tool_use_id: string | null
  session_id?: string
  /** E03观察：本 step 批次完整性（仅 final 消息），不表示零执行或可撤销。 */
  toolCallBatchIntegrity?: import('../context/tool-call-integrity').ToolCallBatchIntegrity
  /** SDK 消息唯一标识，用于 forkSession / resumeSessionAt */
  uuid?: string
  error?: { message: string; errorType?: string }
  isReplay?: boolean
  /** 渠道配置的模型 ID，持久化/流式期间注入，用于正确匹配模型显示名 */
  _channelModelId?: string
  /** Runtime 已解析的上下文窗口，仅供 UI 用量提示；不参与 SDK 消息语义 */
  _contextWindow?: number
}

/** SDK user 消息 */
export interface SDKUserMessage {
  /** 本机定位工作台已确认的提问轮次。 */
  workbenchSnapshotId?: string
  type: 'user'
  message?: {
    content?: SDKUserContentBlock[]
  }
  parent_tool_use_id: string | null
  session_id?: string
  /** SDK 消息唯一标识 */
  uuid?: string
  tool_use_result?: unknown
  isReplay?: boolean
  /** SDK 合成的消息（如 Skill 展开 prompt），非人类用户输入 */
  isSynthetic?: boolean
}

/** SDK result 消息（查询结束时返回） */
export interface SDKResultMessage {
  /** 当前主模型解析出的窗口，用于兼容 runtime 的用量显示。 */
  _contextWindow?: number
  type: 'result'
  subtype: 'success' | 'error' | 'error_max_turns' | 'error_max_budget_usd' | 'error_during_execution' | (string & {})
  usage: {
    input_tokens: number
    output_tokens: number
    cache_read_input_tokens?: number
    cache_creation_input_tokens?: number
  }
  /** Runtime原文与终止原因；不等于业务成功或Provider直接回执。 */
  result?: string
  finish_reason?: string
  /** Provider响应关联字段；请求ID仅来自白名单响应头，响应ID单独记录。 */
  provider_request_id?: string
  provider_response_id?: string
  /** Owner真实SDK用量；null表示未报告，不能用兼容usage中的0冒充证据。 */
  owner_planning_usage?: {
    inputTokens: number | null
    outputTokens: number | null
    cacheReadTokens: number | null
    cacheWriteTokens: number | null
  }
  total_cost_usd?: number
  modelUsage?: Record<string, { contextWindow?: number }>
  errors?: string[]
  session_id?: string
  /** E03观察：本turn各step批次完整性；仅事实记录，不表示零执行或可撤销。 */
  toolCallBatchIntegrity?: import('../context/tool-call-integrity').ToolCallBatchIntegrity
}

/** SDK system 消息（init / compact_boundary / permission_denied / task_started / task_progress / task_notification） */
export interface SDKSystemMessage {
  type: 'system'
  subtype?: string
  session_id?: string
  /** init: 确认的模型 */
  model?: string
  /** task 相关字段 */
  task_id?: string
  description?: string
  task_type?: string
  tool_use_id?: string
  status?: string
  summary?: string
  /** compact_boundary: 可校验的长期上下文包。 */
  contextPacket?: ContextPacket
  output_file?: string
  last_tool_name?: string
  /** permission_denied 相关字段 */
  tool_name?: string
  message?: string
  decision_reason_type?: string
  decision_reason?: string
  usage?: { total_tokens?: number; tool_uses?: number; duration_ms?: number }
  [key: string]: unknown
}

/** SDK tool_progress 消息（工具执行心跳） */
export interface SDKToolProgressMessage {
  type: 'tool_progress'
  tool_use_id: string
  tool_name: string
  parent_tool_use_id: string | null
  elapsed_time_seconds?: number
  /** 所属 SDK 子任务 / SubAgent 任务 ID */
  task_id?: string
  session_id?: string
}

/** SDK prompt_suggestion 消息 */
export interface SDKPromptSuggestionMessage {
  type: 'prompt_suggestion'
  suggestion?: string
  session_id?: string
}

/** SDK tool_use_summary 消息 */
export interface SDKToolUseSummaryMessage {
  type: 'tool_use_summary'
  summary?: string
  preceding_tool_use_ids?: string[]
  session_id?: string
}

/** SDK 消息联合类型（v1 query + includePartialMessages: false 返回的完整 JSON 对象） */
export type SDKMessage =
  | SDKAssistantMessage
  | SDKUserMessage
  | SDKResultMessage
  | SDKSystemMessage
  | SDKToolProgressMessage
  | SDKPromptSuggestionMessage
  | SDKToolUseSummaryMessage
  | { type: string; session_id?: string; parent_tool_use_id?: string | null; [key: string]: unknown }

// ===== Agent 事件类型 =====

/** 错误代码 */
export type ErrorCode =
  | 'invalid_api_key'
  | 'invalid_credentials'
  | 'response_too_large'
  | 'expired_oauth_token'
  | 'token_expired'
  | 'rate_limited'
  | 'service_error'
  | 'service_unavailable'
  | 'network_error'
  | 'mcp_auth_required'
  | 'mcp_unreachable'
  | 'billing_error'
  | 'model_no_tool_support'
  | 'invalid_model'
  | 'data_policy_error'
  | 'invalid_request'
  | 'image_too_large'
  | 'prompt_too_long'
  | 'thinking_signature_invalid'
  | 'provider_error'
  // 环境 / 配置类错误（本地可修复）
  | 'windows_shell_missing'
  | 'channel_not_found'
  | 'api_key_decrypt_failed'
  | 'claude_binary_not_found'
  | 'runtime_unavailable'
  | 'session_busy'
  | 'unknown_error'

/** 恢复操作 */
export interface RecoveryAction {
  /** 操作键（用于快捷键） */
  key: string
  /** 操作标签 */
  label: string
  /** 操作类型 */
  action:
    | 'settings'
    | 'retry'
    | 'cancel'
    | 'compact'
    | 'open_environment_check'
    | 'open_channel_settings'
    | 'open_external'
    | (string & {})
  /** 操作附带的载荷，例如 open_external 的 URL */
  payload?: string
}

/** 类型化错误 */
export interface TypedError {
  /** 错误代码，用于程序化处理 */
  code: ErrorCode
  /** 用户友好的标题 */
  title: string
  /** 详细的错误消息 */
  message: string
  /** 建议的恢复操作 */
  actions: RecoveryAction[]
  /** 是否可以自动重试 */
  canRetry: boolean
  /** 重试延迟（毫秒） */
  retryDelayMs?: number
  /** 诊断详情（用于调试） */
  details?: string[]
  /** 原始错误消息（用于调试） */
  originalError?: string
}

/** Agent 事件 Usage 信息 */
export interface AgentEventUsage {
  inputTokens: number
  outputTokens?: number
  cacheReadTokens?: number
  cacheCreationTokens?: number
  costUsd?: number
  contextWindow?: number
}

/** SDK 子任务 / SubAgent 用量统计 */
export interface TaskUsage {
  /** 总 Token 数 */
  totalTokens: number
  /** 工具调用次数 */
  toolUses: number
  /** 运行耗时（毫秒） */
  durationMs: number
}

/**
 * 重试尝试记录
 *
 * 记录每次重试尝试的详细信息，用于错误诊断和 UI 展示。
 */
export interface RetryAttempt {
  /** 第几次尝试 (1-based) */
  attempt: number
  /** 时间戳 */
  timestamp: number
  /** 错误原因（简短描述，如"SDK 响应超时"） */
  reason: string
  /** 完整错误消息 */
  errorMessage: string
  /** stderr 输出（可选） */
  stderr?: string
  /** 堆栈跟踪（可选） */
  stack?: string
  /** 运行环境信息（可选） */
  environment?: {
    /** 运行时，如 "Bun 1.0.0" */
    runtime: string
    /** 平台，如 "darwin arm64" */
    platform: string
    /** 模型，如 "claude-sonnet-4-5-20250929" */
    model: string
    /** 工作区名称 */
    workspace?: string
    /** 工作目录 */
    cwd?: string
  }
  /** 延迟秒数 */
  delaySeconds: number
}

/**
 * Agent 事件类型
 *
/** MCP 工具结果中的图片附件 */
export interface AgentToolResultImage {
  localPath: string
  filename: string
  mediaType: string
}

/**
 * Agent 事件流类型
 *
 * 从 SDK 消息转换而来的扁平事件流，用于驱动 UI 渲染。
 */
export type AgentEvent =
  // 文本流式输出
  | { type: 'text_delta'; text: string; turnId?: string; parentToolUseId?: string }
  | { type: 'text_complete'; text: string; isIntermediate: boolean; turnId?: string; parentToolUseId?: string }
  // 工具执行
  | { type: 'tool_start'; toolName: string; toolUseId: string; input: Record<string, unknown>; intent?: string; displayName?: string; turnId?: string; parentToolUseId?: string }
  | { type: 'tool_result'; toolUseId: string; toolName?: string; result: string; isError: boolean; input?: Record<string, unknown>; turnId?: string; parentToolUseId?: string; imageAttachments?: AgentToolResultImage[] }
  // 后台任务
  | { type: 'task_backgrounded'; toolUseId: string; taskId: string; intent?: string; turnId?: string }
  | { type: 'task_started'; taskId: string; toolUseId?: string; description: string; taskType?: string; turnId?: string }
  | { type: 'task_progress'; toolUseId: string; elapsedSeconds?: number; turnId?: string; taskId?: string; description?: string; lastToolName?: string; usage?: TaskUsage }
  | { type: 'task_notification'; taskId: string; toolUseId?: string; status: 'completed' | 'failed' | 'stopped'; summary: string; outputFile?: string; usage?: TaskUsage; turnId?: string }
  | { type: 'shell_backgrounded'; toolUseId: string; shellId: string; intent?: string; command?: string; turnId?: string }
  | { type: 'shell_killed'; shellId: string; turnId?: string }
  // 工具使用摘要
  | { type: 'tool_use_summary'; summary: string; precedingToolUseIds: string[] }
  // 控制流
  | { type: 'complete'; stopReason?: string; usage?: AgentEventUsage }
  | { type: 'error'; message: string }
  | { type: 'typed_error'; error: TypedError }
  // 重试机制
  | { type: 'retrying'; attempt: number; maxAttempts: number; delaySeconds: number; reason: string }  // 保留向后兼容
  | { type: 'retry_attempt'; attemptData: RetryAttempt }  // 新增：记录详细尝试信息
  | { type: 'retry_cleared' }  // 新增：重试成功，清除状态
  | { type: 'retry_failed'; finalAttempt: RetryAttempt }  // 新增：重试失败
  // Usage 更新
  | { type: 'usage_update'; usage: AgentEventUsage }
  // 上下文压缩
  | { type: 'compacting' }
  | { type: 'compact_complete' }
  | {
      type: 'compaction_status'
      status: 'started' | 'succeeded' | 'noop' | 'failed' | 'aborted' | 'timed_out'
      message?: string
    }
  // 权限请求
  | { type: 'permission_request'; request: PermissionRequest }
  | { type: 'permission_resolved'; requestId: string; behavior: 'allow' | 'deny' }
  // AskUserQuestion 交互式问答
  | { type: 'ask_user_request'; request: AskUserRequest }
  | { type: 'ask_user_resolved'; requestId: string }
  // ExitPlanMode 计划审批
  | { type: 'exit_plan_mode_request'; request: ExitPlanModeRequest }
  | { type: 'exit_plan_mode_resolved'; requestId: string }
  // EnterPlanMode 进入计划模式
  | { type: 'enter_plan_mode'; sessionId: string }
  // 提示建议
  | { type: 'prompt_suggestion'; suggestion: string }
  // 模型确认（SDK 确认实际使用的模型）
  | { type: 'model_resolved'; model: string }
  // 权限模式变更（Plan → bypassPermissions 等）
  | { type: 'permission_mode_changed'; mode: PromaPermissionMode }
  // Goal 轮次前置决策提示（A3）
  | { type: 'turn_decision'; route: string; reason?: string }

// ===== Proma 内部事件（SDK 不覆盖的场景） =====

/** Proma 内部事件类型 */
export type PromaEvent =
  | { type: 'permission_request'; request: PermissionRequest }
  | { type: 'permission_resolved'; requestId: string; behavior: 'allow' | 'deny' }
  | { type: 'ask_user_request'; request: AskUserRequest }
  | { type: 'ask_user_resolved'; requestId: string }
  | { type: 'exit_plan_mode_request'; request: ExitPlanModeRequest }
  | { type: 'exit_plan_mode_resolved'; requestId: string }
  | { type: 'enter_plan_mode'; sessionId: string }
  | { type: 'retry'; status: 'starting' | 'attempt' | 'cleared' | 'failed'; attempt?: number; maxAttempts?: number; delaySeconds?: number; reason?: string; attemptData?: RetryAttempt; error?: TypedError }
  | { type: 'model_resolved'; model: string }
  | { type: 'permission_mode_changed'; mode: PromaPermissionMode }
  | { type: 'mcp_auth_required'; workspaceSlug: string; serverName: string; authorizationUrl?: string }
  | { type: 'mcp_auth_resolved'; workspaceSlug: string; serverName: string }
  | { type: 'external_run_started'; source: AgentExternalRunSource; sessionId: string; title?: string; workspaceId?: string; modelId?: string; startedAt: number }
  // 协作子会话阻塞事件上浮
  | { type: 'delegation_blocked'; delegationId: string; blockedEvent: unknown }
  // Goal 轮次前置决策（P2）
  | { type: 'turn_decision'; route: string; reason?: string }

/** 外部入口触发 Agent 运行的来源 */
export type AgentExternalRunSource = 'feishu' | 'dingtalk' | 'wechat' | 'bridge' | 'workflow' | 'delegation' | 'companion'

/** 协作子会话角色 */
export type AgentDelegationRole = 'explore' | 'research' | 'implement' | 'review' | 'custom'

/** 协作子会话状态 */
export type AgentDelegationStatus = 'running' | 'completed' | 'failed' | 'cancelled' | 'interrupted'


/** IPC 传输的统一 payload（替代 AgentEvent） */
export type AgentStreamPayload =
  | { kind: 'sdk_message'; message: SDKMessage; runStartedAt?: number }
  | { kind: 'agent_event'; event: AgentEvent }
  | { kind: 'proma_event'; event: PromaEvent }
  | { kind: 'queue_state'; event: AgentQueueStateEvent }

/**
 * 面向 SSE / WebSocket 的 Agent 流式事件 envelope。
 *
 * Electron IPC 当前仍直接传输 AgentStreamPayload；服务端 Web runtime 可以使用该 envelope
 * 提供事件 ID、时间戳和 sessionId，便于断线重连、日志追踪和多租户路由。
 */
export interface AgentStreamEnvelope {
  /** 事件 ID，可作为 SSE Last-Event-ID 使用 */
  id: string
  /** 会话 ID */
  sessionId: string
  /** 事件创建时间 */
  createdAt: number
  /** 事件载荷 */
  payload: AgentStreamPayload
}

export interface CreateAgentStreamEnvelopeOptions {
  id?: string
  createdAt?: number
}

export function createAgentStreamEnvelope(
  sessionId: string,
  payload: AgentStreamPayload,
  options: CreateAgentStreamEnvelopeOptions = {},
): AgentStreamEnvelope {
  return {
    id: options.id ?? createAgentStreamEventId(),
    sessionId,
    createdAt: options.createdAt ?? Date.now(),
    payload,
  }
}

export function serializeAgentStreamEnvelopeForSSE(envelope: AgentStreamEnvelope): string {
  return [
    `id: ${envelope.id}`,
    'event: agent-stream',
    `data: ${JSON.stringify(envelope)}`,
    '',
    '',
  ].join('\n')
}

function createAgentStreamEventId(): string {
  const randomUUID = globalThis.crypto?.randomUUID
  if (randomUUID) {
    return randomUUID.call(globalThis.crypto)
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`
}

// ===== Agent Runtime =====

/** Agent 运行时类型 */
export type AgentRuntime = 'claude' | 'proma' | 'pi' | 'ai-sdk'

/** 默认 Agent 运行时。旧会话/旧设置无显式 runtime 时，新会话默认 Pi Runtime（支持像
 * deepseek-v4-flash 这类 pi 模型），而非 Claude SDK——否则会报“selected model 不存在”。 */
export const DEFAULT_AGENT_RUNTIME: AgentRuntime = 'pi'
/** 软下线：历史配置仍可读取和执行，但不允许用户新建或切换至旧 runtime。 */
export function isRetiredAgentRuntime(runtime: AgentRuntime): boolean {
  return runtime === 'claude' || runtime === 'proma'
}
/** Agent runtime 展示名称，避免 UI / 编排层硬编码分支文案 */
export const AGENT_RUNTIME_LABELS: Record<AgentRuntime, string> = {
  claude: 'Claude',
  proma: 'Proma',
  pi: 'Pi',
  'ai-sdk': 'AI SDK',
}

export function getAgentRuntimeLabel(runtime: AgentRuntime): string {
  return AGENT_RUNTIME_LABELS[runtime]
}

/** Agent 运行时能力摘要，用于 UI 和编排层显式区分 runtime 语义 */
export interface AgentRuntimeCapabilities {
  /** 是否支持工具调用 */
  supportsTools: boolean
  /** 是否支持用户配置的 MCP 工具 */
  supportsMcp: boolean
  /** 是否支持 Plan 模式 */
  supportsPlanMode: boolean
  /** 是否支持 AskUser 交互 */
  supportsAskUser: boolean
  /** 是否支持子 Agent / Agent 工具 */
  supportsSubAgent: boolean
  /** 是否支持 runtime 原生 resume */
  supportsNativeResume: boolean
  /** 是否支持文件快照级 rewind */
  supportsFileSnapshotRewind: boolean
  /** 是否支持模型输出的 partial streaming */
  supportsPartialStreaming: boolean
  /** 是否支持调用级预算停止阈值；超额后停止，实际费用仍可能超过阈值。 */
  supportsBudgetStopThreshold: boolean
  /** 工具执行是否在本进程内（可纳入共享调度器锁域）；claude 经 SDK 子进程执行，不在锁域内。 */
  supportsInProcessToolScheduling: boolean
}

export type AgentRuntimeForkMode = 'sdk_snapshot' | 'jsonl_history_copy'
export type AgentRuntimeRewindMode = 'sdk_file_snapshot' | 'history_truncate'

export interface AgentRuntimeHistorySemantics {
  runtime: AgentRuntime
  /** fork 的历史来源语义 */
  forkMode: AgentRuntimeForkMode
  /** rewind 的恢复语义 */
  rewindMode: AgentRuntimeRewindMode
  /** fork 后是否复制工作区文件 */
  copiesWorkspaceFiles: boolean
  /** rewind 是否恢复文件系统快照 */
  restoresFileSnapshot: boolean
  /** 是否依赖 runtime / SDK 原生 session resume */
  usesNativeSessionResume: boolean
  /** 面向 UI / API 的短说明 */
  description: string
}

/** 当前内置 runtime 的能力基线 */
export const AGENT_RUNTIME_CAPABILITIES: Record<AgentRuntime, AgentRuntimeCapabilities> = {
  claude: {
    supportsTools: true,
    supportsMcp: true,
    supportsPlanMode: true,
    supportsAskUser: true,
    supportsSubAgent: true,
    supportsNativeResume: true,
    supportsFileSnapshotRewind: true,
    supportsPartialStreaming: true,
    supportsBudgetStopThreshold: true,
    supportsInProcessToolScheduling: false,
  },
  proma: {
    supportsTools: true,
    supportsMcp: true,
    supportsPlanMode: true,
    supportsAskUser: true,
    supportsSubAgent: true,
    supportsNativeResume: false,
    supportsFileSnapshotRewind: false,
    supportsPartialStreaming: false,
    supportsBudgetStopThreshold: false,
    supportsInProcessToolScheduling: true,
  },
  pi: {
    supportsTools: true,
    supportsMcp: true,
    supportsPlanMode: true,
    supportsAskUser: true,
    supportsSubAgent: true,
    supportsNativeResume: false,
    supportsFileSnapshotRewind: false,
    supportsPartialStreaming: true,
    supportsBudgetStopThreshold: false,
    supportsInProcessToolScheduling: true,
  },
  'ai-sdk': {
    supportsTools: true,
    supportsMcp: true,
    supportsPlanMode: true,
    supportsAskUser: true,
    supportsSubAgent: true,
    supportsNativeResume: false,
    supportsFileSnapshotRewind: false,
    supportsPartialStreaming: true,
    // Pilot 单次费用停止由受控请求出口在发送前强制（证据派生 → 预算内预留 → body 核验，否则 HTTP 零发送），
    // 强度高于事后阈值；用户已于 G2 前批准放开（PILOT-20260928-56）。
    supportsBudgetStopThreshold: true,
    supportsInProcessToolScheduling: true,
  },
}

/** 当前内置 runtime 的 fork / rewind 语义，供 UI 和服务端 API 明确展示能力差异 */
export const AGENT_RUNTIME_HISTORY_SEMANTICS: Record<AgentRuntime, AgentRuntimeHistorySemantics> = {
  claude: {
    runtime: 'claude',
    forkMode: 'sdk_snapshot',
    rewindMode: 'sdk_file_snapshot',
    copiesWorkspaceFiles: true,
    restoresFileSnapshot: true,
    usesNativeSessionResume: true,
    description: 'Claude runtime 使用 SDK 原生 session / file-history snapshot；fork 与 rewind 语义最接近完整时间线恢复。',
  },
  proma: {
    runtime: 'proma',
    forkMode: 'jsonl_history_copy',
    rewindMode: 'history_truncate',
    copiesWorkspaceFiles: true,
    restoresFileSnapshot: false,
    usesNativeSessionResume: false,
    description: 'Proma runtime 复制 JSONL 历史与工作区文件；rewind 只截断消息历史，不恢复文件快照。',
  },
  pi: {
    runtime: 'pi',
    forkMode: 'jsonl_history_copy',
    rewindMode: 'history_truncate',
    copiesWorkspaceFiles: true,
    restoresFileSnapshot: false,
    usesNativeSessionResume: false,
    description: 'Pi runtime 使用 JSONL/history replay 语义；当前定位为 SDK 验证 runtime，不提供文件快照级 rewind。',
  },
  'ai-sdk': {
    runtime: 'ai-sdk',
    forkMode: 'jsonl_history_copy',
    rewindMode: 'history_truncate',
    copiesWorkspaceFiles: true,
    restoresFileSnapshot: false,
    usesNativeSessionResume: false,
    description: 'AI SDK runtime 使用 Proma 的 history replay 语义；适合服务端 Web，但不声明 SDK 原生 snapshot restore。',
  },
}

export function getAgentRuntimeHistorySemantics(runtime: AgentRuntime): AgentRuntimeHistorySemantics {
  return AGENT_RUNTIME_HISTORY_SEMANTICS[runtime]
}

/** 判断未知值是否为合法 Agent runtime */
export function isAgentRuntime(value: unknown): value is AgentRuntime {
  return value === 'claude' || value === 'proma' || value === 'pi' || value === 'ai-sdk'
}

/** 归一化 runtime，旧数据或非法值回退到 Claude SDK 路径 */
export function normalizeAgentRuntime(value: unknown): AgentRuntime {
  return isAgentRuntime(value) ? value : DEFAULT_AGENT_RUNTIME
}

// ===== Goal Runtime =====

/** 可持续跟进目标的状态。Goal 独立于聊天消息，便于重启后恢复调度。 */
export type AgentGoalStatus = 'active' | 'waiting' | 'blocked' | 'completed' | 'cancelled'

/** Goal 的下一次唤醒条件。 */
export type AgentGoalWakeTrigger =
  | { type: 'immediate' }
  | { type: 'at'; wakeAt: number }
  | { type: 'user_input' }
  | { type: 'interaction'; requestId: string }
  | { type: 'external_task'; taskId: string }
  | { type: 'file_change'; paths: string[] }

/** 目标检查点附带的可审计证据。 */
export interface AgentGoalEvidence {
  kind: 'test' | 'command' | 'file' | 'tool' | 'user'
  value: string
}

/** 一轮 Agent 执行结束时提交的结构化检查点。 */
export interface AgentGoalCheckpoint {
  outcome: 'continue' | 'waiting' | 'blocked' | 'complete'
  summary: string
  completed: string[]
  evidence: AgentGoalEvidence[]
  nextAction?: string
  wakeTrigger?: AgentGoalWakeTrigger
  blocker?: string
}

/** 主进程在query前观测的请求参数；不包含凭据或正文。 */
export interface AgentGoalPreparedRequest {
  workspaceId?: string
  cwd: string
  runtime: Extract<AgentRuntime, 'proma' | 'pi' | 'ai-sdk'>
  channelId: string
  provider: ProviderType
  /** 实际传给adapter的请求模型，不是Provider确认的模型。 */
  requestedModelId?: string
}

export interface AgentGoalInvocationContext extends AgentGoalPreparedRequest {
  version: 1
  sourcePhase: 'prepared-request'
  goalId: string
  sessionId: string
  runId: string
  preparedAt: number
}

/** 持久化的 Goal 实体；桌面端与服务端使用同一契约。 */
export interface AgentGoal {
  id: string
  sessionId: string
  workspaceId?: string
  channelId?: string
  modelId?: string
  runtime: Extract<AgentRuntime, 'proma' | 'pi' | 'ai-sdk'>
  objective: string
  acceptanceCriteria: string[]
  status: AgentGoalStatus
  checkpoint?: AgentGoalCheckpoint
  /** 完成门禁：存在时 complete 必须经固定基线验证通过。 */
  completionGate?: import('./goal-verification').GoalCompletionGate
  /** 最近一次通过门禁的固定基线回执（仅 passed 写入）。 */
  completionVerification?: import('./goal-verification').PinnedVerifierReceipt
  activeRunId?: string
  /** V04：连续自动续跑计数（持久化）；应用重启后不可绕过续跑上限。 */
  continuationCount?: number
  /** 主进程已接收检查点的调用身份；不代表证据验证通过。 */
  checkpointRunId?: string
  /** 本轮已准备请求的投影；历史保留在Goal事件中，不授予验证信任。 */
  invocationContext?: AgentGoalInvocationContext
  createdAt: number
  updatedAt: number
  version: number
}

/** 显式创建 Goal 的输入。普通消息不得隐式创建 Goal。 */
export interface CreateAgentGoalInput {
  sessionId: string
  workspaceId?: string
  channelId?: string
  modelId?: string
  runtime: Extract<AgentRuntime, 'proma' | 'pi' | 'ai-sdk'>
  objective: string
  acceptanceCriteria?: string[]
  completionGate?: import('./goal-verification').GoalCompletionGate
}

/** UI 控制 Goal 生命周期的输入。 */
export interface UpdateAgentGoalStatusInput {
  goalId: string
  status: Extract<AgentGoalStatus, 'active' | 'waiting' | 'blocked' | 'cancelled'>
}

/** Goal 完成门禁绑定输入：基线省略时由主进程解析为仓库当前 HEAD。 */
export interface BindAgentGoalGateInput {
  goalId: string
  repoRoot: string
  verifierId: string
  baselineCommitSha?: string
}

// ===== Agent 会话管理 =====

/** ContextPacket v1：压缩边界中持久化、可审阅的长期上下文。 */
export interface ContextPacket {
  version: 1
  summary: string
  facts: string[]
  decisions: string[]
  openTasks: string[]
  importantFiles: string[]
  toolState: string[]
}

export interface AgentContextUsageObservation {
  contextTokens: number
  modelId: string
  recordedAt: number
}

/**
 * Agent 会话轻量索引项
 *
 * 存储在 ~/.proma/agent-sessions.json 中，
 * 类似 ConversationMeta，独立存储。
 */
export interface AgentSessionMeta {
  ownerHandoff?: true
  /** IPC按Owner权威用途派生；不作为可写元数据或执行许可。 */
  ownerReadOnly?: boolean
  /** 由 IPC 根据 Owner 规划任务关联派生，仅用于导航。 */
  ownerPlanningProjectId?: string
  /** 会话唯一标识 */
  id: string
  /** 会话标题 */
  title: string
  /** 使用的渠道 ID */
  channelId?: string
  /** 使用的模型 ID */
  modelId?: string
  /** 来源定时任务 ID（该会话由定时任务自动创建/复用时标记） */
  sourceAutomationId?: string
  /** 协作父会话 ID（该会话由父会话委派创建时标记） */
  parentSessionId?: string
  /** 根会话 ID（协作链的起始会话；仅当存在协作父会话时设置） */
  rootSessionId?: string
  /** 来源协作委派 ID */
  sourceDelegationId?: string
  /** 同一次批量委派共享的运行标识。 */
  collaborationRunId?: string
  /** 委派发起时的项目身份，只用于回看范围。 */
  collaborationProjectId?: string
  collaborationObjective?: string
  delegationCompletedAt?: number
  delegationResultSummary?: string
  /** 协作子会话角色 */
  delegationRole?: AgentDelegationRole
  /** 协作子会话状态 */
  delegationStatus?: AgentDelegationStatus
  /** 协作委派深度（父会话 0，子会话 1，孙会话 2…） */
  delegationDepth?: number
  /** 协作子会话任务目标 */
  delegationGoal?: string
  /** 本会话使用的 Agent runtime */
  agentRuntime?: AgentRuntime
  /** 绑定的 Goal id（长生命周期目标） */
  goalId?: string
  /** 会话级可选配额上限（USD）；未绑定 Goal 时也可限制自动化消耗 */
  maxBudgetUsd?: number
  /** 会话已消耗预算（USD） */
  spentBudgetUsd?: number
  /** 最近一次由 Provider 或 SDK 报告的完整输入上下文用量；仅用于下一轮压缩预判。 */
  lastContextUsage?: AgentContextUsageObservation
  /** SDK 内部会话 ID（用于 resume 衔接上下文） */
  sdkSessionId?: string
  /** 所属工作区 ID */
  workspaceId?: string
  /** Typed Context Compiler 会话级开关；显式值优先于工作区默认值。 */
  typedContextCompiler?: boolean
  /**
   * 知识范围模式。
   *
   * - `project`：使用当前 Project 关联的知识库（Project 会话默认）
   * - `explicit`：使用 explicitKnowledgeBaseIds 指定的知识库
   * - `none`：本会话不启用知识检索（缺省，避免静默搜索全部资料）
   *
   * 旧会话没有此字段时按 `none` 处理：知识工具返回未配置提示，
   * 而不是退回“搜索所有 Vault”。
   */
  knowledgeScopeMode?: 'project' | 'explicit' | 'none'
  /** `explicit` 模式下选定的知识库 ID 列表 */
  explicitKnowledgeBaseIds?: string[]
  /** 创建会话时所属 Project ID（用于解析 `project` 模式范围） */
  projectId?: string
  /** 是否置顶 */
  pinned?: boolean
  /** 是否已归档 */
  archived?: boolean
  /** 附加的外部目录路径列表（绝对路径，作为 SDK additionalDirectories 传递） */
  attachedDirectories?: string[]
  /** 附加的外部文件路径列表（绝对路径，发送时以父目录作为 SDK additionalDirectories） */
  attachedFiles?: string[]
  /** 分叉来源：源会话的 Proma 工作目录（SDK session 文件在此目录的项目空间中，首次 resume 后清除） */
  forkSourceDir?: string
  /** 分叉来源：源会话的 SDK session ID（用于 rewind 时读取源会话的 file-history-snapshot 和备份文件） */
  forkSourceSdkSessionId?: string
  /** 回退后的 resume 截断点：下次发消息时传给 SDK resumeSessionAt（消费后清除） */
  resumeAtMessageUuid?: string
  /** 手动标记为工作中 */
  manualWorking?: boolean
  /** 最后一次流式执行是否被用户主动中断 */
  stoppedByUser?: boolean
  /** 该会话当前的权限模式（持久化到磁盘，重启后恢复）。未设置时新会话默认 auto */
  permissionMode?: PromaPermissionMode
  /** 创建时间戳 */
  createdAt: number
  /** 更新时间戳 */
  updatedAt: number
}

/**
 * Agent 持久化消息
 *
 * 存储在 ~/.proma/agent-sessions/{id}.jsonl 中。
 */
export interface AgentMessage {
  /** 消息唯一标识 */
  id: string
  /** 角色 */
  role: 'user' | 'assistant' | 'tool' | 'status'
  /** 消息内容 */
  content: string
  /** 创建时间戳 */
  createdAt: number
  /** 使用的模型 ID（assistant 消息） */
  model?: string
  /** 工具活动数据（agent 事件列表，用于回放工具调用） */
  events?: AgentEvent[]
  /** 错误代码（status 消息，role='status' 时使用） */
  errorCode?: ErrorCode
  /** 错误标题（status 消息） */
  errorTitle?: string
  /** 错误详细信息（status 消息） */
  errorDetails?: string[]
  /** 原始错误消息（status 消息） */
  errorOriginal?: string
  /** 是否可以重试（status 消息） */
  errorCanRetry?: boolean
  /** 错误恢复操作（status 消息） */
  errorActions?: RecoveryAction[]
  /** 耗时（毫秒），assistant 消息从流式开始到完成的时间 */
  durationMs?: number
  /** Token 用量明细（assistant 消息完成时记录） */
  usage?: AgentEventUsage
}

// ===== Agent 消息搜索 =====

/**
 * Agent 会话消息搜索结果
 */
export interface AgentMessageSearchResult {
  /** 会话 ID */
  sessionId: string
  /** 会话标题 */
  sessionTitle: string
  /** 消息 ID */
  messageId: string
  /** 消息角色 */
  role: 'user' | 'assistant' | 'tool' | 'status'
  /** 匹配上下文片段（约 80 字符） */
  snippet: string
  /** snippet 内匹配起始位置 */
  matchStart: number
  /** 匹配长度 */
  matchLength: number
  /** 是否已归档 */
  archived?: boolean
}

/**
 * Agent 会话引用搜索输入
 */
export interface AgentSessionReferenceSearchInput {
  /** 工作区 ID；不传时跨全部工作区搜索（统一命令菜单「引用会话」子页） */
  workspaceId?: string
  /** 搜索关键词，匹配标题或消息内容 */
  query?: string
  /** 排除当前会话，避免引用自己 */
  excludeSessionId?: string
  /** 最大返回数量 */
  limit?: number
}

/**
 * Agent 会话引用搜索结果
 */
export interface AgentSessionReferenceSearchResult {
  /** 会话 ID */
  sessionId: string
  /** 会话标题 */
  title: string
  /** 来源工作区的显示名称；遗留或已删除的工作区可为空 */
  workspaceName?: string
  /** 来源工作区的 URL-safe slug；用于同名工作区消歧 */
  workspaceSlug?: string
  /** 更新时间戳 */
  updatedAt: number
  /** 命中消息片段；标题命中时可为空 */
  snippet?: string
  /** 命中来源 */
  matchSource: 'title' | 'message' | 'recent'
}

// ===== Agent 标题生成输入 =====

/** Agent 标题生成输入 */
export interface AgentGenerateTitleInput {
  /** 用户第一条消息内容 */
  userMessage: string
  assistantReply?: string
  /** 渠道 ID（用于获取 API Key） */
  channelId: string
  /** 模型 ID */
  modelId: string
}

// ===== MCP 服务器配置 =====

/** MCP 传输类型 */
export type McpTransportType = 'stdio' | 'http' | 'sse'

/** MCP 认证类型 */
export type McpServerAuthType = 'none' | 'bearer' | 'oauthAuthorizationCode' | 'oauthClientCredentials'

/** MCP 服务器认证配置 */
export interface McpServerAuthConfig {
  /** 认证类型 */
  type: McpServerAuthType
  /** 静态 Bearer Token（type=bearer 时使用） */
  bearerToken?: string
  /** OAuth client id */
  clientId?: string
  /** OAuth client secret（建议加密存储） */
  clientSecret?: string
  /** 请求的 scope */
  scope?: string
  /** 授权码模式：授权端点 URL */
  authorizationEndpoint?: string
  /** 令牌端点 URL */
  tokenEndpoint?: string
  /** OAuth 资源元数据地址，用于自动发现 */
  resourceMetadataUrl?: string
  /** 授权码模式回调地址 */
  redirectUri?: string
}

/** MCP 服务器条目 */
export interface McpServerEntry {
  type: McpTransportType
  /** stdio: 可执行命令 */
  command?: string
  /** stdio: 命令参数 */
  args?: string[]
  /** stdio: 环境变量 */
  env?: Record<string, string>
  /** http/sse: 服务端 URL */
  url?: string
  /** http/sse: 请求头（静态头，可用于补充认证或自定义头） */
  headers?: Record<string, string>
  /** 认证配置 */
  auth?: McpServerAuthConfig
  /** 启动超时（秒），仅 stdio 类型有效，默认 30 */
  timeout?: number
  /** 是否启用 */
  enabled: boolean
  /** 是否为内置 MCP（不可删除，仅可配置 env） */
  isBuiltin?: boolean
  /** 最后一次测试结果 */
  lastTestResult?: {
    success: boolean
    message: string
    timestamp: number
  }
}

/** 工作区 MCP 配置文件 */
export interface WorkspaceMcpConfig {
  servers: Record<string, McpServerEntry>
}

export type McpConnectionResult =
  | { status: 'connected' }
  | { status: 'authorization_required'; authorizationUrl: string }
  | { status: 'failed'; message: string }

export interface McpAuthResolution {
  workspaceSlug: string
  serverName: string
  error?: string
}

// ===== Skill 元数据 =====

/** 从其他工作区导入的 Skill 来源元数据 */
export interface SkillImportSource {
  sourceWorkspaceSlug: string
  sourceWorkspaceName: string
  importedAt: string        // ISO 8601
  sourceVersion: string     // 导入时源 Skill 的 version，无则 '0.0.0'
}

/** 外部已发表 Skill 的来源类型。 */
export type SkillExternalSourceKind =
  | 'github'          // GitHub repo 或子目录
  | 'skills'          // skills.sh / npx skills registry
  | 'marketplace'     // Claude/Codex marketplace（未解析时保留为 spec）
  | 'raw'             // 直接 SKILL.md URL

/** 外部 skill 来源信息（用于 pinned revision 追踪 + 更新检查）。 */
export interface SkillExternalSource {
  /** GitHub 仓库（owner/repo）；skills/raw 时为空 */
  repo?: string
  /** repo 内子目录（可选） */
  subdir?: string
  /** 抓取时固定的 revision（commit sha 或 tag）；保证可复现 */
  rev: string
  /** 原始 spec（如 skills.sh 名或 URL）用于 human trace */
  originalSpec: string
  /** 来源类型 */
  kind: SkillExternalSourceKind
  importedAt: string
  /** 安装时 SKILL.md 的 SHA-256（漂移/stale 检测用；旧数据可缺省） */
  contentHash?: string
}

/** 工作区 Skill 元数据 */
export interface SkillMeta {
  slug: string
  name: string
  description?: string
  icon?: string
  version?: string
  /** Skill 集市分类，来自 SKILL.md frontmatter。 */
  category?: string
  enabled: boolean
  /** 按能力与使用场景推导的 Skill Set。 */
  skillSet?: string
  /** Skill Set 下按具体能力域归类的二级集合。 */
  skillSubSet?: string
  /** 如果此 Skill 是从其他工作区导入的，则携带来源信息 */
  importSource?: SkillImportSource
  /** 如果此 Skill 是从外部生态导入的（GitHub/skills.sh/…），携带来源信息 */
  externalSource?: SkillExternalSource
  /** 是否有可用更新（源 Skill 版本 > importSource.sourceVersion） */
  hasUpdate?: boolean
}

/** 其他工作区 Skill 分组（导入对话框用） */
export interface OtherWorkspaceSkillsGroup {
  workspaceName: string
  workspaceSlug: string
  skills: SkillMeta[]
}

/** Skills 集市中的一个可安装条目。 */
export interface SkillMarketplaceItem extends SkillMeta {
  id: string
  source: "builtin" | "workspace" | "personal" | "claude"
  sourceWorkspaceSlug?: string
  sourceWorkspaceName?: string
  /** 外部本地来源中 Skill 目录的受限相对路径。 */
  sourceRelativePath?: string
  /** 当前工作区的同 slug Skill 状态。 */
  installStatus: "available" | "installed" | "update_available"
}

/** 团队 Skills 目录：某工作区从别处导入的 Skill 条目（PH2-A） */
export interface TeamSkillUpstream {
  workspaceSlug: string
  workspaceName: string
  imported: ImportedSkillEntry[]
}

export interface ImportedSkillEntry {
  slug: string
  name: string
  version?: string
  enabled: boolean
  importSource: {
    sourceWorkspaceName: string
    importedAt: string
    sourceVersion?: string
  }
  /** 源有更新但本地未同步 */
  hasUpdate: boolean
}

/** 工作区文件共享事件（PH2-A） */
export interface WorkspaceFileEvent {
  id: string
  at: number
  sessionId: string
  memberId?: string
  action: 'write' | 'edit' | 'delete'
  filePath: string
  /** 文件操作时核对过的绝对路径，旧事件可能未记录。 */
  resolvedPath?: string
  workspaceSlug?: string
}

export interface FileEventQuery {
  memberId?: string
  action?: 'write' | 'edit' | 'delete'
  limit?: number
}

/** Todo 事件流（PH2-A） */
export interface TodoEvent {
  id: string
  at: number
  source: 'project' | 'goal'
  action: 'created' | 'updated' | 'completed' | 'deleted' | 'assigned'
  todoId: string
  title: string
  status?: string
  memberId?: string
  assigneeName?: string
  projectId?: string
  dueAt?: number
}

export interface TodoEventQuery {
  memberId?: string
  action?: TodoEvent['action']
  source?: 'project' | 'goal'
  limit?: number
}

/** 团队档案（PH2-A） */
export interface TeamProfile {
  teamName: string
  membersSummary: string
  focusAreas: string
  preferences: string
  updatedAt: number
}

export type TeamProfilePatch = Partial<Pick<TeamProfile, 'teamName' | 'membersSummary' | 'focusAreas' | 'preferences'>>

/** 团队收件箱条目（PH2-C） */
export interface MailboxItem {
  id: string
  kind: 'permission' | 'ask' | 'plan_review' | 'todo' | 'invoke'
  sessionId: string
  memberId?: string
  title: string
  summary: string
  requestId: string
  at: number
}

/** Agent 互调请求（PH2-F） */
export type InvokeRequestStatus = 'open' | 'accepted' | 'done' | 'declined'

export interface AgentInvokeRequest {
  id: string
  fromMemberId: string
  toMemberId: string
  task: string
  status: InvokeRequestStatus
  result?: string
  createdAt: number
  updatedAt: number
}

/** 费用审计（PH2-C） */
export interface CostAuditInput {
  windowMs?: number
  spikeRatio?: number
}

export interface CostAuditReport {
  windowStart: number
  windowEnd: number
  totalCost: number
  totalTokens: number
  previousTotalCost: number
  costChangeRatio: number | null
  byModel: Array<{ modelId: string; costTotal: number }>
  byWorkspace: Array<{ workspaceId: string; costTotal: number }>
  topSessions: Array<{ sessionId: string; costTotal: number }>
  alerts: string[]
  hasAlerts: boolean
}

/** 可复用资产提案（PH2-D） */
export interface AssetProposal {
  type: 'workflow' | 'skill'
  title: string
  description: string
  steps: string[]
  prompt: string
  keyTools: string[]
  sessionId: string
  evidenceSummary: string
}

/** Context Hub / Work Graph 节点（PH2-D） */
export type ContextEntityType = 'run' | 'session' | 'task' | 'file_event' | 'todo_event' | 'calendar' | 'member'

export interface ContextGraphNode {
  type: ContextEntityType
  id: string
  title: string
  detail?: string
}

export interface ContextGraph {
  entity: ContextGraphNode
  related: ContextGraphNode[]
}

/** 凭据统一治理（PH2-D） */
export type CredentialKind = 'channel' | 'feishu_bot' | 'dingtalk_bot' | 'mcp_client_secret' | 'new_media_account'

export interface CredentialEntry {
  kind: CredentialKind
  id: string
  label: string
  hasSecret: boolean
  encrypted: boolean
  source: string
}

export interface CredentialRegistry {
  entries: CredentialEntry[]
  count: number
  riskCount: number
  risks: string[]
  /** 各来源读取/检查失败的可见记录；读取失败绝不能伪装成「无风险」。 */
  sourceErrors: string[]
  /** 本次体检完成时间戳 */
  checkedAt: number
}

/** Skill 目录下的文件/子目录节点（递归树） */
export interface SkillFileNode {
  /** 相对于 Skill 根目录的相对路径，使用 POSIX 分隔符 */
  relativePath: string
  /** 末段名字（用于显示） */
  name: string
  /** 类型：文件 / 目录 */
  type: 'file' | 'directory'
  /** 文件大小（字节）；目录为 undefined */
  size?: number
  /** 是否为文本文件（可在内置编辑器中打开）；目录为 undefined */
  isText?: boolean
  /** 子节点（仅 type=directory 有值，已按目录优先 + 名称排序） */
  children?: SkillFileNode[]
}

/** 读取 Skill 子文件的响应 */
export interface SkillFileContent {
  relativePath: string
  /** 文本内容（仅 isText=true 时存在） */
  content?: string
  /** 是否为文本文件 */
  isText: boolean
  /** 文件大小（字节） */
  size: number
}

/** 工作区能力摘要（MCP + Skill 计数） */
export interface WorkspaceCapabilities {
  mcpServers: Array<{ name: string; enabled: boolean; type: McpTransportType }>
  skills: SkillMeta[]
}

// ===== Agent 发送输入 =====

/**
 * Agent 发送消息的输入参数
 */
export interface AgentSendInput {
  /** 会话 ID */
  sessionId: string
  /** 用户消息内容 */
  userMessage: string
  /**
   * 仅供 runtime 使用的内部提示词；不会作为用户消息展示或写入会话历史。
   * 用于动态工作区上下文、Goal 控制指令等运行时信息。
   */
  runtimeInstruction?: string
  /** 渠道 ID（用于获取 API Key） */
  channelId: string
  /** 模型 ID */
  modelId?: string
  /** 本次发送使用的 Agent runtime，未传时继承会话或默认 Claude */
  agentRuntime?: AgentRuntime
  /** 本次 Runtime 调用的预算停止阈值（USD）；不支持该门禁的 Runtime 必须拒绝执行。 */
  runtimeBudgetLimitUsd?: number
  /** 工作区 ID（用于确定 cwd） */
  workspaceId?: string
  /** 附加的外部目录（绝对路径，传递给 SDK additionalDirectories） */
  additionalDirectories?: string[]
  /** 动态注入的 MCP 服务器（仅在本次会话中生效，如飞书群聊工具） */
  customMcpServers?: Record<string, Record<string, unknown>>
  /** 强制覆盖权限模式（飞书等无 UI 交互场景下强制 'bypassPermissions'） */
  permissionModeOverride?: PromaPermissionMode
  /**
   * 安全研发会话的隔离写入边界：置位后 safe 模式允许 Write/Edit 仅写入会话 cwd
   * （隔离 Git worktree）内的路径；Bash 仍只读、外部资源仍禁。只由无监督研发
   * runner 设置，交互会话不得置位。
   */
  worktreeScopedWrite?: boolean
  /** 用户通过 /skill:xxx 引用的 Skill slug 列表 */
  mentionedSkills?: string[]
  /** 用户通过 #mcp:xxx 引用的 MCP 服务器名称列表 */
  mentionedMcpServers?: string[]
  /** 用户通过会话引用 mention 指定的 Agent 会话 ID 列表 */
  mentionedSessionIds?: string[]
  /** 用户通过 @member:xxx 引用的 AI 员工 memberId 列表 */
  mentionedAgentEmployees?: string[]
  /** Workflow 节点能力上限；主进程据此过滤 MCP、Skill Plugin 和工具调用。 */
  workflowCapabilityPolicy?: import('./workflow').WorkflowCapabilityPolicy
  /** 渲染进程生成的流式开始时间戳，主进程原样回传到 STREAM_COMPLETE，确保竞态保护比较的是同一个值 */
  startedAt?: number
  /** G46 当前页提问：仅传主进程签发的快照引用，不携带网页正文。 */
  sourceSnapshot?: { sessionId: string; snapshotId: string }
  /** 只读纯文本任务禁用全部工具；只能收窄权限，不能替代业务授权。 */
  disableTools?: boolean
  /** 多模态附件（图片 / 文档） */
  attachments?: FileAttachment[]
  /** 本次发送的触发来源：用户 / 定时任务 / 协作子会话 */
  triggeredBy?: 'user' | 'automation' | 'delegation'
  /**
   * 渲染进程预生成的发送队列 ID（用于乐观更新去重）。
   * 会话运行时发送本消息会进入该会话的待发送队列，前端凭此 ID 展示/撤回/插队。
   */
  clientQueueId?: string
}

/** Agent 发送队列状态事件（渲染进程 → 主进程，主进程广播给 UI） */
export interface AgentQueueStateEvent {
  /** 会话 ID */
  sessionId: string
  /** 是否正在执行某条消息 */
  executing: boolean
  /** 待发送队列中排队的消息数（不含当前执行中的那一条） */
  queuedCount: number
}

// ===== Agent 队列消息 =====

/** 流式追加消息的输入参数（Agent 流式中发送新消息） */
export interface AgentQueueMessageInput {
  /** 会话 ID */
  sessionId: string
  /** 用户消息内容 */
  userMessage: string
  /** 前端预生成的 UUID（用于乐观更新去重） */
  uuid?: string
  /**
   * 软中断当前 Agent turn 后再追加消息。
   * true：先调用 SDK query.interrupt() 立即打断正在输出的 turn，再注入消息。
   * false / undefined：排队追加（默认行为，turn 结束后才会被消费）。
   */
  interrupt?: boolean
}

/** 协作子会话任务项（手动并发创建入口） */
export interface CollabDelegationTask {
  /** 子会话标题（可选，缺省用协作：任务） */
  title?: string
  /** 子任务说明（发给子 Agent 的完整任务） */
  task: string
  /** 子任务角色（explore/research/implement/review/custom） */
  role?: 'explore' | 'research' | 'implement' | 'review' | 'custom'
  /** 期望输出格式提示 */
  expectedOutput?: string
}

/** 手动创建协作子会话的输入 */
export interface CreateCollabDelegationsInput {
  /** 父会话 ID */
  parentSessionId: string
  /** 要并行创建的子任务列表 */
  tasks: CollabDelegationTask[]
}

/** 手动创建协作子会话的结果 */
export interface CreateCollabDelegationsResult {
  /** 成功创建的协作子会话 */
  delegations: Array<{ delegationId: string; childSessionId: string; title: string; status: string }>
  /** 创建失败项 */
  failures: Array<{ index: number; title?: string; error: string }>
}

/** 自动拆分子任务后创建协作子会话的输入 */
export interface SplitAndCreateCollabInput {
  /** 父会话 ID */
  parentSessionId: string
  /** 主任务描述（模型会拆成多个子任务） */
  mainTask: string
}

// ===== 会话迁移输入 =====

/**
 * 迁移会话到另一个工作区的输入参数
 */
export interface MoveSessionToWorkspaceInput {
  /** 要迁移的会话 ID */
  sessionId: string
  /** 目标工作区 ID */
  targetWorkspaceId: string
}

/** Fork（分叉）会话输入 */
export interface ForkSessionInput {
  /** Proma 会话 ID */
  sessionId: string
  /** SDK 消息 uuid（截断点，inclusive）。省略时复制全部历史 */
  upToMessageUuid?: string
}

/** 快照回退输入（同一会话内回退到指定点） */
export interface RewindSessionInput {
  /** Proma 会话 ID */
  sessionId: string
  /** 回退到哪条 assistant message（inclusive，截断该消息之后的一切） */
  assistantMessageUuid: string
}

/** 快照回退结果 */
export interface RewindSessionResult {
  /** 截断后剩余的消息数 */
  remainingMessages: number
  /** 文件恢复结果（enableFileCheckpointing 启用时可用） */
  fileRewind?: {
    canRewind: boolean
    error?: string
    filesChanged?: string[]
    insertions?: number
    deletions?: number
  }
}

// ===== 后台任务管理 =====

/**
 * 获取任务输出请求
 */
export interface GetTaskOutputInput {
  /** 任务 ID */
  taskId: string
  /** 是否阻塞等待完成（默认 false） */
  block?: boolean
}

/**
 * 获取任务输出响应
 */
export interface GetTaskOutputResult {
  /** 任务输出内容 */
  output: string
  /** 任务是否已完成 */
  isComplete: boolean
}

/**
 * 停止任务请求
 */
export interface StopTaskInput {
  /** 会话 ID */
  sessionId: string
  /** 任务 ID */
  taskId: string
  /** 任务类型 */
  type: 'agent' | 'shell'
}

// ===== Agent 流式事件载荷 =====

/**
 * Agent 流式事件（主进程 → 渲染进程推送）
 */
export interface AgentStreamEvent {
  /** 会话 ID */
  sessionId: string
  /** 事件数据（新格式） */
  payload: AgentStreamPayload
  /** @deprecated 兼容旧格式，Phase 2 后移除 */
  event?: AgentEvent
}

/**
 * Agent 流式完成事件载荷（主进程 → 渲染进程）
 * 包含已持久化的消息列表，避免异步重新加载的竞态窗口。
 */
export interface AgentStreamCompletePayload {
  sessionId: string
  /** 已持久化的完整消息列表 */
  messages?: AgentMessage[]
  /** 是否由用户手动中止 */
  stoppedByUser?: boolean
  /** 本轮流式开始时间戳（用于区分新旧流，防止旧流的 complete 事件重置新流状态） */
  startedAt?: number
  /** SDK result 消息的 subtype（success / error_max_turns / error_max_budget_usd / error_during_execution 等） */
  resultSubtype?: string
}

// ===== 文件浏览器 =====

/** 文件/目录条目（用于文件浏览器树形视图） */
export interface FileEntry {
  /** 文件/目录名称 */
  name: string
  /** 完整路径 */
  path: string
  /** 是否为目录 */
  isDirectory: boolean
  /** 文件大小（字节）。目录为空 */
  size?: number
  /** 子条目（懒加载，仅目录展开时填充） */
  children?: FileEntry[]
}

/** 文件索引条目（用于 @ 引用搜索） */
export interface FileIndexEntry {
  /** 文件/目录名称 */
  name: string
  /** 相对于工作区的路径 */
  path: string
  /** 条目类型 */
  type: 'file' | 'dir'
  /** 来源：会话文件或工作区文件 */
  source: 'session' | 'workspace'
}

/** 文件搜索结果 */
export interface FileSearchResult {
  entries: FileIndexEntry[]
  total: number
  /** 会话文件条目（来自 session 工作目录） */
  sessionEntries: FileIndexEntry[]
  /** 工作区文件条目（来自 workspace files + 附加目录） */
  workspaceEntries: FileIndexEntry[]
}

// ===== Agent 附件 =====

/** Agent 待发送文件（UI 侧暂存） */
export interface AgentPendingFile {
  id: string
  filename: string
  size: number
  mediaType: string
  /** 图片预览 URL（blob/data URL） */
  previewUrl?: string
  /** 文件原始路径（从侧面板添加时设置，发送时跳过复制直接引用） */
  sourcePath?: string
}

/** Agent 文件保存到 session 的输入 */
export interface AgentSaveFilesInput {
  workspaceSlug: string
  sessionId: string
  files: Array<{ filename: string; data: string }>
}

/** Agent 已保存文件信息 */
export interface AgentSavedFile {
  filename: string
  targetPath: string
  /** 文件大小（字节） */
  size: number
}

/** Agent 文件保存到工作区文件目录的输入 */
export interface AgentSaveWorkspaceFilesInput {
  workspaceSlug: string
  files: Array<{ filename: string; data: string }>
}

/** 附加/分离目录的输入参数 */
export interface AgentAttachDirectoryInput {
  /** 会话 ID */
  sessionId: string
  /** 目录的绝对路径 */
  directoryPath: string
}

/** 附加/分离文件的输入参数 */
export interface AgentAttachFileInput {
  /** 会话 ID */
  sessionId: string
  /** 文件的绝对路径 */
  filePath: string
}

/** 工作区级附加/分离目录的输入参数 */
export interface WorkspaceAttachDirectoryInput {
  /** 工作区 slug */
  workspaceSlug: string
  /** 目录的绝对路径 */
  directoryPath: string
}

/** 工作区级附加/分离文件的输入参数 */
export interface WorkspaceAttachFileInput {
  /** 工作区 slug */
  workspaceSlug: string
  /** 文件的绝对路径 */
  filePath: string
}

// ===== AskUserQuestion 交互式问答类型 =====

/** AskUserQuestion 工具的选项定义 */
export interface AskUserQuestionOption {
  /** 选项显示文本 */
  label: string
  /** 选项说明 */
  description?: string
  /** 选项预览内容（聚焦时展示，支持 Markdown） */
  preview?: string
}

/** AskUserQuestion 工具的问题定义 */
export interface AskUserQuestion {
  /** Owner中介使用的稳定问题标识；缺失时回退到问题原文。 */
  id?: string
  /** 问题内容 */
  question: string
  /** 短标签（chip 显示） */
  header?: string
  /** 可选项列表 */
  options: AskUserQuestionOption[]
  /** 是否支持多选 */
  multiSelect?: boolean
}

/** AskUser 请求（主进程 → 渲染进程） */
export interface AskUserRequest {
  /** 请求唯一 ID */
  requestId: string
  /** 会话 ID */
  sessionId: string
  /** 交互类型；系统接管与未知动作核对使用专用安全 UI。 */
  kind?: 'question' | 'computer_use_takeover' | 'unknown_action_resolution'
  /** 问题列表 */
  questions: AskUserQuestion[]
  /** 工具原始输入（用于构建 updatedInput） */
  toolInput: Record<string, unknown>
}

/** AskUser 响应（渲染进程 → 主进程） */
export interface AskUserResponse {
  /** 请求 ID */
  requestId: string
  /** 用户答案（问题文本 → 答案文本，与 SDK 约定一致） */
  answers: Record<string, string>
}

// ===== ExitPlanMode 计划审批类型 =====

/** ExitPlanMode SDK 工具输入中的 allowedPrompts 项 */
export interface ExitPlanAllowedPrompt {
  /** 工具名称（目前仅 "Bash"） */
  tool: 'Bash'
  /** 语义化的操作描述（如 "run tests"、"install dependencies"） */
  prompt: string
}

/** 经主进程校验、可供用户在审批前只读预览的计划文档。 */
export interface ExitPlanDocument {
  filePath: string
  displayName: string
  contentHash: string
}

/** ExitPlanMode 请求（主进程 → 渲染进程） */
export interface ExitPlanModeRequest {
  /** 请求唯一 ID */
  requestId: string
  /** 会话 ID */
  sessionId: string
  /** SDK 工具原始输入 */
  toolInput: Record<string, unknown>
  /** 解析后的 allowedPrompts 列表 */
  allowedPrompts: ExitPlanAllowedPrompt[]
  /** 当前会话 plan 目录内、提交时已固定哈希的 Markdown 文档 */
  planDocument?: ExitPlanDocument
}

/** ExitPlanMode 用户选择行为 */
export type ExitPlanModeAction = 'approve_auto' | 'approve_edit' | 'approve_goal' | 'approve_goal_no_run' | 'deny' | 'feedback'

/** ExitPlanMode 响应（渲染进程 → 主进程） */
export interface ExitPlanModeResponse {
  /** 请求 ID */
  requestId: string
  /** 用户选择的行为 */
  action: ExitPlanModeAction
  /** 用户反馈内容（action 为 feedback 时有值） */
  feedback?: string
  /** Goal 转换结果（action 为 approve_goal 或 approve_goal_no_run 时由主进程填充） */
  goalConversion?: {
    /** 创建的 Goal ID */
    goalId: string
    /** 是否绑定到当前会话 */
    bindSession: boolean
    /** 转换后的权限模式 */
    targetMode: PromaPermissionMode
  }
}

/** Plan → Goal 转换结果 */
export interface PlanToGoalConversion {
  /** 是否适合转换为 Goal */
  suitable: boolean
  /** 转换理由（为什么适合或不适合） */
  reason: string
  /** 建议的 Goal 目标描述（从计划内容提取） */
  suggestedObjective?: string
  /** 建议的验收标准（从 allowedPrompts 生成） */
  suggestedAcceptanceCriteria?: string[]
  /** 建议的初始状态 */
  suggestedStatus?: 'active' | 'waiting'
}

// ===== 权限系统类型 =====

/** 当前 Proma 支持的权限模式，值直接映射 SDK 原生 permissionMode */
export const PROMA_PERMISSION_MODES = ['safe', 'auto', 'bypassPermissions', 'plan'] as const

export type PromaPermissionMode = typeof PROMA_PERMISSION_MODES[number]

export const PROMA_DEFAULT_PERMISSION_MODE: PromaPermissionMode = 'bypassPermissions'

export interface PromaPermissionModeConfig {
  /** 对应 Claude Agent SDK 的 permissionMode */
  sdkMode: PromaPermissionMode
  label: string
  description: string
}

/** Proma 权限模式的单一配置来源 */
export const PROMA_PERMISSION_MODE_CONFIG = {
  safe: {
    sdkMode: 'safe',
    label: '安全模式',
    description: '只放行只读工具与命令，默认拒绝写操作',
  },
  auto: {
    sdkMode: 'auto',
    label: '自动审批',
    description: 'SDK 内置审批器自动判断，危险操作才需确认',
  },
  bypassPermissions: {
    sdkMode: 'bypassPermissions',
    label: '完全自动',
    description: '所有工具调用自动允许',
  },
  plan: {
    sdkMode: 'plan',
    label: '计划模式',
    description: '仅规划不执行，查看工具使用计划',
  },
} as const satisfies Record<PromaPermissionMode, PromaPermissionModeConfig>

/** 权限模式定义顺序（用于循环切换） */
export const PROMA_PERMISSION_MODE_ORDER: readonly PromaPermissionMode[] = PROMA_PERMISSION_MODES

export function isPromaPermissionMode(mode: string): mode is PromaPermissionMode {
  return (PROMA_PERMISSION_MODES as readonly string[]).includes(mode)
}

/** 规范化权限模式：不匹配当前三种模式时统一回到默认自动审批 */
export function migratePermissionMode(mode: string): PromaPermissionMode {
  if (isPromaPermissionMode(mode)) return mode
  return PROMA_DEFAULT_PERMISSION_MODE
}

/** 危险等级 */
export type DangerLevel = 'safe' | 'normal' | 'dangerous'

/** 权限请求（主进程 → 渲染进程） */
export interface PermissionRequest {
  /** 请求唯一 ID */
  requestId: string
  /** Owner命令的敏感动作必须逐次确认，禁止加入任何白名单。 */
  requiresPerActionApproval?: boolean
  /** 会话 ID */
  sessionId: string
  /** 工具名称 */
  toolName: string
  /** 工具输入参数 */
  toolInput: Record<string, unknown>
  /** 操作描述（人类可读，Proma 生成） */
  description: string
  /** 具体命令（Bash 工具时有值��� */
  command?: string
  /** 危险等级 */
  dangerLevel: DangerLevel
  /** SDK 提供的原因说明 */
  decisionReason?: string
  /** SDK 提供的原因分类，如 classifier / safetyCheck / rule */
  decisionReasonType?: string
  /** SDK auto safety check 是否允许交给 classifier 审批 */
  classifierApprovable?: boolean
  /** SDK 提供的工具显示名称，如 "Write" */
  sdkDisplayName?: string
  /** SDK 提供的操作标题，如 "Write to /path/to/file.ts" */
  sdkTitle?: string
  /** SDK 提供的详细描述，如 "Claude wants to write 200 lines to /path/to/file.ts" */
  sdkDescription?: string
  /** 危险级操作未出现在该会话已批准的计划工具中（启发式提示，仅供参考不阻断） */
  offPlanHint?: boolean
}

/** 权限响应（渲染进程 → 主进程） */
export interface PermissionResponse {
  requestId: string
  behavior: 'allow' | 'deny'
  /** 是否记住选择（加入会话白名单） */
  alwaysAllow: boolean
}

// ===== IPC 通道常量 =====

/**
 * Agent 相关 IPC 通道常量
 */
/** 更新会话当前 Project 的输入 */
export interface UpdateAgentSessionProjectInput {
  sessionId: string
  /** 目标 Project id；null/undefined 表示清除项目上下文 */
  projectId?: string | null
}

export const AGENT_IPC_CHANNELS = {
  // 会话管理
  /** 获取会话列表 */
  LIST_SESSIONS: 'agent:list-sessions',
  /** 创建会话 */
  CREATE_SESSION: 'agent:create-session',
  /** 获取会话 SDKMessage（Phase 4 新格式） */
  GET_SDK_MESSAGES: 'agent:get-sdk-messages',
  /** 获取供聊天界面展示的完整历史（递归展开本地压缩归档） */
  GET_SESSION_TRANSCRIPT: 'agent:get-session-transcript',
  /** 更新会话标题 */
  UPDATE_TITLE: 'agent:update-title',
  /** 更新会话当前 Project（同时切换项目知识范围；必须已通过工作空间绑定授权） */
  UPDATE_SESSION_PROJECT: 'agent:update-session-project',
  /** 更新会话 Agent Runtime */
  UPDATE_PROJECT_MODEL: 'agent:update-project-model',
  UPDATE_SESSION_AGENT_RUNTIME: 'agent:update-session-agent-runtime',
  /** 删除会话 */
  DELETE_SESSION: 'agent:delete-session',
  /** 迁移 Chat 对话记录到 Agent 会话 */
  MIGRATE_CHAT_TO_AGENT: 'agent:migrate-chat-to-agent',
  /** 切换会话置顶状态 */
  TOGGLE_PIN: 'agent:toggle-pin',
  /** 切换会话手动工作中状态 */
  TOGGLE_MANUAL_WORKING: 'agent:toggle-manual-working',
  /** 切换会话归档状态 */
  TOGGLE_ARCHIVE: 'agent:toggle-archive',
  /** 搜索会话消息内容 */
  SEARCH_MESSAGES: 'agent:search-messages',
  /** 搜索当前工作区可引用的 Agent 会话 */
  SEARCH_SESSION_REFERENCES: 'agent:search-session-references',
  /** 迁移会话到另一个工作区 */
  MOVE_SESSION_TO_WORKSPACE: 'agent:move-session-to-workspace',
  /** 分叉会话（从指定消息处创建新会话） */
  FORK_SESSION: 'agent:fork-session',
  /** 快照回退（同一会话内回退到指定点，恢复文件 + 截断对话） */
  REWIND_SESSION: 'agent:rewind-session',

  // Goal Runtime
  /** 查询指定会话的 Goal */
  LIST_GOALS: 'agent:list-goals',
  /** 更新 Goal 生命周期状态 */
  BIND_COMPLETION_GATE: 'agent:bind-completion-gate',
  UPDATE_GOAL_STATUS: 'agent:update-goal-status',

  // 工作区管理
  /** 获取工作区列表 */
  LIST_WORKSPACES: 'agent:list-workspaces',
  /** 创建工作区 */
  CREATE_WORKSPACE: 'agent:create-workspace',
  /** 更新工作区 */
  UPDATE_WORKSPACE: 'agent:update-workspace',
  /** 删除工作区 */
  DELETE_WORKSPACE: 'agent:delete-workspace',
  /** 重排工作区顺序 */
  REORDER_WORKSPACES: 'agent:reorder-workspaces',
  /** 切换工作区星标状态 */
  TOGGLE_WORKSPACE_PINNED: 'agent:toggle-workspace-pinned',

  // 标题生成
  /** 生成 Agent 会话标题 */
  GENERATE_TITLE: 'agent:generate-title',

  // 消息发送
  /** 发送消息（触发 Agent 流式响应） */
  SEND_MESSAGE: 'agent:send-message',
  /** 中止 Agent 执行 */
  STOP_AGENT: 'agent:stop',
  /** 读取当前会话的 Web Bridge 状态 */
  GET_WEB_BRIDGE_STATUS: 'agent:get-web-bridge-status',
  /** 关闭当前会话的 Web Bridge */
  STOP_WEB_BRIDGE: 'agent:stop-web-bridge',
  /** 关闭全部受管 Web Bridge 会话（紧急停止） */
  STOP_ALL_WEB_BRIDGES: 'agent:stop-all-web-bridges',
  /** 查询 Computer Use 平台能力 */
  GET_COMPUTER_USE_CAPABILITIES: 'agent:get-computer-use-capabilities',
  /** 查询 Computer Use 系统授权状态 */
  GET_COMPUTER_USE_STATUS: 'agent:get-computer-use-status',
  /** 请求 Computer Use 所需的系统授权 */
  REQUEST_COMPUTER_USE_PERMISSIONS: 'agent:request-computer-use-permissions',
  /** 读取宿主 Computer Use 分档配置（settings.computerUse.{enabled,readOnlyOnly}） */
  GET_COMPUTER_USE_SETTINGS: 'agent:get-computer-use-settings',
  /** 写入宿主 Computer Use 分档配置 */
  SET_COMPUTER_USE_SETTINGS: 'agent:set-computer-use-settings',
  /** 查询本地操作审计 */
  LIST_AUDIT_EVENTS: 'agent:list-audit-events',
  /** 查询所有会话中仍被重试门禁拦截的未知动作摘要 */
  LIST_PENDING_UNKNOWN_ACTIONS: 'agent:list-pending-unknown-actions',
  /** 查询仅含元数据的上下文压缩聚合指标 */
  GET_CONTEXT_COMPACTION_METRICS: 'agent:get-context-compaction-metrics',
  /** 导出筛选后的本地操作审计 */
  EXPORT_AUDIT_EVENTS: 'agent:export-audit-events',
  /** 查询会话的运行 span（瀑布图数据源） */
  LIST_SESSION_SPANS: 'agent:list-session-spans',
  /** 查询本地 Proactive 定时任务 */
  LIST_PROACTIVE_SCHEDULES: 'agent:list-proactive-schedules',
  /** 创建需用户明确确认的本地 Proactive 定时任务 */
  CREATE_PROACTIVE_SCHEDULE: 'agent:create-proactive-schedule',
  /** 编辑已创建的 Proactive 定时任务（不改写运行历史） */
  UPDATE_PROACTIVE_SCHEDULE: 'agent:update-proactive-schedule',
  /** 暂停或恢复 Proactive 定时任务 */
  SET_PROACTIVE_SCHEDULE_ENABLED: 'agent:set-proactive-schedule-enabled',
  /** 删除 Proactive 定时任务 */
  DELETE_PROACTIVE_SCHEDULE: 'agent:delete-proactive-schedule',
  /** 手动运行一次 Proactive 定时任务 */
  RUN_PROACTIVE_SCHEDULE: 'agent:run-proactive-schedule',
  /** 查询 Proactive TaskRun 历史 */
  LIST_PROACTIVE_RUNS: 'agent:list-proactive-runs',

  // 后台任务管理
  /** 获取任务输出 */
  GET_TASK_OUTPUT: 'agent:get-task-output',
  /** 停止任务 */
  STOP_TASK: 'agent:stop-task',

  // 工作区能力（MCP + Skill）
  /** 获取工作区能力摘要 */
  GET_CAPABILITIES: 'agent:get-capabilities',
  /** 获取工作区 MCP 配置 */
  GET_MCP_CONFIG: 'agent:get-mcp-config',
  /** 保存工作区 MCP 配置 */
  SAVE_MCP_CONFIG: 'agent:save-mcp-config',
  /** 测试 MCP 服务器连接 */
  TEST_MCP_SERVER: 'agent:test-mcp-server',
  CONNECT_MCP_SERVER: 'agent:connect-mcp-server',
  /** 获取工作区 Skill 列表 */
  GET_SKILLS: 'agent:get-skills',
  /** 获取工作区 Skills 目录绝对路径 */
  GET_SKILLS_DIR: 'agent:get-skills-dir',
  /** 删除工作区 Skill */
  DELETE_SKILL: 'agent:delete-skill',
  /** 切换单个工作区 Skill 启用/禁用 */
  TOGGLE_SKILL: 'agent:toggle-skill',
  /** 切换整个 Skill Set 的启用/禁用 */
  TOGGLE_SKILL_SET: 'agent:toggle-skill-set',
  /** 获取 Skills 集市目录 */
  GET_SKILL_MARKETPLACE: 'agent:get-skill-marketplace',
  /** 从 Skills 集市安装或更新 Skill */
  INSTALL_MARKETPLACE_SKILL: 'agent:install-marketplace-skill',
  /** 获取其他工作区的 Skill 列表 */
  GET_OTHER_WORKSPACE_SKILLS: 'agent:get-other-workspace-skills',
  /** 从其他工作区导入 Skill 到当前工作区 */
  IMPORT_SKILL_FROM_WORKSPACE: 'agent:import-skill-from-workspace',

  /** Port 外部 skill（GitHub/skills.sh/URL）到工作区（含安全审计） */
  PORT_SKILL: 'agent:port-skill',
  /** 从源工作区同步更新已导入的 Skill */
  UPDATE_SKILL_FROM_SOURCE: 'agent:update-skill-from-source',
  /** 团队 Skills 目录（PH2-A）：汇总所有工作区从别处导入的 Skill */
  LIST_TEAM_SKILL_UPSTREAMS: 'agent:list-team-skill-upstreams',
  /** 团队 Skills 目录：一键同步所有过期导入 */
  SYNC_TEAM_SKILL_UPDATES: 'agent:sync-team-skill-updates',
  /** 工作区文件共享事件流（PH2-A）：列出成员写文件事件 */
  LIST_FILE_EVENTS: 'agent:list-file-events',
  /** Todo 事件流（PH2-A） */
  LIST_TODO_EVENTS: 'agent:list-todo-events',
  /** 团队档案（PH2-A） */
  GET_TEAM_PROFILE: 'agent:get-team-profile',
  UPDATE_TEAM_PROFILE: 'agent:update-team-profile',
  /** 团队收件箱（PH2-C） */
  LIST_MAILBOX: 'agent:list-mailbox',
  COUNT_MAILBOX_PENDING: 'agent:count-mailbox-pending',
  /** 费用审计（PH2-C） */
  RUN_COST_AUDIT: 'agent:run-cost-audit',
  /** Context Hub 工作图（PH2-D） */
  GET_CONTEXT_GRAPH: 'agent:get-context-graph',
  /** 凭据统一治理（PH2-D） */
  LIST_CREDENTIAL_REGISTRY: 'agent:list-credential-registry',
  /** Agent 互调请求（PH2-F） */
  SEND_AGENT_INVOKE: 'agent:send-invoke',
  LIST_AGENT_INVOKES: 'agent:list-invokes',
  RESPOND_AGENT_INVOKE: 'agent:respond-invoke',
  /** 读取 SKILL.md 全文内容 */
  READ_SKILL_CONTENT: 'agent:read-skill-content',
  /** 写入 SKILL.md 全文内容 */
  WRITE_SKILL_CONTENT: 'agent:write-skill-content',
  /** 列出 Skill 目录下的子文件树（不含 SKILL.md） */
  LIST_SKILL_FILES: 'agent:list-skill-files',
  /** 读取 Skill 目录下的子文件内容 */
  READ_SKILL_FILE: 'agent:read-skill-file',
  /** 写入 Skill 目录下的子文件内容 */
  WRITE_SKILL_FILE: 'agent:write-skill-file',
  /** 在 Skill 目录下创建文件或目录 */
  CREATE_SKILL_ENTRY: 'agent:create-skill-entry',
  /** 删除 Skill 目录下的文件或目录 */
  DELETE_SKILL_ENTRY: 'agent:delete-skill-entry',
  /** 重命名/移动 Skill 目录下的文件或目录 */
  RENAME_SKILL_ENTRY: 'agent:rename-skill-entry',

  // 流式事件（主进程 → 渲染进程推送）
  /** Agent 流式事件 */
  STREAM_EVENT: 'agent:stream:event',
  /** Agent 流式完成 */
  STREAM_COMPLETE: 'agent:stream:complete',
  /** Agent 流式错误 */
  STREAM_ERROR: 'agent:stream:error',
  /** MCP OAuth 授权完成通知 */
  MCP_AUTH_RESOLVED: 'agent:mcp-auth-resolved',

  // 附件
  /** 保存文件到 Agent session 工作目录 */
  SAVE_FILES_TO_SESSION: 'agent:save-files-to-session',
  /** 保存文件到工作区文件目录 */
  SAVE_FILES_TO_WORKSPACE: 'agent:save-files-to-workspace',
  /** 获取工作区文件目录路径 */
  GET_WORKSPACE_FILES_PATH: 'agent:get-workspace-files-path',
  /** 打开文件夹选择对话框 */
  OPEN_FOLDER_DIALOG: 'agent:open-folder-dialog',
  /** 附加外部目录到 Agent 会话 */
  ATTACH_DIRECTORY: 'agent:attach-directory',
  /** 移除会话的附加目录 */
  DETACH_DIRECTORY: 'agent:detach-directory',
  /** 附加外部文件到 Agent 会话 */
  ATTACH_FILE: 'agent:attach-file',
  /** 移除会话的附加文件 */
  DETACH_FILE: 'agent:detach-file',
  /** 附加外部目录到工作区（所有会话共享） */
  ATTACH_WORKSPACE_DIRECTORY: 'agent:attach-workspace-directory',
  /** 移除工作区的附加目录 */
  DETACH_WORKSPACE_DIRECTORY: 'agent:detach-workspace-directory',
  /** 附加外部文件到工作区（所有会话共享） */
  ATTACH_WORKSPACE_FILE: 'agent:attach-workspace-file',
  /** 移除工作区的附加文件 */
  DETACH_WORKSPACE_FILE: 'agent:detach-workspace-file',
  /** 获取工作区附加目录列表 */
  GET_WORKSPACE_DIRECTORIES: 'agent:get-workspace-directories',
  /** 获取工作区附加文件列表 */
  GET_WORKSPACE_ATTACHED_FILES: 'agent:get-workspace-attached-files',

  // 文件系统操作
  /** 获取 session 工作路径 */
  GET_SESSION_PATH: 'agent:get-session-path',
  /** 列出目录内容 */
  LIST_DIRECTORY: 'agent:list-directory',
  /** 删除文件/空目录 */
  DELETE_FILE: 'agent:delete-file',
  /** 用系统默认应用打开文件 */
  OPEN_FILE: 'agent:open-file',
  /** 在系统文件管理器中显示文件 */
  SHOW_IN_FOLDER: 'agent:show-in-folder',
  /** 重命名文件/目录 */
  RENAME_FILE: 'agent:rename-file',
  /** 移动文件/目录到目标目录 */
  MOVE_FILE: 'agent:move-file',
  /** 列出附加目录内容（无工作区路径限制） */
  LIST_ATTACHED_DIRECTORY: 'agent:list-attached-directory',
  /** 在文件管理器中显示附加目录文件（无工作区路径限制） */
  SHOW_ATTACHED_IN_FOLDER: 'agent:show-attached-in-folder',
  /** 重命名附加目录文件/目录（无工作区路径限制） */
  RENAME_ATTACHED_FILE: 'agent:rename-attached-file',
  /** 移动附加目录文件/目录（无工作区路径限制） */
  MOVE_ATTACHED_FILE: 'agent:move-attached-file',
  /** 检查路径类型（文件 or 目录），用于拖拽检测 */
  CHECK_PATHS_TYPE: 'agent:check-paths-type',
  /** 读取附加目录文件内容为 base64（限制在已附加目录范围内，用于侧面板添加到聊天） */
  READ_ATTACHED_FILE: 'agent:read-attached-file',
  /** 搜索工作区文件（用于 @ 引用） */
  SEARCH_WORKSPACE_FILES: 'agent:search-workspace-files',
  /** 将文本内容写入临时预览文件并返回绝对路径 */
  WRITE_CLIPBOARD_PREVIEW: 'agent:write-clipboard-preview',

  // 标题自动生成通知（主进程 → 渲染进程推送）
  /** 标题已更新（首次对话完成后自动生成） */
  TITLE_UPDATED: 'agent:title-updated',

  // 工作区配置变化通知（主进程 → 渲染进程推送）
  /** 工作区能力变化（MCP/Skills 文件监听触发） */
  CAPABILITIES_CHANGED: 'agent:capabilities-changed',
  /** 工作区文件变化（session 目录文件监听触发，用于文件浏览器刷新） */
  WORKSPACE_FILES_CHANGED: 'agent:workspace-files-changed',

  // 权限系统
  /** 权限响应（渲染进程 → 主进程） */
  PERMISSION_RESPOND: 'agent:permission:respond',
  /** 热切换指定会话的权限模式（运行中生效，不广播到其他会话） */
  UPDATE_SESSION_PERMISSION_MODE: 'agent:update-session-permission-mode',

  // 协作子会话（手动并发创建，让侧栏父子树面板有内容可展示）
  /** 手动创建多个并行协作子会话（渲染进程 → 主进程） */
  CREATE_COLLAB_DELEGATIONS: 'agent:create-collab-delegations',
  /** 用模型把主任务自动拆成子任务后并行创建协作子会话（渲染进程 → 主进程） */
  SPLIT_AND_CREATE_COLLAB: 'agent:split-and-create-collab',

  // AskUserQuestion 交互式问答
  /** AskUser 响应（渲染进程 → 主进程） */
  ASK_USER_RESPOND: 'agent:ask-user:respond',

  // ExitPlanMode 计划审批
  /** ExitPlanMode 响应（渲染进程 → 主进程） */
  EXIT_PLAN_MODE_RESPOND: 'agent:exit-plan-mode:respond',

  // 队列消息（Agent 运行中排队发送）
  /** 排队发送消息 */
  QUEUE_MESSAGE: 'agent:queue-message',
  /** 取消队列消息 */
  CANCEL_QUEUED_MESSAGE: 'agent:cancel-queued-message',
  /** 提升队列消息为立即发送 */
  PROMOTE_QUEUED_MESSAGE: 'agent:promote-queued-message',
  /** 队列消息状态变更通知（主进程 → 渲染进程推送） */
  QUEUED_MESSAGE_STATUS: 'agent:queued-message-status',

  // 待处理请求恢复（渲染进程重载后查询主进程状态）
  /** 获取所有待处理的交互请求快照 */
  GET_PENDING_REQUESTS: 'agent:get-pending-requests',

  // 跨会话持久化 Allowlist
  /** 获取跨会话持久化 Allowlist */
  GET_ALLOWLIST: 'agent:get-allowlist',
  /** 移除一条跨会话持久化 Allowlist 记录（工具名或命令族） */
  REMOVE_ALLOWLIST_ENTRY: 'agent:remove-allowlist-entry',

  // 评测 / 自演化
  /** 跑一次 Baseline 评测（给定 benchmarkId、渠道） */
  EVAL_RUN_BASELINE: 'agent:eval-run-baseline',
  /** Baseline 运行过程事件（当前 Case 与完成进度） */
  EVAL_PROGRESS: 'agent:eval-progress',
  /** 跑一次 Improve 优化闭环 */
  EVAL_RUN_IMPROVE: 'agent:eval-run-improve',
  /** 采纳写回：给内置 sub-agent 持久化一个 prompt 覆盖 */
  EVAL_ADOPT_PROMPT: 'agent:eval-adopt-prompt',
  /** 清除内置 sub-agent 的持久化覆盖 */
  EVAL_CLEAR_PROMPT: 'agent:eval-clear-prompt',
  /** 列出所有内置 sub-agent 的持久化覆盖 */
  EVAL_LIST_PROMPTS: 'agent:eval-list-prompts',
  /** 列出所有已创建的 Benchmark */
  EVAL_LIST_BENCHMARKS: 'agent:eval-list-benchmarks',
  /** 读取某个 Benchmark 的配置与 scoreboard */
  EVAL_GET_BENCHMARK: 'agent:eval-get-benchmark',
  /** 创建一个 Benchmark（含 Cases） */
  EVAL_CREATE_BENCHMARK: 'agent:eval-create-benchmark',
  /** 列出所有预置 Benchmark 模板 */
  EVAL_LIST_TEMPLATES: 'agent:eval-list-templates',
  /** 从预置模板创建 Benchmark */
  EVAL_CREATE_FROM_TEMPLATE: 'agent:eval-create-from-template',
  /** 估算 Baseline 成本 */
  EVAL_ESTIMATE_BASELINE_COST: 'agent:eval-estimate-baseline-cost',
  /** 估算 Improve 成本 */
  EVAL_ESTIMATE_IMPROVE_COST: 'agent:eval-estimate-improve-cost',
  /** 获取 benchmark 自动评测配置 */
  EVAL_GET_AUTO_SCHEDULE: 'agent:eval-get-auto-schedule',
  /** 更新 benchmark 自动评测配置 */
  EVAL_SET_AUTO_SCHEDULE: 'agent:eval-set-auto-schedule',
  /** 列出所有自动评测配置 */
  EVAL_LIST_AUTO_SCHEDULES: 'agent:eval-list-auto-schedules',
} as const

/**
 * Companion（手机浏览器远程访问）IPC 通道
 */
export const COMPANION_IPC_CHANNELS = {
  /** 生成一次性配对码（设置页触发） */
  GENERATE_PAIRING_CODE: 'companion:generate-pairing-code',
  /** 查询 companion 服务状态（是否运行、端口） */
  GET_STATUS: 'companion:get-status',
} as const

/**
 * 待处理交互请求快照（用于渲染进程重载后恢复状态）
 */
export interface PendingRequestsSnapshot {
  /** 窗口重载时恢复仍在执行的会话指示灯。 */
  executingSessionIds?: string[]
  /** 待处理的权限请求 */
  permissions: PermissionRequest[]
  /** 待处理的 AskUser 请求 */
  askUsers: AskUserRequest[]
  /** 待处理的 ExitPlanMode 请求 */
  exitPlans: ExitPlanModeRequest[]
}
