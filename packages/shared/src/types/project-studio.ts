export type StudioDomain = 'influencer' | 'paid-media' | 'outbound-sourcing' | 'research' | 'new-media'
export type StudioAppsRequest = { projectId: string } & (
  | { kind: 'list' }
  | { kind: 'note'; domain: StudioDomain; text: string; dueDate?: number }
  | { kind: 'pin'; domain: StudioDomain; pinned: boolean }
  | { kind: 'open'; domain: StudioDomain }
)
export interface StudioPassage {
  documentId: string
  contentHash: string
  chunkIndex: number
  location: string
  text: string
}
export type StudioLibraryRequest = { projectId: string } & (
  | { kind: 'browse' }
  | { kind: 'catalog' }
  | { kind: 'search'; query: string }
  | ({ kind: 'read' } & Pick<StudioPassage, 'documentId' | 'contentHash' | 'chunkIndex'>)
)
export interface StudioDeadline {
  kind: 'task' | 'owner'
  id: string
  title: string
  dueAt: number
  label: string
}

/** 看板只分享汇总数字。任务标题、负责人和说明不进入快照。 */
export function studioBoardMetrics(
  rows: readonly { status: string; createdAt: number }[],
  states: readonly { id: string; stateGroup: string }[],
  now = new Date(),
) {
  const groups = new Map(states.map(s => [s.id,s.stateGroup]))
  const active = rows.filter(t => groups.get(t.status) !== 'cancelled')
  const completed = active.filter(t => groups.get(t.status) === 'completed').length
  const months = Array.from({length:6},(_,i) => {
    const start = new Date(now.getFullYear(),now.getMonth()-5+i,1)
    const end = new Date(start.getFullYear(),start.getMonth()+1,1)
    return { year:start.getFullYear(), month:start.getMonth()+1, count:rows.filter(t => t.createdAt >= start.getTime() && t.createdAt < end.getTime()).length }
  })
  const rate = active.length ? (100*completed/active.length).toFixed(2) : '—'
  const text = ['项目进度看板（仅汇总）', '任务数（不含已取消） '+active.length+' 项，已完成 '+completed+' 项，完成率 '+(active.length ? rate+'%' : '无分母'),
    '现有任务按创建月份统计（含已取消）', ...months.map(m=>m.year+' 年 '+m.month+' 月新增 '+m.count+' 项')].join('\n')
  return { total:active.length, completed, rate, months, text }
}

export type StudioSourceRequest = { projectId: string; workspaceId: string } & (
  | { kind: 'board'; expected: string }
  | ({ kind: 'passage' } & Pick<StudioPassage, 'documentId' | 'contentHash' | 'chunkIndex'>)
)
export interface StudioSourceRef {
  sessionId: string
  snapshotId: string
  version: string
  range: string
}

/** 项目资料只返回展示用的相对位置，不接受渲染端拼接的磁盘路径。 */
export interface StudioMaterialSource {
  workspaceId: string
  sessionId: string
  sessionTitle: string
  archived: boolean
  attached: boolean
  inSessionDirectory: boolean
  /** 每个摘要保留最后一次写入时间。记录用于回看来源，预览仍读取当前原件。 */
  versions: { digest: string; recordedAt: number }[]
  tasks: { id: string; title: string }[]
}

export interface StudioMaterial {
  id: string
  kind: 'session' | 'attachment' | 'shared' | 'local'
  location: string
  workspace: string
  workspaceId: string
  sessionId?: string
  archived?: boolean
  inLocalDirectory: boolean
  confirmedWrite: boolean
  sources?: StudioMaterialSource[]
  resume?: { key: string; version: string }
  modified: number
  bytes: number
}
export type StudioMaterialsRequest = { projectId: string } & (
  | { kind: 'list'; local?: boolean }
  | { kind: 'history'; workspaceId: string }
  | { kind: 'work'; workspaceId: string; workId: string; verification?: StudioWorkVerification }
  | { kind: 'observe-work'; workspaceId: string; workId: string }
  | { kind: 'observe-project' }
  | { kind: 'preview' | 'reveal'; id: string }
)
export interface StudioHistoryCandidate {
  sessionId: string
  title: string
  archived: boolean
  taskCount: number
  fileCount: number
  attachmentCount: number
  writtenFileCount: number
  review: ('work-link' | 'shared-task' | 'shared-file' | 'attachment-unavailable' | 'insufficient-evidence' | 'incomplete-scan')[]
}

export interface StudioMaterialsResult {
  rows: StudioMaterial[]
  notices: string[]
  preview?: string
  history?: { sessions: StudioHistoryCandidate[]; registeredCount: number; rejectedCount?: number }
  observation?: StudioWorkObservation
  projectObservation?: StudioProjectObservation
}

export interface StudioWorkVerification {
  requestId: string
  workRevision: number
  goalId: string
  goalRevision: number
  criterionIndex: number
  artifact: { key: string; version: string }
  verdict: 'supported' | 'gap'
  note: string
}

export interface StudioWorkTask {
  id: string
  title: string
  available: boolean
}

export interface StudioWorkIssueChange {
  kind: 'recorded' | 'resolved'
  workRevision: number
  recordedAt: number
}

export type StudioWorkCriterionState = 'missing' | 'supported' | 'gap' | 'stale'

export interface StudioWorkObservation {
  observedAt: number
  workRevision: number
  workStatus: StudioHistoricalWork['status']
  issue: string
  issueChange?: StudioWorkIssueChange
  taskCounts: { total: number; completed: number; cancelled: number; unknown: number }
  fileCount: number
  sourceCount: number
  goals: {
    id: string
    title: string
    revision: number
    available: boolean
    criteria: {
      text: string
      state: StudioWorkCriterionState
      evidence?: { location: string; checkedAt: number; note: string; artifact: StudioWorkVerification['artifact'] }
    }[]
  }[]
  suggestion: { kind: 'goal' | 'recheck' | 'evidence' | 'issue' | 'review'; text: string }
}

export interface StudioProjectObservation {
  observedAt: number
  workspaceScopeKey: string
  checkedWorkspaceCount: number
  uncheckedWorkspaceCount: number
  incomplete: boolean
  notices: string[]
  taskCounts: StudioWorkObservation['taskCounts']
  goal?: {
    revision: number
    title: string
    criteria: {
      text: string
      state: 'missing' | 'supported' | 'gap' | 'stale' | 'conflict' | 'uncovered'
      sources: { workId: string; state: StudioWorkCriterionState }[]
    }[]
  }
  works: {
    id: string
    title: string
    observation: StudioWorkObservation
    continuity?: StudioWorkContinuity
    source?: StudioWorkSourceTarget
  }[]
}

export type StudioWorkWaitReason = 'work-paused' | 'task-paused' | 'dependency' | 'scheduled-start' | 'within-deadline'

export type StudioWorkContinuity =
  | { state: 'unconfirmed' }
  | { state: 'unavailable'; reason?: 'execution-reconciliation' }
  | { state: 'waiting'; reasons: StudioWorkWaitReason[]; nextStartAt?: number }
  | { state: 'in-flight'; taskCount: number }
  | { state: 'overdue'; progressKey: string; dueAt: number; taskTitle: string; taskCount: number }

export type StudioOwnerWatchRequest = { projectId: string } & (
  | { kind: 'read' }
  | { kind: 'set'; enabled: boolean }
  | { kind: 'mark-viewed' }
  | { kind: 'save-milestone'; label: string }
  | { kind: 'delete-milestone'; id: string }
)

export type StudioOwnerPlanReview =
  | { kind: 'review'; trigger: 'gap' | 'uncovered' | 'stall'; planVersion: number; planRevision: number }
  | { kind: 'hold'; reason: 'no-current-confirmed-plan' | 'plan-unavailable' }

export interface StudioOwnerWatchWorkRef {
  id: string
  title?: string
  workspaceId?: string
  sessionId?: string
  archived?: boolean
}

export type StudioOwnerWatchComparison =
  | { kind: 'baseline' | 'scope-changed' | 'incomplete' }
  | {
    kind: 'compared'
    previousAt: number
    interrupted: boolean
    addedWork: number
    removedWork: number
    newIssues: number
    clearedIssues: number
    revisedIssues: number
    goalChanged: boolean
    criteriaChanged: number
    criteriaRegressed: number
    /** 可回查原证据的 Work 引用；旧回执没有这些字段时只显示计数。 */
    addedWorks?: StudioOwnerWatchWorkRef[]
    removedWorks?: StudioOwnerWatchWorkRef[]
    newIssueWorks?: StudioOwnerWatchWorkRef[]
    clearedIssueWorks?: StudioOwnerWatchWorkRef[]
    revisedIssueWorks?: StudioOwnerWatchWorkRef[]
  }

export interface StudioOwnerWatchReceipt {
  scheduledAt: number
  checkedAt: number
  activationRevision?: number
  previousReceiptUnavailable?: boolean
  missedChecks: number
  coverage: 'observed' | 'partial' | 'unavailable'
  workspaceCount: number
  workCount: number
  openIssues: number
  unresolvedCriteria: number
  missingGoal: boolean
  goalRevision?: number
  nextStep?: 'sources' | 'register-work' | 'goal' | 'conflict' | 'gap' | 'stale' | 'uncovered' | 'evidence' | 'issue' | 'stall' | 'none'
  planReview?: StudioOwnerPlanReview
  comparison?: StudioOwnerWatchComparison
  continuity?: {
    waiting: number
    inFlight?: number
    unavailable: number
    unconfirmed: number
    stalled: number
    overdue: { workId: string; progressKey: string; dueAt: number; observedSince: number }[]
  }
}

export interface StudioOwnerWatchMilestone {
  id: string
  label: string
  savedAt: number
  comparison: StudioOwnerWatchComparison
}

export interface StudioOwnerWatch {
  enabled: boolean
  status: 'inactive' | 'paused' | 'checking' | 'covered' | 'limited' | 'overdue'
  historyUnavailable?: boolean
  sourceScopeChanged?: boolean
  goalBasisIssue?: 'changed' | 'unavailable'
  nextAt?: number
  lastSuccessAt?: number
  lastGap?: { since: number; missedChecks: number }
  latest?: StudioOwnerWatchReceipt
  /** 自本人上次查看以来的变化（对照上次标记查看时的完整核对）。 */
  viewedAt?: number
  sinceViewed?: StudioOwnerWatchComparison
  /** 自指定里程碑以来的变化。 */
  milestones?: StudioOwnerWatchMilestone[]
}

export interface StudioWorkProposal {
  issue: string
  goalIds: string[]
  taskIds?: string[]
  status?: StudioHistoricalWork['status']
}

export type StudioWorkConflictField = 'issue' | 'goalIds' | 'taskIds' | 'status'

/** 基于过期基线提交的修改：保留提案与当前版本，等待人工选择。 */
export interface StudioWorkConflict {
  id: string
  baseRevision: number
  currentRevision: number
  proposed: StudioWorkProposal
  changedFields: StudioWorkConflictField[]
  recordedAt: number
}

export interface StudioHistoricalWork {
  id: string
  title: string
  revision: number
  status: 'active' | 'paused' | 'archived'
  issue: string
  issueChange?: StudioWorkIssueChange
  tasks: StudioWorkTask[]
  sources: { sessionId: string; title: string; archived: boolean; available: boolean }[]
  goals: { id: string; title: string; revision: number; available: boolean; objective?: string; criteria?: string[] }[]
  conflicts?: StudioWorkConflict[]
}

type StudioWorkMutation = { requestId: string } & (
  | { kind: 'confirm'; title: string; sessionIds: string[] }
  | { kind: 'reject'; sessionIds: string[] }
  | { kind: 'link'; workId: string; revision: number; sessionIds: string[] }
  | { kind: 'split'; workId: string; revision: number; title: string; sessionIds: string[] }
  | { kind: 'review'; workId: string; revision: number; issue: string; goalIds: string[]; taskIds?: string[]; status?: StudioHistoricalWork['status'] }
  | { kind: 'resolve-conflict'; workId: string; revision: number; conflictId: string; choice: 'accept-proposal' | 'keep-current' }
)

export type StudioWorkRequest = { projectId: string; workspaceId: string } & (
  | { kind: 'list' }
  | { kind: 'linked-source'; sessionId: string }
  | { kind: 'source'; workId: string; sessionId: string }
  | StudioWorkMutation
)

export interface StudioWorkSourceTarget {
  projectId: string
  workspaceId: string
  workId: string
  sessionId: string
  archived: boolean
}

export interface StudioWorkResult {
  works: StudioHistoricalWork[]
  goals: StudioHistoricalWork['goals']
  tasks?: StudioWorkTask[]
  rejected: string[]
  focusedWorkId?: string
  source?: StudioWorkSourceTarget
}
