import { expect, test } from 'bun:test'
import { removeChatStreamError } from './chat-atoms'

test('Given对话存在失败提示 When新流式内容到达 Then清除该对话的错误条目', () => {
  const prev = new Map([['conv-a', '400 invalid_request_error'], ['conv-b', '网络错误']])

  const result = removeChatStreamError(prev, 'conv-a')

  expect(result.has('conv-a')).toBe(false)
  expect(result.get('conv-b')).toBe('网络错误')
})

test('Given对话没有失败提示 When清除时 Then原样返回保持引用不变', () => {
  const prev = new Map([['conv-b', '网络错误']])

  const result = removeChatStreamError(prev, 'conv-a')

  expect(result).toBe(prev)
})
