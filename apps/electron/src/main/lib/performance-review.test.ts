import { afterEach, beforeEach, expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { reviewPerformanceHistory } from './performance-review'

let root: string
let snapshots: string
const time = +new Date(2026, 11, 1, 0, 0, 1)

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'gravitas-performance-review-'))
  snapshots = join(root, 'performance-diagnostics')
})
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

async function write(relativePath: string, content: string): Promise<void> {
  const file = join(root, relativePath)
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, content)
}

async function writeSnapshot(stallTime: number, capturedAt: number, renderer: unknown[] = []): Promise<void> {
  await write(`performance-diagnostics/performance-${capturedAt}.json`, JSON.stringify({
    version: 1, appVersion: '0.14.84', capturedAt, reason: 'main',
    main: [{ timestamp: stallTime, delayMs: 436 }], renderer,
  }))
}

test('Given 旧版卡顿快照与本地活动 When 回顾跨月卡顿 Then 按采样时间比对并只返回活动元数据', async () => {
  await writeSnapshot(time, time + 5_000, [
    { kind: 'input', timestamp: time + 30, durationMs: 42, streaming: true, text: 'private-input' },
    { kind: 'long-task', timestamp: time + 200, durationMs: 220, streaming: false },
    { kind: 'frame', timestamp: time + 500, durationMs: 400, streaming: false },
  ])
  await writeSnapshot(time + 60_000, time + 65_000)
  await writeSnapshot(time + 120_000, time + 125_000)
  await write('runs/2026-11.jsonl', JSON.stringify({ source: 'agent', status: 'completed', timestamp: time - 1_500, detail: 'private-reply' }))
  await write('runs/2026-12.jsonl', [
    { source: 'agent', status: 'progress', timestamp: time + 5_000 },
    { source: 'agent', status: 'progress', timestamp: time + 60_005 },
  ].map(item => JSON.stringify(item)).join('\n'))
  await write('file-mutations.jsonl', [
    { type: 'intent', tool: 'Write', createdAt: new Date(time - 6).toISOString(), path: '/private-file-name' },
    { type: 'settled', tool: 'Write', createdAt: new Date(time - 1).toISOString() },
    { type: 'intent', tool: 'Write', createdAt: new Date(time + 60_009).toISOString() },
  ].map(item => JSON.stringify(item)).join('\n'))

  const result = await reviewPerformanceHistory(snapshots, root)
  expect(result.incidents.map(item => item.capturedAt)).toEqual([time + 125_000, time + 65_000, time + 5_000])
  expect(result.incidents[2]?.stalls.map(stall => stall.kind)).toEqual(['main', 'renderer'])
  expect(result.incidents[2]?.stalls[0]?.activities).toEqual([
    { kind: 'write', timestamp: time - 6 }, { kind: 'input', timestamp: time + 30 }, { kind: 'agent-end', timestamp: time - 1_500 },
  ])
  expect(result.patterns[0]).toEqual({ kind: 'write', incidentCount: 2 })
  expect(result.unmatchedIncidents).toBe(1)
  expect(result.logCoverage).toEqual({ runs: 'read', 'file-mutations': 'read', 'config-audit': 'unavailable' })
  expect(JSON.stringify(result)).not.toContain('private-')
})

test('Given 重叠快照、损坏记录和截断日志 When 回顾卡顿 Then 去重并报告读取范围', async () => {
  await writeSnapshot(time, time + 5_000)
  await writeSnapshot(time, time + 6_000)
  await write(`performance-diagnostics/performance-${time + 7_000}.json`, '损坏的记录')
  await write('config-audit/events.jsonl', `${'x'.repeat(2 * 1024 * 1024)}\n${JSON.stringify({ category: 'settings', at: new Date(time + 13).toISOString() })}\n{`)
  const result = await reviewPerformanceHistory(snapshots, root)
  expect(result.incidents).toHaveLength(1)
  expect(result.skippedSnapshots).toBe(1)
  expect(result.patterns).toEqual([{ kind: 'settings', incidentCount: 1 }])
  expect(result.logCoverage['config-audit']).toBe('partial')
})

test('Given 尚无诊断目录 When 回顾卡顿 Then 返回空结果且不创建文件', async () => {
  const result = await reviewPerformanceHistory(snapshots, root)
  expect(result.incidents).toEqual([])
  expect(result.skippedSnapshots).toBe(0)
})

test('卡顿只关联附近的 Pi 活动，忽略超窗和未识别字段', async () => {
  await write('performance-diagnostics/performance-123.json', JSON.stringify({
    version: 1, capturedAt: time + 5000, main: [{ timestamp: time, delayMs: 300 }], renderer: [],
    pi: [{ timestamp: time, kind: 'pi-retry', secret: 'private' }, { timestamp: time - 5000, kind: 'pi-error' }, { timestamp: time, kind: 'invalid' }],
  }))
  const result = await reviewPerformanceHistory(snapshots, root)
  expect(result.incidents[0]?.stalls[0]?.activities).toEqual([{ timestamp: time, kind: 'pi-retry' }])
})
