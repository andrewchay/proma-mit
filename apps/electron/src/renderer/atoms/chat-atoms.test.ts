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
import { createStore } from 'jotai'
import { createConversationStream, currentConversationIdAtom, streamingAtom, streamingModelAtom, streamingStatesAtom } from './chat-atoms'

test('旧流读取跟随当前会话，切换和结束不沿用其他会话的模型与工具', () => {
  const store = createStore()
  const a = createConversationStream(true,'A')
  const b = createConversationStream(false)
  expect(a.toolActivities).not.toBe(b.toolActivities)
  store.set(streamingStatesAtom,new Map([['a',a],['b',b]]))
  store.set(currentConversationIdAtom,'a')
  expect(store.get(streamingModelAtom)).toBe('A')
  expect(store.get(streamingAtom)).toBe(true)
  store.set(currentConversationIdAtom,'b')
  expect(store.get(streamingModelAtom)).toBeNull()
  expect(store.get(streamingAtom)).toBe(false)
  store.set(currentConversationIdAtom,'a')
  store.set(streamingStatesAtom,new Map())
  expect(store.get(streamingAtom)).toBe(false)
  expect(store.get(streamingModelAtom)).toBeNull()
})
