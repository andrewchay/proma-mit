import * as React from 'react'
import type { WorkspaceCollaborationBranch, WorkspaceCollaborationRun } from '@gravitas/shared'
import { useOpenSession } from '@/hooks/useOpenSession'

const branchStatus: Record<WorkspaceCollaborationBranch['status'], { label: string; tone: string }> = {
  running: { label: '执行中', tone: 'text-primary' },
  blocked: { label: '等待处理', tone: 'text-amber-700 dark:text-amber-300' },
  completed: { label: '已完成', tone: 'text-emerald-700 dark:text-emerald-300' },
  failed: { label: '失败', tone: 'text-destructive' },
  cancelled: { label: '已取消', tone: 'text-muted-foreground' },
  interrupted: { label: '已中断', tone: 'text-muted-foreground' },
}

export function WorkspaceCollaborationRuns({ projectId, workspaceId }: {
  projectId: string
  workspaceId: string
}): React.ReactElement | null {
  const loadRuns = window.electronAPI?.paa?.projectWorkspace?.listCollaborationRuns
  const { openSession } = useOpenSession()
  const [visible, setVisible] = React.useState(false)
  const [selectedId, setSelectedId] = React.useState<string>()
  const [runs, setRuns] = React.useState<WorkspaceCollaborationRun[]>()
  const [error, setError] = React.useState<string>()

  React.useEffect(() => {
    if (!loadRuns || !visible) return
    let cancelled = false
    let timeout: ReturnType<typeof setTimeout>
    let detail: WorkspaceCollaborationRun | undefined
    let detailKey: string | undefined
    async function refresh() {
      try {
        let next = await loadRuns(projectId, workspaceId)
        if (cancelled) return
        const selected = next.find((run) => run.id === selectedId)
        if (selected) {
          const active = selected.branches.some((branch) => branch.status === 'running' || branch.status === 'blocked')
          const key = JSON.stringify([selected.id, selected.updatedAt, selected.branches.map((branch) => branch.status)])
          if (active || !detail || detailKey !== key) {
            next = await loadRuns(projectId, workspaceId, selected.id)
            detail = next.find((run) => run.id === selected.id)
            detailKey = key
          } else {
            const cached = detail
            next = next.map((run) => run.id === cached.id ? cached : run)
          }
        }
        if (!cancelled) {
          setRuns(next)
          setError(undefined)
        }
      } catch (cause) {
        if (!cancelled) {
          setRuns(undefined)
          setError(cause instanceof Error ? cause.message : '无法读取协作运行')
        }
      } finally {
        if (!cancelled) timeout = setTimeout(refresh, 2500)
      }
    }
    void refresh()
    return () => { cancelled = true; clearTimeout(timeout) }
  }, [loadRuns, projectId, workspaceId, visible, selectedId])

  if (!loadRuns) return null
  return (
    <section className="mt-3 border-t border-border/60 pt-3" aria-label="协作运行">
      <button
        type="button"
        className="text-sm font-medium text-primary hover:underline"
        aria-expanded={visible}
        onClick={() => setVisible(!visible)}
      >协作运行</button>
      {visible && (
        <div className="mt-3 space-y-2">
          {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
          {!error && !runs && <p className="text-xs text-muted-foreground">正在读取协作运行…</p>}
          {runs?.length === 0 && <p className="text-xs text-muted-foreground">这个工作空间还没有协作运行。</p>}
          {runs?.map((run) => (
            <article key={run.id} className="rounded-md border border-border/70 bg-muted/20 p-3">
              <button
                type="button"
                aria-expanded={selectedId === run.id}
                className="block w-full text-left"
                onClick={() => setSelectedId(selectedId === run.id ? undefined : run.id)}
              >
                <span className="block break-words text-sm font-medium">{run.title}</span>
                <span className="mt-1 block text-xs text-muted-foreground">
                  {run.legacy && '历史委派 · '}{new Date(run.startedAt).toLocaleString()} · {run.branches.length} 个分支
                  {' · '}{run.branches.filter((branch) => branch.status === 'running').length} 执行中
                  {' · '}{run.branches.filter((branch) => branch.status === 'blocked').length} 等待处理
                  {' · '}{run.branches.filter((branch) => branch.status === 'completed').length} 已完成
                </span>
              </button>
              {selectedId === run.id && (
                <>
                  <button type="button" className="mt-3 text-xs text-primary underline" onClick={() => openSession('agent', run.parentSessionId)}>打开主会话</button>
                  {run.artifactReadFailed && <p className="mt-2 text-xs text-muted-foreground">本次无法核对文件写入记录。</p>}
                  <ul className="mt-3 space-y-2 border-l border-border pl-3">
                    {run.branches.map((branch) => (
                      <li key={branch.sessionId} className="space-y-1 rounded-md bg-background p-3 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="break-words font-medium">{branch.title}</span>
                          <span className={branchStatus[branch.status].tone}>{branchStatus[branch.status].label}</span>
                        </div>
                        {branch.completedAt && <p className="text-muted-foreground">{new Date(branch.completedAt).toLocaleString()}</p>}
                        {branch.goal && <p className="whitespace-pre-wrap break-words text-muted-foreground">{branch.goal}</p>}
                        {branch.blockers.map((blocker, index) => <p key={index} className={branchStatus.blocked.tone}>{blocker}</p>)}
                        {branch.output && <p className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded bg-muted/50 p-2">{branch.output}</p>}
                        {Boolean(branch.artifacts?.length) && (
                          <ul aria-label="已记录的文件产物" className="space-y-1 break-all font-mono text-muted-foreground">
                            {branch.artifacts?.map((artifact) => <li key={artifact}>{artifact}</li>)}
                          </ul>
                        )}
                        <button type="button" className="text-primary underline" onClick={() => openSession('agent', branch.sessionId)}>进入子会话</button>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </article>
          ))}
        </div>
      )}
    </section>
  )
}
