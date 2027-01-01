// 仅在打包的隔离桌面端使用。所有资料均来自本机临时 HTTP 服务。
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { setTimeout as wait } from 'node:timers/promises'
import { app } from 'electron'
import { getConfigDir } from '../../apps/electron/src/main/lib/config-paths'
import { createProject } from '../../apps/electron/src/main/lib/project-sqlite-store'
import { createAgentWorkspace } from '../../apps/electron/src/main/lib/agent-workspace-manager'
import { bindWorkspaceToProject } from '../../apps/electron/src/main/lib/project-workspace-bindings'
import { updateSettings } from '../../apps/electron/src/main/lib/settings-service'

export async function checkDesktop(win, dir) {
  const meta = JSON.parse(readFileSync(app.getAppPath() + '/package.json', 'utf8'))
  assert(app.isPackaged && meta.gravitasTestBuild && meta.gravitasTestProfileName === 'Gravitas Stable QA')
  assert.equal(getConfigDir(), dir + '/profile/owner-config')
  assert.equal(app.getPath('userData'), dir + '/profile/electron')
  const hash = createHash('sha256').update(require('original-fs').readFileSync(app.getAppPath())).digest('hex')
  assert.equal(hash, readFileSync(dir + '/fingerprints', 'utf8').slice(0, 64))
  const restart = existsSync(dir + '/first-pass')
  if (!restart) {
    const id = createProject({ title: '回环对账', description: '合成数据' }).id
    const workspace = createAgentWorkspace('隔离对照').id
    assert(bindWorkspaceToProject(id, workspace))
    updateSettings({ onboardingCompleted: true, tutorialBannerDismissed: true, agentWorkspaceId: workspace })
  }
  const web = win.webContents
  web.setBackgroundThrottling(false)
  const run = source => web.executeJavaScript(source, true)
  const q = JSON.stringify
  const button = label => '[...document.querySelectorAll("button")].find(b=>b.offsetWidth && !b.matches(":disabled") && (b.getAttribute("aria-label")===' + q(label) + '|| b.textContent.trim()===' + q(label) + '))'
  const find = selector => 'document.querySelector(' + q(selector) + ')'
  async function until(label, expr) {
    for (let i = 0; i < 75; i++) {
      if (await run('Boolean(' + expr + ')')) return
      await wait(120)
    }
    writeFileSync(dir + '/failed.png', (await web.capturePage()).toPNG())
    throw Error('未找到 ' + label)
  }
  async function click(label) {
    await until(label, button(label))
    await run(button(label) + '.click()')
    await wait(220)
  }
  async function type(selector, text) {
    await until(selector, find(selector))
    await run('(()=>{const el=' + find(selector) + ';Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(el,' + q(text) + ');el.dispatchEvent(new Event("input",{bubbles:true}))})()')
    await wait(120)
  }
  const server = createServer((req, res) => {
    const first = req.url === '/before'
    const value = first ? 'HKD 700.00' : restart ? 'USD 0.01' : 'HKD 0.00'
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
    res.end('<title>' + (first ? '原始' : '补录') + '</title><p>合成余额表</p><p>差额 ' + value + '</p>')
  })
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  const base = 'http://127.0.0.1:' + server.address().port
  web.session.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (req, done) => done({ cancel: !req.url.startsWith(base + '/') }))
  const locations = []
  try {
    const loaded = new Promise(resolve => web.once('did-finish-load', resolve))
    web.reload()
    await loaded
    win.setContentSize(1360, 900)
    await wait(1800)
    await click('Gravitas 首页')
    await click('全部项目')
    await click('继续工作')
    await click('打开资料与网页')
    await until('浏览器已开启', button('转到'))
    for (const [path, title, query] of [['before', '原始', '700.00'], ['after', '补录', '差额']]) {
      await type('[aria-label="网页地址"]', base + '/' + path)
      await click('转到')
      await until(title, 'document.body.innerText.includes(' + q(title) + ')')
      await click('读取当前页')
      if (path === 'before') await click('资料对照')
      await click('加入页面摘录')
      const search = '[aria-label="查找 ' + title + '"]'
      const check = '本机核对已选资料（' + (path === 'before' ? 1 : 2) + '）'
      if (path === 'before') {
        await click(check)
        await until('初始预览', button('引用到提问'))
      }
      await type(search, query)
      assert(!await run('Boolean(' + button(check) + ')'))
      assert(!await run('Boolean(' + button('引用到提问') + ')'))
      // 段落之间可能保留空行，依据当前资料和完整金额定位，防止误点其他资料的同名按钮。
      const expected = '差额 ' + (path === 'before' ? 'HKD 700.00' : restart ? 'USD 0.01' : 'HKD 0.00')
      const card = find(search) + '.closest("article")'
      const match = '[...' + card + '.querySelectorAll("button[aria-label^=选用]:enabled")].filter(b=>b.offsetWidth && b.textContent.trim().endsWith(' + q(' · ' + expected) + '))'
      await until(title + '的唯一金额行', match + '.length === 1')
      const label = await run(match + '[0].getAttribute("aria-label")')
      locations.push(label.slice(2))
      await run(match + '[0].click()')
      await until('引用原文与金额一致', card + '.querySelector("blockquote")?.textContent === ' + q(expected))
      const select = find('[aria-label="比较数值 ' + title + '"]')
      await until('金额', select)
      await run('(()=>{const el=' + select + ';el.value="0";el.dispatchEvent(new Event("change",{bubbles:true}))})()')
      await wait(150)
    }
    await click('本机核对已选资料（2）')
    const pre = find('aside[aria-label="资料对照"] pre')
    await until('对照结果', pre)
    const report = await run(pre + '.innerText')
    assert(report.includes('选定数值 HKD 700.00'))
    assert(!report.includes('合成余额表'))
    for (const location of locations) assert(report.includes(location))
    if (restart) {
      assert(report.includes('指标单位或口径不一致'))
      assert(!report.includes('[2] − [1] ='))
    } else assert(report.includes('[2] − [1] = -700 HKD'))
    await type('[aria-label="查找 补录"]', '无匹配反例')
    assert(!await run('Boolean(' + button('引用到提问') + ')'))
    assert(!await run('Boolean(' + button('本机核对已选资料（2）') + ')'))
    await click('清除查找')
    await until('恢复核对', button('本机核对已选资料（2）'))
    await click('关闭浏览')
    appendFileSync(dir + '/results', JSON.stringify({ version: app.getVersion(), hash, restart, locations,
      staleReferenceBlocked: true, noMatchBlocked: true, restored: true, comparison: restart ? 'HKD/USD blocked' : '-700 HKD', pass: true }) + '\n')
    writeFileSync(dir + (restart ? '/second-pass' : '/first-pass'), hash)
    if (!restart) app.relaunch()
  } finally { server.close() }
}
