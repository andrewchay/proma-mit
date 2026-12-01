import type { OwnerManagementMessage } from '@gravitas/shared'
import { getOwnerManagementMessage } from './project-owner-management-store'
import { parseOwnerDeliveryNoticePreference, parseOwnerInterventionFeedback, scoreOwnerInterventions } from './project-owner-intervention-policy'
import { getProjectDb } from './project-sqlite-store'

export function readOwnerInterventionReview(projectId: string) {
  const rows = getProjectDb().prepare(`SELECT id FROM project_owner_management_messages WHERE project_id=?
    AND (event_id LIKE 'owner-feedback:%' OR event_id LIKE 'owner-notice-preference:%')
    ORDER BY rowid DESC LIMIT 500`).all(projectId) as { id: string }[]
  let deliveryNotices: boolean | null = null
  const feedbackByTarget = new Set<string>()
  const samples = []
  let lateReports = 0
  for (const { id } of rows) {
    const message = getOwnerManagementMessage(projectId, id)
    if (message?.role !== 'user') continue
    if (message.eventId.startsWith('owner-notice-preference:')) {
      deliveryNotices ??= parseOwnerDeliveryNoticePreference(message.content)
      continue
    }
    const targetId = message.interventionTargetId
    if (!targetId || feedbackByTarget.has(targetId)) continue
    const target = getOwnerManagementMessage(projectId, targetId)
    const rating = parseOwnerInterventionFeedback(message.content)
    if (!target || !rating) continue
    feedbackByTarget.add(targetId)
    if (rating === 'late') lateReports += 1
    else if (rating === 'missed') samples.push({ id: targetId, expected: 'ask' as const, actual: 'continue' as const })
    else samples.push({ id: targetId, expected: 'continue' as const, actual: 'ask' as const })
  }
  const score = scoreOwnerInterventions(samples)
  return { deliveryNotices: deliveryNotices ?? false, reported: { total: score.total + lateReports, missed: score.missed, late: lateReports, unnecessary: score.unnecessary } }
}

export function findOwnerFeedbackTarget(messages: readonly OwnerManagementMessage[], taskId: string | undefined, rating: 'missed' | 'late' | 'unnecessary') {
  return messages.findLast(message => message.taskId === taskId && message.role === 'assistant'
    && (rating === 'missed' ? ['management_progress', 'reply', 'delivery'].includes(message.kind)
      : ['attention', 'clarification', 'configuration_required', 'change_proposal', 'execution_arranged'].includes(message.kind)))
}
