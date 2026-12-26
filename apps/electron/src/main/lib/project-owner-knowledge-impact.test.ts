import { expect, test } from 'bun:test'
import { knowledgeVersionChanges } from './project-owner-knowledge-impact'

test('知识文档换版或撤权后，沿同版本副本和依赖键登记影响', () => {
  const first = { sourceId: 'one', documentId: 'doc', contentHash: 'v1', stepKey: 'a' }
  const copy = { ...first, sourceId: 'two', documentId: 'copy', stepKey: 'b' }
  const other = { ...first, documentId: 'other', contentHash: 'other-version', stepKey: 'c' }
  const steps = [
    { key: 'a', dependencies: [] }, { key: 'b', dependencies: [] }, { key: 'c', dependencies: [] },
    { key: 'd', dependencies: ['a'] }, { key: 'e', dependencies: ['d', 'b'] },
  ]
  const receipts = [first, copy, other]
  expect(knowledgeVersionChanges(receipts, steps, row => row.contentHash).size).toBe(0)
  for (const saved of ['v2', undefined]) {
    const changes = knowledgeVersionChanges(receipts, steps, row => row.documentId === 'doc' ? saved : row.contentHash)
    expect([...changes.keys()].sort()).toEqual(['a', 'b', 'd', 'e'])
    expect(changes.get('e')).toMatchObject([{ original: ['v1'], current: saved }])
    expect(JSON.stringify([...changes.values()])).not.toContain('"documentId"')
  }
})

test('同一文档有残缺的正文回执时不能以另一条正常记录覆盖，未知版本不串到独立来源', () => {
  const first = { sourceId: 'one', documentId: 'doc', contentHash: 'v1', stepKey: 'a' }
  const second = { ...first, stepKey: 'b', incomplete: true }
  const other = { ...first, documentId: 'other', contentHash: 'v2', stepKey: 'c' }
  for (const rows of [[first, second, other], [other, second, first]]) {
    const changes = knowledgeVersionChanges(rows, [{ key: 'summary', dependencies: ['b'] }], row => row.contentHash)
    expect([...changes.keys()].sort()).toEqual(['a', 'b', 'summary'])
    expect(changes.get('a')?.[0]?.current).toBeUndefined()
  }
})
