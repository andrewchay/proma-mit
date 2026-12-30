import type { AgentSessionMeta } from '@gravitas/shared'

export interface ProjectArchiveScope {
  projectId: string
  workspaceId: string
}

export function isProjectConversation(session: AgentSessionMeta, scope: ProjectArchiveScope) {
  return Boolean(scope.projectId && scope.workspaceId && session.projectId === scope.projectId
    && session.workspaceId === scope.workspaceId && !session.ownerHandoff && !session.ownerReadOnly
    && !session.ownerPlanningProjectId && !session.sourceAutomationId && !session.parentSessionId
    && !session.sourceDelegationId)
}
