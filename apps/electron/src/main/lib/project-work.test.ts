import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAgentWorkspace } from './agent-workspace-manager'
import { createAgentSession, getAgentSessionMeta, updateAgentSessionMeta } from './agent-session-manager'
import { closeProjectDb, createProject, initProjectDb } from './project-sqlite-store'
import { bindWorkspaceToProject, unbindWorkspaceFromProject } from './project-workspace-bindings'
import { applyWorkCommand, getGoal, listGoals } from './goal-service'

const dir = mkdtempSync(join(tmpdir(), 'project-work-'))
const previous = process.env.PROMA_TEST_CONFIG_DIR
beforeAll(async () => {
  process.env.PROMA_TEST_CONFIG_DIR = dir
  await initProjectDb()
})
afterAll(() => {
  closeProjectDb()
  if (previous === undefined) delete process.env.PROMA_TEST_CONFIG_DIR
  else process.env.PROMA_TEST_CONFIG_DIR = previous
  rmSync(dir, { recursive: true, force: true })
})

function fixture() {
  const projectId = createProject({ title: '隔离样例', description: '' }).id
  const workspaceId = createAgentWorkspace('隔离环境-' + projectId).id
  expect(bindWorkspaceToProject(projectId, workspaceId)).toBeTruthy()
  const sessionId = createAgentSession('样例', undefined, workspaceId).id
  updateAgentSessionMeta(sessionId, { projectId, knowledgeScopeMode: 'none' })
  return { kind: 'project-work' as const, projectId, workspaceId, sessionId, objective: '核对样例' }
}

test('显式转换可重放，保留原会话且不授予运行范围，独立新建无需会话', () => {
  const cmd = fixture()
  const row = getAgentSessionMeta(cmd.sessionId)
  const work = applyWorkCommand(cmd)
  expect(work.scope).toEqual([])
  expect(applyWorkCommand(cmd)).toEqual(getGoal(work.id)!)
  expect(getAgentSessionMeta(cmd.sessionId)).toEqual(row)
  expect(() => applyWorkCommand({ ...cmd, objective: '不同目标' })).toThrow()
  expect(() => applyWorkCommand({ kind: 'associate', workId: work.id, revision: 1, projectId: null })).toThrow()
  const fresh = applyWorkCommand({ ...cmd, sessionId: undefined })
  expect(fresh.id).not.toBe(work.id)
  expect(listGoals({ workspaceId: cmd.workspaceId })).toHaveLength(2)
})

test('跨项目、归档、子会话、已有目标、解绑、空目标均拒绝', () => {
  const cmd = fixture()
  const another = fixture()
  expect(() => applyWorkCommand({ ...cmd, sessionId: another.sessionId })).toThrow()
  expect(() => applyWorkCommand({ ...cmd, objective: ' ' })).toThrow()
  for (const patch of [{ archived: true }, { parentSessionId: 'other' }, { goalId: 'other' }, { sourceAutomationId: 'other' }]) {
    updateAgentSessionMeta(cmd.sessionId, { parentSessionId: undefined, archived: false, goalId: undefined, ...patch })
    expect(() => applyWorkCommand(cmd)).toThrow()
  }
  unbindWorkspaceFromProject(cmd.projectId, cmd.workspaceId)
  expect(() => applyWorkCommand({ ...cmd, sessionId: undefined })).toThrow()
  expect(listGoals({ workspaceId: cmd.workspaceId })).toHaveLength(0)
})
