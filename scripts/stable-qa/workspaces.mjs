// 只在独立 Stable QA 包中使用，输入为预先筛选、重定位的本地试点样本。
import assert from 'node:assert/strict'
import { app } from 'electron'
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { getConfigDir } from '../../apps/electron/src/main/lib/config-paths'
import { getProjectDb } from '../../apps/electron/src/main/lib/project-sqlite-store'
import { bindWorkspaceToProject } from '../../apps/electron/src/main/lib/project-workspace-bindings'
import { getAgentSessionMeta, getAgentSessionTranscriptSDKMessages } from '../../apps/electron/src/main/lib/agent-session-manager'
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
    throw Error('工作空间 '+step)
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
  assert(rows.length > 0)
  const projects = [...new Set(rows.map(r=>r.project))]
  if(!restart) {
    for(const [i,id] of projects.entries()){
      const {workspace}=rows.find(r=>r.project===id)
      db.prepare("INSERT INTO projects (id,title,description,status,created_at,updated_at) VALUES (?,?,'','active',?,?)").run(id,'QA Project '+(i+1),Date.now(),Date.now())
      assert(bindWorkspaceToProject(id,workspace))
    }
  }
  updateSettings({onboardingCompleted:true,tutorialBannerDismissed:true,themeMode:'light',agentWorkspaceId:rows[0].workspace})
  const loaded=new Promise(resolve=>web.once('did-finish-load',resolve))
  web.reload()
  await loaded
  win.setContentSize(1440,820)
  await wait(1700)
  for(const r of rows){
    const item=getAgentSessionMeta(r.id)
    assert(item && item.workspaceId===r.workspace && item.projectId===r.project && !!item.archived===r.archived)
    assert.equal(item.parentSessionId??null,r.parent)
    assert.equal(item.knowledgeScopeMode,'none')
    assert.equal(getAgentSessionTranscriptSDKMessages(r.id).length,2)
  }
  const samples=rows.filter(row=>row.sample)
  assert.equal(samples.length,projects.length)
  for(const [i,{project,id}] of samples.entries()){
    await click('Gravitas 首页')
    await click('全部项目')
    const card='document.querySelector('+q('section[data-project-id="'+project+'"]')+')'
    await ready('project '+i,card)
    await run('[...'+card+'.querySelectorAll("button")].find(b=>b.textContent.trim()==="继续工作").click()')
    await click('会话历史')
    await ready('scope',sel('项目会话'))
    const choices=await run('[...'+sel('项目会话')+'.options].map(o=>o.value).filter(Boolean)')
    assert.deepEqual(choices.sort(),rows.filter(r=>r.project===project && !r.archived && !r.parent).map(r=>r.id).sort())
    await pick('项目会话',id)
    const active='document.querySelector('+q('[data-studio-session="'+id+'"]')+')'
    await ready('open '+i,active+'?.querySelector("[data-message-role=user]") && '+active+'.querySelector("[data-message-role=assistant]")')
    log({restart,opened:i+1})
  }
  assert.equal(await run('window.electronAPI.proactive.listSchedules().then(r=>r.length)'),0)
  log({version:app.getVersion(),hash,restart,projects:projects.length,rows:rows.length,children:rows.filter(r=>r.parent).length,pass:true})
  writeFileSync(dir+(restart?'/second-pass':'/first-pass'),hash)
  if(!restart)app.relaunch()
}
