import { expect, test } from 'bun:test'
import { replayOwnerAcceptancePolicy, summarizeOwnerRework } from './project-owner-rework-review'

type Round = Parameters<typeof summarizeOwnerRework>[0][number]
const criterion = '附上与当前成果匹配的验证结果'

function round(ordinal: number, state: Round['action']['state'] = 'rework_authorized'): Round {
  const reviewerCommandId = `reviewer-${ordinal}`
  const executorCommandId = `executor-${ordinal}`
  const at = 1000 + ordinal * 100
  const met = state === 'accepted'
  const assessment = { criterion, status: met ? 'met' as const : 'not_met' as const, evidence: '按冻结版本核对', quote: null }
  const findings = met ? [] : [{ severity: 'high' as const, description: '缺少验证结果', requestedChange: '补齐本版验证结果' }]
  return {
    id: executorCommandId, scopeTaskId: 'scope', title: '准备交付',
    review: {
      schemaVersion: 2, artifactHash: `version-${ordinal}`, artifactVerified: true,
      verdict: met ? 'approved' : 'changes_requested', summary: '', criteria: [assessment], findings, blockerReason: null,
      projectId: 'project', grantId: 'grant', taskId: 'task', stepLinkId: 'step', reworkOrdinal: ordinal,
      executorCommandId, executorExecutionId: `execution-${ordinal}`, reviewerCommandId, reviewerExecutionId: `review-run-${ordinal}`,
      sourceHash: 'source', responseSha256: 'review-hash', createdAt: at - 50,
    },
    action: {
      ownerExecutionId: `owner-${ordinal}`, ownerReceiptId: `receipt-${ordinal}`, actor: 'owner',
      projectId: 'project', grantId: 'grant', taskId: 'task', reviewerCommandId, artifactHash: `version-${ordinal}`,
      reworkOrdinal: ordinal, state, detail: '', createdAt: at,
      decision: { reviewerCommandId, artifactHash: `version-${ordinal}`, verdict: met ? 'accept' : 'rework', reason: '按本轮结果决定', criteria: [assessment], findings },
    },
  }
}

test('Given 同一项标准在同一授权下两次未通过 When 新一轮验收 Then 记录发现阶段及后续证据', () => {
  const summary = summarizeOwnerRework([round(2, 'accepted'), round(1), round(0)])
  expect(summary).toHaveLength(1)
  expect(summary[0]).toMatchObject({
    scopeTaskId: 'scope', businessTaskId: 'task', failedRounds: 2, reworkRounds: 2,
    patterns: [{ criterion, firstObservedStage: 'review', requestedChange: '补齐本版验证结果', failures: [
      { roundId: 'executor-0', reviewerCommandId: 'reviewer-0', reworkOrdinal: 0, outcome: 'rework' },
      { roundId: 'executor-1', reviewerCommandId: 'reviewer-1', reworkOrdinal: 1, outcome: 'rework' },
    ], accepted: { roundId: 'executor-2', outcome: 'accepted' }, retest: {
      status: 'passed', round: { roundId: 'executor-2', outcome: 'accepted' },
      reviewer: { status: 'met', evidence: '按冻结版本核对' }, owner: { status: 'met', evidence: '按冻结版本核对' },
    } }],
  })
})

test('Given 第二轮确认同一缺陷但返工未授权 When 汇总 Then 仍有重复证据且只计算实际返工', () => {
  const [summary] = summarizeOwnerRework([round(0), round(1, 'blocked')])
  expect(summary).toMatchObject({ failedRounds: 2, reworkRounds: 1, patterns: [{ criterion, failures: [
    { outcome: 'rework' }, { outcome: 'blocked' },
  ] }] })
  expect(summary?.patterns[0]?.accepted).toBeUndefined()
  expect(summary?.patterns[0]?.retest).toMatchObject({ status: 'failed', round: { roundId: 'executor-1', outcome: 'blocked' } })
})

test('Given 成果版本不匹配、重复记录和另一授权 When 汇总 Then 不拼接成重复失败', () => {
  const first = round(0)
  const reviewMismatch = round(1)
  reviewMismatch.review.artifactHash = 'old-version'
  const otherGrant = round(1)
  otherGrant.action.grantId = otherGrant.review.grantId = 'other-grant'
  const ambiguousRound = round(0)
  ambiguousRound.id = ambiguousRound.review.executorCommandId = 'replacement-at-same-ordinal'
  const result = summarizeOwnerRework([first, first, reviewMismatch, otherGrant])
  expect(result.map(item => item.failedRounds)).toEqual([1, 1])
  expect(result.flatMap(item => item.patterns).map(pattern => pattern.failures.length)).toEqual([1, 1])
  expect(result.flatMap(item => item.patterns).every(pattern => pattern.retest === undefined)).toBe(true)
  expect(summarizeOwnerRework([first, ambiguousRound, round(1)])[0]?.failedRounds).toBe(1)
})

test('Given 后续轮次复测同一标准 When 双方意见不一致或只通过其中一项 Then 给出单项结论和整轮状态', () => {
  const anotherIssue = round(1)
  const passed = { criterion, status: 'met' as const, evidence: '附有本版验证回执' }
  const another = { criterion: '交付说明', status: 'not_met' as const, evidence: '缺少交付说明' }
  anotherIssue.review.criteria = anotherIssue.action.decision.criteria = [{ ...passed, quote: null }, { ...another, quote: null }]
  const agreement = summarizeOwnerRework([round(0), anotherIssue])[0]?.patterns.find(pattern => pattern.criterion === criterion)
  expect(agreement?.retest).toMatchObject({ status: 'passed', round: { outcome: 'rework' } })
  expect(agreement?.accepted).toBeUndefined()

  anotherIssue.review.criteria = [{ ...passed, status: 'not_verified', evidence: '回执无法核对' }, another]
  const disagreement = summarizeOwnerRework([round(0), anotherIssue])[0]?.patterns.find(pattern => pattern.criterion === criterion)
  expect(disagreement?.retest).toMatchObject({ status: 'inconclusive', reviewer: { status: 'not_verified' }, owner: { status: 'met' } })
})

test('Given 待复测标准 When 后续验收改变了冻结依据 Then 原记录保持待复测', () => {
  const changedSource = round(1, 'accepted')
  changedSource.review.sourceHash = 'different-frozen-source'
  const [report] = summarizeOwnerRework([round(0), changedSource])
  expect(report?.patterns).toHaveLength(1)
  expect(report?.patterns[0]?.retest).toBeUndefined()
})

test('Given 缺少验证或只是协商 When 汇总 Then 不把证据不足当成已确认的缺陷', () => {
  const missing = round(0, 'blocked')
  missing.review.verdict = 'blocked'
  missing.review.criteria[0]!.status = missing.action.decision.criteria[0]!.status = 'not_verified'
  const escalation = round(1, 'escalated')
  escalation.action.decision.verdict = 'escalate'
  expect(summarizeOwnerRework([missing, escalation])).toEqual([])
})

test('同一批历史回执可比较两套验收门禁，并排除未核验版本和其他任务', () => {
  const accepted = round(0, 'accepted')
  const flawed = round(1)
  flawed.review.verdict = 'approved'
  const unknown = round(2, 'blocked')
  unknown.review.artifactVerified = false
  const outside = { ...round(3, 'accepted'), scopeTaskId: 'elsewhere' }
  expect(replayOwnerAcceptancePolicy([accepted, flawed, unknown, outside], 'scope')).toEqual({
    compared: 2, excluded: 1, disagreements: 1,
    baseline: { unsafeAccepts: 1, heldAccepted: 0 },
    candidate: { unsafeAccepts: 0, heldAccepted: 0 },
  })
})
