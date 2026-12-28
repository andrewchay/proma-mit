import { afterAll, expect, mock, test } from 'bun:test'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { buildSync } from 'esbuild'
import { buildElectronMock } from './testing/electron-mock'

const root = mkdtempSync(join(tmpdir(), 'owner-q17-'))
const previous = process.env.PROMA_TEST_CONFIG_DIR
process.env.PROMA_TEST_CONFIG_DIR = root
mock.module('electron', () => buildElectronMock())
mock.module('./agent-service', () => ({ isAgentSessionActive: () => false }))
const store = await import('./project-sqlite-store')
const { createOwnerExecutionFixture } = await import('./testing/owner-execution-fixture')
const { stopAgentEmployeeHeartbeat } = await import('./agent-employee-service')
afterAll(() => {
  stopAgentEmployeeHeartbeat()
  store.closeProjectDb()
  if (previous === undefined) delete process.env.PROMA_TEST_CONFIG_DIR
  else process.env.PROMA_TEST_CONFIG_DIR = previous
  rmSync(root, { recursive: true, force: true })
})

const node = execFileSync('node', ['-p', 'process.execPath'], { encoding: 'utf8' }).trim()
const env = { ...process.env, NODE_PATH: join(import.meta.dir, '../../../../../node_modules') }
const entry = join(root, 'child.cjs')
const receiver = join(root, 'receiver.log')
function calls() {
  return existsSync(receiver) ? readFileSync(receiver, 'utf8').trim().split('\n') : []
}
async function killAt(stage: string, input: string) {
  const child = spawn(node, [entry, stage, input, receiver], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  let transcript = ''
  const exited = new Promise((resolve, reject) => {
    child.once('exit', (_code, signal) => resolve(signal))
    child.once('error', reject)
  })
  child.stderr.on('data', chunk => { transcript += chunk })
  let ready = false
  child.stdout.on('data', chunk => {
    transcript += chunk
    if (transcript.includes('READY ' + stage + '\n')) {
      ready = true
      child.kill('SIGKILL')
    }
  })
  const timeout = setTimeout(() => child.kill('SIGKILL'), 15000)
  try {
    const signal = await exited
    if (!ready) throw Error(stage + ' 未到达窗口 ' + transcript.slice(-1600))
    expect(signal).toBe('SIGKILL')
  } finally { clearTimeout(timeout) }
}
function invoke(file: string, stage: string, input: string) {
  return execFileSync(node, [file, stage, input, receiver], { env, timeout: 20_000, encoding: 'utf8' })
}

test.skipIf(process.platform === 'win32')('Q17 原生 SQLite 强杀后独立对账，去掉交接保护时接收方必须检出重发', async () => {
  buildSync({ entryPoints: [join(import.meta.dir, 'testing/owner-dispatch-child.ts')], outfile: entry,
    bundle: true, platform: 'node', format: 'cjs', target: 'node24',
    external: ['better-sqlite3', 'electron', 'original-fs', 'fsevents', 'playwright-core', 'chromium-bidi/lib/cjs/bidiMapper/BidiMapper', 'chromium-bidi/lib/cjs/cdp/CdpConnection'] })
  const mutant = join(root, 'without-dedup.cjs')
  const source = readFileSync(entry, 'utf8')
  const guard = ' AND handoff_intent_at IS NULL AND claimed_at<=?'
  expect(source.split(guard)).toHaveLength(2)
  writeFileSync(mutant, source.replace(guard, ' AND claimed_at<=?'))
  const cases = ['reserved', 'queued', 'claimed', 'intent', 'sent', 'receipt-pending', 'receipt', 'duplicate', 'mutant']
  await store.initProjectDb()
  const requests = cases.map(() => {
    const f = createOwnerExecutionFixture(undefined, 'autonomous')
    return JSON.stringify({ subject: f.subject, input: { grantId: f.grant.grantId, taskId: f.task.id,
      role: 'executor', reworkOrdinal: 0, expectedRevalidationRevision: f.record.revision } })
  })
  // 关闭 Bun 测试库前，让目标保存时已排入的文件观察检查完成。
  await import('./project-file-change-observations')
  await new Promise<void>(resolve => setImmediate(resolve))
  store.closeProjectDb()
  for (const [i, stage] of cases.entries()) {
    const request = requests[i]!
    const offset = calls().length
    if (stage === 'duplicate' || stage === 'mutant') {
      invoke(stage === 'duplicate' ? entry : mutant, 'duplicate', request)
      const seen = calls().slice(offset)
      expect(seen).toHaveLength(stage === 'duplicate' ? 1 : 2)
      expect(new Set(seen).size).toBe(1)
      console.log('Q17', stage, 'received', seen.length)
      continue
    }
    await killAt(stage, request)
    const output = invoke(entry, 'recover', request)
    const result = JSON.parse(output.split('RESULT ')[1]!.trim())
    const { after, before, usage, recovery } = result
    expect(before).toHaveLength(stage === 'reserved' ? 0 : 1)
    expect(after).toHaveLength(1)
    const row = after[0]
    if (before.length) expect(row.id).toBe(before[0].id)
    expect(row.reserved_cost_micros).toBeGreaterThan(0)
    expect(row.actual_cost_micros).toBeNull()
    expect(usage).toEqual({ runReservations: 1, committedCostMicros: row.reserved_cost_micros })
    if (stage === 'reserved' || stage === 'queued') {
      expect(row).toMatchObject({ state: 'queued', status: 'queued' })
    } else {
      expect(row).toMatchObject({ state: 'needs_reconcile', status: 'stale', grantState: 'paused' })
      expect(recovery.startBoundary).toBe(stage === 'claimed' ? 'claim_only' : stage === 'receipt' ? 'started_proven' : 'handoff_intent')
    }
    expect(calls().slice(offset)).toEqual(['sent', 'receipt-pending', 'receipt'].includes(stage) ? [row.id] : [])
    console.log('Q17', stage, row.state, recovery?.startBoundary, calls().length - offset)
  }
}, 120_000)
