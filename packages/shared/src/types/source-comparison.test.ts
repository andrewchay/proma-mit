import { expect, test } from 'bun:test'
import { compareSourceMetrics, removeSourceFromComparison, type SourceMetric, type SourceMetricSet } from './source-comparison'

function source(sourceId: string, contentDigest: string, metrics: SourceMetric[], version = 'v1'): SourceMetricSet {
  return {
    source: { sourceId, kind: 'webpage', workspaceId: 'workspace', capabilities: ['read'], policyRevision: 'policy-1' },
    snapshot: {
      snapshotId: `${sourceId}-${version}`, sourceId, capturedAt: 100, version, contentDigest: contentDigest.repeat(64),
      coverage: 'complete', missingReasons: [],
    },
    metrics,
  }
}

const percentage = (value: number, numerator: number, denominator: number): SourceMetric => ({
  key: 'retention', label: '留存率', value, unit: '%', numerator, denominator,
})

test('Given 两个显式版本 When 比较百分比 Then 复算分子分母并报告差值', () => {
  const result = compareSourceMetrics([
    source('A', 'a', [percentage(64.2, 43, 67)], 'v1'),
    source('B', 'b', [percentage(68.0, 51, 75)], 'v1'),
  ])
  const metric = result.metrics[0]!
  expect(metric.values.map(value => value.computedValue)).toEqual([43 / 67 * 100, 68])
  expect(metric.difference).toBeCloseTo(3.8, 1)
  expect(metric.conflicts).toContain('指标数值存在差异')
  expect(metric.missingSourceIds).toEqual([])
})

test('Given 同源同摘要副本 When 比较 Then 去重且同来源不同版本仍可比较', () => {
  const first = source('A', 'a', [percentage(64.2, 43, 67)], 'v1')
  const duplicate = { ...first, snapshot: { ...first.snapshot, snapshotId: 'duplicate' } }
  const newer = source('A', 'b', [percentage(68, 51, 75)], 'v2')
  const result = compareSourceMetrics([first, duplicate, newer])
  expect(result.sources.map(item => item.snapshot.version)).toEqual(['v1', 'v2'])
})

test('Given 单位冲突或缺失指标 When 比较 Then 并列冲突而不合并数值', () => {
  const result = compareSourceMetrics([
    source('A', 'a', [{ key: 'cost', label: '费用', value: 10, unit: 'USD' }]),
    source('B', 'b', [{ key: 'other', label: '其他', value: 1, unit: '项' }]),
  ])
  expect(result.metrics[0]!.conflicts).toEqual([])
  expect(result.metrics[0]!.missingSourceIds).toEqual(['B'])
  const mixed = compareSourceMetrics([
    source('A', 'a', [{ key: 'cost', label: '费用', value: 10, unit: 'USD' }]),
    source('B', 'b', [{ key: 'cost', label: '费用', value: 70, unit: 'CNY' }]),
  ])
  expect(mixed.metrics[0]!.conflicts).toContain('指标单位或口径不一致')
  expect(mixed.metrics[0]!.difference).toBeUndefined()
})

test('Given 声明百分比与分子分母不符 When 复算 Then 明确保留冲突', () => {
  const result = compareSourceMetrics([source('A', 'a', [percentage(90, 1, 2)])])
  expect(result.metrics[0]!.conflicts).toContain('A 的声明值与分子分母复算不一致')
})

test('Given 撤销一个来源 When 重算比较 Then 剩余证据保留且旧结论不沿用', () => {
  const comparison = compareSourceMetrics([
    source('A', 'a', [percentage(64.2, 43, 67)]),
    source('B', 'b', [percentage(68, 51, 75)]),
  ])
  const remaining = removeSourceFromComparison(comparison, 'A')
  expect(remaining.sources.map(item => item.source.sourceId)).toEqual(['B'])
  expect(remaining.metrics[0]!.values.map(item => item.sourceId)).toEqual(['B'])
  expect(remaining.metrics[0]!.difference).toBeUndefined()
  expect(removeSourceFromComparison(comparison, 'B').sources).toHaveLength(1)
  expect(removeSourceFromComparison(removeSourceFromComparison(comparison, 'A'), 'B')).toEqual({ sources: [], metrics: [] })
})

test('Given 快照与来源错绑 When 比较 Then 在计算前拒绝', () => {
  const invalid = source('A', 'a', [percentage(64.2, 43, 67)])
  invalid.snapshot.sourceId = 'other'
  expect(() => compareSourceMetrics([invalid])).toThrow('快照与来源不一致')
})
