import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getPilotGrantBudgetUsage, hashPilotTaskSource, reserveAndQueuePilotCommand } from './project-pilot-budget-ledger'
import { startPilotBackgroundReconcile } from './project-pilot-background-reconcile'
import { getCurrentPilotIntents } from './project-pilot-intent-store'
import { resolvePilotApproval, listPilotInbox } from './project-pilot-approval'
import { updateTask as updateTaskWithEvents } from './project-service'
import { confirmPilotGrantPause, inspectPilotGrantPauseRecovery, previewPilotGrantPauseImpact } from './project-pilot-grant-pause'
import { getActivePilotGrant } from './project-pilot-grant-issue'
import { updateProjectChain, updateProjectChainAsActor } from './project-chain-service'
import { getWorkflowIdentityDirectory, saveWorkflowIdentityDirectory } from './workflow-identity-service'
import { createAgentWorkspace, getAgentWorkspaceCwd } from './agent-workspace-manager'
import { getAgentSessionWorkspacePath } from './config-paths'
import { createDevelopmentWorktree, resolveDevelopmentWorktree } from './agent-development-worktree'
import { bindWorkspaceToProject, unbindWorkspaceFromProject } from './project-workspace-bindings'
import { createSource, createKnowledgeBase, bindProject as bindProjectKnowledge } from './knowledge-catalog-service'
import { closeKnowledgeIndexStore, indexAllEnabledSources, openKnowledgeIndexStore } from './knowledge-index-service'
import { createAgentSession, updateAgentSessionMeta } from './agent-session-manager'
import { executeSearchKnowledgeTool, executeReadKnowledgeSourceTool } from './agent-runtime/tool-impls/knowledge-tool'
import { bindTestToolContext } from './testing/bound-tool-context'
import { resolveRetrievableScope } from './knowledge-scope-service'
import { ElectronRuntimeWorkspaceStore } from './agent-runtime/runtime-services'
import { savePilotPolicyDraft } from './project-pilot-policy'
import { evaluatePilotPolicyBindings } from './project-pilot-readiness'
import { insertPilotGrantFixture } from './project-pilot-test-helpers'
import { closeProjectDb, createAgentExecution, createProject, createTask, createTaskDependency, getAgentExecution,
  getProjectDb, getTask, initProjectDb, listAgentExecutionsByProject, createAgentEmployee,
  updateAgentExecution, updateTask } from './project-sqlite-store'
import type { AgentEmployee } from './project-types'

const root = mkdtempSync(join(tmpdir(), 'project-pilot-g1-git-'))
const repo = join(root, 'sample-repo')
const previousConfigDir = process.env.PROMA_TEST_CONFIG_DIR
const workspaceId = 'g1-isolated-git'
const channelId = 'g1-no-provider'
const modelId = 'g1-no-model-call'
const now = Date.now()

beforeAll(async () => {
  process.env.PROMA_TEST_CONFIG_DIR = root
  mkdirSync(repo)
  const initialized = Bun.spawnSync(['git', 'init', '--quiet', repo])
  if (initialized.exitCode !== 0) throw new Error(`G1 Git 样例项目创建失败: ${initialized.stderr.toString()}`)
  writeFileSync(join(repo, 'README.md'), '# Project Pilot G1 isolated fixture\n')
  for (const args of [['config', 'user.name', 'G1 Fixture'], ['config', 'user.email', 'g1@example.invalid'],
    ['add', 'README.md'], ['commit', '--quiet', '-m', 'G1 baseline']]) {
    const result = Bun.spawnSync(['git', '-C', repo, ...args])
    if (result.exitCode !== 0) throw new Error(`G1 Git 基线失败: ${result.stderr.toString()}`)
  }
  await initProjectDb()
  const directory = getWorkflowIdentityDirectory()
  if (!directory.users.some((user) => user.id === 'reviewer-1')) {
    saveWorkflowIdentityDirectory({ ...directory, users: [...directory.users,
      { id: 'reviewer-1', displayName: 'G1 人工验收', roleIds: [], enabled: true }] })
  }
})
afterAll(async () => {
  await closeKnowledgeIndexStore()
  closeProjectDb()
  if (previousConfigDir === undefined) delete process.env.PROMA_TEST_CONFIG_DIR
  else process.env.PROMA_TEST_CONFIG_DIR = previousConfigDir
  rmSync(root, { recursive: true, force: true })
})

async function waitForPilot(predicate: () => boolean, attempts = 100): Promise<void> {
  for (let i = 0; i < attempts; i++) {
    if (predicate()) return
    await Bun.sleep(20)
  }
  expect(predicate()).toBe(true)
}

const backgroundFixture = {
  inspectReadiness: (projectId: string) => ({ projectId, policyRevision: 1, bindingsValid: true, blockers: [] }),
  startExecution: async () => false,
  inspectGrantStatus: (projectId: string) => getActivePilotGrant(projectId) ? 'active' : 'paused',
}

function employee(id: 'executor' | 'reviewer'): AgentEmployee {
  return { id, name: id, role: id === 'executor' ? '执行' : '技术评审', description: '',
    runtime: 'proma', channelId, modelId, workspaceIds: [workspaceId], executionProfile: 'development',
    permissionMode: 'safe', enabled: true, totalTasks: 0, completedTasks: 0, failureCount: 0,
    createdAt: now, updatedAt: now }
}

test('A07：真实隔离 Git worktree cwd 与项目知识授权实时边界（无 Runtime/Provider）', () => {
  const baseline = Bun.spawnSync(['git', '-C', repo, 'rev-parse', 'HEAD'])
  expect(baseline.exitCode).toBe(0)
  // 不对工作区根目录直接写；研发执行绑定后的 cwd 必须指向会话 worktree。
  const workspace = createAgentWorkspace('G1 A07 项目工作区', repo)
  const projectA = createProject({ title: 'G1 A07 项目 A', description: '' })
  const projectB = createProject({ title: 'G1 A07 项目 B', description: '' })
  const sessionId = `g1-a07-${projectA.id}`
  const sessionDir = getAgentSessionWorkspacePath(workspace.slug, sessionId)
  const worktree = createDevelopmentWorktree(repo, sessionDir, `g1-a07-${projectA.id}`)
  const cwd = getAgentWorkspaceCwd(workspace, sessionId)
  expect(cwd).toBe(realpathSync(worktree.path))
  expect(cwd).not.toBe(realpathSync(repo))
  expect(new ElectronRuntimeWorkspaceStore().resolveWorkspaceContext({ workspaceId: workspace.id, sessionId }).cwd)
    .toBe(cwd)
  writeFileSync(join(cwd, 'only-in-session.txt'), 'isolated')
  expect(readFileSync(join(cwd, 'only-in-session.txt'), 'utf8')).toBe('isolated')
  expect(Bun.spawnSync(['git', '-C', repo, 'status', '--porcelain']).stdout.toString()).toBe('')
  const other = join(root, 'g1-a07-other-repo')
  mkdirSync(other)
  expect(Bun.spawnSync(['git', 'init', '--quiet', other]).exitCode).toBe(0)
  expect(() => resolveDevelopmentWorktree(other, sessionDir)).toThrow('绑定的仓库已变化')
  // Project 授权来自正式工作区绑定与项目知识关联；伪造其他项目 ID 不可继承 A 的知识。
  expect(bindWorkspaceToProject(projectA.id, workspace.id)).not.toBeNull()
  const source = createSource({ type: 'vault', name: 'G1 A07 文档', locator: join(root, 'a07-vault') })
  const kb = createKnowledgeBase({ name: 'G1 A07 私有知识库', sourceIds: [source.id] })
  bindProjectKnowledge({ projectId: projectA.id, knowledgeBaseId: kb.id })
  expect(bindWorkspaceToProject(projectB.id, workspace.id)).not.toBeNull()
  const otherSource = createSource({ type: 'vault', name: 'G1 A07 B 文档', locator: join(root, 'a07-vault-b') })
  const otherKb = createKnowledgeBase({ name: 'G1 A07 B 私有知识库', sourceIds: [otherSource.id] })
  bindProjectKnowledge({ projectId: projectB.id, knowledgeBaseId: otherKb.id })
  const scope = (projectId: string) => resolveRetrievableScope({ sessionId,
    sessionMeta: { knowledgeScopeMode: 'project', projectId, workspaceId: workspace.id } })
  expect(scope(projectA.id).knowledgeBaseIds).toEqual([kb.id])
  expect(scope(projectB.id).knowledgeBaseIds).toEqual([otherKb.id])
  expect(scope(projectA.id).knowledgeBaseIds).not.toContain(otherKb.id)
  expect(unbindWorkspaceFromProject(projectA.id, workspace.id)).toBe(true)
  expect(scope(projectA.id).knowledgeBaseIds).toEqual([])
  expect(scope(projectB.id).knowledgeBaseIds).toEqual([otherKb.id])
})

test('A07：知识工具使用持久会话权限，跨项目文档与撤权后的旧 documentId 均拒绝', async () => {
  const workspace = createAgentWorkspace('G1 A07 知识工具工作区')
  const projectA = createProject({ title: 'G1 知识项目 A', description: '' })
  const projectB = createProject({ title: 'G1 知识项目 B', description: '' })
  expect(bindWorkspaceToProject(projectA.id, workspace.id)).not.toBeNull()
  expect(bindWorkspaceToProject(projectB.id, workspace.id)).not.toBeNull()
  const vaultA = join(root, 'g1-a07-tools-a')
  const vaultB = join(root, 'g1-a07-tools-b')
  mkdirSync(vaultA); mkdirSync(vaultB)
  writeFileSync(join(vaultA, 'a.md'), '# A 项目\n\n唯一令牌 AlphaCanaryOnly。\n')
  writeFileSync(join(vaultB, 'b.md'), '# B 项目\n\n唯一令牌 BetaCanaryOnly。\n')
  const sourceA = createSource({ type: 'vault', name: 'G1 工具 A 来源', locator: vaultA })
  const sourceB = createSource({ type: 'vault', name: 'G1 工具 B 来源', locator: vaultB })
  const kbA = createKnowledgeBase({ name: 'G1 工具 A 库', sourceIds: [sourceA.id] })
  const kbB = createKnowledgeBase({ name: 'G1 工具 B 库', sourceIds: [sourceB.id] })
  bindProjectKnowledge({ projectId: projectA.id, knowledgeBaseId: kbA.id })
  bindProjectKnowledge({ projectId: projectB.id, knowledgeBaseId: kbB.id })
  const indexed = await indexAllEnabledSources()
  expect(indexed.failed).toBe(0)
  const session = createAgentSession('G1 限域会话', undefined, workspace.id)
  updateAgentSessionMeta(session.id, { projectId: projectA.id, knowledgeScopeMode: 'project' })
  const ctx = bindTestToolContext({ sessionId: session.id, cwd: getAgentSessionWorkspacePath(workspace.slug, session.id) })
  const allowed = await executeSearchKnowledgeTool({ query: 'AlphaCanaryOnly' }, ctx)
  expect(allowed.isError ?? false).toBe(false)
  const documentId = /documentId: (\S+)/.exec(allowed.content)?.[1]
  expect(documentId).toBeTruthy()
  const forbidden = (await openKnowledgeIndexStore()).knowledge.listDocuments([kbB.id])[0]!
  const outside = await executeReadKnowledgeSourceTool({ documentId: forbidden.id }, ctx)
  expect(outside.isError).toBe(true)
  expect(outside.content).not.toContain('BetaCanaryOnly')
  expect(unbindWorkspaceFromProject(projectA.id, workspace.id)).toBe(true)
  const revoked = await executeReadKnowledgeSourceTool({ documentId }, ctx)
  expect(revoked.isError).toBe(true)
  expect(revoked.content).not.toContain('AlphaCanaryOnly')
  const searchAfterRevocation = await executeSearchKnowledgeTool({ query: 'AlphaCanaryOnly' }, ctx)
  expect(searchAfterRevocation.isError).toBe(true)
})

test('隔离 Git 项目完成无模型的双角色命令、预算和暂停纵向切片', async () => {
  const project = createProject({ title: 'Project Pilot G1 隔离样例', description: '仅确定性验收，不调用模型' })
  const policy = savePilotPolicyDraft(project.id, { workspaceId, employeeIds: ['executor', 'reviewer'],
    executorEmployeeId: 'executor', reviewerEmployeeId: 'reviewer', channelId, modelId,
    maxCostMicros: 1_200, maxRuns: 2, maxRework: 1, expiresAt: now + 3_600_000 }, null)
  const preflight = evaluatePilotPolicyBindings(project.id, policy, { projectExists: true,
    workspace: { rootPath: repo }, gitMarkerExists: Bun.file(join(repo, '.git', 'HEAD')).size > 0,
    channel: { enabled: true, models: [{ id: modelId, enabled: true }] },
    employees: [employee('executor'), employee('reviewer')] }, now)
  expect(preflight.bindingsValid).toBe(false)
  expect(preflight.blockers).toEqual([
    '员工 executor 的 Runtime 不支持 Pilot 单次费用超额停止阈值',
    '员工 reviewer 的 Runtime 不支持 Pilot 单次费用超额停止阈值',
  ])
  expect(policy.state).toBe('paused')

  // 测试 grant 与已保存策略快照一致；本测试仍不调用模型或 Runtime。
  const grantId = `g1-grant-${project.id}`
  insertPilotGrantFixture({ grantId, projectId: project.id, workspaceId, channelId, modelId,
    maxCostMicros: 1_200, maxRuns: 2, maxRework: 1, expiresAt: policy.expiresAt, createdAt: now })
  const upstream = createTask(project.id, { title: '依赖任务', description: '' })
  const executionTask = createTask(project.id, { title: '实现样例变更', description: '', workspaceId,
    assignee: { userId: 'agent-executor', displayName: '执行员工' } })
  createTaskDependency(executionTask.id, upstream.id)
  const command = (taskId: string, role: 'executor' | 'reviewer', ordinal: number) => {
    const task = getTask(taskId)!
    return { commandId: `g1-command-${project.id}-${ordinal}`, projectId: project.id, grantId,
      idempotencyKey: `g1-${role}-${ordinal}`, taskId, sourceVersion: task.updatedAt,
      sourceHash: hashPilotTaskSource(task), employeeId: role, role, reworkOrdinal: 0 }
  }
  expect(() => reserveAndQueuePilotCommand(command(executionTask.id, 'executor', 1),
    { executionId: `g1-execution-${project.id}`, prompt: '实现样例变更' })).toThrow('依赖尚未解除')
  updateTask(upstream.id, { status: 'completed' })
  const first = reserveAndQueuePilotCommand(command(executionTask.id, 'executor', 1),
    { executionId: `g1-execution-${project.id}`, prompt: '实现样例变更' })
  expect(first.execution.status).toBe('queued')
  expect(reserveAndQueuePilotCommand(command(executionTask.id, 'executor', 1),
    { executionId: first.execution.id, prompt: '实现样例变更' }).execution.id).toBe(first.execution.id)

  const reviewTask = createTask(project.id, { title: '技术评审样例', description: '', workspaceId,
    assignee: { userId: 'agent-reviewer', displayName: '技术评审员工' } })
  const second = reserveAndQueuePilotCommand(command(reviewTask.id, 'reviewer', 2),
    { executionId: `g1-review-${project.id}`, prompt: '评审样例变更' })
  expect(second.command.role).toBe('reviewer')
  expect(getPilotGrantBudgetUsage(grantId)).toEqual({ runReservations: 2, committedCostMicros: 1_200 })
  const thirdTask = createTask(project.id, { title: '超额任务', description: '', workspaceId,
    assignee: { userId: 'agent-executor', displayName: '执行员工' } })
  expect(() => reserveAndQueuePilotCommand(command(thirdTask.id, 'executor', 3),
    { executionId: `g1-over-budget-${project.id}`, prompt: '不应派发' })).toThrow('执行次数额度已耗尽')
  updateTask(executionTask.id, { title: '来源已变化的任务' })
  expect(() => reserveAndQueuePilotCommand(first.command,
    { executionId: first.execution.id, prompt: '实现样例变更' })).toThrow('命令来源已变化')
  const ordinary = createAgentExecution({ id: `ordinary-${project.id}`, projectId: project.id,
    entityType: 'task', entityId: executionTask.id, agentId: 'executor', sessionId: '', prompt: '普通执行' })
  const impact = previewPilotGrantPauseImpact(grantId)
  expect(impact.queued.map((item) => item.executionId)).toEqual([first.execution.id, second.execution.id].sort())
  expect(confirmPilotGrantPause(impact, []).cancelledExecutionIds).toEqual(impact.queued.map((item) => item.executionId))
  expect(getAgentExecution(first.execution.id)?.status).toBe('cancelled')
  expect(getAgentExecution(second.execution.id)?.status).toBe('cancelled')
  expect(getAgentExecution(ordinary.id)?.status).toBe('queued')
  closeProjectDb()
  await initProjectDb()
  expect(inspectPilotGrantPauseRecovery(grantId)).toEqual({ state: 'queue_reconciled', pendingStopExecutionIds: [] })
  expect(() => reserveAndQueuePilotCommand(command(reviewTask.id, 'reviewer', 3),
    { executionId: `late-${project.id}`, prompt: '不应继续派发' })).toThrow('活动授权不存在或已失效')
})

test('A01/A02：固定隔离 Git 仓库无页面双并行派发，依赖事件后自动续派', async () => {
  expect(Bun.file(join(repo, '.git', 'HEAD')).size).toBeGreaterThan(0)
  const executor = createAgentEmployee({ name: 'G1 后台执行', role: '工程师', description: '',
    channelId, modelId, workspaceId, workspaceIds: [workspaceId], runtime: 'proma', executionProfile: 'development' })
  const reviewer = createAgentEmployee({ name: 'G1 后台评审', role: '技术评审', description: '',
    channelId, modelId, workspaceId, workspaceIds: [workspaceId], runtime: 'proma', executionProfile: 'development' })
  const project = createProject({ title: 'G1 无页面并行依赖', description: '同一隔离 Git 仓库的确定性事件链' })
  const grantId = `g1-grant-${project.id}`
  insertPilotGrantFixture({ grantId, projectId: project.id, workspaceId, channelId, modelId,
    executorEmployeeId: executor.id, reviewerEmployeeId: reviewer.id,
    maxCostMicros: 1_800, maxRuns: 3, maxRework: 0, expiresAt: now + 3_600_000, createdAt: now })
  const makeTask = (title: string) => createTask(project.id, { title, description: '仅入账，不触达模型', workspaceId,
    assignee: { userId: `agent-${executor.id}`, displayName: executor.name } })
  const upstream = makeTask('并行上游')
  const parallel = makeTask('独立并行')
  const downstream = makeTask('依赖上游')
  createTaskDependency(downstream.id, upstream.id)
  const pending = await getCurrentPilotIntents(project.id)
  expect(pending.find((item) => item.sourceId === downstream.id)?.kind).toBe('dependency_wait')
  const stop = startPilotBackgroundReconcile(backgroundFixture)
  try {
    await waitForPilot(() => (getProjectDb().prepare('SELECT count(*) AS n FROM pilot_commands WHERE project_id = ?')
      .get(project.id) as { n: number }).n === 2)
    const first = getProjectDb().prepare('SELECT source_task_id FROM pilot_commands WHERE project_id = ?')
      .all(project.id) as Array<{ source_task_id: string }>
    expect(new Set(first.map((item) => item.source_task_id))).toEqual(new Set([upstream.id, parallel.id]))
    expect(getPilotGrantBudgetUsage(grantId).runReservations).toBe(2)
    await updateTaskWithEvents(upstream.id, { status: 'completed' }, { source: 'system' })
    await waitForPilot(() => (getProjectDb().prepare('SELECT count(*) AS n FROM pilot_commands WHERE source_task_id = ?')
      .get(downstream.id) as { n: number }).n === 1)
    expect(getPilotGrantBudgetUsage(grantId).runReservations).toBe(3)
    expect(listAgentExecutionsByProject(project.id)).toHaveLength(3)
  } finally {
    stop()
  }
})

test('A03：固定 Git 夹具后台评审→限额返工→再审通过，业务验收保持人工', async () => {
  const executor = createAgentEmployee({ name: 'G1 缺陷执行', role: '工程师', description: '',
    channelId, modelId, workspaceId, workspaceIds: [workspaceId], runtime: 'proma', executionProfile: 'development' })
  const reviewer = createAgentEmployee({ name: 'G1 缺陷评审', role: '技术评审', description: '',
    channelId, modelId, workspaceId, workspaceIds: [workspaceId], runtime: 'proma', executionProfile: 'development' })
  const project = createProject({ title: 'G1 有限返工', description: '确定性模拟缺陷，不调用模型' })
  const grantId = `g1-grant-${project.id}`
  insertPilotGrantFixture({ grantId, projectId: project.id, workspaceId, channelId, modelId,
    executorEmployeeId: executor.id, reviewerEmployeeId: reviewer.id,
    maxCostMicros: 2_400, maxRuns: 4, maxRework: 1, expiresAt: now + 3_600_000, createdAt: now })
  const task = createTask(project.id, { title: '修复预设边界缺陷', description: 'sum(-1, 1) 应为 0', workspaceId,
    assignee: { userId: `agent-${executor.id}`, displayName: executor.name } })
  const owner = `agent-${executor.id}`
  const commandRows = () => getProjectDb().prepare(`SELECT id, execution_id, role, rework_ordinal
    FROM pilot_commands WHERE project_id = ? ORDER BY created_at, id`).all(project.id) as Array<{
      id: string; execution_id: string; role: string; rework_ordinal: number
    }>
  const settle = (row: ReturnType<typeof commandRows>[number], summary: string) => {
    getProjectDb().prepare("UPDATE pilot_commands SET state = 'settled', actual_cost_micros = 40 WHERE id = ?").run(row.id)
    updateAgentExecution(row.execution_id, { status: 'completed', completedAt: Date.now(), resultSummary: summary })
  }
  const stop = startPilotBackgroundReconcile(backgroundFixture)
  try {
    await waitForPilot(() => commandRows().length === 1)
    const first = commandRows()[0]!
    expect([first.role, first.rework_ordinal]).toEqual(['executor', 0])
    settle(first, '【AI 交付待确认】初版遗漏负数边界')
    await updateTaskWithEvents(task.id, { status: 'paused', completionNotes: '【AI 交付待确认】初版遗漏负数边界' }, { source: 'system' })
    const decision = updateProjectChain(project.id, 0, { kind: 'decision', title: '修复方向', rationale: '补边界测试', evidence: 'fixture' })
    const draft = updateProjectChainAsActor(project.id, decision.revision, {
      kind: 'draft', taskId: task.id, title: '初版交付', content: '故意遗漏负数边界', criteria: '边界测试通过',
      recipient: 'reviewer-1', decisionIds: [decision.decisions[0]!.id], executionId: first.execution_id,
      responsibilities: { ownerId: owner, reviewerId: 'reviewer-1', recipientId: 'reviewer-1' },
    }, owner)
    updateProjectChainAsActor(project.id, draft.revision, { kind: 'submit', draftId: draft.drafts[0]!.id }, owner)
    await waitForPilot(() => commandRows().length === 2)
    const review = commandRows().find((row) => row.role === 'reviewer' && row.rework_ordinal === 0)!
    expect(review).toBeDefined()
    settle(review, '【评审结论：返工：负数边界未覆盖】')
    await updateTaskWithEvents(task.id, { completionNotes: '【评审结论：返工：负数边界未覆盖】' }, { source: 'system' })
    await waitForPilot(() => commandRows().length === 3)
    const rework = commandRows().find((row) => row.role === 'executor' && row.rework_ordinal === 1)!
    expect(rework).toBeDefined()
    settle(rework, '【AI 交付待确认】补全负数边界')
    await updateTaskWithEvents(task.id, { completionNotes: '【AI 交付待确认】补全负数边界' }, { source: 'system' })
    const updated = updateProjectChainAsActor(project.id, draft.revision + 1, {
      kind: 'draft', taskId: task.id, title: '返工交付 v2', content: '补全负数边界测试', criteria: '边界测试通过',
      recipient: 'reviewer-1', decisionIds: [decision.decisions[0]!.id], executionId: rework.execution_id,
      responsibilities: { ownerId: owner, reviewerId: 'reviewer-1', recipientId: 'reviewer-1' },
    }, owner)
    updateProjectChainAsActor(project.id, updated.revision, { kind: 'submit', draftId: updated.drafts.find((item) => item.executionId === rework.execution_id)!.id }, owner)
    await waitForPilot(() => commandRows().length === 4)
    const rereview = commandRows().find((row) => row.role === 'reviewer' && row.rework_ordinal === 1)!
    expect(rereview).toBeDefined()
    settle(rereview, '【评审结论：通过】')
    await updateTaskWithEvents(task.id, { completionNotes: '【评审结论：通过】' }, { source: 'system' })
    await Bun.sleep(60)
    expect(commandRows().map((row) => [row.role, row.rework_ordinal])).toEqual([
      ['executor', 0], ['reviewer', 0], ['executor', 1], ['reviewer', 1],
    ])
    expect(getPilotGrantBudgetUsage(grantId).runReservations).toBe(4)
    expect(getTask(task.id)?.status).toBe('paused')
  } finally {
    stop()
  }
})

test('A04/A05：固定隔离 Git 仓库询问后旧版拒绝、批准自动续跑且重复答复不重放', async () => {
  const executor = createAgentEmployee({ name: 'G1 审批执行', role: '工程师', description: '',
    channelId, modelId, workspaceId, workspaceIds: [workspaceId], runtime: 'proma', executionProfile: 'development' })
  const reviewer = createAgentEmployee({ name: 'G1 审批评审', role: '技术评审', description: '',
    channelId, modelId, workspaceId, workspaceIds: [workspaceId], runtime: 'proma', executionProfile: 'development' })
  const project = createProject({ title: 'G1 审批续跑', description: '无 Provider 测试' })
  const grantId = `g1-grant-${project.id}`
  insertPilotGrantFixture({ grantId, projectId: project.id, workspaceId, channelId, modelId,
    executorEmployeeId: executor.id, reviewerEmployeeId: reviewer.id,
    maxCostMicros: 1_200, maxRuns: 2, maxRework: 0, expiresAt: now + 3_600_000, createdAt: now })
  const task = createTask(project.id, { title: '需要人工答复', description: '仅模拟执行结果', workspaceId,
    assignee: { userId: `agent-${executor.id}`, displayName: executor.name } })
  const stop = startPilotBackgroundReconcile(backgroundFixture)
  try {
    await waitForPilot(() => (getProjectDb().prepare('SELECT count(*) AS n FROM pilot_commands WHERE source_task_id = ?')
      .get(task.id) as { n: number }).n === 1)
    const command = getProjectDb().prepare('SELECT id, execution_id FROM pilot_commands WHERE source_task_id = ?')
      .get(task.id) as { id: string; execution_id: string }
    const summary = '【需要人工：提问】目标分支名称？'
    getProjectDb().prepare("UPDATE pilot_commands SET state = 'settled', actual_cost_micros = 30 WHERE id = ?").run(command.id)
    updateAgentExecution(command.execution_id, { status: 'completed', completedAt: Date.now(), resultSummary: summary })
    await updateTaskWithEvents(task.id, { status: 'paused', completionNotes: summary }, { source: 'system' })
    const stale = (await listPilotInbox(project.id)).find((item) => item.sourceType === 'approval')!
    expect(stale).toMatchObject({ taskId: task.id, sourceVersion: getTask(task.id)!.updatedAt })
    await updateTaskWithEvents(task.id, { description: '目标仍需确认' }, { source: 'system' })
    await expect(resolvePilotApproval(project.id, task.id, 'approved',
      { sourceVersion: stale.sourceVersion, note: 'main' })).rejects.toThrow('版本已失效')
    expect((getProjectDb().prepare('SELECT count(*) AS n FROM pilot_commands WHERE source_task_id = ?')
      .get(task.id) as { n: number }).n).toBe(1)
    const current = (await listPilotInbox(project.id)).find((item) => item.sourceType === 'approval')!
    await resolvePilotApproval(project.id, task.id, 'approved', { sourceVersion: current.sourceVersion, note: 'main' })
    await waitForPilot(() => (getProjectDb().prepare('SELECT count(*) AS n FROM pilot_commands WHERE source_task_id = ?')
      .get(task.id) as { n: number }).n === 2)
    await expect(resolvePilotApproval(project.id, task.id, 'approved',
      { sourceVersion: current.sourceVersion, note: '重复批准' })).rejects.toThrow('没有待答复')
    expect(getPilotGrantBudgetUsage(grantId).runReservations).toBe(2)
    expect((await getCurrentPilotIntents(project.id)).some((item) => item.kind === 'approval_request')).toBe(false)
  } finally {
    stop()
  }
})

test('两个隔离 Git 项目不能混用 grant、任务或工作区；暂停一方不撤销另一方', () => {
  const secondRepo = join(root, 'other-sample-repo')
  mkdirSync(secondRepo)
  const initialized = Bun.spawnSync(['git', 'init', '--quiet', secondRepo])
  if (initialized.exitCode !== 0) throw new Error('第二个 G1 Git 样例项目创建失败')
  const a = createProject({ title: '隔离 A', description: '' })
  const b = createProject({ title: '隔离 B', description: '' })
  const grantA = `grant-${a.id}`
  const grantB = `grant-${b.id}`
  const workspaceB = 'g1-isolated-git-b'
  const insertGrant = (grantId: string, projectId: string, workspace: string) => insertPilotGrantFixture({
    grantId, projectId, workspaceId: workspace, channelId, modelId, maxCostMicros: 600,
    maxRuns: 1, maxRework: 0, expiresAt: now + 3_600_000, createdAt: now,
  })
  insertGrant(grantA, a.id, workspaceId)
  insertGrant(grantB, b.id, workspaceB)
  const taskA = createTask(a.id, { title: '相近任务', description: '', workspaceId,
    assignee: { userId: 'agent-executor', displayName: '执行员工' } })
  const taskB = createTask(b.id, { title: '相近任务', description: '', workspaceId: workspaceB,
    assignee: { userId: 'agent-executor', displayName: '执行员工' } })
  const input = (projectId: string, grantId: string, taskId: string) => {
    const task = getTask(taskId)!
    return { commandId: `command-${projectId}`, projectId, grantId, idempotencyKey: 'first',
      taskId, sourceVersion: task.updatedAt, sourceHash: hashPilotTaskSource(task),
      employeeId: 'executor', role: 'executor' as const, reworkOrdinal: 0 }
  }
  expect(Bun.file(join(repo, '.git', 'HEAD')).size).toBeGreaterThan(0)
  expect(Bun.file(join(secondRepo, '.git', 'HEAD')).size).toBeGreaterThan(0)
  expect(() => reserveAndQueuePilotCommand(input(b.id, grantA, taskB.id),
    { executionId: `wrong-${b.id}`, prompt: '不得跨项目' })).toThrow('活动授权不存在或已失效')
  expect(() => reserveAndQueuePilotCommand(input(a.id, grantA, taskB.id),
    { executionId: `wrong-${a.id}`, prompt: '不得混用任务' })).toThrow('任务、项目、工作区或负责人不匹配')
  const wrongWorkspaceTask = createTask(a.id, { title: '错工作区', description: '', workspaceId: workspaceB,
    assignee: { userId: 'agent-executor', displayName: '执行员工' } })
  expect(() => reserveAndQueuePilotCommand(input(a.id, grantA, wrongWorkspaceTask.id),
    { executionId: `wrong-workspace-${a.id}`, prompt: '不得混用工作区' }))
    .toThrow('任务、项目、工作区或负责人不匹配')
  const runA = reserveAndQueuePilotCommand(input(a.id, grantA, taskA.id),
    { executionId: `execution-${a.id}`, prompt: 'A 项目' })
  const runB = reserveAndQueuePilotCommand(input(b.id, grantB, taskB.id),
    { executionId: `execution-${b.id}`, prompt: 'B 项目' })
  confirmPilotGrantPause(previewPilotGrantPauseImpact(grantA), [])
  expect(getAgentExecution(runA.execution.id)?.status).toBe('cancelled')
  expect(getAgentExecution(runB.execution.id)?.status).toBe('queued')
})


test('A06：固定 Git 夹具预览变更拒绝、逐项暂停与预算/过期阻断', () => {
  const project = createProject({ title: 'G1 暂停预算过期', description: '' })
  const grantId = `grant-${project.id}`
  insertPilotGrantFixture({ grantId, projectId: project.id, workspaceId, channelId, modelId,
    maxCostMicros: 1_800, maxRuns: 3, maxRework: 0, expiresAt: now + 3_600_000, createdAt: now })
  const queue = (ordinal: number) => {
    const task = createTask(project.id, { title: `暂停任务 ${ordinal}`, description: '', workspaceId,
      assignee: { userId: 'agent-executor', displayName: '执行员工' } })
    const input = { commandId: `g1-a06-${project.id}-${ordinal}`, projectId: project.id, grantId,
      idempotencyKey: `a06-${ordinal}`, taskId: task.id, sourceVersion: task.updatedAt,
      sourceHash: hashPilotTaskSource(task), employeeId: 'executor', role: 'executor' as const, reworkOrdinal: 0 }
    const queued = reserveAndQueuePilotCommand(input, { executionId: `g1-a06-execution-${project.id}-${ordinal}`, prompt: '不发 Provider' })
    return { input, queued }
  }
  const first = queue(1)
  const stale = previewPilotGrantPauseImpact(grantId)
  const running = queue(2)
  expect(() => confirmPilotGrantPause(stale, [])).toThrow('影响面已变化')
  updateAgentExecution(running.queued.execution.id, { status: 'running', sessionId: 'g1-running-session' })
  getProjectDb().prepare("UPDATE pilot_commands SET state = 'running' WHERE id = ?").run(running.input.commandId)
  const impact = previewPilotGrantPauseImpact(grantId)
  expect(impact.queued.map((item) => item.executionId)).toEqual([first.queued.execution.id])
  expect(impact.running.map((item) => item.executionId)).toEqual([running.queued.execution.id])
  expect(() => confirmPilotGrantPause(impact, [])).toThrow('逐项选择')
  const result = confirmPilotGrantPause(impact, [{ executionId: running.queued.execution.id, disposition: 'request_stop' }])
  expect(result.cancelledExecutionIds).toEqual([first.queued.execution.id])
  expect(result.pendingStopExecutionIds).toEqual([running.queued.execution.id])
  expect(getAgentExecution(first.queued.execution.id)?.status).toBe('cancelled')
  expect(getAgentExecution(running.queued.execution.id)?.status).toBe('running')
  expect(inspectPilotGrantPauseRecovery(grantId).state).toBe('needs_attention')
  const third = createTask(project.id, { title: '撤权后不得启动', description: '', workspaceId,
    assignee: { userId: 'agent-executor', displayName: '执行员工' } })
  const input = { ...first.input, commandId: `g1-a06-late-${project.id}`, idempotencyKey: 'late',
    taskId: third.id, sourceVersion: third.updatedAt, sourceHash: hashPilotTaskSource(third) }
  expect(() => reserveAndQueuePilotCommand(input, { executionId: `g1-a06-late-execution-${project.id}`, prompt: '拒绝' }))
    .toThrow('活动授权不存在或已失效')
  // 独立授权用尽次数与过期时均不产生新命令；未决 running 保持占额，不自动释放。
  const capped = createProject({ title: 'G1 预算耗尽', description: '' })
  const capGrantId = `grant-${capped.id}`
  insertPilotGrantFixture({ grantId: capGrantId, projectId: capped.id, workspaceId, channelId, modelId,
    maxCostMicros: 600, maxRuns: 1, maxRework: 0, expiresAt: now + 3_600_000, createdAt: now })
  const capTask = createTask(capped.id, { title: '一次额度', description: '', workspaceId,
    assignee: { userId: 'agent-executor', displayName: '执行员工' } })
  const capInput = { ...input, commandId: `g1-cap-${capped.id}-1`, projectId: capped.id, grantId: capGrantId,
    taskId: capTask.id, sourceVersion: capTask.updatedAt, sourceHash: hashPilotTaskSource(capTask) }
  reserveAndQueuePilotCommand(capInput, { executionId: `g1-cap-run-${capped.id}`, prompt: '占用一次' })
  const capNext = createTask(capped.id, { title: '第二次应拒绝', description: '', workspaceId,
    assignee: { userId: 'agent-executor', displayName: '执行员工' } })
  expect(() => reserveAndQueuePilotCommand({ ...capInput, commandId: `g1-cap-${capped.id}-2`, idempotencyKey: 'cap-next',
    taskId: capNext.id, sourceVersion: capNext.updatedAt, sourceHash: hashPilotTaskSource(capNext) },
  { executionId: `g1-cap-denied-${capped.id}`, prompt: '拒绝' })).toThrow('执行次数额度已耗尽')
  const expired = createProject({ title: 'G1 授权已过期', description: '' })
  const expiredGrant = `grant-${expired.id}`
  insertPilotGrantFixture({ grantId: expiredGrant, projectId: expired.id, workspaceId, channelId, modelId,
    maxCostMicros: 600, maxRuns: 1, maxRework: 0, expiresAt: now + 3_600_000, createdAt: now })
  const expiredTask = createTask(expired.id, { title: '过期拒绝', description: '', workspaceId,
    assignee: { userId: 'agent-executor', displayName: '执行员工' } })
  expect(() => reserveAndQueuePilotCommand({ ...capInput, commandId: `g1-expired-${expired.id}`, projectId: expired.id,
    grantId: expiredGrant, idempotencyKey: 'expired', taskId: expiredTask.id,
    sourceVersion: expiredTask.updatedAt, sourceHash: hashPilotTaskSource(expiredTask) },
  { executionId: `g1-expired-execution-${expired.id}`, prompt: '拒绝' }, now + 3_600_001)).toThrow('活动授权不存在或已失效')
})

test('A09a 局部：审批凭据写入失败并重开，任务未假批准且可安全重试', async () => {
  const executor = createAgentEmployee({ name: 'G1 崩溃审批执行', role: '工程师', description: '',
    channelId, modelId, workspaceId, workspaceIds: [workspaceId], runtime: 'proma', executionProfile: 'development' })
  const reviewer = createAgentEmployee({ name: 'G1 崩溃审批评审', role: '技术评审', description: '',
    channelId, modelId, workspaceId, workspaceIds: [workspaceId], runtime: 'proma', executionProfile: 'development' })
  const project = createProject({ title: 'G1 审批事务回滚', description: '' })
  const grantId = `grant-${project.id}`
  insertPilotGrantFixture({ grantId, projectId: project.id, workspaceId, channelId, modelId,
    executorEmployeeId: executor.id, reviewerEmployeeId: reviewer.id,
    maxCostMicros: 1_200, maxRuns: 2, maxRework: 0, expiresAt: now + 3_600_000, createdAt: now })
  const task = createTask(project.id, { title: '审批事务', description: '', workspaceId,
    assignee: { userId: `agent-${executor.id}`, displayName: executor.name } })
  const source = getTask(task.id)!
  const first = reserveAndQueuePilotCommand({ commandId: `command-${project.id}`, projectId: project.id, grantId,
    idempotencyKey: 'initial', taskId: task.id, sourceVersion: source.updatedAt, sourceHash: hashPilotTaskSource(source),
    employeeId: executor.id, role: 'executor', reworkOrdinal: 0 },
  { executionId: `execution-${project.id}`, prompt: '模拟完成请求' })
  const summary = '【需要人工：决策】是否继续？'
  getProjectDb().prepare("UPDATE pilot_commands SET state = 'settled', actual_cost_micros = 30 WHERE id = ?").run(first.command.commandId)
  updateAgentExecution(first.execution.id, { status: 'completed', completedAt: Date.now(), resultSummary: summary })
  updateTask(task.id, { status: 'paused', completionNotes: summary })
  const version = getTask(task.id)!.updatedAt
  getProjectDb().exec(`CREATE TRIGGER pilot_g1_approval_abort BEFORE INSERT ON pilot_approval_resolutions
    WHEN NEW.task_id = '${task.id}' BEGIN SELECT RAISE(ABORT, 'approval fixture interrupted'); END`)
  await expect(resolvePilotApproval(project.id, task.id, 'approved', { sourceVersion: version, note: '继续' }))
    .rejects.toThrow('approval fixture interrupted')
  closeProjectDb()
  await initProjectDb()
  expect(getTask(task.id)).toMatchObject({ status: 'paused', updatedAt: version, completionNotes: summary })
  expect(getProjectDb().prepare('SELECT count(*) AS n FROM pilot_approval_resolutions WHERE task_id = ?').get(task.id))
    .toEqual({ n: 0 })
  getProjectDb().exec('DROP TRIGGER pilot_g1_approval_abort')
  await resolvePilotApproval(project.id, task.id, 'approved', { sourceVersion: version, note: '继续' })
  expect(getTask(task.id)?.status).toBe('pending')
  expect(getProjectDb().prepare('SELECT count(*) AS n FROM pilot_approval_resolutions WHERE task_id = ?').get(task.id))
    .toEqual({ n: 1 })
})

// 两次子进程握手各有 15 秒上限，外层还需留出强杀和重开数据库的时间。
test('A09a 子进程强制终止：审批提交前不假批准，提交后不重放', async () => {
  const executor = createAgentEmployee({ name: 'G1 子进程执行', role: '工程师', description: '',
    channelId, modelId, workspaceId, workspaceIds: [workspaceId], runtime: 'proma', executionProfile: 'development' })
  const reviewer = createAgentEmployee({ name: 'G1 子进程评审', role: '技术评审', description: '',
    channelId, modelId, workspaceId, workspaceIds: [workspaceId], runtime: 'proma', executionProfile: 'development' })
  const project = createProject({ title: 'G1 子进程中断审批', description: '' })
  const grantId = `grant-${project.id}`
  insertPilotGrantFixture({ grantId, projectId: project.id, workspaceId, channelId, modelId,
    executorEmployeeId: executor.id, reviewerEmployeeId: reviewer.id, maxCostMicros: 1_200,
    maxRuns: 2, maxRework: 0, expiresAt: now + 3_600_000, createdAt: now })
  const task = createTask(project.id, { title: '崩溃窗口询问', description: '', workspaceId,
    assignee: { userId: `agent-${executor.id}`, displayName: executor.name } })
  const input = { commandId: `command-${project.id}`, projectId: project.id, grantId, idempotencyKey: 'initial',
    taskId: task.id, sourceVersion: task.updatedAt, sourceHash: hashPilotTaskSource(task),
    employeeId: executor.id, role: 'executor' as const, reworkOrdinal: 0 }
  const first = reserveAndQueuePilotCommand(input, { executionId: `execution-${project.id}`, prompt: '合成询问' })
  const summary = '【需要人工：提问】是否继续？'
  getProjectDb().prepare("UPDATE pilot_commands SET state = 'settled', actual_cost_micros = 30 WHERE id = ?").run(first.command.commandId)
  updateAgentExecution(first.execution.id, { status: 'completed', completedAt: Date.now(), resultSummary: summary })
  updateTask(task.id, { status: 'paused', completionNotes: summary })
  const version = getTask(task.id)!.updatedAt
  const killAt = async (mode: 'before' | 'after') => {
    // 测试驱动是 sql.js 内存镜像；关闭父句柄后才启动子进程，防止父镜像覆盖子进程已提交的磁盘快照。
    closeProjectDb()
    let child: ReturnType<typeof Bun.spawn> | undefined
    let signalCode: string | null = null
    let readyTimeout: ReturnType<typeof setTimeout> | undefined
    try {
      child = Bun.spawn(['bun', '--preload', join(import.meta.dir, '../../../../../tests/electron-mock.preload.ts'),
        join(import.meta.dir, 'project-pilot-crash-child.ts'), mode, project.id, task.id, String(version)], {
        cwd: import.meta.dir, env: { ...process.env, PROMA_TEST_CONFIG_DIR: root }, stdout: 'pipe', stderr: 'pipe',
      })
      const marker = mode === 'before' ? 'READY_BEFORE' : 'READY_AFTER'
      const outputStream = child.stdout
      if (!outputStream || typeof outputStream === 'number') throw new Error('G1 子进程标准输出不可读')
      const reader = outputStream.getReader()
      const output = await Promise.race([
        (async () => {
          let text = ''
          while (!text.includes(marker)) {
            const chunk = await reader.read()
            if (chunk.done) throw new Error(`G1 子进程提前退出：${text}`)
            text += new TextDecoder().decode(chunk.value)
          }
          return text
        })(),
        new Promise<never>((_, reject) => {
          readyTimeout = setTimeout(() => reject(new Error(`G1 子进程未发出就绪回执：${marker}`)), 15_000)
        }),
      ])
      expect(output).toContain(marker)
    } finally {
      clearTimeout(readyTimeout)
      try {
        if (child) {
          child.kill('SIGKILL')
          await child.exited
          signalCode = child.signalCode
        }
      } finally {
        await initProjectDb()
      }
    }
    expect(signalCode).toBe('SIGKILL')
  }
  await killAt('before')
  expect(getTask(task.id)).toMatchObject({ status: 'paused', completionNotes: summary, updatedAt: version })
  expect(getProjectDb().prepare('SELECT count(*) AS n FROM pilot_approval_resolutions WHERE task_id = ?').get(task.id)).toEqual({ n: 0 })
  await killAt('after')
  expect(getTask(task.id)).toMatchObject({ status: 'pending', completionNotes: `${summary}\n【人工批准】已确认继续` })
  expect(getProjectDb().prepare('SELECT count(*) AS n FROM pilot_approval_resolutions WHERE task_id = ?').get(task.id)).toEqual({ n: 1 })
  await expect(resolvePilotApproval(project.id, task.id, 'approved', { sourceVersion: version, note: '重复' }))
    .rejects.toThrow('没有待答复')
}, 45_000)

test('排队事务中断后重启无半成品，重试只生成一个命令与执行', async () => {
  const project = createProject({ title: 'G1 崩溃窗口样例', description: '' })
  const grantId = `grant-${project.id}`
  const task = createTask(project.id, { title: '可重试任务', description: '', workspaceId,
    assignee: { userId: 'agent-executor', displayName: '执行员工' } })
  insertPilotGrantFixture({ grantId, projectId: project.id, workspaceId, channelId, modelId,
    maxCostMicros: 600, maxRuns: 1, maxRework: 0, expiresAt: now + 3_600_000, createdAt: now })
  const input = { commandId: `command-${project.id}`, projectId: project.id, grantId, idempotencyKey: 'first',
    taskId: task.id, sourceVersion: task.updatedAt, sourceHash: hashPilotTaskSource(task),
    employeeId: 'executor', role: 'executor' as const, reworkOrdinal: 0 }
  const queue = { executionId: `execution-${project.id}`, prompt: '可重试任务' }
  getProjectDb().exec(`CREATE TRIGGER pilot_g1_abort BEFORE INSERT ON pilot_command_links
    WHEN NEW.command_id = '${input.commandId}' BEGIN SELECT RAISE(ABORT, 'fixture interrupted'); END`)
  expect(() => reserveAndQueuePilotCommand(input, queue)).toThrow('fixture interrupted')
  closeProjectDb()
  await initProjectDb()
  expect(getPilotGrantBudgetUsage(grantId)).toEqual({ runReservations: 0, committedCostMicros: 0 })
  expect(listAgentExecutionsByProject(project.id)).toEqual([])
  getProjectDb().exec('DROP TRIGGER pilot_g1_abort')
  const first = reserveAndQueuePilotCommand(input, queue)
  closeProjectDb()
  await initProjectDb()
  expect(reserveAndQueuePilotCommand(input, queue).command).toEqual(first.command)
  expect(listAgentExecutionsByProject(project.id)).toHaveLength(1)
  expect(getPilotGrantBudgetUsage(grantId)).toEqual({ runReservations: 1, committedCostMicros: 600 })
})
