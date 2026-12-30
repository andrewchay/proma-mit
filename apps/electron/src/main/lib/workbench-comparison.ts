import { randomUUID } from 'node:crypto'
import { workbenchNumbers, type WorkbenchPick, type WorkbenchReading, type WorkbenchScope, type WorkbenchComparison, type SourceMetricSet } from '@gravitas/shared'
import { compareAuthorizedSourceMetrics } from './source-comparison-service'
import { digest } from './workbench-file-source'

export type ResourceLink = Awaited<ReturnType<typeof import('./workbench-connector').connectResourceList>>
export interface LocalReading { selectionDigest?: string; reading: WorkbenchReading; superseded?: boolean; link?: ResourceLink; expiry?: NodeJS.Timeout }

export function readingKey(snapshot: WorkbenchReading['snapshot']) {
  return digest(JSON.stringify([snapshot.sourceId, snapshot.version, snapshot.contentDigest]))
}

// 仅比较来源明确给出的整数计数，不能用百分比反推样本量。
function countChanges(inputs: SourceMetricSet[]): string[] {
  if (inputs.length !== 2) return []
  const first = inputs[0]!.metrics[0]!
  const second = inputs[1]!.metrics[0]!
  if (first.unit !== '%' || second.unit !== '%') return []
  const { numerator: a, denominator: b } = first
  const { numerator: c, denominator: d } = second
  if (a === undefined || b === undefined || c === undefined || d === undefined ||
      ![a, b, c, d].every(Number.isSafeInteger)) return []
  const change = (delta: number) => delta === 0 ? '不变' : (delta > 0 ? '增加 ' : '减少 ') + Math.abs(delta)
  return ['[2] 相比 [1]，分子' + change(c - a) + '，分母' + change(d - b)]
}

/** 原文、坐标、数值与采集版本都从主进程缓存重新取得。 */
export function buildWorkbenchComparison(
  scope: WorkbenchScope, readings: Map<string, LocalReading>, picks: WorkbenchPick[],
): WorkbenchComparison {
  if (!Array.isArray(picks) || !picks.length || picks.length > 6) throw new Error('请选择 1 至 6 份资料')
  const metrics: SourceMetricSet[] = []
  const warnings = new Set<string>()
  const quotes: string[] = []
  const seen = new Set<string>()
  let capturedAt = Date.now()
  for (const pick of picks) {
    const entry = readings.get(pick.snapshotId)
    if (!entry) throw new Error('资料已移除或不属于本窗口')
    entry.link?.check()
    const { snapshot, rows, kind, label } = entry.reading
    const row = rows[pick.row]
    if (!Number.isSafeInteger(pick.row) || !row) throw new Error('资料位置无效')
    if (Date.now() - snapshot.capturedAt > 600_000) throw new Error('资料已过期，请重新读取')
    capturedAt = Math.min(capturedAt, snapshot.capturedAt)
    const duplicate = readingKey(snapshot)
    if (seen.has(duplicate)) throw new Error('同一版本的同一摘录只能引用一次')
    seen.add(duplicate)
    const tag = '[' + (quotes.length + 1) + ']'
    quotes.push(`${tag} ${label} · ${row.location} · ${new Date(snapshot.capturedAt).toISOString()} · ${snapshot.version.slice(0, 12)}\n${row.text}`)
    if (entry.superseded) warnings.add(tag + ' 文件已换版，仅供历史对照，请重新选择当前版本')
    for (const reason of snapshot.missingReasons) warnings.add(`${tag} ${reason}`)
    if (pick.numberIndex === undefined) continue
    const value = workbenchNumbers(row.text, row.locator?.kind === 'csv')[pick.numberIndex]
    if (!Number.isSafeInteger(pick.numberIndex) || !value) throw new Error('请选择原文中存在的数值')
    if (value.metric.denominator !== undefined) {
      quotes[quotes.length - 1] += '\n复算比例 ' + Number(value.metric.value.toFixed(6)) + '%'
    } else if (value.metric.unit === '%') {
      warnings.add(tag + ' 选定的百分比缺少分子和分母，无法复算')
    }
    const sourceId = duplicate
    metrics.push({ snapshot: { ...snapshot, sourceId }, metrics: [value.metric], source: {
      sourceId, kind, workspaceId: scope.workspaceId, projectId: scope.projectId,
      capabilities: ['read', 'capture'], policyRevision: 'frozen-v1',
    } })
    quotes[quotes.length - 1] += '\n选定数值 ' + value.raw
  }

  let difference: string | undefined
  if (metrics.length) {
    const result = compareAuthorizedSourceMetrics(metrics, scope, id => ({
      state: 'active', currentPolicyRevision: 'frozen-v1', currentVersion: metrics.find(m => m.source.sourceId === id)?.snapshot.version,
    }))
    const metric = result.metrics[0]!
    for (const conflict of metric.conflicts) warnings.add(conflict)
    if (metrics.length !== picks.length) warnings.add('部分资料未选数值，未计算差额')
    else if (metric.values.some(v => v.unit === '未标单位')) warnings.add('缺少明确单位，未计算差额')
    else if (metric.difference !== undefined) {
      const unit = metric.values[0]!.unit
      difference = '[2] − [1] = ' + Number(metric.difference.toFixed(6)) + (unit === '%' ? ' 个百分点' : ' ' + unit)
    }
  }
  const text = [...quotes, ...(difference ? [difference, ...countChanges(metrics)] : []), ...warnings].join('\n\n')
  if (text.length > 16_000) throw new Error('内容超过 16000 字符，请减少引用')
  const snapshot = {
    snapshotId: randomUUID(), sourceId: 'comparison-' + randomUUID(), version: digest(text),
    contentDigest: digest(text), coverage: 'partial' as const, missingReasons: ['仅含选定的资料摘录'], capturedAt,
  }
  return { snapshot, text, warnings: [...warnings], difference }
}
