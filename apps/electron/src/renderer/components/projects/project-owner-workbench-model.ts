import type { OwnerWorkbenchDecision, OwnerWorkbenchSnapshot } from '@gravitas/shared'

export interface WorkbenchProject {
  id: string
  title: string
  description: string
  status: 'planning' | 'active' | 'completed' | 'cancelled'
  archivedAt?: number | null
  createdAt: number
  updatedAt: number
  sortOrder?: number
}

export const projectStatusLabels = {
  running: '执行中',
  decision: '等待决策',
  blocked: '执行受阻',
  acceptance: '待验收',
  completed: '已完成',
  planning: '规划中',
  ready: '待执行',
  waiting: '等待中',
  paused: '已暂停',
  cancelled: '已取消',
  archived: '已归档',
  loading: '读取中',
  unavailable: '状态不可用',
} as const
export type WorkbenchStatus = keyof typeof projectStatusLabels
export type WorkbenchRead = { snapshot: OwnerWorkbenchSnapshot } | { error: string }

export interface ProjectViewModel {
  project: WorkbenchProject
  status: WorkbenchStatus
  objective: string
  snapshot?: OwnerWorkbenchSnapshot
  progress?: { completed: number; total: number; percent: number }
  decisions: OwnerWorkbenchDecision[]
  current?: string
  next?: string
  blocker?: string
  updatedAt: number
  errors: string[]
  notice?: { messageId: string; title: string; createdAt: number; taskId?: string; target?: OwnerWorkbenchDecision['target'] }
}

const nextActions = {
  execute: '执行当前步骤',
  review: '进行独立评审',
  rework: '按评审意见返工',
  await_owner_quality: '等待 Owner 作出质量判断',
  await_local_resources: '等待本机资源恢复',
  await_business_acceptance: '审阅当前版本交付',
  human_decision: '查看 Owner 对话',
  none: undefined,
} as const

export function buildProjectViewModel(project: WorkbenchProject, read?: WorkbenchRead): ProjectViewModel {
  const snapshot = read && 'snapshot' in read ? read.snapshot : undefined
  const schedule = snapshot?.schedule
  const tasks = snapshot?.tasks
  const counted = tasks?.filter(task => !task.parentId && task.state !== 'draft' && task.state !== 'cancelled')
  const completed = counted?.filter(task => task.state === 'completed').length ?? 0
  const progress = counted?.length ? { total: counted.length, completed, percent: Math.floor(100 * completed / counted.length) } : undefined
  const running = snapshot?.runs?.find(run => run.state === 'running' && !run.management)
  const managementRun = snapshot?.runs?.find(run => run.state === 'running' && run.management)
  const queued = snapshot?.runs?.find(run => run.state === 'queued')
  const task = tasks?.find(item => item.id === schedule?.taskId)
  const failure = snapshot?.runs?.find(run => !schedule?.taskId || run.taskId === schedule.taskId)
  const actionable = !project.archivedAt && project.status !== 'cancelled' && !snapshot?.paused
  const decisions = actionable ? [...(snapshot?.decisions ?? [])] : []
  const idle = actionable && project.status !== 'completed' && !managementRun && !running && !queued
  const qualityInterrupted = idle && snapshot?.qualityInterrupted
  const authorizationRequired = idle && snapshot?.managementAuthorizationRequired && !decisions.length && !schedule?.waitingQuestion && !schedule?.endpointApproval
  if (qualityInterrupted) decisions.unshift({ id: 'quality-interrupted', title: '查看验收记录', destination: 'owner' })
  else if (authorizationRequired) decisions.push({ id: 'management-authorization', title: '查看授权设置', destination: 'owner' })
  const formallyDelivered = snapshot?.delivery === 'accepted' || snapshot?.delivery === 'delivered'
  const waitingOnFile = Boolean(snapshot?.waitingForFile && schedule?.waitingQuestion && !schedule.waitingQuestion.taskId)
  const awaitingAcceptance = snapshot?.delivery === 'pending' || schedule?.nextAction === 'await_business_acceptance'
  if (actionable && schedule) {
    if (!decisions.length && schedule.waitingQuestion && !waitingOnFile) {
      decisions.push({ id: 'question', title: '回答 Owner 的问题', taskId: schedule.waitingQuestion.taskId })
    } else if (!decisions.length && !waitingOnFile && (schedule.nextAction === 'human_decision' || schedule.state === 'manual' || schedule.state === 'expired')) {
      decisions.push({ id: 'schedule', title: schedule.endpointApproval ? '确认真实接口访问' : '查看待处理事项', taskId: snapshot?.scheduleSubjectTaskId })
    }
    if (awaitingAcceptance && project.status !== 'completed') {
      const taskId = snapshot?.delivery === 'pending' ? undefined : snapshot?.scheduleSubjectTaskId
      decisions.push({ id: 'acceptance', title: '验收当前交付', taskId, destination: snapshot?.delivery === 'pending' ? 'deliveries' : 'owner' })
    }
  }

  const stopped = schedule && (['needs_reconcile', 'stale', 'expired'].includes(schedule.state)
    || (schedule.state === 'archived' && schedule.grantId && !schedule.deliveryPublished)
    || (schedule.state === 'waiting' && !schedule.deliveryPublished && ['execute', 'review', 'rework'].includes(schedule.nextAction ?? '')))
  const terminalFailure = failure && ['failed', 'stale'].includes(failure.state) && !running && !queued
    && schedule?.state !== 'ready' && schedule?.state !== 'running'
    && !schedule?.deliveryPublished && !formallyDelivered
  const taskBlocker = task?.blocker ?? (schedule?.state === 'running' || schedule?.state === 'ready' ? undefined : tasks?.find(item => item.blocker)?.blocker)
  const blocker = project.archivedAt || project.status === 'completed' || project.status === 'cancelled' ? undefined
    : qualityInterrupted ? '成果验收中断，原成果已保留'
    : authorizationRequired ? '项目管理授权需要确认'
    : (terminalFailure && failure.error) || (stopped && schedule.reason) || taskBlocker
    || (terminalFailure ? `${failure.title}${failure.state === 'stale' ? '的执行状态待核对' : '执行失败'}` : undefined)
  const followUp = actionable && project.status !== 'completed' ? snapshot?.followUp : undefined
  const retryAt = actionable && project.status !== 'completed' ? snapshot?.retryAt : undefined
  let status: WorkbenchStatus
  if (project.archivedAt) status = 'archived'
  else if (project.status === 'cancelled') status = 'cancelled'
  else if (qualityInterrupted) status = 'blocked'
  else if (snapshot?.paused || schedule?.state === 'paused') status = 'paused'
  else if (blocker) status = 'blocked'
  else if (running) status = 'running'
  else if (awaitingAcceptance && project.status !== 'completed') status = 'acceptance'
  else if (decisions.length) status = 'decision'
  else if (project.status === 'completed') status = 'completed'
  else if (managementRun || schedule?.state === 'running') status = 'running'
  else if (queued || schedule?.state === 'ready') status = 'ready'
  else if (schedule?.nextAction === 'await_local_resources' || schedule?.nextAction === 'await_owner_quality') status = 'waiting'
  else if (followUp?.state === 'queued') status = 'ready'
  else if (followUp?.state === 'scheduled' || retryAt || snapshot?.waitingForFile) status = 'waiting'
  else if (formallyDelivered) status = 'completed'
  else if (!schedule) status = read ? 'unavailable' : 'loading'
  else if (snapshot.planState === 'stale' || snapshot.delivery === 'changes_requested') status = 'waiting'
  else if (snapshot.planState !== 'confirmed' && (snapshot.objective || project.status === 'planning' || (schedule.state === 'no_grant' && tasks?.length === 0))) status = 'planning'
  else status = 'waiting'

  const current = running?.title ?? managementRun?.title ?? (schedule?.state === 'running' ? task?.title ?? schedule.reason : undefined)
  const next = (decisions.length ? decisions[0]?.title : undefined)
    ?? (snapshot?.waitingForFile ? `等待工作区文件 ${snapshot.waitingForFile.path}` : undefined)
    ?? (schedule?.nextAction ? nextActions[schedule.nextAction] : undefined)
    ?? (status === 'ready' && followUp?.state === 'queued' ? '待核对：' + followUp.check : undefined)
    ?? (status === 'waiting' && retryAt ? '自动重试 · ' + new Date(retryAt).toLocaleString(undefined, { timeZoneName: 'short' }) : undefined)
    ?? (status === 'waiting' && followUp?.state === 'scheduled'
      ? followUp.filePath ? '等待工作区文件 ' + followUp.filePath : followUp.check
      : undefined)
    ?? (status === 'ready' && queued ? queued.title : undefined)
    ?? (snapshot?.delivery === 'changes_requested' ? '查看交付修改意见' : undefined)
    ?? (snapshot?.planState === 'stale' ? '重新核对当前方案' : undefined)
    ?? (status === 'planning' && !snapshot?.objective ? '设置项目目标' : undefined)
    ?? (status === 'waiting' || status === 'paused' || status === 'ready' ? schedule?.reason : undefined)

  return {
    project, status, snapshot, objective: snapshot?.objective || project.description, progress, decisions, current, next, blocker,
    updatedAt: Math.max(project.updatedAt || 0, snapshot?.updatedAt ?? 0, ...((tasks ?? []).map(item => item.updatedAt)), ...((snapshot?.runs ?? []).map(item => item.updatedAt))),
    errors: read && 'error' in read ? [read.error] : snapshot?.errors ?? [],
  }
}

export function formatWorkbenchUsd(micros: number): string {
  return `$${(micros / 1_000_000).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 6 })}`
}
