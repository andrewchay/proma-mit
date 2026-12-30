import {RoomGuidancePanel} from './RoomGuidancePanel'
import {RoomReviewCard,verificationNotice,openRoomDrafts} from './RoomReviewCard'
import { ThreadEntries, useSharedThread } from '../agent/ProjectThread'
import {ParagraphVersions} from './ParagraphVersions'
import {approvedRoomReview,recheckTargets} from '@gravitas/shared'
import {Feedback} from './Feedback'
import {roomFeedback} from './work-check'
import { outdatedReportRefs, isRestrictedAdapter, workbenchAdapters, type WorkspaceSession } from '@gravitas/shared'
import * as React from 'react'
import { atom, useAtom } from 'jotai'
import type { RoomPreview, RoomFailure, AgentEmployeeResult, RoomContextManifest, RoomAudience, RoomAgent, RoomEdit, RoomCommand, RoomResult, Snapshot } from '@gravitas/shared'

export const labels = { user: '我', analyst: '分析员', reviewer: '复核员', system: '系统', independent: '独立分析与复核', discussion: '全体讨论' }
const status = { working: '核对中', interrupted: '已中断', done: '已交卷', failed: '调用失败或引文无效' }
const failureText: Record<RoomFailure, string> = {
  limit: '模型输出达到上限，未收到完整答卷。请缩小问题范围或换用其他模型。',
  unchanged: '改稿与原文相同，未生成新版本。请明确需要修改的内容。',
  unsupported: '复核意见缺少可检查的依据。请重新复核。',
  format: '答卷格式无效，未发布本轮结论。',
  citation: '引文缺失或超出范围，改稿须保留原段和异议的依据。',
  access: '工作区权限或成员配置已变化，请重新确认绑定。',
  provider: '未收到模型答复，请检查渠道和连接。',
}
export const roomWatchTarget=atom<string|null>(null)

function WatchStatus({health}:{health?:import('@gravitas/shared').RoomWatchHealth}) {
  const time=(at?:number)=>at?new Date(at).toLocaleString():'未知'
  const labels={unknown:'尚无检查记录',ok:'核对正常',overdue:'检查中断，文件变化未知',timeout:'检查超时，文件变化未知',
    expired:'授权已到期',paused:'已暂停',changed:'发现换版',stopped:'检查已停止',unavailable:'原件无法核验'}
  return <div className="space-y-1" data-watch-state={health?.state??'unknown'}>
    <p>{labels[health?.state??'unknown']} · 最近成功 {time(health?.lastSuccess)}</p>
    {health?.nextDue && health.state==='ok' && <p>下次计划 {time(health.nextDue)}</p>}
    {health?.gapFrom && <p className="text-amber-700 dark:text-amber-300">
      未覆盖时段 {time(health.gapFrom)} 至 {health.gapTo?time(health.gapTo):'现在'}
    </p>}
  </div>
}

const operationStatus = { pending: '待批准', dispatched: '已派发', unknown: '结果未知，请核对页面', reconciled: '已人工核对', verified: '已核对控件，请重新读取指标', cancelled: '已取消' }
const btn = 'rounded-md bg-background px-2 py-1 text-primary shadow-sm disabled:opacity-50'
export function useRoomField<T>(initial: T) {
  const source = React.useRef(initial)
  return useAtom(React.useMemo(() => atom<T>(source.current), []))
}

function Manifest({context}: {context: RoomContextManifest}) {
  return <details className="break-words text-muted-foreground">
    <summary className="cursor-pointer">{context.employee?.name ?? labels[context.agent]} · 上下文清单</summary>
    <p>{context.destination} · {context.evidenceRefs.length} 份引用 · {context.historyRounds.length} 轮历史</p>
    <p>无工具、检索或私有记忆。{context.employee && '员工配置 ' + new Date(context.employee.updatedAt).toLocaleString()}</p>
    <p>系统指令 · {context.system}</p>
    <p>引用 · {context.evidenceRefs.join('、')}</p>
    {context.historyRounds.length > 0 && <p>历史 · {context.historyRounds.join('、')}</p>}
    <p>请求正文摘要值 · {context.promptDigest}</p>
  </details>
}

// 摘录只取自主进程生成的本轮请求，不能用此刻页面内容代替已冻结的资料。
function IndependentPreview({ preview, children }: { preview: RoomPreview; children: React.ReactNode }) {
  const shared = useSharedThread()
  const evidence = React.useMemo(() => {
    try {
      const { materials, history, reportTask, archived, 用户确认口径 } = JSON.parse(preview.prompt)
      if (用户确认口径 || !Array.isArray(history) || history.length || reportTask ||
        !Array.isArray(materials) || !materials.length || !materials.every(m =>
          typeof m?.title === 'string' && typeof m.text === 'string' && typeof m.version === 'string')) return null
      return { materials: materials as {title:string;text:string;version:string}[], archived: !!archived }
    } catch { return null }
  }, [preview.prompt])
  if (!evidence || preview.contexts?.length !== 2 || preview.contexts.some(c => c.historyRounds.length)) return <>{children}</>
  return <section className="gv-blind">
    {!shared && <strong>确认独立核对</strong>}
    {preview.contexts.map(c => <div key={c.agent} className="gv-member-line" data-role={c.agent}>
      <span className="gv-face">{c.agent==='analyst'?'析':'核'}</span>
      <div className="min-w-0 flex-1">
        <b>{c.employee ? c.employee.name+' · ' : ''}{labels[c.agent]}</b>
        <div>{c.destination}</div>
      </div>
      <span className="gv-pill">只读</span>
    </div>)}
    <div aria-label="双方收到的证据" className="gv-scroll">
      <b>{evidence.archived ? '双方收到的历史摘录' : '双方收到相同的证据'}</b>
      {evidence.materials.map((m,i) => <div key={i}>
        <span className="gv-pill">{m.title} · {m.version.slice(0,8)}</span>
        <p className="whitespace-pre-wrap">{m.text}</p>
      </div>)}
    </div>
    <p>双方独立作答，交卷后公开。不会提供彼此的结论、聊天记录、私有记忆、工具或检索。</p>
    <details><summary>查看完整发送内容与上下文清单</summary>{children}</details>
    <span>共 {preview.agents.length} 次只读调用，可能产生费用。</span>
  </section>
}

function RoomOptions({compact,children}:{compact:boolean;children:React.ReactNode}) {
  if (!compact) return <>{children}</>
  return <details className="gv-options space-y-2"><summary>成员、模型与协同记录</summary>{children}</details>
}

function Confirmation({open, cancel, children}: {open:boolean; cancel:()=>void; children:React.ReactNode}) {
  const ref = React.useRef<HTMLDialogElement>(null)
  React.useLayoutEffect(() => {
    const dialog = ref.current
    if (!dialog || !open) return
    dialog.showModal()
    return () => dialog.close()
  }, [open])
  if (!open) return <>{children}</>
  return <dialog ref={ref} aria-label="确认协同请求" className="gv-review gv-scroll"
    onCancel={e=>{e.preventDefault();cancel()}}>{children}</dialog>
}

interface Props {
  compose?: () => void
  embedded?: boolean
  invitation?: number
  workspaceId: string
  active: boolean
  sessionId: string
  snapshot: Snapshot | null
  channelId?: string | null
  modelId?: string | null
  choices?: {channelId:string;modelId:string;label:string}[]
}

export function WorkspaceRoomPanel({ compose, embedded, invitation = 0, workspaceId, active, sessionId, snapshot, channelId:currentChannel, modelId:currentModel, choices=[] }: Props) {
  const shared = useSharedThread()
  function focusComposer() {
    if (!active) compose?.()
    requestAnimationFrame(()=>input.current?.focus())
  }
  const [fix,updateFix] = useRoomField<{id:string;reason:string;snapshotId:string} | undefined>(undefined)
  const [target,setTarget]=useAtom(roomWatchTarget)
  const targetRef=React.useRef<HTMLDivElement>(null)
  const [picked,setPicked] = useRoomField('')
  const selected = choices.find(c=>JSON.stringify([c.channelId,c.modelId])===picked)
  const channelId = picked ? selected?.channelId : currentChannel
  const modelId = picked ? selected?.modelId : currentModel
  const [employees, setEmployees] = useRoomField<Pick<AgentEmployeeResult,'id'|'name'|'modelId'>[]>([])
  const [result, setResult] = useRoomField<RoomResult | null>(null)
  function setFix(next: typeof fix) {
    updateFix(next)
    setResult(old=>old?.correction ? {...old,correction:undefined} : old)
  }
  const transfer=result?.transferPreview
  const correction = fix?.snapshotId===snapshot?.snapshotId ? result?.correction : undefined
  const [audience, setAudience] = useRoomField<RoomAudience>('independent')
  const [editingDraft, setManual] = useRoomField<{draftId:string; text:string; revision:number} | undefined>(undefined)
  const [task, setTask] = useRoomField<{agent:RoomAgent; roundId:string; title:string} | undefined>(undefined)
  const [historyPick, setHistoryPick] = useRoomField<{roundId:string; frozenId?:string} | undefined>(undefined)
  const [edit, setEdit] = useRoomField<RoomEdit | undefined>(undefined)
  const input = React.useRef<HTMLTextAreaElement>(null)
  const [question, setQuestion] = useRoomField('')
  const [busy, setBusy] = useRoomField(false)
  const [error, setError] = useRoomField('')
  const [feedback,setFeedback]=useRoomField<{id:string;text:string}|null>(null)
  const [previewKey, setPreviewKey] = useRoomField('')
  const room = result?.room
  React.useEffect(()=>{
    if (!active || !target || !room || !targetRef.current) return
    targetRef.current.focus()
    targetRef.current.scrollIntoView({block:'center'})
    setTarget(null)
  },[active,target,room,setTarget])
  const report = room?.reports?.at(-1)
  const drafts=room ? openRoomDrafts(room) : []
  const reviewPanel=React.useRef<HTMLElement>(null)
  const reportPanel = React.useRef<HTMLElement>(null)
  const affected = React.useMemo(()=>outdatedReportRefs(room),[room])
  const blockedReview = room && report?.paragraphs.some(p => p.reviewId &&
    !approvedRoomReview(room,room.rounds.find(r=>r.id===p.reviewId),p.roundId,p.id))
  const canTransfer = !affected.size && !blockedReview && !!report?.paragraphs.length &&
    report.paragraphs.every(p => p.reviewId) && !room?.operations.some(op=>op.state==='unknown'||op.state==='dispatched')
  const manual = editingDraft?.revision === room?.revision ? editingDraft : undefined
  const archive = historyPick?.frozenId === snapshot?.snapshotId && historyPick
    ? room?.rounds.find(r => r.id === historyPick.roundId) : undefined
  const key = JSON.stringify([archive?.id, edit, question, audience, snapshot?.snapshotId, channelId, modelId])
  const pendingRecheck=key===previewKey && result?.preview?.recheck ? result.preview : undefined
  const preview = !pendingRecheck && key === previewKey ? result?.preview : undefined
  const confirmation = React.useRef<HTMLDivElement>(null)
  React.useLayoutEffect(() => {
    if (!shared && embedded && preview?.token) confirmation.current?.scrollIntoView({block:'start'})
  }, [embedded, shared, preview?.token])
  const api = window.electronAPI.workbenchBrowser
  const last = room?.rounds.at(-1)
  const running = last?.replies.some(reply => reply.state === 'working')
  // 收起后保留问题和会话，离开时已确认过的上下文不能自动复用。
  const activation = React.useRef(0)
  React.useLayoutEffect(() => {
    if (!active) {
      activation.current++
      setPreviewKey('')
    }
  }, [active, setPreviewKey])
  const handledInvitation = React.useRef(invitation)
  React.useLayoutEffect(() => {
    if (!active || !room || invitation === handledInvitation.current) return
    handledInvitation.current = invitation
    if (busy || running || manual || edit) {
      setError('请先完成当前协同或取消修订，再邀请两位成员独立核对。')
      input.current?.closest('aside')?.scrollTo({ top: 0 })
      return
    }
    setHistoryPick(undefined)
    setAudience('independent')
    setPreviewKey('')
    setError('')
    input.current?.focus()
    input.current?.scrollIntoView({ block: 'center' })
  }, [active, room, invitation, busy, running, manual, edit, setHistoryPick, setAudience, setPreviewKey, setError])
  React.useEffect(() => {
    if (!active && !shared) return
    let live = true
    void window.electronAPI.paa.agentEmployees?.list().then(items => {
      if (live) setEmployees(items.filter(item => {
        const ids = item.workspaceIds ?? (item.workspaceId ? [item.workspaceId] : [])
        return item.runtime === 'ai-sdk' && item.enabled && item.modelId && (!ids.length || ids.includes(workspaceId))
      }).map(({id,name,modelId})=>({id,name,modelId})))
    }).catch(() => { if (live) setError('读取 AI 员工失败，已绑定成员不会自动替换') })
    const read = async () => {
      try {
        const next = await api.room(sessionId, { kind: 'read' })
        if (live) setResult(old => {
          if (!old || old.room.revision < next.room.revision) return next
          if (old.room.revision === next.room.revision && (JSON.stringify(old.projectTasks) !== JSON.stringify(next.projectTasks)
            || JSON.stringify(old.watchHealth)!==JSON.stringify(next.watchHealth))) {
            return {...old,projectTasks:next.projectTasks,watchHealth:next.watchHealth}
          }
          return old
        })
      } catch (cause) {
        if (live) { setError(String(cause)); setResult(null) }
      }
    }
    void read()
    const timer = setInterval(() => void read(), running ? 600 : 3500)
    return () => { live = false; clearInterval(timer) }
  }, [active, shared, workspaceId, sessionId, api, running, setError, setResult, setEmployees])

  async function act(command: RoomCommand) {
    if (manual && !['reviseDraft','pause','locate','exportReport'].includes(command.kind)) {
      setError('请先另存送审稿或取消编辑')
      return
    }
    if (!active) compose?.()
    setBusy(true)
    setFeedback(null)
    setError('')
    const view = activation.current
    const receipt=command.kind==='checkOwnerFile'?command.id:command.kind==='locate'?command.evidenceId:command.kind==='exportReport'?command.artifactId:undefined
    try {
      const next = await api.room(sessionId, command)
      setResult(old => old && old.room.revision > next.room.revision ? old : next)
      if (receipt && next.notice) setFeedback({id:receipt,text:next.notice})
      setPreviewKey(view===activation.current && next.preview ? key : '')
      if (command.kind === 'reviseDraft') { setManual(undefined); setEdit(undefined) }
      if (command.kind==='correct' && next.notice) {
        setFix(undefined); setHistoryPick(undefined); setFeedback({id:command.evidenceId,text:next.notice})
      }
      if (command.kind === 'taskDraft') setTask(undefined)
      if (command.kind === 'submit') {
        if (pendingRecheck) setHistoryPick(undefined)
        setQuestion(''); setEdit(undefined)
      }
    } catch (cause) {
      if (command.kind==='submit') setResult(old=>old?{...old,preview:undefined}:old)
      if (command.kind==='transfer') setResult(old=>old ? {...old,transferPreview:undefined} : old)
      if (command.kind==='correct') setResult(old=>old ? {...old,correction:undefined} : old)
      if (receipt) setFeedback({id:receipt,text:String(cause)})
      else setError(String(cause))
      setPreviewKey('')
    }
    finally { setBusy(false) }
  }

  function startEdit(task: RoomEdit, agent: RoomAgent) {
    setEdit(task)
    setAudience(agent)
    setPreviewKey('')
    setQuestion(task.retryReviewId ? '请按复核意见再次核实并改写，列出关键计算与决策，保留全部引用。限160字。' : task.draftId ? '请独立核对修订与全部引用，明确能否采用。' : '请改写这段，补上统计口径与计算依据。')
    focusComposer()
  }

  const payload = preview && <>
          <p className="break-words">{preview.destination} · {preview.agents.length} 次只读调用</p>
          {preview.contexts?.map(c => <Manifest key={c.agent} context={c}/>)}
          <pre aria-label="协同发送内容" className="max-h-40 overflow-auto whitespace-pre-wrap break-words font-sans">{preview.prompt}</pre>
  </>
  return <aside aria-label="双人协同" className={embedded ? 'gv-collab gv-scroll space-y-3' : 'h-[560px] space-y-3 overflow-auto bg-muted/35 p-3 text-xs'}>
    {!room && !error && <p role="status">正在核对项目和成员…</p>}
    {error && <p role="alert" className="break-words text-destructive">{error}</p>}
    {room && <>
      <RoomOptions compact={shared}>
      {!shared && <div className="gv-room-head flex items-center gap-2">
        <strong className="mr-auto text-sm">项目协同空间</strong>
        <span className="text-muted-foreground">修订 {room.revision}</span>
        <button className={btn} onClick={() => void act(room.paused ? {kind:'resume', revision:room.revision} : {kind:'pause'})}>
          {room.paused ? '恢复协同' : '我来接管'}
        </button>
      </div>}
      <Feedback data={roomFeedback(room)}/>
      {room.rounds.some(r=>r.audience==='independent'&&r.replies.some(m=>m.dissent))&&
        <details className="space-y-1">
          <summary className="cursor-pointer">分歧跟踪 · 标记处理不会改变审核结论</summary>
          {room.rounds.filter(r=>r.audience==='independent'&&r.replies.every(m=>m.state==='done')&&r.replies.some(m=>m.dissent)).reverse().map(r=>{
            const stale=r.evidence.some(id=>room.outdated.includes(id))
            return <div key={r.id} className="space-y-1 rounded-md bg-card p-2">
              <p>{stale?'引用换版':r.resolvedAt?'已处理':'待跟进'} · {r.question}</p>
              <button className={btn} onClick={e=>focusRoomRecord(e.currentTarget,r.id)}>查看双方判断</button>
              {!stale&&<button className={btn} disabled={busy||running||room.paused}
                onClick={()=>void act({kind:'resolveDiscussion',revision:room.revision,roundId:r.id,resolved:!r.resolvedAt})}>
                {r.resolvedAt?'重新跟进':'标为已处理'}</button>}
            </div>
          })}
        </details>}
      {!room.rounds.length&&<section aria-label="开始协同" className="space-y-1 rounded-lg bg-card p-3">
        <strong>第一次双人核对</strong>
        <p>1 · {snapshot?'已选择资料，请确认选区。':'请先读取网页或在资料对照中选择资料。'}</p>
        <p>2 · {(['analyst','reviewer'] as const).map(agent=>{
          const bound=room.bindings?.[agent]
          return labels[agent]+' '+(bound?employees.some(e=>e.id===bound.id&&e.modelId===bound.modelId)?bound.modelId:'请重新绑定':
            modelId&&channelId?'临时席位 '+modelId:'待选模型')
        }).join(' · ')}</p>
        <p>3 · 输入问题，预览每位成员收到的内容。确认后才会调用模型，双方交卷后可以讨论。</p>
      </section>}
      {report && affected.size>0 && <section aria-label="待复核报告" className="space-y-1 rounded-xl border border-amber-600/50 p-3">
        <strong>第 {report.version} 版报告需重新复核</strong>
        <p>请选取新版资料，改写受影响的段落并交叉复核。原转交不会自动续用。</p>
        {room.evidence.filter(e=>affected.has(e.id)).map(e=><button key={e.id} className={btn}
          onClick={ev=>focusRoomRecord(ev.currentTarget,e.id)}>查看原引用 · {e.title} · {e.location}</button>)}
      </section>}
      <div className="flex flex-wrap gap-2">{room.members.map(member => {
        const reply = last?.userEditOf ? undefined : last?.replies.find(m => m.agent === member)
        return <span key={member} className="rounded-full bg-card px-2 py-1 shadow-sm">{member === 'user' ? '我' : room.bindings?.[member]?.name ?? labels[member]} · {room.paused ? '暂停' : reply ? status[reply.state] : '就绪'}</span>
      })}</div>
      <details className="space-y-2">
        <summary className="cursor-pointer">成员设置 · 绑定 AI 员工</summary>
        <p>仅列出本工作区可用且指定了模型的 AI SDK 员工。按各自渠道只读核对，不载入私人记忆、技能或自定义提示。</p>
        {(['analyst','reviewer'] as const).map(agent => {
          const selected = room.bindings?.[agent]
          const grant = room.filterGrants?.[agent]
          return <div key={agent} className="space-y-1 border-t pt-2">{labels[agent]}
            <select aria-label={labels[agent]} className="w-full rounded-md bg-card p-2" value={selected?.id ?? ''} disabled={busy || running}
              onChange={e => void act({kind:'bind',revision:room.revision,agent,employeeId:e.target.value || null})}>
              <option value="">临时只读席位</option>
              {selected && !employees.some(e=>e.id===selected.id) && <option value={selected.id}>{selected.name} · 待核对</option>}
              {employees.map(employee => <option key={employee.id} value={employee.id}>{employee.name} · {employee.modelId}</option>)}
            </select>
            <button type="button" className={btn} disabled={busy || (!grant && (room.paused || running || (!selected && (!channelId || !modelId))))}
              onClick={()=>void act({kind:'permission',agent,allow:!grant,modelId:selected?.modelId ?? modelId ?? '',
                channelId:selected?.channelId ?? channelId ?? '',revision:room.revision})}>
              {grant ? '撤销' : '允许'}{labels[agent]}申请切换筛选
            </button>
            {grant && <span>仅本次 · {grant.modelId} · 每次仍需批准</span>}
            {selected && <button className={btn} disabled={busy || running}
              onClick={() => void act({kind:'bind',revision:room.revision,agent,employeeId:selected.id})}>重新绑定</button>}
            <p className="text-muted-foreground">限制成员读取后，0.14.191 之前的版本无法打开此协同记录。</p>
            <div className="flex flex-wrap gap-2">{Object.keys(workbenchAdapters).filter(isRestrictedAdapter).map(resource=>{
              const denied=room.deniedResources?.[agent]?.includes(resource)
              return <button key={resource} type="button" className={btn} disabled={busy || (!!denied && (running || room.paused))}
                onClick={()=>void act({kind:'resourceAccess',resource,agent,allow:!!denied,revision:room.revision})}>
                {denied?'允许':'禁止'}{labels[agent]}读取{workbenchAdapters[resource].name}</button>
            })}</div>
          </div>
        })}
        <p>读取限制保存在本协同空间，换成员后仍按席位生效。允许后也只发送本轮确认的选区。撤权无法收回已发出的内容。</p>
      </details>
      {(!room.bindings?.analyst || !room.bindings?.reviewer) && <label className="block">
        临时席位模型
        <select className="mt-1 w-full rounded-md bg-muted px-2 py-1.5" value={picked} aria-label="临时席位模型"
          onChange={event=>{ setPicked(event.target.value); setPreviewKey('') }}>
          <option value="">{currentChannel && currentModel ? '沿用当前模型 · '+currentModel : '请选择模型或绑定两名员工'}</option>
          {picked && !selected && <option value={picked} disabled>模型不可用，请重新选择</option>}
          {choices.map(c=>{
            const id=JSON.stringify([c.channelId,c.modelId])
            return <option key={id} value={id}>{c.label}</option>
          })}
        </select>
      </label>}
      <RoomTimeline room={room}/>
      </RoomOptions>
      <nav aria-label="协同进度" className="sticky top-0 z-10 flex flex-wrap items-center gap-2 rounded-lg bg-card p-2 shadow-sm">
        {shared ? <button className={btn} onClick={() => void act(room.paused ? {kind:'resume',revision:room.revision} : {kind:'pause'})}>{room.paused ? '恢复协同' : '我来接管'}</button>
          : <button className={btn} onClick={() => focusComposer()}>向成员提问</button>}
        {last && <button className={btn} onClick={e => focusRoomRecord(e.currentTarget, last.id)}>
          {running ? '成员处理中' : last.replies.some(m => m.state !== 'done') ? '查看中断' :
            last.replies.some(m => m.dissent) ? '查看异议' : '查看最新判断'}
        </button>}
        {report && <button className={btn} onClick={() => {
          reportPanel.current?.focus()
          reportPanel.current?.scrollIntoView({ block: 'start' })
        }}>报告 v{report.version} · {affected.size || blockedReview ? '待复核' :
          report.paragraphs.every(p => p.reviewId) ? '已交叉复核' : '草稿'}</button>}
        {drafts.length>0 && <button className={btn} onClick={e=>{
          const panel=reviewPanel.current
          if (!panel) return
          panel.style.scrollMarginTop=((e.currentTarget.closest('nav')?.offsetHeight??84)+12)+'px'
          panel.focus({preventScroll:true})
          panel.scrollIntoView({block:'start'})
        }}>审阅修订 · {drafts.length}</button>}
      </nav>
      <RoomReviewCard room={room} open={drafts} panel={reviewPanel} disabled={busy||running||room.paused||!!manual}
        act={act} locate={focusRoomRecord}/>

      <RoomGuidancePanel key={room.id} room={room} act={act} disabled={busy||running||room.paused||!!manual}/>
      {shared && !room.rounds.length && !snapshot && !archive && <p className="gv-start">第一次双人核对 · 先读取当前页、选区或对照资料</p>}
      <div className="gv-room-form space-y-2 rounded-xl bg-card p-3 shadow-sm">
        {archive ? <div className="rounded-md bg-muted p-2">
          <p>已选历史摘录 · {new Date(archive.at).toLocaleString()} · 本轮不可操作网页</p>
          <button className={btn} onClick={() => {setHistoryPick(undefined); setPreviewKey('')}}>取消历史引用</button>
        </div> : <p className="text-muted-foreground">{snapshot ? '共享当前引用 · ' + snapshot.version.slice(0, 10) : '请读取当前页、选中文字，或在资料对照中选择「引用到提问」。'}</p>}
         {edit && <p>报告第 {edit.version} 版 · {edit.retryReviewId ? '按复核意见再改' : edit.draftId ? '独立复核改稿' : '改写所选段落'}
          <button className={btn} onClick={() => {setEdit(undefined); setQuestion(''); setPreviewKey('')}}>取消修订</button>
        </p>}
        <select disabled={!!edit?.draftId || !!edit?.retryReviewId} aria-label="参与成员"  className="w-full rounded-md bg-muted px-2 py-1.5" value={audience}
          onChange={e => { setAudience(e.target.value as RoomAudience); setPreviewKey('') }}>
          {!edit && <><option value="independent">分析员 + 复核员 · 独立交卷</option>
          <option value="discussion">全体讨论 · 共享本版已发表结论</option></>}
          <option value="analyst">只问分析员</option>
          <option value="reviewer">只问复核员</option>
        </select>
        <textarea ref={input} aria-label="协同问题" rows={2} className="w-full resize-y rounded-md bg-muted/50 p-2" value={question} maxLength={4000}
          placeholder="请核对这两个指标的统计口径和分母" onChange={e => { setQuestion(e.target.value); setPreviewKey('') }}/>
        <Confirmation open={shared && active && !!preview} cancel={()=>setPreviewKey('')}>
        {preview && <div ref={confirmation} className="gv-confirmation space-y-2">
          {shared && <><strong>{audience==='independent' ? '确认独立核对' : '确认本轮发送内容'}</strong><p className="gv-review-question">{question}</p></>}
          {embedded && audience==='independent' && !edit ?
            <IndependentPreview preview={preview}>{payload}</IndependentPreview> : payload}
          <p>本机保存引用和结论，受控摘录原文不入档。结论可能包含资料内容。{(!shared || audience!=='independent') && '模型调用可能产生费用。'}</p>
        </div>}
        <div className="flex items-center gap-2">
          <button className="rounded-md bg-primary px-3 py-1.5 text-primary-foreground disabled:opacity-40"
            disabled={busy || running || room.paused || (!snapshot && !archive) || !question.trim()}
            onClick={() => {
              const assigned = audience === 'analyst' || audience === 'reviewer' ? room.bindings?.[audience] : room.bindings?.analyst && room.bindings.reviewer
              if ((!snapshot && !archive) || (!assigned && (!modelId || !channelId))) return setError('请先读取资料，并选择临时席位模型或绑定 AI 员工')
              void act(preview ? {kind:'submit',revision:room.revision,token:preview.token} :
                {kind:'preview',revision:room.revision,ask:{edit,archiveRoundId:archive?.id,snapshotId:archive ? '' : snapshot!.snapshotId,channelId:channelId ?? '',modelId:modelId ?? '',question:question.trim(),audience}})
            }}>{preview ? '确认发给成员' : '预览协同请求'}</button>
          {preview && <button className={btn} onClick={() => setPreviewKey('')}>取消</button>}
        </div>
        </Confirmation>
      </div>
      <ThreadEntries tailAt={Math.max(last?.at ?? 0, report?.at ?? 0)} tail={<>
      {!!room.taskLinks?.length && <section aria-label="协同待办" className="space-y-2 rounded-xl bg-card p-3">
        <strong>项目待办 · {room.taskLinks.length}</strong>
        {room.taskLinks.map(link=>{
          const item = result?.projectTasks?.find(t=>t.taskId===link.taskId)
          const stale = link.evidenceRefs.some(ref=>room.outdated.includes(ref))
          return <div tabIndex={-1} data-room-ref={link.taskId} key={link.taskId} className="space-y-1">
            <p className="break-words">{item?.title ?? link.title} · {item ?
              {draft:'项目草稿',changed:'草稿已修改，请核对项目',confirmed:'已加入项目',missing:'已移除或未写入，未重建'}[item.status] : '读取中'}</p>
            {stale && <p className="text-amber-600">待办引用换版，请复核项目中的任务</p>}
            {item?.status==='draft' && <>
              <button className={btn} disabled={busy || stale || room.paused} onClick={() =>
                void act({kind:'taskConfirm',taskId:link.taskId,revision:room.revision})}>确认加入项目待办</button>
              <button className={btn} disabled={busy || room.paused} onClick={() =>
                void act({kind:'taskReject',taskId:link.taskId,revision:room.revision})}>放弃项目草稿</button>
            </>}
          </div>
        })}
      </section>}
      {[...room.operations].reverse().map(op => <div tabIndex={-1} data-room-ref={op.id} key={op.id} className="space-y-2 rounded-xl bg-card p-3 shadow-sm">
        <p className="break-words">{labels[op.actor]}申请切换{op.filter}到「<bdi>{op.value}</bdi>」 · {operationStatus[op.state]}</p>
        {op.state === 'pending' && <>
          <p>会触发当前网页的筛选事件。仅批准本次操作。</p>
          <button className={btn} disabled={busy || running || room.paused || room.operations.some(o => o.state === 'unknown')}
            onClick={() => void act({kind:'approve',operationId:op.id,revision:room.revision})}>批准切换</button>
          <button className={btn} disabled={busy} onClick={() => void act({kind:'reject',operationId:op.id,revision:room.revision})}>拒绝</button>
        </>}
        {op.state === 'unknown' && <button className={btn} disabled={busy}
          onClick={() => void act({kind:'reconcile',operationId:op.id,revision:room.revision})}>已人工核对，不重发</button>}
      </div>)}
      {report && <section aria-label="共同报告" tabIndex={-1} ref={reportPanel} className="scroll-mt-16 space-y-2 rounded-xl bg-card p-3">
        <strong>共同报告 · 第 {report.version} 版</strong>
        <div className="space-y-2 border-t pt-2">
          <p>全部段落交叉复核后可转交。受控来源不参与转交。</p>
          {(['owner','storyboard'] as const).map(destination=>{
            const existing=room.transfers?.some(t=>t.destination===destination && t.version===report.version && !['cancelled','blocked'].includes(t.state))
            return !existing && <button key={destination} className={btn} disabled={!canTransfer || busy || running || room.paused}
              onClick={()=>void act({kind:'transfer',destination,artifactId:report.artifactId,version:report.version,revision:room.revision})}>
              {destination==='owner'?'预览 Owner 跟进':'预览本机分镜'}</button>
          })}
          {transfer && canTransfer && <div className="space-y-2 rounded border p-2">
            <strong>第 {transfer.version} 版 · {transfer.destination==='owner'?'项目 Owner':'本机选题'}</strong>
            <p>{transfer.destination==='owner'?'仅向现有 Owner 对话登记版本与引用编号。当空间再次读取并发现变化或报告更新时提醒一次。不会后台抓取或调用模型。':'以下画面说明和字幕将写入本机新媒体选题。不会调用模型、生成成片或发布。'}</p>
            {transfer.locations.map((location,i)=><div key={i} className="break-words">{location}
              {transfer.shots && <p>镜头 {i+1} · {transfer.shots[i]?.seconds} 秒 · {transfer.shots[i]?.visual}<br/>字幕「{transfer.shots[i]?.subtitle}」</p>}
            </div>)}
            <button className={btn} disabled={busy || running || room.paused}
              onClick={()=>void act({kind:'transfer',revision:room.revision,version:transfer.version,artifactId:transfer.artifactId,destination:transfer.destination,token:transfer.token})}>
              {transfer.destination==='owner'?'确认交给 Owner':'确认保存分镜'}</button>
            <button className={btn} onClick={()=>setResult(old=>old?{...old,transferPreview:undefined}:old)}>取消转交</button>
          </div>}
          {room.transfers?.map(t=><div tabIndex={-1} data-room-ref={t.id} key={t.id} className="break-words"
            ref={t.fileWatch?.id===target?targetRef:undefined}>
            {t.destination==='owner'?'项目 Owner':'本机分镜'} · 第 {t.version} 版 · {{
              pending:'待核对回执',watching:'跟进变化中',saved:'已保存',changed:'来源或报告已变更，需重新复核',
              cancelled:'已停止',blocked:'Owner 或目标已变化，需重新确认',
            }[t.state]} {t.topicId}
            {t.fileWatch && <WatchStatus health={result?.watchHealth?.[t.fileWatch.id]}/>}
            {t.destination==='owner' && t.state==='watching' && room.evidence.some(e=>e.adapter==='file' && t.evidenceRefs.includes(e.id)) &&
              <div className="mt-1 space-y-1 rounded-lg bg-muted/50 p-2">
                {t.fileWatch?.status==='active' ? <>
                  <p>{room.paused?'已暂停':'计划每分钟核对'} · {(t.fileWatch.sourceIds??[t.fileWatch.sourceId]).map(id=>room.evidence.find(e=>e.sourceId===id)?.title).join('、')}
                    {' · 至 '}{new Date(t.fileWatch.expiresAt).toLocaleString()}</p>
                  {t.fileWatch.warnedAt&&<p role="status">授权即将到期。要继续跟进，请停止检查并重新选择原件。</p>}
                  <button className={btn} disabled={busy || room.paused}
                    onClick={()=>void act({kind:'checkOwnerFile',id:t.id,revision:room.revision})}>立即核对文件</button>
                  <button className={btn} disabled={busy}
                    onClick={()=>void act({kind:'stopOwnerFile',id:t.id,revision:room.revision})}>停止文件检查</button>
                  {feedback?.id===t.id && <p role="status">{feedback.text}</p>}
                </> : <>
                  <p>{t.fileWatch?.status==='expired'?'文件授权已到期。':''}当前只在工作台发现变化时提醒。可同时选择报告引用的 1 至 8 份原文件，允许应用在运行时每分钟核对版本，持续 7 天。路径仅存本机，不调用模型。同组统一停止，任一换版需复核。多文件记录需 0.14.196 或更新版本。</p>
                  <button className={btn} disabled={busy || room.paused || running}
                    onClick={()=>void act({kind:'watchOwnerFile',id:t.id,revision:room.revision})}>选择原文件并启用检查</button>
                </>}
              </div>}
            {t.fileWatch?.status==='unavailable' && <p>原件失联或授权丢失。请将文件放回原路径，再从待复核段落选择原件。旧批准不会恢复。</p>}
            {t.destination==='owner' && (t.state==='watching'||t.state==='pending') &&
              <button className={btn} disabled={busy} onClick={()=>void act({kind:'stopOwner',id:t.id,revision:room.revision})}>停止跟进</button>}
            {t.destination==='storyboard' && t.state==='pending' &&
              <button className={btn} disabled={busy} onClick={()=>void act({kind:'checkStoryboard',id:t.id,revision:room.revision})}>只核对，不重建</button>}
          </div>)}
        </div>
        {[...room.reports].reverse().map(version => {
          const current = version === report
          const sections = version.paragraphs.map((p, i) => {
            const writer = room.rounds.find(r => r.id === p.roundId)
            const response = writer?.replies.find(m => m.agent === p.agent)
            const reviewRound = p.reviewId ? room.rounds.find(r => r.id === p.reviewId) : undefined
            const review = reviewRound?.replies[0]
            const ids = new Set([...(response?.citations ?? []), ...(review?.citations ?? [])])
            const refs = [...ids].map(id => room.evidence.find(s => s.id === id))
            const blocked = !!p.reviewId && !approvedRoomReview(room,reviewRound,p.roundId,p.id)
            const stale = !response || blocked || refs.some(s => !s || room.outdated.includes(s.id))
            const text = (blocked ? '【复核未通过】' : stale ? '【引用换版，待复核】' : '') + (response?.message ?? '') + '\n' +
              refs.map(s => s && s.title + ' · ' + s.location + ' · ' + s.version.slice(0, 10)).join('，')
            return {text,stale,blocked,block:<div key={p.id} className="mt-2 space-y-1 border-t pt-2">
              <p className="text-muted-foreground">第 {i + 1} 段 · {writer?.userEditOf ? '用户编辑' : labels[p.agent]}{p.reviewId && !stale && ' · 已交叉复核'}</p>
              <p className="whitespace-pre-wrap break-words">{text}</p>
              {current && !stale && response?.message && <ParagraphVersions key={version.version+'-'+p.id}
                room={room} part={p} currentText={response.message} disabled={busy||running||room.paused||!!manual} act={act}/>}
              {current && writer?.archiveRoundId && p.reviewId && room.rounds.find(r=>r.id===writer.archiveRoundId)?.recheck &&
                <details className="rounded-md bg-muted p-2">
                  <summary className="cursor-pointer">查看换版依据与审核记录</summary>
                  <p>修订基于第 {writer.edit?.version} 版 · 现收录于第 {version.version} 版</p>
                  <p>执笔 · {writer.contexts?.[0]?.employee?.name ?? labels[p.agent]} · {writer.contexts?.[0]?.modelId}</p>
                  <p>复核 · {room.rounds.find(r=>r.id===p.reviewId)?.contexts?.[0]?.employee?.name ?? (review && labels[review.agent])} · {review?.message}</p>
                  <button className={btn} onClick={event=>focusRoomRecord(event.currentTarget,writer.archiveRoundId!)}>查看两份原始判断</button>
                </details>}
              {current && stale && p.reviewId && refs.some(e=>e?.adapter==='file' && room.outdated.includes(e.id)) &&
                <button className={btn} disabled={busy || running || room.paused || !!manual || !!edit}
                  onClick={()=>void act({kind:'recheckFile',artifactId:version.artifactId,version:version.version,
                    paragraphId:p.id,revision:room.revision,channelId:channelId??'',modelId:modelId??''})}>
                  选择新版文件并预览双人核对</button>}
              {current && stale && !blocked && <p>请同时选择本段全部换版原件 · {[...new Set(refs.filter(e=>e?.adapter==='file'&&room.outdated.includes(e.id)).map(e=>e?.title))].join('、')}</p>}
              {current && pendingRecheck?.recheck?.paragraphId===p.id && <div aria-label="换版核对预览" className="space-y-2 rounded-lg bg-muted p-2">
                <strong>第 {i+1} 段 · 独立核对 · 2 次模型调用，可能产生费用</strong>
                {!!pendingRecheck.recheck.relatedParagraphs?.length&&<p>另有 {pendingRecheck.recheck.relatedParagraphs.length} 段引用完全一致，可共用这次核对，改写与采用仍逐段确认。</p>}
                <p>仅本机对照旧值。两位成员收到新版原文与其余历史摘录，看不到旧结论或对方判断。请核对行列和统计口径。</p>
                {pendingRecheck.recheck.changes.map(c=>{
                  const prior=room.evidence.find(e=>e.id===c.from)
                  return <p key={c.from}>原引用 · {prior?.location} · {prior?.version.slice(0,10)} · {prior?.text}</p>
                })}
                <p>{pendingRecheck.destination}</p>
                {pendingRecheck.contexts.map(c=><Manifest key={c.agent} context={c}/>)}
                <pre aria-label="换版实际发送内容" className="max-h-48 overflow-auto whitespace-pre-wrap break-words font-sans">{pendingRecheck.prompt}</pre>
                <button className={btn} disabled={busy || running || room.paused}
                  onClick={()=>void act({kind:'submit',revision:room.revision,token:pendingRecheck.token})}>确认独立核对新版</button>
                <button className={btn} disabled={busy} onClick={()=>setResult(old=>old?{...old,preview:undefined}:old)}>取消核对</button>
              </div>}
              {current && <button className={btn} disabled={busy || running || room.paused}
                onClick={() => {
                  if (stale) setHistoryPick(undefined)
                  startEdit({paragraphId:p.id,version:version.version},p.agent)
                }}>{stale && !blocked ? '用新版资料改写第' : '改写第'} {i + 1} 段</button>}
            </div>}
          })
          return current ? <div key={version.version}>{sections.map(s => s.block)}
            <button className={btn} onClick={() => void navigator.clipboard.writeText(sections.map(s => s.text).join('\n\n'))
              .then(() => setError('报告已复制'), () => setError('无法访问剪贴板，请手动复制'))}>复制报告</button>
            <button className={btn} title={room.paused?"恢复协同后再核对原件并导出":undefined} disabled={room.paused || busy || !report.artifactId || sections.some(s=>s.stale)} onClick={()=>void act({kind:'exportReport',artifactId:report.artifactId,
              version:version.version,revision:room.revision})}>导出 HTML 报告</button>
            <p className="text-muted-foreground">{sections.some(s=>s.blocked)?'有段落未通过复核，请重新改写并送审。':sections.some(s=>s.stale)?'引用已变化，请用新版资料改写并复核后再导出。':'仅包含报告正文、复核状态和来源版本。'}</p>
            {feedback && feedback.id===report.artifactId && <p role="status">{feedback.text}</p>}
          </div> : <details key={version.version}><summary>查看第 {version.version} 版</summary>{sections.map(s => s.block)}</details>
        })}
      </section>}
      </>} items={room.rounds.map(round => ({id:round.id,at:round.at,content:
      <section tabIndex={-1} data-room-ref={round.id} key={round.id} className="scroll-mt-16 space-y-2">
        <p className="text-muted-foreground">{round.userEditOf ? '用户' : labels[round.audience]} · {new Date(round.at).toLocaleString()}</p>
        <p className="gv-room-question break-words font-medium">{round.question}</p>
        {round.recheck && <div className="space-y-1 rounded-lg bg-muted p-2">
          <strong>换版核对 · 基于报告第 {round.recheck.version} 版</strong>
          {round.recheck.changes.map(c=>{
            const before=room.evidence.find(e=>e.id===c.from)
            const after=room.evidence.find(e=>e.id===c.to)
            return <p key={c.from}>{before?.location} · {before?.version.slice(0,8)} → {after?.version.slice(0,8)}
              <br/>{before?.text} → {after?.text}</p>
          })}
          {report && recheckTargets(room,round).length>0 && <>
            <p>{round.replies.some(m=>m.dissent)?'成员提出异议，请逐条核实。':'已独立交卷。'}改写会分享双方本次结论，采用前仍需另一位成员复核。</p>
            {recheckTargets(room,round).map(part=><button key={part.id} className={btn} disabled={busy || running || room.paused || !!manual}
              onClick={()=>{
                setHistoryPick({roundId:round.id,frozenId:snapshot?.snapshotId})
                startEdit({version:report.version,paragraphId:part.id},part.agent)
                setQuestion('逐项核对两份新判断和原始引用，解决分歧，用新版数值改写，说明证据限制。')
              }}>按双人核对结果改写{round.recheck?.relatedParagraphs?.length?'第 '+(report.paragraphs.indexOf(part)+1)+' 段':''}</button>)}
            <button className={btn} disabled={busy || running || room.paused || !!manual}
              onClick={()=>{
                setHistoryPick({roundId:round.id,frozenId:snapshot?.snapshotId})
                setAudience('discussion');setEdit(undefined);setQuestion('请比较两份判断，列出仍待确认的分歧和依据。')
                setPreviewKey('');focusComposer()
              }}>讨论本次分歧</button>
          </>}
        </div>}
        {round.archiveRoundId && <p>本轮基于历史摘录</p>}
        {round.evidence.every(id => !room.outdated.includes(id) && room.evidence.some(e=>e.id===id && e.allowArchive)) &&
          <><button className={btn} disabled={busy || running || room.paused} onClick={() => {
            setHistoryPick({roundId:round.id,frozenId:snapshot?.snapshotId})
            setPreviewKey('')
            focusComposer()
          }}>引用本轮原始资料</button>
            {round.audience==='independent'&&round.replies.every(m=>m.state==='done')&&(['analyst','reviewer'] as const).map(agent=>
              <button key={agent} className={btn} disabled={busy||running||room.paused||!!manual} onClick={()=>{
                setHistoryPick({roundId:round.id,frozenId:snapshot?.snapshotId})
                setEdit(undefined); setAudience(agent);setQuestion('请针对这轮判断说明依据和仍待确认的部分。')
                setPreviewKey('');focusComposer()
              }}>就本轮追问{labels[agent]}</button>)}</>}
        {shared && !round.recheck && round.audience==='independent' && round.replies.every(m=>m.state==='done') &&
          round.evidence.every(id=>!room.outdated.includes(id) && room.evidence.some(e=>e.id===id && e.allowArchive)) &&
          <button className="gv-button gv-primary" disabled={busy||running||room.paused||!!manual} onClick={()=>{
            setHistoryPick({roundId:round.id,frozenId:snapshot?.snapshotId})
            setEdit(undefined);setAudience('discussion');setPreviewKey('')
            setQuestion('请对照原始证据，讨论双方判断的差异和需要修订的结论。')
            focusComposer()
          }}>让两人讨论分歧</button>}
        {round.audience==='independent' && round.replies.some(m=>m.state!=='done') &&
          <p className="text-muted-foreground">两位成员交卷后再公开结果。若有中断，请重新预览并发起独立复核。</p>}
        {round.replies.map(m => <div key={m.agent} data-seat={m.agent} data-dissent={!!m.dissent} className="space-y-2 rounded-xl bg-card p-3 shadow-sm">
          {embedded && !round.userEditOf && <div className="gv-member-line">
            <span className="gv-face">{m.agent==='analyst'?'析':'核'}</span>
            <b>{round.contexts?.find(c=>c.agent===m.agent)?.employee?.name || labels[m.agent]}</b>
            <span className="gv-pill">{m.failure ? '未交卷' : status[m.state]}</span>
          </div>}
          {(!embedded || round.userEditOf) && <strong>{round.userEditOf ? '用户编辑 · 返工由' + labels[m.agent] + '负责' :
            labels[m.agent] + ' · ' + (m.failure ? '未交卷' : status[m.state])}</strong>}
          {m.failure && <p role="alert" className="text-destructive">{failureText[m.failure]}</p>}
          {m.dissent && <span className="ml-2 text-amber-600">{m.verdictConflict ? '正文与标记不一致，按异议待核对' : '有异议'}</span>}
          <p className="gv-room-answer whitespace-pre-wrap break-words">{m.message}</p>
          {round.contexts?.filter(c=>c.agent===m.agent).map(c=><Manifest key={c.agent} context={c}/>)}
          {m.citations.some(id=>room.outdated.includes(id)) && <span className="text-amber-600">引用已换版，待复核</span>}
          {m.state === 'done' && !m.citations.some(id => room.outdated.includes(id)) && <>
            {!round.edit && !room.taskLinks?.some(l=>l.roundId===round.id && l.agent===m.agent) &&
              (task?.roundId===round.id && task.agent===m.agent ?
                <div className="space-y-1">
                  <input aria-label="项目待办标题" maxLength={120} className="w-full rounded-md bg-muted p-2" value={task.title}
                    onChange={e=>setTask({...task,title:e.target.value})}/>
                  <p>仅保存标题、角色和引用编号。确认加入项目前不会派发。</p>
                  <button className={btn} disabled={busy || room.paused || !task.title.trim()}
                    onClick={()=>void act({kind:'taskDraft',...task,revision:room.revision})}>保存项目草稿</button>
                  <button className={btn} onClick={()=>setTask(undefined)}>取消</button>
                </div> :
                <button className={btn} disabled={busy || running || room.paused} onClick={()=>setTask({agent:m.agent,roundId:round.id,title:''})}>转为项目待办</button>)}
            {!round.edit && !report?.paragraphs.some(p => p.roundId === round.id && p.agent === m.agent) &&
              <button className={btn} disabled={busy || running || room.paused}
                onClick={() => void act({kind:'append',revision:room.revision,roundId:round.id,agent:m.agent})}>加入报告</button>}
            {round.edit && round.edit.version === report?.version && !room.changes?.find(c => c.draftId === (round.edit?.draftId ?? round.id))?.reviewDecisions.some(d => d.actor === 'user') && (!round.edit.draftId ?
              <>{!round.userEditOf && (manual?.draftId === round.id ?
                <div className="space-y-2">
                  <textarea aria-label="送审稿正文" rows={6} maxLength={8000} className="w-full rounded-md bg-muted p-2"
                    value={manual.text} onChange={e=>setManual({...manual,text:e.target.value})}/>
                  <p>保留原稿与引用，原审核不再有效。另存仅在本机进行，复核时再确认发送。</p>
                  <button className={btn} disabled={busy || running || room.paused || !manual.text.trim() || manual.text.trim()===m.message}
                    onClick={()=>void act({kind:'reviseDraft',...manual})}>另存送审稿</button>
                  <button className={btn} onClick={()=>setManual(undefined)}>取消编辑</button>
                </div> :
                <button className={btn} disabled={busy || running || room.paused || !!manual}
                  onClick={()=>{setPreviewKey('');setManual({draftId:round.id,text:m.message ?? '',revision:room.revision})}}>编辑送审稿</button>)}
              <button className={btn} disabled={busy || running || room.paused || !!manual}
                onClick={() => void act({kind:'discard',revision:room.revision,draftId:round.id})}>拒绝改稿</button>
              {!room.rounds.some(r => r.edit?.draftId === round.id && r.replies[0]?.dissent) &&
              <button className={btn} disabled={busy || running || room.paused}
                onClick={() => {
                  if (room.rounds.some(r=>r.edit?.draftId===round.id && r.replies[0]?.verificationGap)) setHistoryPick(undefined)
                  else if (round.userEditOf && !room.rounds.find(r=>r.id===round.userEditOf)?.edit?.draftId && room.reports.some(v=>v.paragraphs.some(p=>p.roundId===round.userEditOf)) && round.evidence.every(id=>room.evidence.find(e=>e.id===id)?.allowArchive))
                    setHistoryPick({roundId:round.id,frozenId:snapshot?.snapshotId})
                  startEdit({version:round.edit!.version,paragraphId:round.edit!.paragraphId,draftId:round.id},m.agent === 'analyst' ? 'reviewer' : 'analyst')
                }}>请另一位成员复核</button>}</> :
              m.verificationGap ? <span>待核实 · {verificationNotice(m.verificationGap)}</span> :
              room.rounds.findLast(r=>r.edit?.draftId===round.edit!.draftId)?.id!==round.id ? <span>已有后续复核</span> :
              approvedRoomReview(room,round,round.edit.draftId,round.edit.paragraphId) ?
                <button className={btn} disabled={busy || running || room.paused || !!manual || room.operations.some(op=>op.state==='unknown'||op.state==='dispatched')}
                  onClick={() => void act({kind:'adopt',revision:room.revision,reviewId:round.id})}>采用修订</button> :
                <><span>未通过独立复核</span>
                  {m.dissent && room.rounds.findLast(r => r.edit?.draftId === round.edit!.draftId)?.id === round.id &&
                    <button className={btn} disabled={busy || running || room.paused}
                      onClick={() => startEdit({version:round.edit!.version,paragraphId:round.edit!.paragraphId,retryReviewId:round.id},
                        m.agent === 'analyst' ? 'reviewer' : 'analyst')}>按复核意见再改</button>}</>)}
          </>}
          {m.citations.map(id => {
            const item = room.evidence.find(s => s.id === id)
            return item && <details tabIndex={-1} data-room-ref={id} key={id}>
              <summary className="cursor-pointer break-words text-primary">{room.outdated.includes(id) && (room.corrections?.some(c=>c.from===id)?'已纠正 · ':'已换版 · ')}{item.title} · {item.location} · {item.version.slice(0, 10)}</summary>
              <p className="max-h-40 overflow-auto whitespace-pre-wrap break-words">{item.text || '受控来源 · 原文未存档，请重新授权并读取'}</p>
              {room.corrections?.filter(c=>c.from===id).map(c=><p key={c.to}>已纠正至 {room.evidence.find(s=>s.id===c.to)?.location} · {c.reason}</p>)}
              {item.allowArchive && !room.outdated.includes(id) && <button className={btn} disabled={busy || running || room.paused}
                onClick={()=>setFix({id,reason:'',snapshotId:snapshot?.snapshotId ?? ''})}>纠正引用</button>}
              {fix?.id===id && !room.outdated.includes(id) && <div className="space-y-2">
                <p>先在资料对照中引用同版正确行，再预览影响。旧记录保留，相关结论需重审。</p>
                <input value={fix.reason} maxLength={240} className="w-full rounded bg-muted p-2" aria-label="纠错理由"
                  placeholder="说明错在哪里" onChange={e=>setFix({...fix,reason:e.target.value,snapshotId:snapshot?.snapshotId ?? ''})}/>
                {correction?.from.id===id && <p>改为 {correction.to.location} · {correction.to.text}
                  <br/>涉及结论 {correction.conclusions} 条，待办 {correction.tasks} 项，操作 {correction.operations} 项，
                  报告段落 {correction.paragraphs.join('、') || '无'}
                  <br/>{correction.affectedReplies.map(r=>'第 '+r.round+' 轮 '+labels[r.agent]).join('、')}
                  {!!correction.tasks && <> · {correction.affectedTasks.join('、')}</>}</p>}
                <button className={btn} disabled={busy || !snapshot || !fix.reason.trim()} onClick={()=>{
                  if (fix.snapshotId!==snapshot?.snapshotId) setFix({...fix,snapshotId:snapshot!.snapshotId})
                  void act({
                  kind:'correct',evidenceId:id,snapshotId:snapshot!.snapshotId,reason:fix.reason,revision:room.revision,
                  token:correction?.from.id===id ? correction.token : undefined,
                })}}>{correction?.from.id===id?'确认纠正':'预览纠错影响'}</button>
                <button className={btn} onClick={()=>setFix(undefined)}>取消纠错</button>
              </div>}
              {item.sourceId?.startsWith('page-') && item.text.length<=1000 && !room.outdated.includes(id) &&
                <button className={btn} disabled={busy} onClick={()=>void act({kind:'locate',evidenceId:id,revision:room.revision})}>定位网页原文</button>}
              {feedback && feedback.id===id && <p role="status">{feedback.text}</p>}
            </details>
          })}
        </div>)}
      </section>}))}/>
    </>}
  </aside>
}


/** 使用现场内的原始记录定位，同一引用在多轮出现时优先打开最近一条。 */
function focusRoomRecord(button:HTMLElement,ref:string) {
  const thread = button.closest('.gv-chat')
  const elements=(thread ?? button.closest('aside'))?.querySelectorAll<HTMLElement>('[data-room-ref]')
  const matches=Array.from(elements??[]).filter(el=>el.dataset.roomRef===ref)
  const item=thread ? matches.at(-1) : matches[0]
  if (item instanceof HTMLDetailsElement) item.open=true
  item?.focus()
  const target = thread && item?.querySelector<HTMLElement>('[data-dissent=true]')
  if (target) target.scrollIntoView({block:'center'})
  else item?.scrollIntoView({block:'center'})
}

function RoomTimeline({room}:{room:WorkspaceSession}) {
  const [filter,setFilter]=React.useState('all')
  const targets=new Map<string,{label:string;group:'decisions'|'evidence'}>()
  for (const r of room.rounds) if (r.replies.some(m=>m.citations.length)) targets.set(r.id,{label:'查看结论',group:'evidence'})
  for (const e of room.evidence) targets.set(e.id,{label:'查看引用',group:'evidence'})
  for (const t of room.taskLinks) targets.set(t.taskId,{label:'查看待办',group:'decisions'})
  for (const t of room.transfers??[]) targets.set(t.id,{label:'查看转交',group:'decisions'})
  for (const o of room.operations) targets.set(o.id,{label:'查看操作',group:'decisions'})
  const events=room.timeline.filter(event=>filter==='all' || (event.ref && targets.get(event.ref)?.group===filter) ||
    (filter==='decisions' && event.actor==='user' && /^(允许|禁止|已接管)| · (本次允许|已撤销)/.test(event.text)))
  return <details>
    <summary className="cursor-pointer">协同时间线 · {room.timeline.length}</summary>
    <select aria-label="筛选协同时间线" value={filter} onChange={e=>setFilter(e.target.value)}>
      <option value="all">全部事件</option><option value="decisions">授权与转交</option><option value="evidence">引用与纠错</option>
    </select>
    <span className="ml-2">{events.length} 条</span>
    {events.reverse().map((event,i)=>{
      const target=event.ref && targets.get(event.ref)
      return <div className="mt-2 break-words" key={room.timeline.length-i}>
        {new Date(event.at).toLocaleTimeString()} · {labels[event.actor]} · {event.text}
        {target && <button className={btn} type="button" onClick={e=>{
          if (event.ref) focusRoomRecord(e.currentTarget,event.ref)
        }}>{target.label}</button>}
      </div>
    })}
  </details>
}
