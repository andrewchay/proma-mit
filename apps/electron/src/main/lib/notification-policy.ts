/**
 * 通知策略纯函数（P0-3）—— 无 electron 依赖，可单测。
 */

import type { AppEventEnvelope, SystemNotificationInput } from '@gravitas/shared'

/** waiting_action 类型 → 提示音场景 */
export function soundForActionKind(kind: string): 'permissionRequest' | 'exitPlanMode' {
  return kind === 'plan_review' ? 'exitPlanMode' : 'permissionRequest'
}

/** 事件 → 系统通知输入；返回 null 表示不通知（started/progress 不打扰） */
export function toSystemNotification(event: AppEventEnvelope): SystemNotificationInput | null {
  switch (event.type) {
    case 'waiting_action': {
      return {
        title: event.title,
        body: event.detail,
        force: true,
        sessionId: event.sessionId,
        sessionTitle: event.title,
      }
    }
    case 'completed':
      return {
        title: event.title,
        body: event.detail ?? '任务已完成',
        sessionId: event.sessionId,
        sessionTitle: event.title,
      }
    case 'failed':
      return {
        title: event.title,
        body: event.detail,
        sessionId: event.sessionId,
        sessionTitle: event.title,
      }
    default:
      return null
  }
}

/** 通知事件对应的提示音场景；返回 null 不播音 */
export function soundForEvent(event: AppEventEnvelope): string | null {
  switch (event.type) {
    case 'waiting_action':
      return soundForActionKind(event.actionKind)
    case 'completed':
      return 'taskComplete'
    case 'failed':
      return 'permissionRequest' // 用通用提示音
    default:
      return null
  }
}

/** 同一任务短时间内的重复完成消息只提醒一次。新一轮、失败与审批不等待。 */
export function completionFilter() {
  const recent = new Map<string, { at: number; content: string }>()
  return (event: AppEventEnvelope, now = Date.now()) => {
    if (!event.sessionId && !event.taskId) return true
    const key = JSON.stringify([event.source, event.sessionId, event.taskId])
    if (event.type !== 'completed') {
      if (event.type !== 'progress') recent.delete(key)
      return true
    }
    const content = JSON.stringify([event.title, event.detail])
    const last = recent.get(key)
    if (last?.content === content && now >= last.at && now - last.at < 5000) return false
    for (const [id, row] of recent) if (now - row.at >= 5000 || now < row.at) recent.delete(id)
    recent.set(key, { at: now, content })
    return true
  }
}
