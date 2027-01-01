import { useRef, type ReactNode } from 'react'
import { useSetAtom } from 'jotai'
import { ownerConversationNavigationAtom } from '@/atoms/project-owner-management-atoms'
import { homePageAtom, sessionToolsOpenAtom } from '@/atoms/active-view'
import { PanelLeft, BookOpen, History, Menu, X } from 'lucide-react'
import './studio.css'

export function SessionToolsButton() {
  const show = useSetAtom(sessionToolsOpenAtom)
  return <button className="gv-button gv-outline" onClick={() => show(true)}>
    <PanelLeft size={15}/>会话与工具
  </button>
}

export function useOpenProjects() {
  const navigateOwner = useSetAtom(ownerConversationNavigationAtom)
  const home = useSetAtom(homePageAtom)
  return () => {
    navigateOwner(null)
    home('projects')
  }
}

interface Props {
  scopeLabel?: string
  project?: { name?: string; open: () => void }
  title: string
  home: () => void
  refresh?: () => void
  menu?: () => void
  children?: ReactNode
}

export function StudioBar({ scopeLabel, project, title, home, refresh, menu, children }: Props) {
  const openProjects = useOpenProjects()
  const guide = useRef<HTMLDialogElement>(null)
  return <header className="gv-bar titlebar-drag-region">
    {menu && <button className="gv-button gv-menu" aria-label="导航菜单" onClick={menu}><Menu size={18}/></button>}
    <button className="gv-brand" onClick={home} aria-label="Gravitas 首页">
      <svg width="26" height="26" viewBox="0 0 30 30" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden>
        <circle cx="15" cy="15" r="12"/><ellipse cx="15" cy="15" rx="6.5" ry="12" transform="rotate(38 15 15)"/>
        <path d="M2 18Q5 23 15 15T28 12"/><circle cx="15" cy="15" r="2" fill="currentColor"/>
      </svg><strong>Gravitas</strong><span>2.0</span>
    </button>
    <span className="gv-divider"/>
    {project ? <nav className="gv-crumbs" aria-label="项目路径">
      <button type="button" className="gv-button" title="全部项目" onClick={openProjects}>项目</button>
      {project.name && <>
        <span aria-hidden>/</span>
        <button type="button" className="gv-button gv-project-link" title={project.name} onClick={project.open}>
          <b className="truncate">{project.name}</b>
        </button>
      </>}
      <span aria-hidden>/</span>
      <strong className="shrink-0" aria-current="page">{title}</strong>
    </nav> : <strong className="shrink-0">{title}</strong>}
    <div className="flex-1"/>
    {children}
    <span className="gv-pill gv-optional">{scopeLabel ?? (project ? '当前项目' : '个人空间')}</span>
    <button className="gv-button gv-guide" onClick={() => guide.current?.showModal()}><BookOpen size={16}/>体验向导</button>
    {refresh && <button className="gv-button" aria-label="刷新当前页面" title="刷新当前页面" onClick={refresh}><History size={17}/></button>}
    <dialog ref={guide} className="gv-dialog titlebar-no-drag">
      <button aria-label="关闭向导" className="gv-button float-right" onClick={() => guide.current?.close()}><X size={16}/></button>
      <h2>从项目开始工作</h2>
      <p>在首页选择项目，打开工作台。项目有多个执行环境时，先选择本次使用的环境。</p>
      <p>在右侧开始提问或继续会话。打开资料后，明确引用需要分析的内容，再发送给 Agent。</p>
      <p>通过网页与协同邀请两位成员独立核对。在 Owner 跟进中查看进度，在任务与成果中验收指定版本。</p>
    </dialog>
  </header>
}
