import { expect, test } from 'bun:test'
import { clearOldExecutionPaths, redirect } from './redirect'

const target = { workspace: 'old', project: 'p', legacy: 'legacy' }
const old = { id: 'old', slug: 'source', rootPath: '/original', name: '原目录' }
const fresh = { id: 'new', slug: 'iteration', rootPath: '/new', name: '迭代' }
function fixture() {
  const rows = [
    { id: 'a', workspace: 'old', project: 'p', source: 'old', legacy: false },
    { id: 'b', workspace: 'old', project: 'p', source: 'legacy', legacy: true },
    {
      id: 'c',
      workspace: 'other',
      project: 'q',
      source: 'other',
      legacy: false,
    },
  ]
  return {
    changes: new Map(rows.map((r) => [r.id, r] as const)),
    bindings: [['p', 'old', 1] as const],
    additions: [['q', 'other', 2] as const] as (readonly [
      string,
      string,
      number,
    ])[],
  }
}
test('只将指定项目候选迁到独立根，保留原授权及其他项目', () => {
  const plan = fixture()
  redirect(plan, target, [old], fresh, '/new')
  expect([...plan.changes.values()].map((x) => x.workspace)).toEqual([
    'new',
    'new',
    'other',
  ])
  expect(plan.bindings).toEqual([['p', 'old', 1]])
  expect(plan.additions).toEqual([
    ['q', 'other', 2],
    ['p', 'new', 3],
  ])
  expect(() => redirect(plan, target, [old], fresh, '/new')).toThrow()
})
test('禁止目录碰撞、覆盖授权、未知项目及偏离选定路径', () => {
  for (const change of [
    { id: 'old' },
    { id: 'other' },
    { slug: 'SOURCE' },
    { slug: '../bad' },
    { rootPath: '/old' },
  ]) {
    const plan = fixture()
    expect(() =>
      redirect(plan, target, [old], { ...fresh, ...change }, '/new'),
    ).toThrow()
    expect(plan).toEqual(fixture())
  }
  expect(() =>
    redirect(fixture(), { ...target, project: 'x' }, [old], fresh, '/new'),
  ).toThrow()
})
test('清理副本运行路径，原始信息与委派关系保持不变', () => {
  const before = {
    activeWorktree: '/old',
    forkSourceDir: '/old2',
    parentSessionId: 'parent',
  }
  const after = { ...before }
  clearOldExecutionPaths(after)
  expect(after).toEqual({ parentSessionId: 'parent' })
  expect(before.activeWorktree).toBe('/old')
})
