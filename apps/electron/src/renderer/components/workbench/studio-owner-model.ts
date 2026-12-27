import type { OwnerManagementDelegationView, OwnerManagementView, OwnerWorkbenchSnapshot, ProjectChain, ProjectDeliverable } from '@gravitas/shared'

export function ownerGate(snapshot: OwnerWorkbenchSnapshot, view: OwnerManagementView, authorization: OwnerManagementDelegationView) {
  const { manager } = view
  const { delegation, state } = authorization
  if (manager && manager.projectId !== snapshot.projectId || delegation && (delegation.projectId !== snapshot.projectId || delegation.taskId)
    || view.messages.some(m => m.projectId !== snapshot.projectId || m.conversationId !== manager?.conversationId)) throw new Error('Owner 记录与项目不匹配')
  if (!manager) return '请先在项目 Owner 中设置目标与负责人'
  if (manager.status === 'paused') return 'Owner 已暂停'
  if (state !== 'active') return {
    none: '尚未授权管理', attention: '上次请求待对账', exhausted: '额度不足，已阻止新请求',
    expired: '授权已到期', stale: '授权范围已变化', revoked: '授权已撤销',
  }[state]
  if (!delegation?.conversationEnabled) return '请确认持续对话权限'
  if (view.budgetCheckpointMessageIds?.some(id => view.messages.some(m => m.id === id && !m.taskId))) return '请先确认是否继续使用预算'
  return null
}

export function deliveryVersions(chain: ProjectChain, current: ProjectDeliverable) {
  const versions = chain.draftHistory.filter(row => row.id === current.id && row.taskId === current.taskId && row.version < current.version)
  return [current, ...versions.sort((a, b) => b.version - a.version)].map(item => ({
    item,
    events: chain.events.filter(e => e.entityId === current.id && e.version === item.version),
  }))
}

export function canEditDelivery(chain: ProjectChain, item: ProjectDeliverable, snapshot: OwnerWorkbenchSnapshot) {
  const task = snapshot.tasks?.find(row => row.id === item.taskId)
  return !!task && !task.executionSubTask && task.responsibility === 'human' && !item.executionId
    && task.assigneeId === item.responsibilities?.ownerId && snapshot.schedule?.taskId !== item.taskId
    && chain.drafts.some(d => d.id === item.id && d.taskId === task.id && d.version === item.version && d.status === item.status)
    && item.decisions.every(ref => chain.decisions.some(d => d.id === ref.id && d.version === ref.version && d.status === 'decided'))
}
