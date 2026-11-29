/**
 * 系列方案校验。
 *
 * 重点覆盖：AI 输出不可信——编造 id、重复引用、字数超限、标题过长
 * 都必须被拦住，不能静默流到发布环节。
 */
import { describe, expect, test } from 'bun:test'
import type { ConceptUnit, NoteOutline } from '@gravitas/shared'
import { validateSeriesPlan } from './series-plan'

function unit(id: string, text = '正文内容'): ConceptUnit {
  return {
    id,
    headingPath: ['第一章'],
    text,
    charCount: text.length,
    thesis: [],
    terms: [],
    sourceAnchor: id,
  }
}

function note(overrides: Partial<NoteOutline> = {}): NoteOutline {
  return {
    order: 1,
    title: '标题',
    hook: '钩子',
    unitIds: ['u1'],
    angle: '切口',
    ...overrides,
  }
}

const UNITS = [unit('u1'), unit('u2'), unit('u3')]

describe('validateSeriesPlan 错误', () => {
  test('编造的 unitId 被拦住', () => {
    const result = validateSeriesPlan(UNITS, [note({ unitIds: ['u1', '不存在'] })])
    expect(result.errors).toHaveLength(1)
    expect(result.errors[0]).toContain('不存在')
  })

  test('同一单元被多篇引用是错误', () => {
    const result = validateSeriesPlan(UNITS, [
      note({ order: 1, unitIds: ['u1'] }),
      note({ order: 2, unitIds: ['u1'] }),
    ])
    expect(result.errors.some((error) => error.includes('u1'))).toBe(true)
  })

  test('单篇引用同一单元两次是错误', () => {
    const result = validateSeriesPlan(UNITS, [note({ unitIds: ['u1', 'u1'] })])
    expect(result.errors.some((error) => error.includes('重复'))).toBe(true)
  })

  test('标题超 20 字是错误', () => {
    const result = validateSeriesPlan(UNITS, [note({ title: '一'.repeat(21) })])
    expect(result.errors.some((error) => error.includes('20'))).toBe(true)
  })

  test('正文超 1000 字是错误', () => {
    const long = unit('u1', '字'.repeat(1001))
    const result = validateSeriesPlan([long], [note({ unitIds: ['u1'] })])
    expect(result.errors.some((error) => error.includes('1000'))).toBe(true)
  })

  test('空大纲是错误', () => {
    const result = validateSeriesPlan(UNITS, [])
    expect(result.errors.some((error) => error.includes('至少'))).toBe(true)
  })

  test('order 必须从 1 连续递增', () => {
    const result = validateSeriesPlan(UNITS, [
      note({ order: 1, unitIds: ['u1'] }),
      note({ order: 3, unitIds: ['u2'] }),
    ])
    expect(result.errors.some((error) => error.includes('序号'))).toBe(true)
  })

  test('标题为空是错误', () => {
    const result = validateSeriesPlan(UNITS, [note({ title: '   ' })])
    expect(result.errors.some((error) => error.includes('标题'))).toBe(true)
  })
})

describe('validateSeriesPlan 警告', () => {
  test('未使用的单元被列出但不阻断', () => {
    const result = validateSeriesPlan(UNITS, [note({ unitIds: ['u1'] })])
    expect(result.errors).toEqual([])
    expect(result.unusedUnitIds.sort()).toEqual(['u2', 'u3'])
    expect(result.warnings.some((warning) => warning.includes('2'))).toBe(true)
  })

  test('全部单元用上时没有警告', () => {
    const result = validateSeriesPlan([unit('u1')], [note({ unitIds: ['u1'] })])
    expect(result.errors).toEqual([])
    expect(result.unusedUnitIds).toEqual([])
    expect(result.warnings).toEqual([])
  })

  test('标题正好 20 字不报错', () => {
    const result = validateSeriesPlan([unit('u1')], [note({ title: '一'.repeat(20) })])
    expect(result.errors).toEqual([])
  })
})
