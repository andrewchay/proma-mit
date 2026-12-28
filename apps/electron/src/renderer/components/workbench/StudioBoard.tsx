import { useEffect, useMemo } from 'react'
import { atom, useAtom } from 'jotai'
import { MessageSquare, FileText, ChartLine, Table2 } from 'lucide-react'
import type { StudioPassage } from '@gravitas/shared'
import type { ProjectTaskAtom, ProjectTaskStatusAtom } from '@/atoms/project-atoms'
import { StudioDomains } from './StudioDomains'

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
  return { rows, states, docs: docs ?? [], members:[...people.values()], taskError: !tasks || !statuses, libraryError: !docs }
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
      <button className="gv-button gv-outline mt-5" onClick={ask}><MessageSquare size={15}/>起草问题</button>
    </> : <p role="status">{doc && (result || '正在核验原件…')}</p>}
    <button className="gv-button gv-link" onClick={library}>检索更多段落 →</button>
  </article>
}

export function StudioBoard({ data, description, tasks, ask }: {
  data: Data; description: string; tasks: () => void; ask: () => void
}) {
  const { rows, states, taskError } = data
  const active = rows.filter(t => states.get(t.status)?.stateGroup !== 'cancelled')
  const done = active.filter(t => states.get(t.status)?.stateGroup === 'completed')
  const now = new Date()
  const months = Array.from({length:6},(_,i) => {
    const month = new Date(now.getFullYear(),now.getMonth()-5+i,1)
    const end = new Date(month.getFullYear(), month.getMonth()+1,1).getTime()
    return { month: month.getMonth()+1, count: rows.filter(t => t.createdAt >= month.getTime() && t.createdAt < end).length }
  })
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
    {taskError ? <p className="my-6" role="alert">任务或状态未能读取，请刷新。</p> : <>
      <div className="gv-metrics">
        {[
          ['任务完成率',active.length ? (100*done.length/active.length).toFixed(2) : '—','%','不含已取消任务'],
          ['已完成',done.length,'项','共 '+active.length+' 项'],
          ['本月新增',months[5]!.count,'项','上月 '+months[4]!.count+' 项'],
        ].map(([label,value,unit,detail]) => <button key={label} onClick={tasks}>
          <small>{label}</small><div>{value}<em>{unit}</em></div><small>{detail}</small>
        </button>)}
      </div>
      <div className="flex justify-between"><b>近六个月趋势</b><span className="gv-caption"><i/>新增任务</span></div>
      <svg className="gv-chart" viewBox="0 0 674 250" role="img" aria-label={'现有任务按创建月份统计，'+months.map(m=>m.month+'月'+m.count+'项').join('，')}>
        <defs><linearGradient id="gv-area" x2="0" y2="1"><stop stopColor="#24845c" stopOpacity=".22"/><stop offset="1" stopColor="#24845c" stopOpacity=".01"/></linearGradient></defs>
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
    <p className="my-5 whitespace-pre-wrap break-words">{description}</p>
    <StudioDomains compact/>
  </article>
}
