import type { AgentSessionMeta } from '@gravitas/shared'

/** 普通项目对话不能复用委派、Owner 或自动化任务的上下文。 */
export function projectSessions(sessions: readonly AgentSessionMeta[], projectId: string, workspaceId: string) {
  return sessions.filter(session => session.projectId === projectId && session.workspaceId === workspaceId
    && !session.archived && !session.ownerHandoff && !session.ownerReadOnly && !session.ownerPlanningProjectId
    && !session.sourceAutomationId && !session.parentSessionId && !session.sourceDelegationId)
    .sort((a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt)
}

export function latestWorkspaceSession(sessions: readonly AgentSessionMeta[], projectId: string, workspaceId: string) {
  return projectSessions(sessions, projectId, workspaceId)[0]
}
