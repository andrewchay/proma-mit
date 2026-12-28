/** 通过正式授权与物化接口创建合成任务，供隔离验收和测试共用。 */
import type { OwnerManagementDelegationInput, ProviderType } from '@gravitas/shared'
import { randomUUID } from 'node:crypto'
import * as policy from '../project-pilot-policy'
import * as store from '../project-sqlite-store'
import * as employees from '../agent-employee-service'
import { createAgentWorkspace } from '../agent-workspace-manager'
import { createChannel } from '../channel-manager'
import { bindWorkspaceToProject } from '../project-workspace-bindings'
import { saveProjectOwnerGoalDraft } from '../project-owner-goal-service'
import { saveOwnerRuntimeBinding } from '../project-owner-runtime-binding'
import * as management from '../project-owner-management-loop'
import * as managementDelegation from '../project-owner-management-delegation'
import * as plans from '../project-owner-plan-service'
import * as prep from '../project-owner-execution-preparation'
import * as materialization from '../project-owner-task-materialization'
import * as revalidation from '../project-owner-execution-revalidation'
import * as grantIssue from '../project-owner-execution-grant-issue'

export function createOwnerExecutionFixture(modelId = 'glm-5.3-flash', dispatchMode: 'manual' | 'autonomous' = 'manual', withDependentTask = false, baseUrl = 'https://example.invalid', splitRoleEmployee = false, provider: ProviderType = 'openai', maxRework = 0, maxRuns?: number, maxCostMicros = 1000000, roleBudgetCapMicros?: number, independentTasks = false, taskScopedGoal = false, dispatchLimits?: OwnerManagementDelegationInput['dispatchLimits']) {
  const project = store.createProject({ title: 'StageB fixture', description: '' })
  const goalTask = taskScopedGoal ? store.createTask(project.id, { title: '单任务目标主体', description: '目标来源任务' }) : undefined
  const workspace = createAgentWorkspace(`owner-stageb-${randomUUID()}`)
  bindWorkspaceToProject(project.id, workspace.id)
  const channel = createChannel({ name: 'fake', provider, baseUrl, apiKey: 'fake', enabled: true, models: [{ id: modelId, name: modelId, enabled: true }] })
  const employee = (name: string) => employees.createAgentEmployee({ name, role: '研究', description: '', executionProfile: 'controlled', permissionMode: 'safe', runtime: 'ai-sdk', channelId: channel.id, modelId, workspaceIds: [workspace.id] })
  const executor = employee('执行者'), secondExecutor = splitRoleEmployee ? employee('第二岗位执行者') : executor, reviewer = employee('技术评审')
  if (goalTask) saveProjectOwnerGoalDraft(project.id, 0, { objective: '项目目标' })
  saveProjectOwnerGoalDraft(project.id, 0, { objective: '目标' }, goalTask?.id)
  if (dispatchMode === 'autonomous') {
    const owner = employee('Owner')
    saveOwnerRuntimeBinding(project.id, 0, { ownerName: 'Owner', carrierId: owner.id, workspaceId: workspace.id, changeReason: '测试' })
    management.reconcileOwnerManagement(project.id)
    const delegationInput = { ...(dispatchLimits ? { dispatchLimits } : {}), projectId: project.id, ...(goalTask ? { taskId: goalTask.id } : {}), requestId: randomUUID(), maxRequests: 6, maxCostMicros: 4_000_000, expiresAt: Date.now() + 6 * 3600000 }
    const delegationPreview = managementDelegation.previewOwnerManagementDelegation(delegationInput)
    managementDelegation.confirmOwnerManagementDelegation({ input: delegationInput, previewHash: delegationPreview.previewHash })
  }
  const context = plans.getProjectOwnerPlanningContext(project.id, goalTask?.id)
  const orderedRoleKeys = context.sources.roles.map((role) => role.key).sort()
  const firstRoleKey = orderedRoleKeys[0]!
  const secondRoleKey = splitRoleEmployee ? orderedRoleKeys[1]! : firstRoleKey
  const steps = [
    { key: 'brief', title: '研究', outcome: '材料', acceptanceCriteria: ['范围', context.goal.goal.objective], dependencies: [] as string[], roleKey: firstRoleKey },
    ...(withDependentTask ? [{ key: 'delivery', title: '交付', outcome: '提交', acceptanceCriteria: ['完成'], dependencies: splitRoleEmployee || independentTasks ? [] : ['brief'], roleKey: secondRoleKey }] : []),
  ]
  plans.saveProjectOwnerPlanDraft(project.id, 1, 0, { expectedContextFingerprint: context.fingerprint, summary: '计划', assumptions: [], risks: [], steps, changeReason: '建立' }, goalTask?.id)
  plans.confirmProjectOwnerPlanDraft(project.id, 1, 1, goalTask?.id)
  const subject = { projectId: project.id, ...(goalTask ? { taskId: goalTask.id } : {}) }
  const preparationInput = { requestId: randomUUID(), expectedPreparationRevision: 0, expectedPolicyRevision: null, expectedGoalRevision: 1, expectedPlanRevision: 2, selectedStepKeys: steps.map(step => step.key), executionKind: 'controlled' as const, executorEmployeeId: executor.id, reviewerEmployeeId: reviewer.id, roleAssignments: [...new Set(steps.map(step => step.roleKey))].map(roleKey => ({ roleKey, employeeId: splitRoleEmployee && roleKey === secondRoleKey ? secondExecutor.id : executor.id })), ...(roleBudgetCapMicros === undefined ? {} : { roleBudgetCaps: [{ roleKey: firstRoleKey, maxCostMicros: roleBudgetCapMicros }] }), workspaceId: workspace.id, knowledgeSourceIds: [], maxCostMicros, maxRuns: maxRuns ?? steps.length * (2 + maxRework * 2), maxRework, expiresAt: Date.now() + 3600000, changeReason: '准备' }
  const pv = prep.previewOwnerExecutionPreparation(subject, preparationInput), preparation = prep.saveOwnerExecutionPreparation(subject, preparationInput, pv.previewFingerprint)
  const materialInput = { requestId: randomUUID(), expectedMaterializationRevision: 0, expectedPreparationId: preparation.id, expectedPreparationRevision: preparation.revision, expectedPreparationHash: preparation.integrityHash, expectedPolicyRevision: preparation.policyRevision }
  const mpv = materialization.previewOwnerTaskMaterialization(subject, materialInput), batch = materialization.materializeOwnerTasks(subject, materialInput, mpv.previewFingerprint)
  const revalInput = { requestId: randomUUID(), expectedRevalidationRevision: 0, expectedMaterializationId: batch.id, expectedMaterializationRevision: batch.revision, expectedMaterializationHash: batch.integrityHash, expectedPolicyRevision: batch.input.expectedPolicyRevision, changeReason: '重验证' }
  const rpv = revalidation.previewOwnerExecutionRevalidation(subject, revalInput), record = revalidation.saveOwnerExecutionRevalidation(subject, revalInput, rpv.previewFingerprint)
  const issueInput = { requestId: randomUUID(), expectedRevalidationRevision: record.revision, expectedPolicyRevision: policy.getPilotPolicy(project.id)!.revision, dispatchMode }
  const ip = grantIssue.previewOwnerExecutionGrantIssue(subject, issueInput), grant = grantIssue.confirmOwnerExecutionGrantIssue(subject, { input: issueInput, preview: ip, confirmedFingerprint: ip.approvalFingerprint })
  const tasks = store.listTasks(project.id).filter(item => item.ownerStepLinkId), task = tasks[0]!
  return { project, subject, record, batch, grant, task, tasks, workspace, channel, executor, secondExecutor, reviewer, goalTask }
}

/** 两个可独立开始的任务，共享一个自动启动名额。 */
export function createLimitedOwnerFixture() {
  return createOwnerExecutionFixture(undefined, 'autonomous', true, undefined, false, undefined, 0,
    undefined, 1_000_000, undefined, true, false, { starts24h: 1, cost24hMicros: 180_000, perStartMicros: 180_000 })
}
