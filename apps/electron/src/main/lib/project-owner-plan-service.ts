import { sourceVersionChanges } from '../../types/owner-source-impact'
import { ownerAwaitedFilePath, parseOwnerFileSources } from './project-owner-message-files'
import { readOwnerGoalFileSources, recordOwnerManagementPlanConfirmed } from './project-owner-management-store'
/** Owner计划附属版本：只保存/确认内容，不产生任务、执行、授权或模型调用。 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { readCatalog } from './knowledge-catalog-service'
import { parseOwnerPlanningKnowledgeSources } from './project-owner-planning-knowledge'
import { getAgentWorkspace } from './agent-workspace-manager'
import type {
  OwnerPlanningLink, ProjectOwnerDeliveryContext, ProjectOwnerGoalDraft, ProjectOwnerPlanDraft, ProjectOwnerPlanningContext,
  ProjectOwnerPlanSources, ProjectOwnerRoleAdvice,
} from '@gravitas/shared'
import { getWorkflowIdentityDirectoryPath } from './config-paths'
import { getProjectOwnerGoalDraft, listProjectOwnerGoalHistory } from './project-owner-goal-service'
import { assertOwnerRevisionCriterion, parseProjectOwnerPlanProposal } from './project-owner-planning'
import { locateOwnerCode } from './project-owner-code-locator'
import { getProjectOwnerRoleAdviceCatalog } from './project-owner-role-catalog'
import { getOwnerPlanningRunOutcome, getOwnerPlanningRunReceipt, getRecoveredOwnerPlanSource, isRecoverableOwnerBoundRevisionReceipt, isRecoverableOwnerConversationPlanReceipt, isRecoverableOwnerInitialPlanReceipt, isRetryableOwnerBoundRevisionReceipt, OWNER_BOUND_REVISION_SUPERSEDED, verifyGeneratedOwnerPlan } from './project-owner-planning-run-service'
import { OwnerPlanningSourceChangedError, readOwnerPlanningSnapshot, resolveOwnerPlanningTask, type OwnerPlanningSnapshot } from './project-owner-planning-source'
import { ownerPlanResponseRequestsUserConfirmation, parseProjectOwnerPlanningResponse, usesOwnerRevisionTrace, usesOwnerRosterGrounding, usesOwnerFixedBudgetGrounding, usesOwnerBrowserVerificationRouting, usesOwnerSourceInspectionRouting, usesSingleTextReviewFolding } from './project-owner-planning-protocol'
import { getProject, getProjectDb, getTask } from './project-sqlite-store'
import { hasProjectWorkspaceBinding } from './project-workspace-bindings'
import { listOwnerExecutionCommands } from './project-owner-execution-command'

export class ProjectOwnerPlanConflictError extends Error {
  constructor() { super('目标或计划来源已更新，请加载最新版本并比较后重试'); this.name = 'ProjectOwnerPlanConflictError' }
}
interface PlanRow { revision: number; payload: string }

function record(input: unknown, fields: readonly string[]): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)
    || (Object.getPrototypeOf(input) !== Object.prototype && Object.getPrototypeOf(input) !== null)) throw new Error('Owner 计划必须是 JSON 对象')
  if (Object.keys(input).some((key) => !fields.includes(key))) throw new Error('Owner 计划存在未知字段')
  return input as Record<string, unknown>
}
function text(input: unknown, label: string, max = 2000, allowEmpty = false): string {
  if (typeof input !== 'string') throw new Error(`Owner ${label}必须是字符串`)
  if (!allowEmpty && !input.trim()) throw new Error(`Owner ${label}不能为空`)
  if (input.length > max) throw new Error(`Owner ${label}超过长度上限（最多 ${max} 字符，当前 ${input.length} 字符）`)
  return input
}
function positive(input: unknown): number {
  if (typeof input !== 'number' || !Number.isSafeInteger(input) || input < 1) throw new Error('Owner 计划版本无效')
  return input
}
function digest(input: unknown): string {
  if (typeof input !== 'string' || !/^[a-f0-9]{64}$/.test(input)) throw new Error('Owner 计划来源指纹无效')
  return input
}
function codePath(input: unknown): string {
  const path = text(input, '代码路径', 1000)
  if (path.startsWith('/') || path.includes('\\') || path.split('/').some(part => !part || part === '.' || part === '..')) throw new Error('Owner代码路径必须是工作区内相对路径')
  return path
}
function subjectKey(taskId?: string): string { return taskId === undefined ? 'project' : `task:${taskId}` }
function fingerprint(goal: ProjectOwnerGoalDraft, sources: ProjectOwnerPlanSources): string {
  return createHash('sha256').update(JSON.stringify({ goalRevision: goal.revision, goal: goal.goal, sources })).digest('hex')
}
function planFingerprint(plan: Pick<ProjectOwnerPlanDraft, 'planVersion' | 'goalRevision' | 'contextFingerprint' | 'proposal'>): string {
  return createHash('sha256').update(JSON.stringify({ planVersion: plan.planVersion, goalRevision: plan.goalRevision,
    contextFingerprint: plan.contextFingerprint, proposal: plan.proposal })).digest('hex')
}
function requireGoal(projectId: string, taskId?: string): ProjectOwnerGoalDraft {
  const goal = getProjectOwnerGoalDraft(projectId, taskId)
  if (!goal) throw new Error('请先保存 Owner 目标草案')
  return goal
}

function getCodeSearchWorkspace(projectId: string): { id: string; rootPath: string } {
  const rows = getProjectDb().prepare('SELECT revision, payload FROM project_owner_runtime_revisions WHERE project_id = ? ORDER BY revision').all(projectId) as { revision: number; payload: string }[]
  if (!rows.length || rows.some((row, index) => row.revision !== index + 1)) throw new Error('代码资料读取需要完整有效的Owner工作区绑定')
  const raw = JSON.parse(rows.at(-1)!.payload) as Record<string, unknown>
  const allowed = ['schemaVersion', 'projectId', 'revision', 'ownerRole', 'ownerName', 'carrierId', 'workspaceId', 'channelId', 'modelId', 'runtime', 'carrierFingerprint', 'carrierConfigurationFingerprint', 'actor', 'savedAt', 'changeReason']
  if (!raw || Object.keys(raw).some(key => !allowed.includes(key)) || raw.schemaVersion !== 1 || raw.projectId !== projectId || raw.revision !== rows.length
    || raw.ownerRole !== 'project_owner' || !['local-user', 'system:owner-manager'].includes(String(raw.actor)) || raw.runtime !== 'ai-sdk'
    || typeof raw.carrierId !== 'string' || typeof raw.workspaceId !== 'string' || !raw.workspaceId.trim()
    || typeof raw.channelId !== 'string' || typeof raw.modelId !== 'string'
    || typeof raw.carrierFingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(raw.carrierFingerprint)
    || (raw.carrierConfigurationFingerprint !== undefined && (typeof raw.carrierConfigurationFingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(raw.carrierConfigurationFingerprint)))) throw new Error('代码资料读取的Owner工作区绑定无效')
  if (!hasProjectWorkspaceBinding(projectId, raw.workspaceId)) throw new Error('代码资料读取的工作区已不再绑定此项目')
  const workspace = getAgentWorkspace(raw.workspaceId)
  if (!workspace?.rootPath) throw new Error('代码资料读取需要已绑定本地项目目录的工作区')
  return { id: workspace.id, rootPath: workspace.rootPath }
}

function getOwnerDeliverySources(projectId: string, taskId: string | undefined, goal: ProjectOwnerGoalDraft): ProjectOwnerDeliveryContext[] | undefined {
  if (!taskId) return undefined
  const feedback = goal.goal.constraints.flatMap((constraint) => {
    const match = /^Owner交付修改意见（命令 ([A-Za-z0-9_-]{1,128})）：([\s\S]{1,1800})$/.exec(constraint)
    if (constraint.startsWith('Owner交付修改意见') && !match) throw new Error('Owner交付修改意见标记格式损坏，拒绝忽略命令来源')
    return match ? [{ commandId: match[1]!, feedback: match[2]!.trim() }] : []
  })
  if (!feedback.length) return undefined
  if (new Set(feedback.map(item => item.commandId)).size !== feedback.length) throw new Error('Owner交付修改意见重复关联同一命令，拒绝歧义规划')
  const commands = listOwnerExecutionCommands({ projectId, taskId })
  return feedback.map(({ commandId, feedback: comment }) => {
    const command = commands.find((item) => item.commandId === commandId)
    if (!command || command.taskId !== taskId) throw new Error('交付修改意见关联的Owner命令已缺失或不属于当前任务')
    const review = command.technicalReview
    return {
      commandId: command.commandId, grantId: command.grantId, taskId: command.taskId, role: command.role,
      priorAuthorization: command.grantAuthorization,
      reworkOrdinal: command.reworkOrdinal, state: command.state, acceptanceCriteria: command.acceptanceCriteria,
      ...(command.executionResultSummary ? { executionResultSummary: command.executionResultSummary } : {}),
      ...(review ? { technicalReview: { verdict: review.verdict, summary: review.summary, criteria: review.criteria,
        findings: review.findings, blockerReason: review.blockerReason } } : {}), feedback: comment,
    }
  })
}

/** 只读取当前目标、项目/任务元信息与岗位摘要；任务目标须明确开启源码资料权限才检索文件。 */
export function getProjectOwnerPlanningContext(projectId: string, taskId?: string): ProjectOwnerPlanningContext {
  const goal = requireGoal(projectId, taskId)
  const project = getProject(projectId)!
  const task = taskId === undefined ? undefined : getTask(taskId)!
  const codeWorkspace = goal.goal.codeSourceAccess === 'bound_workspace' ? getCodeSearchWorkspace(projectId) : null
  const delivery = getOwnerDeliverySources(projectId, taskId, goal)
  const catalog = readCatalog()
  const boundBases = new Set(catalog.bindings.filter(binding => binding.projectId === projectId).map(binding => binding.knowledgeBaseId))
  const sourceIds = new Set(catalog.knowledgeBases.filter(base => base.enabled && boundBases.has(base.id)).flatMap(base => base.sourceIds))
  const availableSources = catalog.sources.filter(source => source.enabled && sourceIds.has(source.id))
    .map(source => ({ id: source.id, name: source.name })).sort((left, right) => left.id.localeCompare(right.id))
  const knowledgeSources = availableSources.length ? parseOwnerPlanningKnowledgeSources(availableSources) : undefined
  const goalFiles = readOwnerGoalFileSources(goal)
  const awaitedFile = ownerAwaitedFilePath(goal.goal.objective, goal.goal.constraints)
  const sources: ProjectOwnerPlanSources = {
    project: { id: project.id, title: text(project.title, '项目标题'), description: text(project.description, '项目说明', 12000, true) },
    ...(task === undefined ? {} : { task: { id: task.id, projectId: task.projectId, title: text(task.title, '任务标题'), description: text(task.description, '任务说明', 12000, true) } }),
    roles: getProjectOwnerRoleAdviceCatalog(),
    ...(knowledgeSources ? { knowledgeSources } : {}),
    ...(codeWorkspace ? {
      code: locateOwnerCode(codeWorkspace.rootPath, [goal.goal.objective, ...goal.goal.constraints, ...goal.goal.acceptanceCriteria,
        project.title, project.description, ...(task ? [task.title, task.description] : [])].filter(Boolean).join('\n'), codeWorkspace.id),
    } : {}),
    ...(delivery ? { delivery } : {}),
    ...(goalFiles.length ? { goalFiles } : {}),
    ...(awaitedFile ? { awaitedFile } : {}),
  }
  return { goal, sources, fingerprint: fingerprint(goal, sources) }
}

function parseSources(input: unknown, projectId: string, taskId?: string): ProjectOwnerPlanSources {
  const value = record(input, ['project', 'task', 'roles', 'knowledgeSources', 'code', 'delivery', 'goalFiles', 'awaitedFile'])
  const p = record(value.project, ['id', 'title', 'description'])
  if (p.id !== projectId) throw new Error('Owner 计划项目来源不匹配')
  const project = { id: projectId, title: text(p.title, '项目标题'), description: text(p.description, '项目说明', 12000, true) }
  let task: ProjectOwnerPlanSources['task']
  if (taskId === undefined) {
    if (value.task !== undefined) throw new Error('Owner 项目计划夹带任务来源')
  } else {
    const t = record(value.task, ['id', 'projectId', 'title', 'description'])
    if (t.id !== taskId || t.projectId !== projectId) throw new Error('Owner 计划任务来源不匹配')
    task = { id: taskId, projectId, title: text(t.title, '任务标题'), description: text(t.description, '任务说明', 12000, true) }
  }
  if (!Array.isArray(value.roles) || value.roles.length < 1 || value.roles.length > 64) throw new Error('Owner 计划岗位来源无效')
  const roles: ProjectOwnerRoleAdvice[] = value.roles.map((inputRole) => {
    const role = record(inputRole, ['key', 'name', 'version', 'sourceSha256', 'rulesSha256'])
    const version = text(role.version, '岗位版本', 100)
    if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Owner 岗位版本无效')
    return { key: text(role.key, '岗位键', 200), name: text(role.name, '岗位名称', 200), version,
      sourceSha256: digest(role.sourceSha256), rulesSha256: digest(role.rulesSha256) }
  })
  if (new Set(roles.map((role) => role.key)).size !== roles.length) throw new Error('Owner 计划岗位来源重复')
  const knowledgeSources = parseOwnerPlanningKnowledgeSources(value.knowledgeSources)
  let code: ProjectOwnerPlanSources['code']
  if (value.code !== undefined) {
    const source = record(value.code, ['workspaceId', 'rootFingerprint', 'filesScanned', 'truncated', 'files'])
    if (!Number.isSafeInteger(source.filesScanned) || (source.filesScanned as number) < 0 || (source.filesScanned as number) > 4000 || typeof source.truncated !== 'boolean' || !Array.isArray(source.files) || source.files.length > 12) throw new Error('Owner 代码定位快照无效')
    code = {
      workspaceId: text(source.workspaceId, '代码工作区', 128), rootFingerprint: digest(source.rootFingerprint), filesScanned: source.filesScanned as number, truncated: source.truncated,
      files: source.files.map(item => {
        const file = record(item, ['path', 'sha256', 'matchedTerms', 'excerpts'])
        if (!Array.isArray(file.matchedTerms) || file.matchedTerms.length < 1 || file.matchedTerms.length > 64 || !Array.isArray(file.excerpts) || file.excerpts.length > 2) throw new Error('Owner 代码定位文件证据无效')
        const excerpts = file.excerpts.map(valueExcerpt => {
          const excerpt = record(valueExcerpt, ['path', 'line', 'text'])
          if (excerpt.path !== file.path || !Number.isSafeInteger(excerpt.line) || (excerpt.line as number) < 1) throw new Error('Owner 代码定位片段身份无效')
          return { path: codePath(excerpt.path), line: excerpt.line as number, text: text(excerpt.text, '代码片段', 700) }
        })
        const path = codePath(file.path)
        return { path, sha256: digest(file.sha256), matchedTerms: file.matchedTerms.map(term => text(term, '匹配词', 100)), excerpts }
      }),
    }
    if (new Set(code.files.map(file => file.path)).size !== code.files.length) throw new Error('Owner 代码定位文件重复')
  }
  let delivery: ProjectOwnerDeliveryContext[] | undefined
  if (value.delivery !== undefined) {
    if (taskId === undefined || !Array.isArray(value.delivery) || value.delivery.length < 1 || value.delivery.length > 32) throw new Error('Owner交付反馈来源无效')
    delivery = value.delivery.map((item) => {
      const source = record(item, ['commandId', 'grantId', 'priorAuthorization', 'taskId', 'role', 'reworkOrdinal', 'state', 'acceptanceCriteria', 'executionResultSummary', 'technicalReview', 'feedback'])
      if (source.taskId !== taskId || (source.role !== 'executor' && source.role !== 'reviewer') || !Number.isSafeInteger(source.reworkOrdinal) || Number(source.reworkOrdinal) < 0
        || !Array.isArray(source.acceptanceCriteria) || source.acceptanceCriteria.length > 64) throw new Error('Owner交付反馈来源与当前任务不匹配')
      const commandId = text(source.commandId, '交付命令', 128), grantId = text(source.grantId, '交付授权', 128)
      if (!/^[A-Za-z0-9_-]+$/.test(commandId) || !/^[A-Za-z0-9_-]+$/.test(grantId)) throw new Error('Owner交付命令或授权身份无效')
      const prior = record(source.priorAuthorization, ['grantState', 'dispatchMode', 'maxCostMicros', 'maxRuns', 'maxRework', 'expiresAt', 'roleBudgetCaps'])
      if (!['active', 'paused', 'needs_reconcile', 'archived'].includes(String(prior.grantState)) || !['manual', 'autonomous'].includes(String(prior.dispatchMode))
        || !Number.isSafeInteger(prior.maxCostMicros) || Number(prior.maxCostMicros) <= 0 || !Number.isSafeInteger(prior.maxRuns) || Number(prior.maxRuns) <= 0
        || !Number.isSafeInteger(prior.maxRework) || Number(prior.maxRework) < 0 || !Number.isSafeInteger(prior.expiresAt)
        || !Array.isArray(prior.roleBudgetCaps) || prior.roleBudgetCaps.length > 64) throw new Error('Owner交付原授权快照无效')
      const roleBudgetCaps = prior.roleBudgetCaps.map(item => {
        const cap = record(item, ['roleKey', 'maxCostMicros'])
        if (!Number.isSafeInteger(cap.maxCostMicros) || Number(cap.maxCostMicros) <= 0 || Number(cap.maxCostMicros) > Number(prior.maxCostMicros)) throw new Error('Owner交付原岗位预算上限无效')
        return { roleKey: text(cap.roleKey, '原授权岗位键', 200), maxCostMicros: Number(cap.maxCostMicros) }
      })
      if (new Set(roleBudgetCaps.map(cap => cap.roleKey)).size !== roleBudgetCaps.length) throw new Error('Owner交付原授权岗位重复')
      const priorAuthorization: ProjectOwnerDeliveryContext['priorAuthorization'] = { grantState: prior.grantState as ProjectOwnerDeliveryContext['priorAuthorization']['grantState'],
        dispatchMode: prior.dispatchMode as ProjectOwnerDeliveryContext['priorAuthorization']['dispatchMode'], maxCostMicros: Number(prior.maxCostMicros),
        maxRuns: Number(prior.maxRuns), maxRework: Number(prior.maxRework), expiresAt: Number(prior.expiresAt), roleBudgetCaps }
      const acceptanceCriteria = source.acceptanceCriteria.map((criterion) => text(criterion, '冻结验收标准', 2000))
      const executionResultSummary = source.executionResultSummary === undefined ? undefined : text(source.executionResultSummary, '执行回报', 32000)
      const feedback = text(source.feedback, '交付修改意见', 1800)
      let technicalReview: ProjectOwnerDeliveryContext['technicalReview']
      if (source.technicalReview !== undefined) {
        const review = record(source.technicalReview, ['verdict', 'summary', 'criteria', 'findings', 'blockerReason'])
        if (!['approved', 'changes_requested', 'blocked'].includes(String(review.verdict)) || !Array.isArray(review.criteria) || review.criteria.length > 64
          || !Array.isArray(review.findings) || review.findings.length > 64 || !(review.blockerReason === null || typeof review.blockerReason === 'string')) throw new Error('Owner交付技术评审来源无效')
        const criteria = review.criteria.map((item) => {
          const criterion = record(item, ['criterion', 'status', 'evidence'])
          if (!['met', 'not_met', 'not_verified'].includes(String(criterion.status))) throw new Error('Owner交付评审标准状态无效')
          return { criterion: text(criterion.criterion, '评审标准', 2000), status: criterion.status as 'met' | 'not_met' | 'not_verified', evidence: text(criterion.evidence, '评审证据', 4000) }
        })
        const findings = review.findings.map((item) => {
          const finding = record(item, ['severity', 'description', 'requestedChange'])
          if (!['low', 'medium', 'high'].includes(String(finding.severity))) throw new Error('Owner交付评审发现级别无效')
          return { severity: finding.severity as 'low' | 'medium' | 'high', description: text(finding.description, '评审发现', 4000), requestedChange: text(finding.requestedChange, '评审要求变更', 4000) }
        })
        technicalReview = { verdict: review.verdict as 'approved' | 'changes_requested' | 'blocked', summary: text(review.summary, '技术评审摘要', 8000), criteria, findings,
          blockerReason: review.blockerReason === null ? null : text(review.blockerReason, '评审阻塞原因', 4000) }
      }
      return { commandId, grantId, taskId, role: source.role, priorAuthorization, reworkOrdinal: Number(source.reworkOrdinal), state: text(source.state, '命令状态', 40), acceptanceCriteria,
        ...(executionResultSummary ? { executionResultSummary } : {}), ...(technicalReview ? { technicalReview } : {}), feedback }
    })
    if (new Set(delivery.map((item) => item.commandId)).size !== delivery.length) throw new Error('Owner交付反馈命令重复')
  }
  return { project, ...(task === undefined ? {} : { task }), roles, ...(knowledgeSources ? { knowledgeSources } : {}), ...(code === undefined ? {} : { code }), ...(delivery ? { delivery } : {}),
    ...(value.goalFiles === undefined ? {} : { goalFiles: parseOwnerFileSources(value.goalFiles) }),
    ...(value.awaitedFile === undefined ? {} : { awaitedFile: codePath(value.awaitedFile) }) }
}

/** 历史按冻结的合法目标/岗位来源解析，角色升级只使当前计划失效，不重写历史。 */
function parseRow(row: PlanRow, projectId: string, taskId: string | undefined, goals: ProjectOwnerGoalDraft[]): ProjectOwnerPlanDraft {
  try {
    const value = record(JSON.parse(row.payload), ['schemaVersion', 'projectId', 'taskId', 'revision', 'planVersion', 'goalRevision', 'goalVersion', 'state', 'actor', 'origin', 'savedAt', 'changeReason', 'contextFingerprint', 'planFingerprint', 'sources', 'proposal', 'sourceRun'])
    if (value.schemaVersion !== 1 || value.projectId !== projectId || value.taskId !== taskId
      || value.revision !== row.revision || (value.state !== 'proposed' && value.state !== 'confirmed')
      || !((value.origin === 'manual' && (value.actor === 'local-user' || (value.state === 'confirmed' && value.actor === 'system:owner-manager')) && value.sourceRun === undefined)
        || (value.origin === 'generated' && (value.state === 'proposed' ? value.actor === 'system:owner-planner' : ['local-user', 'system:owner-manager'].includes(String(value.actor))) && value.sourceRun !== undefined))) throw new Error('计划元信息无效')
    const revision = positive(row.revision)
    const planVersion = positive(value.planVersion)
    if (planVersion > revision) throw new Error('计划版本超过修订')
    const goalRevision = positive(value.goalRevision)
    const goalVersion = positive(value.goalVersion)
    const goal = goals.find((item) => item.revision === goalRevision && item.goal.goalVersion === goalVersion)
    if (!goal) throw new Error('绑定的历史目标不存在')
    const sources = parseSources(value.sources, projectId, taskId)
    if ((goal.goal.codeSourceAccess === 'bound_workspace') !== Boolean(sources.code)) throw new Error('计划中的代码资料授权与冻结来源不一致')
    const contextFingerprint = digest(value.contextFingerprint)
    if (contextFingerprint !== fingerprint(goal, sources)) throw new Error('计划来源指纹不匹配')
    const rawProposal = record(value.proposal, ['projectId', 'taskId', 'goalVersion', 'mode', 'summary', 'assumptions', 'risks', 'steps', 'deliveryChangeAssessment', 'deliveryFeedbackAssessment', 'criteriaTrace'])
    if (value.origin === 'manual' && rawProposal.deliveryFeedbackAssessment !== undefined) throw new Error('手动计划不能伪造Owner成果反馈评估')
    if (rawProposal.mode !== 'proposal_only') throw new Error('计划夹带执行模式')
    const { mode: _mode, ...proposalInput } = rawProposal
    const proposal = parseProjectOwnerPlanProposal(proposalInput, goal.goal, sources.roles.map((role) => role.key),
      sources.code?.files ?? [], false, sources.delivery ?? [], undefined, false, false, sources.goalFiles)
    const contentFingerprint = digest(value.planFingerprint)
    if (contentFingerprint !== planFingerprint({ planVersion, goalRevision, contextFingerprint, proposal })) throw new Error('计划内容指纹不匹配')
    let sourceRun: ProjectOwnerPlanDraft['sourceRun']
    if (value.origin === 'generated') { const proof = record(value.sourceRun, ['receiptId', 'executionId', 'responseHash']); sourceRun = { receiptId: digest(proof.receiptId), executionId: text(proof.executionId, 'Run身份', 128), responseHash: digest(proof.responseHash) }; verifyGeneratedOwnerPlan(sourceRun, proposal, goalRevision, contextFingerprint) }
    return { schemaVersion: 1, projectId, ...(taskId === undefined ? {} : { taskId }), revision, planVersion,
      goalRevision, goalVersion, state: value.state, actor: value.actor as ProjectOwnerPlanDraft['actor'], origin: value.origin as ProjectOwnerPlanDraft['origin'], ...(sourceRun ? { sourceRun } : {}), savedAt: positive(value.savedAt),
      changeReason: text(value.changeReason, '变更原因'), contextFingerprint, planFingerprint: contentFingerprint, sources, proposal }
  } catch { throw new Error('Owner 计划记录格式无效，请保留数据库并核查') }
}
function currentRow(projectId: string, taskId?: string): PlanRow | undefined {
  return getProjectDb().prepare(`SELECT revision, payload FROM project_owner_plan_revisions
    WHERE project_id = ? AND subject_key = ? ORDER BY revision DESC LIMIT 1`).get(projectId, subjectKey(taskId)) as PlanRow | undefined
}
function readStoredHistory(projectId: string, taskId?: string): ProjectOwnerPlanDraft[] {
  const goals = listProjectOwnerGoalHistory(projectId, taskId)
  const rows = getProjectDb().prepare(`SELECT revision, payload FROM project_owner_plan_revisions
    WHERE project_id = ? AND subject_key = ? ORDER BY revision ASC`).all(projectId, subjectKey(taskId)) as PlanRow[]
  const plans = rows.map((row) => parseRow(row, projectId, taskId, goals))
  for (const [index, plan] of plans.entries()) {
    const previous = plans[index - 1]
    let valid = plan.revision === index + 1
    if (!previous) valid &&= plan.planVersion === 1 && plan.state === 'proposed'
    else if (plan.planVersion === previous.planVersion) {
      const content = (item: ProjectOwnerPlanDraft) => {
        const { revision: _revision, state: _state, savedAt: _time, actor: _actor, ...snapshot } = item
        return JSON.stringify(snapshot)
      }
      valid &&= previous.state === 'proposed' && plan.state === 'confirmed' && content(plan) === content(previous)
    } else {
      valid &&= plan.planVersion === previous.planVersion + 1 && plan.state === 'proposed'
        && plan.goalRevision >= previous.goalRevision
        && (plan.contextFingerprint !== previous.contextFingerprint || JSON.stringify(plan.proposal) !== JSON.stringify(previous.proposal) || plan.sourceRun?.receiptId !== previous.sourceRun?.receiptId)
    }
    if (!valid) throw new Error('Owner 计划历史转换无效，请保留数据库并核查')
  }
  return plans
}
function readCurrent(context: ProjectOwnerPlanningContext): ProjectOwnerPlanDraft | null {
  const { projectId, taskId } = context.goal.goal
  const plan = readStoredHistory(projectId, taskId).at(-1)
  if (!plan) return null
  return context.fingerprint === plan.contextFingerprint ? plan : { ...plan, state: 'stale' }
}
export function getProjectOwnerPlanDraft(projectId: string, taskId?: string): ProjectOwnerPlanDraft | null {
  const goal = getProjectOwnerGoalDraft(projectId, taskId)
  if (!goal) {
    if (currentRow(projectId, taskId)) throw new Error('Owner 计划缺少关联目标，请保留数据库并核查')
    return null
  }
  return readCurrent(getProjectOwnerPlanningContext(projectId, taskId))
}
export function listProjectOwnerPlanHistory(projectId: string, taskId?: string): ProjectOwnerPlanDraft[] {
  return readStoredHistory(projectId, taskId)
}

/** 缺目录沿现有本机默认身份；存在但损坏/重复/停用不得回退成启用。 */
export function assertLocalActorEnabled(): void {
  let input: unknown
  try { input = JSON.parse(readFileSync(getWorkflowIdentityDirectoryPath(), 'utf8')) }
  catch (cause) {
    if (cause instanceof Error && 'code' in cause && cause.code === 'ENOENT') return
    throw new Error('本机身份目录不可读，请核查后重试')
  }
  if (!input || typeof input !== 'object' || !('users' in input) || !Array.isArray(input.users)) throw new Error('本机身份目录格式无效')
  const ids = new Set<string>()
  let enabled = false
  for (const user of input.users) {
    if (!user || typeof user !== 'object' || typeof user.id !== 'string' || !user.id.trim()
      || typeof user.enabled !== 'boolean' || ids.has(user.id)) throw new Error('本机身份目录格式无效')
    ids.add(user.id)
    if (user.id === 'local-user') enabled = user.enabled
  }
  if (!enabled) throw new Error('本机操作人未启用')
}
function checkVersions(context: ProjectOwnerPlanningContext, current: ProjectOwnerPlanDraft | null, goalRevision: number, revision: number): void {
  if (!Number.isSafeInteger(goalRevision) || goalRevision < 1 || !Number.isSafeInteger(revision) || revision < 0) throw new Error('Owner 计划修订参数无效')
  if (context.goal.revision !== goalRevision || (current?.revision ?? 0) !== revision) throw new ProjectOwnerPlanConflictError()
}
function append(plan: ProjectOwnerPlanDraft): void {
  positive(plan.revision); positive(plan.planVersion)
  getProjectDb().prepare(`INSERT INTO project_owner_plan_revisions (project_id, subject_key, revision, payload)
    VALUES (?, ?, ?, ?)`).run(plan.projectId, subjectKey(plan.taskId), plan.revision, JSON.stringify(plan))
}

/** 驱动transaction契约不返回回调值，事务外只在成功提交后交付结果。 */
function planTransaction(operation: () => ProjectOwnerPlanDraft): ProjectOwnerPlanDraft {
  let result: ProjectOwnerPlanDraft | undefined
  const db = getProjectDb()
  if (db.isTransactionActive()) result = operation()
  else db.transaction(() => { result = operation() })()
  if (!result) throw new Error('Owner 计划保存失败')
  return result
}

export function saveProjectOwnerPlanDraft(projectId: string, expectedGoalRevision: number, expectedRevision: number, input: unknown, taskId?: string): ProjectOwnerPlanDraft {
  return planTransaction(() => {
    const context = getProjectOwnerPlanningContext(projectId, taskId)
    const current = readCurrent(context)
    checkVersions(context, current, expectedGoalRevision, expectedRevision)
    assertLocalActorEnabled()
    const value = record(input, ['expectedContextFingerprint', 'summary', 'assumptions', 'risks', 'steps', 'deliveryChangeAssessment', 'criteriaTrace', 'changeReason'])
    if (digest(value.expectedContextFingerprint) !== context.fingerprint) throw new ProjectOwnerPlanConflictError()
    const changeReason = text(value.changeReason, '变更原因').trim()
    const { expectedContextFingerprint: _fingerprint, changeReason: _reason, ...proposalInput } = value
    const proposal = parseProjectOwnerPlanProposal({ ...proposalInput, projectId, ...(taskId === undefined ? {} : { taskId }), goalVersion: context.goal.goal.goalVersion },
      context.goal.goal, context.sources.roles.map((role) => role.key), context.sources.code?.files ?? [], false, context.sources.delivery ?? [],
      undefined, false, false, context.sources.goalFiles)
    assertOwnerRevisionCriterion(context.goal.revisionFeedbackCriterion, proposal)
    if (current && current.state !== 'stale' && JSON.stringify(current.proposal) === JSON.stringify(proposal)) return current
    const plan: ProjectOwnerPlanDraft = { schemaVersion: 1, projectId, ...(taskId === undefined ? {} : { taskId }), revision: expectedRevision + 1,
      planVersion: (current?.planVersion ?? 0) + 1, goalRevision: context.goal.revision, goalVersion: context.goal.goal.goalVersion,
      state: 'proposed', actor: 'local-user', origin: 'manual', savedAt: Date.now(), changeReason,
      contextFingerprint: context.fingerprint, planFingerprint: planFingerprint({ planVersion: (current?.planVersion ?? 0) + 1, goalRevision: context.goal.revision, contextFingerprint: context.fingerprint, proposal }), sources: context.sources, proposal }
    append(plan)
    return plan
  })
}

/** 内容确认与执行授权分离；提交后唤醒Owner管理判断，不直接调用模型或派工。 */
export function confirmProjectOwnerPlanDraft(projectId: string, expectedGoalRevision: number, expectedRevision: number, taskId?: string): ProjectOwnerPlanDraft {
  return confirmProjectOwnerPlanDraftAs(projectId, expectedGoalRevision, expectedRevision, taskId, 'local-user')
}

/** 已核验的研发路径缩减（只允许收窄修改路径、绑定当前委托）等同 Owner 已确认边界，不再要求重复确认。 */
function isVerifiedOwnerDevelopmentNarrowing(plan: ProjectOwnerPlanDraft): boolean {
  if (plan.proposal.deliveryFeedbackAssessment?.authorizationImpact !== 'additional_confirmation') return false
  const { getOwnerManagementDelegation } = require('./project-owner-management-delegation') as typeof import('./project-owner-management-delegation')
  const delegation = getOwnerManagementDelegation(plan.projectId, plan.taskId).delegation
  if (!delegation || delegation.autonomousWorkspaceEditVersion !== 1) return false
  const { getOwnerRuntimeBinding } = require('./project-owner-runtime-binding') as typeof import('./project-owner-runtime-binding')
  const binding = getOwnerRuntimeBinding(plan.projectId)
  if (!binding) return false
  const { readOwnerDevelopmentRevisionLimit } = require('./project-owner-development-artifact') as typeof import('./project-owner-development-artifact')
  try {
    const limit = readOwnerDevelopmentRevisionLimit(plan, binding.workspaceId, true)
    return limit?.onlyNarrowing === true && limit.delegationId === delegation.id
  } catch { return false }
}

/** 从已保存的规划回执读取只会收紧确认要求的标记。 */
export function ownerPlanRequestsUserConfirmation(plan: ProjectOwnerPlanDraft): boolean {
  const receipt = plan.sourceRun && getOwnerPlanningRunReceipt(plan.sourceRun.receiptId)
  return !!receipt && ownerPlanResponseRequestsUserConfirmation(receipt.responseText)
}

export function ownerPlanNeedsDeliveryScopeConfirmation(plan: ProjectOwnerPlanDraft): boolean {
  if (ownerPlanRequestsUserConfirmation(plan)) return true
  // 有反馈影响评估时以评估为准：within_confirmed_boundary 表示未超出已确认边界，Owner 可自主接纳。
  const assessment = plan.proposal.deliveryFeedbackAssessment
  if (assessment) {
    if (assessment.authorizationImpact === 'within_confirmed_boundary') return false
    return !isVerifiedOwnerDevelopmentNarrowing(plan)
  }
  // 无评估时仅对手动保存的草案做交付物对比：人工改成果对象须用户确认。
  // Owner 自主规划生成的方案已有目标/绑定/委托范围门禁，措辞变化不构成范围变化，不阻断续接。
  if (plan.origin !== 'manual') return false
  const previous = listProjectOwnerPlanHistory(plan.projectId, plan.taskId).findLast(item => item.state === 'confirmed')
  if (!previous) return false
  const deliverables = (draft: ProjectOwnerPlanDraft) => draft.proposal.steps.map(step =>
    JSON.stringify([step.outcome, [...step.acceptanceCriteria].sort()])).sort()
  return JSON.stringify(deliverables(plan)) !== JSON.stringify(deliverables(previous))
}

export function confirmProjectOwnerPlanDraftForOwner(projectId: string, expectedGoalRevision: number, expectedRevision: number, taskId?: string): ProjectOwnerPlanDraft {
  return confirmProjectOwnerPlanDraftAs(projectId, expectedGoalRevision, expectedRevision, taskId, 'system:owner-manager')
}

function confirmProjectOwnerPlanDraftAs(projectId: string, expectedGoalRevision: number, expectedRevision: number, taskId: string | undefined, actor: 'local-user' | 'system:owner-manager'): ProjectOwnerPlanDraft {
  return planTransaction(() => {
    const context = getProjectOwnerPlanningContext(projectId, taskId)
    const current = readCurrent(context)
    checkVersions(context, current, expectedGoalRevision, expectedRevision)
    assertLocalActorEnabled()
    if (!current) throw new Error('请先保存 Owner 计划提案')
    if (current.state === 'stale') throw new ProjectOwnerPlanConflictError()
    if (current.state === 'confirmed') { recordOwnerManagementPlanConfirmed(current); return current }
    if (actor === 'system:owner-manager' && !((current.origin === 'generated' && current.sourceRun) || (current.origin === 'manual' && current.actor === 'local-user'))) throw new Error('Owner只能接纳有可信来源的待审方案')
    if (actor === 'system:owner-manager' && ownerPlanNeedsDeliveryScopeConfirmation(current)) throw new Error('交付范围变化需要你确认')
    if (actor === 'system:owner-manager' && !isOwnerRevisionCurrentForAutomation(current)) throw new ProjectOwnerPlanConflictError()
    const confirmed: ProjectOwnerPlanDraft = { ...current, revision: current.revision + 1, state: 'confirmed', actor, savedAt: Date.now() }
    append(confirmed)
    recordOwnerManagementPlanConfirmed(confirmed)
    return confirmed
  })
}

function hasCurrentRecoveryAuthorization(projectId: string, executionId: string, frozen: OwnerPlanningSnapshot): boolean {
  const { targetTaskId, planningTaskId } = frozen.link
  const { getOwnerManagementClaim, getOwnerManagementDelegation } = require('./project-owner-management-delegation') as typeof import('./project-owner-management-delegation')
  const authorization = getOwnerManagementDelegation(projectId, targetTaskId)
  const claim = getOwnerManagementClaim(planningTaskId)
  return authorization.state === 'active' && authorization.delegation?.autonomousExecution === true
    && claim?.executionId === executionId && claim.delegationId === authorization.delegation.id
}

function hasCurrentBoundRevisionInputs(projectId: string, executionId: string, frozen: OwnerPlanningSnapshot): boolean {
  const { planningTaskId } = frozen.link
  const { hasAccountedOwnerManagementRun } = require('./project-owner-management-delegation') as typeof import('./project-owner-management-delegation')
  return hasCurrentRecoveryAuthorization(projectId, executionId, frozen) && hasAccountedOwnerManagementRun(planningTaskId, executionId)
    && hasLatestBoundRevisionInput(projectId, frozen)
}

function hasLatestOwnerConversationInput(projectId: string, frozen: OwnerPlanningSnapshot): boolean {
  const { targetTaskId, conversationMessageId } = frozen.link
  if (!conversationMessageId) return false
  const lastUser = getProjectDb().prepare(`SELECT id FROM project_owner_management_messages WHERE project_id=?
    AND json_extract(payload,'$.taskId') IS ? AND json_extract(payload,'$.role')='user' ORDER BY rowid DESC LIMIT 1`)
    .get(projectId, targetTaskId ?? null) as { id: string } | undefined
  return lastUser?.id === conversationMessageId
}

function hasLatestBoundRevisionInput(projectId: string, frozen: OwnerPlanningSnapshot): boolean {
  const feedback = frozen.context.conversation?.deliveryFeedback
  if (!feedback || frozen.context.conversation?.deliveryFeedbackBindingVersion !== 1 || !hasLatestOwnerConversationInput(projectId, frozen)) return false
  const latestDelivery = getProjectDb().prepare(`SELECT id FROM project_owner_management_messages WHERE project_id=?
    AND json_extract(payload,'$.taskId') IS ? AND json_extract(payload,'$.kind')='delivery' ORDER BY rowid DESC LIMIT 1`)
    .get(projectId, frozen.link.targetTaskId ?? null) as { id: string } | undefined
  return latestDelivery?.id === feedback.messageId
}

/** 只有明确的协议失败、已记账且仍为当前交付与意见的原请求可以补做一次规划。 */
export function getCurrentBoundRevisionRetrySource(projectId: string, executionId: string, delegationId: string): OwnerPlanningSnapshot | null {
  const outcome = getOwnerPlanningRunOutcome(executionId)
  const receipt = outcome && getOwnerPlanningRunReceipt(outcome.receiptId)
  if (!outcome || !receipt || receipt.projectId !== projectId || !isRetryableOwnerBoundRevisionReceipt(outcome, receipt)
    || getProjectDb().prepare('SELECT 1 FROM project_owner_planning_stop_requests WHERE execution_id=?').get(executionId)
    || getProjectDb().prepare("SELECT status FROM agent_executions WHERE id=? AND status='failed'").get(executionId) === undefined) return null
  const frozen = readOwnerPlanningSnapshot(receipt.planningTaskId)
  const { OWNER_BOUND_REVISION_RETRY_PREFIX } = require('./project-owner-runtime-binding') as typeof import('./project-owner-runtime-binding')
  if (!frozen || frozen.link.id !== receipt.linkId || frozen.link.planRevision < 1
    || frozen.link.requestId.startsWith(OWNER_BOUND_REVISION_RETRY_PREFIX) || !hasLatestBoundRevisionInput(projectId, frozen)) return null
  const { getOwnerManagementClaim, hasAccountedOwnerManagementRun } = require('./project-owner-management-delegation') as typeof import('./project-owner-management-delegation')
  return getOwnerManagementClaim(receipt.planningTaskId)?.delegationId === delegationId
    && hasAccountedOwnerManagementRun(receipt.planningTaskId, executionId) ? frozen : null
}

export function matchesCurrentBoundRevisionRetry(link: OwnerPlanningLink, delegationId: string): boolean {
  const { OWNER_BOUND_REVISION_RETRY_PREFIX } = require('./project-owner-runtime-binding') as typeof import('./project-owner-runtime-binding')
  if (!link.requestId.startsWith(OWNER_BOUND_REVISION_RETRY_PREFIX)) return true
  const original = getCurrentBoundRevisionRetrySource(link.projectId, link.requestId.slice(OWNER_BOUND_REVISION_RETRY_PREFIX.length), delegationId)?.link
  return Boolean(original?.conversationMessageId && original.conversationMessageId === link.conversationMessageId
    && original.targetTaskId === link.targetTaskId && original.planRevision === link.planRevision
    && original.goalRevision === link.goalRevision && original.bindingRevision === link.bindingRevision && original.contextFingerprint === link.contextFingerprint)
}

/** 从原修订回执取得未改动文本的交付身份，不能用同一步骤尚未交付的新版本替代。 */
export function readOwnerTextRevisionSiblingHashes(plan: ProjectOwnerPlanDraft): ReadonlyMap<string, string> {
  const hashes = new Map<string, string>()
  const assessment = plan.proposal.deliveryFeedbackAssessment
  if (!assessment?.stepKey || !plan.sourceRun) return hashes
  const receipt = getOwnerPlanningRunReceipt(plan.sourceRun.receiptId)
  const conversation = receipt && readOwnerPlanningSnapshot(receipt.planningTaskId)?.context.conversation
  const original = conversation?.currentPlan?.proposal
  const catalog = conversation?.deliveredArtifacts
  if (!original?.criteriaTrace?.some(item => item.stepKey === assessment.stepKey && item.verificationScope === 'own_text')
    || catalog?.messageId !== assessment.messageId) return hashes
  for (const step of original.steps) {
    if (step.key === assessment.stepKey || step.deliveryKind !== 'text'
      || !plan.proposal.steps.some(item => item.key === step.key && JSON.stringify(item) === JSON.stringify(step))) continue
    const item = catalog.items.find(item => item.stepKey === step.key && item.title === step.title)
    if (!item) throw new Error('修订需要沿用的原文本成果已缺失')
    hashes.set(step.key, item.artifactHash)
  }
  return hashes
}

/** 恢复与自动确认分属两次提交，消费恢复结果时仍须核对当前的意见、版本与原授权。 */
export function ownerInvalidatedSourceSteps(plan: ProjectOwnerPlanDraft): Set<string> {
  return new Set(ownerSourceChanges(plan).keys())
}

export function ownerSourceChanges(plan: ProjectOwnerPlanDraft): ReturnType<typeof sourceVersionChanges> {
  const steps = plan.proposal.steps
  if (!steps.some(step => step.sourceReferences?.length || step.goalFileReferences?.length)) return new Map()
  let currentCode: ProjectOwnerPlanSources['code']
  let currentGoalFiles: ProjectOwnerPlanSources['goalFiles']
  try {
    const context = getProjectOwnerPlanningContext(plan.projectId, plan.taskId)
    if (context.goal.revision === plan.goalRevision) currentCode = context.sources.code
    currentGoalFiles = context.sources.goalFiles
  } catch { /* 权限失效或资料不可读时保留原始计划，暂停受影响的步骤。 */ }
  return sourceVersionChanges(steps, plan.sources.code, currentCode, currentGoalFiles)
}

export function isOwnerRevisionCurrentForAutomation(plan: ProjectOwnerPlanDraft): boolean {
  if (ownerInvalidatedSourceSteps(plan).size) return false
  const autoConfirmed = plan.state === 'confirmed' && plan.actor === 'system:owner-manager'
  if (!plan.sourceRun || (plan.state !== 'proposed' && !autoConfirmed)) return true
  const executionId = plan.sourceRun.executionId
  if (plan.proposal.deliveryFeedbackAssessment) {
    const latestReceipt = getOwnerPlanningRunReceipt(plan.sourceRun.receiptId)
    const latest = latestReceipt && readOwnerPlanningSnapshot(latestReceipt.planningTaskId)
    if (latest && !matchesCurrentOwnerRevisionRetryRun(latest, executionId)) return false
  }
  const recovery = getRecoveredOwnerPlanSource(executionId)
  if (!recovery) return true
  const { receipt, kind } = recovery
  // 首份方案的确认已经记录在原授权下；后续重新授权可继续这个已确认版本。
  if (kind === 'initial' && autoConfirmed) return true
  const frozen = readOwnerPlanningSnapshot(receipt.planningTaskId)
  return !!frozen && receipt.projectId === plan.projectId && frozen.link.targetTaskId === plan.taskId
    && frozen.link.planRevision + (autoConfirmed ? 2 : 1) === plan.revision
    && (kind === 'bound_revision' ? hasCurrentBoundRevisionInputs(plan.projectId, executionId, frozen)
      : hasCurrentRecoveryAuthorization(plan.projectId, executionId, frozen)
        && (kind !== 'conversation' || hasLatestOwnerConversationInput(plan.projectId, frozen)))
}

function matchesCurrentOwnerRevisionRetryRun(frozen: OwnerPlanningSnapshot, executionId: string): boolean {
  const { OWNER_BOUND_REVISION_RETRY_PREFIX } = require('./project-owner-runtime-binding') as typeof import('./project-owner-runtime-binding')
  if (!frozen.link.requestId.startsWith(OWNER_BOUND_REVISION_RETRY_PREFIX)) return true
  const { getOwnerManagementClaim } = require('./project-owner-management-delegation') as typeof import('./project-owner-management-delegation')
  const claim = getOwnerManagementClaim(frozen.link.planningTaskId)
  return claim?.executionId === executionId && hasCurrentRecoveryAuthorization(frozen.link.projectId, executionId, frozen)
    && matchesCurrentBoundRevisionRetry(frozen.link, claim.delegationId)
}

/** 内部可信Run入口，不注册IPC；原文解析+历史反查+双CAS，不接受客户端proposal/actor/origin。 */
export function appendGeneratedOwnerPlan(receiptId: string, mode: 'live' | 'recover_initial_plan' | 'recover_bound_revision' | 'recover_conversation_plan' = 'live'): ProjectOwnerPlanDraft {
  return planTransaction(() => {
    const receipt = getOwnerPlanningRunReceipt(receiptId)
    if (!receipt?.validTerminal || receipt.stopped || receipt.error) throw new Error('Owner没有可生成提案的可信终态')
    const execution = getProjectDb().prepare('SELECT status FROM agent_executions WHERE id = ?').get(receipt.executionId) as { status: string } | undefined
    if (mode === 'live' && execution?.status !== 'running') throw new Error('Owner生成提案仅允许当前运行中的可信Run')
    if (mode !== 'live' && execution?.status !== 'failed') throw new Error('Owner方案恢复仅允许已结束的失败Run')
    if (getProjectDb().prepare('SELECT execution_id FROM project_owner_planning_stop_requests WHERE execution_id = ?').get(receipt.executionId)) throw new Error('Owner已经请求停止，不允许从旧回执生成提案')
    const frozen = readOwnerPlanningSnapshot(receipt.planningTaskId)
    if (!frozen) throw new Error('Owner规划来源缺失')
    if (mode === 'live' && !matchesCurrentOwnerRevisionRetryRun(frozen, receipt.executionId)) throw new OwnerPlanningSourceChangedError(OWNER_BOUND_REVISION_SUPERSEDED)
    if (mode !== 'live') {
      const previous = getOwnerPlanningRunOutcome(receipt.executionId)
      const { conversationMessageId, planRevision } = frozen.link
      const conversation = frozen.context.conversation
      const feedback = conversation?.deliveryFeedback
      const initial = previous && mode === 'recover_initial_plan' && isRecoverableOwnerInitialPlanReceipt(previous, receipt)
        && planRevision === 0 && !conversationMessageId
      const revision = previous && mode === 'recover_bound_revision' && isRecoverableOwnerBoundRevisionReceipt(previous, receipt)
        && planRevision >= 1 && conversationMessageId && conversation?.deliveryFeedbackBindingVersion === 1 && feedback
      const conversational = previous && mode === 'recover_conversation_plan' && isRecoverableOwnerConversationPlanReceipt(previous, receipt)
        && conversationMessageId && conversation?.currentPlan?.state === 'confirmed' && !feedback
      if (!initial && !revision && !conversational) throw new Error('Owner方案没有可复用的原回执')
      if (revision) {
        if (!hasCurrentBoundRevisionInputs(receipt.projectId, receipt.executionId, frozen)) throw new Error('Owner修订的用户意见、交付版本、费用记录或原授权已变化')
      } else if (conversational) {
        if (!hasLatestOwnerConversationInput(receipt.projectId, frozen) || !hasCurrentRecoveryAuthorization(receipt.projectId, receipt.executionId, frozen)) {
          throw new OwnerPlanningSourceChangedError('对话消息或原自主授权已变化，旧方案未应用')
        }
      } else if (!hasCurrentRecoveryAuthorization(receipt.projectId, receipt.executionId, frozen)) throw new Error('Owner方案的原自主授权已变化')
    }
    const currentSource = resolveOwnerPlanningTask(receipt.planningTaskId, mode !== 'live')
    if (!currentSource || receipt.linkId !== frozen.link.id || receipt.executionId !== (getProjectDb().prepare('SELECT execution_id FROM controlled_task_preparations WHERE task_id = ?').get(receipt.planningTaskId) as { execution_id: string | null } | undefined)?.execution_id) throw new Error('Owner Run身份已变化')
    const context = getProjectOwnerPlanningContext(receipt.projectId, frozen.link.targetTaskId)
    const current = readCurrent(context)
    checkVersions(context, current, frozen.link.goalRevision, frozen.link.planRevision)
    assertLocalActorEnabled()
    const response = parseProjectOwnerPlanningResponse(receipt.responseText, frozen.context, Date.now(), true, usesOwnerSourceInspectionRouting(frozen.request), usesSingleTextReviewFolding(frozen.request), false, usesOwnerBrowserVerificationRouting(frozen.request), usesOwnerFixedBudgetGrounding(frozen.request), usesOwnerRosterGrounding(frozen.request), usesOwnerRevisionTrace(frozen.request))
    if (response.kind !== 'plan_proposal' || (mode === 'recover_bound_revision' && !response.proposal.deliveryFeedbackAssessment)) throw new Error('Owner回复缺少对应的方案或版本修订依据')
    const planVersion = (current?.planVersion ?? 0) + 1
    const plan: ProjectOwnerPlanDraft = { schemaVersion: 1, projectId: receipt.projectId, ...(frozen.link.targetTaskId === undefined ? {} : { taskId: frozen.link.targetTaskId }), revision: frozen.link.planRevision + 1, planVersion, goalRevision: frozen.link.goalRevision, goalVersion: frozen.link.goalVersion, state: 'proposed', actor: 'system:owner-planner', origin: 'generated', sourceRun: { receiptId, executionId: receipt.executionId, responseHash: receipt.responseHash }, savedAt: Date.now(), changeReason: '可信规划Run生成新提案；待人工内容确认', contextFingerprint: context.fingerprint, planFingerprint: planFingerprint({ planVersion, goalRevision: frozen.link.goalRevision, contextFingerprint: context.fingerprint, proposal: response.proposal }), sources: context.sources, proposal: response.proposal }
    verifyGeneratedOwnerPlan(plan.sourceRun!, plan.proposal, plan.goalRevision, plan.contextFingerprint)
    append(plan)
    return plan
  })
}
