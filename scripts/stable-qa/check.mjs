import {checkRestrictedSession} from './entry-replay.mjs'
import {checkVersionChoice} from './version-choice.mjs'
import {checkReuse} from './reuse.mjs'
import {checkHandoff} from './runtime-handoff.mjs'
import {checkReconnect} from './mcp-reconnect.mjs'
import {checkAttachmentRace} from './attachment-race.mjs'
import {checkDesktop as checkRoundtrip} from './roundtrip.mjs'
import {checkSpaces} from './dual-space.mjs'
import {checkDelegation} from './delegation.mjs'
import {checkOutcomes} from './outcomes.mjs'
import {checkTools} from './tools.mjs'
import {checkIndex,checkNotice} from './history.mjs'
import {checkGuidance,checkCoverage} from './scope.mjs'
import {checkReview} from './review.mjs'
import {checkAdoption} from './adoption.mjs'
import {checkDispatch,checkDispatchWindow} from './dispatch.mjs'
import {checkConversation} from './conversation.mjs'
import {verifyStudio} from './studio.mjs'
import {checkWatches,checkLateFile} from './watch.mjs'
import assert from 'node:assert/strict'
import {app,BrowserWindow} from 'electron'
import {createHash} from 'node:crypto'
import {appendFileSync,writeFileSync,readFileSync,existsSync} from 'node:fs'
import {createProject,getProject,listProjects} from '../../apps/electron/src/main/lib/project-sqlite-store'

const sha=file=>createHash('sha256').update(readFileSync(file)).digest('hex')
export async function checkDesktop(win,dir) {
  assert(app.isPackaged && app.getPath('userData')===dir+'/profile/electron')
  const asar=app.getAppPath()
  const meta=JSON.parse(readFileSync(asar+'/package.json','utf8'))
  assert(meta.gravitasTestBuild && meta.gravitasTestProfileName==='Gravitas Stable QA')
  const raw=require('original-fs')
  const fingerprint=createHash('sha256').update(raw.readFileSync(asar)).digest('hex')
  const [expected,prototype]=readFileSync(dir+'/fingerprints','utf8').split('\n').map(s=>s.slice(0,64))
  assert.equal(fingerprint,expected,'包已变化，须复验')
  assert.equal(sha(dir+'/reference.html'),prototype,'原型已变化，须复验')
  // 从旧版本复制的隔离数据仅进入往返测试，不能当作干净首启回执。
  if (existsSync(dir+'/profile/owner-config/e12.json')) {
    assert(existsSync(dir+'/roundtrip-mode'))
    return checkRoundtrip(win,dir)
  }
  const log=value=>appendFileSync(dir+'/events.jsonl',JSON.stringify(value)+'\n')
  const wc=win.webContents
  // 隔离包可能被其他窗口遮住，避免合成帧一直挂起。
  wc.setBackgroundThrottling(false)
  wc.setZoomFactor(1)
  win.setContentSize(1440,750)
  const metrics=async web=>web.executeJavaScript(`({width:innerWidth,height:innerHeight,dpr:devicePixelRatio,ready:document.readyState,bridge:!!window.electronAPI,text:document.body.innerText.length,theme:matchMedia('(prefers-color-scheme: dark)').matches,font:getComputedStyle(document.body).fontFamily})`)
  const capture=async (name,web)=>{
    // 页面布局先于合成器更新。等待两帧、字体和动画，防止截到上个页面。
    await web.executeJavaScript('document.fonts.ready.then(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true)))))')
    await new Promise(resolve=>setTimeout(resolve,650))
    writeFileSync(dir+'/'+name+'.png',(await web.capturePage()).toPNG())
  }
  const shot=async (name,web)=>{
    let timer
    try {
      await Promise.race([capture(name,web),new Promise((_,reject)=>{
        timer=setTimeout(()=>reject(Error('截图超时 '+name)),15000)
      })])
    } finally {clearTimeout(timer)}
  }
  const info=await metrics(wc)
  log({version:app.getVersion(),fingerprint,prototype,info})
  assert(info.width===1440&&info.height===750&&info.bridge&&info.text&&info.ready==='complete')
  const checkpoint=dir+'/projects.json'
  const restart=existsSync(checkpoint)
  await checkReconnect(dir,log,restart)
  await checkTools(dir,log,existsSync(checkpoint))
  await checkOutcomes(dir,log,existsSync(checkpoint))
  await checkAdoption(dir,log)
  await checkGuidance(dir,log)
  checkCoverage(dir,log)
  await checkReview(dir,log)
  await checkReview(dir,log,'limited')
  if (existsSync(checkpoint)) {
    checkConversation(dir,log)
    checkDispatch(dir,log)
    await checkRestrictedSession(wc,dir,log,restart)
    checkDispatchWindow(dir,log)
    const ids=JSON.parse(readFileSync(checkpoint,'utf8'))
    assert.equal(ids.length,2)
    assert.notEqual(ids[0],ids[1])
    ids.forEach((id,i)=>assert.equal(getProject(id)?.description,'样例'+i))
    checkReuse(dir,log,ids[0],fingerprint,prototype,true)
    if (existsSync(dir+'/studio')) await verifyStudio(dir,wc,log,shot)
    await shot('reopened',wc)
    await checkIndex(dir,ids[0],log)
    await checkNotice(dir,wc,log,shot,true)
    await checkDelegation(wc,dir,log,true)
    await checkLateFile(dir,log,true)
    checkSpaces(dir,log,true)
    await checkAttachmentRace(win,true)
    log({scenario:'E10',restart:true,drafts:2,attachments:[0,1]})
    await checkHandoff(dir,log,restart)
    checkVersionChoice(dir,log,restart)
    if(existsSync(dir+'/interrupt-after-handoff')) log({scenario:'E05',phase:'recovered',pid:process.pid})
    appendFileSync(dir+'/status','PASS restart\n')
    return
  }
  assert.equal(listProjects().length,0,'必须使用新配置')
  const ids=[0,1].map(i=>createProject({title:'同名项目',description:'样例'+i}).id)
  await shot('desktop',wc)
  await checkWatches(dir,ids,log,wc,shot)
  await checkIndex(dir,ids[0],log)
  await checkNotice(dir,wc,log,shot,false)
  const ref=new BrowserWindow({width:1440,height:750,show:false,frame:false,webPreferences:{partition:'reference',sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false}})
  try {
    await ref.loadFile(dir+'/reference.html')
    const web=ref.webContents
    await web.executeJavaScript('document.fonts.ready.then(()=>true)')
    const measure=async selectors=>web.executeJavaScript(`(${JSON.stringify(selectors)}).map(sel=>{const {x,y,width,height}=document.querySelector(sel).getBoundingClientRect();return [x,y,width,height].map(Math.round)})`)
    const home=['header','nav','.hero','.twocol']
    const initial=await measure(home)
    log({reference:await metrics(web),home:initial})
    await shot('home',web)
    await web.executeJavaScript("document.querySelector('header').style.setProperty('height','"+(initial[0][3]+8)+"px','important');true")
    const faulty=await measure(home)
    assert.equal(faulty[0][3]-initial[0][3],8)
    log({injected:faulty})
    await shot('fault',web)
    const loaded=new Promise(resolve=>web.once('did-finish-load',resolve))
    web.reload()
    await loaded
    await web.executeJavaScript('document.fonts.ready.then(()=>true)')
    assert.deepEqual(await measure(home),initial)
    await web.executeJavaScript("document.querySelector('[data-go=work]').click();true")
    log({work:await measure(['nav','#tabs','aside','#bottom','.chathead'])})
    await shot('work',web)
    const hashes=['home','fault','work'].map(name=>sha(dir+'/'+name+'.png'))
    assert.equal(new Set(hashes).size,3,'合成器仍显示旧帧，截图无效')
    log({distinctFrames:true})
  } finally {ref.destroy()}
  checkConversation(dir,log)
  checkDispatch(dir,log)
  await checkRestrictedSession(wc,dir,log,restart)
  checkDispatchWindow(dir,log)
  writeFileSync(checkpoint,JSON.stringify(ids))
  await checkDelegation(wc,dir,log,false)
  await checkLateFile(dir,log,false)
  checkSpaces(dir,log,false)
  await checkAttachmentRace(win,false)
  log({scenario:'E10',restart:false,drafts:2,attachments:[0,1]})
  checkReuse(dir,log,ids[0],fingerprint,prototype,false)
  await checkHandoff(dir,log,restart)
  checkVersionChoice(dir,log,restart)
  appendFileSync(dir+'/status','PASS first\n')
  // 只在指定本次隔离实物的故障实验中停止当前测试进程。
  const crash=dir+'/interrupt-after-handoff'
  if (existsSync(crash)) {
    assert.equal(readFileSync(crash,'utf8').trim(),fingerprint)
    assert(existsSync(dir+'/dispatch.json') && existsSync(dir+'/receiver.log'))
    log({scenario:'E05',phase:'before-kill',pid:process.pid})
    process.kill(process.pid,'SIGKILL')
  }
}
