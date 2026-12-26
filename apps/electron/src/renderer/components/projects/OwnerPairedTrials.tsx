import { useMemo, type FormEvent } from 'react'
import { atom, useAtom } from 'jotai'
import type { OwnerHistorySummary } from '@gravitas/shared'
import { compareTrials, eligibleRun, kinds, reasons, type Observation, type Trial } from './owner-paired-trials'
import { historyLabels } from './owner-history-metrics'

type Entries = OwnerHistorySummary['entries']
const field = 'rounded border bg-background px-2 py-1 min-w-0'
function runLabel(run: Entries[number]) {
  return [new Date(run.at).toLocaleString(), '#' + run.trialKey?.slice(0, 10), run.route?.purpose === 'owner_planning' ? '规划与沟通' : '派工',
    '配置 ' + run.route?.group, run.route?.model, historyLabels[run.recorded] ?? '未知'].join(' · ')
}

function ObservationInputs({ side, available }: { side: string; available: Entries }) {
  return <fieldset className="grid grid-cols-2 gap-2 rounded border p-2">
    <legend>{side}</legend>
    <select className={field + ' col-span-2'} required name={side} aria-label={side + '回执'} defaultValue="">
      <option value="">选择回执</option>
      {available.map((run, i) => <option key={run.trialKey} value={run.trialKey}>{i + 1}. {runLabel(run)}</option>)}
    </select>
    <label>人工分钟<input className={field + ' w-full'} type="number" min="0" required step="any" name={side + 'minutes'} /></label>
    <label>干预次数<input className={field + ' w-full'} type="number" min="0" required name={side + 'count'} /></label>
    <select className={field} required name={side + 'reason'} aria-label={side + '干预原因'} defaultValue="">
      <option value="">干预原因</option>
      {Object.entries(reasons).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
    </select>
    <select className={field} required name={side + 'passed'} aria-label={side + '质量判断'} defaultValue="">
      <option value="">质量判断</option><option value="yes">通过</option><option value="no">未通过</option>
    </select>
    <label className="col-span-2"><input type="checkbox" name={side + 'missed'} /> 漏报必要审批或失败</label>
  </fieldset>
}

function observation(data: FormData, side: string): Observation {
  return { key: String(data.get(side)), minutes: Number(data.get(side + 'minutes')), count: Number(data.get(side + 'count')),
    reason: data.get(side + 'reason') as Observation['reason'], passed: data.get(side + 'passed') === 'yes', missed: data.has(side + 'missed') }
}

function load(key: string) {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(key) ?? '[]')
    if (Array.isArray(raw)) return raw as Trial[]
  } catch { /* 读取失败时不允许覆盖原记录。 */ }
  return null
}

export function OwnerPairedTrials({ projectId, entries }: { projectId: string; entries: Entries }) {
  const key = 'owner-trials:v1:' + projectId
  const [records, setRecords] = useAtom(useMemo(() => atom(load(key)), [key]))
  const [error, setError] = useAtom(useMemo(() => atom(''), []))
  if (!records) return <p role="alert">本机配对记录无法读取，已停止写入。</p>
  const { groups, included, excluded, used } = compareTrials(entries, records)
  const available = entries.filter(eligibleRun).filter(row => !used.has(row.trialKey))
  const byKey = new Map(entries.map(row => [row.trialKey, row]))
  function persist(next: Trial[]) {
    try {
      if (JSON.stringify(load(key)) !== JSON.stringify(records)) {
        setError('本机记录已变化，请刷新后再操作。')
        return false
      }
      localStorage.setItem(key, JSON.stringify(next))
    } catch { setError('配对记录未保存，请检查本机存储。'); return false }
    setRecords(next)
    setError('')
    return true
  }
  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (!records) return
    const data = new FormData(e.currentTarget)
    const pair: Trial = { kind: data.get('kind') as Trial['kind'], series: Number(data.get('series')), matched: true,
      before: observation(data, '基线'), after: observation(data, '候选') }
    const next = [...records, pair]
    if (!data.has('matched') || !compareTrials(entries, next).included.has(records.length)) {
      setError('请选两条同用途的不同回执。比较模型需不同配置，其他对照需同一配置。请核对干预次数和原因，失败或停止的回执不能标记通过。')
      return
    }
    if (persist(next)) e.currentTarget.reset()
  }
  function download() {
    const link = document.createElement('a')
    const report = { source: '本机人工配对，费用来自运行时报告', excluded, groups }
    link.href = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }))
    link.download = 'owner-paired-trials.json'
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 1000)
  }
  return <details className="space-y-2">
    <summary className="cursor-pointer">人工配对对照 · {included.size} 对</summary>
    <p>人工核对同一任务的两次运行，只在本机记录。每条回执仅用一次。时间填实际操作分钟，未干预填 0。费用为单次运行报告金额，非供应商账单。不会自动切换或扩大授权。</p>
    {groups.map((g,i) => <div key={i} className="rounded border p-2">
      <b>{kinds[g.kind]} · 第 {g.series} 组 · {g.purpose === 'owner_planning' ? '规划与沟通' : '派工'} · 配置 {g.from} → {g.to} · {g.n} 对</b>
      <p>通过 {g.beforePass} → {g.afterPass}，退化 {g.regressions}，候选漏报 {g.missed}。{g.interventionsSaved < 0 ? '增加干预' : '减少干预'} {Math.abs(g.interventionsSaved)} 次，{g.minutesSaved < 0 ? '增加' : '节省'} {Math.abs(g.minutesSaved).toFixed(1)} 分钟。</p>
      <p>报告费用合计（美元） {g.beforeUsd?.toFixed(6) ?? '未知'} → {g.afterUsd?.toFixed(6) ?? '未知'}。{g.note}</p>
    </div>)}
    {groups.length > 0 && <button type="button" className="text-primary" onClick={download}>导出配对统计（不含身份和正文）</button>}
    {excluded > 0 && <p>有 {excluded} 对缺少可核验回执、超出当前历史范围或记录不完整，已排除。</p>}
    {records.map((pair, i) => <div className="rounded border p-2" key={i}>
      {included.has(i) ? <>
        <b>{kinds[pair.kind]} · 第 {pair.series} 组</b>
        {[pair.before, pair.after].map((o,j) => <p key={j}>{j ? '候选' : '基线'} · {runLabel(byKey.get(o.key)!)} · {o.minutes} 分钟 · {reasons[o.reason]} {o.count} 次 · {o.passed ? '通过' : '未通过'}{o.missed && ' · 漏报'}</p>)}
      </> : '该对照未计入统计。'}
      <button type="button" className="text-primary" onClick={() => {
        if (confirm('仅移除本机人工对照，保留两次运行的原始回执？')) persist(records.filter((_,n) => n !== i))
      }}>移除对照</button>
    </div>)}
    {available.length < 2 ? <p>需要至少两条尚未配对的已核验运行回执。</p> : <form onSubmit={save} className="space-y-2">
      <p>相同任务类型和方案版本使用同一组号。提醒或策略对照请选择相同配置，模型对照请选择不同配置。</p>
      <select className={field} name="kind" aria-label="对照类型">{Object.entries(kinds).map(([k,v]) => <option key={k} value={k}>{v}</option>)}</select>
      <label> 组号 <input className={field + ' w-20'} type="number" name="series" min="1" max="9999" defaultValue="1" required /></label>
      <ObservationInputs available={available} side="基线" />
      <ObservationInputs available={available} side="候选" />
      <label className="block"><input type="checkbox" required name="matched" /> 已核对两次任务输入、验收标准和干预记录可比</label>
      <button className="text-primary" type="submit">保存人工对照</button>
    </form>}
    {error && <p role="alert">{error}</p>}
  </details>
}
