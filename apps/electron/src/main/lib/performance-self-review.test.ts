import { afterEach, beforeEach, expect, test } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { reviewPerformanceHistory } from './performance-review'
import { createPerformanceSelfReview, PERFORMANCE_REVIEW_INTERVAL_MS } from './performance-self-review'

const hour = 60 * 60_000
let directory: string
let now: number

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'gravitas-self-review-'))
  now = Date.UTC(2026, 11, 3, 0)
})
afterEach(async () => { await rm(directory, { recursive: true, force: true }) })

async function snapshot(capturedAt: number, delayMs: number): Promise<void> {
  await writeFile(join(directory, `performance-${capturedAt}.json`), JSON.stringify({
    version: 1, capturedAt, main: [{ timestamp: capturedAt - 5_000, delayMs }], renderer: [],
  }))
}

test('Given 新的严重卡顿 When 自动复盘并重启 Then 保留证据与建议且不重复通知', async () => {
  await snapshot(now - 10_000, 1_321)
  await writeFile(join(directory, 'file-mutations.jsonl'), JSON.stringify({
    type: 'intent', tool: 'Write', createdAt: now - 15_006, path: '/private-file',
  }))
  const messages: string[] = []
  let analyses = 0
  let updates = 0
  const options = {
    directory, now: () => now,
    analyze: (files: string[]) => { analyses++; return reviewPerformanceHistory(directory, directory, files) },
    notify: (message: string) => { messages.push(message); return true },
    onReport: () => { updates++ },
  }
  const review = createPerformanceSelfReview(options)
  await Promise.all([review.run(), review.run()])
  expect(analyses).toBe(1)
  expect(updates).toBe(1)
  expect(messages).toEqual(['录到 1321 ms 的卡顿。建议核对 Agent 写入链路。'])
  const { report } = await review.getLatest()
  expect(report).toMatchObject({ automatic: true, suggestions: [{ title: '核对 Agent 写入链路' }] })
  expect(JSON.stringify(report)).not.toContain('/private-file')

  now += hour + PERFORMANCE_REVIEW_INTERVAL_MS
  const restarted = createPerformanceSelfReview(options)
  expect((await restarted.getLatest()).report).toEqual(report)
  await restarted.run()
  expect(analyses).toBe(1)
  expect(messages).toHaveLength(1)
})

test('Given 严重卡顿出现在通知限频期间 When 快照轮转且应用重启 Then 下次到期仍会补发', async () => {
  const messages: string[] = []
  const options = {
    directory, now: () => now,
    analyze: (files: string[]) => reviewPerformanceHistory(directory, directory, files),
    notify: (message: string) => { messages.push(message); return true }, onReport: () => {},
  }
  const review = createPerformanceSelfReview(options)
  const start = now
  await snapshot(now - 10_000, 1_150)
  await review.run()
  now += PERFORMANCE_REVIEW_INTERVAL_MS
  await snapshot(now - 10_000, 1_220)
  await review.run()
  expect(messages).toHaveLength(1)
  expect((await review.getLatest()).report?.review.incidents).toHaveLength(2)
  for (let index = 0; index < 10; index++) await snapshot(now + index * 60_000, 240)
  now += 10 * 60_000
  await review.run()
  expect((await review.getLatest()).report?.review.incidents.flatMap(incident => incident.stalls).some(stall => stall.durationMs === 1_220)).toBe(false)
  now = start + hour
  const restarted = createPerformanceSelfReview(options)
  await restarted.run()
  expect(messages).toHaveLength(2)
  expect(messages[1]).toContain('1220 ms')
  expect((await restarted.getLatest()).lastNotice?.peakMs).toBe(1_220)
})

test('Given 通知暂时禁用且只有一次轻微卡顿 When 同类线索再次出现 Then 复盘持续更新并在可通知时提醒', async () => {
  let enabled = false
  const messages: string[] = []
  const review = createPerformanceSelfReview({
    directory, now: () => now,
    analyze: files => reviewPerformanceHistory(directory, directory, files),
    notify: message => { if (enabled) messages.push(message); return enabled }, onReport: () => {},
  })
  const first = now - 10_000
  const second = first + PERFORMANCE_REVIEW_INTERVAL_MS
  await snapshot(first, 267)
  await writeFile(join(directory, 'file-mutations.jsonl'), [first, second].map(time => JSON.stringify({
    type: 'intent', tool: 'Write', createdAt: time - 5_005,
  })).join('\n'))
  await review.run()
  now += PERFORMANCE_REVIEW_INTERVAL_MS
  await snapshot(second, 333)
  await review.run()
  expect((await review.getLatest()).report?.suggestions[0]?.evidence).toContain('有 2 份')
  expect(messages).toEqual([])
  enabled = true
  await review.run()
  expect(messages).toEqual(['近 24 小时内有 2 份卡顿记录出现在相近活动中。建议核对 Agent 写入链路。'])
})
