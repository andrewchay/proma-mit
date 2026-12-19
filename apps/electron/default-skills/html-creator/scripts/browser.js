import { createRequire } from 'node:module'
import { resolve } from 'node:path'

// 已安装的 Skill 可使用调用项目中的 playwright-core。仅运行可信的单文件成品。
export async function checkBrowser(html, options={}) {
  const snapshots = {}
  const require = createRequire(resolve('package.json'))
  const { chromium } = require('playwright-core')
  const browser = await chromium.launch({ chromiumSandbox: true })
  const issues = new Set()
  try {
    for (const javaScriptEnabled of [false, true]) {
      const page = await browser.newPage({ javaScriptEnabled, offline: true, serviceWorkers: 'block' })
      const label = javaScriptEnabled ? '完整页' : '禁脚本'
      page.on('pageerror', error => issues.add(label + ' 脚本异常 ' + error.message))
      page.on('requestfailed', req => issues.add(label + ' 资源未加载 ' + req.resourceType()))
      await page.route('https://preview.invalid/', route => route.fulfill({contentType:'text/html',body:html}))
      await page.goto('https://preview.invalid/', { timeout: 10000 })
      for (const width of [1440,1280,768,720,390,375]) {
        await page.setViewportSize({ width, height: width >= 1280 ? 810 : 844 })
        const errors = await page.evaluate(async () => {
          await document.fonts.ready
          await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))
          const result = []
          if (document.documentElement.scrollWidth > innerWidth + 1) result.push('页面横向溢出')
          if (!document.body.innerText.trim()) result.push('正文为空')
          for (const el of document.querySelectorAll('img,canvas,svg')) {
            if (!el.getClientRects().length) continue
            if (el instanceof HTMLImageElement && !el.naturalWidth) result.push('图片未加载')
            if (el.parentElement.closest('article') && el.getBoundingClientRect().right>el.closest('article').getBoundingClientRect().right+1) result.push('图形超出容器')
            if (!el.getBoundingClientRect().width || !el.getBoundingClientRect().height) result.push(el.localName + ' 尺寸为零')
          }
          return result
        })
        if (options.baseline || options.compare) {
          const bytes = await page.screenshot({ fullPage:true, animations:'disabled' })
          snapshots[label+'-'+width] = new Bun.CryptoHasher('sha256').update(bytes).digest('hex')
        }
        for (const error of errors) issues.add(label + ' ' + width + 'px ' + error)
      }
      if (javaScriptEnabled) {
        await page.setViewportSize({ width: 1440, height: 810 })
        await checkControls(page, issues)
        if (await page.locator('[data-page]').count()) await checkWorkspace(page, issues)
      } else {
        await page.emulateMedia({ media: 'print' })
        const pdf = await page.pdf({ format: 'A4', preferCSSPageSize: true })
        if (!pdf.length) issues.add('打印输出为空')
      }
      await page.close()
    }
    if (!issues.size && options.compare) {
      const expected=await Bun.file(options.compare).json()
      for (const key of new Set([...Object.keys(expected),...Object.keys(snapshots)])) {
        if (expected[key]!==snapshots[key]) issues.add(key+'px 视觉基准不一致')
      }
    }
    if (!issues.size && options.baseline) {
      const {writeFile}=await import('node:fs/promises')
      await writeFile(options.baseline,JSON.stringify(snapshots,null,2),{flag:'wx'})
    }
    return [...issues]
  } finally {
    await browser.close()
  }
}

// 只触发模板约定的本地交互，禁止盲点任意链接或提交按钮。
async function checkControls(page, issues) {
  for (const input of await page.locator('[data-check-output]').all()) {
    const id = await input.getAttribute('data-check-output')
    const read = () => page.evaluate(key => document.getElementById(key)?.textContent, id)
    const before = await read()
    await input.press('End', { timeout: 2000 })
    const end = await read()
    await input.press('Home', { timeout: 2000 })
    if (!before || end === await read()) issues.add('控件未更新 ' + id)
  }
  const search = page.locator('input[data-filter-rows]')
  if (await search.count()) {
    const rows = page.locator('tbody tr:visible')
    const count = await rows.count()
    await search.fill('___html_creator_no_match___', { timeout: 2000 })
    if (await rows.count()) issues.add('筛选未隐藏无关行')
    await search.fill('', { timeout: 2000 })
    if (!count || await rows.count() !== count) issues.add('清空筛选未恢复')
  }
  const next = page.locator('[data-next]')
  if (await next.count()) {
    const slides = page.locator('[data-slide]')
    const only = async i => await slides.nth(i).isVisible() && await page.locator('[data-slide]:visible').count() === 1
    if (!await only(0)) issues.add('首屏页数异常')
    await next.click({ timeout: 2000 })
    if (!await only(1)) issues.add('翻页失败')
    await page.locator('[data-prev]').click({ timeout: 2000 })
    if (!await only(0)) issues.add('返回失败')
  }
}

async function checkWorkspace(page, issues) {
  page.setDefaultTimeout(3000)
  for (const go of await page.locator('[data-go]').all()) {
    await go.click()
    if (!await page.locator('body.document').count() && await page.locator('[data-page]:visible').count()!==1) issues.add('视图切换失败')
    const filter=page.locator('[data-filter]').last()
    await filter.click()
    const group=await filter.getAttribute('data-filter')
    const index=await go.getAttribute('data-go')
    const scope=page.locator('[data-page="'+index+'"]:visible [data-scope]:visible')
    if (await scope.getAttribute('data-scope')!==group) issues.add('分类未联动')
    const range=scope.locator('[data-range]')
    if (await range.count()) {
      await range.locator('select').last().selectOption('0')
      const first=Number((await range.getAttribute('data-values')).split(',')[0])
      const result=await range.locator('output').textContent()
      if (result!==first.toLocaleString('zh-CN')+await range.getAttribute('data-unit')) issues.add('区间读数有误')
    }
    const pick=scope.locator('button[data-pick]').first()
    if (await pick.count()) {
      await pick.click()
      const id=await pick.getAttribute('data-pick')
      if (!await page.locator('dialog[open] [data-detail="'+id+'"]:visible').count()) issues.add('详情与选项不符')
      await page.keyboard.press('Escape')
      await page.reload()
      if (await scope.getAttribute('data-scope')!==group) issues.add('刷新后分类丢失')
    }
    await page.locator('[data-filter]').first().click()
  }
}
