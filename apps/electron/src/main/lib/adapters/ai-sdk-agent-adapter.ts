import { scopeWorkflowInput, workflowTools } from '../workflow-runtime-scope'
import { RuntimeStarts } from './runtime-starts'
import { bindAISDKSessionIdentity, revokeAISDKSessionIdentity } from '../agent-runtime/ai-sdk-session-identity'
import { assertNoOwnerBusinessSession } from '../project-owner-task-evidence'
import { assertBoundToolSession, assertToolAllowedForSessionPurpose, getOwnerExecutionToolNames, isOwnerWorkspaceFileActionCandidate } from '../project-owner-execution-gates'
import { OwnerPlanningRuntimeError } from '../agent-runtime/owner-planning-runtime-error'
/**
 * Vercel AI SDK Agent Runtime 适配器。
 *
 * 目标是让未来 Web/Server runtime 可以复用同一套模型与工具协议；当前先接入
 * OpenAI-compatible provider，工具执行和权限仍复用 Proma 自己的 runtime 工具层。
 */

import { resolveChannelContextWindow } from '../model-context-capability'
import type {
  AgentProviderAdapter,
  AgentQueryInput,
  AgentGoalCheckpoint,
  McpServerEntry,
  PromaPermissionMode,
  ProviderType,
  SDKMessage,
  SDKUserMessageInput,
} from '@gravitas/shared'
import { allowsKeylessChannel, getAgentProviderProtocol, isAgentCompatibleProvider, resolveAgentRuntimeBaseUrl } from '@gravitas/shared'
import { createCoreTools, GOAL_CHECKPOINT_TOOL_NAME } from '../agent-runtime/tool-registry'
import { ownerSnapshotTool } from '../agent-runtime/tool-impls/owner-snapshot-tool'
import { compactSessionNow, maybeAutoCompact } from '../agent-runtime/context-compaction'
import {
  AISDKRuntimeCore,
  type AISDKCanUseToolCallback,
  type AISDKRuntimeSessionState,
} from '../agent-runtime/ai-sdk-runtime-core'
import { ElectronRuntimeMcpService, type RuntimeMcpService } from '../agent-runtime/runtime-mcp-service'
import { assertRuntimePolicy } from '../agent-runtime/harness-policy'
import { resolveOwnerPlanningSession } from '../project-owner-planning-source'
import { getAgentWorkspace, getAgentWorkspaceCwd } from '../agent-workspace-manager'
import { getChannelById, decryptApiKey } from '../channel-manager'
import { resolve } from 'node:path'
import { getAgentSessionMeta } from '../agent-session-manager'
import { buildPilotRequestRuntime, resolvePilotBudgetForSession } from '../project-pilot-request-exit'
import { isContextOverflowError } from '../error-patterns'
import { assertControlledPermissionChange, createControlledProviderFetch, isControlledProviderSession } from '../controlled-provider-boundary'
import { getEffectiveProxyUrl } from '../proxy-settings-service'
import { getFetchFn } from '../proxy-fetch'
import { traceModelFetch } from '../agent-trace-fetch'

export interface AISDKAgentQueryOptions extends AgentQueryInput {
  /** 网页快照等纯文本任务不加载工具和工作区技能。 */
  workflowCapabilityPolicy?: import('@gravitas/shared').WorkflowCapabilityPolicy
  disableTools?: boolean
  /** 最大工具调用 step 数 */
  maxTurns?: number
  /** 系统提示词 */
  systemPrompt?: string
  /** 权限模式 */
  permissionMode?: PromaPermissionMode
  /** 安全研发隔离写入边界：置位后 safe 模式允许 Write/Edit 仅写会话 cwd 内路径 */
  worktreeScopedWrite?: boolean
  /** 仅由AgentOrchestrator从专用Owner dispatcher上下文写入。 */
  ownerActionApproval?: boolean
  /** 自定义权限检查回调 */
  canUseTool?: AISDKCanUseToolCallback
  /** 历史 SDKMessage */
  historyMessages?: SDKMessage[]
  /** 最大 LLM 请求重试次数 */
  maxRetries?: number
  /** D03：独立工具加载（opt-in）；不传 = 全量工具既有行为。 */
  toolLoading?: import('../agent-runtime/tool-loading-gate').ToolLoadingSpec
  /** 工作区 MCP 服务器配置 */
  mcpServers?: Record<string, McpServerEntry>
  /** 工作区 slug，用于 MCP OAuth token 隔离 */
  workspaceSlug?: string
  /** MCP OAuth 需要用户授权时回调 */
  onMcpAuthRequired?: (payload: import('../agent-runtime/mcp-client').McpAuthRequiredPayload) => void
  /** 进入 Plan 模式通知回调 */
  onEnterPlanMode?: () => void
  /** 退出 Plan 模式审批回调 */
  onExitPlanMode?: (
    input: Record<string, unknown>,
    signal: AbortSignal,
  ) => Promise<{ behavior: 'allow'; targetMode?: PromaPermissionMode } | { behavior: 'deny'; message: string }>
  /** AskUserQuestion 工具回调 */
  onAskUser?: (
    input: Record<string, unknown>,
    signal: AbortSignal,
  ) => Promise<{ behavior: 'allow'; answers: Record<string, string> } | { behavior: 'deny'; message: string }>
  /** Sub Agent 运行回调 */
  runSubAgent?: import('../agent-runtime/types').ToolContext['runSubAgent']
  /** GoalCheckpoint 回调；存在激活 Goal 时由编排层注入。 */
  onGoalCheckpoint?: (checkpoint: AgentGoalCheckpoint) => Promise<void>
  /** 额外内置工具（如 collaboration 协作子会话）；以 name 去重追加到核心工具之后 */
  extraTools?: Array<{
    name: string
    description: string
    parameters: Record<string, unknown>
    execute(input: Record<string, unknown>): Promise<string>
  }>
  /** 用户通过命令菜单/引用面板显式选择的 Skill slug 列表（自研 runtime 按需提示读取） */
  skillMentions?: string[]
}

interface ActiveAISDKSession {
  state: AISDKRuntimeSessionState
  queuedMessages: SDKUserMessageInput[]
  interrupted: boolean
  cancelled: boolean
  ownerPlanning?: boolean
  resolveQueuedMessage?: () => void
}

export class AISDKAgentAdapter implements AgentProviderAdapter {
  private readonly activeSessions = new Map<string, ActiveAISDKSession>()
  private readonly pendingStarts = new RuntimeStarts()
  private readonly runtimeCore = new AISDKRuntimeCore()

  constructor(private readonly mcpService: RuntimeMcpService = new ElectronRuntimeMcpService()) {}

  async *query(input: AISDKAgentQueryOptions): AsyncIterable<SDKMessage> {
    input = scopeWorkflowInput(input)
    const token = this.pendingStarts.begin(input.sessionId, input.abortSignal, false, 'AI SDK 会话已有活动运行')
    const signal = input.abortSignal ? AbortSignal.any([input.abortSignal, token.signal]) : token.signal
    try {
      signal.throwIfAborted()
      yield* this.querySession({ ...input, abortSignal: signal }, token)
    } finally {
      this.pendingStarts.release(input.sessionId, token)
    }
  }

  private async *querySession(input: AISDKAgentQueryOptions, token: AbortController): AsyncIterable<SDKMessage> {
    assertNoOwnerBusinessSession(input.sessionId)
    // 先按权威 execution 识别用途；不接受 query 参数授予 Owner 权限。
    const owner = resolveOwnerPlanningSession(input.sessionId)
    const {
      sessionId,
      prompt,
      model,
      provider,
      apiKey = '',
      baseUrl,
      cwd,
      abortSignal,
      attachments,
      mcpServers,
      workspaceSlug,
      onMcpAuthRequired,
      maxTurns = 25,
      extraTools,
      skillMentions,
      requestedOperation,
    } = input

    const local = !!provider && allowsKeylessChannel(provider, baseUrl ?? '')
    if (!provider || (!apiKey && !local) || !baseUrl || !cwd || !model) {
      throw new Error('AI SDK Runtime 需要 provider、apiKey、baseUrl、model、cwd')
    }

    if (!isAgentCompatibleProvider(provider, 'ai-sdk')) {
      throw new Error(`AI SDK Runtime 暂不支持 ${provider}`)
    }
    if (this.activeSessions.has(sessionId)) {
      throw new Error(owner ? 'Owner规划不允许并发或追加回合' : 'AI SDK 会话已有活动运行')
    }

    const capability = await resolveChannelContextWindow({ provider, modelId: model, channelId: input.channelId })
    abortSignal?.throwIfAborted()
    const protocol = getAgentProviderProtocol(provider, 'ai-sdk')
    // P01：策略 required 保证不满足时，在普通与Owner路径调用Provider前统一拒绝。
    assertRuntimePolicy('ai-sdk')

    // Pilot 受控执行：按会话反查命令归属；同一受控出口覆盖模型请求与压缩请求。
    if (owner) {
      if (requestedOperation) throw new Error('Owner规划不允许命令或压缩操作')
      const channel = getChannelById(owner.binding.channelId)
      const workspace = getAgentWorkspace(owner.binding.workspaceId)
      if (!channel || !workspace || owner.binding.runtime !== 'ai-sdk' || (input.agentRuntime && input.agentRuntime !== 'ai-sdk') || model !== owner.binding.modelId
        || apiKey !== decryptApiKey(owner.binding.channelId)
        || provider !== channel.provider
        || resolveAgentRuntimeBaseUrl(provider, 'ai-sdk', baseUrl) !== resolveAgentRuntimeBaseUrl(channel.provider, 'ai-sdk', channel.baseUrl)
        || resolve(cwd) !== resolve(getAgentWorkspaceCwd(workspace, sessionId))) {
        throw new Error('Owner规划实际模型、渠道或工作区与权威绑定不一致')
      }
    }
    const pilotBudget = owner ? undefined : resolvePilotBudgetForSession(sessionId)
    const pilotRuntime = pilotBudget ? buildPilotRequestRuntime(pilotBudget, traceModelFetch(sessionId, globalThis.fetch)) : undefined

    const controlled = isControlledProviderSession(sessionId)
    if (owner && !controlled) throw new Error('Owner规划缺少受控模型出口')
    const activeSession: ActiveAISDKSession = {
      state: {
        controller: new AbortController(),
        permissionMode: owner ? 'safe' : input.permissionMode ?? 'auto',
        planModeEntered: !owner && input.permissionMode === 'plan',
        worktreeScopedWrite: !owner && input.worktreeScopedWrite === true,
        ownerActionApproval: !owner && input.ownerActionApproval === true,
      },
      queuedMessages: [],
      interrupted: false,
      cancelled: false,
      ownerPlanning: Boolean(owner),
    }
    bindAISDKSessionIdentity(activeSession.state, sessionId, cwd)
    // 授权判定与工具执行包装都用它校验：调用方替换 sessionId / cwd 不能绕过 Owner 门禁。
    const boundToolSession = { sessionId, cwd, boundSession: activeSession.state, runtime: 'ai-sdk' as const }
    this.activeSessions.set(sessionId, activeSession)
    this.pendingStarts.release(sessionId, token)
    const cancel = (): void => {
      if (this.activeSessions.get(sessionId) === activeSession) this.abort(sessionId)
    }
    abortSignal?.addEventListener('abort', cancel, { once: true })
    let mcpRelease: (() => void) | undefined
    try {
      const baseFetch = traceModelFetch(sessionId, getFetchFn(local ? undefined : await getEffectiveProxyUrl(), { omitAuthorization: local && !apiKey }))
      const controlledFetch = createControlledProviderFetch(sessionId, () => ({ runtime: 'ai-sdk', cwd, modelId: model, permissionMode: activeSession.state.permissionMode }), pilotRuntime?.fetch ?? baseFetch)
      const requestFetch = controlledFetch ?? pilotRuntime?.fetch
      if (owner && !controlledFetch) throw new Error('Owner规划缺少受控模型出口')
      if (owner) {
        try {
        const messages = await this.runtimeCore.runAgentTurn({
          sessionId, prompt: owner.request.userPrompt, modelId: model, provider, protocol, apiKey, baseUrl, cwd,
          runtimeTools: [], activeSession: activeSession.state, maxTurns: 1, maxRetries: 0,
          ownerPlanningRequest: { systemPrompt: owner.request.systemPrompt, userPrompt: owner.request.userPrompt, maxOutputTokens: owner.link.maxOutputTokens, ...((['4', '5', '6'] as const).includes(owner.link.protocolVersion as '4' | '5' | '6') ? { jsonOutput: true as const } : {}), ...(owner.link.reasoningEffort ? { reasoningEffort: owner.link.reasoningEffort } : {}) },
          fetchFn: controlledFetch, onAgentEvent: input.onAgentEvent,
        })
        for (const message of messages) yield message
        } catch (cause) { if (!(cause instanceof OwnerPlanningRuntimeError)) throw cause; yield cause.runtimeResult as unknown as SDKMessage }
        return
      }
      if (requestedOperation === 'compact') {
        await compactSessionNow({
          sessionId,
          provider,
          apiKey,
          baseUrl,
          model,
          historyMessages: input.historyMessages ?? [],
          signal: activeSession.state.controller.signal,
          ...(requestFetch ? { fetchFn: requestFetch } : {}),
          audit: { sessionId, runtime: 'ai-sdk', trigger: 'manual' },
          onLifecycle: (event) => input.onAgentEvent?.({ type: 'compaction_status', ...event }),
        })
        return
      }

      const ownerToolNames = getOwnerExecutionToolNames(sessionId)
      let tools: import('../agent-runtime/types').RuntimeToolDefinition[] = input.disableTools ? [] : [
        ...createCoreTools({ workspaceSlug }).filter((tool) => tool.name !== GOAL_CHECKPOINT_TOOL_NAME || Boolean(input.onGoalCheckpoint)),
        ...(extraTools ?? []).map((tool) => ({
          name: tool.name,
          description: tool.description,
          parameters: { type: 'object' as const, properties: tool.parameters as Record<string, never>, required: [] },
          async execute(input: unknown): Promise<import('@gravitas/core').ToolResult> {
            const content = await tool.execute((input ?? {}) as Record<string, unknown>)
            return { toolCallId: '', content, isError: false }
          },
        })),
      ].filter(tool => ownerToolNames === null || ownerToolNames.has(tool.name))
      if (!input.disableTools && ownerToolNames?.has(ownerSnapshotTool.name)) tools.push(ownerSnapshotTool)
      let mcpManager: import('../agent-runtime/mcp-client').McpClientManager | undefined
      if (!input.disableTools && ownerToolNames === null && mcpServers && Object.keys(mcpServers).length > 0 && workspaceSlug) {
        try {
          activeSession.state.controller.signal.throwIfAborted()
          const acquired = await this.mcpService.acquireClientManager({
            workspaceSlug,
            mcpServers,
            cwd,
            onMcpAuthRequired,
          })
          mcpManager = acquired.manager
          mcpRelease = acquired.release
          activeSession.state.controller.signal.throwIfAborted()
          tools.push(...await mcpManager.listAllTools(activeSession.state.controller.signal))
          console.log(`[AI SDK Runtime] 已加载 ${tools.length} 个工具（含 MCP）`)
        } catch (err) {
          console.error('[AI SDK Runtime] 加载 MCP 工具失败，将继续使用核心工具:', err)
        }
      }

      // 包装器捕获会话身份，不得改写其他会话复用的工具定义。
      tools = workflowTools(tools, input.workflowCapabilityPolicy).map(tool => ({ ...tool }))
      for (const tool of tools) {
        const execute = tool.execute.bind(tool)
        tool.execute = async (...args) => {
          // 先校验运行时时绑定的会话身份，再做用途判定。
          assertBoundToolSession(boundToolSession)
          // purpose感知：无Owner证据=原行为；有证据时仅知识工具可经fence（休眠能力）。
          assertToolAllowedForSessionPurpose(sessionId, tool.name, args[0] as Record<string, unknown> | undefined)
          return execute(...args)
        }
      }
      assertNoOwnerBusinessSession(sessionId)
      let currentPrompt = input.disableTools ? prompt : buildAISDKSkillRequestedPrompt(prompt, skillMentions)
      if (ownerToolNames !== null) {
        const fileActionGuidance = ownerToolNames.has('Write') || ownerToolNames.has('Edit') ? '及逐次审批的Write/Edit' : ''
        currentPrompt = `当前Owner用途只提供知识读取${fileActionGuidance}；没有Shell、普通Read、Grep、Glob、MCP或子代理。缺少必要资料或验证能力时直接说明未验证项并停止，不尝试替代工具，不把未运行的检查写成通过。\n\n${currentPrompt}`
      }
      let currentAttachments = attachments
      let historyMessages = input.historyMessages ?? []

      // 自动上下文压缩：优先按同模型的已报告 token 与已确认窗口判断；缺少观测时兼容历史条数回退。
      // 压缩后以新历史继续本轮；boundary 摘要已持久化，后续 query 自然读到。
      if (historyMessages.length > 0) {
        const auto = await maybeAutoCompact({
          contextWindowOverride: capability.contextWindow,
          sessionId,
          provider,
          apiKey,
          baseUrl,
          model: model || '',
          historyMessages,
          observedUsage: getAgentSessionMeta(sessionId)?.lastContextUsage,
          currentPrompt,
          systemPrompt: input.systemPrompt,
          tools: tools.map(({ name, description, parameters }) => ({ name, description, parameters })),
          signal: activeSession.state.controller.signal,
          ...(requestFetch ? { fetchFn: requestFetch } : {}),
          onLifecycle: (event) => input.onAgentEvent?.({ type: 'compaction_status', ...event }),
          audit: { sessionId, runtime: 'ai-sdk', trigger: 'automatic' },
        })
        if (auto.history !== historyMessages) {
          historyMessages = auto.history
          console.log(`[AI SDK Runtime] 已治理上下文: sessionId=${sessionId}, 策略=${auto.compacted ? 'summary' : 'tool_result_pruning'}, 摘要 ${auto.summary?.length ?? 0} chars`)
        }
      }

      // AI SDK 的一次 streamText 调用不能像 Claude SDK 那样直接向活跃 stream 注入输入。
      // 因此把运行中的追加消息排成下一轮 Agent turn，并将刚完成的一轮纳入历史，
      // 保持用户在输出期间继续追问时的上下文连续性。
      let contextOverflowRecovered = false
      while (!activeSession.cancelled) {
        assertNoOwnerBusinessSession(sessionId)
        let messages: SDKMessage[]
        try {
          messages = await this.runtimeCore.runAgentTurn({
            sessionId,
            prompt: currentPrompt,
            modelId: model,
            contextWindow: capability.contextWindow,
            provider,
            protocol,
            apiKey,
            baseUrl,
            cwd,
            runtimeTools: tools,
            activeSession: activeSession.state,
            maxTurns,
            maxRetries: input.maxRetries ?? 2,
            ...(!input.workflowCapabilityPolicy && !input.disableTools && input.toolLoading ? { toolLoading: input.toolLoading } : {}),
            ...(pilotRuntime ? { pilotBudget } : {}),
            ...(controlledFetch ? { fetchFn: controlledFetch } : {}),
            historyMessages,
            attachments: currentAttachments,
            systemPrompt: input.systemPrompt,
            compaction: {
              provider,
              apiKey,
              baseUrl,
              model: model || '',
              ...(requestFetch ? { fetchFn: requestFetch } : {}),
              audit: { sessionId, runtime: 'ai-sdk', trigger: 'manual' },
            },
            onAgentEvent: input.onAgentEvent,
            canUseTool: input.canUseTool ? async (name, args, signal) => {
              // 授权判定同样要求绑定身份：AI SDK 的权限回调是工具执行前的最后一道决定。
              assertBoundToolSession(boundToolSession)
              const ownerApprovalCandidate = isOwnerWorkspaceFileActionCandidate(sessionId, name, args)
              if (!ownerApprovalCandidate) assertToolAllowedForSessionPurpose(sessionId, name, args)
              if (name === ownerSnapshotTool.name) return { allowed: true }
              const result = await input.canUseTool!(name, args, signal)
              if (result.allowed) {
                assertBoundToolSession(boundToolSession)
                assertToolAllowedForSessionPurpose(sessionId, name, args)
              }
              return result
            } : undefined,
            onPermissionModeChange: (mode) => assertControlledPermissionChange(sessionId, mode),
            onEnterPlanMode: input.onEnterPlanMode,
            onExitPlanMode: input.onExitPlanMode,
            onAskUser: input.onAskUser,
            // Pilot 受控执行禁用子代理委派：子代理新 sessionId 解析不到预算上下文，
            // 会绕过受控出口；未配置 runSubAgent 时 Agent 工具直接报错，零花费。
            runSubAgent: pilotRuntime || controlled || !input.runSubAgent ? undefined : async (args) => {
              assertNoOwnerBusinessSession(sessionId)
              if (isControlledProviderSession(sessionId) || resolvePilotBudgetForSession(sessionId)) {
                throw new Error('受控会话不允许委派子代理')
              }
              return input.runSubAgent!(args)
            },
            onGoalCheckpoint: input.onGoalCheckpoint,
            mcpManager,
            workspaceSlug: input.disableTools ? undefined : workspaceSlug,
          })
        } catch (error) {
          const errorMessage = error instanceof Error ? error.message : String(error)
          if (ownerToolNames === null && !activeSession.interrupted && !activeSession.cancelled && !contextOverflowRecovered && isContextOverflowError(errorMessage) && historyMessages.length > 0) {
            const recovered = await compactSessionNow({
              sessionId,
              provider,
              apiKey,
              baseUrl,
              model: model || "",
              historyMessages,
              signal: activeSession.state.controller.signal,
              ...(requestFetch ? { fetchFn: requestFetch } : {}),
              onLifecycle: (event) => input.onAgentEvent?.({ type: 'compaction_status', ...event }),
              audit: { sessionId, runtime: "ai-sdk", trigger: "overflow_recovery" },
            })
            if (recovered.compacted) {
              contextOverflowRecovered = true
              historyMessages = recovered.history
              console.warn("[AI SDK Runtime] 上下文超限，已压缩并重试一次: sessionId=" + sessionId)
              continue
            }
          }
          if (!activeSession.interrupted || activeSession.cancelled) throw error

          activeSession.interrupted = false
          await waitForQueuedMessage(activeSession)
          if (activeSession.cancelled) return

          const queuedMessage = activeSession.queuedMessages.shift()
          if (!queuedMessage) return
          historyMessages = [
            ...historyMessages,
            createQueuedHistoryMessage(currentPrompt, currentAttachments),
          ]
          currentPrompt = queuedMessage.message.content
          currentAttachments = undefined
          activeSession.state.controller = new AbortController()
          continue
        }
        for (const message of messages) {
          yield message
        }

        const queuedMessage = activeSession.queuedMessages.shift()
        if (!queuedMessage) break

        historyMessages = [
          ...historyMessages,
          createQueuedHistoryMessage(currentPrompt, currentAttachments),
          ...messages,
        ]
        currentPrompt = queuedMessage.message.content
        currentAttachments = undefined
      }
    } finally {
      abortSignal?.removeEventListener('abort', cancel)
      revokeAISDKSessionIdentity(activeSession.state)
      if (this.activeSessions.get(sessionId) === activeSession) this.activeSessions.delete(sessionId)
      mcpRelease?.()
    }
  }

  abort(sessionId: string): void {
    this.pendingStarts.cancel(sessionId)
    const active = this.activeSessions.get(sessionId)
    if (!active) return
    revokeAISDKSessionIdentity(active.state)
    active.cancelled = true
    active.state.controller.abort()
    active.resolveQueuedMessage?.()
    this.activeSessions.delete(sessionId)
  }

  async interruptQuery(sessionId: string): Promise<void> {
    assertNoOwnerBusinessSession(sessionId)
    if (this.activeSessions.get(sessionId)?.ownerPlanning || resolveOwnerPlanningSession(sessionId)) {
      throw new Error('Owner规划不允许权限变化、追加输入或中断续跑；请使用停止')
    }
    const active = this.activeSessions.get(sessionId)
    if (!active) return
    active.interrupted = true
    active.state.controller.abort()
  }

  async setPermissionMode(sessionId: string, mode: string): Promise<void> {
    assertNoOwnerBusinessSession(sessionId)
    if (this.activeSessions.get(sessionId)?.ownerPlanning || resolveOwnerPlanningSession(sessionId)) {
      throw new Error('Owner规划不允许权限变化、追加输入或中断续跑；请使用停止')
    }
    const active = this.activeSessions.get(sessionId)
    if (!active) return
    if (mode === 'safe' || mode === 'auto' || mode === 'plan' || mode === 'bypassPermissions') {
      assertControlledPermissionChange(sessionId, mode)
      active.state.permissionMode = mode
      active.state.planModeEntered = mode === 'plan'
    }
  }

  async sendQueuedMessage(sessionId: string, message: SDKUserMessageInput): Promise<void> {
    assertNoOwnerBusinessSession(sessionId)
    if (this.activeSessions.get(sessionId)?.ownerPlanning || resolveOwnerPlanningSession(sessionId)) {
      throw new Error('Owner规划不允许权限变化、追加输入或中断续跑；请使用停止')
    }
    const active = this.activeSessions.get(sessionId)
    if (!active) {
      throw new Error(`[AI SDK Runtime] 无活跃会话可追加消息: ${sessionId}`)
    }
    active.queuedMessages.push(message)
    active.resolveQueuedMessage?.()
    active.resolveQueuedMessage = undefined
  }

  async cancelQueuedMessage(sessionId: string, messageUuid: string): Promise<void> {
    if (this.activeSessions.get(sessionId)?.ownerPlanning || resolveOwnerPlanningSession(sessionId)) {
      throw new Error('Owner规划不允许权限变化、追加输入或中断续跑；请使用停止')
    }
    const active = this.activeSessions.get(sessionId)
    if (!active) return
    active.queuedMessages = active.queuedMessages.filter((message) => message.uuid !== messageUuid)
    active.resolveQueuedMessage?.()
    active.resolveQueuedMessage = undefined
  }

  dispose(): void {
    this.pendingStarts.dispose()
    for (const [sessionId, active] of this.activeSessions) {
      revokeAISDKSessionIdentity(active.state)
      active.state.controller.abort()
      active.cancelled = true
      active.resolveQueuedMessage?.()
      this.activeSessions.delete(sessionId)
    }
  }
}

function waitForQueuedMessage(active: ActiveAISDKSession): Promise<void> {
  if (active.queuedMessages.length > 0) return Promise.resolve()
  return new Promise((resolve) => {
    active.resolveQueuedMessage = resolve
  })
}

function createQueuedHistoryMessage(
  prompt: string,
  attachments: AISDKAgentQueryOptions['attachments'],
): SDKMessage {
  return {
    type: 'user',
    message: { content: [{ type: 'text', text: prompt }] },
    parent_tool_use_id: null,
    ...(attachments ? { _attachments: attachments } : {}),
  } as SDKMessage
}

// ===== Skill 支持（AI SDK runtime：/skill:xxx + skillMentions 引导） =====

/** 用户在 prompt 中显式请求 Skill 的命令模式：/skill:xxx */
const AI_SDK_SKILL_COMMAND_PATTERN = /\/skill:([A-Za-z0-9][A-Za-z0-9._-]*)/g

/**
 * 用户在消息中显式要求 Skill 时，在 prompt 头部注入指令块引导先 ReadSkill。
 * 无请求时原样返回 prompt。
 */
function buildAISDKSkillRequestedPrompt(prompt: string, skillMentions: string[] | undefined): string {
  const requested = new Set<string>()

  for (const slug of skillMentions ?? []) {
    if (slug) requested.add(slug)
  }
  for (const match of prompt.matchAll(AI_SDK_SKILL_COMMAND_PATTERN)) {
    const name = match[1]?.trim()
    if (name) requested.add(name)
  }

  if (requested.size === 0) return prompt

  const lines = [...requested].map((slug) => `- ${slug}`).join('\n')
  const block = [
    '<skill_requested>',
    '用户在本次消息中明确要求使用以下 Skill。请先调用 ReadSkill 读取对应 SKILL.md 全文，再严格按其说明完成任务。',
    lines,
    '</skill_requested>',
  ].join('\n')
  return `${block}\n\n${prompt}`
}
