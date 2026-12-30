// 只在独立 Stable QA 包中使用，输入为预先筛选、重定位的本地试点样本。
import assert from 'node:assert/strict'
import { app } from 'electron'
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { getConfigDir } from '../../apps/electron/src/main/lib/config-paths'
import { getProjectDb } from '../../apps/electron/src/main/lib/project-sqlite-store'
import { bindWorkspaceToProject } from '../../apps/electron/src/main/lib/project-workspace-bindings'
import { getAgentSessionMeta, getAgentSessionTranscriptSDKMessages } from '../../apps/electron/src/main/lib/agent-session-manager'
import { ElectronRuntimeWorkspaceStore } from '../../apps/electron/src/main/lib/agent-runtime/runtime-services'
import { updateSettings } from '../../apps/electron/src/main/lib/settings-service'

const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
export async function checkDesktop(win, dir) {
  const root = dir + '/profile/owner-config'
  const meta = JSON.parse(readFileSync(app.getAppPath()+'/package.json','utf8'))
  assert(app.isPackaged && meta.gravitasTestBuild && meta.gravitasTestProfileName === 'Gravitas Stable QA')
  assert.equal(getConfigDir(),root)
  assert.equal(app.getPath('userData'),dir+'/profile/electron')
  const hash = createHash('sha256').update(require('original-fs').readFileSync(app.getAppPath())).digest('hex')
  assert.equal(hash,readFileSync(dir+'/fingerprints','utf8').slice(0,64))
  const web=win.webContents
  web.setBackgroundThrottling(false)
  web.session.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(_,done)=>done({cancel:true}))
  const log=value=>appendFileSync(dir+'/results',JSON.stringify(value)+'\n')
  const restart=existsSync(dir+'/first-pass')
  const rows=JSON.parse(readFileSync(dir+'/cases.json','utf8'))
  const db=getProjectDb()
  const run=source=>web.executeJavaScript(source,true)
  const q=JSON.stringify
  const sel=name=>'document.querySelector('+q('[aria-label="'+name+'"]')+')'
  const button=name=>'[...document.querySelectorAll("button")].find(b=>b.offsetWidth && !b.disabled && (b.getAttribute("aria-label")==='+q(name)+' || b.textContent.trim()==='+q(name)+'))'
  async function ready(step,expression) {
    for(let i=0;i<80;i++) {
      if(await run('Boolean('+expression+')'))return
      await wait(120)
    }
    log({failed:step,stats:await run('[document.querySelectorAll("button").length,document.querySelectorAll("section[data-project-id]").length,document.querySelectorAll("[data-message-role]").length,document.querySelectorAll("[role=alert]").length]')})
    throw Error('M04 '+step)
  }
  async function click(name) {
    const target=button(name)
    await ready(name,target)
    await run(target+'.click()')
    await wait(250)
  }
  async function pick(name,value) {
    const el=sel(name)
    await ready(name,'[...('+el+'?.options??[])].some(o=>o.value==='+q(value)+')')
    await run('(()=>{const s='+el+';s.value='+q(value)+';s.dispatchEvent(new Event("change",{bubbles:true}))})()')
    await wait(230)
  }
  log({version:app.getVersion(),restart,boot:process.pid})
  assert.equal(rows.length,4)
  for(const row of rows) {
    const {project,workspace,id,k}=row
    const session=getAgentSessionMeta(id)
    assert(session && session.projectId===project && session.workspaceId===workspace)
    if(!restart) {
      db.prepare("INSERT OR IGNORE INTO projects (id,title,description,status,created_at,updated_at) VALUES (?,?,'','active',?,?)").run(project,'M04 QA '+k,Date.now(),Date.now())
      assert(bindWorkspaceToProject(project,workspace))
    }
    assert.equal(!!session.archived,!restart)
    assert(getAgentSessionTranscriptSDKMessages(id).length>0)
  }
  updateSettings({onboardingCompleted:true,tutorialBannerDismissed:true,themeMode:'light'})
  const loaded=new Promise(resolve=>web.once('did-finish-load',resolve))
  web.reload()
  await loaded
  win.setContentSize(1440,860)
  await wait(1800)
  if(await run('Boolean('+button('返回全部项目')+')')) await click('返回全部项目')
  else {
    if(await run('Boolean('+button('Gravitas 首页')+')'))await click('Gravitas 首页')
    await click('全部项目')
  }
  let images=0
  for(const [i,row] of rows.entries()) {
    const {project,workspace,id,k}=row
    const card='document.querySelector('+q('section[data-project-id="'+project+'"]')+')'
    await ready('card',card)
    await run('[...'+card+'.querySelectorAll("button")].find(b=>b.textContent.trim()==="继续工作").click()')
    await ready('desk',button('会话历史'))
    if(await run('Boolean('+sel('当前执行环境')+')'))await pick('当前执行环境',q([workspace,'default']))
    await click('会话历史')
    if(!restart) {
      await pick('已归档对话',id)
      const preview=sel('归档预览')
      await ready('readonly',preview+'?.querySelector("[data-message-role=user]") && '+preview+'.querySelector("[data-message-role=assistant]")')
      assert(getAgentSessionMeta(id).archived)
      assert(!await run(preview+'.querySelector("[data-input-mode]")!==null'))
      await click('恢复并打开')
    } else await pick('项目会话',id)
    const active='document.querySelector('+q('[data-studio-session="'+id+'"]')+')'
    await ready('opened',active+'?.querySelector("[data-message-role=user]") && '+active+'.querySelector("[data-message-role=assistant]")')
    assert(!getAgentSessionMeta(id).archived)
    if(row.historyOnly) {
      const diff=active+'.querySelector('+q('[title="仅查看当时记录的差异，不打开旧目录"]')+')'
      await ready('history-only',diff)
      const external='[title^="在右侧预览 "][title*="/.proma/agent-workspaces/"]'
      assert(!await run(active+'.querySelector('+q(external)+')!==null'))
      await run(diff+'.click()')
      await ready('inline-diff',diff+'.getAttribute("aria-expanded")==="true"')
      await run(diff+'.click()')
      await ready('collapse',diff+'.getAttribute("aria-expanded")==="false"')
      log({historyOnly:true,sample:i})
    }
    if(row.image) {
      const img=active+'.querySelector("img[src^=\'data:image\'][class*=cursor-pointer]")'
      await ready('thumbnail',img+'?.naturalWidth>0')
      await run(img+'.click()')
      await ready('preview','[...document.images].filter(x=>x.src==='+img+'.src && x.naturalWidth>0 && x.offsetWidth>0).length>=2')
      images++
      web.sendInputEvent({type:'keyDown',keyCode:'Escape'})
      web.sendInputEvent({type:'keyUp',keyCode:'Escape'})
      await wait(380)
    }
    const context=new ElectronRuntimeWorkspaceStore().resolveWorkspaceContext({workspaceId:workspace,sessionId:id})
    assert.equal(realpathSync(context.cwd),realpathSync(root+'/pilot-'+k))
    assert.equal(readFileSync(context.cwd+'/marker','utf8'),String(k))
    log({sample:i,opened:true,cwd:true,image:row.image,archived:false})
    await click('返回全部项目')
  }
  assert(images>0)
  writeFileSync(dir+(restart?'/second-pass':'/first-pass'),hash)
  log({pass:true,restart,images})
}
