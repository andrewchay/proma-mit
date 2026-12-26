import type { OwnerHistorySummary, OwnerManagementMessage } from '@gravitas/shared'

const labels: Record<string, string> = {
  proposed: '提出方案', needs_clarification: '需要澄清', replied: '已回复',
  stale: '已失效', failed: '失败', unknown: '结果未知', stopped: '已停止',
}

/** 仅以问题和答复的显式关联计时，不推断用户实际投入。 */
export function observedQuestions(messages: readonly OwnerManagementMessage[]) {
  const opened = new Map<string, number>()
  const waits: number[] = []
  const answered = new Set<string>()
  for (const message of [...messages].sort((a,b) => a.createdAt - b.createdAt)) {
    const id = message.questionId
    if (!id) continue
    const key = JSON.stringify([message.projectId, message.conversationId, message.taskId, id])
    if (message.role === 'assistant' && message.kind === 'clarification' && !opened.has(key)) opened.set(key, message.createdAt)
    const start = opened.get(key)
    if (start !== undefined && message.role === 'user' && message.kind === 'answer' && !answered.has(key)) {
      waits.push(message.createdAt - start)
      answered.add(key)
    }
  }
  waits.sort((a,b) => a-b)
  const middle = Math.floor(waits.length / 2)
  const medianMs = waits.length ? (waits[middle]! + waits[Math.floor((waits.length - 1) / 2)]!) / 2 : null
  return { asked: opened.size, answered: waits.length, medianMs }
}

export function OwnerRunHistory({ report, messages }: { report: OwnerHistorySummary; messages: OwnerManagementMessage[] }) {
  const questions = observedQuestions(messages)
  if (!report.examined && !questions.asked) return null
  function download() {
    const link = document.createElement('a')
    link.href = URL.createObjectURL(new Blob([JSON.stringify({ ...report, questions }, null, 2)], { type: 'application/json' }))
    link.download = 'owner-run-history.json'
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 1000)
  }
  return <details className="mt-3 space-y-2 rounded-xl bg-muted/40 p-3 text-xs">
    <summary className="cursor-pointer font-medium">Owner 历史回执 · {report.examined} 条 · {report.failures} 次失败</summary>
    <p>已加载记录中共 {questions.asked} 个澄清问题，已答复 {questions.answered} 个。
      {questions.medianMs !== null && <>答复等待中位数 {(questions.medianMs / 60000).toFixed(1)} 分钟，含离线等待。</>}</p>
    <p>{report.truncated && '仅列最近 100 条。'}原始结论未通过当前协议 {report.unverified} 条，完整性或身份待核查 {report.invalid} 条，迟到用量 {report.late} 条。历史状态仅供查阅，不恢复授权或自动重试。</p>
    <button type="button" onClick={download} className="text-primary underline">导出历史摘要（无正文、账号和请求编号）</button>
    <ul className="max-h-56 overflow-y-auto">
      {report.entries.map((row,i) => <li key={i}>{new Date(row.at).toLocaleString()} · {labels[row.recorded]}
        {!row.verified && ' · 仅原始记录'}{row.hasError && ' · 有错误回执'}{row.unknownCost && ' · 费用未知'}</li>)}
    </ul>
  </details>
}
