import { useEffect } from 'react'
import { useStore } from 'jotai'
import { toast } from 'sonner'
import { activeViewAtom } from '../atoms/active-view'
import { notificationsEnabledAtom } from '../atoms/notifications'
import { ownerAttentionAlertKey, ownerAttentionAlertsAtom, ownerConversationNavigationAtom, ownerConversationNoticesAtom } from '../atoms/project-owner-management-atoms'
import type { OwnerManagementMessage, OwnerWorkbenchDecision } from '@gravitas/shared'

const ownerNotices: Partial<Record<OwnerManagementMessage['kind'], { title: string; description: string }>> = {
  attention: { title: '项目 Owner 发现需要留意的事项', description: 'Owner 已保留原因和下一步建议，请在项目对话中查看。' },
  change_proposal: { title: '项目变更待你确认', description: '打开项目对话审阅变更内容。' },
  clarification: { title: '项目 Owner 有问题需要你确认', description: '问题和建议已保存在项目对话中。' },
  configuration_required: { title: '项目 Owner 需要确认必要设置', description: '打开项目对话查看需要补充的设置。' },
  execution_arranged: { title: '项目方案已准备好', description: '请在项目对话中确认执行范围和必要边界。' },
  plan_proposal: { title: 'Owner 已保存项目方案', description: '打开项目对话查看方案及下一步。' },
  planning_confirmation: { title: '项目 Owner 等待必要确认', description: '打开项目对话查看本次需要确认的内容。' },
  reply: { title: '项目 Owner 更新了处理结果', description: '打开项目对话查看判断依据和后续安排。' },
  delivery: { title: '项目成果已交付', description: 'Owner 已完成约定的质量检查，成果已保存在项目对话中。' },
}

function ownerNotice(message: OwnerManagementMessage): { title: string; description: string } | undefined {
  if (message.eventId.startsWith('owner-endpoint-approval:')) return { title: 'Owner 等待真实接口确认', description: '打开项目对话，核对当前成果版本、请求地址和检查内容。' }
  if (message.eventId.startsWith('owner-followup-reviewed:')) return { title: 'Owner 已完成跟进核对', description: '在项目对话中查看核对结果。' }
  if (message.eventId.startsWith('owner-followup-skipped:')) return { title: 'Owner 跟进未完成', description: message.content }
  if (message.eventId.startsWith('owner-document-reviewed:')) return { title: 'Owner 已核对项目文档的变化', description: '打开项目对话查看对任务的影响和需要确认的事项。' }
  const notice = ownerNotices[message.kind]
  if (notice || message.kind !== 'management_progress') return notice
  if (!/已按你确认的结果与边界开始组织执行|上次启动核对已经完成|员工.{0,40}(?:已完成|失败|停滞|被阻塞)|阶段成果已准备好/.test(message.content)) return undefined
  return { title: '项目进度有更新', description: message.content.slice(0, 140) }
}

function requiresAttention(message: OwnerManagementMessage): boolean {
  return /^owner-(document-reviewed|followup-reviewed):/.test(message.eventId) || ['attention', 'clarification', 'configuration_required', 'execution_arranged', 'change_proposal'].includes(message.kind)
    || (message.kind === 'planning_confirmation' && /请.{0,10}确认.{0,15}(预算|授权|范围)/u.test(message.content))
}

/** 项目页关闭时仍接收Owner的实质进展和待决定消息；内部观察事件不打断用户。 */
export function useGlobalOwnerManagementListeners(): void {
  const store = useStore()
  useEffect(() => {
    const api = window.electronAPI?.paa?.project
    if (!api?.onOwnerManagementChanged) return
    let stopped = false
    const seen = new Set<string>()
    const seenAttention = new Set<string>()
    const notify = (projectId: string, key: string, title: string, description: string, taskId?: string, messageId = key, messageCreatedAt = Date.now(), durable = false, target: OwnerWorkbenchDecision['target'] = { kind: 'message', id: messageId }): void => {
      if (seen.has(key)) return
      seen.add(key)
      if (seen.size > 200) seen.delete(seen.values().next().value!)
      const navigate = () => {
        store.set(ownerConversationNavigationAtom, { projectId, taskId, decision: { id: target.id, title, taskId, target }, at: Date.now() })
        store.set(activeViewAtom, 'projects')
      }
      // 即使系统通知被关闭，应用内提示和入口记录也必须在，用户才能顺着红点回到对话。
      // 入口时间一律用来源消息的 createdAt：与下方“恢复最近可见更新”的比较保持同一时钟，否则实时推送会被自己刚写入的 Date.now() 顶死。
      store.set(ownerConversationNoticesAtom, previous => { const next = new Map(previous); next.set(projectId, { messageId, title, createdAt: messageCreatedAt, taskId, target }); return next })
      toast(title, { description, action: { label: '打开对话', onClick: navigate }, duration: 10000 })
      if (store.get(notificationsEnabledAtom) && !durable && !document.hasFocus()) {
        void Promise.resolve(window.electronAPI.sendSystemNotification({ title, body: description,
          callbackId: 'owner-target:' + JSON.stringify([projectId, taskId ?? null, target.kind, target.id, title]) })).catch(report)
      }
    }
    const receive = async (projectId: string, messageId?: string, reviewerCommandId?: string): Promise<void> => {
      const loaded = await api.getOwnerManagement({ projectId, detail: reviewerCommandId ? 'rework' : 'notification', ...(!reviewerCommandId && messageId ? { messageId } : {}) })
      if (stopped) return
      if (!loaded.ok) throw new Error(loaded.error.message)
      const view = loaded.value
      if (reviewerCommandId) {
        for (const report of view?.reworkReports ?? []) {
          const evidence = report.patterns.find(item => !item.accepted && item.failures.length === 2
            && item.failures[1]?.reviewerCommandId === reviewerCommandId)?.failures[1]
          if (!evidence) continue
          notify(projectId, `owner-rework:${reviewerCommandId}`, 'Owner 交付有一项标准再次未通过', '打开项目进展中的交付返工复盘，查看原评审和下一轮检查建议。', report.scopeTaskId, reviewerCommandId, evidence.at, false, { kind: 'review', id: evidence.roundId })
          break
        }
        return
      }
      // 恢复最近可见更新的入口，但不把历史进展重新发成系统通知。
      const activePrompts = new Set([...(view?.budgetCheckpointMessageIds ?? []), ...(view?.sourcePromptMessageIds ?? []), ...(view?.toolPromptMessageIds ?? []), ...(view?.scopePromptMessageIds ?? [])])
      const endpointPrompt = view?.messages.findLast(item => item.eventId.startsWith('owner-endpoint-approval:'))
      if (endpointPrompt && (!messageId || endpointPrompt.id === messageId)) {
        const schedule = await api.getOwnerAutonomousScheduleStatus?.({ projectId, taskId: endpointPrompt.taskId })
        if (stopped) return
        if (schedule?.ok && endpointPrompt.eventId === `owner-endpoint-approval:${schedule.value.endpointApproval?.validationId}`) activePrompts.add(endpointPrompt.id)
      }
      const isCurrentNotice = (item: OwnerManagementMessage) => item.role === 'assistant' && ownerNotice(item)
        && (!item.questionId || item.questionId !== view?.waitingForFile?.questionId)
        && (item.kind !== 'attention' || !/^(owner-budget:|owner-source-wait:|owner-tool-wait:|owner-delivery-scope:|owner-endpoint-approval:)/.test(item.eventId) || activePrompts.has(item.id))
      const latestNotice = view?.messages.filter(isCurrentNotice).at(-1)
      if (latestNotice) {
        store.set(ownerConversationNoticesAtom, previous => {
          const current = previous.get(projectId)
          if (current?.messageId === latestNotice.id || (current && current.createdAt > latestNotice.createdAt)) return previous
          const next = new Map(previous)
          next.set(projectId, { messageId: latestNotice.id, title: ownerNotice(latestNotice)!.title, createdAt: latestNotice.createdAt, taskId: latestNotice.taskId,
            target: latestNotice.questionId ? { kind: 'question', id: latestNotice.questionId } : { kind: 'message', id: latestNotice.id } })
          return next
        })
      }
      // 启动恢复待办入口，只有实时且可核验的新事项才主动提醒。
      const message = messageId ? view?.messages.find(item => item.id === messageId && item.role === 'assistant') : undefined
      if (messageId && !message) return
      if (message?.eventId.startsWith('owner-endpoint-approval:') && !activePrompts.has(message.id)) return
      if (message?.kind === 'execution_observation') return
      const notice = message ? ownerNotice(message) : undefined
      if (message?.questionId && message.questionId === view?.waitingForFile?.questionId) return
      if (messageId && !message?.questionId && !notice) return
      // 启动恢复时没有具体消息，也要把已落库的待决问题提醒补回来；进展类提醒仍需要准确消息。
      for (const question of view?.questions ?? []) {
        if (question.state !== 'open' || question.id === view?.waitingForFile?.questionId || (message && question.id !== message.questionId)) continue
        notify(projectId, JSON.stringify([projectId, question.taskId, 'questions', question.questions.map(item => item.question.trim())]), '项目 Owner 有问题需要你确认', '问题和建议已保存在项目对话中。', question.taskId, message?.id, message?.createdAt, false, { kind: 'question', id: question.id })
      }
      if (!message) return
      if (message?.kind === 'attention' && !seenAttention.has(message.id)) {
        seenAttention.add(message.id)
        if (seenAttention.size > 200) seenAttention.delete(seenAttention.values().next().value!)
        store.set(ownerAttentionAlertsAtom, previous => { const key = ownerAttentionAlertKey(projectId, message.taskId); const current = previous.get(key); if (current && current.createdAt > message.createdAt) return previous; const next = new Map(previous); next.set(key, { messageId: message.id, createdAt: message.createdAt }); return next })
      }
      if (message && notice && isCurrentNotice(message) && (requiresAttention(message) || (message.kind === 'delivery' && view?.interventionReview?.deliveryNotices)) && !message.questionId) {
        const key = message.kind === 'delivery' || /^owner-(endpoint-approval|document-reviewed|followup-reviewed):/.test(message.eventId) ? message.id : JSON.stringify([projectId, message.taskId, message.kind, message.content.replace(/\s+/gu, ' ').trim()])
        notify(projectId, key, notice.title, notice.description, message.taskId, message.id, message.createdAt, /^owner-followup-(reviewed|skipped):/.test(message.eventId))
      }
    }
    const report = (cause: unknown) => console.warn('[Owner对话] 读取主动消息失败', cause)
    const off = api.onOwnerManagementChanged(change => {
      if (change?.projectId) void receive(change.projectId, change.messageId, change.reviewerCommandId).catch(report)
    })
    const offClick = window.electronAPI.onSystemNotificationClicked?.(({ callbackId }) => {
      if (!callbackId?.startsWith('owner-followup:') && !callbackId?.startsWith('owner-target:')) return
      try {
        if (callbackId.startsWith('owner-target:')) {
          const target: unknown = JSON.parse(callbackId.slice('owner-target:'.length))
          if (!Array.isArray(target) || typeof target[0] !== 'string' || typeof target[3] !== 'string' || typeof target[4] !== 'string') return
          const [projectId, rawTaskId, kind, id, title] = target as [string, unknown, unknown, string, string]
          if (kind !== 'message' && kind !== 'question' && kind !== 'review' && kind !== 'followup') return
          const taskId = typeof rawTaskId === 'string' ? rawTaskId : undefined
          store.set(ownerConversationNavigationAtom, { projectId, taskId, decision: { id, title, taskId, target: { kind, id } }, at: Date.now() })
          store.set(activeViewAtom, 'projects')
          return
        }
        const target: unknown = JSON.parse(callbackId.slice('owner-followup:'.length))
        if (!Array.isArray(target) || typeof target[0] !== 'string') return
        const [projectId, rawTaskId, messageId] = target as [string, unknown, unknown]
        const taskId = typeof rawTaskId === 'string' ? rawTaskId : undefined
        const decision: OwnerWorkbenchDecision | undefined = typeof messageId === 'string' && /^[a-f0-9]{64}$/.test(messageId)
          ? { id: messageId, title: 'Owner 跟进核对', taskId, target: { kind: 'message', id: messageId } } : undefined
        store.set(ownerConversationNavigationAtom, { projectId, taskId, decision, at: Date.now() })
        store.set(activeViewAtom, 'projects')
      } catch (cause) { report(cause) }
    })
    // 恢复启动前已落库的问题，弥补窗口尚未创建时错过的主进程推送。
    if (api.listProjects) void api.listProjects(false).then(async projects => {
      for (const project of projects) {
        if (stopped) break
        if (project && typeof project === 'object' && 'id' in project && typeof project.id === 'string') await receive(project.id).catch(report)
      }
    }).catch(report)
    return () => { stopped = true; off(); offClick?.() }
  }, [store])
}
