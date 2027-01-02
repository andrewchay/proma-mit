import { displayConversationTitle } from '../../../types/conversation-title'
import { draftSessionIdsAtom } from '@/atoms/draft-session-atoms'
import { StudioWork } from './StudioWork'
import { ProjectThread, ThreadSlot } from '../agent/ProjectThread'
import { Activity, ArrowLeft, ArrowRight, ArrowUp, Bot, Boxes, ChartLine, History, LayoutGrid, Link2, PanelsTopLeft, Plus, SlidersHorizontal } from 'lucide-react'
import { studioSessionAtom, projectQuestionAtom, studioWorkIntentAtom, studioWorkOriginAtom, resumeStudioWorkAtom } from '@/atoms/active-view'
import { ModelSelector } from '../chat/ModelSelector'
import { channelsAtom, channelsLoadedAtom } from '@/atoms/chat-atoms'
import { DEFAULT_AGENT_RUNTIME, isRetiredAgentRuntime, type AgentRuntime } from '@gravitas/shared'
import { getAgentRuntimeChannelIds, type ModelChoice } from '../../../types/agent-runtime-channels'
import { agentChannelIdAtom, agentChannelIdsAtom, agentModelIdAtom, agentSessionDraftsAtom } from '@/atoms/agent-atoms'
import { StudioMigration } from './StudioMigration'
import { StudioPreferences } from './StudioPreferences'
import { StudioHealth } from './StudioHealth'
import { StudioCatalog } from './StudioCatalog'
import { StudioModels } from './StudioModels'
import { StudioPeople } from './StudioPeople'
import { HomeRail } from './StudioHome'
import { boardData, DocumentPage, filename, StudioBoard, TabIcon } from './StudioBoard'
import { SessionToolsButton, StudioBar, useOpenProjects } from './StudioFrame'
import { useCallback, useEffect, useMemo, useRef } from 'react'
import { atom, type PrimitiveAtom, useAtom, useAtomValue, useSetAtom, useStore } from 'jotai'
import type { RoomEntry, StudioPassage, StudioWorkSourceTarget } from '@gravitas/shared'
import { ArrowUpRight, CalendarDays, CalendarClock, ChartNoAxesCombined, ListChecks, BookOpen, Globe, LayoutDashboard, MessagesSquare, Settings2 } from 'lucide-react'
import { settingsOpenAtom, settingsTabAtom, studioSettingsScopeAtom } from '@/atoms/settings-tab'
import { activeViewAtom, studioProjectIdAtom, studioStartAtom } from '@/atoms/active-view'
import { agentRunningSessionIdsAtom, agentSessionsAtom, currentAgentSessionIdAtom, currentAgentWorkspaceIdAtom } from '@/atoms/agent-atoms'
import { previewPanelOpenMapAtom } from '@/atoms/preview-atoms'
import { ownerConversationNavigationAtom } from '@/atoms/project-owner-management-atoms'
import { useOpenSession } from '@/hooks/useOpenSession'
import { useCreateSession } from '@/hooks/useCreateSession'
import type { ProjectCitation } from '../agent/ProjectCitation'
import { ArchivedConversation } from './ArchivedConversation'
import { AgentView } from '../agent'
import { PreviewPanel } from '../diff/PreviewPanel'
import { SessionErrorBoundary } from '../tabs/SessionErrorBoundary'
import { enabledDevModulesAtom, isViewVisible } from '@/atoms/dev-gate'
import { StudioMaterials } from './StudioMaterials'
import { StudioAgenda, StudioLibrary } from './StudioResources'
import { StudioDomains, StudioModule, studioModuleAtom } from './StudioDomains'
import { ProjectWorkspacesPanel } from '../projects/ProjectWorkspacesPanel'
import { projectSessions, resumableSessions } from '../projects/project-sessions'
import { type InsightTab, StudioInsights } from './StudioInsights'
import { StudioOwner } from './StudioOwner'
import { WorkbenchBrowserPanel } from './WorkbenchBrowserPanel'
import { readWorkbenchProjects } from './workbench-model'

const pages = [
  ['ledger','迁移台账',BookOpen], ['domains','领域应用',LayoutGrid], ['prefs','设置与账户',SlidersHorizontal], ['health','系统健康',Activity], ['catalog','应用与能力',LayoutGrid], ['models','模型与费用',Boxes], ['people','AI 员工',Bot], ['overview', '工作台', LayoutDashboard], ['room', '网页与协同', Globe],
  ['owner', '项目 Owner', CalendarClock], ['tasks', '任务与成果', ListChecks],
  ['insights', '项目分析', ChartNoAxesCombined],
  ['materials', '项目资料', BookOpen], ['knowledge', '资料与知识库', BookOpen], ['agenda', '日程与自动化', CalendarDays], ['bindings', '项目设置', Settings2],
] as const
type Page = typeof pages[number][0] | 'document'
const globalPage = (page:Page) => ['ledger','prefs','health','catalog','people','models','agenda','knowledge','domains'].includes(page)
const action = 'rounded-lg px-3 py-2 text-xs font-medium hover:bg-muted disabled:opacity-50'
const primary = 'rounded-lg bg-primary px-3 py-2 text-xs font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50'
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

async function readStudio(projectId: string, knowledge: boolean) {
  const scope = await readScope(projectId)
  return { ...scope, board: await boardData(projectId, knowledge) }
}

function Studio({ projectId }: { projectId: string }) {
  const setView = useSetAtom(activeViewAtom)
  const modules = useAtomValue(enabledDevModulesAtom)
  const knowledge = isViewVisible('knowledge', modules)
  const target = useAtomValue(studioModuleAtom)
  const showModule = target?.projectId === projectId
  const navigateOwner = useSetAtom(ownerConversationNavigationAtom)
  const start = useAtomValue(studioStartAtom)
  const openProjects = useOpenProjects()
  const [page, setPage] = useAtom(useMemo(() => atom<Page>(start), [start]))
  const insightTab = useMemo(() => atom<InsightTab>('工作分析'), [])
  const [tab, setTab] = useAtom(insightTab)
  const config = globalPage(page)
  const lab = config || page === 'insights' && tab !== '工作分析'
  const [selection, select] = useAtom(useMemo(() => atom<string | null>(null), []))
  const [scope, setScope] = useAtom(useMemo(() => atom<Awaited<ReturnType<typeof readStudio>> | null>(null), []))
  const [error, setError] = useAtom(useMemo(() => atom(''), []))
  const revision = useRef(0)
  const refresh = useCallback(async () => {
    const token = ++revision.current
    try {
      const current = await readStudio(projectId, knowledge)
      if (token !== revision.current) return
      setScope(current)
      setError('')
      select(previous => previous ?? (current.entries.length === 1 ? keyOf(current.entries[0]!) : null))
    } catch (e) {
      if (token !== revision.current) return
      setScope(null)
      setError(e instanceof Error ? e.message : '无法确认项目绑定')
    }
  }, [projectId, select, setScope, setError, knowledge])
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
  const [menu, toggle] = useAtom(useMemo(() => atom(false), []))
  const [selected, choose] = useAtom(useMemo(() => atom<string|null>(null), []))
  const doc = scope?.board.docs.find(d => d.documentId === selected)
  const [team, showTeam] = useAtom(useMemo(() => atom(false), []))
  const [resume, remember] = useAtom(useMemo(()=>atom<Page>('overview'),[]))
  const go = (next: Page) => {
    if (!config) remember(page)
    toggle(false)
    showTeam(false)
    setTab('工作分析')
    setPage(next)
  }
  const intent = useAtomValue(studioSessionAtom)
  const workIntent = useAtomValue(studioWorkIntentAtom)
  const clearWorkIntent = useSetAtom(studioWorkIntentAtom)
  useEffect(() => {
    if (!scope || intent?.projectId !== projectId) return
    const matches = scope.entries.filter(row => row.workspaceId === intent.workspaceId)
    if (matches.length === 1) select(keyOf(matches[0]!))
    setPage('overview')
    showTeam(false)
    toggle(false)
  }, [scope, intent, projectId, select, setPage, showTeam, toggle])
  useEffect(() => {
    if (!scope || workIntent?.projectId !== projectId) return
    const matches = scope.entries.filter(row => row.workspaceId === workIntent.workspaceId)
    if (matches.length !== 1) {
      setError('来源工作的执行环境已失效或需要手动选择。')
      clearWorkIntent(null)
      return
    }
    select(keyOf(matches[0]!))
    setPage('overview')
    showTeam(false)
    toggle(false)
  }, [scope, workIntent, projectId, select, setPage, showTeam, toggle, setError, clearWorkIntent])
  const members = () => { go(entry ? 'room' : 'bindings'); showTeam(!!entry) }
  const showDocument = (id: string) => { choose(id); go('document') }
  const configure = (tab: 'apps'|'channels'|'health'|'profile') => {
    toggle(false)
    selectSettings(tab)
    openSettings(true)
  }
  const nav = (id: Page, text: string, Icon: typeof Globe) => <button className="gv-button" aria-pressed={page===id || (id==='overview' && (page==='room' || page==='document'))}
    onClick={()=>go(id)}><Icon size={16}/>{text}</button>
  return <main aria-label="项目工作台" className="gv-shell relative">
    {scope && <StudioModule projectId={projectId}/>}
    <div className={showModule && scope ? 'hidden' : 'flex min-h-0 flex-1 flex-col'}>
    <StudioBar project={lab ? undefined : { name: scope?.project.title, open: () => go('overview') }}
      title={lab && !config ? 'Agent 内观' : page === 'document' ? '文档预览' : pages.find(p=>p[0]===page)?.[1] ?? '工作台'}
      menu={()=>toggle(!menu)} home={() => setView('workbench')} refresh={() => void refresh()}><SessionToolsButton/></StudioBar>
    {!scope ? <div className="p-8 text-sm" role="status">{error || '正在确认项目与绑定…'}
      {error && <button className={action} onClick={() => void refresh()}>重试</button>}</div> :
      <div className={lab ? 'gv-home gv-lab' : 'gv-work'}>
        {menu && <button className="gv-veil" aria-label="关闭导航" onClick={()=>toggle(false)}/>}
        {lab ? <HomeRail resources={go} hub={go} current={config?page:undefined} onPeople={()=>go('people')} open={menu} close={() => toggle(false)} projects={[scope.project]} knowledge={knowledge} returnToProject={() => go(resume)}/> :
        <nav aria-label="项目内容" className={'gv-rail gv-local'+(menu?' gv-open':'')}>
          <button className="gv-button gv-caption" onClick={openProjects}><ArrowLeft size={16}/>返回全部项目</button>
          <button className="gv-button gv-caption" onClick={()=>setView('workbench')}><PanelsTopLeft size={16}/>首页</button>
          <div className="gv-identity"><span className="gv-tile"><ChartLine size={19}/></span>
            <div className="min-w-0"><b className="block truncate">{scope.project.title}</b><small>当前项目</small></div></div>
          {nav('owner','项目 Owner', Bot)}
          {nav('tasks','任务与成果',ListChecks)}
          {nav('insights','项目分析',ChartNoAxesCombined)}
          {nav('overview','工作台',PanelsTopLeft)}
          {nav('materials','项目资料',BookOpen)}
          {nav('bindings','项目设置',SlidersHorizontal)}
          {(scope.entries.length>1 || (!entry && scope.entries.length>0)) && <select aria-label="当前执行环境" className="mx-2 rounded-md border bg-background p-1 text-xs"
            value={entry ? selection! : ''} onChange={e=>{select(e.target.value);go('overview')}}>
            <option disabled value="">选择执行环境</option>
            {scope.entries.map(row=><option key={keyOf(row)} value={keyOf(row)}>{row.workspace} · {row.accountRef ? '第二身份' : '默认身份'}</option>)}
          </select>}
          <div className="gv-label flex items-center justify-between">快捷访问
            {knowledge && !!scope.board.docs.length && <button title="浏览项目资料" aria-label="资料与知识库" onClick={()=>go('knowledge')}><BookOpen size={14}/></button>}
          </div>
          <button className="gv-button" aria-pressed={page==='overview'} onClick={()=>go('overview')}><TabIcon/>项目看板</button>
          {scope.board.docs.slice(0,4).map(item=><button className="gv-button" key={item.documentId} title={item.location}
            aria-pressed={page==='document' && doc===item} onClick={()=>showDocument(item.documentId)}>
            <TabIcon doc={item}/><span className="truncate">{filename(item)}</span></button>)}
          {scope.board.libraryError && <small className="gv-caption">未能加载资料索引</small>}
          {knowledge && !scope.board.docs.length && nav('knowledge','资料与知识库',BookOpen)}
          <div className="gv-label flex items-center justify-between">项目成员<button title="进入网页与协同" aria-label="邀请成员" className="cursor-pointer" onClick={members}><Plus size={14}/></button></div>
          <button className="gv-button" title="进入网页与协同" onClick={members}><span className="gv-face"><Bot size={16}/></span>项目助手</button>
          {scope.board.members.slice(0,4).map((name,i)=><button key={i} className="gv-button" onClick={()=>go('tasks')}>
            <span className="gv-face">{name[0]}</span><span className="truncate">{name}</span><small className="gv-caption">负责人</small></button>)}
          <div className="gv-foot"><div>
            {nav('people','AI 员工',Bot)}
            {nav('models','模型管理',Boxes)}
            {nav('catalog','应用与能力',LayoutGrid)}
            {nav('health','系统健康',Activity)}
            {nav('prefs','设置与账户',SlidersHorizontal)}
            {nav('room','网页与协同', Globe)}
            {nav('agenda','日程与自动化',CalendarDays)}
            <button className="gv-button" onClick={owner}><ArrowUpRight size={16}/>完整 Owner 对话</button>
          </div></div>
        </nav>}
        <Desk resume={resume} insightTab={insightTab} key={entry ? keyOf(entry) : 'unbound'} entry={entry} page={page} setPage={go}
          team={team && page==='room' && !!entry} showTeam={showTeam} members={members} scope={scope} refresh={refresh} doc={doc} showDocument={showDocument} configure={configure}/>
      </div>}
    </div>
  </main>
}

function Desk({ resume, insightTab, scope, entry, page, setPage, refresh, doc, showDocument, configure, team, showTeam, members }: {
  insightTab: PrimitiveAtom<InsightTab>
  team: boolean
  showTeam: (open:boolean) => void
  members: () => void
  doc?: StudioPassage
  showDocument: (id: string) => void
  configure: (tab: 'channels') => void
  scope: Awaited<ReturnType<typeof readStudio>>
  entry?: RoomEntry
  resume: Page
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
  const [draftModel, selectDraftModel] = useAtom(useMemo(() => atom<ModelChoice | null>(null), []))
  const { openSession } = useOpenSession()
  const lifetime = useRef(0)
  const opening = useRef(false)
  const available = entry ? projectSessions(sessions, projectId, entry.workspaceId) : []
  const drafts = useAtomValue(draftSessionIdsAtom)
  const resumable = resumableSessions(available, drafts)
  const [history, showHistory] = useAtom(useMemo(() => atom(false), []))
  const archived = entry ? projectSessions(sessions, projectId, entry.workspaceId, true) : []
  const [archiveId, chooseArchive] = useAtom(useMemo(() => atom(''), []))
  const archive = history && !team && archived.find(row => row.id === archiveId)
  const chat = workspace === entry?.workspaceId && pinned === current ? available.find(row => row.id === pinned) : undefined
  const [workOrigin, setWorkOrigin] = useAtom(studioWorkOriginAtom)
  const returnToWork = useSetAtom(resumeStudioWorkAtom)
  const conversationId = (archive || chat)?.id
  const workspaceId = entry?.workspaceId
  const returnOrigin = workOrigin?.projectId === projectId && workOrigin.workspaceId === entry?.workspaceId
    && workOrigin.sessionId === conversationId ? workOrigin : null
  const [linkedWork,setLinkedWork] = useAtom(useMemo(()=>atom<StudioWorkSourceTarget | undefined>(undefined),[]))
  const workLookup = useRef(0)
  const currentLink = linkedWork?.projectId===projectId && linkedWork.workspaceId===workspaceId
    && linkedWork.sessionId===conversationId ? linkedWork : undefined
  useEffect(() => {
    const lookup = ++workLookup.current
    setLinkedWork(undefined)
    const api = window.electronAPI.paa.project
    if (returnOrigin || team || !workspaceId || !conversationId || !api.studioHistoryWork) return
    void api.studioHistoryWork({ projectId,workspaceId,sessionId:conversationId,kind:'linked-source' })
      .then(({ source }) => { if (lookup===workLookup.current) setLinkedWork(source) })
      .catch(() => { if (lookup===workLookup.current) setLinkedWork(undefined) })
    return () => { workLookup.current++ }
  }, [projectId,workspaceId,conversationId,returnOrigin,team,setLinkedWork])

  async function openLinkedWork() {
    if (!currentLink) return
    const lookup = workLookup.current
    const { projectId,workspaceId,sessionId,workId } = currentLink
    try {
      const { source } = await window.electronAPI.paa.project.studioHistoryWork({ projectId,workspaceId,sessionId,kind:'linked-source' })
      if (lookup!==workLookup.current || store.get(activeViewAtom)!=='project-studio') return
      if (source?.workId===workId) returnToWork(source)
      else {
        setLinkedWork(undefined)
        setError('关联 Work 已变化，请从项目历史工作列表核对。')
      }
    } catch {
      if (lookup===workLookup.current) {
        setLinkedWork(undefined)
        setError('暂时无法核对会话的 Work 归属。')
      }
    }
  }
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

  async function open(id?: string, source?: ProjectCitation, restore = false) {
    if (!entry || opening.current) return
    if (id && draft.trim()) {
      setError('请先将草稿带入新对话，或清空草稿后再切换。')
      return
    }
    opening.current = true
    pendingSource.current = source ?? null
    setBusy(true)
    setError('')
    const token = lifetime.current
    const live = () => token === lifetime.current && store.get(activeViewAtom) === 'project-studio'
      && store.get(studioProjectIdAtom) === projectId
    try {
      let fresh = id ? await window.electronAPI.listAgentSessions() : []
      const check = await readScope(projectId)
      if (!live()) return
      if (!check.entries.some(row => keyOf(row) === keyOf(entry))) throw new Error('绑定已变化，请重新选择执行环境')
      if (id) {
        if (restore) {
          await window.electronAPI.toggleArchiveAgentSession(id, { projectId, workspaceId: entry.workspaceId })
          fresh = await window.electronAPI.listAgentSessions()
          if (!live()) return
        }
        const found = projectSessions(fresh, projectId, entry.workspaceId).find(row => row.id === id)
        if (!found) throw new Error('会话已移除、归档或转移')
        store.set(agentSessionsAtom, fresh)
        openSession('agent', id, found.title, 'project-studio')
        cite(null)
        chooseArchive('')
        showHistory(false)
        pin(id)
      } else {
        const created = await createAgent({
          projectId, workspaceId: entry.workspaceId, projectModel: draftModel ?? undefined,
          destination: 'project-studio', shouldOpen: () => live() && (!source || pendingSource.current === source),
        })
        if (created && live()) {
          selectDraftModel(null)
          if (draft.trim()) {
            store.set(agentSessionDraftsAtom, old => new Map(old).set(created, draft))
            edit('')
          }
          cite(source ?? null)
          showHistory(false)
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
  const [draft, edit] = useAtom(useMemo(() => atom(''), []))
  const [intent, clearIntent] = useAtom(studioSessionAtom)
  useEffect(() => {
    if (!intent || intent.projectId !== projectId || busy || store.get(studioSessionAtom) !== intent) return
    const matches = scope.entries.filter(row => row.workspaceId === intent.workspaceId)
    if (matches.length !== 1) {
      clearIntent(null)
      setError('工作空间绑定或身份不唯一，请选择环境并从会话历史打开。')
      return
    }
    if (!entry || entry.workspaceId !== intent.workspaceId || team || page !== 'overview') return
    clearIntent(null)
    if (intent.archived) {
      showHistory(true)
      chooseArchive(intent.sessionId)
    } else void open(intent.sessionId)
  })
  const [question, consume] = useAtom(projectQuestionAtom)
  useEffect(() => {
    if (!entry || question?.projectId !== projectId || draft) return
    edit(question.text)
    consume(null)
  }, [entry, question, projectId, draft, edit, consume])
  const [roomHost, setRoomHost] = useAtom(useMemo(() => atom<HTMLDivElement|null>(null), []))
  const jumpTab=useSetAtom(insightTab)
  const context = page === 'document' && doc ? filename(doc) : page==='overview' ? '项目看板' : pages.find(p=>p[0]===page)?.[1] ?? '工作台'
  const canQuote = (page==='overview' && !scope.board.taskError) || (page==='document' && !!doc)
  const quoting = useRef(false)
  const ask = async () => {
    if (!entry) { setPage('bindings'); return }
    if (!canQuote) { setPage('room'); return }
    if (opening.current || quoting.current || busy) return
    if (chat && running.has(chat.id)) { setError('当前对话正在执行，请结束后再引用。'); return }
    const token = lifetime.current
    const live = () => token === lifetime.current && store.get(activeViewAtom)==='project-studio'
      && store.get(studioProjectIdAtom)===projectId && (!chat || store.get(currentAgentSessionIdAtom)===chat.id)
    quoting.current = true
    setBusy(true)
    setError('')
    try {
      const scopeKey = { projectId, workspaceId:entry.workspaceId }
      const source = await window.electronAPI.paa.project.studioSource(page==='document' && doc
        ? { ...scopeKey, kind:'passage', documentId:doc.documentId, contentHash:doc.contentHash, chunkIndex:doc.chunkIndex }
        : { ...scopeKey, kind:'board', expected:scope.board.metrics.text })
      if (!live()) return
      if (chat) cite(source)
      else await open(undefined,source)
      if (live()) requestAnimationFrame(()=>document.querySelector<HTMLElement>('[data-studio-session] [data-input-mode=agent] [contenteditable=true], [data-studio-session] [data-input-mode=agent] textarea')?.focus())
    } catch (cause) {
      if (live()) setError(cause instanceof Error ? cause.message : '读取引用失败，请刷新项目')
    } finally {
      quoting.current = false
      if (token===lifetime.current) setBusy(false)
    }
  }
  const primaryAction = () => {
    if (!entry) setPage('bindings')
    else if (resumable[0] && !draft.trim()) void open(resumable[0].id)
    else void open()
  }
  const config = globalPage(page)
  const record = page === 'owner' ? '项目 Owner' : page === 'tasks' ? '任务与成果' : page === 'insights' ? '项目分析' : ''
  const primaryText = !entry ? '管理执行环境' : draft.trim() ? '带入新对话编辑' : resumable[0] ? '继续上次会话' : '开始提问'
  const welcome = <div className="gv-log gv-scroll">
          <div className="gv-day truncate">今天　 ·　 {title}</div>
          <div className="mb-2 flex items-center gap-2 text-[13px]"><span className="gv-face"><Bot size={18}/></span>
            <b>项目助手</b><span className="gv-pill truncate">{entry?.workspace ?? '未选择环境'}</span></div>
          {description && <p>{description}</p>}
          <p>{!entry ? hint : scope.board.docs.length
            ? '选择项目资料，点「问这份资料」即可核对原文。'
            : '打开「资料」选择文件或网页，引用选区后可请成员复核。'}</p>
          <button className="gv-button gv-pill mt-2 max-w-full" onClick={ask}><Link2 size={14}/><span className="truncate">{context}</span></button>
        </div>
  return <ProjectThread><div className="gv-desk" data-compose={team ? 'team' : 'agent'}>
    <section data-studio-content aria-label="项目内容区" className="relative flex min-h-0 min-w-0 flex-col">
      {record ? <div className="gv-tabs gv-back">
        <button className="gv-button" onClick={()=>setPage('overview')}>返回工作台</button> / {record}
      </div> : <div className="gv-tabs" aria-label="项目资料标签">
        <button className="gv-button" aria-pressed={page==='overview'} onClick={()=>setPage('overview')}><TabIcon/>项目看板</button>
        {entry && <StudioWork key={keyOf(entry)} projectId={projectId} workspaceId={entry.workspaceId} sessions={resumable}
          busy={busy} resume={id => { showTeam(false); chooseArchive(''); void open(id) }} settings={() => setPage('bindings')}
          reviewSource={(id, readOnly, target) => {
            if (draft.trim()) { setError('请先保留或清空当前草稿，再打开来源会话。'); return }
            setWorkOrigin(target ?? null)
            showTeam(false)
            if (readOnly) {
              setPage('overview')
              showHistory(true)
              chooseArchive(id)
            } else {
              chooseArchive('')
              void open(id)
            }
          }}
          history={() => { showTeam(false); chooseArchive(''); showHistory(true) }}/>}
        {scope.board.docs.map(item=><button className="gv-button" key={item.documentId} title={item.location} aria-pressed={page==='document' && item===doc} onClick={()=>showDocument(item.documentId)}>
          <TabIcon doc={item}/><span className="max-w-36 truncate">{filename(item).replace(/\.[^.]+$/,'')}</span></button>)}
        <button className="gv-button" aria-label="浏览项目资料" aria-pressed={page==='materials'} onClick={()=>setPage('materials')}><BookOpen size={15}/>项目资料</button>
        {page==='room' && <span className="gv-button" aria-current="page"><Globe size={15}/>网页与协同</span>}
        <button className="gv-button" aria-label="打开资料与网页" onClick={()=>setPage('room')}><Plus size={18}/></button>
      </div>}
      {preview && chat && !config && <div className="absolute inset-0 z-10 flex flex-col bg-background">
        <button className={action} onClick={() => setPreviews(old => new Map(old).set(chat.id, false))}>收起预览</button>
        <div className="min-h-0 flex-1"><PreviewPanel sessionId={chat.id}/></div>
      </div>}
      <div data-studio-viewport key={page==='document'?doc?.documentId:page} className={'gv-scroll flex-1'+(config||record||page==='overview'||page==='document'?'':' p-5')}>
      {page==='ledger' && <StudioMigration back={()=>setPage(resume)} jump={(next,id)=>{
        setPage(next)
        if(next==='insights')jumpTab(id===20?'问题与证据':id===21?'改进与评测':id===22?'版本与效果':'工作分析')
      }}/>}
      {page==='prefs' && <StudioPreferences project back={()=>setPage(resume)} go={setPage}/>}
      {page==='health' && <StudioHealth project entry={entry} back={()=>setPage(resume)} models={()=>setPage('models')}/>}
      {page==='domains' && <StudioDomains back={()=>setPage('catalog')} tasks={()=>setPage('tasks')}/>}
      {page==='catalog' && <StudioCatalog domains={()=>setPage('domains')} health={()=>setPage('health')} entry={entry} project permissions={()=>setPage('people')} back={()=>setPage(resume)}/>}
      {page==='models' && <StudioModels projectId={projectId} entry={entry} people={()=>setPage('people')} owner={()=>setPage('owner')} back={()=>setPage(resume)}/>}
      {page==='people' && <StudioPeople entry={entry} title={title} configure={()=>setPage('models')} back={()=>setPage(resume)} assign={members} bindings={()=>setPage('bindings')}/>}
      {page==='overview' && <StudioBoard projectId={projectId} data={scope.board} description={description} tasks={()=>setPage('tasks')} ask={ask}
        owner={()=>setPage('owner')} bindings={()=>setPage('bindings')}/>}
      {page==='document' && <DocumentPage projectId={projectId} doc={doc} library={()=>setPage('knowledge')} ask={ask}/>}
      {page === 'room' && <div hidden={!!preview}>
        {entry ? <WorkbenchBrowserPanel entry={entry} onClose={() => setPage('overview')} chat={{
          roomHost, team, showTeam, ready: !!chat, busy: busy || !!(chat && running.has(chat.id)), invalidate,
          attach: source => {
            showTeam(false)
            if (chat) cite(source)
            else void open(undefined, source)
          },
        }}/> : <p>{hint}</p>}
      </div>}
      {(page === 'owner' || page === 'tasks') && <StudioOwner agenda={()=>setPage('agenda')} title={title} names={scope.board.members} members={members} key={page} projectId={projectId} workspaceId={entry?.workspaceId} page={page} setPage={setPage}/>}
      {page === 'insights' && <StudioInsights tabAtom={insightTab} title={title} key={projectId} projectId={projectId} tasks={() => setPage('tasks')}/>}
      {page === 'materials' && <StudioMaterials projectId={projectId} knowledge={isViewVisible('knowledge', modules)}
        back={() => setPage('overview')} library={() => setPage('knowledge')} onSource={row => {
          if (!row.sessionId || busy) return
          if (draft.trim()) { setError('请先将草稿带入新对话，或清空草稿后再切换。'); return }
          if (entry?.workspaceId !== row.workspaceId) {
            clearIntent({ projectId, workspaceId: row.workspaceId, sessionId: row.sessionId, archived: row.archived })
          } else if (row.archived) {
            setPage('overview')
            showHistory(true)
            chooseArchive(row.sessionId)
          } else void open(row.sessionId)
        }}/>}
      {page === 'knowledge' && (isViewVisible('knowledge', modules)
        ? <StudioLibrary docs={scope.board.docs} failed={scope.board.libraryError} show={showDocument} back={()=>setPage(resume)} projectId={projectId} room={() => setPage('room')}/>
        : <button className="gv-button" onClick={()=>setPage(resume)}>资料不可用，返回工作台</button>)}
      {page === 'agenda' && <StudioAgenda back={()=>setPage(resume)} projectId={projectId} go={setPage}/>}
      {page === 'bindings' && <ProjectWorkspacesPanel projectId={projectId} onBindingChange={refresh}/>}
      </div>
    </section>
    <aside aria-label="项目对话" className="gv-chat">
      <header className="gv-chathead">
        <MessagesSquare size={16}/><strong className="mr-auto">项目对话</strong>
        {returnOrigin && !team && <button className="gv-button gv-link" onClick={() => returnToWork(returnOrigin)}><ArrowLeft size={15}/>返回来源工作</button>}
        {!returnOrigin && !team && currentLink && <button className="gv-button gv-link" onClick={()=>void openLinkedWork()}>查看关联 Work</button>}
        {team ? <button className="gv-button gv-link" onClick={()=>showTeam(false)}><ArrowLeft size={15}/>返回项目对话</button> : <>
        {chat && <button className="gv-button gv-link" onClick={() => openSession('agent', chat.id, chat.title)}>完整对话</button>}
        <button className="gv-faces" aria-label="项目成员与复核" title="打开双人协同" onClick={members}>
          <span className="gv-face"><Bot size={16}/></span>
          {scope.board.members.slice(0,2).map((name,i)=><span className="gv-face" title={name} key={i}>{name[0]}</span>)}
        </button>
        <button className="gv-button" aria-label="会话历史" aria-expanded={history} onClick={()=>{chooseArchive(''); showHistory(!history)}}><History size={17}/></button>
        </>}
      </header>
      <div ref={setRoomHost} className="gv-team" hidden={!team}/>
      <div className="flex min-h-0 flex-1 flex-col">
      {!team && history && <div className="flex flex-wrap items-center gap-2 border-b p-2">
        {entry && <button disabled={busy} className={primary} onClick={() => void open()}>新建对话</button>}
        {entry && available.length > 0 && <select className="min-w-0 flex-1 rounded-md bg-muted p-2 text-xs"
          aria-label="项目会话" disabled={busy} value={chat?.id ?? ''} onChange={e => void open(e.target.value)}>
          <option disabled value="">选择已有对话</option>
          {available.map(row => <option key={row.id} value={row.id}>{displayConversationTitle(row.title)} · {running.has(row.id) ? '执行中' : new Date(row.updatedAt).toLocaleString()}</option>)}
        </select>}
        {archived.length > 0 && <select className="min-w-0 flex-1 rounded-md bg-muted p-2 text-xs"
          aria-label="已归档对话" disabled={busy} value={archiveId} onChange={e => chooseArchive(e.target.value)}>
          <option value="">已归档（{archived.length}）</option>
          {archived.map(row => <option key={row.id} value={row.id}>{displayConversationTitle(row.title)} · {new Date(row.updatedAt).toLocaleString()}</option>)}
        </select>}
        {!entry && <span>{hint}</span>}
      </div>}
      {error && <div role="alert" className="p-3 text-sm text-destructive">{error}</div>}
      {archive && entry ? <ArchivedConversation key={archive.id} id={archive.id} busy={busy}
        projectId={projectId} workspaceId={entry.workspaceId} close={() => chooseArchive('')}
        restore={() => void open(archive.id, undefined, true)}/> : chat ? <div className="min-h-0 flex-1" data-studio-session={chat.id}>
        <SessionErrorBoundary key={chat.id} sessionId={chat.id}><AgentView projectWelcome={welcome} verifyProject={verifyProject} sessionId={chat.id}
          reference={citation ? {
            citation, invalidate: () => invalidate(citation.snapshotId),
            remove: () => cite(old => old === citation ? null : old),
          } : undefined}/></SessionErrorBoundary>
      </div> : <>
        {page==='room' ? <div className="gv-scroll flex-1 px-4">{welcome}<ThreadSlot/></div> : welcome}
        <div className="gv-bottom" hidden={team}>
          <div className="mb-[10px]">
            <div className="mb-1 flex items-center justify-between"><span className="gv-caption">{entry ? '项目对话' : '配置项目'}</span>
              <button className="gv-button gv-link" onClick={ask}>{canQuote ? '问这份资料' : '打开网页与协同'}</button></div>
            <button className="gv-button gv-primary" disabled={busy} onClick={primaryAction}>{primaryText}<ArrowRight size={17}/></button>
          </div>
          <div className="gv-compose">
            <button className="gv-button gv-pill max-w-full" onClick={ask}><Link2 size={15}/><span className="truncate">{context} · 未附加</span></button>
            <textarea aria-label="起草项目问题" value={draft} disabled={busy || !entry} onChange={e=>edit(e.target.value)} placeholder={entry?'直接提问，或邀请成员复核…':hint}/>
            <div className="flex items-center gap-1">
              <button className="gv-button" onClick={()=>setPage('room')}><Plus size={17}/>资料</button>
              <button className="gv-button" onClick={members}>@ 成员</button>
              <DraftModel choice={draftModel} disabled={busy || !entry} select={selectDraftModel} configure={()=>configure('channels')}/>
              <button className="gv-button gv-send ml-auto" title="在新对话中编辑，确认后再发送" aria-label="带入新对话" disabled={busy || !entry || !draft.trim()} onClick={()=>void open()}><ArrowUp size={18}/></button>
            </div>
          </div>
          <div className="gv-day" role="status">{draftModel ? '所选模型仅用于新对话，继续历史会话沿用原模型' : '草稿会带入新对话，确认后再发送'}</div>
        </div>
      </>}
      </div>
    </aside>
  </div></ProjectThread>
}

function DraftModel({ choice, select, disabled, configure }: {
  choice: ModelChoice | null; select: (choice: ModelChoice) => void; disabled: boolean; configure: () => void
}) {
  const channels = useAtomValue(channelsAtom)
  const loaded = useAtomValue(channelsLoadedAtom)
  const channelId = useAtomValue(agentChannelIdAtom)
  const modelId = useAtomValue(agentModelIdAtom)
  const ids = useAtomValue(agentChannelIdsAtom)
  const settingsOpen = useAtomValue(settingsOpenAtom)
  const [runtime, setRuntime] = useAtom(useMemo(() => atom<AgentRuntime | null>(null), []))
  useEffect(() => {
    if (settingsOpen) return
    let live = true
    void window.electronAPI.getSettings().then(({ agentRuntime }) => {
      if (live) setRuntime(agentRuntime && !isRetiredAgentRuntime(agentRuntime) ? agentRuntime : DEFAULT_AGENT_RUNTIME)
    }).catch(() => { if (live) setRuntime(null) })
    return () => { live = false }
  }, [settingsOpen, setRuntime])
  const allowed = useMemo(() => runtime ? getAgentRuntimeChannelIds(channels, ids, runtime) : [], [channels, ids, runtime])
  if (!runtime || !loaded || !allowed.length) {
    return <button className="gv-button gv-link" onClick={configure}>配置模型</button>
  }
  return <ModelSelector disabled={disabled} filterChannelIds={allowed}
    externalSelectedModel={choice ?? (channelId && modelId ? { channelId, modelId } : null)}
    onModelSelect={option => select({ channelId: option.channelId, modelId: option.modelId })}/>
}
