import { displayConversationTitle } from '../../types/conversation-title'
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

test('拒绝命名提示、数据字段回显及超长模型输出，正常任务标题仍保留', () => {
  const prompt = buildConversationTitlePrompt('继续', '已完成对账')!
  for (const line of prompt.split('\n')) expect(cleanConversationTitle(line)).toBeNull()
  expect(cleanConversationTitle('账簿复核，请生成一个简洁的会话标题')).toBeNull()
  expect(cleanConversationTitle('账簿复核 · DEFER_TITLE')).toBeNull()
  expect(cleanConversationTitle('账'.repeat(81))).toBeNull()
  expect(cleanConversationTitle('生成一个简洁的项目看板')).toBe('生成一个简洁的项目看板')
  expect(fallbackConversationTitle('请根据对话生成一个简洁的标题')).toBeNull()
  expect(fallbackConversationTitle(prompt)).toBeNull()
})

test('异常历史标题仅在显示时替换，保留无提示的长标题原文和 Unicode 边界', () => {
  const original = '账簿复核 · 根据下面一轮对话生成一个简洁、具体、便于检索的会话标题。'
  expect(displayConversationTitle(original)).toBe('账簿复核')
  expect(displayConversationTitle('账簿复核 · 生成一个简洁' + '测'.repeat(85))).toBe('账簿复核')
  expect(displayConversationTitle('生成一个简洁的会话标题')).toBe('历史会话（可重命名）')
  expect(displayConversationTitle('生成一个简洁的项目看板')).toBe('生成一个简洁的项目看板')
  const long = '🌍'.repeat(81)
  expect(displayConversationTitle(long)).toBe('🌍'.repeat(79) + '…')
  expect(cleanConversationTitle('🌍'.repeat(80))).toBe('🌍'.repeat(80))
})
