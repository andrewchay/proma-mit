/**
 * AI 聊天流式服务（Electron 编排层）
 *
 * 负责 Electron 特定的操作：
 * - 查找渠道、解密 API Key
 * - 管理 AbortController
 * - 调用 @gravitas/core 的 Provider 适配器系统
 * - 桥接 StreamEvent → webContents.send()
 * - 持久化消息到 JSONL + 更新索引
 * - 模块化工具的 function calling 循环（通过 ChatToolRegistry + ChatToolExecutor）
 *
 * 纯逻辑（消息转换、SSE 解析、请求构建）已抽象到 @gravitas/core/providers。
 */

import { randomUUID } from 'node:crypto'
import type { WebContents } from 'electron'
import { allowsKeylessChannel, CHAT_IPC_CHANNELS } from '@gravitas/shared'
import type { ChatSendInput, ChatMessage, GenerateTitleInput, FileAttachment, ChatToolActivity, ProviderType } from '@gravitas/shared'
import {
  getAdapter,
  streamSSE,
  fetchTitle,
} from '@gravitas/core'
import type { ImageAttachmentData, ContinuationMessage } from '@gravitas/core'
import { formatThinkingRequiredError } from '@gravitas/shared/utils'
import { withRetry } from './agent-runtime/retry'
import { isTransientNetworkError } from './error-patterns'
import { listChannels, decryptApiKey } from './channel-manager'
import { appendMessage, updateConversationMeta, getConversationMessages } from './conversation-manager'
import { readAttachmentAsBase64, isImageAttachment } from './attachment-service'
import { extractTextFromAttachment, isDocumentAttachment } from './document-parser'
import { getFetchFn } from './proxy-fetch'
import { getEffectiveProxyUrl } from './proxy-settings-service'
import { getEnabledTools } from './chat-tool-registry'
import { executeToolCalls } from './chat-tool-executor'
import { streamCodexChat, codexToolResults } from './adapters/codex-chat'
import type { Message as PiMessage } from '@earendil-works/pi-ai'
import {
  isTypeSafeChatRecommendationAvailable,
  judgeChatAgentRoute,
} from './typesafe-judgment-service'

/** 活跃的 AbortController 映射（conversationId → controller，仅当前串行执行项） */
const activeControllers = new Map<string, AbortController>()

/** 会话级发送队列条目 */
interface QueuedChatSend {
  queueId: string
  input: ChatSendInput
  webContents: WebContents
}

/** 会话级待发送队列（conversationId → FIFO 排队条目） */
const sessionQueue = new Map<string, QueuedChatSend[]>()

/** 正在通过 pump 串行执行的会话（避免重复启动 pump） */
const executingConversations = new Set<string>()

/** 广播会话队列变化（前端用于展示排队状态） */
function broadcastQueueState(conversationId: string): void {
  const queue = sessionQueue.get(conversationId) ?? []
  const executing = executingConversations.has(conversationId)
  // 发送给该会话窗口（取任一排队条目的 webContents；无则跳过）
  const first = queue[0]
  const wc = first ? first.webContents : undefined
  if (wc && !wc.isDestroyed()) {
    // 已排队的条目（不含当前执行中的那一条，因 shift 后已出队）
    wc.send(CHAT_IPC_CHANNELS.STREAM_QUEUE_STATE, {
      conversationId,
      executing,
      queuedCount: queue.length,
    })
  }
}

/** 最大工具续接轮数（安全上限，防止极端情况下的无限循环） */
const MAX_TOOL_ROUNDS = 999

/** 聊天模式 streamSSE 瞬时断流最大重试次数（不含首次尝试） */
const CHAT_STREAM_MAX_RETRIES = 3

// ===== 平台相关：图片附件读取器 =====

/**
 * 读取图片附件的 base64 数据
 *
 * 此函数作为 ImageAttachmentReader 注入给 core 层，
 * 因为文件系统读取属于 Electron 平台操作。
 */
function getImageAttachmentData(attachments?: FileAttachment[]): ImageAttachmentData[] {
  if (!attachments || attachments.length === 0) return []

  return attachments
    .filter((att) => isImageAttachment(att.mediaType))
    .map((att) => ({
      mediaType: att.mediaType,
      data: readAttachmentAsBase64(att.localPath),
    }))
}

// ===== 文档附件文本提取 =====

/**
 * 为单条消息提取文档附件的文本内容
 *
 * 将非图片附件的文本内容提取后，以结构化格式追加到消息文本后面。
 * 图片附件由适配器层单独处理，这里只处理文档类附件。
 *
 * @param messageText 原始消息文本
 * @param attachments 消息的附件列表
 * @returns 包含文档文本的增强消息
 */
async function enrichMessageWithDocuments(
  messageText: string,
  attachments?: FileAttachment[],
): Promise<string> {
  if (!attachments || attachments.length === 0) return messageText

  // 筛选出文档类附件（非图片）
  const docAttachments = attachments.filter((att) => isDocumentAttachment(att.mediaType))
  if (docAttachments.length === 0) return messageText

  const parts: string[] = [messageText]

  for (const att of docAttachments) {
    try {
      const text = await extractTextFromAttachment(att.localPath)
      if (text.trim()) {
        parts.push(`\n<file name="${att.filename}">\n${text}\n</file>`)
      } else {
        parts.push(`\n<file name="${att.filename}">\n[文件内容为空]\n</file>`)
      }
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : '未知错误'
      console.warn(`[聊天服务] 文档提取失败: ${att.filename}`, error)
      parts.push(`\n<file name="${att.filename}">\n[文件内容提取失败: ${errorMsg}]\n</file>`)
    }
  }

  return parts.join('')
}

/**
 * 为历史消息列表注入文档附件文本
 *
 * 遍历历史消息，对包含文档附件的用户消息进行文本增强。
 * 返回新的消息数组（不修改原始消息）。
 */
async function enrichHistoryWithDocuments(
  history: ChatMessage[],
): Promise<ChatMessage[]> {
  const enriched: ChatMessage[] = []

  for (const msg of history) {
    // 只对包含附件的用户消息进行文档提取
    if (msg.role === 'user' && msg.attachments && msg.attachments.length > 0) {
      const hasDocuments = msg.attachments.some((att) => isDocumentAttachment(att.mediaType))
      if (hasDocuments) {
        const enrichedContent = await enrichMessageWithDocuments(msg.content, msg.attachments)
        enriched.push({ ...msg, content: enrichedContent })
        continue
      }
    }
    enriched.push(msg)
  }

  return enriched
}

// ===== 上下文过滤 =====

/**
 * 根据分隔线和上下文长度裁剪历史消息
 *
 * 三层过滤：
 * 1. 分隔线过滤：仅保留最后一个分隔线之后的消息
 * 2. 轮数裁剪：按轮数（user+assistant = 1 轮）限制历史
 * 3. contextLength === 'infinite' 或 undefined 时保留全部
 */
function filterHistory(
  messageHistory: ChatMessage[],
  contextDividers?: string[],
  contextLength?: number | 'infinite',
): ChatMessage[] {
  // 过滤掉空内容的助手消息，避免发送无效消息给 API
  let filtered = messageHistory.filter(
    (msg) => !(msg.role === 'assistant' && !msg.content.trim()),
  )

  // 分隔线过滤：仅保留最后一个分隔线之后的消息
  if (contextDividers && contextDividers.length > 0) {
    const lastDividerId = contextDividers[contextDividers.length - 1]
    const dividerIndex = filtered.findIndex((msg) => msg.id === lastDividerId)
    if (dividerIndex >= 0) {
      filtered = filtered.slice(dividerIndex + 1)
    }
  }

  // 上下文长度过滤：按轮数裁剪
  if (typeof contextLength === 'number' && contextLength >= 0) {
    if (contextLength === 0) {
      return []
    }
    // 从后往前，收集 N 轮对话
    const collected: ChatMessage[] = []
    let roundCount = 0
    for (let i = filtered.length - 1; i >= 0; i--) {
      const msg = filtered[i] as ChatMessage
      collected.unshift(msg)
      // 每遇到一条 user 消息算一轮结束
      if (msg.role === 'user') {
        roundCount++
        if (roundCount >= contextLength) break
      }
    }
    return collected
  }

  // contextLength === 'infinite' 或 undefined 时保留全部
  return filtered
}

// ===== 核心流式函数 =====

/**
 * 发送消息并流式返回 AI 响应
 *
 * 通过 ChatToolRegistry 获取启用的工具定义，
 * 通过 ChatToolExecutor 统一执行工具调用。
 *
 * @param input 发送参数
 * @param webContents 渲染进程的 webContents 实例（用于推送事件）
 */
export async function sendMessage(
  input: ChatSendInput,
  webContents: WebContents,
  opts?: { skipQueueCheck?: boolean },
): Promise<void> {
  const {
    conversationId, userMessage, channelId,
    modelId, systemMessage, contextLength, contextDividers, attachments,
    thinkingEnabled, enabledToolIds,
  } = input

  // 会话级串行化：同一会话只能有一个正在执行的流
  //  - 首个（执行者）：标记 executingConversations，直接走下执行体
  //  - 后续（排队者）：入队并立即返回，等 pumpNext 依次执行
  //  - pumpNext 驱动的执行（skipQueueCheck=true）跳过入队判断
  if (!opts?.skipQueueCheck) {
    if (!executingConversations.has(conversationId)) {
      executingConversations.add(conversationId)
    } else {
      const queue = sessionQueue.get(conversationId) ?? []
      queue.push({ queueId: input.clientQueueId ?? randomUUID(), input, webContents })
      sessionQueue.set(conversationId, queue)
      broadcastQueueState(conversationId)
      return
    }
  }

  // 1. 查找渠道
  const channels = listChannels()
  const channel = channels.find((c) => c.id === channelId)
  if (!channel) {
    webContents.send(CHAT_IPC_CHANNELS.STREAM_ERROR, {
      conversationId,
      error: '渠道不存在',
    })
    return
  }

  // 2. 解密 API Key
  let apiKey: string
  try {
    apiKey = decryptApiKey(channelId)
  } catch {
    webContents.send(CHAT_IPC_CHANNELS.STREAM_ERROR, {
      conversationId,
      error: '解密 API Key 失败',
    })
    return
  }

  // 3. 先读取历史消息（在追加用户消息之前，避免 adapter 重复发送当前消息）
  const fullHistory = getConversationMessages(conversationId)

  // 4. 追加用户消息到 JSONL
  const userMsg: ChatMessage = {
    id: randomUUID(),
    role: 'user',
    content: userMessage,
    createdAt: Date.now(),
    attachments: attachments && attachments.length > 0 ? attachments : undefined,
  }
  appendMessage(conversationId, userMsg)

  // 5. 过滤历史并提取文档附件文本
  const filteredHistory = filterHistory(fullHistory, contextDividers, contextLength)
  const enrichedHistory = await enrichHistoryWithDocuments(filteredHistory)
  const enrichedUserMessage = await enrichMessageWithDocuments(userMessage, attachments)

  // 6. 创建 AbortController
  const controller = new AbortController()
  activeControllers.set(conversationId, controller)

  // 在 try 外累积流式内容，abort 时 catch 块仍可访问
  let accumulatedContent = ''
  let accumulatedReasoning = ''
  const accumulatedToolActivities: ChatToolActivity[] = []
  const accumulatedGeneratedAttachments: FileAttachment[] = []

  try {
    // 7. 获取适配器
    const adapter = channel.provider === 'openai-codex' ? null : getAdapter(channel.provider)

    // 8. 从工具注册表获取启用的工具。TypeSafe 成功判断后，本回合排除 legacy 推荐工具；
    // TypeSafe 不可用时保留原工具，确保现有行为完整回退。
    let { tools, systemPromptAppend } = getEnabledTools(enabledToolIds)
    const legacyAgentRecommendationEnabled = tools?.some((tool) => tool.name === 'suggest_agent_mode') ?? false
    if (legacyAgentRecommendationEnabled && isTypeSafeChatRecommendationAvailable()) {
      const routeResult = await judgeChatAgentRoute({
        conversationId,
        message: userMessage,
        attachments,
        signal: controller.signal,
      })
      if (routeResult.status === 'success') {
        ;({ tools, systemPromptAppend } = getEnabledTools(
          enabledToolIds,
          new Set(['agent-mode-recommend']),
        ))
        if (routeResult.recommendation && !webContents.isDestroyed()) {
          webContents.send(
            CHAT_IPC_CHANNELS.STREAM_AGENT_RECOMMENDATION,
            routeResult.recommendation,
          )
        }
      }
    }

    // 注入工具系统提示词
    const effectiveSystemMessage = systemPromptAppend && systemMessage
      ? systemMessage + systemPromptAppend
      : systemPromptAppend
        ? systemPromptAppend
        : systemMessage

    const proxyUrl = allowsKeylessChannel(channel.provider, channel.baseUrl) ? undefined : await getEffectiveProxyUrl()
    const fetchFn = getFetchFn(proxyUrl)

    // 9. 工具续接循环
    let continuationMessages: ContinuationMessage[] = []
    const codexContinuation: PiMessage[] = []
    let round = 0
    /** 标记最近一轮是否执行了工具（用于判断是否需要最终响应轮） */
    let pendingToolResults = false

    /** 流式事件处理器（工具轮和最终响应轮复用） */
    const handleStreamEvent = (event: { type: string; delta?: string; toolCallId?: string; toolName?: string }): void => {
      switch (event.type) {
        case 'chunk':
          accumulatedContent += event.delta ?? ''
          webContents.send(CHAT_IPC_CHANNELS.STREAM_CHUNK, {
            conversationId,
            delta: event.delta,
          })
          break
        case 'reasoning':
          accumulatedReasoning += event.delta ?? ''
          webContents.send(CHAT_IPC_CHANNELS.STREAM_REASONING, {
            conversationId,
            delta: event.delta,
          })
          break
        case 'tool_call_start':
          accumulatedToolActivities.push({
            toolCallId: event.toolCallId!,
            toolName: event.toolName!,
            type: 'start',
          })
          webContents.send(CHAT_IPC_CHANNELS.STREAM_TOOL_ACTIVITY, {
            conversationId,
            activity: { type: 'start', toolName: event.toolName!, toolCallId: event.toolCallId! },
          })
          break
        // done 事件在外部处理
      }
    }

    while (round < MAX_TOOL_ROUNDS) {
      round++
      pendingToolResults = false

      if (channel.provider === 'openai-codex') {
        const reply = await streamCodexChat({
          channelId, modelId, history: enrichedHistory, userMessage: enrichedUserMessage,
          attachments, systemPrompt: effectiveSystemMessage, tools,
          thinkingLevel: input.thinkingLevel ?? (thinkingEnabled ? 'medium' : 'off'),
          continuation: codexContinuation, signal: controller.signal,
          onDelta: (type, delta) => handleStreamEvent({ type, delta }),
        })
        if (reply.toolCalls.length === 0) break
        if (reply.stopReason !== 'toolUse') throw new Error(`ChatGPT 工具调用未正常完成: ${reply.stopReason}`)
        const lastUserMsg = fullHistory.filter((m) => m.role === 'user').at(-1)
        const lastAssistantMsg = fullHistory.filter((m) => m.role === 'assistant').at(-1)
        const results = await executeToolCalls(reply.toolCalls, {
          webContents, conversationId, currentAttachments: attachments,
          previousUserAttachments: lastUserMsg?.attachments,
          previousAssistantAttachments: lastAssistantMsg?.attachments,
        })
        codexContinuation.push(reply.message, ...codexToolResults(results.map((result) => ({
          ...result, toolName: reply.toolCalls.find((call) => call.id === result.toolCallId)?.name ?? '',
        }))))
        for (const call of reply.toolCalls) {
          const result = results.find((item) => item.toolCallId === call.id)
          if (result) {
            accumulatedToolActivities.push({ toolCallId: call.id, toolName: call.name, type: 'result', result: result.content, isError: result.isError, input: call.arguments })
            if (result.generatedAttachments) accumulatedGeneratedAttachments.push(...result.generatedAttachments)
          }
        }
        pendingToolResults = true
        continue
      }
      if (!adapter) throw new Error('聊天适配器未初始化')
      const request = adapter.buildStreamRequest({
        providerType: channel.provider as ProviderType,
        baseUrl: channel.baseUrl,
        apiKey,
        modelId,
        history: enrichedHistory,
        userMessage: enrichedUserMessage,
        systemMessage: effectiveSystemMessage,
        attachments,
        readImageAttachments: getImageAttachmentData,
        thinkingEnabled,
        thinkingLevel: input.thinkingLevel,
        tools,
        continuationMessages: continuationMessages.length > 0 ? continuationMessages : undefined,
      })

      const { content, reasoning, thinkingBlocks, toolCalls, stopReason } = await withRetry(
        () =>
          streamSSE({
            request,
            adapter,
            signal: controller.signal,
            fetchFn,
            onEvent: handleStreamEvent,
          }),
        {
          maxRetries: CHAT_STREAM_MAX_RETRIES,
          baseDelayMs: 1000,
          shouldRetry: (error) => isTransientNetworkError(getErrorMessage(error)),
          onRetry: (attempt, error, delayMs) => {
            console.warn(`[聊天服务] 第 ${attempt} 次重试 streamSSE（${delayMs}ms）: ${getErrorMessage(error)}`)
          },
          signal: controller.signal,
        },
      )

      // 如果没有工具调用或不是 tool_use 停止，退出循环
      if (!toolCalls || toolCalls.length === 0 || stopReason !== 'tool_use') {
        break
      }

      // 执行工具调用（通过统一执行器）
      // 提取前一轮对话的附件（用于参考图支持）
      const lastUserMsg = fullHistory.filter((m) => m.role === 'user').at(-1)
      const lastAssistantMsg = fullHistory.filter((m) => m.role === 'assistant').at(-1)
      const toolResults = await executeToolCalls(toolCalls, {
        webContents,
        conversationId,
        currentAttachments: attachments,
        previousUserAttachments: lastUserMsg?.attachments,
        previousAssistantAttachments: lastAssistantMsg?.attachments,
      })

      // 累积工具结果到持久化数据
      for (const tc of toolCalls) {
        const tr = toolResults.find((r) => r.toolCallId === tc.id)
        if (tr) {
          accumulatedToolActivities.push({
            toolCallId: tc.id,
            toolName: tc.name,
            type: 'result',
            result: tr.content,
            isError: tr.isError,
            input: tc.arguments,
          })
          // 收集工具生成的附件（如生图工具的图片）
          if (tr.generatedAttachments) {
            accumulatedGeneratedAttachments.push(...tr.generatedAttachments)
          }
        }
      }

      // 构建续接消息
      // thinkingBlocks 保留服务端原始的 thinking 块结构（含签名），
      // 在思考+工具模式下必须原样回传给 Anthropic 协议家族（Anthropic/DeepSeek/Kimi）
      continuationMessages = [
        ...continuationMessages,
        { role: 'assistant' as const, content, reasoning, thinkingBlocks, toolCalls },
        { role: 'tool' as const, results: toolResults },
      ]
      pendingToolResults = true

      // 注意：不重置 accumulatedContent/accumulatedReasoning，跨轮次持续累积
    }

    // 10. 最终响应轮：如果因达到 MAX_TOOL_ROUNDS 退出但仍有待处理的工具结果，
    // 再发起一次 API 调用（不传 tools）让模型基于工具结果生成最终文本回复
    if (pendingToolResults && channel.provider === 'openai-codex') {
      await streamCodexChat({
        channelId, modelId, history: enrichedHistory, userMessage: enrichedUserMessage,
        attachments, systemPrompt: effectiveSystemMessage, tools, continuation: codexContinuation, removeTools: true,
        signal: controller.signal, onDelta: (type, delta) => handleStreamEvent({ type, delta }),
      })
    }
    if (pendingToolResults && continuationMessages.length > 0 && adapter) {
      console.log(`[聊天服务] 工具轮次已达上限 (${MAX_TOOL_ROUNDS})，发起最终响应轮`)

      const finalRequest = adapter.buildStreamRequest({
        providerType: channel.provider as ProviderType,
        baseUrl: channel.baseUrl,
        apiKey,
        modelId,
        history: enrichedHistory,
        userMessage: enrichedUserMessage,
        systemMessage: effectiveSystemMessage,
        attachments,
        readImageAttachments: getImageAttachmentData,
        thinkingEnabled,
        thinkingLevel: input.thinkingLevel,
        // 不传 tools，强制模型生成文本回复而非继续调用工具
        continuationMessages,
      })

      await withRetry(
        () =>
          streamSSE({
            request: finalRequest,
            adapter,
            signal: controller.signal,
            fetchFn,
            onEvent: handleStreamEvent,
          }),
        {
          maxRetries: CHAT_STREAM_MAX_RETRIES,
          baseDelayMs: 1000,
          shouldRetry: (error) => isTransientNetworkError(getErrorMessage(error)),
          onRetry: (attempt, error, delayMs) => {
            console.warn(`[聊天服务] 最终响应轮第 ${attempt} 次重试 streamSSE（${delayMs}ms）: ${getErrorMessage(error)}`)
          },
          signal: controller.signal,
        },
      )
    }

    // 10. 保存 assistant 消息（空内容不保存，除非有生成的附件）
    const assistantMsgId = randomUUID()
    if (accumulatedContent.trim() || accumulatedGeneratedAttachments.length > 0) {
      const assistantMsg: ChatMessage = {
        id: assistantMsgId,
        role: 'assistant',
        content: accumulatedContent,
        createdAt: Date.now(),
        model: modelId,
        reasoning: accumulatedReasoning || undefined,
        toolActivities: accumulatedToolActivities.length > 0 ? accumulatedToolActivities : undefined,
        attachments: accumulatedGeneratedAttachments.length > 0 ? accumulatedGeneratedAttachments : undefined,
      }
      appendMessage(conversationId, assistantMsg)

      // 更新对话索引的 updatedAt
      try {
        updateConversationMeta(conversationId, {})
      } catch {
        // 索引更新失败不影响主流程
      }
    } else {
      console.warn(`[聊天服务] 模型返回空内容且无生成附件，跳过保存 (对话 ${conversationId})`)
    }

    webContents.send(CHAT_IPC_CHANNELS.STREAM_COMPLETE, {
      conversationId,
      model: modelId,
      messageId: (accumulatedContent.trim() || accumulatedGeneratedAttachments.length > 0) ? assistantMsgId : undefined,
    })
  } catch (error) {
    // 被中止的请求：保存已输出的部分内容，通知前端停止
    if (controller.signal.aborted) {
      console.log(`[聊天服务] 对话 ${conversationId} 已被用户中止`)

      // 保存已累积的部分助手消息
      if (accumulatedContent) {
        const assistantMsgId = randomUUID()
        const partialMsg: ChatMessage = {
          id: assistantMsgId,
          role: 'assistant',
          content: accumulatedContent,
          createdAt: Date.now(),
          model: modelId,
          reasoning: accumulatedReasoning || undefined,
          stopped: true,
          toolActivities: accumulatedToolActivities.length > 0 ? accumulatedToolActivities : undefined,
        }
        appendMessage(conversationId, partialMsg)

        try {
          updateConversationMeta(conversationId, {})
        } catch {
          // 索引更新失败不影响主流程
        }

        webContents.send(CHAT_IPC_CHANNELS.STREAM_COMPLETE, {
          conversationId,
          model: modelId,
          messageId: assistantMsgId,
        })
      } else {
        webContents.send(CHAT_IPC_CHANNELS.STREAM_COMPLETE, {
          conversationId,
          model: modelId,
        })
      }
      return
    }

    const originalError = getErrorMessage(error)
    const errorMessage = formatThinkingRequiredError(modelId, originalError) ?? originalError
    console.error(`[聊天服务] 流式请求失败:`, error)

    // 保存已累积的部分助手消息（与 abort 逻辑一致，防止内容丢失）
    if (accumulatedContent) {
      const assistantMsgId = randomUUID()
      const partialMsg: ChatMessage = {
        id: assistantMsgId,
        role: 'assistant',
        content: accumulatedContent,
        createdAt: Date.now(),
        model: modelId,
        reasoning: accumulatedReasoning || undefined,
        stopped: true,
        error: errorMessage,
        toolActivities: accumulatedToolActivities.length > 0 ? accumulatedToolActivities : undefined,
      }
      appendMessage(conversationId, partialMsg)

      try {
        updateConversationMeta(conversationId, {})
      } catch {
        // 索引更新失败不影响主流程
      }
    }

    webContents.send(CHAT_IPC_CHANNELS.STREAM_ERROR, {
      conversationId,
      error: errorMessage,
    })
  } finally {
    activeControllers.delete(conversationId)
    // 当前执行结束：驱动队列中的下一条（若存在则继续，否则结束执行者状态）
    pumpNext(conversationId)
  }
}

/**
 * 取队列下一条并执行（会话级 FIFO）。
 * - 队列有下一条 → 立即执行
 * - 队列空 → 移除执行者标记并广播
 */
async function pumpNext(conversationId: string): Promise<void> {
  const queue = sessionQueue.get(conversationId) ?? []
  if (queue.length > 0) {
    const item = queue.shift()!
    if (sessionQueue.get(conversationId)?.length === 0) {
      sessionQueue.delete(conversationId)
    }
    broadcastQueueState(conversationId)
    try {
      await sendMessage(item.input, item.webContents, { skipQueueCheck: true })
    } catch (err) {
      console.error(`[聊天服务] 执行排队消息失败 (${conversationId}):`, err)
      if (item.webContents && !item.webContents.isDestroyed()) {
        item.webContents.send(CHAT_IPC_CHANNELS.STREAM_ERROR, {
          conversationId,
          error: err instanceof Error ? err.message : String(err),
        })
      }
    }
  } else {
    sessionQueue.delete(conversationId)
    executingConversations.delete(conversationId)
    const first = activeControllers.get(conversationId)
    // 广播结束状态（仅当一个都没有排出时才需要）
    if (!first || first.signal.aborted) {
      broadcastQueueState(conversationId)
    }
  }
}

/** 中止指定对话的生成（中止当前流 + 清空该会话待发送队列） */
export function stopGeneration(conversationId: string): void {
  const controller = activeControllers.get(conversationId)
  if (controller) {
    controller.abort()
    activeControllers.delete(conversationId)
    console.log(`[聊天服务] 已中止对话: ${conversationId}`)
  }
  // 清空该会话的待发送队列（停止所有排队）
  if (sessionQueue.delete(conversationId)) {
    console.log(`[聊天服务] 已清空对话 ${conversationId} 的待发送队列`)
  }
  broadcastQueueState(conversationId)
}

/**
 * 立即执行排队的某条消息：把目标提到队首并打断当前生成。
 * 打断后，当前 sendMessage 的 finally 会调 pumpNext，执行的正是队首这条。
 * @returns true 表示已找到并处理；false 表示该 queueId 不在队列中
 */
export function executeQueuedMessage(conversationId: string, queueId: string): boolean {
  const queue = sessionQueue.get(conversationId)
  if (!queue) return false
  const idx = queue.findIndex((q) => q.queueId === queueId)
  if (idx === -1) return false
  const [item] = queue.splice(idx, 1)
  if (!item) return false
  queue.unshift(item) // 提到队首
  broadcastQueueState(conversationId)
  // 打断当前正在生成的；pumpNext 会从队首取出这条执行
  activeControllers.get(conversationId)?.abort()
  return true
}

/**
 * 撤回排队中的某条消息（未开始执行前移除）。
 * @returns true 表示已移除；false 表示不在队列中
 */
export function withdrawQueuedMessage(conversationId: string, queueId: string): boolean {
  const queue = sessionQueue.get(conversationId)
  if (!queue) return false
  const before = queue.length
  sessionQueue.set(conversationId, queue.filter((q) => q.queueId !== queueId))
  const removed = queue.length !== before
  if (removed && (sessionQueue.get(conversationId)?.length ?? 0) === 0) {
    sessionQueue.delete(conversationId)
  }
  broadcastQueueState(conversationId)
  return removed
}

/** 中止所有活跃的聊天流（应用退出时调用） */
export function stopAllGenerations(): void {
  if (activeControllers.size === 0) return
  console.log(`[聊天服务] 正在中止所有活跃对话 (${activeControllers.size} 个)...`)
  for (const [conversationId, controller] of activeControllers) {
    controller.abort()
    console.log(`[聊天服务] 已中止对话: ${conversationId}`)
  }
  activeControllers.clear()
}

// ===== 标题生成 =====

/** 标题生成 Prompt */
const TITLE_PROMPT = '根据用户的第一条消息，生成一个简短的对话标题（10字以内）。只输出标题，不要有任何其他内容、标点符号或引号。如果消息内容过短或无明确主题，直接使用原始消息作为标题。\n\n用户消息：'

/** 短消息阈值：低于此长度直接使用原文作为标题 */
const SHORT_MESSAGE_THRESHOLD = 4

/** 最大标题长度 */
const MAX_TITLE_LENGTH = 20

/**
 * 调用 AI 生成对话标题
 *
 * 使用与聊天相同的渠道和模型，发送非流式请求，
 * 让模型根据用户第一条消息生成简短标题。
 *
 * @param input 生成标题参数
 * @returns 生成的标题，失败时返回 null
 */
export async function generateTitle(input: GenerateTitleInput): Promise<string | null> {
  const { userMessage, channelId, modelId } = input
  console.log('[标题生成] 开始生成标题:', { channelId, modelId, userMessage: userMessage.slice(0, 50) })

  // 短消息直接使用原文作为标题，避免 AI 幻觉
  const trimmedMessage = userMessage.trim()
  if (trimmedMessage.length <= SHORT_MESSAGE_THRESHOLD) {
    const shortTitle = trimmedMessage.slice(0, MAX_TITLE_LENGTH)
    console.log('[标题生成] 消息过短，直接使用原文作为标题:', shortTitle)
    return shortTitle
  }

  // 查找渠道
  const channels = listChannels()
  const channel = channels.find((c) => c.id === channelId)
  if (!channel) {
    console.warn('[标题生成] 渠道不存在:', channelId)
    return null
  }

  // 解密 API Key
  let apiKey: string
  try {
    apiKey = decryptApiKey(channelId)
  } catch {
    console.warn('[标题生成] 解密 API Key 失败')
    return null
  }

  try {
    if (channel.provider === 'openai-codex') {
      const { content } = await streamCodexChat({
        channelId, modelId, history: [], userMessage: TITLE_PROMPT + userMessage,
        signal: new AbortController().signal, onDelta: () => {},
      })
      return content.trim().replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').trim().slice(0, MAX_TITLE_LENGTH) || null
    }
    const adapter = getAdapter(channel.provider)
    const request = adapter.buildTitleRequest({
      baseUrl: channel.baseUrl,
      apiKey,
      modelId,
      prompt: TITLE_PROMPT + userMessage,
    })

    const proxyUrl = allowsKeylessChannel(channel.provider, channel.baseUrl) ? undefined : await getEffectiveProxyUrl()
    const fetchFn = getFetchFn(proxyUrl)
    const title = await fetchTitle(request, adapter, fetchFn)
    if (!title) {
      console.warn('[标题生成] API 返回空标题')
      return null
    }

    // 截断到最大长度并清理引号
    const cleaned = title.trim().replace(/^["'""'']+|["'""'']+$/g, '').trim()
    const result = cleaned.slice(0, MAX_TITLE_LENGTH) || null
    console.log('[标题生成] 成功生成标题:', result)
    return result
  } catch (error) {
    console.warn('[标题生成] 请求失败:', error)
    return null
  }
}

/** 从任意错误中提取可读消息（瞬时断流重试判断用） */
function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error) || '未知错误'
}
