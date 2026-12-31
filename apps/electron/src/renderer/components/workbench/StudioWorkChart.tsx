import { useMemo } from 'react'
import { atom, useAtom } from 'jotai'
import type { ProjectInsights } from '@gravitas/shared'

type Review = NonNullable<ProjectInsights['review']>
type Row = { name: string; value: number | null; label: string; detail: string; source?: string }

function duration(ms: number) {
  if (ms < 60000) return (ms / 1000).toLocaleString() + ' 秒'
  return ms < 3600000 ? (ms / 60000).toFixed(1) + ' 分' : (ms / 3600000).toFixed(1) + ' 小时'
}

function cost(amount: number | null) {
  if (amount == null) return '未上报'
  return amount > 0 && amount < 0.0001 ? '< $0.0001' : '$' + amount.toFixed(4)
}

const at = (date: number) => new Date(date).toLocaleString()
const charts = ['时间分配', '返工次数', '模型费用']

function rowsFor({ summary, chain, runs, receipts }: Review, metric: number): Row[] {
  if (metric === 0) return runs.map(r => ({
    name: r.title || '项目执行', label: duration(r.durationMs), value: r.durationMs,
    detail: '执行编号 ' + r.id + ' · 结束于 ' + at(r.at),
  }))
  if (metric === 2) return receipts.map(r => ({
    name: r.purpose === 'owner_execution_assignment' ? '执行分派' : r.purpose === 'owner_planning' ? 'Owner 规划' : 'Owner 回执',
    label: cost(r.amount), value: r.amount,
    detail: '回执时间 ' + at(r.at) + ' · ' + (r.verified ? '已核验' : '未核验') + ' · ' + (r.amount == null ? '未计入合计' : cost(r.amount)),
  }))
  const rejections = chain.events.filter(e => e.action === 'reject' && e.actor === 'local-user' && e.at >= summary.start && e.at <= summary.end)
  return rejections.reverse().map(e => {
    const draft = chain.draftHistory.find(d => d.id === e.entityId && d.version === e.version)
    return {
      name: (draft?.title || '原稿缺失') + ' v' + e.version, value: 1, label: '1 次',
      detail: at(e.at) + ' · ' + (e.comment || '退回修改'), source: e.id,
    }
  })
}

export function StudioWorkChart({ review, evidence }: { review: Review; evidence: (id: string) => void }) {
  const [metric, choose] = useAtom(useMemo(() => atom(0), []))
  // biome-ignore lint/correctness/useExhaustiveDependencies: 新时段或指标不能沿用旧明细行索引。
  const [selected, expand] = useAtom(useMemo(() => atom<number | null>(null), [review, metric]))
  const { summary: s } = review
  const rows = useMemo(() => rowsFor(review, metric), [review, metric])
  const maximum = rows.reduce((max,r) => Math.max(max, r.value ?? 0), 0)
  return <>
    <div className="gv-stats">
      <div><small>执行累计</small>{duration(s.durationMs)}</div>
      <div><small>人工返工</small>{s.rejected} <span className="gv-caption">次</span></div>
      <div><small>Owner 已知费用</small>{cost(s.ownerUsd)}</div>
    </div>
    <section className="gv-panel">
      <h2>{charts[metric]}</h2>
      <div className="gv-topic">{['时间','返工','费用'].map((name,i) =>
        <button key={name} className="gv-button" aria-pressed={i === metric} onClick={() => choose(i)}>{name}</button>)}</div>
      {!rows.length && <p className="gv-sub">当前时段没有相关记录。</p>}
      {rows.map(({ name, value, label, detail, source },i) => <div key={i}>
        <button className="gv-metric-row" aria-label={name + ' · ' + label + ' · 记录 ' + (i+1)} aria-expanded={selected === i} onClick={() => expand(selected === i ? null : i)}>
          <span className="truncate" title={name}>{name}</span>
          <span className="gv-strip"><i style={{ width: (maximum && value != null ? 100 * value / maximum : 0) + '%', background: metric === 1 ? '#c99052' : 'var(--gv-green)' }}/></span>
          <span>{label}</span>
        </button>
        {selected === i && <p className="gv-caption">{name} · {detail}
          {source && <button className="gv-button gv-link" onClick={()=>evidence(source)}>原始证据</button>}</p>}
      </div>)}
      <p className="gv-caption">{metric === 0 ? '按结束时间计入，并行时长分别累计。' + (s.executions > review.runs.length ? '仅列出最近 100 条。' : '')
        : metric === 1 ? '每次人工退回计一次。展开可查看版本与依据。' : '最近 100 条 Owner 回执中，区间内已知金额 ' + s.known + '/' + s.receipts + '。'}</p>
      {s.incomplete && <p className="gv-caption">费用记录不完整，未知金额未计入。</p>}
      <details><summary>统计范围 · 已验收 {s.accepted} 版 · 已结束 {s.executions} 次</summary>{at(s.start)} 至 {at(s.end)}</details>
    </section>
  </>
}
