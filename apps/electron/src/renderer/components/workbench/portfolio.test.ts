import { expect, test } from 'bun:test'
import { portfolioHints } from './portfolio'
import type { ProjectViewModel } from '../projects/project-owner-workbench-model'

test('Given 30 个项目 When 按负责人、资料、检查时间聚合 Then 排除失效来源且不改动任何安排', () => {
  const rows: ProjectViewModel[] = Array.from({ length: 30 }, (_, i) => ({
    project: { id: String(i), title: '任务' + i, description: '', status: 'active', createdAt: 1, updatedAt: 1, archivedAt: i === 0 ? 1 : undefined },
    status: 'waiting', objective: '', current: '', updatedAt: 1, errors: [], decisions: i === 5 ? [{ id: 'approval', title: '审批' }] : [],
    snapshot: { projectId: i === 1 ? 'foreign' : String(i), decisions: [], planChanges: [], errors: i === 2 ? ['读取失败'] : [],
      tasks: [{ id: 'task', title: '复核', state: 'open', responsibility: 'human', statusLabel: '处理中', updatedAt: 1, assignee: '张三', hasDependencies: i === 6 }],
      followUp: { state: 'scheduled', check: '例行核对', id: 'check', dueAt: 100000, filePath: i === 3 || i === 4 ? 'a.csv' : undefined } },
  }))
  const before = JSON.stringify(rows)
  const hints = portfolioHints(rows, 1)
  expect(hints.map(item => item.sources.length).sort()).toEqual([2, 27, 27])
  expect(hints.flatMap(item => item.sources.filter(source => source.mayDefer))).toHaveLength(23)
  expect(hints.flatMap(item => item.sources).some(source => source.id === '6' && source.mayDefer)).toBeFalse()
  expect(JSON.stringify(rows)).toBe(before)
})

test('重复时段的改期估算避开占用分钟和审批，不复用已取消的文件跟进', () => {
  const rows: ProjectViewModel[] = [60000, 61000, 120000, 61000, 61000].map((dueAt,i) => ({
    project: { id: String(i), title: '任务' + i, description: '', status: 'active', createdAt: 1, updatedAt: 1 },
    status: 'waiting', objective: '', updatedAt: 1, errors: [], decisions: [],
    snapshot: { projectId: String(i), decisions: i === 1 ? [{ id: 'x', title: '审批' }] : [], planChanges: [], errors: [],
      followUp: { state: i > 2 ? 'cancelled' : 'scheduled', check: '核对' + i, id: String(i), dueAt, filePath: i > 2 ? 'old.csv' : undefined } },
  }))
  const hints = portfolioHints(rows, 1)
  expect(hints).toHaveLength(1)
  expect(hints[0]?.sources[0]).toMatchObject({ delayMinutes: 2, basis: '核对0', mayDefer: true })
  expect(hints[0]?.sources[1]?.mayDefer).toBeFalse()
})

test('同名不同身份不合并，改名但身份相同仍可核对', () => {
  const rows: ProjectViewModel[] = ['a', 'b', 'a'].map((assigneeId, i) => ({
    project: { id: String(i), title: '项目', description: '', status: 'active', createdAt: 1, updatedAt: 1 },
    status: 'waiting', objective: '', updatedAt: 1, errors: [], decisions: [],
    snapshot: { projectId: String(i), decisions: [], planChanges: [], errors: [],
      tasks: [{ id: 't', title: '校验', state: 'open', responsibility: 'human', statusLabel: '处理中', updatedAt: 1,
        assigneeId, assignee: i === 2 ? '新名字' : '小张' }] },
  }))
  expect(portfolioHints(rows, 1).map(group => group.sources.map(source => source.id))).toEqual([['0', '2']])
  rows[0]!.snapshot!.tasks![0] = { ...rows[0]!.snapshot!.tasks![0]!, assigneeId: 'paa-小张', executionSubTask: true, parentId: 'real-task' }
  rows[1]!.snapshot!.tasks![0]!.assigneeId = 'paa-小张'
  const [hint] = portfolioHints(rows, 1)
  expect(hint?.title).toContain('同名负责人待核对')
  expect(hint?.sources[0]?.taskId).toBe('real-task')
})

test('例行检查与自动重试冲突时标明来源，建议时间避开其他重试并指向任务', () => {
  const rows: ProjectViewModel[] = ['check', 'retry', 'later'].map(id => ({
    project: { id, title: id, description: '', status: 'active', createdAt: 1, updatedAt: 1 },
    status: 'waiting', objective: '', current: '', updatedAt: 1, errors: [], decisions: [],
    snapshot: { projectId: id, decisions: [], planChanges: [], errors: [],
      ...(id === 'check' ? { followUp: { id, taskId: 'task', revision: 3, state: 'scheduled', check: '例行核对', dueAt: 61300 } }
        : { retryAt: id === 'retry' ? 60000 : 120000 }),
    },
  }))
  expect(portfolioHints(rows, 1)[0]?.sources).toMatchObject([
    { id: 'check', taskId: 'task', delayMinutes: 2, suggestedAt: 181300,
      reschedule: { projectId: 'check', followUp: { id: 'check', revision: 3, dueAt: 61300 }, suggestedAt: 181300 } },
    { id: 'retry', basis: '系统自动重试', mayDefer: false },
  ])
  rows[0]!.snapshot!.runs = [{ id: 'run', taskId: 'task', title: '执行', state: 'running', updatedAt: 1 }]
  expect(portfolioHints(rows, 1)[0]?.sources[0]?.suggestedAt).toBeUndefined()
})

test('改期建议错开其他建议、日历与授权截止，单独一个项目也会提示忙闲', () => {
  const rows: ProjectViewModel[] = [1, 2, 3].map(n => ({
    project: { id: String(n), title: '跟进', status: 'active', description: '', createdAt: 1, updatedAt: 1 },
    status: 'waiting', objective: '', updatedAt: 1, errors: [], decisions: [],
    snapshot: { projectId: String(n), decisions: [], planChanges: [], errors: [],
      followUp: { state: 'scheduled', id: 'f'+n, dueAt: 60000, check: '测试', revision: 1, authorizationUntil: 300000 } },
  }))
  const busy = new Set([1, 2])
  expect(portfolioHints(rows, 1, busy)[0]?.sources.map(s => s.suggestedAt)).toEqual([180000, 240000, undefined])
  expect(portfolioHints(rows.slice(0, 1), 1, busy)[0]?.title).toContain('系统日历冲突')
  expect(portfolioHints(rows.slice(0, 1), 1)).toHaveLength(0)
})
