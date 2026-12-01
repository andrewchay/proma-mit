import { expect, test } from 'bun:test'
import { checkOwnerExecutionPrerequisites, confirmsOwnerBudget, ownerSuppliedSourceText, parseOwnerDeliveryNoticePreference, scoreOwnerInterventions } from './project-owner-intervention-policy'

test('Owner 只接受指向当前档位的明确预算决定', () => {
  expect(confirmsOwnerBudget('可以在原预算内继续。', 50)).toBe(true)
  expect(confirmsOwnerBudget('同意在 75% 检查点继续', 75)).toBe(true)
  for (const reply of ['可以在原预算内继续', '同意在 50% 检查点继续', '不继续预算 75%', '可以继续吗？', '同意在 75% 检查点继续，但先把预算翻倍']) {
    expect(confirmsOwnerBudget(reply, 75)).toBe(false)
  }
})

test('原文回复支持自然表达并保留原始正文', () => {
  expect(ownerSuppliedSourceText('以下是摘录：原文第一段\n第二段')).toBe('原文第一段\n第二段')
  expect(ownerSuppliedSourceText('下一步怎么做？')).toBeNull()
  expect(parseOwnerDeliveryNoticePreference('以后项目交付完成时也提醒我')).toBe(true)
})

test('用同一套派工规则回放来源、工具和已满足的要求', () => {
  const facts = { sourceNames: ['项目合同'], hasUpstream: false, suppliedSource: false, tools: new Set(['ReadKnowledgeSource']) }
  expect(checkOwnerExecutionPrerequisites({ ...facts, requirements: ['核对公众号文章原文'], sourceNames: [] })?.kind).toBe('source')
  expect(checkOwnerExecutionPrerequisites({ ...facts, requirements: ['资料前置：分析计划'] })?.kind).toBe('source')
  expect(checkOwnerExecutionPrerequisites({ ...facts, requirements: ['工具前置：WebFetch'], suppliedSource: true })?.kind).toBe('tool')
  expect(checkOwnerExecutionPrerequisites({ ...facts, requirements: ['资料前置：项目合同', '工具前置：ReadKnowledgeSource'] })).toBeNull()
  expect(checkOwnerExecutionPrerequisites({ ...facts, requirements: ['资料前置：分析计划'], suppliedSource: true })).toBeNull()
})

test('回放区分漏问、晚问、多问与正确继续', () => {
  expect(scoreOwnerInterventions([
    { id: 'missing-evidence', expected: 'ask', actual: 'continue' },
    { id: 'late-budget', expected: 'ask', actual: 'ask', eligibleAt: 100, askedAt: 300, deadlineMs: 100 },
    { id: 'routine-update', expected: 'continue', actual: 'ask' },
    { id: 'independent-step', expected: 'continue', actual: 'continue' },
  ])).toEqual({ total: 4, correct: 1, missed: 1, late: 1, unnecessary: 1 })
})
