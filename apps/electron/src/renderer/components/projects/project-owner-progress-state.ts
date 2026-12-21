import type { OwnerExecutionCommandView, OwnerManagementMessage } from '@gravitas/shared'

/** 只把当前授权、当前方案对应的交付视为本轮完成。 */
export function hasCompletedOwnerDelivery(messages: readonly OwnerManagementMessage[], commands: readonly Pick<OwnerExecutionCommandView, 'grantId' | 'state'>[], taskId: string | undefined, planVersion: number | undefined, grantId: string | undefined): boolean {
  if (!grantId || planVersion === undefined) return false
  // 更新目标后，旧方案可能仍在缓存中。只看同一主体最后一次确认更新之后的交付。
  const changedAt = messages.findLastIndex(message => message.taskId === taskId
    && (message.kind === 'goal' || message.kind === 'change_decision' && message.changeDecision?.action === 'apply'))
  const scopedCommands = commands.filter(command => command.grantId === grantId)
  return scopedCommands.length > 0 && scopedCommands.every(command => command.state === 'settled')
    && messages.some((message, index) => index > changedAt && message.taskId === taskId && message.kind === 'delivery' && message.delivery?.planVersion === planVersion && message.eventId?.startsWith(`owner-delivery:${grantId}:`))
}

const ownerUpdates = new Set(['attention', 'configuration_required', 'management_progress', 'execution_arranged', 'delivery', 'clarification', 'conversation', 'reply', 'answer', 'change_proposal', 'change_decision', 'plan_proposal', 'planning_confirmation'])
const ownerWaitLabels: Partial<Record<OwnerManagementMessage['kind'], string>> = {
  attention: 'Owner 提出需要关注的事项',
  configuration_required: '需要补齐项目配置',
  clarification: '需要补充必要信息',
  planning_confirmation: '方案待你审阅',
  plan_proposal: '方案待你审阅',
  execution_arranged: '安排待你确认',
  change_proposal: '修订方案待你确认',
}

export function getOwnerWaitingMessage(messages: readonly OwnerManagementMessage[], taskId?: string): OwnerManagementMessage | null {
  const latest = [...messages].reverse().find(message => message.taskId === taskId && message.role === 'assistant' && ownerUpdates.has(message.kind))
  return latest && ownerWaitLabels[latest.kind] ? latest : null
}

export function getOwnerWaitingLabel(messages: readonly OwnerManagementMessage[], taskId?: string, authorizationState?: string): string | null {
  const latest = getOwnerWaitingMessage(messages, taskId)
  if (!latest) return null
  if (latest.kind === 'plan_proposal' && authorizationState === 'exhausted') return '等待项目预算决定'
  const label = ownerWaitLabels[latest.kind]
  if (!label) return null
  return latest.kind === 'attention' && authorizationState === 'stale' ? '授权范围需要重新确认' : label
}

export function isOwnerWaitingForUser(messages: readonly OwnerManagementMessage[], taskId?: string): boolean {
  return getOwnerWaitingLabel(messages, taskId) !== null
}
