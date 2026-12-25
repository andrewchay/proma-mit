/**
 * G44/G45/G47 真实 Electron 原生验收（仅本机回环，无外网、无模型费用）。
 * 运行：bun run --filter '@gravitas/electron' native:workbench
 */
import { app, BrowserWindow } from 'electron'
import { createServer } from 'node:http'
import { browserController } from '../src/main/lib/browser-engine/browser-controller'

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

async function waitForPage(sessionId: string, tabId: string, url: string): Promise<void> {
  const deadline = Date.now() + 10_000
  while (Date.now() < deadline) {
    const tab = browserController.listTabs(sessionId).find(item => item.tabId === tabId)
    if (tab?.url === url && !tab.loading) return
    await sleep(50)
  }
  throw new Error('回环测试页未在时限内完成加载')
}

async function startFixture(): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    response.end(`<!doctype html><html><head><title>原生验收</title></head><body>
      <select id="month" aria-label="月份"><option value="jan" selected>一月</option><option value="feb">二月</option></select>
      <p>合计 <strong>100</strong> 元</p><p hidden>合计 <strong>100</strong> 元</p>
    </body></html>`)
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('无法确定回环地址')
  return {
    url: `http://127.0.0.1:${address.port}/`,
    close: () => new Promise<void>(resolve => server.close(() => resolve())),
  }
}

async function main(): Promise<void> {
  const fixture = await startFixture()
  const host = new BrowserWindow({
    width: 1000, height: 700, show: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  })
  const sessions = ['native-account-a', 'native-account-b']
  try {
    browserController.attachHost(sessions[0]!, host, {
      partition: 'native-account-a', bounds: { x: 0, y: 0, width: 900, height: 600 },
    })
    const tabA = browserController.createNewTab(sessions[0]!, fixture.url)
    await waitForPage(sessions[0]!, tabA.tabId, fixture.url)
    const readMarker = "document.cookie.split('; ').includes('qa_marker=A')"
    await browserController.evaluateForTest(tabA.tabId, "document.cookie = 'qa_marker=A; path=/'")
    assert(await browserController.evaluateForTest(tabA.tabId, readMarker) === true, '分区 A 未写入测试 Cookie')
    const first = await browserController.captureSnapshot(sessions[0]!)
    assert(first.snapshot.coverage === 'complete', '首份快照应完整')

    await browserController.evaluateForTest(tabA.tabId, `(() => { const select = document.getElementById('month'); select.value = 'feb'; select.dispatchEvent(new Event('change')); return select.value })()`)
    const second = await browserController.captureSnapshot(sessions[0]!)
    assert(second.snapshot.version !== first.snapshot.version, '筛选变化必须产生新版本')

    assert(await browserController.locateQuote(sessions[0]!, tabA.tabId, '合计 100', first) === 'changed', '换版后应拒绝旧版本回跳')
    assert(await browserController.locateQuote(sessions[0]!, tabA.tabId, '合计 100', second) === 'located', '当前版本应能定位引文')
    const selected = await browserController.evaluateForTest(tabA.tabId, `window.getSelection()?.toString() ?? ''`)
    assert(selected === '合计 100', '跨加粗节点且含隐藏副本的回跳失败')

    browserController.attachHost(sessions[1]!, host, {
      partition: 'native-account-b', bounds: { x: 0, y: 0, width: 900, height: 600 },
    })
    const tabB = browserController.createNewTab(sessions[1]!, fixture.url)
    await waitForPage(sessions[1]!, tabB.tabId, fixture.url)
    assert(await browserController.evaluateForTest(tabB.tabId, readMarker) === false, '分区 B 读到了 A 的 Cookie')
    const other = await browserController.captureSnapshot(sessions[1]!)
    assert(other.snapshot.sourceId !== first.snapshot.sourceId, '双账户会话身份不能复用')

    browserController.close(sessions[0]!)
    assert(!host.isDestroyed(), '关闭内嵌会话不能关闭宿主窗口')
    const remaining = await browserController.captureSnapshot(sessions[1]!)
    assert(remaining.snapshot.sourceId === other.snapshot.sourceId, '关闭 A 不应影响 B 的标签')

    console.log('WORKBENCH_NATIVE_ACCEPTANCE ' + JSON.stringify({
      passed: true,
      checks: ['双分区 Cookie 隔离', '导航与快照', '筛选换版', '拒绝旧版本回跳', '跨节点证据回跳', '内嵌资源释放'],
      sourceVersionsDiffer: first.snapshot.version !== second.snapshot.version,
      hostPreserved: !host.isDestroyed(),
      externalNetwork: false,
      modelCost: 0,
    }))
  } finally {
    for (const session of sessions) browserController.close(session)
    if (!host.isDestroyed()) host.close()
    await fixture.close()
  }
}

app.disableHardwareAcceleration()
setTimeout(() => {
  console.error('WORKBENCH_NATIVE_ACCEPTANCE 总超时')
  app.exit(2)
}, 45_000).unref()

app.whenReady()
  .then(main)
  .then(() => app.exit(0))
  .catch(error => {
    console.error('WORKBENCH_NATIVE_ACCEPTANCE 失败:', error)
    app.exit(1)
  })
