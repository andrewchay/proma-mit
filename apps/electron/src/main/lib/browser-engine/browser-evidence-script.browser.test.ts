import { afterAll, beforeAll, expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { chromium, type Browser, type Page } from '@playwright/test'
import { regionPicker } from './browser-region-picker'
import { buildRoomFilterEpochExpression, buildRoomFilterExpression, buildLocateQuoteExpression, buildSnapshotDomExpression } from './browser-controller'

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
  expect(JSON.parse(await page.evaluate<string>(buildSnapshotDomExpression(true))).selection).toBe('合计 100')
  expect(JSON.parse(await page.evaluate<string>(buildSnapshotDomExpression())).selection).toBe('')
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

browserTest('CSS 隐藏的父容器内有相同文字时只选择可见证据', async () => {
  await page.setContent('<p>合计 <b>200</b></p><div style="display:none"><p>合计 <b>200</b></p></div>')
  expect(await page.evaluate<boolean>(buildLocateQuoteExpression('合计 200'))).toBe(true)
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe('合计 200')
})

browserTest('多选框的首项不变，增选下一项也须更新快照', async () => {
  await page.setContent('<select multiple><option selected>A</option><option>B</option></select>')
  const expression = buildSnapshotDomExpression()
  const before = JSON.parse(await page.evaluate<string>(expression))
  await page.selectOption('select', ['A', 'B'])
  expect(JSON.parse(await page.evaluate<string>(expression)).fullHash).not.toBe(before.fullHash)
})

browserTest('框选只读取框内可见正文，排除框外及输入框，取消清理遮罩', async () => {
  await page.setContent('<p style="margin:20px">指定金额</p><input value="表单秘密"><div style="opacity:0"><span>透明副本</span></div><div style="margin-top:150px">其他正文</div>')
  const value = page.evaluate<string>(regionPicker)
  await page.locator('div[style*="crosshair"]').waitFor()
  await page.mouse.move(5, 5)
  await page.mouse.down()
  await page.mouse.move(250, 120)
  await page.mouse.up()
  expect(await value).toBe('指定金额')
  const cancelled = page.evaluate<string>(regionPicker)
  await page.locator('div[style*="crosshair"]').waitFor()
  await page.keyboard.press('Escape')
  expect(await cancelled).toBe('')
  expect(await page.locator('div[style*="crosshair"]').count()).toBe(0)
})

// G47 逐页复核定位及版本，模型回答正确率须另测。
const normal = [
  ['N1 正文口径', '<article>月留存 43/67</article>', '月留存 43/67'],
  ['N2 加粗单位', '<p>收入 <b>389</b> 元</p>', '收入 389 元'],
  ['N3 表格', '<table><tr><td>十一月</td><td>68.0%</td></tr></table>', '68.0%'],
  ['N4 列表', '<ol><li>样本 75 人</li><li>完成 51 人</li></ol>', '完成 51 人'],
  ['N5 负数', '<main>较昨日 −3.8 个百分点</main>', '−3.8 个百分点'],
  ['N6 标签内换行', '<pre>合计\n120 件</pre>', '合计\n120 件'],
  ['N7 实体', '<div>R&amp;D 占比 10%</div>', 'R&D 占比 10%'],
  ['N8 Unicode', '<p>🌊 海蓝周期 7 天</p>', '🌊 海蓝周期 7 天'],
] as const
for (const [name, markup, quote] of normal) {
  browserTest('G47 ' + name + ' 只选中原文', async () => {
    await page.setContent(markup)
    const before = JSON.parse(await page.evaluate<string>(buildSnapshotDomExpression()))
    expect(before.text).toContain(quote)
    expect(await page.evaluate<boolean | 'changed'>(buildLocateQuoteExpression(quote, before))).toBe(true)
    expect(await page.evaluate(() => window.getSelection()?.toString())).toBe(quote)
  })
}

const changes = [
  ['D1 同 URL 改分母', 'document.querySelector("i").textContent="75"'],
  ['D2 单选日期', 'document.querySelector("select").selectedIndex=1'],
  ['D3 多选新增', 'document.querySelector("select[multiple]").options[1].selected=true'],
  ['D4 勾选口径', 'document.querySelector("input").checked=true'],
  ['D5 标题换版', 'document.title="新口径"'],
  ['D6 追加行', 'document.body.append("新增 8 人")'],
  ['D7 重排', 'document.body.prepend(document.querySelector("i"))'],
  ['D8 截断点外变更', 'document.querySelector("footer").append("变更")'],
] as const
for (const [name, change] of changes) {
  browserTest('G47 ' + name + ' 核版后至高亮前变化也须拒绝', async () => {
    await page.setContent('<title>原口径</title><p>完成 43 人</p><i>67</i><select><option>A</option><option>B</option></select><select multiple><option selected>A</option><option>B</option></select><input type="checkbox"><footer>' + 'x'.repeat(16001) + '</footer>')
    const before = JSON.parse(await page.evaluate<string>(buildSnapshotDomExpression()))
    await page.evaluate(change)
    expect(await page.evaluate<boolean | 'changed'>(buildLocateQuoteExpression('完成 43 人', before))).toBe('changed')
    expect(await page.evaluate(() => window.getSelection()?.toString())).toBe('')
  })
}

const unavailable = [
  ['M1 缺失', '<p>没有金额</p>'],
  ['M2 重复', '<p>389 元</p><p>389 元</p>'],
  ['M3 隐藏祖先', '<div hidden><b>389 元</b></div>'],
  ['M4 透明祖先', '<div style="opacity:0"><b>389 元</b></div>'],
  ['M5 非展示脚本', '<script type="application/json">"389 元"</script>'],
  ['M6 编辑区', '<div contenteditable="true">389 元</div>'],
  ['M7 拼接不同行', '<div>389 </div><p>元</p>'],
  ['M8 不可见子树', '<div aria-hidden="true"><span>389 元</span></div>'],
] as const
for (const [name, markup] of unavailable) {
  browserTest('G47 ' + name + ' 不产生证据高亮', async () => {
    await page.setContent(markup)
    expect(await page.evaluate<boolean | 'changed'>(buildLocateQuoteExpression('389 元'))).toBe(false)
    expect(await page.evaluate(() => window.getSelection()?.toString())).toBe('')
  })
}

browserTest('已批准同版月份仅切换一次，换页或登录表单不得派发', async () => {
  const select = '<select aria-label="月份"><option>十月</option><option>十一月</option></select>'
  await page.setContent(select + '<p>看板</p>')
  const capture = async () => ({
    ...JSON.parse(await page.evaluate<string>(buildSnapshotDomExpression())),
    filterEpoch:await page.evaluate<string>(buildRoomFilterEpochExpression()),
  })
  const before = await capture()
  expect(before.labels).toEqual(['月份：十月'])
  const expression = buildRoomFilterExpression(before, '月份', '十一月')
  expect(await page.evaluate<string>(expression)).toBe('verified')
  expect((await capture()).labels).toEqual(['月份：十一月'])
  expect(await page.evaluate<string>(expression)).toBe('cancelled')
  await page.locator('select').selectOption({label:'十月'})
  expect((await capture()).fullHash).toBe(before.fullHash)
  expect(await page.evaluate<string>(expression)).toBe('cancelled')
  const restored = await capture()
  await page.locator('select').selectOption({label:'十一月'})
  await page.locator('select').selectOption({label:'十月'})
  expect(await page.evaluate<string>(buildRoomFilterExpression(restored,'月份','十一月'))).toBe('cancelled')
  expect(await page.locator('select').inputValue()).toBe('十月')
  await page.setContent(select + '<p>另一页</p>')
  expect(await page.evaluate<string>(expression)).toBe('cancelled')
  for (const html of ['<form>'+select+'</form>', select+'<input type="password">', select+select]) {
    await page.setContent(html)
    expect(await page.evaluate<string>(buildRoomFilterExpression(await capture(), '月份', '十一月'))).toBe('cancelled')
  }
})

browserTest('地区、渠道和分类仅在可见可操作的原生选择框中切换',async()=>{
  for (const label of ['地区','渠道','分类','Region','Category','Channel']) {
    for (const attr of ['','inert','hidden']) {
      await page.setContent('<div '+attr+'><select aria-label="'+label+'"><option>甲</option><option>乙</option></select></div>')
      const snapshot={...JSON.parse(await page.evaluate<string>(buildSnapshotDomExpression())),
        filterEpoch:await page.evaluate<string>(buildRoomFilterEpochExpression())}
      expect(await page.evaluate<string>(buildRoomFilterExpression(snapshot,label,'乙'))).toBe(attr?'cancelled':'verified')
    }
  }
})

browserTest('同址切换日期筛选时引用和跟进指纹失效，文本输入与密码不进入指纹', async () => {
  for (const [type, first, second] of [
    ['date', '2026-10-01', '2026-11-01'],
    ['month', '2026-10', '2026-11'],
    ['week', '2026-W40', '2026-W41'],
  ] as const) {
    await page.setContent('<input type="' + type + '" id="period"><input type="text"><input type="password" hidden><p>合计 100</p>')
    const snapshot = async () => JSON.parse(await page.evaluate<string>(buildSnapshotDomExpression()))
    await page.fill('#period', first)
    const before = await snapshot()
    await page.fill('input[type=text]', '私密备注')
    await page.evaluate(() => { document.querySelector<HTMLInputElement>('input[type=password]')!.value = '私密密码' })
    expect(await snapshot()).toEqual(before)
    await page.fill('#period', second)
    const after = await snapshot()
    expect(after.text).toBe(before.text)
    expect(after.filters).not.toBe(before.filters)
    expect(after.fullHash).not.toBe(before.fullHash)
    expect(await page.evaluate<boolean | 'changed'>(buildLocateQuoteExpression('合计 100', before))).toBe('changed')
  }
})

browserTest('组件或同源内嵌页出现密码框时停止回跳和筛选，不采集其内容', async () => {
  const capture = async () => JSON.parse(await page.evaluate<string>(buildSnapshotDomExpression()))
  for (const kind of ['shadow', 'frame']) {
    await page.setContent('<p>可见合计 320</p><select aria-label="月份"><option>十月</option><option>十一月</option></select><div id="host"></div>')
    const before = { ...await capture(), filterEpoch: await page.evaluate<string>(buildRoomFilterEpochExpression()) }
    const locate = buildLocateQuoteExpression('可见合计 320', before)
    const filter = buildRoomFilterExpression(before, '月份', '十一月')
    await page.evaluate(kind => {
      const host = document.querySelector('#host')!
      const inner = host.attachShadow({ mode: 'open' }).appendChild(document.createElement('div'))
      const root = kind === 'shadow' ? inner.attachShadow({ mode: 'open' })
        : inner.appendChild(document.createElement('iframe')).contentDocument!.body
      root.innerHTML = '<input type="password" value="不应读取"><input value="不应读取">'
    }, kind)
    const active = await capture()
    expect(active.login).toBe(true)
    expect(JSON.stringify(active)).not.toContain('不应读取')
    expect(await page.evaluate<string | boolean>(buildLocateQuoteExpression('可见合计 320', active))).toBe('changed')
    expect(await page.evaluate<string>(filter)).toBe('cancelled')
    expect(await page.locator('select').inputValue()).toBe('十月')
    await page.evaluate(() => { document.querySelector<HTMLElement>('#host')!.hidden = true })
    expect((await capture()).login).toBe(false)
    expect(await page.evaluate<string | boolean>(locate)).toBe(true)
  }
})

browserTest('一次性验证码出现时冻结读取与回跳，隐藏后恢复且不采集值', async () => {
  const capture = async () => JSON.parse(await page.evaluate<string>(buildSnapshotDomExpression(true)))
  await page.setContent('<p>本机报表 20</p><input autocomplete="section-auth ONE-TIME-CODE" value="不可带出" hidden>')
  const before = await capture()
  expect(before.login).toBe(false)
  await page.evaluate(() => { document.querySelector('input')!.hidden = false })
  const locked = await capture()
  expect(locked.login).toBe(true)
  expect(JSON.stringify(locked)).not.toContain('不可带出')
  expect(await page.evaluate<boolean | 'changed'>(buildLocateQuoteExpression('本机报表 20', before))).toBe('changed')
  await page.evaluate(() => { document.querySelector('input')!.hidden = true })
  expect((await capture()).login).toBe(false)
})

browserTest('闭合组件中的验证码及不可读取的可见子页面均暂停取证，移除后恢复', async () => {
  const { hasSensitiveControls } = await import('./sensitive-controls')
  const cdp = await page.context().newCDPSession(page)
  const inspect = () => hasSensitiveControls(cdp.send.bind(cdp) as Parameters<typeof hasSensitiveControls>[0])
  try {
    await page.setContent('<div></div><input type="password" hidden>')
    expect(await inspect()).toBe(false)
    await page.evaluate(() => {
      const host = document.querySelector('div')!
      host.attachShadow({ mode: 'closed' }).innerHTML = '<input autocomplete="one-time-code">'
    })
    expect(await inspect()).toBe(true)
    await page.setContent('<iframe sandbox srcdoc="<p>私有</p>"></iframe>')
    expect(await inspect()).toBe(true)
    await page.setContent('<div>普通页</div>')
    expect(await inspect()).toBe(false)
  } finally {
    await cdp.detach()
  }
})
