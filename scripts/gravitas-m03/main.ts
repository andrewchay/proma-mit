import assert from 'node:assert/strict'
import { lstatSync, realpathSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { readReport } from '../gravitas-m02/plan'
import type { Spec } from '../gravitas-m02/plan'
import { pilot } from './profile'
import { createLab, run, state } from './recovery'
import { check, publish } from './tree'

const [root, approved] = process.argv.slice(2)
assert(
  root && approved && /^[a-f0-9]{64}$/.test(approved),
  '需要离线报告目录和已确认的 M02 回执指纹',
)
const read = (rel: string) => readFileSync(join(root, rel), 'utf8')
const spec: Spec = JSON.parse(read('M02/pilot.json'))
const receipt = JSON.parse(read('M02/verified/Gravitas-M02-receipts.json'))
const inventory = readReport(
  read('M01/Gravitas-M01-2026-12-30.html'),
  spec.sourceHash,
)
const p = pilot(inventory, spec, approved)
assert(
  receipt.scope === 'rehearsal-only' &&
    receipt.sourceHash === spec.sourceHash &&
    receipt.plan === p.plan.fingerprint,
)
const reference = receipt.results.find(
  (r: { fingerprint: string }) => r.fingerprint === approved,
)
assert(reference)
assert.deepEqual(
  reference.ids,
  p.plan.batches.filter((b) => !b.excluded).map((b) => b.source),
)
const imported = [...p.changes.values()].filter((c) => c.legacy).length
assert.equal(imported, reference.imported)
assert.equal(p.changes.size - imported, reference.updated)
assert.deepEqual(reference.before, reference.restored)

// 发布前用 M02 回执独立核对基数，避免篡改统计后才发现偏差。
const current = [...inventory.current.values()]
const assigned = current.filter(r => r.projectId && inventory.projects.has(r.projectId)).length
const perProject = p.targets.map(id => current.filter(row => row.projectId === id).length)
assert.deepEqual(reference.before, {
  current: current.length, assigned, bindings: inventory.bindings.length,
  projects: inventory.projects.size, legacy: inventory.legacy.size, perProject,
})
assert.deepEqual(reference.after, {
  ...reference.before, current: current.length + imported, assigned: assigned + p.changes.size,
  bindings: inventory.bindings.length + p.additions.length,
  perProject: p.targets.map((id,i) => perProject[i]! + [...p.changes.values()].filter(c => c.project === id).length),
})

const output = realpathSync(join(root, 'M03'))
assert(!lstatSync(join(root, 'M03')).isSymbolicLink())
function openLab(name: string) {
  assert(/^m03-[a-zA-Z0-9]+$/.test(name))
  const path = join(output, name)
  assert.equal(realpathSync(path), path)
  assert(lstatSync(join(path, 'job.json')).isFile())
  const job = JSON.parse(readFileSync(join(path, 'job.json'), 'utf8'))
  assert(job.root === path && job.approved === approved)
  return job
}
// 仅接受本轮隔离实验目录名，不能传入现有应用的数据库路径。
const [, , , , command, name, action] = process.argv
if (command === '--prepare') {
  console.log(basename(createLab(output, p).root))
} else if (command === '--resume' || command === 'worker') {
  assert(
    name &&
      (action === 'apply' || action === 'rollback' || action === 'recover'),
  )
  const point =
    command === 'worker' ? JSON.parse(readFileSync(0, 'utf8')).point : undefined
  const result = run(openLab(name), p, action, (at) => {
    if (at === point) process.kill(process.pid, 'SIGKILL')
  })
  assert.deepEqual(
    result.counts,
    action === 'apply' ? reference.after : reference.before,
  )
  console.log(JSON.stringify(result))
} else {
  assert.equal(process.argv.length, 4)
  const job = createLab(output, p)
  console.log('lab', basename(job.root))
  const events = []
  function execute(action: 'apply' | 'rollback', point?: string) {
    const child = Bun.spawnSync(
      [
        process.execPath,
        import.meta.path,
        root!,
        approved!,
        'worker',
        basename(job.root),
        action,
      ],
      {
        stdin: Buffer.from(JSON.stringify({ point })),
        stdout: 'pipe',
        stderr: 'pipe',
      },
    )
    const s = state(job)
    const applied = ['applied', 'restoring'].includes(s.phase)
    const hash = applied ? s.after! : job.before
    check(join(job.root, s.active), hash)
    if (s.backup) check(join(job.root, s.backup), job.before)
    if (point) {
      assert.equal(child.signalCode, 'SIGKILL', child.stderr.toString())
    } else {
      assert(child.success, child.stderr.toString())
      const output = JSON.parse(child.stdout.toString())
      assert.equal(output.phase, action === 'apply' ? 'applied' : 'restored')
      assert.deepEqual(
        output.counts,
        applied ? reference.after : reference.before,
      )
      assert.equal(output.hash, hash)
    }
    console.log(action, point ?? 'ok', s.phase)
    return { action, point: point ?? 'complete', phase: s.phase, hash }
  }
  for (const point of [
    'backup-copy',
    'transaction',
    'sql',
    'payload',
    'index',
    'ready',
    'applied',
  ])
    events.push(execute('apply', point))
  const applied = state(job)
  events.push(execute('apply'), execute('apply'))
  assert.deepEqual(state(job), applied)
  for (const point of ['restore-copy', 'restored'])
    events.push(execute('rollback', point))
  const restored = state(job)
  events.push(execute('rollback'), execute('rollback'))
  assert.deepEqual(state(job), restored)
  const entries = check(join(job.root, restored.active), job.before)
  const backup = check(join(job.root, restored.backup!), job.before)
  assert.deepEqual(entries, backup)
  const report = {
    scope: 'isolated-metadata-and-synthetic-files-only',
    approved,
    held: p.held,
    kept: p.kept,
    imported,
    updated: reference.updated,
    before: reference.before,
    after: reference.after,
    restored: reference.restored,
    files: entries.filter((e) => e.hash !== null).length,
    dirs: entries.filter((e) => e.hash === null).length,
    bytes: entries.reduce((sum, e) => sum + e.bytes, 0),
    initialHash: job.before,
    appliedHash: applied.after,
    restoredHash: events.at(-1)!.hash,
    events,
  }
  publish(join(job.root, 'Gravitas-M03-receipt.json'), report)
  console.log(job.root, report.files, report.held, report.kept)
}
