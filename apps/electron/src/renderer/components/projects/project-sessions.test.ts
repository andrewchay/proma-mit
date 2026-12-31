import { expect, test } from 'bun:test'
import type { AgentSessionMeta } from '@gravitas/shared'
import { latestWorkspaceSession, projectSessions, projectSessionTarget, resumableSessions } from './project-sessions'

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

test('完整对话只按当前项目主会话返回，归档、委派、环境不匹配时不借用上个项目', () => {
  expect(projectSessionTarget(a, 'w')).toEqual({ projectId: 'p', workspaceId: 'w', sessionId: 'a' })
  expect(projectSessionTarget({ ...a, projectId: 'other' }, 'w')?.projectId).toBe('other')
  expect(projectSessionTarget(a, 'elsewhere')).toBeNull()
  expect(projectSessionTarget(undefined, 'w')).toBeNull()
  for (const override of [{ archived: true }, { projectId: undefined }, { parentSessionId: 'root' }, { ownerReadOnly: true }]) {
    expect(projectSessionTarget({ ...a, ...override }, 'w')).toBeNull()
  }
})

test('续接入口跳过新建草稿，时间相同时按创建时间选择，只有草稿时不推断历史', () => {
  const draft = { ...a, id: 'draft', updatedAt: 20 }
  const newest = { ...a, id: 'newest', createdAt: 3 }
  const drafts = new Set([draft.id])
  expect(resumableSessions(projectSessions([draft, a, newest], 'p', 'w'), drafts)[0]).toBe(newest)
  expect(resumableSessions(projectSessions([draft], 'p', 'w'), drafts)[0]).toBeUndefined()
})
