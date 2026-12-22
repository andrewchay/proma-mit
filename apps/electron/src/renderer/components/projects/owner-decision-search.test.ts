import { test, expect } from 'bun:test'
import { searchOwnerDecisions, searchOwnerPlans } from './owner-decision-search'

test('按任务查找权威决定，过滤前先标识更新轮次，缺证、删除或跨范围不可回退', () => {
  const old = { id: 'r1', title: '周报', taskId: 'scope', businessTaskId: 'task', reworkOrdinal: 0,
    qualityState: 'rework_authorized' as const, steps: [{ label: 'Owner 决定', at: 1, detail: '缺少 Q3 数据' }] }
  const latest = { ...old, id: 'r2', reworkOrdinal: 1, steps: [], qualityState: undefined }
  expect(searchOwnerDecisions([latest, old], 'Ｑ３', 'scope')).toMatchObject([{ id: 'r1', newer: 'r2' }])
  expect(searchOwnerDecisions([latest, old], 'Q3', 'other')).toEqual([])
  expect(searchOwnerDecisions([latest], 'Q3')).toEqual([])
  expect(searchOwnerDecisions([{ ...old, businessTaskId: undefined }], 'Q3')).toEqual([])
})


test('目标与方案理由按项目和任务隔离，旧版、过期、删除和无当前记录不会回退', () => {
  const scope = { projectId: 'project', taskId: 'task' }
  const goal = { schemaVersion: 1, state: 'draft', actor: 'local-user', revision: 2, savedAt: 1, goal: { ...scope, goalVersion: 2, objective: '报告',
    constraints: ['口径 Q3'], acceptanceCriteria: [] } } satisfies NonNullable<Parameters<typeof searchOwnerPlans>[2]>
  const plan = { ...scope, revision: 3, planVersion: 2, state: 'confirmed', savedAt: 2, goalRevision: 1,
    changeReason: 'Q3 修订', proposal: { summary: '报告', steps: [], risks: [], assumptions: [] } } satisfies NonNullable<Parameters<typeof searchOwnerPlans>[3]>
  const old = { ...plan, revision: 1, planVersion: 1 }
  const history = [{ ...old, taskId: 'other' }, { ...old, projectId: 'other' }, old, plan]
  expect(searchOwnerPlans(scope, 'Ｑ３', goal, plan, history).map(row => row.status))
    .toEqual(['已保存目标', '依据已过期', '后续方案 v2 · 修订 3'])
  expect(searchOwnerPlans(scope, '修订', goal, null, history)).toEqual([])
  expect(searchOwnerPlans(scope, 'Q3', null, plan, history)).toEqual([])
  expect(searchOwnerPlans(scope, 'Q3', goal, plan, history.slice(0,2))).toHaveLength(2)
})
