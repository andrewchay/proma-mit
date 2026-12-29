import type { OwnerTaskMaterializationInput, OwnerTaskMaterializationRecord, ProjectOwnerGoalSubject } from '@gravitas/shared'
import type { Task } from './project-types'
import * as store from './project-sqlite-store'
import { OwnerExecutionPreparationConflictError, ownerExecutionHash, ownerExecutionObject, parseOwnerExecutionSubject } from './project-owner-execution-input'

export const subjectKey = (subject: ProjectOwnerGoalSubject) => subject.taskId ? `task:${subject.taskId}` : 'project'
export function failMaterialization(message: string): never {
  if (/已更新|版本|已漂移|请求ID|旧预览/.test(message)) throw new OwnerExecutionPreparationConflictError(`Owner任务材料化：${message}`)
  throw new Error(`Owner任务材料化：${message}`)
}
export function parseOwnerTaskMaterializationInput(raw: unknown): OwnerTaskMaterializationInput {
  const value = ownerExecutionObject(raw, ['requestId', 'expectedMaterializationRevision', 'expectedPreparationId', 'expectedPreparationRevision', 'expectedPreparationHash', 'expectedPolicyRevision'])
  for (const key of ['requestId', 'expectedPreparationId'] as const) if (typeof value[key] !== 'string' || !value[key].trim() || value[key].length > 200) failMaterialization('请求或准备ID无效')
  if (typeof value.expectedPreparationHash !== 'string' || !/^[a-f0-9]{64}$/.test(value.expectedPreparationHash)) failMaterialization('准备摘要无效')
  for (const key of ['expectedMaterializationRevision', 'expectedPreparationRevision', 'expectedPolicyRevision'] as const) if (!Number.isSafeInteger(value[key]) || Number(value[key]) < (key === 'expectedMaterializationRevision' ? 0 : 1)) failMaterialization('版本无效')
  return value as unknown as OwnerTaskMaterializationInput
}
export function ownerTaskSpecificationHash(task: Task): string {
  // 排序/时间戳不是范围；身份、内容、权限与标记才是权威业务规格。
  return ownerExecutionHash({ id: task.id, projectId: task.projectId, parentId: task.parentId, title: task.title, description: task.description, assignee: task.assignee, assigneeMemberId: task.assigneeMemberId, workspaceId: task.workspaceId, developmentScope: task.developmentScope, permissionRequests: task.permissionRequests, tokenBudget: task.tokenBudget, priority: task.priority, startDate: task.startDate, dueDate: task.dueDate, createdByUserId: task.createdByUserId, ownerStepLinkId: task.ownerStepLinkId, controlledPreparationId: task.controlledPreparationId })
}
export function readOwnerMaterializationHistory(projectId: string): OwnerTaskMaterializationRecord[] {
  const database = store.getProjectDb()
  const rows = database.prepare('SELECT * FROM project_owner_task_materializations WHERE project_id=? ORDER BY revision').all(projectId) as Array<{ id: string; project_id: string; subject_key: string; target_task_id: string | null; revision: number; request_id: string; input_hash: string; payload: string; integrity_hash: string }>
  const orphan = database.prepare('SELECT l.id FROM project_owner_task_step_links l LEFT JOIN project_owner_task_materializations h ON h.id=l.materialization_id WHERE l.project_id=? AND (h.id IS NULL OR h.project_id != l.project_id) LIMIT 1').get(projectId)
  const markerOrphan = database.prepare('SELECT t.id FROM tasks t LEFT JOIN project_owner_task_step_links l ON l.id=t.owner_step_link_id WHERE t.project_id=? AND t.owner_step_link_id IS NOT NULL AND (l.id IS NULL OR l.task_id != t.id OR l.project_id != t.project_id) LIMIT 1').get(projectId)
  if (orphan || markerOrphan) failMaterialization('存在悬空关联/marker，请保留原件核查，不降为none或创建新mapping')
  let previous: string | null = null
  return rows.map((row, index) => {
    try {
      const value = ownerExecutionObject(JSON.parse(row.payload), ['schemaVersion', 'purpose', 'id', 'projectId', 'taskId', 'revision', 'actor', 'savedAt', 'stage', 'input', 'inputHash', 'preview', 'links', 'previousIntegrityHash', 'integrityHash'])
      const record = value as unknown as OwnerTaskMaterializationRecord, { integrityHash, ...body } = record
      const subject = parseOwnerExecutionSubject({ projectId: record.projectId, ...(record.taskId ? { taskId: record.taskId } : {}) }), input = parseOwnerTaskMaterializationInput(record.input)
      if (record.schemaVersion !== 1 || record.purpose !== 'owner_business_task_materialization' || record.stage !== 'paused_materialized_needs_revalidation' || record.actor !== 'local-user' || !Number.isSafeInteger(record.savedAt) || row.id !== record.id || row.project_id !== projectId || record.projectId !== projectId || row.target_task_id !== (record.taskId ?? null) || row.subject_key !== subjectKey(subject) || record.revision !== index + 1 || row.revision !== record.revision || input.expectedMaterializationRevision !== index || input.requestId !== row.request_id || row.input_hash !== record.inputHash || record.inputHash !== ownerExecutionHash({ subject, input }) || record.previousIntegrityHash !== previous || integrityHash !== row.integrity_hash || integrityHash !== ownerExecutionHash(body) || !Array.isArray(record.links) || !record.links.length) failMaterialization('历史完整性损坏')
      const { previewFingerprint, ...previewBody } = record.preview
      if (ownerExecutionHash(previewBody) !== previewFingerprint || ownerExecutionHash(record.preview.input) !== ownerExecutionHash(input) || record.preview.projectId !== projectId || record.preview.taskId !== record.taskId || record.preview.preparation.id !== input.expectedPreparationId || record.preview.preparation.integrityHash !== input.expectedPreparationHash || record.preview.preparation.revision !== input.expectedPreparationRevision || record.preview.preparation.policyRevision !== input.expectedPolicyRevision) failMaterialization('预览与来源身份不匹配')
      const indexed = database.prepare('SELECT * FROM project_owner_task_step_links WHERE materialization_id=?').all(record.id) as Array<{ id: string; project_id: string; task_id: string; subject_key: string; plan_fingerprint: string; step_key: string; payload: string; integrity_hash: string }>
      // 关联必须与投影一一对应；混合批次接替时 selectedStepKeys 会大于 projections
      // （已验收步骤被复用在旧批次里），因此这里比对 projections，并另行校验复用清单。
      if (indexed.length !== record.links.length || new Set(record.links.map(link => link.taskId)).size !== record.links.length || new Set(record.links.map(link => link.stepKey)).size !== record.links.length || ownerExecutionHash(record.links.map(link => link.stepKey).sort()) !== ownerExecutionHash(record.preview.projections.map(item => item.stepKey).sort())) failMaterialization('步骤与权威关联数量不符')
      const retained = record.preview.retainedSteps ?? []
      if (ownerExecutionHash([...record.links.map(link => link.stepKey), ...retained.map(item => item.stepKey)].sort()) !== ownerExecutionHash(record.preview.preparation.source.selectedStepKeys.slice().sort())) failMaterialization('复用步骤与所选范围不符')
      for (const link of record.links) {
        const actual = indexed.find(item => item.id === link.id), { integrityHash: linkHash, ...linkBody } = link
        if (!actual || actual.project_id !== projectId || actual.subject_key !== row.subject_key || actual.task_id !== link.taskId || actual.step_key !== link.stepKey || actual.plan_fingerprint !== record.preview.preparation.source.planFingerprint || link.materializationId !== record.id || link.projectId !== projectId || link.subjectKey !== row.subject_key || link.planFingerprint !== actual.plan_fingerprint || linkHash !== ownerExecutionHash(linkBody) || actual.integrity_hash !== linkHash || ownerExecutionHash(JSON.parse(actual.payload)) !== ownerExecutionHash(link) || ownerExecutionHash(link.projection) !== ownerExecutionHash(record.preview.projections.find(item => item.stepKey === link.stepKey))) failMaterialization('关联证据损坏，不补造任务')
      }
      previous = integrityHash
      return record
    } catch { return failMaterialization('历史/关联无效，请保留原件核查，不降级或重新创建') }
  })
}
export function listOwnerTaskMaterializationHistory(rawSubject: unknown): OwnerTaskMaterializationRecord[] {
  const subject = parseOwnerExecutionSubject(rawSubject)
  return readOwnerMaterializationHistory(subject.projectId).filter(item => item.taskId === subject.taskId)
}
export function getOwnerTaskMaterializationRecord(projectId: string, id: string): OwnerTaskMaterializationRecord {
  const record = readOwnerMaterializationHistory(projectId).find(item => item.id === id)
  if (!record || record.projectId !== projectId) failMaterialization('材料化记录不存在或不属于当前项目')
  return record
}
