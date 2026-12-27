export const AGENT_TRACE_IPC = {
  LIST: 'agent-trace:list',
  CHECK: 'agent-trace:check',
  AUTHORIZE_NEXT: 'agent-trace:authorize-next',
  EXPORT_ORIGINAL: 'agent-trace:export-original',
  REVIEW: 'agent-trace:review',
  SAVE_REVIEW: 'agent-trace:save-review',
} as const

export type AgentTraceCaptureStatus = 'captured' | 'session_only' | 'partial' | 'missing'

export interface AgentTraceCallSummary {
  callId: string
  startedAt: number
  endedAt?: number
  httpStatus?: number
  captureStatus: 'captured' | 'partial'
}

export interface AgentTraceRunSummary {
  traceId: string
  startedAt: number
  endedAt?: number
  runtime: string
  captureStatus: AgentTraceCaptureStatus
  calls: AgentTraceCallSummary[]
  toolCount: number
  assetCount: number
  pi?: {
    httpStatuses: number[]
    retries: number
    httpRetries: number
    extra: number
    retryDelayMs: number
    errors: number
    inputTokens: number
    outputTokens: number
    cacheRead: number
    cacheWrite: number
    knownCostUsd: number
    unpriced: number
    messages: number
  }
}

export interface AgentTraceList {
  runs: AgentTraceRunSummary[]
  hasSessionHistory: boolean
  authorizationExpiresAt?: number
}

export interface TraceMessageEvidence {
  id: string
  role: 'user' | 'assistant'
  preview: string
  fingerprint: string
  match: 'verified' | 'transcript_only'
}

export interface TraceAssetEvidence {
  ref: string
  kind: 'skill' | 'knowledge' | 'artifact'
  fingerprint: string
  sourceFingerprint?: string
  workspaceSkillSlug?: string
  sourceStatus?: 'matches' | 'changed' | 'missing' | 'unverified'
}

export interface TraceToolEvidence {
  id: string
  name: string
  callId?: string
  inputFingerprint?: string
  resultFingerprint?: string
  outcome: 'ok' | 'error' | 'unknown'
}

export type TraceReviewDecision = 'adopted' | 'rejected' | 'replaced' | 'needs_evidence'

export interface TraceReviewInput {
  traceFingerprint: string
  scenario: string
  decision: TraceReviewDecision
  reason: string
  correctionMessageId?: string
  acceptedMessageId?: string
  acceptedArtifactRef?: string
  skillRef?: string
  regression?: { statement: string; expected: string; excluded: string }
}

export interface TraceReviewReceipt {
  id: string
  traceId: string
  traceFingerprint: string
  createdAt: number
  scenario: string
  decision: TraceReviewDecision
  caseId?: string
  proposalId?: string
}

export interface TraceReviewEvidence {
  traceId: string
  traceFingerprint: string
  ready: boolean
  messages: TraceMessageEvidence[]
  assets: TraceAssetEvidence[]
  tools: TraceToolEvidence[]
  reviews: TraceReviewReceipt[]
}

export interface WorkCheckRequest {
  sessionId:string
  traceId:string
  modelId:string
  channelId:string
  token?:string
}
export type WorkCheckResult =
  | {token:string;destination:string;prompt:string;system:string}
  | {review:string;destination:string}
