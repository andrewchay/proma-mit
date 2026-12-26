import type { OwnerHistorySummary, OwnerManagementMessage } from '@gravitas/shared'

export function validMinutes(value: unknown): Record<string, number> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  return Object.fromEntries(Object.entries(value).filter(([, n]) => typeof n === 'number' && Number.isFinite(n) && n >= 0))
}

export const historyLabels: Record<string, string> = {
  proposed: '提出方案', needs_clarification: '需要澄清', replied: '已回复',
  stale: '已失效', failed: '失败', unknown: '结果未知', stopped: '已停止',
}

type Entry = OwnerHistorySummary['entries'][number]
type Route = NonNullable<Entry['route']>

/** 只比较同类任务的已核验协议结果，失败留在分母，未知费用不能计成零。 */
export function routeComparison(entries: Entry[], purpose: Route['purpose']) {
  const groups = new Map<number, { model: string; group: number; count: number; valid: number; usd: number | null }>()
  for (const entry of entries) {
    const route = entry.route
    if (!entry.verified || route?.purpose !== purpose) continue
    const row = groups.get(route.group) ?? { group: route.group, model: route.model, count: 0, valid: 0, usd: 0 }
    row.count++
    if (!entry.stopped && !entry.hasError && ['proposed', 'replied', 'needs_clarification'].includes(entry.recorded)) row.valid++
    const cost = entry.unknownCost ? null : route.reportedUsd
    row.usd = row.usd !== null && cost !== null && cost >= 0 && Number.isFinite(cost) ? row.usd + cost : null
    groups.set(route.group, row)
  }
  const rows = Array.from(groups.values(), row => ({ ...row, mean: row.usd === null ? null : row.usd / row.count }))
  if (rows.length < 2 || rows.some(row => row.count < 3)) return { rows, note: '至少两组配置各需 3 条回执，当前样本不足。' }
  if (rows.some(row => row.mean === null || !Number.isFinite(row.mean))) return { rows, note: '部分请求费用未知，无法按成本比较。' }
  const candidate = rows.find(row => row.valid > 0 && rows.every(other => other === row ||
    (row.valid / row.count >= other.valid / other.count && Number(row.mean!.toFixed(6)) < Number(other.mean!.toFixed(6)))))
  return { rows, note: candidate
    ? '可优先复测配置 ' + candidate.group + '，其有效回复比例不低于其他配置，报告均费更低。'
    : '没有兼顾有效回复比例和较低均费的单一配置。' }
}

export function answeredClarifications(messages: readonly OwnerManagementMessage[]) {
  const opened = new Map<string, OwnerManagementMessage>()
  const answered = new Map<string, { id: string; at: number; wait: number }>()
  for (const message of [...messages].sort((a, b) => a.createdAt - b.createdAt)) {
    if (!message.questionId) continue
    const key = JSON.stringify([message.projectId, message.conversationId, message.taskId, message.questionId])
    if (message.role === 'assistant' && message.kind === 'clarification' && !opened.has(key)) opened.set(key, message)
    const start = opened.get(key)
    if (start && message.role === 'user' && message.kind === 'answer' && !answered.has(key)) {
      answered.set(key, { id: message.id, at: message.createdAt, wait: message.createdAt - start.createdAt })
    }
  }
  return { asked: opened.size, replies: [...answered.values()] }
}

export function observedQuestions(messages: readonly OwnerManagementMessage[]) {
  const { asked, replies } = answeredClarifications(messages)
  const waits = replies.map(reply => reply.wait).sort((a, b) => a - b)
  const middle = Math.floor(waits.length / 2)
  const medianMs = waits.length ? (waits[middle]! + waits[Math.floor((waits.length - 1) / 2)]!) / 2 : null
  return { asked, answered: waits.length, medianMs }
}

export function effortSummary(replies: { id: string }[], minutes: Record<string, number>) {
  const values = replies.map(reply => minutes[reply.id]).filter((n): n is number => typeof n === 'number' && n >= 0 && Number.isFinite(n))
  return { measured: values.length, totalMinutes: values.length ? Number(values.reduce((a, b) => a + b, 0).toFixed(2)) : null }
}

/** 导出采用白名单，排除本地模型名、账号以及答复和任务标识。 */
export function exportableHistory(report: OwnerHistorySummary, messages: OwnerManagementMessage[], minutes: Record<string, number>) {
  const { examined, truncated, invalid, unverified, late, failures } = report
  const entries = report.entries.map(({ at, recorded, verified, stopped, hasError, unknownCost, lateUsage }) =>
    ({ at, recorded: Object.hasOwn(historyLabels, recorded) ? recorded : 'unknown', verified, stopped, hasError, unknownCost,
      lateUsage: lateUsage && { capturedAt: lateUsage.capturedAt, inputTokens: lateUsage.inputTokens, outputTokens: lateUsage.outputTokens } }))
  return { examined, truncated, invalid, unverified, late, failures, entries, questions: observedQuestions(messages),
    effort: effortSummary(answeredClarifications(messages).replies, minutes) }
}
