import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { browserController } from '../../apps/electron/src/main/lib/browser-engine/browser-controller'
import * as workbench from '../../apps/electron/src/main/lib/workbench-browser-service'

// 隔离包只访问回环页。模拟登录框覆盖，但不改变 URL 或正文。
export async function checkWebEvidence(win, workspaceId) {
  const server = createServer((_, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    response.end('<title>工作台验收</title><p>合计 <b>100</b> 元</p><input type="password" hidden>')
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const event = { sender: win.webContents }
  let sessionId
  try {
    const url = 'http://127.0.0.1:' + server.address().port + '/'
    const session = await workbench.openWorkbenchBrowser(event, {
      workspaceId, url, bounds: { x: 0, y: 0, width: 640, height: 460 },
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
    const { evidence } = await workbench.createWorkbenchBrowserEvidence(event, sessionId)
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
  } finally {
    server.close()
    if (sessionId) workbench.closeWorkbenchBrowser(event, sessionId)
  }
}
