import { skillDigest } from './skill-files'
import { freezeOwnerEmployeeRuntime } from './project-owner-employee-runtime'
import { ownerExecutionHash } from './project-owner-execution-hash'
import type { AgentEmployee } from './project-types'
import { ownerControlledEmployee } from './project-owner-employee-invocation'
/** 只构造业务准备事实；不开放工具、模型、资料读取或任务执行。 */
import { execFileSync } from 'node:child_process'
import { AGENT_RUNTIME_CAPABILITIES, getAgentProviderProtocol } from '@gravitas/shared'
import { recommendOwnerStepTools } from '@gravitas/shared'
import { validateDevelopmentScope } from './development-task-service'
import { getPilotReviewedPriceEvidenceForModel } from './project-pilot-request-evidence'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import type {
  OwnerExecutionPreparationInput,
  OwnerExecutionPreparationSource,
  ProjectOwnerGoalSubject,
} from '@gravitas/shared'
import { getAgentWorkspace, getWorkspaceCapabilities } from './agent-workspace-manager'
import { getChannelById } from './channel-manager'
import { getWorkspaceMcpPath, getWorkspaceSkillsDir } from './config-paths'
import { validateControlledTarget } from './agent-controlled-context'
import { validateDevelopmentTarget } from './agent-development-context'
import { hasProjectWorkspaceBinding } from './project-workspace-bindings'
import {
  getProjectOwnerPlanDraft,
  getProjectOwnerPlanningContext,
} from './project-owner-plan-service'

import { getOwnerCarrierFacts, getOwnerRuntimeBinding, ownerCarrierBindingMatches } from './project-owner-runtime-binding'
import { readCatalog } from './knowledge-catalog-service'
import {
  getTask,
  getActiveAgentEmployeeCapabilityVersions,
  getAgentEmployee,
} from './project-sqlite-store'


import { OwnerExecutionPreparationConflictError } from './project-owner-execution-input'
export { OwnerExecutionPreparationConflictError, ownerExecutionHash, ownerExecutionObject, parseOwnerExecutionInput, parseOwnerExecutionSubject } from './project-owner-execution-input'

export function capabilityHash(slug: string): string {
  const mcpPath = getWorkspaceMcpPath(slug)
  // 不调用会解密凭据/损坏后回退空配置的MCP getter；只核验原件并存opaque摘要。
  const mcp: unknown = existsSync(mcpPath)
    ? JSON.parse(readFileSync(mcpPath, 'utf8'))
    : { servers: {} }
  if (
    !mcp ||
    typeof mcp !== 'object' ||
    Array.isArray(mcp) ||
    !('servers' in mcp) ||
    !mcp.servers ||
    typeof mcp.servers !== 'object' ||
    Array.isArray(mcp.servers)
  )
    throw new Error('Owner执行准备MCP配置无效')
  return ownerExecutionHash({ mcp, skills: freezeSkillFiles(getWorkspaceSkillsDir(slug)) })
}

export function freezeSkillFiles(directory: string): Array<{ path: string; hash: string }> {
  const skills: Array<{ path: string; hash: string }> = []
  let bytes = 0,
    entries = 0
  function walk(root: string, relative = '', depth = 0): void {
    if (depth > 16) throw new Error('Owner技能资源层级超限，不能完整冻结')
    let expectedDigest: string | undefined
    for (const name of readdirSync(root).sort()) {
      if (name === '.DS_Store') continue
      if (++entries > 2048) throw new Error('Owner技能资源数量超限，不能完整冻结')
      const path = join(root, name),
        key = relative ? `${relative}/${name}` : name,
        stat = lstatSync(path)
      const builtinReceipt = depth === 1 && name === '.gravitas-origin.json'
        && stat.isFile() && stat.size <= 4096
      // 不跟随任何资源symlink；不能沿技能引用读取无关Vault或密钥。
      if (
        stat.isSymbolicLink() ||
        (stat.isFile() && stat.nlink !== 1) ||
        (name.startsWith('.') && !builtinReceipt) ||
        /\.(pem|key|p12|pfx)$/i.test(name) ||
        /^(secrets?|credentials?)([._-]|$)/i.test(name) ||
        /^id_(rsa|dsa|ecdsa|ed25519)(?:_sk)?$/i.test(name)
      )
        throw new Error('Owner技能含链接、隐藏或敏感资源，不能安全冻结')
      if (stat.isDirectory()) {
        walk(path, key, depth + 1)
        continue
      }
      if (!stat.isFile() || stat.size > 4 * 1024 * 1024 || bytes + stat.size > 32 * 1024 * 1024)
        throw new Error('Owner技能资源类型或大小超限')
      bytes += stat.size
      const content = readFileSync(path)
      if (builtinReceipt) {
        const record = JSON.parse(content.toString('utf8'))
        if (record?.origin !== 'builtin:' + relative || typeof record.digest !== 'string'
          || !/^[0-9a-f]{64}$/.test(record.digest) || Object.keys(record).length !== 2)
          throw new Error('Owner 内置技能来源回执无效')
        expectedDigest = record.digest
      }
      skills.push({
        path: key,
        hash: createHash('sha256').update(content).digest('hex'),
      })
    }
    // 先对全部资源执行边界检查，再按安装器相同的路径顺序验证摘要。
    if (expectedDigest && skillDigest(root, true) !== expectedDigest)
      throw new Error('Owner 内置技能内容与安装回执不符')
  }
  if (existsSync(directory)) {
    if (lstatSync(directory).isSymbolicLink()) throw new Error('Owner技能根目录不能是链接')
    walk(directory)
  }
  return skills
}
export function buildOwnerExecutionSource(
  subject: ProjectOwnerGoalSubject,
  input: OwnerExecutionPreparationInput,
): OwnerExecutionPreparationSource {
  const context = getProjectOwnerPlanningContext(subject.projectId, subject.taskId)
  const plan = getProjectOwnerPlanDraft(subject.projectId, subject.taskId)
  if (!plan || plan.state !== 'confirmed') throw new Error('Owner计划尚未确认内容或来源已更新')
  if (
    context.goal.revision !== input.expectedGoalRevision ||
    plan.revision !== input.expectedPlanRevision
  )
    throw new OwnerExecutionPreparationConflictError('Owner目标或计划已更新，请重新预览')
  if (
    !input.selectedStepKeys.length ||
    input.selectedStepKeys.some((key) => !plan.proposal.steps.some((step) => step.key === key))
  )
    throw new Error('Owner执行准备步骤不存在或为空')
  if (
    plan.proposal.steps.some(
      (step) =>
        input.selectedStepKeys.includes(step.key) &&
        step.dependencies.some((key) => !input.selectedStepKeys.includes(key)),
    )
  )
    throw new Error('Owner执行准备必须包含所选步骤依赖闭包')
  if (input.expiresAt <= Date.now()) throw new Error('Owner执行准备期限已过期')
  const selectedSteps = plan.proposal.steps.filter((step) => input.selectedStepKeys.includes(step.key))
  const mixedDelivery = input.executionKind === 'development'
    && selectedSteps.some(step => step.deliveryKind === 'text')
    && selectedSteps.every(step => step.deliveryKind !== undefined)
    && selectedSteps.some(step => step.deliveryKind === 'development')
    && input.qualityManagementVersion === 1
  if (!mixedDelivery && selectedSteps.some(step => step.deliveryKind && (step.deliveryKind === 'text' ? 'controlled' : 'development') !== input.executionKind))
    throw new Error('方案包含不同的文本或研发交付步骤，当前执行安排无法逐步匹配，请重新安排')
  const selectedRoleKeys = [...new Set(selectedSteps.map((step) => step.roleKey))].sort()
  const roleAssignments = input.roleAssignments
  if (roleAssignments && (roleAssignments.length !== selectedRoleKeys.length || roleAssignments.some((item, index) => item.roleKey !== selectedRoleKeys[index])))
    throw new Error('Owner岗位绑定必须精确覆盖所选步骤的全部稳定roleKey')
  if (input.roleBudgetCaps?.length && !roleAssignments)
    throw new Error('Owner岗位预算要求显式冻结岗位员工映射')
  if (input.roleBudgetCaps?.some((cap) => !selectedRoleKeys.includes(cap.roleKey) || cap.maxCostMicros > input.maxCostMicros))
    throw new Error('Owner岗位预算必须对应所选步骤岗位，且不得超过共享总预算')
  if (roleAssignments?.length && roleAssignments[0]?.employeeId !== input.executorEmployeeId)
    throw new Error('Owner主执行员工必须与首个稳定roleKey绑定一致')
  const reviewer = getAgentEmployee(input.reviewerEmployeeId)
  const roleEmployees = roleAssignments
    ? roleAssignments.map((assignment) => ({ roleKey: assignment.roleKey, employee: getAgentEmployee(assignment.employeeId) }))
    : [{ roleKey: selectedRoleKeys[0]!, employee: getAgentEmployee(input.executorEmployeeId) }]
  const executor = roleEmployees[0]?.employee
  const kindsForRole = (roleKey: string): Array<'controlled' | 'development'> => [...new Set(selectedSteps
    .filter(step => !roleAssignments || step.roleKey === roleKey)
    .map(step => mixedDelivery ? step.deliveryKind === 'text' ? 'controlled' as const : 'development' as const : input.executionKind))]
  const requiredKinds = [...new Set(selectedRoleKeys.flatMap(kindsForRole))]
  const canInvokeForExecution = (employee: AgentEmployee | undefined, kind: 'controlled' | 'development') => Boolean(employee && (employee.executionProfile === kind || kind === 'controlled' && ['general', 'development'].includes(employee.executionProfile ?? 'general')))
  if (!executor?.enabled || !reviewer?.enabled || input.reviewerEmployeeId === executor.id
    || roleEmployees.some(({ roleKey, employee }) => !employee?.enabled || kindsForRole(roleKey).some(kind => !canInvokeForExecution(employee, kind)) || employee.id === reviewer.id)
    || requiredKinds.some(kind => !canInvokeForExecution(reviewer, kind)))
    throw new Error('Owner执行或评审员工不存在、已停用、模式不符或职责重叠')
  const facts = { getChannel: getChannelById, getWorkspace: getAgentWorkspace }
  const validate = (employee: AgentEmployee, kind: 'controlled' | 'development') => kind === 'controlled'
    ? validateControlledTarget(employee.executionProfile === 'controlled' ? employee : ownerControlledEmployee(employee), input.workspaceId, facts)
    : validateDevelopmentTarget(employee, input.workspaceId, facts)
  const target = validate(executor, kindsForRole(roleEmployees[0]!.roleKey)[0]!)
  for (const kind of requiredKinds) validate(reviewer, kind)
  for (const { employee, roleKey } of roleEmployees) for (const kind of kindsForRole(roleKey)) validate(employee!, kind)
  const compatibleEmployees = [...roleEmployees.map((item) => item.employee!), reviewer]
  const textRoleKeys = new Set(selectedSteps.filter(step => step.deliveryKind === 'text').map(step => step.roleKey))
  const textEmployees = input.executionKind === 'development' && textRoleKeys.size
    ? [...roleEmployees.filter(item => !roleAssignments || textRoleKeys.has(item.roleKey)).map(item => item.employee!), reviewer]
    : []
  for (const employee of textEmployees) validate(employee, 'controlled')
  const employeeRuntimes = input.employeeRuntimeVersion === 2 ? [...new Map(compatibleEmployees.map(employee => [employee.id, freezeOwnerEmployeeRuntime(employee)])).values()].sort((a, b) => a.employeeId.localeCompare(b.employeeId)) : undefined
  if (employeeRuntimes?.some(runtime => runtime.runtime !== executor.runtime)) throw new Error('Owner同一执行批次的执行与评审员工必须使用同一受控Runtime')
  if (!employeeRuntimes && compatibleEmployees.some((employee) => employee.channelId !== executor.channelId
    || employee.modelId !== executor.modelId || employee.runtime !== executor.runtime))
    throw new Error('Owner各岗位执行与评审必须明确同渠道、模型与Runtime')
  const binding = getOwnerRuntimeBinding(subject.projectId)
  if (binding) {
    const carrierFacts = getOwnerCarrierFacts(subject.projectId, binding.carrierId, binding.workspaceId)
    if (!ownerCarrierBindingMatches(binding, carrierFacts))
      throw new Error('Owner规划载体配置已漂移，请重新核对绑定来源')
    if (input.workspaceId !== binding.workspaceId && input.acknowledgeOwnerWorkspaceOverride !== true)
      throw new Error('选择工作区与Owner绑定默认工作区不同，须明确确认覆盖后才能预览')
    if (!employeeRuntimes && compatibleEmployees.some((employee) => employee.channelId !== binding.channelId
      || employee.modelId !== binding.modelId || employee.runtime !== binding.runtime)
      && input.acknowledgeOwnerConfigurationOverride !== true)
      throw new Error('执行或评审配置与Owner绑定默认配置不同，须明确确认覆盖后才能预览')
  }
  if (!hasProjectWorkspaceBinding(subject.projectId, input.workspaceId))
    throw new Error('Owner执行工作区未绑定当前项目')
  const workspace = getAgentWorkspace(input.workspaceId)!,
    channel = getChannelById(executor.channelId)!
  const workspaceCapabilities = getWorkspaceCapabilities(workspace.slug)
  const toolRecommendations = recommendOwnerStepTools(selectedSteps, workspace.id, [{
    workspaceId: workspace.id,
    mcpServers: workspaceCapabilities.mcpServers.filter((server) => server.enabled).map(({ name, type }) => ({ name, type })),
    skills: workspaceCapabilities.skills.filter((skill) => skill.enabled).map(({ slug, name, description }) => ({ slug, name, ...(description ? { description } : {}) })),
  }])
  let repositoryIdentityHash: string | undefined
  let developmentScope: OwnerExecutionPreparationInput['developmentScope']
  if (input.executionKind === 'development') {
    if (!input.developmentScope || input.developmentScope.workspaceId !== input.workspaceId)
      throw new Error('Owner研发准备须明确同工作区的目标与允许修改范围')
    developmentScope = validateDevelopmentScope(input.developmentScope, {
      getWorkspace: getAgentWorkspace,
    })
    try {
      const repository = execFileSync(
        'git',
        ['-C', workspace.rootPath!, 'rev-parse', '--show-toplevel'],
        { timeout: 5000, stdio: 'pipe', encoding: 'utf8' },
      ).trim()
      const baseline = execFileSync('git', ['-C', workspace.rootPath!, 'rev-parse', 'HEAD'], {
        timeout: 5000,
        stdio: 'pipe',
        encoding: 'utf8',
      }).trim()
      repositoryIdentityHash = ownerExecutionHash({ repository, baseline })
    } catch {
      throw new Error('Owner研发工作区不是可核验Git仓库')
    }
  }
  const catalog = readCatalog()
  const bases = catalog.knowledgeBases.filter(
    (base) =>
      base.enabled &&
      catalog.bindings.some(
        (binding) => binding.projectId === subject.projectId && binding.knowledgeBaseId === base.id,
      ),
  )
  const knowledgeSources = input.knowledgeSourceIds.map((id) => {
    const source = catalog.sources.find((source) => source.id === id && source.enabled)
    const knowledgeBaseIds = bases
      .filter((base) => base.sourceIds.includes(id))
      .map((base) => base.id)
      .sort()
    if (!source || !knowledgeBaseIds.length)
      throw new Error('Owner资料不存在、停用或未正式关联当前项目')
    return {
      id,
      name: source.name,
      knowledgeBaseIds,
      metadataHash: ownerExecutionHash({
        source,
        bases: bases.filter((base) => knowledgeBaseIds.includes(base.id)),
      }),
      contentHash: null,
    }
  })
  const employeeInvocations = [...new Map(compatibleEmployees
    .filter(employee => (input.executionKind === 'controlled' || textEmployees.some(textEmployee => textEmployee.id === employee.id)) && ['general', 'development'].includes(employee.executionProfile ?? 'general'))
    .map(employee => [employee.id, { employeeId: employee.id, originalProfile: (employee.executionProfile ?? 'general') as 'general' | 'development', executionProfile: 'controlled' as const, permissionMode: 'safe' as const }])).values()]
    .sort((a, b) => a.employeeId.localeCompare(b.employeeId))
  const ownerBindingProvenance = binding
    ? {
        state: 'bound' as const,
        bindingRevision: binding.revision,
        carrierId: binding.carrierId,
        carrierFingerprint: binding.carrierFingerprint,
        bindingHash: ownerExecutionHash(binding),
      }
    : { state: 'none' as const }
  return {
    schemaVersion: 1,
    stage: 'pending_task_links',
    ...subject,
    ownerBindingProvenance,
    goalRevision: context.goal.revision,
    goalVersion: context.goal.goal.goalVersion,
    planRevision: plan.revision,
    planVersion: plan.planVersion,
    planFingerprint: plan.planFingerprint,
    contextFingerprint: plan.contextFingerprint,
    plan,
    selectedStepKeys: input.selectedStepKeys,
    toolRecommendations,
    ...(roleAssignments === undefined ? {} : {
      roleAssignments: roleEmployees.map(({ roleKey, employee }) => ({
        roleKey,
        employee: { id: employee!.id, name: employee!.name, ...(employee!.roleTemplateId ? { roleTemplateId: employee!.roleTemplateId } : {}), configurationHash: ownerEmployeeConfigurationHash(employee!, input.workspaceId) },
      })),
    }),
    ...(input.textDeliveryVersion === 1 ? { textDeliveryVersion: 1 as const } : {}),
    ...(input.qualityManagementVersion === 1 ? { qualityManagementVersion: 1 as const } : {}),
    ...(input.autonomousWorkspaceEditVersion === 1 ? { autonomousWorkspaceEditVersion: 1 as const } : {}),
    ...(employeeRuntimes ? { employeeRuntimes } : {}),
    ...(employeeInvocations.length ? { employeeInvocations } : {}),
    executor: {
      id: executor.id,
      name: executor.name,
      configurationHash: ownerEmployeeConfigurationHash(executor, input.workspaceId),
    },
    reviewer: {
      id: reviewer.id,
      name: reviewer.name,
      configurationHash: ownerEmployeeConfigurationHash(reviewer, input.workspaceId),
    },
    workspaceId: workspace.id,
    workspaceName: workspace.name,
    workspaceHash: ownerExecutionHash(workspace),
    ...(subject.taskId === undefined
      ? {}
      : { targetTaskHash: ownerExecutionHash(getTask(subject.taskId)) }),
    ...(repositoryIdentityHash === undefined ? {} : { repositoryIdentityHash }),
    channelId: channel.id,
    modelId: target.modelId,
    runtime: executor.runtime,
    channelHash: ownerExecutionHash(channel),
    capabilityConfigurationHash: capabilityHash(workspace.slug),
    ...(developmentScope === undefined ? {} : { developmentScope }),
    knowledgeSources,
    blockers: [
      ...(!AGENT_RUNTIME_CAPABILITIES[executor.runtime].supportsBudgetStopThreshold && !employeeRuntimes
        ? ['当前Runtime不支持费用停止阈值']
        : []),
      ...(!getPilotReviewedPriceEvidenceForModel(
        target.modelId,
        getAgentProviderProtocol(channel.provider, 'ai-sdk') === 'openai-chat' ? 'openai'
          : getAgentProviderProtocol(channel.provider, 'ai-sdk') === 'anthropic-messages' ? 'anthropic' : 'google',
      )
        ? ['当前模型不匹配已审核价格证据，不能据此发行']
        : []),
    ],
  }
}

/** 冻结原员工配置，不把本次收紧调用方式写回档案；旧profile的摘要投影保持原形。 */
export function ownerEmployeeConfigurationHash(employee: AgentEmployee, workspaceId: string): string {
  return ownerExecutionHash({
      id: employee.id,
      enabled: employee.enabled,
      name: employee.name,
      role: employee.role,
      ...((employee.executionProfile ?? 'general') === 'general' ? { description: employee.description } : {}),
      roleTemplateId: employee.roleTemplateId,
      executionProfile: employee.executionProfile,
      runtime: employee.runtime,
      permissionMode: employee.permissionMode,
      workspaceId: employee.workspaceId,
      workspaceIds: employee.workspaceIds,
      channelId: employee.channelId,
      modelId: employee.modelId,
      workflowId: employee.workflowId,
      systemPrompt: employee.systemPrompt,
      skills: employee.skills,
      capabilityVersions: getActiveAgentEmployeeCapabilityVersions(employee.id, workspaceId),
    })
}
