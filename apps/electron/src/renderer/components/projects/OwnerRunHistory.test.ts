import { test, expect } from 'bun:test'
import type { OwnerManagementMessage } from '@gravitas/shared'
import { observedQuestions } from './OwnerRunHistory'

test('问题按项目、会话、任务和问题身份配对，迟到及重复只算首次有效答复', () => {
  const msg = (questionId: string, createdAt: number, reply = false, taskId?: string): OwnerManagementMessage => ({
    projectId: 'p', conversationId: 'c', eventId: 'e', id: String(createdAt), content: '不导出', questionId,
    kind: reply ? 'answer' : 'clarification', role: reply ? 'user' : 'assistant', createdAt, taskId,
  })
  expect(observedQuestions([msg('a', 100), msg('a', 99, true), msg('a', 120, true, 'other'), msg('a', 200, true),
    msg('a', 130, true), msg('b', 150), msg('b', 210, true), msg('c', 180)])).toEqual({ asked: 3, answered: 2, medianMs: 45 })
  expect(observedQuestions([]).medianMs).toBeNull()
})
