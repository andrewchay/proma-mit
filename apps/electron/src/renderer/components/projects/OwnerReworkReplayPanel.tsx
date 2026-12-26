import { atom, useAtom } from 'jotai'
import { useMemo } from 'react'
import type { OwnerHistoricalPolicyReplay, OwnerReworkReplay, OwnerReworkReport, OwnerReworkRetest, ProjectOwnerGoalResult } from '@gravitas/shared'

function ReplayRange({ report }: { report: OwnerReworkReplay }) {
  if (report.status !== 'completed' || !report.rounds || report.rounds.length < 2
    || report.rounds.some(row => !row.heldOutPairing || row.heldOutBaseline.cases !== row.heldOutCandidate.cases)) return <p>完整配对轮次不足，无法比较波动。</p>
  const avoided = report.rounds.map(row => row.heldOutBaseline.falseAcceptances - row.heldOutCandidate.falseAcceptances)
  const minimum = Math.min(...avoided)
  return <p>合成留出样例共 {report.rounds.length} 轮，每轮减少误收 {minimum} 至 {Math.max(...avoided)} 项。实际项目收益待对照。
    {report.syntheticPassed && minimum > 0 ? '建议保留当前授权，在项目内验证候选检查。' : '建议保留当前策略和授权。'}</p>
}

function ObservedTrials({ reports }: { reports?: readonly OwnerReworkReport[] }) {
  const outcomes = new Map<string, OwnerReworkRetest['status']>()
  for (const report of reports ?? []) {
    for (const pattern of report.patterns) {
      for (const { result } of pattern.trials ?? []) {
        if (!result) continue
        const previous = outcomes.get(result.round.roundId)
        outcomes.set(result.round.roundId, previous && previous !== result.status ? 'inconclusive' : result.status)
      }
    }
  }
  const results = [...outcomes.values()]
  return <p className="mt-2 text-muted-foreground">
    {results.length ? `已核对的项目试用记录 · 通过 ${results.filter(result => result === 'passed').length} · 未通过 ${results.filter(result => result === 'failed').length} · 结论不明 ${results.filter(result => result === 'inconclusive').length}。这些记录缺少同输入基线。`
      : '暂无已加载的项目试用结果。'}
  </p>
}

export function OwnerReworkReplayPanel({ projectId, taskId, observations, historical }: { projectId: string; taskId?: string; observations?: readonly OwnerReworkReport[]; historical?: OwnerHistoricalPolicyReplay }) {
  const api = window.electronAPI?.paa?.project
  const state = useMemo(() => atom<{ reports: OwnerReworkReplay[]; historical?: OwnerHistoricalPolicyReplay; loaded: boolean; busy: boolean; error: string }>(
    { reports: [], loaded: false, busy: false, error: '' },
  ), [projectId, taskId])
  const [view, setView] = useAtom(state)
  const policyReplay = view.historical ?? historical
  async function update(action?: () => Promise<ProjectOwnerGoalResult<unknown>>) {
    if (!api?.listOwnerReworkReplays) return
    setView(previous => ({ ...previous, busy: true, error: '' }))
    try {
      const result = await action?.()
      const [listed, fromHistory] = await Promise.all([
        api.listOwnerReworkReplays({ projectId }),
        api.getOwnerManagement({ projectId, taskId, detail: 'rework' }).catch(() => undefined),
      ])
      if (!listed.ok) throw new Error(listed.error.message)
      setView({ reports: listed.value, historical: fromHistory?.ok ? fromHistory.value.historicalPolicyReplay : undefined, loaded: true, busy: false, error: result && !result.ok ? result.error.message : '' })
    } catch (error) {
      setView(previous => ({ ...previous, busy: false, error: error instanceof Error ? error.message : String(error) }))
    }
  }
  if (!api?.listOwnerReworkReplays) return null
  return <details className="mt-3 rounded-lg border p-3 text-xs" onToggle={event => { if (event.currentTarget.open && !view.loaded && !view.busy) void update() }}>
    <summary className="cursor-pointer text-sm font-medium">交付策略复盘</summary>
    <p className="mt-2 text-muted-foreground">用同一组冻结的汇率兑换器样例，对比只检查加载和实际执行换算。交替先后顺序运行两轮，结果仅供演示，不改变项目执行提示。复跑使用本地浏览器与合成样例，不消耗模型额度。</p>
    <ObservedTrials reports={observations} />
    {policyReplay?.compared ? <section aria-label="历史交付规则对照" className="mt-2 space-y-1">
      <p>以 {policyReplay.compared} 份已核验的项目回执重放两套验收规则，判定分歧 {policyReplay.disagreements} 项，证据不足 {policyReplay.excluded} 项。</p>
      <p>只看评审结论预计误收 {policyReplay.baseline.unsafeAccepts} 项；加入逐项核对后预计误收 {policyReplay.candidate.unsafeAccepts} 项，可能多暂缓 {Math.max(0, policyReplay.candidate.heldAccepted - policyReplay.baseline.heldAccepted)} 项。</p>
      <p>{policyReplay.candidate.unsafeAccepts > policyReplay.baseline.unsafeAccepts || policyReplay.candidate.heldAccepted > policyReplay.baseline.heldAccepted
        ? '候选规则有退化，保留当前策略并复核分歧。'
        : policyReplay.disagreements === 0 ? '本次判定一致，没有证据支持更换策略。' : '候选规则可继续人工复核，暂不扩大授权。'}</p>
      <p className="text-muted-foreground">只重放已归档回执。排除项不计入效果，未测量模型、费用和人工用时的变化。</p>
    </section> : <p className="mt-2 text-muted-foreground">暂无可用于策略对照的历史交付回执。{policyReplay?.excluded ? '证据不足 ' + policyReplay.excluded + ' 项。' : ''}</p>}
    <div className="mt-2 flex gap-3">
      <button type="button" disabled={view.busy} onClick={() => void update(() => api.runOwnerReworkReplay({ projectId }))} className="rounded border px-2 py-1 text-primary">运行合成样例</button>
      <button type="button" disabled={view.busy} onClick={() => void update()} className="text-primary underline">刷新</button>
    </div>
    {view.busy && <p role="status" className="mt-2">正在处理复跑记录…</p>}
    {view.error && <p role="alert" className="mt-2 text-destructive">{view.error}</p>}
    {view.reports.map(report => <section key={report.id} className="mt-3 space-y-2 rounded-md bg-muted/50 p-2">
      <p className="font-medium">{new Date(report.createdAt).toLocaleString()} · {report.status === 'completed' ? '复跑完成' : report.status === 'interrupted' ? '复跑中断' : '正在复跑'}</p>
      <p className="break-all text-muted-foreground">冻结基准 {report.benchmarkHash}</p>
      {report.suggestion && <p>返工记录中有 {report.suggestion.failures} 次未通过「{report.suggestion.criterion}」。候选要求提交前实际检查关键操作及其结果。</p>}
      <ReplayRange report={report} />
      {report.rounds?.map((round, i) => <p key={i} className="text-muted-foreground">
        第 {i + 1} 轮 · 留出误收 {round.heldOutBaseline.falseAcceptances} → {round.heldOutCandidate.falseAcceptances}
        {' · '}候选留出通过 {round.heldOutCandidate.verifiedDelivered}/{round.heldOutCandidate.cases} · 每份通过耗时 {round.heldOutCandidate.msPerVerifiedDelivery ?? '未知'} ms
        {round.heldOutPairing && ` · 同输入配对改善 ${round.heldOutPairing.improved} · 退化 ${round.heldOutPairing.regressed} · 一致 ${round.heldOutPairing.unchanged}`}
      </p>)}
      {report.rounds?.length && <p>首轮明细</p>}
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
      {report.decision && <p>{report.rollbackAvailable ? '历史采纳已停用，可补记回滚。' : report.decision === 'adopted' ? '本记录曾采用候选提示。' : '已记录回滚。'}</p>}
      {report.rollbackAvailable && <button type="button" disabled={view.busy} className="text-primary underline"
        onClick={() => void update(() => api.decideOwnerReworkReplay({ projectId, id: report.id, decision: 'rolled_back' }))}>回滚候选提示</button>}
    </section>)}
  </details>
}
