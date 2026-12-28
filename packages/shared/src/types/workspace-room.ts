/** 一个项目、工作区与浏览身份下的一份本机协同现场。 */
export interface RoomEntry {
  projectId: string
  workspaceId: string
  project: string
  workspace: string
  accountRef?: 'secondary'
  updatedAt?: number
  needsReview?:boolean
  watchIssue?:string
}

export type RoomAgent = 'analyst' | 'reviewer'
export type RoomAudience = RoomAgent | 'independent' | 'discussion'
export interface RoomEvidence {
  id: string
  sourceId: string
  version: string
  title: string
  location: string
  text: string
  capturedAt: number
  gaps: string[]
  filters?: string[]
  /** 连接器摘录仅限本次授权，缺少标记的旧档案默认不允许重新外发。 */
  adapter?: import('./workbench-browser').WorkbenchAdapter
  allowArchive?: boolean
}

export type RoomFailure = 'limit' | 'unchanged' | 'unsupported' | 'format' | 'citation' | 'access' | 'provider'

export interface RoomVerificationGap {
  need:'read'|'write'|'external'|'human'
  reason:string
}

export interface RoomReply {
  verificationGap?:RoomVerificationGap
  failure?: RoomFailure
  agent: RoomAgent
  state: 'working' | 'done' | 'failed' | 'interrupted'
  message?: string
  citations: string[]
  dissent?: boolean
  /** 正文明确拒绝，结构化标记未提出异议。不得由此批准改稿。 */
  verdictConflict?: boolean
  approvesEdit?: boolean
}

export interface RoomEdit {
  version: number
  paragraphId: string
  /** 复核时绑定已交卷的改稿轮次。 */
  draftId?: string
  /** 仅在用户明确选择按驳回意见再次改写时提供。 */
  retryReviewId?: string
}

export interface RoomParagraph {
  id: string
  roundId: string
  agent: RoomAgent
  reviewId?: string
}

export interface RoomDecision {
  actor: 'user' | RoomAgent
  decision: 'not_verified' | 'approved' | 'rejected' | 'accepted' | 'superseded'
  at: number
  reviewId?: string
}
export interface RoomChange {
  artifactId: string
  baseVersion: number
  draftId: string
  changeSet: { paragraphId: string; replacementRoundId: string }
  evidenceRefs: string[]
  reviewDecisions: RoomDecision[]
}

export interface RoomReportView {
  version: number
  notifiedVersion: number
  latestVersion: number
  paragraphs: {text:string; stale:boolean; references:string[]}[]
}

export interface RoomReport {
  artifactId: string
  baseVersion: number
  version: number
  paragraphs: RoomParagraph[]
  at: number
}

export interface RoomEmployee {
  id: string
  name: string
  roleTemplateId?: string
  role: string
  channelId: string
  modelId: string
  updatedAt: number
  capabilityIds: string[]
}

export interface RoomContextManifest {
  agent: RoomAgent
  employee?: RoomEmployee
  destination: string
  channelId: string
  modelId: string
  system: string
  /** 同一席位换渠道或换模型后不得带入此前的定向对话。 */
  providerFingerprint?: string
  promptDigest: string
  evidenceRefs: string[]
  historyRounds: string[]
  tools: never[]
  retrieval: false
  privateMemory: false
}

export interface RoomRecheck {
  relatedParagraphs?:string[]
  artifactId:string
  version:number
  paragraphId:string
  changes:{from:string;to:string}[]
}

export interface RoomRound {
  guidanceRevision?: number
  resolvedAt?:number
  recheck?:RoomRecheck
  /** 用户在成员原稿上另存的候选稿。agent 只标记返工责任席位，没有新增模型交卷。 */
  userEditOf?: string
  archiveRoundId?: string
  contexts?: RoomContextManifest[]
  edit?: RoomEdit
  id: string
  question: string
  audience: RoomAudience
  destination: string
  evidence: string[]
  replies: RoomReply[]
  at: number
}

export interface RoomOperation {
  id: string
  actor: RoomAgent
  roundId: string
  target: string
  snapshotId?: string
  filter: string
  value: string
  state: 'pending' | 'dispatched' | 'verified' | 'cancelled' | 'unknown' | 'reconciled'
}

/** 任务状态和正文以项目 tasks 表为准，这里仅保留来源与关联。 */
export interface RoomTaskLink {
  taskId: string
  roundId: string
  agent: RoomAgent
  evidenceRefs: string[]
  title: string
}
export interface RoomTaskView {
  taskId: string
  status: 'draft' | 'confirmed' | 'changed' | 'missing'
  title: string
}

export type RoomResource = import('./workbench-browser').RestrictedAdapter
export type RoomDestination = 'owner' | 'storyboard'
export interface RoomTransfer {
  id:string
  artifactId:string
  version:number
  destination:RoomDestination
  evidenceRefs:string[]
  state:'pending' | 'watching' | 'saved' | 'cancelled' | 'changed' | 'blocked'
  fileWatch?: {
    sourceIds?:string[]
    warnedAt?:number
    id:string
    sourceId:string
    expiresAt:number
    status:'active'|'expired'|'stopped'|'unavailable'|'changed'
  }
  preparingStoryboard?:boolean
  ownerScope?:string
  topicId?:string
  at:number
}

export interface RoomTransferPreview {
  destination:RoomDestination
  artifactId:string
  version:number
  token:string
  locations:string[]
  shots?:import('./workbench-browser').WorkbenchStoryboardInput['shots']
}

export interface RoomGuidance {
  action: 'suggest' | 'confirm' | 'withdraw'
  text: string
  reason: string
  at: number
  revision: number
}

export interface WorkspaceSession {
  guidance?: RoomGuidance[]
  transfers?:RoomTransfer[]
  deniedResources?:Partial<Record<RoomAgent,RoomResource[]>>
  taskLinks: RoomTaskLink[]
  id: string
  revision: number
  goal: string
  /** 只在发起浏览会话内有效，冷启动清除。 */
  filterGrants?: Partial<Record<RoomAgent,{session:string;channelId:string;modelId:string;fingerprint:string;nonce:string}>>
  corrections?: {from:string; to:string; reason:string; at:number}[]
  bindings: Partial<Record<RoomAgent, RoomEmployee>>
  members: ('user' | RoomAgent)[]
  paused: boolean
  focus: string[]
  evidence: RoomEvidence[]
  outdated: string[]
  observed: { sourceId: string; version: string; generation: number }[]
  rounds: RoomRound[]
  changes: RoomChange[]
  reports: RoomReport[]
  operations: RoomOperation[]
  timeline: { at: number; actor: 'user' | RoomAgent | 'system'; text: string; ref?: string }[]
}

export interface RoomAsk {
  archiveRoundId?: string
  edit?: RoomEdit
  snapshotId: string
  channelId: string
  modelId: string
  question: string
  audience: RoomAudience
}

export type RoomTransferCommand =
  | {kind:'transfer'; destination:RoomDestination; artifactId:string; version:number; revision:number; token?:string}
  | {kind:'stopOwner' | 'checkStoryboard'; id:string; revision:number}

export type RoomCommand =
  | ({kind:'guidance'} & Omit<RoomGuidance,'at'>)
  | RoomTransferCommand
  | {kind:'resolveDiscussion';roundId:string;resolved:boolean;revision:number}
  | {kind:'proposeParagraph';version:number;paragraphId:string;revision:number;restoreVersion?:number;text?:string}
  | {kind:'recheckFile'; artifactId:string; version:number; paragraphId:string; revision:number; modelId:string; channelId:string}
  | {kind:'watchOwnerFile'|'stopOwnerFile'|'checkOwnerFile'; id:string; revision:number}
  | {kind:'resourceAccess'; agent:RoomAgent; resource:RoomResource; allow:boolean; revision:number}
  | { kind:'permission'; agent:RoomAgent; allow:boolean; channelId:string; modelId:string; revision:number }
  | { kind:'correct'; evidenceId:string; snapshotId:string; reason:string; revision:number; token?:string }
  | { kind:'exportReport'; artifactId:string; version:number; revision:number }
  | { kind:'locate'; evidenceId:string; revision:number }
  | { kind: 'read' | 'pause' }
  | { kind: 'approve' | 'reject' | 'reconcile'; operationId: string; revision: number }
  | { kind: 'taskDraft'; agent: RoomAgent; roundId: string; revision: number; title: string }
  | { kind: 'taskConfirm' | 'taskReject'; taskId: string; revision: number }
  | { kind: 'bind'; agent: RoomAgent; employeeId: string | null; revision: number }
  | { kind: 'append'; roundId: string; agent: RoomAgent; revision: number }
  | { kind: 'reviseDraft'; draftId: string; text: string; revision: number }
  | { kind: 'discard'; draftId: string; revision: number }
  | { kind: 'adopt'; reviewId: string; revision: number }
  | { kind: 'resume'; revision: number }
  | { kind: 'preview'; revision: number; ask: RoomAsk }
  | { kind: 'submit'; revision: number; token: string }

export interface RoomPreview {
  recheck?:RoomRecheck
  contexts: RoomContextManifest[]
  token: string
  destination: string
  prompt: string
  agents: RoomAgent[]
}

/** 仅为读投影。业务审批不依赖巡检时间，也不把状态写回协同正文。 */
export interface RoomWatchHealth {
  state:'unknown'|'ok'|'overdue'|'timeout'|'paused'|'expired'|'stopped'|'unavailable'|'changed'
  lastAttempt?:number
  lastSuccess?:number
  nextDue?:number
  gapFrom?:number
  gapTo?:number
}

export type RoomTeamCommand = {kind:'read'} | Extract<RoomCommand, {kind:'bind'|'resourceAccess'}>
export type RoomTeam = Pick<WorkspaceSession,'revision'|'bindings'|'deniedResources'|'paused'>

export interface RoomResult {
  watchHealth?:Record<string,RoomWatchHealth>
  transferPreview?:RoomTransferPreview
  correction?: {token:string; from:RoomEvidence; to:RoomEvidence; conclusions:number; tasks:number; paragraphs:number[]; operations:number;
    affectedReplies:{round:number; agent:RoomAgent}[]; affectedTasks:string[]}
  notice?: string
  projectTasks?: RoomTaskView[]
  room: WorkspaceSession
  preview?: RoomPreview
}

/** 只依据当前各段正文和审核记录。修完一段时，其他段落的旧引文仍需复核。 */
// 同一次盲审只可复用到引用集合相同且此后从未修改的原段。
export function recheckTargets(room:WorkspaceSession,round:RoomRound) {
  const plan=round.recheck
  const latest=room.reports.at(-1)
  if (!plan || !latest || plan.artifactId!==latest.artifactId || round.audience!=='independent' ||
    round.replies.some(m=>m.state!=='done') || round.evidence.some(id=>room.outdated.includes(id))) return []
  const base=room.reports.find(r=>r.version===plan.version&&r.artifactId===plan.artifactId)
  return latest.paragraphs.filter(part=>{
    if (part.id!==plan.paragraphId && !plan.relatedParagraphs?.includes(part.id)) return false
    const original=base?.paragraphs.find(p=>p.id===part.id)
    return original?.roundId===part.roundId && original.reviewId===part.reviewId
  })
}

export function outdatedReportRefs(room?:WorkspaceSession):Set<string> {
  const stale=new Set<string>()
  const latest=room?.reports?.at(-1)
  if (!room || !latest || !room.outdated.length) return stale
  const obsolete=new Set(room.outdated)
  const rounds=new Map(room.rounds.map(r=>[r.id,r]))
  for (const p of latest.paragraphs) {
    const writer=rounds.get(p.roundId)?.replies.find(m=>m.agent===p.agent)
    const review=p.reviewId ? rounds.get(p.reviewId)?.replies[0] : undefined
    for (const reply of [writer,review]) {
      for (const id of reply?.citations ?? []) if (obsolete.has(id)) stale.add(id)
    }
  }
  return stale
}
