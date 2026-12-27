import { useCallback, useEffect, useMemo, useRef } from 'react'
import { atom, useAtom, useSetAtom } from 'jotai'
import type { OwnerManagementDeliveryReference, OwnerScheduledFollowUp, OwnerWorkbenchDecision, OwnerWorkbenchSnapshot } from '@gravitas/shared'
import { activeViewAtom } from '@/atoms/active-view'
import { ownerConversationNavigationAtom } from '@/atoms/project-owner-management-atoms'
import { OwnerFollowUpEditor } from '../projects/OwnerFollowUpEditor'
import { formatWorkbenchUsd as usd } from '../projects/project-owner-workbench-model'
import { useOwnerWorkbench } from '../projects/use-owner-workbench'
import { readWorkbenchProjects } from './workbench-model'
import { ownerGate } from './studio-owner-model'
import { StudioTasks } from './StudioTasks'

const link = 'rounded-lg px-3 py-2 font-medium text-primary hover:bg-muted disabled:opacity-50'
const primary = 'rounded-lg bg-[#19614f] px-3 py-2 font-medium text-white hover:bg-[#114a3d] disabled:opacity-50'
const card = 'space-y-3 rounded-xl border p-4'
const runState = { queued: '已排队', running: '执行中', completed: '已结束', failed: '失败', cancelled: '已取消', stale: '待核对' }
const followState = { scheduled: '已安排', queued: '待核对', completed: '已完成', cancelled: '已取消', skipped: '已跳过' }

async function readOwner(snapshot: OwnerWorkbenchSnapshot, tasks: boolean) {
  const api = window.electronAPI.paa.project
  const { projectId } = snapshot
  const [management, grant, chain, inspection] = await Promise.all([
    api.getOwnerManagement({ projectId, detail: 'summary' }),
    api.getOwnerManagementDelegation({ projectId }),
    tasks ? api.getChain(projectId) : undefined,
    tasks ? api.projectInsights({ projectId, kind: 'status' }).catch(() => undefined) : undefined,
  ])
  if (!management.ok) throw new Error(management.error.message)
  if (!grant.ok) throw new Error(grant.error.message)
  const gate = ownerGate(snapshot, management.value, grant.value)
  return { snapshot, view: management.value, authorization: grant.value, gate, chain, inspection: inspection?.projectId === projectId && inspection.chainRevision === chain?.revision ? inspection : undefined }
}

type Data = Awaited<ReturnType<typeof readOwner>>
type Mutation = (apply: () => Promise<void>, message: string) => Promise<void>
type Open = (decision?: OwnerWorkbenchDecision, delivery?: Required<OwnerManagementDeliveryReference>, focus?: 'discussion' | 'decisions') => void
export interface StudioRecordProps {
  data: Data
  open: Open
  mutate: Mutation
  busy: boolean
}

export function StudioOwner({ projectId, page, setPage }: {
  projectId: string
  page: 'owner' | 'tasks'
  setPage: (page: 'owner' | 'tasks') => void
}) {
  const navigate = useSetAtom(ownerConversationNavigationAtom)
  const setView = useSetAtom(activeViewAtom)
  const [refresh, update] = useAtom(useMemo(() => atom(0), []))
  const reading = useOwnerWorkbench([projectId], refresh).get(projectId)
  const [result, show] = useAtom(useMemo(() => atom<{ data?: Data; error?: string }>({}), []))
  const [action, change] = useAtom(useMemo(() => atom({ busy: false, message: '', error: '' }), []))
  const sending = useRef(false)
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  useEffect(() => {
    if (!reading || !('snapshot' in reading)) return
    let live = true
    void readOwner(reading.snapshot, page === 'tasks').then(data => {
      if (live) show({ data })
    }).catch(error => { if (live) show({ error: String(error) }) })
    return () => { live = false }
  }, [reading, page, show])

  const mutate: Mutation = useCallback(async (apply, message) => {
    if (sending.current) return
    sending.current = true
    change({ busy: true, message: '', error: '' })
    try {
      const project = await window.electronAPI.paa.project.getProject(projectId)
      if (!mounted.current) return
      if (readWorkbenchProjects([project])[0]?.id !== projectId) throw new Error('项目已归档或不可用')
      await apply()
      change({ busy: false, message, error: '' })
    } catch (cause) {
      change({ busy: false, message: '', error: cause instanceof Error ? cause.message : '操作未确认，请核对记录' })
    } finally {
      sending.current = false
      update(n => n + 1)
    }
  }, [projectId, change, update])
  const open: Open = (decision, delivery, focus) => {
    navigate({ projectId, at: Date.now(), decision, taskId: decision?.taskId, delivery, focus })
    setView('projects')
  }
  const error = reading && 'error' in reading ? reading.error : result.error
  const data = result.data
  return <article className="space-y-4 break-words text-sm leading-6">
    <header className="flex flex-wrap items-center gap-2">
      <h2 className="mr-auto text-lg font-semibold">{page === 'owner' ? 'Owner 跟进' : '任务与成果'}</h2>
      <button className={link} onClick={() => update(n => n + 1)}>刷新记录</button>
      <button className={link} onClick={() => setPage(page === 'owner' ? 'tasks' : 'owner')}>{page === 'owner' ? '查看任务与成果' : '查看 Owner 跟进'}</button>
    </header>
    {action.error && <p role="alert" className="text-destructive">{action.error}</p>}
    {action.message && <p role="status" className="text-emerald-700 dark:text-emerald-300">{action.message}</p>}
    {error ? <p role="alert">项目记录读取失败 · {error} <button className={link} onClick={() => update(n => n + 1)}>重试</button></p>
      : !data ? <p role="status">正在核对项目记录…</p> : <>
        {data.snapshot.errors.length > 0 && <p role="alert">部分记录不可用 · {data.snapshot.errors.join(' · ')}</p>}
        {page === 'tasks' ? <StudioTasks data={data} open={open} mutate={mutate} busy={action.busy}/>
          : <FollowUp data={data} open={open} mutate={mutate} busy={action.busy} refresh={() => update(n => n + 1)}/>}
      </>}
  </article>
}

function FollowUp({ data, open, busy, mutate, refresh }: StudioRecordProps & { refresh: () => void }) {
  const { snapshot, view, authorization, gate } = data
  const { projectId, decisions, budget, runs } = snapshot
  const { manager } = view
  const { delegation, ownerModelBudget: usage } = authorization
  const current = view.followUps?.find(f => !f.taskId && (f.state === 'queued' || f.state === 'scheduled'))
  const [editing, edit] = useAtom(useMemo(() => atom<{ current?: OwnerScheduledFollowUp } | null>(null), []))
  const [pending, setPending] = useAtom(useMemo(() => atom<{ key: string; intent: 'cancel' | 'resume' } | null>(null), []))
  const key = JSON.stringify([manager?.revision, current?.id, current?.revision, delegation?.id])
  const confirmation = pending?.key === key ? pending.intent : null
  const confirm = (intent: 'cancel' | 'resume' | null) => setPending(intent ? { key, intent } : null)
  const paused = manager?.status === 'paused'
  const api = window.electronAPI.paa.project
  const toggle = () => manager && void mutate(async () => {
    const result = await api.setOwnerManagementStatus({ projectId, expectedRevision: manager.revision, status: paused ? 'active' : 'paused' })
    if (!result.ok) throw new Error(result.error.message)
    confirm(null)
    edit(null)
  }, paused ? '已恢复 Owner 管理' : '已暂停 Owner 管理')
  return <>
    <section className="space-y-3 rounded-xl bg-emerald-700/10 p-4">
      <h3 className="font-semibold">{gate || (current ? current.filePath ? '等待文件' : '等待下一次核对' : 'Owner 管理已开启')}</h3>
      {snapshot.objective && <p>{snapshot.objective}</p>}
      {snapshot.waitingForFile && <p>待补充 · {snapshot.waitingForFile.path}</p>}
      {!paused && authorization.state !== 'active' && authorization.detail && <p>{authorization.detail}</p>}
      <div className="flex flex-wrap gap-1">
        <button className={primary} onClick={() => open(undefined, undefined, 'discussion')}>与 Owner 讨论</button>
        {manager && <button className={link} disabled={busy} onClick={() => paused ? confirm('resume') : toggle()}>{paused ? '恢复跟进' : '暂停跟进'}</button>}
      </div>
      <p className="text-xs text-muted-foreground">暂停影响整个项目的 Owner 管理，已派发的执行需单独处理。右侧是普通 Agent 对话。</p>
      {confirmation === 'resume' && <div role="alert">恢复后将核对到期事项，可能在现有授权内调用模型并产生费用。
        <button disabled={busy} className={link} onClick={toggle}>确认恢复</button><button className={link} onClick={() => confirm(null)}>暂不恢复</button></div>}
    </section>
    {decisions.length > 0 && <section className={card}><h3 className="font-semibold">需要你决定</h3>
      {decisions.map(d => <button key={d.id} className={link} onClick={() => open(d, undefined, 'decisions')}>{d.title} ↗</button>)}</section>}
    <section className={card}>
      <h3 className="font-semibold">跟进条件</h3>
      {current ? <>
        <p>{current.check}</p>
        {current.filePath && <p>等待文件 · {current.filePath}</p>}
        <p>{followState[current.state]} · {new Date(current.dueAt).toLocaleString()} · 本机运行时核对</p>
        {!confirmation && !editing && current.state === 'scheduled' && <button className={link} disabled={busy || !!gate} onClick={() => edit({ current })}>修改跟进</button>}
        {!editing && <button className={link} disabled={busy} onClick={() => confirm('cancel')}>取消跟进</button>}
        {confirmation === 'cancel' && <div role="alert">停止这条跟进并保留记录。已开始的核对无法撤回。
          <button className={link} disabled={busy} onClick={() => void mutate(async () => {
            const result = await api.cancelOwnerScheduledFollowUp({ projectId, id: current.id, expectedRevision: current.revision })
            if (!result.ok) throw new Error(result.error.message)
            confirm(null)
          }, '已取消本次跟进')}>确认取消跟进</button><button className={link} onClick={() => confirm(null)}>保留</button></div>}
      </> : <p>尚未安排项目级跟进。</p>}
      {!editing && !current && !gate && <button className={link} onClick={() => edit({})}>安排持续跟进</button>}
      {editing && !gate && <OwnerFollowUpEditor projectId={projectId} current={editing.current} preferredTime={view.preferredFollowUpTime}
        onSaved={() => { edit(null); refresh() }} onClose={() => edit(null)}/>}
      {snapshot.followUp?.taskId && <button className={link} onClick={() => {
        const f = snapshot.followUp!
        open({ id: f.id, title: f.check, taskId: f.taskId, target: { kind: 'followup', id: f.id } })
      }}>任务跟进 · {snapshot.followUp.check} ↗</button>}
      {view.followUps?.filter(f => f.id !== current?.id).map(f => {
        const notice = view.messages.find(m => m.eventId === 'owner-followup-skipped:' + f.id || m.eventId === 'owner-followup-superseded:' + f.id)
        return <div key={f.id} className="text-xs text-muted-foreground">
          <p>{followState[f.state]} · {f.check}</p>
          {notice && <button className="mt-1 text-left underline" onClick={() => open({ id: notice.id, title: f.check, taskId: notice.taskId, target: { kind: 'message', id: notice.id } })}>{notice.content} ↗</button>}
        </div>
      })}
    </section>
    <section className={card}>
      <h3 className="font-semibold">预算与授权</h3>
      {budget && <div>{budget.scope === 'execution' ? '执行' : '项目'}占额 {usd(budget.committedMicros)} / {usd(budget.limitMicros)}
        <progress className="mt-2 block h-1.5 w-full accent-emerald-700" aria-label="预算占额" max={budget.limitMicros} value={budget.committedMicros}/></div>}
      {delegation && <p>{delegation.workspaceName} · {delegation.modelId} · 管理授权截止 {new Date(delegation.expiresAt).toLocaleString()}</p>}
      {usage && <p>Owner 模型 · 已结算 {usd(usage.settledMicros)} · 在途预留 {usd(usage.inFlightMicros)} · 剩余 {usd(usage.remainingMicros)}</p>}
      <p className="text-xs text-muted-foreground">占额包含预留。授权范围变更、追加预算及外发需另行确认。</p>
      <button className={link} onClick={() => open()}>核对授权与费用 ↗</button>
    </section>
    <section className={card}><h3 className="font-semibold">近期执行</h3>
      {runs?.length === 0 && <p>还没有执行记录。</p>}
      {runs?.slice(0, 6).map(r => <div key={r.id}><p>{r.title} · {runState[r.state]}</p>
        <p className="text-xs text-muted-foreground">{new Date(r.updatedAt).toLocaleString()} · {r.id}</p>
        {r.error && <p className="text-destructive">{r.error}</p>}</div>)}
    </section>
  </>
}
