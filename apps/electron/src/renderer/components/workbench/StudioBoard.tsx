import { useEffect, useMemo, useState } from 'react'
import { atom, useAtom, useSetAtom } from 'jotai'
import { MessageSquare, FileText, ChartLine, Table2 } from 'lucide-react'
import { studioBoardMetrics, type StudioOwnerWatch, type StudioPassage, type StudioProjectObservation, type StudioWorkContinuity } from '@gravitas/shared'
import { resumeStudioWorkAtom } from '@/atoms/active-view'
import type { ProjectTaskAtom, ProjectTaskStatusAtom } from '@/atoms/project-atoms'
import { StudioDomains } from './StudioDomains'
import { useStudioOwnerWatch } from './use-studio-owner-watch'

export async function boardData(projectId: string, knowledge: boolean) {
  const api = window.electronAPI.paa.project
  const [tasks, statuses, docs] = await Promise.all([
    api.listTasks(projectId).catch(() => null),
    api.listTaskStatuses(projectId).catch(() => null),
    knowledge ? api.studioLibrary({ projectId, kind:'browse' }).catch(() => null) : [],
  ])
  const rows = (tasks as ProjectTaskAtom[] | null)?.filter(t => t.projectId === projectId) ?? []
  const states = new Map((statuses as ProjectTaskStatusAtom[] | null)?.map(s => [s.id,s]))
  const people = new Map<string,string>()
  for (const row of rows) if (row.assignee?.displayName) people.set(row.assignee.userId, row.assignee.displayName)
  return { rows, states, metrics:studioBoardMetrics(rows,[...states.values()]), docs: docs ?? [], members:[...people.values()], taskError: !tasks || !statuses, libraryError: !docs }
}
type Data = Awaited<ReturnType<typeof boardData>>
export const filename = (doc: StudioPassage) => doc.location.split('/').pop()!.trim()
export function TabIcon({ doc }: { doc?: StudioPassage }) {
  return !doc ? <span className="gv-file gv-blue"><ChartLine size={14}/></span>
    : /\.(csv|xlsx?)$/i.test(filename(doc)) ? <span className="gv-file gv-tile"><Table2 size={14}/></span>
      : <span className="gv-file gv-blue"><FileText size={14}/></span>
}

export function DocumentPage({ projectId, doc, library, ask }: {
  projectId: string; doc?: StudioPassage; library: () => void; ask: () => void
}) {
  const [result,set] = useAtom(useMemo(() => atom<StudioPassage|string|null>(null), []))
  useEffect(() => {
    let live = true
    set(null)
    if (doc) void window.electronAPI.paa.project.studioLibrary({ ...doc, projectId, kind:'read' })
      .then(([item]) => { if (live) set(item ?? '未找到原文') })
      .catch(() => { if (live) set('原件、索引或权限已变化，请重新检索。') })
    return () => { live = false }
  },[doc,projectId,set])
  return <article className="gv-board">
    <div className="gv-over">项目资料　 /　 索引原文</div>
    <h2 className="gv-heading break-words">{doc ? filename(doc) : '资料已不可用'}</h2>
    {result && typeof result !== 'string' ? <>
      <p className="gv-caption my-5 break-words">{result.location}</p>
      <div className="gv-panel whitespace-pre-wrap break-words">{result.text}</div>
      <button className="gv-button gv-outline mt-5" onClick={ask}><MessageSquare size={15}/>问这份资料</button>
    </> : <p role="status">{doc && (result || '正在核验原件…')}</p>}
    <button className="gv-button gv-link" onClick={library}>检索更多段落 →</button>
  </article>
}

export function StudioBoard({ projectId, data, description, tasks, ask, owner, bindings }: {
  projectId: string; data: Data; description: string; tasks: () => void; ask: () => void; owner: () => void; bindings: () => void
}) {
  const { rows, states, taskError } = data
  const { total,completed,rate,months } = data.metrics
  const max = Math.max(4,...months.map(m=>m.count))
  const ceiling = Math.ceil(max/4)*4
  const points = months.map(({month,count},i) => ({month,count,x:46+116*i,y:210-count*170/ceiling}))
  const path = points.map(({x,y},i) => (i ? 'L' : 'M')+x+' '+y).join(' ')
  return <article className="gv-board">
    <div className="gv-over">项目分析　 /　 月度快照</div>
    <div className="flex flex-wrap items-end justify-between gap-2">
      <h1 className="gv-heading">项目进度看板</h1>
      <button className="gv-button gv-outline" onClick={ask}><MessageSquare size={16}/>问这份资料</button>
    </div>
    <OwnerWatchSummary key={projectId} projectId={projectId} owner={owner}/>
    {taskError ? <p className="my-6" role="alert">任务或状态未能读取，请刷新。</p> : <>
      <div className="gv-metrics">
        {[
          ['任务完成率',rate,'%','不含已取消任务'],
          ['已完成',completed,'项','共 '+total+' 项'],
          ['本月新增',months[5]!.count,'项','上月 '+months[4]!.count+' 项'],
        ].map(([label,value,unit,detail]) => <button key={label} onClick={tasks}>
          <small>{label}</small><div>{value}<em>{unit}</em></div><small>{detail}</small>
        </button>)}
      </div>
      <div className="flex justify-between"><b>近六个月趋势</b><span className="gv-caption"><i/>新增任务</span></div>
      <svg className="gv-chart" viewBox="0 0 674 250" role="img" aria-label={'现有任务按创建月份统计，'+months.map(m=>m.month+'月'+m.count+'项').join('，')}>
        <defs><linearGradient id="gv-area" x2="0" y2="1"><stop stopColor="var(--gv-green)" stopOpacity=".22"/><stop offset="1" stopColor="var(--gv-green)" stopOpacity=".01"/></linearGradient></defs>
        {[0,1,2,3,4].map(i=><g key={i}><text x="4" y={214-i*42.5}>{ceiling*i/4}</text>
          <path d={'M46 '+(210-i*42.5)+'h580'} stroke="currentColor" opacity=".23" strokeDasharray="3 5"/></g>)}
        <path d={path+' L626 210 H46 Z'} fill="url(#gv-area)"/>
        <path d={path} stroke="var(--gv-green)" fill="none" strokeWidth="2.6"/>
        {points.map(({x,y,count,month},i)=><g key={month} textAnchor="middle">
          <text x={x} y="240">{month} 月</text>
          <circle cx={x} cy={y} r={i===5?6:4.5} fill={i===5?'var(--gv-green)':'var(--gv-paper)'} stroke="var(--gv-green)" strokeWidth="2"/>
          {i===5 && <rect x={x-32} y={y-40} width="64" height="26" rx="7" fill="var(--gv-green)"/>}
          <text x={x} y={y-(i===5?22:15)} fill={i===5?'var(--gv-paper)':'var(--gv-green)'}>{count}</text>
        </g>)}
      </svg>
      <div className="flex items-center justify-between"><b>任务明细</b><button className="gv-button gv-link" onClick={tasks}>查看任务与成果 →</button></div>
      {rows.length ? <table className="gv-table"><thead><tr><th>任务</th><th>负责人</th><th>截止日期</th><th>状态</th></tr></thead>
        <tbody>{rows.slice(0,10).map(t => <tr key={t.id}><td>{t.title}</td><td>{t.assignee?.displayName ?? '—'}</td>
          <td>{t.dueDate ? new Date(t.dueDate).toLocaleDateString() : '—'}</td><td>{states.get(t.status)?.name ?? t.status}</td></tr>)}</tbody></table>
        : <p className="gv-caption">当前项目暂无任务。</p>}
    </>}
    <StudioProjectStatus key={projectId} projectId={projectId} bindings={bindings}/>
    <p className="my-5 whitespace-pre-wrap break-words">{description}</p>
    <StudioDomains compact/>
  </article>
}

const ownerWatchLabels: Record<StudioOwnerWatch['status'],string> = {
  inactive:'尚未启用', paused:'已暂停', checking:'等待本轮检查回执',
  covered:'已完成最近检查', limited:'最近检查覆盖有限', overdue:'周期检查已逾期',
}

function OwnerWatchSummary({ projectId, owner }: { projectId: string; owner: () => void }) {
  const { data, error } = useStudioOwnerWatch(projectId)
  return <section aria-label="Owner 观察摘要" className="gv-call my-3 flex flex-wrap items-start justify-between gap-2">
    <div>
      <h2 className="font-medium">Owner 周期观察</h2>
      {error ? <p role="alert">观察记录暂不可读。</p> : <>
        <p role="status">{data ? ownerWatchLabels[data.status] : '正在读取观察记录…'}</p>
        {data?.sourceScopeChanged && <p>执行环境范围已变化，等待重新核对。</p>}
        {data?.goalBasisIssue && <p>{data.goalBasisIssue === 'changed' ? '项目目标版本已变化' : '当前项目目标暂不可核对'}，等待重新核对。</p>}
        {data?.lastSuccessAt != null && <p>最近完整核对 {new Date(data.lastSuccessAt).toLocaleString()}</p>}
        {data?.nextAt != null && <p>{data.status === 'overdue' ? '逾期的检查机会' : '下次检查机会'} {new Date(data.nextAt).toLocaleString()}</p>}
      </>}
    </div>
    <button className="gv-button gv-link" onClick={owner}>查看 Owner 观察</button>
  </section>
}

const goalStates = {
  uncovered:'尚无 Work 覆盖', missing:'待核验', supported:'已有支持依据',
  stale:'依据需重验', gap:'存在差距', conflict:'核验结论冲突',
} as const

const waitReasons = {
  'work-paused':'Work 已暂缓',
  'task-paused':'关联任务已暂停',
  dependency:'等待前置任务或交接',
  'scheduled-start':'尚未到计划开始时间',
  'within-deadline':'仍在任务期限内',
}

function WorkContinuityFact({ continuity, incomplete }: { continuity: StudioWorkContinuity; incomplete: boolean }) {
  let label = '当前无充分停滞判据'
  if (incomplete) label = '来源不可核对'
  else if (continuity.state === 'unavailable') {
    label = continuity.reason === 'execution-reconciliation' ? '执行记录待核对' : '来源不可核对'
  }
  else if (continuity.state === 'waiting') {
    label = '有明确等待条件 · ' + continuity.reasons.map(reason=>waitReasons[reason]).join('、')
    if (continuity.nextStartAt != null) label += ' · 最早计划开始 ' + new Date(continuity.nextStartAt).toLocaleString()
  } else if (continuity.state === 'in-flight') {
    label = `${continuity.taskCount} 项任务排队或执行中`
  } else if (continuity.state === 'overdue') {
    label = `已超过任务期限 · ${continuity.taskTitle} · ` + new Date(continuity.dueAt).toLocaleString()
    if (continuity.taskCount > 1) label += ' · 共 ' + continuity.taskCount + ' 项逾期'
  }
  return <p aria-label="Work 期限依据" className="text-muted-foreground">{label}</p>
}

function StudioProjectStatus({ projectId, bindings }: { projectId: string; bindings: () => void }) {
  const resume = useSetAtom(resumeStudioWorkAtom)
  const [request, refresh] = useState(0)
  const [data, setData] = useState<StudioProjectObservation>()
  const [error, setError] = useState(false)
  useEffect(() => {
    if (!request) return
    let active = true
    window.electronAPI.paa.project.studioMaterials({ kind:'observe-project', projectId })
      .then(({ projectObservation }) => {
        if (!active) return
        if (projectObservation) setData(projectObservation)
        else setError(true)
      }).catch(() => { if (active) setError(true) })
    return () => { active = false }
  },[projectId,request])
  const loading = !!request && !data && !error
  const worksById = new Map(data?.works.map(work=>[work.id,work]))
  return <section aria-label="项目状态汇总" className="gv-call my-3 grid gap-2">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="font-medium">项目状态汇总</h2>
      <button className="gv-button gv-link" disabled={loading} onClick={() => {
        setData(undefined)
        setError(false)
        refresh(value=>value+1)
      }}>{request ? '重新核对项目状态' : '核对项目状态'}</button>
    </div>
    {loading && <p role="status">正在核对已登记的 Work…</p>}
    {error && <p role="alert">本次无法核对项目状态，请检查项目与执行环境后重试。</p>}
    {data && data.checkedWorkspaceCount === 0 && <div className="flex flex-wrap items-center gap-2">
      <p role="status">{data.uncheckedWorkspaceCount ? '本轮未能核对执行环境。' : '当前没有可核对的执行环境。'}</p>
      <button className="gv-button gv-link" onClick={bindings}>检查执行环境</button>
    </div>}
    {data && data.checkedWorkspaceCount > 0 && <>
      <p>已核对 {data.checkedWorkspaceCount} 个执行环境 · {data.works.length} 个已登记 Work
        {!!data.uncheckedWorkspaceCount && ' · ' + data.uncheckedWorkspaceCount + ' 个环境未核对'}</p>
      {data.incomplete && <p role="status">本次覆盖不完整。</p>}
      <p>{data.incomplete ? '本次核对范围内的关联任务' : '未归档 Work 的关联任务'} · 已完成 {data.taskCounts.completed}/{data.taskCounts.total}
        {!!data.taskCounts.unknown && ' · 状态未知 ' + data.taskCounts.unknown}</p>
      <div>
        <h3 className="font-medium">当前项目目标</h3>
        {data.goal ? <>
          <p>{data.goal.title} · 修订 {data.goal.revision}</p>
          {data.goal.criteria.map((criterion,index) => <div key={index} className="mt-1">
            <p>{criterion.text} · {data.incomplete && criterion.state === 'uncovered' ? '是否覆盖仍待核对' : goalStates[criterion.state]}</p>
            {criterion.sources.length > 0 && <details aria-label="项目验收来源">
              <summary>核对相关 Work</summary>
              {criterion.sources.map(({ workId,state })=>{
                const work = worksById.get(workId)
                if (!work) return null
                const source = work.source
                return <div key={workId} className="flex flex-wrap items-center gap-2">
                  <span>{work.title} · {goalStates[state]}</span>
                  {source && <button className="gv-button gv-link" onClick={()=>resume(source)}>查看验收来源 Work</button>}
                </div>
              })}
            </details>}
          </div>)}
          {!data.goal.criteria.length && <p>当前目标尚无可核验的验收标准。</p>}
        </> : <p>当前未登记项目目标。</p>}
      </div>
      <ul className="grid gap-2">
        {data.works.map(({ id,title,observation,source,continuity }) => <li key={id} className="rounded bg-muted p-2">
          <span className="font-medium">{title}</span>{observation.workStatus==='archived' && ' · 已归档'}
          {continuity && observation.workStatus !== 'archived' && <WorkContinuityFact continuity={continuity} incomplete={data.incomplete}/>}
          {observation.issue && <p>待解决问题　{observation.issue}</p>}
          {source && <button className="gv-button gv-link" onClick={() => resume(source)}>查看来源 Work</button>}
        </li>)}
      </ul>
    </>}
    {data?.notices.map(note => <p className="text-muted-foreground" key={note}>{note}</p>)}
    {data && <p className="text-xs text-muted-foreground">核对时间 {new Date(data.observedAt).toLocaleString()}</p>}
  </section>
}
