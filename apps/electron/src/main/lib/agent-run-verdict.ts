import type { SDKAssistantMessage, SDKMessage, SDKResultMessage } from '@gravitas/shared'
import type { HeadlessAgentRunResult } from './agent-headless-runner-registry'

/** 只读取本轮 SDK 流。保留原始计量回执，工具成功不能推翻随后的模型失败。 */
export function runtimeReceipt(messages: readonly SDKMessage[]): HeadlessAgentRunResult {
  const result = messages.findLast((m): m is SDKResultMessage => m.type === 'result')
  const assistant = messages.findLast((m): m is SDKAssistantMessage => m.type === 'assistant')
  const failed = assistant?.error || assistant?.message?.stop_reason === 'error' ||
    (result && ((result as {is_error?: boolean}).is_error || result.finish_reason === 'error'))
  const resultSubtype = result && result.subtype !== 'success' ? result.subtype || 'error_during_execution'
    : failed ? 'error_during_execution' : undefined
  return { ...(resultSubtype ? { resultSubtype } : {}), ...(result ? { runtimeResult: result } : {}) }
}

export function runFailureSubtype(receipt?: HeadlessAgentRunResult): string | undefined {
  if (!receipt || receipt.stoppedByUser) return
  if (receipt.resultSubtype && receipt.resultSubtype !== 'success') return receipt.resultSubtype
  return receipt.runtimeResult && runtimeReceipt([receipt.runtimeResult]).resultSubtype
}
