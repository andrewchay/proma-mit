import { atom, useAtom } from 'jotai'
import { useMemo } from 'react'
import type { OwnerReworkReplay, ProjectOwnerGoalResult } from '@gravitas/shared'

export function OwnerReworkReplayPanel({ projectId }: { projectId: string }) {
  const api = window.electronAPI?.paa?.project
  const state = useMemo(() => atom<{ reports: OwnerReworkReplay[]; loaded: boolean; busy: boolean; error: string }>(
    { reports: [], loaded: false, busy: false, error: '' },
  ), [projectId])
  const [view, setView] = useAtom(state)
  async function update(action?: () => Promise<ProjectOwnerGoalResult<unknown>>) {
    if (!api?.listOwnerReworkReplays) return
    setView(previous => ({ ...previous, busy: true, error: '' }))
    try {
      const result = await action?.()
      const listed = await api.listOwnerReworkReplays({ projectId })
      if (!listed.ok) throw new Error(listed.error.message)
      setView({ reports: listed.value, loaded: true, busy: false, error: result && !result.ok ? result.error.message : '' })
    } catch (error) {
      setView(previous => ({ ...previous, busy: false, error: error instanceof Error ? error.message : String(error) }))
    }
  }
  if (!api?.listOwnerReworkReplays) return null
  return <details className="mt-3 rounded-lg border p-3 text-xs" onToggle={event => { if (event.currentTarget.open && !view.loaded && !view.busy) void update() }}>
    <summary className="cursor-pointer text-sm font-medium">交付复跑与改进记录</summary>
    <p className="mt-2 text-muted-foreground">用同一组冻结的汇率兑换器样例，对比只检查加载和实际执行换算。复跑使用本地浏览器与合成样例，不消耗模型额度。</p>
    <div className="mt-2 flex gap-3">
      <button type="button" disabled={view.busy} onClick={() => void update(() => api.runOwnerReworkReplay({ projectId }))} className="rounded border px-2 py-1 text-primary">运行配对复跑</button>
      <button type="button" disabled={view.busy} onClick={() => void update()} className="text-primary underline">刷新</button>
    </div>
    {view.busy && <p role="status" className="mt-2">正在处理复跑记录…</p>}
    {view.error && <p role="alert" className="mt-2 text-destructive">{view.error}</p>}
    {view.reports.map(report => <section key={report.id} className="mt-3 space-y-2 rounded-md bg-muted/50 p-2">
      <p className="font-medium">{new Date(report.createdAt).toLocaleString()} · {report.status === 'completed' ? '复跑完成' : report.status === 'interrupted' ? '复跑中断' : '正在复跑'}</p>
      <p className="break-all text-muted-foreground">冻结基准 {report.benchmarkHash}</p>
      {report.suggestion && <p>返工记录中有 {report.suggestion.failures} 次未通过「{report.suggestion.criterion}」。候选要求提交前实际检查关键操作及其结果。</p>}
      {report.outcomes && <div className="overflow-auto"><table className="w-full whitespace-nowrap text-left">
        <thead><tr><th>组别</th><th>首轮通过</th><th>返工</th><th>误收</th><th>核验交付</th><th>毫秒／交付</th><th>美元／交付</th></tr></thead>
        <tbody>{([
          ['基线', report.outcomes.baseline], ['候选', report.outcomes.candidate],
          ['留出基线', report.outcomes.heldOutBaseline], ['留出候选', report.outcomes.heldOutCandidate],
        ] as const).map(([label, row]) => <tr key={label} className="border-t"><td>{label}</td>
          <td>{row.firstPass}/{row.cases}</td><td>{row.reworkRounds}</td><td>{row.falseAcceptances}</td>
          <td>{row.verifiedDelivered}/{row.cases}</td><td>{row.msPerVerifiedDelivery ?? '—'}</td>
          <td>{row.costUsdPerVerifiedDelivery ?? '—'}</td></tr>)}</tbody>
      </table></div>}
      {report.decision && <p>{report.active ? '该候选提示已在本项目生效。' : report.decision === 'adopted' ? '本记录曾采用候选提示。' : '已记录回滚。'}</p>}
      {report.eligible && !report.active && <button type="button" disabled={view.busy} className="mr-3 text-primary underline"
        onClick={() => void update(() => api.decideOwnerReworkReplay({ projectId, id: report.id, decision: 'adopted' }))}>采用到本项目的交互验收提示</button>}
      {report.active && <button type="button" disabled={view.busy} className="text-primary underline"
        onClick={() => void update(() => api.decideOwnerReworkReplay({ projectId, id: report.id, decision: 'rolled_back' }))}>回滚候选提示</button>}
    </section>)}
  </details>
}
