export interface PerformanceSample {
  timestamp: number
  kind: 'input' | 'long-task' | 'frame'
  durationMs: number
  streaming: boolean
}

export interface PerformanceSnapshotResult {
  saved: boolean
  path?: string
}

export const PERFORMANCE_REVIEW_CHANNEL = 'performance-monitor:review'
export const PERFORMANCE_LATEST_REVIEW_CHANNEL = 'performance-monitor:latest-review'
export const PERFORMANCE_REVIEW_UPDATED_CHANNEL = 'performance-monitor:review-updated'
export const PERFORMANCE_REVIEW_NOTIFICATION = 'performance-review'

export type PerformanceActivityKind = 'pi-response' | 'pi-error' | 'pi-retry' | 'write' | 'edit' | 'agent-progress' | 'agent-start' | 'agent-end' | 'settings' | 'workspace' | 'input'
export type PerformanceLogSource = 'runs' | 'file-mutations' | 'config-audit'

export interface PerformanceActivity {
  kind: PerformanceActivityKind
  timestamp: number
}

export interface PerformanceStall {
  kind: 'main' | 'renderer'
  timestamp: number
  durationMs: number
  activities: PerformanceActivity[]
}

export interface PerformanceIncident {
  capturedAt: number
  appVersion?: string
  stalls: PerformanceStall[]
}

export interface PerformanceReview {
  incidents: PerformanceIncident[]
  skippedSnapshots: number
  matchWindowMs: number
  logCoverage: Record<PerformanceLogSource, 'read' | 'partial' | 'unavailable'>
  patterns: { kind: PerformanceActivityKind; incidentCount: number }[]
  unmatchedIncidents: number
}

export interface PerformanceSuggestion {
  title: string
  evidence: string
  action: string
}

export interface PerformanceReviewReport {
  review: PerformanceReview
  suggestions: PerformanceSuggestion[]
  reviewedAt: number
  automatic: boolean
}

export interface AutomaticPerformanceReviewStatus {
  enabled: boolean
  report?: PerformanceReviewReport
  lastNotice?: PerformanceNotice
}

export interface PerformanceNotice {
  capturedAt: number
  message: string
  peakMs?: number
}
