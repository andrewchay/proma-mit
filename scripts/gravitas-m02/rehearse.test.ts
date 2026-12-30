import { expect, test } from 'bun:test'
import { planPilot, readReport, selectBatches } from './plan'
import type { Inventory, Spec } from './plan'
import { rehearse, scenarios } from './rehearse'

function fixture() {
  const seed = { archived: true, file: true, issue: '' }
  const inv: Inventory = {
    projects: new Map([
      ['p', '示例'],
      ['p0', '旧项目'],
    ]),
    spaces: new Map([['w', '示例']]),
    legacySpaces: new Map([
      ['v', '原目录'],
      ['z', '同名目录'],
    ]),
    bindings: [['w', 'p0']],
    candidates: new Map([
      ['v', { space: 'w', level: '路径候选' }],
      ['z', { space: 'w', level: '路径冲突' }],
    ]),
    current: new Map([
      ['one', { ...seed, id: 'one', workspaceId: 'w' }],
      ['kept', { ...seed, id: 'kept', workspaceId: 'w', projectId: 'p0' }],
    ]),
    legacy: new Map([
      ['two', { ...seed, id: 'two', workspaceId: 'v' }],
      [
        'three',
        {
          ...seed,
          id: 'three',
          workspaceId: 'v',
          parentSessionId: 'two',
          rootSessionId: 'two',
        },
      ],
      ['other', { ...seed, id: 'other', workspaceId: 'z' }],
    ]),
  }
  const spec: Spec = {
    sourceHash: 'sample',
    targets: [{ project: 'p', workspace: 'w', legacy: 'v', conflict: 'z' }],
  }
  return { inv, spec }
}
test('所有组合在副本重开后逐项对账，回滚和中断恢复保留原绑定与旧索引', () => {
  const { inv, spec } = fixture()
  const plan = planPilot(inv, spec)
  const reports = scenarios(inv, plan)
  expect(reports).toHaveLength(4)
  for (const r of reports) {
    expect(r.hashes.before).toBe(r.hashes.restored)
    expect(r.replayWrites).toBe(0)
    expect(r.before).toEqual(r.restored)
    expect(r.interruptionRestored).toBe(true)
    expect(r.after.bindings).toBe(r.ids.length ? 2 : 1)
    expect(r.after.current).toBe(r.ids.includes('v') ? 4 : 2)
    expect(r.after.legacy).toBe(3)
  }
  expect(reports[3]!.after.perProject).toEqual([3])
  expect(inv.bindings).toEqual([['w', 'p0']])
  expect(inv.current.get('one')?.projectId).toBeUndefined()
  expect(plan.batches[0]!.entries.find((e) => e.id === 'kept')?.state).toBe(
    '待核',
  )
})
test('路径冲突、未登记来源和重复选择均不得进入副本', () => {
  const { inv, spec } = fixture()
  const plan = planPilot(inv, spec)
  for (const ids of [['z'], ['unknown'], ['v', 'v']])
    expect(() => selectBatches(plan, ids)).toThrow()
  inv.candidates.get('v')!.level = '路径冲突'
  expect(() => planPilot(inv, spec)).toThrow()
})
test('同 ID、目录异常、父链缺失、未归档和循环引用会冻结相关链', () => {
  for (const cause of [
    '重号',
    '多目录',
    '缺主文件',
    '父缺失',
    '未归档',
    '循环',
    '跨空间',
    '知识范围',
  ]) {
    const { inv, spec } = fixture()
    const child = inv.legacy.get('three')!
    if (cause === '重号')
      inv.current.set(child.id, { ...child, workspaceId: 'w' })
    if (cause === '多目录') child.issue = '多目录'
    if (cause === '缺主文件') child.file = false
    if (cause === '父缺失') child.parentSessionId = 'absent'
    if (cause === '未归档') child.archived = false
    if (cause === '循环') inv.legacy.get('two')!.parentSessionId = 'three'
    if (cause === '跨空间') child.workspaceId = 'z'
    if (cause === '知识范围') child.knowledgeScopeMode = 'explicit'
    const plan = planPilot(inv, spec)
    expect(plan.batches[1]!.entries.every((e) => e.state === '待核')).toBe(true)
    const result = rehearse(inv, plan, ['v'])
    expect(result.before).toEqual(result.after)
  }
})
test('来源指纹变化或缺少 M01 数据区时停止', () => {
  expect(() => readReport('changed', 'stale')).toThrow('指纹变化')
  expect(() =>
    readReport(
      '',
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    ),
  ).toThrow('数据区')
})
