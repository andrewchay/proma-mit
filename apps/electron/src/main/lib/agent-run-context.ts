import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'

interface Attempt {
  sessionId: string
  runId: string
  attemptId: string
  sequence: number
  terminal: boolean
  goalId?: string
  goalRevision?: string
  current: () => boolean
  generation: { attemptId: string; open: boolean }
}

const context = new AsyncLocalStorage<Attempt>()

export function goalBindingVersion(id: string): string | undefined {
  try {
    const goal = (require('./goal-service') as typeof import('./goal-service')).getGoal(id)
    if (!goal || goal.phase === 'completed' || goal.phase === 'archived') return undefined
    return JSON.stringify([goal.createdAt, goal.work?.revision, goal.objective, goal.scope, goal.workspaceId])
  } catch {
    // 目标不可读时不得写入推定证据，不中断会话本身。
    return undefined
  }
}

/** 身份跟随异步调用链。迟到回调不得从当前会话反查并冒用新运行。 */
export async function withAgentRun<T>(
  sessionId: string, current: () => boolean, goalId: string | undefined, fn: () => Promise<T>,
): Promise<T> {
  const attemptId = randomUUID()
  const generation = { attemptId, open: true }
  const goalRevision = goalId ? goalBindingVersion(goalId) : undefined
  try {
    return await context.run({ sessionId, current, goalId, goalRevision, runId: randomUUID(), attemptId,
      sequence: 0, terminal: false, generation }, fn)
  } finally {
    generation.open = false
  }
}

/** 仅在同一发送循环内切换，旧异步资源保留旧 attemptId。 */
export function nextAgentAttempt(sessionId: string): void {
  const previous = context.getStore()
  if (!previous || previous.sessionId !== sessionId) return
  const attemptId = randomUUID()
  previous.generation.attemptId = attemptId
  context.enterWith({ ...previous, attemptId, sequence: 0, terminal: false })
}

export function agentAttempt(sessionId: string): Attempt | undefined {
  const attempt = context.getStore()
  return attempt?.sessionId === sessionId ? attempt : undefined
}

export function isLiveAttempt(attempt: Attempt | undefined): boolean {
  return !attempt || (attempt.generation.open && attempt.current() && attempt.attemptId === attempt.generation.attemptId)
}
