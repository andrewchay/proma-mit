/**
 * 草稿组进出规则测试 — Task Draft Rule Test
 *
 * draft 是流程外待确认态：只能经 confirmTaskDraft/rejectTaskDraft 离开，
 * 普通状态更新不得进出 draft 组（防止绕过确认闭环）。
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { rmSync } from 'node:fs'
import {
  closeProjectDb,
  confirmTaskDraft,
  createProject,
  createTask,
  createTaskDraft,
  initProjectDb,
  updateTask,
} from './project-sqlite-store'

const testDir = join(tmpdir(), `gravitas-draft-rule-${Date.now()}`)

beforeAll(async () => {
  process.env.PROMA_TEST_CONFIG_DIR = testDir
  await initProjectDb()
})

afterAll(() => {
  closeProjectDb()
  try {
    rmSync(testDir, { recursive: true, force: true })
  } catch {
    // 忽略
  }
  delete process.env.PROMA_TEST_CONFIG_DIR
})

describe('draft 组进出规则', () => {
  test('Given 普通任务 When 状态改回 draft Then 拒绝并提示', () => {
    const project = createProject({ title: '草稿规则项目', description: '' })
    const task = createTask(project.id, { title: '普通任务', description: '' })
    expect(() => updateTask(task.id, { status: 'draft' })).toThrow(/不能通过状态编辑改回草稿/)
  })

  test('Given 草稿任务 When 通过 updateTask 直接改状态 Then 拒绝并引导走确认链路', () => {
    const project = createProject({ title: '草稿规则项目二', description: '' })
    const draft = createTaskDraft(project.id, { title: '草稿任务', description: '' })
    expect(() => updateTask(draft.id, { status: 'in_progress' })).toThrow(/「确认」或「拒绝」/)
  })

  test('Given 草稿任务 When confirmTaskDraft Then 正常落入 pending（唯一合法出口）', () => {
    const project = createProject({ title: '草稿规则项目三', description: '' })
    const draft = createTaskDraft(project.id, { title: '待确认', description: '' })
    const confirmed = confirmTaskDraft(draft.id)
    expect(confirmed?.status).toBe('pending')
  })

  test('Given 普通任务 When draft 组内互转不存在（只有单一 draft 态）Then updateTask 同组改写不受限', () => {
    const project = createProject({ title: '草稿规则项目四', description: '' })
    const task = createTask(project.id, { title: '普通任务二', description: '' })
    // 同值写回（statusChanged=false）不触发规则
    const updated = updateTask(task.id, { status: 'pending' })
    expect(updated?.status).toBe('pending')
  })
})

test('Given 草稿附带成员、预算、权限 When 确认 Then 完整保留且不可再次转正', () => {
  const project = createProject({ title: '字段保留', description: '' })
  const input = { title: '委托', description: '确认后开始', assigneeMemberId: 'member',
    createdByMemberId: 'creator', createdByUserId: 'user', tokenBudget: 21, permissionRequests: ['read'] }
  const draft = createTaskDraft(project.id, input)
  expect(confirmTaskDraft(draft.id)).toMatchObject({ ...input, status: 'pending' })
  expect(confirmTaskDraft(draft.id)).toBeNull()
})

test('Given 两个项目 When 错挂、成环或遇到损坏历史 Then 不创建错误关联且不跨项目删除', async () => {
  const { getProjectDb, getTask, deleteTask } = await import('./project-sqlite-store')
  const a = createProject({ title: 'A', description: '' })
  const b = createProject({ title: 'B', description: '' })
  const input = { title: '根', description: '' }
  const root = createTask(a.id, input)
  const child = createTask(a.id, { ...input, parentId: root.id })
  expect(() => updateTask(root.id, { parentId: root.id })).toThrow('成环')
  expect(() => updateTask(root.id, { parentId: child.id })).toThrow('成环')
  expect(() => createTaskDraft(b.id, { ...input, parentId: root.id })).toThrow('跨项目')
  expect(() => createTask(a.id, { ...input, parentId: 'missing' })).toThrow('不存在')
  const other = createTask(b.id, input)
  getProjectDb().prepare('UPDATE tasks SET parent_id=? WHERE id=?').run(root.id, other.id)
  expect(() => deleteTask(root.id)).toThrow('跨项目')
  for (const id of [root.id, child.id, other.id]) expect(getTask(id)).not.toBeNull()
})

test('Given 已有目标与普通消息 When 显式转交并关联后解除 Then 旧记录不认领、重复不派发、旧版本拒写', async () => {
  const chat = await import('./conversation-manager')
  const { createGoal, getGoal, applyWorkCommand, listGoals } = await import('./goal-service')
  const c = chat.createConversation('原始对话')
  const msg = { id: 'msg', role: 'user' as const, content: '整理差异', createdAt: Date.now() }
  chat.appendMessage(c.id, msg)
  const old = createGoal({ title: msg.content, objective: msg.content })
  expect(listGoals().filter(g => g.work)).toHaveLength(0)
  const cmd = { kind: 'delegate' as const, conversationId: c.id, messageId: msg.id, expectedText: msg.content }
  expect(() => applyWorkCommand({ ...cmd, expectedText: '其他' })).toThrow('变化')
  const first = applyWorkCommand(cmd)
  expect(applyWorkCommand(cmd)).toEqual(first)
  expect(getGoal(old.id)).toEqual(old)
  const project = createProject({ title: '组织范围', description: '' })
  const link = { kind: 'associate' as const, workId: first.id, projectId: project.id, revision: 1 }
  expect(() => applyWorkCommand({ ...link, projectId: 'missing' })).toThrow('不存在')
  expect(applyWorkCommand(link).work?.projectId).toBe(project.id)
  expect(() => applyWorkCommand(link)).toThrow('版本')
  const detached = applyWorkCommand({ ...link, revision: 2, projectId: null })
  expect(detached.work?.projectId).toBeUndefined()
  expect(detached.todos).toEqual(first.todos)
  expect(chat.getConversationMessages(c.id)).toEqual([msg])
  expect(listGoals().filter(g => g.work)).toHaveLength(1)
})
