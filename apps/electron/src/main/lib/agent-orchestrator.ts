import { assertNoOwnerBusinessSession } from './project-owner-task-evidence'
import { assertToolAllowedForSessionPurpose, isOwnerWorkspaceFileActionCandidate } from './project-owner-execution-gates'
import { bindRuntimeSessionIdentity, requireBoundSessionId } from './agent-runtime/runtime-session-identity'
import { assertControlledPermissionChange, isControlledProviderSession } from './controlled-provider-boundary'
import * as projectStore from './project-sqlite-store'
import { assertOwnerCommandRuntimeContext } from './project-owner-execution-start'
import { decideOwnerActionApproval, invalidateOwnerActionApproval, recordOwnerActionApprovalRequest } from './project-owner-action-approval'
/**
 * AgentOrchestrator — Agent 编排层
 *
 * 从 agent-service.ts 提取的核心业务逻辑，负责：
 * - 并发守卫（同一会话不允许并行请求）
 * - 渠道查找 + API Key 解密
 * - 环境变量构建 + SDK 路径解析
 * - 用户/助手消息持久化
 * - 事件流遍历 + 文本累积 + 事件持久化
 * - 错误处理 + 部分内容保存
 * - 自动标题生成
 *
 * 通过 EventBus 分发 AgentEvent，通过 SessionCallbacks 发送控制信号，
 * 完全解耦 Electron IPC，可独立测试（mock Adapter + EventBus）。
 */

import { randomUUID } from 'node:crypto'
import type { AgentGoalRunCallbacks } from './goal-runtime/goal-coordinator'
import { homedir } from 'node:os'
import { join, dirname } from 'node:path'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { app } from 'electron'
import type { AgentSendInput, AgentQueueMessageInput, AgentMessage, AgentGenerateTitleInput, AgentProviderAdapter, AgentSessionMeta, TypedError, RetryAttempt, SDKMessage, SDKAssistantMessage, SDKResultMessage, AgentStreamPayload, RewindSessionResult, SdkBeta, ProviderType, FileAttachment, ForkSessionInput, AgentGoalCheckpoint, AgentGoalPreparedRequest } from '@gravitas/shared'
import {
  PROMA_DEFAULT_PERMISSION_MODE,
  PROMA_PERMISSION_MODE_CONFIG,
  SAFE_TOOLS,
  THINKING_SIGNATURE_ERROR_CODE,
  THINKING_SIGNATURE_ERROR_MESSAGE,
  THINKING_SIGNATURE_ERROR_TITLE,
  getAgentProviderProtocol,
  getAgentRuntimeHistorySemantics,
  getAgentRuntimeLabel,
  isAgentCompatibleProvider,
  normalizeAgentRuntime,
  resolveAgentRuntimeBaseUrl,
  resolveKimiRequiredThinkingProfile,
  isWorkflowToolAllowed,
} from '@gravitas/shared'
import type { PermissionRequest, PromaPermissionMode, AskUserRequest, ExitPlanModeRequest } from '@gravitas/shared'
import type { ClaudeAgentQueryOptions } from './adapters/claude-agent-adapter'
import { getMarketingPluginDir } from './marketing-skills-sync'
import { isPromptTooLongError, isThinkingSignatureError, friendlyErrorMessage, mapSDKErrorToTypedError, extractErrorDetails, shouldKeepChannelOpen } from './adapters/claude-agent-adapter'
import { ProviderAgnosticAgentAdapter, type ProviderAgnosticAgentQueryOptions } from './adapters/provider-agnostic-agent-adapter'
import type { PiAgentQueryOptions } from './adapters/pi-agent-adapter'
import { getAgentSpanSink } from './agent-span-sink'
import { getAgentTrace, runWithAgentTrace } from './agent-trace'
import { isTransientNetworkError } from './error-patterns'
import { isClaudeFamilyModel } from './model-family'
import type { AgentEventBus } from './agent-event-bus'
import type { AgentStopResult } from './agent-headless-runner-registry'
import { decryptApiKey, getChannelById } from './channel-manager'
import { readOwnerPlanningApiKey } from './owner-planning-configuration'
import { getAdapter, fetchTitle, normalizeAnthropicBaseUrlForSdk } from '@gravitas/core'
import { normalizeAgentRuntimeError } from '@gravitas/shared/utils'
import { getFetchFn } from './proxy-fetch'
import { getEffectiveProxyUrl } from './proxy-settings-service'
import { appendSDKMessages, updateAgentSessionMeta, getAgentSessionMeta, getAgentSessionMessages, getAgentSessionSDKMessages, truncateSDKMessages, resolveUserUuidFromSDK, rewindFilesFromSnapshot, rewindProviderAgnosticSession, forkAgentSession as forkAgentSessionInternal } from './agent-session-manager'
import { getAgentWorkspace, getAgentWorkspaceCwd, getWorkspaceMcpConfig, getWorkspaceSkills, getWorkspaceTypedContextCompilerEnabled, ensurePluginManifest, prepareWorkflowSkillPlugin } from './agent-workspace-manager'
import { getWorkspaceSkillsDir } from './config-paths'
import { getAgentWorkspacePath, getAgentSessionWorkspacePath, getSdkConfigDir, getWorkspaceFilesDir, getConfigPathForPrompt } from './config-paths'
import { trackSessionFinished } from './telemetry-tracking'
import { getWorkspaceAttachedDirectories, getWorkspaceAttachedFiles } from './agent-workspace-manager'
import { getRuntimeStatus } from './runtime-init'
import { getSettings } from './settings-service'
import { getContextStoreService } from './context-store-service'
import { resolveCollaborationWorkspaceId } from './agent-collaboration-tools'
import { logInfo, logError } from './file-logger'
import { resolveOwnerPlanningSession, type OwnerPlanningSessionSource } from './project-owner-planning-source'
import type { AISDKAgentQueryOptions } from './adapters/ai-sdk-agent-adapter'
import { buildSystemPrompt, buildDynamicContext, buildBuiltinAgents } from './agent-prompt-builder'
import type { SubAgentInput } from './agent-runtime/types'
import { permissionService } from './agent-permission-service'
import type { PermissionResult, CanUseToolOptions } from './agent-permission-service'
import { askUserService } from './agent-ask-user-service'
import { exitPlanService, type ExitPlanPermissionResult } from './agent-exit-plan-service'
import { getMemoryConfig } from './memory-service'
import { searchMemory, addMemory, formatSearchResult } from './memos-client'
import { validateToolInput } from './agent-tool-input-validator'
import { estimateTokenCount, WRITE_CONTENT_TOKEN_THRESHOLD } from './agent-tool-token-estimator'
import { createElectronRuntimeServices, type RuntimeServices } from './agent-runtime/runtime-services'
import { tokenUsageService } from './token-usage-service'
import { preTickTurn } from './turn-decision-service'
import { resolveRequestedOperation } from './agent-runtime/requested-operation'
import { isTypeSafeSkillShadowAvailable, judgeSkillRoute } from './typesafe-judgment-service'
import { createContextLedgerObserver, type ContextLedgerObserver } from './agent-runtime/context/context-observer'
import type { ContextCompilerMetricEvent } from './agent-runtime/context/context-metrics'
import { isTypedContextCompilerEnabled } from './agent-runtime/context/context-feature-flag'
import { formatSubtaskResultForParent, parseSubtaskResult } from './agent-runtime/context/subtask-result-parser'
import { SubtaskArtifactStore, toStoredSubtaskArtifact } from './agent-runtime/context/subtask-artifact-store'
import { buildSubAgentSpawnPlan } from './agent-runtime/context/subagent-spawn-plan'
import { resolveRuntimeBudgetLimitUsd } from './project-pilot-runtime-budget'

// 静态导入让打包器包含插件管理器，避免 dist 中按源码相对路径 require。
import { collectContributingPrompts as collectPluginPrompts } from './plugin-manager'

// ===== 类型定义 =====

/**
 * 会话控制信号回调
 *
 * 解耦 Electron webContents，使 Orchestrator 可独立测试。
 * agent-service.ts 负责将这些回调绑定到 webContents.send()。
 */
export interface SessionCallbacks {
  /** 仅主窗口的手动发信入口可以消费已批准的原文采集授权。 */
  allowTraceOriginals?: boolean
  /** 发送流式错误 */
  onError: (error: string) => void
  /** 发送流式完成（携带已持久化的消息列表） */
  onComplete: (messages?: AgentMessage[], opts?: { stoppedByUser?: boolean; startedAt?: number; resultSubtype?: string; runtimeResult?: SDKResultMessage }) => void
  /** 发送标题更新 */
  onTitleUpdated: (title: string) => void
  /**
   * Runtime 会话已建立并产出首条消息（adapter 首个事件到达）。
   * 只表示 Runtime 真正开始活动，不证明终态与费用；Pilot 用它写开始回执。
   */
  onRuntimeSessionEstablished?: () => void
  /** 只由主进程Owner dispatcher注入；不接受AgentSendInput/IPC自报。 */
  ownerExecution?: { commandId: string; executionId: string }
}

/** 会话级待发送队列条目（对应 AgentSendInput 的一次排队发送） */
interface QueuedAgentSend {
  /** 前端预生成的队列 ID（乐观更新去重） */
  queueId: string
  /** 待发送输入 */
  input: AgentSendInput
  /** 执行本次发回馈的子回调 */
  callbacks: SessionCallbacks
}

interface ContextMetricBase {
  sessionId: string
  workspaceId?: string
  runtime: ContextCompilerMetricEvent['runtime']
  provider?: string
  modelId?: string
  inputTokenEstimate?: number
}

/** 仅在 TCC 观测启用时包装完成回调；不读取或持久化模型正文。 */
function withContextMetricCallbacks(
  callbacks: SessionCallbacks,
  observer: ContextLedgerObserver,
  metric: ContextMetricBase,
  startedAt: number,
): SessionCallbacks {
  let reportedError = false
  let finished = false
  return {
    ...callbacks,
    onError(error): void {
      reportedError = true
      callbacks.onError(error)
    },
    onComplete(messages, options): void {
      if (!finished) {
        finished = true
        observer.recordMetric({
          version: 1,
          id: randomUUID(),
          stage: 'turn_finished',
          at: new Date().toISOString(),
          ...metric,
          cacheStatus: 'unknown',
          durationMs: Math.max(0, Date.now() - startedAt),
          ...(reportedError ? { failureCode: 'agent_error' } : {}),
        })
      }
      callbacks.onComplete(messages, options)
    },
  }
}

// ===== 工具函数 =====

/**
 * 从 stderr 中提取 API 错误信息
 *
 * 解析类似这样的错误：
 * "401 {\"error\":{\"message\":\"...\"}}"
 * "API error: 400 Bad Request ..."
 */
function extractApiError(stderr: string): { statusCode: number; message: string } | null {
  if (!stderr) return null

  // 模式 1：JSON 错误格式 - "401 {...}"
  const jsonMatch = stderr.match(/(\d{3})\s+(\{[^}]*"error"[^}]*\})/s)
  if (jsonMatch && jsonMatch[1] && jsonMatch[2]) {
    try {
      const statusCode = parseInt(jsonMatch[1])
      const errorObj = JSON.parse(jsonMatch[2])
      const message = errorObj.error?.message || errorObj.message || '未知错误'
      return { statusCode, message }
    } catch {
      // JSON 解析失败，继续尝试其他模式
    }
  }

  // 模式 2：API error 格式 - "API error (attempt X/Y): 401 401 {...}"
  const apiErrorMatch = stderr.match(/API error[^:]*:\s+(\d{3})\s+\d{3}\s+(\{.*?\})/s)
  if (apiErrorMatch && apiErrorMatch[1] && apiErrorMatch[2]) {
    try {
      const statusCode = parseInt(apiErrorMatch[1])
      const errorObj = JSON.parse(apiErrorMatch[2])
      const message = errorObj.error?.message || errorObj.message || '未知错误'
      return { statusCode, message }
    } catch {
      // JSON 解析失败
    }
  }

  // 模式 3：直接的状态码 + 消息
  const simpleMatch = stderr.match(/(\d{3})[:\s]+(.+?)(?:\n|$)/i)
  if (simpleMatch && simpleMatch[1] && simpleMatch[2]) {
    const statusCode = parseInt(simpleMatch[1])
    const message = simpleMatch[2].trim()
    if (statusCode >= 400 && statusCode < 600) {
      return { statusCode, message }
    }
  }

  return null
}

// ===== 自动重试工具函数 =====

/** 可自动重试的 TypedError 错误码 */
const AUTO_RETRYABLE_ERROR_CODES: ReadonlySet<string> = new Set([
  'rate_limited',
  'provider_error',      // overloaded 映射为 provider_error
  'service_error',
  'service_unavailable',
  'network_error',
])

/** 判断 typed_error 事件是否可自动重试 */
function isAutoRetryableTypedError(error: TypedError): boolean {
  return AUTO_RETRYABLE_ERROR_CODES.has(error.code)
}

/** 判断 catch 块中的 API 错误是否可自动重试（HTTP 429 / 5xx / 已知可恢复错误模式 / 瞬时网络错误） */
function isAutoRetryableCatchError(
  apiError: { statusCode: number; message: string } | null,
  rawErrorMessage?: string,
  stderr?: string,
): boolean {
  if (apiError) {
    // 529 是 Anthropic 的过载状态码，通常很快恢复；与 429 / 5xx 一并重试。
    if (apiError.statusCode === 429 || apiError.statusCode >= 500) return true
  }
  // 已知的可恢复错误模式（无 HTTP 状态码但可重试）
  if (rawErrorMessage) {
    if (rawErrorMessage.includes('context_management')) return true
  }
  // 兜底：extractApiError 未识别但 stderr / 错误文本中包含 502 / 529 或 overloaded 关键字时也视为可重试
  // 502 (Bad Gateway) 通常是上游网关瞬时异常，与 529 一样很快自行恢复
  const text = `${rawErrorMessage ?? ''}\n${stderr ?? ''}`
  if (/\b502\b|\b529\b|overloaded/i.test(text)) return true
  // 瞬时网络错误（terminated / ECONNRESET / socket hang up 等）
  if (isTransientNetworkError(rawErrorMessage, stderr)) return true
  return false
}

/**
 * 判断错误是否为 SDK session 不存在（"No conversation found with session ID"）
 *
 * 当 resume 目标 session 已过期或被清理时，SDK 会抛出此错误。
 * 此类错误可通过清除 sdkSessionId 并切换到上下文回填模式来恢复。
 */
function isSessionNotFoundError(errorMessage: string, stderr?: string): boolean {
  const pattern = /No conversation found.*with session/i
  return pattern.test(errorMessage) || (!!stderr && pattern.test(stderr))
}

/** 最大自动重试次数 */
const MAX_AUTO_RETRIES = 25

/** 自动重试累计等待预算（毫秒） */
const MAX_AUTO_RETRY_WAIT_MS = 5 * 60_000

/** 重试单次延迟上限（毫秒） */
const RETRY_MAX_DELAY_MS = 15_000

/**
 * 计算重试延迟（指数退避 + ±20% jitter）
 *
 * 基础序列：1s, 2s, 4s, 8s, 15s, 15s...（cap = 15s）
 * 叠加 ±20% 随机抖动，避免大量 session 同时重试造成惊群。
 * 累计等待会被限制在 5 分钟以内。
 */
function getRetryDelayMs(attempt: number, elapsedRetryDelayMs: number): number {
  const remainingMs = MAX_AUTO_RETRY_WAIT_MS - elapsedRetryDelayMs
  if (remainingMs <= 0) return 0

  const base = Math.min(1000 * Math.pow(2, attempt - 1), RETRY_MAX_DELAY_MS)
  const jitter = base * (Math.random() * 0.4 - 0.2)
  return Math.min(remainingMs, Math.max(0, Math.round(base + jitter)))
}

/**
 * 解析 SDK native CLI binary 路径
 *
 * 0.2.113+ 起 SDK 改为按平台分发 native binary，通过 optionalDependencies 安装到
 * `@anthropic-ai/claude-agent-sdk-{platform}-{arch}` 子包，与主包 `@anthropic-ai/claude-agent-sdk`
 * 同级。binary 名 macOS/Linux 为 `claude`，Windows 为 `claude.exe`。
 *
 * SDK 作为 esbuild external 依赖，require.resolve 可在运行时解析主包入口路径，
 * 再沿父目录 `@anthropic-ai/` 找到同级的平台子包。
 *
 * 多种策略降级：createRequire → 全局 require → cwd/node_modules 手动查找
 * 打包环境下：asar 内的路径需要转换为 asar.unpacked 路径（即便 Proma 当前 `asar: false`
 * 兜底不伤人）。
 */
function resolveSDKCliPath(): string {
  const subpkg = `claude-agent-sdk-${process.platform}-${process.arch}`
  const binaryName = process.platform === 'win32' ? 'claude.exe' : 'claude'
  let binaryPath: string | null = null

  // 策略 1：createRequire（标准 ESM/CJS 互操作）
  try {
    const cjsRequire = createRequire(__filename)
    const sdkEntryPath = cjsRequire.resolve('@anthropic-ai/claude-agent-sdk')
    // sdkEntryPath: .../@anthropic-ai/claude-agent-sdk/sdk.mjs
    // anthropicDir:  .../@anthropic-ai
    const anthropicDir = dirname(dirname(sdkEntryPath))
    binaryPath = join(anthropicDir, subpkg, binaryName)
    console.log(`[Agent 编排] SDK binary 路径 (createRequire): ${binaryPath}`)
  } catch (e) {
    console.warn('[Agent 编排] createRequire 解析 SDK 路径失败:', e)
  }

  // 策略 2：全局 require（esbuild CJS bundle 可能保留）
  if (!binaryPath) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const sdkEntryPath = require.resolve('@anthropic-ai/claude-agent-sdk')
      const anthropicDir = dirname(dirname(sdkEntryPath))
      binaryPath = join(anthropicDir, subpkg, binaryName)
      console.log(`[Agent 编排] SDK binary 路径 (require.resolve): ${binaryPath}`)
    } catch (e) {
      console.warn('[Agent 编排] require.resolve 解析 SDK 路径失败:', e)
    }
  }

  // 策略 3：从当前模块目录手动查找（打包后 __dirname 指向 app/dist/，上一级即 app/）
  // 注意：不使用 process.cwd()，因为打包后的 Electron 应用 cwd 通常是 '/'
  // 或用户主目录，与 app 安装目录无关。
  if (!binaryPath) {
    binaryPath = join(__dirname, '..', 'node_modules', '@anthropic-ai', subpkg, binaryName)
    console.log(`[Agent 编排] SDK binary 路径 (手动): ${binaryPath}`)
  }

  // 打包环境：将 .asar/ 路径转换为 .asar.unpacked/
  if (app.isPackaged && binaryPath.includes('.asar')) {
    binaryPath = binaryPath.replace(/\.asar([/\\])/, '.asar.unpacked$1')
    console.log(`[Agent 编排] 转换为 asar.unpacked 路径: ${binaryPath}`)
  }

  return binaryPath
}

/** 最大回填消息条数 */
const MAX_CONTEXT_MESSAGES = 20

/** 单条工具摘要最大字符数 */
const MAX_TOOL_SUMMARY_LENGTH = 200

/**
 * 从 SDKMessage assistant 消息的 content 中提取工具活动摘要
 *
 * 扫描 tool_use 块，提取工具名称和关键参数，帮助新 SDK 会话理解之前做过什么。
 */
function extractSDKToolSummary(content: Array<{ type: string; name?: string; input?: Record<string, unknown> }>): string {
  const summaries: string[] = []
  for (const block of content) {
    if (block.type === 'tool_use' && block.name) {
      const input = block.input ?? {}
      const keyParam = input.file_path ?? input.command ?? input.path ?? input.query ?? ''
      const paramStr = keyParam ? `: ${String(keyParam).slice(0, 100)}` : ''
      summaries.push(`[tool: ${block.name}${paramStr}]`)
    }
  }
  if (summaries.length === 0) return ''
  const joined = summaries.join(' ')
  return joined.length > MAX_TOOL_SUMMARY_LENGTH
    ? joined.slice(0, MAX_TOOL_SUMMARY_LENGTH) + '...'
    : joined
}

/**
 * 构建带历史上下文的 prompt
 *
 * 当 resume 不可用时，将最近消息拼接为上下文注入 prompt，
 * 让新 SDK 会话保留对话记忆。包含文本内容和工具活动摘要。
 */
function buildContextPrompt(sessionId: string, currentUserMessage: string, sessionHint?: { agentCwd: string }): string {
  const allMessages = getAgentSessionSDKMessages(sessionId)
  if (allMessages.length === 0) return currentUserMessage

  // 排除最后一条（当前用户消息，刚刚才 append 的）
  const history = allMessages.slice(0, -1)
  if (history.length === 0) return currentUserMessage

  const recent = history.slice(-MAX_CONTEXT_MESSAGES)
  const lines = recent
    .filter((m) => (m.type === 'user' || m.type === 'assistant'))
    .map((m) => {
      // 从 SDKMessage 的 message.content 中提取文本
      const content = (m as { message?: { content?: Array<{ type: string; text?: string; name?: string; input?: Record<string, unknown> }> } }).message?.content
      if (!Array.isArray(content)) return null

      const textParts = content
        .filter((b) => b.type === 'text' && b.text)
        .map((b) => b.text!)
      const text = textParts.join('\n')
      if (!text) return null

      let line = `[${m.type}]: ${text}`
      // assistant 消息附带工具活动摘要
      if (m.type === 'assistant') {
        const toolSummary = extractSDKToolSummary(content)
        if (toolSummary) {
          line += `\n  工具活动: ${toolSummary}`
        }
      }
      return line
    })
    .filter(Boolean)

  if (lines.length === 0) return currentUserMessage

  // 注入 session 元信息，便于 Agent 在需要时读取完整历史
  const sessionInfoBlock = sessionHint
    ? `\n<session_info>\nSession ID: ${sessionId}\nSession CWD: ${sessionHint.agentCwd}\nNote: 上方为近期对话摘要。如需更多上下文，可读取 ${getConfigPathForPrompt('agent-sessions', `${sessionId}.jsonl`)} 获取完整历史。\n</session_info>\n`
    : ''

  console.log(`[Agent 编排] buildContextPrompt: 读取 ${allMessages.length} 条消息，注入 ${lines.length} 条历史${sessionHint ? '（含 session 元信息）' : ''}`)
  return `<conversation_history>${sessionInfoBlock}\n${lines.join('\n')}\n</conversation_history>\n\n${currentUserMessage}`
}

/**
 * 构建 Session 恢复 prompt
 *
 * 当 SDK resume 失败（session 过期、thinking signature 不兼容等）时，
 * 注入 <session_recovery> 标签指向当前会话的完整 JSONL 历史文件，
 * 让 Agent 自己读取完整历史后无缝继续工作。
 */
function buildRecoveryPrompt(
  sessionId: string,
  currentUserMessage: string,
  sessionHint: { agentCwd: string },
): string {
  const meta = getAgentSessionMeta(sessionId)
  const title = meta ? escapeContextAttr(meta.title) : sessionId
  const historyPath = getConfigPathForPrompt('agent-sessions', `${sessionId}.jsonl`)

  const recoveryBlock =
    `<session_recovery>\n` +
    `你正在接续一个已有的 Agent 会话（因模型切换等原因需要重新建立连接）。\n` +
    `当前会话的完整历史记录在下方路径中，请先读取它以恢复上下文，然后继续处理用户的最新请求。\n` +
    `<session id="${sessionId}" title="${title}" cwd="${sessionHint.agentCwd}">\n` +
    `History path: ${historyPath}\n` +
    `</session>\n` +
    `</session_recovery>`

  console.log(`[Agent 编排] buildRecoveryPrompt: 注入 session 自引用 → ${historyPath}`)
  return `${recoveryBlock}\n\n${currentUserMessage}`
}

function escapeContextAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function buildReferencedSessionsPrompt(
  currentSessionId: string,
  mentionedSessionIds?: string[],
  workspaceId?: string,
): string {
  const uniqueIds = [...new Set((mentionedSessionIds ?? []).filter(Boolean))]
  if (uniqueIds.length === 0) return ''

  const currentWorkspaceId = workspaceId ?? getAgentSessionMeta(currentSessionId)?.workspaceId
  const sessionBlocks: string[] = []

  for (const referencedSessionId of uniqueIds) {
    if (referencedSessionId === currentSessionId) continue

    const meta = getAgentSessionMeta(referencedSessionId)
    if (!meta || meta.archived) continue
    if (currentWorkspaceId && meta.workspaceId !== currentWorkspaceId) continue

    const title = escapeContextAttr(meta.title)
    const historyPath = getConfigPathForPrompt('agent-sessions', `${referencedSessionId}.jsonl`)
    sessionBlocks.push(
      `<session id="${referencedSessionId}" title="${title}" updatedAt="${meta.updatedAt}">\n` +
      `History path: ${historyPath}\n` +
      '</session>',
    )
  }

  if (sessionBlocks.length === 0) return ''

  return `<referenced_sessions>
用户在消息中明确引用了以下同工作区 Agent 会话。不要假设这些会话的内容；需要上下文时，请先读取对应的 History path，再基于读取结果继续完成任务。\n${sessionBlocks.join('\n\n')}\n</referenced_sessions>`
}

/**
 * 为用户 @member:agent-<id> 引用的 AI 员工构造提示块。
 * 带出员工姓名/角色/描述，并提示可用 InvokeAgent 工具把任务发给对方。
 */
function buildMentionedAgentsPrompt(mentionedAgentEmployees?: string[]): string {
  const uniqueIds = [...new Set((mentionedAgentEmployees ?? []).filter(Boolean))]
  if (uniqueIds.length === 0) return ''

  let employees: Array<{ id: string; name: string; role?: string; description?: string }> = []
  try {
    // 懒加载避免 electron 环境缺失（单测）下崩溃。
    const { listAgentEmployees } = require('./agent-employee-service')
    employees = listAgentEmployees() as Array<{ id: string; name: string; role?: string; description?: string }>
  } catch {
    employees = []
  }

  const lines: string[] = ['用户在消息中明确 @ 引用了以下 AI 员工（你自己的同事）。当你需要把子任务/确认请求交给某个员工时，请使用 InvokeAgent 工具，并以对应成员 ID（memberId）作为 toMemberId：']
  for (const memberId of uniqueIds) {
    const employeeId = memberId.startsWith('agent-') ? memberId.slice('agent-'.length) : memberId
    const emp = employees.find((e) => e.id === employeeId)
    const name = emp?.name ?? memberId
    const role = emp?.role ? ` [${emp.role}]` : ''
    const desc = emp?.description ? `\n  描述: ${emp.description}` : ''
    lines.push(`- ${name}${role}（memberId: ${memberId}）${desc}`)
  }
  return `<mentioned_agent_employees>\n${lines.join('\n')}\n</mentioned_agent_employees>`
}

/** 标题生成 Prompt */
const TITLE_PROMPT = '根据用户的第一条消息，生成一个简短的对话标题（10字以内）。只输出标题，不要有任何其他内容、标点符号或引号。\n\n用户消息：'

/** 标题最大长度 */
const MAX_TITLE_LENGTH = 20

/** 默认会话标题（用于判断是否需要自动生成） */
const DEFAULT_SESSION_TITLE = '新 Agent 会话'

/** 默认模型 ID */
const DEFAULT_MODEL_ID = 'claude-sonnet-4-6'

/**
 * 判断模型是否支持 1M context window beta（context-1m-2025-08-07）
 * 当前支持：Claude Sonnet 4 / 4.5 / 4.6、Opus 4.6 / 4.7、DeepSeek V4 系列
 * 参考：https://docs.anthropic.com/en/docs/build-with-claude/context-windows
 */
function supports1MContext(modelId: string): boolean {
  const m = modelId.toLowerCase()
  if (m.includes('haiku')) return false
  // Claude: Sonnet 4+ 与 Opus 4.6+ 都支持
  if (m.includes('claude')) {
    if (m.includes('sonnet-4')) return true
    if (m.includes('opus-4-6') || m.includes('opus-4-7')) return true
    return false
  }
  // DeepSeek V4 系列（deepseek-v4-pro、deepseek-v4-flash）
  if (m.includes('deepseek-v4')) return true
  return false
}

/**
 * 聚合一次 SDK 调用涉及的所有附加目录（去重，保持插入顺序）。
 *
 * 发消息（sendMessage）和回退恢复文件（rewindSession）必须使用同一份聚合结果，
 * 否则 SDK 写入 file-history-snapshot 时使用的目录范围，与回退时校验路径越界的目录范围不一致，
 * 会导致 attachedDirectories 内的文件在回退时被静默跳过（"会话回退、代码不回退"）。
 *
 * 来源：
 *   1. extraDirs：调用方传入的临时附加目录（例如 sendMessage 时用户当次提交的目录）
 *   2. 会话级 attachedDirectories + attachedFiles 的父目录
 *   3. 工作区级 attachedDirectories + attachedFiles 的父目录
 *   4. 工作区文件目录 workspace-files/
 */
function collectAttachedDirectories(params: {
  sessionMeta?: AgentSessionMeta
  workspaceSlug?: string
  extraDirs?: string[]
}): string[] {
  const { sessionMeta, workspaceSlug, extraDirs } = params
  const result: string[] = []
  const push = (dir: string | undefined | null) => {
    if (!dir) return
    if (!result.includes(dir)) result.push(dir)
  }

  for (const d of extraDirs ?? []) push(d)
  for (const d of sessionMeta?.attachedDirectories ?? []) push(d)
  for (const file of sessionMeta?.attachedFiles ?? []) push(dirname(file))

  if (workspaceSlug) {
    for (const d of getWorkspaceAttachedDirectories(workspaceSlug)) push(d)
    for (const f of getWorkspaceAttachedFiles(workspaceSlug)) push(dirname(f))
    push(getWorkspaceFilesDir(workspaceSlug))
  }

  return result
}

// ===== AgentOrchestrator =====

export class AgentOrchestrator {
  private adapter: AgentProviderAdapter
  private eventBus: AgentEventBus
  private runtimeServices: RuntimeServices
  /** 活跃执行会话（sessionId → runGeneration），同一会话同时只允许一个执行 */
  private activeSessions = new Map<string, number>()

  /** 内部槽位所有权不采用客户端时间戳，防相同startedAt的旧finally/回调命中新run。 */
  private readonly activeRunTokens = new Map<string, symbol>()

  /** 会话级待发送队列条目（sessionId → FIFO 排队） */
  private sessionSendQueue = new Map<string, QueuedAgentSend[]>()

  /** 队列消息本地记录（sessionId → UUID 集合，用于防重） */
  private queuedMessageUuids = new Map<string, Set<string>>()

  /** 被用户手动中止的会话集合（在 stop 中标记，catch block 中消费） */
  private stoppedBySessions = new Set<string>()

  /** 运行中会话的当前权限模式（支持运行时动态切换） */
  private sessionPermissionModes = new Map<string, PromaPermissionMode>()

  constructor(
    adapter: AgentProviderAdapter,
    eventBus: AgentEventBus,
    runtimeServices?: RuntimeServices,
    private readonly captureGoalRun?: (sessionId: string) => AgentGoalRunCallbacks | undefined,
  ) {
    this.adapter = adapter
    this.eventBus = eventBus
    this.runtimeServices = runtimeServices ?? createElectronRuntimeServices(eventBus)
    this.eventBus.use(tokenUsageService.middleware)
    tokenUsageService.start()
  }

  /**
   * Proma Provider-Agnostic Runtime 分支
   *
   * 已支持：多轮历史、错误重试/降级、多模态附件、MCP 工具、Plan 模式、权限回调。
   */
  private async runProviderAgnosticAgent(options: {
    sessionId: string
    agentRuntime?: 'proma' | 'ai-sdk'
    channelId: string
    workspaceId?: string
    userMessage: string
    /** 仅发送给模型的增强提示词；用户消息仍以 userMessage 原文持久化。 */
    prompt?: string
    modelId?: string
    provider: ProviderType
    adapterProvider?: ProviderType
    apiKey: string
    baseUrl: string
    callbacks: SessionCallbacks
    startedAt?: number
    permissionMode?: PromaPermissionMode
    /** 安全研发隔离写入边界：仅由无监督研发 runner 置位，safe 模式下放行 worktree 内 Write/Edit */
    worktreeScopedWrite?: boolean
    attachments?: FileAttachment[]
    triggeredBy?: 'user' | 'automation' | 'delegation'
    isDelegationSession?: boolean
    /** 用户通过命令菜单/引用面板显式选择的 Skill slug 列表 */
    skillMentions?: string[]
    requestedOperation?: 'compact'
    onGoalCheckpoint?: (checkpoint: AgentGoalCheckpoint) => Promise<void>
    prepareGoalRun?: (request: AgentGoalPreparedRequest) => Promise<void>
    assertRunOwner?: () => void
    disableTools?: boolean
  }): Promise<void> {
    const { sessionId, agentRuntime = 'proma', channelId, workspaceId, userMessage, prompt = userMessage, modelId, provider, adapterProvider, apiKey, baseUrl, callbacks, startedAt, permissionMode, worktreeScopedWrite, attachments, triggeredBy, isDelegationSession, skillMentions, requestedOperation, onGoalCheckpoint, prepareGoalRun, assertRunOwner, disableTools } = options
    let userMessageUuid = ''

    logInfo(sessionId, `[${agentRuntime} runtime] 会话开始 模型=${modelId ?? '-'} 渠道=${channelId} 触发=${triggeredBy ?? 'user'} 委派=${isDelegationSession ?? false}`)

    try {
      const runtimeServices = this.runtimeServices
      const runtimeWorkspace = runtimeServices.workspaces.resolveWorkspaceContext({ workspaceId, sessionId })
      const agentCwd = runtimeWorkspace.cwd
      const workspaceSlug = runtimeWorkspace.workspaceSlug ?? ''
      const ownerExecution = Boolean(callbacks.ownerExecution)
      const ownerActionIdentity = callbacks.ownerExecution
        ? { ...callbacks.ownerExecution, sessionId }
        : undefined
      const mcpServerConfigs = ownerExecution || disableTools ? {} : runtimeWorkspace.mcpServers

      console.log(`[Agent Runtime] 启动 ${agentRuntime} runtime — provider: ${provider}, adapter=${adapterProvider ?? provider}, model: ${modelId}, cwd: ${agentCwd}`)

      // 加载历史消息（阶段 2），排除最后一条当前用户消息
      const allHistory = runtimeServices.sessions.getHistoryMessages(sessionId)
      const historyMessages = !disableTools && allHistory.length > 0 ? allHistory.slice(0, -1) : []
      console.log(`[Agent Runtime] 加载历史消息：${historyMessages.length} 条`)

      // 仅持久化真实用户输入。Goal 自动续跑等内部 prompt 只供模型消费，不能生成空白或
      // 含控制指令的用户气泡。
      if (userMessage) {
        userMessageUuid = randomUUID()
        const userSDKMsg: SDKMessage = {
          type: 'user',
          message: { content: [{ type: 'text', text: userMessage }] },
          parent_tool_use_id: null,
          uuid: userMessageUuid,
          _createdAt: Date.now(),
          _attachments: attachments,
        } as unknown as SDKMessage
        runtimeServices.sessions.appendMessages(sessionId, [userSDKMsg])
        getAgentTrace(sessionId)?.userMessage(userMessageUuid, userMessage)
        if (triggeredBy === 'delegation') {
          runtimeServices.events.emit(sessionId, { kind: 'sdk_message', message: userSDKMsg, runStartedAt: startedAt })
        }
      }

      // 创建权限检查回调，复用 AgentPermissionService 的 auto/ask/safe 逻辑
      const canUseTool = permissionService.createCanUseTool(
        sessionId,
        (request: PermissionRequest) => {
          runtimeServices.events.emit(sessionId, { kind: 'proma_event', event: { type: 'permission_request', request } } as AgentStreamPayload)
        },
        (sid, toolInput, signal, sendAskUser) => askUserService.handleAskUserQuestion(sid, toolInput, signal, sendAskUser),
        (request: AskUserRequest) => {
          runtimeServices.events.emit(sessionId, { kind: 'proma_event', event: { type: 'ask_user_request', request } } as AgentStreamPayload)
        },
        () => permissionMode ?? PROMA_DEFAULT_PERMISSION_MODE,
        ownerActionIdentity ? {
          onRequest: (request) => {
            assertOwnerCommandRuntimeContext(ownerActionIdentity.executionId, ownerActionIdentity.commandId, sessionId, true)
            recordOwnerActionApprovalRequest(ownerActionIdentity, request)
          },
          onDecision: (request, behavior) => {
            decideOwnerActionApproval(request, behavior, ownerActionIdentity)
          },
          onCancel: (request, expired) => invalidateOwnerActionApproval(request.requestId, expired),
        } : undefined,
      )

      // 内置 collaboration 协作子会话工具：workspaceId 为空时 fallback 默认/最近工作区；子会话自身不再注入
      const collabWorkspaceId = resolveCollaborationWorkspaceId(workspaceId)
      // 将最终有效模型回写会话元数据，保证协作子会话能继承到模型（缺失会导致子任务无法运行）
      if (modelId) {
        try {
          const currentMeta = getAgentSessionMeta(sessionId)
          if (currentMeta && currentMeta.modelId !== modelId) {
            updateAgentSessionMeta(sessionId, { modelId })
          }
        } catch (err) {
          console.warn('[Agent Runtime] 回写会话 modelId 失败:', err)
        }
      }
      const collabExtraTools = !disableTools && !ownerExecution && collabWorkspaceId && !isDelegationSession
        ? await import('./agent-collaboration-tools').then((m) => {
            console.log('[AgentOrchestrator] collaboration 工具已注入:', { sessionId, workspaceId, collabWs: collabWorkspaceId, isDelegationSession })
            return m.buildRuntimeCollaborationTools({
              sessionId,
              channelId,
              modelId: modelId || undefined,
              workspaceId: collabWorkspaceId,
              permissionMode: permissionMode ?? PROMA_DEFAULT_PERMISSION_MODE,
              agentRuntime,
              triggeredBy,
            })
          })
        : undefined

      const queryOptions: ProviderAgnosticAgentQueryOptions = {
        sessionId,
        agentRuntime,
        prompt,
        model: modelId,
        provider,
        adapterProvider,
        apiKey,
        baseUrl,
        cwd: agentCwd,
        systemPrompt: undefined,
        historyMessages,
        attachments,
        permissionMode: permissionMode ?? PROMA_DEFAULT_PERMISSION_MODE,
        disableTools,
        ...(ownerExecution ? { ownerActionApproval: true } : {}),
        worktreeScopedWrite: worktreeScopedWrite === true,
        mcpServers: mcpServerConfigs,
        workspaceSlug,
        skillMentions,
        requestedOperation,
        onMcpAuthRequired: (request) => {
          runtimeServices.events.emit(sessionId, {
            kind: 'proma_event',
            event: { type: 'mcp_auth_required', ...request },
          } as AgentStreamPayload)
        },
        canUseTool: async (toolName: string, input: Record<string, unknown>, signal: AbortSignal) => {
          const ownerApprovalCandidate = Boolean(ownerActionIdentity && isOwnerWorkspaceFileActionCandidate(sessionId, toolName, input))
          if (!ownerApprovalCandidate) assertNoOwnerBusinessSession(sessionId)
          if (ownerActionIdentity) assertOwnerCommandRuntimeContext(ownerActionIdentity.executionId, ownerActionIdentity.commandId, sessionId, true)
          const result = await canUseTool(toolName, input, {
            signal,
            toolUseID: `tool-${Date.now()}`,
          })
          if (!ownerApprovalCandidate) assertNoOwnerBusinessSession(sessionId)
          if (ownerActionIdentity) assertOwnerCommandRuntimeContext(ownerActionIdentity.executionId, ownerActionIdentity.commandId, sessionId, true)
          return { allowed: result.behavior === 'allow', message: result.behavior === 'deny' ? result.message : undefined }
        },
        onEnterPlanMode: () => {
          runtimeServices.events.emit(sessionId, { kind: 'proma_event', event: { type: 'enter_plan_mode', sessionId } } as AgentStreamPayload)
        },
        onExitPlanMode: async (
          input: Record<string, unknown>,
          signal: AbortSignal,
        ): Promise<{ behavior: 'allow'; targetMode?: PromaPermissionMode } | { behavior: 'deny'; message: string }> => {
          const result = await exitPlanService.handleExitPlanMode(
            sessionId,
            input,
            signal,
            (request: ExitPlanModeRequest) => {
              runtimeServices.events.emit(sessionId, { kind: 'proma_event', event: { type: 'exit_plan_mode_request', request } } as AgentStreamPayload)
            },
            { planDirectory: join(agentCwd, '.context', 'plan') },
          )
          if (result.behavior === 'allow' && 'targetMode' in result && result.targetMode) {
            this.sessionPermissionModes.set(sessionId, result.targetMode)
          }
          return result as { behavior: 'allow'; targetMode?: PromaPermissionMode } | { behavior: 'deny'; message: string }
        },
        onAskUser: async (
          input: Record<string, unknown>,
          signal: AbortSignal,
        ): Promise<{ behavior: 'allow'; answers: Record<string, string> } | { behavior: 'deny'; message: string }> => {
          const result = await askUserService.handleAskUserQuestion(
            sessionId,
            input,
            signal,
            (request: AskUserRequest) => {
              runtimeServices.events.emit(sessionId, { kind: 'proma_event', event: { type: 'ask_user_request', request } } as AgentStreamPayload)
            },
          )
          if (result.behavior === 'deny') {
            return { behavior: 'deny', message: result.message }
          }
          const answers = (result.updatedInput?.answers as Record<string, string>) ?? {}
          return { behavior: 'allow', answers }
        },
        runSubAgent: async (input: SubAgentInput): Promise<string> => {
          return this.runProviderAgnosticSubAgent(sessionId, {
            provider,
            adapterProvider,
            apiKey,
            baseUrl,
            model: modelId,
            cwd: agentCwd,
            mcpServers: mcpServerConfigs,
            permissionMode: permissionMode ?? PROMA_DEFAULT_PERMISSION_MODE,
          }, input)
        },
        onAgentEvent: (event) => {
          runtimeServices.events.emit(sessionId, { kind: 'agent_event', event } as AgentStreamPayload)
        },
        onGoalCheckpoint,
        // 内置 collaboration 协作子会话工具：workspaceId 为空时 fallback 默认/最近工作区
        extraTools: collabExtraTools,
      }

      await prepareGoalRun?.({
        workspaceId: runtimeWorkspace.workspace?.id, cwd: agentCwd,
        runtime: agentRuntime, channelId, provider, requestedModelId: queryOptions.model,
      })
      assertRunOwner?.()
      assertNoOwnerBusinessSession(sessionId)
      const iterable = this.adapter.query(queryOptions)
      const accumulatedMessages: SDKMessage[] = []
      let runtimeEstablished = false

      for await (const msg of iterable) {
        if (!runtimeEstablished) {
          runtimeEstablished = true
          callbacks.onRuntimeSessionEstablished?.()
        }
        accumulatedMessages.push(msg)
        runtimeServices.events.emit(sessionId, { kind: 'sdk_message', message: msg } as AgentStreamPayload)

        // 自动标题生成（第一条 assistant 文本消息）
        if (msg.type === 'assistant' && !this.hasTitle(sessionId)) {
          const text = this.extractTextFromSDKMessage(msg as SDKAssistantMessage)
          if (text) {
            this.generateTitleAsync(sessionId, userMessage, channelId, modelId, callbacks)
          }
        }
      }

      // 持久化所有消息
      if (accumulatedMessages.length > 0) {
        runtimeServices.sessions.appendMessages(sessionId, accumulatedMessages)
      }

      const durationMs = startedAt ? Date.now() - startedAt : 0
      logInfo(sessionId, `[${agentRuntime} runtime] 会话完成 模型=${modelId ?? '-'} 耗时=${durationMs}ms 消息=${accumulatedMessages.length}`)
      trackSessionFinished(sessionId, durationMs, { runtime: agentRuntime })
      // 某些 Provider 会将 abort 收敛为正常返回；完成终态仍以已接受的停止事实为准。
      const stoppedByUser = this.stoppedBySessions.delete(sessionId)
      if (stoppedByUser) {
        try { updateAgentSessionMeta(sessionId, { stoppedByUser: true }) } catch { /* 会话可能已删除 */ }
      }
      callbacks.onComplete(accumulatedMessages as unknown as AgentMessage[], {
        startedAt,
        stoppedByUser,
        runtimeResult: [...accumulatedMessages].reverse().find((message): message is SDKResultMessage => message.type === 'result'),
      })
    } catch (error) {
      // 只有已接受停止导致的 AbortError 才是预期取消；准备阶段的失效等错误仍必须向上抛出。
      const message = error instanceof Error ? error.message : String(error)
      const wasStoppedByUser = this.stoppedBySessions.has(sessionId)
        && ((error instanceof Error && error.name === 'AbortError') || message.includes('中止') || message.includes('aborted'))
      if (wasStoppedByUser) {
        this.stoppedBySessions.delete(sessionId)
        try { updateAgentSessionMeta(sessionId, { stoppedByUser: true }) } catch { /* 会话可能已删除 */ }
        callbacks.onComplete(getAgentSessionMessages(sessionId), { stoppedByUser: true, startedAt })
        return
      }
      const durationMs = startedAt ? Date.now() - startedAt : 0
      logError(sessionId, `[${agentRuntime} runtime] 运行失败 模型=${modelId ?? '-'} 耗时=${durationMs}ms 错误=${message.slice(0, 300)}`)
      trackSessionFinished(sessionId, durationMs, { runtime: agentRuntime, failed: true })
      console.error('[Agent Runtime] Proma runtime 运行失败:', error)

      // 用户主动中止时不走降级，直接向上抛出让外层处理
      if (message.includes('中止') || message.includes('aborted')) {
        throw error
      }

      if (userMessageUuid) {
        try {
          this.runtimeServices.sessions.truncateMessages(sessionId, userMessageUuid)
        } catch (truncateError) {
          console.error('[Agent Runtime] 运行失败后截断 Proma runtime 用户消息失败:', truncateError)
        }
      }
      if (agentRuntime !== 'ai-sdk') {
        this.runtimeServices.events.emit(sessionId, {
          kind: 'agent_event',
          event: {
            type: 'typed_error',
            error: normalizeAgentRuntimeError({
              runtime: agentRuntime,
              provider,
              model: modelId,
              error,
            }),
          },
        } as AgentStreamPayload)
      }
      throw error
    }
  }

  /**
   * Pi Agent SDK runtime 分支。
   *
   * v1 复用 Proma 的会话持久化和事件管线，Pi 只负责模型调用与只读 agent loop。
   * MCP、AskUser、权限桥接后续单独接入，避免第一版绕过现有权限系统。
   */
  private async runPiAgent(options: {
    sessionId: string
    channelId: string
    workspaceId?: string
    userMessage: string
    /** 仅发送给模型的增强提示词；用户消息仍以 userMessage 原文持久化。 */
    prompt?: string
    modelId?: string
    provider: ProviderType
    apiKey: string
    baseUrl: string
    callbacks: SessionCallbacks
    startedAt?: number
    permissionMode?: PromaPermissionMode
    attachments?: FileAttachment[]
    triggeredBy?: 'user' | 'automation' | 'delegation'
    isDelegationSession?: boolean
    /** 用户通过命令菜单/引用面板显式选择的 Skill slug 列表 */
    skillMentions?: string[]
    requestedOperation?: 'compact'
    onGoalCheckpoint?: (checkpoint: AgentGoalCheckpoint) => Promise<void>
    prepareGoalRun?: (request: AgentGoalPreparedRequest) => Promise<void>
    assertRunOwner?: () => void
    runtimeBudgetLimitUsd?: number
    disableTools?: boolean
  }): Promise<void> {
    const { sessionId, channelId, workspaceId, userMessage, prompt = userMessage, modelId, provider, apiKey, baseUrl, callbacks, startedAt, permissionMode, attachments, triggeredBy, isDelegationSession, skillMentions, requestedOperation, runtimeBudgetLimitUsd, onGoalCheckpoint, prepareGoalRun, assertRunOwner, disableTools } = options
    let userMessageUuid = ''
    let currentUserMessage: SDKMessage | undefined

    logInfo(sessionId, `[Pi Runtime] 会话开始 模型=${modelId ?? '-'} 渠道=${channelId} 触发=${triggeredBy ?? 'user'} 委派=${isDelegationSession ?? false}`)

    try {
      let agentCwd = homedir()
      let workspaceName: string | undefined
      let workspaceSlug: string | undefined
      let resolvedWorkspaceId: string | undefined
      let mcpServers: Record<string, import('@gravitas/shared').McpServerEntry> | undefined
      if (workspaceId) {
        const ws = getAgentWorkspace(workspaceId)
        if (!ws) throw new Error('明确工作区不存在，禁止回退到主目录')
        if (ws) {
          resolvedWorkspaceId = ws.id
          workspaceName = ws.name
          workspaceSlug = ws.slug
          mcpServers = getWorkspaceMcpConfig(ws.slug).servers
          agentCwd = getAgentWorkspaceCwd(ws, sessionId)
          if (!existsSync(agentCwd)) {
            mkdirSync(agentCwd, { recursive: true })
          }
        }
      }

      console.log(`[Pi Runtime] 启动 Pi runtime — provider: ${provider}, model: ${modelId}, cwd: ${agentCwd}`)

      // Pi runtime 模型 fallback：input.modelId 为空时尝试从会话元数据恢复
      const resolvedModelId = modelId || getAgentSessionMeta(sessionId)?.modelId || undefined
      if (!resolvedModelId) {
        console.warn(`[Pi Runtime] 会话 ${sessionId} 未提供 modelId，尝试使用渠道默认模型`)
      }

      // 将最终解析出的 modelId 回写会话元数据，保证后续子会话/协作战能继承到有效模型
      if (resolvedModelId) {
        try {
          const currentMeta = getAgentSessionMeta(sessionId)
          if (currentMeta && currentMeta.modelId !== resolvedModelId) {
            updateAgentSessionMeta(sessionId, { modelId: resolvedModelId })
          }
        } catch (err) {
          console.warn('[Pi Runtime] 回写会话 modelId 失败:', err)
        }
      }

      const historyMessages = disableTools ? [] : getAgentSessionSDKMessages(sessionId)

      // 自动 Goal 续跑只有内部提示词，不应被渲染为一条空白用户消息。
      if (userMessage) {
        userMessageUuid = randomUUID()
        const userSDKMsg: SDKMessage = {
          type: 'user',
          message: { content: [{ type: 'text', text: userMessage }] },
          parent_tool_use_id: null,
          uuid: userMessageUuid,
          _attachments: attachments,
          _createdAt: Date.now(),
        } as unknown as SDKMessage
        currentUserMessage = userSDKMsg
        appendSDKMessages(sessionId, [userSDKMsg])
        getAgentTrace(sessionId)?.userMessage(userMessageUuid, userMessage)
        if (triggeredBy === 'delegation') {
          this.eventBus.emit(sessionId, { kind: 'sdk_message', message: userSDKMsg, runStartedAt: startedAt })
        }
      }

      let currentPiPermissionMode = permissionMode ?? PROMA_DEFAULT_PERMISSION_MODE
      const piCanUseTool = permissionService.createCanUseTool(
        sessionId,
        (request: PermissionRequest) => {
          this.eventBus.emit(sessionId, { kind: 'proma_event', event: { type: 'permission_request', request } } as AgentStreamPayload)
        },
        (sid, input, askUserSignal, sendAskUser) => askUserService.handleAskUserQuestion(sid, input, askUserSignal, sendAskUser),
        (request: AskUserRequest) => {
          this.eventBus.emit(sessionId, { kind: 'proma_event', event: { type: 'ask_user_request', request } } as AgentStreamPayload)
        },
        () => currentPiPermissionMode,
      )

      const queryOptions: PiAgentQueryOptions = {
        sessionId,
        agentRuntime: 'pi',
        getPermissionMode: () => currentPiPermissionMode,
        runtimeBudgetLimitUsd,
        prompt,
        model: resolvedModelId,
        provider,
        apiKey,
        baseUrl,
        channelId,
        cwd: agentCwd,
        historyMessages,
        ...(currentUserMessage ? { currentUserMessage } : {}),
        attachments,
        permissionMode: currentPiPermissionMode,
        disableTools,
        // 会话级思考级别：来自全局设置 agentThinkingLevel（Pi 专用；仅 reasoning 模型生效）
        thinkingLevel: getSettings().agentThinkingLevel,
        canUseTool: async (toolName, toolInput, signal) => {
          assertNoOwnerBusinessSession(sessionId)
          const result = await piCanUseTool(toolName, toolInput, {
            signal,
            toolUseID: `pi-tool-${Date.now()}`,
          })
          assertNoOwnerBusinessSession(sessionId)
          return { allowed: result.behavior === 'allow', message: result.behavior === 'deny' ? result.message : undefined }
        },
        toolContextOverrides: {
          onEnterPlanMode: () => {
            this.eventBus.emit(sessionId, { kind: 'proma_event', event: { type: 'enter_plan_mode', sessionId } } as AgentStreamPayload)
          },
          onExitPlanMode: async (toolInput, signal) => {
            const result = await exitPlanService.handleExitPlanMode(
              sessionId,
              toolInput,
              signal,
              (request: ExitPlanModeRequest) => {
                this.eventBus.emit(sessionId, { kind: 'proma_event', event: { type: 'exit_plan_mode_request', request } } as AgentStreamPayload)
              },
              { planDirectory: join(agentCwd, '.context', 'plan') },
            )
            return result as { behavior: 'allow'; targetMode?: PromaPermissionMode } | { behavior: 'deny'; message: string }
          },
          setPermissionMode: (mode) => {
            assertControlledPermissionChange(sessionId, mode)
            currentPiPermissionMode = mode
            this.sessionPermissionModes.set(sessionId, mode)
          },
          onAskUser: async (toolInput, signal) => {
            const result = await askUserService.handleAskUserQuestion(
              sessionId,
              toolInput,
              signal,
              (request: AskUserRequest) => {
                this.eventBus.emit(sessionId, { kind: 'proma_event', event: { type: 'ask_user_request', request } } as AgentStreamPayload)
              },
            )
            if (result.behavior === 'deny') return { behavior: 'deny', message: result.message }
            return { behavior: 'allow', answers: (result.updatedInput?.answers as Record<string, string>) ?? {} }
          },
          runSubAgent: async (toolInput) => {
            const protocol = getAgentProviderProtocol(provider, 'proma')
            return this.runProviderAgnosticSubAgent(sessionId, {
              provider,
              adapterProvider: protocol === 'openai-chat' ? 'openai' : undefined,
              apiKey,
              baseUrl,
              model: resolvedModelId,
              cwd: agentCwd,
              permissionMode: currentPiPermissionMode,
            }, toolInput)
          },
          onGoalCheckpoint,
        },
        mcpServers,
        workspaceSlug,
        workspaceId,
        workspaceSkillsDir: !disableTools && workspaceSlug ? getWorkspaceSkillsDir(workspaceSlug) : undefined,
        skillMentions,
        requestedOperation,
        onMcpAuthRequired: (request) => {
          this.eventBus.emit(sessionId, { kind: 'proma_event', event: { type: 'mcp_auth_required', ...request } } as AgentStreamPayload)
        },
        onAgentEvent: (event) => {
          this.eventBus.emit(sessionId, { kind: 'agent_event', event } as AgentStreamPayload)
        },
        // 运行 span 采集：复用模块级 JSONL sink 单例
        spanSink: getAgentSpanSink(),
        triggeredBy,
        isDelegationSession,
        systemPrompt: buildSystemPrompt({
          workspaceName,
          workspaceSlug,
          agentCwd,
          sessionId,
          permissionMode: permissionMode ?? PROMA_DEFAULT_PERMISSION_MODE,
          memoryEnabled: !disableTools && (() => { const mc = getMemoryConfig(); return mc.enabled && !!mc.apiKey })(),
          localContextStoreEnabled: !disableTools && getSettings().localContextStore?.enabled !== false && !!workspaceSlug,
          claudeAvailable: false,
          collaborationAvailable: !!workspaceId && !isDelegationSession,
          pluginToolPrompts: collectPluginPrompts(),
        }),
      }

      await prepareGoalRun?.({
        workspaceId: resolvedWorkspaceId, cwd: agentCwd,
        runtime: 'pi', channelId, provider, requestedModelId: queryOptions.model,
      })
      assertRunOwner?.()
      const accumulatedMessages: SDKMessage[] = []
      assertNoOwnerBusinessSession(sessionId)
      for await (const msg of this.adapter.query(queryOptions)) {
        // Pi 的流式快照只用于即时展示；只持久化最终帧，避免历史中重复累计文本。
        if (!(msg as Record<string, unknown>)._partial) accumulatedMessages.push(msg)
        // 为消息补充真实的 _createdAt 时间戳（Pi 产出的消息不携带时间），
        // 保证实时渲染与持久化历史都能显示"当时对话发生时间"。
        // 注意：需在 emit 之前设置，使实时流在渲染层也能拿到同一时间（liveMessages 已带 _createdAt 则不再覆盖）。
        if (typeof (msg as Record<string, unknown>)._createdAt !== 'number') {
          ;(msg as Record<string, unknown>)._createdAt = Date.now()
        }
        this.eventBus.emit(sessionId, { kind: 'sdk_message', message: msg } as AgentStreamPayload)

        if (msg.type === 'assistant' && !this.hasTitle(sessionId)) {
          const text = this.extractTextFromSDKMessage(msg as SDKAssistantMessage)
          if (text) {
            this.generateTitleAsync(sessionId, userMessage, channelId, modelId, callbacks)
          }
        }
      }

      if (accumulatedMessages.length > 0) {
        appendSDKMessages(sessionId, accumulatedMessages)
        // 本地上下文存储：自动索引会话消息
        const localCtxEnabled = getSettings().localContextStore?.enabled !== false
        if (localCtxEnabled && workspaceSlug) {
          try {
            const ctxService = getContextStoreService()
            for (const msg of accumulatedMessages) {
              const role = msg.type === 'user' ? 'user' : msg.type === 'assistant' ? 'assistant' : 'tool'
              const content = this.extractTextFromSDKMessage(msg as SDKAssistantMessage) ?? ''
              if (content) {
                await ctxService.indexMessage(
                  workspaceSlug,
                  sessionId,
                  role,
                  content,
                  (msg as Record<string, unknown>)._createdAt as number ?? Date.now(),
                )
              }
            }
          } catch (err) {
            console.error('[Agent 编排] 本地上下文索引失败:', err)
          }
        }
      }

      const durationMs = startedAt ? Date.now() - startedAt : 0
      logInfo(sessionId, `[Pi Runtime] 会话完成 模型=${modelId ?? '-'} 耗时=${durationMs}ms 消息=${accumulatedMessages.length}`)
      // Pi 的 HTTP 错误有时仅作为终态 assistant 返回，不能将迭代结束等同于成功。
      const terminal = accumulatedMessages.findLast((item): item is SDKAssistantMessage | SDKResultMessage => item.type === 'assistant' || item.type === 'result')
      const failed = terminal?.type === 'assistant'
        ? Boolean(terminal.error || terminal.message?.stop_reason === 'error')
        : terminal?.type === 'result' && terminal.subtype !== 'success'
      // 某些 Provider 会将 abort 收敛为正常返回；完成终态仍以已接受的停止事实为准。
      const stoppedByUser = this.stoppedBySessions.delete(sessionId)
      trackSessionFinished(sessionId, durationMs, { runtime: 'pi', failed: failed && !stoppedByUser })
      if (stoppedByUser) {
        try { updateAgentSessionMeta(sessionId, { stoppedByUser: true }) } catch { /* 会话可能已删除 */ }
      }
      callbacks.onComplete(accumulatedMessages as unknown as AgentMessage[], {
        startedAt,
        stoppedByUser,
        ...(failed && !stoppedByUser ? { resultSubtype: terminal?.type === 'result' ? terminal.subtype : 'error_during_execution' } : {}),
        runtimeResult: [...accumulatedMessages].reverse().find((message): message is SDKResultMessage => message.type === 'result'),
      })
    } catch (error) {
      // 只有已接受停止导致的 AbortError 才是预期取消；准备阶段的失效等错误仍必须向上抛出。
      const message = error instanceof Error ? error.message : String(error)
      const wasStoppedByUser = this.stoppedBySessions.has(sessionId)
        && ((error instanceof Error && error.name === 'AbortError') || message.includes('中止') || message.includes('aborted'))
      if (wasStoppedByUser) {
        this.stoppedBySessions.delete(sessionId)
        try { updateAgentSessionMeta(sessionId, { stoppedByUser: true }) } catch { /* 会话可能已删除 */ }
        callbacks.onComplete(getAgentSessionMessages(sessionId), { stoppedByUser: true, startedAt })
        return
      }
      const durationMs = startedAt ? Date.now() - startedAt : 0
      logError(sessionId, `[Pi Runtime] 运行失败 模型=${modelId ?? '-'} 耗时=${durationMs}ms 错误=${message.slice(0, 300)}`)
      trackSessionFinished(sessionId, durationMs, { runtime: 'pi', failed: true })
      console.error('[Pi Runtime] 运行失败:', error)

      if (message.includes('中止') || message.includes('aborted')) {
        throw error
      }

      if (userMessageUuid) {
        try {
          truncateSDKMessages(sessionId, userMessageUuid)
        } catch (truncateError) {
          console.error('[Pi Runtime] 运行失败后截断用户消息失败:', truncateError)
        }
      }
      this.eventBus.emit(sessionId, {
        kind: 'agent_event',
        event: {
          type: 'typed_error',
          error: normalizeAgentRuntimeError({
            runtime: 'pi',
            provider,
            model: modelId,
            error,
          }),
        },
      } as AgentStreamPayload)
      throw error
    }
  }

  /**
   * 运行 Provider-Agnostic Sub Agent
   *
   * 在独立 session 中启动一个子代理，完成指定任务后返回文本摘要。
   * 子代理不对外发送 UI 事件，避免污染主会话的流式输出。
   */
  private async runProviderAgnosticSubAgent(
    parentSessionId: string,
    ctx: {
      provider: ProviderType
      adapterProvider?: ProviderType
      apiKey: string
      baseUrl: string
      model?: string
      cwd: string
      mcpServers?: Record<string, import('@gravitas/shared').McpServerEntry>
      permissionMode: PromaPermissionMode
    },
    input: SubAgentInput,
  ): Promise<string> {
    assertNoOwnerBusinessSession(parentSessionId)
    if (isControlledProviderSession(parentSessionId)) throw new Error('非代码受控任务禁止未经本次确认的子代理委派')
    const agents = buildBuiltinAgents(false)
    const def = agents[input.agentName]
    if (!def) {
      throw new Error(`未知子代理: ${input.agentName}`)
    }

    const childSessionId = `sub-${parentSessionId}-${randomUUID()}`
    const childAdapter = new ProviderAgnosticAgentAdapter(this.runtimeServices.mcp)
    const parent = getAgentSessionMeta(parentSessionId)
    const workspace = parent?.workspaceId ? getAgentWorkspace(parent.workspaceId) : undefined
    const typedContextEnabled = workspace
      ? isTypedContextCompilerEnabled({
          workspaceEnabled: getWorkspaceTypedContextCompilerEnabled(workspace.slug),
          sessionEnabled: parent?.typedContextCompiler,
        })
      : false
    const spawnPlan = buildSubAgentSpawnPlan({
      parentSessionId,
      parentCwd: ctx.cwd,
      parentPermissionMode: ctx.permissionMode,
      typedContextEnabled,
      workspaceDirectory: workspace ? getAgentWorkspacePath(workspace.slug) : undefined,
      childWorkspaceDirectory: workspace ? getAgentSessionWorkspacePath(workspace.slug, childSessionId) : ctx.cwd,
      subAgent: input,
    })
    const subAgent = spawnPlan.subAgent
    if (spawnPlan.projectionFallbackReason) {
      logInfo(
        '[Typed Context Compiler] 子任务 projection 已回退 baseline',
        `parent=${parentSessionId} agent=${subAgent.agentName} reason=${spawnPlan.projectionFallbackReason}`,
      )
    }
    const prompt = spawnPlan.prompt
    const childCwd = spawnPlan.childCwd
    // 新媒体角色只需返回文本和 SVG；即使父会话完全自动，也不能替用户执行外发或写文件。
    const { directorRolePermissionMode, isDirectorRoleAgent } = await import('./new-media/director-roles')
    const childPermissionMode = directorRolePermissionMode(subAgent.agentName, spawnPlan.permissionMode)
    const directorRole = isDirectorRoleAgent(subAgent.agentName)
    const systemPrompt = def.prompt
      ? `${def.prompt}\n\n你当前被委派的任务如下，请完成后直接返回结果，不要反问用户。`
      : undefined

    const messages: SDKMessage[] = []
    try {
      await runWithAgentTrace({ sessionId: childSessionId, parentSessionId, runtime: 'proma', triggeredBy: 'delegation',
        provider: ctx.provider, workspaceId: workspace?.id, projectId: parent?.projectId,
        modelId: subAgent.model || ctx.model, permissionMode: childPermissionMode }, async (trace) => {
      trace?.input(subAgent.task)
      // 子代理总是走 Provider-Agnostic（Proma runtime）。
      // 若父会话是 Pi/Claude runtime 且渠道 baseUrl 为 Anthropic/Claude 风格端点（如
      // api.deepseek.com/anthropic），需按 proma runtime 转换为 OpenAI-compatible 端点，
      // 否则用 openai adapter 请求会命中不存在的 /anthropic/chat/completions → 404。
      const effectiveBaseUrl = resolveAgentRuntimeBaseUrl(ctx.provider, 'proma', ctx.baseUrl)
      assertNoOwnerBusinessSession(parentSessionId)
      for await (const msg of childAdapter.query({
        sessionId: childSessionId,
        prompt,
        model: subAgent.model || ctx.model || '',
        provider: ctx.provider,
        adapterProvider: ctx.adapterProvider,
        apiKey: ctx.apiKey,
        baseUrl: effectiveBaseUrl,
        // 评测沙箱保持调用方指定 cwd；显式 TCC projection 成功时改为私有子会话 cwd。
        cwd: childCwd,
        systemPrompt,
        historyMessages: [],
        // 子代理不得超过父会话权限；需要审批的操作继续通过父调用上下文处理，
        // Runtime 无法承载交互时应拒绝，而不是静默提升为 bypassPermissions。
        // 只读子代理强制 safe：Runtime 层会拒绝 Bash、Write、Edit、MCP 写入等副作用工具。
        // 这不能被父会话的 bypassPermissions 覆盖。
        permissionMode: childPermissionMode,
        // 角色输入已包含品牌与设计上下文；仅返回文本，避免绕过总监或消耗轮次调用无权工具。
        disableTools: directorRole,
        systemPromptMode: directorRole ? 'direct' : 'standard',
        // GLM-5.3 Flash 的设计子任务默认使用低强度；显式用户设置优先，其他模型保持原样。
        ...(subAgent.agentName === 'new-media-designer' && ctx.provider === 'zhipu' && (subAgent.model || ctx.model)?.toLowerCase() === 'glm-5.3-flash'
          ? { thinkingLevel: getSettings().agentThinkingLevel ?? 'low' } : {}),
        mcpServers: ctx.mcpServers,
        maxTurns: subAgent.maxTurns ?? 10,
        abortSignal: subAgent.abortSignal,
      })) {
        messages.push(msg)
        trace?.observe({ kind: 'sdk_message', message: msg })
      }
      })
    } finally {
      childAdapter.dispose()
    }

    const assistantTexts: string[] = []
    for (const msg of messages) {
      if (msg.type === 'assistant') {
        const text = this.extractTextFromSDKMessage(msg as SDKAssistantMessage)
        if (text) assistantTexts.push(text)
      }
    }

    const response = assistantTexts.join('\n\n') || '子代理已完成任务，但未返回文本结果'
    const projection = spawnPlan.projection
    const typedResult = spawnPlan.typedResultEnabled
      ? parseSubtaskResult(response, `${parentSessionId}:${childSessionId}`)
      : undefined
    if (typedResult && workspace && projection) {
      // 持久化属于观测旁路：写入失败不改变子任务的结构化交接或父 Agent 执行。
      try {
        appendSDKMessages(childSessionId, messages)
        const store = new SubtaskArtifactStore(join(getAgentWorkspacePath(workspace.slug), 'context', 'subtasks'))
        store.save(toStoredSubtaskArtifact({
          childSessionId,
          parentSessionId,
          task: subAgent.task,
          rawResponse: response,
          result: typedResult.result,
          projection,
        }))
      } catch (error) {
        logInfo(
          '[Typed Context Compiler] 子任务产物持久化失败',
          `parent=${parentSessionId} child=${childSessionId} reason=${error instanceof Error ? error.message : String(error)}`,
        )
      }
    }

    return typedResult ? formatSubtaskResultForParent(typedResult.result) : response
  }

  /**
   * 判断会话是否已有标题
   */
  private hasTitle(sessionId: string): boolean {
    const meta = getAgentSessionMeta(sessionId)
    return meta != null && meta.title != null && meta.title !== '' && meta.title !== DEFAULT_SESSION_TITLE
  }

  /**
   * 从 SDK assistant 消息中提取文本内容
   */
  private extractTextFromSDKMessage(msg: SDKAssistantMessage): string {
    const content = msg.message?.content
    if (!Array.isArray(content)) return ''
    return content
      .filter((b) => b.type === 'text' && 'text' in b)
      .map((b) => (b as { text: string }).text)
      .join('\n')
  }

  /**
   * 异步生成会话标题
   */
  private generateTitleAsync(
    sessionId: string,
    userMessage: string,
    channelId: string,
    modelId?: string,
    callbacks?: SessionCallbacks,
  ): void {
    this.generateTitle({ userMessage, channelId, modelId: modelId || 'unknown' }, sessionId)
      .then((title) => {
        const resolvedTitle = title || this.createFallbackTitle(userMessage)
        if (!resolvedTitle) return
        const meta = getAgentSessionMeta(sessionId)
        if (meta && meta.title === DEFAULT_SESSION_TITLE) {
          updateAgentSessionMeta(sessionId, { title: resolvedTitle })
          callbacks?.onTitleUpdated(resolvedTitle)
        }
      })
      .catch((err) => console.error('[Agent Runtime] 标题生成失败:', err))
  }

  /**
   * 标题模型不可用时，使用首条用户消息提供可辨认的本地兜底标题。
   */
  private createFallbackTitle(userMessage: string): string | null {
    const normalized = userMessage
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/[#>*_~\[\]\n\r]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
    if (!normalized) return null
    return normalized.slice(0, MAX_TITLE_LENGTH)
  }

  /**
   * 构建 SDK 环境变量
   *
   * 注入 API Key、Base URL、代理、Shell 配置等。
   * 对 Kimi Coding Plan / MiniMax Coding Plan：使用 Bearer 认证（ANTHROPIC_AUTH_TOKEN）。
   */
  private async buildSdkEnv(
    apiKey: string,
    baseUrl: string | undefined,
    provider: ProviderType,
  ): Promise<Record<string, string | undefined>> {
    const DEFAULT_ANTHROPIC_URL = 'https://api.anthropic.com'

    // 从 process.env 继承系统变量，但清理所有 ANTHROPIC_ 前缀的变量，
    // 防止本地开发环境（如 ANTHROPIC_AUTH_TOKEN、ANTHROPIC_API_KEY、
    // ANTHROPIC_BASE_URL 等）干扰 SDK 的认证和请求目标。
    // 即使 index.ts 启动时已清理过一次，initializeRuntime() 中的
    // loadShellEnv() 可能从 shell 配置文件（~/.zshrc 等）重新注入这些变量。
    const cleanEnv: Record<string, string | undefined> = {}
    for (const [key, value] of Object.entries(process.env)) {
      if (!key.startsWith('ANTHROPIC_')) {
        cleanEnv[key] = value
      }
    }

    const sdkEnv: Record<string, string | undefined> = {
      ...cleanEnv,
      // 启用 Tasks 功能
      CLAUDE_CODE_ENABLE_TASKS: 'true',
      // 禁用实验性 beta 功能，使用稳定模式
      CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: '1',
      // 配置隔离：让 SDK 使用独立的配置目录，不读取用户的 ~/.claude.json
      CLAUDE_CONFIG_DIR: getSdkConfigDir(),
    }

    // 提升输出 token 上限，避免 "exceeded 32000 output token maximum" 错误。
    // 仅对真正的 Anthropic Claude 渠道注入；DeepSeek/Kimi/MiniMax 等兼容渠道
    // 误注入会导致上游按非 Claude 语义解析失败（与官方 v0.16.8 修复对齐）。
    if (provider === 'anthropic' || isClaudeFamilyModel(sdkEnv.ANTHROPIC_MODEL)) {
      sdkEnv.CLAUDE_CODE_MAX_OUTPUT_TOKENS = '64000'
    }

    // 认证方式按 provider 分支
    // - Kimi Coding Plan：只认 Bearer，且必须伪装成 coding agent（User-Agent）
    // - MiniMax Coding Plan：Claude Code 场景使用 Bearer（ANTHROPIC_AUTH_TOKEN）
    // - 通过 ANTHROPIC_AUTH_TOKEN 让 SDK 发 Authorization: Bearer；
    //   Kimi 额外通过 ANTHROPIC_CUSTOM_HEADERS 注入 User-Agent
    // - 其它：ANTHROPIC_API_KEY（SDK 内部会同时带上 x-api-key 和 Bearer）
    if (provider === 'kimi-coding') {
      sdkEnv.ANTHROPIC_AUTH_TOKEN = apiKey
      sdkEnv.ANTHROPIC_CUSTOM_HEADERS = 'User-Agent: KimiCLI/1.3'
    } else if (provider === 'minimax') {
      sdkEnv.ANTHROPIC_AUTH_TOKEN = apiKey
      sdkEnv.API_TIMEOUT_MS = '3000000'
      sdkEnv.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1'
    } else {
      sdkEnv.ANTHROPIC_API_KEY = apiKey
    }

    // 显式控制 ANTHROPIC_BASE_URL：仅在用户配置了自定义 Base URL 时注入
    // 使用统一的 normalizeAnthropicBaseUrlForSdk 规范化，SDK 内部会自动拼接 /v1/messages
    if (baseUrl && baseUrl !== DEFAULT_ANTHROPIC_URL) {
      sdkEnv.ANTHROPIC_BASE_URL = normalizeAnthropicBaseUrlForSdk(baseUrl)
    }

    const proxyUrl = await getEffectiveProxyUrl()
    if (proxyUrl) {
      sdkEnv.HTTPS_PROXY = proxyUrl
      sdkEnv.HTTP_PROXY = proxyUrl
    }

    // Windows 平台：配置 Shell 环境
    if (process.platform === 'win32') {
      const runtimeStatus = getRuntimeStatus()
      const shellStatus = runtimeStatus?.shell

      if (shellStatus) {
        if (shellStatus.gitBash?.available && shellStatus.gitBash.path) {
          sdkEnv.CLAUDE_CODE_SHELL = shellStatus.gitBash.path
          console.log(`[Agent 编排] 配置 Shell 环境: Git Bash (${shellStatus.gitBash.path})`)
        } else if (shellStatus.wsl?.available) {
          sdkEnv.CLAUDE_CODE_SHELL = 'wsl'
          console.log(`[Agent 编排] 配置 Shell 环境: WSL ${shellStatus.wsl.version} (${shellStatus.wsl.defaultDistro})`)
        } else {
          console.warn('[Agent 编排] Windows 平台未检测到可用的 Shell 环境（Git Bash / WSL）')
        }
        sdkEnv.CLAUDE_BASH_NO_LOGIN = '1'
      }
    }

    // 针对 claude-agent-sdk 0.2.111+ 的 options.env 叠加语义加固：
    // SDK 将 options.env 叠加到 process.env 之上传递给子进程。
    // 若 shell 中存在 ANTHROPIC_CUSTOM_HEADERS、ANTHROPIC_MODEL 等变量，
    // 且 sdkEnv 未显式管理，叠加后会回流到 SDK 子进程。
    // 对于 sdkEnv 未显式管理的 ANTHROPIC_* 变量，显式置空字符串以覆盖回流。
    for (const key of Object.keys(process.env)) {
      if (key.startsWith('ANTHROPIC_') && !(key in sdkEnv)) {
        sdkEnv[key] = ''
      }
    }

    return sdkEnv
  }

  /**
   * 构建工作区 MCP 服务器配置
   */
  private async buildMcpServers(
    workspaceSlug: string | undefined,
    allowedServerNames?: readonly string[],
  ): Promise<Record<string, Record<string, unknown>>> {
    const mcpServers: Record<string, Record<string, unknown>> = {}
    if (!workspaceSlug) return mcpServers

    const allowed = allowedServerNames ? new Set(allowedServerNames) : undefined

    const mcpConfig = getWorkspaceMcpConfig(workspaceSlug)
    for (const [name, entry] of Object.entries(mcpConfig.servers ?? {})) {
      if (allowed && !allowed.has(name)) continue
      if (!entry.enabled) continue
      if (name === 'memos-cloud') continue

      if (entry.type === 'stdio' && entry.command) {
        const mergedEnv: Record<string, string> = {
          ...(process.env.PATH && { PATH: process.env.PATH }),
          ...entry.env,
        }
        mcpServers[name] = {
          type: 'stdio',
          command: entry.command,
          ...(entry.args && entry.args.length > 0 && { args: entry.args }),
          ...(Object.keys(mergedEnv).length > 0 && { env: mergedEnv }),
          required: false,
          startup_timeout_sec: entry.timeout ?? 30,
        }
      } else if ((entry.type === 'http' || entry.type === 'sse') && entry.url) {
        const { createMcpOAuthProvider } = await import('./agent-runtime/mcp-oauth-provider')
        const { buildMcpRequestHeaders } = await import('./agent-runtime/mcp-client')
        const oauth = await createMcpOAuthProvider(workspaceSlug, name, entry)?.tokens()
        const headers = buildMcpRequestHeaders(entry, oauth?.expires_in === 0 ? undefined : oauth?.access_token)
        mcpServers[name] = {
          type: entry.type,
          url: entry.url,
          ...(Object.keys(headers).length > 0 && { headers }),
          required: false,
        }
      }
    }

    if (Object.keys(mcpServers).length > 0) {
      console.log(`[Agent 编排] 已加载 ${Object.keys(mcpServers).length} 个 MCP 服务器`)
    }

    return mcpServers
  }

  /**
   * 注入 SDK 内置记忆工具（全局，不依赖工作区）
   */
  private async injectMemoryTools(
    sdk: typeof import('@anthropic-ai/claude-agent-sdk'),
    mcpServers: Record<string, Record<string, unknown>>,
  ): Promise<void> {
    const memoryConfig = getMemoryConfig()
    const memUserId = memoryConfig.userId?.trim() || 'proma-user'
    if (!memoryConfig.enabled || !memoryConfig.apiKey) return

    try {
      const { z } = await import('zod')
      const memosServer = sdk.createSdkMcpServer({
        name: 'mem',
        version: '1.0.0',
        tools: [
          sdk.tool(
            'recall_memory',
            'Search user memories (facts and preferences) from MemOS Cloud. Use this to recall relevant context about the user.',
            { query: z.string().describe('Search query for memory retrieval'), limit: z.number().optional().describe('Max results (default 6)') },
            async (args) => {
              const result = await searchMemory(
                { apiKey: memoryConfig.apiKey, userId: memUserId, baseUrl: memoryConfig.baseUrl },
                args.query,
                args.limit,
              )
              return { content: [{ type: 'text' as const, text: formatSearchResult(result) }] }
            },
            { annotations: { readOnlyHint: true } },
          ),
          sdk.tool(
            'add_memory',
            'Store a conversation message pair into MemOS Cloud for long-term memory. Call this after meaningful exchanges worth remembering.',
            {
              userMessage: z.string().describe('The user message to store'),
              assistantMessage: z.string().optional().describe('The assistant response to store'),
              conversationId: z.string().optional().describe('Conversation ID for grouping'),
              tags: z.array(z.string()).optional().describe('Tags for categorization'),
            },
            async (args) => {
              await addMemory(
                { apiKey: memoryConfig.apiKey, userId: memUserId, baseUrl: memoryConfig.baseUrl },
                args,
              )
              return { content: [{ type: 'text' as const, text: 'Memory stored successfully.' }] }
            },
          ),
        ],
      })
      mcpServers['mem'] = memosServer as unknown as Record<string, unknown>
      console.log(`[Agent 编排] 已注入内置记忆工具 (mem)`)
    } catch (err) {
      console.error(`[Agent 编排] 注入记忆工具失败:`, err)
    }
  }

  /**
   * 注入本地上下文存储 MCP 工具（agent 主动召回工作区历史）。
   *
   * 与 MemOS Cloud 记忆（injectMemoryTools）并行：云端记长期偏好，
   * 本地 context-store 记工作区历史（消息、工具调用），都可被 Agent 主动召回。
   * 受 AppSettings.localContextStore.enabled 控制（默认启用）。
   */
  private async injectLocalContextTools(
    sdk: typeof import('@anthropic-ai/claude-agent-sdk'),
    mcpServers: Record<string, Record<string, unknown>>,
    workspaceSlug?: string,
  ): Promise<void> {
    if (getSettings().localContextStore?.enabled === false) return
    if (!workspaceSlug) return

    try {
      const { z } = await import('zod')
      const ctxService = getContextStoreService()
      const localServer = sdk.createSdkMcpServer({
        name: 'local_context',
        version: '1.0.0',
        tools: [
          sdk.tool(
            'local_context_recall',
            'Search the local workspace context store (indexed session history, tool call results) for relevant past records. Use this to actively recall what was discussed or done in this workspace before, complementing cloud memory. Scoped to the current workspace.',
            {
              query: z.string().describe('Search query for local context recall'),
              limit: z.number().optional().describe('Max results (default 5)'),
            },
            async (args) => {
              const result = await ctxService.recall(workspaceSlug, args.query, args.limit)
              if (result.hits.length === 0) {
                return { content: [{ type: 'text' as const, text: '（本地上下文存储未检索到相关记录）' }] }
              }
              const lines = result.hits.map((hit, i) => {
                const e = hit.entity
                const when = new Date(e.occurredAt).toISOString().slice(0, 16).replace('T', ' ')
                const text = (e.content ?? e.title ?? '').slice(0, 200)
                return `[${String(i + 1)}] ${when} ${e.title}\n${text}`
              })
              const note = result.relaxed ? '（已放宽词序匹配，相关性可能略低）\n' : ''
              return { content: [{ type: 'text' as const, text: note + lines.join('\n---\n') }] }
            },
            { annotations: { readOnlyHint: true } },
          ),
        ],
      })
      mcpServers['local_context'] = localServer as unknown as Record<string, unknown>
      console.log(`[Agent 编排] 已注入本地上下文工具 (local_context)`)
    } catch (err) {
      console.error(`[Agent 编排] 注入本地上下文工具失败:`, err)
    }
  }

  /**
   * 注入 SDK 内置生图工具（Nano Banana）
   */
  private async injectNanoBananaTools(
    sdk: typeof import('@anthropic-ai/claude-agent-sdk'),
    mcpServers: Record<string, Record<string, unknown>>,
    sessionId: string,
    agentCwd?: string,
  ): Promise<void> {
    try {
      const { injectNanoBananaMcpServer } = await import('./chat-tools/nano-banana-mcp')
      await injectNanoBananaMcpServer(sdk, mcpServers, sessionId, agentCwd)
    } catch (err) {
      console.error(`[Agent 编排] 注入 Nano Banana MCP 失败:`, err)
    }
  }

  /**
   * 注入 Goal 工具（A4）：让 Agent 能主动查看目标、领取 todo、追加证据、判断推进
   */
  private async injectGoalTools(
    sdk: typeof import('@anthropic-ai/claude-agent-sdk'),
    mcpServers: Record<string, Record<string, unknown>>,
    sessionId?: string,
  ): Promise<void> {
    try {
      const { injectGoalMcpServer } = await import('./chat-tools/goal-mcp')
      await injectGoalMcpServer(sdk, mcpServers, sessionId)
    } catch (err) {
      console.error(`[Agent 编排] 注入 Goal MCP 失败:`, err)
    }
  }

  /**
   * 生成 Agent 会话标题
   *
   * 使用 Provider 适配器系统，支持所有渠道。任何错误返回 null。
   */
  async generateTitle(input: AgentGenerateTitleInput, sessionId?: string): Promise<string | null> {
    const { userMessage, channelId, modelId } = input
    try {
      if (sessionId) assertNoOwnerBusinessSession(sessionId)
      console.log('[Agent 标题生成] 开始生成标题:', { channelId, modelId, userMessage: userMessage.slice(0, 50) })
      const channel = await this.runtimeServices.credentials.resolveChannel(channelId)
      if (sessionId) assertNoOwnerBusinessSession(sessionId)
      if (!channel) {
        console.warn('[Agent 标题生成] 渠道不存在:', channelId)
        return null
      }

      if (channel.provider === 'openai-codex') {
        const { streamCodexChat } = await import('./adapters/codex-chat')
        if (sessionId) assertNoOwnerBusinessSession(sessionId)
        const { content } = await streamCodexChat({
          channelId, modelId, history: [], userMessage: TITLE_PROMPT + userMessage,
          signal: new AbortController().signal, onDelta: () => {},
        })
        return content.trim().replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').trim().slice(0, MAX_TITLE_LENGTH) || null
      }
      const providerAdapter = getAdapter(channel.provider)
      const request = providerAdapter.buildTitleRequest({
        baseUrl: channel.baseUrl,
        apiKey: channel.apiKey,
        modelId,
        prompt: TITLE_PROMPT + userMessage,
      })

      const proxyUrl = await getEffectiveProxyUrl()
      const baseFetch = getFetchFn(proxyUrl)
      const fetchFn = sessionId ? Object.assign((...args: Parameters<typeof globalThis.fetch>) => {
        assertNoOwnerBusinessSession(sessionId)
        return baseFetch(...args)
      }, { preconnect: () => {} }) : baseFetch
      if (sessionId) assertNoOwnerBusinessSession(sessionId)
      const title = await fetchTitle(request, providerAdapter, fetchFn)
      if (!title) {
        console.warn('[Agent 标题生成] API 返回空标题')
        return null
      }

      const cleaned = title.trim().replace(/^["'""''「《]+|["'""''」》]+$/g, '').trim()
      const result = cleaned.slice(0, MAX_TITLE_LENGTH) || null

      console.log(`[Agent 标题生成] 生成标题成功: "${result}"`)
      return result
    } catch (error) {
      console.warn('[Agent 标题生成] 生成失败:', error)
      return null
    }
  }

  /**
   * 流完成后自动生成标题
   *
   * 如果会话标题仍为默认值，自动调用标题生成并通过回调通知。
   */
  private async autoGenerateTitle(
    sessionId: string,
    userMessage: string,
    channelId: string,
    modelId: string,
    callbacks: SessionCallbacks,
  ): Promise<void> {
    try {
      const meta = getAgentSessionMeta(sessionId)
      if (!meta || meta.title !== DEFAULT_SESSION_TITLE) return

      const generatedTitle = await this.generateTitle({ userMessage, channelId, modelId }, sessionId)
      const title = generatedTitle || this.createFallbackTitle(userMessage)
      if (!title) return

      updateAgentSessionMeta(sessionId, { title })
      callbacks.onTitleUpdated(title)
      console.log(`[Agent 编排] 自动标题生成完成: "${title}"`)
    } catch (error) {
      console.warn('[Agent 编排] 自动标题生成失败:', error)
    }
  }

  /**
   * Session-not-found 恢复：清除失效的 sdkSessionId，切换到上下文回填模式
   *
   * 当 resume 的目标 session 已过期/被清理时，SDK 会抛出 "No conversation found" 错误。
   * 此方法执行恢复的公共逻辑，调用方负责设置 existingSdkSessionId = undefined 和流程控制（break/continue）。
   *
   * @returns lastRetryableError 描述字符串
   */
  private prepareSessionNotFoundRecovery(
    sessionId: string,
    queryOptions: ClaudeAgentQueryOptions,
    contextualMessage: string,
    agentCwd: string,
    accumulatedMessages: SDKMessage[],
    queryStartedAt: number,
  ): string {
    return this.prepareResumeFallbackRecovery(
      sessionId,
      queryOptions,
      contextualMessage,
      agentCwd,
      accumulatedMessages,
      queryStartedAt,
      '检测到 session-not-found 错误，清除 sdkSessionId 并切换到上下文回填模式',
      'Session 已失效，切换到上下文回填模式',
    )
  }

  /**
   * Resume 失败恢复：清除 SDK resume 关系，注入 session 自引用让 Agent 读取完整历史继续工作。
   *
   * 适用于 SDK session 过期、thinking signature 跨模型不兼容等场景。
   * 使用 <session_recovery> 标签指向当前会话的 JSONL 历史文件，Agent 会自动读取并恢复上下文，
   * 比 buildContextPrompt（仅注入 20 条摘要）提供完整得多的上下文连续性。
   */
  private prepareResumeFallbackRecovery(
    sessionId: string,
    queryOptions: ClaudeAgentQueryOptions,
    contextualMessage: string,
    agentCwd: string,
    accumulatedMessages: SDKMessage[],
    queryStartedAt: number,
    logMessage: string,
    retryReason: string,
  ): string {
    console.log(`[Agent 编排] ${logMessage}`)
    // 先持久化当前已累积的消息，确保 JSONL 文件包含最新内容
    this.persistSDKMessages(sessionId, accumulatedMessages, Date.now() - queryStartedAt)
    accumulatedMessages.length = 0
    // 清除失效的 SDK session，新 SDK 会话产生的 sdkSessionId 会通过 onSessionId 回调自动保存
    try { updateAgentSessionMeta(sessionId, { sdkSessionId: undefined }) } catch { /* 忽略 */ }
    queryOptions.resumeSessionId = undefined
    queryOptions.resumeSessionAt = undefined
    queryOptions.prompt = buildRecoveryPrompt(sessionId, contextualMessage, { agentCwd })
    return retryReason
  }

  /**
   * 持久化累积的 SDKMessage（Phase 4: 直接存储原始 SDKMessage）
   *
   * 只持久化 assistant、user、result 和需要长期可见的 system 消息
   * （跳过 tool_progress、compacting 等临时消息）。
   */
  private persistSDKMessages(
    sessionId: string,
    accumulatedMessages: SDKMessage[],
    durationMs?: number,
  ): void {
    if (accumulatedMessages.length === 0) return

    const toPersist = accumulatedMessages.filter(
      (m) => m.type === 'assistant' || m.type === 'user' || m.type === 'result'
        || (m.type === 'system' && ['compact_boundary', 'permission_denied'].includes((m as import('@gravitas/shared').SDKSystemMessage).subtype ?? ''))
    ).filter((m) => {
      // 过滤 SDK 内部生成的 user 文本消息（如 Skill 展开 prompt），与实时流过滤逻辑一致
      if (m.type === 'user') {
        const content = (m as { message?: { content?: Array<{ type: string }> } }).message?.content
        const hasToolResult = Array.isArray(content) && content.some((b) => b.type === 'tool_result')
        if (!hasToolResult) return false
      }
      return true
    })

    if (toPersist.length === 0) return

    // 为没有 _createdAt 的消息补上时间戳（assistant 消息来自 SDK 原始输出，不含时间）
    const now = Date.now()
    const withTimestamps = toPersist.map((m) => {
      const msg = m as Record<string, unknown>
      if (typeof msg._createdAt === 'number') return m
      // 为 result 消息附加 _durationMs
      if (m.type === 'result' && durationMs != null) {
        return { ...m, _createdAt: now, _durationMs: durationMs } as unknown as SDKMessage
      }
      return { ...m, _createdAt: now } as unknown as SDKMessage
    })

    appendSDKMessages(sessionId, withTimestamps)
  }

  /** Owner 专用单回合：这里只解析明确绑定的渠道与 cwd，不调用通用上下文服务。 */
  private async runOwnerPlanningAgent(
    input: AgentSendInput,
    callbacks: SessionCallbacks,
    owner: OwnerPlanningSessionSource,
  ): Promise<void> {
    const { sessionId, startedAt } = input
    if (this.activeSessions.has(sessionId)) throw new Error('Owner规划不允许排队或追加输入')
    if (resolveRequestedOperation(input.userMessage)) throw new Error('Owner规划不允许命令或压缩操作')
    const { binding, request } = owner
    if (input.channelId !== binding.channelId || input.modelId !== binding.modelId
      || input.workspaceId !== binding.workspaceId || (input.agentRuntime && input.agentRuntime !== 'ai-sdk')) {
      throw new Error('Owner规划实际渠道、模型、工作区或runtime与权威绑定不一致')
    }
    const channel = getChannelById(binding.channelId)
    const workspace = getAgentWorkspace(binding.workspaceId)
    if (!channel || !workspace || !isAgentCompatibleProvider(channel.provider, 'ai-sdk')) {
      throw new Error('Owner规划明确绑定的渠道或工作区不可用')
    }
    const generation = startedAt ?? Date.now()
    this.activeSessions.set(sessionId, generation)
    this.sessionPermissionModes.set(sessionId, 'safe')
    const messages: SDKMessage[] = []
    let persisted = false
    try {
      const queryOptions: AISDKAgentQueryOptions = {
        sessionId, agentRuntime: 'ai-sdk', model: binding.modelId, provider: channel.provider,
        apiKey: readOwnerPlanningApiKey(binding.channelId), baseUrl: resolveAgentRuntimeBaseUrl(channel.provider, 'ai-sdk', channel.baseUrl),
        cwd: getAgentWorkspaceCwd(workspace, sessionId), permissionMode: 'safe',
        prompt: request.userPrompt, systemPrompt: request.systemPrompt, maxTurns: 1, maxRetries: 0,
        onAgentEvent: (event) => this.runtimeServices.events.emit(sessionId, { kind: 'agent_event', event } as AgentStreamPayload),
      }
      this.runtimeServices.sessions.appendMessages(sessionId, [{
        type: 'user', message: { content: [{ type: 'text', text: request.userPrompt }] },
        parent_tool_use_id: null, uuid: randomUUID(),
      } as SDKMessage])
      let established = false
      assertNoOwnerBusinessSession(sessionId)
      for await (const message of this.adapter.query(queryOptions)) {
        if (!established) { established = true; callbacks.onRuntimeSessionEstablished?.() }
        messages.push(message)
        this.runtimeServices.events.emit(sessionId, { kind: 'sdk_message', message } as AgentStreamPayload)
        // 不生成标题、不续跑 Goal；原始 SDK 消息仍由同一可信完成回调返回。
      }
      if (messages.length) this.runtimeServices.sessions.appendMessages(sessionId, messages)
      persisted = true
      callbacks.onComplete(messages as unknown as AgentMessage[], {
        startedAt,
        runtimeResult: [...messages].reverse().find((message): message is SDKResultMessage => message.type === 'result'),
      })
    } finally {
      if (!persisted && messages.length) this.runtimeServices.sessions.appendMessages(sessionId, messages)
      if (this.activeSessions.get(sessionId) === generation) this.activeSessions.delete(sessionId)
      this.sessionPermissionModes.delete(sessionId)
    }
  }

  /**
   * 发送消息并流式推送事件
   *
   * 核心编排方法，从 agent-service.ts 的 runAgent 提取。
   * 通过 EventBus 分发 AgentEvent，通过 callbacks 发送控制信号。
   *
   * 支持会话级发送排队：若目标会话当前正在执行（activeSessions 含该 session），
   * 本次输入会进入该会话的待发送队列（FIFO），待当前消息执行完毕后由 pumpNext
   * 自动取出下一条执行。pumpNext 驱动时需传 opts.skipQueueCheck=true 跳过入队判断。
   */
  async sendMessage(input: AgentSendInput, callbacks: SessionCallbacks, opts?: { skipQueueCheck?: boolean }): Promise<void> {
    // Owner 必须在排队、Goal、命令解析、历史、工作区 MCP 和动态提示前分流。
    // 损坏的用途证据由 resolver 抛错，绝不退回普通 Agent。
    let ownerBusinessRun = false
    try {
      const ownerExecution = projectStore.getAgentExecutionBySessionId(input.sessionId)
      if (ownerExecution?.ownerCommandId) {
        ownerBusinessRun = true
        if (!callbacks.ownerExecution || callbacks.ownerExecution.commandId !== ownerExecution.ownerCommandId
          || callbacks.ownerExecution.executionId !== ownerExecution.id) throw new Error('Owner命令仅允许经专用dispatcher进入Runtime')
        assertOwnerCommandRuntimeContext(ownerExecution.id, ownerExecution.ownerCommandId, input.sessionId, true)
        const frozenRuntime = projectStore.getAgentEmployee(ownerExecution.agentId)?.runtime
        if (!['ai-sdk', 'pi'].includes(input.agentRuntime ?? '') || input.agentRuntime !== frozenRuntime) throw new Error('Owner业务Runtime与已确认员工不匹配')
        if (input.customMcpServers || input.mentionedMcpServers?.length
          || input.mentionedSkills?.length || input.mentionedSessionIds?.length || input.mentionedAgentEmployees?.length
          || input.workflowCapabilityPolicy || input.attachments?.length) throw new Error('Owner业务Runtime不允许MCP、Skills、Workflow、附件或委派上下文')
      } else {
        if (callbacks.ownerExecution) throw new Error('Owner dispatcher context不能用于非Owner execution')
        assertNoOwnerBusinessSession(input.sessionId)
      }
      const owner = resolveOwnerPlanningSession(input.sessionId)
      if (owner) {
        await this.runOwnerPlanningAgent(input, callbacks, owner)
        return
      }

    } catch (error) {
      callbacks.onError(error instanceof Error ? error.message : String(error))
      callbacks.onComplete([], { startedAt: input.startedAt })
      return
    }
    const { sessionId, triggeredBy } = input
    const stderrChunks: string[] = []

    // 0. 并发保护 + 会话级发送排队
    // 用户主动发送（triggeredBy 缺省或 'user'）在会话运行时进入待发送队列；
    // 后台触发（automation / delegation）保持拒绝，避免改变其无人值守语义。
    const isUserSend = triggeredBy === undefined || triggeredBy === 'user'
    if (!opts?.skipQueueCheck && isUserSend && this.activeSessions.has(sessionId)) {
      const queueId = input.clientQueueId ?? randomUUID()
      const queue = this.sessionSendQueue.get(sessionId) ?? []
      queue.push({ queueId, input, callbacks })
      this.sessionSendQueue.set(sessionId, queue)
      this.broadcastQueueState(sessionId)
      console.log(`[Agent 编排] 会话 ${sessionId} 消息已排队: queueId=${queueId}, queuedCount=${queue.length}`)
      return
    }
    if (!opts?.skipQueueCheck && !isUserSend && this.activeSessions.has(sessionId)) {
      console.warn(`[Agent 编排] 会话 ${sessionId} 正在处理中，拒绝后台请求 (${triggeredBy})`)
      callbacks.onError('上一条消息仍在处理中，请稍候再试')
      callbacks.onComplete([], { startedAt: input.startedAt })
      return
    }

    if (!ownerBusinessRun && getAgentSessionMeta(sessionId)?.ownerHandoff) {
      try {
        const { ownerAgentHandoffInstruction } = await import('./project-owner-agent-handoff')
        const handoff = ownerAgentHandoffInstruction(input.sessionId, input.workspaceId)
        if (handoff) {
          if (input.triggeredBy && input.triggeredBy !== 'user') throw new Error('Owner 接手会话需要用户发起本轮工作')
          input = { ...input, workspaceId: handoff.workspaceId, runtimeInstruction: [input.runtimeInstruction, handoff.prompt].filter(Boolean).join('\n\n') }
        }
      } catch (error) {
        callbacks.onError(error instanceof Error ? error.message : String(error))
        callbacks.onComplete([], { startedAt: input.startedAt })
        return
      }
    }
    const { userMessage, runtimeInstruction, channelId, modelId, agentRuntime, runtimeBudgetLimitUsd, workspaceId, additionalDirectories, customMcpServers, permissionModeOverride, worktreeScopedWrite, mentionedSkills, mentionedMcpServers, mentionedSessionIds, mentionedAgentEmployees, attachments, workflowCapabilityPolicy, disableTools } = input

    // 0.5 清除上一轮中断标记
    try { updateAgentSessionMeta(sessionId, { stoppedByUser: false }) } catch { /* 会话可能已删除 */ }

    // P2-1/A5/E7 Turn 前置决策：绑定 Goal 或会话级配额时给出路由提示；自动化触发不可推进时硬阻断
    try {
      const meta = getAgentSessionMeta(sessionId)
      const goalId = meta?.goalId
      const sessionBudget = meta?.maxBudgetUsd !== undefined && meta.maxBudgetUsd > 0
        ? { maxBudgetUsd: meta.maxBudgetUsd, spentUsd: meta.spentBudgetUsd ?? 0 }
        : undefined
      const decision = preTickTurn(goalId, userMessage, undefined, sessionBudget)
      const isAutomation = triggeredBy === 'automation'
      const relevant = goalId !== undefined || sessionBudget !== undefined
      if (relevant && (!decision.shouldRun || (isAutomation && decision.route !== 'ready'))) {
        this.eventBus.emit(sessionId, {
          kind: 'proma_event',
          event: {
            type: 'turn_decision',
            route: decision.route,
            reason: decision.reason,
          },
        } as AgentStreamPayload)
      }
      // 自动化无人值守：不可推进时直接阻断，避免盲目消耗
      if (isAutomation && relevant && decision.route !== 'ready') {
        const msg = `[Goal 阻断] ${decision.reason ?? '当前状态不可推进'}（route=${decision.route}）`
        console.warn(`[Agent 编排] ${msg}`)
        // E8: 配额耗尽时发系统通知提醒用户
        if (decision.route === 'quota_exhausted') {
          try {
            const { sendSystemNotification } = require('./system-notification-service') as { sendSystemNotification: (i: import('@gravitas/shared').SystemNotificationInput) => boolean }
            const isSessionQuota = goalId === undefined
            sendSystemNotification({
              title: isSessionQuota ? '会话配额已耗尽' : 'Goal 配额已耗尽',
              body: decision.reason ?? '配额已用完，自动化已暂停，请在「目标」或会话设置中调整配额',
              force: true,
              sessionId,
            })
          } catch (notifyError) {
            console.warn('[Agent 编排] Goal 配额通知失败:', notifyError)
          }
        }
        callbacks.onError(msg)
        callbacks.onComplete([], { startedAt: input.startedAt })
        return
      }
      if (relevant && decision.route !== 'ready') {
        console.log(`[Agent 编排] Turn 决策 (${sessionId}): route=${decision.route}, reason=${decision.reason ?? ''}`)
      }
    } catch (turnError) {
      // 决策失败不影响执行
      console.warn('[Agent 编排] Turn 决策失败:', turnError)
    }

    // 环境 / 配置类错误的统一上报：持久化为 TypedError 消息，由 SDKMessageRenderer 渲染
    const reportPreflightError = (typedError: TypedError) => {
      const errorContent = typedError.title
        ? `${typedError.title}: ${typedError.message}`
        : typedError.message
      const errorSDKMsg: SDKMessage = {
        type: 'assistant',
        message: {
          content: [{ type: 'text', text: errorContent }],
        },
        parent_tool_use_id: null,
        error: { message: typedError.message, errorType: typedError.code },
        _createdAt: Date.now(),
        _errorCode: typedError.code,
        _errorTitle: typedError.title,
        _errorDetails: typedError.details,
        _errorCanRetry: typedError.canRetry,
        _errorActions: typedError.actions,
      } as unknown as SDKMessage
      try { appendSDKMessages(sessionId, [errorSDKMsg]) } catch (e) {
        console.error('[Agent 编排] 持久化 preflight error 失败:', e)
      }
      callbacks.onError(errorContent)
      callbacks.onComplete([], { startedAt: input.startedAt })
    }

    // 1. Windows 平台：检查 Shell 环境可用性
    if (process.platform === 'win32') {
      const runtimeStatus = getRuntimeStatus()
      const shellStatus = runtimeStatus?.shell

      if (shellStatus && !shellStatus.gitBash?.available && !shellStatus.wsl?.available) {
        reportPreflightError({
          code: 'windows_shell_missing',
          title: 'Windows 环境未就绪',
          message:
            '需要 Git Bash 或 WSL 才能运行 Agent。建议安装 Git for Windows（自带 Git Bash），安装完成后点「打开环境检测」刷新状态。',
          details: [
            `Git Bash: ${shellStatus.gitBash?.error || '未检测到'}`,
            `WSL: ${shellStatus.wsl?.error || '未检测到'}`,
          ],
          actions: [
            { key: 'e', label: '打开环境检测', action: 'open_environment_check' },
            { key: 'g', label: '去官方下载 Git', action: 'open_external', payload: 'https://git-scm.com/download/win' },
          ],
          canRetry: false,
        })
        return
      }
    }

    // 2. 获取渠道信息并解密 API Key
    const channel = getChannelById(channelId)
    if (!channel) {
      reportPreflightError({
        code: 'channel_not_found',
        title: '渠道不存在',
        message: '当前会话引用的渠道已被删除或不可用，请在设置中重新选择。',
        actions: [
          { key: 's', label: '打开渠道设置', action: 'open_channel_settings' },
        ],
        canRetry: false,
      })
      return
    }

    let apiKey: string
    try {
      apiKey = decryptApiKey(channelId)
    } catch {
      reportPreflightError({
        code: 'api_key_decrypt_failed',
        title: 'API Key 解密失败',
        message: '无法解密此渠道的 API Key，可能是系统密钥环异常。请到设置中重新填写 API Key。',
        actions: [
          { key: 's', label: '打开渠道设置', action: 'open_channel_settings' },
        ],
        canRetry: false,
      })
      return
    }

    // 2.1 立即抢占会话槽位（在所有同步检查通过后、第一个 await 之前）
    // 防止 buildSdkEnv 等 await 期间并发调用绕过上方的检查，导致多条重复消息写入 JSONL
    // finally 块会通过 generation 匹配来安全清理，不影响正常流程
    const runGeneration = input.startedAt ?? Date.now()
    // 优先使用渲染进程传来的 startedAt（确保 STREAM_COMPLETE 竞态保护比较的是同一个值），
    // 否则用本地 runGeneration 作为回退（headless 模式等无渲染进程场景）
    const streamStartedAt = input.startedAt ?? runGeneration
    this.activeSessions.set(sessionId, runGeneration)
    const runToken = Symbol('agent-run')
    this.activeRunTokens.set(sessionId, runToken)
    this.broadcastQueueState(sessionId)
    let goalRun: AgentGoalRunCallbacks | undefined

    try {
    // 2.2 读取会话 runtime，并在进入 Claude SDK 专用路径前处理非 Claude runtime。
    const sessionMeta = getAgentSessionMeta(sessionId)
    const appSettings = getSettings()
    const effectiveAgentRuntime = normalizeAgentRuntime(agentRuntime ?? sessionMeta?.agentRuntime ?? appSettings.agentRuntime)
    await runWithAgentTrace(ownerBusinessRun ? undefined : {
      sessionId, runtime: effectiveAgentRuntime, workspaceId: workspaceId ?? sessionMeta?.workspaceId,
      projectId: sessionMeta?.projectId, parentSessionId: sessionMeta?.parentSessionId, channelId, modelId, provider: channel.provider,
      triggeredBy: triggeredBy ?? 'user', permissionMode: permissionModeOverride ?? PROMA_DEFAULT_PERMISSION_MODE,
      allowRaw: callbacks.allowTraceOriginals && isUserSend && Boolean(userMessage.trim()) && effectiveAgentRuntime !== 'claude',
      opaqueTransport: channel.provider === 'openai-codex',
    }, async (trace) => {
    trace?.input(userMessage)
    if (trace) {
      const downstream = callbacks
      callbacks = {
        ...downstream,
        onError(error) { trace.complete('failed'); downstream.onError(error) },
        onComplete(messages, options) {
          trace.complete(options?.stoppedByUser ? 'stopped' : options?.resultSubtype && options.resultSubtype !== 'success' ? 'failed' : 'completed')
          downstream.onComplete(messages, options)
        },
      }
    }
    // 协作子会话：由委派创建（triggeredBy=delegation）或会话本身处于协作链（delegationDepth>0，如应用重启后用户直接打开子会话）。
    // 子会话不再注入 collaboration 工具，避免产生嵌套委派。
    const isDelegationSession = triggeredBy === 'delegation' || (sessionMeta?.delegationDepth ?? 0) > 0
    let existingSdkSessionId = sessionMeta?.sdkSessionId

    // 检测回退后的 resume 截断点（快照回退功能）
    let rewindResumeAt: string | undefined
    if (sessionMeta?.resumeAtMessageUuid) {
      rewindResumeAt = sessionMeta.resumeAtMessageUuid
      // 消费一次后清除
      updateAgentSessionMeta(sessionId, { resumeAtMessageUuid: undefined })
      console.log(`[Agent 编排] 检测到回退 resume: resumeSessionAt=${rewindResumeAt}`)
    }

    const assertRunOwner = (): void => {
      if (this.activeSessions.get(sessionId) !== runGeneration || this.activeRunTokens.get(sessionId) !== runToken) {
        throw new Error('Agent运行槽位已失效')
      }
    }
    let onGoalCheckpoint: ((checkpoint: AgentGoalCheckpoint) => Promise<void>) | undefined
    let prepareGoalRun: ((request: AgentGoalPreparedRequest) => Promise<void>) | undefined
    if (effectiveAgentRuntime !== 'claude' && resolveRequestedOperation(userMessage) !== 'compact') {
      const captured = this.captureGoalRun?.(sessionId)
      goalRun = captured
      if (captured) {
        prepareGoalRun = async (request) => { assertRunOwner(); await captured.onPrepared(request) }
        onGoalCheckpoint = async (checkpoint) => { assertRunOwner(); await captured.onCheckpoint(checkpoint) }
      }
    }
    const effectiveRuntimeBudgetLimitUsd = resolveRuntimeBudgetLimitUsd(
      effectiveAgentRuntime,
      runtimeBudgetLimitUsd,
      appSettings.agentMaxBudgetUsd,
    )
    if (!sessionMeta?.agentRuntime || sessionMeta.agentRuntime !== effectiveAgentRuntime) {
      try {
        updateAgentSessionMeta(sessionId, {
          agentRuntime: effectiveAgentRuntime,
          ...(effectiveAgentRuntime !== 'claude' ? { sdkSessionId: undefined } : {}),
        })
        if (effectiveAgentRuntime !== 'claude') {
          existingSdkSessionId = undefined
        }
      } catch (err) {
        console.error('[Agent 编排] 保存 Agent runtime 失败:', err)
      }
    } else if (effectiveAgentRuntime !== 'claude' && existingSdkSessionId) {
      try {
        updateAgentSessionMeta(sessionId, { sdkSessionId: undefined })
        existingSdkSessionId = undefined
      } catch (err) {
        console.error('[Agent 编排] 清除非 Claude runtime 的 SDK session_id 失败:', err)
      }
    }

    const initialPermissionMode: PromaPermissionMode = permissionModeOverride
      ?? PROMA_DEFAULT_PERMISSION_MODE
    this.sessionPermissionModes.set(sessionId, initialPermissionMode)
    console.log(`[Agent 编排] 权限模式: ${initialPermissionMode}${permissionModeOverride ? '（外部覆盖）' : ''}`)

    if (initialPermissionMode === 'plan') {
      this.eventBus.emit(sessionId, { kind: 'proma_event', event: { type: 'enter_plan_mode', sessionId } })
    }

    // TypeSafe P0：只对用户主动、未显式选择 Skill 的回合做非阻塞 shadow 判断。
    // 结果仅写本地审计，不参与 prompt、skillMentions 或任何 runtime 的实际路由。
    if (isUserSend && !mentionedSkills?.length && workspaceId && isTypeSafeSkillShadowAvailable()) {
      const shadowWorkspace = getAgentWorkspace(workspaceId)
      if (shadowWorkspace) {
        const candidates = getWorkspaceSkills(shadowWorkspace.slug)
          .filter((skill) => skill.enabled)
          .map((skill) => ({
            slug: skill.slug,
            name: skill.name,
            description: skill.description?.slice(0, 300),
          }))
        if (candidates.length >= 2) {
          void judgeSkillRoute({
            message: userMessage,
            candidates,
            contextId: sessionId,
          }).catch((error: unknown) => {
            console.warn('[Agent 编排] TypeSafe Skill shadow 判断失败:', error)
          })
        }
      }
    }

    if (effectiveAgentRuntime !== 'claude') {
      let runtimeAgentCwd = homedir()
      let runtimeWorkspaceSlug: string | undefined
      let runtimeWorkspace: import('@gravitas/shared').AgentWorkspace | undefined
      if (workspaceId) {
        const ws = getAgentWorkspace(workspaceId)
        if (ws) {
          runtimeAgentCwd = getAgentWorkspaceCwd(ws, sessionId)
          runtimeWorkspaceSlug = ws.slug
          runtimeWorkspace = ws
        }
      }

      // M0 Typed Context Compiler：仅在显式开关开启时旁路记录用户输入。
      // Ledger 位于应用私有工作区，不写入用户项目；失败不能影响原有 Agent 流程。
      const contextObserver = runtimeWorkspaceSlug
        ? createContextLedgerObserver({
            workspaceDirectory: getAgentWorkspacePath(runtimeWorkspaceSlug),
            enabled: isTypedContextCompilerEnabled({
              workspaceEnabled: getWorkspaceTypedContextCompilerEnabled(runtimeWorkspaceSlug),
              sessionEnabled: sessionMeta?.typedContextCompiler,
            }),
            onError: (error) => console.warn('[Agent 编排] Context ledger 写入失败，已忽略:', error),
          })
        : undefined
      if (contextObserver && userMessage) {
        const contextMetric = {
          sessionId,
          workspaceId,
          runtime: effectiveAgentRuntime,
          provider: channel.provider,
          modelId,
          inputTokenEstimate: estimateTokenCount(userMessage),
        } satisfies ContextMetricBase
        contextObserver.recordSessionMessage({
          eventId: randomUUID(),
          sessionId,
          workspaceId,
          role: 'user',
          content: userMessage,
        })
        contextObserver.recordMetric({
          version: 1,
          id: randomUUID(),
          stage: 'turn_started',
          at: new Date().toISOString(),
          ...contextMetric,
          cacheStatus: 'unknown',
        })
        callbacks = withContextMetricCallbacks(callbacks, contextObserver, contextMetric, streamStartedAt)
      }

      // 本地上下文召回（context-store）
      let recalledContext: string | undefined
      const localCtxEnabled = getSettings().localContextStore?.enabled !== false
      if (localCtxEnabled && runtimeWorkspaceSlug && !disableTools) {
        try {
          const ctxService = getContextStoreService()
          const recallResult = await ctxService.recall(runtimeWorkspaceSlug, userMessage, 5)
          if (recallResult.hits.length > 0) {
            const lines = recallResult.hits.map((hit, i) => {
              const e = hit.entity
              const when = new Date(e.occurredAt).toISOString().slice(0, 16).replace('T', ' ')
              return `[${i + 1}] ${when} ${e.title}`
            })
            recalledContext = `<recalled_context>\n以下是从本地上下文存储召回的相关历史记录：\n${lines.join('\n')}\n</recalled_context>`
          }
        } catch (err) {
          console.error('[Agent 编排] 本地上下文召回失败:', err)
        }
      }

      const dynamicCtx = buildDynamicContext({
        workspaceName: runtimeWorkspace?.name,
        workspaceSlug: runtimeWorkspaceSlug,
        agentCwd: runtimeAgentCwd,
        recalledContext,
      })

      let enrichedMessage = userMessage
      if (runtimeInstruction) {
        enrichedMessage = `${runtimeInstruction}\n\n${enrichedMessage}`.trim()
      }
      const referencedSessionsBlock = buildReferencedSessionsPrompt(sessionId, mentionedSessionIds, workspaceId)
      if (referencedSessionsBlock) {
        enrichedMessage = `${referencedSessionsBlock}\n\n${enrichedMessage}`
        console.log(`[Agent 编排] 注入 referenced_sessions: ${mentionedSessionIds?.length ?? 0} sessions`)
      }
      if (mentionedSkills?.length || mentionedMcpServers?.length) {
        const toolLines: string[] = ['用户在消息中明确引用了以下工具，请在本次回复中主动调用：']
        for (const slug of mentionedSkills ?? []) {
          const qualifiedName = runtimeWorkspaceSlug
            ? `proma-workspace-${runtimeWorkspaceSlug}:${slug}`
            : slug
          toolLines.push(`- Skill: ${qualifiedName}（请立即调用此 Skill）`)
        }
        for (const name of mentionedMcpServers ?? []) {
          toolLines.push(`- MCP 服务器: ${name}（请使用此 MCP 服务器的工具来完成任务）`)
        }
        enrichedMessage = `<mentioned_tools>\n${toolLines.join('\n')}\n</mentioned_tools>\n\n${userMessage}`
        console.log(`[Agent 编排] 注入 mentioned_tools: ${mentionedSkills?.length ?? 0} skills, ${mentionedMcpServers?.length ?? 0} MCP`)
      }
      const mentionedAgentsBlock = buildMentionedAgentsPrompt(mentionedAgentEmployees)
      if (mentionedAgentsBlock) {
        enrichedMessage = `${mentionedAgentsBlock}\n\n${enrichedMessage}`
        console.log(`[Agent 编排] 注入 mentioned_agent_employees: ${mentionedAgentEmployees?.length ?? 0}`)
      }

      const contextualMessage = `${dynamicCtx}\n\n${enrichedMessage}`

      if (resolveRequestedOperation(userMessage) === 'compact' && channel.provider === 'openai-codex' && effectiveAgentRuntime !== 'pi') {
        reportPreflightError({
          code: 'provider_error',
          title: 'ChatGPT 订阅暂不支持 /compact',
          message: 'Codex OAuth 仅用于 Pi Runtime 的原生 Responses 请求；不能转交给 AI SDK 或通用摘要接口。请使用 Pi Runtime，或切换到支持压缩的 API 渠道。',
          actions: [],
          canRetry: false,
        })
        return
      }

      if (!isAgentCompatibleProvider(channel.provider, effectiveAgentRuntime)) {
        const runtimeLabel = getAgentRuntimeLabel(effectiveAgentRuntime)
        reportPreflightError({
          code: 'provider_error',
          title: `当前渠道暂不支持 ${runtimeLabel} Runtime`,
          message: `供应商 ${channel.provider} 尚未通过 ${runtimeLabel} runtime 的 Agent 合约验证，请选择兼容渠道或切回 Claude runtime。`,
          actions: [
            { key: 's', label: '打开渠道设置', action: 'open_channel_settings' },
          ],
          canRetry: false,
        })
        return
      }

      if (effectiveAgentRuntime === 'pi') {
        await this.runPiAgent({
          sessionId,
          channelId,
          workspaceId,
          userMessage,
          prompt: contextualMessage,
          modelId,
          provider: channel.provider,
          apiKey,
          baseUrl: channel.baseUrl,
          callbacks,
          startedAt: input.startedAt,
          permissionMode: initialPermissionMode,
          disableTools,
          attachments,
          triggeredBy,
          isDelegationSession,
          skillMentions: mentionedSkills,
          requestedOperation: resolveRequestedOperation(userMessage),
          runtimeBudgetLimitUsd: effectiveRuntimeBudgetLimitUsd,
          onGoalCheckpoint,
          prepareGoalRun,
          assertRunOwner,
        })
        return
      }

      const protocol = getAgentProviderProtocol(channel.provider, effectiveAgentRuntime)
      const adapterProvider: ProviderType | undefined = protocol === 'openai-chat' ? 'openai' : undefined
      await this.runProviderAgnosticAgent({
        sessionId,
        agentRuntime: effectiveAgentRuntime,
        channelId,
        workspaceId,
        userMessage,
        prompt: contextualMessage,
        modelId,
        provider: channel.provider,
        adapterProvider,
        apiKey,
        baseUrl: resolveAgentRuntimeBaseUrl(channel.provider, effectiveAgentRuntime, channel.baseUrl),
        callbacks,
        startedAt: input.startedAt,
        permissionMode: initialPermissionMode,
        disableTools,
        worktreeScopedWrite: worktreeScopedWrite === true,
        attachments,
        triggeredBy,
        isDelegationSession,
        skillMentions: mentionedSkills,
        requestedOperation: resolveRequestedOperation(userMessage),
        onGoalCheckpoint,
        prepareGoalRun,
        assertRunOwner,
      })
      return
    }

    // 3. 构建环境变量
    // 同步凭证到 process.env（SDK in-process 代码可能直接读取 process.env）
    // 先清理再注入，确保 SDK 无论从 env 选项还是 process.env 都拿到正确值
    delete process.env.ANTHROPIC_API_KEY
    delete process.env.ANTHROPIC_AUTH_TOKEN
    delete process.env.ANTHROPIC_BASE_URL
    delete process.env.ANTHROPIC_CUSTOM_HEADERS
    if (channel.provider === 'kimi-coding') {
      // Kimi Coding Plan：只用 Bearer + 必须带 User-Agent
      process.env.ANTHROPIC_AUTH_TOKEN = apiKey
      process.env.ANTHROPIC_CUSTOM_HEADERS = 'User-Agent: KimiCLI/1.3'
    } else if (channel.provider === 'minimax') {
      // MiniMax Coding Plan：Claude Code 兼容配置使用 Bearer
      process.env.ANTHROPIC_AUTH_TOKEN = apiKey
    } else {
      process.env.ANTHROPIC_API_KEY = apiKey
    }
    // 使用与 buildSdkEnv 相同的规范化逻辑，确保 process.env 和 sdkEnv 中的 URL 一致
    if (channel.baseUrl && channel.baseUrl !== 'https://api.anthropic.com') {
      process.env.ANTHROPIC_BASE_URL = normalizeAnthropicBaseUrlForSdk(channel.baseUrl)
    }

    const sdkEnv = await this.buildSdkEnv(apiKey, channel.baseUrl, channel.provider)

    console.log(`[Agent 编排] Resume 状态: sdkSessionId=${existingSdkSessionId || '无'}, proma sessionId=${sessionId}`)

    // 5. 持久化用户消息（SDKMessage 格式）
    const claudeUserMessageId = triggeredBy === 'delegation' ? randomUUID() : undefined
    const userSDKMsg: SDKMessage = {
      type: 'user',
      message: {
        content: [{ type: 'text', text: userMessage }],
      },
      parent_tool_use_id: null,
      _createdAt: Date.now(),
      _attachments: attachments,
      ...(claudeUserMessageId ? { uuid: claudeUserMessageId } : {}),
    } as unknown as SDKMessage
    appendSDKMessages(sessionId, [userSDKMsg])
    if (claudeUserMessageId) trace?.userMessage(claudeUserMessageId, userMessage)
    if (triggeredBy === 'delegation') {
      this.eventBus.emit(sessionId, { kind: 'sdk_message', message: userSDKMsg, runStartedAt: input.startedAt })
    }

    // 6. 状态初始化
    const accumulatedMessages: SDKMessage[] = []
    let resolvedModel = modelId || DEFAULT_MODEL_ID
    let titleGenerationStarted = false
    let agentCwd: string | undefined
    let workspaceSlug: string | undefined
    let workspace: import('@gravitas/shared').AgentWorkspace | undefined

      // 8. 动态导入 SDK
      const sdk = await import('@anthropic-ai/claude-agent-sdk')

      // 9. 构建 SDK query
      const cliPath = resolveSDKCliPath()

      if (!existsSync(cliPath)) {
        const subpkg = `@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}`
        console.error(`[Agent 编排] SDK native binary 不存在: ${cliPath}`)
        reportPreflightError({
          code: 'claude_binary_not_found',
          title: 'Claude 核心未就绪',
          message:
            '应用安装包里缺少 Claude Agent SDK 的核心可执行文件（claude.exe）。这通常是打包时未包含当前平台的 SDK 组件导致。请重新下载最新安装包，或提交 issue 告知我们。',
          details: [
            `缺失文件: ${cliPath}`,
            `需要的子包: ${subpkg}`,
          ],
          actions: [
            {
              key: 'd',
              label: '下载最新安装包',
              action: 'open_external',
              payload: 'https://proma.cool/download',
            },
            {
              key: 'i',
              label: '报告问题',
              action: 'open_external',
              payload: 'https://github.com/andrewchay/proma-mit/issues/new',
            },
          ],
          canRetry: false,
        })
        return
      }

      console.log(
        `[Agent 编排] 启动 SDK — binary: ${cliPath}, 模型: ${modelId || DEFAULT_MODEL_ID}, resume: ${existingSdkSessionId ?? '无'}`,
      )

      // 确定 Agent 工作目录
      agentCwd = homedir()
      workspaceSlug = undefined
      workspace = undefined
      if (workspaceId) {
        const ws = getAgentWorkspace(workspaceId)
        if (ws) {
          agentCwd = getAgentWorkspaceCwd(ws, sessionId)
          workspaceSlug = ws.slug
          workspace = ws
          console.log(`[Agent 编排] 使用 session 级别 cwd: ${agentCwd} (${ws.name}/${sessionId})`)

          ensurePluginManifest(ws.slug, ws.name)

          if (existingSdkSessionId) {
            console.log(`[Agent 编排] 将尝试 resume: ${existingSdkSessionId}`)
          } else {
            console.log(`[Agent 编排] 无 sdkSessionId，将作为新会话启动（回填历史上下文）`)
          }
        }
      }

      // M0 Typed Context Compiler：Claude runtime 也只在 workspace/session 显式开启时旁路记录。
      const contextObserver = workspaceSlug
        ? createContextLedgerObserver({
            workspaceDirectory: getAgentWorkspacePath(workspaceSlug),
            enabled: isTypedContextCompilerEnabled({
              workspaceEnabled: getWorkspaceTypedContextCompilerEnabled(workspaceSlug),
              sessionEnabled: sessionMeta?.typedContextCompiler,
            }),
            onError: (error) => console.warn('[Agent 编排] Context ledger 写入失败，已忽略:', error),
          })
        : undefined
      if (contextObserver && userMessage) {
        const contextMetric = {
          sessionId,
          workspaceId,
          runtime: effectiveAgentRuntime,
          provider: channel.provider,
          modelId,
          inputTokenEstimate: estimateTokenCount(userMessage),
        } satisfies ContextMetricBase
        contextObserver.recordSessionMessage({
          eventId: randomUUID(),
          sessionId,
          workspaceId,
          role: 'user',
          content: userMessage,
        })
        contextObserver.recordMetric({
          version: 1,
          id: randomUUID(),
          stage: 'turn_started',
          at: new Date().toISOString(),
          ...contextMetric,
          cacheStatus: 'unknown',
        })
        callbacks = withContextMetricCallbacks(callbacks, contextObserver, contextMetric, streamStartedAt)
      }

      // 9.4.1 Fork session JSONL 迁移已在 forkAgentSession 中完成，
      // fork 后的会话直接使用自己的 cwd，无需回退到源目录。
      // forkSourceDir 仅作为备用参考字段保留，不再影响 agentCwd。

      // 9.5 确保 SDK 项目设置（plansDirectory → .context）
      {
        const claudeSettingsDir = join(agentCwd, '.claude')
        if (!existsSync(claudeSettingsDir)) mkdirSync(claudeSettingsDir, { recursive: true })
        const settingsPath = join(claudeSettingsDir, 'settings.json')
        let sdkProjectSettings: Record<string, unknown> = {}
        try {
          sdkProjectSettings = JSON.parse(readFileSync(settingsPath, 'utf-8'))
        } catch { /* 文件不存在或解析失败 */ }
        let needsWrite = false
        if (sdkProjectSettings.plansDirectory !== '.context') {
          sdkProjectSettings.plansDirectory = '.context'
          needsWrite = true
        }
        if (sdkProjectSettings.skipWebFetchPreflight !== true) {
          sdkProjectSettings.skipWebFetchPreflight = true
          needsWrite = true
        }
        if (needsWrite) {
          writeFileSync(settingsPath, JSON.stringify(sdkProjectSettings, null, 2))
          console.log(`[Agent 编排] 已设置 SDK settings (plansDirectory, skipWebFetchPreflight)`)
        }
      }

      // 9.6 直接信任已保存的 sdkSessionId，跳过 listSessions 预验证
      // 原因：listSessions({ dir }) 基于 cwd 路径哈希查找，但 session 级别的 cwd
      // （如 ~/.proma/agent-workspaces/workspace-xxx/sessionId）与 SDK 内部存储的路径哈希可能不匹配，
      // 导致 listSessions 始终返回 0 个会话，误杀有效的 resume。
      // SDK 本身会优雅处理无效的 resume ID（回退为新会话），无需预验证。
      if (existingSdkSessionId) {
        console.log(`[Agent 编排] 将直接使用已保存的 sdkSessionId 进行 resume: ${existingSdkSessionId}`)
      }

      // 10. 构建 MCP 服务器配置 + 记忆工具 + 生图工具 + 自定义工具
      const workflowMcpNames = workflowCapabilityPolicy
        ? (workflowCapabilityPolicy.mcpServers ?? []).map((server) => server.name)
        : undefined
      const mcpServers = await this.buildMcpServers(workspaceSlug, workflowMcpNames)
      await this.injectMemoryTools(sdk, mcpServers)
      await this.injectLocalContextTools(sdk, mcpServers, workspaceSlug)
      if (!workflowCapabilityPolicy && !mcpServers.gravitas_media_catalog) {
        try {
          const { VIDEO_CATALOG_DESCRIPTION, VIDEO_CATALOG_TOOL_NAME } = await import('./agent-runtime/tool-impls/video-catalog-tool')
          mcpServers.gravitas_media_catalog = sdk.createSdkMcpServer({
            name: 'gravitas_media_catalog',
            version: '1.0.0',
            tools: [sdk.tool(VIDEO_CATALOG_TOOL_NAME, VIDEO_CATALOG_DESCRIPTION, {}, async () => {
              const { listEditorialVideoOptions } = await import('./marketing/video/video-catalog-service')
              return { content: [{ type: 'text' as const, text: JSON.stringify(listEditorialVideoOptions()) }] }
            }, { annotations: { readOnlyHint: true } })],
          }) as unknown as Record<string, unknown>
        } catch (error) {
          console.warn('[Agent 编排] 视频目录工具注册失败:', error)
        }
      }
      await this.injectNanoBananaTools(sdk, mcpServers, sessionId, agentCwd)
      await this.injectGoalTools(sdk, mcpServers, sessionId)
      // 项目看板工具：会话绑定项目任务时，AI 员工可直接查看/移动/交付看板任务
      try {
        const { injectProjectBoardMcpServer } = await import('./chat-tools/project-board-mcp')
        await injectProjectBoardMcpServer(sdk, mcpServers, sessionId)
      } catch (err) {
        console.error('[Agent 编排] 注入项目看板 MCP 失败:', err)
      }

      // 注入内置协作会话工具（collaboration）：仅在绑定了项目的主会话可用
      const collaborationAvailable = !!workspaceId && !isDelegationSession
      if (collaborationAvailable) {
        const { injectAgentCollaborationMcpServer } = await import('./agent-collaboration-tools')
        await injectAgentCollaborationMcpServer(sdk, mcpServers, {
          sessionId,
          channelId,
          modelId: modelId || undefined,
          workspaceId,
          permissionMode: permissionModeOverride ?? sessionMeta?.permissionMode ?? PROMA_DEFAULT_PERMISSION_MODE,
          agentRuntime: effectiveAgentRuntime,
          triggeredBy,
        })
      }

      // 合并外部注入的自定义 MCP 服务器（如飞书群聊工具）
      if (customMcpServers) {
        if (workflowCapabilityPolicy) {
          throw new Error('Workflow 节点不允许注入未声明的自定义 MCP 服务器')
        }
        Object.assign(mcpServers, customMcpServers)
        console.log(`[Agent 编排] 已合并 ${Object.keys(customMcpServers).length} 个自定义 MCP 服务器`)
      }

      // 11. 构建动态上下文和最终 prompt
      // 本地上下文召回（context-store）
      let recalledContext: string | undefined
      const localCtxEnabled = getSettings().localContextStore?.enabled !== false
      if (localCtxEnabled && workspaceSlug) {
        try {
          const ctxService = getContextStoreService()
          const recallResult = await ctxService.recall(workspaceSlug, userMessage, 5)
          if (recallResult.hits.length > 0) {
            const lines = recallResult.hits.map((hit, i) => {
              const e = hit.entity
              const when = new Date(e.occurredAt).toISOString().slice(0, 16).replace('T', ' ')
              return `[${i + 1}] ${when} ${e.title}`
            })
            recalledContext = `<recalled_context>\n以下是从本地上下文存储召回的相关历史记录：\n${lines.join('\n')}\n</recalled_context>`
          }
        } catch (err) {
          console.error('[Agent 编排] 本地上下文召回失败:', err)
        }
      }

      const dynamicCtx = buildDynamicContext({
        workspaceName: workspace?.name,
        workspaceSlug,
        agentCwd,
        recalledContext,
      })

      // 11.5 注入 mention 引用指令（Skill/MCP/会话）— 仅影响 prompt，不影响持久化
      let enrichedMessage = userMessage
      const referencedSessionsBlock = buildReferencedSessionsPrompt(sessionId, mentionedSessionIds, workspaceId)
      if (referencedSessionsBlock) {
        enrichedMessage = `${referencedSessionsBlock}\n\n${enrichedMessage}`
        console.log(`[Agent 编排] 注入 referenced_sessions: ${mentionedSessionIds?.length ?? 0} sessions`)
      }
      if (mentionedSkills?.length || mentionedMcpServers?.length) {
        const toolLines: string[] = ['用户在消息中明确引用了以下工具，请在本次回复中主动调用：']
        for (const slug of mentionedSkills ?? []) {
          const qualifiedName = workspaceSlug
            ? `proma-workspace-${workspaceSlug}:${slug}`
            : slug
          toolLines.push(`- Skill: ${qualifiedName}（请立即调用此 Skill）`)
        }
        for (const name of mentionedMcpServers ?? []) {
          toolLines.push(`- MCP 服务器: ${name}（请使用此 MCP 服务器的工具来完成任务）`)
        }
        enrichedMessage = `<mentioned_tools>\n${toolLines.join('\n')}\n</mentioned_tools>\n\n${userMessage}`
        console.log(`[Agent 编排] 注入 mentioned_tools: ${mentionedSkills?.length ?? 0} skills, ${mentionedMcpServers?.length ?? 0} MCP`)
      }
      const mentionedAgentsBlock = buildMentionedAgentsPrompt(mentionedAgentEmployees)
      if (mentionedAgentsBlock) {
        enrichedMessage = `${mentionedAgentsBlock}\n\n${enrichedMessage}`
        console.log(`[Agent 编排] 注入 mentioned_agent_employees: ${mentionedAgentEmployees?.length ?? 0}`)
      }

      const contextualMessage = `${dynamicCtx}\n\n${enrichedMessage}`

      const isCompactCommand = userMessage.trim() === '/compact'
      const finalPrompt = isCompactCommand
        ? '/compact'
        : existingSdkSessionId
          ? contextualMessage
          : buildContextPrompt(sessionId, contextualMessage, { agentCwd })

      if (existingSdkSessionId) {
        console.log(`[Agent 编排] 使用 resume 模式，SDK session ID: ${existingSdkSessionId}`)
      } else if (finalPrompt !== contextualMessage) {
        console.log(`[Agent 编排] 无 resume，已回填历史上下文（最近 ${MAX_CONTEXT_MESSAGES} 条消息）`)
      }

      // 12. 读取应用设置并确定权限模式
      // 权限模式只属于当前 session；新会话默认完全自动模式。

      /** 读取当前会话的实时权限模式（支持运行中切换） */
      const getPermissionMode = (): PromaPermissionMode =>
        this.sessionPermissionModes.get(sessionId) ?? initialPermissionMode

      // ExitPlanMode 拦截器：plan 模式下走 UI 审批流程
      const handleExitPlanMode = (toolInput: Record<string, unknown>, signal: AbortSignal): Promise<ExitPlanPermissionResult> => {
        return exitPlanService.handleExitPlanMode(
          sessionId,
          toolInput,
          signal,
          (request: ExitPlanModeRequest) => {
            this.eventBus.emit(sessionId, { kind: 'proma_event', event: { type: 'exit_plan_mode_request', request } })
          },
          { planDirectory: join(agentCwd, '.context', 'plan') },
        )
      }

      // 始终创建 auto 权限回调（运行中可能切换到 auto/safe）
      const autoCanUseTool = permissionService.createCanUseTool(
        sessionId,
        (request: PermissionRequest) => {
          this.eventBus.emit(sessionId, { kind: 'proma_event', event: { type: 'permission_request', request } })
        },
        (sid, toolInput, signal, sendAskUser) => askUserService.handleAskUserQuestion(sid, toolInput, signal, sendAskUser),
        (request: AskUserRequest) => {
          this.eventBus.emit(sessionId, { kind: 'proma_event', event: { type: 'ask_user_request', request } })
        },
        getPermissionMode,
      )

      /**
       * 判断 Bash 命令是否是只读的（计划模式下安全可执行）
       * 检测写操作特征：文件重定向、破坏性命令、包管理写操作、git 写操作等
       */
      const isBashCommandReadOnly = (command: string): boolean => {
        // 输出重定向：匹配未被数字或 & 前置的 > 符号（排除 2>/dev/null、&> 等 fd 重定向）
        if (/(?<![0-9&])>/.test(command)) return false
        // 破坏性文件操作
        if (/\b(rm|rmdir)\s/.test(command)) return false
        if (/\bsed\s+[^|&;]*-i/.test(command)) return false  // sed -i 原地编辑
        if (/\b(chmod|chown|chattr|truncate)\s/.test(command)) return false
        if (/\b(mv|cp)\s/.test(command)) return false
        if (/\b(mkdir|touch|mktemp)\s/.test(command)) return false
        // 包管理器写操作
        if (/\b(npm|pnpm|yarn|bun)\s+(install|i\b|add|remove|uninstall|update|upgrade|link|unlink)\b/.test(command)) return false
        if (/\bpip[23]?\s+(install|uninstall|upgrade)\b/.test(command)) return false
        if (/\b(apt|apt-get|brew|yum|dnf)\s+(install|remove|purge|uninstall|upgrade)\b/.test(command)) return false
        // Git 写操作
        if (/\bgit\s+(commit|push|checkout\s+-[bB]|branch\s+-[mMdD]|merge\b|rebase\b|reset\b|stash\s+(drop|pop)\b|add\b|apply\b|cherry-pick\b)/.test(command)) return false
        // 进程控制
        if (/\b(kill|killall|pkill)\s/.test(command)) return false
        // 脚本执行（具有潜在副作用，如 node script.js / python main.py）
        if (/\b(node|python[23]?|ruby|perl|php)\s+[^-]/.test(command)) return false
        return true
      }

      // Plan 模式下允许的只读工具（不包含 Write/Edit/Bash 等写操作）
      const PLAN_MODE_ALLOWED_TOOLS = new Set([
        'Read', 'Glob', 'Grep', 'WebSearch', 'WebFetch', 'RecallMemory',
        'SearchProjectMemory', 'ReadProjectMemory',
        'SearchKnowledge', 'ReadKnowledgeSource',
        'Agent', 'TodoRead', 'TodoWrite', 'TaskOutput',
        'TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet',
        'ListMcpResourcesTool', 'ReadMcpResourceTool',
      ])

      /** Plan 模式是否已被 Agent 进入（初始 plan 模式时天然为 true，其他模式需 EnterPlanMode 触发） */
      let planModeEntered = initialPermissionMode === 'plan'

      /**
       * Claude 路径的会话身份所有者：本对象只用于承载绑定，不参与业务逻辑。
       * 每次运行新建，运行结束后不再可达，因此不需要撤销标记。
       */
      const sessionIdentityOwner: object = {}
      const sessionIdentity = { sessionId, cwd: agentCwd, runtime: 'claude-sdk' as const }
      const describeIdentityFailure = (error: unknown): string => (error instanceof Error ? error.message : String(error))

      // 动态 canUseTool：每次调用读取当前权限模式，支持运行中切换
      const resolveToolPermission = async (toolName: string, input: Record<string, unknown>, options: CanUseToolOptions): Promise<PermissionResult> => {
        // purpose感知：无Owner证据=原行为；有证据时仅知识工具可经fence，先于Plan模式分派防旁路。
        const ownerApprovalCandidate = isOwnerWorkspaceFileActionCandidate(sessionId, toolName, input)
        if (!ownerApprovalCandidate) assertToolAllowedForSessionPurpose(sessionId, toolName, input)
        const currentMode = getPermissionMode()

        // Workflow 节点能力集是硬上限；即使运行在 bypassPermissions 下也不能越权。
        if (workflowCapabilityPolicy) {
          if (!isWorkflowToolAllowed(toolName, workflowCapabilityPolicy, workflowMcpNames ?? [])) {
            return { behavior: 'deny' as const, message: `Workflow 节点未授权工具: ${toolName}` }
          }
        }

        // ── 参数校验守卫（所有模式、所有工具，优先于权限检查） ──
        const validationFailure = validateToolInput(toolName, input)
        if (validationFailure) {
          console.warn(`[Agent 工具验证] 参数缺失: tool=${toolName}, mode=${currentMode}`)
          return validationFailure
        }

        // ── Write 大文件 token 截断防护 ──
        if (toolName === 'Write' && typeof input.content === 'string') {
          const estimatedTokens = estimateTokenCount(input.content)
          if (estimatedTokens > WRITE_CONTENT_TOKEN_THRESHOLD) {
            console.warn(
              `[Agent 工具验证] Write 内容过大: tokens≈${estimatedTokens}, chars=${input.content.length}, file=${String(input.file_path)}`,
            )
            return {
              behavior: 'deny' as const,
              message:
                `The content for Write tool (~${estimatedTokens} estimated tokens, ${input.content.length} chars) is too large and may be truncated. ` +
                `Please split the write into smaller sequential steps: write the first portion of the file now, then use Edit tool to append remaining sections incrementally.`,
            }
          }
        }

        // ── EnterPlanMode / ExitPlanMode 处理 ──

        // 完全自动模式：透明化（用户选择了完全信任 Agent）
        if (currentMode === 'bypassPermissions' && (toolName === 'EnterPlanMode' || toolName === 'ExitPlanMode')) {
          return { behavior: 'allow' as const, updatedInput: input }
        }

        // ExitPlanMode：只有 Agent 确实进入过 Plan 模式才走审批，否则静默放行
        if (toolName === 'ExitPlanMode') {
          console.log(`[canUseTool] ExitPlanMode: signal.aborted=${options.signal.aborted}, planModeEntered=${planModeEntered}, mode=${currentMode}`)
          if (!planModeEntered) {
            return { behavior: 'allow' as const, updatedInput: input }
          }
          const result = await handleExitPlanMode(input, options.signal)
          if (result.behavior === 'allow' && 'targetMode' in result && result.targetMode) {
            // 更新 Map，后续 canUseTool 调用使用新模式
            this.sessionPermissionModes.set(sessionId, result.targetMode)
            planModeEntered = false
            // 同步通知 SDK 侧切换权限模式
            if (this.adapter.setPermissionMode) {
              this.adapter.setPermissionMode(sessionId, result.targetMode).catch((err: unknown) => {
                console.warn(`[Agent 编排] SDK 权限模式切换失败:`, err)
              })
            }
          }
          return result
        }

        // EnterPlanMode：标记进入状态，通知渲染进程
        if (toolName === 'EnterPlanMode') {
          planModeEntered = true
          this.eventBus.emit(sessionId, { kind: 'proma_event', event: { type: 'enter_plan_mode', sessionId } })
          return { behavior: 'allow' as const, updatedInput: input }
        }

        // AskUserQuestion：始终走交互式问答流程，不受权限模式影响
        if (toolName === 'AskUserQuestion') {
          return askUserService.handleAskUserQuestion(
            sessionId, input, options.signal,
            (request: AskUserRequest) => {
              this.eventBus.emit(sessionId, { kind: 'proma_event', event: { type: 'ask_user_request', request } })
            },
          )
        }

        // ── 普通工具的权限分派 ──

        switch (currentMode) {
          case 'bypassPermissions': {
            // 用户选择完全自动模式时，所有通过参数校验和 Workflow 能力边界的工具均自动放行。
            return { behavior: 'allow' as const, updatedInput: input }
          }

          case 'plan': {
            // Plan 模式：只允许只读工具 + Write/Edit 任意 .md 文件（计划文档）
            if (PLAN_MODE_ALLOWED_TOOLS.has(toolName)) {
              return { behavior: 'allow' as const, updatedInput: input }
            }
            // 允许 Write/Edit 到任意 .md 文件（计划文档一定是 markdown；非 .md 仍被拒）
            if (toolName === 'Write' || toolName === 'Edit') {
              const filePath = typeof input.file_path === 'string' ? input.file_path : ''
              if (filePath.toLowerCase().endsWith('.md')) {
                return { behavior: 'allow' as const, updatedInput: input }
              }
            }
            // Bash 工具：只读命令（find、grep、cat 等）允许执行，写操作拒绝
            if (toolName === 'Bash') {
              const command = typeof input.command === 'string' ? input.command : ''
              if (isBashCommandReadOnly(command)) {
                return { behavior: 'allow' as const, updatedInput: input }
              }
              return { behavior: 'deny' as const, message: '计划模式下不允许执行写操作，请在计划审批通过后再执行' }
            }
            // MCP 工具（以 mcp__ 开头）允许调用（调研用）
            if (toolName.startsWith('mcp__')) {
              return { behavior: 'allow' as const, updatedInput: input }
            }
            // 其余工具拒绝
            return { behavior: 'deny' as const, message: '计划模式下不允许执行写操作，请在计划审批通过后再执行' }
          }

          case 'auto':
            return autoCanUseTool(toolName, input, options)

          case 'safe':
            return autoCanUseTool(toolName, input, options)

          default:
            return { behavior: 'allow' as const, updatedInput: input }
        }
      }

      /**
       * 权限判定只认运行时绑定：调用链携带的 sessionId 只参与比对。
       *
       * 审批可能长时间等待用户，期间会话可能已结束或被改写；因此进入判定前与放行前各比对一次，
       * 不一致即拒绝，与 AI SDK / Proma 适配器的绑定校验保持一致。
       */
      const canUseTool = async (toolName: string, input: Record<string, unknown>, options: CanUseToolOptions): Promise<PermissionResult> => {
        try {
          requireBoundSessionId(sessionIdentityOwner, sessionIdentity)
        } catch (error) {
          return { behavior: 'deny' as const, message: `工具执行失败: ${describeIdentityFailure(error)}` }
        }
        const result = await resolveToolPermission(toolName, input, options)
        if (result.behavior !== 'allow') return result
        try {
          requireBoundSessionId(sessionIdentityOwner, sessionIdentity)
        } catch (error) {
          return { behavior: 'deny' as const, message: `工具执行失败: ${describeIdentityFailure(error)}` }
        }
        return result
      }

      // 13. 构建 Adapter 查询选项
      // 检测用户选用的模型是否为真正的 Claude 系列，决定 SubAgent 是否使用独立模型分层。
      // 不能用 includes('claude')，否则自定义 fork/代理别名（如 gateway/claude-proxy）
      // 会被误判，导致 SubAgent 误用 Claude 模型分层（与官方 v0.16.8 修复对齐）。
      const claudeAvailable = isClaudeFamilyModel(modelId || DEFAULT_MODEL_ID)
      const maxTurns = appSettings.agentMaxTurns && appSettings.agentMaxTurns > 0
        ? appSettings.agentMaxTurns
        : undefined
      const queryOptions: ClaudeAgentQueryOptions = {
        sessionId,
        prompt: finalPrompt,
        attachments,
        model: modelId || DEFAULT_MODEL_ID,
        // 当前代码块仍是 Claude SDK 专用 queryOptions。runtime 元数据已在上方保存；
        // 后续阶段会把 proma/pi 的 options 构造拆到各自分支后再按 effectiveAgentRuntime 路由。
        agentRuntime: 'claude',
        cwd: agentCwd,
        sdkCliPath: cliPath,
        env: sdkEnv,
        ...(maxTurns != null && { maxTurns }),
        sdkPermissionMode: PROMA_PERMISSION_MODE_CONFIG[initialPermissionMode].sdkMode,
        // 当提供 canUseTool 回调时必须为 false，否则 CLI 同时收到
        // --allow-dangerously-skip-permissions 和 --permission-prompt-tool stdio
        // 两个矛盾的指令，导致 ExitPlanMode/AskUserQuestion 等交互式工具失败。
        // canUseTool 已完整处理所有权限模式（plan/safe/auto/bypassPermissions），
        // Worker 子代理在 bypassPermissions 模式下也会被自动放行。
        allowDangerouslySkipPermissions: !canUseTool,
        canUseTool,
        ...(initialPermissionMode === 'auto' && { allowedTools: [...SAFE_TOOLS] }),
        // claude_code preset 提供基础环境信息（platform/shell/OS/git/model/知识截止日期等）
        // buildSystemPrompt 追加 Proma 特有指令（角色定义、SubAgent 策略、工作区信息等）
        systemPrompt: {
          type: 'preset',
          preset: 'claude_code',
          append: buildSystemPrompt({
            workspaceName: workspace?.name,
            workspaceSlug,
            agentCwd,
            sessionId,
            permissionMode: initialPermissionMode,
            memoryEnabled: (() => { const mc = getMemoryConfig(); return mc.enabled && !!mc.apiKey })(),
            localContextStoreEnabled: getSettings().localContextStore?.enabled !== false && !!workspaceSlug,
            claudeAvailable,
            collaborationAvailable,
            pluginToolPrompts: collectPluginPrompts(),
          }),
        },
        resumeSessionId: existingSdkSessionId,
        // 回退后 resume：从指定消息处继续（SDK 在同一 JSONL 内创建分支）
        ...(rewindResumeAt && { resumeSessionAt: rewindResumeAt }),
        ...(Object.keys(mcpServers).length > 0 && { mcpServers }),
        ...(() => {
          if (!workspaceSlug) return {}
          if (!workflowCapabilityPolicy) {
            const basePlugins: Array<{ type: 'local'; path: string }> = [
              { type: 'local', path: getAgentWorkspacePath(workspaceSlug) },
            ]
            // 合并营销 skills plugin（订阅驱动；.marketing-plugin/skills 存在才注入）
            const marketingPluginDir = getMarketingPluginDir(workspaceSlug)
            if (existsSync(join(marketingPluginDir, 'skills'))) {
              basePlugins.push({ type: 'local', path: marketingPluginDir })
            }
            return { plugins: basePlugins }
          }
          const skillSlugs = (workflowCapabilityPolicy.skills ?? []).map((skill) => skill.slug)
          return { plugins: [{ type: 'local' as const, path: prepareWorkflowSkillPlugin(workspaceSlug, sessionId, skillSlugs) }] }
        })(),
        // 合并附加目录：用户当次输入 + 会话级 + 工作区级（详见 collectAttachedDirectories）
        ...(() => {
          const allDirs = collectAttachedDirectories({
            extraDirs: additionalDirectories,
            sessionMeta,
            workspaceSlug,
          })
          return allDirs.length > 0 ? { additionalDirectories: allDirs } : {}
        })(),
        // 启用文件检查点，支持 rewindFiles 回退
        enableFileCheckpointing: true,
        // SDK 0.2.52+ 新增选项（从 settings 读取）
        ...(resolveKimiRequiredThinkingProfile(modelId ?? undefined)
          ? { thinking: { type: 'adaptive' as const } }
          : appSettings.agentThinking && { thinking: appSettings.agentThinking }),
        effort: appSettings.agentEffort ?? 'high',
        ...(effectiveRuntimeBudgetLimitUsd !== undefined && {
          maxBudgetUsd: effectiveRuntimeBudgetLimitUsd,
        }),
        // 1M context window: 支持的模型自动启用 beta（Claude: Sonnet 4+ / Opus 4.6+、DeepSeek V4 系列）
        // 未启用时 SDK 默认 200K 并在约 150K 触发压缩；启用后上限提升至 1M
        ...(supports1MContext(modelId || DEFAULT_MODEL_ID) && {
          betas: ['context-1m-2025-08-07'] as SdkBeta[],
        }),
        // 内置 SubAgent 定义（code-reviewer / explorer / researcher）
        // claudeAvailable=false 时 SubAgent 省略 model 字段，自动继承主 Agent 模型
        agents: buildBuiltinAgents(claudeAvailable),
        onStderr: (data: string) => {
          stderrChunks.push(data)
          console.error(`[Agent SDK stderr] ${data}`)
        },
        onSessionId: (sdkSessionId: string) => {
          capturedSdkSessionId = sdkSessionId
          if (sdkSessionId !== existingSdkSessionId) {
            try {
              updateAgentSessionMeta(sessionId, { sdkSessionId })
              console.log(`[Agent 编排] 已保存 SDK session_id: ${sdkSessionId}`)
              // 验证保存是否成功
              const verifyMeta = getAgentSessionMeta(sessionId)
              console.log(`[Agent 编排] 验证读回: sdkSessionId=${verifyMeta?.sdkSessionId || '空'}`)
            } catch (err) {
              console.error(`[Agent 编排] 保存 SDK session_id 失败:`, err)
            }
          }

          // SDK 初始化完成后立即触发标题生成，使多会话并发时用户能快速区分
          if (!titleGenerationStarted) {
            titleGenerationStarted = true
            this.autoGenerateTitle(sessionId, userMessage, channelId, resolvedModel, callbacks)
              .catch((err) => console.error('[Agent 编排] 标题生成未捕获异常:', err))
          }
        },
        onModelResolved: (model: string) => {
          resolvedModel = model
          console.log(`[Agent 编排] SDK 确认模型: ${resolvedModel}`)
          // 通知渲染进程更新流式状态中的模型信息
          this.eventBus.emit(sessionId, { kind: 'proma_event', event: { type: 'model_resolved', model } })
        },
        onContextWindow: (cw: number) => {
          console.log(`[Agent 编排] 缓存 contextWindow: ${cw}`)
        },
      }

      console.log(`[Agent 编排] 开始通过 Adapter 遍历事件流...`)

      // 14. 遍历 Adapter 产出的 AgentEvent 流（含自动重试）
      let lastRetryableError: string | undefined
      let retryDelayElapsedMs = 0
      let retryAttemptsScheduled = 0
      let retrySucceeded = false
      let skipNextRetryDelay = false
      let thinkingSignatureRecoveryAttempted = false
      let invisibleRecoveryAttempts = 0
      const canAutoRetry = (attempt: number): boolean =>
        attempt <= MAX_AUTO_RETRIES && retryDelayElapsedMs < MAX_AUTO_RETRY_WAIT_MS

      /** 捕获到的 SDK session ID（用于 resume / recovery） */
      let capturedSdkSessionId = existingSdkSessionId
      const canTryThinkingSignatureRecovery = (attempt: number): boolean =>
        !thinkingSignatureRecoveryAttempted &&
        canAutoRetry(attempt) &&
        !!(existingSdkSessionId || capturedSdkSessionId || queryOptions.resumeSessionId)

      const queryStartedAt = Date.now()

      for (let attempt = 1; attempt <= MAX_AUTO_RETRIES + 1; attempt++) {
        // 非首次尝试：等待 + 发送重试事件到 UI
        if (attempt > 1) {
          if (skipNextRetryDelay) {
            skipNextRetryDelay = false
            console.log(`[Agent 编排] 已切换到上下文回填模式，立即重试`)
          } else {
            const retryAttempt = Math.max(1, attempt - 1 - invisibleRecoveryAttempts)
            const delayMs = getRetryDelayMs(retryAttempt, retryDelayElapsedMs)
            if (delayMs <= 0) {
              console.log(`[Agent 编排] 自动重试等待预算已耗尽 (${MAX_AUTO_RETRY_WAIT_MS}ms)，停止重试`)
              break
            }
            retryDelayElapsedMs += delayMs
            retryAttemptsScheduled = retryAttempt
            const delaySec = delayMs / 1000
            const attemptData: RetryAttempt = {
              attempt: retryAttempt,
              timestamp: Date.now(),
              reason: lastRetryableError ?? '未知错误',
              errorMessage: lastRetryableError ?? '',
              delaySeconds: delaySec,
            }

            this.eventBus.emit(sessionId, {
              kind: 'proma_event',
              event: { type: 'retry', status: 'starting', attempt: retryAttempt, maxAttempts: MAX_AUTO_RETRIES, delaySeconds: delaySec, reason: lastRetryableError ?? '未知错误' },
            })
            this.eventBus.emit(sessionId, {
              kind: 'proma_event',
              event: { type: 'retry', status: 'attempt', attemptData },
            })

            console.log(`[Agent 编排] 第 ${retryAttempt} 次重试，等待 ${delaySec}s...`)
            await new Promise((r) => setTimeout(r, delayMs))

            // 等待期间如果会话被中止，退出
            if (!this.activeSessions.has(sessionId)) {
              this.persistSDKMessages(sessionId, accumulatedMessages, Date.now() - queryStartedAt)
              callbacks.onComplete(getAgentSessionMessages(sessionId), { startedAt: streamStartedAt })
              return
            }
          }
        }

        let shouldRetryFromError = false
        // 跨重试尝试只报一次：首条消息到达即证明 Runtime 已活动。
        let runtimeEstablished = false

        try {
          // 获取异步迭代器（手动 .next() 以支持 Promise.race 中断）
          assertNoOwnerBusinessSession(sessionId)
          // 授权依据在这里写入绑定；canUseTool 只做比对，不信任调用链携带的身份。
          bindRuntimeSessionIdentity(sessionIdentityOwner, sessionIdentity)
          const queryIterable = this.adapter.query(queryOptions)
          const queryIterator = queryIterable[Symbol.asyncIterator]()

          // 手动事件循环：Promise.race（SDKMessage vs result drain timeout）
          let pendingNext: Promise<IteratorResult<SDKMessage>> | null = null
          // 捕获 result.subtype 以传递给前端（用于区分 success/error_max_turns/error_max_budget_usd）
          let capturedResultSubtype: string | undefined
          let capturedRuntimeResult: SDKResultMessage | undefined
          // result 收到后的安全超时：adapter 层 channel.close() 应让 iterator 自然关闭，
          // 此 timeout 仅作安全网，防止极端情况下 iterator 仍未关闭
          let drainTimeoutPromise: Promise<'drain_timeout'> | null = null
          const RESULT_DRAIN_TIMEOUT_MS = 2_000

          while (true) {
            if (!pendingNext) {
              pendingNext = queryIterator.next()
            }

            const racePromises: Array<Promise<{ kind: string; result: IteratorResult<SDKMessage> | null }>> = [
              pendingNext.then((r) => ({ kind: 'event' as const, result: r })),
            ]
            if (drainTimeoutPromise) {
              racePromises.push(drainTimeoutPromise.then(() => ({ kind: 'drain_timeout' as const, result: null })))
            }

            const raceResult = await Promise.race(racePromises)

            if (raceResult.kind === 'drain_timeout') {
              // 安全网：channel.close() 后 SDK 仍未在超时内关闭 iterator，强制退出
              console.warn(`[Agent 编排] drain timeout: SDK iterator 在 result 后 ${RESULT_DRAIN_TIMEOUT_MS}ms 内未关闭，强制退出`)
              pendingNext?.catch(() => {})
              pendingNext = null
              queryIterator.return?.(undefined as never).catch(() => {})
              break
            }

            const iterResult = raceResult.result
            if (!iterResult || iterResult.done) break

            pendingNext = null
            const msg = iterResult.value
            if (!runtimeEstablished) {
              runtimeEstablished = true
              callbacks.onRuntimeSessionEstablished?.()
            }

            // 检测 assistant 消息中的 SDK 错误
            if (msg.type === 'assistant') {
              const assistantMsg = msg as SDKAssistantMessage
              if (assistantMsg.error) {
                const { detailedMessage, originalError } = extractErrorDetails(assistantMsg as unknown as Parameters<typeof extractErrorDetails>[0])
                let errorCode = assistantMsg.error.errorType || 'unknown_error'
                if (isPromptTooLongError(detailedMessage, originalError)) {
                  errorCode = 'prompt_too_long'
                }
                const typedError = mapSDKErrorToTypedError(errorCode, friendlyErrorMessage(detailedMessage), originalError)

                // Session 不存在错误：清除 sdkSessionId，切换到上下文回填模式重试
                if (isSessionNotFoundError(detailedMessage, originalError) && existingSdkSessionId && canAutoRetry(attempt)) {
                  existingSdkSessionId = undefined
                  capturedSdkSessionId = undefined
                  lastRetryableError = this.prepareSessionNotFoundRecovery(sessionId, queryOptions, contextualMessage, agentCwd, accumulatedMessages, queryStartedAt)
                  shouldRetryFromError = true
                  break
                }

                // Thinking signature 不兼容：通常由跨模型 resume 触发。
                // 先自动清除 SDK resume 关系，改用 Proma 已持久化上下文重跑一次；再失败才展示用户提示。
                if (
                  typedError.code === THINKING_SIGNATURE_ERROR_CODE &&
                  canTryThinkingSignatureRecovery(attempt)
                ) {
                  thinkingSignatureRecoveryAttempted = true
                  invisibleRecoveryAttempts += 1
                  existingSdkSessionId = undefined
                  capturedSdkSessionId = undefined
                  skipNextRetryDelay = true
                  lastRetryableError = this.prepareResumeFallbackRecovery(
                    sessionId,
                    queryOptions,
                    contextualMessage,
                    agentCwd,
                    accumulatedMessages,
                    queryStartedAt,
                    '检测到 thinking signature 不兼容，清除 sdkSessionId 并切换到上下文回填模式',
                    '思考签名不兼容，切换到上下文回填模式',
                  )
                  stderrChunks.length = 0
                  shouldRetryFromError = true
                  break
                }

                // 判断是否可自动重试
                if (isAutoRetryableTypedError(typedError) && canAutoRetry(attempt)) {
                  lastRetryableError = typedError.title
                    ? `${typedError.title}: ${typedError.message}`
                    : typedError.message
                  console.log(`[Agent 编排] 可重试错误 (assistant error): ${typedError.code} - ${lastRetryableError}`)
                  this.persistSDKMessages(sessionId, accumulatedMessages, Date.now() - queryStartedAt)
                  accumulatedMessages.length = 0
                  // 与 catch 路径（isAutoRetryableCatchError）和思考签名回填路径保持一致：
                  // 重试前清空已累积的 stderr，避免 25 次重试上限内字符串无限增长
                  stderrChunks.length = 0
                  shouldRetryFromError = true
                  break
                }

                // 不可重试 → 终止
                this.persistSDKMessages(sessionId, accumulatedMessages, Date.now() - queryStartedAt)

                const errorContent = typedError.title
                    ? `${typedError.title}: ${typedError.message}`
                    : typedError.message
                const errorSDKMsg: SDKMessage = {
                  type: 'assistant',
                  message: {
                    content: [{ type: 'text', text: errorContent }],
                  },
                  parent_tool_use_id: null,
                  error: { message: typedError.message, errorType: typedError.code },
                  _createdAt: Date.now(),
                  _errorCode: typedError.code,
                  _errorTitle: typedError.title,
                  _errorDetails: typedError.details,
                  _errorCanRetry: typedError.canRetry,
                  _errorActions: typedError.actions,
                } as unknown as SDKMessage
                appendSDKMessages(sessionId, [errorSDKMsg])
                console.log(`[Agent 编排] 已保存 TypedError 消息: ${typedError.code} - ${typedError.title}`)

                // 如果之前有重试记录，发送 retry_failed
                if (retryAttemptsScheduled > 0 && lastRetryableError) {
                  this.eventBus.emit(sessionId, {
                    kind: 'proma_event',
                    event: { type: 'retry', status: 'failed', attemptData: { attempt: retryAttemptsScheduled, timestamp: Date.now(), reason: lastRetryableError, errorMessage: typedError.message, delaySeconds: 0 } },
                  })
                }

                // 透传归一化后的错误消息到前端，避免 SDK 原始 API Error 直接暴露给用户。
                this.eventBus.emit(sessionId, { kind: 'sdk_message', message: errorSDKMsg })
                try { updateAgentSessionMeta(sessionId, {}) } catch { /* 忽略 */ }
                callbacks.onComplete(getAgentSessionMessages(sessionId), { startedAt: streamStartedAt })
                return
              }
            }

            // 累积 assistant 和 user 消息用于持久化
            // - 跳过 replay 消息，避免 resume 时重复写入
            // - 对 user 消息，仅累积含 tool_result 的（初始用户消息已在步骤 5 手动持久化）
            // - 对 system 消息，仅累积 compact_boundary（上下文压缩分界线需要持久化显示）
            if (msg.type === 'assistant' || msg.type === 'user' || msg.type === 'result') {
              const msgRecord = msg as Record<string, unknown>
              if (!msgRecord.isReplay) {
                if (msg.type === 'user') {
                  // 仅累积包含 tool_result 的 user 消息（跳过 SDK 重新发出的初始用户消息）
                  const content = (msg as { message?: { content?: Array<{ type: string }> } }).message?.content
                  const hasToolResult = Array.isArray(content) && content.some((b) => b.type === 'tool_result')
                  if (hasToolResult) {
                    accumulatedMessages.push(msg)
                  }
                } else {
                  // 为 assistant 消息注入渠道 modelId，确保持久化后能正确匹配模型显示名
                  if (msg.type === 'assistant' && modelId) {
                    (msg as Record<string, unknown>)._channelModelId = modelId
                  }
                  accumulatedMessages.push(msg)
                }
              }
            } else if (msg.type === 'system') {
              const sysMsg = msg as import('@gravitas/shared').SDKSystemMessage
              if (sysMsg.subtype === 'compact_boundary' || sysMsg.subtype === 'permission_denied') {
                accumulatedMessages.push(msg)
              }
            }

            // Turn 结束时：持久化累积消息
            if (msg.type === 'result') {
              capturedRuntimeResult = msg as SDKResultMessage
              capturedResultSubtype = (msg as { subtype?: string }).subtype
              this.persistSDKMessages(sessionId, accumulatedMessages, Date.now() - queryStartedAt)
              accumulatedMessages.length = 0
              // 软中断 / 延迟工具 / hook 暂停等场景下，adapter 保留 channel
              // 等待队列或后续消息继续 drive Query，此处跳过 drain 超时以免误关闭事件循环。
              // 完整白名单见 adapters/claude-agent-adapter.ts 的 CONTINUABLE_TERMINAL_REASONS。
              const resultTerminalReason = (msg as { terminal_reason?: string }).terminal_reason
              const keepChannelOpen = shouldKeepChannelOpen(resultTerminalReason)
              // 分类打点：跟踪线上哪种 terminal_reason 最常见，配合 deferred_tool_use 回填决策
              const hasDeferredTool = (msg as { deferred_tool_use?: unknown }).deferred_tool_use != null
              console.log(
                `[Agent 编排] result 到达: sessionId=${sessionId}, subtype=${capturedResultSubtype ?? 'unknown'}, ` +
                `terminal_reason=${resultTerminalReason ?? 'undefined'}, keepChannelOpen=${keepChannelOpen}` +
                (hasDeferredTool ? ', hasDeferredTool=true' : ''),
              )
              if (!keepChannelOpen && !drainTimeoutPromise) {
                // 启动 drain 超时安全网：adapter 层 channel.close() 应让 iterator 自然关闭，
                // 此处仅在极端情况下（如 SDK 版本不兼容）保护事件循环不无限挂起
                drainTimeoutPromise = new Promise((resolve) =>
                  setTimeout(() => resolve('drain_timeout'), RESULT_DRAIN_TIMEOUT_MS),
                )
              }
            }

            // 过滤 SDK 内部生成的 user 消息（如 Skill 展开文本），避免在前端渲染为用户消息
            // 仅允许含 tool_result 的 user 消息通过（这些是工具调用的响应，需要展示）
            // 初始用户消息已通过前端乐观注入显示，无需 SDK 重复推送
            let shouldEmit = true
            if (msg.type === 'user') {
              const content = (msg as { message?: { content?: Array<{ type: string }> } }).message?.content
              const hasToolResult = Array.isArray(content) && content.some((b) => b.type === 'tool_result')
              if (!hasToolResult) {
                shouldEmit = false
              }
            }

            if (!shouldEmit) {
              // 跳过 SDK 内部 user 消息的前端推送
            } else {
              this.eventBus.emit(sessionId, { kind: 'sdk_message', message: msg })
            }
          }

          // 错误 break 触发了 → 继续循环
          if (shouldRetryFromError) {
            continue
          }

          // 正常完成 — 如果之前有重试，发送 retry_cleared
          if (retryAttemptsScheduled > 0) {
            this.eventBus.emit(sessionId, { kind: 'proma_event', event: { type: 'retry', status: 'cleared' } })
            console.log(`[Agent 编排] 重试成功，已在第 ${attempt} 次尝试后恢复`)
          }
          retrySucceeded = true

          // 15. 持久化 assistant 消息
          this.persistSDKMessages(sessionId, accumulatedMessages, Date.now() - queryStartedAt)

          try { updateAgentSessionMeta(sessionId, {}) } catch { /* 忽略 */ }

          // Plan 模式：Agent 完成规划后注入"接受计划"建议
          if (initialPermissionMode === 'plan' && planModeEntered && this.activeSessions.has(sessionId)) {
            this.eventBus.emit(sessionId, {
              kind: 'sdk_message',
              message: { type: 'prompt_suggestion', suggestion: '请执行该计划' } as unknown as SDKMessage,
            })
            console.log(`[Agent 编排] Plan 模式：已注入计划确认建议`)
          }

          // 发送完成信号
          callbacks.onComplete(getAgentSessionMessages(sessionId), {
            startedAt: streamStartedAt,
            resultSubtype: capturedResultSubtype,
            runtimeResult: capturedRuntimeResult,
          })

          break  // 成功完成，退出重试循环

        } catch (error) {
          // 打印 stderr
          const fullStderr = stderrChunks.join('').trim()
          if (fullStderr) {
            console.error(`[Agent 编排] 完整 stderr 输出 (${fullStderr.length} 字符):`)
            console.error(fullStderr)
          } else {
            console.error(`[Agent 编排] stderr 为空`)
          }

          // 用户主动中止
          if (!this.activeSessions.has(sessionId)) {
            const wasStoppedByUser = this.stoppedBySessions.delete(sessionId)
            console.log(`[Agent 编排] 会话 ${sessionId} 已被用户中止`)
            this.persistSDKMessages(sessionId, accumulatedMessages, Date.now() - queryStartedAt)
            // 持久化中断状态到会话 meta
            try { updateAgentSessionMeta(sessionId, { stoppedByUser: wasStoppedByUser }) } catch { /* 会话可能已删除 */ }
            callbacks.onComplete(getAgentSessionMessages(sessionId), { stoppedByUser: wasStoppedByUser, startedAt: streamStartedAt })
            return
          }

          // 从 stderr 提取 API 错误
          const stderrOutput = stderrChunks.join('').trim()
          const apiError = extractApiError(stderrOutput)
          const rawErrorMessage = error instanceof Error ? error.message : ''

          // Session 不存在错误：清除 sdkSessionId，切换到上下文回填模式重试
          if (isSessionNotFoundError(rawErrorMessage, stderrOutput) && existingSdkSessionId && canAutoRetry(attempt)) {
            existingSdkSessionId = undefined
            capturedSdkSessionId = undefined
            lastRetryableError = this.prepareSessionNotFoundRecovery(sessionId, queryOptions, contextualMessage, agentCwd, accumulatedMessages, queryStartedAt)
            stderrChunks.length = 0
            continue  // 进入下一次 retry 循环
          }

          // Thinking signature 不兼容：先自动清除 SDK resume 关系并用上下文回填重跑一次。
          if (
            isThinkingSignatureError(apiError?.message ?? '', rawErrorMessage, stderrOutput) &&
            canTryThinkingSignatureRecovery(attempt)
          ) {
            thinkingSignatureRecoveryAttempted = true
            invisibleRecoveryAttempts += 1
            existingSdkSessionId = undefined
            capturedSdkSessionId = undefined
            skipNextRetryDelay = true
            lastRetryableError = this.prepareResumeFallbackRecovery(
              sessionId,
              queryOptions,
              contextualMessage,
              agentCwd,
              accumulatedMessages,
              queryStartedAt,
              '检测到 thinking signature 不兼容，清除 sdkSessionId 并切换到上下文回填模式',
              '思考签名不兼容，切换到上下文回填模式',
            )
            stderrChunks.length = 0
            continue  // 进入下一次 retry 循环
          }

          // 判断是否可重试
          if (isAutoRetryableCatchError(apiError, rawErrorMessage, stderrOutput) && canAutoRetry(attempt)) {
            lastRetryableError = apiError
              ? `API Error ${apiError.statusCode}: ${apiError.message}`
              : (error instanceof Error ? error.message : '未知错误')
            console.log(`[Agent 编排] 可重试错误 (catch, attempt ${attempt}/${MAX_AUTO_RETRIES}): ${lastRetryableError}`)
            // 保存部分内容
            this.persistSDKMessages(sessionId, accumulatedMessages, Date.now() - queryStartedAt)
            accumulatedMessages.length = 0
            stderrChunks.length = 0
            continue  // 进入下一次 retry 循环
          }

          // 不可重试 — 走原有终止逻辑
          const errorMessage = error instanceof Error ? error.message : '未知错误'
          console.error(`[Agent 编排] 执行失败:`, error)

          // 保存已累积的部分内容
          if (accumulatedMessages.length > 0) {
            try {
              this.persistSDKMessages(sessionId, accumulatedMessages, Date.now() - queryStartedAt)
              console.log(`[Agent 编排] 已保存部分执行结果 (${accumulatedMessages.length} 条消息)`)
            } catch (saveError) {
              console.error('[Agent 编排] 保存部分内容失败:', saveError)
            }
          }

          let userFacingError: string
          if (apiError) {
            userFacingError = friendlyErrorMessage(`API 错误 (${apiError.statusCode}):\n${apiError.message}`)
          } else {
            userFacingError = friendlyErrorMessage(errorMessage)
          }

          // 保存错误消息到 JSONL
          try {
            // 检测是否为 prompt too long 错误
            const isPromptTooLong = isPromptTooLongError(
              userFacingError,
              error instanceof Error ? (error.stack ?? error.message) : String(error),
              stderrOutput,
            )
            const isThinkingSignature = isThinkingSignatureError(
              apiError?.message ?? '',
              userFacingError,
              rawErrorMessage,
              error instanceof Error ? (error.stack ?? error.message) : String(error),
              stderrOutput,
            )
            const errorCode = isPromptTooLong
              ? 'prompt_too_long'
              : isThinkingSignature
                ? THINKING_SIGNATURE_ERROR_CODE
                : 'unknown_error'
            const errorTitle = isPromptTooLong
              ? '上下文过长'
              : isThinkingSignature
                ? THINKING_SIGNATURE_ERROR_TITLE
                : '执行错误'
            const errorContent = isPromptTooLong
              ? '上下文过长：当前对话的上下文已超出模型限制，请压缩上下文或开启新会话'
              : isThinkingSignature
                ? `${THINKING_SIGNATURE_ERROR_TITLE}：${THINKING_SIGNATURE_ERROR_MESSAGE}`
                : userFacingError
            const errorActions = isThinkingSignature
              ? [
                  { key: 'n', label: '在新对话继续', action: 'retry_in_new_session' },
                  { key: 'r', label: '重试', action: 'retry' },
                ]
              : undefined
            userFacingError = errorContent

            const errMsg: SDKMessage = {
              type: 'assistant',
              message: {
                content: [{ type: 'text', text: errorContent }],
              },
              parent_tool_use_id: null,
              error: { message: errorContent, errorType: errorCode },
              _createdAt: Date.now(),
              _errorCode: errorCode,
              _errorTitle: errorTitle,
              _errorActions: errorActions,
            } as unknown as SDKMessage
            appendSDKMessages(sessionId, [errMsg])
            console.log(`[Agent 编排] 已保存错误消息到 JSONL`)
          } catch (saveError) {
            console.error('[Agent 编排] 保存错误消息失败:', saveError)
          }

          // 如果之前有重试记录，发送 retry_failed
          if (retryAttemptsScheduled > 0 && lastRetryableError) {
            this.eventBus.emit(sessionId, {
              kind: 'proma_event',
              event: { type: 'retry', status: 'failed', attemptData: { attempt: retryAttemptsScheduled, timestamp: Date.now(), reason: lastRetryableError, errorMessage: userFacingError, delaySeconds: 0 } },
            })
          }

          callbacks.onError(userFacingError)
          callbacks.onComplete(getAgentSessionMessages(sessionId), { startedAt: streamStartedAt })

          // 根据错误类型决定是否保留 sdkSessionId。
          // 与官方 v0.13.4 修复对齐：网络断连（apiError=null）、5xx、未知错误
          // 都不代表会话失效——SDK 的磁盘 JSONL 历史仍在，可正常 resume。
          // 旧逻辑 `!apiError || statusCode>=500` 会把普通断连误判为会话失效，
          // 误清 resume 指针后下一轮退化为冷启动，上下文全部丢失。
          // 真正需要清除的场景（thinking-signature 跨模型不兼容）已在上方单独处理。
          if (existingSdkSessionId) {
            const shouldClearSession = apiError?.statusCode === 401 || apiError?.statusCode === 403
            if (shouldClearSession) {
              try {
                updateAgentSessionMeta(sessionId, { sdkSessionId: undefined })
                console.log(`[Agent 编排] 已清除失效的 sdkSessionId (HTTP ${apiError?.statusCode})`)
              } catch { /* 忽略 */ }
            } else {
              console.log(`[Agent 编排] 保留 sdkSessionId (断连/错误可 resume，apiError=${apiError?.statusCode ?? 'null'})`)
            }
          }

          return
        }
      }

      // 重试循环结束（达到最大次数仍失败）
      if (!retrySucceeded && lastRetryableError) {
        const retryFailureMessage = retryDelayElapsedMs >= MAX_AUTO_RETRY_WAIT_MS
          ? '重试等待已达到 5 分钟后仍然失败'
          : `重试 ${retryAttemptsScheduled || MAX_AUTO_RETRIES} 次后仍然失败`
        this.eventBus.emit(sessionId, {
          kind: 'proma_event',
          event: { type: 'retry', status: 'failed', attemptData: { attempt: retryAttemptsScheduled || MAX_AUTO_RETRIES, timestamp: Date.now(), reason: lastRetryableError, errorMessage: retryFailureMessage, delaySeconds: 0 } },
        })

        // 保存错误消息
        const retryErrorContent = `${retryFailureMessage}: ${lastRetryableError}`
        const retryErrorSDKMsg: SDKMessage = {
          type: 'assistant',
          message: {
            content: [{ type: 'text', text: retryErrorContent }],
          },
          parent_tool_use_id: null,
          error: { message: retryErrorContent, errorType: 'unknown_error' },
          _createdAt: Date.now(),
          _errorCode: 'unknown_error',
          _errorTitle: '重试失败',
        } as unknown as SDKMessage
        appendSDKMessages(sessionId, [retryErrorSDKMsg])

        callbacks.onError(`${retryFailureMessage}: ${lastRetryableError}`)
        callbacks.onComplete(getAgentSessionMessages(sessionId), { startedAt: streamStartedAt })
      }
    })

    } finally {
      // 客户端generation可能重复；内部token同时匹配才拥有本轮槽位。
      const ownsRun = this.activeSessions.get(sessionId) === runGeneration && this.activeRunTokens.get(sessionId) === runToken
      if (ownsRun) {
        this.activeSessions.delete(sessionId)
        this.activeRunTokens.delete(sessionId)
        this.broadcastQueueState(sessionId)
        this.sessionPermissionModes.delete(sessionId)
        this.queuedMessageUuids.delete(sessionId)
      }
      if (ownsRun || !this.activeSessions.has(sessionId)) {
        // 停止后无新run时仍清理旧请求；有新run时旧finally绝不按session清理。
        permissionService.clearSessionPending(sessionId)
        // AskUserQuestion仅在会话真正删除时清理，旧run不清理新run的请求。
        exitPlanService.clearSessionPending(sessionId)
      }
      try {
        await goalRun?.onFinished(ownsRun && !this.sessionSendQueue.get(sessionId)?.length)
      } catch (error) {
        console.error('[Goal] 运行结束对账失败，不代替完成证据:', error)
      }
      // 当前消息执行结束：驱动该会话待发送队列中的下一条（若有则继续执行，否则无事发生）
      this.pumpNext(sessionId)
    }
  }

  /** 广播某会话的发送队列状态（推送给渲染进程 UI） */
  private broadcastQueueState(sessionId: string): void {
    const queue = this.sessionSendQueue.get(sessionId) ?? []
    const executing = this.activeSessions.has(sessionId)
    this.eventBus.emit(sessionId, {
      kind: 'queue_state',
      event: {
        sessionId,
        executing,
        queuedCount: queue.length,
      },
    })
  }

  /**
   * 取会话待发送队列下一条并执行（会话级 FIFO）。
   * - 队列有下一条 → 立即以 skipQueueCheck=true 执行
   * - 队列空 → 仅广播状态
   */
  private async pumpNext(sessionId: string): Promise<void> {
    const queue = this.sessionSendQueue.get(sessionId) ?? []
    if (queue.length === 0) return
    const item = queue.shift()!
    if ((this.sessionSendQueue.get(sessionId)?.length ?? 0) === 0) {
      this.sessionSendQueue.delete(sessionId)
    }
    this.broadcastQueueState(sessionId)
    try {
      await this.sendMessage(item.input, item.callbacks, { skipQueueCheck: true })
    } catch (err) {
      console.error(`[Agent 编排] 执行排队消息失败 (${sessionId}):`, err)
      item.callbacks.onError(err instanceof Error ? err.message : String(err))
      item.callbacks.onComplete([], { startedAt: item.input.startedAt })
    }
  }

  /**
   * 立即执行排队的某条消息：把目标提到队首并打断当前生成。
   * 打断后，当前 sendMessage 的 finally 会调 pumpNext，执行的正是队首这条。
   * @returns true 表示已找到并处理；false 表示该 queueId 不在队列
   */
  promoteQueuedMessage(sessionId: string, queueId: string): boolean {
    const queue = this.sessionSendQueue.get(sessionId)
    if (!queue) return false
    const idx = queue.findIndex((q) => q.queueId === queueId)
    if (idx === -1) return false
    const [item] = queue.splice(idx, 1)
    if (!item) return false
    queue.unshift(item) // 提到队首
    this.broadcastQueueState(sessionId)
    // 打断当前正在生成的；pumpNext 会从队首取出这条执行
    if (this.adapter.abort) this.adapter.abort(sessionId)
    return true
  }

  /**
   * 撤回排队中的某条消息（未开始执行前移除）。
   * @returns true 表示已移除；false 表示不在队列
   */
  cancelQueuedMessage(sessionId: string, queueId: string): boolean {
    const queue = this.sessionSendQueue.get(sessionId)
    if (!queue) return false
    const filtered = queue.filter((q) => q.queueId !== queueId)
    const removed = filtered.length !== queue.length
    if (removed) {
      if (filtered.length === 0) {
        this.sessionSendQueue.delete(sessionId)
      } else {
        this.sessionSendQueue.set(sessionId, filtered)
      }
    }
    this.broadcastQueueState(sessionId)
    return removed
  }

  /** 获取会话当前排队消息数（不含正在执行中的那一条） */
  getQueuedMessageCount(sessionId: string): number {
    return this.sessionSendQueue.get(sessionId)?.length ?? 0
  }

  /**
   * 中止指定会话的 Agent 执行
   *
   * 先校验目标 generation 并请求 adapter.abort()；请求被同步接受后才释放 activeSessions 所有权。
   * adapter API 不提供进程退出回执，因此 processTermination 始终明确为 NOT_VERIFIED。
   */
  stop(sessionId: string, expectedGeneration?: number): AgentStopResult {
    const activeGeneration = this.activeSessions.get(sessionId)
    if (activeGeneration === undefined) {
      // 普通 UI 停止仍允许清理纯排队消息；带 generation 的后台调用不得把未知 attempt 当作已停止。
      if (expectedGeneration === undefined && this.sessionSendQueue.delete(sessionId)) {
        this.broadcastQueueState(sessionId)
      }
      return {
        sessionId,
        expectedGeneration,
        requestAccepted: false,
        stopped: false,
        reason: 'not-active',
        processTermination: 'NOT_VERIFIED',
      }
    }
    if (expectedGeneration !== undefined && activeGeneration !== expectedGeneration) {
      return {
        sessionId,
        expectedGeneration,
        activeGeneration,
        requestAccepted: false,
        stopped: false,
        reason: 'generation-mismatch',
        processTermination: 'NOT_VERIFIED',
      }
    }

    const activeRunToken = this.activeRunTokens.get(sessionId)
    try {
      this.adapter.abort(sessionId)
    } catch (error) {
      return {
        sessionId,
        expectedGeneration,
        activeGeneration,
        requestAccepted: false,
        stopped: false,
        reason: 'stop-failed',
        processTermination: 'NOT_VERIFIED',
        error: error instanceof Error ? error.message : String(error),
      }
    }

    // abort 为同步请求接受语义；仅在 generation 仍匹配时释放当前运行所有权，避免旧停止请求误伤新一轮。
    if (this.activeSessions.get(sessionId) !== activeGeneration || this.activeRunTokens.get(sessionId) !== activeRunToken) {
      return {
        sessionId,
        expectedGeneration,
        activeGeneration: this.activeSessions.get(sessionId),
        requestAccepted: false,
        stopped: false,
        reason: 'generation-mismatch',
        processTermination: 'NOT_VERIFIED',
      }
    }
    this.activeSessions.delete(sessionId)
    this.activeRunTokens.delete(sessionId)
    this.sessionPermissionModes.delete(sessionId)
    this.stoppedBySessions.add(sessionId)
    this.queuedMessageUuids.delete(sessionId)
    // 清空该会话待发送队列（停止所有排队，停止生成即停止后续执行）
    if (this.sessionSendQueue.delete(sessionId)) {
      console.log(`[Agent 编排] 已清空会话 ${sessionId} 的待发送队列`)
    }
    this.broadcastQueueState(sessionId)
    console.log(`[Agent 编排] 已接受会话中止请求: ${sessionId}, generation=${activeGeneration}`)
    return {
      sessionId,
      expectedGeneration,
      activeGeneration,
      requestAccepted: true,
      stopped: false,
      reason: 'stop-request-accepted',
      processTermination: 'NOT_VERIFIED',
    }
  }

  /** 检查指定会话是否正在处理中 */
  isActive(sessionId: string): boolean {
    return this.activeSessions.has(sessionId)
  }

  /** 仅包含正常会话执行，排除独立的 Owner 规划请求。 */
  getExecutingSessionIds(): string[] {
    return [...this.activeRunTokens.keys()]
  }

  getActiveRunToken(sessionId: string): symbol | undefined {
    return this.activeRunTokens.get(sessionId)
  }

  /**
   * 运行中动态切换会话的权限模式
   *
   * 同时更新 Proma 侧（canUseTool 闭包读取的 Map）和 SDK 侧（query.setPermissionMode）。
   * 典型场景：用户在 Agent 运行中通过 PermissionModeSelector 切换模式。
   */
  async updateSessionPermissionMode(sessionId: string, mode: PromaPermissionMode): Promise<void> {
    assertNoOwnerBusinessSession(sessionId)
    if (resolveOwnerPlanningSession(sessionId)) throw new Error('Owner规划不允许权限变化')
    if (!this.activeSessions.has(sessionId)) return
    assertControlledPermissionChange(sessionId, mode)
    this.sessionPermissionModes.set(sessionId, mode)
    // 同步通知 SDK 侧
    if (this.adapter.setPermissionMode) {
      await this.adapter.setPermissionMode(sessionId, mode)
    }
    console.log(`[Agent 编排] 运行中权限模式已切换: sessionId=${sessionId}, mode=${mode}`)
  }

  /**
   * 分叉 Agent 会话
   *
   * 对 Provider-Agnostic Runtime 会话（无 sdkSessionId）：复制工作区文件并截断 Proma JSONL 历史。
   * 对 Claude SDK 会话：调用 SDK 原生 forkSession，再复制工作区文件与 JSONL 历史。
   * 运行中的会话禁止分叉，避免 JSONL 并发写入损坏。
   */
  async forkAgentSession(input: ForkSessionInput): Promise<AgentSessionMeta> {
    if (this.activeSessions.has(input.sessionId)) {
      throw new Error('会话正在运行中，请停止后再分叉')
    }
    return forkAgentSessionInternal(input)
  }

  // ===== 快照回退 =====

  /**
   * 回退会话到指定消息点
   *
   * 1. 直接从 SDK JSONL 的 file-history-snapshot 恢复文件到目标时刻的状态
   * 2. 截断 Proma JSONL 到 assistantMessageUuid（inclusive）
   * 3. 记录 resumeAtMessageUuid，下次发消息时 SDK 从该点分支继续
   *
   * 文件恢复通过解析 SDK JSONL 中的快照完成，无需运行中的 Query。
   * 文件恢复失败时仍然截断对话（优雅降级）。
   */
  async rewindSession(
    sessionId: string,
    assistantMessageUuid: string,
  ): Promise<RewindSessionResult> {
    // 0. 阻止运行中会话回退（JSONL 并发写入会损坏文件）
    if (this.activeSessions.has(sessionId)) {
      throw new Error('会话正在运行中，请停止后再回退')
    }

    const sessionMeta = getAgentSessionMeta(sessionId)
    if (!sessionMeta) {
      throw new Error(`会话不存在: ${sessionId}`)
    }

    // 非 SDK snapshot runtime 回退路径：不支持文件快照，仅截断对话历史
    if (!sessionMeta.sdkSessionId) {
      const runtime = normalizeAgentRuntime(sessionMeta.agentRuntime)
      const semantics = getAgentRuntimeHistorySemantics(runtime)
      const kept = rewindProviderAgnosticSession(sessionId, assistantMessageUuid)
      console.log(`[Agent 编排] ${runtime} 回退完成: sessionId=${sessionId}, 保留 ${kept.length} 条消息, 文件状态未恢复`)
      return {
        remainingMessages: kept.length,
        fileRewind: {
          canRewind: semantics.restoresFileSnapshot,
          error: `${semantics.description} 已截断对话历史，文件状态未恢复。`,
        },
      }
    }

    // 0.5 从 SDK session JSONL 解析对应的 user message UUID（rewindFiles 需要）
    let projectDir: string | undefined
    let workspaceSlug: string | undefined
    if (sessionMeta.workspaceId) {
      const ws = getAgentWorkspace(sessionMeta.workspaceId)
      if (ws) {
        workspaceSlug = ws.slug
        projectDir = getAgentWorkspaceCwd(ws, sessionMeta.id)
      }
    }
    const userMessageUuid = resolveUserUuidFromSDK(sessionMeta.sdkSessionId, assistantMessageUuid, projectDir, sessionMeta.forkSourceSdkSessionId)
    console.log(`[Agent 编排] 回退: 解析 user uuid=${userMessageUuid || '未找到'} (assistant uuid=${assistantMessageUuid}, forkSource=${sessionMeta.forkSourceSdkSessionId ?? 'none'})`)

    // 1. 文件恢复：直接从 SDK JSONL 的 file-history-snapshot 恢复，无需临时 Query
    let fileRewindResult: { canRewind: boolean; error?: string; filesChanged?: string[]; insertions?: number; deletions?: number } | undefined
    if (userMessageUuid === '__LAST_TURN__') {
      // 最后一个 turn：当前文件系统已是该 turn 完成后的状态，无需回退文件
      console.log(`[Agent 编排] 回退: 最后一个 turn，跳过文件恢复`)
      fileRewindResult = { canRewind: true, filesChanged: [] }
    } else if (userMessageUuid) {
      try {
        // 确定 cwd（文件的基准路径）
        let cwd = homedir()
        if (projectDir) cwd = projectDir
        // 收集附加目录（必须与 sendMessage 中传给 SDK 的 additionalDirectories 一致，
        // 否则会话级 attachedDirectories 内的文件会因路径越界检查被静默跳过）
        const rewindAttachedDirs = collectAttachedDirectories({ sessionMeta, workspaceSlug })
        console.log(`[Agent 编排] 回退: 直接从 snapshot 恢复文件 (cwd=${cwd}, forkSource=${sessionMeta.forkSourceSdkSessionId ?? 'none'}, attachedDirs=${rewindAttachedDirs.length})`)
        fileRewindResult = rewindFilesFromSnapshot(sessionMeta.sdkSessionId, userMessageUuid, cwd, projectDir, sessionMeta.forkSourceSdkSessionId, rewindAttachedDirs)
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err)
        console.warn('[Agent 编排] 文件恢复失败，继续截断对话:', errMsg)
        if (err instanceof Error && err.stack) console.warn('[Agent 编排] 文件恢复错误堆栈:', err.stack)
        fileRewindResult = { canRewind: false, error: errMsg }
      }
    } else {
      fileRewindResult = { canRewind: false, error: '无法从 SDK session 中解析 user message UUID' }
    }

    // 2. 截断 Proma JSONL
    const kept = truncateSDKMessages(sessionId, assistantMessageUuid)

    // 3. 记录 resumeAtMessageUuid，下次发消息时 SDK 从此点继续
    updateAgentSessionMeta(sessionId, { resumeAtMessageUuid: assistantMessageUuid })

    console.log(`[Agent 编排] 回退完成: sessionId=${sessionId}, 保留 ${kept.length} 条消息, 文件恢复=${fileRewindResult?.canRewind ?? '跳过'}`)

    return {
      remainingMessages: kept.length,
      fileRewind: fileRewindResult,
    }
  }

  /** 中止所有活跃的 Agent 会话（应用退出时调用） */
  stopAll(): void {
    if (this.activeSessions.size > 0) {
      console.log(`[Agent 编排] 正在中止所有活跃会话 (${this.activeSessions.size} 个)...`)
    }
    // 即便 activeSessions 为空，也要调 dispose 清理可能残留的 pidMap / 子进程
    this.adapter.dispose()
    this.activeSessions.clear()
    this.activeRunTokens.clear()
    this.sessionPermissionModes.clear()
    this.queuedMessageUuids.clear()
  }

  // ===== 队列消息管理 =====

  /**
   * 流式追加消息
   *
   * 在 Agent 运行中注入用户消息到 SDK，使用 'now' 优先级立即处理。
   * 消息立即持久化到 JSONL。
   *
   * @returns 消息 UUID
   */
  async queueMessage(
    sessionId: string,
    text: string,
    _priority?: string,
    presetUuid?: string,
    opts?: { interrupt?: boolean },
  ): Promise<string> {
    assertNoOwnerBusinessSession(sessionId)
    if (resolveOwnerPlanningSession(sessionId)) throw new Error('Owner规划不允许追加输入或中断续跑')
    if (!this.activeSessions.has(sessionId)) {
      throw new Error(`[Agent 编排] 会话未运行，无法追加消息: ${sessionId}`)
    }

    if (!this.adapter.sendQueuedMessage) {
      throw new Error('[Agent 编排] 当前适配器不支持流式追加消息')
    }

    const uuid = presetUuid || randomUUID()

    // 防重记录
    const uuids = this.queuedMessageUuids.get(sessionId) ?? new Set<string>()
    uuids.add(uuid)
    this.queuedMessageUuids.set(sessionId, uuids)

    // 构造 SDKUserMessage 并注入（强制 'now' 优先级）
    const sdkMessage = {
      type: 'user' as const,
      message: { role: 'user' as const, content: text },
      parent_tool_use_id: null,
      priority: 'now' as const,
      uuid,
      session_id: sessionId,
    }

    try {
      // 用户希望"立即打断当前输出并续跑新消息"：先软中断，再把消息压入通道
      // - interrupt() 让 SDK 结束当前 turn 并 yield 一个 aborted result
      // - 随后通道里的 'now' 消息会作为下一轮 turn 的用户输入被消费
      if (opts?.interrupt && this.adapter.interruptQuery) {
        try {
          await this.adapter.interruptQuery(sessionId)
        } catch (error) {
          console.warn(`[Agent 编排] 软中断失败（将继续追加消息）:`, error)
        }
      }

      assertNoOwnerBusinessSession(sessionId)
      await this.adapter.sendQueuedMessage(sessionId, sdkMessage)
      console.log(`[Agent 编排] 追加消息已注入: sessionId=${sessionId}, uuid=${uuid}, interrupt=${!!opts?.interrupt}`)

      // 立即持久化到 JSONL
      const persistMsg: SDKMessage = {
        type: 'user',
        uuid,
        message: {
          content: [{ type: 'text', text }],
        },
        parent_tool_use_id: null,
        _createdAt: Date.now(),
      } as unknown as SDKMessage
      appendSDKMessages(sessionId, [persistMsg])
    } catch (error) {
      uuids.delete(uuid)
      throw error
    }

    return uuid
  }
}
