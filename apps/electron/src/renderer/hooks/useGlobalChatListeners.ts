/**
 * useGlobalChatListeners — 全局 Chat IPC 监听器
 *
 * 在应用顶层挂载，永不销毁。将所有 Chat 流式事件
 * 写入对应 Jotai atoms，确保页面切换时不丢失事件。
 *
 * 参照 useGlobalAgentListeners 模式，使用 useStore() 直接操作 atoms。
 */

import { useEffect } from 'react'
import { useStore } from 'jotai'
import {
  streamingStatesAtom,
  chatStreamErrorsAtom,
  removeChatStreamError,
  conversationsAtom,
  chatMessageRefreshAtom,
  pendingAgentRecommendationAtom,
  queuedChatMessagesAtom,
} from '@/atoms/chat-atoms'
import type { ConversationStreamState } from '@/atoms/chat-atoms'
import type {
  StreamChunkEvent,
  StreamReasoningEvent,
  StreamCompleteEvent,
  StreamErrorEvent,
  StreamToolActivityEvent,
  StreamQueueStateEvent,
  GenerateTitleInput,
  TypeSafeChatRecommendation,
} from '@gravitas/shared'

/** 待生成标题的队列（按 conversationId 跟踪） */
const pendingTitles = new Map<string, GenerateTitleInput>()

/**
 * 注册待生成标题信息（由 ChatView.handleSend 在首条消息时调用）
 */
export function registerPendingTitle(conversationId: string, input: GenerateTitleInput): void {
  pendingTitles.set(conversationId, input)
}

export function useGlobalChatListeners(): void {
  const store = useStore()

  useEffect(() => {
    /** 辅助函数：更新 Map 中某个对话的流式状态 */
    const updateState = (
      convId: string,
      updater: (prev: ConversationStreamState) => ConversationStreamState
    ): void => {
      store.set(streamingStatesAtom, (prev) => {
        const current = prev.get(convId) ?? {
          streaming: false,
          content: '',
          reasoning: '',
          model: undefined,
          toolActivities: [],
          startedAt: Date.now(),
        }
        const next = updater(current)
        const map = new Map(prev)
        map.set(convId, next)
        return map
      })
    }

    /**
     * 辅助函数：清除某个对话的错误横幅
     *
     * 新的流式输出（首块内容 / 完成）到来时，上一条的失败提示即视为已被取代。
     * 这覆盖了「消息排队时上一条失败」的场景：排队消息的后续执行由主进程
     * pumpNext 驱动，不会再经过 ChatView.handleSend，错误只在这里清除。
     */
    const clearStreamError = (convId: string): void => {
      store.set(chatStreamErrorsAtom, (prev) => removeChatStreamError(prev, convId))
    }

    // ===== 1. 流式内容块 =====
    const cleanupChunk = window.electronAPI.onStreamChunk(
      (event: StreamChunkEvent) => {
        clearStreamError(event.conversationId)
        updateState(event.conversationId, (s) => ({
          ...s,
          content: s.content + event.delta,
        }))
      }
    )

    // ===== 2. 流式推理内容 =====
    const cleanupReasoning = window.electronAPI.onStreamReasoning(
      (event: StreamReasoningEvent) => {
        clearStreamError(event.conversationId)
        updateState(event.conversationId, (s) => ({
          ...s,
          reasoning: s.reasoning + event.delta,
        }))
      }
    )

    // ===== 3. 流式完成 =====
    const cleanupComplete = window.electronAPI.onStreamComplete(
      (event: StreamCompleteEvent) => {
        // 本次生成成功，清除可能残留的上一条失败提示
        clearStreamError(event.conversationId)

        // 标记 streaming=false，但保留 content/reasoning 作为过渡气泡
        // 流式状态的完全清除由 ChatView 在消息加载完成后执行（见 chatMessageRefreshAtom 的 useEffect），
        // 确保不会出现「气泡消失 → 持久化消息尚未加载」的空档闪烁
        updateState(event.conversationId, (s) => ({ ...s, streaming: false }))

        // 递增消息刷新版本号，通知 ChatView 重新加载消息
        store.set(chatMessageRefreshAtom, (prev) => {
          const map = new Map(prev)
          map.set(event.conversationId, (prev.get(event.conversationId) ?? 0) + 1)
          return map
        })

        // 刷新对话列表（updatedAt 已更新）
        window.electronAPI
          .listConversations()
          .then((convs) => store.set(conversationsAtom, convs))
          .catch(console.error)

        // 第一条消息回复完成后，生成对话标题
        const titleInput = pendingTitles.get(event.conversationId)
        if (titleInput) {
          pendingTitles.delete(event.conversationId)
          console.log('[GlobalChatListeners] 开始生成标题:', titleInput)
          window.electronAPI.generateTitle(titleInput).then((title) => {
            console.log('[GlobalChatListeners] 标题生成结果:', title)
            if (!title) return
            window.electronAPI
              .updateConversationTitle(event.conversationId, title)
              .then((updated) => {
                console.log('[GlobalChatListeners] 标题更新成功:', updated.title)
                store.set(conversationsAtom, (prev) =>
                  prev.map((c) => (c.id === updated.id ? updated : c))
                )
              })
              .catch(console.error)
          }).catch((error) => {
            console.error('[GlobalChatListeners] 标题生成失败:', error)
          })
        }
      }
    )

    // ===== 4. 流式错误 =====
    const cleanupError = window.electronAPI.onStreamError(
      (event: StreamErrorEvent) => {
        console.error('[GlobalChatListeners] 流式错误:', event.error)

        // 标记 streaming=false，保留内容作为过渡（与完成逻辑一致）
        updateState(event.conversationId, (s) => ({ ...s, streaming: false }))

        // 存储错误消息，供 UI 显示
        store.set(chatStreamErrorsAtom, (prev) => {
          const map = new Map(prev)
          map.set(event.conversationId, event.error)
          return map
        })

        // 递增消息刷新版本号，通知 ChatView 重新加载消息
        // 流式状态的完全清除由 ChatView 在消息加载完成后执行
        store.set(chatMessageRefreshAtom, (prev) => {
          const map = new Map(prev)
          map.set(event.conversationId, (prev.get(event.conversationId) ?? 0) + 1)
          return map
        })
      }
    )

    // ===== 5. 工具活动 =====
    const cleanupToolActivity = window.electronAPI.onStreamToolActivity(
      (event: StreamToolActivityEvent) => {
        updateState(event.conversationId, (s) => ({
          ...s,
          toolActivities: [...s.toolActivities, event.activity],
        }))

        // 检测 Agent 推荐工具结果，写入推荐 atom
        if (
          event.activity.type === 'result'
          && event.activity.toolName === 'suggest_agent_mode'
          && event.activity.result
          && !event.activity.isError
        ) {
          try {
            const parsed = JSON.parse(event.activity.result) as {
              type?: string
              reason?: string
              suggestedPrompt?: string
            }
            if (parsed.type === 'agent_recommendation' && parsed.reason && parsed.suggestedPrompt) {
              store.set(pendingAgentRecommendationAtom, (prev) => {
                const next = new Map(prev)
                next.set(event.conversationId, {
                  reason: parsed.reason!,
                  suggestedPrompt: parsed.suggestedPrompt!,
                  conversationId: event.conversationId,
                  source: 'legacy',
                })
                return next
              })
            }
          } catch {
            // JSON 解析失败，忽略
          }
        }
      }
    )

    // ===== 6. TypeSafe Agent 推荐 =====
    const cleanupTypeSafeRecommendation = window.electronAPI.onTypeSafeAgentRecommendation(
      (event: TypeSafeChatRecommendation) => {
        store.set(pendingAgentRecommendationAtom, (prev) => {
          const next = new Map(prev)
          next.set(event.conversationId, {
            reason: event.reason,
            suggestedPrompt: event.suggestedPrompt,
            conversationId: event.conversationId,
            decisionId: event.decisionId,
            source: 'typesafe',
          })
          return next
        })
      }
    )

    // ===== 7. 会话发送队列状态 =====
    const cleanupQueueState = window.electronAPI.onStreamQueueState(
      (event: StreamQueueStateEvent) => {
        // 后端广播排队数量，校正前端队列（撤回/立即执行后对齐）
        store.set(queuedChatMessagesAtom, (prev) => {
          const cur = prev.get(event.conversationId) ?? []
          if (event.queuedCount === cur.length) return prev
          // 以主进程实际排队数为准截断（保留靠前的条目）
          if (event.queuedCount < cur.length) {
            const next = new Map(prev)
            next.set(event.conversationId, cur.slice(0, event.queuedCount))
            return next
          }
          return prev
        })
      }
    )

    return () => {
      cleanupChunk()
      cleanupReasoning()
      cleanupComplete()
      cleanupError()
      cleanupToolActivity()
      cleanupTypeSafeRecommendation()
      cleanupQueueState()
    }
  }, [store]) // store 引用稳定，effect 只执行一次
}
