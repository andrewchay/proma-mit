// 只在独立 Stable QA 包中使用，输入为预先筛选、重定位的本地试点样本。
import assert from 'node:assert/strict'
import { app } from 'electron'
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { getConfigDir } from '../../apps/electron/src/main/lib/config-paths'
import { getProjectDb } from '../../apps/electron/src/main/lib/project-sqlite-store'
import { bindWorkspaceToProject } from '../../apps/electron/src/main/lib/project-workspace-bindings'
import { getAgentSessionMeta, getAgentSessionTranscriptSDKMessages } from '../../apps/electron/src/main/lib/agent-session-manager'
import { createChannel, listChannels } from '../../apps/electron/src/main/lib/channel-manager'
import { getSettings, updateSettings } from '../../apps/electron/src/main/lib/settings-service'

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
  // 两个离线渠道，仅验证模型选择与会话归属，不发送消息。
  const longName='QA-B-长名称模型-012345678901234567890123456789'
  function fixture(name) {
    if(restart)return listChannels().find(c=>c.name===name).id
    return createChannel({name,provider:'openai',baseUrl:'http://127.0.0.1:1/v1',apiKey:'qa-only',enabled:true,
      models:[{id:name,name,enabled:true},{id:'qa-off',name:'qa-off',enabled:false}]}).id
  }
  const first=fixture('QA-A'), second=fixture(longName)
  if(!restart)updateSettings({agentRuntime:'pi',agentChannelIds:[first],agentChannelId:first,agentModelId:'QA-A'})
  const trigger='[...document.querySelectorAll("[aria-label=切换模型]")].find(b=>b.offsetWidth && b.closest(".gv-chat,.gv-session"))'
  async function visibleModel(name){
    await ready('当前对话模型 '+name,trigger+'?.textContent.trim()==='+q(name))
    await wait(300)
    assert(await run('(()=>{const el='+trigger+';const r=el.getBoundingClientRect();return r.width>54 && el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))})()'))
  }
  async function switchModel(name){
    await run(trigger+'.click()')
    await ready('选择模型',button(name))
    assert(!await run('document.querySelector("[role=dialog]").innerText.includes("qa-off")'))
    await click(name)
    await visibleModel(name)
  }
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
    await click('会话与工具')
    const drawer=sel('会话与项目')
    const jump='document.querySelector('+q('[data-session-project="'+project+'"] [data-resume-session="'+id+'"]')+')'
    await ready('project shortcut '+i,jump)
    const displayedTitle=await run(jump+'.title')
    assert(displayedTitle && Array.from(displayedTitle).length<=80 && !/DEFER_TITLE|根据下面一轮对话生成一个简洁/.test(displayedTitle))
    assert(await run(drawer+'.scrollWidth<='+drawer+'.clientWidth && '+sel('筛选项目与会话')+'.offsetWidth>60'))
    assert.equal(await run('getComputedStyle('+sel('新建个人对话')+').backgroundColor'),'rgb(23, 106, 78)')
    if(i===0){
      await click('工作空间与会话管理')
      const manager = 'document.querySelector("aside.gv-shell[aria-label=工作空间与会话管理]")'
      await ready('workspace management',manager+'?.querySelector("[data-managed-workspace]")')
      assert(await run(manager+'.scrollWidth<='+manager+'.clientWidth'))
      await click('个人对话')
      await ready('personal management',manager+'?.querySelector("nav button:nth-child(2)[aria-pressed=true]")')
      await click('工作空间')
      await ready('workspace management again',manager+'?.querySelector("[data-managed-workspace]")')
      await click('返回会话与项目')
      await click('已归档')
      await ready('archive management',manager+' && '+button('返回活跃'))
      await click('返回活跃')
      await click('返回会话与项目')
      await ready('management return',jump)
    }
    await run(jump+'.click()')
    const thread='document.querySelector('+q('[data-studio-session="'+id+'"]')+')'
    await ready('direct project '+i,sel('项目工作台')+' && !'+drawer+' && '+thread+'?.querySelector("[data-message-role=assistant]")')
    if(i===0){
      win.setContentSize(1120,820)
      await wait(350)
      await visibleModel(restart?longName:'QA-A')
      if(!restart)await switchModel(longName)
      const item=getAgentSessionMeta(id)
      assert.equal(item.channelId,second)
      assert.equal(item.modelId,longName)
      for(const [projectId,modelId] of [['wrong','QA-A'],[project,'qa-off'],[project,longName]]){
        const args=[id,{projectId,workspaceId:item.workspaceId},{channelId:first,modelId}]
        assert(await run('window.electronAPI.updateProjectSessionModel(...'+q(args)+').then(()=>false,()=>true)'))
      }
      assert.equal(getAgentSessionMeta(id).channelId,second)
      win.setContentSize(1440,820)
      await wait(300)
    }
    if(i===1)await visibleModel('QA-A')
    await click('完整对话')
    const bar='document.querySelector(".gv-bar")'
    await ready('project conversation '+i,sel('返回项目工作台')+' && '+bar+'?.innerText.includes('+q('QA Project '+(projects.indexOf(project)+1))+') && document.querySelector(".gv-session [data-message-role=assistant]")')
    assert.equal(await run(bar+'.innerText.includes("个人空间")'),false)
    assert(await run('Array.from(document.querySelectorAll(".gv-session-head [title]")).some(el=>el.title==='+q(displayedTitle)+')'))
    if(i===0)await visibleModel(longName)
    await click('返回项目工作台')
    await ready('same project thread '+i,thread+'?.querySelector("[data-message-role=assistant]")')
    if(i===0)await visibleModel(longName)
    await click('Gravitas 首页')
    await click('全部项目')
    const card='document.querySelector('+q('section[data-project-id="'+project+'"]')+')'
    await ready('project '+i,card)
    await run('[...'+card+'.querySelectorAll("button")].find(b=>b.textContent.trim()==="继续工作").click()')
    await click('项目工作')
    const count='document.querySelectorAll("[data-project-work]").length'
    await ready('work list',sel('工作目标')+' && !document.querySelector("[role=alert]") && document.body.innerText.indexOf("正在读取…")<0')
    const recent = 'document.querySelector("[data-latest-session]")'
    assert.equal(await run(recent+'.dataset.latestSession'),id)
    if(i<2){
      assert.equal(await run(count),restart?2:0)
      if(!restart){
        for(const convert of [false,true]){
          if(convert)await pick('工作来源',id)
          await run('(()=>{const el='+sel('工作目标')+';Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(el,'+q(convert?'复查历史':'独立目标')+');el.dispatchEvent(new Event("input",{bubbles:true}))})()')
          await click(convert?'确认将会话转为工作':'确认新建工作')
          await ready('detail','document.querySelector("[data-work-detail]")')
          await click('返回工作列表')
        }
      }
      assert.equal(await run(count),2)
      const linked=await run('window.electronAPI.listGoals().then(items=>items.filter(item=>item.work?.projectId==='+q(project)+').map(item=>item.work.source.sessionId??null))')
      assert.deepEqual(linked.sort(),[id,null].sort())
      await click('继续来源会话')
    }else{
      assert.equal(await run(count),0)
      assert(await run('document.body.innerText.includes("无需新建工作")'))
      await run('[...'+sel('继续项目会话')+'.querySelectorAll("button")].find(b=>b.textContent.trim()==="继续上次会话" && !b.disabled).click()')
    }
    await ready('resume '+i,'document.querySelector('+q('[data-studio-session="'+id+'"]')+')?.querySelector("[data-message-role=user]")')
    await click('会话历史')
    await ready('scope',sel('项目会话'))
    const choices=await run('[...'+sel('项目会话')+'.options].map(o=>o.value).filter(Boolean)')
    assert.deepEqual(choices.sort(),rows.filter(r=>r.project===project && !r.archived && !r.parent).map(r=>r.id).sort())
    await pick('项目会话',id)
    const active='document.querySelector('+q('[data-studio-session="'+id+'"]')+')'
    await ready('open '+i,active+'?.querySelector("[data-message-role=user]") && '+active+'.querySelector("[data-message-role=assistant]")')
    log({restart,opened:i+1})
  }
  if(restart){
    await click('Gravitas 首页')
    await click('全部项目')
    const project=samples[0].project
    const card='document.querySelector('+q('section[data-project-id="'+project+'"]')+')'
    await ready('draft project',card)
    await run('[...'+card+'.querySelectorAll("button")].find(b=>b.textContent.trim()==="继续工作").click()')
    await ready('draft',sel('起草项目问题'))
    await visibleModel('QA-A')
    await switchModel(longName)
    await run('(()=>{const el='+sel('起草项目问题')+';Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(el,"QA 草稿");el.dispatchEvent(new Event("input",{bubbles:true}))})()')
    await click('带入新对话')
    await ready('draft session','document.querySelector("[data-studio-session] [data-input-mode=agent]")')
    await visibleModel(longName)
    const id=await run('document.querySelector("[data-studio-session]").dataset.studioSession')
    assert(!rows.some(r=>r.id===id))
    assert.equal(getAgentSessionMeta(id).channelId,second)
    assert.equal(getAgentSessionMeta(id).modelId,longName)
    await switchModel('QA-A')
    assert.equal(getAgentSessionMeta(id).channelId,first)
    assert.equal(getAgentSessionMeta(id).modelId,'QA-A')
    assert.equal(getAgentSessionTranscriptSDKMessages(id).length,0)
    assert.equal(getAgentSessionMeta(samples[0].id).channelId,second)
  }
  assert.equal(getSettings().agentChannelId,first)
  assert.equal(getSettings().agentModelId,'QA-A')
  assert.deepEqual(getSettings().agentChannelIds,[first])
  assert.equal(await run('window.electronAPI.proactive.listSchedules().then(r=>r.length)'),0)
  log({version:app.getVersion(),hash,restart,projectModel:true,draftModel:restart,drawerProjects:samples.length,works:await run('window.electronAPI.listGoals().then(r=>r.length)'),projects:projects.length,rows:rows.length,children:rows.filter(r=>r.parent).length,pass:true})
  writeFileSync(dir+(restart?'/second-pass':'/first-pass'),hash)
  if(!restart)app.relaunch()
}
