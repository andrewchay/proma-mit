import { Bot, ChartNoAxesCombined, FileText } from 'lucide-react'
import { useSetAtom } from 'jotai'
import { activeViewAtom, enterStudioAtom } from '@/atoms/active-view'
import { ownerConversationNavigationAtom } from '@/atoms/project-owner-management-atoms'
import { type ProjectViewModel, projectStatusLabels } from '../projects/project-owner-workbench-model'
import { ConfigPage, ConfigRow } from './StudioConfig'

interface ProjectsProps {
  projects: ProjectViewModel[]
  loading: boolean
  failed: boolean
  refresh: () => void
  recentWork?: RecentWorkAction
}

export interface RecentWorkAction {
  projectId: string
  title: string
  opening: boolean
  open: () => void
}

function ProjectPanel({ row, duplicate, recentWork }: { row: ProjectViewModel; duplicate: boolean; recentWork?: RecentWorkAction }) {
  const enter = useSetAtom(enterStudioAtom)
  const { project, snapshot, status, current, objective, next, progress } = row
  const open = (page: 'bindings' | 'owner' | 'overview' | 'tasks') => enter(project.id, page)
  const tasks = progress ? `已完成 ${progress.completed} / ${progress.total} 项任务`
    : snapshot?.tasks?.length === 0 ? '0 项任务' : '查看任务和交付记录'
  return <section className="gv-panel" aria-label={project.title} data-project-id={project.id}>
    <div className="flex items-center gap-2 flex-wrap">
      <h2 className="flex-1 min-w-0">{project.title}</h2>
      {duplicate && <small className="gv-optional">{project.description || project.id}</small>}
      <button className="gv-button gv-link" onClick={() => open('bindings')}>项目设置</button>
    </div>
    <ConfigRow icon={<span className="gv-tile"><Bot size={17}/></span>}
      name={current || objective || '项目 Owner'} detail={[projectStatusLabels[status], next].filter(Boolean).join(' · ')}>
      <button className="gv-button gv-primary" onClick={() => open('owner')}>打开 Owner</button>
    </ConfigRow>
    <ConfigRow icon={<span className="gv-tile"><ChartNoAxesCombined size={17}/></span>}
      name="项目工作台" detail={project.description || '项目资料、成员与对话'}>
      {recentWork && <button className="gv-button gv-link" disabled={recentWork.opening} title={recentWork.title}
        onClick={recentWork.open}>打开上次 Work</button>}
      <button className="gv-button gv-outline" onClick={() => open('overview')}>继续工作</button>
    </ConfigRow>
    <ConfigRow icon={<span className="gv-tile"><FileText size={17}/></span>} name="任务与成果" detail={tasks}>
      <button className="gv-button gv-link" onClick={() => open('tasks')}>查看</button>
    </ConfigRow>
  </section>
}

export function StudioProjects({ projects, loading, failed, refresh, recentWork }: ProjectsProps) {
  const navigate = useSetAtom(activeViewAtom)
  const owner = useSetAtom(ownerConversationNavigationAtom)
  const manage = () => { owner(null); navigate('projects') }
  const counts = new Map<string, number>()
  for (const { project } of projects) counts.set(project.title, (counts.get(project.title) ?? 0) + 1)
  return <ConfigPage path="Gravitas　 /　 个人空间" title="项目" subtitle={<>
    进入项目后，资料、对话、成员和历史都限定在当前项目。
    <button className="ml-3 font-medium text-primary hover:underline" onClick={manage}>项目管理与新建</button>
  </>}>
    {failed && <p role="alert">项目列表读取失败。<button className="gv-button gv-link" onClick={refresh}>重新读取</button></p>}
    {!failed && !projects.length && <p role="status" className="gv-call">{loading ? '正在读取项目…' : '还没有项目。可在项目管理中创建或恢复项目。'}</p>}
    <div className="grid gap-4">
      {projects.map(row => <ProjectPanel key={row.project.id} row={row} duplicate={(counts.get(row.project.title) ?? 0) > 1}
        recentWork={recentWork?.projectId===row.project.id ? recentWork : undefined}/>)}
    </div>
  </ConfigPage>
}
