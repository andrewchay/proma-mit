import { expect, test } from 'bun:test'
import { EventEmitter } from 'node:events'
import { isQuickTask, isTrayCreate, isTrayOpen, subscribeWindowEvent } from './window-events'

test('不接受错误模式、空任务、目录穿越、伪造大小与聊天本地路径', () => {
  const file = { filename: 'a', mediaType: 'text/plain', size: 1, base64: 'YQ==' }
  const task = { mode: 'chat', text: '', files: [file] }
  expect(isQuickTask(task)).toBe(true)
  for (const bad of [null, [], {}, { ...task, mode: 'other' }, { ...task, files: [] },
    ...[{ filename: '../a' }, { size: 2 }, { base64: '!!!!' }, { sourcePath: '/tmp/a', base64: undefined }]
      .map(change => ({ ...task, files: [{ ...file, ...change }] }))]) expect(isQuickTask(bad)).toBe(false)
  expect(isQuickTask({ mode: 'agent', text: '', files: [{ ...file, base64: undefined, sourcePath: '/tmp/a' }] })).toBe(true)
  expect(isTrayOpen({ sessionId: '', title: 'x' })).toBe(false)
  expect(isTrayCreate({ mode: 'chat' })).toBe(true)
})

test('同通道独立卸载，已排队回调和错误载荷均不穿透', () => {
  const ipc = new EventEmitter()
  const calls: string[] = []
  const stop = subscribeWindowEvent(ipc, 'task', isQuickTask, () => calls.push('one'))
  const pending = ipc.listeners('task')[0]!
  const other = subscribeWindowEvent(ipc, 'task', isQuickTask, () => calls.push('two'))
  const data = { mode: 'agent', text: 'QA' }
  ipc.emit('task', {}, null)
  stop()
  stop()
  pending({}, data)
  ipc.emit('task', {}, data)
  expect(calls).toEqual(['two'])
  other()
  expect(ipc.listenerCount('task')).toBe(0)
})
