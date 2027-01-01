// 只在隔离安装包内创建合成项目与会话，测试标题栏的鼠标命中和实际落点。
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { appendSDKMessages, createAgentSession, updateAgentSessionMeta } from '../../apps/electron/src/main/lib/agent-session-manager'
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
  const title = 'demo-game'
  const fixture = dir + '/navigation.json'
  if (!restart) {
    const id = createProject({ title, description: '合成数据' }).id
    const workspace = createAgentWorkspace('隔离对照').id
    assert(bindWorkspaceToProject(id, workspace))
    const session = createAgentSession('导航验收', undefined, workspace, undefined, 'pi').id
    updateAgentSessionMeta(session, { projectId: id })
    appendSDKMessages(session, ['user', 'assistant'].map((role, i) => ({
      type: role, uuid: 'navigation-' + i, parent_tool_use_id: null,
      message: { role, content: [{ type: 'text', text: '模拟会话 ' + i }] },
    })))
    writeFileSync(fixture, JSON.stringify({ id, session }))
    updateSettings({ onboardingCompleted: true, tutorialBannerDismissed: true, agentWorkspaceId: workspace })
  }
  const web = win.webContents
  const { id, session } = JSON.parse(readFileSync(fixture, 'utf8'))
  web.session.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_, done) => done({ cancel: true }))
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
  const loaded = new Promise(resolve => web.once('did-finish-load', resolve))
  web.reload()
  await loaded
  win.setContentSize(1360, 820)
  await wait(1500)
  const card = find('section[data-project-id="' + id + '"]')
  const thread = find('[data-studio-session="' + session + '"]') + '?.querySelector("[data-message-role=assistant]")'
  const board = 'document.querySelector("[data-studio-viewport] h1")?.textContent.trim()==="项目进度看板"'
  const conversation = find('.gv-session [data-message-role=assistant]')
  const steps = []
  async function navigate(label, destination, expr) {
    const target = '[...document.querySelectorAll(".gv-bar nav button")].find(b=>b.offsetWidth && b.textContent.trim()===' + q(label) + ')'
    await until('导航 ' + label, target)
    const point = await run(`(() => {
      const b = ${target}
      const r = b.getBoundingClientRect()
      const x = Math.floor(r.left + r.width / 2), y = Math.floor(r.top + r.height / 2)
      if (getComputedStyle(b).webkitAppRegion !== 'no-drag' || !b.contains(document.elementFromPoint(x, y))) return null
      return { x, y }
    })()`)
    assert(point, '标题栏不能命中 ' + label)
    for (const type of ['mouseDown', 'mouseUp']) web.sendInputEvent({ type, ...point, button: 'left', clickCount: 1 })
    await until(destination, expr)
    steps.push({ label, destination, width: win.getContentSize()[0] })
  }
  async function enter() {
    await until('项目卡片', card)
    await run('[...' + card + '.querySelectorAll("button")].find(b=>b.textContent.trim()==="继续工作").click()')
    await until('工作台', board)
  }
  await click('Gravitas 首页')
  await click('全部项目')
  await enter()
  await click('浏览项目资料')
  await until('资料已打开', button('刷新项目资料'))
  await navigate(title, '项目资料返回看板', board)
  await click('打开资料与网页')
  await until('网页与协同', find('input[aria-label=网页地址]'))
  await navigate(title, '网页返回看板', board)
  await navigate('项目', '工作台返回项目列表', card)
  await enter()
  await click('继续上次会话')
  await until('载入会话', thread)
  await click('完整对话')
  await until('完整对话', conversation)
  win.setContentSize(800, 820)
  await wait(450)
  await navigate(title, '完整对话返回同一会话', thread + ' && ' + board)
  await click('完整对话')
  await until('再次进入完整对话', conversation)
  await navigate('项目', '完整对话返回项目列表', card)
  assert.equal(await run('document.querySelectorAll(".gv-bar nav button").length'), 0)
  appendFileSync(dir + '/results', JSON.stringify({ version: app.getVersion(), hash, restart, steps, pass: true }) + '\n')
  writeFileSync(dir + (restart ? '/second-pass' : '/first-pass'), hash)
  if (!restart) app.relaunch()
}
