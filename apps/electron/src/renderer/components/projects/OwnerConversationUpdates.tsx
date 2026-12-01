import { useAtomValue } from 'jotai'
import { ownerConversationNoticesAtom, ownerManagementEditorsAtom } from '../../atoms/project-owner-management-atoms'

const promptTitles = [
  ['owner-budget:', '确认是否继续使用项目预算'],
  ['owner-tool-wait:', '决定受阻任务的执行方式'],
  ['owner-delivery-scope:', '确认新的交付范围'],
] as const

/** 汇总当前决策及最近更新，不在跨项目入口展示对话正文。 */
export function OwnerConversationUpdates({ projects, onOpen }: {
  projects: ReadonlyArray<{ id: string; title: string }>
  onOpen: (projectId: string, taskId?: string) => void
}): React.ReactElement | null {
  const notices = useAtomValue(ownerConversationNoticesAtom)
  const editors = useAtomValue(ownerManagementEditorsAtom)
  const pending = projects.flatMap(project => {
    const view = editors.get(project.id)?.view
    if (view?.manager?.status !== 'active') return []
    const requestIds = new Set([...(view.budgetCheckpointMessageIds ?? []), ...(view.sourcePromptMessageIds ?? []), ...(view.toolPromptMessageIds ?? []), ...(view.scopePromptMessageIds ?? [])])
    const requests = view.messages.filter(message => requestIds.has(message.id)).map(message => ({
      id: message.id, taskId: message.taskId,
      title: promptTitles.find(([prefix]) => message.eventId.startsWith(prefix))?.[1] ?? '补充受阻任务所需的原文',
    }))
    const changes = (view.changes ?? []).filter(change => change.state === 'pending').map(change => ({
      id: change.id, taskId: change.taskId, title: '审阅项目变更',
    }))
    const questions = view.questions.filter(question => question.state === 'open').map(question => ({
      id: question.id, taskId: question.taskId, title: '回答 Owner 的问题',
    }))
    const approvals = (view.actionRequests ?? []).map(request => ({ id: request.requestId, taskId: request.taskId, title: '审阅员工操作' }))
    return [...requests, ...changes, ...questions, ...approvals].map(item => ({ project, ...item }))
  })
  const updates = projects.flatMap(project => {
    const notice = notices.get(project.id)
    return notice ? [{ project, notice }] : []
  }).sort((a, b) => b.notice.createdAt - a.notice.createdAt)
  if (!updates.length && !pending.length) return null
  return <>
    {pending.length > 0 && <section aria-label="待你决定" className="mb-6 space-y-2">
      <h2 className="text-sm font-medium">待你决定</h2>
      {pending.map(item => <button key={`${item.project.id}:${item.id}`} type="button"
        className="flex w-full items-center justify-between gap-3 rounded-xl bg-muted/50 px-4 py-3 text-left text-sm shadow-sm hover:bg-muted"
        onClick={() => onOpen(item.project.id, item.taskId)}>
        <span className="min-w-0 truncate">{item.project.title}</span>
        <span className="shrink-0 text-primary">{item.title}</span>
      </button>)}
    </section>}
    {updates.length > 0 && <section aria-label="Owner 对话更新" className="mb-6 space-y-2">
      <h2 className="text-sm font-medium">Owner 对话更新</h2>
      {updates.map(({ project, notice }) => <button key={project.id} type="button"
        onClick={() => onOpen(project.id, notice.taskId)}
        className="flex w-full items-center gap-3 rounded-xl bg-muted/50 px-4 py-3 text-left shadow-sm transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <span className="h-2 w-2 shrink-0 rounded-full bg-primary" aria-hidden="true" />
        <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{project.title}</span><span className="block text-xs text-muted-foreground">{notice.title}</span></span>
        <span className="shrink-0 text-xs text-primary">打开对话</span>
      </button>)}
    </section>}
  </>
}
