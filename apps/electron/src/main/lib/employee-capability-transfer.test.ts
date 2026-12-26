import { afterAll, afterEach, beforeAll, expect, spyOn, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { approveApproval, createApproval, editApproval, getApproval, listApprovals, listPendingEmployeeCapabilityApprovals, resolveEmployeeCapabilityApproval, setApprovedChangeExecutor } from './approval-service'
import { runEmployeeCapabilityEvaluation } from './agent-employee-evaluation-service'
import { listBenchmarks, readBenchmark, readScoreboard } from './agent-runtime/eval/benchmark-store'
import * as evalRunner from './agent-runtime/eval/eval-runner'
import * as judge from './agent-runtime/eval/judge'
import { createChannel } from './channel-manager'
import { executeApprovedChange } from './proactive-approved-change-executor'
import { formatCorrection } from '../../types/learning-review'
import * as store from './project-sqlite-store'

let configDir: string
const sourceMethod = '按顺序复核数量与日期'
const targetMethod = '保留已有验收记录'
const workspaceId = 'qa-target-workspace'
const hash = (value: string) => createHash('sha256').update(value).digest('hex')
const patches: Array<{ mockRestore(): void }> = []

beforeAll(async () => {
  configDir = mkdtempSync(join(tmpdir(), 'gravitas-employee-transfer-'))
  process.env.PROMA_TEST_CONFIG_DIR = configDir
  await store.initProjectDb()
  setApprovedChangeExecutor((approval) => executeApprovedChange(approval, { createSchedule: () => { throw new Error('意外创建日程') } }))
})
afterEach(() => patches.splice(0).forEach((patch) => patch.mockRestore()))
afterAll(() => {
  store.closeProjectDb()
  rmSync(configDir, { recursive: true, force: true })
  delete process.env.PROMA_TEST_CONFIG_DIR
})

function fixture(withCorrections = false) {
  const tested = createChannel({ name: '评测', provider: 'openai', baseUrl: 'https://example.invalid/v1', apiKey: 'fixture', enabled: true, models: [{ id: 'tested', name: 'tested', enabled: true }] })
  const scoring = createChannel({ name: '评判', provider: 'openai', baseUrl: 'https://example.invalid/v1', apiKey: 'fixture', enabled: true, models: [{ id: 'judge', name: 'judge', enabled: true }, { id: 'tested', name: 'tested', enabled: true }] })
  const source = store.createAgentEmployee({ name: '来源员工', role: '核对', description: '来源配置', channelId: tested.id })
  const target = store.createAgentEmployee({ name: '目标员工', role: '审核', description: '目标配置', channelId: tested.id, workspaceIds: [workspaceId] })
  const sourceVersion = store.createAgentEmployeeCapabilityVersion({ agentId: source.id, versionNumber: 1, scope: 'role', content: sourceMethod, contentHash: hash(sourceMethod), status: 'active', source: 'manual' })
  const roleVersion = store.createAgentEmployeeCapabilityVersion({ agentId: target.id, versionNumber: 1, scope: 'role', content: '按角色规定记录版本号', contentHash: hash('按角色规定记录版本号'), status: 'active', source: 'manual' })
  const targetVersion = store.createAgentEmployeeCapabilityVersion({ agentId: target.id, versionNumber: 2, scope: 'workspace', workspaceId, content: targetMethod, contentHash: hash(targetMethod), status: 'active', source: 'manual' })
  const sourceProject = store.createProject({ title: '来源项目', description: '' })
  const targetProjects = ['目标项目甲', '目标项目乙'].map((title) => store.createProject({ title, description: '' }))
  function seed(agentId: string, projectId: string, note: string, workspace?: string) {
    const task = store.createTask(projectId, { title: '核对任务', description: '' })
    return store.createAgentEmployeeLearningSample({
      agentId, projectId, taskId: task.id, executionId: `qa-${task.id}`,
      workspaceId: workspace, capabilityVersionIds: [], outcome: 'accepted', privacyStatus: 'sanitized', evidenceSummary: withCorrections ? formatCorrection('原文读取', note, '参考答案甲', '私有依据乙') : note,
    })
  }
  seed(source.id, sourceProject.id, '来源样本不得进入目标评测')
  const overlapping = seed(target.id, sourceProject.id, '来源项目中的目标样本也不得进入评测', workspaceId)
  const targetSamples = targetProjects.flatMap((project, i) => [1, 2].map((sample) => seed(target.id, project.id, `目标项目 ${i} 样本 ${sample}`, workspaceId)))
  return {
    source, target, sourceVersion, targetVersion, roleVersion, targetSamples, overlapping,
    input: { agentId: target.id, sourceAgentId: source.id, scope: 'workspace' as const, workspaceId, channelId: tested.id, modelId: 'tested', judgeChannelId: scoring.id, judgeModelId: 'judge' },
  }
}

function stubModels(candidateScore: number) {
  const prompts: string[] = []
  const statements: string[] = []
  const rubrics: string[] = []
  const delegate = spyOn(evalRunner, 'buildEvalDelegate').mockReturnValue(async (request) => {
    expect(request.target).toMatchObject({ type: 'employee_capability', scope: 'workspace', workspaceId })
    prompts.push(request.systemPrompt ?? '')
    statements.push(request.task)
    return { text: request.systemPrompt?.includes(sourceMethod) ? 'candidate' : 'baseline' }
  })
  const scorer = spyOn(judge, 'buildLlmJudgeScoreDelegate').mockReturnValue(async ({ agentOutput, rubric }) => {
    rubrics.push(JSON.stringify(rubric))
    return agentOutput === 'candidate' ? candidateScore : 60
  })
  patches.push(delegate, scorer)
  return { prompts, statements, rubrics }
}

test('纠错样本禁止同模型自评，独立评测时仅评分方收到标准和依据', async () => {
  const f = fixture(true)
  const initial = listBenchmarks().length
  const { prompts, statements, rubrics } = stubModels(90)
  await expect(runEmployeeCapabilityEvaluation({
    ...f.input, sourceAgentId: undefined, judgeChannelId: f.input.channelId, judgeModelId: f.input.modelId,
  })).rejects.toThrow('纠错案例')
  expect(statements).toHaveLength(0)
  expect(rubrics).toHaveLength(0)
  expect(listBenchmarks()).toHaveLength(initial)
  const result = await runEmployeeCapabilityEvaluation(f.input)
  expect(result.status).toBe('candidate_created')
  expect(statements.some(task => task.includes('目标项目'))).toBe(true)
  expect([...prompts, ...statements].join(' ')).not.toMatch(/参考答案甲|私有依据乙/)
  expect(rubrics.length).toBeGreaterThan(0)
  expect(rubrics.every(text => text.includes('参考答案甲') && text.includes('私有依据乙'))).toBe(true)
})

test('目标项目独立评测通过后冻结候选，批准才激活且可以撤回', async () => {
  const f = fixture()
  const { prompts, statements } = stubModels(90)
  const result = await runEmployeeCapabilityEvaluation(f.input)
  expect(result).toMatchObject({ status: 'candidate_created', baselineScore: 60, finalScore: 90, heldOutBaselineScore: 60, heldOutFinalScore: 90, trainingSampleCount: 2, heldOutSampleCount: 2 })
  expect(prompts.length).toBeGreaterThan(0)
  expect(prompts.every((prompt) => prompt.includes('目标配置') && prompt.includes(f.roleVersion.content) && prompt.includes(targetMethod) && !prompt.includes('来源配置'))).toBe(true)
  expect(prompts.some((prompt) => prompt.includes(sourceMethod))).toBe(true)
  expect(statements.every((statement) => !statement.includes('不得进入'))).toBe(true)
  const benchmark = readBenchmark(result.benchmarkId)!
  const evaluations = readScoreboard(result.benchmarkId).evaluations
  const byCase = new Map(f.targetSamples.map((sample) => [`employee-sample-${sample.id}`, sample.projectId]))
  const trainProjects = new Set(benchmark.cases.map((id) => byCase.get(id)))
  expect(benchmark.heldOutCases!.every((id) => !trainProjects.has(byCase.get(id)))).toBe(true)
  const pending = getApproval(result.approvalId!)!
  expect(pending).toMatchObject({
    status: 'pending',
    proposedChange: {
      agentId: f.target.id, workspaceId, content: `${targetMethod}\n\n${sourceMethod}`,
      evaluation: {
        benchmarkId: result.benchmarkId, splitHash: result.benchmarkSplitHash, judgeModelId: 'judge', inheritedRoleVersionId: f.roleVersion.id,
        baselineTime: evaluations[0]!.time, candidateTime: evaluations.at(-1)!.time,
        transferSource: { agentId: f.source.id, versionId: f.sourceVersion.id, contentHash: hash(sourceMethod) },
      },
    },
  })
  const { evidenceSampleIds } = pending.proposedChange as { evidenceSampleIds: string[] }
  expect([...evidenceSampleIds].sort()).toEqual(f.targetSamples.map((sample) => sample.id).sort())
  expect(store.getActiveAgentEmployeeCapabilityVersions(f.target.id, workspaceId).find((item) => item.scope === 'workspace')?.id).toBe(f.targetVersion.id)
  expect(() => editApproval(result.approvalId!, { type: 'employee_capability_adopt' })).toThrow('必须保持冻结')
  const approved = await approveApproval(result.approvalId!, '核对迁移证据')
  expect(approved).toMatchObject({ executionStatus: 'succeeded', executionError: undefined })
  const adopted = store.getActiveAgentEmployeeCapabilityVersions(f.target.id, workspaceId).find((item) => item.scope === 'workspace')!
  expect(adopted.parentVersionId).toBe(f.targetVersion.id)
  await expect(runEmployeeCapabilityEvaluation(f.input)).rejects.toThrow('目标已包含该来源方法')
  expect(store.rollbackAgentEmployeeCapabilityVersion(f.target.id, adopted.id, '撤回迁移').toVersionId).toBe(f.targetVersion.id)
  expect(store.getActiveAgentEmployeeCapabilityVersions(f.source.id)[0]?.id).toBe(f.sourceVersion.id)
})

test('没有区分的评判模型时，启动即拒绝且不建审批', async () => {
  const f = fixture()
  const { prompts } = stubModels(90)
  await expect(runEmployeeCapabilityEvaluation({ ...f.input, judgeModelId: 'tested' })).rejects.toThrow('评判模型')
  expect(prompts).toHaveLength(0)
})

test('目标迁移评测不通过时不创建审批', async () => {
  const f = fixture()
  stubModels(40)
  const before = listApprovals().length
  const result = await runEmployeeCapabilityEvaluation(f.input)
  expect(result.approvalId).toBeUndefined()
  expect(listApprovals()).toHaveLength(before)
})

test('目标评测样本失效后不能批准旧候选', async () => {
  const f = fixture()
  stubModels(90)
  const result = await runEmployeeCapabilityEvaluation(f.input)
  expect(result.status).toBe('candidate_created')
  store.excludeAgentEmployeeLearningSample(f.targetSamples[0]!.id)
  expect(await approveApproval(result.approvalId!, '复核前重新检查')).toMatchObject({ executionStatus: 'failed', executionError: '能力推广证据已删除、排除或不属于目标工作区，请重新生成候选' })
  expect(store.getActiveAgentEmployeeCapabilityVersions(f.target.id, workspaceId).find((item) => item.scope === 'workspace')?.id).toBe(f.targetVersion.id)
})

test('来源方法在审批前撤回时，旧候选不能激活', async () => {
  const f = fixture()
  stubModels(90)
  const result = await runEmployeeCapabilityEvaluation(f.input)
  expect(result.status).toBe('candidate_created')
  store.rollbackAgentEmployeeCapabilityVersion(f.source.id, f.sourceVersion.id, '撤回原方法')
  expect(await approveApproval(result.approvalId!, '检查来源方法')).toMatchObject({ executionStatus: 'failed', executionError: '来源员工没有已激活的角色级方法' })
  expect(store.getActiveAgentEmployeeCapabilityVersions(f.target.id, workspaceId).find((item) => item.scope === 'workspace')?.id).toBe(f.targetVersion.id)
})

test('Stable 员工审批只接受冻结能力候选，已决候选不能被再次修改', async () => {
  const unrelated = createApproval({ sourceType: 'file', title: '无关审批', summary: '', proposedChange: {} })
  const f = fixture()
  stubModels(90)
  const result = await runEmployeeCapabilityEvaluation(f.input)
  const id = result.approvalId!
  expect(listPendingEmployeeCapabilityApprovals().map(approval => approval.id)).toContain(id)
  expect(listPendingEmployeeCapabilityApprovals().map(approval => approval.id)).not.toContain(unrelated.id)
  expect(() => resolveEmployeeCapabilityApproval(unrelated.id, 'approve', '不应批准')).toThrow('找不到员工能力审批')
  expect(() => resolveEmployeeCapabilityApproval(id, 'edit')).toThrow('无效的员工能力审批决定')
  await expect(resolveEmployeeCapabilityApproval(id, 'approve', '')).rejects.toThrow('必须填写审批理由')
  expect(await resolveEmployeeCapabilityApproval(id, 'approve', '复核来源版本及留出证据')).toMatchObject({ status: 'approved', executionStatus: 'succeeded' })
  expect(resolveEmployeeCapabilityApproval(id, 'reject')).toMatchObject({ status: 'approved', executionStatus: 'succeeded' })
  expect(getApproval(unrelated.id)?.status).toBe('pending')
})

test('员工与评判仅使用冻结文字，空响应不进入评分，普通代理仍可使用工具', async () => {
  const { ProviderAgnosticAgentAdapter } = await import('./adapters/provider-agnostic-agent-adapter')
  const { runPlainPrompt } = await import('./agent-runtime/eval/builder')
  const f = fixture()
  const channel = { channelId: f.input.channelId, provider: 'openai' as const, baseUrl: 'https://example.invalid/v1', apiKey: 'fixture', modelId: 'tested' }
  const query = spyOn(ProviderAgnosticAgentAdapter.prototype, 'query').mockImplementation(async function* () {
    yield { type: 'assistant', message: { content: [{ type: 'text', text: '   ' }] }, parent_tool_use_id: null, session_id: 'qa' } as import('@gravitas/shared').SDKMessage
  })
  patches.push(query)
  await runPlainPrompt(channel, '冻结评分要求', '候选正文')
  const request = { agentName: 'code-reviewer', task: '只核对数量', workspaceDir: configDir }
  const employee = evalRunner.buildEvalDelegate(channel, { type: 'employee_capability', id: f.target.id, scope: 'workspace', workspaceId })
  await expect(employee(request)).rejects.toThrow('员工评测未返回正文')
  expect(query.mock.calls[0]![0]).toMatchObject({ disableTools: true, systemPromptMode: 'direct', maxTurns: 1, systemPrompt: '冻结评分要求' })
  expect(query.mock.calls[1]![0]).toMatchObject({ disableTools: true, systemPromptMode: 'direct', runtimeTools: [] })
  const targets = await import('./agent-runtime/eval/eval-target-capability')
  patches.push(spyOn(targets, 'resolveEvalTargetCapability').mockReturnValue({
    target: { type: 'agent', id: request.agentName }, source: 'code-fallback', version: 0,
    contentHash: hash('普通代理'), systemPrompt: '普通代理', runtimeTools: [],
  }))
  await evalRunner.buildEvalDelegate(channel)(request)
  expect(query.mock.calls[2]![0].disableTools).not.toBe(true)
  expect(query.mock.calls[2]![0].systemPromptMode).not.toBe('direct')
})
