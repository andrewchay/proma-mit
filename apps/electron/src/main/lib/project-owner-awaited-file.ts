import { getAgentWorkspace } from './agent-workspace-manager'
import type { OwnerManagementQuestion } from '@gravitas/shared'
import { getProjectFileChangePolicy } from './project-file-change-policy'
import { getAuthorizedProjectFileChangeObservation } from './project-file-change-observations'
import { getProjectOwnerGoalDraft } from './project-owner-goal-service'
import { getOwnerManagementDelegation } from './project-owner-management-delegation'
import { answerOwnerManagementQuestion, listOwnerManagementQuestions } from './project-owner-management-questions'
import { getOwnerManager } from './project-owner-management-store'
import { ownerAwaitedFilePath, withOwnerImportedFiles } from './project-owner-message-files'
import { getOwnerRuntimeBinding } from './project-owner-runtime-binding'
import { getProject, getProjectDb } from './project-sqlite-store'

function findOwnerFileWait(projectId: string, openQuestions?: readonly OwnerManagementQuestion[]) {
  const goal = getProjectOwnerGoalDraft(projectId)
  const path = goal && ownerAwaitedFilePath(goal.goal.objective, goal.goal.constraints)
  if (!goal || !path) return null
  const projectOpen = () => {
    const project = getProject(projectId)
    return Boolean(project && project.archivedAt == null && !['completed', 'cancelled'].includes(project.status))
  }
  if (!projectOpen()) return null
  const binding = getOwnerRuntimeBinding(projectId)
  const manager = getOwnerManager(projectId)
  if (!binding || manager?.status !== 'active' || !getProjectFileChangePolicy(projectId, binding.workspaceId)) return null
  const root = getAgentWorkspace(binding.workspaceId)?.rootPath
  if (!root) return null
  const currentAuthorization = getOwnerManagementDelegation(projectId)
  if (currentAuthorization.state !== 'active' || !currentAuthorization.delegation?.autonomousExecution) return null
  const delegationId = currentAuthorization.delegation.id
  const currentQuestion = () => listOwnerManagementQuestions(projectId).findLast(question => !question.taskId && question.state === 'open')
  const question = openQuestions ? openQuestions.findLast(question => !question.taskId && question.state === 'open') : currentQuestion()
  const item = question?.questions[0]
  // 没有唯一关联时保留人工澄清。文件名不代表满足其他业务决定。
  if (!question || question.taskId || question.goalRevision !== goal.revision || question.questions.length !== 1
    || item?.reasonType !== 'missing_information' || !item.question.includes(path)) return null
  return { path, goal, binding, manager, root, delegationId, question, item, currentQuestion, projectOpen }
}

export function readOwnerAwaitedFileWait(projectId: string, questions: readonly OwnerManagementQuestion[]) {
  try {
    const current = findOwnerFileWait(projectId, questions)
    return current ? { questionId: current.question.id, path: current.path } : undefined
  } catch {
    // 状态查询出错时继续展示原问题与手动答复入口。
    return undefined
  }
}

/** 来自受权工作区的确切文件，只能解除同目标的单个缺料问题。 */
export async function resumeOwnerAwaitedFile(projectId: string, observationId?: string): Promise<boolean> {
  const wait = findOwnerFileWait(projectId)
  if (!wait) return false
  const { path, goal, binding, manager, root, delegationId, question, item, currentQuestion, projectOpen } = wait
  const candidates = observationId ? [{ id: observationId }] : getProjectDb().prepare(
    'SELECT id FROM project_file_change_observations WHERE project_id=? AND workspace_id=? AND observed_at>=? ORDER BY observed_at DESC LIMIT 24',
  ).all(projectId, binding.workspaceId, goal.savedAt) as Array<{ id: string }>
  const relevant = (id: string) => {
    const observation = getAuthorizedProjectFileChangeObservation(projectId, id)
    return Boolean(observation && observation.workspaceId === binding.workspaceId && observation.observedAt >= goal.savedAt
      && observation.changes.some(change => change.path === path && ['added', 'modified', 'renamed'].includes(change.kind)))
  }
  const event = candidates.find(candidate => relevant(candidate.id))
  if (!event) return false
  try {
    return await withOwnerImportedFiles(manager.conversationId, { referenced: { root, path } }, files => {
      const authorization = getOwnerManagementDelegation(projectId)
      if (!relevant(event.id) || getOwnerManager(projectId)?.status !== 'active' || !projectOpen()
        || getOwnerRuntimeBinding(projectId)?.revision !== binding.revision
        || getAgentWorkspace(binding.workspaceId)?.rootPath !== root
        || authorization.state !== 'active' || authorization.delegation?.id !== delegationId
        || currentQuestion()?.id !== question.id
        || !files.files.some(file => file.excerpts.length)) return { result: false, retained: false }
      answerOwnerManagementQuestion({
        projectId, questionId: question.id, requestId: 'observed-file:' + event.id,
        expectedGoalRevision: question.goalRevision, expectedContextFingerprint: question.contextFingerprint,
        answers: { [item.key]: '' },
      }, { ...files, questionKey: item.key, observationId: event.id })
      return { result: true, retained: true }
    })
  } catch {
    // 文件仍在写、已移走或来源/授权发生竞争时，保留原问题以便重查或由用户直接附文件。
    return false
  }
}
