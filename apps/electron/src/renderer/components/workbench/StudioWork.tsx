import { displayConversationTitle } from '../../../types/conversation-title'
import { useEffect, useMemo, useState } from 'react'
import { atom, useAtom } from 'jotai'
import type { AgentSessionMeta, Goal, StudioWorkSourceTarget } from '@gravitas/shared'
import { studioWorkIntentAtom } from '@/atoms/active-view'
import { BriefcaseBusiness, ArrowRight } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { GoalDetail } from '../settings/GoalsSettings'
import { StudioHistoryWork } from './StudioHistoryWork'

interface WorkProps {
  projectId: string
  workspaceId: string
  sessions: AgentSessionMeta[]
  resume: (id: string) => void
  settings: () => void
  history: () => void
  reviewSource: (id: string, archived: boolean, target?: StudioWorkSourceTarget) => void
  busy: boolean
}

function workPanel() {
  return {
    visible: atom(false), goals: atom<Goal[] | null>(null), selected: atom(''),
    source: atom(''), error: atom(''), saving: atom(false), objective: atom(''),
  }
}

export function StudioWork({ projectId, workspaceId, sessions, resume, settings, history, reviewSource, busy }: WorkProps) {
  const panel = useMemo(workPanel, [])
  const [visible, show] = useAtom(panel.visible)
  const [goals, list] = useAtom(panel.goals)
  const [selected, select] = useAtom(panel.selected)
  const [source, choose] = useAtom(panel.source)
  const [error, warn] = useAtom(panel.error)
  const [saving, save] = useAtom(panel.saving)
  const [objective, edit] = useAtom(panel.objective)
  const [intent, clearIntent] = useAtom(studioWorkIntentAtom)
  const [requested, requestWork] = useState<StudioWorkSourceTarget>()
  useEffect(() => {
    if (!intent || intent.projectId !== projectId || intent.workspaceId !== workspaceId || busy || saving) return
    requestWork(intent)
    show(true)
    clearIntent(null)
  }, [intent, projectId, workspaceId, busy, saving, show, clearIntent])
  useEffect(() => {
    if (!visible) return
    let live = true
    list(null)
    warn('')
    select('')
    window.electronAPI.listGoals().then(rows => {
      if (live) list(rows.filter(row => row.work?.projectId === projectId && (!row.workspaceId || row.workspaceId === workspaceId)))
    }).catch(() => { if (live) warn('工作记录暂时不可用，请重新打开') })
    return () => { live = false }
  }, [visible, projectId, workspaceId, list, warn, select])

  const detail = goals?.find(row => row.id === selected)
  const active = goals?.filter(row => row.phase !== 'archived' && row.phase !== 'completed')
  const origins = new Set(goals?.map(row => row.work?.source).map(ref => ref && 'sessionId' in ref ? ref.sessionId : undefined))
  const choices = sessions.filter(row => !row.goalId && !origins.has(row.id))
  const latest = sessions[0]
  const invalidSource = !!source && !choices.some(row => row.id === source)
  const leave = (action: () => void) => { show(false); action() }
  const update = (goal: Goal) => list(old => [goal, ...(old ?? []).filter(item => item.id !== goal.id)])
  async function create() {
    if (!goals || saving || invalidSource || !objective.trim()) return
    save(true)
    warn('')
    try {
      const goal = await window.electronAPI.applyWorkCommand({
        kind: 'project-work', projectId, workspaceId, sessionId: source || undefined, objective,
      })
      update(goal)
      select(goal.id)
      edit('')
      choose('')
    } catch (e) {
      warn(e instanceof Error ? e.message : '工作登记失败')
    } finally { save(false) }
  }
  return <>
    <button className="gv-button" disabled={busy} onClick={() => { requestWork(undefined); show(true) }}><BriefcaseBusiness size={15}/>项目工作</button>
    <Dialog open={visible} onOpenChange={value => { if (!saving) show(value) }}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
        <DialogTitle>项目工作</DialogTitle>
        <DialogDescription>继续会话会保留原有上下文。只有确认创建后才登记工作，不自动运行或授权。</DialogDescription>
        {detail ? <div data-work-detail={detail.id}>
          <Button variant="ghost" onClick={() => select('')}>返回工作列表</Button>
          <GoalDetail key={detail.id} goal={detail} onChange={update}/>
        </div> : <>
          <section aria-label="继续项目会话" className="grid min-w-0 gap-2 rounded-lg bg-[var(--gv-bg)] p-3">
            {latest && <div className="min-w-0" data-latest-session={latest.id}>
              <h3 className="text-sm text-muted-foreground">最近会话 · 共 {sessions.length} 条可继续</h3>
              <p className="truncate font-medium">{displayConversationTitle(latest.title)}</p>
            </div>}
            <div className="flex flex-wrap gap-2">
              {latest && <Button disabled={saving || busy} onClick={() => leave(() => resume(latest.id))}>继续上次会话<ArrowRight/></Button>}
              <Button variant="outline" disabled={saving} onClick={() => leave(history)}>历史会话</Button>
              <Button variant="ghost" disabled={saving} onClick={() => leave(settings)}>工作空间与工具配置</Button>
            </div>
          </section>
          <h3 className="font-medium">已登记的进行中工作</h3>
          {!goals ? !error && <p>正在读取…</p> : !active?.length && <p role="status" className="text-sm text-muted-foreground">
            {latest ? '可以直接继续历史会话，无需新建工作。如需跟踪目标，可在下方选择来源会话并确认。'
              : '当前没有进行中的工作。可以新建工作，或从历史会话查看归档。'}
          </p>}
          {active?.map(goal => {
            const ref = goal.work?.source
            const id = ref && 'sessionId' in ref && ref.sessionId
            return <div className="flex items-center gap-2" key={goal.id} data-project-work={goal.id}>
              <button className="min-w-0 flex-1 truncate rounded-lg bg-muted p-3 text-left" disabled={saving} onClick={() => select(goal.id)}>{goal.title}</button>
              {id && <Button variant="outline" disabled={saving || busy || !sessions.some(row => row.id === id)}
                onClick={() => leave(() => resume(id))}>继续来源会话</Button>}
            </div>
          })}
          {visible && <StudioHistoryWork key={JSON.stringify([projectId, workspaceId, requested?.workId, requested?.sessionId])}
            projectId={projectId} workspaceId={workspaceId} requested={requested}
            openSource={(id, archived, target) => leave(() => reviewSource(id, archived, target))}/>}
          <form className="grid gap-3 border-t pt-4" onSubmit={event => { event.preventDefault(); void create() }}>
            <h3 className="font-medium">新建工作</h3>
            <select aria-label="工作来源" className="w-full min-w-0 rounded-lg border bg-background p-2 text-sm" value={source} disabled={saving}
              onChange={event => choose(event.target.value)}>
              {invalidSource && <option disabled value={source}>来源已变化，请重新选择</option>}
              <option value="">独立新建</option>
              {choices.map(row => <option key={row.id} value={row.id}>将会话转为工作 · {displayConversationTitle(row.title)}</option>)}
            </select>
            <input className="rounded-lg border bg-background p-2 text-sm" aria-label="工作目标" placeholder="希望完成什么？"
              maxLength={500} value={objective} disabled={saving} onChange={event => edit(event.target.value)}/>
            <Button disabled={!goals || saving || !objective.trim() || invalidSource}>
              {source ? '确认将会话转为工作' : '确认新建工作'}
            </Button>
          </form>
        </>}
        {error && <div role="alert" className="text-sm text-destructive">{error}</div>}
      </DialogContent>
    </Dialog>
  </>
}
