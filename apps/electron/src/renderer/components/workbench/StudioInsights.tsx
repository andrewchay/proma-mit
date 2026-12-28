import { useCallback, useEffect, useMemo, useRef } from 'react'
import { atom, type PrimitiveAtom, useAtom } from 'jotai'
import { inspectionRules, type InsightAction, type InsightPeriod, type InspectionReplay, type InspectionRule, type ProjectChain, type ProjectInsights, type WorkSummary } from '@gravitas/shared'
import { JUDGMENT_REASON_LABELS } from '../projects/JudgmentReasonSelect'
import { StudioWorkChart } from './StudioWorkChart'
import { replayScores } from './studio-replay-model'
import './studio-insights.css'

const tabs = ['工作分析', '问题与证据', '改进与评测', '版本与效果'] as const
export type InsightTab = typeof tabs[number]
const link = 'gv-button gv-link'
const primary = 'gv-button gv-primary'
const card = 'gv-panel my-[14px] space-y-3'
const muted = 'gv-caption'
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
  const scores = replayScores(result.rows)
  return <div>
    <div className="gv-stats">
      <div><small>基线通过</small>{scores.previous}</div>
      <div><small>候选通过</small>{scores.candidate}</div>
      <div><small>留出通过</small>{scores.controls}</div>
    </div>
    {result.rows.map(row => {
      const { draft } = original(chain, row.eventId)
      return <details key={row.eventId} className="gv-sample">
        <summary><b>{sampleLabels[row.sample]} · {draft?.title || '原稿缺失'} v{draft?.version}</b>
          <span className={row.flagged !== (row.sample === 'before') ? 'block text-destructive' : 'gv-caption block'}>不提示 → {row.flagged ? '提示' : '不提示'}</span><span className="gv-link">对照</span>
        </summary>
        <Evidence id={row.eventId} chain={chain}/>
      </details>
    })}
    <p className={muted}>基线关闭提示。退回稿应提醒，修订稿和其他任务人工验收稿应保持安静。展开查看原文。</p>
    {result.blockers.length ? <p role="alert" className="gv-notice gv-danger">已阻止采纳 · {result.blockers.join(' · ')}</p>
      : <p role="status" className="gv-notice">回放通过 · 原稿得到提醒，修订稿和留出样本无新增误报。</p>}
  </div>
}

export function StudioInsights({ tabAtom, projectId, title, tasks }: { tabAtom: PrimitiveAtom<InsightTab>; title: string; projectId: string; tasks: () => void }) {
  const [tab, go] = useAtom(tabAtom)
  const [source, choose] = useAtom(useMemo(() => atom(''), []))
  const [rule, select] = useAtom(useMemo(() => atom<InspectionRule>('scoped'), []))
  const [period, range] = useAtom(useMemo(() => atom<InsightPeriod>('week'), []))
  const [pending, confirm] = useAtom(useMemo(() => atom<number | null>(null), []))
  const [state, show] = useAtom(useMemo(() => atom<{ data?: ProjectInsights; busy?: boolean; error?: string }>({}), []))
  const evidence = useRef<HTMLDivElement>(null)
  const article = useRef<HTMLElement>(null)
  // biome-ignore lint/correctness/useExhaustiveDependencies: 切换分析页签时恢复顶部，保留同页的展开位置。
  useEffect(() => { article.current?.closest('[data-studio-viewport]')?.scrollTo(0,0) }, [tab])
  useEffect(() => {
    if (source && tab === '问题与证据') evidence.current?.scrollIntoView({ block: 'nearest' })
  }, [source, tab])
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
  function view(id: string, page: InsightTab) {
    choose(id)
    go(page)
    confirm(null)
  }
  const local = tab === '工作分析'
  return <article ref={article} className={(local ? 'gv-board' : 'gv-article') + ' gv-record gv-insight'} aria-busy={busy}>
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
    {!local && !pairs.length && tab !== '版本与效果' && <p className="gv-notice">暂无纠正记录。在任务与成果里退回交付物后，可以在这里核对原稿。</p>}
    {tab === '问题与证据' && <>
      <section className="gv-panel">
        <div className="gv-toolbar"><h2 className="grow">本项目的人工纠正</h2><span className="gv-pill">{pairs.length} 次退回</span></div>
        {pairs.slice().reverse().map((p,i) => {
          const { event, draft } = original(chain, p.source)
          return <div className="gv-row" key={p.source}>
            <span className="gv-step" data-done={!!p.accepted}>{p.accepted ? '✓' : i + 1}</span>
            <div className="grow"><b>{draft?.title || '原稿缺失'} · v{event?.version}</b>
              <small>{event?.comment || '未填写意见'} · {p.accepted ? '已有验收稿' : '待重新验收'}</small></div>
            <button className={link} disabled={busy} aria-pressed={source === p.source} onClick={() => {
              if (source === p.source) evidence.current?.scrollIntoView({ block: 'nearest' })
              else view(p.source, tab)
            }}>原始证据</button>
          </div>
        })}
      </section>
      {source && !pair && <p role="alert">原始记录已不可用，请重新选择。</p>}
      {source && pair && <div ref={evidence} className="gv-evidence" key={pair.source}>
        <section className={card}><Evidence id={pair.source} chain={chain}/></section>
        {pair.accepted && <section className={card}><Evidence id={pair.accepted} chain={chain}/></section>}
      </div>}
      {!!pairs.length && <p className="gv-notice">{pair?.accepted ? '原稿与人工验收的修订稿已配对。新检查只对当前项目生效。' : '选择有人工验收修订稿的记录，再比较改进方案。'}</p>}
      <div className="gv-toolbar">
        {pair?.accepted && <button className={primary} disabled={busy} onClick={() => view(pair.source, '改进与评测')}>比较改进方案</button>}
        <button className={link} onClick={tasks}>查看工作记录</button>
      </div>
      <h2 className="gv-section">近期项目执行 · {period === 'week' ? '本周' : '近 3 天'}</h2>
      {!data.review.runs.length && <p className="gv-sub">该时段没有已结束的执行。</p>}
      {data.review.runs.slice(0,5).map(r => <div className="gv-trail" key={r.id}>
        <b>{r.title || '项目执行'}</b><p className={muted}>{when(r.at)} · 执行编号 {r.id}</p>
      </div>)}
    </>}
    {tab === '改进与评测' && !!pairs.length && <>
      <section className="gv-panel gv-candidate">
        <h2>候选检查 · 百分比缺少分母</h2>
        <p>{inspectionRules[rule]}。使用退回稿、验收稿和其他任务的留出样本。</p>
        <p className="gv-notice">检查正文是否包含分数或明确标注的分母。此规则仅提示格式，不能判定数值或口径正确。</p>
        <p className={muted}>使用原始版本离线回放，不调用模型，不执行工具。</p>
      </section>
      {replay && !active && <section className="space-y-3">
        <Comparison chain={chain} result={replay.result}/>
        {replay.chainRevision !== chain.revision ? <p>交付记录已变化，请重新回放。</p> : !replay.result.blockers.length && (pending === replay.revision ? <>
          <p>仅提醒本项目之后新增的草稿和待验收版本。不修改员工技能或验收决定。</p>
          <button className={primary} disabled={busy} onClick={() => write({ kind: 'adopt', target: replay.revision })}>确认采纳</button>
          <button className={link} onClick={() => confirm(null)}>取消</button>
        </> : <button className={primary} disabled={busy} onClick={() => confirm(replay.revision)}>采纳到本项目</button>)}
      </section>}
      <details key={replay?.revision ?? 'prepare'} open={!replay || !!active} className="gv-box space-y-3">
        <summary className="cursor-pointer font-medium">{replay ? '调整样本与检查规则' : '选择纠正记录与检查规则'}</summary>
        <label className="block">本项目全部人工退回记录
          <select className="mt-1 w-full min-w-0 max-w-full rounded-lg border bg-background p-2" disabled={busy || !pairs.length} value={pair?.source ?? ''} onChange={e => view(e.target.value, tab)}>
            {!pair && <option value="">选择退回记录</option>}
            {pairs.slice().reverse().map(p => {
              const { event, draft } = original(chain, p.source)
              return <option key={p.source} value={p.source}>{draft?.title} v{event?.version} · {event?.comment} · {event && when(event.at)}</option>
            })}
          </select>
        </label>
        {(['scoped', 'broad'] as const).map(r => <label className="block" key={r}>
          <input type="radio" name="inspection" checked={rule === r} disabled={busy} onChange={() => { select(r); confirm(null) }}/> {inspectionRules[r]}
        </label>)}
        {active ? <p>已有项目检查生效。回滚后才能再次与关闭提示的基线比较。</p> : !pair?.accepted ? <p>请先完成人工验收。</p> :
          <button className={primary} disabled={busy} onClick={() => write({ kind: 'replay', source: pair.source, rule })}>运行配对回放</button>}
      </details>
    </>}
    {tab === '版本与效果' && <>
      <section className="gv-panel">
        {active ? <>
          <h2>项目检查 #{active.revision} 已生效</h2>
          <div className="gv-row"><div className="grow"><b>当前生效范围</b><small>{title} · 仅后续版本 · 不改历史验收</small></div>
            <span className="gv-pill">使用中</span></div>
          <div className="gv-row"><div className="grow"><b>当前 {data.warnings.length} 版待核对</b><small>{inspectionRules[active.rule]}</small></div>
            <button className={link} onClick={tasks}>查看受影响版本</button></div>
        </> : <><h2>本项目未启用交付检查</h2>
          <button className={link} onClick={() => view(source, '改进与评测')}>准备评测</button></>}
      </section>
      {active && <div className="gv-topic">
          {pending === active.revision ? <>
            <p>回滚将关闭提示，保留历史记录和所有交付物。</p>
            <button className={primary} disabled={busy} onClick={() => write({ kind: 'rollback', target: active.revision })}>确认回滚</button>
            <button className={link} onClick={() => confirm(null)}>取消</button>
          </> : <button className="gv-button gv-outline" disabled={busy} onClick={() => confirm(active.revision)}>回滚此版本</button>}
      </div>}
      {!latest && <p className="gv-notice">还没有回放、采纳或回滚记录。</p>}
      {history.map(e => e.kind !== 'archive' && <div key={e.revision} className="gv-trail">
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
