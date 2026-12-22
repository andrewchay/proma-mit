import type { OwnerHistoricalPolicyReplay, OwnerReworkEvidence, OwnerReworkReport, OwnerReworkRetest } from '@gravitas/shared'
import type { OwnerQualityAction } from './project-owner-quality-actions'
import type { OwnerTechnicalReviewEvidence } from './project-owner-technical-review'

export interface OwnerReworkRound {
  id: string
  scopeTaskId?: string
  title: string
  action: OwnerQualityAction
  review: OwnerTechnicalReviewEvidence
}

const constraints = {
  exact_text_insertion: '只在约定位置新增指定内容，保留其他原文',
  full_text_character_limit: '完整正文满足约定的字数限制',
} as const

export function ownerReworkCriterionKey(value: string): string { return value.trim().replace(/\s+/gu, ' ') }

export function ownerReworkRoundEvidence({ id, action }: OwnerReworkRound): OwnerReworkEvidence {
  return { roundId: id, reviewerCommandId: action.reviewerCommandId, reworkOrdinal: action.reworkOrdinal, at: action.createdAt,
    outcome: action.state === 'rework_authorized' ? 'rework' : action.state }
}

function retestCriterion(key: string, { action, review }: OwnerReworkRound, round: OwnerReworkEvidence): OwnerReworkRetest {
  if (key.startsWith('constraint:')) {
    const status = key === `constraint:${action.enforcedConstraint}` ? 'failed' : action.state === 'accepted' ? 'passed' : 'inconclusive'
    return { status, round }
  }

  const criterion = key.slice('criterion:'.length)
  const checks = (criteria: OwnerQualityAction['decision']['criteria'] | OwnerTechnicalReviewEvidence['criteria']) => {
    const matches = criteria.filter(item => ownerReworkCriterionKey(item.criterion) === criterion)
    if (matches.length !== 1) return undefined
    const { status, evidence } = matches[0]!
    return { status, evidence }
  }
  const reviewer = checks(review.criteria)
  const owner = checks(action.decision.criteria)
  // 单项复测与整轮验收分开。只有双方对同一项给出一致结论才判定通过或未通过。
  const status = reviewer?.status === 'met' && owner?.status === 'met' ? 'passed'
    : reviewer?.status === 'not_met' && owner?.status === 'not_met' ? 'failed' : 'inconclusive'
  return { status, round, reviewer, owner }
}

export function ownerReworkTrialResult(criterion: string, round: OwnerReworkRound): OwnerReworkRetest {
  return retestCriterion(`criterion:${criterion}`, round, ownerReworkRoundEvidence(round))
}

export function isVerifiedOwnerReworkRound({ id, action, review }: OwnerReworkRound): boolean {
  return review.artifactVerified === true && review.artifactHash === action.artifactHash && action.decision.artifactHash === action.artifactHash
    && review.reviewerCommandId === action.reviewerCommandId && action.decision.reviewerCommandId === action.reviewerCommandId
    && review.projectId === action.projectId && review.grantId === action.grantId && review.taskId === action.taskId
    && review.reworkOrdinal === action.reworkOrdinal && id === review.executorCommandId
}

/** 两套门禁重放同一份已归档评审，实际处置只用来判定结果。 */
export function replayOwnerAcceptancePolicy(rounds: readonly OwnerReworkRound[], taskId?: string): OwnerHistoricalPolicyReplay {
  const seen = new Set<string>()
  const result: OwnerHistoricalPolicyReplay = {
    compared: 0, excluded: 0, disagreements: 0,
    baseline: { unsafeAccepts: 0, heldAccepted: 0 },
    candidate: { unsafeAccepts: 0, heldAccepted: 0 },
  }
  for (const round of rounds) {
    if (taskId && round.scopeTaskId !== taskId) continue
    if (seen.has(round.id)) continue
    seen.add(round.id)
    const { action, review } = round
    const accepted = action.state === 'accepted'
    const hasVerifiedFailure = Boolean(action.enforcedConstraint) || review.criteria.some(check => check.status === 'not_met'
      && action.decision.criteria.some(decision => decision.status === 'not_met'
        && ownerReworkCriterionKey(check.criterion) === ownerReworkCriterionKey(decision.criterion)))
    if (!isVerifiedOwnerReworkRound(round) || (!accepted && !hasVerifiedFailure)) {
      result.excluded++
      continue
    }
    const baselineAccepts = review.verdict === 'approved'
    const candidateAccepts = baselineAccepts && review.criteria.length > 0 && review.criteria.every(check => check.status === 'met')
      && (!review.developmentArtifact || review.validationEvidenceVerified === true)
    result.compared++
    if (baselineAccepts !== candidateAccepts) result.disagreements++
    for (const [counts, accepts] of [[result.baseline, baselineAccepts], [result.candidate, candidateAccepts]] as const) {
      if (accepts && !accepted) counts.unsafeAccepts++
      if (!accepts && accepted) counts.heldAccepted++
    }
  }
  return result
}

/** 只把同一授权、任务和方案步骤下已核验的不同轮次放在一起比较。 */
export function summarizeOwnerRework(rounds: OwnerReworkRound[]): OwnerReworkReport[] {
  const groups = new Map<string, Map<number, OwnerReworkRound | null>>()
  for (const round of rounds) {
    if (!isVerifiedOwnerReworkRound(round)) continue
    const { review } = round
    const key = JSON.stringify([review.projectId, review.grantId, review.taskId, review.stepLinkId, review.sourceHash])
    let group = groups.get(key)
    if (!group) groups.set(key, group = new Map())
    const previous = group.get(review.reworkOrdinal)
    if (previous === undefined) group.set(review.reworkOrdinal, round)
    else if (previous?.id !== round.id || previous.review.reviewerCommandId !== review.reviewerCommandId) group.set(review.reworkOrdinal, null)
  }

  const reports: OwnerReworkReport[] = []
  for (const group of groups.values()) {
    const ordered = [...group.entries()].sort(([left], [right]) => left - right).flatMap(([, round]) => round ? [round] : [])
    const first = ordered[0]
    if (!first) continue
    const counts = new Map<string, OwnerReworkReport['patterns'][number]>()
    let reworkRounds = 0
    let failedRounds = 0
    for (const round of ordered) {
      const { action, review } = round
      const evidence = ownerReworkRoundEvidence(round)
      for (const [key, pattern] of counts) {
        const retest = retestCriterion(key, round, evidence)
        pattern.retest = retest
        if (retest.status === 'passed' && action.state === 'accepted') pattern.accepted ??= evidence
      }
      const authorized = action.state === 'rework_authorized'
      // 缺少返工额度时，已经确认的缺陷仍能用于复盘。缺乏验证证据和待协商决定不算未通过。
      if (!authorized && !(action.state === 'blocked' && action.decision.verdict === 'rework' && review.verdict === 'changes_requested'
        && review.criteria.some(item => item.status === 'not_met') && action.decision.criteria.some(item => item.status === 'not_met'))) continue
      failedRounds++
      if (authorized) reworkRounds++
      const independentMisses = new Set(review.criteria.filter(item => item.status === 'not_met').map(item => ownerReworkCriterionKey(item.criterion)))
      const issues = new Map<string, { criterion: string; stage: 'review' | 'owner' }>()
      for (const item of action.decision.criteria) {
        const criterion = ownerReworkCriterionKey(item.criterion)
        if (criterion && item.status === 'not_met') issues.set(`criterion:${criterion}`, { criterion, stage: independentMisses.has(criterion) ? 'review' : 'owner' })
      }
      if (action.enforcedConstraint) issues.set(`constraint:${action.enforcedConstraint}`, { criterion: constraints[action.enforcedConstraint], stage: 'owner' })
      for (const [key, issue] of issues) {
        let pattern = counts.get(key)
        if (!pattern) {
          pattern = { criterion: issue.criterion, firstObservedStage: issue.stage, failures: [] }
          counts.set(key, pattern)
        }
        pattern.failures.push(evidence)
        // 只有单一缺项和单一修改意见时，才能将意见准确归到这一条标准。
        if (issues.size === 1 && key.startsWith('criterion:') && action.decision.findings.length === 1) {
          pattern.requestedChange = action.decision.findings[0]?.requestedChange
        } else delete pattern.requestedChange
        delete pattern.accepted
      }
    }
    if (failedRounds) reports.push({
      id: first.id, scopeTaskId: first.scopeTaskId, businessTaskId: first.action.taskId, title: first.title, reworkRounds, failedRounds,
      patterns: [...counts.values()].sort((left, right) => right.failures.length - left.failures.length),
    })
  }
  return reports
}
