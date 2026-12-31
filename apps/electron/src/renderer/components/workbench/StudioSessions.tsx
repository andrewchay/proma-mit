import { displayConversationTitle } from '../../../types/conversation-title'
import { recentSessionFirst } from '../projects/project-sessions'
import { useEffect, useMemo, type ReactNode } from 'react'
import { atom, useAtom, useAtomValue, useSetAtom } from 'jotai'
import { ArrowLeft, Archive, ChevronRight, Folder, MessageSquare, Plus, Search, Settings2, StickyNote, Wrench, X } from 'lucide-react'
import { enterStudioAtom, homePageAtom, resumeProjectSessionAtom, sessionToolsOpenAtom } from '@/atoms/active-view'
import { agentSessionsAtom, agentWorkspacesAtom, agentRunningSessionIdsAtom } from '@/atoms/agent-atoms'
import { conversationsAtom } from '@/atoms/chat-atoms'
import { draftSessionIdsAtom } from '@/atoms/draft-session-atoms'
import { isProjectConversation } from '../../../types/project-archive'
import { studioModuleAtom } from './StudioDomains'
import { readWorkbenchProjects } from './workbench-model'

interface Props {
  width?: number
  mac: boolean
  newChat: () => void
  chat: (id: string, title: string) => void
  agent: (id: string, title: string) => void
  note: () => void
  manage: (archive: boolean) => void
  search: () => void
}

type Projects = ReturnType<typeof readWorkbenchProjects>
const rowStyle = 'flex w-full min-w-0 items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] hover:bg-[var(--gv-hover)] focus-visible:ring-2 focus-visible:ring-primary'
const heading = 'mt-4 mb-1 px-2 text-xs font-medium text-[var(--gv-muted)]'
const recent = (a: { updatedAt: number }, b: { updatedAt: number }) => b.updatedAt - a.updatedAt

/** 抽屉只读取标题和归属。完整内容由目标工作台核验后加载。 */
export function StudioSessions({ width, mac, newChat, chat, agent, note, manage, search }: Props) {
  const enter = useSetAtom(enterStudioAtom)
  const resume = useSetAtom(resumeProjectSessionAtom)
  const module = useSetAtom(studioModuleAtom)
  const home = useSetAtom(homePageAtom)
  const spaces = useAtomValue(agentWorkspacesAtom)
  const sessions = useAtomValue(agentSessionsAtom)
  const chats = useAtomValue(conversationsAtom)
  const running = useAtomValue(agentRunningSessionIdsAtom)
  const drafts = useAtomValue(draftSessionIdsAtom)
  const [query, filter] = useAtom(useMemo(() => atom(''), []))
  const [projects, load] = useAtom(useMemo(() => atom<Projects | null | undefined>(undefined), []))
  useEffect(() => {
    let live = true
    window.electronAPI.paa.project.listProjects(false).then(rows => {
      if (live) load(readWorkbenchProjects(rows))
    }).catch(() => { if (live) load(null) })
    return () => { live = false }
  }, [load])
  const term = query.trim().toLocaleLowerCase()
  const matches = (text: string) => text.toLocaleLowerCase().includes(term)
  const spaceNames = new Map(spaces.map(space => [space.id, space.name]))
  const rows = sessions.filter(s => !s.archived && !drafts.has(s.id) && !s.parentSessionId && !s.sourceAutomationId &&
    !s.sourceDelegationId && !s.ownerReadOnly && !s.ownerHandoff && !s.ownerPlanningProjectId).sort(recentSessionFirst)
  const grouped = new Map<string, typeof rows>()
  for (const session of rows) {
    const { projectId, workspaceId } = session
    if (!workspaceId || !projectId || !isProjectConversation(session, { projectId, workspaceId })) continue
    const group = grouped.get(projectId) ?? []
    group.push(session)
    grouped.set(projectId, group)
  }
  const groups = (projects ?? []).map(p => {
    const items = (grouped.get(p.id) ?? []).filter(s => matches(p.title) || matches(s.title) || matches(spaceNames.get(s.workspaceId!) ?? ''))
    return { ...p, items, updatedAt: items[0]?.updatedAt ?? p.updatedAt }
  }).filter(p => p.items.length || matches(p.title)).sort(recent)
  const standalone = rows.filter(s => !s.projectId && (matches(s.title) || matches(spaceNames.get(s.workspaceId ?? '') ?? '')))
  const personal = chats.filter(c => !c.archived && !drafts.has(c.id) && matches(c.title)).sort(recent)
  const limit = term ? Infinity : 6
  return <StudioDrawer width={width} mac={mac}>
    <div className="flex items-center gap-2 px-3">
      <label className="flex min-w-0 flex-1 items-center gap-2 rounded-lg bg-[var(--gv-bg)] px-3 py-2">
        <Search size={15}/><input className="min-w-0 flex-1 text-sm outline-none" aria-label="筛选项目与会话" placeholder="搜索项目或会话"
          value={query} onChange={e => filter(e.target.value)}/>
      </label>
      <button className="gv-button gv-primary" style={{ width: 'auto', padding: '7px 10px' }} aria-label="新建个人对话" onClick={newChat}><Plus size={15}/>新对话</button>
    </div>
    <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-4">
      <h3 className={heading}>项目工作</h3>
      {projects === undefined && <p role="status">正在读取项目…</p>}
      {projects === null && <p role="alert">项目暂不可用，请重新打开。</p>}
      {groups.map(project => <section key={project.id} className="mb-2" data-session-project={project.id}>
        <button className={rowStyle + ' font-medium'} onClick={() => { module(null); enter(project.id) }}>
          <Folder size={15} className="text-[var(--gv-green)]"/><span className="min-w-0 flex-1 truncate">{project.title}</span><ChevronRight size={14}/>
        </button>
        {project.items.slice(0, term ? undefined : 1).map(s => <button key={s.id} data-resume-session={s.id}
          className={rowStyle + ' bg-[var(--gv-bg)]'} title={displayConversationTitle(s.title)}
          onClick={() => { module(null); resume({ projectId: project.id, workspaceId: s.workspaceId!, sessionId: s.id }) }}>
          <span className="shrink-0 text-xs text-[var(--gv-green)]">{running.has(s.id) ? '执行中' : '继续'}</span>
          <span className="truncate">{displayConversationTitle(s.title)}</span>
        </button>)}
      </section>)}
      {!groups.length && projects && <p className="px-2 text-sm">没有匹配的项目</p>}
      <button className={rowStyle} onClick={() => home('projects')}>全部项目与新建<ChevronRight size={14}/></button>
      {!!standalone.length && <h3 className={heading}>独立工作空间会话</h3>}
      {standalone.slice(0, limit).map(s => <button key={s.id} className={rowStyle} onClick={() => agent(s.id, s.title)}>
        <span className="truncate">{spaceNames.get(s.workspaceId ?? '') ?? '独立会话'} · {displayConversationTitle(s.title)}</span>
      </button>)}
      {!!personal.length && <h3 className={heading}>个人对话</h3>}
      {personal.slice(0, limit).map(c => <button key={c.id} className={rowStyle} onClick={() => chat(c.id, c.title)}>
        <MessageSquare size={14}/><span className="truncate">{displayConversationTitle(c.title)}</span>
      </button>)}
    </div>
    <footer className="grid shrink-0 grid-cols-2 gap-1 border-t p-3">
      <button className={rowStyle} onClick={search}><Search size={15}/>全文搜索</button>
      <button className={rowStyle} onClick={note}><StickyNote size={15}/>便签</button>
      <button className={rowStyle} onClick={() => manage(true)}><Archive size={15}/>已归档</button>
      <button className={rowStyle} aria-label="设置与账户入口" onClick={() => home('prefs')}><Settings2 size={15}/>设置与账户</button>
      <button className={rowStyle + ' col-span-2'} onClick={() => manage(false)}><Wrench size={15}/>工作空间与会话管理</button>
    </footer>
  </StudioDrawer>
}

interface DrawerProps {
  width?: number
  mac: boolean
  back?: () => void
  children: ReactNode
}

export function StudioDrawer({ width, mac, back, children }: DrawerProps) {
  const close = useSetAtom(sessionToolsOpenAtom)
  return <aside aria-label={back ? '工作空间与会话管理' : '会话与项目'} className="gv-shell shadow-xl" style={{ width: width ?? 320, maxWidth: '100vw', minWidth: 'min(300px, 100vw)' }}>
    <div className={'titlebar-drag-region shrink-0 ' + (mac ? 'h-10' : 'h-3')}/>
    <div className="flex items-center gap-2 px-4 pb-3">
      {back ? <button className="gv-button" title="返回会话与项目" aria-label="返回会话与项目" onClick={back}><ArrowLeft size={17}/></button>
        : <span className="gv-tile"><Folder size={17}/></span>}
      <strong className="min-w-0 flex-1 truncate">{back ? '工作空间与会话管理' : '会话与工具'}</strong>
      <button className="gv-button" aria-label="收起会话与工具" onClick={() => close(false)}><X size={16}/></button>
    </div>
    {children}
  </aside>
}
