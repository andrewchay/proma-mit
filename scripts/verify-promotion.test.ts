import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { regressions, validateBoots } from './verify-promotion'

const a = 'apps/electron/src/renderer/a.ts'
const b = 'apps/electron/src/renderer/sub/b.ts'
const old = new Map([[a, 'import "./sub/b"'],[b,'export const ok = 1']])

test('增量依赖检查保留历史环并拒绝新增的静态与动态环', () => {
  for (const source of ['import "@/a"', 'import("../a.js")', 'require("../a")']) {
    const changed = new Map(old).set(b,source)
    expect(regressions(changed,old)).toEqual([expect.stringContaining('新增循环')])
    expect(regressions(changed,changed)).toEqual([])
  }
  expect(regressions(new Map(old).set(b,'import type { X } from "../a"'),old)).toEqual([])
  expect(regressions(old,new Map([[b,undefined]]))).toEqual([])
})

test('新增空捕获、类型屏蔽和独占用例不能通过', () => {
  for (const source of ['try {} catch {}', '// @ts-ignore', 'test.only("x", () => {})']) {
    expect(regressions(new Map(old).set(a,source),old)).toHaveLength(1)
    expect(regressions(new Map([[a,source]]),new Map([[a,source]]))).toEqual([])
  }
})

test('同一隔离包必须有两次完整且顺序正确的回执', () => {
  const load = () => readFileSync('docs/plans/gravitas-2/qa-ar/AR28.jsonl','utf8').trim().split('\n').map(line => JSON.parse(line))
  const rows = load()
  const version = rows[0].version
  validateBoots(rows,version)
  expect(() => validateBoots(rows.slice(0,1),version)).toThrow()
  expect(() => validateBoots(rows,'old')).toThrow()
  expect(() => validateBoots(load().reverse(),version)).toThrow()
  const wrong = load()
  wrong[1].hash = '0'.repeat(64)
  expect(() => validateBoots(wrong,version)).toThrow()
  rows[1].checks.shift()
  expect(() => validateBoots(rows,version)).toThrow()
})
