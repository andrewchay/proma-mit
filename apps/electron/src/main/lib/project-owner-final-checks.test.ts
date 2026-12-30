import { expect, test } from 'bun:test'
import type { ProjectOwnerCriterionTrace } from '@gravitas/shared'
import { createHash } from 'node:crypto'
import { ownerStepCriteria } from './project-owner-step-criteria'
import { ownerFinalChecks, ownerFinalCheckIssue, ownerRetainedCheckIssue } from './project-owner-final-checks'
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

test('研究报告漏掉关键引文要求时，自动核对和人工复核计划均不能充当已完成的检查', () => {
  const subset = approved.slice(0, 2)
  for (const verification of ['automated', 'manual_review'] as const) {
    const source = { ...trace, sourceText: '引文可定位', verification }
    const rows = ownerFinalChecks(criteria.slice(0, 2), subset, subset, [source])
    expect(rows.at(-1)).toEqual({ criterion: '引文可定位', status: '未检查' })
    expect(ownerFinalCheckIssue(rows)).toContain('2/3')
    expect(ownerFinalCheckIssue(ownerFinalChecks(criteria, approved, approved, [source]))).toBeUndefined()
  }
})

test('分阶段研发只转交需集成的要求，静态漏项仍阻止交接，人工裁定随浏览器要求转移', () => {
  const steps = [
    { key: 'view', title: '生成 index.html', dependencies: [] },
    { key: 'final', title: '浏览器核验', dependencies: ['view'] },
  ].map(step => ({ ...step, roleKey: 'dev', outcome: step.title, acceptanceCriteria: ['文件存在'], deliveryKind: 'development' as const }))
  const local = { ...trace, stepKey: 'view', sourceText: '第一阶段 HTML 引用本地样式', verification: 'automated' as const }
  const browser = { ...trace, stepKey: 'view', sourceText: '浏览器渲染效果由用户确认' }
  const scope = { workspaceId: 'demo', targetPaths: ['index.html'], allowedPaths: ['index.html'], verificationCommands: ['browser:html.loads'] }
  const result = ownerStepCriteria(steps, scope, [local, browser])
  expect(result.trace).toEqual([local, { ...browser, stepKey: 'final' }])
  const pair = [{ criterion: '文件存在', status: 'met' as const }]
  const missing = ownerFinalChecks(['文件存在'], pair, pair, result.trace.filter(item => item.stepKey === 'view'))
  expect(missing.at(-1)).toEqual({ criterion: local.sourceText, status: '未检查' })
  const final = result.projectedCriteria.get('final')!
  const answers = final.map(criterion => ({ criterion, status: 'met' as const }))
  expect(ownerFinalChecks(final, answers, answers, result.trace.filter(item => item.stepKey === 'final')).at(-1)?.status).toBe('待人工裁定')
  expect(ownerStepCriteria(steps.slice(0, 1), scope, [browser]).trace).toEqual([browser])
})

test('跨批次沿用相同文字时，新方案要求人工裁定或仍未验证的关键项不能继承旧批准', () => {
  for (const verification of ['user_decision', 'unverified'] as const) {
    const item = { ...trace, verification }
    expect(ownerRetainedCheckIssue('demo', [item])).toContain(criteria[3]!)
    expect(ownerRetainedCheckIssue('other', [item])).toBeUndefined()
    expect(ownerRetainedCheckIssue('demo', [{ ...item, criticality: 'advisory' }])).toBeUndefined()
  }
  expect(ownerRetainedCheckIssue('demo', [{ ...trace, verification: 'automated' }])).toBeUndefined()
})
