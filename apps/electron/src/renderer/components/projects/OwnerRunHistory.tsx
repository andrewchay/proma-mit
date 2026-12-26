import { OwnerPairedTrials } from './OwnerPairedTrials'
import { useMemo } from 'react'
import { useAtom } from 'jotai'
import { atomWithStorage, createJSONStorage } from 'jotai/utils'
import { toast } from 'sonner'
import { historyLabels, validMinutes, answeredClarifications, observedQuestions, effortSummary, exportableHistory, routeComparison } from './owner-history-metrics'
import type { OwnerHistorySummary, OwnerManagementMessage } from '@gravitas/shared'

const storage = createJSONStorage<Record<string, number>>()
const minuteStorage = {
  ...storage,
  getItem(key: string) {
    try { return storage.getItem(key, {}) } catch { return {} }
  },
  setItem(key: string, value: Record<string, number>) {
    try { window.localStorage.setItem(key, JSON.stringify(value)) }
    catch { toast.error('无法保存人工用时，本次修改仅在当前页面有效。') }
  },
}

function ModelComparison({ report }: { report: OwnerHistorySummary }) {
  const comparisons = (['owner_planning', 'owner_execution_assignment'] as const)
    .map(purpose => ({ purpose, ...routeComparison(report.entries, purpose) })).filter(group => group.rows.length)
  if (!comparisons.length) return null
  return <details>
    <summary className="cursor-pointer">本项目模型记录</summary>
    <p>只统计通过身份校验且有请求摘要的记录。有效回复含澄清，不能代表交付质量。费用来自运行时，实扣待核对。配置编号仅用于本次对照，不自动切换模型。</p>
    {comparisons.map(group => <section key={group.purpose} className="mt-2">
      <b>{group.purpose === 'owner_planning' ? '规划与沟通' : '派工'}</b>
      {group.rows.map(row => <p className="break-words" key={row.group}>配置 {row.group} · {row.model} · 有效回复 {row.valid}/{row.count} · 每次均费 {row.mean === null ? '未知' : '$' + row.mean.toFixed(6)}</p>)}
      <p>{group.note}</p>
    </section>)}
  </details>
}

export function OwnerRunHistory({ projectId, report, messages }: { projectId: string; report: OwnerHistorySummary; messages: OwnerManagementMessage[] }) {
  const questions = observedQuestions(messages)
  const { replies } = answeredClarifications(messages)
  const [stored, setMinutes] = useAtom(useMemo(() => atomWithStorage<Record<string, number>>(
    'owner-reply-minutes:' + projectId, {}, minuteStorage, { getOnInit: true }), [projectId]))
  const minutes = useMemo(() => validMinutes(stored), [stored])
  const effort = effortSummary(replies, minutes)
  if (!report.examined && !questions.asked) return null
  function download() {
    const link = document.createElement('a')
    link.href = URL.createObjectURL(new Blob([JSON.stringify(exportableHistory(report, messages, minutes), null, 2)], { type: 'application/json' }))
    link.download = 'owner-run-history.json'
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 1000)
  }
  return <details className="mt-3 space-y-2 rounded-xl bg-muted/40 p-3 text-xs">
    <summary className="cursor-pointer font-medium">Owner 历史回执 · {report.examined} 条 · {report.failures} 次失败</summary>
    <p>已加载记录中共 {questions.asked} 个澄清问题，已答复 {questions.answered} 个。
      {questions.medianMs !== null && <>答复等待中位数 {(questions.medianMs / 60000).toFixed(1)} 分钟，含离线等待。</>}</p>
    {!!replies.length && <details>
      <summary className="cursor-pointer">人工用时 · 已填 {effort.measured}/{replies.length} 次 · {effort.totalMinutes === null ? '未知' : '已填合计 ' + effort.totalMinutes + ' 分钟'}</summary>
      <p>按首次答复时间列出，仅在本机保存你填写的分钟数。留空表示未知，导出只含合计。</p>
      {replies.map(reply => <label key={reply.id} className="mt-1 flex items-center gap-2">
        {new Date(reply.at).toLocaleString()}
        <input type="number" min={0} step="any" className="w-24 rounded border bg-background px-1" placeholder="未知"
          key={String(minutes[reply.id])} defaultValue={minutes[reply.id] ?? ''} onBlur={event => {
            const input = event.currentTarget
            const value = input.valueAsNumber
            if (input.validity.badInput || (input.value && (!Number.isFinite(value) || value < 0))) {
              input.value = String(minutes[reply.id] ?? '')
              return
            }
            setMinutes(previous => {
              const next = validMinutes(previous)
              if (Number.isFinite(value)) next[reply.id] = value
              else delete next[reply.id]
              return next
            })
          }} /> 分钟
      </label>)}
    </details>}
    <ModelComparison report={report} />
    <OwnerPairedTrials key={projectId} projectId={projectId} entries={report.entries} />
    <p>{report.truncated && '仅列最近 100 条。'}原始结论未通过当前协议 {report.unverified} 条，完整性或身份待核查 {report.invalid} 条，迟到用量 {report.late} 条。历史状态仅供查阅，不恢复授权或自动重试。</p>
    <button type="button" onClick={download} className="text-primary underline">导出历史摘要（无正文、账号和请求编号）</button>
    <ul className="max-h-56 overflow-y-auto">
      {report.entries.map((row,i) => <li key={i}>{new Date(row.at).toLocaleString()}{row.trialKey && ' · #' + row.trialKey.slice(0, 10)} · {Object.hasOwn(historyLabels, row.recorded) ? historyLabels[row.recorded] : historyLabels.unknown}
        {!row.verified && ' · 仅原始记录'}{row.hasError && ' · 有错误回执'}{row.unknownCost && ' · 费用未知'}
        {row.lateUsage && <> · 迟到回执 {new Date(row.lateUsage.capturedAt).toLocaleString()} · 输入 {row.lateUsage.inputTokens} / 输出 {row.lateUsage.outputTokens} tokens，保留原结论</>}</li>)}
    </ul>
  </details>
}
