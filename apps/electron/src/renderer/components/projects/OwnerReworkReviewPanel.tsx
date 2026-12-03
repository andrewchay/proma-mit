import type { OwnerReworkEvidence, OwnerReworkReport } from '@gravitas/shared'
import { revealOwnerHistoryTarget } from './OwnerDesignHistory'

export function ownerReviewRoundAnchor(roundId: string): string { return `owner-review-round-${roundId}` }

function ReviewEvidence({ evidence }: { evidence: OwnerReworkEvidence }): React.ReactElement {
  const label = evidence.reworkOrdinal ? `返工第 ${evidence.reworkOrdinal} 轮` : '初次交付'
  const outcome = { rework: '已批准返工', blocked: '未通过，返工待核对', accepted: '已验收' }[evidence.outcome]
  return <button type="button" className="text-left text-xs text-primary underline underline-offset-4" onClick={() => revealOwnerHistoryTarget(ownerReviewRoundAnchor(evidence.roundId))}>
    {label} · {outcome} · {new Date(evidence.at).toLocaleString('zh-CN')}
  </button>
}

export function OwnerReworkReviewPanel({ reports }: { reports: OwnerReworkReport[] }): React.ReactElement | null {
  if (!reports.length) return null
  return <details className="mt-3 rounded-xl bg-muted/40 p-4" aria-label="交付返工复盘">
    <summary className="cursor-pointer text-sm font-medium">交付返工复盘</summary>
    <p className="mt-2 text-xs text-muted-foreground">根据当前评审历史中可核验的成果、独立评审和 Owner 决定汇总。</p>
    {reports.map(report => <section key={report.id} className="mt-3 space-y-2 rounded-lg bg-background/70 p-3 text-sm">
      <h4 className="font-medium">{report.title} · {report.failedRounds} 轮未通过，{report.reworkRounds} 轮已批准返工</h4>
      {report.patterns.length === 0 && <p className="text-muted-foreground">当前记录中未发现反复未通过的同一项标准。</p>}
      {report.patterns.map((pattern, index) => <div key={`${pattern.criterion}-${index}`} className="space-y-1.5 border-t border-border/50 pt-2">
        <p className="font-medium [overflow-wrap:anywhere]">{pattern.criterion}</p>
        <p className="text-xs text-muted-foreground">{pattern.failures.length} 轮未通过 · 首次见于{pattern.firstObservedStage === 'review' ? '独立评审' : 'Owner 检查'} · {pattern.accepted ? '后续已有通过证据' : '暂无后续通过证据'}</p>
        {pattern.requestedChange && <p className="[overflow-wrap:anywhere]">Owner 留下的修改意见 · {pattern.requestedChange}</p>}
        <p>下次委派时把这条标准单列为交付前检查，约定验证方式，并要求员工随成果附上核对结果。</p>
        <ul className="flex flex-wrap gap-x-4 gap-y-1" aria-label="对应的评审和验收轮次">
          {pattern.failures.map(round => <li key={round.roundId}><ReviewEvidence evidence={round} /></li>)}
          {pattern.accepted && <li><ReviewEvidence evidence={pattern.accepted} /></li>}
        </ul>
      </div>)}
    </section>)}
  </details>
}
