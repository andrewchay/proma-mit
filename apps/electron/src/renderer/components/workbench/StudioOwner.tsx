import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { CalendarClock } from 'lucide-react'
import { atom, useAtom, useSetAtom } from 'jotai'
import type { OwnerManagementDeliveryReference, OwnerScheduledFollowUp, OwnerWorkbenchDecision, OwnerWorkbenchSnapshot, ProjectOwnerPlanDraft, StudioHistoricalWork, StudioOwnerPlanReview, StudioOwnerWatch, StudioOwnerWatchComparison, StudioOwnerWatchWorkRef, StudioWorkObservation } from '@gravitas/shared'
import { activeViewAtom, resumeStudioWorkAtom } from '@/atoms/active-view'
import { ownerConversationNavigationAtom } from '@/atoms/project-owner-management-atoms'
import { OwnerFollowUpEditor } from '../projects/OwnerFollowUpEditor'
import { formatWorkbenchUsd as usd } from '../projects/project-owner-workbench-model'
import { useOwnerWorkbench } from '../projects/use-owner-workbench'
import { readWorkbenchProjects } from './workbench-model'
import { ownerGate } from './studio-owner-model'
import { StudioTasks } from './StudioTasks'
import { WorkObservationFacts } from './StudioHistoryWork'
import { useStudioOwnerWatch } from './use-studio-owner-watch'

const link = 'gv-button gv-link'
const primary = 'gv-button gv-primary'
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

interface Members {
  names: string[]
  members: () => void
}

export function StudioOwner({ projectId, workspaceId, page, setPage, title, names, members, agenda }: Members & {
  agenda: () => void
  title: string
  projectId: string
  workspaceId?: string
  page: 'owner' | 'tasks'
  setPage: (page: 'owner' | 'tasks' | 'overview') => void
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
  const actions = <footer className="mt-5 flex flex-wrap gap-2">
    <button className={link} onClick={() => update(n => n + 1)}>刷新记录</button>
    <button className={link} onClick={() => setPage(page === 'owner' ? 'tasks' : 'owner')}>{page === 'owner' ? '查看任务与成果' : '查看 Owner 跟进'}</button>
  </footer>
  return <article className="gv-board gv-record">
    {page === 'owner' ? <>
      <div className="gv-over">项目 Owner　 /　 {title}</div>
      <h1 className="gv-heading">{data?.snapshot.objective || '项目 Owner'}</h1>
      <p className="gv-sub">{data?.view.manager ? '项目助手 · Owner 负责跟进' : '本项目的持续跟进与授权'}{action.message && <span role="status"> · {action.message}</span>}</p>
    </> : <>
      <div className="gv-over">{title}</div>
      <h1 className="gv-heading">任务与成果</h1>
    </>}
    {action.error && <p role="alert" className="text-destructive">{action.error}</p>}
    {page === 'owner' && <OwnerPeriodicWorkWatch key={projectId} projectId={projectId} openSummary={()=>setPage('overview')}/>}
    {page === 'owner' && workspaceId && <OwnerWorkReview key={JSON.stringify([projectId,workspaceId])}
      projectId={projectId} workspaceId={workspaceId}/>}

    {error ? <p role="alert">项目记录读取失败 · {error} <button className={link} onClick={() => update(n => n + 1)}>重试</button></p>
      : !data ? <p role="status">正在核对项目记录…</p> : <>
        {data.snapshot.errors.length > 0 && <p role="alert">部分记录不可用 · {data.snapshot.errors.join(' · ')}</p>}
        {page === 'tasks' ? <StudioTasks message={action.message} owner={()=>setPage('owner')} data={data} open={open} mutate={mutate} busy={action.busy}/>
          : <FollowUp names={names} members={members} data={data} open={open} mutate={mutate} busy={action.busy} refresh={() => update(n => n + 1)}/>}
      </>}
    {page === 'tasks' && <button className={link} onClick={agenda}>日程与自动化 →</button>}
    {actions}
  </article>
}

const watchNextStep: Record<NonNullable<NonNullable<StudioOwnerWatch['latest']>['nextStep']>, string> = {
  sources:'先核对不可用的执行环境、资料来源或执行回执。',
  'register-work':'核对是否有应登记的 Work，再检查项目目标的覆盖。',
  goal:'确认当前项目目标与验收标准。',
  conflict:'先核对互相冲突的验收依据。',
  gap:'复核存在差距的验收项，确认需要补齐的条件。',
  stale:'复核已换版的依据或目标。',
  uncovered:'核对哪些验收项尚无 Work 覆盖。',
  evidence:'为待核验项补充当前版本的依据。',
  issue:'核对仍然开放的问题。',
  stall:'核对已逾期且连续未见进展的 Work，确认阻碍或修订期限。',
  none:'本次覆盖范围内无需追加核对。',
}

const planReviewOptions = {
  gap:{
    review:'建议先核对现有步骤能否补齐已发现的验收差距。',
    wait:'也可以维持现有顺序，等这一轮的依据齐备后复核。暂缓期间，相关验收项仍未满足。',
  },
  uncovered:{
    review:'建议先找可复用的在途步骤或已有成果，再决定是否补入覆盖该验收项的步骤。',
    wait:'也可以暂缓调整，等现有工作完成后再核对。暂缓期间，该验收项仍没有已登记 Work 覆盖。',
  },
  stall:{
    review:'建议先核对逾期原因和依赖关系，再决定是否把能独立推进的步骤提到前面。',
    wait:'也可以保持顺序，等待前置条件并约定复查时间。暂缓前先核对可能受影响的下游期限。',
  },
}

function ConfirmedPlanReview({ projectId, review, goalRevision }: {
  projectId: string
  review: Extract<StudioOwnerPlanReview,{ kind: 'review' }>
  goalRevision?: number
}) {
  const [verification, setVerification] = useState<
    { state:'checking' | 'changed' | 'unavailable' } | { state:'matched'; plan:ProjectOwnerPlanDraft }
  >()
  async function verifyPlan() {
    setVerification({ state:'checking' })
    try {
      const result = await window.electronAPI.paa.project.getOwnerPlanDraft({ projectId })
      if (!result.ok || (result.value && (result.value.projectId !== projectId || result.value.taskId !== undefined))) {
        setVerification({ state:'unavailable' })
        return
      }
      const plan = result.value
      setVerification(plan?.state === 'confirmed' && plan.goalRevision === goalRevision &&
        plan.planVersion === review.planVersion && plan.revision === review.planRevision
        ? { state:'matched',plan } : { state:'changed' })
    } catch {
      setVerification({ state:'unavailable' })
    }
  }
  return <>
    <p>检查时计划版本 {review.planVersion} · 修订 {review.planRevision}。决定前请核对当前版本。</p>
    {!verification || verification.state === 'matched' ? <>
      <p>{planReviewOptions[review.trigger].review}</p>
      <p>{planReviewOptions[review.trigger].wait}</p>
    </> : null}
    <button className={link+' justify-self-start'} disabled={verification?.state === 'checking'} onClick={()=>void verifyPlan()}>核对当前计划</button>
    {verification?.state === 'checking' && <p role="status">正在核对当前计划…</p>}
    {verification?.state === 'changed' && <p role="status">当前计划或目标已变化，待下次观察后重新判断。</p>}
    {verification?.state === 'unavailable' && <p role="alert">当前计划暂不可核对。</p>}
    {verification?.state === 'matched' && <div aria-label="当前已确认计划">
      <p>与检查时计划一致 · {verification.plan.proposal.summary}</p>
      <ol className="list-decimal pl-5">
        {verification.plan.proposal.steps.map(step => <li key={step.key}>{step.title}</li>)}
      </ol>
    </div>}
  </>
}

function WorkObservationComparison({ comparison, title = '较上次完整核对的变化', onOpenWork, kindText }: {
  comparison: StudioOwnerWatchComparison
  title?: string
  onOpenWork?: (ref: StudioOwnerWatchWorkRef) => void
  kindText?: Partial<Record<'baseline' | 'scope-changed' | 'incomplete', string>>
}) {
  if (comparison.kind !== 'compared') {
    const reason = kindText?.[comparison.kind] ?? {
      baseline:'已建立完整核对基线，下一次完整核对时可比较变化。',
      'scope-changed':'执行环境范围已变化，已按当前范围建立基线。',
      incomplete:'本轮来源覆盖不完整，待取得完整回执后再比较。',
    }[comparison.kind]
    return <p aria-label="项目观察变化">{reason}</p>
  }
  const { previousAt, interrupted, addedWork, removedWork, newIssues, clearedIssues, revisedIssues,
    goalChanged, criteriaChanged, criteriaRegressed, addedWorks, removedWorks, newIssueWorks, clearedIssueWorks, revisedIssueWorks } = comparison
  const items = [
    addedWork ? `新纳入 Work ${addedWork} 项` : '',
    removedWork ? `离开观察范围的 Work ${removedWork} 项` : '',
    newIssues ? `新增待解决问题涉及 ${newIssues} 个 Work` : '',
    clearedIssues ? `已清除待解决问题的 Work ${clearedIssues} 项` : '',
    revisedIssues ? `待解决问题有更新的 Work ${revisedIssues} 项` : '',
    goalChanged ? '项目目标或修订已变化，请核对当前验收标准。'
      : criteriaChanged ? `验收状态变化 ${criteriaChanged} 项` + (criteriaRegressed ? `，其中 ${criteriaRegressed} 项原有支持需重新核对` : '') : '',
  ].filter(Boolean)
  const refs = [...(addedWorks ?? []), ...(removedWorks ?? []), ...(newIssueWorks ?? []), ...(clearedIssueWorks ?? []), ...(revisedIssueWorks ?? [])]
    .filter((ref, index, all) => all.findIndex(item => item.id === ref.id) === index)
  return <div aria-label="项目观察变化" className="mt-2 grid gap-1">
    <h3 className="font-medium">{title}</h3>
    <p className="text-muted-foreground">对照 {new Date(previousAt).toLocaleString()}</p>
    {interrupted && <p>期间有观察空档，仅比较两次完整核对。</p>}
    {items.length ? <ul className="list-disc pl-5">{items.map(item=><li key={item}>{item}</li>)}</ul>
      : <p>这两次核对的 Work 范围、待解决问题和目标验收状态一致。</p>}
    {onOpenWork && refs.length > 0 && <details aria-label="变化涉及的原证据">
      <summary>回查原证据</summary>
      {refs.map(ref => <div key={ref.id} className="flex flex-wrap items-center gap-2">
        <span>{ref.title ?? ref.id}</span>
        {ref.sessionId && ref.workspaceId && <button className={link} onClick={() => onOpenWork(ref)}>查看来源 Work</button>}
      </div>)}
    </details>}
  </div>
}

function OwnerPeriodicWorkWatch({ projectId, openSummary }: { projectId: string; openSummary: () => void }) {
  const api = window.electronAPI.paa.project
  const resume = useSetAtom(resumeStudioWorkAtom)
  const [busy, setBusy] = useState(false)
  const [milestoneName, setMilestoneName] = useState('')
  const [notice, setNotice] = useState('')
  const { data, setData, error, setError, reload } = useStudioOwnerWatch(projectId,busy)
  const nextAt = data?.nextAt
  const historical = data?.sourceScopeChanged || data?.goalBasisIssue !== undefined
  const showAdvice = !error && !historical && (data?.status === 'covered' || data?.status === 'limited')
  const planReview = showAdvice ? data?.latest?.planReview : undefined
  const openWork = (ref: StudioOwnerWatchWorkRef) => {
    if (!ref.sessionId || !ref.workspaceId) return
    resume({ projectId, workspaceId: ref.workspaceId, workId: ref.id, sessionId: ref.sessionId, archived: ref.archived ?? false })
  }
  async function run(action: () => Promise<StudioOwnerWatch>, message: string) {
    setBusy(true)
    setError(false)
    setNotice('')
    try { setData(await action()); setNotice(message) }
    catch (cause) { setNotice(cause instanceof Error ? cause.message : '操作未确认，请核对记录') }
    finally { setBusy(false) }
  }
  async function toggle() {
    setBusy(true)
    setError(false)
    try { setData(await api.studioOwnerWatch({ projectId, kind:'set', enabled:!data?.enabled })) }
    catch { setError(true) }
    finally { setBusy(false) }
  }
  async function saveMilestone() {
    if (!milestoneName.trim()) return
    await run(() => api.studioOwnerWatch({ projectId, kind:'save-milestone', label:milestoneName.trim() }), '已保存里程碑基线')
    setMilestoneName('')
  }
  return <section aria-label="Owner 周期只读观察" className="gv-call my-3 grid gap-2">
    <h2 className="font-medium">周期只读观察</h2>
    {data && <>
      <p>{data.enabled ? '已启用 · 应用在线时检查' : data.status === 'paused' ? '未启用 · 已暂停' : '未启用'} · 范围为项目已登记 Work</p>
      {data.enabled && <p>Owner 可观察并给出人工建议。计划和任务由人处理。</p>}
      {data.status === 'checking' && <p role="status">等待本轮检查回执。</p>}
      {data.status === 'overdue' && <p role="alert">周期检查已逾期。下面保留上次记录，待补查后再核对建议。</p>}
      {data.sourceScopeChanged && <p role="status">执行环境范围已变化。待下一次核对后更新判断与建议。</p>}
      {data.goalBasisIssue && <p role="status">{data.goalBasisIssue === 'changed'
        ? '项目目标版本已变化。' : '当前项目目标暂不可核对。'}待下一次核对后更新判断与建议。</p>}
      {data.historyUnavailable && <p role="status">部分历史检查记录无法核对。</p>}
      {nextAt != null && <p>{data.status === 'overdue' ? '逾期的检查机会' : '下次检查机会'} {new Date(nextAt).toLocaleString()}</p>}
      {data.latest && <div>
        <p>最近检查 {new Date(data.latest.checkedAt).toLocaleString()} · {
          data.sourceScopeChanged ? '历史范围' : historical ? '历史记录' : data.latest.coverage === 'observed' ? '已核对'
            : data.latest.coverage === 'partial' ? '覆盖不完整' : '来源不可用'}</p>
        {data.latest.previousReceiptUnavailable && <p>上一份观察回执不可用，本轮已重新核对来源。</p>}
        {!historical && data.latest.coverage !== 'unavailable' && <>
          <p>覆盖 {data.latest.workspaceCount} 个环境 · {data.latest.workCount} 个 Work · 待解决问题 {data.latest.openIssues}</p>
          <p>{data.latest.missingGoal ? '项目目标或验收标准待确认' : '待复核项目验收项 ' + data.latest.unresolvedCriteria}</p>
        </>}
        {!historical && data.latest.coverage !== 'unavailable' && data.latest.continuity && <p aria-label="停滞核对">
          正常等待 {data.latest.continuity.waiting} · 来源不可核对 {data.latest.continuity.unavailable}
          {data.latest.continuity.inFlight != null && ' · 有在途任务 ' + data.latest.continuity.inFlight}
          {' · 停滞 ' + data.latest.continuity.stalled + ' · 停滞尚未确认 ' + data.latest.continuity.unconfirmed}
        </p>}
        {showAdvice && data.latest.comparison && <WorkObservationComparison comparison={data.latest.comparison} onOpenWork={openWork}/>}
        {showAdvice && data.latest.nextStep && <p aria-label="最近检查建议">
          {watchNextStep[data.latest.nextStep]}
          {data.latest.goalRevision != null && ' · 检查时目标修订 ' + data.latest.goalRevision}
        </p>}
        {planReview && <div aria-label="计划调整核对" className="mt-2 grid gap-1">
          <h3 className="font-medium">计划调整核对 · 供人决定</h3>
          {planReview.kind === 'review'
            ? <ConfirmedPlanReview key={data.latest.checkedAt} projectId={projectId} review={planReview} goalRevision={data.latest.goalRevision}/>
            : <p>{planReview.reason === 'plan-unavailable'
            ? '暂时无法核对计划来源。请先在计划页核对记录。'
            : '当前目标缺少可核对的已确认计划。请先核对计划版本，再决定是否调整。'}</p>}
        </div>}
      </div>}
      {data.lastSuccessAt != null && <p>最近完整核对 {new Date(data.lastSuccessAt).toLocaleString()}</p>}
      {showAdvice && <div aria-label="变化对照基准" className="mt-2 grid gap-1">
        <h3 className="font-medium">变化对照</h3>
        {data.sinceViewed
          ? <div>
            <p className="text-muted-foreground">自你上次查看（{new Date(data.viewedAt ?? 0).toLocaleString()}）以来的变化</p>
            <WorkObservationComparison comparison={data.sinceViewed} title="自上次查看的变化" onOpenWork={openWork}
              kindText={{ 'scope-changed':'执行环境或目标已变化，待下一次完整核对后再比较。', incomplete:'当前没有可比较的完整核对基线。' }}/>
          </div>
          : <p className="text-muted-foreground">尚未标记查看；下次查看时可对照本次完整核对。</p>}
        <div className="flex flex-wrap items-center gap-2">
          <button className={link} disabled={busy} onClick={() => void run(() => api.studioOwnerWatch({ projectId, kind:'mark-viewed' }), '已标记为上次查看基线')}>标记已查看</button>
          <input className="gv-pill" aria-label="里程碑名称" placeholder="里程碑名称" value={milestoneName} maxLength={60}
            onChange={event => setMilestoneName(event.target.value)}/>
          <button className={link} disabled={busy || !milestoneName.trim()} onClick={() => void saveMilestone()}>保存里程碑基线</button>
        </div>
        {(data.milestones ?? []).map(milestone => <div key={milestone.id} aria-label={'里程碑：' + milestone.label} className="grid gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-muted-foreground">自里程碑「{milestone.label}」（{new Date(milestone.savedAt).toLocaleString()}）以来</p>
            <button className={link} disabled={busy} onClick={() => void run(() => api.studioOwnerWatch({ projectId, kind:'delete-milestone', id:milestone.id }), '已删除里程碑')}>删除里程碑</button>
          </div>
          <WorkObservationComparison comparison={milestone.comparison} title={'自「' + milestone.label + '」以来的变化'} onOpenWork={openWork}
            kindText={{ 'scope-changed':'执行环境或目标已变化，待下一次完整核对后再比较。', incomplete:'当前没有可比较的完整核对基线。' }}/>
        </div>)}
      </div>}
      {data.lastGap && <p>最近空档自 {new Date(data.lastGap.since).toLocaleString()} 起，漏查 {data.lastGap.missedChecks} 次</p>}
      {notice && <p role="status">{notice}</p>}
      <div className="flex flex-wrap gap-2">
        <button className={link} disabled={busy} onClick={()=>void toggle()}>{data.enabled ? '暂停周期观察' : '启用周期只读观察'}</button>
        {data.latest && <button className={link} onClick={openSummary}>查看项目状态来源</button>}
      </div>
    </>}
    <button className={link} disabled={busy} onClick={()=>reload(value=>value+1)}>更新周期观察记录</button>
    {error && <p role="alert">周期观察的记录或设置暂不可用。</p>}
  </section>
}

function OwnerWorkReview({ projectId, workspaceId }: { projectId: string; workspaceId: string }) {
  const api = window.electronAPI.paa.project
  const resume = useSetAtom(resumeStudioWorkAtom)
  const [directoryRequest, loadDirectory] = useState(0)
  const [works, setWorks] = useState<StudioHistoricalWork[]>()
  const [selection, select] = useState('')
  const [request, inspect] = useState<{ id: string }>()
  const [observation, setObservation] = useState<StudioWorkObservation>()
  const [error, setError] = useState('')
  const selected = works?.find(work=>work.id===selection)
  const source = selected?.sources.find(row=>row.available && !row.archived) ?? selected?.sources.find(row=>row.available)
  useEffect(() => {
    if (!directoryRequest) return
    let active = true
    api.studioHistoryWork({ kind:'list', projectId, workspaceId }).then(data => {
      if (!active) return
      setWorks(data.works)
      select(previous => data.works.some(work=>work.id===previous) ? previous : data.works.length===1 ? data.works[0]!.id : '')
    }).catch(() => { if (active) setError('无法读取当前执行环境中的 Work，请核对绑定后重试。') })
    return () => { active = false }
  }, [api, directoryRequest, projectId, workspaceId])

  useEffect(() => {
    if (!request) return
    let active = true
    api.studioMaterials({ kind:'observe-work', projectId, workspaceId, workId:request.id }).then(result => {
      if (!active) return
      if (!result.observation) { setError('当前工作还没有可读取的观察结果。'); return }
      setObservation(result.observation)
    }).catch(() => { if (active) setError('当前 Work 或资料不可用，请刷新后核对。') })
    return () => { active = false }
  }, [api, request, projectId, workspaceId])

  return <section className="gv-call my-3 grid gap-2" aria-label="Owner 工作观察">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2>工作观察</h2>
      <button className={link} disabled={!!directoryRequest && !works && !error} onClick={() => {
        setError('')
        setWorks(undefined)
        inspect(undefined)
        setObservation(undefined)
        loadDirectory(value=>value+1)
      }}>{works ? '刷新观察清单' : '查看可观察的 Work'}</button>
    </div>
    {works && (works.length ? <div className="flex flex-wrap items-center gap-2">
      <select aria-label="选择观察的 Work" className="gv-pill" value={selection} onChange={event => {
        select(event.target.value)
        inspect(undefined)
        setObservation(undefined)
        setError('')
      }}>
        <option value="">选择工作</option>
        {works.map(work=><option key={work.id} value={work.id}>{work.title}</option>)}
      </select>
      <button className={link} disabled={!selected || (!!request && !observation && !error)} onClick={() => {
        setError('')
        setObservation(undefined)
        inspect({ id:selection })
      }}>核对所选工作</button>
    </div> : <p>当前执行环境没有已登记的历史 Work。</p>)}
    {error && <p role="alert">{error}</p>}
    {!observation && request && !error && <p role="status">正在核对来源与目标…</p>}
    {observation && selected && <div data-owner-observed-work={selected.id} className="grid gap-1">
      <h3 className="font-medium">{selected.title}</h3>
      <WorkObservationFacts observation={observation}/>
      {source && <button className={link} onClick={() => resume({
        projectId, workspaceId, workId:selected.id, sessionId:source.sessionId, archived:source.archived,
      })}>查看观察来源 Work</button>}
    </div>}
  </section>
}

function FollowUp({ data, open, busy, mutate, refresh, names, members }: StudioRecordProps & Members & { refresh: () => void }) {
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
    <section className="gv-call">
      <div className="flex items-center gap-2"><h2 className="grow">{gate || (current ? current.filePath ? '等待文件' : '等待下一次核对' : 'Owner 管理已开启')}</h2><span className="gv-pill">仅本项目</span></div>
      <p className="my-[10px]">{paused ? '恢复后将重新核对到期事项。' : gate ? '请在项目 Owner 中核对配置与授权。'
        : current?.check || decisions[0]?.title || '安排下一次核对，或与 Owner 讨论后续工作。'}</p>
      {snapshot.waitingForFile && <p>待补充 · {snapshot.waitingForFile.path}</p>}
      {!paused && authorization.state !== 'active' && authorization.detail && <p>{authorization.detail}</p>}
      <div className="flex flex-wrap gap-2">
        <button className={primary} onClick={() => open(undefined, undefined, 'discussion')}>与 Owner 讨论</button>
        {manager && <button className="gv-button gv-outline" disabled={busy} onClick={() => paused ? confirm('resume') : toggle()}>{paused ? '恢复跟进' : '暂停跟进'}</button>}
        {manager && <span className="gv-caption self-center">暂停不会撤回已派发的执行</span>}
      </div>
      {confirmation === 'resume' && <div role="alert">恢复后将核对到期事项，可能在现有授权内调用模型并产生费用。
        <button disabled={busy} className={link} onClick={toggle}>确认恢复</button><button className={link} onClick={() => confirm(null)}>暂不恢复</button></div>}
    </section>
    <h2 className="gv-section">跟进条件</h2>
    <div className="gv-row">
      <CalendarClock size={18} className="text-[var(--gv-green)]"/>
      <div className="grow"><b>{current?.filePath || current?.check || '尚未安排项目级跟进'}</b>
        <small>{current && followState[current.state] + ' · ' + new Date(current.dueAt).toLocaleString() + ' · '}仅本机应用运行时核对</small></div>
      {current && <>
        {!confirmation && !editing && current.state === 'scheduled' && <button className={link} disabled={busy || !!gate} onClick={() => edit({ current })}>修改跟进</button>}
        {!editing && <button className={link} disabled={busy} onClick={() => confirm('cancel')}>取消跟进</button>}
        {confirmation === 'cancel' && <div role="alert">停止这条跟进并保留记录。已开始的核对无法撤回。
          <button className={link} disabled={busy} onClick={() => void mutate(async () => {
            const result = await api.cancelOwnerScheduledFollowUp({ projectId, id: current.id, expectedRevision: current.revision })
            if (!result.ok) throw new Error(result.error.message)
            confirm(null)
          }, '已取消本次跟进')}>确认取消跟进</button><button className={link} onClick={() => confirm(null)}>保留</button></div>}
      </>}
      {!editing && !current && !gate && <button className={link} onClick={() => edit({})}>安排持续跟进</button>}
    </div>
      {editing && !gate && <OwnerFollowUpEditor projectId={projectId} current={editing.current} preferredTime={view.preferredFollowUpTime}
        onSaved={() => { edit(null); refresh() }} onClose={() => edit(null)}/>}
      {snapshot.followUp?.taskId && <button className={link} onClick={() => {
        const f = snapshot.followUp!
        open({ id: f.id, title: f.check, taskId: f.taskId, target: { kind: 'followup', id: f.id } })
      }}>任务跟进 · {snapshot.followUp.check} ↗</button>}
    <div className="gv-row">
      <div className="grow"><b>本次授权</b><small>占额包含预留。范围变更、追加预算及外发需另行确认。</small></div>
      {budget && <span className="gv-pill">{usd(budget.committedMicros)} / {usd(budget.limitMicros)}</span>}
      <button className={link} onClick={() => open()}>核对授权与费用 ↗</button>
    </div>
    <div className="gv-row">
      <div className="gv-faces">{names.slice(0,2).map((name,i)=><span className="gv-face" key={i}>{name[0]}</span>)}</div>
      <div className="grow"><b>{names.join('、') || '项目助手'}</b>
        <small>{delegation ? 'Owner · ' + delegation.workspaceName + ' · ' + delegation.modelId : '尚未绑定管理授权'}</small></div>
      <button className={link} onClick={members}>成员</button>
    </div>
    <details className="my-2"><summary>预算与授权</summary>
      {budget && <div>{budget.scope === 'execution' ? '执行' : '项目'}占额 {usd(budget.committedMicros)} / {usd(budget.limitMicros)}
        <progress className="mt-2 block h-1.5 w-full accent-[var(--gv-green)]" aria-label="预算占额" max={budget.limitMicros} value={budget.committedMicros}/></div>}
      {delegation && <p>{delegation.workspaceName} · {delegation.modelId} · 管理授权截止 {new Date(delegation.expiresAt).toLocaleString()}</p>}
      {usage && <p>Owner 模型 · 已结算 {usd(usage.settledMicros)} · 在途预留 {usd(usage.inFlightMicros)} · 剩余 {usd(usage.remainingMicros)}</p>}
    </details>
    {decisions.length > 0 && <section className="mt-4"><h3 className="font-semibold">需要你决定</h3>
      {decisions.map(d => <button key={d.id} className={link} onClick={() => open(d, undefined, 'decisions')}>{d.title} ↗</button>)}</section>}
    <section><h2 className="gv-section">执行记录</h2>
      {view.followUps?.filter(f => f.id !== current?.id).map(f => {
        const notice = view.messages.find(m => m.eventId === 'owner-followup-skipped:' + f.id || m.eventId === 'owner-followup-superseded:' + f.id)
        return <div key={f.id} className="gv-trail gv-caption">
          <p>{followState[f.state]} · {f.check}</p>
          {notice && <button className="mt-1 text-left underline" onClick={() => open({ id: notice.id, title: f.check, taskId: notice.taskId, target: { kind: 'message', id: notice.id } })}>{notice.content} ↗</button>}
        </div>
      })}
      {!runs?.length && !view.followUps?.some(f => f.id !== current?.id) && <p>还没有执行记录。</p>}
      {runs?.slice(0, 6).map(r => <div key={r.id} className="gv-trail"><p>{r.title} · {runState[r.state]}</p>
        <p className="text-xs text-muted-foreground">{new Date(r.updatedAt).toLocaleString()} · {r.id}</p>
        {r.error && <p className="text-destructive">{r.error}</p>}</div>)}
    </section>
  </>
}
