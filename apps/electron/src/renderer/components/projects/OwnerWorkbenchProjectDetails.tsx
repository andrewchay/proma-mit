import type { OwnerWorkbenchDecision, OwnerWorkbenchRun, OwnerWorkbenchTask } from '@gravitas/shared'
import { OwnerTodoScanPanel } from './OwnerTodoScanPanel'
import { projectStatusLabels, type ProjectViewModel } from './project-owner-workbench-model'

const runLabels: Record<OwnerWorkbenchRun['state'], string> = {
  queued: '已排队', running: '运行中', completed: '已结束', failed: '失败', stale: '待核对', cancelled: '已取消',
}

function TaskGroup({ title, tasks, onOpen }: { title: string; tasks: OwnerWorkbenchTask[]; onOpen: (taskId: string, executionParentId?: string) => void }) {
  if (!tasks.length) return null
  return <section className="space-y-1.5">
    <h3 className="text-sm font-semibold">{title} <span className="text-xs font-normal text-muted-foreground">{tasks.length}</span></h3>
    <ul className="divide-y divide-border/60 rounded-lg bg-card px-3 shadow-sm ring-1 ring-border/60">
      {tasks.map(task => <li key={task.id} className="py-2">
        <button type="button" className="w-full text-left text-sm hover:text-primary" onClick={() => onOpen(task.id, task.executionSubTask ? task.parentId : undefined)}>
          <span className="font-medium">{task.title}</span>
          <span className="ml-2 text-xs text-muted-foreground">{[task.statusLabel, task.assignee].filter(Boolean).join(' · ')}</span>
        </button>
        {task.blocker && <p className="mt-1 text-xs text-destructive">{task.blocker}</p>}
      </li>)}
    </ul>
  </section>
}

export function OwnerWorkbenchProjectDetails({ row, tab, onTask, onDecision }: {
  row?: ProjectViewModel
  tab: 'todos' | 'runs' | 'changes'
  onTask: (taskId: string, executionParentId?: string) => void
  onDecision: (decision: OwnerWorkbenchDecision) => void
}) {
  if (!row || row.status === 'loading') return <p role="status" className="text-sm text-muted-foreground">正在读取项目详情…</p>
  const snapshot = row.snapshot
  const openTasks = snapshot?.tasks?.filter(task => task.state !== 'completed' && task.state !== 'cancelled')
  return <div className="space-y-4">
    <div className="rounded-lg bg-muted/40 px-3 py-2 text-sm">
      <strong>{projectStatusLabels[row.status]}</strong>
      {row.updatedAt > 0 && <span className="ml-2 text-xs text-muted-foreground">更新于 {new Date(row.updatedAt).toLocaleString()}</span>}
      {row.objective && <p className="mt-1 text-muted-foreground">{row.objective}</p>}
      {row.blocker && <p className="mt-1 text-destructive">{row.blocker}</p>}
      {!row.blocker && snapshot?.schedule?.reason && <p className="mt-1 text-muted-foreground">{snapshot.schedule.reason}</p>}
    </div>
    {row.errors.map(error => <p key={error} className="text-sm text-destructive">{error}</p>)}
    {tab === 'todos' && <>
      {row.decisions.length > 0 && <section>
        <h3 className="text-sm font-semibold">需要你决策</h3>
        <ul className="mt-1 space-y-1 text-sm">{row.decisions.map(item => <li key={item.id}>
          <button type="button" onClick={() => onDecision(item)} className="text-primary hover:underline">{item.title}</button>
        </li>)}</ul>
      </section>}
      {openTasks?.length === 0 && <p className="text-sm text-muted-foreground">暂无未完成任务。</p>}
      {openTasks && <>
        <TaskGroup title="Owner 执行待办" tasks={openTasks.filter(task => task.responsibility === 'owner')} onOpen={onTask} />
        <TaskGroup title="人员待办" tasks={openTasks.filter(task => task.responsibility === 'human')} onOpen={onTask} />
        <TaskGroup title="未分配任务" tasks={openTasks.filter(task => task.responsibility === 'unassigned')} onOpen={onTask} />
      </>}
      {!row.project.archivedAt && <details className="rounded-lg bg-muted/30">
        <summary className="cursor-pointer px-3 py-2 text-sm font-medium">查看任务安排建议</summary>
        <OwnerTodoScanPanel projectId={row.project.id} onOpenTask={(_projectId, taskId) => onTask(taskId)} />
      </details>}
    </>}
    {tab === 'runs' && snapshot?.runs && (snapshot.runs.length ? <ol className="divide-y divide-border/60 rounded-lg bg-card px-3 shadow-sm ring-1 ring-border/60">
      {snapshot.runs.map(run => <li key={run.id} className="py-2 text-sm">
        <div className="flex items-start justify-between gap-2"><span className="font-medium">{run.title}</span><span className="shrink-0 text-xs text-muted-foreground">{runLabels[run.state]}</span></div>
        <time className="text-xs text-muted-foreground">{new Date(run.updatedAt).toLocaleString()}</time>
        {run.error && <p className="mt-1 break-words text-xs text-destructive">{run.error}</p>}
      </li>)}
    </ol> : <p className="text-sm text-muted-foreground">暂无执行记录。</p>)}
    {tab === 'changes' && snapshot && (snapshot.planChanges.length ? <ol className="divide-y divide-border/60 rounded-lg bg-card px-3 shadow-sm ring-1 ring-border/60">
      {snapshot.planChanges.map((plan, index) => <li key={`${plan.version}:${index}`} className="py-2 text-sm">
        <strong>方案 v{plan.version} · {plan.state === 'confirmed' ? '已确认' : plan.state === 'proposed' ? '提案' : '已过时'}</strong>
        <p className="mt-1 text-muted-foreground">{plan.reason}</p>
        <time className="text-xs text-muted-foreground">{new Date(plan.createdAt).toLocaleString()}</time>
      </li>)}
    </ol> : <p className="text-sm text-muted-foreground">暂无方案变更记录。</p>)}
  </div>
}
