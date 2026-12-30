import { BrowserWindow } from 'electron'
import { assertSafeBrowserUrl } from '../../apps/electron/src/main/lib/browser-engine/browser-policy'
import { openSecret, sealSecret } from '../../apps/electron/src/main/lib/strong-storage'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { manualControl } from '../../apps/electron/src/main/lib/agent-runtime/tool-impls/controlled-interaction'
import { answerFixture, checkSourceRatio } from './source-ratio.mjs'
import { createServer } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { browserController } from '../../apps/electron/src/main/lib/browser-engine/browser-controller'
import { getSettings, updateSettings } from '../../apps/electron/src/main/lib/settings-service'
import * as workbench from '../../apps/electron/src/main/lib/workbench-browser-service'

// 隔离包只访问回环页。模拟登录框覆盖，但不改变 URL 或正文。
export async function checkWebEvidence(win, workspaceId, projectId, dir) {
  // 令牌仅用于回环测试站点，实际由 Chromium 管理 HttpOnly 会话。
  let generation = 0
  const server = createServer((request, response) => {
    if (request.url === '/renew' && request.method === 'POST') {
      generation++
      response.writeHead(204, { 'Set-Cookie': 'qa_session=' + generation + '; HttpOnly; SameSite=Strict; Path=/' }).end()
      return
    }
    if (request.url === '/report') {
      const valid = generation > 0 && request.headers.cookie?.split('; ').includes('qa_session=' + generation)
      response.writeHead(valid ? 200 : 401, { 'Cache-Control': 'no-store', 'Content-Type': 'text/html; charset=utf-8' })
      response.end(valid ? '<p>合计 ' + (generation === 1 ? 100 : 120) + ' 元</p>'
        : '<p>请重新登录</p><input autocomplete="one-time-code" value="不采集的验证码">')
      return
    }
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    response.end('<title>工作台验收</title><p>合计 <b>100</b> 元</p><input type="password" hidden><input type="date" value="2026-10-01">')
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const event = { sender: win.webContents }
  let sessionId
  try {
    const url = 'http://127.0.0.1:' + server.address().port + '/'
    const started = performance.now()
    const session = await workbench.openWorkbenchBrowser(event, {
      workspaceId, projectId, url, bounds: { x: 0, y: 0, width: 640, height: 460 },
    })
    sessionId = session.sessionId
    const tab = session.tabs[0].tabId
    const deadline = Date.now() + 10000
    while (!browserController.listTabs(sessionId).some(t => t.tabId === tab && !t.loading && t.url === url)) {
      assert(Date.now() < deadline, '工作台回环页加载超时')
      await delay(50)
    }
    const evaluate = expression => browserController.evaluateForTest(tab, expression)
    await evaluate("getSelection().selectAllChildren(document.querySelector('p'))")
    const firstQuestion = await checkFirstQuestion(event, sessionId, evaluate, { workspaceId, projectId }, started)
    const { evidence } = await workbench.createWorkbenchBrowserEvidence(event, sessionId)
    await checkLibraryWindow(win, sessionId, evidence.evidenceId)
    const locate = async () => (await workbench.locateWorkbenchBrowserEvidence(event, sessionId, evidence.evidenceId)).status
    assert.equal(await locate(), 'located')
    const before = await browserController.captureSnapshot(sessionId)
    await evaluate("getSelection().removeAllRanges(); document.querySelector('input').hidden = false")
    assert.equal(await locate(), 'changed')
    assert.equal(await browserController.locateQuote(sessionId, tab, '合计 100 元', before), 'changed')
    assert.equal(await evaluate('getSelection().toString()'), '')
    await assert.rejects(workbench.captureWorkbenchBrowserSnapshot(event, sessionId), /登录/)
    await evaluate("document.querySelector('input').hidden = true")
    assert.equal(await locate(), 'located')
    assert.equal(await evaluate('getSelection().toString()'), '合计 100 元')
    await evaluate(`(() => {
      getSelection().removeAllRanges()
      const host = document.body.appendChild(document.createElement('div'))
      host.id = 'qa-gate'
      const frame = host.attachShadow({ mode: 'open' }).appendChild(document.createElement('iframe'))
      frame.contentDocument.body.innerHTML = '<p>嵌入页私有内容</p><input type="password" value="禁止采集">'
    })()`)
    const blocked = await browserController.captureSnapshot(sessionId)
    assert.equal(blocked.login, true)
    assert.doesNotMatch(JSON.stringify(blocked), /禁止采集|嵌入页私有内容/)
    assert.equal(await locate(), 'changed')
    await assert.rejects(workbench.captureWorkbenchBrowserSnapshot(event, sessionId), /登录/)
    assert.equal(await evaluate('getSelection().toString()'), '')
    await evaluate("document.getElementById('qa-gate').remove()")
    assert.equal(await locate(), 'located')
    await evaluate(`(() => {
      const host = document.body.appendChild(document.createElement('div'))
      host.id = 'qa-closed'
      host.attachShadow({mode:'closed'}).innerHTML = '<input autocomplete="one-time-code" value="私有值">'
    })()`)
    assert.equal(await locate(), 'changed')
    await assert.rejects(workbench.captureWorkbenchBrowserSnapshot(event, sessionId), /登录/)
    await evaluate("document.getElementById('qa-closed').remove()")
    assert.equal(await locate(), 'located')
    await evaluate(`new Promise(resolve => {
      const frame = document.createElement('iframe')
      frame.id = 'qa-opaque'
      frame.setAttribute('sandbox', '')
      frame.onload = () => resolve(true)
      frame.srcdoc = '<input type="password">'
      document.body.appendChild(frame)
    })`)
    assert.equal(await locate(), 'changed')
    await assert.rejects(workbench.captureWorkbenchBrowserSnapshot(event, sessionId), /登录/)
    await evaluate("document.getElementById('qa-opaque').remove()")
    assert.equal(await locate(), 'located')
    await checkPeriod(event, sessionId, evaluate, locate)
    await checkRenewal(event, sessionId, evaluate, () => { generation++ })
    await checkSourceRatio(event, sessionId, evaluate, { workspaceId, projectId }, dir)
    return firstQuestion
  } finally {
    server.close()
    if (sessionId) workbench.closeWorkbenchBrowser(event, sessionId)
  }
}

// 计时始于打开工作台网页，截止有标注的答复落盘与同版定位。无人工输入和等待时间。
async function checkFirstQuestion(event, sessionId, evaluate, scope, started) {
  await evaluate("document.body.appendChild(document.createElement('aside')).textContent = '未选段落'")
  const { snapshot, excerpt } = await workbench.captureWorkbenchBrowserSnapshot(event, sessionId, 'selection')
  assert.equal(excerpt, '合计 100 元')
  const key = snapshot.snapshotId
  await answerFixture(event, sessionId, scope, key, true)
  const answered = performance.now()
  await workbench.readWorkbenchSource(event, sessionId, { kind: 'webpage', snapshotId: key })
  const entry = workbench.workbenchFileQuestions(event, sessionId, key, key, 1)[0]
  assert.match(entry.excerpts[0], /100/)
  await evaluate("getSelection().removeAllRanges()")
  assert.equal(await workbench.locateAnswerQuote(event, sessionId, key, key, 1), 'located')
  assert.equal(await evaluate('getSelection().toString()'), excerpt)
  const located = performance.now()
  workbench.removeWorkbenchSource(event, sessionId, key)
  await evaluate("document.querySelector('aside').remove(); getSelection().selectAllChildren(document.querySelector('p'))")
  return { transport: 'loopback', answerMs: Math.round(answered - started), locateMs: Math.round(located - started) }
}

async function checkRenewal(event, sessionId, evaluate, expire) {
  const watch = action => workbench.workbenchWatch(event, sessionId, action)
  const request = renew => evaluate(`(async () => {
    if (${renew}) await fetch('/renew', { method: 'POST' })
    const result = await fetch('/report')
    document.body.innerHTML = await result.text()
    return result.status
  })()`)
  const enabled = getSettings().notificationsEnabled
  try {
    updateSettings({ notificationsEnabled: false })
    assert.equal(await request(true), 200)
    const { snapshot } = await workbench.captureWorkbenchBrowserSnapshot(event, sessionId)
    const { snapshotId } = snapshot
    const page = await workbench.readWorkbenchSource(event, sessionId, { kind: 'webpage', snapshotId })
    const row = page.rows.findIndex(r => r.text === '合计 100 元')
    assert(row >= 0)
    const first = await watch({ kind: 'start', snapshotId, row, minutes: 5, until: Date.now() + 3600000 })
    expire()
    assert.equal(await request(false), 401)
    await assert.rejects(workbench.captureWorkbenchBrowserSnapshot(event, sessionId), /登录/)
    const blocked = await watch({ kind: 'check', revision: first.revision })
    assert.match(blocked.problem, /登录/)
    assert.equal(blocked.lastSuccess, first.lastSuccess)
    assert.equal(blocked.changes, 0)
    assert.doesNotMatch(JSON.stringify(blocked), /不采集的验证码|qa_session/)
    assert.equal(await request(false), 401)
    assert.equal(await request(true), 200)
    const resumed = await watch({ kind: 'check', revision: blocked.revision })
    assert.equal(resumed.problem, undefined)
    assert.equal(resumed.changes, 1)
    const steady = await watch({ kind: 'check', revision: resumed.revision })
    assert.equal(steady.changes, 1)
    assert.equal(await watch({ kind: 'cancel', revision: steady.revision }), null)
  } finally {
    updateSettings({ notificationsEnabled: enabled })
  }
}

async function checkPeriod(event, sessionId, evaluate, locate) {
  const watch = action => workbench.workbenchWatch(event, sessionId, action)
  const { snapshot } = await workbench.captureWorkbenchBrowserSnapshot(event, sessionId)
  const { snapshotId } = snapshot
  const page = await workbench.readWorkbenchSource(event, sessionId, { kind: 'webpage', snapshotId })
  const row = page.rows.findIndex(r => r.text === '合计 100 元')
  assert(row >= 0)
  const first = await watch({ kind: 'start', snapshotId, row, minutes: 5, until: Date.now() + 3600000 })
  const enabled = getSettings().notificationsEnabled
  try {
    updateSettings({ notificationsEnabled: false })
    // 模拟网站脚本更新控件值，无 change 事件，正文和网址保持原样。
    await evaluate("document.querySelector('input[type=date]').value = '2026-11-01'")
    assert.equal(await locate(), 'changed')
    const shifted = await watch({ kind: 'check', revision: first.revision })
    assert.match(shifted.problem, /筛选/)
    assert.equal(shifted.lastSuccess, first.lastSuccess)
    assert.equal(shifted.changes, 0)
    await evaluate("document.querySelector('input[type=date]').value = '2026-10-01'")
    const restored = await watch({ kind: 'check', revision: shifted.revision })
    assert.equal(restored.problem, undefined)
    assert.equal(restored.changes, 0)
    assert.equal(await locate(), 'located')
    const beforeTakeover = await watch({ kind: 'status' })
    assert.equal(beforeTakeover.revision, restored.revision)
    assert.equal(manualControl('status'), false)
    try {
      manualControl('take')
      await evaluate("document.querySelector('p').textContent = '合计 125 元'")
      await assert.rejects(watch({ kind: 'check', revision: restored.revision }), /接管/)
      assert.deepEqual(await watch({ kind: 'status' }), beforeTakeover)
    } finally { manualControl('return') }
    await evaluate("document.querySelector('input[type=password]').hidden = false")
    const blocked = await watch({ kind: 'check', revision: restored.revision })
    assert.match(blocked.problem, /登录/)
    assert.equal(blocked.changes, 0)
    assert.equal(blocked.lastSuccess, restored.lastSuccess)
    await evaluate("document.querySelector('input[type=password]').hidden = true")
    const resumed = await watch({ kind: 'check', revision: blocked.revision })
    assert.equal(resumed.problem, undefined)
    assert.equal(resumed.changes, 1)
    const steady = await watch({ kind: 'check', revision: resumed.revision })
    assert.equal(steady.changes, 1)
    assert.equal(await watch({ kind: 'cancel', revision: steady.revision }), null)
  } finally {
    updateSettings({ notificationsEnabled: enabled })
  }
}

// 两扇窗口使用同一份打包 preload。副窗口只有本地空白页，拒绝时必须来自主进程授权检查。
async function checkLibraryWindow(win, sessionId, evidenceId) {
  const other = new BrowserWindow({
    show: false,
    webPreferences: { preload: join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false },
  })
  const invoke = (target, id, action) => target.webContents.executeJavaScript(`
    (async () => {
      try {
        return await window.electronAPI.workbenchBrowser.library(...${JSON.stringify(action ? [id, action] : [id])})
      } catch (err) { return String(err) }
    })()
  `)
  try {
    await other.loadURL('about:blank')
    for (const url of ['file:///tmp/example', 'data:text/plain,example', 'javascript:void(0)']) {
      assert.throws(() => assertSafeBrowserUrl(url))
    }
    assert.equal(assertSafeBrowserUrl('localhost:8080'), 'http://localhost:8080/')
    const unavailable = { isEncryptionAvailable: () => false }
    assert.throws(() => sealSecret(unavailable, 'qa-only'), /未保存/)
    assert.throws(() => openSecret(unavailable, 'qa-only'), /无法解密/)
    const denial = await other.webContents.executeJavaScript(`(async () => {
      try { await window.electronAPI.paa.newMedia.controlledOutbound.list(); return '' }
      catch (error) { return String(error) }
    })()`)
    assert.match(denial, /仅主窗口的主框架/)
    for (const method of ['getVoiceDictationSettings', 'getFeishuMultiConfig', 'getDingTalkMultiConfig',
      'getWeChatConfig', 'migrationGetShareExportPreview']) {
      const denied = await other.webContents.executeJavaScript(`(async () => {
        try { await window.electronAPI[${JSON.stringify(method)}](); return '' }
        catch (error) { return String(error) }
      })()`)
      assert.match(denied, /仅主窗口的主框架/, method)
    }
    const overlayDenial = await win.webContents.executeJavaScript(`(async () => {
      try { await window.electronAPI.cancelVoiceDictation({ sessionId: 'qa-only' }); return '' }
      catch (error) { return String(error) }
    })()`)
    assert.match(overlayDenial, /仅语音浮窗的主框架/)
    const original = await invoke(win, sessionId)
    assert(original.excerpts?.some(item => item.evidence.evidenceId === evidenceId), '主窗口未读到本次摘录')
    assert.match(await invoke(win, { workspaceId: 'qa' }), /无权操作该浏览器会话/)
    for (const action of [undefined, { kind: 'remove-evidence', evidenceId }, { kind: 'clear-history' }]) {
      assert.match(await invoke(other, sessionId, action), /仅主窗口的主框架/)
    }
    assert.deepEqual(await invoke(win, sessionId), original)
  } finally {
    other.destroy()
  }
}
