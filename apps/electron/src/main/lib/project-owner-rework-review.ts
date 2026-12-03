import type { OwnerReworkEvidence, OwnerReworkReport } from '@gravitas/shared'
import type { OwnerQualityAction } from './project-owner-quality-actions'
import type { OwnerTechnicalReviewEvidence } from './project-owner-technical-review'

interface OwnerReworkRound {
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

function criterionKey(value: string): string { return value.trim().replace(/\s+/gu, ' ') }

/** 只把同一授权、任务和方案步骤下已核验的不同轮次放在一起比较。 */
export function summarizeOwnerRework(rounds: OwnerReworkRound[]): OwnerReworkReport[] {
  const groups = new Map<string, Map<number, OwnerReworkRound | null>>()
  for (const round of rounds) {
    const { action, review } = round
    if (!review.artifactVerified || review.artifactHash !== action.artifactHash || action.decision.artifactHash !== action.artifactHash
      || review.reviewerCommandId !== action.reviewerCommandId || action.decision.reviewerCommandId !== action.reviewerCommandId
      || review.projectId !== action.projectId || review.grantId !== action.grantId || review.taskId !== action.taskId
      || review.reworkOrdinal !== action.reworkOrdinal || round.id !== review.executorCommandId) continue
    const key = JSON.stringify([review.projectId, review.grantId, review.taskId, review.stepLinkId])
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
    for (const { id, action, review } of ordered) {
      const evidence: OwnerReworkEvidence = { roundId: id, reviewerCommandId: action.reviewerCommandId, reworkOrdinal: action.reworkOrdinal, at: action.createdAt,
        outcome: action.state === 'rework_authorized' ? 'rework' : action.state === 'accepted' ? 'accepted' : 'blocked' }
      if (action.state === 'accepted') {
        const met = new Set(action.decision.criteria.filter(item => item.status === 'met').map(item => criterionKey(item.criterion)))
        for (const [key, pattern] of counts) {
          // 约束来自同一份冻结授权，后续已提交的验收意味着规则已重新通过。
          if (key.startsWith('constraint:') || met.has(key.slice('criterion:'.length))) pattern.accepted ??= evidence
        }
      }
      const authorized = action.state === 'rework_authorized'
      // 缺少返工额度时，已经确认的缺陷仍能用于复盘。缺乏验证证据和待协商决定不算未通过。
      if (!authorized && !(action.state === 'blocked' && action.decision.verdict === 'rework' && review.verdict === 'changes_requested'
        && review.criteria.some(item => item.status === 'not_met') && action.decision.criteria.some(item => item.status === 'not_met'))) continue
      failedRounds++
      if (authorized) reworkRounds++
      const independentMisses = new Set(review.criteria.filter(item => item.status === 'not_met').map(item => criterionKey(item.criterion)))
      const issues = new Map<string, { criterion: string; stage: 'review' | 'owner' }>()
      for (const item of action.decision.criteria) {
        const criterion = criterionKey(item.criterion)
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
      patterns: [...counts.values()].filter(pattern => pattern.failures.length >= 2).sort((left, right) => right.failures.length - left.failures.length),
    })
  }
  return reports
}
