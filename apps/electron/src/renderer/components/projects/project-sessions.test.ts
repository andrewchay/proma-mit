import { expect, test } from 'bun:test'
import type { AgentSessionMeta } from '@gravitas/shared'
import { latestWorkspaceSession, projectSessions } from './project-sessions'

const a: AgentSessionMeta = { id: 'a', title: 'a', projectId: 'p', workspaceId: 'w', createdAt: 1, updatedAt: 4 }

test('同环境其他项目、同项目其他环境和特殊会话都不能成为项目对话', () => {
  const denied = [{ projectId: 'other' }, { workspaceId: 'other' }, { archived: true }, { projectId: undefined },
    { ownerReadOnly: true }, { ownerPlanningProjectId: 'p' }, { sourceAutomationId: 'a' },
    { parentSessionId: 'b' }, { sourceDelegationId: 'd' }, { ownerHandoff: true }]
  const rows = denied.map((record, i) => ({ ...a, id: String(i), ...record } as AgentSessionMeta))
  expect(projectSessions(rows, 'p', 'w')).toEqual([])
  expect(latestWorkspaceSession(rows, 'p', 'w')).toBeUndefined()
})
test('继续时按更新时间和创建时间定位，并保留输入顺序', () => {
  const newer = { ...a, id: 'b', createdAt: 2 }
  const sessions = [a, newer, { ...a, id: 'c', updatedAt: 3 }]
  expect(latestWorkspaceSession(sessions, 'p', 'w')).toBe(newer)
  expect(sessions[0]).toBe(a)
})

test('归档预览单独列出同项目同空间普通会话，不能绕过委派和自动化边界', () => {
  const archived = { ...a, id: 'archive', archived: true }
  const denied = [{ projectId: 'other' }, { workspaceId: 'other' }, { projectId: undefined },
    { ownerReadOnly: true }, { ownerPlanningProjectId: 'p' }, { sourceAutomationId: 'a' },
    { parentSessionId: 'b' }, { sourceDelegationId: 'd' }, { ownerHandoff: true }]
  const rows = [a, archived, ...denied.map((record, i) => ({ ...archived, id: String(i), ...record } as AgentSessionMeta))]
  expect(projectSessions(rows, 'p', 'w', true)).toEqual([archived])
  expect(projectSessions(rows, 'p', 'w')).toEqual([a])
  expect(latestWorkspaceSession(rows, 'p', 'w')).toBe(a)
  expect(archived.archived).toBe(true)
  expect(projectSessions([{ ...archived, projectId: '' }], '', 'w', true)).toEqual([])
})
