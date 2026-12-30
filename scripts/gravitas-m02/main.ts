import { readReport, planPilot } from './plan'
import { scenarios } from './rehearse'
import type { Spec } from './plan'
import assert from 'node:assert/strict'
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const [report, specPath, output] = Bun.argv.slice(2)
assert(
  report &&
    specPath &&
    report.endsWith('.html') &&
    specPath.endsWith('.json') &&
    output,
  '需要 M01、试点清单、新建输出目录',
)
const spec: Spec = JSON.parse(readFileSync(specPath, 'utf8'))
const inv = readReport(readFileSync(report, 'utf8'), spec.sourceHash)
const plan = planPilot(inv, spec)
const results = scenarios(inv, plan)
console.log(results.length, '组对账通过，全部临时副本已回滚并清理。')
const compiled = await Bun.build({
  entrypoints: [join(import.meta.dir, 'view.ts')],
  target: 'browser',
  minify: true,
})
assert(compiled.success && compiled.outputs.length === 1, '预览页编译失败')
const bundle = await compiled.outputs[0]!.text()
const json = JSON.stringify({ plan, results }).replaceAll('<', '\\u003c')
const page = readFileSync(join(import.meta.dir, 'view.html'), 'utf8')
  .replace('__BUNDLE__', () => bundle)
  .replace('"__SNAPSHOT__"', () => json)
mkdirSync(output, { mode: 0o700 })
writeFileSync(join(output, 'Gravitas-M02.html'), page, {
  flag: 'wx',
  mode: 0o600,
})
writeFileSync(
  join(output, 'Gravitas-M02-receipts.json'),
  JSON.stringify(
    {
      scope: 'rehearsal-only',
      sourceHash: spec.sourceHash,
      plan: plan.fingerprint,
      results,
    },
    null,
    2,
  ),
  { flag: 'wx', mode: 0o600 },
)
