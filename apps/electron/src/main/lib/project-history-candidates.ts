import type { AgentSessionMeta, Goal, StudioHistoryCandidate, StudioMaterial } from '@gravitas/shared'

type Scope = { projectId: string; workspaceId: string }

export function projectHistoryCandidates(
  scope: Scope,
  sessions: AgentSessionMeta[],
  goals: Goal[],
  tasksBySession: ReadonlyMap<string, ReadonlyMap<string, { id: string; title: string }>>,
  materials: Iterable<StudioMaterial>,
  incompleteScan: boolean,
) {
  const byWorkSource = new Map<string, Goal[]>()
  const byGoalId = new Map(goals.map(goal => [goal.id, goal]))
  for (const goal of goals) {
    const source = goal.work?.source
    if (!source || !('sessionId' in source) || !source.sessionId) continue
    const linked = byWorkSource.get(source.sessionId) ?? []
    linked.push(goal)
    byWorkSource.set(source.sessionId, linked)
  }
  const evidence = new Map<string, { files: number; attachments: number; writes: number; shared: boolean }>()
  for (const row of materials) {
    for (const source of row.sources ?? []) {
      const counts = evidence.get(source.sessionId) ?? { files: 0, attachments: 0, writes: 0, shared: false }
      counts.files++
      if (source.attached) counts.attachments++
      if (source.versions.length) counts.writes++
      counts.shared ||= (row.sources?.length ?? 0) > 1
      evidence.set(source.sessionId, counts)
    }
  }
  const taskUse = new Map<string, number>()
  for (const tasks of tasksBySession.values()) {
    for (const id of tasks.keys()) taskUse.set(id, (taskUse.get(id) ?? 0) + 1)
  }
  let registeredCount = 0
  const candidates: StudioHistoryCandidate[] = []
  for (const session of [...sessions].sort((a,b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id))) {
    const referenced = byWorkSource.get(session.id) ?? []
    const linked = new Set<Goal | undefined>(referenced)
    if (session.goalId) linked.add(byGoalId.get(session.goalId))
    const [work] = linked
    const source = work?.work?.source
    const sameScope = work?.work?.projectId === scope.projectId && (!work.workspaceId || work.workspaceId === scope.workspaceId)
    const explicitSource = source && 'sessionId' in source && source.sessionId === session.id
      && source.projectId === scope.projectId && source.workspaceId === scope.workspaceId
    const explicitGoal = work && session.goalId === work.id
    if (linked.size === 1 && sameScope && (explicitSource || explicitGoal)) {
      registeredCount++
      continue
    }
    const review: StudioHistoryCandidate['review'] = []
    if (linked.size) review.push('work-link')
    const tasks = tasksBySession.get(session.id)
    if (tasks && [...tasks.keys()].some(id => (taskUse.get(id) ?? 0) > 1)) review.push('shared-task')
    const data = evidence.get(session.id)
    if (data?.shared) review.push('shared-file')
    if (!data?.attachments && (session.attachedFiles?.length || session.attachedDirectories?.length)) review.push('attachment-unavailable')
    if (!tasks?.size && !data?.files) review.push('insufficient-evidence')
    if (incompleteScan) review.push('incomplete-scan')
    candidates.push({
      sessionId: session.id, title: session.title, archived: !!session.archived,
      taskCount: tasks?.size ?? 0, fileCount: data?.files ?? 0,
      attachmentCount: data?.attachments ?? 0, writtenFileCount: data?.writes ?? 0, review,
    })
  }
  return { sessions: candidates, registeredCount }
}
