import { ownerSuppliedSourceText } from './project-owner-intervention-policy'
import { createHash } from 'node:crypto'
import { getOwnerManagementMessage } from './project-owner-management-store'
import { getProjectDb } from './project-sqlite-store'

export const OWNER_SOURCE_WAIT_PREFIX = 'owner-source-wait:'
export const OWNER_SOURCE_REPLY_PREFIX = 'source-reply:'

export function ownerSourceWaitEvent(grantId: string, taskId: string): string {
  return `${OWNER_SOURCE_WAIT_PREFIX}${grantId}:${taskId}`
}

function readPrompt(projectId: string, eventId: string) {
  const id = createHash('sha256').update(JSON.stringify({ eventId, role: 'assistant', kind: 'attention' })).digest('hex')
  return getOwnerManagementMessage(projectId, id)
}

function readSourceReply(projectId: string, promptId: string) {
  const row = getProjectDb().prepare(`SELECT id FROM project_owner_management_messages
    WHERE project_id=? AND json_extract(payload,'$.sourcePromptId')=? LIMIT 1`).get(projectId, promptId) as { id: string } | undefined
  const message = row ? getOwnerManagementMessage(projectId, row.id) : null
  return message?.role === 'user' && message.kind === 'conversation' && message.eventId.startsWith(OWNER_SOURCE_REPLY_PREFIX)
    && ownerSuppliedSourceText(message.content) ? message : null
}

export function readOwnerSuppliedSource(projectId: string, grantId: string, taskId: string) {
  const prompt = readPrompt(projectId, ownerSourceWaitEvent(grantId, taskId))
  const reply = prompt && readSourceReply(projectId, prompt.id)
  if (!reply || reply.conversationId !== prompt?.conversationId || reply.taskId !== prompt.taskId) return null
  const text = ownerSuppliedSourceText(reply.content)
  return text ? { messageId: reply.id, text } : null
}

export function listPendingOwnerSourcePrompts(projectId: string, kind: 'source' | 'tool' = 'source') {
  const db = getProjectDb()
  const grant = db.prepare(`SELECT id, task_id, revalidation_id, state, dispatch_mode, expires_at FROM project_owner_execution_grants
    WHERE project_id=? ORDER BY issued_at DESC LIMIT 1`).get(projectId) as {
      id: string; task_id: string | null; revalidation_id: string; state: string; dispatch_mode: string; expires_at: number
    } | undefined
  if (!grant || grant.state !== 'active' || grant.dispatch_mode !== 'autonomous' || grant.expires_at <= Date.now()) return []
  const rows = db.prepare(`SELECT event_id FROM project_owner_management_messages
    WHERE project_id=? AND event_id LIKE ? ORDER BY rowid`).all(projectId, `${kind === 'tool' ? 'owner-tool-wait:' : OWNER_SOURCE_WAIT_PREFIX}${grant.id}:%`) as { event_id: string }[]
  if (!rows.length) return []
  const { getOwnerExecutionRevalidation } = require('./project-owner-execution-revalidation') as typeof import('./project-owner-execution-revalidation')
  const view = getOwnerExecutionRevalidation({ projectId, taskId: grant.task_id ?? undefined })
  if (view.status !== 'current' || view.revalidation?.id !== grant.revalidation_id) return []
  const started = new Set((db.prepare(`SELECT DISTINCT source_task_id FROM project_owner_execution_commands
    WHERE project_id=? AND grant_id=? AND role='executor' AND state<>'released'`).all(projectId, grant.id) as { source_task_id: string }[])
    .map(item => item.source_task_id))
  return rows.flatMap(row => {
    if (started.has(row.event_id.slice(row.event_id.lastIndexOf(':') + 1))) return []
    const prompt = readPrompt(projectId, row.event_id)
    return prompt && prompt.taskId === (grant.task_id ?? undefined) && !readSourceReply(projectId, prompt.id)
      ? [prompt] : []
  })
}
