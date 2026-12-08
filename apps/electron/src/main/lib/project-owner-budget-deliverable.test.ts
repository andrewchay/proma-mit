import { expect, test } from 'bun:test'
import { findOwnerDeliveredBudgetIssue, findOwnerItemizedBudgetIssue, isOwnerBudgetCalculationCriterion, readOwnerFixedBudget } from './project-owner-budget-deliverable'

const goal = { projectId: 'project', goalVersion: 1, objective: '交付 manual/handbook.md 原件。总预算不超过 240 元。写出逐项预算和合计。', constraints: [], acceptanceCriteria: [] }
const good = '| 项目 | 小计（元） |\n|---|---|\n| 材料 | 120.30 |\n| 现场用品 | 30.60 |\n| **合计** | **150.90** |'
const file = (newContent: string | null, path = 'manual/handbook.md') => ({
  fileSnapshot: true as const, content: JSON.stringify({ files: [{ file: { path }, newContent }] }),
})

test('Given原始目标要求可复算逐项预算 When最终手册只有占位和上限 Then早期通过的初稿也不能代替最终验收', () => {
  const placeholders = good.replace('120.30', '待定').replace('150.90', '不超过 240')
  expect(findOwnerDeliveredBudgetIssue(goal, [{ content: good }, file(placeholders)])).toContain('待定金额')
  expect(findOwnerDeliveredBudgetIssue(goal, [{ content: good }])).toContain('Markdown 原件')
  expect(findOwnerDeliveredBudgetIssue(goal, [{ content: file(good).content }])).toContain('Markdown 原件')
  expect(findOwnerDeliveredBudgetIssue(goal, [file(good, 'notes.md')])).toContain('Markdown 原件')
  expect(findOwnerDeliveredBudgetIssue(goal, [file(good)])).toBeNull()
})

test('Given多个步骤写同一手册 When最终版本依赖早期版本 Then按依赖选取原件并识别删除和并行分歧', () => {
  const draft = { ...file(good), stepKey: 'draft' }
  const approval = { content: '同意修改', stepKey: 'check', dependencies: ['draft'] }
  const final = { ...file(good.replace('120.30', '待定')), stepKey: 'polish', dependencies: ['check'] }
  expect(findOwnerDeliveredBudgetIssue(goal, [final, approval, draft])).toContain('待定金额')
  expect(findOwnerDeliveredBudgetIssue(goal, [draft, approval, { ...final, ...file(null) }])).toContain('Markdown 原件')
  expect(findOwnerDeliveredBudgetIssue(goal, [draft, { ...final, dependencies: [] }])).toContain('互不承接')
})

test('Given目标还有参考文件 When原件完整或只评审另一步 Then不要求重复交付参考文件或其他步骤的原件', () => {
  const withReference = { ...goal, objective: `参照 template.md。${goal.objective}` }
  expect(findOwnerDeliveredBudgetIssue(withReference, [file(good)])).toBeNull()
  expect(findOwnerDeliveredBudgetIssue(withReference, [file(good, 'appendix.md')], false)).toBeNull()
  expect(findOwnerDeliveredBudgetIssue({ ...goal, objective: '给出逐项预算和合计' }, [{ content: good }, { content: '已核对' }])).toBeNull()
  const twoOutputs = { ...goal, objective: '参照 template.md，交付 `manual/handbook.md` 和「appendix.md」，给出逐项预算和合计。' }
  expect(findOwnerDeliveredBudgetIssue(twoOutputs, [file(good)])).toContain('Markdown 原件')
  expect(findOwnerDeliveredBudgetIssue(twoOutputs, [file(good), file('附录正文。', 'appendix.md')])).toBeNull()
})

test('Given金额完整 When合计错误或超过用户上限 Then不通过最终预算核验', () => {
  expect(findOwnerItemizedBudgetIssue(goal, good.replace('150.90', '150.89'))).toContain('可复算')
  expect(findOwnerItemizedBudgetIssue(goal, good.replace('120.30', '220.30').replace('150.90', '250.90'))).toContain('超过')
  expect(findOwnerItemizedBudgetIssue({ ...goal, objective: '说明活动预算上限 240 元' }, '预算上限 240 元')).toBeNull()
})

test('Given按清单填写逐项费用 When合计可复算 Then接受无表格的手册预算', () => {
  const list = '## 预算明细\n- 材料：120 元\n- 签到用品：24.5 元\n- 合计：144.50 元'
  expect(findOwnerItemizedBudgetIssue(goal, list)).toBeNull()
})

const trialBudget = { ...goal, objective: '写试点提案。预算上限人民币 15,000 元，费用假设为配置 8,000、培训 2,000、支持 3,000 元。总额、余额可复算。' }
const trialRows = '| 项目 | 金额（元） | 说明 |\n|---|---|---|\n| 配置费 | 8,000 | 配置 |\n| 培训费 | 2,000 | 培训 |\n| 支持费 | 3,000 | 支持 |'

test('Given原目标给定费用和上限 When评审把上限当作合计 Then发布前独立复算并报错', () => {
  const wrong = trialRows + '\n| **合计** | **15,000** | 等于预算上限，无余额 |'
  expect(isOwnerBudgetCalculationCriterion('逐项预算8,000+2,000+3,000可复算且注明内部草稿')).toBe(true)
  expect(isOwnerBudgetCalculationCriterion('预算上限人民币 15,000 元')).toBe(false)
  expect(findOwnerItemizedBudgetIssue(trialBudget, wrong)).toContain('与分项加总不一致')
  expect(findOwnerDeliveredBudgetIssue(trialBudget, [{ content: wrong }])).toContain('与分项加总不一致')
})

test('Given费用可复算 When交付包含正确分项合计及余额 Then通过；错换分项或余额则停止', () => {
  const corrected = trialRows + '\n| 合计 | 13,000 | |\n| 剩余预算 | **2,000** | |'
  expect(findOwnerItemizedBudgetIssue(trialBudget, corrected)).toBeNull()
  expect(findOwnerDeliveredBudgetIssue(trialBudget, [{ content: corrected }])).toBeNull()
  expect(findOwnerItemizedBudgetIssue(trialBudget, '费用 8,000+2,000+3,000=13,000 元。预算余额为人民币 2,000 元。')).toBeNull()
  expect(findOwnerItemizedBudgetIssue(trialBudget, trialRows + '\n| 合计 | 13,000 | |\n\n余额：15,000−13,000＝2,000 元。')).toBeNull()
  expect(findOwnerItemizedBudgetIssue(trialBudget, corrected.replace('**2,000**', '**0**'))).toContain('余额应为 2000 元')
  expect(findOwnerItemizedBudgetIssue(trialBudget, corrected.split('\n').slice(0, -1).join('\n'))).toContain('余额缺失')
  expect(findOwnerItemizedBudgetIssue(trialBudget, corrected.replace('| 8,000 |', '| 7,000 |').replace('| 3,000 |', '| 4,000 |'))).toContain('原目标给定')
  const conflicting = trialRows + '\n| **合计** | **15,000** | |\n\n'
  expect(findOwnerDeliveredBudgetIssue(trialBudget, [{ content: conflicting + corrected }])).toContain('与分项加总不一致')
  expect(findOwnerDeliveredBudgetIssue(trialBudget, [{ content: corrected + '\n\n' + conflicting }])).toContain('与分项加总不一致')
  const wrongAllocation = corrected.replace('| 8,000 |', '| 7,000 |').replace('| 3,000 |', '| 4,000 |')
  expect(findOwnerItemizedBudgetIssue(trialBudget, `## 预算\n${wrongAllocation}\n\n${corrected}`)).toContain('原目标给定')
  expect(findOwnerItemizedBudgetIssue(trialBudget, `## 历史项目\n${wrongAllocation}\n\n## 试点预算\n${corrected}`)).toBeNull()
})

test('Given预算明细、人数和上限全部已知 When复算 Then按每人计价并拒绝估算或未列全的价格', () => {
  const objective = '两人社区活动预算清单。场地80元，物料42元，饮用水每人4元，交通每人15元。写清各项小计及总计，对照240元上限计算余额。'
  const brief = { ...goal, objective, constraints: [], acceptanceCriteria: [] }
  expect(readOwnerFixedBudget(brief)).toEqual({ total: 16000, balance: 8000 })
  expect(readOwnerFixedBudget({ ...brief, objective: objective.replace('两人', '3人').replace('每人4元', '4.10元/人') })).toEqual({ total: 17930, balance: 6070 })
  expect(readOwnerFixedBudget({ ...brief, objective: objective.replace('物料42元', '物料待定') })).toBeNull()
  expect(readOwnerFixedBudget({ ...brief, constraints: ['另加 5 元可退押金'] })).toBeNull()
  const group = '为三人做预算。每人餐费20元、交通50元。对照150元预算上限计算余额。'
  expect(readOwnerFixedBudget({ ...brief, objective: group })).toEqual({ total: 11000, balance: 4000 })
  expect(readOwnerFixedBudget({ ...brief, objective: group.replace('每人餐费', '餐费每人每餐') })).toBeNull()
})
