import { expect, test } from 'bun:test'
import type { InspectionReplay } from '@gravitas/shared'
import { replayScores } from './studio-replay-model'

test('同一组原稿、修订与独立留出稿分别计算通过数，退化不能藏在总数里', () => {
  const rows: InspectionReplay['rows'] = [
    { eventId: 'r1', sample: 'before', flagged: true },
    { eventId: 'r2', sample: 'after', flagged: false },
    { eventId: 'ctrl', sample: 'control', flagged: true },
  ]
  expect(replayScores(rows)).toEqual({ previous: '2/3', candidate: '2/3', controls: '0/1' })
  rows.push({ eventId: 'ctrl-2', sample: 'control', flagged: false })
  expect(replayScores(rows)).toEqual({ previous: '3/4', candidate: '3/4', controls: '1/2' })
  expect(replayScores(rows.slice(0,2)).controls).toBe('无样本')
})
