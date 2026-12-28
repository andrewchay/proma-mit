export interface Mandate {
  id: string
  due: number
  revoked?: boolean
  attempts: ('passed' | 'failed')[]
  interventions: { id: string; kind: 'approval' | 'correction' }[]
  costMicros: number | null
}
export interface Claim { id: string; at: number; independent?: 'correct' | 'wrong' }

function unique<T extends { id: string }>(items: T[]): T[] {
  const seen = new Map<string, T>()
  for (const row of items) {
    if (!row.id || (seen.has(row.id) && JSON.stringify(seen.get(row.id)) !== JSON.stringify(row))) {
      throw Error('缺失标识或同一记录内容冲突')
    }
    seen.set(row.id, row)
  }
  return [...seen.values()]
}

export function outcomeBaseline(start: number, end: number, mandates: Mandate[], claims: Claim[]) {
  if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end) throw Error('无效观察窗口')
  const within = (time: number) => time >= start && time < end
  const due = unique(mandates).filter(row => within(row.due))
  const valid = due.filter(row => !row.revoked)
  const submitted = valid.filter(row => row.attempts.length)
  const corrections = (row: Mandate) => unique(row.interventions).filter(item => item.kind === 'correction').length
  const count = valid.reduce((total, row) => total + corrections(row), 0)
  const declared = unique(claims).filter(row => within(row.at))
  const reviewed = declared.filter(row => row.independent === 'correct' || row.independent === 'wrong')
  const rate = (n: number, d: number) => d ? { n, d, ratio: n / d } : null
  return {
    autonomous: rate(valid.filter(row => !corrections(row) && row.attempts.at(-1) === 'passed').length, valid.length),
    firstPass: rate(submitted.filter(row => row.attempts[0] === 'passed').length, submitted.length),
    corrections: count, perHundred: valid.length ? 100 * count / valid.length : null,
    revoked: due.length - valid.length, unsubmitted: valid.length - submitted.length,
    unknownCost: valid.filter(row => row.costMicros == null).length,
    wrongClaims: rate(reviewed.filter(row => row.independent === 'wrong').length, reviewed.length),
    reviewCoverage: rate(reviewed.length, declared.length),
  }
}

export type FollowEvent =
  | { type: 'head'; sha: string }
  | { type: 'check'; sha: string; sequence: number; result: 'failed' | 'passed' }
  | { type: 'review' | 'resolved'; thread: string }
  | { type: 'cancel' }

/** 只消费已授权的单个 PR 的本地事件。check 是同一提交的汇总检查，序号由来源给出。 */
export function replayFollow(events: FollowEvent[], authorized: boolean) {
  const pending = new Set<string>()
  const follow = new Set<string>()
  let head: string | undefined
  let sequence = -1
  let result: 'failed' | 'passed' | 'unknown' = 'unknown'
  let active = authorized
  for (const event of events) {
    if (!active) break
    if (event.type === 'cancel') active = false
    else if (event.type === 'review') pending.add(event.thread)
    else if (event.type === 'resolved') pending.delete(event.thread)
    else if (event.type === 'head' && head !== event.sha) {
      head = event.sha
      sequence = -1
      result = 'unknown'
    } else if (event.type === 'check' && head && head === event.sha && Number.isSafeInteger(event.sequence)) {
      if (event.sequence === sequence && result !== event.result) result = 'unknown'
      if (event.sequence <= sequence) continue
      sequence = event.sequence
      result = event.result
      if (result === 'failed') follow.add(head)
    }
  }
  return { active, head, result, pending: [...pending], follow: [...follow],
    readyForReview: !!active && result === 'passed' && !pending.size }
}
