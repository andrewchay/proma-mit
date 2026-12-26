import { test, expect } from 'bun:test'
import { sourceImpact } from '../../../types/owner-source-impact'

const file = { path: 'cost.ts', sha256: 'original', line: 7 }
const steps = [
  { key: 'summary', title: '总表', dependencies: ['a', 'b'] },
  { key: 'a', title: '结论一', dependencies: [], sourceReferences: [file] },
  { key: 'b', title: '结论二', dependencies: [], sourceReferences: [{ ...file, line: 9 }] },
  { key: 'other', title: '无关', dependencies: [] },
]
const snapshot = { workspaceId: 'ws', rootFingerprint: 'root', files: [file] }
test('Given 两条结论共享错误来源 When 来源换版 Then 指出共同来源及下游，不影响独立步骤', () => {
  const result = sourceImpact(steps, snapshot, { ...snapshot, files: [{ ...file, sha256: 'new' }] })
  expect(result).toEqual([{ aliases: [], shared: [], unrelated: [], path: 'cost.ts', status: '已换版', direct: ['结论一','结论二'], downstream: ['总表'] }])
  expect(sourceImpact(steps, snapshot, snapshot)[0]?.status).toBe('版本一致')
})
test('Given 无匹配或工作区换绑 When 对比 Then 即使同名同摘要也不能当作原来源', () => {
  for (const current of [undefined, { ...snapshot, files: [] }, { ...snapshot, workspaceId: 'other' }]) {
    expect(sourceImpact(steps, snapshot, current)[0]?.status).toBe('待核对')
  }
})

test('同摘要异路径共享证据，副本的下游也需复核，其他步骤单列', () => {
  const copy = { ...file, path: 'backup.ts' }
  const result = sourceImpact([...steps, { key: 'copy', title: '副本分析', dependencies: [], sourceReferences: [copy] },
    { key: 'report', title: '副本汇报', dependencies: ['copy'] }], snapshot, snapshot)
  expect(result[0]).toMatchObject({ aliases: ['backup.ts'], downstream: ['总表','副本汇报'], unrelated: [], shared: ['副本分析'] })
  expect(result[1]?.status).toBe('待核对')
})

test('终验以步骤键判定失效，包含同源副本和传递依赖，不按重名标题误伤', async () => {
  const { invalidatedSteps } = await import('../../../types/owner-source-impact')
  const copy = { ...file, path: 'copy.ts' }
  const graph = [...steps, { key: 'copy', title: '无关', dependencies: [], sourceReferences: [copy] },
    { key: 'report', title: '汇报', dependencies: ['copy'] }]
  const both = { ...snapshot, files: [file, copy] }
  expect(invalidatedSteps(graph, both, both).size).toBe(0)
  for (const current of [undefined, snapshot, { ...both, files: [copy, { ...file, sha256: 'changed' }] }]) {
    expect([...invalidatedSteps(graph, both, current)].sort()).toEqual(['a', 'b', 'copy', 'report', 'summary'])
  }
})

test('连续换版可区分，复原后解除当前阻断，旧证据不变', async () => {
  const { sourceVersionChanges } = await import('../../../types/owner-source-impact')
  const change = (sha256: string) => sourceVersionChanges(steps, snapshot, { ...snapshot, files: [{ ...file, sha256 }] })
  const first = change('v2')
  expect(change('v3').get('summary')).toEqual([{ path: file.path, original: ['original'], current: 'v3' }])
  expect(first.get('summary')?.[0]?.current).toBe('v2')
  expect(first.has('other')).toBeFalse()
  expect(change('original').size).toBe(0)
  expect(sourceVersionChanges(steps, snapshot).get('summary')?.[0]?.current).toBeUndefined()
})

test('同摘要附件副本不算独立来源，移除或换版会标记其下游', () => {
  const attachment = { filename: 'ledger.csv', line: 1, sha256: file.sha256 }
  const graph = [...steps, { key: 'doc', title: '附件结论', dependencies: [], goalFileReferences: [attachment] },
    { key: 'doc-summary', title: '附件汇总', dependencies: ['doc'] }]
  const current = [{ ...attachment, messageId: 'm', bytes: 1, complete: true, excerpts: [{ line: 1, text: '新值' }], sha256: 'new' }]
  const result = sourceImpact(graph, snapshot, snapshot, current)
  expect(result.find(row => row.path === '目标附件 · ledger.csv')).toMatchObject({
    status: '已换版', aliases: ['cost.ts'], shared: ['结论一', '结论二'], downstream: ['总表', '附件汇总'], unrelated: [],
  })
  expect(sourceImpact(graph, snapshot, snapshot)[1]?.status).toBe('待核对')
})

test('未登记的附件提及与未知根节点提示复核，传递到下游但不自动作废独立证据', async () => {
  const { untrackedSources, invalidatedSteps } = await import('../../../types/owner-source-impact')
  const graph = steps.map(step => ({ ...step, roleKey: 'user', acceptanceCriteria: [], outcome: step.key === 'a' ? '核对 fee.csv' : '' }))
  const goalFiles = [{ filename: 'fee.csv', messageId: 'm', sha256: 'abc', bytes: 1, complete: true, excerpts: [] }]
  const gaps = untrackedSources(graph, { goalFiles })
  expect(gaps.warnings.map(w => [w.key, w.mentions])).toEqual([['a', ['fee.csv']], ['other', []]])
  expect(gaps.downstream).toEqual(['总表'])
  expect(gaps.unknown.has('b')).toBeFalse()
  expect(invalidatedSteps(graph, snapshot, snapshot).size).toBe(0)
})
