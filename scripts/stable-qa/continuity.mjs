// 仅隔离 Stable QA。使用旧配置启动，按实际按钮往返二级页面。
import assert from 'node:assert/strict'
import { app } from 'electron'
import { appendFileSync, writeFileSync, existsSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { getConfigDir } from '../../apps/electron/src/main/lib/config-paths'
import { createProject } from '../../apps/electron/src/main/lib/project-sqlite-store'
import { updateSettings } from '../../apps/electron/src/main/lib/settings-service'

const wait = ms => new Promise(resolve => setTimeout(resolve,ms))
export async function checkDesktop(win,dir) {
  const meta = JSON.parse(readFileSync(app.getAppPath()+'/package.json','utf8'))
  assert(app.isPackaged && meta.gravitasTestBuild && meta.gravitasTestProfileName==='Gravitas Stable QA')
  assert.equal(getConfigDir(), dir+'/profile/owner-config')
  assert.equal(app.getPath('userData'),dir+'/profile/electron')
  const hash = createHash('sha256').update(require('original-fs').readFileSync(app.getAppPath())).digest('hex')
  assert.equal(hash,readFileSync(dir+'/fingerprints','utf8').slice(0,64))
  const web=win.webContents
  web.setBackgroundThrottling(false)
  const restart=existsSync(dir+'/first-pass')
  const run=s=>web.executeJavaScript(s,true)
  const log=row=>appendFileSync(dir+'/results',JSON.stringify(row)+'\n')
  const button=name=>'[...document.querySelectorAll("button")].find(b=>b.offsetWidth && !b.disabled && (b.getAttribute("aria-label")==='+JSON.stringify(name)+'|| b.textContent.trim()==='+JSON.stringify(name)+'))'
  async function until(key,expr){
    for(let i=0;i<70;i++){
      if(await run('Promise.resolve('+expr+').then(Boolean)'))return
      await wait(120)
    }
    await shot('failed')
    throw Error(key)
  }
  async function click(label){
    await until(label,button(label))
    await run(button(label)+'.click()')
    await wait(350)
  }
  async function shot(name){
    await wait(350)
    writeFileSync(dir+'/'+(restart?'restart-':'')+name+'.png',(await web.capturePage()).toPNG())
    const row=await run(`(()=>{
      const style=selector=>getComputedStyle(document.querySelector(selector)||document.body)
      return {theme:document.documentElement.className,primary:style('body').getPropertyValue('--primary'),canvas:style('.gv-bar').backgroundColor,content:style('[aria-label=全局应用], .gv-home .bg-content-area').backgroundColor,rail:document.querySelector('.gv-global [aria-current=page]')?.textContent.trim(),bars:[...document.querySelectorAll('.gv-bar')].filter(el=>el.offsetWidth).length}
    })()`)
    log({name,...row})
    return row
  }
  log({restart,version:app.getVersion(),hash})
  const projectName = '界面连续性验收'
  if(!restart)createProject({title:projectName, description:''})
  if(!restart)updateSettings({onboardingCompleted:true,tutorialBannerDismissed:true,themeMode:'special',themeStyle:'peach'})
  const loaded=new Promise(resolve=>web.once('did-finish-load',resolve))
  web.reload()
  await loaded
  win.setContentSize(1440,820)
  await wait(1800)
  await click('Gravitas 首页')
  await until('home','document.querySelector("#workbench-title")')
  async function appearance() {
    await click('全部对话')
    await click('会话与工具')
    await click('设置与账户入口')
    await until('settings','document.querySelector("input[aria-label=搜索设置]")')
    await shot('settings')
    await click('通用与外观')
    await click('打开 外观')
  }
  if(restart) {
    assert.equal((await shot('saved-theme')).theme,'theme-peach')
    await appearance()
    await click('浅色')
    await click('关闭设置')
    await click('Gravitas 首页')
    await until('home','document.querySelector("#workbench-title")')
  }
  const home=await shot('home')
  await click('全部项目')
  await click('项目管理与新建')
  await until('project','[...document.querySelectorAll("main button")].some(b=>b.offsetWidth&&b.textContent.includes("新建项目"))')
  const project=await shot('project')
  await click('全部对话')
  await click('新建完整对话')
  await until('chat','document.querySelector(".gv-session-head")')
  const chat=await shot('chat')
  await click('会话与工具')
  await shot('drawer')
  await click('关闭会话与工具')
  await click('Gravitas 首页')
  await click('洞察与内观')
  await until('analysis','document.querySelector("input[type=date]")')
  await shot('analysis')
  assert.equal(project.canvas,project.content)
  assert.equal(chat.canvas,chat.content)
  assert.equal(home.primary,'159.8 64.3% 25.3%')
  await click('返回首页')
  await until('back','document.querySelector("#workbench-title")')
  await click('日程与自动化')
  await click('全部日程')
  await click('日历同步')
  await shot('calendar')
  await click('返回首页')
  await click('全部项目')
  await click('项目管理与新建')
  await click('返回全部项目')
  await until('projects',button('项目管理与新建'))
  await click('继续工作')
  const identity = 'document.querySelector(".gv-local .gv-identity b")?.textContent===' + JSON.stringify(projectName)
  await until('project identity', identity)
  for (const [page,link,ready,name] of [
    ['日程与自动化','全部日程 ↗','日历同步','calendar'],
    ['资料与知识库','全部知识库 ↗','添加目录','knowledge'],
  ]) {
    await click(page)
    await click(link)
    await until('embedded '+name, 'document.querySelector("[aria-label=全局应用] .gv-bar") && '+button(ready))
    const embedded = await shot('project-'+name)
    assert.equal(embedded.canvas,home.canvas)
    assert.equal(embedded.bars,1)
    const back = await run('[...document.querySelectorAll("[aria-label=全局应用] button")].filter(b=>b.offsetWidth && b.textContent.trim().startsWith("返回")).map(b=>b.textContent.trim())')
    assert.deepEqual(back,['返回项目工作台'])
    await click('返回项目工作台')
    await until('project resource restored', button(link))
    await click('返回工作台')
    await until('project restored', identity)
    await shot('restored-'+name)
  }
  await click('Gravitas 首页')
  await appearance()
  await click('选择蜜桃奶油主题')
  await until('special','document.documentElement.classList.contains("theme-peach")')
  const peach=await shot('appearance')
  assert.notEqual(peach.canvas,home.canvas)
  await click('深色')
  await until('dark','document.documentElement.classList.contains("dark")')
  await click('浅色')
  await click('关闭设置')
  await click('Gravitas 首页')
  await until('home','document.querySelector("#workbench-title")')
  assert.equal((await shot('green')).canvas,home.canvas)
  const persisted=await run('window.electronAPI.getSettings().then(s=>[s.themeMode,s.studioThemeSelected])')
  assert.deepEqual(persisted,['light',true])
  if(!restart) {
    await appearance()
    await click('选择蜜桃奶油主题')
    await until('saved', 'window.electronAPI.getSettings().then(s=>s.themeMode==="special"&&s.themeStyle==="peach"&&s.studioThemeSelected)')
  }
  writeFileSync(dir+(restart?'/second-pass':'/first-pass'),hash)
  log({pass:true,restart})
  if(!restart)app.relaunch()
}
