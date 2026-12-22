import { expect, mock, test } from 'bun:test'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium } from '@playwright/test'
import { buildElectronMock } from './testing/electron-mock'
import type { OwnerRuntimeBrowserRunInput } from './owner-runtime-browser-verifier'

mock.module('electron', () => buildElectronMock())
const directory = mkdtempSync(join(tmpdir(), 'owner-replay-test-'))
process.env.PROMA_TEST_CONFIG_DIR = directory
const store = await import('./project-sqlite-store')
const replay = await import('./project-owner-rework-replay')
const { browserCaseStepsScript } = await import('./owner-runtime-browser-case')
const browserTest = existsSync(chromium.executablePath()) ? test : test.skip

browserTest('Given冻结汇率样例 When两侧在浏览器配对和留出复跑 Then记录误收、返工、阻止采纳及历史回滚', async () => {
  const browser = await chromium.launch({ headless: true, args: process.platform === 'darwin' ? ['--single-process', '--no-zygote'] : [] })
  await store.initProjectDb()
  const project = store.createProject({ title: '汇率兑换器', description: '' })
  const page = await browser.newPage()
  const run = async (input: Parameters<typeof import('./owner-runtime-browser-verifier').runOwnerRuntimeBrowserAssertions>[0]) => {
    const start = performance.now()
    const url = pathToFileURL(join(input.workspaceRoot, input.relativePath)).href
    try {
      await page.route('**/*', route => route.request().url() === url ? route.continue() : route.abort())
      await page.goto(url)
      const checks = []
      for (const template of input.templates as OwnerRuntimeBrowserRunInput['templates']) {
        const script = template.browserCase
          ? browserCaseStepsScript(template.browserCase.steps.filter((step): step is Exclude<typeof step, ['reload', 'failure']> => step[0] !== 'reload'))
          : template.script
        const result = await page.evaluate(script) as { passed: boolean; detail: string }
        checks.push({ id: template.id, title: template.title, status: result.passed ? 'passed' as const : 'failed' as const, detail: result.detail })
      }
      return { relativePath: input.relativePath, checks, durationMs: performance.now() - start, timedOut: false }
    } finally { await page.unroute('**/*') }
  }
  try {
    const result = await replay.runOwnerReworkReplay(project.id, run)
    expect(result.syntheticPassed).toBe(true)
    expect(result.eligible).toBe(false)
    expect(result.outcomes?.baseline).toMatchObject({ cases: 2, firstPass: 1, verifiedDelivered: 1, reworkRounds: 0, falseAcceptances: 1 })
    expect(result.outcomes?.candidate).toMatchObject({ cases: 2, firstPass: 1, verifiedDelivered: 2, reworkRounds: 1, falseAcceptances: 0 })
    expect(result.outcomes?.heldOutCandidate).toMatchObject({ verifiedDelivered: 2, falseAcceptances: 0, costUsdPerVerifiedDelivery: 0 })
    expect(() => replay.decideOwnerReworkReplay(project.id, result.id, 'adopted')).toThrow('合成样例')
    // 旧版本已采纳的记录仍可撤回。
    store.getProjectDb().prepare('INSERT INTO project_owner_rework_evaluation_decisions(evaluation_id,project_id,decision,created_at) VALUES (?,?,?,?)')
      .run(result.id, project.id, 'adopted', Date.now())
    const db = store.getProjectDb()
    db.transaction(() => {
      for (let i = 1; i <= 12; i++) {
        const row = { id: `later-${i}`, createdAt: result.createdAt + i, benchmarkHash: result.benchmarkHash, status: 'interrupted' }
        db.prepare("INSERT INTO project_owner_rework_evaluations(id,project_id,state,created_at,payload) VALUES (?,?,'interrupted',?,?)")
          .run(row.id, project.id, row.createdAt, JSON.stringify(row))
      }
    })()
    store.closeProjectDb()
    await store.initProjectDb()
    expect(replay.listOwnerReworkReplays(project.id).find(row => row.id === result.id)).toMatchObject({ eligible: false, rollbackAvailable: true })
    replay.decideOwnerReworkReplay(project.id, result.id, 'rolled_back')
    expect(replay.listOwnerReworkReplays(project.id).some(row => row.rollbackAvailable)).toBe(false)
    expect(store.getProjectDb().prepare('SELECT decision FROM project_owner_rework_evaluation_decisions WHERE evaluation_id=? ORDER BY rowid DESC LIMIT 1').get(result.id))
      .toEqual({ decision: 'rolled_back' })
    console.info('[Owner复跑验收]', JSON.stringify(result.outcomes))
  } finally { store.closeProjectDb(); await browser.close(); rmSync(directory, { recursive: true, force: true }) }
}, 30_000)

test('Given 相同输入第二轮才出现留出误收 When 申请采纳 Then 保留两轮结果且禁止应用', async () => {
  const temp = mkdtempSync(join(tmpdir(), 'owner-replay-repeat-'))
  process.env.PROMA_TEST_CONFIG_DIR = temp
  await store.initProjectDb()
  const project = store.createProject({ title: '留出试验', description: '' })
  let seen = 0
  const run: typeof import('./owner-runtime-browser-verifier').runOwnerRuntimeBrowserAssertions = async input => {
    const candidate = input.templates!.length === 2
    const wrong = input.relativePath === 'wrong-exchange-rate-first.html'
    if (candidate && wrong) seen++
    return { relativePath: input.relativePath, durationMs: 5, timedOut: false,
      checks: input.templates!.map((template, i) => ({
        id: template.id, title: template.title, detail: '模拟断言',
        status: i === 1 && (input.relativePath === 'homepage-only-first.html' || (wrong && seen === 1)) ? 'failed' as const : 'passed' as const,
      })) }
  }
  try {
    const result = await replay.runOwnerReworkReplay(project.id, run)
    expect(result.rounds).toHaveLength(2)
    expect(result.rounds?.map(round => round.heldOutCandidate.falseAcceptances)).toEqual([0, 1])
    expect(result.rounds?.map(round => round.heldOutPairing)).toEqual([
      { improved: 1, regressed: 0, unchanged: 1 },
      { improved: 0, regressed: 0, unchanged: 2 },
    ])
    expect(result.syntheticPassed).toBe(false)
    expect(result.eligible).toBe(false)
    expect(() => replay.decideOwnerReworkReplay(project.id, result.id, 'adopted')).toThrow('合成样例')
  } finally {
    store.closeProjectDb()
    process.env.PROMA_TEST_CONFIG_DIR = directory
    rmSync(temp, { recursive: true, force: true })
  }
})
