import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { RoomTransfer, RoomWatchHealth, RoomRound, RoomAgent, RoomAudience, RoomEvidence, RoomOperation, WorkspaceSession, WorkbenchScope } from '@gravitas/shared'
import { outdatedReportRefs } from '@gravitas/shared'
import { writeFileAtomic } from '@gravitas/shared/utils/node'

export const roomDigest = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex')
export const agents: RoomAgent[] = ['analyst', 'reviewer']
export const roomKey = (scope: WorkbenchScope) => roomDigest([scope.workspaceId, scope.projectId ?? null, scope.accountRef ?? null])
export function logRoom(room: WorkspaceSession, actor: WorkspaceSession['timeline'][number]['actor'], text: string, ref?: string) {
  room.timeline.push({ actor, text, ref, at: Date.now() })
}

function blank(id: string): WorkspaceSession {
  return { id, revision: 0, goal: '', bindings:{}, members: ['user', ...agents], paused: false, focus: [],
    changes: [], taskLinks: [], reports: [], evidence: [], outdated: [], observed: [], rounds: [], operations: [], timeline: [] }
}

function stopPending(room: WorkspaceSession) {
  delete room.filterGrants
  for (const round of room.rounds) for (const reply of round.replies) {
    if (reply.state === 'working') reply.state = 'interrupted'
  }
  for (const op of room.operations) {
    if (op.state === 'pending') op.state = 'cancelled'
    if (op.state === 'dispatched') op.state = 'unknown'
  }
}

function needsProtection(room:WorkspaceSession) {
  return room.rounds.some(round=>round.recheck) || Object.values(room.deniedResources ?? {}).some(items=>items.length>0) ||
    room.transfers?.some(t=>t.fileWatch) === true
}

/** 单个 Electron 主进程内同步读改写，模型、页面操作均在持久化后异步派发。 */
export class WorkspaceRoomStore {
  private protectedIds = new Set<string>()
  private groupedIds = new Set<string>()
  private idle=new Set<string>()
  private indexWatch(room:WorkspaceSession) {
    if (room.transfers?.some(t=>t.state==='watching'&&t.fileWatch&&['active','changed','unavailable'].includes(t.fileWatch.status))) {
      this.idle.delete(room.id)
    } else this.idle.add(room.id)
    if (!room.transfers?.some(t=>t.fileWatch)) return
    // 只在首次加载或业务变更时更新。首页查索引和心跳，无需反序列化协同正文。
    const active=room.paused ? [] : (room.transfers??[]).flatMap(t=>
        t.state==='watching' && t.fileWatch?.status==='active' ? [{id:t.fileWatch.id,expiresAt:t.fileWatch.expiresAt}] : [])
    const path=join(this.directory,'health','index',room.id+'.json')
    try {
      if (active.length) {
        const stamp=statSync(this.path(room.id)).mtimeMs
        writeFileAtomic(path,JSON.stringify({stamp,active}))
      } else rmSync(path,{force:true})
    } catch { console.warn('[协同] 文件巡检索引暂不可用') }
  }

  // 同一主进程独占写入。未跟进的会话首次检查后跳过，避免每分钟重读历史。
  watchCandidate(id:string) {
    return this.idle.has(id)?undefined:this.read(id)
  }

  private opened = new Set<string>()
  constructor(private readonly directory: string) {}

  private healthPath(id:string) {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw Error('巡检编号无效')
    return join(this.directory,'health',id+'.json')
  }

  // 每份授权独立保存最近一次空档。只投影允许的时间字段，旧数据或损坏数据不推断成功。
  private heartbeat(roomId:string,id:string):Partial<RoomWatchHealth> {
    try {
      const data=JSON.parse(readFileSync(this.healthPath(id),'utf8'))
      if (data.roomId!==roomId || data.id!==id || !Number.isSafeInteger(data.lastAttempt) ||
          data.lastAttempt>Date.now() || data.lastAttempt<1) return {}
      const result:Partial<RoomWatchHealth>={lastAttempt:data.lastAttempt}
      for (const field of ['lastSuccess','gapFrom','gapTo'] as const) {
        const value=data[field]
        if (value===undefined) continue
        if (!Number.isSafeInteger(value) || value<1 || value>data.lastAttempt) return {}
        result[field]=value
      }
      if (result.gapTo && (!result.gapFrom || result.gapTo<result.gapFrom)) return {}
      if (result.lastSuccess) result.nextDue=result.lastSuccess+60_000
      return result
    } catch { return {} }
  }

  recordWatch(roomId:string,id:string,outcome:'ok'|'timeout'|'unavailable') {
    const previous=this.heartbeat(roomId,id)
    const now=Date.now()
    const open=previous.gapFrom && !previous.gapTo
    const overdue=previous.nextDue && now>previous.nextDue+60_000
    const gapFrom=open ? previous.gapFrom : overdue ? previous.nextDue : outcome==='ok' ? previous.gapFrom : now
    const gapTo=outcome!=='ok' ? undefined : open || overdue ? now : previous.gapTo
    try {
      writeFileAtomic(this.healthPath(id),JSON.stringify({roomId,id,lastAttempt:now,
        lastSuccess:outcome==='ok'?now:previous.lastSuccess,gapFrom,gapTo}))
    } catch { console.warn('[协同] 本次巡检状态未能保存') }
  }

  private healthFor(roomId:string,rule:Pick<NonNullable<RoomTransfer['fileWatch']>,'id'|'expiresAt'|'status'>,paused:boolean):RoomWatchHealth {
    const h=this.heartbeat(roomId,rule.id)
    const state=rule.status!=='active' ? rule.status : Date.now()>=rule.expiresAt ? 'expired'
      : paused ? 'paused' : h.gapFrom && !h.gapTo ? 'timeout' : !h.nextDue ? 'unknown'
      : Date.now()>h.nextDue+60_000 ? 'overdue' : 'ok'
    if (state==='overdue') {h.gapFrom=h.nextDue;delete h.gapTo}
    if (state!=='ok' && state!=='overdue') delete h.nextDue
    return {...h,state}
  }

  watchHealth(room:WorkspaceSession) {
    const result:Record<string,RoomWatchHealth>={}
    for (const {fileWatch} of room.transfers??[]) {
      if (fileWatch) result[fileWatch.id]=this.healthFor(room.id,fileWatch,room.paused)
    }
    return result
  }

  // 旧索引不得在暂停、停止或换版后继续显示。只返回当前需处理的授权编号。
  watchIssue(roomId:string,stamp:number):string|undefined {
    try {
      if (!/^[a-f0-9]{64}$/.test(roomId)) return
      const index=JSON.parse(readFileSync(join(this.directory,'health','index',roomId+'.json'),'utf8'))
      if (index.stamp!==stamp || !Array.isArray(index.active)) return
      for (const {id,expiresAt} of index.active) {
        if (!/^[a-f0-9-]{36}$/.test(id) || !Number.isSafeInteger(expiresAt)) continue
        const {state}=this.healthFor(roomId,{id,expiresAt,status:'active'},false)
        if (state==='timeout'||state==='overdue') return id
      }
    } catch { /* 没有巡检索引的旧项目在首次核对后加入。 */ }
  }

  private path(id: string) {
    if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('协同范围无效')
    return join(this.directory, id + '.json')
  }

  private save(room: WorkspaceSession) {
    room.revision++
    // 旧版逐次校验顶层 id 和 revision。涉及新版权限后永久采用封装格式，
    // 使旧客户端保留原件并拒绝操作，避免忽略限制或覆盖在途授权。
    const protect = this.protectedIds.has(room.id) || needsProtection(room)
    const needsReview=outdatedReportRefs(room).size>0
    const grouped=this.groupedIds.has(room.id) || room.transfers?.some(t=>t.fileWatch?.sourceIds?.length)
    const body = JSON.stringify(protect ? {schema:grouped?3:2,needsReview,session:room} : needsReview ? {needsReview,...room} : room)
    if (Buffer.byteLength(body) > 12 * 1024 * 1024) throw new Error('本机协同记录达到容量上限，请先导出成果')
    writeFileAtomic(this.path(room.id), body)
    this.indexWatch(room)
    if (grouped) this.groupedIds.add(room.id)
    if (protect) this.protectedIds.add(room.id)
    return room
  }

  /** 通知回看不得触发重启恢复、取消操作或写入巡检索引。 */
  inspect(id: string): WorkspaceSession {
    let room: WorkspaceSession
    try {
      const record = JSON.parse(readFileSync(this.path(id), 'utf8'))
      const wrapped=Object.hasOwn(record,'schema')
      if (wrapped && record.schema!==2 && record.schema!==3) throw new Error()
      if (record.schema!==3 && this.groupedIds.has(id)) throw new Error()
      if (!wrapped && this.protectedIds.has(id)) throw new Error()
      room=wrapped?record.session:record
      if (room.id!==id || !Number.isSafeInteger(room.revision)) throw new Error()
      if (record.schema===3) this.groupedIds.add(id)
      if (wrapped) this.protectedIds.add(id)
      else delete record.needsReview
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('无法读取协同记录，已保留原件')
      if (this.protectedIds.has(id)) throw new Error('受保护的协同记录缺失，请核对本机数据')
      room = blank(id)
    }
    room.taskLinks ??= []
    room.observed ??= []
    room.bindings ??= {}
    room.changes ??= []
    room.reports ??= []
    return room
  }

  read(id: string): WorkspaceSession {
    const room = this.inspect(id)
    if (needsProtection(room) && !this.protectedIds.has(id)) {
      stopPending(room)
      logRoom(room,'system','已保护成员权限，旧版无法打开此协同记录，请使用 0.14.191 或更新版本')
      this.save(room)
    }
    if (!this.opened.has(id)) {
      if (room.filterGrants || room.rounds.some(r => r.replies.some(m => m.state === 'working')) ||
        room.operations.some(op => op.state === 'pending' || op.state === 'dispatched')) {
        stopPending(room)
        logRoom(room, 'system', '重启恢复，未完工作已中断，已派发操作待核对')
        this.save(room)
      }
      this.opened.add(id)
      this.indexWatch(room)
    }
    return room
  }

  change(id: string, revision: number, edit: (r: WorkspaceSession) => void) {
    const room = this.read(id)
    if (room.revision !== revision) throw new Error('协同现场已更新，请重新核对')
    edit(room)
    return this.save(room)
  }
}

export function recipients(audience: RoomAudience): RoomAgent[] {
  if (audience === 'independent' || audience === 'discussion') return [...agents]
  if (!agents.includes(audience)) throw new Error('未知协同成员')
  return [audience]
}

export function sealed(round:RoomRound) {
  return round.audience === 'independent' && !completeRoomHandoff(round)
}

// 旧轮次允许没有请求清单，但缺席、重复交卷或污染的独立上下文不能转交。
export function completeRoomHandoff(round: RoomRound) {
  const expected = recipients(round.audience)
  if (round.replies.length !== expected.length ||
    !expected.every(agent => round.replies.some(m => m.agent === agent && m.state === 'done'))) return false
  const contexts = round.contexts
  if (!contexts) return true
  if (contexts.length !== expected.length || !expected.every(agent => contexts.some(c => c.agent === agent))) return false
  if (round.audience !== 'independent') return true
  const employees = contexts.flatMap(c => c.employee ? [c.employee.id] : [])
  return new Set(employees).size === employees.length && contexts.every(c =>
    Array.isArray(c.historyRounds) && c.historyRounds.length === 0 && roomDigest(c.evidenceRefs) === roomDigest(round.evidence))
}

export function latestGuidance(room: WorkspaceSession) {
  return room.guidance?.findLast(item => item.action !== 'suggest')
}

export function contextFor(room: WorkspaceSession, audience: RoomAudience, providerFingerprint?:string, anchorId?:string, target?: {channelId:string; modelId:string}) {
  if (audience === 'independent') return []
  // 只共享已经结束的轮次，私人追问仅交给目标成员。
  const revision = latestGuidance(room)?.revision
  const eligible = room.rounds.filter(r => r.guidanceRevision === revision && !r.edit && completeRoomHandoff(r) &&
    (r.audience === 'independent' || r.audience === 'discussion' ||
      (r.audience === audience && !!providerFingerprint && r.contexts?.[0]?.providerFingerprint===providerFingerprint &&
        !!target && r.contexts[0].channelId === target.channelId && r.contexts[0].modelId === target.modelId &&
        roomDigest([r.contexts[0].employee]) === roomDigest([room.bindings[audience]]))) &&
    r.evidence.every(id => room.focus.includes(id) && !room.outdated.includes(id)))
  const recent=eligible.slice(-4)
  const anchor=eligible.find(r=>r.id===anchorId)
  if (anchor && !recent.includes(anchor)) recent.splice(0,1,anchor)
  return recent.map(r => ({ roundId:r.id, question: r.question, answers: r.replies.filter(m => m.state === 'done')
      .map(m => ({ agent: m.agent, message: m.message, dissent: m.dissent, verdictConflict: m.verdictConflict,
        citations: m.citations.map(id => room.focus.indexOf(id) + 1) })) }))
}

// 同一来源换版后只撤销引用该版本的判断。即使文件退回早先的字节，也不能自动恢复旧的审阅。
export function observeRevision(room:WorkspaceSession, sourceId:string, version:string) {
  const head = room.observed.find(item=>item.sourceId===sourceId)
  if (head?.version === version) return
  if (head) { head.version = version; head.generation++ }
  else room.observed.push({sourceId,version,generation:0})
  const invalid = room.evidence.filter(previous => previous.sourceId===sourceId &&
    previous.version!==version && !room.outdated.includes(previous.id))
  for (const previous of invalid) {
    room.outdated.push(previous.id)
    logRoom(room, 'system', previous.title + ' · ' + previous.location + ' 换版，所引结论待复核', previous.id)
  }
  for (const op of room.operations) {
    const round = room.rounds.find(r=>r.id===op.roundId)
    if (!invalid.some(s=>round?.evidence.includes(s.id))) continue
    if (op.state === 'pending') op.state = 'cancelled'
    if (op.state === 'dispatched') op.state = 'unknown'
  }
}

export function selectedEvidence(room: WorkspaceSession, source: RoomEvidence) {
  const head = room.observed.find(v=>v.sourceId === source.sourceId)
  if (!head) return source
  if (head.version !== source.version) throw new Error('资料已换版，请重新选择当前版本')
  const selected = head.generation ? {...source,id:roomDigest([source.id,head.generation])} : source
  if (room.outdated.includes(selected.id)) throw new Error('引用已纠正，请重新选取')
  return selected
}

export function archivedEvidence(room: WorkspaceSession, roundId: string) {
  const round = room.rounds.find(r=>r.id===roundId)
  if (!round) throw new Error('找不到原协同轮次')
  return round.evidence.map(id=>{
    const item = room.evidence.find(s=>s.id===id)
    if (!item?.allowArchive || room.outdated.includes(id)) throw new Error('资料已换版或需要重新授权，请重新读取')
    return item
  })
}

export function beginRound(room: WorkspaceSession, question: string, audience: RoomAudience, destination: string, sources: RoomEvidence[]) {
  if (room.operations.some(op => op.state === 'dispatched')) throw new Error('请等待筛选操作完成')
  if (room.paused || room.rounds.some(r => r.replies.some(m => m.state === 'working'))) throw new Error('协同已暂停或仍在运行')
  if (!sources.length || !question.trim() || question.length > 4000) throw new Error('请核对问题和引用')
  for (const source of sources) {
    if (!source.text.trim() || !source.version || !source.sourceId) throw new Error('引用无效')
    observeRevision(room, source.sourceId, source.version)
    if (room.outdated.includes(source.id)) throw new Error('引用已纠正，请重新选取')
    if (!room.evidence.some(item => item.id === source.id)) {
      // 受限原文仅存在于本次授权的选区和预览中，不进入历史证据。
      room.evidence.push(source.allowArchive === false ? {...source,text:''} : source)
    }
  }
  room.focus = sources.map(source => source.id)
  for (const op of room.operations) if (op.state === 'pending') op.state = 'cancelled'
  const id = randomUUID()
  const members = recipients(audience)
  if (!room.goal) room.goal = question
  const guidanceRevision = latestGuidance(room)?.revision
  room.rounds.push({ id, question, audience, ...(guidanceRevision ? {guidanceRevision} : {}), destination, evidence: [...room.focus], at: Date.now(),
    replies: members.map(agent => ({ agent, state: 'working', citations: [] })) })
  logRoom(room, 'user', question, id)
  for (const agent of members) logRoom(room, agent, '开始核对本轮资料', id)
  return id
}

export function takeControl(room: WorkspaceSession) {
  room.paused = true
  stopPending(room)
  logRoom(room, 'user', '已接管，未派发操作取消，已派发操作待核对')
}

export function proposeFilter(room: WorkspaceSession, roundId: string, actor: RoomAgent, target: string, filter: string, value: string, snapshotId?: string) {
  const round = room.rounds.at(-1)
  if (room.paused || !target || !filter || !value || round?.id !== roundId ||
      !round.replies.some(m => m.agent === actor && m.state === 'done')) throw new Error('成员或轮次已失效')
  if (room.operations.some(op => op.roundId === roundId && op.target === target && op.filter === filter && op.value === value)) return
  const op: RoomOperation = { id: randomUUID(), actor, roundId, target, snapshotId, filter, value, state: 'pending' }
  room.operations.push(op)
  logRoom(room, actor, '申请切换筛选：' + filter + ' → ' + value, op.id)
}

export function dispatchFilter(room: WorkspaceSession, id: string, target: string) {
  const op = room.operations.find(item => item.id === id)
  const latest = room.rounds.at(-1)
  if (!latest || sealed(latest) || latest.replies.some(m => m.state === 'working') || room.paused || !op || op.state !== 'pending' || op.target !== target || op.roundId !== room.rounds.at(-1)?.id) throw new Error('筛选申请已失效')
  if (room.operations.some(item => item.state === 'unknown' || item.state === 'dispatched')) throw new Error('已有动作执行中或待核对')
  for (const other of room.operations) if (other.state === 'pending') other.state = 'cancelled'
  op.state = 'dispatched'
  logRoom(room, 'user', '已批准，开始切换筛选', id)
}
