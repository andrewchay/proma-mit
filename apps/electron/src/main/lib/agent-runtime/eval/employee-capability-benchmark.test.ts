import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { buildEmployeeCandidateUserPrompt } from './builder-prompts'
import { buildEmployeeCapabilityBenchmarkMaterial, EMPLOYEE_NON_EVOLVABLE_CONSTRAINTS, hashEmployeeCapabilityBenchmarkSplit } from './employee-capability-benchmark'
import { buildEmployeeCapabilityStateGuard } from './employee-capability-state'
import { closeProjectDb, createAgentEmployee, createAgentEmployeeCapabilityVersion, getActiveAgentEmployeeCapabilityVersions, initProjectDb } from '../../project-sqlite-store'
import type { AgentEmployeeLearningSample } from '../../project-types'

let configDir = ''
beforeAll(async () => {
  configDir = join(tmpdir(), `gravitas-employee-eval-${randomUUID()}`)
  mkdirSync(configDir, { recursive: true })
  process.env.PROMA_TEST_CONFIG_DIR = configDir
  await initProjectDb()
})
afterAll(() => {
  closeProjectDb()
  rmSync(configDir, { recursive: true, force: true })
  delete process.env.PROMA_TEST_CONFIG_DIR
})

function sample(id: string, privacyStatus: AgentEmployeeLearningSample['privacyStatus'], summary: string, workspaceId?: string, projectId = 'project-a'): AgentEmployeeLearningSample {
  return { id, agentId: 'employee', executionId: `run-${id}`, projectId, taskId: 'task', workspaceId, capabilityVersionIds: [], outcome: 'accepted', evidenceSummary: summary, privacyStatus, createdAt: 1 }
}

test('Builder 的真实用户输入只含 train marker，held-out marker 保持隔离', () => {
  const samples = [
    sample('a', 'sanitized', 'TRAIN_OR_HELD_MARKER_A', undefined, 'project-a'),
    sample('b', 'sanitized', 'TRAIN_OR_HELD_MARKER_B', undefined, 'project-a'),
    sample('c', 'sanitized', 'TRAIN_OR_HELD_MARKER_C', undefined, 'project-b'),
    sample('d', 'sanitized', 'TRAIN_OR_HELD_MARKER_D', undefined, 'project-b'),
    sample('secret', 'pending', '/Users/private 原始会话', undefined, 'project-c'),
  ]
  const material = buildEmployeeCapabilityBenchmarkMaterial({ agentId: 'employee', scope: 'role', samples })
  const trainMarker = material.train[0]!.statement.match(/TRAIN_OR_HELD_MARKER_[A-D]/)?.[0]
  const heldOutMarker = material.heldOut[0]!.statement.match(/TRAIN_OR_HELD_MARKER_[A-D]/)?.[0]

  expect(trainMarker).toBeDefined()
  expect(heldOutMarker).toBeDefined()
  expect(material.evidenceSampleIds).not.toContain('secret')
  const builderInput = buildEmployeeCandidateUserPrompt({
    employeeName: '评测员工',
    scope: 'role',
    currentPrompt: '当前能力',
    caseScores: material.train.map((item) => ({ caseId: item.id, score: 50 })),
    sanitizedLearningSummary: material.sanitizedLearningSummary,
    nonEvolvableConstraints: EMPLOYEE_NON_EVOLVABLE_CONSTRAINTS,
  })

  expect(builderInput).toContain(trainMarker!)
  expect(builderInput).not.toContain(heldOutMarker!)
  expect(builderInput).not.toContain('/Users/private')
  expect(builderInput).toContain('不得修改或绕过权限模式')
})

test('workspace 能力评测只使用产生时冻结在目标工作区的样本', () => {
  const material = buildEmployeeCapabilityBenchmarkMaterial({
    agentId: 'employee',
    scope: 'workspace',
    workspaceId: 'workspace-a',
    samples: [
      sample('a1', 'sanitized', 'A1', 'workspace-a', 'project-a'),
      sample('a2', 'sanitized', 'A2', 'workspace-a', 'project-a'),
      sample('a3', 'sanitized', 'A3', 'workspace-a', 'project-b'),
      sample('b1', 'sanitized', 'B_ONLY_MARKER', 'workspace-b', 'project-c'),
      sample('legacy', 'sanitized', 'UNKNOWN_SCOPE_MARKER', undefined, 'project-d'),
    ],
  })

  expect(material.evidenceSampleIds).toEqual(expect.arrayContaining(['a1', 'a2', 'a3']))
  expect(material.evidenceSampleIds).not.toContain('b1')
  expect(material.evidenceSampleIds).not.toContain('legacy')
  expect(material.sanitizedLearningSummary).not.toContain('B_ONLY_MARKER')
  expect(material.sanitizedLearningSummary).not.toContain('UNKNOWN_SCOPE_MARKER')
})

test('train/held-out 划分被冻结并可通过 hash 核验', () => {
  const material = buildEmployeeCapabilityBenchmarkMaterial({ agentId: 'employee', scope: 'role', samples: [
    sample('a', 'sanitized', 'A', undefined, 'project-a'),
    sample('b', 'sanitized', 'B', undefined, 'project-a'),
    sample('c', 'sanitized', 'C', undefined, 'project-b'),
  ] })

  expect(Object.isFrozen(material.split)).toBe(true)
  expect(Object.isFrozen(material.split.trainCaseIds)).toBe(true)
  expect(Object.isFrozen(material.split.heldOutCaseIds)).toBe(true)
  expect(material.split.trainCaseIds).toEqual(material.train.map((item) => item.id))
  expect(material.split.heldOutCaseIds).toEqual(material.heldOut.map((item) => item.id))
  expect(material.split.hash).toBe(hashEmployeeCapabilityBenchmarkSplit(material.split))
})

test('Given 多个项目的样本 When 划分训练与留出集 Then 同一项目绝不横跨两侧', () => {
  const samples = ['a1', 'a2'].map(id => sample(id, 'sanitized', id, undefined, 'project-a'))
    .concat(['b1', 'b2'].map(id => sample(id, 'sanitized', id, undefined, 'project-b')))
    .concat(['c1', 'c2'].map(id => sample(id, 'sanitized', id, undefined, 'project-c')))
  const material = buildEmployeeCapabilityBenchmarkMaterial({ agentId: 'employee', scope: 'role', samples })
  const projectBySample = new Map(samples.map(item => [`employee-sample-${item.id}`, item.projectId]))
  const trainProjects = new Set(material.train.map(item => projectBySample.get(item.id)))
  const heldOutProjects = new Set(material.heldOut.map(item => projectBySample.get(item.id)))

  expect(trainProjects.size).toBeGreaterThan(0)
  expect(heldOutProjects.size).toBeGreaterThan(0)
  for (const projectId of trainProjects) expect(heldOutProjects.has(projectId)).toBe(false)
  expect(material.evidenceSampleIds).toHaveLength(6)
})

test('Given 样本只属于一个项目或缺少项目身份 When 构建评测 Then 拒绝退回样本级拆分', () => {
  expect(() => buildEmployeeCapabilityBenchmarkMaterial({ agentId: 'employee', scope: 'role', samples: [
    sample('a', 'sanitized', 'A'), sample('b', 'sanitized', 'B'), sample('c', 'sanitized', 'C'),
  ] })).toThrow('至少需要两个项目')

  expect(() => buildEmployeeCapabilityBenchmarkMaterial({ agentId: 'employee', scope: 'role', samples: [
    sample('a', 'sanitized', 'A', undefined, ''),
    sample('b', 'sanitized', 'B', undefined, ''),
    sample('c', 'sanitized', 'C', undefined, ''),
  ] })).toThrow('项目身份')
})

test('Given 审计中的十个合成项目 When 统一划分算法 Then 留出项目与完整审批线一致', () => {
  const samples = Array.from({ length: 10 }, (_, index) => sample(`sample-${index}`, 'sanitized', `内容${index}`, undefined, `p${index}`))
  const material = buildEmployeeCapabilityBenchmarkMaterial({ agentId: 'employee', scope: 'role', samples })
  const heldOutProjects = new Set(material.heldOut.map(item => item.id.replace('employee-sample-sample-', 'p')))
  expect([...heldOutProjects].sort()).toEqual(['p5', 'p8', 'p9'])
})

test('同一项目的样本始终处在同一侧，含同项目的历史样本', () => {
  const samples = [
    sample('aa', 'sanitized', 'A1', undefined, 'project-a'),
    sample('ab', 'sanitized', 'A2', undefined, 'project-a'),
    sample('ba', 'sanitized', 'B1', undefined, 'project-b'),
    sample('bb', 'sanitized', 'B2', undefined, 'project-b'),
  ]
  const build = (input: AgentEmployeeLearningSample[]) => buildEmployeeCapabilityBenchmarkMaterial({ agentId: 'employee', scope: 'role', samples: input })
  const material = build(samples)
  expect(material.train).toHaveLength(2)
  expect(material.heldOut).toHaveLength(2)
  const projects = new Map(samples.map((row) => [`employee-sample-${row.id}`, row.projectId]))
  const trainingProjects = new Set(material.train.map((row) => projects.get(row.id)))
  expect(material.heldOut.every((row) => !trainingProjects.has(projects.get(row.id)))).toBe(true)
  expect(build([...samples].reverse()).split).toEqual(material.split)
  expect(() => build(samples.map((row) => ({ ...row, projectId: 'only' })))).toThrow('至少需要两个项目')
})

test('员工能力 StateGuard 只改内存，restore 后生产 active 版本不变', async () => {
  const employee = createAgentEmployee({ name: '评测员工', role: '开发', description: '', channelId: 'channel' })
  const production = createAgentEmployeeCapabilityVersion({ agentId: employee.id, versionNumber: 1, scope: 'role', content: '生产能力', contentHash: 'hash', status: 'active', source: 'manual', activatedAt: Date.now() })
  const guard = buildEmployeeCapabilityStateGuard({ type: 'employee_capability', id: employee.id, scope: 'role' })
  await guard.snapshot('before')
  await guard.apply({ description: '候选', target: employee.id, afterState: { prompt: '候选能力' } })
  expect(guard.currentContent()).toBe('候选能力')
  expect(getActiveAgentEmployeeCapabilityVersions(employee.id)[0]?.id).toBe(production.id)
  await guard.restore()
  expect(guard.currentContent()).toBe('生产能力')
})

test('不同项目的实际评测输入重复时拒绝启动，包括全角、空白和截断后相同的案例', () => {
  for (const [a, b] of [['核对 Ａ', '核对  A'], ['x'.repeat(2000) + '甲', 'x'.repeat(2000) + '乙']] as const) {
    const samples = [sample('1','sanitized', a), sample('2','sanitized','其他资料'), sample('3','sanitized', b, undefined, 'project-b')]
    for (const rows of [samples, [...samples].reverse()]) expect(() =>
      buildEmployeeCapabilityBenchmarkMaterial({ agentId: 'employee', scope: 'role', samples: rows })).toThrow('重复摘要')
  }
})

test('纠错评测仅向被测方给出任务，预期与依据只进各自评分标准，留出内容不进 Builder', async () => {
  const { formatCorrection } = await import('../../../../types/learning-review')
  const rows = ['甲', '乙', '丙', '丁'].map((id, index) => sample(id, 'sanitized',
    formatCorrection('原文读取', '任务' + id, '答案' + id, '依据' + id), undefined, index < 2 ? 'p1' : 'p2'))
  const build = () => buildEmployeeCapabilityBenchmarkMaterial({ agentId: 'employee', scope: 'role', samples: rows })
  const material = build()
  for (const row of [...material.train, ...material.heldOut]) {
    const id = row.id.slice(-1)
    expect(row.statement).toContain('任务' + id)
    expect(row.statement).not.toMatch(/答案|依据/)
    expect(JSON.stringify(row.rubric)).toContain('答案' + id)
    expect(JSON.stringify(row.rubric)).toContain('依据' + id)
    if (row.split === 'held_out') expect(material.sanitizedLearningSummary).not.toContain(id)
  }
  expect(material.hasCorrections).toBe(true)
  expect(material.sanitizedLearningSummary).not.toMatch(/答案|依据/)
  rows[2]!.evidenceSummary = '   任务甲   '
  expect(build).toThrow('重复摘要')
  rows[2]!.evidenceSummary = formatCorrection('推断过程', '任务甲', '另一个答案', '另一套依据')
  expect(build).toThrow('重复摘要')
  rows[2]!.evidenceSummary = formatCorrection('执行与验收', '任务丙', ' ', '说明')
  expect(build).toThrow('完整')
})
