import { expect, test } from 'bun:test'
import { buildConversationTitlePrompt, cleanConversationTitle, fallbackConversationTitle } from './conversation-title'

test('没有助手回复时推迟命名，有回复时同时提供双方内容', () => {
  expect(buildConversationTitlePrompt('继续')).toBeNull()
  const prompt = buildConversationTitlePrompt('看一下', 'Gravitas 的 PR #258 需要复验')
  expect(prompt).toContain('看一下')
  expect(prompt).toContain('Gravitas 的 PR #258')
  expect(prompt).toContain('DEFER_TITLE')
})

test('主题未明确时保留待定状态，正式标题保留项目名和编号', () => {
  expect(cleanConversationTitle('「DEFER_TITLE」')).toBeNull()
  expect(cleanConversationTitle('“Gravitas G01–G28 回归与 PR #258 复验”'))
    .toBe('Gravitas G01–G28 回归与 PR #258 复验')
})

test('命名失败时用明确请求回退，泛指消息继续等待主题', () => {
  expect(fallbackConversationTitle('继续吧')).toBeNull()
  expect(fallbackConversationTitle('请看一下。')).toBeNull()
  expect(fallbackConversationTitle('继续\n## Gravitas G17 图谱刷新与 PR #258 复验'))
    .toBe('Gravitas G17 图谱刷新与 PR #258 复验')
  expect(fallbackConversationTitle('NCT04886596 参数复核')).toBe('NCT04886596 参数复核')
})
