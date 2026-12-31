import { lazy, Suspense, useEffect, useMemo } from 'react'
import { atom, useAtom, useSetAtom } from 'jotai'
import type { WorkSummary } from '@gravitas/shared'
import { Activity, BookOpen, Bot, ChartLine, FileText, History, LayoutGrid, MessageSquare, PanelsTopLeft, SlidersHorizontal, SquareDashedKanban } from 'lucide-react'
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet'
import { activeViewAtom, enterStudioAtom, homePageAtom } from '@/atoms/active-view'
import { ownerConversationNavigationAtom } from '@/atoms/project-owner-management-atoms'

const Team = lazy(() => import('../projects/AgentTeamPanel').then(m => ({ default: m.AgentTeamPanel })))

export function TeamButton({ afterClose }: { afterClose?: () => void }) {
  const [open, show] = useAtom(useMemo(() => atom(false), []))
  return <Sheet open={open} onOpenChange={value=>{show(value);if (!value) afterClose?.()}}>
    <button className="gv-button" onClick={() => show(true)}><Bot size={17}/>管理员工档案</button>
    <SheetContent aria-describedby={undefined} className="titlebar-no-drag w-[min(100%,48rem)] overflow-auto sm:max-w-none">
      <SheetTitle>AI 员工团队</SheetTitle>
      {open && <Suspense fallback="正在读取成员…"><Team/></Suspense>}
    </SheetContent>
  </Sheet>
}

export function HomeRail({ open, close, projects, knowledge, hub, home, current, resources, onPeople, returnToProject }: {
  home?: () => void
  hub: (page:'catalog'|'health'|'prefs'|'ledger') => void
  current?: string
  resources?: (page:'agenda'|'knowledge')=>void
  onPeople?: () => void
  returnToProject?: () => void
  open: boolean
  close: () => void
  projects: { id: string; title: string; description?: string | null }[]
  knowledge: boolean
}) {
  const [choosing,pick] = useAtom(useMemo(()=>atom<'people'|'knowledge'|'agenda'|null>(null),[]))
  function browse(page:'knowledge'|'agenda') {
    close()
    if(resources)return resources(page)
    if(!projects.length)return view(page==='agenda'?'calendar':'knowledge')
    pick(page)
  }
  const view = useSetAtom(activeViewAtom)
  const landing = useSetAtom(homePageAtom)
  const enter = useSetAtom(enterStudioAtom)
  const clearOwner = useSetAtom(ownerConversationNavigationAtom)
  return <nav aria-label="我的空间" className={'gv-rail gv-global' + (open ? ' gv-open' : '')}>
    <div className="gv-identity"><span className="gv-tile"><PanelsTopLeft size={19}/></span><div><b>我的空间</b><small>本地工作区</small></div></div>
    <button className="gv-button" aria-current={returnToProject || current ? undefined : 'page'} onClick={() => {close();if (returnToProject) return view('workbench');if(current) return home?.();document.getElementById('workbench-title')?.closest('main')?.scrollTo(0,0)}}><PanelsTopLeft size={16}/>首页</button>
    <button className="gv-button" aria-label="全部对话" aria-current={current==='talk'?'page':undefined} onClick={() => { close(); landing('talk') }}><MessageSquare size={16}/>对话</button>
    <button className="gv-button" aria-label="全部项目" aria-current={current==='projects'?'page':undefined} onClick={() => {close();clearOwner(null);landing('projects')}}><LayoutGrid size={16}/>项目</button>
    <button className="gv-button" aria-current={current==='people'?'page':undefined} onClick={()=>{close();if(onPeople) onPeople();else if(projects.length===1) enter(projects[0]!.id,'people');else pick('people')}}><Bot size={17}/>AI 员工</button>
    {choosing && <Sheet open onOpenChange={v=>{if(!v)pick(null)}}><SheetContent aria-describedby={undefined} className="titlebar-no-drag overflow-auto">
      <SheetTitle>选择项目查看{choosing==='people'?'成员':choosing==='agenda'?'日程':'资料'}</SheetTitle>
      {projects.map(p=><button className="block w-full rounded-lg p-3 text-left hover:bg-muted" key={p.id} onClick={()=>{pick(null);enter(p.id,choosing)}}>{p.title}</button>)}
      {choosing==='people'?<TeamButton/>:<button className="gv-button gv-link" onClick={()=>view(choosing==='agenda'?'calendar':'knowledge')}>{choosing==='agenda'?'全部日程':'全部知识库'}</button>}
    </SheetContent></Sheet>}
    <button className="gv-button" aria-current={current==='catalog'?'page':undefined} onClick={()=>{close();hub('catalog')}}><SquareDashedKanban size={16}/>应用与能力</button>
    <button className="gv-button" aria-current={current==='analysis' || (returnToProject && !current) ? 'page' : undefined} onClick={() => {
      if (!returnToProject || current) return view('analysis')
      close()
      document.querySelector('.gv-lab [data-studio-viewport]')?.scrollTo(0,0)
    }}><ChartLine size={16}/>洞察与内观</button>
    <div className="gv-label">资料与日程</div>
    {knowledge && <button className="gv-button" aria-current={current==='knowledge'?'page':undefined} onClick={()=>browse('knowledge')}><FileText size={16}/>知识库</button>}
    <button className="gv-button" aria-current={current==='agenda'?'page':undefined} onClick={()=>browse('agenda')}><History size={16}/>日程与自动化</button>
    <div className="gv-label">最近项目</div>
    <div className="gv-recent gv-scroll">
      {projects.slice(0,4).map(p => {
        const detail = projects.some(other => other.id !== p.id && other.title === p.title) ? p.description : null
        return <button key={p.id} className="gv-button" title={detail || p.title} onClick={returnToProject ?? (() => enter(p.id))}>
          <ChartLine size={16}/><span className="truncate">{p.title}</span>
          {detail && <small className="truncate max-w-[46%]">{detail}</small>}
        </button>
      })}
    </div>
    <div className="gv-foot"><div>
      {returnToProject && <button className="gv-button gv-wide" onClick={() => view('analysis')}><ChartLine size={16}/>全部工作分析</button>}
      <button className="gv-button" aria-current={current==='health'?'page':undefined} onClick={()=>{close();hub('health')}}><Activity size={16}/>系统健康</button>
      <button className="gv-button gv-extra" title="迁移台账" aria-label="迁移台账" aria-current={current==='ledger'?'page':undefined} onClick={()=>{close();hub('ledger')}}><BookOpen size={16}/></button>
      <button className="gv-button" aria-current={current==='prefs'?'page':undefined} onClick={()=>{close();hub('prefs')}}><SlidersHorizontal size={16}/>设置与账户</button>
      {returnToProject ? <button className="gv-button gv-extra" aria-label="返回项目工作台" title="返回项目工作台" onClick={returnToProject}><PanelsTopLeft size={16}/></button>
        : <button className="gv-button gv-extra" title="功能索引" aria-label="功能索引" onClick={() => {close();home?.();requestAnimationFrame(()=>document.getElementById('studio-tools')?.scrollIntoView())}}><LayoutGrid size={16}/></button>}
    </div></div>
  </nav>
}

export function Ribbon() {
  return <svg className="gv-rings" aria-hidden viewBox="0 0 350 280" fill="none">
    <defs><linearGradient id="gv-orb" x1="0" x2="1" y1="1" y2="0"><stop stopColor="var(--gv-orbit-start,#68c49a)" stopOpacity=".04"/><stop offset="1" stopColor="var(--gv-orbit-end,#c7f1c4)" stopOpacity=".85"/></linearGradient></defs>
    {Array.from({length:25},(_,i) => <ellipse key={i} cx="197" cy="140" rx={46+i*3.3} ry="131" transform={'rotate('+(75-i*3.6)+' 197 140)'} stroke="url(#gv-orb)" strokeWidth=".9"/>)}
    <circle cx="197" cy="140" r="5" fill="var(--gv-orbit-end,#cdedbc)"/><circle cx="310" cy="78" r="3" fill="var(--gv-orbit-end,#cdedbc)"/>
  </svg>
}

export function Week({ id, open }: { id?: string; open: () => void }) {
  const [summary, set] = useAtom(useMemo(() => atom<WorkSummary|null>(null), []))
  useEffect(() => {
    let live = true
    set(null)
    if (id) void window.electronAPI?.paa?.project?.projectInsights?.({ projectId:id, kind:'read', period:'week' })
      .then(data => { if (live && data.projectId === id && data.review) set(data.review.summary) })
      .catch(() => { if (live) set(null) })
    return () => { live = false }
  },[id,set])
  return <section className="gv-panel">
    <h2>本周工作</h2>
    <div className="gv-stats">
      <div><small>执行投入</small>{summary ? +(summary.durationMs/3600000).toFixed(2) : '—'}<small> h</small></div>
      <div><small>返工</small>{summary?.rejected ?? '—'}<small> 次</small></div>
      <div title="仅计已上报的 Owner 费用"><small>模型费用</small>{summary?.ownerUsd == null ? '—' : '$'+summary.ownerUsd.toFixed(2)}</div>
    </div>
    <button className="gv-button gv-link" onClick={open}>{id ? '查看项目工作洞察' : '查看工作洞察'} →</button>
  </section>
}
