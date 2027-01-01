// 仅由隔离安装包载入。走主窗口真实 DOM、项目绑定和会话创建，不注入业务状态。
import assert from 'node:assert/strict'
import baseline from './prototype-geometry.json' with { type: 'json' }
import {checkGeometry} from './prototype-geometry.mjs'
import { writeFileSync } from 'node:fs'

const wait = ms => new Promise(resolve => setTimeout(resolve, ms))

export async function checkNavigation(win, dir, restart, label, readReview) {
  const web = win.webContents
  // 此包完成后自行退出。与逐屏 QA 一致，避免被其他窗口遮挡后只拿到上一页的帧。
  web.setBackgroundThrottling(false)
  web.setZoomFactor(1)
  const run = source => web.executeJavaScript(source, true)
  const prefix = dir + (restart ? '/reopen-' : '/first-')
  const shot = async name => {
    await run('document.fonts.ready.then(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true)))))')
    await wait(650)
    writeFileSync(prefix + name + '.png', (await web.capturePage()).toPNG())
  }
  const until = async condition => {
    for (let i = 0; i < 75; i++) {
      if (await run('Boolean(' + condition + ')')) return
      await wait(120)
    }
    await shot('error')
    throw Error('导航未就绪 ' + condition + ' ' + await run('document.body.innerText.slice(0,180)'))
  }
  const click = async name => {
    const text = JSON.stringify(name)
    const button = '[...document.querySelectorAll("button")].find(b=>b.offsetWidth && !b.disabled && (b.getAttribute("aria-label")===' + text + '||b.textContent.trim()===' + text + '))'
    await until(button)
    await run(button + '.click()')
    await wait(180)
  }
  const boxes = selectors => run('(' + JSON.stringify(selectors) + ').map(selector => {' +
    'const rectangles = [...document.querySelectorAll(selector)].map(node => node.getBoundingClientRect());' +
    'const visible = rectangles.find(rect => rect.width > 0 && rect.height > 0);' +
    'if (!visible) throw Error("未显示的布局区域 " + selector);' +
    'return [visible.x, visible.y, visible.width, visible.height].map(Math.round)})')
  const scrollbar = () => run('(()=>{const m=document.querySelector("main.gv-scroll");return m.offsetWidth-m.clientWidth})()')
  const measure = async name => {
    await shot(name)
    const rects = await boxes(['.gv-bar','.gv-global','.gv-article h1','.gv-panel'])
    assert.deepEqual(rects.slice(0,2), [[0,0,1440,51],[0,51,245,699]])
    writeFileSync(prefix + name + '.json', JSON.stringify(rects))
    assert.equal(await run('document.querySelectorAll(".gv-bar").length'),1)
    return rects
  }
  const resize = async (width, height) => {
    win.setContentSize(width, height)
    await web.capturePage()
    await until(`innerWidth===${width} && innerHeight===${height}`)
  }
  await resize(1440,750)
  await click('Gravitas 首页')
  await until('document.querySelector("#workbench-title")')
  await shot('home')
  const home = await boxes(['.gv-bar','.gv-global','.gv-hero','.gv-columns'])
  const homeGutter = await scrollbar()
  const differences = {home:checkGeometry('home',home,homeGutter)}
  await click('全部对话')
  await until('document.querySelector(".gv-question")')
  const talk = await measure('talk')
  const talkGutter = await scrollbar()
  const question=await boxes(['.gv-question'])
  differences.talk=checkGeometry('talk',[...talk,...question],talkGutter)
  await run(`(()=>{const a=document.querySelector('.gv-question');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(a,'临时未发问题');a.dispatchEvent(new Event('input',{bubbles:true}))})()`)
  await click('带入项目对话')
  const target = '[...document.querySelectorAll("dialog[open] button")].find(b=>b.querySelector("b")?.textContent===' + JSON.stringify(label) + ')'
  await until(target)
  await run(target + '.click()')
  await until(`document.querySelector('textarea[aria-label="起草项目问题"]')?.value==='临时未发问题'`)
  assert.equal(await run('document.querySelectorAll("[data-studio-session]").length'),0)
  await shot('transfer')
  await click('Gravitas 首页')
  await click('全部对话')
  await until(`document.querySelector('.gv-question')?.value==='临时未发问题'`)
  await click('会话与工具')
  await click('关闭会话与工具')
  await click('新建完整对话')
  await until(`document.querySelector('.gv-global [aria-current="page"]')?.textContent.trim()==='对话' && !document.querySelector('.gv-question')`)
  const canvas = async () => {
    await until('document.querySelector(".gv-home .bg-content-area")')
    return run('getComputedStyle(document.querySelector(".gv-home .bg-content-area")).backgroundColor')
  }
  const chatCanvas = await canvas()
  const dark = await run('document.documentElement.classList.contains("dark")')
  assert.equal(chatCanvas, dark ? 'rgb(19, 29, 24)' : 'rgb(250, 251, 249)')
  const session = async mode => {
    await until(`document.querySelector('.gv-session-head [aria-pressed=true]')?.textContent.trim() === "${mode}"`)
    await until(`document.querySelector('.gv-session [data-input-mode="${mode.toLowerCase()}"]')?.offsetWidth`)
    assert.equal(await run('document.querySelectorAll(".gv-session-head .titlebar-drag-region, .gv-session-head .gv-tabs").length'), 1)
    assert.equal(await run('document.querySelectorAll(".gv-bar").length'), 1)
    assert(await run('document.querySelector(".gv-session").scrollWidth <= document.querySelector(".gv-session").clientWidth'))
  }
  await session('Chat')
  await until('document.querySelector(".gv-session-welcome")')
  const chatBox = await boxes(['.gv-session-head'])
  assert.equal(chatBox[0][3], 50)
  await shot('chat')
  await click('编辑标题')
  await until('document.querySelector(".gv-session-head input")')
  await run('document.querySelector(".gv-session-head input").dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))')
  await until('!document.querySelector(".gv-session-head input")')
  await click('Agent')
  await session('Agent')
  await shot('agent')
  await resize(960,720)
  await session('Agent')
  const files = '.gv-file-panel'
  const visibleFiles = 'document.querySelector(".gv-file-panel")?.offsetWidth >= 220'
  if (!await run(visibleFiles)) await click('打开文件面板')
  await until(visibleFiles)
  await until(`document.querySelector('.gv-file-panel [aria-label^="附加文件夹"]')?.offsetWidth`)
  const fileBounds = await run(`(()=>{
    const panel = document.querySelector('.gv-file-panel').getBoundingClientRect()
    const actions = document.querySelectorAll('.gv-file-tabs button, .gv-file-panel [aria-label^="附加文件夹"], .gv-file-panel [aria-label^="添加文件到"]')
    return { width: panel.width, clipped: [...actions].filter(b=>{
      const r=b.getBoundingClientRect()
      return r.width > 0 && (r.left < panel.left - 1 || r.right > Math.min(innerWidth, panel.right) + 1)
    }).map(b=>b.getAttribute('aria-label') || b.innerText) }
  })()`)
  await shot('agent-narrow')
  assert.deepEqual(fileBounds.clipped, [])
  await click('折叠文件面板')
  await until('document.querySelector(".gv-file-panel")?.offsetWidth === 0')
  await click('打开文件面板')
  await until(visibleFiles)
  await wait(350)
  assert.equal((await boxes([files]))[0][2], Math.round(fileBounds.width))
  await click('Chat')
  await session('Chat')
  await click('返回对话列表')
  await until(`document.querySelector('.gv-question')?.value==='临时未发问题'`)
  if (restart) {
    const recent = `[...document.querySelectorAll('section[aria-label="最近对话"] button')].find(b=>b.textContent.includes("AR27"))`
    await until(recent)
    await run(recent + '.click()')
    await session('Chat')
    await until('document.querySelector(".gv-session")?.innerText.includes("QA27")')
    await shot('history')
    await click('返回对话列表')
    await until(`document.querySelector('.gv-question')?.value==='临时未发问题'`)
  }
  await click('导航菜单')
  await click('首页')
  await until('document.querySelector("#workbench-title") && !document.querySelector(".gv-open")')
  await resize(1440,750)
  await click('全部项目')
  const card = '[...document.querySelectorAll("section[data-project-id]")].find(el=>el.getAttribute("aria-label")===' + JSON.stringify(label) + ')'
  await until(card)
  await shot('projects')
  const projects = await boxes(['.gv-bar','.gv-global','.gv-article h1','.gv-panel'])
  const gutter = await scrollbar()
  differences.projects=checkGeometry('projects',projects,gutter)
  let work
  for (const [action, page] of [['打开 Owner','项目 Owner'],['继续工作','工作台'],['查看','任务与成果'],['项目设置','项目设置']]) {
    await until(card)
    await run('[...('+card+').querySelectorAll("button")].find(b=>b.textContent.trim()==='+JSON.stringify(action)+').click()')
    await until('document.querySelector(".gv-local .gv-identity b")?.textContent===' + JSON.stringify(label))
    await until('document.querySelector(".gv-local [aria-pressed=true]")?.textContent.trim()===' + JSON.stringify(page))
    if (page==='工作台') {
      await shot('work')
      work=await boxes(['.gv-local','.gv-tabs','.gv-chat','.gv-bottom','.gv-chathead'])
      differences.work=checkGeometry('work',work)
    }
    await click('返回全部项目')
    await until('document.querySelector(".gv-global [aria-current=page]")?.textContent.trim()==="项目"')
  }
  const management = '[...document.querySelectorAll(".gv-article button")].find(b=>b.textContent.trim()==="项目管理与新建")'
  assert.equal(await run(management + '.getBoundingClientRect().bottom < innerHeight'), true)
  await click('项目管理与新建')
  await until('document.querySelector(".gv-global") && !document.querySelector(".gv-article h1")')
  await until('[...document.querySelectorAll("button")].some(b=>b.offsetWidth && b.textContent.includes("新建项目"))')
  const manageCanvas = await canvas()
  assert.equal(manageCanvas, chatCanvas)
  const create = '[...document.querySelectorAll("main button")].find(b=>b.offsetWidth && !b.disabled && b.textContent.includes("新建项目"))'
  await until(create)
  const primary = await run('getComputedStyle(' + create + ').backgroundColor')
  assert.equal(primary, dark ? 'rgb(130, 217, 174)' : 'rgb(23, 106, 78)')
  await shot('management')
  await run(create + '.click()')
  const nameInput = `document.querySelector('input[placeholder="项目名称"]')`
  await until(nameInput + '?.offsetWidth > 0')
  await shot('create-project')
  await run('[...' + nameInput + '.closest("fieldset").querySelectorAll("button")].find(b=>b.textContent.trim()==="取消").click()')
  await until('!' + nameInput)
  await click('全部对话')
  await until('document.querySelector(".gv-question")?.value==="临时未发问题"')
  await click('Gravitas 首页')
  await until('document.querySelector("#workbench-title")')
  const {checkReviewDelivery}=await import('./review-delivery.mjs')
  await checkReviewDelivery({read:readReview,dir,run,until,click,shot,restart,label})
  return { prototype:baseline.sha256, home, homeGutter, question, work, differences, talk, projects, gutter, chatCanvas, manageCanvas, primary, chatBox, talkGutter, fileBounds }
}
