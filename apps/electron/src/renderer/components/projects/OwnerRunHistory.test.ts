import { test, expect } from 'bun:test'
import type { OwnerManagementMessage } from '@gravitas/shared'
import { validMinutes, observedQuestions, routeComparison, effortSummary, exportableHistory } from './owner-history-metrics'

test('问题按项目、会话、任务和问题身份配对，迟到及重复只算首次有效答复', () => {
  const msg = (questionId: string, createdAt: number, reply = false, taskId?: string): OwnerManagementMessage => ({
    projectId: 'p', conversationId: 'c', eventId: 'e', id: String(createdAt), content: '不导出', questionId,
    kind: reply ? 'answer' : 'clarification', role: reply ? 'user' : 'assistant', createdAt, taskId,
  })
  expect(observedQuestions([msg('a', 100), msg('a', 99, true), msg('a', 120, true, 'other'), msg('a', 200, true),
    msg('a', 130, true), msg('b', 150), msg('b', 210, true), msg('c', 180)])).toEqual({ asked: 3, answered: 2, medianMs: 45 })
  expect(observedQuestions([]).medianMs).toBeNull()
})

const record = (group: number, usd: number | null) => ({
  at: 1, verified: true, stopped: false, hasError: false, recorded: 'proposed', unknownCost: usd === null,
  route: { group, model: 'local-sensitive', purpose: 'owner_planning' as const, reportedUsd: usd },
})

test('只比较同用途的已核验模型记录，缺费、样本不足、同价、低价但退化均不推荐', () => {
  const sample = [record(1, 1), record(1, 1), record(1, 1), record(2, 2), record(2, 2)]
  const compare = (rows: ReturnType<typeof record>[]) => routeComparison(rows, 'owner_planning').note
  expect(compare([...sample, { ...record(2, 2), verified: false }])).toContain('样本不足')
  expect(compare([...sample, record(2, null), record(2, 2)])).toContain('费用未知')
  expect(compare([...sample, { ...record(2, 2), unknownCost: true }])).toContain('费用未知')
  expect(compare([...sample, record(2, 2)])).toContain('复测配置 1')
  expect(compare([...sample, record(2, 2), { ...record(1, 0), recorded: 'failed' }])).not.toContain('复测')
  expect(compare([...sample.slice(0, 3), record(2, 1), record(2, 1), record(2, 1)])).not.toContain('复测')
  expect(compare([record(1,0.1),record(1,0.2),record(1,0.3),record(2,0.3),record(2,0.2),record(2,0.1)])).not.toContain('复测')
  expect(routeComparison(sample, 'owner_execution_assignment').rows).toHaveLength(0)
})

test('用时分开处理零值、缺失值及其他项目，摘要不输出人工记录标识、模型或渠道', () => {
  const replies = [{ id: 'a' }, { id: 'b' }]
  expect(effortSummary(replies, { a: 0, b: 1.2, extra: 60 })).toEqual({ measured: 2, totalMinutes: 1.2 })
  expect(effortSummary(replies, { a: -2, b: NaN })).toEqual({ measured: 0, totalMinutes: null })
  const result = exportableHistory({ examined: 1, truncated: false, invalid: 0, unverified: 0, late: 0, failures: 0,
    entries: [record(1, 0.02)] }, [], { 'private-answer': 1 })
  expect(JSON.stringify(result)).not.toMatch(/private-answer|local-sensitive|reportedUsd/)
})

test('损坏的本机用时记录降级为未知，保留有效的零值', () => {
  expect(validMinutes(null)).toEqual({})
  expect(validMinutes([1])).toEqual({})
  expect(validMinutes({ a: 0, b: '20', c: -1, d: Infinity, e: 2.5 })).toEqual({ a: 0, e: 2.5 })
})

test('历史摘要仅导出已知状态及迟到用量白名单', () => {
  const entry = { ...record(1, 0), recorded: 'private-status',
    lateUsage: { capturedAt: 1, inputTokens: 3, outputTokens: 4, requestId: 'private-request' } }
  const result = exportableHistory({ examined: 1, truncated: false, invalid: 0, unverified: 0, late: 1, failures: 0,
    entries: [entry] }, [], {})
  expect(result.entries[0]?.recorded).toBe('unknown')
  expect(result.entries[0]?.lateUsage).toEqual({ capturedAt: 1, inputTokens: 3, outputTokens: 4 })
  expect(JSON.stringify(result)).not.toContain('private')
})
