import { expect, test } from 'bun:test'
import type { AgentStreamPayload } from '@gravitas/shared'
import { AgentRetryReviewMonitor } from './agent-retry-review'

function observe(reviewer: AgentRetryReviewMonitor, token: symbol, sessionId = 'session') {
  return (payload: AgentStreamPayload, at: number) => reviewer.observe(sessionId, token, payload, at)
}

function start(id: string, input: Record<string, unknown> = { file_path: 'private-file', offset: 5 }): AgentStreamPayload {
  return { kind: 'agent_event', event: { type: 'tool_start', toolName: 'Read', toolUseId: id, input } }
}

function result(id: string, error = 'ENOENT private directory', failed = true): AgentStreamPayload {
  return { kind: 'agent_event', event: { type: 'tool_result', toolUseId: id, isError: failed, result: error } }
}

test('Given 相同操作依次失败三次 When 复盘 Then 返回可核对的证据并在本轮只提醒一次', () => {
  const emit = observe(new AgentRetryReviewMonitor(), Symbol())
  emit(start('call-1'), 100)
  expect(emit(result('call-1'), 110)).toBeUndefined()
  emit(start('call-2', { offset: 5, file_path: 'private-file' }), 120)
  expect(emit(result('call-2'), 140)).toBeUndefined()
  emit(start('call-3'), 150)
  const report = emit(result('call-3'), 199)
  expect(report).toEqual({ sessionId: 'session', toolName: 'Read', blocker: 'missing', firstFailureAt: 110, lastFailureAt: 199,
    attempts: [{ toolUseId: 'call-1', failedAt: 110 }, { toolUseId: 'call-2', failedAt: 140 }, { toolUseId: 'call-3', failedAt: 199 }] })
  expect(JSON.stringify(report)).not.toContain('private')
  emit(start('call-4'), 210)
  expect(emit(result('call-4'), 230)).toBeUndefined()
})

test('Given 并行调用和重复投递 When 结果失败 Then 不计入连续重试', () => {
  const emit = observe(new AgentRetryReviewMonitor(), Symbol())
  for (const id of ['a', 'b', 'c']) emit(start(id), 10)
  for (const id of ['a', 'b', 'c', 'a', 'b', 'c']) expect(emit(result(id), 20)).toBeUndefined()
  emit(start('retry-1'), 30)
  expect(emit(result('retry-1'), 40)).toBeUndefined()
  emit(start('retry-2'), 50)
  expect(emit(result('retry-2'), 60)?.attempts.map(item => item.toolUseId)).toEqual(['a', 'retry-1', 'retry-2'])
})

test('Given 等待用户、改换输入或出现成功结果 When 继续运行 Then 之前的失败不凑成提醒', () => {
  const emit = observe(new AgentRetryReviewMonitor(), Symbol())
  emit(start('a'), 10)
  emit(result('a'), 20)
  emit(start('b'), 30)
  emit(result('b'), 40)
  emit({ kind: 'proma_event', event: { type: 'ask_user_request', request: { requestId: 'ask', sessionId: 'session', questions: [], toolInput: {} } } }, 45)
  emit(start('c'), 50)
  expect(emit(result('c'), 60)).toBeUndefined()
  emit(start('alternate', { file_path: 'elsewhere' }), 70)
  expect(emit(result('alternate'), 80)).toBeUndefined()
  emit(start('d'), 90)
  expect(emit(result('d', 'ok', false), 100)).toBeUndefined()
  emit(start('e'), 110)
  expect(emit(result('e'), 120)).toBeUndefined()
})

test('Given SDK 回放和新一轮 Agent When 对照重试 Then 只使用该轮已完成的真实结果', () => {
  const monitor = new AgentRetryReviewMonitor()
  const old = observe(monitor, Symbol())
  const current = observe(monitor, Symbol())
  const sdkStart = (id: string, isReplay = false): AgentStreamPayload => ({
    kind: 'sdk_message', message: { type: 'assistant', parent_tool_use_id: null, isReplay,
      message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'echo hello' } }] } },
  })
  const sdkResult = (id: string): AgentStreamPayload => ({ kind: 'sdk_message', message: { type: 'user', parent_tool_use_id: null,
    message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: true, content: [{ type: 'text', text: 'timed out' }] }] } } })
  for (const [idx, emit] of [old, old, current, current, current].entries()) {
    const id = `sdk-${idx}`
    emit(sdkStart(id), 10 * idx + 1)
    const report = emit(sdkResult(id), 10 * idx + 2)
    expect(report?.blocker).toBe(idx === 4 ? 'timeout' : undefined)
    expect(emit(sdkResult(id), 10 * idx + 3)).toBeUndefined()
  }
  monitor.finishRun('session')
  current(sdkStart('replay', true), 100)
  expect(current(sdkResult('replay'), 110)).toBeUndefined()
})
