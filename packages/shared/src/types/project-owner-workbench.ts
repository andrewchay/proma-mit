import type { OwnerExecutionAutonomousScheduleStatus } from './project-owner'
import type { OwnerManagementDeliveryReference, OwnerScheduledFollowUp } from './project-owner-management'

export interface OwnerWorkbenchTask {
  id: string
  title: string
  state: 'open' | 'draft' | 'paused' | 'completed' | 'cancelled'
  statusLabel: string
  responsibility: 'owner' | 'human' | 'unassigned'
  assignee?: string
  assigneeId?: string
  hasDependencies?: boolean
  parentId?: string
  executionSubTask?: true
  blocker?: string
  updatedAt: number
}

export interface OwnerWorkbenchDecision {
  id: string
  title: string
  taskId?: string
  destination?: 'owner' | 'deliveries'
  publication?: { reference: OwnerManagementDeliveryReference; destinationId: string }
  target?: { kind: 'message' | 'question' | 'followup' | 'review'; id: string }
}

export interface OwnerWorkbenchActivity extends OwnerWorkbenchDecision {
  kind: 'task' | 'run' | 'plan' | 'delivery' | 'decision'
  createdAt: number
}

export interface OwnerWorkbenchRun {
  id: string
  taskId: string
  title: string
  state: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled' | 'stale'
  management?: boolean
  error?: string
  updatedAt: number
}

export interface OwnerWorkbenchBudget {
  scope: 'project' | 'execution'
  committedMicros: number
  limitMicros: number
}

/** 只读摘要。缺失的来源保留错误，费用是账本占额。 */
export interface OwnerWorkbenchSnapshot {
  projectId: string
  objective?: string
  planState?: 'proposed' | 'confirmed' | 'stale'
  paused?: boolean
  qualityInterrupted?: boolean
  managementAuthorizationRequired?: boolean
  followUp?: OwnerScheduledFollowUp
  retryAt?: number
  waitingForFile?: import('./project-owner-management').OwnerManagementView['waitingForFile']
  schedule?: OwnerExecutionAutonomousScheduleStatus
  scheduleSubjectTaskId?: string
  tasks?: OwnerWorkbenchTask[]
  runs?: OwnerWorkbenchRun[]
  decisions: OwnerWorkbenchDecision[]
  planChanges: Array<{ version: number; state: string; reason: string; createdAt: number }>
  delivery?: 'delivered' | 'pending' | 'accepted' | 'changes_requested'
  latestDeliveryAt?: number
  latestDeliveryId?: string
  visit?: { previousAt?: number; through: number; changes: OwnerWorkbenchActivity[] }
  budget?: OwnerWorkbenchBudget
  updatedAt?: number
  errors: string[]
}
