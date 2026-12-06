import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildElectronMock } from './testing/electron-mock'

mock.module('electron', () => buildElectronMock())
const directory = mkdtempSync(join(tmpdir(), 'owner-todo-arrangement-'))
const previous = process.env.PROMA_TEST_CONFIG_DIR
process.env.PROMA_TEST_CONFIG_DIR = directory
const store = await import('./project-sqlite-store')
const { applyTaskArrangementSuggestion, listTaskArrangementSuggestions } = await import('./project-todo-arrangement-service')

beforeAll(() => store.initProjectDb())
afterAll(() => {
  store.closeProjectDb()
  if (previous === undefined) delete process.env.PROMA_TEST_CONFIG_DIR
  else process.env.PROMA_TEST_CONFIG_DIR = previous
  rmSync(directory, { recursive: true, force: true })
})

test('待办扫描保留仍需核对的业务任务，项目归档后旧建议不可应用', () => {
  const active = store.createProject({ title: '项目', description: '' })
  const waiting = store.createTask(active.id, { title: '待安排任务', description: '' })
  const assignee = { userId: 'local-user', displayName: '负责人' }
  const assigned = store.createTask(active.id, { title: '已安排任务', description: '', assignee })
  store.updateTask(assigned.id, { dueDate: Date.now() + 86_400_000 })
  const cancelled = store.createTask(active.id, { title: '已取消任务', description: '' })
  const cancelledStatus = store.createTaskStatus(active.id, { name: '已结束', stateGroup: 'cancelled' })
  store.updateTask(cancelled.id, { status: cancelledStatus.id })
  const draft = store.createTaskDraft(active.id, { title: '任务草稿', description: '' })
  store.createTaskDependency(waiting.id, draft.id)
  const planning = store.createTask(active.id, { title: 'Owner 规划载体', description: '' })
  store.getProjectDb().prepare(`INSERT INTO project_owner_planning_links
    (id, project_id, request_id, planning_task_id, input_hash, payload) VALUES (?, ?, ?, ?, ?, ?)`)
    .run('owner-link', active.id, 'owner-request', planning.id, 'fixture', '{}')
  const history = store.createTask(active.id, { title: '仅保留运行证据的 Owner 规划载体', description: '' })
  const execution = store.createAgentExecution({ id: 'owner-execution', projectId: active.id, entityType: 'task',
    entityId: history.id, agentId: 'owner-agent', sessionId: 'owner-session', prompt: 'fixture' })
  store.getProjectDb().prepare('INSERT INTO project_owner_planning_run_receipts (id, execution_id, capture_hash, payload) VALUES (?, ?, ?, ?)')
    .run('owner-receipt', execution.id, 'fixture', '{}')
  for (const status of ['completed', 'cancelled'] as const) {
    const ended = store.createProject({ title: status, description: '', status })
    store.createTask(ended.id, { title: '历史项目任务', description: '' })
  }

  const suggestions = listTaskArrangementSuggestions()
  expect(suggestions.map(item => item.taskId)).toEqual([waiting.id])
  const suggestion = suggestions[0]!
  expect(suggestion.suggestedAssignee).toEqual(assignee)
  expect(suggestion.dependencies).toEqual([draft.title])
  const request = {
    suggestionId: suggestion.id, taskId: waiting.id, expectedUpdatedAt: suggestion.taskUpdatedAt,
    changes: { assignee },
  }

  store.archiveProject(active.id)
  expect(listTaskArrangementSuggestions()).toEqual([])
  expect(() => applyTaskArrangementSuggestion(request)).toThrow('旧建议不能应用')
  expect(store.getTask(waiting.id)?.assignee).toBeUndefined()
  expect(store.getTask(draft.id)?.status).toBe('draft')
  expect(store.getTask(planning.id)).toEqual(planning)

  store.restoreProject(active.id)
  expect(listTaskArrangementSuggestions().map(item => item.taskId)).toEqual([waiting.id])
  expect(applyTaskArrangementSuggestion(request).assignee).toEqual(assignee)
})
