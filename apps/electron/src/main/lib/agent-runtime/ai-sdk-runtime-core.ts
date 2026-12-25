import { OwnerPlanningRuntimeError } from './owner-planning-runtime-error'
/**
 * AI SDK Agent runtime core。
 *
 * 该层只负责 AI SDK streamText 调用、工具包装、权限兜底与 SDKMessage 转换。
 * Electron 侧 adapter 负责渠道、MCP 获取、会话生命周期和持久化编排。
 */

import type {
  AgentEvent,
  AgentGoalCheckpoint,
  AgentProviderProtocol,
  FileAttachment,
  PromaPermissionMode,
  ProviderType,
  SDKAssistantMessage,
  SDKContentBlock,
  SDKMessage,
  SDKResultMessage,
  SDKUserContentBlock,
  SDKUserMessage,
} from '@gravitas/shared'
import { resolveAgentRuntimeBaseUrl } from '@gravitas/shared'
import { normalizeAgentRuntimeError } from '@gravitas/shared/utils'
import { resolve, sep } from 'node:path'
import {
  AISDKStreamStepAccumulator,
  createAgentAISDKModel,
  type AISDKStreamStepSnapshot,
} from '@gravitas/core/providers/ai-sdk-bridge'
import type { LanguageModel, LanguageModelUsage, ModelMessage, TextStreamPart, ToolSet, UserContent } from 'ai'
import { isStepCount, jsonSchema, Output, streamText, tool } from 'ai'
import { isContextOverflowError, isTransientNetworkError } from '../error-patterns'
import { guardLoadedToolCall, planToolLoading } from './tool-loading-gate'
import { enrichHistoryWithDocuments, enrichMessageWithDocuments, getImageAttachmentData } from './attachment-enrichment'
import { buildAgentSystemPrompt, sdkMessagesToChatMessages } from './prompt-builder'
import { ASK_USER_QUESTION_TOOL_NAME, ENTER_PLAN_MODE_TOOL_NAME, EXIT_PLAN_MODE_TOOL_NAME, GOAL_CHECKPOINT_TOOL_NAME } from './tool-registry'
import { COMPACT_CONTEXT_TOOL_NAME, compactSessionNow } from './context-compaction'
import { getAgentSessionSDKMessages } from '../agent-session-manager'
import { getWorkspaceSkills } from '../agent-workspace-manager'
import type { SkillMeta } from '@gravitas/shared'
import type { RuntimeToolDefinition } from './types'
import {
  nextWithIdleTimeout,
  OWNER_MODEL_SILENCE_TIMEOUT_MS,
  resolveModelFirstResponseTimeoutMs,
  resolveModelStreamIdleTimeoutMs,
} from './stream-timeouts'
import { assessToolCallBatchIntegrity, type ToolCallBatchIntegrity } from '@gravitas/shared'
import { estimateTokenCount } from '../agent-tool-token-estimator'
import { runGuardedToolCall } from './tool-scheduler-service'
import { matchesAISDKSessionIdentity } from './ai-sdk-session-identity'
import { buildPilotRequestRuntime, type PilotBudgetContext } from '../project-pilot-request-exit'
import { resolveOwnerExecutionMaxOutputTokens, awaitOwnerExecutionRequestsSettled } from '../project-owner-execution-request-exit'
import { isOwnerAutoAllowedWorkspaceWrite } from '../project-owner-execution-gates'
import { ownerReviewerProtocolCorrection, isOwnerReviewerProtocolRepairSession } from '../project-owner-reviewer-protocol-repair'

export interface AISDKRuntimeSessionState {
  controller: AbortController
  permissionMode: PromaPermissionMode
  planModeEntered: boolean
  /**
   * 安全研发隔离写入边界（由无监督研发 runner 置位）：safe 模式下允许 Write/Edit
   * 仅写入会话 cwd（隔离 Git worktree）内路径；Bash 仍只读、外部工具仍禁。
   */
  worktreeScopedWrite?: boolean
  /** Owner command敏感动作只可经逐次用户确认后执行。 */
  ownerActionApproval?: boolean
}

export interface AISDKToolPermissionResult {
  allowed: boolean
  message?: string
}

export type AISDKCanUseToolCallback = (
  toolName: string,
  input: Record<string, unknown>,
  signal: AbortSignal,
) => Promise<AISDKToolPermissionResult>

export interface AISDKToolExecutionState {
  sessionId: string
  cwd: string
  signal: AbortSignal
  activeSession: AISDKRuntimeSessionState
  /** 工具集创建时冻结的 Owner 标记，用于等待和调度后的复核。 */
  ownerMarkerAtBinding?: boolean
  worktreeMarkerAtBinding?: boolean
  canUseTool?: AISDKCanUseToolCallback
  onPermissionModeChange?: (mode: PromaPermissionMode) => void
  onEnterPlanMode?: () => void
  onExitPlanMode?: (
    input: Record<string, unknown>,
    signal: AbortSignal,
  ) => Promise<{ behavior: 'allow'; targetMode?: PromaPermissionMode } | { behavior: 'deny'; message: string }>
  onAskUser?: (
    input: Record<string, unknown>,
    signal: AbortSignal,
  ) => Promise<{ behavior: 'allow'; answers: Record<string, string> } | { behavior: 'deny'; message: string }>
  runSubAgent?: import('./types').ToolContext['runSubAgent']
  mcpManager?: import('./mcp-client').McpClientManager
  onGoalCheckpoint?: (checkpoint: AgentGoalCheckpoint) => Promise<void>
  /** 当前工作区 slug（ReadSkill 工具读取 Skill 用） */
  workspaceSlug?: string
  /** D03：独立工具加载门禁（opt-in）；存在时执行前校验未加载/旧 schema。 */
  loadingPlan?: import('./tool-loading-gate').ToolLoadingPlan
  /** 上下文压缩所需的模型凭据（CompactContext 工具拦截时使用） */
  compaction?: {
    provider: ProviderType
    adapterProvider?: ProviderType
    apiKey: string
    baseUrl: string
    model: string
    /** Pilot 受控出口：存在时压缩请求经 derive→reserve→verify 后才发送。 */
    fetchFn?: typeof globalThis.fetch
    audit?: Omit<import('../context-compaction-audit-service').ContextCompactionAuditInput, 'packetVersion'>
  }
}

/** 敏感执行标记在工具集创建后不可变；权限模式仍可通过用户交互调整。 */
function isBoundSessionMarkerValid(state: AISDKToolExecutionState): boolean {
  return matchesAISDKSessionIdentity(state.activeSession, state.sessionId, state.cwd)
    && (state.ownerMarkerAtBinding === undefined || Boolean(state.activeSession.ownerActionApproval) === state.ownerMarkerAtBinding)
    && (state.worktreeMarkerAtBinding === undefined || Boolean(state.activeSession.worktreeScopedWrite) === state.worktreeMarkerAtBinding)
}

export interface AISDKRuntimeStreamInput {
  /** Owner关闭 AI SDK 内部重试；普通路径沿用 SDK 默认配置。 */
  sdkMaxRetries?: 0
  /** 仅受控Owner管理路径设置，不改变普通Agent的流超时策略。 */
  modelSilenceTimeoutMs?: number
  model: LanguageModel
  system: string
  messages: ModelMessage[]
  tools: ToolSet
  maxTurns: number
  maxRetries: number
  signal: AbortSignal
  estimatedContextTokens: number
  provider?: ProviderType
  modelId?: string
  onAgentEvent?: (event: AgentEvent) => void
  /** Pilot 受控执行强制输出上限；来自价格证据的模型输出硬上界。 */
  maxOutputTokens?: number
  /** Owner冻结的GLM-5.3低推理强度；普通Agent设置不受影响。 */
  reasoningEffort?: 'low'
  /** 保留底层错误供流结束后的终态读取使用。 */
  errorEvidence?: { fetchError?: unknown; streamError?: unknown }
  jsonOutput?: true
}

export interface AISDKRuntimeStreamResult {
  result: ReturnType<typeof streamText>
  streamedSteps: AISDKStreamStepSnapshot[]
}

function estimateStreamPartTokens(part: unknown): number {
  try {
    return estimateTokenCount(JSON.stringify(part) ?? '')
  } catch {
    return 0
  }
}

export interface AISDKAgentTurnInput {
  /** 内部隔离收紧字段，不授予用途权限；adapter 与最终出口独立重读权威来源。 */
  ownerPlanningRequest?: { systemPrompt: string; userPrompt: string; maxOutputTokens: number; reasoningEffort?: 'low'; jsonOutput?: true }
  contextWindow?: number
  sessionId: string
  prompt: string
  modelId: string
  provider: ProviderType
  protocol: AgentProviderProtocol
  apiKey: string
  baseUrl: string
  cwd: string
  runtimeTools: RuntimeToolDefinition[]
  /** D03：显式开启独立工具加载（opt-in）；不传 = 既有全量行为。 */
  toolLoading?: import('./tool-loading-gate').ToolLoadingSpec
  activeSession: AISDKRuntimeSessionState
  maxTurns: number
  maxRetries: number
  /** Pilot 受控预算上下文；存在时模型请求经受控出口并强制输出上限。 */
  pilotBudget?: PilotBudgetContext
  /** 由主进程注入的模型出口；客户端不能传入。 */
  fetchFn?: typeof globalThis.fetch
  historyMessages?: SDKMessage[]
  attachments?: FileAttachment[]
  systemPrompt?: string
  onAgentEvent?: (event: AgentEvent) => void
  canUseTool?: AISDKCanUseToolCallback
  onPermissionModeChange?: (mode: PromaPermissionMode) => void
  onEnterPlanMode?: () => void
  onExitPlanMode?: AISDKToolExecutionState['onExitPlanMode']
  onAskUser?: AISDKToolExecutionState['onAskUser']
  runSubAgent?: AISDKToolExecutionState['runSubAgent']
  mcpManager?: AISDKToolExecutionState['mcpManager']
  onGoalCheckpoint?: AISDKToolExecutionState['onGoalCheckpoint']
  /** 当前工作区 slug（ReadSkill 工具读取 Skill 用） */
  workspaceSlug?: AISDKToolExecutionState['workspaceSlug']
  /** 上下文压缩所需的模型凭据（CompactContext 工具拦截时使用） */
  compaction?: AISDKToolExecutionState['compaction']
}

export interface ExecutedAISDKToolResult {
  content: string
  isError?: boolean
  imageData?: Array<{ mediaType: string; data: string }>
}

interface SDKMessageStepSnapshot {
  text: string
  reasoningText?: string
  toolCalls: ReadonlyArray<{
    toolCallId: string
    toolName: string
    input: unknown
  }>
  toolResults: ReadonlyArray<{
    toolCallId: string
    toolName: string
    input: unknown
    output: unknown
  }>
  finishReason: string
}

type RuntimeToolJsonSchema = RuntimeToolDefinition['parameters']

export class AISDKRuntimeCore {
  async runAgentTurn(input: AISDKAgentTurnInput): Promise<SDKMessage[]> {
    // Pilot 受控执行：同一闭包覆盖本 turn 全部请求（模型、压缩），derive→reserve→verify 后才发送。
    const owner = input.ownerPlanningRequest
    if (owner && (![4096, 8192, 32768].includes(owner.maxOutputTokens) || !Number.isSafeInteger(owner.maxOutputTokens))) throw new Error('Owner规划输出上限与版本协议不匹配')
    if (owner?.reasoningEffort && (owner.reasoningEffort !== 'low' || input.provider !== 'zhipu' || input.protocol !== 'openai-chat' || !/^glm-5\.3(?:-flash)?$/i.test(input.modelId))) throw new Error('Owner规划推理强度与冻结GLM模型不匹配')
    if (owner?.jsonOutput && (input.protocol !== 'openai-chat' || input.modelId !== 'deepseek-flash' && !(input.provider === 'zhipu' && /^glm-5\.3(?:-flash)?$/i.test(input.modelId)))) throw new Error('Owner规划JSON输出与冻结模型不匹配')
    if (owner && !input.fetchFn) throw new Error('Owner规划必须经受控模型出口，不能回退自由Caller')
    const pilotRuntime = !owner && input.pilotBudget
      ? buildPilotRequestRuntime(input.pilotBudget, globalThis.fetch)
      : undefined
    const ownerExecutionMaxOutputTokens = !owner
      ? resolveOwnerExecutionMaxOutputTokens(input.sessionId, input.modelId, input.provider)
      : undefined
    // 受控出口抛出的错误会被 AI SDK 包成通用 NoOutputGeneratedError；这里先记下原始原因再放行。
    const errorEvidence: NonNullable<AISDKRuntimeStreamInput['errorEvidence']> = {}
    let providerHttpStatus: number | undefined
    let failedProviderRequestId: string | undefined
    const baseFetch = input.fetchFn ?? pilotRuntime?.fetch
    const capturedFetch = baseFetch
      ? Object.assign(async (...args: Parameters<typeof fetch>): Promise<Response> => {
        try {
          const response = await baseFetch(...args)
          providerHttpStatus = response.status
          failedProviderRequestId = getProviderRequestId(Object.fromEntries(response.headers))
          return response
        } catch (cause) {
          errorEvidence.fetchError ??= cause
          throw cause
        }
      }, { preconnect: () => {} })
      : undefined
    const modelInstance = createAgentAISDKModel({
      provider: input.provider,
      protocol: input.protocol,
      providerName: `proma-${input.provider}`,
      apiKey: input.apiKey,
      baseUrl: resolveAgentRuntimeBaseUrl(input.provider, 'ai-sdk', input.baseUrl),
      modelId: input.modelId,
      ...(capturedFetch ? { fetch: capturedFetch } : {}),
    })
    let partialText = ''
    try {
      // D03：opt-in工具加载仅用于普通Agent；Owner规划始终零工具、零发现上下文。
      const loadingPlan = !owner && input.toolLoading ? planToolLoading(input.toolLoading, input.runtimeTools) : undefined
      const discoverySummary = loadingPlan ? `\n\n${loadingPlan.summary}` : ''
      const effectiveSystemPrompt = owner ? owner.systemPrompt : `${buildAgentSystemPrompt(input.systemPrompt, input.cwd, input.workspaceSlug
        ? { workspaceSlug: input.workspaceSlug, skills: safeGetWorkspaceSkills(input.workspaceSlug) }
        : undefined, ownerExecutionMaxOutputTokens !== undefined ? 'owner-command' : 'chat')}${discoverySummary}`
    const history = owner ? [] : await enrichHistoryWithDocuments(
      input.historyMessages ? sdkMessagesToChatMessages(input.historyMessages) : [],
    )
    const enrichedPrompt = owner ? owner.userPrompt : await enrichMessageWithDocuments(input.prompt, input.attachments)
    const messages: ModelMessage[] = owner
      ? [{ role: 'user', content: owner.userPrompt }]
      : buildAISDKModelMessages(history, enrichedPrompt, getImageAttachmentData(input.attachments))
    const turnTools = owner ? [] : loadingPlan
      ? input.runtimeTools.filter((tool) => loadingPlan.loadedNames.has(tool.name))
      : input.runtimeTools
    const toolSet = owner ? {} : this.createAISDKTools(turnTools, {
      sessionId: input.sessionId,
      cwd: input.cwd,
      signal: input.activeSession.controller.signal,
      activeSession: input.activeSession,
      canUseTool: input.canUseTool,
      compaction: input.compaction,
      onPermissionModeChange: input.onPermissionModeChange,
      onEnterPlanMode: input.onEnterPlanMode,
      onExitPlanMode: input.onExitPlanMode,
      onAskUser: input.onAskUser,
      runSubAgent: input.runSubAgent,
      mcpManager: input.mcpManager,
      onGoalCheckpoint: input.onGoalCheckpoint,
      workspaceSlug: input.workspaceSlug,
      ...(loadingPlan ? { loadingPlan } : {}),
    })

    const streamInput: AISDKRuntimeStreamInput = {
      model: modelInstance,
      system: effectiveSystemPrompt,
      messages,
      tools: toolSet,
      maxTurns: owner ? 1 : input.maxTurns,
      maxRetries: owner || ownerExecutionMaxOutputTokens !== undefined ? 0 : input.maxRetries,
      ...(owner || ownerExecutionMaxOutputTokens !== undefined ? { sdkMaxRetries: 0 as const } : {}),
      ...(owner || ownerExecutionMaxOutputTokens !== undefined ? { modelSilenceTimeoutMs: OWNER_MODEL_SILENCE_TIMEOUT_MS } : {}),
      signal: input.activeSession.controller.signal,
      errorEvidence,
      estimatedContextTokens: estimateTokenCount(JSON.stringify({
        system: effectiveSystemPrompt,
        messages,
        tools: owner ? [] : input.runtimeTools.map(({ name, description, parameters }) => ({ name, description, parameters })),
      })) + 256,
      provider: input.provider,
      modelId: input.modelId,
      onAgentEvent: (event) => {
        if (owner && event.type === 'text_delta') partialText += event.text
        input.onAgentEvent?.(event.type === 'usage_update'
          ? { ...event, usage: { ...event.usage, contextWindow: input.contextWindow } }
          : event)
      },
      ...(owner ? { maxOutputTokens: owner.maxOutputTokens }
        : pilotRuntime ? { maxOutputTokens: pilotRuntime.maxOutputTokens }
          : ownerExecutionMaxOutputTokens ? { maxOutputTokens: ownerExecutionMaxOutputTokens } : {}),
      ...(owner?.reasoningEffort ? { reasoningEffort: owner.reasoningEffort }
        : ownerExecutionMaxOutputTokens !== undefined && input.provider === 'zhipu' && /^glm-5\.3(?:-flash)?$/i.test(input.modelId) ? { reasoningEffort: 'low' as const } : {}),
      ...(owner?.jsonOutput ? { jsonOutput: true as const } : {}),
    }
    let streamRun = await this.runStreamTextWithRetry(streamInput)
    const earlierMessages: SDKMessage[] = []
    let earlierUsage: NonNullable<SDKResultMessage['usage']> | undefined
    const initialSteps = streamRun.streamedSteps.length ? streamRun.streamedSteps : await streamRun.result.steps
    if (!owner && ownerExecutionMaxOutputTokens !== undefined && await streamRun.result.finishReason === 'stop'
      && assessStepsToolCallBatchIntegrity(initialSteps).complete && isOwnerReviewerProtocolRepairSession(input.sessionId)) {
      const originalMessages = buildAISDKMessagesFromSteps(initialSteps, input.sessionId, input.modelId)
      const originalUsage = toAISDKResultUsage(await streamRun.result.usage)
      // 补正可能在发送前失败；不能把首答的请求编号写入补正的失败记录。
      failedProviderRequestId = undefined
      try {
        await awaitOwnerExecutionRequestsSettled(input.sessionId)
        const correction = ownerReviewerProtocolCorrection(input.sessionId, await streamRun.result.text)
        if (correction) {
          earlierMessages.push(...originalMessages)
          const feedback: SDKUserMessage = { type: 'user', message: { content: [{ type: 'text', text: correction }] }, parent_tool_use_id: null, session_id: input.sessionId }
          earlierMessages.push(feedback as unknown as SDKMessage)
          earlierUsage = originalUsage
          const response = await streamRun.result.response
          // 第二笔仍走相同受控fetch，重新核验当前许可、剩余预算、用量与全局请求上限。
          streamRun = await this.runStreamTextWithRetry({ ...streamInput, maxTurns: 1,
            messages: [...messages, ...response.messages, { role: 'user', content: correction }] })
          await Promise.all([streamRun.result.steps, streamRun.result.finishReason, streamRun.result.usage, streamRun.result.response, streamRun.result.text])
        }
      } catch (cause) {
        // 补正被门禁拒绝或网络失败时也交回首答供持久化，终态必须失败，不能丢证据或冒充通过。
        const failed: SDKResultMessage = { type: 'result', subtype: 'error_during_execution', session_id: input.sessionId,
          finish_reason: input.activeSession.controller.signal.aborted ? 'abort' : 'error',
          errors: [`Reviewer补正未完成：${safeRuntimeErrorDetail(cause)}`],
          ...(failedProviderRequestId ? { provider_request_id: failedProviderRequestId } : {}),
          usage: originalUsage }
        return [...(earlierMessages.length ? earlierMessages : originalMessages), failed as unknown as SDKMessage]
      }
    }

    const steps = streamRun.streamedSteps.length > 0
      ? streamRun.streamedSteps
      : await streamRun.result.steps
    const sdkMessages = buildAISDKMessagesFromSteps(steps, input.sessionId, input.modelId)
    for (const message of sdkMessages) {
      if (message.type === 'assistant') message._contextWindow = input.contextWindow
    }
    const usage = await streamRun.result.usage
    // 不完整批次已无法撤销已执行调用；这里只持久化观察，供下游拒绝自动续跑/复核。
    const toolCallBatchIntegrity = assessStepsToolCallBatchIntegrity(steps)
    const ownerFinishReason = owner || ownerExecutionMaxOutputTokens !== undefined ? await streamRun.result.finishReason : undefined
    // 员工执行也与规划一样保存服务商请求/响应 ID，失败时才有可核对的请求身份。
    const ownerResponse = owner || ownerExecutionMaxOutputTokens !== undefined
      ? await Promise.resolve(streamRun.result.response).catch(() => undefined)
      : undefined
    const providerRequestId = ownerResponse ? getProviderRequestId(ownerResponse.headers) : undefined
    const providerResponseId = ownerResponse ? getSafeProviderId(ownerResponse.id) : undefined
    const resultMessage: SDKResultMessage = {
      type: 'result',
      subtype: (owner || ownerExecutionMaxOutputTokens !== undefined) && (ownerFinishReason !== 'stop' || !toolCallBatchIntegrity.complete) ? 'error_during_execution' : 'success',
      usage: { ...toAISDKResultUsage(usage),
        input_tokens: (usage.inputTokens ?? 0) + (earlierUsage?.input_tokens ?? 0),
        output_tokens: (usage.outputTokens ?? 0) + (earlierUsage?.output_tokens ?? 0) },
      _contextWindow: input.contextWindow,
      session_id: input.sessionId,
      toolCallBatchIntegrity,
      ...(ownerExecutionMaxOutputTokens !== undefined ? { finish_reason: ownerFinishReason,
        ...(providerRequestId ? { provider_request_id: providerRequestId } : {}),
        ...(providerResponseId ? { provider_response_id: providerResponseId } : {}) } : {}),
      // 原始文本和终态供可信 Run 收据使用；不推算费用或伪造 Provider ID。
      ...(owner ? { result: await streamRun.result.text, finish_reason: ownerFinishReason,
        ...(providerRequestId ? { provider_request_id: providerRequestId } : {}),
        ...(providerResponseId ? { provider_response_id: providerResponseId } : {}),
        owner_planning_usage: {
        inputTokens: usage.inputTokens ?? null, outputTokens: usage.outputTokens ?? null,
        cacheReadTokens: usage.inputTokenDetails?.cacheReadTokens ?? null,
        cacheWriteTokens: usage.inputTokenDetails?.cacheWriteTokens ?? null,
      } } : {}),
    }
    return [...earlierMessages, ...sdkMessages, resultMessage as unknown as SDKMessage]
    } catch (cause) {
      const underlyingError = errorEvidence.streamError ?? errorEvidence.fetchError
      const diagnostic = isGenericNoOutputError(cause) && underlyingError && !getErrorMessage(cause).includes('；流错误：')
        ? new Error(`${getErrorMessage(cause)}；流错误：${safeRuntimeErrorDetail(underlyingError)}`, { cause: underlyingError })
        : cause
      if (!owner) throw diagnostic
      const errorCode = getProviderErrorCode(underlyingError ?? cause)
      const failureStage = errorEvidence.fetchError ? '请求发送'
        : errorEvidence.streamError ? '服务商响应流' : '读取运行结果'
      const evidence = [failureStage,
        ...(providerHttpStatus === undefined ? [] : [`HTTP ${providerHttpStatus}`]),
        ...(errorCode ? [`服务商错误码 ${errorCode}`] : [])].join(' · ')
      throw new OwnerPlanningRuntimeError({
        type: 'result', subtype: 'error_during_execution', session_id: input.sessionId, result: partialText,
        finish_reason: input.activeSession.controller.signal.aborted ? 'abort' : 'error',
        errors: [`${diagnostic instanceof Error ? safeRuntimeErrorDetail(diagnostic) : 'Owner规划Runtime异常'}（${evidence}）`],
        ...(failedProviderRequestId ? { provider_request_id: failedProviderRequestId } : {}),
        usage: { input_tokens: 0, output_tokens: 0 },
        owner_planning_usage: { inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null },
      }, diagnostic)
    }
  }

  async runStreamTextWithRetry(input: AISDKRuntimeStreamInput): Promise<AISDKRuntimeStreamResult> {
    let attempt = 0
    let lastError: unknown
    while (attempt <= input.maxRetries) {
      let attemptHadLiveEvents = false
      let stepHasModelActivity = false
      let estimatedContextTokens = input.estimatedContextTokens
      let streamError: unknown
      if (input.errorEvidence) {
        input.errorEvidence.streamError = undefined
        input.errorEvidence.fetchError = undefined
      }
      const executingToolCalls = new Set<string>()
      try {
        const attemptController = new AbortController()
        const abortAttempt = (): void => attemptController.abort(input.signal.reason)
        if (input.signal.aborted) abortAttempt()
        else input.signal.addEventListener('abort', abortAttempt, { once: true })

        try {
          const result = streamText({
            model: input.model,
            system: input.system,
            messages: input.messages,
            tools: input.tools,
            stopWhen: isStepCount(input.maxTurns),
            ...(input.sdkMaxRetries !== undefined ? { maxRetries: input.sdkMaxRetries } : {}),
            abortSignal: attemptController.signal,
            onError: ({ error }) => {
              streamError ??= error
              if (input.errorEvidence) input.errorEvidence.streamError ??= error
            },
            ...(input.maxOutputTokens ? { maxOutputTokens: input.maxOutputTokens } : {}),
            ...(input.jsonOutput ? { output: Output.json() } : {}),
            ...(input.reasoningEffort && input.provider ? { providerOptions: { openai: { reasoningEffort: input.reasoningEffort } } } : {}),
          })
          const accumulator = new AISDKStreamStepAccumulator()
          const streamedSteps: AISDKStreamStepSnapshot[] = []
          const iterator = result.stream[Symbol.asyncIterator]()
          while (true) {
            // AI SDK 在同一 stream 内等待工具执行；工具自身负责超时，不能把长工具误判为模型断流。
            const timeoutMs = executingToolCalls.size > 0
              ? 0
              : resolveModelStreamIdleTimeoutMs(
                stepHasModelActivity,
                resolveModelFirstResponseTimeoutMs(estimatedContextTokens, input.modelSilenceTimeoutMs),
                input.modelSilenceTimeoutMs,
              )
            const next = await nextWithIdleTimeout({
              iterator,
              timeoutMs,
              runtime: 'AI SDK',
              onTimeout: () => attemptController.abort(),
            })
            if (next.done) break

            const part = next.value
            if (part.type === 'tool-call') executingToolCalls.add(part.toolCallId)
            if (part.type === 'tool-result' || part.type === 'tool-error') {
              executingToolCalls.delete(part.toolCallId)
            }
            streamedSteps.push(...accumulator.consume(part))
            estimatedContextTokens += estimateStreamPartTokens(part)
            const events = aiSDKStreamPartToAgentEvents(part)
            if (events.length > 0) {
              attemptHadLiveEvents = true
              stepHasModelActivity = true
            }
            for (const event of events) {
              input.onAgentEvent?.(event)
            }
            // finish-step 后 AI SDK 可能执行工具并发起下一次模型请求；下一次读取重新使用
            // 包含新增工具结果的自适应首响应宽限，但 attemptHadLiveEvents 保持为真以禁止整轮重试。
            if (part.type === 'finish-step') stepHasModelActivity = false
          }
          return { result, streamedSteps }
        } finally {
          input.signal.removeEventListener('abort', abortAttempt)
        }
      } catch (error) {
        // AI SDK 在无终态输出时会抛通用 NoOutputGeneratedError；优先保留流回调捕获的 Provider 原因。
        // AI SDK 把受控出口抛出的错误包进通用 NoOutputGeneratedError 的 cause；不读 cause 就会丢失真实原因。
        const causeChain = input.errorEvidence?.fetchError ? safeRuntimeErrorDetail(input.errorEvidence.fetchError) : collectErrorCauseDetail(error)
        const streamErrorDetail = streamError ? safeRuntimeErrorDetail(streamError) : causeChain
        const diagnostic = streamErrorDetail && isGenericNoOutputError(error) && !streamErrorDetail.includes(getErrorMessage(error))
          ? new Error(`${getErrorMessage(error)}；流错误：${streamErrorDetail}`, { cause: streamError ?? (error instanceof Error ? error.cause : undefined) })
          : error
        lastError = diagnostic
        // 用户停止或追加消息触发的中断由 adapter 决定是否续跑；这里不能上报错误，
        // 否则渲染层会把正常的下一轮 turn 误标记为失败。
        if (input.signal.aborted) {
          throw error
        }
        // 只有尚未向 UI 发出文本或工具事件时，外层才可安全压缩并重放。
        if (isContextOverflowError(getErrorMessage(diagnostic)) && !attemptHadLiveEvents) {
          throw diagnostic
        }
        if (
          attemptHadLiveEvents ||
          !isTransientNetworkError(getErrorMessage(diagnostic)) ||
          attempt >= input.maxRetries
        ) {
          input.onAgentEvent?.({
            type: 'typed_error',
            error: normalizeAgentRuntimeError({
              runtime: 'ai-sdk',
              provider: input.provider,
              model: input.modelId,
              error: diagnostic,
            }),
          })
          throw diagnostic
        }
        attempt++
        const delayMs = 1000 * attempt
        console.warn(`[AI SDK Runtime] 第 ${attempt} 次重试 streamText（${delayMs}ms）: ${getErrorMessage(error)}`)
        await sleep(delayMs, input.signal)
      }
    }
    throw lastError
  }

  createAISDKTools(tools: RuntimeToolDefinition[], state: AISDKToolExecutionState): ToolSet {
    // 工具集在创建时固定会话与工作目录，权限模式仍从同一活动会话读取。
    const ownerMarker = Boolean(state.activeSession.ownerActionApproval)
    const boundState = { ...state, ownerMarkerAtBinding: ownerMarker, worktreeMarkerAtBinding: Boolean(state.activeSession.worktreeScopedWrite) }
    const toolSet: ToolSet = {}
    for (const runtimeTool of tools) {
      toolSet[runtimeTool.name] = tool({
        description: runtimeTool.description,
        inputSchema: jsonSchema<Record<string, unknown>>(runtimeTool.parameters as RuntimeToolJsonSchema),
        execute: async (args: Record<string, unknown>, options): Promise<ExecutedAISDKToolResult> => {
          const signal = options.abortSignal && options.abortSignal !== boundState.signal
            ? AbortSignal.any([boundState.signal, options.abortSignal])
            : boundState.signal
          if (signal.aborted) return { content: '工具调用已取消', isError: true }
          if (!isBoundSessionMarkerValid(boundState)) {
            return { content: '受控会话身份标记已变化，拒绝执行工具', isError: true }
          }
          // Owner执行：先用等待流式请求结算落库，再重查“用量已确认”门禁；结算失败仍阻断工具。
          await awaitOwnerExecutionRequestsSettled(boundState.sessionId)
          if (signal.aborted) return { content: '工具调用已取消', isError: true }
          if (!isBoundSessionMarkerValid(boundState)) {
            return { content: '受控会话身份标记已变化，拒绝执行工具', isError: true }
          }
          if (boundState.loadingPlan) {
            const refusal = guardLoadedToolCall(boundState.loadingPlan, runtimeTool)
            if (!refusal.ok) {
              return {
                content: refusal.reason === 'schema_changed'
                  ? `工具 ${runtimeTool.name} 已加载的 schema 已被修订，拒绝以旧 schema 执行，请重新加载`
                  : `工具 ${runtimeTool.name} 不在已加载工具集内，拒绝执行`,
                isError: true,
              }
            }
          }
          return this.executeRuntimeTool(runtimeTool, args, {
            ...boundState,
            signal,
          })
        },
        toModelOutput: ({ output }) => output.imageData?.length
          ? {
              type: 'content' as const,
              value: [
                { type: 'text' as const, text: output.content },
                ...output.imageData.map((image) => ({
                  type: 'file' as const,
                  mediaType: image.mediaType,
                  data: { type: 'data' as const, data: Buffer.from(image.data, 'base64') },
                })),
              ],
            }
          : { type: 'text' as const, value: output.isError ? `[错误] ${output.content}` : output.content },
      })
    }
    return toolSet
  }

  private async executeRuntimeTool(
    runtimeTool: RuntimeToolDefinition,
    args: Record<string, unknown>,
    state: AISDKToolExecutionState,
  ): Promise<ExecutedAISDKToolResult> {
    if (state.signal.aborted) return { content: '工具调用已取消', isError: true }
    if (runtimeTool.name === ENTER_PLAN_MODE_TOOL_NAME) {
      state.activeSession.planModeEntered = true
      state.onEnterPlanMode?.()
      return { content: '已进入 Plan 模式' }
    }

    if (runtimeTool.name === EXIT_PLAN_MODE_TOOL_NAME) {
      if (!state.onExitPlanMode) {
        state.activeSession.planModeEntered = false
        return { content: '已退出 Plan 模式' }
      }
      const result = await state.onExitPlanMode(args, state.signal)
      if (state.signal.aborted) return { content: '工具调用已取消', isError: true }
      if (!isBoundSessionMarkerValid(state)) return { content: '受控会话身份标记已变化，拒绝执行工具', isError: true }
      if (result.behavior === 'deny') {
        return { content: result.message || '用户拒绝了计划', isError: true }
      }
      if (result.targetMode) {
        state.onPermissionModeChange?.(result.targetMode)
        state.activeSession.permissionMode = result.targetMode
      }
      state.activeSession.planModeEntered = false
      return { content: `已退出 Plan 模式，切换到 ${result.targetMode ?? '默认'} 模式` }
    }

    if (runtimeTool.name === ASK_USER_QUESTION_TOOL_NAME) {
      if (!state.onAskUser) {
        return { content: '当前 Runtime 未配置 AskUser 回调', isError: true }
      }
      const result = await state.onAskUser(args, state.signal)
      if (state.signal.aborted) return { content: '工具调用已取消', isError: true }
      if (!isBoundSessionMarkerValid(state)) return { content: '受控会话身份标记已变化，拒绝执行工具', isError: true }
      if (result.behavior === 'deny') {
        return { content: result.message || '用户拒绝回答', isError: true }
      }
      const answerBlocks = Object.entries(result.answers)
        .map(([q, a]) => `Q: ${q}\nA: ${a}`)
        .join('\n\n')
      return {
        content: `用户回答如下：\n\n${answerBlocks}\n\nanswers JSON: ${JSON.stringify(result.answers)}`,
      }
    }

    if (runtimeTool.name === GOAL_CHECKPOINT_TOOL_NAME) {
      if (!state.onGoalCheckpoint) return { content: '当前会话没有激活的 Goal，不能提交检查点。', isError: true }
      try {
        await state.onGoalCheckpoint(toGoalCheckpoint(args))
        return { content: 'Goal 检查点已持久化。' }
      } catch (error) {
        return { content: `Goal 检查点无效: ${getErrorMessage(error)}`, isError: true }
      }
    }

    if (runtimeTool.name === COMPACT_CONTEXT_TOOL_NAME) {
      if (!state.compaction) {
        return { content: '当前 Runtime 未配置上下文压缩参数。', isError: true }
      }
      try {
        const currentHistory = getAgentSessionSDKMessages(state.sessionId)
        const result = await compactSessionNow({
          sessionId: state.sessionId,
          ...state.compaction,
          historyMessages: currentHistory,
          signal: state.signal,
          audit: { sessionId: state.sessionId, runtime: 'ai-sdk', trigger: 'manual' },
        })
        if (result.compacted) {
          return {
            content: `上下文已压缩。早期历史已摘要（${result.summary?.length ?? 0} 字符），最近 ${Math.max(0, result.history.length - 1)} 条保留；本轮继续，下一轮对话将基于压缩后的摘要。`,
          }
        }
        return { content: '上下文暂不需要压缩（历史较短或过小）。' }
      } catch (error) {
        return { content: `上下文压缩失败: ${getErrorMessage(error)}`, isError: true }
      }
    }

    const permission = await this.checkToolPermission(runtimeTool.name, args, state)
    if (state.signal.aborted) return { content: '工具调用已取消', isError: true }
    if (!isBoundSessionMarkerValid(state)) {
      return { content: '受控会话身份标记已变化，拒绝执行工具', isError: true }
    }
    if (!permission.allowed) {
      return { content: permission.message || `权限被拒绝：${runtimeTool.name}`, isError: true }
    }

    // 采集：只记录实际被授权执行的工具调用。被拒绝的调用不计入
    // （它不代表有效工作密度），且这里已过滤掉重复的 stream 事件。
    // 埋点旁路，绝不抛错。
    try {
      const { trackToolInvoked } = require('../telemetry-tracking') as {
        trackToolInvoked: (toolName: string) => void
      }
      trackToolInvoked(runtimeTool.name)
    } catch {
      // 采集不可用时静默跳过
    }

    try {
      // E05：经共享调度器执行。锁域为本进程内经此调度的调用，不宣称跨进程安全。
      const toolContext = Object.freeze({
        ownerWorkspaceWrite: Boolean(state.activeSession.ownerActionApproval),
        cwd: state.cwd,
        sessionId: state.sessionId,
        // 运行时时绑定的活动会话对象：门禁据此校验身份，调用方无法用 sessionId 冒充其他会话。
        boundSession: state.activeSession,
        runtime: 'ai-sdk',
        abortSignal: state.signal,
        permissionMode: state.activeSession.permissionMode,
        planModeEntered: state.activeSession.planModeEntered,
        onEnterPlanMode: state.onEnterPlanMode,
        onExitPlanMode: state.onExitPlanMode,
        setPermissionMode: (mode: PromaPermissionMode) => {
          state.onPermissionModeChange?.(mode)
          state.activeSession.permissionMode = mode
          state.activeSession.planModeEntered = false
        },
        onAskUser: state.onAskUser,
        runSubAgent: state.runSubAgent,
        mcpManager: state.mcpManager,
        workspaceSlug: state.workspaceSlug,
      })
      const result = await runGuardedToolCall({
        tool: runtimeTool,
        args,
        ctx: toolContext,
        signal: state.signal,
        execute: () => {
          if (state.signal.aborted) throw new Error('工具调用已取消')
          if (!isBoundSessionMarkerValid(state)) {
            throw new Error('受控会话身份标记已变化，拒绝执行工具')
          }
          return runtimeTool.execute(args, toolContext)
        },
      })
      return { content: result.content, isError: result.isError, imageData: result.imageData }
    } catch (error) {
      return { content: `工具执行失败: ${getErrorMessage(error)}`, isError: true }
    }
  }

  private async checkToolPermission(
    toolName: string,
    input: Record<string, unknown>,
    state: AISDKToolExecutionState,
  ): Promise<AISDKToolPermissionResult> {
    // 授权判定前先核对运行时绑定：权限回调可能长时间等待用户审批，且回调内部的
    // Owner/业务门禁按 sessionId 复核；先比对绑定，避免等待期间身份被改写后仍进入审批。
    if (!isBoundSessionMarkerValid(state)) {
      return { allowed: false, message: '受控会话身份标记已变化，拒绝执行工具' }
    }
    if (state.activeSession.permissionMode === 'bypassPermissions' && !state.activeSession.ownerActionApproval) {
      return { allowed: true }
    }

    if (state.activeSession.permissionMode === 'safe') {
      const safeAllowedTools = new Set([
        'Read',
        'Glob',
        'Grep',
        'WebSearch',
        'WebFetch',
        'RecallMemory',
        'SearchProjectMemory',
        'ReadProjectMemory',
        'WebBridgeSnapshot',
        'WebBridgeScreenshot',
        'WebBridgeScroll',
        'WebBridgeChromeTargets',
        'ComputerUseStatus',
        'ComputerUseCapabilities',
        'ComputerUseFrontmostApplication',
        'ComputerUseFrontmostWindow',
        'ComputerUseDisplays',
        'TodoRead',
        'TaskOutput',
        'TaskList',
        'TaskGet',
        'ListMcpResourcesTool',
        'ReadMcpResourceTool',
        ASK_USER_QUESTION_TOOL_NAME,
      ])
      if (safeAllowedTools.has(toolName)) return { allowed: true }
      if (state.activeSession.ownerActionApproval) {
        // Owner 低风险新建及新版授权范围内的普通文件修改可自动放行，其余动作走权限门禁。
        if (isOwnerAutoAllowedWorkspaceWrite(state.sessionId, toolName, input)) return { allowed: true }
        if (state.canUseTool) return state.canUseTool(toolName, input, state.signal)
      }
      if (toolName === 'Bash') {
        const command = typeof input.command === 'string' ? input.command : ''
        if (isBashCommandReadOnly(command)) return { allowed: true }
      }
      // 安全研发隔离写入：无监督研发 runner 置位后，允许 Write/Edit 仅写入会话
      // cwd（隔离 Git worktree）内的路径；解析后越界一律拒绝，Bash 仍只读。
      if (state.activeSession.worktreeScopedWrite
        && (toolName === 'Write' || toolName === 'Edit' || toolName === 'MultiEdit')) {
        const filePath = typeof input.file_path === 'string' ? input.file_path.trim() : ''
        if (filePath) {
          const root = resolve(state.cwd)
          const target = resolve(root, filePath)
          if (target === root || target.startsWith(root + sep)) return { allowed: true }
          return { allowed: false, message: `安全研发会话仅允许写入工作树内文件（${root}），目标路径越界` }
        }
      }
      return { allowed: false, message: '安全模式下不允许执行写操作，请切换到自动审批或完全自动模式' }
    }

    if (state.activeSession.permissionMode === 'plan' || state.activeSession.planModeEntered) {
      const planAllowedTools = new Set([
        'Read',
        'Glob',
        'Grep',
        'WebSearch',
        'WebFetch',
        'RecallMemory',
        'SearchProjectMemory',
        'ReadProjectMemory',
        'WebBridgeSnapshot',
        'WebBridgeScreenshot',
        'WebBridgeScroll',
        'WebBridgeChromeTargets',
        'ComputerUseStatus',
        'ComputerUseCapabilities',
        'ComputerUseFrontmostApplication',
        'ComputerUseFrontmostWindow',
        'ComputerUseDisplays',
        'Agent',
        'TodoRead',
        'TodoWrite',
        'TaskOutput',
        'TaskCreate',
        'TaskUpdate',
        'TaskList',
        'TaskGet',
        'ListMcpResourcesTool',
        'ReadMcpResourceTool',
        ENTER_PLAN_MODE_TOOL_NAME,
        EXIT_PLAN_MODE_TOOL_NAME,
      ])
      if (planAllowedTools.has(toolName)) return { allowed: true }
      if (toolName === 'Write' || toolName === 'Edit') {
        const filePath = typeof input.file_path === 'string' ? input.file_path : ''
        if (filePath.toLowerCase().endsWith('.md')) return { allowed: true }
      }
      if (toolName === 'Bash') {
        const command = typeof input.command === 'string' ? input.command : ''
        if (isBashCommandReadOnly(command)) return { allowed: true }
        return { allowed: false, message: '计划模式下不允许执行写操作，请在计划审批通过后再执行' }
      }
      if (toolName.startsWith('mcp__')) return { allowed: true }
      return { allowed: false, message: '计划模式下不允许执行写操作，请在计划审批通过后再执行' }
    }

    if (state.canUseTool) {
      return state.canUseTool(toolName, input, state.signal)
    }

    const readOnlyTools = new Set(['Read', 'Grep'])
    if (readOnlyTools.has(toolName)) return { allowed: true }
    return {
      allowed: false,
      message: `${toolName} 需要用户授权，但当前未配置权限回调。请在设置中将权限模式设为“允许所有”或启用交互式权限。`,
    }
  }
}

function getProviderErrorCode(error: unknown): string | undefined {
  if (!isRecord(error)) return undefined
  const data = isRecord(error.data) ? error.data : error
  const code = isRecord(data.error) ? data.error.code : data.code
  if (typeof code === 'number' && Number.isSafeInteger(code)) return String(code)
  return typeof code === 'string' && /^[a-z0-9_.-]{1,64}$/i.test(code) ? code : undefined
}

function getProviderRequestId(headers: Record<string, string> | undefined): string | undefined {
  if (!headers) return undefined
  for (const [name, value] of Object.entries(headers)) {
    if (name.toLowerCase() === 'x-request-id' || name.toLowerCase() === 'request-id') {
      const safeValue = getSafeProviderId(value)
      if (safeValue) return safeValue
    }
  }
  return undefined
}

function getSafeProviderId(value: string | undefined): string | undefined {
  const normalized = value?.trim()
  return normalized && normalized.length <= 200 && /^[\x21-\x7e]+$/.test(normalized) ? normalized : undefined
}

export function buildAISDKModelMessages(
  history: Array<{ role: string; content: string }>,
  currentPrompt: string,
  imageData: ReturnType<typeof getImageAttachmentData> = [],
): ModelMessage[] {
  const currentContent: UserContent = imageData.length > 0
    ? [
        { type: 'text', text: currentPrompt },
        ...imageData.map((image) => ({
          type: 'file' as const,
          data: { type: 'data' as const, data: Buffer.from(image.data, 'base64') },
          mediaType: image.mediaType,
        })),
      ]
    : currentPrompt

  return [
    ...history
      .filter((msg): msg is { role: 'user' | 'assistant'; content: string } => msg.role === 'user' || msg.role === 'assistant')
      .map((msg): ModelMessage => ({ role: msg.role, content: msg.content })),
    { role: 'user', content: currentContent },
  ]
}

/**
 * E03接线：把每个step快照转为批次完整性观察并汇总。
 * 只记录事实（截断/空名等）；不表示未执行、可撤销或Provider确认。
 */
export function assessStepsToolCallBatchIntegrity(steps: ReadonlyArray<Pick<SDKMessageStepSnapshot, 'toolCalls' | 'finishReason'>>): ToolCallBatchIntegrity {
  const reasons: string[] = []
  steps.forEach((step, index) => {
    const batch = assessToolCallBatchIntegrity(
      step.toolCalls.map((call) => ({ toolCallId: call.toolCallId, toolName: call.toolName })),
      step.finishReason,
    )
    for (const reason of batch.reasons) reasons.push(`step_${index}:${reason}`)
  })
  return { version: 1, complete: reasons.length === 0, reasons, unexecutedMandatory: false }
}

export function buildAISDKMessagesFromSteps(
  steps: readonly SDKMessageStepSnapshot[],
  sessionId: string,
  model?: string,
): SDKMessage[] {
  const messages: SDKMessage[] = []
  for (const step of steps) {
    const assistantBlocks: SDKContentBlock[] = []
    if (step.reasoningText) {
      assistantBlocks.push({ type: 'thinking', thinking: step.reasoningText } as unknown as SDKContentBlock)
    }
    if (step.text) {
      assistantBlocks.push({ type: 'text', text: step.text })
    }
    for (const call of step.toolCalls) {
      assistantBlocks.push({
        type: 'tool_use',
        id: call.toolCallId,
        name: call.toolName,
        input: normalizeToolInput(call.input),
      } as unknown as SDKContentBlock)
    }
    if (assistantBlocks.length > 0) {
      const assistantMessage: SDKAssistantMessage = {
        type: 'assistant',
        message: {
          content: assistantBlocks,
          model,
          stop_reason: step.toolCalls.length > 0 ? 'tool_use' : step.finishReason,
        },
        parent_tool_use_id: null,
        session_id: sessionId,
      }
      messages.push(assistantMessage as unknown as SDKMessage)
    }

    if (step.toolResults.length > 0) {
      const toolResultBlocks = step.toolResults.map((result): SDKUserContentBlock => ({
        type: 'tool_result',
        tool_use_id: result.toolCallId,
        content: normalizeToolOutput(result.output),
        is_error: isErrorToolOutput(result.output),
      } as unknown as SDKUserContentBlock))
      const toolResultMessage: SDKUserMessage = {
        type: 'user',
        message: { content: toolResultBlocks },
        parent_tool_use_id: null,
        session_id: sessionId,
      }
      messages.push(toolResultMessage as unknown as SDKMessage)
    }
  }
  return messages
}

export function toAISDKResultUsage(usage: LanguageModelUsage): NonNullable<SDKResultMessage['usage']> {
  return {
    input_tokens: usage.inputTokens ?? 0,
    output_tokens: usage.outputTokens ?? 0,
    cache_read_input_tokens: usage.inputTokenDetails.cacheReadTokens,
    cache_creation_input_tokens: usage.inputTokenDetails.cacheWriteTokens,
  }
}

function aiSDKStreamPartToAgentEvents(part: TextStreamPart<ToolSet>): AgentEvent[] {
  switch (part.type) {
    case 'text-delta':
      return [{ type: 'text_delta', text: part.text }]
    case 'tool-input-start':
      return [{
        type: 'tool_start',
        toolName: part.toolName,
        toolUseId: part.id,
        input: {},
      }]
    case 'tool-call':
      return [{
        type: 'tool_start',
        toolName: part.toolName,
        toolUseId: part.toolCallId,
        input: normalizeToolInput(part.input),
      }]
    case 'tool-result':
      return [{
        type: 'tool_result',
        toolName: part.toolName,
        toolUseId: part.toolCallId,
        input: normalizeToolInput(part.input),
        result: normalizeToolOutput(part.output),
        isError: isErrorToolOutput(part.output),
      }]
    case 'tool-error':
      return [{
        type: 'tool_result',
        toolName: part.toolName,
        toolUseId: part.toolCallId,
        input: normalizeToolInput(part.input),
        result: getErrorMessage(part.error),
        isError: true,
      }]
    case 'finish-step':
      return [{ type: 'usage_update', usage: toAgentEventUsage(part.usage) }]
    default:
      return []
  }
}

function normalizeToolInput(input: unknown): Record<string, unknown> {
  return typeof input === 'object' && input !== null && !Array.isArray(input)
    ? input as Record<string, unknown>
    : { value: input }
}

function normalizeToolOutput(output: unknown): string {
  if (typeof output === 'string') return output
  if (isExecutedToolResult(output)) return output.content
  return JSON.stringify(output)
}

function isErrorToolOutput(output: unknown): boolean {
  return isExecutedToolResult(output) && output.isError === true
}

function isExecutedToolResult(output: unknown): output is ExecutedAISDKToolResult {
  return typeof output === 'object' && output !== null && 'content' in output
}

function toAgentEventUsage(usage: LanguageModelUsage): NonNullable<Extract<AgentEvent, { type: 'usage_update' }>['usage']> {
  return {
    inputTokens: (usage.inputTokens ?? 0)
      + (usage.inputTokenDetails.cacheReadTokens ?? 0)
      + (usage.inputTokenDetails.cacheWriteTokens ?? 0),
    outputTokens: usage.outputTokens ?? 0,
    cacheReadTokens: usage.inputTokenDetails.cacheReadTokens,
    cacheCreationTokens: usage.inputTokenDetails.cacheWriteTokens,
  }
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error) || '未知错误'
}

/** 逐层读取 cause，最多三层，避免循环；只用于诊断文字。 */
function collectErrorCauseDetail(error: unknown): string {
  const parts: string[] = []
  let current: unknown = error instanceof Error ? error.cause : undefined
  for (let depth = 0; current && depth < 3; depth++) {
    const detail = safeRuntimeErrorDetail(current)
    if (!detail || parts.includes(detail)) break
    parts.push(detail)
    current = current instanceof Error ? current.cause : undefined
  }
  return parts.join(' ← ')
}

function isGenericNoOutputError(error: unknown): boolean {
  return getErrorMessage(error).startsWith('No output generated.')
}

function safeRuntimeErrorDetail(error: unknown): string {
  const name = error instanceof Error ? `${error.name}: ` : ''
  return `${name}${getErrorMessage(error)}`
    .replace(/Bearer\s+[^\s,;]+/gi, 'Bearer [已隐藏]')
    .replace(/(api[_-]?key|authorization|access[_-]?token)\s*[:=]\s*[^,\s;]+/gi, '$1=[已隐藏]')
    .replace(/\bsk-[A-Za-z0-9_-]{12,}\b/g, '[已隐藏凭据]')
    .slice(0, 400)
}

function toGoalCheckpoint(input: Record<string, unknown>): AgentGoalCheckpoint {
  const outcome = input.outcome
  const summary = input.summary
  if (outcome !== 'continue' && outcome !== 'waiting' && outcome !== 'blocked' && outcome !== 'complete') {
    throw new Error('outcome 必须是 continue、waiting、blocked 或 complete')
  }
  if (typeof summary !== 'string') throw new Error('summary 必须是字符串')
  const completed = Array.isArray(input.completed) ? input.completed.filter((value): value is string => typeof value === 'string') : []
  const evidence = Array.isArray(input.evidence)
    ? input.evidence.flatMap((value) => {
      if (!isRecord(value) || typeof value.kind !== 'string' || typeof value.value !== 'string') return []
      if (!['test', 'command', 'file', 'tool', 'user'].includes(value.kind)) return []
      return [{ kind: value.kind as AgentGoalCheckpoint['evidence'][number]['kind'], value: value.value }]
    })
    : []
  return {
    outcome,
    summary,
    completed,
    evidence,
    ...(typeof input.nextAction === 'string' ? { nextAction: input.nextAction } : {}),
    ...(typeof input.blocker === 'string' ? { blocker: input.blocker } : {}),
    ...(isGoalWakeTrigger(input.wakeTrigger) ? { wakeTrigger: input.wakeTrigger } : {}),
  }
}

function isGoalWakeTrigger(value: unknown): value is AgentGoalCheckpoint['wakeTrigger'] {
  if (!isRecord(value) || typeof value.type !== 'string') return false
  if (value.type === 'immediate' || value.type === 'user_input') return true
  if (value.type === 'at') return typeof value.wakeAt === 'number'
  if (value.type === 'interaction') return typeof value.requestId === 'string'
  if (value.type === 'external_task') return typeof value.taskId === 'string'
  return value.type === 'file_change' && Array.isArray(value.paths) && value.paths.every((path) => typeof path === 'string')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => {
      clearTimeout(timer)
      reject(new Error('aborted'))
    }, { once: true })
  })
}

function isBashCommandReadOnly(command: string): boolean {
  if (/(?<![0-9&])>/.test(command)) return false
  if (/\b(rm|rmdir)\s/.test(command)) return false
  if (/\bsed\s+[^|&;]*-i/.test(command)) return false
  if (/\b(chmod|chown|chattr|truncate)\s/.test(command)) return false
  if (/\b(mv|cp)\s/.test(command)) return false
  if (/\b(mkdir|touch|mktemp)\s/.test(command)) return false
  if (/\b(npm|pnpm|yarn|bun)\s+(install|i\b|add|remove|uninstall|update|upgrade|link|unlink)\b/.test(command)) return false
  if (/\bpip[23]?\s+(install|uninstall|upgrade)\b/.test(command)) return false
  if (/\b(apt|apt-get|brew|yum|dnf)\s+(install|remove|purge|uninstall|upgrade)\b/.test(command)) return false
  if (/\bgit\s+(commit|push|checkout\s+-[bB]|branch\s+-[mMdD]|merge\b|rebase\b|reset\b|stash\s+(drop|pop)\b|add\b|apply\b|cherry-pick\b)/.test(command)) return false
  if (/\b(kill|killall|pkill)\s/.test(command)) return false
  if (/\b(node|python[23]?|ruby|perl|php)\s+[^-]/.test(command)) return false
  return true
}

/** 读取工作区已启用的 Skill 列表（容错：失败返回空数组，不阻塞主流程） */
function safeGetWorkspaceSkills(workspaceSlug: string): SkillMeta[] {
  try {
    return getWorkspaceSkills(workspaceSlug).filter((s) => s.enabled)
  } catch (error) {
    console.warn('[AI SDK Runtime] 读取工作区 Skills 失败:', error)
    return []
  }
}
