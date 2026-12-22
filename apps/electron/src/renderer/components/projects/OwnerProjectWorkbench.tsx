import { Archive, ArrowUpRight, GripVertical, LayoutGrid, List } from 'lucide-react'
import { atom, useAtom, useAtomValue } from 'jotai'
import type { OwnerWorkbenchBudget, OwnerWorkbenchDecision } from '@gravitas/shared'
import { ownerTodoScanAtom } from '@/atoms/project-atoms'
import { formatWorkbenchUsd, projectStatusLabels, type ProjectViewModel, type WorkbenchStatus } from './project-owner-workbench-model'

export type WorkbenchTab = 'todos' | 'runs' | 'changes' | 'owner' | 'chain' | 'pilot'
export type OpenWorkbenchProject = (projectId: string, tab?: WorkbenchTab, decision?: OwnerWorkbenchDecision) => void

const viewAtom = atom<'list' | 'card' | null>(null)
const filterAtom = atom<WorkbenchStatus | 'all'>('all')
const archiveAtom = atom(false)
const orderAtom = atom<'attention' | 'manual'>('attention')
const followUpDate = new Intl.DateTimeFormat(undefined, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZoneName: 'short' })
const buttonClass = 'rounded-md px-2.5 py-1.5 text-xs hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'

const statusColors: Partial<Record<WorkbenchStatus, string>> = {
  running: 'bg-primary/10 text-primary',
  decision: 'bg-amber-500/15 text-amber-800 dark:text-amber-300',
  blocked: 'bg-destructive/10 text-destructive',
  acceptance: 'bg-violet-500/15 text-violet-800 dark:text-violet-300',
  completed: 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300',
}
const statusFilters: ReadonlyArray<WorkbenchStatus | 'all'> = ['all', 'running', 'decision', 'blocked', 'acceptance', 'completed', 'planning', 'ready', 'waiting', 'paused', 'cancelled', 'unavailable']

function ProjectStatus({ status }: { status: WorkbenchStatus }) {
  return <span className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ${statusColors[status] ?? 'bg-muted text-muted-foreground'}`}>
    <span className="size-1.5 rounded-full bg-current" aria-hidden="true" />{projectStatusLabels[status]}
  </span>
}

function Budget({ budget }: { budget: OwnerWorkbenchBudget | undefined }) {
  if (!budget) return <span className="text-muted-foreground">—</span>
  return <span className="tabular-nums" title={`${formatWorkbenchUsd(budget.committedMicros)} / ${formatWorkbenchUsd(budget.limitMicros)}（含保留占额）`}>
    {Math.floor(budget.committedMicros * 100 / budget.limitMicros)}%
    <span className="ml-1 text-xs text-muted-foreground">{budget.scope === 'execution' ? '执行授权' : '预算占额'}</span>
  </span>
}

function activityText(value: string | undefined) {
  return value ? <span className="line-clamp-2 break-words" title={value}>{value}</span> : <span className="text-muted-foreground">—</span>
}

export function WorkbenchProjectRow({ row, layout, onOpen, onArchive, onDelete, drag }: {
  row: ProjectViewModel
  layout: 'list' | 'card'
  onOpen: OpenWorkbenchProject
  onArchive: () => void
  onDelete: () => void
  drag?: React.HTMLAttributes<HTMLButtonElement>
}) {
  const { project, status, objective, progress, current, next, blocker } = row
  const card = layout === 'card'
  const followUp = project.archivedAt == null && status !== 'completed' && status !== 'cancelled' ? row.snapshot?.followUp : undefined
  const followUpStatus = row.snapshot?.paused ? '已暂停'
    : followUp?.state === 'queued' ? (followUp.wake?.reason === 'execution_terminal' ? '运行已结束，待核对' : '已到期，待核对')
      : followUp?.waitsForExecution ? '等待运行结果' : '已安排核对'
  return <article aria-label={project.title} className={`group relative min-w-0 bg-card ${card ? 'rounded-xl p-4 shadow-sm ring-1 ring-border/60' : 'border-b border-border/60 px-3 py-3 last:border-b-0'}`}>
    <div className={card ? 'space-y-3' : 'grid items-start gap-3 sm:grid-cols-[minmax(9rem,1.25fr)_minmax(6rem,.65fr)_minmax(8rem,.75fr)_minmax(9rem,1.4fr)_auto]'}>
      <div className="flex min-w-0 items-start gap-1.5">
        {drag && <button type="button" {...drag} className="mt-0.5 cursor-grab touch-none text-muted-foreground" aria-label={`拖动排序 ${project.title}`}><GripVertical className="size-4" /></button>}
        <div className="min-w-0 flex-1">
          <h3 className="min-w-0 font-semibold"><button type="button" className="flex max-w-full items-center gap-1 text-left text-sm hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => onOpen(project.id)}><span className="truncate" title={project.title}>{project.title}</span><ArrowUpRight className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" /></button></h3>
          {objective && <p className="mt-1 line-clamp-2 text-xs text-muted-foreground" title={objective}>{objective}</p>}
          {row.updatedAt > 0 && <time className="mt-1 block text-[11px] text-muted-foreground">
            更新于 {new Date(row.updatedAt).toLocaleString(undefined, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZoneName: 'short' })}
          </time>}
        </div>
      </div>
      <div className="space-y-1">
        <ProjectStatus status={status} />
        {row.decisions.length > 0 && <p className="text-xs text-muted-foreground">{row.decisions.length} 项待你处理</p>}
      </div>
      <dl className={`text-xs ${card ? 'flex flex-wrap gap-x-5 gap-y-2' : 'space-y-1.5'}`}>
        <div className="flex flex-wrap items-center gap-x-1.5">
          <dt className="text-muted-foreground">任务</dt>
          <dd className="tabular-nums">{progress ? `${progress.completed}/${progress.total} · ${progress.percent}%` : '—'}</dd>
        </div>
        <div className="flex flex-wrap items-center gap-x-1.5">
          <dt className="sr-only">资源</dt><dd><Budget budget={row.snapshot?.budget} /></dd>
        </div>
      </dl>
      <dl className="space-y-1 text-xs">
        <div className="grid grid-cols-[2.5rem_minmax(0,1fr)] gap-1.5"><dt className="text-muted-foreground">当前</dt><dd>{activityText(current)}</dd></div>
        <div className="grid grid-cols-[2.5rem_minmax(0,1fr)] gap-1.5"><dt className="text-muted-foreground">下一步</dt><dd>{activityText(next)}</dd></div>
        {followUp && <div className="grid grid-cols-[2.5rem_minmax(0,1fr)] gap-1.5">
          <dt className="text-muted-foreground">跟进</dt>
          <dd>
            <button type="button" onClick={() => onOpen(project.id, 'owner', { id: followUp.id, title: followUp.check, taskId: followUp.taskId, target: { kind: 'followup', id: followUp.id } })}
              className="block w-full truncate text-left text-primary hover:underline" title={followUp.check}>
              {followUpStatus} · {followUp.check}
            </button>
            <span className="text-muted-foreground">最晚核对 <time dateTime={new Date(followUp.dueAt).toISOString()}>{followUpDate.format(followUp.dueAt)}</time></span>
          </dd>
        </div>}
        {blocker && <div className="grid grid-cols-[2.5rem_minmax(0,1fr)] gap-1.5 text-destructive"><dt>阻塞</dt><dd>{activityText(blocker)}</dd></div>}
      </dl>
      <div className={`flex flex-wrap items-center gap-1 ${card ? 'border-t border-border/60 pt-2' : 'sm:justify-end'}`}>
        <button type="button" onClick={() => onOpen(project.id, 'owner', row.notice ? { id: row.notice.messageId, title: row.notice.title, taskId: row.notice.taskId, target: row.notice.target } : undefined)} aria-label={`与 ${project.title} 的 Owner 对话`} className={`${buttonClass} text-primary`}>{row.notice && <span className="mr-1.5 inline-block size-1.5 rounded-full bg-current" aria-label={row.notice.title} />}Owner 对话</button>
        <details className="relative">
          <summary className={`${buttonClass} cursor-pointer list-none`} aria-label={`${project.title} 的项目操作`}>操作</summary>
          <div className="absolute right-0 z-10 min-w-24 rounded-lg border bg-popover p-1 shadow-md">
            <button type="button" onClick={event => { event.currentTarget.closest('details')?.removeAttribute('open'); onArchive() }} className={`${buttonClass} w-full text-left`} aria-label={`${project.archivedAt ? '恢复' : '归档'}项目 ${project.title}`}>{project.archivedAt ? '恢复' : '归档'}</button>
            <button type="button" onClick={onDelete} className={`${buttonClass} w-full text-left text-destructive`} aria-label={`删除项目 ${project.title}`}>删除</button>
          </div>
        </details>
      </div>
    </div>
    {row.errors.length > 0 && <p className="mt-2 line-clamp-2 text-xs text-destructive" title={row.errors.join(' · ')}>{row.errors.join(' · ')}</p>}
  </article>
}

export function OwnerProjectWorkbench({ rows, isLoading, onOpen, renderProjects }: {
  rows: ProjectViewModel[]
  isLoading: boolean
  onOpen: OpenWorkbenchProject
  renderProjects: (visible: ProjectViewModel[], layout: 'card' | 'list', sortable: boolean) => React.ReactNode
}): React.ReactElement {
  const [filter, setFilter] = useAtom(filterAtom)
  const [choice, setChoice] = useAtom(viewAtom)
  const [archived, setArchived] = useAtom(archiveAtom)
  const [order, setOrder] = useAtom(orderAtom)
  const scan = useAtomValue(ownerTodoScanAtom)
  const active = rows.filter(row => row.status !== 'archived')
  const historical = rows.filter(row => row.status === 'archived')
  const decisions = active.flatMap(row => row.decisions.map(decision => ({ row, decision })))
  const metrics = [
    { label: '执行中', status: 'running', count: active.filter(row => row.status === 'running').length },
    { label: '待你决策', status: 'decision', count: active.filter(row => row.decisions.length > 0).length },
    { label: '执行受阻', status: 'blocked', count: active.filter(row => row.status === 'blocked').length },
    { label: '已完成', status: 'completed', count: active.filter(row => row.status === 'completed').length },
  ] as const
  const budgets = active.flatMap(row => row.snapshot?.budget?.scope === 'project' ? [row.snapshot.budget] : [])
  const executionBudgets = active.flatMap(row => row.snapshot?.budget?.scope === 'execution' ? [row.snapshot.budget] : [])
  const budgetText = (items: typeof budgets) => formatWorkbenchUsd(items.reduce((sum, budget) => sum + budget.committedMicros, 0))
  const statusUnavailable = active.filter(row => row.status === 'loading' || row.status === 'unavailable' || row.errors.length > 0).length
  const visible = archived ? historical : active.filter(row => filter === 'all' || (filter === 'decision' ? row.decisions.length > 0 : row.status === filter))
  if (order === 'attention' && !archived) {
    visible.sort((left, right) => Number(right.decisions.length > 0) - Number(left.decisions.length > 0)
      || Number(right.status === 'blocked') - Number(left.status === 'blocked'))
  }
  const layout = choice ?? (active.length > 4 ? 'list' : 'card')

  return <>
    <section aria-label="项目组合概览" className="space-y-2.5">
      <div className="flex min-h-8 flex-wrap items-baseline gap-x-3 gap-y-1 pr-24">
        <h2 className="text-base font-semibold">项目组合概览</h2><span className="text-xs text-muted-foreground">{isLoading ? '正在加载项目…' : `${active.length} 个项目`}</span>
        {statusUnavailable > 0 && <span className="text-xs text-muted-foreground">{statusUnavailable} 个项目的部分状态待读取或核对</span>}
      </div>
      <div className="grid grid-cols-2 gap-2 md:grid-cols-5">
        {metrics.map(metric => <button key={metric.status} type="button" onClick={() => { setArchived(false); setFilter(metric.status) }}
          aria-pressed={!archived && filter === metric.status} className="rounded-xl bg-card px-3 py-2.5 text-left shadow-sm ring-1 ring-border/60 hover:bg-muted/50 aria-pressed:ring-primary">
          <span className="block text-xs text-muted-foreground">{metric.label}</span>
          <span className="mt-0.5 block text-2xl font-semibold tabular-nums">{isLoading || (statusUnavailable > 0 && metric.count === 0) ? '—' : metric.count}</span>
        </button>)}
        <div className="col-span-2 rounded-xl bg-card px-3 py-2.5 shadow-sm ring-1 ring-border/60 md:col-span-1">
          <div className="text-xs text-muted-foreground">{budgets.length || !executionBudgets.length ? '项目预算占额' : '执行授权占额'}</div>
          <div className="mt-0.5 text-lg font-semibold tabular-nums">{budgets.length ? budgetText(budgets) : executionBudgets.length ? budgetText(executionBudgets) : '—'}</div>
          {(budgets.length > 0 || executionBudgets.length > 0) && <div className="text-xs text-muted-foreground">覆盖 {budgets.length || executionBudgets.length} 个项目
            {budgets.length > 0 && executionBudgets.length > 0 && <span className="block">另有执行授权 {budgetText(executionBudgets)}（{executionBudgets.length} 个）</span>}
          </div>}
        </div>
      </div>
    </section>

    <section aria-label="需要你决策" className="rounded-xl bg-card px-4 py-3 shadow-sm ring-1 ring-border/60">
      <div className="flex items-center justify-between gap-2"><h2 className="text-sm font-semibold">需要你决策</h2><span className="text-xs text-muted-foreground">{decisions.length} 项</span></div>
      {decisions.length ? <ul className="mt-1 max-h-52 divide-y divide-border/60 overflow-auto">
        {decisions.map(({ row, decision }) => <li key={`${row.project.id}:${decision.id}`}>
          <button type="button" className="flex w-full items-baseline justify-between gap-3 rounded px-1 py-2 text-left text-sm hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => onOpen(row.project.id, decision.destination === 'deliveries' ? 'chain' : 'owner', decision)}>
            <span className="min-w-0"><span className="font-medium">{row.project.title}</span><span className="ml-2 text-muted-foreground">{decision.title}</span></span>
            <span className="shrink-0 text-xs text-primary">查看</span>
          </button>
        </li>)}
      </ul> : <p className="mt-1 text-xs text-muted-foreground">{isLoading || statusUnavailable > 0 ? '已读取的项目暂无待决策事项' : '暂无待决策事项'}</p>}
    </section>

    <section aria-label="我的项目" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold">{archived ? '已归档项目' : '我的项目'} <span className="text-sm font-normal text-muted-foreground">{visible.length}</span></h2>
        <div className="flex flex-wrap items-center gap-1.5">
          {!archived && <>
            <select aria-label="项目状态筛选" value={filter} onChange={event => setFilter(event.target.value as typeof filter)} className="rounded-md border bg-background p-1.5 text-xs">
              {statusFilters.map(status => <option key={status} value={status}>{status === 'all' ? '全部状态' : projectStatusLabels[status]}</option>)}
            </select>
            <select aria-label="项目排序" value={order} onChange={event => setOrder(event.target.value as typeof order)} className="rounded-md border bg-background p-1.5 text-xs">
              <option value="attention">待处理优先</option><option value="manual">手动顺序</option>
            </select>
          </>}
          <div className="flex rounded-md bg-muted/60 p-0.5" role="group" aria-label="项目视图">
            <button type="button" className={`${buttonClass} aria-pressed:bg-background`} onClick={() => setChoice('list')} aria-pressed={layout === 'list'} aria-label="紧凑列表"><List className="size-4" aria-hidden="true" /></button>
            <button type="button" className={`${buttonClass} aria-pressed:bg-background`} onClick={() => setChoice('card')} aria-pressed={layout === 'card'} aria-label="卡片视图"><LayoutGrid className="size-4" aria-hidden="true" /></button>
          </div>
          <button type="button" aria-pressed={archived} onClick={() => setArchived(!archived)} className={`inline-flex items-center gap-1.5 border ${buttonClass}`}><Archive className="size-3.5" aria-hidden="true" />{archived ? '返回活跃项目' : `已归档（${historical.length}）`}</button>
        </div>
      </div>
      {scan.error && <p role="alert" className="text-xs text-destructive">任务梳理读取失败：{scan.error}</p>}
      {isLoading ? <p role="status" className="rounded-xl bg-muted/40 p-6 text-sm text-muted-foreground">正在读取项目…</p>
        : visible.length ? renderProjects(visible, layout, order === 'manual' && !archived && filter === 'all')
          : <p className="rounded-xl bg-muted/40 p-6 text-sm text-muted-foreground">{archived ? '没有归档项目' : filter === 'all' ? '暂无项目' : '没有符合此状态的项目'}</p>}
    </section>
  </>
}
