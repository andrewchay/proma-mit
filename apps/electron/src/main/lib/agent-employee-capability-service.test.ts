import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { closeProjectDb, createProject, createTask, createAgentEmployee, createAgentEmployeeLearningSample, createAgentEmployeeCapabilityVersion, adoptAgentEmployeeCapabilityVersion, excludeAgentEmployeeLearningSample, getAgentEmployeeCapabilityObservations, initProjectDb, listAgentEmployeeCapabilityRollbackAudits, listAgentEmployeeCapabilityVersions, listAgentEmployeeLearningSamples, reviewAgentEmployeeLearningSample, rollbackAgentEmployeeCapabilityVersion } from './project-sqlite-store'
import { proposeEmployeeCapabilityAdoption } from './agent-employee-capability-service'
import { listApprovals } from './approval-service'

let configDir = ''
beforeAll(async () => {
  configDir = join(tmpdir(), `gravitas-employee-evolution-${randomUUID()}`)
  mkdirSync(configDir, { recursive: true })
  process.env.PROMA_TEST_CONFIG_DIR = configDir
  await initProjectDb()
})
afterAll(() => {
  closeProjectDb()
  rmSync(configDir, { recursive: true, force: true })
  delete process.env.PROMA_TEST_CONFIG_DIR
})

test('待审核样本经人工摘要后才能标记为已脱敏', () => {
  const project = createProject({ title: '审核', description: '' })
  const task = createTask(project.id, { title: '任务', description: '', priority: 'medium' })
  const employee = createAgentEmployee({ name: '审核员', role: '测试', description: '', channelId: 'channel' })
  const sample = createAgentEmployeeLearningSample({ agentId: employee.id, executionId: 'review-run', projectId: project.id, taskId: task.id, capabilityVersionIds: [], outcome: 'failed', evidenceSummary: '待处理', privacyStatus: 'pending' })
  expect(() => reviewAgentEmployeeLearningSample(sample.id, 'x'.repeat(2001))).toThrow('2000')
  expect(() => reviewAgentEmployeeLearningSample(sample.id, '【纠错评测 v1】[]')).toThrow('完整')
  expect(listAgentEmployeeLearningSamples(employee.id)[0]?.privacyStatus).toBe('pending')
  expect(reviewAgentEmployeeLearningSample(sample.id, '已移除路径和原始会话，仅保留测试失败结论。')).toEqual(expect.objectContaining({ privacyStatus: 'sanitized', outcome: 'failed' }))
})

test('能力观察按执行冻结版本归因，人工回滚保留审计', () => {
  const employee = createAgentEmployee({ name: '版本管理员', role: '开发', description: '', channelId: 'channel' })
  const base = createAgentEmployeeCapabilityVersion({ agentId: employee.id, versionNumber: 1, scope: 'role', content: '基线', contentHash: 'base-hash', status: 'active', source: 'manual', activatedAt: Date.now() })
  const active = adoptAgentEmployeeCapabilityVersion({ agentId: employee.id, parentVersionId: base.id, versionNumber: 2, scope: 'role', content: '候选', contentHash: 'candidate-hash', source: 'evolution' }, { auditReason: '能力审批理由' })
  const project = createProject({ title: '观察', description: '' })
  const task = createTask(project.id, { title: '观察任务', description: '', priority: 'medium' })
  createAgentEmployeeLearningSample({ agentId: employee.id, executionId: 'observed-run', projectId: project.id, taskId: task.id, capabilityVersionIds: [active.id], outcome: 'changes_requested', evidenceSummary: '返工', privacyStatus: 'pending' })
  expect(getAgentEmployeeCapabilityObservations(employee.id).find((item) => item.versionId === active.id)).toEqual(expect.objectContaining({ changesRequestedSamples: 1, pendingSamples: 1 }))
  const audit = rollbackAgentEmployeeCapabilityVersion(employee.id, active.id, '线上返工率升高，回到稳定基线')
  expect(audit).toEqual(expect.objectContaining({ fromVersionId: active.id, toVersionId: base.id, actorId: 'local-user' }))
  expect(listAgentEmployeeCapabilityVersions(employee.id).find((version) => version.id === base.id)?.status).toBe('active')
  expect(listAgentEmployeeCapabilityRollbackAudits(employee.id)).toHaveLength(1)
})

test('候选能力内容含疑似敏感信息时拒绝创建审批', () => {
  const project = createProject({ title: '敏感', description: '' })
  const task = createTask(project.id, { title: '任务', description: '', priority: 'medium' })
  const employee = createAgentEmployee({ name: '敏感候选', role: '开发', description: '', channelId: 'channel' })
  for (let i = 0; i < 3; i++) {
    createAgentEmployeeLearningSample({ agentId: employee.id, executionId: `sensitive-${i}`, projectId: project.id, taskId: task.id, capabilityVersionIds: [], outcome: 'accepted', evidenceSummary: '已脱敏证据', privacyStatus: 'sanitized' })
  }
  const sampleIds = listAgentEmployeeLearningSamples(employee.id).map((sample) => sample.id)
  expect(() => proposeEmployeeCapabilityAdoption({ agentId: employee.id, scope: 'role', content: '参考路径 /Users/chaihao/secret 并带上 apiKey=sk-abcdefghijklmnop', trainingScore: 90, heldOutScore: 90, judgeIndependent: true, evidenceSampleIds: sampleIds })).toThrow('疑似敏感信息')
})

test('工作区能力候选拒绝其他工作区和旧未知作用域样本', () => {
  const project = createProject({ title: '作用域隔离', description: '' })
  const taskA = createTask(project.id, { title: 'A任务', description: '', priority: 'medium', workspaceId: 'workspace-a' })
  const taskB = createTask(project.id, { title: 'B任务', description: '', priority: 'medium', workspaceId: 'workspace-b' })
  const employee = createAgentEmployee({ name: '作用域员工', role: '开发', description: '', channelId: 'channel', workspaceId: 'workspace-a', workspaceIds: ['workspace-a', 'workspace-b'] })
  for (let i = 0; i < 3; i++) {
    createAgentEmployeeLearningSample({ agentId: employee.id, executionId: `scope-a-${i}`, projectId: project.id, taskId: taskA.id, capabilityVersionIds: [], outcome: 'accepted', evidenceSummary: 'A证据', privacyStatus: 'sanitized' })
  }
  const sampleB = createAgentEmployeeLearningSample({ agentId: employee.id, executionId: 'scope-b', projectId: project.id, taskId: taskB.id, capabilityVersionIds: [], outcome: 'accepted', evidenceSummary: 'B证据', privacyStatus: 'sanitized' })
  const samples = listAgentEmployeeLearningSamples(employee.id)
  expect(samples.find((item) => item.id === sampleB.id)?.workspaceId).toBe('workspace-b')
  const allIds = samples.map((item) => item.id)

  expect(() => proposeEmployeeCapabilityAdoption({ agentId: employee.id, scope: 'workspace', workspaceId: 'workspace-a', content: '只用A证据。', trainingScore: 90, heldOutScore: 90, judgeIndependent: true, evidenceSampleIds: allIds })).not.toThrow()
  expect(() => proposeEmployeeCapabilityAdoption({ agentId: employee.id, scope: 'workspace', workspaceId: 'workspace-b', content: '错误复用A证据。', trainingScore: 90, heldOutScore: 90, judgeIndependent: true, evidenceSampleIds: allIds })).toThrow('至少需要 3 条')
})

test('已脱敏样本达到阈值才创建员工能力推广审批', () => {
  const project = createProject({ title: 'P0', description: '' })
  const task = createTask(project.id, { title: '任务', description: '', priority: 'medium' })
  const employee = createAgentEmployee({ name: '工程师', role: '开发', description: '', channelId: 'channel' })
  for (let i = 0; i < 3; i++) {
    createAgentEmployeeLearningSample({ agentId: employee.id, executionId: `run-${i}`, projectId: project.id, taskId: task.id, capabilityVersionIds: [], outcome: 'accepted', evidenceSummary: '已脱敏证据', privacyStatus: 'sanitized' })
  }
  const sampleIds = listAgentEmployeeLearningSamples(employee.id).map((sample) => sample.id)
  const result = proposeEmployeeCapabilityAdoption({ agentId: employee.id, scope: 'role', content: '先核对测试，再交付证据。', trainingScore: 81, heldOutScore: 80, judgeIndependent: true, evidenceSampleIds: sampleIds })
  expect(listApprovals().find((approval) => approval.id === result.approvalId)).toEqual(expect.objectContaining({ sourceType: 'employee_capability', status: 'pending', summary: expect.stringContaining('Owner 判断 0 条') }))
  expect(listApprovals().find((approval) => approval.id === result.approvalId)?.summary).toContain('Owner 判断少于 5 条')
})

test('Given 审批证据检查失败 When 激活候选 Then 同一事务不留下能力或部分证据更改', () => {
  const employee = createAgentEmployee({ name: '事务检查', role: '测试', description: '', channelId: 'channel' })
  const project = createProject({ title: '事务项目', description: '' })
  const task = createTask(project.id, { title: '任务', description: '' })
  const sample = createAgentEmployeeLearningSample({ agentId: employee.id, executionId: randomUUID(), projectId: project.id, taskId: task.id, capabilityVersionIds: [], outcome: 'accepted', evidenceSummary: '已脱敏', privacyStatus: 'sanitized' })
  expect(() => adoptAgentEmployeeCapabilityVersion({ agentId: employee.id, versionNumber: 1, scope: 'role', content: '候选', contentHash: 'hash', source: 'evolution' }, { auditReason: '事务回滚验证', validateEvidence: () => {
    excludeAgentEmployeeLearningSample(sample.id)
    throw new Error('证据检查失败')
  } })).toThrow('证据检查失败')
  expect(listAgentEmployeeCapabilityVersions(employee.id)).toHaveLength(0)
  expect(listAgentEmployeeLearningSamples(employee.id)[0]?.privacyStatus).toBe('sanitized')
})

import { getProjectDb, getActiveAgentEmployeeCapabilityVersions, previewAgentEmployeeCapabilityRollback } from './project-sqlite-store'
import { capabilityRequest, capabilityDigest } from './employee-capability-request'

test('父版本正文漂移阻止回滚，恢复后新请求只取原工作区原资产', () => {
  const { id: agentId } = createAgentEmployee({ name: '恢复能力', role: '测试', description: '', channelId: 'test' })
  const input = { agentId, scope: 'workspace' as const, workspaceId: 'a', source: 'manual' as const }
  const base = adoptAgentEmployeeCapabilityVersion({ ...input, versionNumber: 1, content: '原版', contentHash: capabilityDigest('原版') })
  const next = adoptAgentEmployeeCapabilityVersion({ ...input, versionNumber: 2, parentVersionId: base.id, content: '新版', contentHash: capabilityDigest('新版') })
  const request = (scope: string) => capabilityRequest(agentId, scope, getActiveAgentEmployeeCapabilityVersions(agentId, scope))
  const frozen = request('a')
  expect(frozen.prompt).toContain('新版')
  expect(request('b').prompt).toBe('')
  expect(previewAgentEmployeeCapabilityRollback(agentId, next.id).targetVersionId).toBe(base.id)
  const edit = (text: string) => getProjectDb().prepare('UPDATE agent_employee_capability_versions SET content=? WHERE id=?').run(text, base.id)
  edit('已变化')
  expect(() => rollbackAgentEmployeeCapabilityVersion(agentId, next.id, '撤回')).toThrow('正文已变化')
  expect(request('a')).toEqual(frozen)
  edit('原版')
  rollbackAgentEmployeeCapabilityVersion(agentId, next.id, '撤回')
  expect(request('a').versionIds).toEqual([base.id])
  expect(request('a').prompt).toContain('原版')
  expect(request('a').prompt).not.toContain('新版')
  expect(frozen.prompt).toContain('新版')
})
