import { expect, test } from 'bun:test'
import type { ProjectOwnerCriterionTrace } from '@gravitas/shared'
import { createHash } from 'node:crypto'
import { ownerFinalChecks, ownerFinalCheckIssue } from './project-owner-final-checks'
import { assertOwnerDevelopmentValidationForVerdict } from './project-owner-technical-review'

const criteria = ['项目可打开', '恢复原会话', '引文可定位', '批准对外发布']
const approved = criteria.map(criterion => ({ criterion, status: 'met' as const }))
const trace: ProjectOwnerCriterionTrace = {
  key: 'publish', source: 'acceptance', sourceIndex: 3, sourceText: criteria[3]!,
  criticality: 'critical', stepKey: 'demo', verification: 'user_decision', assumptions: [],
}

test('冻结四项分别通过、不符、缺测和待裁定。两份自动批准也不能代替人工', () => {
  const rows = ownerFinalChecks(criteria, [approved[0]!, { ...approved[1]!, status: 'not_met' }], approved, [trace])
  expect(rows.map(row => row.status)).toEqual(['通过', '不符合', '未检查', '待人工裁定'])
  expect(ownerFinalCheckIssue(rows)).toContain('通过 1/4 项')
  expect(ownerFinalCheckIssue(ownerFinalChecks(criteria, approved, approved, [trace]))).toContain('待人工裁定')
  expect(ownerFinalCheckIssue(ownerFinalChecks(criteria, approved, approved))).toBeUndefined()
})

test('清单缺失、复用旧版条目、重复或未验证均须复核', () => {
  expect(ownerFinalCheckIssue(ownerFinalChecks([], [], []))).toBeTruthy()
  expect(ownerFinalCheckIssue(ownerFinalChecks(criteria, approved, [...approved].reverse()))).toBeTruthy()
  expect(ownerFinalCheckIssue(ownerFinalChecks(criteria, [...approved, approved[0]!], approved))).toBeTruthy()
  expect(ownerFinalCheckIssue(ownerFinalChecks(criteria, approved, approved, [{ ...trace, verification: 'unverified' }]))).toContain('未检查')
})

test('独立评审拒绝哈希正确但缺少交互断言的成功回执', () => {
  const outputTail = JSON.stringify([{ id: 'html.loads', status: 'passed' }])
  const evidence = { command: 'browser:html.loads+counter.increment-reset', validationId: 'test', attemptState: 'completed' as const,
    freshness: 'fresh' as const, status: 'passed' as const, exitCode: 0, timedOut: false, outputTruncated: false,
    outputTail, rawOutputSha256: createHash('sha256').update(outputTail).digest('hex'), rawOutputByteLength: Buffer.byteLength(outputTail) }
  expect(() => assertOwnerDevelopmentValidationForVerdict('approved', [evidence])).toThrow('counter.increment-reset')
  expect(() => assertOwnerDevelopmentValidationForVerdict('approved', [])).toThrow('不能批准')
})

test('关键人工要求未投影到步骤验收表时两张通过答卷仍不足以放行', () => {
  const subset = approved.slice(0, 3)
  const rows = ownerFinalChecks(criteria.slice(0, 3), subset, subset, [trace])
  expect(rows.at(-1)).toEqual({ criterion: criteria[3]!, status: '待人工裁定' })
  expect(ownerFinalCheckIssue(rows)).toContain('3/4')
})
