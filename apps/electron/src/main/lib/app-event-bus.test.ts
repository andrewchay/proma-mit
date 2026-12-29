import { describe, expect, mock, test } from 'bun:test'
import type { AgentStreamPayload, SDKAssistantMessage, SDKResultMessage, SDKSystemMessage, PromaEvent } from '@gravitas/shared'

const lookupExecution = mock((sessionId: string) => sessionId === 'employee-session' ? { agentId: 'employee' } : null)
mock.module('./project-sqlite-store', () => ({ getAgentExecutionBySessionId: lookupExecution }))
const { toAppEvent } = await import('./app-event-bus')

describe('toAppEvent 归一化', () => {
  test('permission_request → waiting_action(permission)', () => {
    const event: PromaEvent = { type: 'permission_request', request: { requestId: 'r1', sessionId: 's1', toolName: 'Bash', toolInput: {}, description: '运行命令', dangerLevel: 'normal' } }
    const payload: AgentStreamPayload = { kind: 'proma_event', event }
    const out = toAppEvent('s1', payload)
    expect(out?.type).toBe('waiting_action')
    if (out?.type === 'waiting_action') expect(out.actionKind).toBe('permission')
  })

  test('ask_user_request → waiting_action(ask_user_question)', () => {
    const event: PromaEvent = { type: 'ask_user_request', request: { requestId: 'r2', sessionId: 's1', questions: [{ question: '继续吗？', header: '确认', options: [] }], toolInput: {} } }
    const payload: AgentStreamPayload = { kind: 'proma_event', event }
    const out = toAppEvent('s1', payload)
    expect(out?.type).toBe('waiting_action')
    if (out?.type === 'waiting_action') expect(out.detail).toContain('继续吗')
  })

  test('agent complete → completed', () => {
    const payload: AgentStreamPayload = { kind: 'agent_event', event: { type: 'complete' } }
    const out = toAppEvent('s1', payload)
    expect(out?.type).toBe('completed')
  })

  test('agent error → failed', () => {
    const payload: AgentStreamPayload = { kind: 'agent_event', event: { type: 'error', message: '网络错误' } }
    const out = toAppEvent('s1', payload)
    expect(out?.type).toBe('failed')
    if (out?.type === 'failed') expect(out.detail).toBe('网络错误')
  })

  test('SDK assistant tool_use → progress(正在使用 工具名)', () => {
    const assistant: SDKAssistantMessage = {
      type: 'assistant',
      message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { _displayName: 'Bash' } }] },
      parent_tool_use_id: null,
    }
    const payload: AgentStreamPayload = { kind: 'sdk_message', message: assistant }
    const out = toAppEvent('s1', payload)
    expect(out?.type).toBe('progress')
    if (out?.type === 'progress') expect(out.detail).toContain('Bash')
  })

  test('SDK result success → completed；error → failed', () => {
    const success: SDKResultMessage = { type: 'result', subtype: 'success', usage: { input_tokens: 1, output_tokens: 1 } }
    expect(toAppEvent('s1', { kind: 'sdk_message', message: success } as AgentStreamPayload)?.type).toBe('completed')

    const failed: SDKResultMessage = { type: 'result', subtype: 'error', usage: { input_tokens: 1, output_tokens: 0 }, errors: ['超时'] }
    const failedOut = toAppEvent('s1', { kind: 'sdk_message', message: failed } as AgentStreamPayload)
    expect(failedOut?.type).toBe('failed')
    if (failedOut?.type === 'failed') expect(failedOut.detail).toBe('超时')
  })

  test('SDK permission_denied → waiting_action(permission)', () => {
    const system: SDKSystemMessage = { type: 'system', subtype: 'permission_denied', message: '权限被拒绝' }
    const out = toAppEvent('s1', { kind: 'sdk_message', message: system } as AgentStreamPayload)
    expect(out?.type).toBe('waiting_action')
    if (out?.type === 'waiting_action') expect(out.actionKind).toBe('permission')
  })

  test('Given 不上总线的事件 When 归一化 Then 不查询员工执行表', () => {
    lookupExecution.mockClear()
    const event: PromaEvent = { type: 'model_resolved', model: 'claude' }
    const out = toAppEvent('s1', { kind: 'proma_event', event })
    expect(out).toBeNull()
    expect(lookupExecution).not.toHaveBeenCalled()
  })

  test('Given 上总线的员工事件 When 归一化 Then 保留成员归属', () => {
    const out = toAppEvent('employee-session', { kind: 'agent_event', event: { type: 'complete' } })
    expect(out?.memberId).toBe('agent-employee')
  })
})

test('Given 相同会话的多次尝试 When 旧结果迟到、终态重放或撤回 Then 只有当前尝试第一次终态生效', async () => {
  const { withAgentRun, nextAgentAttempt } = await import('./agent-run-context')
  const { getAppEventBus } = await import('./app-event-bus')
  const bus = getAppEventBus()
  const records: import('@gravitas/shared').AppEventEnvelope[] = []
  const off = bus.on(e => records.push(e))
  const complete = () => bus.dispatch('scope', { kind: 'agent_event', event: { type: 'complete' } })
  try {
    let live = true
    await withAgentRun('scope', () => live, undefined, async () => {
      let late!: () => void
      const deferred = new Promise<void>(resolve => { late = resolve }).then(complete)
      bus.dispatch('scope', { kind: 'agent_event', event: { type: 'error', message: '断线' } })
      nextAgentAttempt('scope')
      late()
      await deferred
      expect(records).toHaveLength(1)
      complete()
      complete()
      expect(records.map(x => x.type)).toEqual(['failed','completed'])
      expect(records[0]?.runId).toBe(records[1]?.runId)
      expect(records[0]?.attemptId).not.toBe(records[1]?.attemptId)
      expect(records[1]?.sequence).toBe(1)
    })
    await withAgentRun('scope', () => live, undefined, async () => { live = false; complete() })
    expect(records).toHaveLength(2)
  } finally { off() }
})

test('Given 重入中间件 When 重复派发并抛错 Then 消费者只收到一次', async () => {
  const { AgentEventBus } = await import('./agent-event-bus')
  const bus = new AgentEventBus()
  let received = 0
  bus.on(() => { received++ })
  bus.use((_, __, next) => { next(); next(); throw new Error('模拟异常') })
  bus.emit('scope', { kind: 'agent_event', event: { type: 'complete' } })
  expect(received).toBe(1)
})
