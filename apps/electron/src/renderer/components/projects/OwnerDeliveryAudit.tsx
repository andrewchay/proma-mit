import type { deliveryAudit } from './owner-delivery-audit'

export function OwnerDeliveryAudit({ report, decisionCharge, onLoadHistory, historyLoading }: {
  decisionCharge?: import('@gravitas/shared').OwnerManagementView['decisionCharge']
  report: ReturnType<typeof deliveryAudit>
  onLoadHistory?: () => void
  historyLoading?: boolean
}) {
  if (!report) return null
  const cost = (micros: number) => '$' + (micros / 1000000).toFixed(6)
  const time = (at: number) => new Date(at).toLocaleString()
  function download() {
    const url = URL.createObjectURL(new Blob([JSON.stringify({ ...report, decisionCharge: decisionCharge ?? null }, null, 2)], { type: 'application/json' }))
    const link = document.createElement('a')
    link.href = url
    link.download = 'delivery-audit.json'
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  return <details className="my-2 text-xs">
    <summary className="cursor-pointer">执行与纠正记录 · {report.attempts.length} 次命令 · {report.reviews.length} 条人工反馈</summary>
    {report.baseArtifactHash && <p>本版为本地修订，下方执行和评审归属基础版本 {report.baseArtifactHash.slice(0, 12)}。</p>}
    {report.linkStatus === 'review_unavailable' && <p>未找到唯一匹配的验收评审，执行尝试和费用待核对。</p>}
    {report.linkStatus === 'execution_unavailable' && <p>已找到验收评审，原交付执行的绑定仍待核对。</p>}
    {report.attempts.length > 0 && <p>
      本次授权内的同任务命令 · 已知费用 {report.knownCostMicros === null ? '未知' : cost(report.knownCostMicros)}
      {report.unknownCosts > 0 && ` · ${report.unknownCosts} 次费用未知`}
      {report.missingTerminal > 0 && ` · ${report.missingTerminal} 次终态待核对`}
      {' · 不含 Owner 管理费用'}
    </p>}
    <p>本版 Owner 验收决定 · {decisionCharge
      ? ({ reported: '运行时报告', rated: '按审核费率估算上界', reserved: '实扣未知，保留预留' }[decisionCharge.source] + ' ' + cost(decisionCharge.micros))
      : '尚无可单独归集的费用'}。不含跨版本共用的规划与沟通。</p>
    {report.attempts.map((row, i) => <p key={i}>
      {time(row.createdAt)} · 第 {row.round + 1} 轮 · {row.role === 'reviewer' ? '复核' : '执行'} · {row.state} · {row.result}
      {' · '}{row.costMicros === null ? '费用未知' : cost(row.costMicros)}
      {row.evidenceForVersion === 'review' && ' · 匹配评审'}
      {row.evidenceForVersion === 'execution' && ' · 匹配交付执行'}
    </p>)}
    {report.reviews.map((row, i) => <p key={i}>{time(row.at)} · {row.decision === 'accepted' ? '认可' : row.decision === 'changes_requested' ? '要求修改' : row.decision === 'deferred' ? '稍后审阅' : '补充反馈'}</p>)}
    <div className="flex flex-wrap gap-3">
      {onLoadHistory && <button type="button" className="underline" disabled={historyLoading} onClick={onLoadHistory}>
        {historyLoading ? '正在读取历史…' : '读取更早的对话和反馈'}
      </button>}
      <button type="button" className="underline" onClick={download}>导出本版记录（无正文）</button>
    </div>
  </details>
}
