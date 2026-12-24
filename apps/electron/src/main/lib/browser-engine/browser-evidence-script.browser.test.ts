import { afterAll, beforeAll, expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { chromium, type Browser, type Page } from '@playwright/test'
import { buildLocateQuoteExpression, buildSnapshotDomExpression } from './browser-controller'

const available = existsSync(chromium.executablePath())
const browserTest = available ? test : test.skip
let browser: Browser | undefined
let page: Page

beforeAll(async () => {
  if (!available) return
  browser = await chromium.launch({ headless: true, args: process.platform === 'darwin' ? ['--single-process', '--no-zygote'] : [] })
  page = await browser.newPage()
})
afterAll(async () => { await browser?.close() })

browserTest('Given 文字跨加粗节点且有隐藏副本 When 执行真实回跳 Then 只定位可见唯一文字', async () => {
  await page.setContent('<main><p>合计 <strong>100</strong> 元</p><p hidden>合计 <strong>100</strong> 元</p></main>')
  const located = await page.evaluate<boolean>(buildLocateQuoteExpression('合计 100'))
  expect(located).toBe(true)
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe('合计 100')
})

browserTest('Given 下拉框切换筛选但正文不变 When 计算快照指纹 Then 版本输入必须变化', async () => {
  await page.setContent('<select aria-label="月份"><option value="jan" selected>一月</option><option value="feb">二月</option></select><p>相同正文</p>')
  const expression = buildSnapshotDomExpression()
  const january = await page.evaluate<string>(expression)
  await page.selectOption('select', 'feb')
  const february = await page.evaluate<string>(expression)
  expect(JSON.parse(january).text).toBe(JSON.parse(february).text)
  expect(JSON.parse(january).fullHash).not.toBe(JSON.parse(february).fullHash)
})
