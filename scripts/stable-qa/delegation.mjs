import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import * as chat from '../../apps/electron/src/main/lib/conversation-manager'
import { listGoals } from '../../apps/electron/src/main/lib/goal-service'
import { listProjects } from '../../apps/electron/src/main/lib/project-sqlite-store'

// 仅写入合成的问答，转交和后续操作均从实际渲染进程调用。
export async function checkDelegation(web, dir, log, restart) {
  const invoke = (name, ...args) => web.executeJavaScript(
    'window.electronAPI[' + JSON.stringify(name) + '](...' + JSON.stringify(args) + ')')
  const messages = [
    ['question', 'user', '版本有什么变化？'],
    ['answer', 'assistant', '增加了引用核对。'],
    ['request', 'user', '请整理变更清单并等我审核。'],
  ]
  const file = dir + '/delegation.json'
  const state = restart ? JSON.parse(readFileSync(file, 'utf8')) : {}
  if (!restart) {
    state.conversationId = (await invoke('createConversation', 'E01 问答')).id
    for (const [id, role, content] of messages) {
      chat.appendMessage(state.conversationId, {id, role, content, createdAt: Date.now()})
    }
  }
  const conversationId = state.conversationId
  const works = () => listGoals().filter(g => g.work?.source.conversationId === conversationId)
  const original = async () => {
    const rows = await invoke('getConversationMessages', conversationId)
    assert.deepEqual(rows.map(m => [m.id, m.role, m.content]), messages)
  }
  const projects = () => listProjects().map(p => p.id).sort()
  const before = projects()
  const command = {kind:'delegate', conversationId, messageId:'request', expectedText:messages[2][2]}
  const delegate = (changes = {}) => invoke('applyWorkCommand', {...command, ...changes})
  await original()
  await assert.rejects(delegate({expectedText:'已编辑'}), /原消息/)
  await assert.rejects(delegate({messageId:'answer', expectedText:messages[1][2]}), /原消息/)
  assert.equal(works().length, restart ? 1 : 0)
  const [goal, repeated] = await Promise.all([delegate(), delegate()])
  assert.equal(goal.id, repeated.id)
  assert.deepEqual(works().map(g => g.id), [goal.id])
  assert.deepEqual(goal.work.source, {conversationId, messageId:'request'})
  assert.equal(goal.objective, command.expectedText)
  assert.equal(goal.todos.length, 1)
  if (!restart) Object.assign(state, {id:goal.id, todo:goal.todos[0].id})
  assert.equal(goal.id, state.id)
  assert.equal(goal.todos[0].id, state.todo)
  await original()
  log({scenario:'E01', restart, conversationId, work:goal.id, messages:messages.length, works:works().length})
  await checkContinuation(invoke, state, goal, restart, log)
  assert.deepEqual(projects(), before)
  if (!restart) writeFileSync(file, JSON.stringify(state))
}

async function checkContinuation(invoke, state, goal, restart, log) {
  const {id, todo} = state
  const runnable = () => invoke('goalShouldRun', id)
  const status = next => invoke('updateGoalTodoStatus', id, todo, next)
  assert.equal(goal.work.projectId, undefined)
  assert.equal(goal.work.revision, 1)
  await assert.rejects(invoke('applyWorkCommand', {kind:'associate', workId:id, revision:1, projectId:'absent-e02'}), /项目不存在/)
  if (!restart) {
    assert.equal((await runnable()).shouldRun, true)
    await status('in_progress')
    const waiting = await invoke('addGoalGate', id, '确认清单范围？')
    state.gate = waiting.gates[0].id
  }
  assert.equal((await invoke('getGoal', id)).todos[0].status, 'in_progress')
  assert.deepEqual(await runnable(), {shouldRun:false, reason:'waiting_user'})
  if (restart) {
    await invoke('resolveGoalGate', id, state.gate, '范围已确认')
    assert.equal((await runnable()).shouldRun, true)
    await invoke('appendGoalEvidence', id, '验收清单已核对')
    await status('done')
    assert.equal((await runnable()).shouldRun, false)
  }
  const saved = await invoke('getGoal', id)
  assert.equal(saved.todos[0].status, restart ? 'done' : 'in_progress')
  assert.equal(saved.work.projectId, undefined)
  assert.equal(saved.work.revision, 1)
  log({scenario:'E02', restart, work:id, todo, gate:state.gate, status:saved.todos[0].status, reason:(await runnable()).reason})
}
