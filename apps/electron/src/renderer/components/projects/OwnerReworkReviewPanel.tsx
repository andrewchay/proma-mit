import type { OwnerReworkEvidence, OwnerReworkReport, OwnerReworkRetest } from '@gravitas/shared'
import { revealOwnerHistoryTarget } from './OwnerDesignHistory'

export function ownerReviewRoundAnchor(roundId: string): string { return `owner-review-round-${roundId}` }

function ReviewEvidence({ evidence }: { evidence: OwnerReworkEvidence }): React.ReactElement {
  const label = evidence.reworkOrdinal ? `返工第 ${evidence.reworkOrdinal} 轮` : '初次交付'
  const outcome = { rework: '已批准返工', blocked: '已阻断', accepted: '已验收', escalated: '待协商' }[evidence.outcome]
  return <button type="button" className="text-left text-xs text-primary underline underline-offset-4" onClick={() => revealOwnerHistoryTarget(ownerReviewRoundAnchor(evidence.roundId))}>
    {label} · {outcome} · {new Date(evidence.at).toLocaleString('zh-CN')}
  </button>
}

const retestStatus = { passed: '单项复测通过', failed: '单项复测未通过', inconclusive: '单项复测证据不足或结论不一致' } as const
const checkStatus = { met: '通过', not_met: '未通过', not_verified: '未验证' } as const

function RetestEvidence({ retest }: { retest: OwnerReworkRetest }): React.ReactElement {
  return <div className="space-y-1 text-xs [overflow-wrap:anywhere]">
    <p className="font-medium">{retestStatus[retest.status]}</p>
    {retest.reviewer && <p>独立评审 · {checkStatus[retest.reviewer.status]} · {retest.reviewer.evidence}</p>}
    {retest.owner && <p>Owner 检查 · {checkStatus[retest.owner.status]} · {retest.owner.evidence}</p>}
    <ReviewEvidence evidence={retest.round} />
  </div>
}

export function OwnerReworkReviewPanel({ reports }: { reports: OwnerReworkReport[] }): React.ReactElement | null {
  if (!reports.length) return null
  return <details className="mt-3 rounded-xl bg-muted/40 p-4" aria-label="交付返工复盘">
    <summary className="cursor-pointer text-sm font-medium">交付返工复盘</summary>
    <p className="mt-2 text-xs text-muted-foreground">根据当前评审历史中可核验的成果、独立评审和 Owner 决定汇总。</p>
    {reports.map(report => <section key={report.id} className="mt-3 space-y-2 rounded-lg bg-background/70 p-3 text-sm">
      <h4 className="font-medium">{report.title} · {report.failedRounds} 轮未通过，{report.reworkRounds} 轮已批准返工</h4>
      {report.patterns.length === 0 && <p className="text-muted-foreground">当前记录中没有可逐项复测的标准。</p>}
      {report.patterns.map((pattern, index) => <div key={`${pattern.criterion}-${index}`} className="space-y-1.5 border-t border-border/50 pt-2">
        <p className="font-medium [overflow-wrap:anywhere]">{pattern.criterion}</p>
        <p className="text-xs text-muted-foreground">{pattern.failures.length} 轮未通过 · 首次见于{pattern.firstObservedStage === 'review' ? '独立评审' : 'Owner 检查'}</p>
        {pattern.requestedChange && <p className="[overflow-wrap:anywhere]">Owner 留下的修改意见 · {pattern.requestedChange}</p>}
        {!pattern.trials?.length && pattern.retest?.status !== 'passed' && <p>下次委派时把这条标准单列为交付前检查，约定验证方式，并要求员工随成果附上核对结果。</p>}
        <ul className="flex flex-wrap gap-x-4 gap-y-1" aria-label="未通过的原评审轮次">
          {pattern.failures.filter(round => round.roundId !== pattern.retest?.round.roundId).map(round => <li key={round.roundId}><ReviewEvidence evidence={round} /></li>)}
        </ul>
        {pattern.retest && !pattern.trials?.some(trial => trial.result?.round.roundId === pattern.retest?.round.roundId) && <RetestEvidence retest={pattern.retest} />}
        {!pattern.retest && !pattern.trials?.length && <p className="text-xs text-muted-foreground">待复测</p>}
        {pattern.trials?.map(trial => <div key={trial.sameTask ? 'rework' : 'first-delivery'} className="space-y-1 rounded bg-muted/40 p-2 text-xs">
          <p className="font-medium">已安排交付前检查 · {trial.taskTitle} · {trial.ordinal ? `返工第 ${trial.ordinal} 轮` : '初次交付'}</p>
          <p className="text-muted-foreground">已记录到委派 · {new Date(trial.queuedAt).toLocaleString('zh-CN')}</p>
          {trial.result ? <RetestEvidence retest={trial.result} /> : <p>{trial.executionEndedWithoutResult ? '本次执行已结束，缺少可核验的复测结果' : '等待本轮独立评审与 Owner 决定'}</p>}
          {trial.delivery && <p>
            相似交付的首轮验收 · 原任务未通过，试用任务{trial.delivery.firstPass ? '通过' : '未通过'}。
            {pattern.accepted && trial.delivery.reworkRounds !== undefined && ` 通过验收前的返工轮数由 ${pattern.accepted.reworkOrdinal} 轮变为 ${trial.delivery.reworkRounds} 轮。`}
            {' 这是一对任务的观察结果。'}
          </p>}
        </div>)}
      </div>)}
    </section>)}
  </details>
}
