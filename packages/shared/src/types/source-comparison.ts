import { parseSourceContractChain, type Snapshot, type SourceRef } from './source-contract'

/** G49：只有调用方显式选择的来源版本才能进入比较。 */
export interface SourceMetric {
  key: string
  label: string
  value: number
  unit: string
  /** 百分比可附原始分子分母，用于确定性复算。 */
  numerator?: number
  denominator?: number
}

export interface SourceMetricSet {
  source: SourceRef
  snapshot: Snapshot
  metrics: SourceMetric[]
}

export interface ComparedMetricValue {
  sourceId: string
  snapshotId: string
  version: string
  value: number
  unit: string
  computedValue?: number
}

export interface MetricComparison {
  key: string
  label: string
  values: ComparedMetricValue[]
  missingSourceIds: string[]
  conflicts: string[]
  /** 恰好两项且单位一致时，按输入顺序计算后者减前者。 */
  difference?: number
}

export interface SourceComparisonResult {
  sources: SourceMetricSet[]
  metrics: MetricComparison[]
}

function finite(value: number, label: string): void {
  if (!Number.isFinite(value)) throw new Error(`${label}必须是有限数值`)
}

function sameNumber(left: number, right: number): boolean {
  return Math.abs(left - right) <= 1e-9
}

function deduplicateSources(inputs: readonly SourceMetricSet[]): SourceMetricSet[] {
  const seen = new Set<string>()
  const result: SourceMetricSet[] = []
  for (const input of inputs) {
    // 同源同内容副本只保留第一份；同源不同版本仍是可比较的历史证据。
    const key = `${input.source.sourceId}:${input.snapshot.version}:${input.snapshot.contentDigest}`
    if (seen.has(key)) continue
    seen.add(key)
    parseSourceContractChain({ source: input.source, snapshot: input.snapshot })
    const metricKeys = input.metrics.map(metric => metric.key)
    if (!metricKeys.length || new Set(metricKeys).size !== metricKeys.length) throw new Error('同一来源的指标不能为空或重复')
    result.push({ ...input, metrics: input.metrics.map(metric => ({ ...metric })) })
  }
  if (!result.length) throw new Error('至少需要一个显式选择的来源版本')
  return result
}

export function compareSourceMetrics(inputs: readonly SourceMetricSet[]): SourceComparisonResult {
  const sources = deduplicateSources(inputs)
  const keys = [...new Set(sources.flatMap(source => source.metrics.map(metric => metric.key)))]
  const metrics: MetricComparison[] = []

  for (const key of keys) {
    const values: ComparedMetricValue[] = []
    const missingSourceIds: string[] = []
    const conflicts: string[] = []
    let label = key
    for (const source of sources) {
      const metric = source.metrics.find(item => item.key === key)
      if (!metric) {
        missingSourceIds.push(source.source.sourceId)
        continue
      }
      label = metric.label || label
      finite(metric.value, '指标值')
      if (!metric.key.trim() || !metric.label.trim() || !metric.unit.trim()) throw new Error('指标名称、标签和单位不能为空')
      const compared: ComparedMetricValue = {
        sourceId: source.source.sourceId, snapshotId: source.snapshot.snapshotId,
        version: source.snapshot.version, value: metric.value, unit: metric.unit,
      }
      if (metric.numerator !== undefined || metric.denominator !== undefined) {
        if (metric.numerator === undefined || metric.denominator === undefined) throw new Error('分子和分母必须同时提供')
        finite(metric.numerator, '分子')
        finite(metric.denominator, '分母')
        if (metric.denominator <= 0 || metric.numerator < 0) throw new Error('分子分母超出有效范围')
        compared.computedValue = metric.numerator / metric.denominator * 100
        // 允许展示值按 0.1 个百分点四舍五入，但不允许把计算差异当作口径一致。
        if (Math.abs(compared.computedValue - metric.value) > 0.05) conflicts.push(`${source.source.sourceId} 的声明值与分子分母复算不一致`)
      }
      values.push(compared)
    }
    if (new Set(values.map(value => value.unit)).size > 1) conflicts.push('指标单位或口径不一致')
    const first = values[0]
    if (first && values.some(value => !sameNumber(value.value, first.value))) conflicts.push('指标数值存在差异')
    const difference = values.length === 2 && values[0]!.unit === values[1]!.unit
      ? values[1]!.value - values[0]!.value
      : undefined
    metrics.push({ key, label, values, missingSourceIds, conflicts, ...(difference === undefined ? {} : { difference }) })
  }
  return { sources, metrics }
}

/** 撤销一个来源后重算，不复用包含旧来源的比较结论。 */
export function removeSourceFromComparison(
  comparison: SourceComparisonResult,
  sourceId: string,
): SourceComparisonResult {
  const remaining = comparison.sources.filter(source => source.source.sourceId !== sourceId)
  if (!remaining.length) return { sources: [], metrics: [] }
  return compareSourceMetrics(remaining)
}
