import { afterAll, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import { chromium } from '@playwright/test'

const root = resolve(import.meta.dir, '../../../../../..')
const renderer = join(root, 'apps/electron/src/renderer')
const directory = mkdtempSync(join(tmpdir(), 'analysis-views-ui-'))
afterAll(() => rmSync(directory, { recursive: true, force: true }))
const browserTest = existsSync(chromium.executablePath()) ? test : test.skip

browserTest('Given已归档的分析报告 When切换视图 Then只按需呈现明细和证据', async () => {
  const entry = join(directory, 'entry.tsx')
  const output = join(directory, 'entry.js')
  writeFileSync(entry, `
import React from 'react'
import { createRoot } from 'react-dom/client'
import { AnalysisModuleView } from ${JSON.stringify(join(renderer, 'components/analysis/AnalysisModuleView.tsx'))}
let reads = 0
window.reportReads = () => reads
window.electronAPI = { analysis: { listReports: async () => {
  reads++
  return [{
    id: 'stored-report', type: 'time', title: '已归档的时间报告',
    period: { start: '2026-12-01', end: '2026-12-06' },
    createdAt: Date.UTC(2026, 11, 6),
    summary: '本期报告摘要', recommendations: ['留出集中工作时间'],
    sections: [{ id: 'counts', title: '分类统计', type: 'table', data: { focusMinutes: 60 }, insight: '集中工作时间增加' }],
  }]
} } }
createRoot(document.querySelector('#root')).render(<AnalysisModuleView />)
`)
  await build({
    entryPoints: [entry], outfile: output, bundle: true, platform: 'browser', format: 'iife',
    jsx: 'automatic', absWorkingDir: root, nodePaths: [join(root, 'node_modules')],
    alias: { '@': renderer }, define: { 'process.env.NODE_ENV': '"test"' }, logLevel: 'silent',
  })
  const browser = await chromium.launch({ headless: true, args: process.platform === 'darwin' ? ['--single-process', '--no-zygote'] : [] })
  try {
    const page = await browser.newPage()
    await page.setContent('<div id="root"></div>')
    await page.addScriptTag({ path: output })
    const mode = (name: string) => page.getByRole('group', { name: '报告视图' }).getByRole('button', { name, exact: true })
    await page.getByRole('heading', { name: '已归档的时间报告' }).waitFor()
    expect(await mode('概览').getAttribute('aria-pressed')).toBe('true')
    expect(await page.getByText('留出集中工作时间').isVisible()).toBe(true)
    expect(await page.getByText('集中工作时间增加').count()).toBe(0)
    await mode('明细').click()
    await page.getByText('集中工作时间增加').waitFor()
    expect(await mode('明细').getAttribute('aria-pressed')).toBe('true')
    await mode('证据').click()
    expect(await page.getByText('集中工作时间增加').count()).toBe(0)
    expect(await page.locator('pre').count()).toBe(0)
    await page.getByText('分类统计', { exact: true }).click()
    await page.locator('pre').filter({ hasText: '"focusMinutes": 60' }).waitFor()
    await mode('概览').click()
    expect(await page.getByText('本期报告摘要').isVisible()).toBe(true)
    expect(await page.evaluate(() => (window as unknown as { reportReads: () => number }).reportReads())).toBe(1)
  } finally {
    await browser.close()
  }
}, 20_000)
