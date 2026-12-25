import { expect, test } from 'bun:test'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import { chromium } from '@playwright/test'

const browserTest = existsSync(chromium.executablePath()) ? test : test.skip

browserTest('Given 手动扫描在途 When 用户按暂停 Then 不保存未提交的输入且迟到结果不显示成功', async () => {
  const root = resolve(import.meta.dir, '../../../../../..')
  const renderer = join(root, 'apps/electron/src/renderer')
  const dir = mkdtempSync(join(tmpdir(), 'watch-ui-'))
  const browser = await chromium.launch({ headless: true, args: process.platform === 'darwin' ? ['--single-process', '--no-zygote'] : [] })
  try {
    const outfile = join(dir, 'entry.js')
    await build({
      loader: { '.mp3': 'empty', '.png': 'dataurl', '.svg': 'empty', '.css': 'empty', '.woff2': 'empty', '.wav': 'empty' },
      bundle: true, platform: 'browser', format: 'iife', jsx: 'automatic', absWorkingDir: root,
      alias: { '@': renderer }, outfile, define: { 'process.env.NODE_ENV': '"test"' }, logLevel: 'silent',
      stdin: { loader: 'tsx', resolveDir: renderer, contents: `
        import {createRoot} from 'react-dom/client'
        import {ProjectWebWatchPanel} from './components/projects/ProjectView'
        let enabled = true
        window.electronAPI = {paa:{project:{
          getWebWatch: async () => ({projectId:'p',enabled,topics:['初始主题'],localTime:'09:00'}),
          listWebWatchRuns:async()=>[],getWebObservationQuality:async()=>null,
          runWebWatch:()=>new Promise(resolve=>{window.release=resolve}),
          saveWebWatch:async input=>{window.request=input; enabled=false}
        }}}
        createRoot(document.getElementById('root')).render(<ProjectWebWatchPanel projectId="p" projectTitle="项目" projectDescription=""/>)
      ` },
    })
    const page = await browser.newPage()
    page.setDefaultTimeout(5000)
    await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' }))
    await page.goto('http://localhost/')
    await page.addScriptTag({ path: outfile })
    const field = page.getByLabel(/扫描主题/)
    await page.waitForFunction(() => document.querySelector('textarea')?.value === '初始主题')
    await field.fill('未保存主题')
    await page.getByRole('button', { name: '立即扫描' }).click()
    await page.getByRole('button', { name: '暂停扫描' }).click()
    await page.getByText(/已暂停。/).waitFor()
    expect(await page.evaluate<unknown>('window.request')).toEqual({ projectId: 'p', pauseOnly: true })
    await page.evaluate("window.release({ status:'skipped', skipReason:'config_changed' })")
    await page.getByText('扫描设置已变化，旧结果已忽略').waitFor()
    expect(await field.inputValue()).toBe('未保存主题')
    expect(await page.getByRole('checkbox', { name: '每天自动扫描' }).isChecked()).toBe(false)
  } finally {
    await browser.close()
    rmSync(dir, { recursive: true, force: true })
  }
}, 20000)
