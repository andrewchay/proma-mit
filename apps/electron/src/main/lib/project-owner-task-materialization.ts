/** 同库暂停材料化；没有grant、费用、工具或执行授权。 */
import { randomUUID } from 'node:crypto'
import type { OwnerTaskMaterializationInput, OwnerTaskMaterializationPreview, OwnerTaskMaterializationRecord, OwnerTaskMaterializationView, OwnerTaskProjection, OwnerTaskStepLink, ProjectOwnerGoalSubject, ProjectOwnerPlanStep } from '@gravitas/shared'
import type { Task } from './project-types'
import * as store from './project-sqlite-store'
import { assertLocalActorEnabled } from './project-owner-local-actor'
import { readOwnerTextRevisionSiblingHashes } from './project-owner-plan-service'
import { isCompletedStatus } from './task-status-logic'
import { getOwnerExecutionPreparation, listOwnerExecutionPreparationHistory } from './project-owner-execution-preparation'
import { assertOwnerExecutionBoundaryIdle } from './project-owner-execution-preparation-evidence'
import { withPilotPolicySnapshot, getPilotPolicy } from './project-pilot-policy'
import { buildOwnerExecutionSource, ownerExecutionHash, parseOwnerExecutionSubject } from './project-owner-execution-source'
import { accumulateRetainedCandidates, resolveRetainedStepReuse } from './project-owner-retained-step-reuse'
import { readLatestAcceptedArtifact } from './project-owner-accepted-artifact'
import { ownerRetainedCheckIssue } from './project-owner-final-checks'
import { ownerStepCriteria } from './project-owner-step-criteria'

import { subjectKey, failMaterialization as fail, readOwnerMaterializationHistory as readHistory,
  ownerTaskSpecificationHash, parseOwnerTaskMaterializationInput, getOwnerTaskMaterializationRecord,
  listOwnerTaskMaterializationHistory } from './project-owner-materialization-history'
export { ownerTaskSpecificationHash, parseOwnerTaskMaterializationInput, getOwnerTaskMaterializationRecord,
  listOwnerTaskMaterializationHistory } from './project-owner-materialization-history'

function edgesFor(taskId: string, projectId: string) {
  return store.listTaskDependencies(projectId).filter(edge => edge.taskId === taskId || edge.dependsOnTaskId === taskId)
}
export function getOwnerTaskMaterialization(rawSubject: unknown, renewalExpiresAt?: number): OwnerTaskMaterializationView {
  const subject = parseOwnerExecutionSubject(rawSubject), history = readHistory(subject.projectId), record = history.filter(item => item.taskId === subject.taskId).at(-1) ?? null
  if (renewalExpiresAt !== undefined && !Number.isSafeInteger(renewalExpiresAt)) fail('续期期限无效')
  if (!store.getProject(subject.projectId) || (subject.taskId && store.getTask(subject.taskId)?.projectId !== subject.projectId)) fail('目标主体不存在')
  const view: OwnerTaskMaterializationView = { revision: history.at(-1)?.revision ?? 0, materialization: record, status: record ? 'needs_revalidation' : 'none', blockers: record ? ['任务已暂停落地，执行准备需要重新验证；没有运行许可'] : [] }
  if (!record) return view
  try {
    const policy = getPilotPolicy(subject.projectId), reference = policy?.ownerExecutionPreparation, revalidation = policy?.ownerExecutionRevalidation
    let effectiveRenewalExpiresAt = renewalExpiresAt
    const original = listOwnerExecutionPreparationHistory(subject).find(item => item.id === record.input.expectedPreparationId)
    if (!original || ownerExecutionHash(original) !== ownerExecutionHash(record.preview.preparation) || policy?.state !== 'paused') fail('原Owner准备证据或策略引用已损坏/修订')
    if (revalidation) {
      // 分支(b)：policy已升级v2引用；材料化视图仍保持needs_revalidation并显式标注，不回退(a)也不伪装current。
      if (revalidation.materializationId !== record.id || revalidation.materializationIntegrityHash !== record.integrityHash) fail('v2重验证引用与当前材料化记录不匹配')
      const row = store.getProjectDb().prepare('SELECT payload, integrity_hash FROM project_owner_execution_revalidations WHERE id=? AND project_id=?').get(revalidation.id, subject.projectId) as { payload: string; integrity_hash: string } | undefined
      const parsed = row ? JSON.parse(row.payload) as { purpose?: string; stage?: string; input?: { renewalExpiresAt?: number }; source?: { originalPreparation?: unknown; budget?: { expiresAt?: number } } } : null
      if (!row || row.integrity_hash !== revalidation.integrityHash || parsed?.purpose !== 'owner_business_execution_revalidation' || parsed?.stage !== 'paused_task_links' || JSON.stringify(parsed?.source?.originalPreparation) !== JSON.stringify({ id: original.id, revision: original.revision, integrityHash: original.integrityHash, policyRevision: original.policyRevision })) fail('v2重验证证据悬空或损坏，请保留原件核查')
      if (parsed.input?.renewalExpiresAt !== undefined && parsed.input.renewalExpiresAt !== parsed.source?.budget?.expiresAt) fail('v2续期期限与冻结预算不一致')
      effectiveRenewalExpiresAt ??= parsed.input?.renewalExpiresAt
    } else if (policy.revision !== record.input.expectedPolicyRevision || reference?.id !== original.id || reference.revision !== original.revision || reference.integrityHash !== original.integrityHash || reference.purpose !== 'owner_business_execution_preparation') {
      fail('原Owner准备证据或策略引用已损坏/修订')
    }
    if (revalidation) view.blockers = [`已被v2重新验证冻结真实任务（${revalidation.id.slice(0,8)}…）；仍不是执行许可`, ...view.blockers]
    const frozen = record.preview.preparation, effectiveInput = effectiveRenewalExpiresAt === undefined ? frozen.input : { ...frozen.input, expiresAt: effectiveRenewalExpiresAt }, current = buildOwnerExecutionSource(subject, effectiveInput)
    // 自己合法更新目标Task导致原AO05自然stale；只在此读取诊断中识别该已冻结差异，绝不改旧source或授予许可。
    // 显式续期可把当前渠道与Owner绑定写入新再验证；续期服务随后独立核对身份及其余来源，旧记录不修改。
    const comparable = effectiveRenewalExpiresAt === undefined ? current : { ...current, channelHash: frozen.source.channelHash, ownerBindingProvenance: frozen.source.ownerBindingProvenance,
      ...(current.employeeRuntimes ? { employeeRuntimes: current.employeeRuntimes.map((runtime, index) => ({ ...runtime, channelHash: frozen.source.employeeRuntimes?.[index]?.channelHash ?? runtime.channelHash })) } : {}) }
    if (ownerExecutionHash({ ...comparable, ...(subject.taskId ? { targetTaskHash: frozen.source.targetTaskHash } : {}) }) !== ownerExecutionHash(frozen.source)) fail('目标、计划、人员或资料来源已变化')
    for (const link of record.links) {
      const task = store.getTask(link.taskId)
      const statusRemainsInScope = task && (task.status === 'paused' || isCompletedStatus(task.status, store.listTaskStatuses(subject.projectId)))
      if (!task || task.projectId !== subject.projectId || task.ownerStepLinkId !== link.id || !statusRemainsInScope || ownerTaskSpecificationHash(task) !== link.taskSpecificationHash || ownerExecutionHash(edgesFor(task.id, subject.projectId).map(({ id, taskId, dependsOnTaskId, type }) => ({ id, taskId, dependsOnTaskId, type })).sort((a,b) => a.id.localeCompare(b.id))) !== ownerExecutionHash(link.dependencies.slice().sort((a,b) => a.id.localeCompare(b.id)))) fail('权威任务或依赖已变化，不能沿用关联')
    }
    return view
  } catch (error) { return { ...view, status: 'stale', blockers: [error instanceof Error ? error.message : 'Owner来源无法核验', ...view.blockers] } }
}
/** 供重验证模块反查；沿用readHistory同一套完整性/orphan口径，不另造两套校验。 */
/**
 * 从本主体历次旧材料化里找出「已验收且规格未变」的步骤。
 *
 * 只读：不写库、不改旧记录。旧任务与旧 link 原样保留，
 * 新批次据此跳过这些步骤，避免重复派工与重复计费。
 *
 * 复用必须建立在**可核验的验收证据**上，而不是任务状态：
 * 只看 completed 会把「人工标记完成」也当成已验收。
 *
 * 必须累积**所有**历史批次而不是只看最近一次：连续两次恢复时，
 * 第一次恢复的记录只含当时失败的步骤，只看它会让更早已验收的步骤重新派工。
 *
 * 但累积不能只做「有验收就覆盖」：同一 stepKey 的新任务若**没有**通过验收
 * （重做失败、被拒、证据损坏），它已经取代了旧任务，旧候选必须一并失效，
 * 否则会用一份已被替换的旧成果去跳过本该重做的步骤。
 *
 * 任一环节无法核验时该步骤不可复用——宁可重做，也不接受来源不明的复用。
 */
function resolveRetainedSteps(
  subject: ProjectOwnerGoalSubject,
  selectedSteps: ReadonlyArray<ProjectOwnerPlanStep & { developmentScopeHash?: string }>,
  /** 本次材料化所依据的目标版本；旧批次的目标版本不同说明用户明确改了要求。 */
  currentGoalRevision: number,
  staged: ReturnType<typeof ownerStepCriteria>['staged'],
  partitionedMarkdown: boolean,
  feedbackStepKey?: string,
): OwnerTaskMaterializationPreview['retainedSteps'] {
  // 只在同一目标版本内谈复用。用户改了目标就代表要不同的东西，
  // 即便新计划的步骤文本与旧的一致，旧成果也不该被当作已满足新目标——
  // 否则「改目标」会变成静默空操作：重新规划、确认、然后材料化时全部复用旧成果。
  const priorRecords = readHistory(subject.projectId)
    .filter(record => record.taskId === subject.taskId && record.preview.preparation.source.goalRevision === currentGoalRevision)
  if (!priorRecords.length) return []
  // 每个批次产出该批的步骤出现；「是否通过验收」交给累积函数统一裁决，
  // 避免这里再写一遍「失败要不要回退」的规则。
  const artifactsByTask = new Map<string, string>()
  const batches = priorRecords.map((record) => record.links.map((link) => {
    const task = store.getTask(link.taskId)
    // 任务与旧 link 绑定被破坏时，这一批的该步骤无法追溯；按未验收处理。
    const bound = Boolean(task) && task!.projectId === subject.projectId && task!.ownerStepLinkId === link.id
    // 证据链先于状态：没有 accepted 决定与已核验成果，completed 也不构成复用依据。
    const accepted = bound ? readLatestAcceptedArtifact(subject.projectId, link.taskId) : null
    const valid = Boolean(accepted) && accepted!.stepLinkId === link.id
    if (valid) artifactsByTask.set(link.taskId, accepted!.artifactHash)
    return {
      taskId: link.taskId,
      stepKey: link.stepKey,
      accepted: valid,
      title: link.projection.title,
      outcome: link.projection.outcome,
      acceptanceCriteria: link.projection.acceptanceCriteria,
      roleKey: link.projection.roleKey,
      ...(link.projection.deliveryKind ? { deliveryKind: link.projection.deliveryKind } : {}),
      ...(link.projection.developmentScope ? { developmentScopeHash: ownerExecutionHash(link.projection.developmentScope) } : {}),
    }
  }))
  const candidates = accumulateRetainedCandidates(batches)
  if (!candidates.length) return []
  const reuse = resolveRetainedStepReuse(
    selectedSteps.map(step => ({
      key: step.key, title: step.title, outcome: step.outcome,
      acceptanceCriteria: step.acceptanceCriteria, roleKey: step.roleKey,
      ...(step.deliveryKind ? { deliveryKind: step.deliveryKind } : {}),
      ...(step.developmentScopeHash ? { developmentScopeHash: step.developmentScopeHash } : {}),
    })),
    candidates,
  ).reuse
  const reusable = reuse.filter(step => step.stepKey !== feedbackStepKey)
  const reusedKeys = new Set(reusable.map(step => step.stepKey))
  // 即使验收文字没改，只要上游文件重做，最终浏览器回执就不能复用。
  const needsNewIntegration = staged && [...staged.scopes.keys()].some(key => !reusedKeys.has(key))
  if (partitionedMarkdown) {
    // 上游有新版本时，不能沿用依赖旧版本的逐项核对结果。
    let removed: boolean
    do {
      removed = false
      for (const step of selectedSteps) {
        if (reusedKeys.has(step.key) && step.dependencies.some(key => !reusedKeys.has(key))) {
          reusedKeys.delete(step.key)
          removed = true
        }
      }
    } while (removed)
  }
  const byStepKey = new Map(candidates.map(candidate => [candidate.stepKey, candidate]))
  return reusable.filter(({ stepKey }) => reusedKeys.has(stepKey) && (!needsNewIntegration || stepKey !== staged?.finalKey)).map(({ stepKey }) => {
    const candidate = byStepKey.get(stepKey)!
    // 记录谁依赖它：这些下游步骤启动时要把该成果作为上游交接带入。
    const dependedOnBy = selectedSteps.filter(step => step.dependencies.includes(stepKey)).map(step => step.key)
    // 成果哈希来自该任务通过验收时的记录；累积阶段已保证只有验收成立的任务会留下。
    return { stepKey, taskId: candidate.taskId, artifactHash: artifactsByTask.get(candidate.taskId)!, dependedOnBy }
  })
}

function currentPreview(subject: ProjectOwnerGoalSubject, input: OwnerTaskMaterializationInput): OwnerTaskMaterializationPreview {
  assertLocalActorEnabled()
  const history = readHistory(subject.projectId)
  if ((history.at(-1)?.revision ?? 0) !== input.expectedMaterializationRevision) fail('材料化版本已更新')
  const priorRecords = history.filter(record => record.taskId === subject.taskId)
  const view = getOwnerExecutionPreparation(subject), preparation = view.preparation
  if (!preparation || view.status !== 'current' || preparation.id !== input.expectedPreparationId || preparation.revision !== input.expectedPreparationRevision || preparation.integrityHash !== input.expectedPreparationHash || preparation.policyRevision !== input.expectedPolicyRevision) fail('准备或目标已更新，请重新预览')
  assertOwnerExecutionBoundaryIdle(subject.projectId)
  const currentPolicy = getPilotPolicy(subject.projectId)
  if (currentPolicy?.state !== 'paused' || currentPolicy.ownerExecutionPreparation?.purpose !== 'owner_business_execution_preparation') fail('必须为原Owner暂停准备策略')
  const source = preparation.source
  if (priorRecords.some(record => record.preview.preparation.source.planFingerprint === source.planFingerprint)) fail('相同计划已材料化，不能重复创建')
  for (const record of priorRecords) for (const link of record.links) {
    const task = store.getTask(link.taskId)
    if (!task || task.projectId !== subject.projectId || task.ownerStepLinkId !== link.id) fail('旧材料化任务或标记缺失/损坏，保留历史，不补造')
  }
  const selectedSteps = source.plan.proposal.steps.filter(step => source.selectedStepKeys.includes(step.key))
  if (selectedSteps.length !== source.selectedStepKeys.length) fail('冻结步骤缺失')
  const { staged, markdownScopes, stepScopes, projectedCriteria, trace } = ownerStepCriteria(
    selectedSteps, source.developmentScope, source.plan.proposal.criteriaTrace)
  // 混合批次接替：已验收且规格未变的步骤不再进入新批次。
  // 若原样重建，「A 已验收、B 失败」的恢复会给 A 建一个全新的可派发任务并再次计费。
  const retainedSteps = resolveRetainedSteps(subject, selectedSteps.map(step => {
    const scope = stepScopes?.get(step.key) ?? source.developmentScope
    return { ...step, acceptanceCriteria: projectedCriteria.get(step.key)!,
      ...(scope && step.deliveryKind !== 'text' ? { developmentScopeHash: ownerExecutionHash(scope) } : {}) }
  }), source.goalRevision, staged, Boolean(markdownScopes), source.plan.proposal.deliveryFeedbackAssessment?.stepKey) ?? []
  for (const retained of retainedSteps) {
    const issue = ownerRetainedCheckIssue(retained.stepKey, trace)
    if (issue) fail(issue)
  }
  for (const [stepKey, artifactHash] of readOwnerTextRevisionSiblingHashes(source.plan)) {
    if (!retainedSteps.some(step => step.stepKey === stepKey && step.artifactHash === artifactHash)) {
      fail('修订要保留的原文本成果版本已漂移，未重新派工。请在原交付中核对后继续。')
    }
  }
  const retainedKeys = new Set(retainedSteps.map(step => step.stepKey))
  const steps = selectedSteps.filter(step => !retainedKeys.has(step.key))
  if (!steps.length) fail('所选步骤的成果均已验收，没有需要重做的步骤；请直接交付或调整方案')
  let target: Task | null = null
  if (subject.taskId) {
    if (steps.length !== 1 || steps[0]!.dependencies.length) fail('单任务首片仅支持无步骤依赖的一步，不自动拆子任务或合并')
    target = priorRecords.length ? null : store.getTask(subject.taskId)
    if (!priorRecords.length && (!target || !['pending', 'paused'].includes(target.status) || target.parentId || store.getProjectDb().prepare('SELECT id FROM tasks WHERE id=? AND controlled_preparation_id IS NOT NULL').get(target.id) || store.hasOwnerPlanningTaskEvidence(target.id) || store.hasOwnerBusinessTaskEvidence(target.id) || store.listAgentExecutionsByEntity('task', target.id).length || store.listExecutionSubTasks(target.id).length || store.listTasks(subject.projectId, { includeSubTasks: true }).some(task => task.parentId === target!.id) || edgesFor(target.id, subject.projectId).length)) fail('目标已有执行、用途、层级或依赖，不能自动接管')
    if (!priorRecords.length && target) {
      const control = store.getProjectDb().prepare('SELECT id FROM controlled_task_preparations WHERE task_id=? LIMIT 1').get(target.id)
      const chain = store.getProjectDb().prepare('SELECT payload FROM project_chain_revisions WHERE project_id=? ORDER BY revision DESC LIMIT 1').get(subject.projectId) as { payload: string } | undefined
      if (control || (chain && JSON.stringify(JSON.parse(chain.payload)).includes(JSON.stringify(target.id)))) fail('目标已有受控准备或交付/协作证据，须原流程重确认')
    }
  }
  const projections: OwnerTaskProjection[] = steps.map(step => {
    const stepExecutor = source.roleAssignments?.find((assignment) => assignment.roleKey === step.roleKey)?.employee ?? source.executor
    const criteria = projectedCriteria.get(step.key)!
    const developmentScope = stepScopes?.get(step.key) ?? source.developmentScope
    return { stepKey: step.key, ...(target ? { targetTaskId: target.id } : {}), title: target?.title ?? step.title, description: target?.description ?? `${step.outcome}\n\n验收标准：\n${criteria.map(item => `- ${item}`).join('\n')}`, roleKey: step.roleKey, ...(step.deliveryKind ? { deliveryKind: step.deliveryKind } : {}), outcome: step.outcome, acceptanceCriteria: criteria, dependencies: step.dependencies.filter(key => !retainedKeys.has(key)), assignee: { userId: `agent-${stepExecutor.id}`, displayName: stepExecutor.name }, workspaceId: source.workspaceId, ...(developmentScope && step.deliveryKind !== 'text' ? { developmentScope } : {}), ...(target ? { clearAssigneeMemberId: true as const, previous: { status: target.status, assignee: target.assignee, assigneeMemberId: target.assigneeMemberId, workspaceId: target.workspaceId, developmentScope: target.developmentScope } } : {}) }
  })
  const body = { ...subject, input, preparation, projections, ...(target ? { targetTaskHash: ownerExecutionHash(target), targetDependenciesHash: ownerExecutionHash(edgesFor(target.id, subject.projectId)) } : {}), ...(retainedSteps.length ? { retainedSteps } : {}) }
  return { ...body, previewFingerprint: ownerExecutionHash(body) }
}
export function previewOwnerTaskMaterialization(rawSubject: unknown, rawInput: unknown): OwnerTaskMaterializationPreview {
  return currentPreview(parseOwnerExecutionSubject(rawSubject), parseOwnerTaskMaterializationInput(rawInput))
}
export function materializeOwnerTasks(rawSubject: unknown, rawInput: unknown, fingerprint: unknown): OwnerTaskMaterializationRecord {
  const subject = parseOwnerExecutionSubject(rawSubject), input = parseOwnerTaskMaterializationInput(rawInput), database = store.getProjectDb()
  assertLocalActorEnabled()
  if (database.isTransactionActive()) fail('拒绝未提交外层事务')
  if (typeof fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(fingerprint)) fail('预览摘要无效')
  const inputHash = ownerExecutionHash({ subject, input }), history = readHistory(subject.projectId), prior = history.find(item => item.input.requestId === input.requestId)
  if (prior) {
    if (prior.inputHash !== inputHash || prior.preview.previewFingerprint !== fingerprint) fail('请求ID已用于不同输入或预览')
    // 读取历史幂等结果不沿用其许可，缺失/漂移的实体不能补造。
    for (const link of prior.links) if (!store.getTask(link.taskId) || store.getTask(link.taskId)?.ownerStepLinkId !== link.id) fail('已提交权威任务缺失或标记损坏，保留原件，不补造')
    return prior
  }
  return withPilotPolicySnapshot(subject.projectId, input.expectedPolicyRevision, () => {
    let saved: OwnerTaskMaterializationRecord | null = null
    database.transaction(() => {
    const preview = currentPreview(subject, input)
    if (preview.previewFingerprint !== fingerprint) fail('旧预览已更新')
    const id = randomUUID(), links: OwnerTaskStepLink[] = preview.projections.map(projection => ({ id: randomUUID(), materializationId: id, projectId: subject.projectId, subjectKey: subjectKey(subject), planFingerprint: preview.preparation.source.planFingerprint, stepKey: projection.stepKey, taskId: projection.targetTaskId ?? randomUUID(), kind: projection.targetTaskId ? 'existing_target' : 'created', projection, taskSpecificationHash: 'pending', dependencies: [], integrityHash: 'pending' }))
    const staged: OwnerTaskMaterializationRecord = { ...subject, schemaVersion: 1, purpose: 'owner_business_task_materialization', id, revision: input.expectedMaterializationRevision + 1, actor: 'local-user', savedAt: Date.now(), stage: 'paused_materialized_needs_revalidation', input, inputHash, preview, links, previousIntegrityHash: history.at(-1)?.integrityHash ?? null, integrityHash: 'pending' }
    database.prepare('INSERT INTO project_owner_task_materializations(id,project_id,subject_key,target_task_id,revision,request_id,input_hash,payload,integrity_hash) VALUES(?,?,?,?,?,?,?,?,?)').run(id,subject.projectId,subjectKey(subject),subject.taskId ?? null,staged.revision,input.requestId,inputHash,JSON.stringify(staged),'pending')
    for (const link of links) database.prepare('INSERT INTO project_owner_task_step_links(id,materialization_id,project_id,subject_key,plan_fingerprint,step_key,task_id,payload,integrity_hash) VALUES(?,?,?,?,?,?,?,?,?)').run(link.id,id,subject.projectId,link.subjectKey,link.planFingerprint,link.stepKey,link.taskId,JSON.stringify(link),'pending')
    store.withOwnerTaskMaterializationBuild(id, () => {
    for (const link of links) store.materializePausedOwnerTask(link.id)
    for (const link of links) for (const key of link.projection.dependencies) {
      const upstream = links.find(item => item.stepKey === key)
      if (!upstream) fail('依赖不在本次闭包')
      store.materializeOwnerTaskDependency(link.id, upstream.id)
    }
    })
    for (const link of links) {
      const task = store.getTask(link.taskId)!
      link.taskSpecificationHash = ownerTaskSpecificationHash(task)
      link.dependencies = edgesFor(task.id,subject.projectId).map(({ id, taskId, dependsOnTaskId, type }) => ({ id, taskId, dependsOnTaskId, type }))
      const { integrityHash: _hash, ...body } = link
      link.integrityHash = ownerExecutionHash(body)
      database.prepare('UPDATE project_owner_task_step_links SET payload=?,integrity_hash=? WHERE id=?').run(JSON.stringify(link),link.integrityHash,link.id)
    }
    const { integrityHash: _hash, ...body } = staged
    staged.integrityHash = ownerExecutionHash(body)
    database.prepare('UPDATE project_owner_task_materializations SET payload=?,integrity_hash=? WHERE id=?').run(JSON.stringify(staged),staged.integrityHash,id)
    store.recordProjectActivity({ projectId: subject.projectId, entityType: 'task', entityId: links[0]!.taskId, action: 'updated', summary: 'Owner步骤已落为暂停任务，尚无执行许可', actor: 'local-user', payload: { materializationId: id, taskIds: links.map(link => link.taskId) } })
    saved = readHistory(subject.projectId).at(-1)!
    })()
    if (!saved) fail('事务未保存结果')
    return saved
  })
}
