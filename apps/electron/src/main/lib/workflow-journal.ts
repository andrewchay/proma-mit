import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, readFileSync, rmSync } from 'node:fs'
import type { WorkflowRun, WorkflowRunCheckpoint, WorkflowRunEvent } from '@gravitas/shared'
import { getWorkflowRunCheckpointsPath, getWorkflowRunEventsPath, getWorkflowRunPath } from './config-paths'
import { writeJsonFileAtomic } from './safe-file'

interface Pending {
  checkpoint: WorkflowRunCheckpoint
  events: WorkflowRunEvent[]
}

/** 旧坏尾行仍在原文件。续写前补换行，不能让下一条已提交记录被坏行吞掉。 */
function lines<T extends { id: string; runId: string }>(path: string, runId: string): T[] {
  if (!existsSync(path)) return []
  const result: T[] = []
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line.trim()) continue
    let row: T
    try { row = JSON.parse(line) as T } catch { continue }
    if (row?.runId !== runId || !row.id) throw new Error('Workflow 日志身份冲突，停止恢复')
    result.push(row)
  }
  return result
}

function append(path: string, records: unknown[]): void {
  if (!records.length) return
  const separator = existsSync(path) && !readFileSync(path, 'utf8').endsWith('\n') ? '\n' : ''
  appendFileSync(path, separator + records.map(r => JSON.stringify(r) + '\n').join(''), { encoding: 'utf8', flush: true })
}

function checkpoints(workflowId: string, runId: string): WorkflowRunCheckpoint[] {
  const log = lines<WorkflowRunCheckpoint>(getWorkflowRunCheckpointsPath(workflowId, runId), runId)
  for (const entry of log) {
    if (entry.run?.id !== runId || entry.run.snapshot?.definitionId !== workflowId || !Number.isSafeInteger(entry.sequence)) {
      throw new Error('Workflow 检查点身份冲突')
    }
  }
  return log
}

/** 只修复本机存储，绝不调用执行器。意向是完整快照和冻结事件，检查点是提交回执。 */
export function recoverTransition(workflowId: string, runId: string): void {
  const path = getWorkflowRunPath(workflowId, runId)
  const pending = path + '.pending'
  if (!existsSync(pending)) return
  const { checkpoint, events } = JSON.parse(readFileSync(pending, 'utf8')) as Pending
  if (checkpoint?.runId !== runId || checkpoint.run?.id !== runId || checkpoint.run.snapshot?.definitionId !== workflowId ||
      checkpoint.run.journalSequence !== checkpoint.sequence || !checkpoint.id || !events?.length || events.some(e => !e.id || e.runId !== runId) || events[0]?.id !== checkpoint.id) {
    throw new Error('Workflow 意向无法核对，保留原件')
  }
  const latest = checkpoints(workflowId, runId).at(-1)
  if (latest?.id === checkpoint.id) {
    if (JSON.stringify(latest) !== JSON.stringify(checkpoint)) throw new Error('Workflow 回执与意向冲突')
  } else if (checkpoint.sequence !== (latest?.sequence ?? 0) + 1) throw new Error('Workflow 意向版本冲突')
  const eventPath = getWorkflowRunEventsPath(workflowId, runId)
  const existing = new Map(lines<WorkflowRunEvent>(eventPath, runId).map(e => [e.id, e]))
  for (const e of events) {
    if (existing.has(e.id) && JSON.stringify(existing.get(e.id)) !== JSON.stringify(e)) throw new Error('Workflow 事件内容冲突')
  }
  if (existsSync(path)) {
    const current = JSON.parse(readFileSync(path, 'utf8')) as WorkflowRun
    if (current.id !== runId || current.snapshot?.definitionId !== workflowId ||
        (current.journalSequence ?? 0) > checkpoint.sequence ||
        (current.journalSequence === checkpoint.sequence && JSON.stringify(current) !== JSON.stringify(checkpoint.run))) {
      throw new Error('Workflow 快照与意向冲突')
    }
  }
  writeJsonFileAtomic(path, checkpoint.run)
  append(eventPath, events.filter(e => !existing.has(e.id)))
  if (latest?.id !== checkpoint.id) append(getWorkflowRunCheckpointsPath(workflowId, runId), [checkpoint])
  rmSync(pending)
}

export function commitTransition(workflowId: string, run: WorkflowRun, event: WorkflowRunEvent, extra: WorkflowRunEvent[]): void {
  const pending = getWorkflowRunPath(workflowId, run.id) + '.pending'
  if (existsSync(pending)) throw new Error('Workflow 存在未决意向，请先对账')
  const previous = checkpoints(workflowId, run.id).at(-1)?.sequence ?? 0
  if (run.journalSequence !== undefined && run.journalSequence !== previous) throw new Error('Workflow 快照版本冲突')
  run.journalSequence = previous + 1
  const checkpoint: WorkflowRunCheckpoint = {
    id: event.id, runId: run.id, sequence: run.journalSequence,
    occurredAt: event.occurredAt, eventType: event.type, nodeId: event.nodeId, run,
  }
  writeJsonFileAtomic(pending, { checkpoint, events: [event, ...extra] }, true)
  recoverTransition(workflowId, run.id)
}

export function listWorkflowRunCheckpoints(workflowId: string, runId: string): WorkflowRunCheckpoint[] {
  recoverTransition(workflowId, runId)
  return checkpoints(workflowId, runId)
}

export function listWorkflowRunEvents(workflowId: string, runId: string): WorkflowRunEvent[] {
  recoverTransition(workflowId, runId)
  return lines<WorkflowRunEvent>(getWorkflowRunEventsPath(workflowId, runId), runId)
}

export function transitionEvents(run: WorkflowRun, event: WorkflowRunEvent, ready: string[], skipped: string[]): WorkflowRunEvent[] {
  const result: WorkflowRunEvent[] = []
  const record = (type: WorkflowRunEvent['type'], nodeId?: string): void => {
    result.push({ id: randomUUID(), runId: run.id, occurredAt: event.occurredAt, type, nodeId })
  }
  for (const id of ready) record('node_ready', id)
  for (const id of skipped) record('node_skipped', id)
  if (run.status === 'completed') record('run_completed')
  return result
}
