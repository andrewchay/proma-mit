import { useCallback, useEffect, useMemo, useRef } from 'react'
import { atom, useAtom, useAtomValue, useSetAtom, useStore } from 'jotai'
import type { RoomEntry } from '@gravitas/shared'
import { ArrowLeft, ArrowUpRight, CalendarDays, CalendarClock, ChartNoAxesCombined, ListChecks, BookOpen, Globe, LayoutDashboard, MessagesSquare, Settings2 } from 'lucide-react'
import { settingsOpenAtom, settingsTabAtom, studioSettingsScopeAtom } from '@/atoms/settings-tab'
import { activeViewAtom, studioProjectIdAtom } from '@/atoms/active-view'
import { agentRunningSessionIdsAtom, agentSessionsAtom, currentAgentSessionIdAtom, currentAgentWorkspaceIdAtom } from '@/atoms/agent-atoms'
import { previewPanelOpenMapAtom } from '@/atoms/preview-atoms'
import { ownerConversationNavigationAtom } from '@/atoms/project-owner-management-atoms'
import { useOpenSession } from '@/hooks/useOpenSession'
import { useCreateSession } from '@/hooks/useCreateSession'
import type { ProjectCitation } from '../agent/ProjectCitation'
import { AgentView } from '../agent'
import { PreviewPanel } from '../diff/PreviewPanel'
import { SessionErrorBoundary } from '../tabs/SessionErrorBoundary'
import { enabledDevModulesAtom, isViewVisible } from '@/atoms/dev-gate'
import { StudioAgenda, StudioLibrary } from './StudioResources'
import { StudioDomains, StudioModule, studioModuleAtom } from './StudioDomains'
import { ProjectWorkspacesPanel } from '../projects/ProjectWorkspacesPanel'
import { projectSessions } from '../projects/project-sessions'
import { StudioInsights } from './StudioInsights'
import { StudioOwner } from './StudioOwner'
import { WorkbenchBrowserPanel } from './WorkbenchBrowserPanel'
import { readWorkbenchProjects } from './workbench-model'

const pages = [
  ['overview', '项目概览', LayoutDashboard], ['room', '网页与协同', Globe],
  ['owner', 'Owner 跟进', CalendarClock], ['tasks', '任务与成果', ListChecks],
  ['insights', '分析与内观', ChartNoAxesCombined],
  ['knowledge', '资料与知识库', BookOpen], ['agenda', '日程与自动化', CalendarDays], ['bindings', '执行环境', Settings2],
] as const
type Page = typeof pages[number][0]
const action = 'rounded-lg px-3 py-2 text-xs font-medium hover:bg-muted disabled:opacity-50'
const primary = 'rounded-lg bg-[#19614f] px-3 py-2 text-xs font-medium text-white hover:bg-[#114a3d] disabled:opacity-50'
const keyOf = (row: RoomEntry) => JSON.stringify([row.workspaceId, row.accountRef ?? 'default'])

async function readScope(projectId: string) {
  const [projects, entries] = await Promise.all([
    window.electronAPI.paa.project.listProjects(false),
    window.electronAPI.workbenchBrowser.rooms(),
  ])
  const project = readWorkbenchProjects(projects).find(row => row.id === projectId)
  if (!project) throw new Error('此项目已归档或不可用，请返回首页。')
  return { project, entries: entries.filter(row => row.projectId === projectId) }
}

export default function ProjectStudio() {
  const id = useAtomValue(studioProjectIdAtom)
  const setView = useSetAtom(activeViewAtom)
  return id ? <Studio key={id} projectId={id} /> : <button onClick={() => setView('workbench')}>返回首页</button>
}

function Studio({ projectId }: { projectId: string }) {
  const setView = useSetAtom(activeViewAtom)
  const modules = useAtomValue(enabledDevModulesAtom)
  const target = useAtomValue(studioModuleAtom)
  const showModule = target?.projectId === projectId
  const navigateOwner = useSetAtom(ownerConversationNavigationAtom)
  const [page, setPage] = useAtom(useMemo(() => atom<Page>('overview'), []))
  const [selection, select] = useAtom(useMemo(() => atom<string | null>(null), []))
  const [scope, setScope] = useAtom(useMemo(() => atom<Awaited<ReturnType<typeof readScope>> | null>(null), []))
  const [error, setError] = useAtom(useMemo(() => atom(''), []))
  const revision = useRef(0)
  const refresh = useCallback(async () => {
    const token = ++revision.current
    try {
      const current = await readScope(projectId)
      if (token !== revision.current) return
      setScope(current)
      setError('')
      select(previous => previous ?? (current.entries.length === 1 ? keyOf(current.entries[0]!) : null))
    } catch (e) {
      if (token !== revision.current) return
      setScope(null)
      setError(e instanceof Error ? e.message : '无法确认项目绑定')
    }
  }, [projectId, select, setScope, setError])
  useEffect(() => {
    void refresh()
    const off = window.electronAPI.paa.project.onProjectActivityChanged?.(() => { void refresh() })
    window.addEventListener('focus', refresh)
    const timer = setInterval(refresh, 30000)
    return () => {
      revision.current++
      clearInterval(timer)
      window.removeEventListener('focus', refresh)
      off?.()
    }
  }, [refresh])
  const entry = scope?.entries.find(row => keyOf(row) === selection)
  const bindSettings = useSetAtom(studioSettingsScopeAtom)
  const selectSettings = useSetAtom(settingsTabAtom)
  const openSettings = useSetAtom(settingsOpenAtom)
  const workspaceId = entry?.workspaceId
  useEffect(() => {
    bindSettings(workspaceId ? { projectId, workspaceId } : null)
    return () => { bindSettings(null) }
  }, [projectId, workspaceId, bindSettings])
  const owner = () => {
    navigateOwner({ projectId, at: Date.now() })
    setView('projects')
  }
  return <main aria-label="项目工作台" className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col">
    {scope && <StudioModule projectId={projectId}/>}
    <div className={showModule && scope ? 'hidden' : 'flex min-h-0 flex-1 flex-col'}>
    <header className="flex shrink-0 items-center gap-2 border-b py-2 pl-24 pr-5">
      <button className={action} onClick={() => setView('workbench')}><ArrowLeft className="mr-1 inline" size={14}/>首页</button>
      <span className="text-muted-foreground">/</span>
      <h1 className="min-w-0 flex-1 truncate text-base font-semibold">{scope?.project.title ?? '项目工作台'}</h1>
      <button className={action} onClick={() => { selectSettings('apps'); openSettings(true) }}>应用与能力</button>
      {scope && <button className={action} onClick={owner}>项目 Owner <ArrowUpRight className="inline" size={14}/></button>}
      <button className={action} onClick={() => { navigateOwner(null); setView('projects') }}>全部项目</button>
    </header>
    {!scope ? <div className="p-8 text-sm" role="status">{error || '正在确认项目与绑定…'}
      {error && <button className={action} onClick={() => void refresh()}>重试</button>}</div> :
      <div className="flex min-h-0 flex-1 flex-col xl:flex-row">
        <nav aria-label="项目内容" className="flex shrink-0 flex-wrap items-center gap-1 border-b bg-muted/30 p-2 xl:w-44 xl:flex-col xl:items-stretch xl:border-b-0 xl:border-r xl:p-3">
          <div className="hidden p-2 text-xs font-medium text-muted-foreground xl:block">项目工作台</div>
          {pages.map(([id, text, Icon]) => isViewVisible(id, modules) && <button key={id} aria-pressed={page === id}
            className="flex items-center gap-2 rounded-lg p-2 text-sm hover:bg-muted aria-pressed:bg-emerald-600/10 aria-pressed:font-medium aria-pressed:text-emerald-800 dark:aria-pressed:text-emerald-300"
            onClick={() => setPage(id)}><Icon size={16}/>{text}</button>)}
          {!!scope.entries.length && <label className="mt-auto block min-w-0 p-1 text-xs text-muted-foreground">
            当前环境
            <select aria-label="当前执行环境" value={entry ? selection! : ''} onChange={event => select(event.target.value)}
              className="ml-2 max-w-44 rounded-lg border bg-background p-2 text-foreground xl:ml-0 xl:mt-2 xl:w-full">
              <option disabled value="">选择执行环境</option>
              {scope.entries.map(row => <option key={keyOf(row)} value={keyOf(row)}>
                {row.workspace} · {row.accountRef ? '第二身份' : '默认身份'}
              </option>)}
            </select>
          </label>}
        </nav>
        <Desk key={entry ? keyOf(entry) : 'unbound'} entry={entry} page={page} setPage={setPage}
          scope={scope} refresh={refresh}/>
      </div>}
    </div>
  </main>
}

function Desk({ scope, entry, page, setPage, refresh }: {
  scope: Awaited<ReturnType<typeof readScope>>
  entry?: RoomEntry
  page: Page
  setPage: (page: Page) => void
  refresh: () => Promise<void>
}) {
  const { id: projectId, title, description } = scope.project
  const modules = useAtomValue(enabledDevModulesAtom)
  const sessions = useAtomValue(agentSessionsAtom)
  const current = useAtomValue(currentAgentSessionIdAtom)
  const workspace = useAtomValue(currentAgentWorkspaceIdAtom)
  const running = useAtomValue(agentRunningSessionIdsAtom)
  const [previews, setPreviews] = useAtom(previewPanelOpenMapAtom)
  const [citation, cite] = useAtom(useMemo(() => atom<ProjectCitation | null>(null), []))
  const pendingSource = useRef<ProjectCitation | null>(null)
  const invalidate = useCallback((id: string) => {
    if (pendingSource.current?.snapshotId === id) pendingSource.current = null
    cite(old => old?.snapshotId === id ? { ...old, invalid: true } : old)
  }, [cite])
  const [pinned, pin] = useAtom(useMemo(() => atom(''), []))
  const [error, setError] = useAtom(useMemo(() => atom(''), []))
  const [busy, setBusy] = useAtom(useMemo(() => atom(false), []))
  const store = useStore()
  const { createAgent } = useCreateSession()
  const { openSession } = useOpenSession()
  const lifetime = useRef(0)
  const opening = useRef(false)
  const available = entry ? projectSessions(sessions, projectId, entry.workspaceId) : []
  const chat = workspace === entry?.workspaceId && pinned === current ? available.find(row => row.id === pinned) : undefined
  const preview = chat && previews.get(chat.id)
  useEffect(() => () => { lifetime.current++ }, [])
  async function verifyProject() {
    if (!entry || !chat) return false
    const token = lifetime.current
    try {
      const [fresh, check] = await Promise.all([window.electronAPI.listAgentSessions(), readScope(projectId)])
      if (token !== lifetime.current || store.get(currentAgentSessionIdAtom) !== chat.id
        || store.get(studioProjectIdAtom) !== projectId || store.get(activeViewAtom) !== 'project-studio') return false
      if (check.entries.some(row => keyOf(row) === keyOf(entry))
        && projectSessions(fresh, projectId, entry.workspaceId).some(row => row.id === chat.id)) {
        setError('')
        return true
      }
      pin('')
    } catch {
      if (token !== lifetime.current) return false
    }
    setError('未能确认项目绑定或会话归属，消息未发送。请检查执行环境。')
    void refresh()
    return false
  }

  async function open(id?: string, source?: ProjectCitation) {
    if (!entry || opening.current) return
    opening.current = true
    pendingSource.current = source ?? null
    setBusy(true)
    setError('')
    const token = lifetime.current
    const live = () => token === lifetime.current && store.get(activeViewAtom) === 'project-studio'
      && store.get(studioProjectIdAtom) === projectId
    try {
      const fresh = id ? await window.electronAPI.listAgentSessions() : []
      const check = await readScope(projectId)
      if (!live()) return
      if (!check.entries.some(row => keyOf(row) === keyOf(entry))) throw new Error('绑定已变化，请重新选择执行环境')
      if (id) {
        const found = projectSessions(fresh, projectId, entry.workspaceId).find(row => row.id === id)
        if (!found) throw new Error('会话已移除、归档或转移')
        store.set(agentSessionsAtom, fresh)
        openSession('agent', id, found.title, 'project-studio')
        cite(null)
        pin(id)
      } else {
        const created = await createAgent({ projectId, workspaceId: entry.workspaceId, destination: 'project-studio', shouldOpen: () => live() && (!source || pendingSource.current === source) })
        if (created && live()) {
          cite(source ?? null)
          pin(created)
        }
      }
    } catch (e) {
      if (live()) {
        setError(e instanceof Error ? e.message : '无法打开项目会话')
        void refresh()
      }
    } finally {
      opening.current = false
      pendingSource.current = null
      if (live()) setBusy(false)
    }
  }
  const hint = scope.entries.length ? '请先选择执行环境。' : '先为当前项目绑定执行环境，再开始协同。'
  return <div className="grid min-h-0 min-w-0 flex-1 grid-cols-[minmax(0,1fr)_minmax(380px,40%)] overflow-x-auto">
    <section data-studio-content aria-label="项目内容区" className="relative min-h-0 min-w-0 overflow-auto p-5">
      {preview && chat && <div className="absolute inset-0 z-10 flex flex-col bg-background">
        <button className={action} onClick={() => setPreviews(old => new Map(old).set(chat.id, false))}>收起预览</button>
        <div className="min-h-0 flex-1"><PreviewPanel sessionId={chat.id}/></div>
      </div>}
      {page === 'overview' && <div className="space-y-5">
        <div className="rounded-2xl bg-[#174b40] p-6 text-white">
          <p className="text-xs text-emerald-100">当前项目</p>
          <h2 className="my-2 break-words text-2xl font-semibold">{title}</h2>
          <p className="whitespace-pre-wrap break-words text-sm leading-6">{description || '在右侧向 Agent 提问，或打开项目 Owner 查看目标和待办。'}</p>
          <button className="mt-4 rounded-lg bg-white px-3 py-2 text-xs text-[#174b40]" onClick={() => setPage('tasks')}>查看待办与交付物</button>
        </div>
        <StudioDomains compact/>
        <h3 className="font-semibold">开始工作</h3>
        {pages.slice(1).map(([id, label, Icon], index) => isViewVisible(id, modules) && <button key={id} onClick={() => setPage(id)}
          className="flex w-full items-center gap-3 border-b pb-4 text-left hover:text-primary">
          <Icon size={18}/><span className="flex-1 text-sm font-medium">{label}
            <span className="mt-1 block text-xs font-normal text-muted-foreground">
              {['打开资料，邀请分析和复核成员', '查看等待条件、预算与执行记录', '查看项目待办，逐版核对、纠正和验收', '从退回记录复盘，验证改进并管理版本', '检索关联资料并核对索引原文', '查看任务期限、文件等待和定时跟进', '管理工作区绑定，查看文件变化和协作记录'][index]}
            </span></span><ArrowUpRight size={16}/>
        </button>)}
      </div>}
      {page === 'room' && <div hidden={!!preview}>
        {entry ? <WorkbenchBrowserPanel entry={entry} onClose={() => setPage('overview')} chat={{
          ready: !!chat, busy: busy || !!(chat && running.has(chat.id)), invalidate,
          attach: source => {
            if (chat) cite(source)
            else void open(undefined, source)
          },
        }}/> : <p>{hint}</p>}
      </div>}
      {(page === 'owner' || page === 'tasks') && <StudioOwner key={page} projectId={projectId} page={page} setPage={setPage}/>}
      {page === 'insights' && <StudioInsights key={projectId} projectId={projectId} tasks={() => setPage('tasks')}/>}
      {page === 'knowledge' && isViewVisible('knowledge', modules) && <StudioLibrary projectId={projectId} room={() => setPage('room')}/>}
      {page === 'agenda' && <StudioAgenda projectId={projectId} go={setPage}/>}
      {page === 'bindings' && <ProjectWorkspacesPanel projectId={projectId} onBindingChange={refresh}/>}
    </section>
    <aside aria-label="项目对话" className="flex min-h-0 min-w-0 flex-col overflow-hidden border-l bg-card">
      <header className="flex flex-wrap items-center gap-1 border-b p-3">
        <MessagesSquare size={16}/><strong className="mr-auto text-sm">项目对话</strong>
        {chat && <button className={action} onClick={() => openSession('agent', chat.id, chat.title)}>完整对话</button>}
        {entry && <button disabled={busy} className={primary} onClick={() => void open()}>新建对话</button>}
        {entry && available.length > 0 && <select className="mt-1 w-full rounded-md bg-muted p-2 text-xs"
          aria-label="项目会话" disabled={busy} value={chat?.id ?? ''} onChange={e => void open(e.target.value)}>
          <option disabled value="">选择已有对话</option>
          {available.map(row => <option key={row.id} value={row.id}>{row.title} · {running.has(row.id) ? '执行中' : new Date(row.updatedAt).toLocaleString()}</option>)}
        </select>}
      </header>
      {error && <div role="alert" className="p-3 text-sm text-destructive">{error}</div>}
      {chat ? <div className="min-h-0 flex-1" data-studio-session={chat.id}>
        <SessionErrorBoundary key={chat.id} sessionId={chat.id}><AgentView verifyProject={verifyProject} sessionId={chat.id}
          reference={citation ? {
            citation, invalidate: () => invalidate(citation.snapshotId),
            remove: () => cite(old => old === citation ? null : old),
          } : undefined}/></SessionErrorBoundary>
      </div> : <div className="m-auto max-w-sm space-y-4 p-6 text-center">
        <h3 className="text-lg font-semibold">{entry ? '在这里向 Agent 提问' : '选择项目执行环境'}</h3>
        <p className="text-sm leading-6 text-muted-foreground">{entry
          ? '项目对话不会自动附加左侧页面。进入「网页与协同」，读取选区后可引用到对话，或邀请双人复核。' : hint}</p>
        {!entry && <button className={primary} onClick={() => setPage('bindings')}>管理执行环境</button>}
        {available[0] && <button disabled={busy} className={primary} onClick={() => void open(available[0]!.id)}>继续上次会话</button>}
        {entry && !available.length && <button disabled={busy} className={primary} onClick={() => void open()}>开始提问</button>}
      </div>}
    </aside>
  </div>
}
