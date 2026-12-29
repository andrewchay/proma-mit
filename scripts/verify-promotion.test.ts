import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { regressions, validateBoots, selectReceipt, checkNames } from './verify-promotion'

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
  const load = (file: string) => readFileSync('docs/plans/gravitas-2/qa-ar/'+file+'.jsonl','utf8').trim().split('\n').map(line => JSON.parse(line))
  const baseline = load('AR28')
  const rows = load('AR14c-recheck')
  const script = "checks.push('owner-local-failure-evidence', restart ? 'draft-reopen' : 'workspace-workflows')"
  const verify = (pair: typeof rows, version = rows[0].version) =>
    validateBoots(pair,version,baseline,rows[0].hash,[script])
  verify(rows)
  expect(() => verify(rows.slice(0,1))).toThrow()
  expect(() => verify(rows,'old')).toThrow()
  expect(() => verify([...rows].reverse())).toThrow()
  expect(() => verify([rows[0], {...rows[1],hash:'0'.repeat(64)}])).toThrow()
  expect(() => verify(rows.map(r=>({...r,hash:'0'.repeat(64)})))).toThrow()
  expect(() => verify(rows.map(r=>({...r,checks:r.checks.slice(1)})))).toThrow()
  expect(() => verify(rows.map(r=>({...r,checks:r.checks.filter((n:string)=>n!=='owner-local-failure-evidence')})))).toThrow()
  expect(() => validateBoots(rows,rows[0].version,baseline,rows[0].hash,[script,script+"\nchecks.push('extra')"])).toThrow()
  expect(() => checkNames('checks.push(variable)',false)).toThrow()
})

test('候选缺包拒绝，复验后缀同样核对，文档说明独立检查',()=>{
  const path = 'docs/plans/gravitas-2/qa-ar/AR31b-recheck.jsonl'
  expect(selectReceipt(['docs/README.md'])).toBeUndefined()
  for (const p of [a,'bun.lock','package.json','packages/shared/package.json','docs/plans/gravitas-2/Gravitas-2.0-Migration.md']) {
    expect(() => selectReceipt([p])).toThrow()
  }
  expect(selectReceipt([a,path])).toBe(path)
  expect(() => selectReceipt([a,path,path])).toThrow()
})

test('工作区 workflow 导出路径也参与动态成环判定',()=>{
  const from = 'packages/shared/src/round.ts'
  const to = 'packages/shared/src/workflow-runtime.ts'
  const prior = new Map([[from,'export const ok=1'],[to,'import "./round"']])
  const graph = new Map(prior).set(from,'import("@gravitas/shared/workflow")')
  expect(regressions(graph,prior)).toHaveLength(1)
  expect(regressions(graph,graph)).toHaveLength(0)
  expect(regressions(graph,graph,{'./workflow':'./src/previous.ts'})).toHaveLength(1)
})
