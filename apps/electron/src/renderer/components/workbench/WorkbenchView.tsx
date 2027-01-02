import { StudioProjects, type RecentWorkAction } from './StudioProjects'
import { StudioTalk } from './StudioTalk'
import { StudioMigration } from './StudioMigration'
import { StudioPreferences } from './StudioPreferences'
import { StudioHealth } from './StudioHealth'
import { StudioCatalog } from './StudioCatalog'
import { SessionToolsButton, StudioBar } from './StudioFrame'
import { HomeRail, Ribbon, Week } from './StudioHome'
import { useCreateSession } from '../../hooks/useCreateSession'
import { Bot, ChartLine, Focus, History, LayoutGrid, Plus } from 'lucide-react'
import { enabledDevModulesAtom, isViewVisible } from '../../atoms/dev-gate'
import {WorkCheck} from './WorkCheck'
import { roomWatchTarget, useRoomField } from './WorkspaceRoomPanel'
import { WorkspaceRoomLauncher } from './WorkspaceRoomLauncher'
import { WorkbenchControl } from './WorkbenchControls'
import { WorkbenchCapabilityApproval } from './WorkbenchCapabilityApproval'
import { portfolioHints, readCalendarMinutes } from './portfolio'
import { WorkbenchBrowserPanel, workbenchBrowserOpenAtom } from './WorkbenchBrowserPanel'
import { OwnerFollowUpEditor } from '../projects/OwnerFollowUpEditor'
import type { RoomEntry, OwnerScheduledFollowUp, ProactiveApproval, StudioWorkSourceTarget } from '@gravitas/shared'
import { useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { atom, useAtom, useAtomValue, useSetAtom, useStore } from 'jotai'
import { ArrowUpRight, Clock3, FileText, Globe, MessageSquare, RefreshCw, ShieldCheck } from 'lucide-react'
import { toast } from 'sonner'
import { activeViewAtom, enterStudioAtom, homePageAtom, resumeStudioWorkAtom, sessionToolsOpenAtom } from '../../atoms/active-view'
import { agentSessionsAtom } from '../../atoms/agent-atoms'
import { conversationsAtom } from '../../atoms/chat-atoms'
import { draftSessionIdsAtom } from '../../atoms/draft-session-atoms'
import { openMessageFilePreviewAtom, previewFileMapAtom } from '../../atoms/preview-atoms'
import { ownerConversationNavigationAtom } from '../../atoms/project-owner-management-atoms'
import { approvalModuleAtom, openDomainApprovalAtom } from '../../atoms/work-module-registry'
import { useOpenSession } from '../../hooks/useOpenSession'
import { cn } from '../../lib/utils'
import { buildProjectViewModel, projectStatusLabels } from '../projects/project-owner-workbench-model'
import { useOwnerWorkbench } from '../projects/use-owner-workbench'
import {
  homeFocus, nextWorkbenchFollowUp, pendingWorkbenchItems, readRecentHistoricalWork, recentWorkbenchActivity, recentWorkbenchItems,
  type PendingWorkbenchItem, type RecentWorkbenchItem, type WorkbenchItem, type WorkbenchTarget,
} from './workbench-model'
import {
  refreshWorkbenchApprovalsAtom, refreshWorkbenchFilesAtom, refreshWorkbenchProjectsAtom,
  refreshWorkbenchCapabilityApprovalsAtom, workbenchCapabilityApprovalsAtom,
  workbenchApprovalsAtom, workbenchFilesAtom, workbenchProjectsAtom,
} from './workbench-sources'

const homeTitles = {
  talk: '对话', projects: '项目', ledger: '迁移台账', prefs: '设置与账户', health: '系统健康', catalog: '应用与能力',
}

const pendingOptions = [['all', '全部'], ['decision', '待答复'], ['acceptance', '待验收'], ['approval', '待审批']] as const
const recentOptions = [['all', '全部'], ['conversation', '对话'], ['file', '文件']] as const
const activeRoomEntryAtom = atom<RoomEntry | null>(null)
const pendingFilterAtom = atom<'all' | PendingWorkbenchItem['category']>('all')
const recentFilterAtom = atom<'all' | RecentWorkbenchItem['category']>('all')
const projectRefreshVersionAtom = atom(0)

const date = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric', weekday: 'short' })
const dateTime = new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
const card = 'min-w-0 overflow-hidden rounded-2xl bg-card shadow-sm ring-1 ring-border/40'
const actionButton = 'shrink-0 rounded-lg bg-primary/10 px-2.5 py-1.5 text-xs font-medium text-primary hover:bg-primary/15 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring'

function FilterButtons<T extends string>({ label, options, value, onChange }: {
  label: string
  options: readonly (readonly [T, string])[]
  value: T
  onChange: (next: T) => void
}) {
  return <div className="flex flex-wrap gap-1 px-4 pb-2" role="group" aria-label={label}>
    {options.map(([id, text]) => <button key={id} type="button" aria-pressed={value === id}
      className={cn('rounded-md px-2.5 py-1 text-xs focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring',
        value === id ? 'bg-primary/10 font-medium text-primary' : 'text-muted-foreground hover:bg-muted')}
      onClick={() => onChange(id)}>{text}</button>)}
  </div>
}

function Section({ title, count, children }: { title: string; count?: number; children: ReactNode }) {
  return <section className={card} aria-label={title}>
    <h2 className="flex items-center gap-2 px-4 pb-3 pt-4 text-base font-semibold">
      {title}{count !== undefined && <span className="rounded-md bg-primary/10 px-1.5 py-0.5 text-xs text-primary tabular-nums">{count}</span>}
    </h2>
    {children}
  </section>
}

function ItemRows({ items, onOpen }: { items: Array<PendingWorkbenchItem | RecentWorkbenchItem>; onOpen: (target: WorkbenchTarget) => void }) {
  return <ul className="max-h-[27rem] divide-y divide-border/40 overflow-y-auto">
    {items.map(item => {
      const Icon = item.category === 'conversation' ? MessageSquare : item.category === 'decision' || item.category === 'approval' ? ShieldCheck : FileText
      const label = item.category === 'acceptance' ? '查看待验收成果'
        : item.category === 'decision' && item.target.kind === 'project' && item.target.focus === 'discussion' ? '去 Owner 对话'
          : item.category === 'decision' ? '查看待办'
          : item.category === 'approval' ? '去审批'
            : item.target.kind === 'file' ? '打开文件 Review'
              : item.category === 'file' ? '回来源会话' : '继续对话'
      return <li key={item.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3 sm:flex-nowrap">
        <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary"><Icon size={16} /></span>
        <div className="min-w-[9rem] flex-1">
          <p className="break-words text-sm font-medium">{item.title}</p>
          <p className="mt-0.5 break-words text-xs text-muted-foreground">
            {item.source}{item.at && Number.isFinite(item.at) ? ` · ${dateTime.format(item.at)}` : ''}{item.detail ? ` · ${item.detail}` : ''}
          </p>
        </div>
        <button type="button" className={actionButton} aria-label={`${label} · ${item.title}`} onClick={() => onOpen(item.target)}>{label}</button>
      </li>
    })}
  </ul>
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="border-t border-border/40 px-4 py-4 text-sm text-muted-foreground">{children}</p>
}

const openCapabilityApprovalAtom = atom<ProactiveApproval | null>(null)
const portfolioRescheduleAtom = atom<{ projectId: string; followUp: OwnerScheduledFollowUp; suggestedAt: number } | null>(null)

export function WorkbenchView(): React.ReactElement {
  const projectSource = useAtomValue(workbenchProjectsAtom)
  const fileSource = useAtomValue(workbenchFilesAtom)
  const approvalSource = useAtomValue(workbenchApprovalsAtom)
  const capabilityApprovalSource = useAtomValue(workbenchCapabilityApprovalsAtom)
  const loadCapabilityApprovals = useSetAtom(refreshWorkbenchCapabilityApprovalsAtom)
  const [capabilityApproval, setCapabilityApproval] = useAtom(openCapabilityApprovalAtom)
  const capabilityApprovalsAvailable = Boolean(window.electronAPI?.paa?.agentEmployees?.listCapabilityApprovals)
  const loadProjects = useSetAtom(refreshWorkbenchProjectsAtom)
  const loadFiles = useSetAtom(refreshWorkbenchFilesAtom)
  const loadApprovals = useSetAtom(refreshWorkbenchApprovalsAtom)
  const [projectRefresh, setProjectRefresh] = useAtom(projectRefreshVersionAtom)
  const projectReadings = useOwnerWorkbench(projectSource.data.map(project => project.id), projectRefresh)
  const projects = projectSource.data.map(project => buildProjectViewModel(project, projectReadings.get(project.id)))
  const [calendar, setCalendar] = useAtom(useMemo(() => atom<{ busy?: Set<number>; loading?: boolean; error?: string }>({}), []))
  const hints = portfolioHints(projects, Date.now(), calendar.busy)
  const checkCalendar = async () => {
    setReschedule(null)
    setCalendar({ loading: true })
    try { setCalendar({ busy: await readCalendarMinutes() }) }
    catch { setCalendar({ error: '系统日历读取失败，未核对忙闲。请检查日历权限或关闭日历核对。' }) }
  }
  const [reschedule, setReschedule] = useAtom(portfolioRescheduleAtom)
  const selectedReschedule = reschedule && hints.flatMap(hint => hint.sources).find(source => {
    const current = source.reschedule
    return current?.projectId === reschedule.projectId && current.followUp.id === reschedule.followUp.id
      && current.followUp.revision === reschedule.followUp.revision && current.suggestedAt === reschedule.suggestedAt
  })
  const validReschedule = selectedReschedule && selectedReschedule.reschedule
  const approvalModule = useAtomValue(approvalModuleAtom)
  const approvalsVisible = !!approvalModule
  const agents = useAtomValue(agentSessionsAtom)
  const chats = useAtomValue(conversationsAtom)
  const drafts = useAtomValue(draftSessionIdsAtom)
  const previews = useAtomValue(previewFileMapAtom)
  const [pendingFilter, setPendingFilter] = useAtom(pendingFilterAtom)
  const [recentFilter, setRecentFilter] = useAtom(recentFilterAtom)
  const [roomEntry,setRoomEntry] = useAtom(activeRoomEntryAtom)
  const [watchIssues,setWatchIssues] = useRoomField<RoomEntry[]>([])
  const selectWatch=useSetAtom(roomWatchTarget)
  const [checking,setChecking]=useAtom(useMemo(()=>atom(false),[]))
  const [browserOpen, setBrowserOpen] = useAtom(workbenchBrowserOpenAtom)
  const interrupted=browserOpen?undefined:watchIssues[0]
  const enterStudio = useSetAtom(enterStudioAtom)
  const modules = useAtomValue(enabledDevModulesAtom)
  const setView = useSetAtom(activeViewAtom)
  const navigateOwner = useSetAtom(ownerConversationNavigationAtom)
  const navigateApproval = useSetAtom(openDomainApprovalAtom)
  const openPreview = useSetAtom(openMessageFilePreviewAtom)
  const { openSession } = useOpenSession()
  const store = useStore()
  const resumeWork = useSetAtom(resumeStudioWorkAtom)
  const [recentWork,setRecentWork] = useState<{ title:string; target:StudioWorkSourceTarget }>()
  const [openingWork,setOpeningWork] = useState(false)
  const recentProject = recentWork && projectSource.data.find(item=>item.id===recentWork.target.projectId)
  useEffect(() => {
    let active = true
    const locator = readRecentHistoricalWork()
    if (!locator || !projectSource.data.some(item=>item.id===locator.projectId)) {
      setRecentWork(undefined)
      return
    }
    const { projectId,workspaceId,workId } = locator
    window.electronAPI.paa.project.studioHistoryWork({ projectId,workspaceId,kind:'list' }).then(result => {
      if (!active) return
      const work = result.works.find(item=>item.id===workId && item.status!=='archived')
      const source = work?.sources.find(item=>item.available && !item.archived) ?? work?.sources.find(item=>item.available)
      setRecentWork(work && source ? { title:work.title, target:{ ...locator,sessionId:source.sessionId,archived:source.archived } } : undefined)
    }).catch(() => { if (active) setRecentWork(undefined) })
    return () => { active = false }
  }, [projectSource.data,projectRefresh])

  async function openRecentWork() {
    if (!recentWork || openingWork) return
    setOpeningWork(true)
    const { projectId,workspaceId,workId,sessionId } = recentWork.target
    let moved = false
    const invalidate = () => { moved = true }
    const subscriptions = [store.sub(activeViewAtom,invalidate), store.sub(homePageAtom,invalidate),
      store.sub(sessionToolsOpenAtom,invalidate)]
    try {
      const { source } = await window.electronAPI.paa.project.studioHistoryWork({ projectId,workspaceId,workId,sessionId,kind:'source' })
      if (moved) return
      if (!source) throw new Error('工作来源不可用')
      if (store.get(activeViewAtom)==='workbench') resumeWork(source)
    } catch {
      if (!moved) {
        setRecentWork(undefined)
        toast.error('上次打开的 Work 或会话已变化，请从项目历史工作列表核对。')
      }
    } finally {
      for (const stop of subscriptions) stop()
      setOpeningWork(false)
    }
  }
  const recentWorkAction: RecentWorkAction | undefined = recentWork && recentProject ? {
    projectId:recentProject.id, title:recentWork.title, opening:openingWork, open:()=>void openRecentWork(),
  } : undefined

  useEffect(() => {
    void loadProjects()
    void loadFiles()
    let projectsTimer: ReturnType<typeof setTimeout> | undefined
    let filesTimer: ReturnType<typeof setTimeout> | undefined
    const projectApi = window.electronAPI?.paa?.project
    const offProject = projectApi?.onProjectActivityChanged?.(() => {
      clearTimeout(projectsTimer)
      projectsTimer = setTimeout(() => { void loadProjects() }, 250)
    })
    const offAgent = window.electronAPI?.onAgentStreamComplete?.(() => {
      clearTimeout(filesTimer)
      filesTimer = setTimeout(() => { void loadFiles() }, 250)
    })
    return () => {
      clearTimeout(projectsTimer)
      clearTimeout(filesTimer)
      offProject?.()
      offAgent?.()
    }
  }, [loadProjects, loadFiles])

  useEffect(() => {
    if (approvalsVisible) void loadApprovals()
  }, [loadApprovals, approvalsVisible])

  useEffect(() => {
    if (capabilityApprovalsAvailable) void loadCapabilityApprovals()
  }, [capabilityApprovalsAvailable, loadCapabilityApprovals])

  function refresh() {
    void loadProjects()
    void loadFiles()
    if (approvalsVisible) void loadApprovals()
    if (capabilityApprovalsAvailable) void loadCapabilityApprovals()
    setProjectRefresh(value => value + 1)
  }

  function openTarget(target: WorkbenchTarget): void {
    if (target.kind === 'project') {
      if (!target.taskId && !target.focus && !target.decision) {
        enterStudio(target.projectId, 'owner')
        return
      }
      navigateOwner({ projectId: target.projectId, taskId: target.taskId, focus: target.focus, decision: target.decision, at: Date.now() })
      setView('projects')
      return
    }
    if (target.kind === 'approval') {
      navigateApproval(target.actionId)
      return
    }
    if (target.kind === 'capability-approval') {
      const approval = capabilityApprovalSource.data.find(item => item.id === target.approvalId)
      if (approval) setCapabilityApproval(approval)
      return
    }
    const mode = target.kind === 'file' ? 'agent' : target.mode
    const sessions = mode === 'agent' ? store.get(agentSessionsAtom) : store.get(conversationsAtom)
    const session = sessions.find(item => item.id === target.sessionId && !item.archived)
    if (!session) {
      toast.error('来源会话已不可用')
      return
    }
    openSession(mode, session.id, session.title)
    if (target.kind === 'file') {
      void openPreview({ sessionId: session.id, filePath: target.filePath, exactPath: true, readOnly: true })
        .catch(() => false)
        .then(opened => { if (opened === false) toast.error('文件已不可读取，已打开来源会话') })
    }
  }

  const pending = pendingWorkbenchItems(projects, approvalsVisible ? approvalSource.data : [], capabilityApprovalSource.data)
  const pendingShown = pending.filter(item => pendingFilter === 'all' || item.category === pendingFilter)
  const recent = recentWorkbenchItems(agents, chats, drafts, fileSource.data, previews)
  const recentShown = recentFilter === 'conversation' ? recent.conversations : recentFilter === 'file' ? recent.files
    : [...recent.conversations.slice(0, 3), ...recent.files.slice(0, 3)].sort((a, b) => (b.at ?? 0) - (a.at ?? 0))
  const activity = recentWorkbenchActivity(projects, recent.fileActivity)
  const next = nextWorkbenchFollowUp(projects)
  const focus = homeFocus(projects, pending, next?.project.id)
  const projectLoading = projectSource.status === 'idle' || projectSource.status === 'loading' || projects.some(row => row.status === 'loading')
  const pendingLoading = projectLoading || (approvalsVisible && ['idle', 'loading'].includes(approvalSource.status))
  const capabilityLoading = capabilityApprovalsAvailable && ['idle', 'loading'].includes(capabilityApprovalSource.status)
  const errors = [
    projectSource.status === 'error' || projects.some(row => row.errors.length > 0) ? '项目状态' : null,
    fileSource.status === 'error' ? '文件记录' : null,
    approvalsVisible && approvalSource.status === 'error' ? approvalModule?.approval?.label : null,
    capabilityApprovalSource.status === 'error' ? '员工能力审批' : null,
  ].filter(Boolean)

  const [menu, toggle] = useAtom(useMemo(() => atom(false), []))
  const { createChat } = useCreateSession()
  const project = focus?.row.project
  const follow = focus?.row.snapshot?.followUp
  const description = project?.description?.trim()
  const title = focus?.reason && focus.reason.trim() !== description ? focus.reason : project?.title
  const knowledge = isViewVisible('knowledge', modules)
  const insights = () => project ? enterStudio(project.id, 'insights') : setView('analysis')
  const all = () => {navigateOwner(null); setHub('projects')}
  const attention: WorkbenchItem[] = pending.slice(0,2)
  if (attention.length < 2 && next) attention.push({id:'next',title:next.followUp.check,source:next.project.title+' · '+dateTime.format(next.followUp.dueAt),target:{kind:'project',projectId:next.project.id,taskId:next.followUp.taskId}})
  useEffect(() => {
    if (browserOpen || checking || capabilityApproval) document.getElementById('workbench-title')?.closest('main')?.scrollTo(0,0)
  }, [browserOpen,checking,capabilityApproval])
  const [hub,setHub]=useAtom(homePageAtom)
  const close = () => toggle(false)
  useEffect(() => { toggle(false) }, [hub, toggle])
  const home = () => {setHub(null);close()}
  return <div className="gv-shell relative">
    <StudioBar title={hub ? homeTitles[hub] : '首页'} menu={() => toggle(!menu)} home={hub?home:refresh} refresh={refresh}>{!hub && <SessionToolsButton/>}</StudioBar>
    <div className="gv-home">
      {menu && <button aria-label="关闭导航" className="gv-veil" onClick={close}/>}
      <HomeRail home={home} hub={setHub} current={hub ?? undefined} open={menu} close={close} projects={projects.map(row=>row.project)} knowledge={knowledge}/>
      {hub ? <main className="gv-scroll" key={hub}>
        {hub === 'talk' && <StudioTalk projects={projectSource.data}/>}
        {hub === 'projects' && <StudioProjects projects={projects} loading={projectLoading}
          failed={projectSource.status === 'error'} refresh={refresh} recentWork={recentWorkAction}/>}
        {hub === 'ledger' && <StudioMigration projects={projectSource.data} back={home}/>}
        {hub === 'prefs' && <StudioPreferences back={home} go={setHub}/>}
        {hub === 'health' && <StudioHealth back={home}/>}
        {hub === 'catalog' && <StudioCatalog health={() => setHub('health')} back={home}/>}
      </main> : <main aria-labelledby="workbench-title" className="gv-scroll">
      <article className="gv-article">
        <div className="flex flex-wrap items-center gap-2">
          <div className="grow"><div className="gv-over">个人空间　 /　 {date.format(new Date())}</div>
            <h1 id="workbench-title" className="gv-heading">欢迎回来</h1></div>
          <button className="gv-button gv-outline" onClick={()=>setView('calendar')}><History size={16}/>日程与自动化</button>
          <button className="gv-button gv-outline" onClick={()=>void createChat({draft:true})}><Plus size={17}/>新对话</button>
        </div>
      {checking && <WorkCheck agents={agents} open={id=>{
        const agent=agents.find(a=>a.id===id)
        if (agent) openSession('agent',id,agent.title)
      }}/>}
      {capabilityApproval && <WorkbenchCapabilityApproval key={capabilityApproval.id} approval={capabilityApproval}
        onClose={() => setCapabilityApproval(null)} onResolved={() => void loadCapabilityApprovals()} />}
      {browserOpen && <WorkbenchBrowserPanel entry={roomEntry} onClose={() => {setRoomEntry(null);setBrowserOpen(false)}} />}
      {errors.length > 0 && <p role="status" className="rounded-lg bg-destructive/5 px-3 py-2 text-xs text-destructive">
        部分来源读取失败（{errors.join('、')}），已显示可用记录。
      </p>}
      {!browserOpen && !checking && <section aria-label="项目焦点" className="gv-hero">
        <Ribbon/>
        <div className="gv-over truncate">{project && title !== project.title ? project.title : '个人空间'}　 ·　 {focus?.label ?? '项目总览'}</div>
        <h2 className="gv-heading truncate">{title || (projectLoading ? '正在读取项目…' : projectSource.status === 'error' ? '未能读取项目' : '开始新的工作')}</h2>
        <p className="line-clamp-2">{focus ? description || (follow ? "下次跟进 · "+dateTime.format(follow.dueAt) : projectStatusLabels[focus.row.status]) : '创建或打开项目，也可以在下方继续最近的对话。'}</p>
        <div className="flex flex-wrap items-center gap-2">
          <button className="gv-button" onClick={() => focus ? openTarget(focus.target) : all()}>{focus ? 'focus' in focus.target ? '处理这件事' : '打开 Owner 任务' : '全部项目'}　→</button>
          <button className="gv-button" onClick={insights}><Focus size={16}/>查看内观</button>
        </div>
      </section>}
      <div className="gv-columns">
        <section className="gv-panel"><h2>需要你关注</h2>
          {interrupted && <div className="gv-row" data-watch-issue>
            <span className="gv-tile gv-amber"><Clock3 size={19}/></span>
            <div className="min-w-0 grow"><b className="block truncate">检查中断 · {watchIssues.length}</b>
              <small className="truncate">{interrupted.project} · {interrupted.workspace}{interrupted.accountRef?' · 第二身份':''}</small></div>
            <button className="gv-button gv-link" aria-label="定位中断的文件检查" onClick={()=>{
              selectWatch(interrupted.watchIssue??null)
              setRoomEntry(interrupted)
              setWatchIssues([])
              setBrowserOpen(true)
            }}>查看</button>
          </div>}
          {attention.map((item,i) => <div key={item.id} className="gv-row">
            <span className={'gv-tile'+(i?' gv-amber':'')}>{i ? <Focus size={19}/> : <Bot size={19}/>}</span>
            <div className="min-w-0 grow"><b className="block truncate" title={item.title}>{item.title}</b><small className="truncate">{item.source}</small></div>
            <button className="gv-button gv-link" onClick={()=>openTarget(item.target)}>查看</button>
          </div>)}
          {!interrupted && attention.length === 0 && <Empty>{pendingLoading || capabilityLoading ? '正在读取待办…' : errors.length ? '部分来源未能读取。' : '暂时没有待处理事项。'}</Empty>}
        </section>
        <Week key={JSON.stringify([project?.id,projectRefresh])} id={project?.id} open={insights}/>
      </div>
      <section className="gv-panel"><h2>继续工作</h2>
        {recentWorkAction && <div className="gv-row" aria-label="上次打开的 Work">
          <span className="gv-tile"><History size={19}/></span>
          <div className="min-w-0 grow"><b className="block truncate">{recentWorkAction.title}</b>
            <small className="truncate">{recentProject?.title}</small></div>
          <button className="gv-button gv-outline" disabled={recentWorkAction.opening}
            onClick={recentWorkAction.open}>打开上次 Work</button>
        </div>}
        <div className="gv-row">
          <span className="gv-tile"><ChartLine size={19}/></span>
          <div className="min-w-0 grow"><b className="block truncate">{project?.title ?? '我的项目'}</b><small>工作台　 /　 {focus ? projectStatusLabels[focus.row.status] : '创建或选择项目'}</small></div>
          <button className="gv-button gv-outline" aria-label={project ? "打开项目工作台" : "选择项目"} onClick={()=>project ? enterStudio(project.id) : all()}>{project ? '打开工作台' : '选择项目'}</button>
        </div>
        {knowledge && <div className="gv-row"><span className="gv-tile gv-blue"><FileText size={19}/></span>
          <div className="grow"><b>资料与知识库</b><small>{project ? '查看项目已绑定的资料' : '浏览知识库'}</small></div>
          <button className="gv-button gv-link" onClick={()=>project ? enterStudio(project.id,'knowledge') : setView('knowledge')}>浏览</button>
        </div>}
        <div className="gv-row"><span className="gv-tile"><LayoutGrid size={19}/></span>
          <div className="grow"><b>应用与能力</b><small>管理研究、新媒体和工具连接</small></div>
          <button className="gv-button gv-link" onClick={()=>setHub('catalog')}>选择应用</button>
        </div>
      </section>
      <section id="studio-tools" className="gv-panel my-5">
        <h2>功能索引</h2>
        <div className="flex flex-wrap items-center gap-3">
          <button className="rounded-lg bg-primary px-3 py-1.5 text-xs text-primary-foreground"
            aria-expanded={checking} onClick={()=>setChecking(!checking)}>{checking?'收起工作检查':'检查当前工作'}</button>
          <WorkbenchControl />
          {!browserOpen && <WorkspaceRoomLauncher onIssues={setWatchIssues} onStart={entry=>{setWatchIssues([]);setRoomEntry(entry);setBrowserOpen(true)}}
            onProjects={all}/>}
          <button type="button" aria-label="浏览网页" onClick={() => setBrowserOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs text-primary hover:bg-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring">
            <Globe size={14} aria-hidden />浏览
          </button>
          <button type="button" aria-label="刷新工作台" onClick={refresh}
            className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs text-primary hover:bg-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring">
            <RefreshCw size={14} aria-hidden />刷新
          </button>
        </div>
      </section>
      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(15rem,18rem)]">
        <div className="min-w-0 space-y-5">
          <Section title="需要你处理" count={pending.length}>
            <FilterButtons label="待办筛选" options={approvalsVisible || capabilityApprovalsAvailable ? pendingOptions : pendingOptions.slice(0, 3)} value={pendingFilter} onChange={setPendingFilter} />
            {pendingShown.length > 0 ? <ItemRows items={pendingShown} onOpen={openTarget} />
              : <Empty>{pendingLoading || capabilityLoading ? '正在读取待办…' : errors.length > 0 ? '暂未读取到匹配的待办。' : '当前筛选下没有待办。'}</Empty>}
          </Section>
          <Section title="最近工作">
            <FilterButtons label="最近工作筛选" options={recentOptions} value={recentFilter} onChange={setRecentFilter} />
            {recentShown.length > 0 ? <ItemRows items={recentShown} onOpen={openTarget} />
              : <Empty>{recentFilter !== 'conversation' && fileSource.status === 'loading' ? '正在读取文件记录…' : '暂无匹配的会话或文件。'}</Empty>}
          </Section>
          {projects.some(row => row.snapshot?.followUp?.state === 'scheduled') && <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
            <button type="button" disabled={calendar.loading || !!validReschedule} className="text-primary underline disabled:opacity-50" onClick={() => void checkCalendar()}>
              {calendar.loading ? '读取中…' : calendar.busy ? '刷新日历忙闲' : '用 Mac 系统日历核对改期'}
            </button>
            {calendar.busy ? '已核对未来七天，保存时再查一次。' : '仅在点击后读取忙闲时段，不写入日历。'}
            {calendar.error && <span role="alert">{calendar.error}</span>}
            {(calendar.busy || calendar.error) && <button disabled={!!validReschedule} onClick={() => setCalendar({})}>关闭日历核对</button>}
          </div>}
          {!!hints.length && <details className="rounded-xl bg-muted/30 p-4 text-sm">
            <summary className="cursor-pointer">跨项目安排核对 · {hints.length} 条线索</summary>
            <p className="my-2 text-xs text-muted-foreground">建议避开已加载的跟进、重试及已核对的日历时段，并限制在授权期内。请另核对业务截止时间。</p>
            {hints.map(hint => <div key={hint.key} className="mt-3 break-words">
              <p className="font-medium">{hint.title} · {hint.sources.length} 个项目</p>
              {hint.sources.map(source => <div key={source.id} className="flex flex-wrap items-center gap-x-3"><button type="button" className="py-1 text-primary hover:underline"
                onClick={() => openTarget({ kind: 'project', projectId: source.id, taskId: source.taskId })}>
                {source.title} · {source.basis}{source.suggestedAt !== undefined
                  && ` · 可考虑 ${new Date(source.suggestedAt).toLocaleString([], { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}（推迟 ${source.delayMinutes} 分钟）`}
              </button>
                {source.reschedule && !calendar.error && !calendar.loading && <button type="button" className="text-xs text-primary underline"
                  onClick={() => setReschedule(source.reschedule!)}>审核改期</button>}
              </div>)}
            </div>)}
          </details>}
          {validReschedule && <section aria-label="核对改期">
            <p className="mb-2 text-sm">{selectedReschedule.title} · 原时间 {dateTime.format(validReschedule.followUp.dueAt)}</p>
            <OwnerFollowUpEditor
              key={JSON.stringify([validReschedule.projectId, validReschedule.followUp.id, validReschedule.followUp.revision, validReschedule.suggestedAt])}
              projectId={validReschedule.projectId} taskId={validReschedule.followUp.taskId} current={validReschedule.followUp}
              checkSlot={async dueAt => {
                if (dueAt >= (validReschedule.followUp.authorizationUntil ?? Infinity)) throw new Error('改期须在本次管理授权到期前')
                if (calendar.busy && (await readCalendarMinutes()).has(Math.floor(dueAt / 60000))) throw new Error('系统日历此时已有安排，请重新选择时间')
              }}
              suggestedAt={validReschedule.suggestedAt} onClose={() => setReschedule(null)}
              onSaved={() => { setReschedule(null); refresh() }} />
          </section>}
          <Section title="项目进展">
            {projects.length > 0 ? <ul className="max-h-[32rem] divide-y divide-border/40 overflow-y-auto">
              {projects.map(row => <li key={row.project.id} className="flex items-center pr-3">
                <button type="button" className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 text-left hover:bg-muted/35 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
                  onClick={() => enterStudio(row.project.id)}>
                  <span className="min-w-[8rem] flex-1 break-words text-sm font-medium">{row.project.title}</span>
                  <span className={cn('rounded-md px-2 py-0.5 text-xs', row.blocker ? 'bg-amber-500/10 text-amber-700 dark:text-amber-300' : 'bg-muted text-muted-foreground')}>
                    {projectStatusLabels[row.status]}
                  </span>
                  <span className="basis-full break-words text-xs text-muted-foreground sm:basis-1/2">
                    {row.status === 'loading' ? '正在读取项目状态…' : row.next ?? row.current ?? '暂无后续安排'}
                    {row.blocker && row.blocker !== (row.next ?? row.current) ? ` · ${row.blocker}` : ''}
                  </span>
                  <ArrowUpRight size={14} className="ml-auto shrink-0 text-muted-foreground" aria-hidden />
                </button>
                <button type="button" className={actionButton} aria-label={`项目工作台 · ${row.project.title}`}
                  onClick={() => enterStudio(row.project.id)}>工作台</button>
              </li>)}
            </ul> : <Empty>{projectLoading ? '正在读取项目…' : projectSource.status === 'error' ? '当前无法读取项目。' : '暂无项目。'}</Empty>}
            <div className="border-t border-border/40 px-4 py-2">
              <button type="button" className="text-xs text-primary underline-offset-4 hover:underline" onClick={() => {
                navigateOwner(null)
                setView('projects')
              }}>打开项目管理</button>
            </div>
          </Section>
        </div>
        <aside className="grid gap-5 sm:grid-cols-2 xl:grid-cols-1" aria-label="安排与动态">
          <section className={cn(card, 'bg-primary/5 p-4')} aria-labelledby="workbench-next-title">
            <h2 id="workbench-next-title" className="flex items-center gap-2 text-sm font-medium text-primary"><Clock3 size={15} aria-hidden />接下来</h2>
            {next ? <>
              <p className="mt-2 text-xl font-semibold tabular-nums">{dateTime.format(next.followUp.dueAt)}</p>
              <p className="mt-1 break-words text-sm">{next.project.title}</p>
              <p className="mt-1 break-words text-xs text-muted-foreground">{next.followUp.check}</p>
              <button type="button" className={cn(actionButton, 'mt-3')} onClick={() => openTarget({ kind: 'project', projectId: next.project.id, taskId: next.followUp.taskId })}>查看项目</button>
            </> : <p className="mt-2 text-sm text-muted-foreground">{projectLoading ? '正在读取项目安排…' : '暂无可显示的定时检查。'}</p>}
          </section>
          <Section title="最近动态">
            {activity.length > 0 ? <ol className="space-y-3 px-4 pb-4">
              {activity.map(item => <li key={item.id} className="border-l-2 border-primary/25 pl-3">
                <p className="text-[11px] tabular-nums text-muted-foreground">{item.at && dateTime.format(item.at)}</p>
                <button type="button" className="break-words text-left text-sm font-medium text-primary underline-offset-4 hover:underline"
                  onClick={() => openTarget(item.target)}>{item.title}</button>
                <p className="break-words text-xs text-muted-foreground">{item.source}</p>
              </li>)}
            </ol> : <Empty>暂无近期动态。</Empty>}
          </Section>
        </aside>
      </div>
      </article>
      </main>}
    </div>
  </div>
}
