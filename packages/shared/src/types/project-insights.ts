import type { ProjectChain } from './project-chain'

export const inspectionRules = {
  scoped: '仅在验收标准要求分母时检查百分比',
  broad: '检查所有百分比',
} as const
export type InspectionRule = keyof typeof inspectionRules
export type InsightPeriod = 'week' | 'three'
export type InsightAction =
  | { kind: 'archive' }
  | { kind: 'replay'; source: string; rule: InspectionRule }
  | { kind: 'adopt' | 'rollback'; target: number }
export type ProjectInsightRequest = { projectId: string } & (
  | { kind: 'status' }
  | { kind: 'read'; period: InsightPeriod }
  | (InsightAction & { revision: number; chainRevision: number; period: InsightPeriod })
)

export interface WorkSummary {
  start: number
  end: number
  durationMs: number
  executions: number
  accepted: number
  rejected: number
  ownerUsd: number | null
  known: number
  receipts: number
  incomplete: boolean
}

export interface InspectionReplay {
  source: string
  rule: InspectionRule
  fingerprint: string
  rows: Array<{ eventId: string; sample: 'before' | 'after' | 'control'; flagged: boolean }>
  blockers: string[]
}

export type InsightEvent = {
  revision: number
  at: number
  chainRevision: number
} & (
  | { kind: 'archive'; summary: WorkSummary }
  | { kind: 'replay'; result: InspectionReplay }
  | { kind: 'adopt'; target: number; rule: InspectionRule; eventCount: number }
  | { kind: 'rollback'; target: number }
)
export interface ProjectInsights {
  projectId: string
  revision: number
  chainRevision: number
  active?: Extract<InsightEvent, { kind: 'adopt' }>
  warnings: Array<{ id: string; version: number }>
  events: InsightEvent[]
  review?: {
    chain: ProjectChain
    summary: WorkSummary
    runs: Array<{ id: string; title: string | null; at: number; durationMs: number }>
    receipts: Array<{ at: number; verified: boolean; purpose?: string; amount: number | null }>
    pairs: Array<{ source: string; accepted?: string }>
  }
}
