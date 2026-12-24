import { isAbsolute, relative, sep } from 'node:path'
import type { AgentSessionMeta, WorkspaceCollaborationRun } from '@gravitas/shared'
import { readCollaborationBranchActivity, readCollaborationBranchOutput } from './agent-collaboration-tools'
import { listAgentSessions } from './agent-session-manager'
import { getAgentWorkspace, getAgentWorkspaceCwd } from './agent-workspace-manager'
import { listConfirmedSessionWrites } from './agent-runtime/file-mutation-journal'
import { hasProjectWorkspaceBinding } from './project-workspace-bindings'

export async function listWorkspaceCollaborationRuns(
  projectId: string,
  workspaceId: string,
  options: { runId?: string; isActive: (sessionId: string) => boolean },
): Promise<WorkspaceCollaborationRun[]> {
  const workspace = getAgentWorkspace(workspaceId)
  if (!workspace || !hasProjectWorkspaceBinding(projectId, workspaceId)) throw new Error('工作空间未绑定到本项目')

  const sessions = listAgentSessions()
  const parents = new Map(sessions
    .filter((session) => session.workspaceId === workspaceId && session.projectId === projectId && !session.parentSessionId)
    .map((session) => [session.id, session]))
  const runs = new Map<string, { parent: AgentSessionMeta; children: AgentSessionMeta[] }>()
  for (const child of sessions) {
    if (!child.sourceDelegationId || !child.parentSessionId || child.workspaceId !== workspaceId) continue
    const parent = parents.get(child.parentSessionId)
    // 历史会话由当前父会话匹配项目；新会话还须匹配发起时固定的项目。
    if (!parent || (child.collaborationRunId && child.collaborationProjectId !== projectId)
      || (child.projectId && child.projectId !== projectId)) continue
    const id = child.collaborationRunId ?? `history:${parent.id}`
    const run = runs.get(id) ?? { parent, children: [] }
    run.children.push(child)
    runs.set(id, run)
  }

  const summaries = [...runs].map(([id, { parent, children }]) => {
    children.sort((a, b) => a.createdAt - b.createdAt)
    return {
      id,
      parentSessionId: parent.id,
      title: children[0]?.collaborationObjective ?? parent.title,
      startedAt: children[0]!.createdAt,
      updatedAt: Math.max(...children.map((child) => child.updatedAt)),
      legacy: id.startsWith('history:'),
      branches: children.map((child) => {
        const activity = readCollaborationBranchActivity(child.sourceDelegationId!, child.id)
        const running = activity.running || (child.delegationStatus === 'running' && options.isActive(child.id))
        const status = running ? activity.blockers.length ? 'blocked' as const : 'running' as const
          : !child.delegationStatus || child.delegationStatus === 'running' ? 'interrupted' as const : child.delegationStatus
        return { sessionId: child.id, title: child.title, goal: child.delegationGoal, status, blockers: activity.blockers, completedAt: running ? undefined : child.delegationCompletedAt }
      }),
    } satisfies WorkspaceCollaborationRun
  }).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 30)

  const selected: WorkspaceCollaborationRun | undefined = summaries.find((run) => run.id === options.runId)
  if (!selected) return summaries
  const writes = await listConfirmedSessionWrites(new Map(selected.branches.map((branch) => [branch.sessionId, branch.completedAt]))).catch(() => undefined)
  const currentSessions = new Map(listAgentSessions().map((session) => [session.id, session]))
  const currentParent = currentSessions.get(selected.parentSessionId)
  if (!hasProjectWorkspaceBinding(projectId, workspaceId)
    || getAgentWorkspace(workspaceId)?.rootPath !== workspace.rootPath
    || currentParent?.workspaceId !== workspaceId || currentParent.projectId !== projectId) {
    throw new Error('工作空间或父会话范围已变化，请重新查看')
  }
  selected.artifactReadFailed = writes === undefined
  selected.branches = selected.branches.filter(({ sessionId }) => {
    const child = currentSessions.get(sessionId)
    return child?.workspaceId === workspaceId && child.parentSessionId === currentParent.id
      && (!child.projectId || child.projectId === projectId)
      && (selected.legacy ? !child.collaborationRunId
        : child.collaborationRunId === selected.id && child.collaborationProjectId === projectId)
  })
  for (const branch of selected.branches) {
    if (branch.status === 'completed') {
      branch.output = (currentSessions.get(branch.sessionId)?.delegationResultSummary
        ?? readCollaborationBranchOutput(branch.sessionId)).slice(0, 2400)
    }
    const paths = writes?.get(branch.sessionId)
    if (!paths?.length) continue
    try {
      const root = getAgentWorkspaceCwd(workspace, branch.sessionId, { create: false })
      branch.artifacts = paths.map((path) => relative(root, path))
        .filter((path) => path && path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path)).slice(0, 12)
    } catch {
      // 离线的工作区仍能回看会话和文本结果。
      selected.artifactReadFailed = true
    }
  }
  return summaries
}
