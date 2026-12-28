import assert from 'node:assert/strict'
import {readFileSync,writeFileSync,rmSync} from 'node:fs'
import {WorkspaceRoomStore,roomKey,beginRound} from '../../apps/electron/src/main/lib/workspace-room'
import {RoomFileWatches} from '../../apps/electron/src/main/lib/workspace-room-file-watch'
import {saveProjectOwnerGoalDraft} from '../../apps/electron/src/main/lib/project-owner-goal-service'
import {transferRoomReport} from '../../apps/electron/src/main/lib/workspace-room-transfer'
import {digest} from '../../apps/electron/src/main/lib/workbench-file-source'

// 通过实际 Owner、SQLite、文件授权和磁盘读取验证。只替换一个卡住的探针和时钟样本。
export async function checkWatches(dir,ids,log) {
  const root=dir+'/rooms'
  const store=new WorkspaceRoomStore(root)
  const grants=dir+'/grants'
  const watcher=new RoomFileWatches(store,grants,()=>{})
  const scopes=ids.map(projectId=>({workspaceId:'qa',projectId}))
  const read=i=>store.read(roomKey(scopes[i]))
  const watch=i=>read(i).transfers[0].fileWatch.id
  const state=i=>store.watchHealth(read(i))[watch(i)]
  for(const [i,scope] of scopes.entries()) {
    saveProjectOwnerGoalDraft(scope.projectId,0,{objective:'核对表格',constraints:[],acceptanceCriteria:[]})
    const file=dir+'/sample-'+i+'.csv'
    writeFileSync(file,'51/75')
    const src={id:'x',sourceId:'file-'+digest(file),version:digest('51/75'),adapter:'file',allowArchive:true,text:'51/75',title:'样本',location:'A1',capturedAt:1,gaps:[]}
    const r=store.change(roomKey(scope),0,room=>{
      const round=agent=>{
        const id=beginRound(room,'审核',agent,'mock',[src])
        Object.assign(room.rounds.at(-1).replies[0],{state:'done',message:'51/75',citations:['x']})
        return id
      }
      const roundId=round('analyst'),reviewId=round('reviewer')
      room.rounds.at(-1).edit={version:1,draftId:roundId,paragraphId:'p'}
      room.rounds.at(-1).replies[0].approvesEdit=true
      room.reports.push({artifactId:'a',version:2,baseVersion:1,at:1,paragraphs:[{id:'p',agent:'analyst',roundId,reviewId}]})
    })
    const cmd={kind:'transfer',destination:'owner',artifactId:'a',version:2,revision:r.revision}
    const preview=await transferRoomReport(store,scope,'qa',cmd,()=>{})
    await transferRoomReport(store,scope,'qa',{...cmd,token:preview.token},()=>{})
    await watcher.start(scope,read(i).transfers[0].id,read(i).revision,file,()=>{})
  }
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
  await watcher.sweep(scopes)
  wait.resolve('late')
  await new Promise(resolve=>setTimeout(resolve,30))
  assert.equal(state(0).state,'ok')
  assert.equal(read(0).revision,revision)
  store.change(roomKey(scopes[0]),revision,r=>{r.paused=true})
  assert.equal(state(0).state,'paused')
  store.change(roomKey(scopes[0]),read(0).revision,r=>{r.transfers[0].fileWatch.expiresAt=1})
  rmSync(dir+'/sample-1.csv')
  await watcher.sweep(scopes)
  assert.equal(state(0).state,'expired')
  assert.equal(state(1).state,'unavailable')
  log({watches:['unknown','overdue','recovered','timeout','other-progress','late-ignored','paused','expired','unavailable'],revision})
}
