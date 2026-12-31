import { isProjectConversation } from '../../../types/project-archive'
import type { AgentSessionMeta } from '@gravitas/shared'

export function recentSessionFirst(a: AgentSessionMeta, b: AgentSessionMeta) {
  return b.updatedAt - a.updatedAt || b.createdAt - a.createdAt
}

/** 普通项目对话不能复用委派、Owner 或自动化任务的上下文。 */
export function projectSessions(sessions: readonly AgentSessionMeta[], projectId: string, workspaceId: string, archived = false) {
  const scope = { projectId, workspaceId }
  return sessions.filter(session => !!session.archived === archived && isProjectConversation(session, scope))
    .sort(recentSessionFirst)
}

export function resumableSessions(ordered: readonly AgentSessionMeta[], drafts: ReadonlySet<string>) {
  return ordered.filter(row => !drafts.has(row.id))
}

export function latestWorkspaceSession(sessions: readonly AgentSessionMeta[], projectId: string, workspaceId: string) {
  return projectSessions(sessions, projectId, workspaceId)[0]
}

/** 仅用于定位。项目工作台在打开前仍须复查实时绑定及会话归属。 */
export function projectSessionTarget(session: AgentSessionMeta | undefined, workspaceId: string | null) {
  if (!session?.projectId || !workspaceId || session.archived) return null
  const scope = { projectId: session.projectId, workspaceId }
  return isProjectConversation(session, scope) ? { ...scope, sessionId: session.id } : null
}
