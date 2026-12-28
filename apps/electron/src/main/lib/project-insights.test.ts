import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { InsightAction, ProjectChainCommand } from '@gravitas/shared'
import { closeProjectDb, createAgentExecution, createProject, createTask, getProjectDb, initProjectDb, updateProject } from './project-sqlite-store'
import { getProjectChain, updateProjectChain } from './project-chain-service'
import { projectInsights } from './project-insights'
import { inspectionSamples, missingDenominator, replayInspection } from './project-inspections'
const directory = mkdtempSync(join(tmpdir(), 'gravitas-chain-'))
const previousDirectory = process.env.PROMA_TEST_CONFIG_DIR
beforeAll(async () => {
  process.env.PROMA_TEST_CONFIG_DIR = directory
  await initProjectDb()
})
afterAll(() => {
  closeProjectDb()
  if (previousDirectory === undefined) delete process.env.PROMA_TEST_CONFIG_DIR
  else process.env.PROMA_TEST_CONFIG_DIR = previousDirectory
  rmSync(directory, { recursive: true, force: true })
})

function fixture() {
  const projectId = createProject({ title: '分析', description: '' }).id
  const chain = () => getProjectChain(projectId)
  const act = (command: ProjectChainCommand) => updateProjectChain(projectId, chain().revision, command)
  const decision = act({ kind: 'decision', title: '范围', rationale: '按订单', evidence: '定义' }).decisions[0]!
  function draft(content: string, criteria: string, previous?: { taskId: string; id: string }) {
    const taskId = previous?.taskId ?? createTask(projectId, { title: '周报', description: '', assignee: { userId: 'local-user', displayName: '本机用户' } }).id
    return act({ kind: 'draft', taskId, draftId: previous?.id, title: '同名交付', content, criteria, changeReason: '重新核算',
      recipient: '运营', responsibilities: { ownerId: 'local-user', reviewerId: 'local-user', recipientId: 'local-user' }, decisionIds: [decision.id] }).drafts.at(-1)!
  }
  function accept(draftId: string) {
    act({ kind: 'submit', draftId })
    act({ kind: 'accept', draftId, comment: '核验', evidence: '核算清单' })
  }
  const first = draft('首稿 90%', '包含分母')
  act({ kind: 'submit', draftId: first.id })
  const source = act({ kind: 'reject', draftId: first.id, comment: '补充分母' }).events.at(-1)!.id
  const read = () => projectInsights({ projectId, kind: 'read', period: 'week' })
  const write = (action: InsightAction) => projectInsights({ projectId, period: 'week', revision: read().revision, chainRevision: chain().revision, ...action })
  return { projectId, read, write, draft, accept, source, first, chain,
    correct: () => accept(draft('通过 80/100，实际为 80%', '包含分母', first).id) }
}

test('原文缺失、歧义、自动验收和跨项目纠正均不能作为配对依据', () => {
  const a = fixture()
  const b = fixture()
  expect(() => a.write({ kind: 'replay', rule: 'scoped', source: a.source })).toThrow('缺少')
  a.correct()
  const chain = a.chain()
  expect(inspectionSamples(chain).pairs[0]?.accepted).toBe(chain.events.at(-1)!.id)
  expect(() => a.write({ kind: 'replay', rule: 'scoped', source: b.source })).toThrow('缺少')
  chain.events.at(-1)!.action = 'auto_accept'
  expect(inspectionSamples(chain).pairs[0]?.accepted).toBeUndefined()
  chain.events.at(-1)!.action = 'accept'
  chain.draftHistory.push(a.first)
  expect(() => replayInspection(chain, a.source, 'scoped')).toThrow('缺少')
  expect(a.read().revision).toBe(0)
})

test('不允许用重复样本充当留出，宽规则新增误报，拒绝伪造成绩和过期采纳', () => {
  const f = fixture()
  f.correct()
  const replay = { kind: 'replay', source: f.source, rule: 'scoped' } as const
  f.accept(f.draft('通过80/100,实际为80%', '进展').id)
  f.write(replay)
  expect(() => f.write({ kind: 'adopt', target: 1 })).toThrow('未通过')
  f.accept(f.draft('项目进度 60%', '进展').id)
  const result = f.write({ ...replay, rule: 'broad' }).events.at(-1)!
  expect(result.kind === 'replay' && result.result.blockers).toEqual(['留出样本新增误报 1 条'])
  const forged = { kind: 'adopt', target: 2, blockers: [] } as const
  expect(() => f.write(forged)).toThrow('未通过')
  f.write(replay)
  f.draft('后续 71%', '需分母')
  expect(() => f.write({ kind: 'adopt', target: 3 })).toThrow('重新回放')
  expect(f.read().active).toBeUndefined()
})

test('项目采纳只影响后续草稿，重开数据库后按确切版本回滚，保留复盘和交付链', async () => {
  const f = fixture()
  f.correct()
  f.accept(f.draft('任务进度 60%', '进展').id)
  f.draft('70%', '需分母')
  const saved = f.write({ kind: 'archive' }).events[0]!
  expect(saved.kind === 'archive' && saved.summary).toMatchObject({ accepted: 2, rejected: 1, ownerUsd: null })
  f.write({ kind: 'replay', source: f.source, rule: 'scoped' })
  const adopted = f.write({ kind: 'adopt', target: 2 })
  expect(adopted.warnings).toEqual([])
  expect(() => projectInsights({ kind: 'adopt', projectId: f.projectId, revision: 2, chainRevision: f.chain().revision, target: 2, period: 'week' })).toThrow('刷新')
  const later = f.draft('80％', '需分母')
  const chain = f.chain()
  closeProjectDb()
  await initProjectDb()
  expect(projectInsights({ kind: 'status', projectId: f.projectId }).warnings).toEqual([{ id: later.id, version: 1 }])
  expect(fixture().read().active).toBeUndefined()
  expect(() => f.write({ kind: 'rollback', target: 2 })).toThrow('未生效')
  const rolled = f.write({ kind: 'rollback', target: 3 })
  expect(rolled.events[0]).toEqual(saved)
  expect(rolled.warnings).toEqual([])
  expect(f.chain()).toEqual(chain)
  expect(() => f.write({ kind: 'adopt', target: 2 })).toThrow('重新回放')
  updateProject(f.projectId, { archivedAt: Date.now() })
  expect(() => f.read()).toThrow('归档')
})

test('格式检查使用版本冻结的验收要求，零分母不能消除提醒', () => {
  const { first } = fixture()
  for (const content of ['占 60% 分母为0', '60％ 6/0', '60%']) expect(missingDenominator('scoped', { ...first, content })).toBe(true)
  for (const content of ['60% 分母：10', '60% (n=10)', '60% 6/10', '没有比率']) expect(missingDenominator('scoped', { ...first, content })).toBe(false)
  expect(missingDenominator('scoped', { ...first, criteria: '进展' })).toBe(false)
  expect(missingDenominator('scoped', { ...first, criteria: '进展', definitionOfDone: ['需给出样本量'] })).toBe(true)
})

test('复盘按本地日期、项目和结束时间聚合，排除在途执行，保留当时统计且不复制正文', () => {
  const f = fixture()
  const other = fixture()
  const now = new Date()
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 2).getTime()
  function run(project: ReturnType<typeof fixture>, id: string, end: number | null) {
    createAgentExecution({ id, projectId: project.projectId, entityType: 'task', entityId: project.first.taskId,
      agentId: 'agent-a', sessionId: 'session-' + id, prompt: '私有执行正文' })
    getProjectDb().prepare('UPDATE agent_executions SET started_at=?, completed_at=?, status=? WHERE id=?')
      .run((end ?? midnight) - 4500, end, end === null ? 'running' : 'completed', id)
  }
  run(f, 'edge', midnight)
  run(f, 'outside', midnight - 1)
  run(f, 'inflight', null)
  run(other, 'wrong-project', midnight)
  const detail = projectInsights({ kind: 'read', projectId: f.projectId, period: 'three' }).review!
  expect(detail.runs).toHaveLength(1)
  expect(detail.runs[0]).toMatchObject({ id: 'edge', at: midnight, durationMs: 4500 })
  expect(JSON.stringify(detail.runs)).not.toContain('私有执行正文')
  expect(detail.receipts).toEqual([])
  const archive = projectInsights({ kind: 'archive', projectId: f.projectId, period: 'three', revision: 0, chainRevision: f.chain().revision })
  const saved = archive.events[0]!
  expect(saved.kind === 'archive' && saved.summary).toMatchObject({ start: midnight, durationMs: 4500, executions: 1, accepted: 0 })
  f.correct()
  expect(f.read().events[0]).toEqual(saved)
  expect(f.read().review?.summary.accepted).toBe(1)
  const raw = JSON.stringify(getProjectDb().prepare('SELECT payload FROM project_insight_events WHERE project_id=?').all(f.projectId))
  expect(raw).not.toContain('私有执行正文')
  expect(raw).not.toContain('首稿')
  expect(raw).not.toContain('"runs"')
  expect(raw).not.toContain('"edge"')
})
