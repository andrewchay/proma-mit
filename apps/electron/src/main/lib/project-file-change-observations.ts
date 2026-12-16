import { createHash } from 'node:crypto'
import type { ProjectWorkspaceFileChange } from '@gravitas/shared'
import { getProjectDb } from './project-sqlite-store'
import { getProjectFileChangePolicy } from './project-file-change-policy'
import { listProjectWorkspaceBindings, listWorkspaceProjectBindings } from './project-workspace-bindings'
import { getAgentWorkspace } from './agent-workspace-manager'
import { readProjectFileChanges } from './project-file-changes'

export interface ProjectFileChangeObservation {
  id: string
  projectId: string
  workspaceId: string
  policyRevision: string
  observedAt: number
  changes: ProjectWorkspaceFileChange[]
  retainedChanges: number
  historyBounded: true
  contentHash: string
}

/** 按一次扫描合并，稳定标识去重；只接收授权开启后观察到的变化。 */
export function recordProjectFileChangeObservation(projectId: string, workspaceId: string, changes: ProjectWorkspaceFileChange[]): ProjectFileChangeObservation | null {
  const policy = getProjectFileChangePolicy(projectId, workspaceId)
  if (!policy || !changes.length) return null
  const observedAt = changes[0]!.observedAt
  if (!Number.isSafeInteger(observedAt) || observedAt <= policy.enabledAt || changes.some(item => item.observedAt !== observedAt)) return null
  if (changes.some(item => typeof item.path !== 'string' || !item.path || item.path.length > 1000 || !['added', 'modified', 'deleted', 'renamed'].includes(item.kind) || (item.previousPath !== undefined && (typeof item.previousPath !== 'string' || item.previousPath.length > 1000)))) return null
  const selected = changes.slice(0, 20)
  const identity = { projectId, workspaceId, policyRevision: policy.revision, observedAt }
  const id = createHash('sha256').update(JSON.stringify(identity)).digest('hex')
  const content = { ...identity, changes: selected, retainedChanges: changes.length, historyBounded: true as const }
  const contentHash = createHash('sha256').update(JSON.stringify(content)).digest('hex')
  const observation: ProjectFileChangeObservation = { id, ...content, contentHash }
  const database = getProjectDb()
  const payload = JSON.stringify(observation)
  database.prepare('INSERT OR IGNORE INTO project_file_change_observations (id, project_id, workspace_id, policy_revision, observed_at, payload) VALUES (?, ?, ?, ?, ?, ?)').run(id, projectId, workspaceId, policy.revision, observedAt, payload)
  const stored = database.prepare('SELECT payload FROM project_file_change_observations WHERE id = ?').get(id) as { payload: string } | undefined
  if (!stored || stored.payload !== payload) throw new Error('同一文件变化批次的内容不一致，拒绝继续处理')
  return observation
}

/** 关闭、解绑或重新授权后旧观察不再允许用于新模型请求。 */
export function getAuthorizedProjectFileChangeObservation(projectId: string, id: string): ProjectFileChangeObservation | null {
  const row = getProjectDb().prepare('SELECT payload FROM project_file_change_observations WHERE project_id = ? AND id = ?').get(projectId, id) as { payload: string } | undefined
  if (!row) return null
  const value = JSON.parse(row.payload) as ProjectFileChangeObservation
  const policy = getProjectFileChangePolicy(projectId, value.workspaceId)
  const { id: actualId, contentHash, ...content } = value
  const identity = { projectId: value.projectId, workspaceId: value.workspaceId, policyRevision: value.policyRevision, observedAt: value.observedAt }
  if (!policy || policy.revision !== value.policyRevision || value.projectId !== projectId || actualId !== id || createHash('sha256').update(JSON.stringify(identity)).digest('hex') !== id || createHash('sha256').update(JSON.stringify(content)).digest('hex') !== contentHash) return null
  return value
}

/** 从本地快照恢复观察，重复扫描或重启时由稳定身份去重。 */
export async function reconcileProjectFileChangeObservations(workspaceId: string, root: string): Promise<void> {
  const bindings = listWorkspaceProjectBindings(workspaceId).filter(binding => getProjectFileChangePolicy(binding.projectId, workspaceId))
  if (!bindings.length) return
  const snapshot = await readProjectFileChanges(workspaceId, root, 1000)
  const batches = new Map<number, ProjectWorkspaceFileChange[]>()
  for (const event of snapshot.changes.slice().reverse()) {
    const batch = batches.get(event.observedAt) ?? []
    batch.push(event)
    batches.set(event.observedAt, batch)
  }
  for (const binding of bindings) {
    for (const batch of batches.values()) {
      try {
        const observation = recordProjectFileChangeObservation(binding.projectId, workspaceId, batch)
        if (observation) await enqueueOwnerFileObservation(observation)
      }
      catch (error) { console.warn('[项目变化观察] 批次不一致，保留原观察并跳过:', error) }
    }
  }
}

/** 只写系统来源观察；实际请求仍经过 Owner 的管理许可与预算门槛。 */
async function enqueueOwnerFileObservation(observation: ProjectFileChangeObservation): Promise<void> {
  if (!getAuthorizedProjectFileChangeObservation(observation.projectId, observation.id)) return
  const management = await import('./project-owner-management-store')
  const goals = await import('./project-owner-goal-service')
  const manager = management.getOwnerManager(observation.projectId)
  const goal = goals.getProjectOwnerGoalDraft(observation.projectId)
  if (!manager || manager.status !== 'active' || !goal) return
  const { handleOwnerFollowUpFile } = await import('./project-owner-followups')
  if (await handleOwnerFollowUpFile(observation.projectId, observation.id)) return
  const { resumeOwnerAwaitedFile } = await import('./project-owner-awaited-file')
  if (await resumeOwnerAwaitedFile(observation.projectId, observation.id)) return
  getProjectDb().transaction(() => {
    if (!getAuthorizedProjectFileChangeObservation(observation.projectId, observation.id)) return
    const eventId = `file-change:${observation.id}`
    // 同一批事实一旦交接就保持原目标版本，恢复扫描不能重新派发。
    if (getProjectDb().prepare(`SELECT 1 FROM project_owner_management_messages WHERE project_id=? AND
      (event_id=? OR (json_extract(payload, '$.kind')='answer' AND json_extract(payload, '$.fileChangeObservationId')=?))`)
      .get(observation.projectId, eventId, observation.id)) return
    management.recordOwnerConversationMessage({ projectId: observation.projectId, eventId, role: 'assistant', kind: 'file_change_observation', fileChangeObservationId: observation.id, goalRevision: goal.revision, content: `工作区有文件变化：记录了 ${observation.retainedChanges} 条观察，最多提供前 ${observation.changes.length} 条供分析；历史记录有数量上限。` })
  })()
}

/** Owner 目标建立后补齐之前已获授权但尚无管理主体的观察。 */
export async function reconcileProjectFileChangeObservationsForProject(projectId: string): Promise<void> {
  for (const binding of listProjectWorkspaceBindings(projectId)) {
    if (!getProjectFileChangePolicy(projectId, binding.workspaceId)) continue
    const workspace = getAgentWorkspace(binding.workspaceId)
    if (workspace?.rootPath) await reconcileProjectFileChangeObservations(workspace.id, workspace.rootPath)
  }
}
