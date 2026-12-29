import { expect, test } from 'bun:test'
import type { SDKMessage } from '@gravitas/shared'
import { runtimeReceipt, runFailureSubtype } from './agent-run-verdict'

test('模型失败后附带用量的成功尾帧只能记账，不能交付', () => {
  const tail = { type: 'result', subtype: 'success', total_cost_usd: 0.03 }
  const receipt = runtimeReceipt([
    { type: 'user', message: { content: [{ type: 'tool_result', is_error: false }] } },
    { type: 'assistant', error: 'rate_limit' }, tail,
  ] as unknown as SDKMessage[])
  expect(Object.is(receipt.runtimeResult, tail)).toBe(true)
  expect(runFailureSubtype(receipt)).toBe('error_during_execution')
  expect(runFailureSubtype({ ...receipt, stoppedByUser: true })).toBeUndefined()
})

test('显式失败和恢复后成功分别以本次终态为准', () => {
  const receipt = runtimeReceipt([{ type: 'result', subtype: 'error_max_turns' }] as SDKMessage[])
  expect(runFailureSubtype({runtimeResult: receipt.runtimeResult})).toBe('error_max_turns')
  expect(runtimeReceipt([{ type: 'assistant', error: 'rate_limit' }, { type: 'assistant' },
    { type: 'result', subtype: 'success' }] as unknown as SDKMessage[]).resultSubtype).toBeUndefined()
})
