import { expect, test } from 'bun:test'
import { findOwnerSourceFactIssue, findOwnerUnstatedWeekday, isOwnerSourceAttributionCriterion, findOwnerUnsupportedSourceAttribution } from './project-owner-source-facts'

test('Given 原通知只允许给定事实 When 正文补入日期的星期 Then 要求按原目标返工', () => {
  const goal = { projectId: 'p', goalVersion: 1, objective: '12月3日18:30在社区室举行读书活动。只使用以上事实。', constraints: [], acceptanceCriteria: [] }
  expect(findOwnerUnstatedWeekday(goal, '社区读书活动定于**12月3日（星期四）18:30**举行。')).toContain('星期四')
  expect(findOwnerUnstatedWeekday(goal, '社区读书活动定于**12月3日18:30**举行。')).toBeNull()
  expect(findOwnerUnstatedWeekday({ ...goal, objective: goal.objective.replace('3日', '3日周四') }, '12月3日（星期四）18:30')).toBeNull()
  expect(findOwnerUnstatedWeekday({ ...goal, objective: goal.objective.replace('3日', '3日周四') }, '12月4日（星期四）18:30')).toContain('12月4日')
  expect(findOwnerUnstatedWeekday({ ...goal, objective: '策划社区活动，建议一个日期' }, '建议12月3日（星期四）18:30')).toBeNull()
})

test('Given 用户明确给出年份和星期 When 正文更改年份或星期 Then 保留原日期的约束', () => {
  const goal = { projectId: 'p', goalVersion: 1, objective: '只使用给定事实。活动定于2026年12月1日（周二）。', constraints: [], acceptanceCriteria: [] }
  expect(findOwnerUnstatedWeekday(goal, '2027年12月1日（周二）')).toContain('2027年')
  expect(findOwnerUnstatedWeekday(goal, '2026年12月1日，周三')).toContain('周三')
  expect(findOwnerUnstatedWeekday(goal, '12月1日，星期二')).toBeNull()
})

test('Given 反馈只给编号和内容 When 来源列把未知客户写成具体身份 Then 拦下该版本并保留独立来源关系', () => {
  const goal = {
    projectId: 'p', goalVersion: 1, constraints: [], acceptanceCriteria: [],
    objective: '整理合成客户反馈。F1 无法定位 CSV 错误行、F2 失败清单没有列名、F3 重复键被覆盖、F4 暗色对比度低、F5 同 F1 且来自另一客户、F6 只有一句“导入不好用”。保留 F1/F5 两条来源，仅使用这些资料。',
  }
  const table = '| 编号 | 来源 | 依据 |\n|---|---|---|\n| F1 | 原始反馈 F1 | 可复现 |\n| F2 | 客户 A | 信息不足 |\n| F3 | 客户 A | 数据损失 |\n| F4 | 客户 A | 可读性 |\n| F5 | 另一客户 | 与 F1 独立 |\n| F6 | 客户不明，描述模糊 | 待澄清 |'
  expect(isOwnerSourceAttributionCriterion('六条反馈逐条登记来源，保留独立来源')).toBe(true)
  expect(findOwnerSourceFactIssue(goal, table)).toContain('F2、F3、F4')
  expect(findOwnerSourceFactIssue(goal, table.replaceAll('客户 A', '未提供'))).toBeNull()
  expect(findOwnerSourceFactIssue(goal, '- **F2**：失败清单缺列名，**来源：客户 A**。')).toContain('F2')
  expect(findOwnerSourceFactIssue(goal, '- **F2**：失败清单缺列名，**来源：未提供**。')).toBeNull()
  expect(findOwnerSourceFactIssue({ ...goal, objective: goal.objective.replace('仅使用这些资料。', '') }, table)).toBeNull()
})

test('Given 原表为编号明确归因 When 交付引用同一批原始记录 Then 不得把某行出处挪给相邻记录', () => {
  const goal = {
    projectId: 'p', goalVersion: 1, objective: '只依据提供的资料。',
    constraints: ['证据编号|信息来源|原文\n---|---|---\nSD_1|工厂甲|校准偏差\nSD_2|未提供|记录缺失'],
    acceptanceCriteria: [],
  }
  const table = '证据编号|信息来源|结论\n---|---|---\nSD_1|工厂甲|已复核\nSD_2|未提供|待复核'
  expect(findOwnerSourceFactIssue(goal, table)).toBeNull()
  expect(findOwnerSourceFactIssue(goal, table.replace('SD_2|未提供', 'SD_2|工厂甲'))).toContain('SD_2')
})

test('Given F2 的来源未知 When 把身份写在句首并将编号放句末 Then 仍拒绝错误归属', () => {
  const input = { objective: '只使用给定事实。F1：来自甲公司，退货。F2：延迟。', constraints: [], acceptanceCriteria: [] }
  const goal = { projectId: 'test', goalVersion: 1, ...input }
  expect(findOwnerUnsupportedSourceAttribution(goal, '甲公司反映了延迟问题（F2）。')).toContain('F2')
  expect(findOwnerUnsupportedSourceAttribution(goal, '甲公司反映了退货问题（F1）。')).toBeNull()
})
