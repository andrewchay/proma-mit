// 仅隔离 Stable QA。使用旧配置启动，按实际按钮往返二级页面。
import assert from 'node:assert/strict'
import { app } from 'electron'
import { appendFileSync, writeFileSync, existsSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { getConfigDir } from '../../apps/electron/src/main/lib/config-paths'
import { directory, preferences } from '../../apps/electron/src/renderer/atoms/settings-directory'
import { getSettings, updateSettings } from '../../apps/electron/src/main/lib/settings-service'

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
    await wait(200)
  }
  web.session.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(_,done)=>done({cancel:true}))
  async function shot(name){
    writeFileSync(dir+'/'+(restart?'restart-':'')+name+'.png',(await web.capturePage()).toPNG())
  }
  const q=JSON.stringify
  const el=selector=>'document.querySelector('+q(selector)+')'
  const search=el('input[aria-label=搜索设置]')
  async function find(text) {
    await run('(()=>{const input='+search+';Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(input,'+q(text)+');input.dispatchEvent(new Event("input",{bubbles:true}))})()')
    await wait(75)
  }
  async function page(id){
    const target=el('[data-settings-page="'+id+'"]')
    await until(id,target+'?.offsetWidth && !'+target+'.innerText.includes("正在载入设置")')
    assert(await run(target+'.innerText.trim().length>0'),id)
    return target
  }
  async function toggle(label,checked){
    const target=el('[role=switch][aria-label="'+label+'"]')
    await until(label,target+'?.offsetWidth && !'+target+'.disabled')
    if(await run(target+'.getAttribute("aria-checked")')!==String(checked))await click(label)
    await until(label+' 同步',target+'.getAttribute("aria-checked")==='+q(String(checked)))
  }
  async function checkSaved(){
    const saved=getSettings()
    assert.equal(saved.themeMode,'special')
    assert.equal(saved.themeStyle,'peach')
    assert.equal(saved.studioThemeSelected,true)
    assert.equal(saved.markdownFontSize,'large')
    assert.equal(saved.notificationsEnabled,false)
    assert.equal(saved.stickyUserMessageEnabled,true)
    assert.equal(await run('document.documentElement.style.getPropertyValue("--md-preview-font-size")'),'17px')
  }
  if(!restart)updateSettings({onboardingCompleted:true,tutorialBannerDismissed:true,themeMode:'light',markdownFontSize:'medium',notificationsEnabled:true,stickyUserMessageEnabled:false})
  const loaded=new Promise(resolve=>web.once('did-finish-load',resolve))
  web.reload()
  await loaded
  win.setContentSize(1280,850)
  await wait(1800)
  await click('Gravitas 首页')
  await until('首页',el('#workbench-title'))
  if(restart) {
    await checkSaved()
    await until('重启恢复主题','document.documentElement.classList.contains("theme-peach")')
    await shot('home')
  }
  await click('设置与账户')
  await until('偏好入口',search)
  await shot('directory')
  assert.equal(await run('document.querySelectorAll("[aria-label=偏好分组] button").length'),preferences.length)
  if(!restart){
    for(const group of preferences){
      await click(group)
      for(const [,category,label] of directory)if(category===group)assert(await run('!!'+button('打开 '+label)),label)
    }
    await find('图标颜色')
    await run(search+'.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}))')
    await page('appearance')
    await click('关闭设置')
    for(const [id,,label] of directory){
      await find(label)
      await click('打开 '+label)
      const container=await page(id)
      log({opened:id,inline:await run('!!'+container+'.closest(".gv-preferences")')})
      await run(container+'.querySelector("[aria-label=关闭设置]").click()')
      await until('关闭 '+id,'!'+container)
      await find('')
    }
  }
  await click('快速调整桌面通知')
  await page('notifications')
  if(!restart)await toggle('桌面通知',false)
  assert(await run(el('[role=switch][aria-label=通知提示音]')+'.disabled'))
  await click('通用与外观')
  await click('打开 通用设置')
  await page('general')
  if(!restart)await toggle('消息悬浮置顶条',true)
  assert.equal(await run(el('[role=switch][aria-label=消息悬浮置顶条]')+'.getAttribute("aria-checked")'),'true')
  await click('关闭设置')
  await click('快速调整外观')
  await page('appearance')
  const cards=await run('[...document.querySelectorAll("[data-theme-id]")].map(b=>[b.dataset.themeId,b.getAttribute("aria-label")])')
  assert.equal(new Set(cards.map(([id])=>id)).size,18)
  const colors=new Set()
  for(const [id,label] of cards){
    await click(label)
    await until(id,'document.documentElement.classList.contains('+q('theme-'+id)+')')
    const palette=await run(`(()=>{
      const read=selector=>getComputedStyle(document.querySelector(selector)).color
      const icons=['.gv-brand svg','.gv-global .gv-tile svg','.gv-global [aria-current=page] svg','.gv-preferences .gv-topic [aria-pressed=true] svg','.gv-detail-head svg']
      return icons.map(read)
    })()`)
    assert.equal(new Set(palette).size,1,id+JSON.stringify(palette))
    colors.add(palette[0])
    assert.equal(getSettings().themeStyle,id)
    if(['ocean-dark','peach'].includes(id))await shot(id)
  }
  assert(colors.size>=15)
  await click('跟随系统')
  await until('系统主题','!document.documentElement.className.includes("theme-")')
  assert.equal(getSettings().themeMode,'system')
  await click('深色')
  await until('深色','document.documentElement.classList.contains("dark")')
  await click('浅色')
  await until('浅色','!document.documentElement.className.includes("dark")')
  await click('选择蜜桃奶油主题')
  await click('大')
  await checkSaved()
  win.setContentSize(920,760)
  await wait(350)
  assert(await run(el('.gv-preferences')+'.scrollWidth<='+el('.gv-preferences')+'.clientWidth'))
  await shot('narrow')
  await click('关闭设置')
  await click('快速调整模型配置')
  await page('channels')
  await shot('modal')
  assert.equal(await run('getComputedStyle(document.querySelector("[aria-label=设置目录] [aria-pressed=true] svg")).color'),await run('getComputedStyle(document.querySelector(".gv-brand svg")).color'))
  await click('关闭设置')
  await until('关闭配置','!document.querySelector("[data-settings-page=channels]")')
  log({version:app.getVersion(),hash,restart,groups:preferences.length,routes:restart?0:directory.length,themes:cards.length,iconColors:colors.size,modeCount:3,preferencesSaved:true,pass:true})
  writeFileSync(dir+(restart?'/second-pass':'/first-pass'),hash)
  if(!restart)app.relaunch()
}
