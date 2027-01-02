import { displayConversationTitle } from '../../../types/conversation-title'
import type { AgentSessionMeta, ConversationMeta, NewMediaControlledAction, OwnerWorkbenchDecision, ProactiveApproval, WorkspaceFileEvent } from '@gravitas/shared'
import type { PreviewFile } from '../../atoms/preview-atoms'
import { PLATFORM_LABEL } from '../new-media/labels'
import type { ProjectViewModel, WorkbenchProject } from '../projects/project-owner-workbench-model'

const recentWorkScopeKey = 'gravitas:recent-historical-work-scope'

export function historicalWorkPositionKey(projectId: string, workspaceId: string): string {
  return 'gravitas:recent-historical-work:' + JSON.stringify([projectId,workspaceId])
}

export function rememberHistoricalWorkScope(projectId: string, workspaceId: string) {
  localStorage.setItem(recentWorkScopeKey,JSON.stringify([projectId,workspaceId]))
}

export function readRecentHistoricalWork() {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(recentWorkScopeKey) ?? 'null')
    if (!Array.isArray(value) || value.length !== 2) return
    const [projectId,workspaceId] = value
    if (typeof projectId !== 'string' || !projectId || typeof workspaceId !== 'string' || !workspaceId) return
    const workId = localStorage.getItem(historicalWorkPositionKey(projectId,workspaceId))
    if (workId) return { projectId,workspaceId,workId }
  } catch {
    // 本地位置仅用于导航，缺损时保留项目和历史工作列表入口。
    return undefined
  }
}

export type WorkbenchTarget =
  | { kind: 'project'; projectId: string; taskId?: string; focus?: 'decisions' | 'discussion'; decision?: OwnerWorkbenchDecision }
  | { kind: 'session'; mode: 'agent' | 'chat'; sessionId: string }
  | { kind: 'file'; sessionId: string; filePath: string }
  | { kind: 'approval'; actionId: string }
  | { kind: 'capability-approval'; approvalId: string }

export interface WorkbenchItem {
  id: string
  title: string
  source: string
  target: WorkbenchTarget
  at?: number
  detail?: string
}

export interface PendingWorkbenchItem extends WorkbenchItem {
  category: 'decision' | 'acceptance' | 'approval'
}

export interface RecentWorkbenchItem extends WorkbenchItem {
  category: 'conversation' | 'file'
}

export function readWorkbenchProjects(projects: unknown[]): WorkbenchProject[] {
  return projects.flatMap(project => {
    if (!project || typeof project !== 'object') return []
    const { id, title, description, status, createdAt, updatedAt, archivedAt } = project as Partial<WorkbenchProject>
    if (typeof id !== 'string' || typeof title !== 'string' || archivedAt != null
      || (status !== 'planning' && status !== 'active' && status !== 'completed' && status !== 'cancelled')) return []
    return [{
      id, title, status, description: typeof description === 'string' ? description : '',
      createdAt: typeof createdAt === 'number' && Number.isFinite(createdAt) ? createdAt : 0,
      updatedAt: typeof updatedAt === 'number' && Number.isFinite(updatedAt) ? updatedAt : 0,
    }]
  })
}

export function sameWorkbenchProjects(previous: WorkbenchProject[], next: WorkbenchProject[]): boolean {
  return previous.length === next.length && previous.every((project, index) => {
    const current = next[index]
    return project.id === current?.id && project.title === current.title
      && project.status === current.status && project.updatedAt === current.updatedAt
      && project.description === current.description && project.createdAt === current.createdAt
  })
}

export function pendingWorkbenchItems(projects: ProjectViewModel[], approvals: NewMediaControlledAction[], capabilityApprovals: ProactiveApproval[] = []): PendingWorkbenchItem[] {
  const ownerItems = projects.flatMap(({ project, decisions, current, snapshot }) => {
    if (project.archivedAt != null || project.status === 'cancelled') return []
    return decisions.map((decision): PendingWorkbenchItem => {
      const acceptance = decision.id === 'acceptance'
      const hasTarget = Boolean(decision.target || decision.destination === 'deliveries' || decision.publication)
      const openDiscussion = !hasTarget && !acceptance && decision.id !== 'management-authorization' && !decision.id.startsWith('plan:')
        && !(decision.id === 'schedule' && snapshot?.schedule?.endpointApproval)
      return {
        id: JSON.stringify([project.id, decision.id]),
        title: acceptance ? '审阅成果并验收' : decision.title || '查看 Owner 待决定事项',
        source: project.title,
        detail: acceptance ? decision.title : current && current !== decision.title ? current : undefined,
        category: acceptance ? 'acceptance' : 'decision',
        target: {
          kind: 'project', projectId: project.id, taskId: decision.taskId, focus: openDiscussion ? 'discussion' : 'decisions',
          ...(hasTarget ? { decision } : {}),
        },
      }
    })
  })
  const mediaItems = approvals
    .filter(action => action.status === 'pending_approval')
    .sort((a, b) => b.requestedAt - a.requestedAt)
    .map((action): PendingWorkbenchItem => ({
      id: `approval:${action.id}`,
      title: action.summary,
      source: `新媒体运营 · ${PLATFORM_LABEL[action.platform] ?? action.platform}`,
      detail: action.kind === 'publish' ? '发布审批待处理' : '回复审批待处理',
      category: 'approval',
      at: action.requestedAt,
      target: { kind: 'approval', actionId: action.id },
    }))
  const capabilityItems = capabilityApprovals.map((approval): PendingWorkbenchItem => ({
    id: `employee-capability:${approval.id}`,
    title: approval.title,
    source: 'AI 员工能力',
    category: 'approval',
    at: approval.createdAt,
    target: { kind: 'capability-approval', approvalId: approval.id },
  }))
  return [...ownerItems, ...mediaItems, ...capabilityItems]
}

function absoluteLocalPath(path?: string): path is string {
  return typeof path === 'string' && /^(\/|[a-z]:[\\/])/i.test(path)
}

function fileName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path
}

export function recentWorkbenchItems(
  agentSessions: AgentSessionMeta[],
  conversations: ConversationMeta[],
  draftIds: ReadonlySet<string>,
  events: WorkspaceFileEvent[],
  previews: ReadonlyMap<string, PreviewFile | null>,
): { conversations: RecentWorkbenchItem[]; files: RecentWorkbenchItem[]; fileActivity: WorkbenchItem[] } {
  const agents = agentSessions.filter(session => !session.archived && !session.ownerReadOnly
    && !session.ownerPlanningProjectId && !draftIds.has(session.id))
  const visibleAgents = new Map(agents.map(session => [session.id, session]))
  const chats = conversations.filter(session => !session.archived && !draftIds.has(session.id))
  const recentConversations = [
    ...agents.map(session => ({
      id: `agent:${session.id}`, title: displayConversationTitle(session.title), at: session.updatedAt, source: '智能体',
      category: 'conversation' as const, target: { kind: 'session' as const, mode: 'agent' as const, sessionId: session.id },
    })),
    ...chats.map(session => ({
      id: `chat:${session.id}`, title: displayConversationTitle(session.title), at: session.updatedAt, source: '聊天',
      category: 'conversation' as const, target: { kind: 'session' as const, mode: 'chat' as const, sessionId: session.id },
    })),
  ].sort((a, b) => b.at - a.at).slice(0, 8)

  const files: RecentWorkbenchItem[] = []
  const fileActivity: WorkbenchItem[] = []
  const seen = new Set<string>()
  const seenNames = new Set<string>()
  for (const event of [...events].sort((a, b) => b.at - a.at)) {
    const session = visibleAgents.get(event.sessionId)
    if (!session || typeof event.filePath !== 'string' || !event.filePath.trim() || !Number.isFinite(event.at)) continue
    const path = event.resolvedPath ?? event.filePath
    const key = JSON.stringify([event.sessionId, path])
    const nameKey = JSON.stringify([event.sessionId, event.filePath])
    if (seen.has(key) || (!absoluteLocalPath(path) && seenNames.has(nameKey))) continue
    seen.add(key)
    seenNames.add(nameKey)
    if (event.action !== 'write' && event.action !== 'edit') continue
    const title = fileName(event.filePath)
    const target: WorkbenchTarget = absoluteLocalPath(path)
      ? { kind: 'file', sessionId: session.id, filePath: path }
      // 旧事件的相对路径可能已随会话迁移而改变，只回到来源会话。
      : { kind: 'session', mode: 'agent', sessionId: session.id }
    files.push({ id: key, title, source: displayConversationTitle(session.title), at: event.at, category: 'file', target,
      detail: target.kind === 'session' ? '原记录缺少可核对的绝对路径' : '打开当前文件' })
    fileActivity.push({ id: key, title: `${event.action === 'write' ? '写入' : '编辑'} ${title}`, source: displayConversationTitle(session.title), at: event.at, target })
  }
  for (const [sessionId, preview] of previews) {
    const session = visibleAgents.get(sessionId)
    if (!session || !preview?.previewOnly || !absoluteLocalPath(preview.filePath)) continue
    const key = JSON.stringify([sessionId, preview.filePath])
    if (seen.has(key)) continue
    files.push({ id: key, title: fileName(preview.filePath), source: displayConversationTitle(session.title), category: 'file', detail: '该会话中的文件预览',
      target: { kind: 'file', sessionId, filePath: preview.filePath } })
  }
  return { conversations: recentConversations, files: files.slice(0, 8), fileActivity: fileActivity.slice(0, 5) }
}

export function nextWorkbenchFollowUp(projects: ProjectViewModel[]) {
  return projects.flatMap(({ project, snapshot, status }) => {
    const followUp = snapshot?.followUp
    return !project.archivedAt && !['paused', 'completed', 'cancelled', 'archived'].includes(status)
      && project.status !== 'completed' && project.status !== 'cancelled' && followUp?.state === 'scheduled' && !followUp.waitsForExecution && Number.isFinite(followUp.dueAt)
      ? [{ project, followUp }]
      : []
  }).sort((a, b) => a.followUp.dueAt - b.followUp.dueAt)[0]
}

export function recentWorkbenchActivity(projects: ProjectViewModel[], files: WorkbenchItem[]): WorkbenchItem[] {
  const projectActivity = projects.flatMap(({ project, snapshot }): WorkbenchItem[] => {
    const metadataAt = project.updatedAt
    const deliveryAt = snapshot?.latestDeliveryAt ?? 0
    if (!metadataAt && !deliveryAt) return []
    return [{ id: `project:${project.id}`, title: deliveryAt && deliveryAt >= metadataAt ? 'Owner 已交付成果' : '项目记录更新',
      source: project.title, at: Math.max(metadataAt, deliveryAt), target: { kind: 'project', projectId: project.id } }]
  })
  return [...projectActivity, ...files].sort((a, b) => (b.at ?? 0) - (a.at ?? 0)).slice(0, 5)
}

export function homeFocus(rows: ProjectViewModel[], pending: PendingWorkbenchItem[], scheduledId?: string) {
  const available = rows.filter(({project}) => project.archivedAt == null && project.status !== 'cancelled')
  const byId = new Map(available.map(row => [row.project.id, row]))
  for (const item of pending) {
    if (item.target.kind !== 'project') continue
    const row = byId.get(item.target.projectId)
    if (row) return { row, target: item.target, reason: item.title, label: '需要你处理' }
  }
  const active = available.filter(row => row.project.status !== 'completed')
  const scheduled = active.find(row => row.project.id === scheduledId)
  const row = scheduled ?? active.sort((a,b) => b.project.updatedAt - a.project.updatedAt)[0]
  if (!row) return null
  return { row, target: { kind: 'project' as const, projectId: row.project.id },
    reason: row.next || row.current || row.project.description,
    label: scheduled ? '下一次跟进' : '最近的项目' }
}
