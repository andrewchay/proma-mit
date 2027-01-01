import { projectConversationAtom } from '@/atoms/project-conversation'
import { useEffect, useMemo, type ReactNode } from 'react'
import { atom, useAtom, useAtomValue, useSetAtom } from 'jotai'
import { activeViewAtom, homePageAtom, resumeProjectSessionAtom, type ActiveView } from '@/atoms/active-view'
import { enabledDevModulesAtom, isViewVisible, resolveVisibleView } from '@/atoms/dev-gate'
import { WORK_MODULE_REGISTRY } from '@/atoms/work-module-registry'
import { SessionToolsButton, StudioBar } from './StudioFrame'
import { HomeRail } from './StudioHome'
import { refreshWorkbenchProjectsAtom, workbenchProjectsAtom } from './workbench-sources'

const titles: Partial<Record<ActiveView, string>> = {
  conversations: '对话', settings: '设置与账户', workflow: '工作流',
  proactive: '主动任务', calendar: '日程与自动化', capabilities: '应用与能力',
  'workspace-config': '工作空间配置',
}
const currentPages: Partial<Record<ActiveView, string>> = {
  conversations: 'talk', settings: 'prefs', calendar: 'agenda', capabilities: 'catalog',
}

/** 深链、已有会话与领域模块共用导航。模块内部保持原有生命周期。 */
export function StudioSurface({ children }: { children: ReactNode }) {
  const modules = useAtomValue(enabledDevModulesAtom)
  const view = resolveVisibleView(useAtomValue(activeViewAtom), modules)
  const page = useSetAtom(homePageAtom)
  const projects = useAtomValue(workbenchProjectsAtom)
  const target = useAtomValue(projectConversationAtom)
  const resume = useSetAtom(resumeProjectSessionAtom)
  const project = target ? {
    name: projects.data.find(row => row.id === target.projectId)?.title || '项目对话',
    open: () => resume(target),
  } : undefined
  const refresh = useSetAtom(refreshWorkbenchProjectsAtom)
  const [menu, toggle] = useAtom(useMemo(() => atom(false), []))
  const title = titles[view] ?? WORK_MODULE_REGISTRY.find(row => row.id === view)?.label ?? '工作台'
  const home = () => page(null)
  useEffect(() => {
    void refresh()
    return window.electronAPI.paa?.project?.onProjectActivityChanged?.(() => { void refresh() })
  }, [refresh])
  useEffect(() => { toggle(false) }, [view, toggle])
  return <div className="gv-shell relative">
    <StudioBar project={project} title={target ? '完整对话' : title} home={home} menu={() => toggle(!menu)}><SessionToolsButton/></StudioBar>
    <div className="gv-home">
      {menu && <button aria-label="关闭导航" className="gv-veil" onClick={() => toggle(false)}/>}
      <HomeRail current={target ? 'projects' : currentPages[view] ?? view} home={home} hub={page} open={menu}
        close={() => toggle(false)} projects={projects.data} knowledge={isViewVisible('knowledge', modules)}/>
      <div className="flex min-h-0 min-w-0 overflow-hidden titlebar-no-drag">{children}</div>
    </div>
  </div>
}
