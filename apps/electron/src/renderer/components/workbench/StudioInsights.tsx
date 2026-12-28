import { useCallback, useEffect, useMemo, useRef } from 'react'
import { atom, useAtom } from 'jotai'
import { inspectionRules, type InsightAction, type InsightPeriod, type InspectionReplay, type InspectionRule, type ProjectChain, type ProjectInsights, type WorkSummary } from '@gravitas/shared'
import { JUDGMENT_REASON_LABELS } from '../projects/JudgmentReasonSelect'
import { StudioWorkChart } from './StudioWorkChart'
import './studio-insights.css'

const tabs = ['工作分析', '问题与证据', '改进与评测', '版本与效果'] as const
type Tab = typeof tabs[number]
const link = 'rounded-lg px-3 py-2 text-xs font-medium hover:bg-muted aria-pressed:bg-emerald-700/10 aria-pressed:text-emerald-700 dark:aria-pressed:text-emerald-300 disabled:opacity-50'
const primary = 'rounded-lg bg-[#19614f] px-3 py-2 text-xs font-medium text-white hover:bg-[#114a3d] disabled:opacity-50'
const card = 'space-y-3 rounded-xl border p-4'
const muted = 'text-xs leading-5 text-muted-foreground'
const when = (at: number) => new Date(at).toLocaleString()
const sampleLabels = { before: '退回稿', after: '验收稿', control: '其他任务 · 留出' }

function Summary({ value: s }: { value: WorkSummary }) {
  const seconds = Math.round(s.durationMs / 1000)
  const metrics = [
    ['人工验收', s.accepted + ' 版'], ['退回修改', s.rejected + ' 次'],
    ['执行累计', Math.floor(seconds / 60) + ' 分 ' + seconds % 60 + ' 秒'],
    ['Owner 已知费用', s.ownerUsd == null ? '未上报' : '$' + s.ownerUsd.toFixed(4)],
  ]
  return <div className="space-y-2">
    <p className={muted}>{when(s.start)} 至 {when(s.end)}</p>
    <dl className="grid grid-cols-[repeat(auto-fit,minmax(112px,1fr))] gap-2">
      {metrics.map(([label, value]) => <div key={label} className="rounded-lg bg-muted/50 p-3">
        <dt className={muted}>{label}</dt><dd className="mt-1 text-base font-semibold tabular-nums">{value}</dd>
      </div>)}
    </dl>
    <p className={muted}>按 {s.executions} 条已结束执行的结束时间统计，并行时长分别累计。Owner 规划费用取最近 100 条回执，区间内 {s.known}/{s.receipts} 条有可核验金额。{s.incomplete && '记录不完整，未知金额未计入。'}</p>
  </div>
}

function original(chain: ProjectChain, id: string) {
  const event = chain.events.find(e => e.id === id)
  const versions = chain.draftHistory.filter(v => v.id === event?.entityId && v.version === event.version)
  return { event, draft: versions.length === 1 ? versions[0] : undefined }
}

function Evidence({ chain, id }: { chain: ProjectChain; id: string }) {
  const { event, draft } = original(chain, id)
  if (!event || !draft) return <p role="alert">原始版本缺失或不唯一，无法定位。</p>
  return <div className="space-y-2">
    <h4 className="font-medium">{draft.title} · v{draft.version} · {event.action === 'reject' ? '退回' : '人工验收'}</h4>
    <div className="max-h-52 overflow-auto whitespace-pre-wrap rounded-lg bg-muted/50 p-3">{draft.content}</div>
    <p>验收要求 · {[draft.criteria, ...draft.definitionOfDone].join(' / ')}</p>
    <p>{event.reasonCode && JUDGMENT_REASON_LABELS[event.reasonCode] + ' · '}{event.comment}</p>
    {event.evidence && <p>依据 · {event.evidence}</p>}
    {draft.artifactRef && <p>成果引用 · {draft.artifactRef}</p>}
    <p className={muted}>{when(event.at)} · {event.actor} · 任务 {draft.taskId}<br/>
      {draft.execution && draft.execution.id === draft.executionId
        ? '执行 ' + draft.execution.id + ' · 会话 ' + draft.execution.sessionId + ' · 成员 ' + draft.execution.agentId
        : '未关联可核验的执行记录'}</p>
  </div>
}

function Comparison({ chain, result }: { chain: ProjectChain; result: InspectionReplay }) {
  return <div className="space-y-2">
    <h4 className="font-medium">{inspectionRules[result.rule]}</h4>
    <p className={muted}>基线关闭提示。退回稿应提醒，修订稿和其他任务人工验收稿应保持安静。展开查看原文。</p>
    {result.rows.map(row => {
      const { draft } = original(chain, row.eventId)
      return <details key={row.eventId} className="border-t py-2">
        <summary className="cursor-pointer">{sampleLabels[row.sample]} · {draft?.title} v{draft?.version}
          <span className={row.flagged !== (row.sample === 'before') ? 'ml-2 text-destructive' : 'ml-2'}>不提示 → {row.flagged ? '提示' : '不提示'}</span>
        </summary>
        <Evidence id={row.eventId} chain={chain}/>
      </details>
    })}
    {result.blockers.length ? <p role="alert" className="text-destructive">已阻止采纳 · {result.blockers.join(' · ')}</p>
      : <p role="status" className="text-emerald-700 dark:text-emerald-300">回放通过 · 原稿得到提醒，修订稿和留出样本无新增误报。</p>}
  </div>
}

export function StudioInsights({ projectId, title, tasks }: { title: string; projectId: string; tasks: () => void }) {
  const [tab, go] = useAtom(useMemo(() => atom<Tab>('工作分析'), []))
  const [source, choose] = useAtom(useMemo(() => atom(''), []))
  const [rule, select] = useAtom(useMemo(() => atom<InspectionRule>('scoped'), []))
  const [period, range] = useAtom(useMemo(() => atom<InsightPeriod>('week'), []))
  const [pending, confirm] = useAtom(useMemo(() => atom<number | null>(null), []))
  const [state, show] = useAtom(useMemo(() => atom<{ data?: ProjectInsights; busy?: boolean; error?: string }>({}), []))
  const article = useRef<HTMLElement>(null)
  // biome-ignore lint/correctness/useExhaustiveDependencies: 切换分析页签时恢复顶部，保留同页的展开位置。
  useEffect(() => { article.current?.closest('[data-studio-viewport]')?.scrollTo(0,0) }, [tab])
  const sequence = useRef(0)
  const writing = useRef(false)
  const load = useCallback(async (mutation?: { data: ProjectInsights; action: InsightAction }) => {
    if (writing.current) return
    const token = ++sequence.current
    writing.current = !!mutation
    confirm(null)
    show(prev => ({ data: prev.data, busy: true }))
    try {
      const data = await window.electronAPI.paa.project.projectInsights(mutation
        ? { projectId, period, revision: mutation.data.revision, chainRevision: mutation.data.chainRevision, ...mutation.action }
        : { projectId, period, kind: 'read' })
      if (token !== sequence.current) return
      if (data.projectId !== projectId || !data.review) throw new Error('未能核对当前项目')
      show({ data })
      if (mutation?.action.kind === 'adopt' || mutation?.action.kind === 'rollback') go('版本与效果')
    } catch (error) {
      if (token === sequence.current) show({ error: String(error) })
    } finally {
      writing.current = false
    }
  }, [projectId, period, confirm, show, go])
  useEffect(() => {
    void load()
    return () => { sequence.current++ }
  }, [load])
  const { data, busy, error } = state
  if (!data?.review) return <div className="text-sm" role="status">{error || '正在读取项目记录…'}
    {error && <button className={link} onClick={() => void load()}>刷新分析</button>}</div>
  const { chain, summary, pairs } = data.review
  const { events, active } = data
  const history = [...events].reverse()
  const latest = history.find(e => e.kind !== 'archive')
  const pair = source ? pairs.find(p => p.source === source) : pairs.findLast(p => p.accepted) ?? pairs.at(-1)
  const replay = latest?.kind === 'replay' && latest.result.source === pair?.source && latest.result.rule === rule ? latest : undefined
  const write = (action: InsightAction) => { if (!busy) void load({ data, action }) }
  const periodPairs = pairs.filter(p => {
    const at = original(chain, p.source).event?.at
    return at != null && at >= summary.start && at <= summary.end
  })
  function view(id: string, page: Tab) {
    choose(id)
    go(page)
    confirm(null)
  }
  const local = tab === '工作分析'
  return <article ref={article} className="gv-board gv-record gv-insight" aria-busy={busy}>
    <div className="gv-over">{title}</div>
    <h1 className="gv-heading">{local ? '项目分析' : '洞察与内观'}</h1>
    <p className="gv-sub">{local ? '基于本项目的执行记录、人工退回与 Owner 费用回执。' : '从时间和费用追到具体任务，再查看纠正记录与能力版本。'}</p>
    {!local && <nav className="gv-topic">{tabs.map(t => <button className="gv-button" key={t} disabled={busy} aria-pressed={tab === t} onClick={() => view(source, t)}>{t}</button>)}</nav>}
    {local && <>
      <div className="gv-toolbar">
        <div className="gv-topic">
          <button className="gv-button" disabled={busy} aria-pressed={period === 'week'} onClick={() => range('week')}>本周</button>
          <button className="gv-button" disabled={busy} aria-pressed={period === 'three'} onClick={() => range('three')}>近 3 天</button>
        </div>
        <button className="gv-button gv-outline" aria-label="生成复盘" disabled={busy} onClick={() => write({ kind: 'archive' })}>生成复盘报告</button>
      </div>
      {busy ? <p role="status">正在核对所选时段…</p> : <StudioWorkChart review={data.review} evidence={id => view(id, '问题与证据')}/>}
      {!busy && <section className="gv-call">
        <h3>为什么反复修改？</h3>
        <p>{periodPairs.length ? '本期有 ' + periodPairs.length + ' 条人工退回记录。对照原稿与修订，判断是否需要新增检查。' : '此期间没有人工退回记录。'}</p>
        {periodPairs.slice().reverse().map(p => {
          const { event, draft } = original(chain, p.source)
          return <div key={p.source}><button className="gv-button gv-link" onClick={() => view(p.source, '问题与证据')}>
            {draft?.title || '原稿缺失'} v{event?.version} · {event?.comment} → 查看证据
          </button></div>
        })}
        <button className="gv-button gv-link" onClick={() => view(periodPairs.at(-1)?.source ?? '', '问题与证据')}>进入 Agent 内观 →</button>
      </section>}
      <h2 className="gv-section">已生成的复盘</h2>
      {!events.some(e => e.kind === 'archive') && <p className={muted}>生成后将保留当时的统计范围与结果。</p>}
      {history.map(e => e.kind === 'archive' && <details className={card} key={e.revision}>
        <summary className="cursor-pointer">复盘 #{e.revision} · {when(e.at)} · 退回 {e.summary.rejected} 次</summary>
        <Summary value={e.summary}/>
      </details>)}
    </>}
    {(tab === '问题与证据' || tab === '改进与评测') && <>
      <label className="block">本项目全部人工退回记录
        <select className="mt-1 w-full rounded-lg border bg-background p-2" disabled={busy || !pairs.length} value={pair?.source ?? ''} onChange={e => view(e.target.value, tab)}>
          {!pair && <option value="">选择退回记录</option>}
          {pairs.slice().reverse().map(p => {
            const { event, draft } = original(chain, p.source)
            return <option key={p.source} value={p.source}>{draft?.title} v{event?.version} · {event?.comment} · {event && when(event.at)}</option>
          })}
        </select>
      </label>
      {!pairs.length && <p>暂无纠正记录。在任务与成果里退回交付物后，可以在这里核对原稿。</p>}
    </>}
    {tab === '问题与证据' && pair && <>
      <section className={card}><Evidence id={pair.source} chain={chain}/></section>
      {pair.accepted ? <>
        <section className={card}><Evidence id={pair.accepted} chain={chain}/></section>
        <button className={primary} onClick={() => view(pair.source, '改进与评测')}>比较改进方案</button>
      </> : <p>缺少可配对的人工验收修订稿，暂不能评测。</p>}
    </>}
    {tab === '改进与评测' && pair && <>
      <section className={card}>
        <h3 className="font-semibold">交付前检查 · 百分比缺少分母</h3>
        <p className={muted}>仅检查正文中的分数或明确标注的分母，不核实数值。使用本项目的原始版本离线回放，不调用模型，不执行工具。</p>
        {(['scoped', 'broad'] as const).map(r => <label className="block" key={r}>
          <input type="radio" name="inspection" checked={rule === r} disabled={busy} onChange={() => { select(r); confirm(null) }}/> {inspectionRules[r]}
        </label>)}
        {active ? <p>已有项目检查生效。回滚后才能再次与关闭提示的基线比较。</p> : !pair.accepted ? <p>请先完成人工验收。</p> :
          <button className={primary} disabled={busy} onClick={() => write({ kind: 'replay', source: pair.source, rule })}>运行配对回放</button>}
      </section>
      {replay && <section className={card}>
        <Comparison chain={chain} result={replay.result}/>
        {replay.chainRevision !== chain.revision ? <p>交付记录已变化，请重新回放。</p> : !replay.result.blockers.length && (pending === replay.revision ? <>
          <p>仅提醒本项目之后新增的草稿和待验收版本。不修改员工技能或验收决定。</p>
          <button className={primary} disabled={busy} onClick={() => write({ kind: 'adopt', target: replay.revision })}>确认采纳</button>
          <button className={link} onClick={() => confirm(null)}>取消</button>
        </> : <button className={primary} disabled={busy} onClick={() => confirm(replay.revision)}>采纳到本项目</button>)}
      </section>}
    </>}
    {tab === '版本与效果' && <>
      <section className={card}>
        {active ? <>
          <h3 className="font-semibold">项目检查 #{active.revision} 已生效</h3>
          <p>{inspectionRules[active.rule]} · 当前 {data.warnings.length} 版待核对</p>
          {pending === active.revision ? <>
            <p>回滚将关闭提示，保留历史记录和所有交付物。</p>
            <button className={primary} disabled={busy} onClick={() => write({ kind: 'rollback', target: active.revision })}>确认回滚</button>
            <button className={link} onClick={() => confirm(null)}>取消</button>
          </> : <button className={link} disabled={busy} onClick={() => confirm(active.revision)}>回滚此版本</button>}
        </> : <p>本项目未启用交付检查</p>}
      </section>
      {history.map(e => e.kind !== 'archive' && <div key={e.revision} className={card}>
        <p className={muted}>#{e.revision} · {when(e.at)} · 交付记录 r{e.chainRevision}</p>
        {e.kind === 'replay' ? <details>
          <summary className="cursor-pointer">回放{e.result.blockers.length ? '未通过' : '通过'} · {inspectionRules[e.result.rule]}</summary>
          <Comparison chain={chain} result={e.result}/>
        </details> : e.kind === 'rollback' ? '已回滚项目检查 #' + e.target : '已采纳回放 #' + e.target}
      </div>)}
    </>}
    <footer className="gv-toolbar mt-5">
      <button className="gv-button gv-link" disabled={busy} onClick={() => void load()}>刷新分析</button>
      <button className="gv-button gv-link" onClick={tasks}>查看任务与成果</button>
      {local && tabs.slice(1).map(t => <button key={t} disabled={busy} className="gv-button gv-link" onClick={() => view(source,t)}>{t}</button>)}
    </footer>
  </article>
}
