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

browserTest('Given冻结汇率样例 When两侧在浏览器配对和留出复跑 Then记录误收、返工、采用及回滚', async () => {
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
    expect(result.eligible).toBe(true)
    expect(result.outcomes?.baseline).toMatchObject({ cases: 2, firstPass: 1, verifiedDelivered: 1, reworkRounds: 0, falseAcceptances: 1 })
    expect(result.outcomes?.candidate).toMatchObject({ cases: 2, firstPass: 1, verifiedDelivered: 2, reworkRounds: 1, falseAcceptances: 0 })
    expect(result.outcomes?.heldOutCandidate).toMatchObject({ verifiedDelivered: 2, falseAcceptances: 0, costUsdPerVerifiedDelivery: 0 })
    expect(replay.ownerAdoptedBrowserPreflight(project.id)).toBe('')
    replay.decideOwnerReworkReplay(project.id, result.id, 'adopted')
    store.closeProjectDb()
    await store.initProjectDb()
    expect(replay.ownerAdoptedBrowserPreflight(project.id)).toContain('页面成功加载只证明能打开')
    replay.decideOwnerReworkReplay(project.id, result.id, 'rolled_back')
    expect(replay.ownerAdoptedBrowserPreflight(project.id)).toBe('')
    expect(replay.listOwnerReworkReplays(project.id)[0]?.decision).toBe('rolled_back')
    console.info('[Owner复跑验收]', JSON.stringify(result.outcomes))
  } finally { store.closeProjectDb(); await browser.close(); rmSync(directory, { recursive: true, force: true }) }
}, 30_000)
