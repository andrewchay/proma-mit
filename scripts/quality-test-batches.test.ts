import { expect, test } from 'bun:test'
import { qualityTestBatches } from './quality-test-batches'

test('多行 each、条件跳过和运行时标题各命中一批，参数表不求值', () => {
  const groups = qualityTestBatches(`
    test.each([
      ['paragraph', true],
      ['line', false],
    ] as const)(
      "按冻结标准核对 (%s) [%s]",
      async () => {},
    )
    test.skipIf(check(')'))('条件测试', () => {})
    test.each(loadRows())('动态数据 %s', () => {})
    test(dynamicTitle, () => {})
    // test('注释不应入组', () => {})
  `).map(pattern => new RegExp(pattern))
  const matches = (name: string) => groups.map(group => group.test(name))
  for (const name of ['按冻结标准核对 (paragraph) [true]', '按冻结标准核对 (line) [false]', '条件测试', '动态数据 a+b']) {
    expect(matches(name)).toEqual([true, false])
  }
  expect(matches('运行时生成')).toEqual([false, true])
  expect(matches('注释不应入组')).toEqual([false, true])
})

test('隔离用例和跨批重叠模板不会重复执行', () => {
  const fixed = Array.from({ length: 8 }, (_, i) => "test('用例 " + i + "', fn)").join('\n')
  const patterns = qualityTestBatches(fixed + "\ntest.each(rows)('用例 %s', fn)\ntest('最终手册经中间步骤依赖原始时间表', fn)")
  const groups = patterns.map(pattern => new RegExp(pattern))
  expect(groups).toHaveLength(4)
  for (const name of ['最终手册经中间步骤依赖原始时间表', '用例 0', '用例 9', '其他']) {
    expect(groups.filter(group => group.test(name))).toHaveLength(1)
  }
  expect(groups[0]!.test('最终手册经中间步骤依赖原始时间表')).toBe(true)
  expect(() => qualityTestBatches("test('重复', fn)\ntest('重复', fn)")).toThrow('质量测试名称重复')
})
