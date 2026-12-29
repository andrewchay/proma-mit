import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

test('E12 两个实物包交替打开同一数据副本，保留新版数据和唯一派发', () => {
  const file = join(import.meta.dir, '../../docs/plans/gravitas-2/qa-ar/E12-roundtrip.json')
  const { sources, events } = JSON.parse(readFileSync(file, 'utf8'))
  expect(new Set(sources).size).toBe(2)
  expect(events).toHaveLength(4)
  expect(events[0].version.localeCompare(events[1].version, 'en', { numeric: true })).toBeLessThan(0)
  expect(events[0].hash).not.toBe(events[1].hash)
  for (const [phase, row] of events.entries()) {
    const pkg = events[phase % 2]
    expect(row.hash).toMatch(/^[a-f0-9]{64}$/)
    expect(row.identity).toMatch(/^[a-f0-9]{64}$/)
    expect(row).toMatchObject({
      phase, hash: pkg.hash, version: pkg.version, electron: pkg.electron,
      identity: events[0].identity, work: 1, dispatches: 1,
      messages: phase ? 2 : 1, tasks: phase ? 2 : 1, reconciliation: phase > 0,
    })
  }
})
