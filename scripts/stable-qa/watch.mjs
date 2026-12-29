import {checkGuidancePanel} from './scope.mjs'
import {addReviewFixture,checkReviewPanel} from './review.mjs'
import {verifyStudio} from './studio.mjs'
import {createAgentWorkspace} from '../../apps/electron/src/main/lib/agent-workspace-manager'
import {bindWorkspaceToProject} from '../../apps/electron/src/main/lib/project-workspace-bindings'
import {getProjectDb,createProject} from '../../apps/electron/src/main/lib/project-sqlite-store'
import assert from 'node:assert/strict'
import {existsSync,readFileSync,writeFileSync,rmSync} from 'node:fs'
import {WorkspaceRoomStore,roomKey,beginRound} from '../../apps/electron/src/main/lib/workspace-room'
import {RoomFileWatches} from '../../apps/electron/src/main/lib/workspace-room-file-watch'
import {saveProjectOwnerGoalDraft} from '../../apps/electron/src/main/lib/project-owner-goal-service'
import {transferRoomReport} from '../../apps/electron/src/main/lib/workspace-room-transfer'
import {digest} from '../../apps/electron/src/main/lib/workbench-file-source'

// 通过实际 Owner、SQLite、文件授权和磁盘读取验证。只替换一个卡住的探针和时钟样本。
export async function checkWatches(dir,ids,log,wc,shot) {
  const root=dir+'/profile/owner-config/workspace-rooms'
  const store=new WorkspaceRoomStore(root)
  const grants=dir+'/profile/owner-config/workspace-file-grants'
  const watcher=new RoomFileWatches(store,grants,()=>{})
  const scopes=ids.map((projectId,i)=>{
    const workspaceId=createAgentWorkspace('核对环境'+i).id
    bindWorkspaceToProject(projectId,workspaceId)
    return {workspaceId,projectId}
  })
  const read=i=>store.read(roomKey(scopes[i]))
  const watch=i=>read(i).transfers[0].fileWatch.id
  const state=i=>store.watchHealth(read(i))[watch(i)]
  await seedWatches(dir,'sample',store,watcher,scopes,read)
  const studio=existsSync(dir+'/studio')
  if(studio) await verifyStudio(dir,wc,log,shot,scopes)
  store.change(roomKey(scopes[0]),read(0).revision,r=>addReviewFixture(r,r.evidence[0]))
  const revision=read(0).revision
  const file=root+'/health/'+watch(0)+'.json'
  const data=JSON.parse(readFileSync(file,'utf8'))
  rmSync(file)
  assert.equal(state(0).state,'unknown')
  data.lastAttempt=data.lastSuccess=Date.now()-180000
  writeFileSync(file,JSON.stringify(data))
  assert.equal(state(0).state,'overdue')
  await watcher.sweep(scopes)
  assert.equal(read(0).revision,revision)
  assert(state(0).gapTo>state(0).gapFrom)
  const wait=Promise.withResolvers()
  const last=state(1).lastSuccess
  const stalled=new RoomFileWatches(store,grants,()=>{},async g=>g.scope.projectId===ids[0]?wait.promise:digest(readFileSync(g.path)),300)
  await stalled.sweep(scopes)
  assert.equal(state(0).state,'timeout')
  assert(state(1).lastSuccess>last)
  const incidents=()=>getProjectDb().prepare("SELECT COUNT(*) AS n FROM project_owner_management_messages WHERE project_id=? AND event_id LIKE 'room-%-timeout-%'").get(ids[0]).n
  await stalled.sweep(scopes)
  assert.equal(incidents(),1)
  const run=js=>wc.executeJavaScript(js,true)
  const sleep=n=>new Promise(resolve=>setTimeout(resolve,n))
  const until=async js=>{
    for(let i=0;i<60;i++){
      try { if(await run(js)) return } catch {}
      await sleep(200)
    }
    await shot('unexpected',wc)
    log({fail:js,screen:await run('document.body.innerText.slice(0,1200)')})
    throw Error('未找到 '+js)
  }
  const click=async labels=>{
    const selector='Array.from(document.querySelectorAll("button")).find(b=>b.offsetWidth&&'+JSON.stringify(labels)+'.some(l=>b.getAttribute("aria-label")===l||b.textContent.trim()===l))'
    await until('!!'+selector)
    await run(selector+'.click();true')
  }
  await run("window.electronAPI.updateSettings({themeMode:'light',onboardingCompleted:true,tutorialBannerDismissed:true}).then(()=>true)")
  const loaded=new Promise(resolve=>wc.once('did-finish-load',resolve))
  wc.reload()
  await loaded
  await sleep(1000)
  if(studio){
    if (!await run('!!document.querySelector(".gv-hero")')) await click(['首页','打开首页'])
    await until(`!!document.querySelector('[data-watch-issue]')`)
    assert(await run(`document.querySelector('[data-watch-issue]').getBoundingClientRect().bottom<=innerHeight`))
    assert(!await run(`document.querySelector('.gv-columns').innerText.includes('暂时没有待处理事项')`))
    log({firstScreen:true})
  } else await click(['打开工作台','工作台'])
  await until('document.body.innerText.includes("检查中断")')
  await shot('attention',wc)
  await click(studio?['定位中断的文件检查']:['检查中断 · 1'])
  await until(`document.querySelector('[data-watch-state="timeout"]')?.closest('[data-room-ref]')===document.activeElement`)
  await shot('located',wc)
  log({located:true,incidents:incidents()})
  await watcher.sweep(scopes)
  wait.resolve('late')
  await new Promise(resolve=>setTimeout(resolve,30))
  assert.equal(state(0).state,'ok')
  assert.equal(read(0).revision,revision)
  await until(`document.querySelector('[data-watch-state="ok"]')?.innerText.includes('未覆盖时段')`)
  await shot('restored',wc)
  log({restored:true,sameRevision:revision})
  await checkReviewPanel({read:()=>read(0),run,until,shot,wc,log})
  await checkGuidancePanel({read:()=>read(0),run,until,shot,wc,log})
  store.change(roomKey(scopes[0]),read(0).revision,r=>{r.paused=true})
  assert.equal(state(0).state,'paused')
  store.change(roomKey(scopes[0]),read(0).revision,r=>{r.transfers[0].fileWatch.expiresAt=1})
  rmSync(dir+'/sample-1.csv')
  await watcher.sweep(scopes)
  assert.equal(state(0).state,'expired')
  assert.equal(state(1).state,'unavailable')
  log({watches:['unknown','overdue','recovered','timeout','other-progress','late-ignored','paused','expired','unavailable'],revision})
}

async function seedWatches(dir,prefix,store,watcher,scopes,read) {
  for(const [i,scope] of scopes.entries()) {
    saveProjectOwnerGoalDraft(scope.projectId,0,{objective:'核对表格',constraints:[],acceptanceCriteria:[]})
    const file=dir+'/'+prefix+'-'+i+'.csv'
    writeFileSync(file,'51/75')
    const src={id:'x',sourceId:'file-'+digest(file),version:digest('51/75'),adapter:'file',allowArchive:true,text:'51/75',title:'样本',location:'A1',capturedAt:1,gaps:[]}
    const r=store.change(roomKey(scope),0,room=>{
      const round=agent=>{
        const id=beginRound(room,'审核',agent,'mock',[src])
        Object.assign(room.rounds.at(-1).replies[0],{state:'done',message:'51/75',citations:['x']})
        return id
      }
      const paragraphs=Array.from({length:i===0?4:1},(_,index)=>{
        const id='p'+index
        const roundId=round('analyst'),reviewId=round('reviewer')
        room.rounds.at(-1).edit={version:1,draftId:roundId,paragraphId:id}
        room.rounds.at(-1).replies[0].approvesEdit=true
        return {id,agent:'analyst',roundId,reviewId}
      })
      room.reports.push({artifactId:'a',version:2,baseVersion:1,at:1,paragraphs})
    })
    const cmd={kind:'transfer',destination:'owner',artifactId:'a',version:2,revision:r.revision}
    const preview=await transferRoomReport(store,scope,'qa',cmd,()=>{})
    await transferRoomReport(store,scope,'qa',{...cmd,token:preview.token},()=>{})
    await watcher.start(scope,read(i).transfers[0].id,read(i).revision,file,()=>{})
  }
}

// 同一批文件变更，一份授权在读盘期间撤回，另一份跨进程继续。
export async function checkLateFile(dir,log,restart) {
  const record=dir+'/follow.json'
  const store=new WorkspaceRoomStore(dir+'/profile/owner-config/workspace-rooms')
  const grants=dir+'/profile/owner-config/workspace-file-grants'
  const watcher=new RoomFileWatches(store,grants,()=>{})
  const scopes=restart ? JSON.parse(readFileSync(record,'utf8')) : [0,1].map(i=>{
    const projectId=createProject({title:'E03 '+i,description:'合成对照'}).id
    const workspaceId=createAgentWorkspace('文件接手 '+i).id
    bindWorkspaceToProject(projectId,workspaceId)
    return {projectId,workspaceId}
  })
  const read=i=>store.read(roomKey(scopes[i]))
  const link=i=>read(i).transfers[0]
  const count=i=>getProjectDb().prepare('SELECT COUNT(*) AS n FROM project_owner_management_messages WHERE project_id=? AND event_id=?')
    .get(scopes[i].projectId,'room-'+link(i).id+'-changed').n
  if (!restart) {
    await seedWatches(dir,'follow',store,watcher,scopes,read)
    const started=Promise.withResolvers()
    const pending=Promise.withResolvers()
    const delayed=new RoomFileWatches(store,grants,()=>{},async grant=>{
      started.resolve()
      await pending.promise
      return digest(readFileSync(grant.path))
    })
    const sweep=delayed.sweep([scopes[0]])
    await Promise.race([started.promise,sweep.then(()=>assert.fail('未进入读取'))])
    delayed.stop(scopes[0],link(0).id,read(0).revision)
    writeFileSync(dir+'/follow-0.csv','60/75')
    pending.resolve()
    await sweep
    writeFileSync(record,JSON.stringify(scopes))
    assert.equal(count(1),0)
  } else {
    writeFileSync(dir+'/follow-1.csv','60/75')
    for(let repeat=0;repeat<3;repeat++) await watcher.sweep(scopes)
    assert.equal(link(1).state,'changed')
    assert.equal(count(1),1)
  }
  assert.equal(link(0).fileWatch.status,'stopped')
  assert.equal(count(0),0)
  for(const {projectId} of scopes) {
    assert.equal(getProjectDb().prepare('SELECT COUNT(*) AS n FROM agent_executions WHERE project_id=?').get(projectId).n,0)
  }
  log({scenario:'E03',restart,stopped:link(0).fileWatch.status,events:[count(0),count(1)],executions:0})
}
