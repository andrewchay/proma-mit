import {parseVerificationGap,supplementRefs} from './workspace-room-verification'
import {isMonthlyRate,monthlyConflict} from './workbench-monthly-rate'
import { isRestrictedAdapter } from '@gravitas/shared'
import { applyCorrection, planCorrection } from './workspace-room-correction'
import { recordEdit, reportTask, updateReport } from './workspace-room-report'
import { randomUUID } from 'node:crypto'
import { memberInstruction, responseGuidance, ratioChecks, conditionalAcceptance, explicitRejection, unresolvedReview, unsupportedReview, RoomCitationError, RoomOutputLimitError } from './workspace-room-policy'
import type { RoomFailure, RoomContextManifest, RoomTaskLink, RoomEmployee, RoomAgent, RoomAsk, RoomCommand, RoomEvidence, RoomResult, WorkspaceSession } from '@gravitas/shared'
import { sealed, archivedEvidence, observeRevision, selectedEvidence, dispatchFilter, proposeFilter, beginRound, latestGuidance, contextFor, logRoom, recipients, roomDigest, takeControl, type WorkspaceRoomStore } from './workspace-room'

export interface RoomAccess {
  id: string
  sessionId: string
  recheck?:import('@gravitas/shared').RoomRecheck
  checkAccess?():void
  taskDraft?(link:RoomTaskLink):void
  taskDecide?(link:RoomTaskLink, confirm:boolean):void
  employee?(employeeId: string): RoomEmployee
  sources(snapshotId: string): RoomEvidence[]
  target?(snapshotId: string): string | undefined
  provider(ask: RoomAsk): {
    destination: string
    fingerprint: string
    run(agent: RoomAgent, prompt: string, signal: AbortSignal, system: string): Promise<string>
  }
}

function prepare(access: RoomAccess, room: WorkspaceSession, ask: RoomAsk) {
  if (room.paused || room.rounds.some(r => r.replies.some(m => m.state === 'working'))) throw new Error('协同已暂停或仍在运行')
  if (typeof ask.question !== 'string' || !ask.question.trim() || ask.question.length > 4000) throw new Error('请输入 1 至 4000 字的问题')
  const agents = recipients(ask.audience)
  if (access.recheck && (ask.audience!=='independent' || ask.archiveRoundId || ask.edit)) throw new Error('换版核对须独立交卷')
  const sources = access.recheck ? access.sources(ask.snapshotId) : ask.archiveRoundId ? archivedEvidence(room, ask.archiveRoundId)
    : access.sources(ask.snapshotId).map(item=>selectedEvidence(room,item))
  if (!sources.length) throw new Error('请先读取要共享的资料')
  for (const agent of agents) {
    const denied=room.deniedResources?.[agent]
    if (sources.some(s=>isRestrictedAdapter(s.adapter) && denied?.includes(s.adapter))) {
      throw new Error((agent==='analyst'?'分析员':'复核员')+'无权读取选中的受控资料，请调整成员或选区')
    }
  }
  const supplement=supplementRefs(room,ask.edit?.draftId,sources)
  let anchorId:string|undefined
  if (ask.audience==='discussion') {
    const last = room.rounds.findLast(round=>round.audience==='independent' &&
      round.evidence.length===sources.length && sources.every(s=>round.evidence.includes(s.id)))
    const chosen=room.rounds.find(r=>r.id===ask.archiveRoundId && r.audience==='independent')
    anchorId=chosen?.id ?? last?.id
    const revision = latestGuidance(room)?.revision
    if (!last || sealed(last) || last.guidanceRevision !== revision ||
        (chosen && (sealed(chosen) || chosen.guidanceRevision !== revision))) throw new Error('请先让两位成员对本轮资料独立交卷，再进入全体讨论')
  }
  const members = agents.map(agent => {
    const employee = room.bindings[agent]
    if (employee && (!access.employee || roomDigest([employee]) !== roomDigest([access.employee(employee.id)]))) {
      throw new Error('成员配置已变化，请重新绑定')
    }
    const {channelId,modelId} = employee ?? ask
    const provider = access.provider({...ask,channelId,modelId})
    const grant = room.filterGrants?.[agent]
    const grantId = grant && grant.session === roomDigest(access.sessionId) && grant.fingerprint === provider.fingerprint &&
      grant.modelId === modelId && grant.channelId === channelId ? grant.nonce : undefined
    return {agent, employee, channelId, modelId, provider, grantId}
  })
  if (members[0]?.employee && members[0].employee.id===members[1]?.employee?.id) {
    throw new Error('请绑定两位不同的员工')
  }
  if (!anchorId && ask.archiveRoundId && ask.audience!=='independent') anchorId=ask.archiveRoundId
  const history = ask.edit ? [] : contextFor({ ...room, focus: sources.map(s => s.id) }, ask.audience, members[0]?.provider.fingerprint,anchorId,members[0])
  const calculations = sources.flatMap(({text}, i) => {
    // 月度复算由同一整数规则校验，避免额外的浮点近似值影响交卷。
    const ratios = isMonthlyRate(sources[i]!) ? undefined : ratioChecks(text)
    return ratios ? [{index:i + 1, ratios}] : []
  })
  const task = reportTask(room, ask, sources, members[0]?.provider.fingerprint)
  const decision = latestGuidance(room)
  const prompt = JSON.stringify({
    用户确认口径: decision?.action === 'confirm' ? decision.text : undefined,
    question: ask.question,
    月度核对: sources.some(isMonthlyRate)
      ? '列出月份、成功数/总数和四舍五入到两位小数的百分比。仅引用所选月份，不混用其他口径。' : undefined,
    archived: access.recheck ? '文件为此次选取版本，其余材料是原报告的历史摘录，不代表实时状态。禁止提出操作。' : ask.archiveRoundId ? '用户主动选择的历史摘录，不代表实时数据，禁止提出操作' : undefined,
    materials: sources.map(({ title, text, version, location, gaps, filters }, i) => ({ index: i + 1, title, location, version, text, gaps, filters })),
    reportTask: task,
    补验材料: supplement?.map(id=>sources.findIndex(s=>s.id===id)+1),
    history,
    算术复算: calculations.length ? calculations : undefined,
    作答要求: responseGuidance(ask.edit, calculations.length > 0, calculations.some(c =>
      c.ratios.length >= 4 && sources[c.index - 1]!.text.includes('组'))),
  }, null, 2)
  if (Buffer.byteLength(prompt) > 64 * 1024) throw new Error('资料过长，请缩小选区')
  const target = access.recheck || ask.archiveRoundId ? undefined : access.target?.(ask.snapshotId)
  const requests = members.map(({agent, employee, channelId, modelId, provider, grantId}) => {
    const context: RoomContextManifest = {
      agent, employee, providerFingerprint:provider.fingerprint, destination:provider.destination, channelId, modelId,
      system:memberInstruction(agent, ask.edit, calculations.length > 0, sources.length), promptDigest:roomDigest(prompt),
      evidenceRefs:sources.map(s=>s.id), historyRounds:history.map(r=>r.roundId),
      tools:[], retrieval:false, privateMemory:false,
    }
    return {agent,provider,context,grantId}
  })
  const contexts = requests.map(req => req.context)
  const destination = contexts.map(c => (c.employee?.name ?? (c.agent === 'analyst' ? '分析员' : '复核员')) + ' → ' + c.destination).join(' / ')
  const digest = roomDigest([access.recheck,target,access.id,access.sessionId,room.revision,sources,ask,prompt,contexts,requests.map(r=>r.provider.fingerprint)])
  const required = access.recheck || task?.recheckFindings ? sources.map(s=>s.id) : task && !ask.edit?.draftId
    ? [...task.references, ...(task.retry?.references ?? []), ...(task.peerFeedback?.references ?? task.revisitReferences ?? [])].map(i => sources[i - 1]!.id)
    : []
  return { prompt, digest, requests, contexts, destination, sources, agents, target, required, supplement, originals: [task?.original,task?.retry?.draft] }
}

function parseReply(raw: string, sources: RoomEvidence[], reviewing: boolean, independent: boolean) {
  const data = JSON.parse(raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')) as {
    verificationGap?: unknown; message: string; citations: number[]; dissent?: boolean; approvesEdit?: boolean; filter?: { label: string; value: string }
  }
  if (!data || typeof data.message !== 'string' || !data.message.trim() || data.message.length > 8000 ||
      (data.dissent !== undefined && typeof data.dissent !== 'boolean')) throw new Error('交卷格式无效')
  if (!Array.isArray(data.citations) || !data.citations.length || data.citations.some(i => !Number.isInteger(i) || !sources[i - 1])) {
    throw new RoomCitationError()
  }
  const gap=reviewing?parseVerificationGap(data.verificationGap):undefined
  const f = data.filter
  const filter = f && typeof f.label === 'string' && typeof f.value === 'string' && f.value.length <= 40 &&
    !/[\x00-\x1f\u202a-\u202e]/.test(f.value) && f.value.trim() &&
    sources.some(s => s.filters?.some(label => label.startsWith(f.label + '：'))) ? f : undefined
  const conflict = data.dissent !== true && (explicitRejection(data.message) ||
    ((independent || reviewing) && conditionalAcceptance(data.message)) ||
    (reviewing && data.approvesEdit === true && unresolvedReview(data.message)))
  return {
    ...(gap ? {verificationGap:gap} : {}),
    filter: gap || conflict ? undefined : filter, message: data.message, citations: [...new Set(data.citations.map(i => sources[i - 1]!.id))],
    approvesEdit: !gap && data.approvesEdit === true && data.dissent === false && !conflict,
    dissent: !gap && (data.dissent === true || conflict),
    ...(conflict && !gap ? {verdictConflict:true} : {}),
  }
}

export class RoomService {
  private correctionTokens = new Map<string,{token:string; digest:string; expires:number}>()
  private reviews = new Map<string, { ask: RoomAsk; digest: string; token: string; expires: number }>()
  private opened = new Map<string,string>()
  private initiators = new Map<string,string>()
  private active = new Map<string, AbortController>()
  constructor(readonly store: WorkspaceRoomStore) {}

  observe(id:string, sourceId:string, version:string) {
    const room = this.store.read(id)
    const current = room.observed.find(item=>item.sourceId===sourceId)
    if (!current || current.version===version) return
    this.store.change(id, room.revision, r=>observeRevision(r,sourceId,version))
  }

  close(sessionId: string) {
    this.reviews.delete(sessionId)
    const id=this.opened.get(sessionId)
    this.opened.delete(sessionId)
    this.correctionTokens.delete(sessionId)
    if (!id) return
    try {
      if (this.initiators.get(id)!==sessionId) {
        const state=this.store.read(id)
        if (Object.values(state.filterGrants ?? {}).some(g=>g.session===roomDigest(sessionId))) {
          this.store.change(id,state.revision,r=>{
            for (const agent of ['analyst','reviewer'] as const) if(r.filterGrants?.[agent]?.session===roomDigest(sessionId)) delete r.filterGrants[agent]
          })
        }
        return
      }
      this.initiators.delete(id)
      this.active.get(id)?.abort()
      const room=this.store.read(id)
      if (room.filterGrants || room.rounds.at(-1)?.replies.some(m=>m.state==='working') ||
        room.operations.some(o=>o.state==='pending' || o.state==='dispatched')) {
        this.store.change(id, room.revision, r=>{
          if (r.rounds.at(-1)?.replies.some(m=>m.state==='working') ||
              r.operations.some(o=>o.state==='pending'||o.state==='dispatched')) takeControl(r)
          else delete r.filterGrants
        })
      }
    } catch {
      // 不能让一个损坏的协同文件阻止浏览器释放控制权。重启时仍按原记录核对。
      console.warn('[协同] 关闭现场时记录不可写，请保留原件核对')
    }
  }

  async approve(id: string, revision: number, operationId: string, target: string,
    apply: (current: () => boolean) => Promise<'cancelled' | 'verified' | 'unknown'>): Promise<RoomResult> {
    const saved=this.store.change(id, revision, room => {
      const op=room.operations.find(item=>item.id===operationId)
      if (op?.state==='pending' && op.target!==target) {
        op.state='cancelled'
        logRoom(room,'system','页面、筛选条件或控制权已变化，请重新申请',operationId)
        return
      }
      dispatchFilter(room, operationId, target)
    })
    if (saved.operations.some(op=>op.id===operationId && op.state==='cancelled')) return {room:saved}
    const current = () => this.store.read(id).operations.some(op => op.id === operationId && op.state === 'dispatched')
    let state: 'cancelled' | 'unknown' | 'verified' = 'unknown'
    try { state = await apply(current) } catch { /* 已派发，无可信回执时不重试 */ }
    const latest = this.store.read(id)
    if (!current()) return { room: latest }
    return { room: this.store.change(id, latest.revision, r => {
      r.operations.find(op => op.id === operationId)!.state = state
      logRoom(r, 'system', { cancelled:'页面已变化或筛选不可用', verified:'筛选控件已核对，请重新读取指标', unknown:'操作结果未知，请先核对页面' }[state], operationId)
    }) }
  }

  pauseAll() {
    this.reviews.clear()
    for (const id of new Set(this.opened.values())) {
      this.active.get(id)?.abort()
      try {
        this.store.change(id, this.store.read(id).revision, takeControl)
      } catch {
        console.warn('[协同] 接管时部分记录不可写，请保留原件核对')
      }
    }
  }

  request(access: RoomAccess, cmd: RoomCommand): RoomResult {
    const result = this.handle(access,cmd)
    if (result.room.transfers?.some(t=>t.fileWatch)) result.watchHealth=this.store.watchHealth(result.room)
    // 存储层已独立落盘，但交给渲染层的副本只展示状态，不能提前取得单方结论。
    for (const round of result.room.rounds) if (sealed(round)) {
      round.replies=round.replies.map(({agent,state,failure})=>({agent,state,failure,citations:[]}))
    }
    return result
  }

  private handle(access: RoomAccess, cmd: RoomCommand): RoomResult {
    const { id, sessionId } = access
    this.opened.set(sessionId,id)
    const room = this.store.read(id)
    if (cmd.kind === 'read') return { room }
    if (cmd.kind === 'pause') {
      const paused = this.store.change(id, room.revision, takeControl)
      this.active.get(id)?.abort()
      this.reviews.delete(sessionId)
      return { room: paused }
    }
    if (!('revision' in cmd) || room.revision !== cmd.revision) throw new Error('协同现场已更新，请刷新')
    if (cmd.kind === 'guidance') {
      const {action, text, reason} = cmd
      if (room.paused || room.rounds.some(r => r.replies.some(m => m.state === 'working')) ||
          room.operations.some(op => op.state === 'dispatched')) throw Error('请先结束本轮核对或操作')
      if (!['suggest','confirm','withdraw'].includes(action) || typeof text !== 'string' || text.length > 500 ||
          (action === 'withdraw' ? text !== '' || latestGuidance(room)?.action !== 'confirm' : !text.trim())) {
        throw Error('请核对口径和操作，正文最多 500 字')
      }
      if (typeof reason !== 'string' || reason.length > 300 || (action !== 'suggest' && !reason.trim())) {
        throw Error('请填写决定理由，最多 300 字')
      }
      return {room:this.store.change(id,cmd.revision,r=>{
        const history = r.guidance ??= []
        history.push({action, text, reason, at:Date.now(), revision:cmd.revision+1})
        if (action !== 'suggest') {
          for (const op of r.operations) if (op.state === 'pending') op.state = 'cancelled'
        }
        logRoom(r,'user',{suggest:'记录备选口径',confirm:'确认协同口径',withdraw:'撤销协同口径'}[action])
      })}
    }
    if (cmd.kind === 'correct') {
      if (typeof cmd.reason!=='string' || !cmd.reason.trim() || cmd.reason.length>240) throw new Error('请填写纠错理由，最多 240 字')
      const plan = planCorrection(room,cmd.evidenceId,access.sources(cmd.snapshotId))
      const digest = roomDigest([id,sessionId,cmd.revision,cmd.snapshotId,cmd.reason,plan])
      if (cmd.token===undefined) {
        const token = randomUUID()
        this.correctionTokens.set(sessionId,{token,digest,expires:Date.now()+120_000})
        return {room, correction:{...plan,operations:plan.operations.length,token}}
      }
      const preview = this.correctionTokens.get(sessionId)
      this.correctionTokens.delete(sessionId)
      if (!preview || preview.token!==cmd.token || preview.expires<=Date.now() || preview.digest!==digest) {
        throw new Error('纠错范围已变化，请重新预览')
      }
      return {room:this.store.change(id,cmd.revision,r=>applyCorrection(r,plan,cmd.reason.trim())),notice:'已纠正引用，请用新选区改写受影响段落并重新复核'}
    }
    if (cmd.kind === 'taskDraft') {
      const {agent,roundId} = cmd
      const round = room.rounds.find(item=>item.id===roundId)
      const reply = round?.replies.find(m=>m.agent===agent)
      if (!access.taskDraft || room.paused || !round || sealed(round) || round.edit || reply?.state!=='done' || !reply.citations.length ||
          reply.citations.some(ref=>room.outdated.includes(ref))) throw new Error('请先复核当前引用')
      if (typeof cmd.title!=='string' || !cmd.title.trim() || cmd.title.length>120) throw new Error('请输入 1 至 120 字的项目待办')
      if (room.taskLinks.some(l=>l.roundId===roundId && l.agent===agent)) throw new Error('此结论已有项目待办记录')
      const link = {agent,roundId,taskId:randomUUID(),title:cmd.title.trim(),evidenceRefs:[...reply.citations]}
      // 先落盘预留任务 ID。中断后只按该 ID 查询项目，绝不自动补发。
      const saved = this.store.change(id,cmd.revision,r=>{
        r.taskLinks.push(link)
        logRoom(r,'user','申请保存项目草稿 · '+link.title,link.taskId)
      })
      access.taskDraft(link)
      return {room:saved}
    }
    if (cmd.kind === 'taskConfirm' || cmd.kind === 'taskReject') {
      const link = room.taskLinks.find(l=>l.taskId===cmd.taskId)
      const confirm = cmd.kind === 'taskConfirm'
      if (room.paused || !link || !access.taskDecide) throw new Error('草稿不可用')
      if (confirm && link.evidenceRefs.some(ref=>room.outdated.includes(ref))) throw new Error('引用已换版，请重新核对')
      const saved = this.store.change(id,cmd.revision,r=>logRoom(r,'user',confirm ? '确认加入项目待办' : '放弃项目草稿',link.taskId))
      access.taskDecide(link,confirm)
      return {room:saved}
    }
    if (cmd.kind==='resourceAccess') {
      const {agent,resource,allow}=cmd
      if ((agent!=='analyst' && agent!=='reviewer') || !isRestrictedAdapter(resource) || typeof allow!=='boolean') {
        throw new Error('成员或受控来源无效')
      }
      if (allow && (room.paused || room.rounds.at(-1)?.replies.some(m=>m.state==='working'))) throw new Error('请先完成本轮核对')
      this.reviews.delete(sessionId)
      return {room:this.store.change(id,cmd.revision,r=>{
        const rules=r.deniedResources ??= {}
        const deny=new Set(rules[agent])
        if (allow) deny.delete(resource)
        else deny.add(resource)
        rules[agent]=[...deny]
        if (!allow) {
          for (const op of r.operations) {
            const round=r.rounds.find(item=>item.id===op.roundId)
            if (op.actor!==agent || !round?.evidence.some(ref=>r.evidence.find(e=>e.id===ref)?.adapter===resource)) continue
            if (op.state==='pending') op.state='cancelled'
            if (op.state==='dispatched') op.state='unknown'
          }
        }
        logRoom(r,'user',(allow?'允许':'禁止')+(agent==='analyst'?'分析员':'复核员')+'读取选中的 '+resource.toUpperCase()+' 资料')
      })}
    }
    if (cmd.kind === 'permission') {
      const {agent,allow} = cmd
      if ((agent!=='analyst' && agent!=='reviewer') || typeof allow!=='boolean') throw new Error('成员权限无效')
      if (allow && (room.paused || room.rounds.some(r=>r.replies.some(m=>m.state==='working')) ||
          room.operations.some(op=>op.state==='dispatched'||op.state==='unknown'))) throw new Error('请先完成核对并恢复协同')
      const member=room.bindings[agent]
      const {channelId,modelId}=member ?? cmd
      if (allow && member && roomDigest([access.employee?.(member.id)])!==roomDigest([member])) throw new Error('成员配置已变化，请重新绑定')
      const grant = allow ? {channelId,modelId,session:roomDigest(sessionId),nonce:randomUUID(),
        fingerprint:access.provider({channelId,modelId,audience:agent,question:'',snapshotId:''}).fingerprint} : undefined
      this.reviews.delete(sessionId)
      return {room:this.store.change(id,room.revision,r=>{
        const grants = r.filterGrants ??= {}
        if (grant) grants[agent]=grant
        else delete grants[agent]
        for (const op of r.operations) if (op.actor===agent) {
          if (op.state==='pending') op.state='cancelled'
          if (op.state==='dispatched') op.state='unknown'
        }
        logRoom(r,'user',(member?.name ?? (agent==='analyst'?'分析员':'复核员')) +
          (allow?' · 本次允许申请切换筛选，每次仍需批准':' · 已撤销筛选申请权限，已派发动作请核对'))
      })}
    }
    if (cmd.kind === 'bind') {
      if (cmd.agent !== 'analyst' && cmd.agent !== 'reviewer') throw new Error('未知成员')
      if (room.rounds.some(r=>r.replies.some(m=>m.state === 'working')) || room.operations.some(o=>o.state === 'dispatched')) {
        throw new Error('成员仍在工作，请先接管')
      }
      const member = cmd.employeeId === null ? undefined : access.employee?.(cmd.employeeId)
      if (cmd.employeeId !== null && !member) throw new Error('员工不可用')
      if (member && room.bindings[cmd.agent === 'analyst' ? 'reviewer' : 'analyst']?.id === member.id) throw new Error('同一员工不能兼任分析与复核')
      this.reviews.delete(sessionId)
      return {room:this.store.change(id,cmd.revision,r=>{
        if (r.filterGrants) delete r.filterGrants[cmd.agent]
        if (member) r.bindings[cmd.agent] = member
        else delete r.bindings[cmd.agent]
        for (const op of r.operations) if (op.state === 'pending') op.state = 'cancelled'
        logRoom(r,'user',(cmd.agent === 'analyst' ? '分析员' : '复核员') + ' · ' + (member?.name ?? '临时只读席位'))
      })}
    }
    if (cmd.kind==='resolveDiscussion') {
      const target=room.rounds.find(r=>r.id===cmd.roundId)
      if (room.paused || typeof cmd.resolved!=='boolean' || target?.audience!=='independent' || sealed(target) ||
        !target.replies.some(m=>m.dissent) || target.evidence.some(ref=>room.outdated.includes(ref))) throw new Error('该分歧不可更新')
      return {room:this.store.change(id,cmd.revision,r=>{
        const round=r.rounds.find(item=>item.id===cmd.roundId)!
        round.resolvedAt=cmd.resolved?Date.now():undefined
        logRoom(r,'user',cmd.resolved?'分歧已处理，未改变原判断或批准':'重新跟进分歧',cmd.roundId)
      })}
    }
    if (cmd.kind==='proposeParagraph' || cmd.kind === 'reviseDraft' || cmd.kind === 'discard' || cmd.kind === 'append' || cmd.kind === 'adopt') {
      return { room: this.store.change(id, room.revision, r => updateReport(r, cmd)) }
    }
    if (cmd.kind === 'reject' || cmd.kind === 'reconcile') {
      return { room: this.store.change(id, room.revision, r => {
        const op = r.operations.find(item => item.id === cmd.operationId)
        if (!op || op.state !== (cmd.kind === 'reject' ? 'pending' : 'unknown')) throw new Error('操作状态已变化')
        op.state = cmd.kind === 'reject' ? 'cancelled' : 'reconciled'
        logRoom(r, 'user', cmd.kind === 'reject' ? '已拒绝操作' : '已人工核对，不重发', op.id)
      }) }
    }
    if (cmd.kind === 'resume') return { room: this.store.change(id, room.revision, r => {
      r.paused = false
      logRoom(r, 'user', '恢复协同，旧轮次不重发')
    }) }
    if (cmd.kind === 'preview') {
      const { digest, agents, contexts, destination, prompt } = prepare(access, room, cmd.ask)
      const token = randomUUID()
      this.reviews.set(sessionId, { token, digest, ask: cmd.ask, expires: Date.now() + 120_000 })
      return { room, preview: { token, contexts, destination, agents, prompt, recheck:access.recheck } }
    }
    const review = this.reviews.get(sessionId)
    if (cmd.kind !== 'submit' || !review || review.token !== cmd.token || review.expires <= Date.now()) throw new Error('请重新预览协同请求')
    this.reviews.delete(sessionId)
    const plan = prepare(access, room, review.ask)
    if (plan.digest !== review.digest) throw new Error('资料或目标已变化，请重新预览')
    let roundId = ''
    const updated = this.store.change(id, cmd.revision, r => {
      roundId = beginRound(r, review.ask.question, review.ask.audience, plan.destination, plan.sources)
      if (access.recheck) {
        r.rounds.at(-1)!.recheck=access.recheck
        logRoom(r,'user','独立核对第 '+access.recheck.version+' 版报告的换版资料',roundId)
      }
      if (review.ask.archiveRoundId) r.rounds.at(-1)!.archiveRoundId = review.ask.archiveRoundId
      r.rounds.at(-1)!.contexts = plan.contexts
      if (review.ask.edit) r.rounds.at(-1)!.edit = review.ask.edit
    })
    const controller = new AbortController()
    this.initiators.set(id,sessionId)
    this.active.set(id, controller)
    // 两份输入先冻结再并发调用，按成员分别落盘，失败不覆盖成功的分支。
    const proposals = new Map<RoomAgent, {label:string; value:string}>()
    void Promise.allSettled(plan.requests.map(async ({agent,provider,context}) => {
      let result: ReturnType<typeof parseReply> | undefined
      let failure: RoomFailure = 'provider'
      try {
        const answer = await provider.run(agent, plan.prompt, controller.signal, context.system)
        if (controller.signal.aborted) return
        failure = 'access'
        access.checkAccess?.()
        if (plan.sources.some(s=>s.allowArchive===false)) {
          const active=access.sources(review.ask.snapshotId)
          if (active.length!==plan.sources.length || active.some((s,i)=>s.version!==plan.sources[i]?.version ||
              s.sourceId!==plan.sources[i]?.sourceId || s.location!==plan.sources[i]?.location || s.text!==plan.sources[i]?.text)) {
            throw new Error('资料授权已变化')
          }
        }
        const employee=context.employee
        if (employee && roomDigest([access.employee?.(employee.id)]) !== roomDigest([employee])) throw new Error('成员已变化')
        failure = 'format'
        const parsed = parseReply(answer, plan.sources, !!review.ask.edit?.draftId, review.ask.audience === 'independent')
        if (plan.supplement && !plan.supplement.some(id=>parsed.citations.includes(id))) throw new RoomCitationError()
        if (plan.required.some(id => !parsed.citations.includes(id))) throw new RoomCitationError()
        if (plan.originals.some(original => original && original.replace(/\s/g, '') === parsed.message.replace(/\s/g, ''))) {
          failure = 'unchanged'
          throw new Error('改稿与原文相同')
        }
        if (review.ask.edit?.draftId && parsed.approvesEdit && unsupportedReview(parsed.message)) {
          failure = 'unsupported'
          throw new Error('缺少复核依据')
        }
        const issue=monthlyConflict(plan.sources,parsed.message,parsed.citations)
        if (issue && !parsed.verificationGap) {
          parsed.dissent=true
          parsed.verdictConflict=true
          parsed.approvesEdit=false
          parsed.filter=undefined
        }
        result = parsed
      } catch (cause) {
        // 只保留分类，绝不写入供应商原始错误、内部思考或未通过校验的回复。
        if (cause instanceof RoomOutputLimitError) failure = 'limit'
        if (cause instanceof RoomCitationError) failure = 'citation'
      }
      const current = this.store.read(id)
      if (controller.signal.aborted || current.paused || current.rounds.at(-1)?.id !== roundId) return
      if (plan.sources.some(s=>isRestrictedAdapter(s.adapter) && current.deniedResources?.[agent]?.includes(s.adapter))) {
        result=undefined
        failure='access'
      }
      this.store.change(id, current.revision, r => {
        const reply = r.rounds.at(-1)!.replies.find(m => m.agent === agent)!
        if (result) {
          const {filter, ...answer} = result
          Object.assign(reply, answer, { state: 'done' })
          recordEdit(r)
          if (filter) proposals.set(agent,filter)
          // 盲审不能在另一份判断缺失时抢先发布动作意图。
          if (!sealed(r.rounds.at(-1)!) && !review.ask.edit && plan.target && !plan.sources.some(s=>r.outdated.includes(s.id))) {
            for (const [actor, proposal] of proposals) {
              const request=plan.requests.find(req=>req.agent===actor)
              if (!request?.grantId || request.grantId!==r.filterGrants?.[actor]?.nonce) {
                logRoom(r,actor,'只读成员，未创建筛选申请',roundId)
                continue
              }
              proposeFilter(r, roundId, actor, plan.target, proposal.label, proposal.value, review.ask.snapshotId)
            }
            proposals.clear()
          }
        }
        else {
          reply.state = 'failed'
          reply.failure = failure
        }
        logRoom(r, agent, result ? '已提交引用与结论' : '未完成交卷，未重试', roundId)
      })
    })).then(() => {
      if (this.active.get(id) === controller) this.active.delete(id)
    })
    return { room: updated }
  }
}
