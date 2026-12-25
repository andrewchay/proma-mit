import type { SourceMetric } from './source-comparison'

/** 只比较用户指定的同一指标。未选数字时保持原文，不猜测列名或换算币种。 */
export function workbenchNumbers(text: string, csv = false): Array<{ raw: string; metric: SourceMetric }> {
  const values: Array<{ raw: string; metric: SourceMetric }> = []
  if (csv) {
    const cells = text.match(/"(?:[^"]|"")*"|[^,"]+/g) ?? []
    return cells.flatMap(cell => workbenchNumbers(cell)).slice(0, 80)
  }
  const pattern = /(?<![\d.])([+-]?[¥￥$]|)([+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)(?:\s*\/\s*(\d+(?:\.\d+)?))?[ \t]*(百分点|万元|亿元|美元|人民币|千克|公斤|毫秒|分钟|小时|%|％|元|人|件|次|天|秒|个|台|例|万|亿|kg|ms|MB|GB)?/gu
  for (const match of text.matchAll(pattern)) {
    const [, currency, literal, base, suffix] = match
    if (currency?.length === 2 && /^[+-]/.test(literal!)) continue
    const value = Number(literal!.replaceAll(',', '')) * (currency?.startsWith('-') ? -1 : 1)
    if (!Number.isFinite(value)) continue
    const unit = suffix?.replace('％', '%') || ''
    const metric: SourceMetric = {
      key: 'selection', label: '选定数值', value,
      unit: currency ? (currency.endsWith('$') ? '$' : '¥') + unit : unit || '未标单位',
    }
    if (base) {
      if (currency || suffix || value < 0 || Number(base) <= 0 || !Number.isFinite(Number(base))) continue
      metric.numerator = value
      metric.denominator = Number(base)
      metric.value = value / Number(base) * 100
      metric.unit = '%'
    }
    if (Number.isFinite(metric.value)) values.push({ raw: match[0].trim(), metric })
    if (values.length >= 80) break
  }
  return values
}
