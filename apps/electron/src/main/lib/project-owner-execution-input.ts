import type { OwnerExecutionPreparationInput, ProjectOwnerGoalSubject } from '@gravitas/shared'

export class OwnerExecutionPreparationConflictError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'OwnerExecutionPreparationConflictError'
  }
}

export { ownerExecutionHash } from './project-owner-execution-hash'
export function ownerExecutionObject(
  raw: unknown,
  fields: readonly string[],
): Record<string, unknown> {
  if (
    !raw ||
    typeof raw !== 'object' ||
    Array.isArray(raw) ||
    Object.getPrototypeOf(raw) !== Object.prototype ||
    Object.keys(raw).some((key) => !fields.includes(key))
  )
    throw new Error('Owner执行准备请求格式无效或含未知身份/权限字段')
  return raw as Record<string, unknown>
}
function text(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 2000)
    throw new Error('Owner执行准备文字无效')
  return value.trim()
}
function integer(value: unknown, min = 0): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min)
    throw new Error('Owner执行准备预算或版本无效')
  return value
}
function strings(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > 200) throw new Error('Owner执行准备清单无效')
  const list = value.map(text)
  if (new Set(list).size !== list.length) throw new Error('Owner执行准备清单重复')
  return list.sort()
}
export function parseOwnerExecutionSubject(raw: unknown): ProjectOwnerGoalSubject {
  const o = ownerExecutionObject(raw, ['projectId', 'taskId'])
  return {
    projectId: text(o.projectId),
    ...(o.taskId === undefined ? {} : { taskId: text(o.taskId) }),
  }
}
export function parseOwnerExecutionInput(raw: unknown): OwnerExecutionPreparationInput {
  const o = ownerExecutionObject(raw, [
    'requestId',
    'expectedPreparationRevision',
    'expectedPolicyRevision',
    'expectedGoalRevision',
    'expectedPlanRevision',
    'selectedStepKeys',
    'executionKind',
    'employeeRuntimeVersion',
    'textDeliveryVersion',
    'qualityManagementVersion',
    'autonomousWorkspaceEditVersion',
    'developmentScope',
    'executorEmployeeId',
    'reviewerEmployeeId',
    'roleAssignments',
    'acknowledgeOwnerConfigurationOverride',
    'acknowledgeOwnerWorkspaceOverride',
    'roleBudgetCaps',
    'workspaceId',
    'knowledgeSourceIds',
    'maxCostMicros',
    'maxRuns',
    'maxRework',
    'expiresAt',
    'changeReason',
  ])
  if (o.autonomousWorkspaceEditVersion !== undefined && (o.autonomousWorkspaceEditVersion !== 1 || o.executionKind !== 'development' || !o.developmentScope || o.qualityManagementVersion !== 1)) throw new Error('Owner自主修改须绑定研发范围与质量委托')
  if (o.qualityManagementVersion !== undefined && (o.qualityManagementVersion !== 1 || o.executionKind === 'controlled' && o.textDeliveryVersion !== 1)) throw new Error('Owner质量管理须绑定本次执行类型支持的完整成果')
  if (o.textDeliveryVersion !== undefined && (o.textDeliveryVersion !== 1 || o.executionKind !== 'controlled')) throw new Error('Owner完整文本交付只支持新版非代码执行')
  if (o.employeeRuntimeVersion !== undefined && o.employeeRuntimeVersion !== 2) throw new Error('Owner逐员工模型协议版本无效')
  if (o.executionKind !== 'development' && o.executionKind !== 'controlled')
    throw new Error('Owner执行准备模式无效')
  if (o.acknowledgeOwnerConfigurationOverride !== undefined && typeof o.acknowledgeOwnerConfigurationOverride !== 'boolean')
    throw new Error('Owner默认配置覆盖确认无效')
  if (o.acknowledgeOwnerWorkspaceOverride !== undefined && typeof o.acknowledgeOwnerWorkspaceOverride !== 'boolean')
    throw new Error('Owner默认工作区覆盖确认无效')
  let developmentScope: OwnerExecutionPreparationInput['developmentScope']
  if (o.executionKind === 'controlled' && o.developmentScope !== undefined)
    throw new Error('非代码准备不能继承研发写入范围')
  if (o.developmentScope !== undefined) {
    const scope = ownerExecutionObject(o.developmentScope, [
      'workspaceId',
      'targetPaths',
      'allowedPaths',
      'reviewerId',
      'decisionIds',
      'verificationCommands',
    ])
    developmentScope = {
      workspaceId: text(scope.workspaceId),
      targetPaths: strings(scope.targetPaths),
      allowedPaths: strings(scope.allowedPaths),
      ...(scope.reviewerId === undefined ? {} : { reviewerId: text(scope.reviewerId) }),
      ...(scope.decisionIds === undefined ? {} : { decisionIds: strings(scope.decisionIds) }),
      ...(scope.verificationCommands === undefined
        ? {}
        : { verificationCommands: strings(scope.verificationCommands) }),
    }
  }
  let roleAssignments: OwnerExecutionPreparationInput['roleAssignments']
  if (o.roleAssignments !== undefined) {
    if (!Array.isArray(o.roleAssignments) || o.roleAssignments.length > 200) throw new Error('Owner岗位绑定清单无效')
    roleAssignments = o.roleAssignments.map((rawAssignment) => {
      const assignment = ownerExecutionObject(rawAssignment, ['roleKey', 'employeeId'])
      return { roleKey: text(assignment.roleKey), employeeId: text(assignment.employeeId) }
    }).sort((left, right) => left.roleKey < right.roleKey ? -1 : left.roleKey > right.roleKey ? 1 : 0)
    if (new Set(roleAssignments.map((item) => item.roleKey)).size !== roleAssignments.length) throw new Error('Owner岗位绑定roleKey重复')
  }
  let roleBudgetCaps: OwnerExecutionPreparationInput['roleBudgetCaps']
  if (o.roleBudgetCaps !== undefined) {
    if (!Array.isArray(o.roleBudgetCaps) || o.roleBudgetCaps.length > 200) throw new Error('Owner岗位预算清单无效')
    const parsed = o.roleBudgetCaps.map((rawCap) => {
      const cap = ownerExecutionObject(rawCap, ['roleKey', 'maxCostMicros'])
      return { roleKey: text(cap.roleKey), maxCostMicros: integer(cap.maxCostMicros, 1) }
    }).sort((left, right) => left.roleKey < right.roleKey ? -1 : left.roleKey > right.roleKey ? 1 : 0)
    if (new Set(parsed.map((item) => item.roleKey)).size !== parsed.length) throw new Error('Owner岗位预算roleKey重复')
    if (parsed.length) roleBudgetCaps = parsed
  }
  return {
    requestId: text(o.requestId),
    expectedPreparationRevision: integer(o.expectedPreparationRevision),
    expectedPolicyRevision:
      o.expectedPolicyRevision === null ? null : integer(o.expectedPolicyRevision, 1),
    expectedGoalRevision: integer(o.expectedGoalRevision, 1),
    expectedPlanRevision: integer(o.expectedPlanRevision, 1),
    selectedStepKeys: strings(o.selectedStepKeys),
    executionKind: o.executionKind,
    ...(o.employeeRuntimeVersion === 2 ? { employeeRuntimeVersion: 2 as const } : {}),
    ...(o.textDeliveryVersion === 1 ? { textDeliveryVersion: 1 as const } : {}),
    ...(o.qualityManagementVersion === 1 ? { qualityManagementVersion: 1 as const } : {}),
    ...(o.autonomousWorkspaceEditVersion === 1 ? { autonomousWorkspaceEditVersion: 1 as const } : {}),
    ...(developmentScope === undefined ? {} : { developmentScope }),
    executorEmployeeId: text(o.executorEmployeeId),
    reviewerEmployeeId: text(o.reviewerEmployeeId),
    ...(roleAssignments === undefined ? {} : { roleAssignments }),
    ...(o.acknowledgeOwnerConfigurationOverride === true ? { acknowledgeOwnerConfigurationOverride: true } : {}),
    ...(o.acknowledgeOwnerWorkspaceOverride === true ? { acknowledgeOwnerWorkspaceOverride: true } : {}),
    ...(roleBudgetCaps === undefined ? {} : { roleBudgetCaps }),
    workspaceId: text(o.workspaceId),
    knowledgeSourceIds: strings(o.knowledgeSourceIds),
    maxCostMicros: integer(o.maxCostMicros, 1),
    maxRuns: integer(o.maxRuns, 1),
    maxRework: integer(o.maxRework),
    expiresAt: integer(o.expiresAt, 1),
    changeReason: text(o.changeReason),
  }
}
/** v2重新验证复用；字段清单逐字保留，改动会破坏旧v1记录hash重放。 */
