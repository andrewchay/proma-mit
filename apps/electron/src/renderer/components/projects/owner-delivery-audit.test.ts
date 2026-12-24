import { expect, test } from 'bun:test'
import { deliveryAudit } from './owner-delivery-audit'

const reference = { messageId: 'delivery', stepKey: 'report', artifactHash: 'a'.repeat(64) }
const artifact = { ...reference, title: '报告', acceptanceCriteria: [], content: '不应导出交付正文', ownerDecision: '已认可', reviewerSummary: '通过' }
const delivery = { id: 'delivery', projectId: 'p', conversationId: 'project-owner', eventId: 'owner-delivery:g:' + 'b'.repeat(64), createdAt: 5, role: 'assistant' as const,
  delivery: { schemaVersion: 1 as const, planVersion: 1, items: [artifact] } }
const correction = { ...delivery, id: 'correction', role: 'user' as const, createdAt: 6, deliveryReference: reference, deliveryReviewDecision: 'changes_requested' as const, content: '不应导出这段话' }
const command = { grantId: 'g', taskId: 't', stepKey: 'report', commandId: 'secret-command', executionId: 'secret-execution',
  reworkOrdinal: 1, role: 'reviewer' as const, createdAt: 3, state: 'settled' as const, actualCostMicros: 120,
  technicalReview: { ownerAccepted: true, artifactVerified: true, artifactHash: reference.artifactHash, verdict: 'approved' as const },
  terminalEvidence: { executionId: 'secret-execution', commandId: 'secret-command', reason: 'completed' as const, role: 'reviewer' as const, capturedAt: 4 } }
test('按交付版本回查同任务失败与费用，只输出白名单，旧版本和其他项目纠正不能串入', () => {
  const report = deliveryAudit('p', reference, [delivery, correction, { ...correction, projectId: 'other' },
    { ...correction, conversationId: 'other' }, { ...correction, deliveryReference: { ...reference, artifactHash: 'other' } }], [
    command, { ...command, grantId: 'other' }, { ...command, stepKey: 'other' }, { ...command, createdAt: 6 },
    { ...command, createdAt: 4, reworkOrdinal: 2, commandId: 'future', technicalReview: undefined },
    { ...command, createdAt: 1, reworkOrdinal: 0, commandId: 'first', state: 'failed', technicalReview: undefined, actualCostMicros: null },
  ])
  expect(report?.attempts.map(row => row.result)).toEqual(['缺少匹配终态', 'completed'])
  expect(report?.attempts[0]?.costMicros).toBeNull()
  expect(report?.reviews).toEqual([{ at: 6, decision: 'changes_requested' }])
  expect(report).toMatchObject({ knownCostMicros: 120, unknownCosts: 1, missingTerminal: 1, linkStatus: 'execution_unavailable' })
  expect(JSON.stringify(report)).not.toMatch(/secret|正文|这段话|correction/)
})
test('无精确评审或多个任务匹配时不拼接历史', () => {
  const gap = { linkStatus: 'review_unavailable', attempts: [], knownCostMicros: null }
  expect(deliveryAudit('p', reference, [delivery, correction], [command, { ...command, taskId: 't2' }])).toMatchObject({
    ...gap, reviews: [{ at: 6, decision: 'changes_requested' }],
  })
  expect(deliveryAudit('p', reference, [delivery], [{ ...command, technicalReview: undefined }])).toMatchObject(gap)
  expect(deliveryAudit('p', reference, [{ ...delivery, projectId: 'other' }], [command])).toBeNull()
})

test('同一任务多个评审匹配或缺少 Owner 验收决定时不归属', () => {
  expect(deliveryAudit('p', reference, [delivery], [command, { ...command, commandId: 'another' }])?.attempts).toBeEmpty()
  expect(deliveryAudit('p', reference, [delivery], [{ ...command, technicalReview: { ...command.technicalReview, ownerAccepted: false } }])?.attempts).toBeEmpty()
})

test('历史反馈缺步骤时仅按同交付中唯一的摘要补全步骤', () => {
  const legacy = { messageId: reference.messageId, artifactHash: reference.artifactHash }
  const feedback = { ...correction, deliveryReference: legacy }
  expect(deliveryAudit('p', legacy, [delivery, feedback], [command])?.reviews).toEqual([{ at: 6, decision: 'changes_requested' }])
  const sharedHash = { ...delivery, delivery: { ...delivery.delivery, items: [artifact, { ...artifact, stepKey: 'other' }] } }
  expect(deliveryAudit('p', reference, [sharedHash, feedback], [command])?.reviews).toBeEmpty()
  expect(deliveryAudit('p', legacy, [sharedHash, feedback], [command])).toBeNull()
})

test('本地修订只沿指定基础版本查找原执行和评审，用户反馈按所选版本独立记录', () => {
  const revisedRef = { ...reference, messageId: 'revised', artifactHash: 'c'.repeat(64) }
  const revised = { ...delivery, id: revisedRef.messageId, createdAt: 8, delivery: { ...delivery.delivery, items: [{
    ...artifact, artifactHash: revisedRef.artifactHash, localTextRevision: {
      requestMessageId: 'correction', previousMessageId: 'delivery', baseMessageId: 'delivery', baseArtifactHash: reference.artifactHash,
    },
  }] } }
  const execution = { ...command, role: 'executor' as const, createdAt: 2, commandId: 'x', executionId: 'run',
    actualCostMicros: 0, terminalEvidence: undefined, technicalReview: undefined }
  const review = { ...command, reviewedExecution: { commandId: 'x', executionId: 'run' } }
  const messages = [delivery, revised, correction, { ...correction, createdAt: 9, deliveryReference: revisedRef }]
  const result = deliveryAudit('p', revisedRef, messages, [execution, review])
  expect(result).toMatchObject({ baseArtifactHash: reference.artifactHash, linkStatus: 'linked',
    reviews: [{ at: 9, decision: 'changes_requested' }], unknownCosts: 0 })
  expect(result?.attempts.map(row => row.evidenceForVersion)).toEqual(['execution', 'review'])
  expect(deliveryAudit('p', revisedRef, [revised], [execution, review])?.linkStatus).toBe('review_unavailable')
  expect(deliveryAudit('p', revisedRef, messages, [{ ...execution, executionId: 'unrelated' }, review])?.linkStatus).toBe('execution_unavailable')
})

test('显式交付绑定可定位沿用的旧授权评审，排除同摘要的其他验收', () => {
  const run = { ...command, grantId: 'original', role: 'executor' as const, commandId: 'execution', executionId: 'run', createdAt: 2, technicalReview: undefined }
  const review = { ...command, grantId: 'original', reviewedExecution: { commandId: run.commandId, executionId: 'run' } }
  const carried = { ...delivery, delivery: { ...delivery.delivery, items: [{ ...artifact, reviewBinding: {
    executorCommandId: run.commandId, reviewerCommandId: review.commandId,
  } }] } }
  const other = { ...review, grantId: 'other', commandId: 'other-review' }
  expect(deliveryAudit('p', reference, [carried], [run, review, other])?.attempts.map(row => row.evidenceForVersion)).toEqual(['execution', 'review'])
  expect(deliveryAudit('p', reference, [carried], [run, other])?.linkStatus).toBe('review_unavailable')
})
