import type { OwnerExecutionCommandView, OwnerManagementDeliveryReference, OwnerManagementMessage } from '@gravitas/shared'

type AuditMessage = Pick<OwnerManagementMessage, 'id' | 'projectId' | 'conversationId' | 'taskId' | 'eventId' | 'createdAt' | 'role' | 'delivery' | 'deliveryReference' | 'deliveryReviewDecision'>
type Review = NonNullable<OwnerExecutionCommandView['technicalReview']>
type Terminal = NonNullable<OwnerExecutionCommandView['terminalEvidence']>
interface AuditCommand extends Pick<OwnerExecutionCommandView, 'grantId' | 'taskId' | 'stepKey' | 'commandId' | 'executionId' | 'reworkOrdinal' | 'role' | 'createdAt' | 'state' | 'actualCostMicros' | 'reviewedExecution'> {
  technicalReview?: Pick<Review, 'ownerAccepted' | 'artifactVerified' | 'artifactHash' | 'verdict'>
  terminalEvidence?: Pick<Terminal, 'executionId' | 'commandId' | 'reason' | 'role' | 'capturedAt'>
}

const deliveryEvent = /^owner-delivery:([^:]+):[a-f0-9]{64}$/

function findItem(message: AuditMessage, stepKey: string | undefined, artifactHash: string) {
  const matches = message.delivery?.items.filter(item => item.artifactHash === artifactHash && (stepKey === undefined || item.stepKey === stepKey))
  return matches?.length === 1 ? matches[0] : undefined
}

/** 只用持久化交付、验收和命令绑定，导出时仅保留结构化摘要。 */
export function deliveryAudit(projectId: string, ref: OwnerManagementDeliveryReference, messages: readonly AuditMessage[], commands: readonly AuditCommand[]) {
  const message = messages.find(item => item.id === ref.messageId && item.projectId === projectId && item.role === 'assistant')
  if (!message || !/^[a-f0-9]{64}$/.test(ref.artifactHash)) return null
  const item = findItem(message, ref.stepKey, ref.artifactHash)
  if (!item) return null
  const { stepKey } = item
  const sameConversation = (row: AuditMessage) => row.projectId === projectId && row.taskId === message.taskId
    && row.conversationId === message.conversationId
  const reviews = messages.filter(row => {
    const link = row.deliveryReference
    return sameConversation(row) && row.role === 'user' && row.createdAt >= message.createdAt
      && link?.messageId === ref.messageId && link.artifactHash === ref.artifactHash
      && findItem(message, link.stepKey, link.artifactHash) === item
  }).sort((a, b) => a.createdAt - b.createdAt).map(row => ({ at: row.createdAt, decision: row.deliveryReviewDecision ?? 'feedback' as const }))

  // 本地逐字修订不产生新执行。原评审只归属显式绑定的基础版本。
  const revision = item.localTextRevision
  const base = revision ? messages.find(row => sameConversation(row) && row.role === 'assistant'
    && row.id === revision.baseMessageId && row.id !== message.id && row.createdAt <= message.createdAt
    && Boolean(findItem(row, stepKey, revision.baseArtifactHash))) : message
  const reviewedHash = revision?.baseArtifactHash ?? ref.artifactHash
  const binding = item.reviewBinding
  const grant = base && deliveryEvent.exec(base.eventId)?.[1]
  const accepted = commands.filter(row => row.role === 'reviewer' && row.stepKey === stepKey && row.technicalReview?.ownerAccepted
    && row.technicalReview.artifactVerified && row.technicalReview.artifactHash === reviewedHash && row.technicalReview.verdict === 'approved'
    && (binding ? row.createdAt <= message.createdAt && row.commandId === binding.reviewerCommandId
      && row.reviewedExecution?.commandId === binding.executorCommandId
      : base && grant && row.grantId === grant && row.createdAt <= base.createdAt))
  const anchor = accepted.length === 1 ? accepted[0] : undefined
  const attempts = anchor ? commands.filter(row => row.grantId === anchor.grantId && row.stepKey === stepKey && row.taskId === anchor.taskId
    && row.reworkOrdinal <= anchor.reworkOrdinal && row.createdAt <= anchor.createdAt).sort((a, b) => a.createdAt - b.createdAt) : []
  const execution = anchor?.reviewedExecution
  const reviewedCommand = execution && attempts.find(row => row.role === 'executor' && row.reworkOrdinal === anchor?.reworkOrdinal
    && row.commandId === execution.commandId && row.executionId === execution.executionId)
  const entries = attempts.map(row => {
    const end = row.terminalEvidence
    const bound = end && end.commandId === row.commandId && end.executionId === row.executionId && end.role === row.role
    const costMicros = row.actualCostMicros !== null && Number.isSafeInteger(row.actualCostMicros) && row.actualCostMicros >= 0 ? row.actualCostMicros : null
    return {
      round: row.reworkOrdinal, role: row.role, state: row.state, createdAt: row.createdAt,
      result: bound ? end.reason : '缺少匹配终态', ...(bound ? { recordedAt: end.capturedAt } : {}),
      costMicros, evidenceForVersion: row === anchor ? 'review' as const : row === reviewedCommand ? 'execution' as const : undefined,
    }
  })
  const missingTerminal = entries.filter(row => row.result === '缺少匹配终态').length
  const unknownCosts = entries.filter(row => row.costMicros === null).length
  const knownCostMicros = entries.some(row => row.costMicros !== null)
    ? entries.reduce((sum, row) => sum + (row.costMicros ?? 0), 0) : null
  return {
    artifactHash: ref.artifactHash, ...(revision ? { baseArtifactHash: reviewedHash } : {}),
    attempts: entries, reviews, knownCostMicros, unknownCosts, missingTerminal,
    linkStatus: !anchor ? 'review_unavailable' as const : !reviewedCommand ? 'execution_unavailable' as const : 'linked' as const,
  }
}
