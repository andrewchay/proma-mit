import { expect, test } from 'bun:test'
import type { OwnerClaimFacts, OwnerClaimMessage } from './project-owner-claim-audit'
import { claimsBackgroundWork, findOwnerClaimViolations, stripUnsupportedClaims } from './project-owner-claim-audit'

const CLAIMS = [
  '我正在内部复查原因，稍后会自动继续。',
  '后台正在处理人员安排，你不需要重复确认。',
  '补充核查：上次启动未完成，原因是授权过期。该启动意图已暂停自动重试；核对后可重新确认启动。',
  '已按你确认的结果与边界开始组织执行。我会在关键进展时继续在这里说明。',
  '本次失败发生在发送模型请求之前，没有产生模型费用。',
  '我不会立即执行任何操作，等你确认后再继续。',
]
const CLAIM_ONLY = CLAIMS.slice(0, 2)

/** 穷举“说法 × 事实”的全部组合，断言只有“声称后台工作且没有任何后台事实”才判违规。 */
test('Given所有说法与事实组合 When穷举检查 Then只有无事实支撑的后台说法被标记', () => {
  const factSpace: OwnerClaimFacts[] = []
  for (const pendingEvents of [0, 1, 2]) {
    for (const runningExecutions of [0, 1]) {
      for (const queuedCommands of [0, 1]) {
        for (const awaitingUserDecisions of [0, 1]) factSpace.push({ pendingEvents, runningExecutions, queuedCommands, awaitingUserDecisions })
      }
    }
  }
  const messageSpace: OwnerClaimMessage[][] = [[], ...CLAIMS.map((content, index) => [{ role: 'assistant', kind: 'management_progress', content, createdAt: index }])]
  let checked = 0
  for (const facts of factSpace) {
    for (const messages of messageSpace) {
      const violations = findOwnerClaimViolations(messages, facts)
      const hasBackgroundWork = facts.pendingEvents > 0 || facts.runningExecutions > 0 || facts.queuedCommands > 0
      const expected = !hasBackgroundWork && messages.some(message => claimsBackgroundWork(message.content))
      expect({ facts, count: violations.length }).toEqual({ facts, count: expected ? messages.filter(message => claimsBackgroundWork(message.content)).length : 0 })
      checked++
    }
  }
  // 24 组事实 × 7 组消息：穷举覆盖而不是抽样。
  expect(checked).toBe(168)
})

test('Given等待用户决定 When检查说法 Then不把用户待决当成后台处理事实', () => {
  const facts: OwnerClaimFacts = { pendingEvents: 0, runningExecutions: 0, queuedCommands: 0, awaitingUserDecisions: 1 }
  const violations = findOwnerClaimViolations([{ role: 'assistant', kind: 'management_progress', content: CLAIM_ONLY[0]!, createdAt: 1 }], facts)
  expect(violations).toHaveLength(1)
})

test('Given用户自己的话包含同样说法 When检查 Then不判Owner编造', () => {
  const facts: OwnerClaimFacts = { pendingEvents: 0, runningExecutions: 0, queuedCommands: 0, awaitingUserDecisions: 0 }
  const violations = findOwnerClaimViolations([{ role: 'user', kind: 'goal', content: CLAIM_ONLY[0]!, createdAt: 1 }], facts)
  expect(violations).toHaveLength(0)
})

const NO_FACTS: OwnerClaimFacts = { pendingEvents: 0, runningExecutions: 0, queuedCommands: 0, awaitingUserDecisions: 0 }

test('Given没有后台事实 When剔除无依据说法 Then保留可核对部分并给出中性与替代说明', () => {
  const result = stripUnsupportedClaims('方案已经确认。我正在内部复查原因，稍后会自动继续。资料范围未变。', NO_FACTS)
  expect(result.removed).toHaveLength(1)
  expect(result.content).toBe('方案已经确认。资料范围未变。')
})

test('Given整段都是无依据说法 When剔除 Then用中性事实替代而不是留空', () => {
  const result = stripUnsupportedClaims('我正在内部复查，稍后自动继续。', NO_FACTS)
  expect(result.removed).toHaveLength(1)
  expect(result.content).toBe('当前没有正在进行的后台任务；具体状态以上面的记录为准。')
})

test('Given确有排队事实 When检查说法 Then不剔除也不改写', () => {
  const content = '我正在按已确认方案推进团队安排。'
  const result = stripUnsupportedClaims(content, { pendingEvents: 1, runningExecutions: 0, queuedCommands: 0, awaitingUserDecisions: 0 })
  expect(result).toEqual({ content, removed: [] })
})

test('Given只有排队命令 When检查将来时承诺 Then不判编造', () => {
  const facts: OwnerClaimFacts = { pendingEvents: 0, runningExecutions: 0, queuedCommands: 1, awaitingUserDecisions: 0 }
  const content = '我将在后台重新安排剩余步骤。'
  expect(claimsBackgroundWork(content)).toBe(true)
  expect(findOwnerClaimViolations([{ role: 'assistant', kind: 'management_progress', content, createdAt: 1 }], facts)).toHaveLength(0)
  expect(stripUnsupportedClaims(content, facts)).toEqual({ content, removed: [] })
})

test('Given没有任何事实 When检查将来时承诺 Then判为无依据说法并剔除', () => {
  const content = '我会马上派发下一步。'
  expect(findOwnerClaimViolations([{ role: 'assistant', kind: 'management_progress', content, createdAt: 1 }], NO_FACTS)).toHaveLength(1)
  expect(stripUnsupportedClaims(content, NO_FACTS).removed).toHaveLength(1)
})

test('Given只有等待用户决定 When检查将来时承诺 Then仍判无依据', () => {
  const facts: OwnerClaimFacts = { pendingEvents: 0, runningExecutions: 0, queuedCommands: 0, awaitingUserDecisions: 1 }
  expect(findOwnerClaimViolations([{ role: 'assistant', kind: 'management_progress', content: '我将立即执行剩余步骤。', createdAt: 1 }], facts)).toHaveLength(1)
})

test('Given其他任务已排队 When模型回复自述要求修复 Then仍仅保留可核对的说明', () => {
  const facts = { ...NO_FACTS, queuedCommands: 1 }
  const content = '这一项缺少测试证据。已要求修复未通过项并重新运行。'
  expect(stripUnsupportedClaims(content, facts)).toEqual({
    content: '这一项缺少测试证据。', removed: ['已要求修复未通过项并重新运行。'],
  })
  expect(findOwnerClaimViolations([{ role: 'assistant', kind: 'reply', content, createdAt: 1 }], facts)).toHaveLength(1)
})

test('Given普通说明或已结算说明 When检查 Then不误删', () => {
  const content = '本次失败发生在发送模型请求之前，没有产生模型费用。'
  expect(stripUnsupportedClaims(content, NO_FACTS)).toEqual({ content, removed: [] })
})

// 否定式不是“声称后台工作”：这些句子恰恰是最该保留的“我停下了，等你确认”。
test('Given明确表示不会执行 When检查说法 Then不判编造也不删除', () => {
  for (const content of [
    '我不会立即执行任何操作，等你确认后再继续。',
    '这一步不会重新安排，方案保持不变。',
  ]) {
    expect(claimsBackgroundWork(content)).toBe(false)
    expect(findOwnerClaimViolations([{ role: 'assistant', kind: 'management_progress', content, createdAt: 1 }], NO_FACTS)).toHaveLength(0)
    expect(stripUnsupportedClaims(content, NO_FACTS)).toEqual({ content, removed: [] })
  }
})

// 否定只在当前分句内生效；给整句做豁免会放过后面真正的空头承诺。
test('Given同一句先否定后承诺 When剔除 Then只拦截后半句并保留否定说明', () => {
  const result = stripUnsupportedClaims('我不会重新安排，但我会立即启动下一步。', NO_FACTS)
  expect(result.content).toBe('我不会重新安排')
  expect(result.removed).toEqual(['但我会立即启动下一步。'])
  expect(claimsBackgroundWork('我不会重新安排，但我会立即启动下一步。')).toBe(true)
})

test('Given确有排队事实 When同一句含否定与承诺 Then整句保留', () => {
  const content = '我不会重新安排，但我会立即启动下一步。'
  expect(stripUnsupportedClaims(content, { ...NO_FACTS, queuedCommands: 1 })).toEqual({ content, removed: [] })
})
