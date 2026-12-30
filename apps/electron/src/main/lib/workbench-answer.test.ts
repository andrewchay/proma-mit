import { expect, test } from 'bun:test'
import type { SDKMessage } from '@gravitas/shared'
import { answerExcerpts } from './workbench-answer'

const ask = (workbenchSnapshotId?: string): SDKMessage => ({
  type: 'user', workbenchSnapshotId, parent_tool_use_id: null, message: { content: [{ type: 'text', text: '同题' }] },
})
const reply = (text: string, parent_tool_use_id: string | null = null): SDKMessage => ({
  type: 'assistant', parent_tool_use_id, message: { content: [{ type: 'text', text }] },
})

test('按确认轮次和编号核对正文，排除代码、链接、子调用及相邻轮次', () => {
  const history = [ask(), reply('之前 [2]'), ask('snap'), reply('子调用 [2]', 'tool'),
    reply('两项 [1][2]。\n仅网页 [1]\n仅文件 [2]\n假标 [22]、数组 a[2]\n[2](https://example.org)\n`[2]`\n~~~\n[2]\n~~~'),
    ask('later'), reply('之后 [2]')]
  expect(answerExcerpts(history, 'snap', 2)).toEqual(['两项 [1][2]。', '仅文件 [2]'])
  expect(answerExcerpts(history, 'snap', 1)).toEqual(['两项 [1][2]。', '仅网页 [1]'])
})
test('缺失或重用轮次标识不猜测，结束后的答复不归入该轮', () => {
  expect(answerExcerpts([ask(), reply('旧 [2]')], 'snap', 2)).toEqual([])
  expect(answerExcerpts([ask('snap'), reply('旧 [2]'), ask('snap')], 'snap', 2)).toEqual([])
  expect(answerExcerpts([ask('snap'), { type: 'result' } as SDKMessage, reply('新 [2]')], 'snap', 2)).toEqual([])
})
