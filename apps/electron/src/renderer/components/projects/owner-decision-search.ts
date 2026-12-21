import type { OwnerReviewHistory, ProjectOwnerGoalSubject, ProjectOwnerGoalDraft, ProjectOwnerPlanDraft } from '@gravitas/shared'

/** 只检索当前读取的项目历史。先确定最新一轮，再筛选，避免把命中关键词的旧决定当成当前依据。 */
export function searchOwnerDecisions(rounds: readonly OwnerReviewHistory[], query: string, taskId?: string) {
  const needle = query.normalize('NFKC').trim().toLowerCase()
  if (!needle) return []
  const seen = new Map<string, string>()
  const results = []
  for (const round of rounds) {
    if (!round.businessTaskId || taskId !== undefined && round.taskId !== taskId) continue
    const newer = seen.get(round.businessTaskId)
    if (!newer) seen.set(round.businessTaskId, round.id)
    const decision = round.steps.find(step => step.label === 'Owner 决定')
    if (!round.qualityState || !decision?.at || !decision.detail.trim()) continue
    const review = round.steps.find(step => step.label === '独立评审')
    if (![round.title, decision.detail, review?.detail].some(value => value?.normalize('NFKC').toLowerCase().includes(needle))) continue
    results.push({ id: round.id, title: round.title, state: round.qualityState, at: decision.at, reason: decision.detail, newer })
  }
  return results
}

type SearchPlan = ProjectOwnerGoalSubject & Pick<ProjectOwnerPlanDraft, 'revision' | 'planVersion' | 'state' | 'goalRevision' | 'savedAt' | 'changeReason'> & {
  proposal: Pick<ProjectOwnerPlanDraft['proposal'], 'summary' | 'risks' | 'assumptions' | 'steps'>
}

/** 只消费已保存的目标与同一主体的方案。历史方案不能替代缺失或过期的当前方案。 */
export function searchOwnerPlans(subject: ProjectOwnerGoalSubject, query: string, goal: ProjectOwnerGoalDraft | null,
  current: SearchPlan | null, history: readonly SearchPlan[]) {
  const needle = query.normalize('NFKC').trim().toLowerCase()
  const results: { title: string; text: string; at: number; status: string }[] = []
  if (!needle) return results
  const inScope = (row: ProjectOwnerGoalSubject) => row.projectId === subject.projectId && row.taskId === subject.taskId
  const matches = (text: string) => text.normalize('NFKC').toLowerCase().includes(needle)
  if (!goal || !inScope(goal.goal)) return results
  const saved = goal.goal
  const lines = [saved.objective, ...saved.constraints, ...saved.acceptanceCriteria].filter(matches)
  if (lines.length) results.push({ title: '目标 v' + saved.goalVersion, text: lines.join('\n'), at: goal.savedAt, status: '已保存目标' })
  if (!current || !inScope(current)) return results
  const seen = new Set<number>()
  for (const row of [current, ...history.filter(inScope).sort((a, b) => b.revision - a.revision)]) {
    if (seen.has(row.revision) || row.revision > current.revision) continue
    seen.add(row.revision)
    const { summary, risks, assumptions, steps } = row.proposal
    const details = [row.changeReason, summary, ...risks, ...assumptions, ...steps.flatMap(step =>
      [step.title, step.outcome, ...step.acceptanceCriteria])].filter(matches)
    if (!details.length) continue
    const status = row !== current ? '后续方案 v' + current.planVersion + ' · 修订 ' + current.revision
      : row.state === 'stale' || row.goalRevision !== goal.revision ? '依据已过期'
      : row.state === 'confirmed' ? '已确认方案' : '待确认方案'
    results.push({ title: '方案 v' + row.planVersion + ' · 修订 ' + row.revision,
      text: [...new Set([row.changeReason, ...details].filter(Boolean))].join('\n'), at: row.savedAt, status })
  }
  return results
}
