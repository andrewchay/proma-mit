import { createPortal } from 'react-dom'
import type { ProjectCitation } from '../agent/ProjectCitation'
import { WorkspaceRoomPanel } from './WorkspaceRoomPanel'
import { WorkbenchSources } from './WorkbenchSources'
import * as React from 'react'
import { atom, useAtom, useAtomValue } from 'jotai'
import { Globe, Loader2, Plus, X } from 'lucide-react'
import type { RoomEntry, WorkbenchPreview, WorkbenchLibrary, WorkbenchLibraryAction, WorkbenchScope, EvidenceRef, Snapshot, WorkbenchBrowserBounds, WorkbenchBrowserSessionState } from '@gravitas/shared'
import { agentChannelIdAtom, agentModelIdAtom, currentAgentWorkspaceIdAtom } from '../../atoms/agent-atoms'
import { channelsAtom } from '../../atoms/chat-atoms'
import { useCreateSession } from '../../hooks/useCreateSession'
import { toast } from 'sonner'

export const workbenchBrowserOpenAtom = atom(false)
// 仅在当前应用进程记住上次选择。恢复归属前必须重新核对项目绑定。
const lastBrowserScopeAtom = atom<WorkbenchScope | null>(null)
// 每次切换工作区、项目或身份都创建新的界面状态，旧请求不会写入下一份资料。
function useField<T>(initial: T) {
  const value = React.useRef(initial)
  return useAtom(React.useMemo(() => atom<T>(value.current), []))
}

function clippedBounds(element: HTMLElement): WorkbenchBrowserBounds {
  const rect = element.getBoundingClientRect()
  // 原生网页视图在渲染层上方，滚动项目内容时不能盖住返回和 Owner 入口。
  const clip = element.closest('[data-studio-viewport], [data-studio-content]')?.getBoundingClientRect()
  const left = Math.max(clip?.left ?? 0, rect.left)
  const top = Math.max(clip?.top ?? 0, rect.top)
  return {
    x: left,
    y: top,
    width: Math.max(0, Math.min(rect.right, clip?.right ?? window.innerWidth, window.innerWidth) - left),
    height: Math.max(0, Math.min(rect.bottom, clip?.bottom ?? window.innerHeight, window.innerHeight) - top),
  }
}

interface ProjectChat {
  roomHost: HTMLDivElement | null
  team: boolean
  showTeam: (open:boolean) => void
  ready: boolean
  busy: boolean
  attach: (citation: ProjectCitation) => void
  invalidate: (snapshotId: string) => void
}

export function WorkbenchBrowserPanel({ onClose, entry, chat }: { onClose: () => void; entry?:RoomEntry|null; chat?: ProjectChat }): React.ReactElement {
  const workspaceId = useAtomValue(currentAgentWorkspaceIdAtom)
  if (entry) return <RoomBrowser chat={chat} entry={entry} onClose={onClose}/>
  if (!workspaceId) return <p>请先选择 Agent 工作区，以隔离浏览分区。<button onClick={onClose}>关闭浏览</button></p>
  return <ScopedBrowser key={workspaceId} workspaceId={workspaceId} onClose={onClose} />
}

function RoomBrowser({entry,onClose,chat}:{chat?: ProjectChat;entry:RoomEntry;onClose:()=>void}) {
  const {projectId,workspaceId,accountRef} = entry
  const scope = React.useMemo(()=>({projectId,workspaceId,accountRef}),[projectId,workspaceId,accountRef])
  return <div className="space-y-2">
    <div className="flex items-center justify-between gap-2 text-xs">
      <p className="truncate"><strong>{entry.project}</strong> · {entry.workspace} · {accountRef ? '第二身份' : '默认身份'}</p>
      <button className="shrink-0 text-primary" onClick={onClose}>退出协同</button>
    </div>
    <BrowserContent scope={scope} onClose={onClose} chat={chat} startRoom/>
  </div>
}

function ScopedBrowser({ workspaceId, onClose }: { workspaceId: string; onClose: () => void }) {
  const [lastScope, remember] = useAtom(lastBrowserScopeAtom)
  const selected = lastScope?.workspaceId === workspaceId ? lastScope : null
  const accountRef = selected?.accountRef ?? 'default'
  const [projects, setProjects] = useField<{id: string; title: string}[] | null>(null)
  const projectId = projects?.find(p => p.id === selected?.projectId)?.id ?? ''
  React.useEffect(() => {
    const api = window.electronAPI.paa
    if (!api?.projectWorkspace) { setProjects([]); return }
    let live = true
    void Promise.all([api.projectWorkspace.listByWorkspace(workspaceId), api.project.listProjects()]).then(([bindings, all]) => {
      const allowed = new Set(bindings.map(b => b.projectId))
      if (live) setProjects(all.filter((p): p is {id: string; title: string} => {
        const item = p as {id?: string; title?: string}
        return !!item?.id && !!item.title && allowed.has(item.id)
      }))
    }).catch(() => { if (live) { setProjects([]); toast.error('无法加载绑定项目') } })
    return () => { live = false }
  }, [workspaceId, setProjects])
  const scope = React.useMemo(() => ({ workspaceId, projectId: projectId || undefined, accountRef: accountRef === 'default' ? undefined : accountRef }), [workspaceId, projectId, accountRef])
  if (selected?.projectId && !projects) return <p role="status">核对项目绑定中… <button onClick={onClose}>关闭浏览</button></p>
  return <div className="space-y-2">
    {selected?.projectId && !projectId && <p role="status">原项目绑定不可用，当前仅显示工作区资料。</p>}
    <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
      <label>保存到 <select aria-label="浏览资料归属" className="max-w-60 rounded-md bg-card px-2 py-1 text-foreground" value={projectId} onChange={e => remember({ ...scope, projectId: e.target.value || undefined })}>
        <option value="">当前工作区</option>
        {projects?.map(p => <option key={p.id} value={p.id}>{p.title}</option>)}
      </select></label>
      <select aria-label="浏览身份" className="rounded-md bg-card px-2 py-1" value={accountRef} onChange={e => remember({ ...scope, accountRef: e.target.value === 'default' ? undefined : e.target.value })}>
        <option value="default">默认身份</option><option value="secondary">第二身份</option>
      </select>
      <span>切换范围会关闭当前标签，登录状态仅保留到退出应用。</span>
    </div>
    <BrowserContent key={JSON.stringify(scope)} scope={scope} onClose={onClose} />
  </div>
}

type LibrarySection = 'bookmarks' | 'history' | 'excerpts'

function BrowserContent({ scope, onClose, chat, startRoom=false }: { chat?: ProjectChat; scope: WorkbenchScope; onClose: () => void; startRoom?:boolean }) {
  const api = window.electronAPI?.workbenchBrowser
  const { workspaceId } = scope
  const channelId = useAtomValue(agentChannelIdAtom)
  const modelId = useAtomValue(agentModelIdAtom)
  const { createAgent } = useCreateSession()
  const [session, setSession] = useField<WorkbenchBrowserSessionState | null>(null)
  const [snapshot, setSnapshot] = useField<Snapshot | null>(null)
  const [more, setMore] = useField(false)
  const [localRoom, setLocalRoom] = useField(startRoom && !chat)
  const showRoom = chat ? chat.team : localRoom
  const setShowRoom = chat ? chat.showTeam : setLocalRoom
  const [invitation, invite] = useField(0)
  const invalidate = chat?.invalidate
  const snapshotId = snapshot?.snapshotId
  React.useLayoutEffect(() => () => {
    if (snapshotId) invalidate?.(snapshotId)
  }, [invalidate, snapshotId])
  const [showSources, setShowSources] = useField(false)
  const comparing = snapshot?.sourceId.startsWith('comparison-') ?? false
  const [excerpt, setExcerpt] = useField('')
  const [picking, setPicking] = useField(false)
  const channels = useAtomValue(channelsAtom)
  const channelName = channels.find(item => item.id === channelId)?.name
  const [evidence, setEvidence] = useField<EvidenceRef | null>(null)
  const [evidenceStatus, setEvidenceStatus] = useField('')
  const [question, setQuestion] = useField('')
  const [review, setReview] = useField<(WorkbenchPreview & { key: string }) | null>(null)
  const reviewKey = JSON.stringify([session?.sessionId, snapshot?.snapshotId, channelId, modelId, question.trim()])
  const preview = review?.key === reviewKey ? review : null
  React.useEffect(() => {
    if (review && review.key !== reviewKey) setReview(null)
  }, [review, reviewKey, setReview])
  const [address, setAddress] = useField('')
  const [busy, setBusy] = useField(false)
  const [error, setError] = useField<string | null>(null)
  const [library, setLibrary] = useField<WorkbenchLibrary | null>(null)
  const [section, setSection] = useField<LibrarySection | null>(null)
  const mounted = React.useRef(true)
  const editing = React.useRef(false)
  const contentRef = React.useRef<HTMLDivElement>(null)
  const sessionRef = React.useRef(session)
  sessionRef.current = session

  const sessionId = session?.sessionId
  const libraryRequest = React.useRef(0)
  const refresh = React.useCallback(async (action?: WorkbenchLibraryAction) => {
    if (!api?.library || !sessionId || sessionRef.current?.sessionId !== sessionId) return
    const request = ++libraryRequest.current
    const current = () => request === libraryRequest.current && sessionRef.current?.sessionId === sessionId
    try {
      const data = await api.library(sessionId, action)
      if (!current()) return
      setLibrary(data)
      if (action?.kind === 'remove-evidence') { setEvidence(null); setEvidenceStatus('') }
    } catch (cause) {
      if (current()) { setLibrary(null); setError(String(cause)) }
    }
  }, [api, sessionId, setLibrary, setError, setEvidence, setEvidenceStatus])

  React.useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  React.useEffect(() => {
    setLibrary(null)
    void refresh()
  }, [refresh, setLibrary])

  // 仅用户点击项目入口后创建空白承载页。启动时不自动访问任何历史 URL。
  React.useEffect(()=>{
    if (!startRoom || !api || !scope.projectId) return
    let live=true
    const timer=setTimeout(()=>{
      if (!contentRef.current || sessionRef.current) return
      setBusy(true)
      void api.open({...scope,bounds:clippedBounds(contentRef.current)}).then(result=>{
        if (!live) {void api.close(result.sessionId).catch(()=>undefined);return}
        sessionRef.current=result
        setSession(result)
      }).catch(cause=>{if(live)setError(String(cause))}).finally(()=>{if(live)setBusy(false)})
    },0)
    return ()=>{live=false;clearTimeout(timer)}
  },[api,scope,startRoom,setSession,setBusy,setError])

  React.useEffect(() => {
    if (!sessionId || !api?.sync || busy) return
    let live = true
    let timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      try {
        const next = await api.sync(sessionId)
        if (!live) return
        const old = sessionRef.current
        if (JSON.stringify(old?.tabs) !== JSON.stringify(next.tabs)) {
          const previous = old?.tabs.find(tab => tab.visible)
          const current = next.tabs.find(tab => tab.visible)
          if (previous?.tabId !== current?.tabId || previous?.url !== current?.url || current?.loading) {
            setSnapshot(null)
            setEvidence(null)
            setEvidenceStatus('')
          }
          if (!editing.current) setAddress(current?.url || '')
          setSession(next)
          if (!current?.loading) void refresh()
        }
        timer = setTimeout(poll, 850)
      } catch (cause) {
        if (!live) return
        setError(String(cause))
        setSession(null)
        setSnapshot(null)
        setLibrary(null)
        setEvidence(null)
        setEvidenceStatus('')
        sessionRef.current = null
        void api.close(sessionId).catch(() => undefined)
      }
    }
    void poll()
    return () => { live = false; clearTimeout(timer) }
  }, [sessionId, api, busy, refresh, setSession, setAddress, setSnapshot, setEvidence, setEvidenceStatus, setLibrary, setError])

  React.useEffect(() => {
    const target = contentRef.current
    if (!target) return
    const update = () => {
      const current = sessionRef.current
      if (!current || !api) return
      void api.setBounds(current.sessionId, clippedBounds(target)).catch(() => undefined)
    }
    const observer = new ResizeObserver(update)
    observer.observe(target)
    if (target.parentElement) observer.observe(target.parentElement)
    // 读取选区会增高上方工具栏。即使网页自身尺寸未变，原生视图也必须下移。
    const panel = target.closest('[aria-label="工作台浏览器"]')
    if (panel) observer.observe(panel)
    window.addEventListener('scroll', update, true)
    window.addEventListener('resize', update)
    update()
    return () => {
      observer.disconnect()
      window.removeEventListener('scroll', update, true)
      window.removeEventListener('resize', update)
    }
  }, [api])

  React.useLayoutEffect(() => {
    if (sessionId && api && contentRef.current) void api.setBounds(sessionId, clippedBounds(contentRef.current)).catch(() => undefined)
  }, [sessionId, api])

  React.useEffect(() => () => {
    const current = sessionRef.current
    sessionRef.current = null
    if (current && api) void api.close(current.sessionId).catch(() => undefined)
    setSession(null)
    setSnapshot(null)
    setEvidence(null)
    setEvidenceStatus('')
  }, [api, setSession, setSnapshot, setEvidence, setEvidenceStatus])

  async function run(action: () => Promise<WorkbenchBrowserSessionState>, show: LibrarySection | null = null): Promise<void> {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const result = await action()
      if (!mounted.current) { await api.close(result.sessionId); return }
      sessionRef.current = result
      setSession(result)
      const url = result.tabs.find(tab => tab.visible)?.url
      if (url) setAddress(url)
      setSection(show)
      if (sessionId === result.sessionId) void refresh()
      setSnapshot(null)
      setEvidence(null)
      setEvidenceStatus('')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  async function open(url = address.trim(), restoreTabs = false, show: LibrarySection | null = null): Promise<void> {
    if (!api) return setError('当前环境不支持工作台浏览器')
    if (!workspaceId) return setError('请先选择 Agent 工作区，以隔离浏览分区')
    const target = contentRef.current
    if (!target) return
    await run(async () => {
      const previous = sessionRef.current
      const opened = await api.open({ ...scope, restoreTabs, url: url || undefined, bounds: clippedBounds(target) })
      if (previous && previous.sessionId!==opened.sessionId) await api.close(previous.sessionId).catch(()=>undefined)
      return opened
    }, show)
  }

  async function capture(mode: 'page' | 'selection' | 'region' = 'page'): Promise<void> {
    if (!session || !api || busy) return
    setBusy(true)
    setError(null)
    try {
      setSnapshot(null)
      setExcerpt('')
      setEvidenceStatus('')
      setPicking(mode === 'region')
      const result = await api.captureSnapshot(session.sessionId, mode)
      setExcerpt(result.excerpt ?? '')
      setSnapshot(result.snapshot)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setPicking(false)
      setBusy(false)
    }
  }

  async function saveEvidence(): Promise<void> {
    if (!session || !api || busy) return
    setBusy(true)
    setError(null)
    try {
      const result = await api.createEvidence(session.sessionId)
      setEvidence(result.evidence)
      void refresh()
      // 保存选区不能隐式开启整页问答，也不能继续引用旧选区。
      if (snapshot && !excerpt) setSnapshot(result.snapshot)
      else { setSnapshot(null); setExcerpt('') }
      setEvidenceStatus('已保存选区证据，可在同版页面回跳。')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally { setBusy(false) }
  }

  async function locateEvidence(ref = evidence): Promise<void> {
    if (!session || !ref || !api || busy) return
    setBusy(true)
    setError(null)
    try {
      const result = await api.locateEvidence(session.sessionId, ref.evidenceId)
      if (result.status === 'located') {
        setEvidenceStatus('已定位到同版证据。')
      } else {
        setSnapshot(null)
        setExcerpt('')
        setEvidenceStatus('页面已换版，已保留历史证据。请重新读取当前页或选取文字后提问。')
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally { setBusy(false) }
  }

  async function ask(): Promise<void> {
    if (!session || !snapshot || !workspaceId || busy) return
    const text = question.trim()
    if (!text) return setError('请输入关于当前页的问题')
    if (!channelId || !modelId) return setError('请先在 Agent 设置中选择渠道和模型')
    const sourceSnapshot = { sessionId: session.sessionId, snapshotId: snapshot.snapshotId }
    setBusy(true)
    setError(null)
    try {
      if (!preview) {
        const result = await api.preview({ ...sourceSnapshot, channelId, modelId, userMessage: text })
        setReview({ ...result, key: reviewKey })
        return
      }
      const agentSessionId = await createAgent({ workspaceId, projectId: scope.projectId, shouldOpen: () => mounted.current })
      if (!agentSessionId) throw new Error('无法创建 Agent 会话')
      await window.electronAPI.sendAgentMessage({
        sessionId: agentSessionId, userMessage: text, channelId, modelId, workspaceId, sourceSnapshot,
        clientQueueId: preview.clientQueueId,
      })
      setQuestion('')
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause)
      setError(message)
      toast.error(message)
    } finally {
      setBusy(false)
    }
  }

  async function close(): Promise<void> {
    const current = session
    if (current && api) {
      try { await api.close(current.sessionId) } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause))
        return
      }
    }
    sessionRef.current = null
    setSession(null)
    setSnapshot(null)
    setEvidence(null)
    setEvidenceStatus('')
    onClose()
  }

  const activeTab = session?.tabs.find(tab => tab.visible)
  function visit(url: string) {
    if (!session) return void open(url)
    return void run(() => api.createTab(session.sessionId, url))
  }

  const roomPanel = session && <WorkspaceRoomPanel compose={chat ? ()=>chat.showTeam(true) : undefined} embedded={!!chat} invitation={invitation} workspaceId={workspaceId} key={session.sessionId} active={showRoom} sessionId={session.sessionId} snapshot={snapshot}
        channelId={channelId} modelId={modelId}
        choices={channels.filter(c=>c.enabled).flatMap(c=>c.models.filter(m=>m.enabled).map(m=>({
          channelId:c.id,modelId:m.id,label:c.name+' · '+m.id,
        })))} />
  return <section aria-label="工作台浏览器" className="overflow-hidden rounded-2xl bg-card shadow-sm ring-1 ring-border/40">
    <div hidden={!!chat && !more} className="gv-extra flex flex-wrap items-center gap-3 bg-muted/30 px-3 py-2 text-xs">
      {session && <>
        <button aria-label="后退" disabled={busy || !activeTab?.canGoBack} className="disabled:opacity-30" onClick={() => void run(() => api.travel(session.sessionId, 'back'))}>←</button>
        <button aria-label="前进" disabled={busy || !activeTab?.canGoForward} className="disabled:opacity-30" onClick={() => void run(() => api.travel(session.sessionId, 'forward'))}>→</button>
        <button disabled={!activeTab || busy} onClick={() => void run(() => api.travel(session.sessionId, 'reload'))}>刷新</button>
        <button disabled={!activeTab || busy} onClick={() => void api.bookmark(session.sessionId).then(() => {
          if (sessionRef.current?.sessionId !== session.sessionId) return
          setSection('bookmarks')
          void refresh()
        }).catch(cause => setError(String(cause)))}>收藏此页</button>
      </>}
      {(['bookmarks', 'history', 'excerpts'] as const).map(k => <button key={k} disabled={busy} aria-pressed={section === k} className="aria-pressed:text-primary" onClick={() => {
        // 尚未浏览时只开空白会话，不访问输入框地址或上次网页。
        if (!session) return void open('', false, k)
        setSection(section === k ? null : k)
        void refresh()
      }}>
        {{ bookmarks: '收藏夹', history: '浏览历史', excerpts: '证据列表' }[k]} {library?.[k].length}
      </button>)}
      {!session && <button disabled={busy} className="text-primary" onClick={() => void open('', true)}>恢复上次标签</button>}
      {session && session.tabs.length===1 && session.tabs.every(t=>!t.url || t.url==='about:blank') && !!library?.tabs.length && <>
        <button disabled={busy} className="text-primary" onClick={() => void open('', true)}>恢复上次 {library.tabs.length} 个标签</button>
        <button onClick={() => void refresh({kind: 'forget-tabs'})}>忘记标签</button>
      </>}
      {!session && <button className="ml-auto" onClick={onClose}>关闭浏览</button>}
    </div>
    {section && library && <div className="max-h-48 overflow-y-auto px-3 py-2 text-xs">
      <p className="pb-2 text-muted-foreground">仅保存在本机。重开链接不带查询参数和锚点，可能需要重新筛选。
        {section === 'history' && <button className="ml-3 text-primary" onClick={() => void refresh({kind:'clear-history'})}>清空历史</button>}
      </p>
      {!library[section].length && <p>暂无记录</p>}
      {section === 'excerpts' ? library.excerpts.map(item => <div key={item.evidence.evidenceId} className="space-y-1 border-t border-border/50 py-2">
        <p className="whitespace-pre-wrap break-words">{item.quote}</p>
        <div className="flex flex-wrap gap-3 text-muted-foreground">
          <button className="max-w-60 truncate text-primary" title={item.url} onClick={() => visit(item.url)}>{item.title} · 打开来源</button>
          <span>{new Date(item.at).toLocaleString()} · {item.evidence.version.slice(0,8)}</span>
          <button disabled={!activeTab || busy} onClick={() => void locateEvidence(item.evidence)}>在当前页定位</button>
          <button onClick={() => void refresh({kind:'remove-evidence',evidenceId:item.evidence.evidenceId})}>移除证据</button>
        </div>
      </div>) : library[section].map(item => <div key={item.url} className="flex items-center gap-3 py-1">
        <button className="min-w-0 flex-1 truncate text-left hover:text-primary" title={item.url} onClick={() => visit(item.url)}>{item.title} · {item.url}</button>
        {section === 'bookmarks' && <button onClick={() => void refresh({kind:'remove-bookmark',url:item.url})}>取消收藏</button>}
      </div>)}
    </div>}
    {evidenceStatus && <p role="status" className="px-3 py-2 text-xs text-primary">{evidenceStatus}</p>}
    <div className="flex flex-wrap items-center gap-2 border-b border-border/40 px-3 py-2">
      {chat && <button type="button" aria-expanded={more} className="gv-button gv-link" onClick={()=>setMore(!more)}>浏览工具</button>}
      <Globe size={16} className="text-primary" aria-hidden />
      <form className="min-w-[12rem] flex-1" onSubmit={event => {
        event.preventDefault()
        if (!session) return void open()
        if (address.trim()) void run(() => api!.navigate(session.sessionId, address.trim()))
      }}>
        <input aria-label="网页地址" onFocus={() => { editing.current = true }} onBlur={() => { editing.current = false }} value={address} onChange={event => setAddress(event.target.value)}
          placeholder="输入 HTTP 或 HTTPS 地址" className="h-8 w-full rounded-md bg-background px-2 text-xs outline-none ring-1 ring-border focus:ring-ring" />
      </form>
      <button type="button" onClick={() => {
        if (!session) return void open()
        if (address.trim()) void run(() => api!.navigate(session.sessionId, address.trim()))
      }} disabled={busy || !api}
        className="rounded-md bg-primary px-2.5 py-1.5 text-xs text-primary-foreground disabled:opacity-50">
        {busy ? <Loader2 size={14} className="animate-spin" aria-label="正在打开" /> : session ? '转到' : '启用浏览'}
      </button>
      {session && <>
        <button type="button" onClick={() => void capture()} disabled={busy || !activeTab}
          className="rounded-md px-2 py-1.5 text-xs text-primary hover:bg-muted disabled:opacity-50">读取当前页</button>
        <button type="button" aria-label="新建标签" onClick={() => void run(() => api!.createTab(session.sessionId, address.trim() || undefined))}
          className="rounded-md p-1.5 text-primary hover:bg-muted"><Plus size={15} /></button>
        <button type="button" aria-label="关闭浏览" onClick={() => void close()}
          className="rounded-md p-1.5 text-muted-foreground hover:bg-muted"><X size={15} /></button>
      </>}
    </div>
    {session && session.tabs.length > (chat && !more ? 1 : 0) && <div className="flex gap-1 overflow-x-auto border-b border-border/40 px-2 py-1.5" role="tablist" aria-label="浏览器标签">
      {session.tabs.map(tab => <div key={tab.tabId} className="flex shrink-0 items-center rounded-md bg-muted/60 text-xs">
        <button type="button" role="tab" aria-selected={tab.visible} onClick={() => void run(() => api!.selectTab(session.sessionId, tab.tabId))}
          className="max-w-40 truncate px-2 py-1">{tab.title || tab.url || '新建标签页'}</button>
        <button type="button" aria-label={`关闭标签 ${tab.title || tab.tabId}`} onClick={() => void run(() => api!.closeTab(session.sessionId, tab.tabId))}
          className="px-1.5 text-muted-foreground hover:text-foreground"><X size={12} /></button>
      </div>)}
    </div>}
    {session && <div className="flex flex-wrap items-center gap-3 px-3 py-1.5 text-xs text-primary">
      {chat && !more && session.tabs.length===1 && activeTab?.title &&
        <strong className="max-w-40 truncate text-foreground" title={activeTab.title}>{activeTab.title}</strong>}
      {!scope.projectId && <span className="text-muted-foreground">选择项目后可双人协同</span>}
      <button disabled={!scope.projectId} aria-pressed={showRoom} className="rounded-md bg-primary/10 px-2 py-1 aria-pressed:bg-primary aria-pressed:text-primary-foreground"
        onClick={() => { setShowRoom(!showRoom); setShowSources(false) }}>{showRoom ? '收起协同' : '双人协同'}</button>
      <button aria-pressed={showSources} className="rounded-md bg-primary/10 px-2 py-1" onClick={() => { setShowSources(!showSources); setShowRoom(false) }}>{showSources ? '收起对照' : '资料对照'}</button>
      <button disabled={busy || !activeTab} onClick={() => void capture('selection')}>{chat ? '读取选区' : '只问选中文字'}</button>
      <button hidden={!!chat && !more} disabled={busy || !activeTab} onClick={() => void capture('region')}>框选文字</button>
      {picking && <span>在页面上拖框选取文字，Esc 取消</span>}
      <button hidden={!!chat && !more} type="button" onClick={() => void saveEvidence()} disabled={busy || !activeTab}>保存选区证据</button>
      {evidence && <button type="button" onClick={() => void locateEvidence()} disabled={busy}>回跳证据</button>}
    </div>}
    {error && <p role="alert" className="bg-destructive/5 px-3 py-2 text-xs text-destructive">{error}</p>}
    {snapshot && (chat || !showRoom) && <>
      <p role="status" className="bg-primary/5 px-3 py-2 text-xs text-primary">
        {comparing ? '已引用对照摘录' : excerpt ? (chat ? '已选择文字' : '本轮只发送选中文字') : '已读取当前页'} · {snapshot.coverage === 'complete' ? '完整范围' : snapshot.missingReasons.join('，')} · {snapshot.snapshotId.slice(0, 8)}
        <button className="ml-3 underline" onClick={() => { setSnapshot(null); setExcerpt('') }}>移除引用</button>
      </p>
      {chat && session && <div className="flex flex-wrap items-center gap-2 p-2 text-xs">
        <button className="rounded-lg bg-primary px-3 py-2 font-medium text-primary-foreground disabled:opacity-50"
          disabled={busy || chat.busy} onClick={() => chat.attach({ sessionId: session.sessionId, snapshotId: snapshot.snapshotId,
            version: snapshot.version, range: comparing ? '资料摘录' : excerpt ? '网页选区' : '当前页' })}>
          {chat.ready ? '引用到项目对话' : '新建对话并引用'}
        </button>
        <button className="rounded-lg bg-primary/10 px-3 py-2 text-primary" onClick={() => {
          setShowRoom(true)
          setShowSources(false)
          invite(n => n + 1)
        }}>邀请双人复核</button>
      </div>}
      {excerpt && !/[\r\n]/.test(excerpt) && !comparing && <p className="px-3 py-1 text-xs text-muted-foreground">
        确认提问后，本机记录选区摘要。重新选中相同文字后，可在资料对照里追溯答复 [1]。
      </p>}
      {excerpt && !preview && <blockquote className="max-h-24 overflow-auto whitespace-pre-wrap break-words px-3 py-1 text-sm">{excerpt}</blockquote>}
      {!chat && <>{preview && <div className="space-y-1 border-t border-border/40 bg-muted/30 px-3 py-2 text-xs">
        <p className="break-words">来源 · {preview.source}　接收方 · {preview.destination}</p>
        <p>确认后将发送你的问题、以下文字和本轮快照标识、版本、时间及范围。</p>
        <pre aria-label="待发送的网页文字" className="max-h-36 overflow-auto whitespace-pre-wrap break-words font-sans">{preview.text}</pre>
        <button type="button" disabled={busy} className="text-primary" onClick={() => setReview(null)}>取消发送</button>
      </div>}
      <form className="flex flex-wrap items-center gap-2 border-t border-border/40 px-3 py-2" onSubmit={event => { event.preventDefault(); void ask() }}>
        <span className="basis-full text-[11px] text-muted-foreground">本轮只读快照 · {modelId ?? '未选模型'} · {channelName ?? channelId ?? '未选渠道'}</span>
        <input aria-label={comparing ? '关于资料的问题' : '关于当前页的问题'} disabled={busy} value={question} onChange={event => setQuestion(event.target.value)}
          placeholder="例如：这里怎么算的？" className="h-8 min-w-48 flex-1 rounded-md bg-background px-2 text-xs outline-none ring-1 ring-border focus:ring-ring" />
        <button type="submit" disabled={busy} className="rounded-md bg-primary px-2.5 py-1.5 text-xs text-primary-foreground disabled:opacity-50">{preview ? '确认发送' : comparing ? '预览资料提问' : '提问当前页'}</button>
      </form></>}
    </>}
    <div className={!chat && session && (showSources || showRoom) ? 'grid min-w-0 grid-cols-1 gap-1 lg:grid-cols-[minmax(0,1fr)_minmax(20rem,40%)]' : ''}>
    <div ref={contentRef} aria-label="浏览器内容区域" className={`grid place-items-center bg-muted/20 text-sm text-muted-foreground ${chat && showSources ? 'h-60' : 'h-[560px] min-h-80'}`}>
      {!session && <p>浏览在独立内存分区中进行，关闭后释放标签视图。</p>}
      {session && !activeTab && <p>当前没有打开的标签。</p>}
    </div>
    {chat?.roomHost ? createPortal(roomPanel ?? <p className="gv-caption p-4" role="status">{error || '正在读取项目协同记录…'}</p>,chat.roomHost)
      : !chat && <div className={showRoom ? 'min-w-0' : 'hidden'}>{roomPanel}</div>}
    {session && <div className={showSources ? 'min-w-0' : 'hidden'}>
      <WorkbenchSources corrections={library?.corrections} refresh={refresh} key={session.sessionId} sessionId={session.sessionId} snapshot={comparing ? null : snapshot} busy={busy}
        onUse={result => { setSnapshot(result.snapshot); setExcerpt(result.text); setReview(null); setError(null) }}
        invalidate={removed => { if (comparing || (removed && removed === snapshot?.snapshotId)) { setSnapshot(null); setExcerpt(''); setReview(null) } }} />
    </div>}
    </div>
  </section>
}
