/** 一个项目、工作区与浏览身份下的一份本机协同现场。 */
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
}

export interface RoomReply {
  agent: RoomAgent
  state: 'working' | 'done' | 'failed' | 'interrupted'
  message?: string
  citations: string[]
  dissent?: boolean
}

export interface RoomRound {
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
  filter: string
  value: string
  state: 'pending' | 'dispatched' | 'verified' | 'cancelled' | 'unknown' | 'reconciled'
}

export interface WorkspaceSession {
  id: string
  revision: number
  goal: string
  members: ('user' | RoomAgent)[]
  paused: boolean
  focus: string[]
  evidence: RoomEvidence[]
  outdated: string[]
  rounds: RoomRound[]
  operations: RoomOperation[]
  timeline: { at: number; actor: 'user' | RoomAgent | 'system'; text: string; ref?: string }[]
}

export interface RoomAsk {
  snapshotId: string
  channelId: string
  modelId: string
  question: string
  audience: RoomAudience
}

export type RoomCommand =
  | { kind: 'read' | 'pause' }
  | { kind: 'approve' | 'reject' | 'reconcile'; operationId: string; revision: number }
  | { kind: 'resume'; revision: number }
  | { kind: 'preview'; revision: number; ask: RoomAsk }
  | { kind: 'submit'; revision: number; token: string }

export interface RoomPreview {
  token: string
  destination: string
  prompt: string
  agents: RoomAgent[]
}

export interface RoomResult {
  room: WorkspaceSession
  preview?: RoomPreview
}
