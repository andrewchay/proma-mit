import { expect, test } from 'bun:test'
import { compareTrials, type Trial } from './owner-paired-trials'

const run = (id: number, group: number, reportedUsd: number | null) => ({
  trialKey: String(id).padStart(64, '0'), at: id, verified: true, recorded: 'proposed', stopped: false,
  hasError: false, unknownCost: reportedUsd === null, route: { purpose: 'owner_planning' as const, model: 'private', group, reportedUsd },
})
const records = [1, 2, 3].flatMap(i => [run(2*i, 1, 0.02), run(2*i+1, 2, 0.01)])
const pairs: Trial[] = [0, 2, 4].map(n => ({
  kind: 'model', series: 1, matched: true,
  before: { key: records[n]!.trialKey, minutes: 2, reason: 'clarify', count: 1, passed: true, missed: false },
  after: { key: records[n+1]!.trialKey, minutes: 0, reason: 'none', count: 0, passed: true, missed: false },
}))

test('配对只认已核验的两次不同运行，不能重复使用、跨用途或混合配置', () => {
  expect(compareTrials(records, [...pairs, pairs[0]]).excluded).toBe(1)
  expect(compareTrials(records.slice(2), pairs).excluded).toBe(1)
  for (const patch of [{ verified: false }, { hasError: true }, { stopped: true }, { recorded: 'failed' },
    { route: { ...records[0]!.route, purpose: 'owner_execution_assignment' as const } }, { route: records[1]!.route }]) {
    expect(compareTrials([{ ...records[0]!, ...patch }, ...records.slice(1)], pairs).excluded).toBe(1)
  }
  const alt = [...records.slice(0,4), run(6,3,0.01), records[5]!]
  expect(compareTrials(alt, pairs).groups.map(g => g.n)).toEqual([2,1])
  expect(compareTrials(records, pairs.map(t => ({ ...t,kind:'policy' }))).excluded).toBe(3)
})

test('表内均费必须完整，质量退化或漏掉必要提醒不得建议采用，导出不含身份', () => {
  const group = compareTrials(records, pairs).groups[0]!
  expect(group).toMatchObject({ n:3, minutesSaved:6, interventionsSaved:3, regressions:0, missed:0 })
  expect(group.note).toContain('复测')
  expect(JSON.stringify(group)).not.toMatch(/private|000000000|trialKey/)
  expect(compareTrials(records, pairs.slice(1)).groups[0]?.note).toContain('不足')
  expect(compareTrials([run(2,1,null), ...records.slice(1)], pairs).groups[0]?.note).toContain('费用未知')
  for (const patch of [{passed:false}, {missed:true}]) {
    const degraded = pairs.map((p,i) => i===1 ? { ...p, after: { ...p.after, ...patch } } : p)
    expect(compareTrials(records,degraded).groups[0]?.note).toContain('保留原方案')
  }
})

test('真实试用和模型比较分开，损坏的本地记录、缺失时间和未确认的对照均不入统计', () => {
  const same = records.map(r => ({ ...r, route:{ ...r.route,group:1 } }))
  const p=pairs[0]!
  const trials=[{...p,kind:'policy'}, {...pairs[1],kind:'reminder'}, {...pairs[2],kind:'policy',series:2}]
  expect(compareTrials(same,trials).groups).toHaveLength(3)
  expect(compareTrials(records,[null,{}, {...p,matched:false}, ...[{minutes:-1},{minutes:null},{count:1.1},{reason:'none'}].map(change => ({...p,before:{...p.before,...change}}))]).excluded).toBe(7)
})

test('零干预不能填入正分钟，浮点合计相同的两组不宣称降费', () => {
  const [first] = pairs
  expect(compareTrials(records, [{ ...first, after: { ...first!.after, minutes: 10 } }]).excluded).toBe(1)
  const prices = [0.1, 0.3, 0.2, 0.2, 0.3, 0.1]
  const mixed = records.map((r, i) => ({ ...r, route: { ...r.route, reportedUsd: prices[i]! } }))
  expect(compareTrials(mixed, pairs).groups[0]).toMatchObject({ beforeUsd: 0.6, afterUsd: 0.6, note: '未观察到费用降低。' })
})
