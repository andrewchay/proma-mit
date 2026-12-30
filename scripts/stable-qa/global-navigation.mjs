// 仅由隔离安装包载入。走主窗口真实 DOM、项目绑定和会话创建，不注入业务状态。
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'

const wait = ms => new Promise(resolve => setTimeout(resolve, ms))

export async function checkNavigation(win, dir, restart, label) {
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
  const boxes = selectors => run('(' + JSON.stringify(selectors) + ').map(s=>{const r=document.querySelector(s).getBoundingClientRect();return [r.x,r.y,r.width,r.height].map(Math.round)})')
  const measure = async name => {
    await shot(name)
    const rects = await boxes(['.gv-bar','.gv-global','.gv-article h1','.gv-panel'])
    assert.deepEqual(rects.slice(0,2), [[0,0,1440,51],[0,51,245,699]])
    writeFileSync(prefix + name + '.json', JSON.stringify(rects))
    assert.deepEqual(rects[2],[305,127,1074,39])
    assert.deepEqual(rects[3].slice(0,3),[305,220,1074])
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
  await click('全部对话')
  await until('document.querySelector(".gv-question")')
  const talk = await measure('talk')
  assert.equal(talk[3][3],221)
  assert.deepEqual(await boxes(['.gv-question']), [[327,271,1030,78]])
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
  await shot('chat')
  await click('全部对话')
  await resize(960,720)
  await click('导航菜单')
  await click('首页')
  await until('document.querySelector("#workbench-title") && !document.querySelector(".gv-open")')
  await resize(1440,750)
  await click('全部项目')
  const card = '[...document.querySelectorAll("section[data-project-id]")].find(el=>el.getAttribute("aria-label")===' + JSON.stringify(label) + ')'
  await until(card)
  await shot('projects')
  const projects = await boxes(['.gv-bar','.gv-global','.gv-article h1','.gv-panel'])
  const gutter = await run('(()=>{const m=document.querySelector("main.gv-scroll");return m.offsetWidth-m.clientWidth})()')
  assert.deepEqual(projects.slice(0,2),talk.slice(0,2))
  assert.deepEqual(projects[2],[305,127,1074-gutter,39])
  assert.deepEqual(projects[3].slice(0,3),[305,220,1074-gutter])
  for (const [action, page] of [['打开 Owner','项目 Owner'],['继续工作','工作台'],['查看','任务与成果'],['项目设置','项目设置']]) {
    await until(card)
    await run('[...('+card+').querySelectorAll("button")].find(b=>b.textContent.trim()==='+JSON.stringify(action)+').click()')
    await until('document.querySelector(".gv-local .gv-identity b")?.textContent===' + JSON.stringify(label))
    await until('document.querySelector(".gv-local [aria-pressed=true]")?.textContent.trim()===' + JSON.stringify(page))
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
  return { talk, projects, gutter, chatCanvas, manageCanvas, primary }
}
