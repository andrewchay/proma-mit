import { atom } from 'jotai'
import { atomFamily } from 'jotai/utils'
import type { AgentRetryReview } from '../../types/agent-retry-review'

export const agentRetryReviewAtom = atomFamily((_sessionId: string) => atom<AgentRetryReview | null>(null))

export const receiveAgentRetryReviewAtom = atom(null, (get, set, report: AgentRetryReview) => {
  const target = agentRetryReviewAtom(report.sessionId)
  if ((get(target)?.lastFailureAt ?? 0) < report.lastFailureAt) set(target, report)
})
