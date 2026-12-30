import {afterAll,expect,mock,test} from 'bun:test'
import {outdatedReportRefs} from '@gravitas/shared'
import {recheckInputs,prepareFileRecheck} from './workspace-room-recheck'
import {RoomFileWatches} from './workspace-room-file-watch'
import {digest} from './workbench-file-source'
import {statSync,readFileSync,writeFileSync,symlinkSync,existsSync,mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import type {RoomEvidence,RoomTransferCommand} from '@gravitas/shared'
import {buildElectronMock} from './testing/electron-mock'
import {beginRound,observeRevision,roomKey,WorkspaceRoomStore} from './workspace-room'
import {RoomService} from './workspace-room-service'
import {syncRoomTransfers,transferRoomReport} from './workspace-room-transfer'

const root=mkdtempSync(join(tmpdir(),'room-transfer-'))
process.env.PROMA_TEST_CONFIG_DIR=root
mock.module('electron',()=>buildElectronMock())
const project=await import('./project-sqlite-store')
const goals=await import('./project-owner-goal-service')
const media=await import('./new-media/new-media-sqlite-store')
await project.initProjectDb()
afterAll(()=>{media.closeNewMediaDb();project.closeProjectDb();rmSync(root,{recursive:true,force:true})})
const source:RoomEvidence={sourceId:'sheet',id:'ref1',version:'file-1',adapter:'file',allowArchive:true,
  location:'指标!B3',text:'原始指标 51/75',title:'指标表',gaps:[],capturedAt:1}

function fixture() {
  const projectId=project.createProject({title:'月度核对',description:'合成资料'}).id
  const scope={projectId,workspaceId:'ws'}
  const store=new WorkspaceRoomStore(root)
  const id=roomKey(scope)
  const setup=store.change(id,0,r=>{
    const roundId=beginRound(r,'用户私密问题','analyst','测试',[source])
    Object.assign(r.rounds[0]!.replies[0]!,{state:'done',message:'建议分别列出两期分母',citations:[source.id]})
    const reviewId=beginRound(r,'复核','reviewer','测试',[source])
    const review=r.rounds[1]!
    review.edit={version:1,draftId:roundId,paragraphId:'p'}
    Object.assign(review.replies[0]!,{state:'done',approvesEdit:true,message:'已核对两期分母，分列正确。',citations:[source.id]})
    r.reports.push({artifactId:'report',version:2,baseVersion:1,at:1,paragraphs:[{id:'p',agent:'analyst',roundId,reviewId}]})
  })
  const read=()=>store.read(id)
  const act=(cmd:RoomTransferCommand,session='s')=>transferRoomReport(store,scope,session,cmd,()=>{})
  const move=(destination:'owner'|'storyboard',token?:string,session?:string)=>act({kind:'transfer',destination,version:2,artifactId:'report',revision:read().revision,token},session)
  const goal=(rev=0)=>goals.saveProjectOwnerGoalDraft(projectId,rev,{objective:'核对第 '+(rev+1)+' 期',constraints:[],acceptanceCriteria:[]})
  const observe=()=>syncRoomTransfers(store,scope)
  const messages=()=>project.getProjectDb().prepare("SELECT payload FROM project_owner_management_messages WHERE project_id=? AND event_id LIKE 'room-%'").all(projectId)
  return {setup,store,id,goal,read,move,act,observe,messages,scope}
}

test('G74 只接手已确认版本，事件幂等，换版提醒不复制原文',async()=>{
  const f=fixture()
  await expect(f.move('owner')).rejects.toThrow('目标')
  f.goal()
  const plan=(await f.move('owner'))!
  expect(f.messages()).toHaveLength(0)
  await expect(f.move('owner',plan.token,'different')).rejects.toThrow('重新预览')
  await f.move('owner',plan.token)
  await expect(f.move('owner',plan.token)).rejects.toThrow('已经提交')
  f.store.change(f.id,f.read().revision,r=>r.transfers![0]!.state='pending')
  f.observe()
  expect(f.messages()).toHaveLength(1)
  f.store.change(f.id,f.read().revision,r=>observeRevision(r,'elsewhere','2'))
  f.observe()
  expect(f.read().transfers![0]!.state).toBe('watching')
  f.store.change(f.id,f.read().revision,r=>observeRevision(r,source.sourceId,'file-2'))
  f.observe()
  f.observe()
  expect(f.read().transfers![0]!.state).toBe('changed')
  expect(f.messages()).toHaveLength(2)
  expect(JSON.stringify(f.messages())).not.toMatch(/原始指标|51\/75|私密问题|建议分别/)
  await expect(f.move('storyboard')).rejects.toThrow('换版')
})

test('G74 目标换版、用户停止或预览后修改不能沿用旧交接',async()=>{
  for(const stop of [false,true]){
    const f=fixture()
    f.goal()
    const old=(await f.move('owner'))!
    f.goal(1)
    await expect(f.move('owner',old.token)).rejects.toThrow('重新预览')
    await f.move('owner',(await f.move('owner'))!.token)
    if(stop) await f.act({kind:'stopOwner',revision:f.read().revision,id:f.read().transfers![0]!.id})
    else f.goal(2)
    f.observe()
    expect(f.read().transfers![0]!.state).toBe(stop?'cancelled':'blocked')
  }
})

test('G75 本机分镜仅写入一次，模拟回执丢失后重开只对账，证据换版阻断复用',async()=>{
  const f=fixture()
  const plan=(await f.move('storyboard'))!
  expect(plan.shots?.[0]?.subtitle).toBe(source.text)
  await f.move('storyboard',plan.token)
  const link=f.read().transfers![0]!
  expect(link.state).toBe('saved')
  expect(link.topicId).toBeTruthy()
  await expect(f.move('storyboard',plan.token)).rejects.toThrow('已经提交')
  const pending=f.store.change(f.id,f.read().revision,r=>{r.transfers![0]!.state='pending';delete r.transfers![0]!.topicId})
  await transferRoomReport(new WorkspaceRoomStore(root),f.scope,'new',{kind:'checkStoryboard',id:link.id,revision:pending.revision},()=>{})
  expect(f.read().transfers![0]!.topicId).toBe(link.topicId)
  expect(await media.listNewMediaRecords('editorial-storyboard')).toHaveLength(1)
  expect(await media.listNewMediaRecords('publication-job')).toHaveLength(0)
  f.store.change(f.id,f.read().revision,r=>observeRevision(r,source.sourceId,'file-2'))
  f.observe()
  expect(f.read().transfers![0]!.state).toBe('changed')
})

test('受控、未审及有未知动作的报告不可转交，确认绑定版本和目的地',async()=>{
  const f=fixture()
  f.goal()
  const p=(await f.move('owner'))!
  await expect(f.move('storyboard',p.token)).rejects.toThrow('重新预览')
  f.store.change(f.id,f.read().revision,r=>{r.evidence[0]!.adapter='mcp'})
  for(const dest of ['owner','storyboard'] as const) await expect(f.move(dest)).rejects.toThrow('受控')
  f.store.change(f.id,f.read().revision,r=>{r.evidence[0]!.adapter='file';delete r.reports[0]!.paragraphs[0]!.reviewId})
  await expect(f.move('storyboard')).rejects.toThrow('复核')
  f.store.change(f.id,f.read().revision,r=>{r.operations.push({id:'o',actor:'analyst',roundId:'r',target:'p',filter:'月份',value:'十二月',state:'unknown'})})
  await expect(f.move('owner')).rejects.toThrow('完成核对')
})

for (const resource of ['mcp','sqlite'] as const) test('席位读取限制在途撤销及重开 · '+resource,async()=>{
  const f=fixture()
  const service=new RoomService(f.store)
  const wait=Promise.withResolvers<void>()
  const access={id:f.id,sessionId:'s',sources:()=>[{...source,sourceId:'controlled',id:'secret',adapter:resource,allowArchive:false}],
    provider:()=>({fingerprint:'fp',destination:'qa',run:async()=>{await wait.promise;return JSON.stringify({message:'迟到结果',citations:[1]})}})}
  const ask={modelId:'m',channelId:'c',snapshotId:'snap',question:'核对',audience:'independent' as const}
  const preview=()=>service.request(access,{kind:'preview',revision:f.read().revision,ask}).preview!
  const deny=(allow:boolean)=>service.request(access,{kind:'resourceAccess',agent:'reviewer',revision:f.read().revision,allow,resource})
  service.request(access,{kind:'submit',revision:f.read().revision,token:preview().token})
  deny(false)
  expect(()=>deny(true)).toThrow()
  wait.resolve()
  await Bun.sleep(0)
  expect(f.read().rounds.at(-1)!.replies.map(m=>m.state)).toEqual(['done','failed'])
  expect(()=>preview()).toThrow('复核员')
  expect(new WorkspaceRoomStore(root).read(f.id).deniedResources?.reviewer).toEqual([resource])
  expect(service.request(access,{kind:'preview',revision:f.read().revision,ask:{...ask,audience:'analyst'}}).preview).toBeDefined()
  deny(true)
  expect(preview().contexts).toHaveLength(2)
})

test('改稿或复核读过未列入引文的受控材料也不得转交',async()=>{
  for(const i of [0,1]){
    const f=fixture()
    f.goal()
    f.store.change(f.id,f.read().revision,r=>{
      r.evidence.push({...source,id:'restricted',adapter:'sqlite',allowArchive:false,text:''})
      r.rounds[i]!.evidence.push('restricted')
    })
    for(const dest of ['owner','storyboard'] as const) await expect(f.move(dest)).rejects.toThrow('受控')
    expect(f.read().transfers).toBeUndefined()
  }
})

test('分镜落库前现场变化应安全撤销，重新确认前不写入',async()=>{
  const f=fixture()
  const preview=(await f.move('storyboard'))!
  const before=(await media.listNewMediaRecords('editorial-storyboard')).length
  const rev=f.read().revision
  const writing=f.move('storyboard',preview.token)
  f.store.change(f.id,rev+1,r=>{r.paused=true})
  await expect(writing).rejects.toThrow('未写入')
  expect(f.read().transfers?.[0]?.state).toBe('cancelled')
  expect((await media.listNewMediaRecords('editorial-storyboard')).length).toBe(before)
  f.store.change(f.id,f.read().revision,r=>{r.paused=false})
  expect((await f.move('storyboard'))!.token).not.toBe(preview.token)
})

async function watching() {
  const f=fixture()
  f.goal()
  const path=join(root,f.id+'.csv')
  const dir=join(root,'grants-'+f.id)
  const version=digest('before')
  writeFileSync(path,'before')
  f.store.change(f.id,f.read().revision,r=>{
    Object.assign(r.evidence[0]!,{sourceId:'file-'+digest(path),version})
  })
  await f.move('owner',(await f.move('owner'))!.token)
  const link=()=>f.read().transfers![0]!
  const w=new RoomFileWatches(f.store,dir,()=>{})
  const start=(file=path)=>w.start(f.scope,link().id,f.read().revision,file,()=>{})
  return {...f,w,link,start,path,dir,version}
}

test('后台检查仅能选原件，跨重启后发现换版，旧证据和分镜失效且只通知一次',async()=>{
  const f=await watching()
  await expect(f.start(f.path+'x')).rejects.toThrow('原文件')
  await f.move('storyboard',(await f.move('storyboard'))!.token)
  await f.start()
  expect(JSON.stringify(f.read())).not.toContain(f.path)
  const id=f.link().fileWatch!.id
  const restart=new RoomFileWatches(new WorkspaceRoomStore(root),f.dir,()=>{})
  await restart.sweep()
  expect(f.messages()).toHaveLength(1)
  writeFileSync(f.path,'after')
  await Promise.all([restart.sweep(),restart.sweep(),restart.check(f.scope,id)])
  await restart.sweep()
  expect(f.messages()).toHaveLength(2)
  expect(JSON.stringify(f.messages())).not.toContain(f.path)
  expect(f.read().transfers!.map(t=>t.state)).toEqual(['changed','changed'])
  expect(f.read().outdated).toContain(source.id)
  expect(existsSync(join(f.dir,id+'.json'))).toBe(false)
})

for (const mode of ['暂停','撤销','过期','解绑','目标换版'] as const) test('后台核验不采纳迟到版本 · '+mode,async()=>{
  const f=await watching()
  await f.start()
  let bound=true
  const check=new RoomFileWatches(f.store,f.dir,()=>{if(!bound) throw Error()},async()=>{
    if (mode==='撤销') f.w.stop(f.scope,f.link().id,f.read().revision)
    if (mode==='暂停') f.store.change(f.id,f.read().revision,r=>{r.paused=true})
    if (mode==='过期') f.store.change(f.id,f.read().revision,r=>{r.transfers![0]!.fileWatch!.expiresAt=1})
    if (mode==='解绑') bound=false
    if (mode==='目标换版') f.goal(1)
    return 'next'
  })
  await check.sweep()
  expect(f.messages()).toHaveLength(1)
  expect(f.read().outdated).toEqual([])
  if(mode==='暂停') {
    f.store.change(f.id,f.read().revision,r=>{r.paused=false})
    writeFileSync(f.path,'resumed')
    await f.w.sweep()
    expect(f.messages()).toHaveLength(2)
  } else expect(f.link().fileWatch!.status).toBe(mode==='过期'?'expired':'stopped')
})

for (const mode of ['替换为符号链接','删除','授权范围被改写']) test('无法核验原件时停止并要求复核 · '+mode,async()=>{
  const f=await watching()
  await f.start()
  if (mode==='授权范围被改写') {
    const path=join(f.dir,f.link().fileWatch!.id+'.json')
    writeFileSync(path,JSON.stringify({...JSON.parse(readFileSync(path,'utf8')),path:'elsewhere'}))
  } else {
    rmSync(f.path)
    if(mode==='替换为符号链接'){
      writeFileSync(f.path+'.other','before')
      symlinkSync(f.path+'.other',f.path)
    }
  }
  await f.w.sweep()
  expect(f.link().fileWatch!.status).toBe('unavailable')
  expect(f.messages()).toHaveLength(2)
  expect(f.read().outdated).toContain(source.id)
})

test('旧版受限会话首次读取时保护，撤销限制不回退格式，不覆盖未知格式',()=>{
  const f=fixture()
  const file=join(root,f.id+'.json')
  const old=JSON.parse(readFileSync(file,'utf8'))
  expect(old.id).toBe(f.id)
  old.deniedResources={reviewer:['sqlite']}
  writeFileSync(file,JSON.stringify(old))
  const restart=new WorkspaceRoomStore(root)
  const protectedRoom=restart.read(f.id)
  expect(protectedRoom.reports).toEqual(old.reports)
  expect(protectedRoom.deniedResources).toEqual(old.deniedResources)
  restart.change(f.id,protectedRoom.revision,r=>{delete r.deniedResources})
  expect(JSON.parse(readFileSync(file,'utf8')).id).toBeUndefined()
  const future=JSON.stringify({...old,schema:3})
  writeFileSync(file,future)
  expect(()=>new WorkspaceRoomStore(root).read(f.id)).toThrow('原件')
  expect(readFileSync(file,'utf8')).toBe(future)
})

test('换版已记录但提醒前退出，重开仅补齐同一个 Owner 事件，不再读取文件',async()=>{
  const f=await watching()
  await f.start()
  const {sourceId,id}=f.link().fileWatch!
  f.store.change(f.id,f.read().revision,r=>{
    r.transfers![0]!.fileWatch!.status='changed'
    observeRevision(r,sourceId,'next')
  })
  let reads=0
  const restart=new RoomFileWatches(new WorkspaceRoomStore(root),f.dir,()=>{},async()=>{reads++;return 'unused'})
  await restart.sweep()
  await restart.sweep()
  expect(f.link().state).toBe('changed')
  expect(f.messages()).toHaveLength(2)
  expect(reads).toBe(0)
  expect(existsSync(join(f.dir,id+'.json'))).toBe(false)
})

test('工作台先观察到换版时同步停止文件检查，不保留可继续访问的状态',async()=>{
  const f=await watching()
  await f.start()
  f.store.change(f.id,f.read().revision,r=>observeRevision(r,f.link().fileWatch!.sourceId,'next'))
  f.observe()
  expect(f.link().fileWatch!.status).toBe('stopped')
  await f.w.sweep()
  expect(f.messages()).toHaveLength(2)
})

test('授权前原路径被换成同内容的软链接，不能授权读取目标文件',async()=>{
  const f=await watching()
  rmSync(f.path)
  writeFileSync(f.path+'.other','before')
  symlinkSync(f.path+'.other',f.path)
  await expect(f.start()).rejects.toThrow('无法核验')
  expect(f.link().fileWatch).toBeUndefined()
  expect(existsSync(f.dir)).toBe(false)
})

test('授权文件遗失，重启后停止跟进并通知一次',async()=>{
  const f=await watching()
  await f.start()
  rmSync(join(f.dir,f.link().fileWatch!.id+'.json'))
  const restart=new RoomFileWatches(new WorkspaceRoomStore(root),f.dir,()=>{})
  await restart.sweep([f.scope])
  await restart.sweep([f.scope])
  expect(f.link().fileWatch!.status).toBe('unavailable')
  expect(f.messages()).toHaveLength(2)
  expect(f.read().outdated).toContain('ref1')
})

test('写入前中断可核对并重新预览，无法证明时保留待对账',async()=>{
  for (const preparingStoryboard of [true,undefined]) {
    const f=fixture()
    const id=crypto.randomUUID()
    const pending=f.store.change(f.id,f.read().revision,r=>{
      r.transfers=[{id,artifactId:'report',version:2,destination:'storyboard',evidenceRefs:['ref1'],
        state:'pending',preparingStoryboard,at:Date.now()}]
    })
    const attempt=transferRoomReport(new WorkspaceRoomStore(root),f.scope,'new',{kind:'checkStoryboard',id,revision:pending.revision},()=>{})
    if (preparingStoryboard) {
      await attempt
      expect(f.read().transfers![0]!.state).toBe('cancelled')
      expect((await f.move('storyboard'))?.token).toBeTruthy()
    } else {
      await expect(attempt).rejects.toThrow('保留待核对')
      await expect(f.move('storyboard')).rejects.toThrow('已经提交')
    }
  }
})

test('部分改写后仍显示另一段复核员追加的失效引用，修完才清除标记',()=>{
  const f=fixture()
  const path=join(root,f.id+'.json')
  const partial=f.store.change(f.id,f.read().revision,r=>{
    const current=r.reports[0]!
    const original=current.paragraphs[0]!
    const review=r.rounds[1]!
    review.replies[0]!.citations.push('independent')
    r.evidence.push({...source,id:'independent',sourceId:'extra'})
    r.outdated.push('independent')
    r.reports.push({...current,version:3,baseVersion:2,paragraphs:[{...original,id:'other',reviewId:undefined},original]})
  })
  expect([...outdatedReportRefs(partial)]).toEqual(['independent'])
  expect(JSON.parse(readFileSync(path,'utf8')).needsReview).toBe(true)
  const clean=f.store.change(f.id,partial.revision,r=>{
    const current=r.reports.at(-1)!
    r.reports.push({...current,version:4,baseVersion:3,paragraphs:[current.paragraphs[0]!]})
  })
  expect(outdatedReportRefs(clean).size).toBe(0)
  expect(JSON.parse(readFileSync(path,'utf8')).needsReview).toBeFalsy()
})

test('换版核对拒绝过期报告、错误原件、原位置缺失及越权摘录',async()=>{
  const f=await watching()
  const t=f.link()
  const changed=f.store.change(f.id,f.read().revision,r=>observeRevision(r,r.evidence[0]!.sourceId,digest('after')))
  const cmd={kind:'recheckFile' as const,artifactId:t.artifactId,version:2,paragraphId:'p',revision:changed.revision,modelId:'',channelId:''}
  expect(()=>recheckInputs(changed,{...cmd,version:1})).toThrow('报告版本')
  expect(()=>recheckInputs(changed,{...cmd,paragraphId:'unknown'})).toThrow('报告版本')
  await expect(prepareFileRecheck(changed,cmd,f.path+'.csv')).rejects.toThrow('原文件')
  writeFileSync(f.path,'after')
  await expect(prepareFileRecheck(changed,cmd,f.path)).rejects.toThrow('原位置')
  changed.evidence[0]!.adapter='mcp'
  expect(()=>recheckInputs(changed,cmd)).toThrow('授权')
})

test('多个原件必须精确选齐，反序选择不换引用，任一再次保存都阻断盲审',async()=>{
  const f=fixture()
  const paths=[join(root,'first.csv'),join(root,'second.csv')]
  const room=f.store.change(f.id,f.read().revision,r=>{
    r.evidence=paths.map((path,i)=>({...source,sourceId:'file-'+digest(path),location:'第 1 行',id:'ref'+(i+1)}))
    for (const round of r.rounds) {
      round.evidence=['ref1','ref2']
      round.replies[0]!.citations=[...round.evidence]
    }
    for (const [i,path] of paths.entries()) {
      writeFileSync(path,'新版'+i)
      observeRevision(r,r.evidence[i]!.sourceId,digest('新版'+i))
    }
  })
  const cmd={kind:'recheckFile' as const,artifactId:'report',version:2,paragraphId:'p',revision:room.revision,modelId:'',channelId:''}
  await expect(prepareFileRecheck(room,cmd,paths.slice(1))).rejects.toThrow('全部原文件')
  const plan=await prepareFileRecheck(room,cmd,[...paths].reverse())
  expect(plan.sources.map(e=>e.text)).toEqual(['新版0','新版1'])
  const {verifyFileRecheck}=await import('./workspace-room-recheck')
  await verifyFileRecheck(plan)
  writeFileSync(paths[0]!,'第三次保存')
  await expect(verifyFileRecheck(plan)).rejects.toThrow('原文件已变化')
})

test('按段编辑和恢复只创建送审稿，不恢复旧批准，失效引用不得复用',async()=>{
  const f=fixture()
  const {updateReport}=await import('./workspace-room-report')
  const r=f.read()
  const part=r.reports[0]!.paragraphs[0]!
  r.rounds.push({...r.rounds[0]!,id:'old',replies:[{...r.rounds[0]!.replies[0]!,message:'旧结论'}]})
  r.reports.unshift({artifactId:'report',version:1,baseVersion:0,at:0,paragraphs:[{...part,roundId:'old',reviewId:undefined}]})
  const cmd={kind:'proposeParagraph' as const,version:2,paragraphId:'p',revision:r.revision}
  updateReport(r,{...cmd,text:'新提议'})
  expect(r.rounds.at(-1)?.replies[0]?.message).toBe('新提议')
  updateReport(r,{...cmd,restoreVersion:1})
  expect(r.rounds.at(-1)?.replies[0]?.message).toBe('旧结论')
  expect(r.changes.at(-1)?.reviewDecisions).toEqual([])
  expect(r.reports).toHaveLength(2)
  expect(()=>updateReport(r,{...cmd,version:1,text:'旧版提议'})).toThrow('版本已变化')
  r.outdated.push('ref1')
  expect(()=>updateReport(r,{...cmd,restoreVersion:1})).toThrow('换版')
})

async function pair() {
  const f=await watching()
  const other=f.path+'-extra.csv'
  writeFileSync(other,'aux')
  f.store.change(f.id,f.read().revision,r=>{
    r.evidence.push({...source,id:'ref2',sourceId:'file-'+digest(other),version:digest('aux')})
    r.transfers![0]!.evidenceRefs.push('ref2')
  })
  const start=(paths=[f.path,other])=>f.w.start(f.scope,f.link().id,f.read().revision,paths,()=>{})
  return {...f,other,start}
}

test('多文件授权整组生效，失联只影响关联证据，恢复原件后不能复用原审批',async()=>{
  const f=await pair()
  await expect(f.start([f.path,f.path])).rejects.toThrow('不同')
  await expect(f.start([f.path,f.other+'x'])).rejects.toThrow('原文件')
  expect(f.link().fileWatch).toBeUndefined()
  await f.start()
  const saved=readFileSync(join(root,f.id+'.json'),'utf8')
  expect(JSON.parse(saved).schema).toBe(3)
  expect(saved).not.toContain(f.path)
  const restart=new RoomFileWatches(new WorkspaceRoomStore(root),f.dir,()=>{})
  rmSync(f.other)
  await Promise.all([restart.sweep([f.scope]),restart.sweep([f.scope])])
  expect(f.read().outdated).toEqual(['ref2'])
  expect(f.link().state).toBe('changed')
  writeFileSync(f.other,'aux')
  await restart.sweep([f.scope])
  expect(f.messages()).toHaveLength(2)
  expect(f.read().outdated).toEqual(['ref2'])
  expect(f.link().fileWatch?.status).toBe('unavailable')
})

test('模拟逐分钟巡检、接管、跨天唤醒与到期，提醒一次，到期不读',async()=>{
  const f=await pair()
  const now=Date.now
  let time=now()
  Date.now=()=>time
  try {
    await f.start()
    let reads=0
    const watch=new RoomFileWatches(f.store,f.dir,()=>{},async g=>{reads++;return digest(readFileSync(g.path))})
    const sweep=()=>watch.sweep([f.scope])
    for (let i=0;i<120;i++){time+=60000;await sweep()}
    expect(reads).toBe(240)
    f.store.change(f.id,f.read().revision,r=>{r.paused=true})
    time=f.link().fileWatch!.expiresAt-3600000
    await sweep()
    expect(reads).toBe(240)
    expect(f.messages()).toHaveLength(1)
    f.store.change(f.id,f.read().revision,r=>{r.paused=false})
    await sweep()
    await sweep()
    expect(f.messages()).toHaveLength(2)
    expect(f.link().fileWatch?.warnedAt).toBe(time)
    time+=3600000
    await sweep()
    expect(reads).toBe(244)
    expect(f.link().fileWatch?.status).toBe('expired')
    expect(f.messages()).toHaveLength(2)
  } finally {Date.now=now}
})

test('读第一份原件时撤销整组，不再打开第二份',async()=>{
  const f=await pair()
  await f.start()
  let calls=0
  const w=new RoomFileWatches(f.store,f.dir,()=>{},async()=>{
    calls++
    f.w.stop(f.scope,f.link().id,f.read().revision)
    return 'changed'
  })
  await w.sweep([f.scope])
  expect(calls).toBe(1)
  expect(f.read().outdated).toEqual([])
})

test('Q14 无变化只推进成功时间，空档可追溯，缺少记录不推定成功',async()=>{
  const f=await watching()
  await f.start()
  const id=f.link().fileWatch!.id
  const health=()=>f.store.watchHealth(f.read())[id]!
  const rev=f.read().revision
  const now=Date.now
  let time=now()
  Date.now=()=>time
  try {
    time+=60_000
    await f.w.sweep([f.scope])
    expect(health()).toMatchObject({state:'ok',lastSuccess:time,nextDue:time+60_000})
    expect(f.read().revision).toBe(rev)
    expect(f.messages()).toHaveLength(1)
    const last=time
    time+=180_000
    expect(health().state).toBe('overdue')
    await f.w.sweep([f.scope])
    expect(new WorkspaceRoomStore(root).watchHealth(f.read())[id]).toMatchObject({state:'ok',gapFrom:last+60_000,gapTo:time})
    f.store.change(f.id,rev,r=>{r.paused=true})
    expect(health().state).toBe('paused')
    rmSync(join(root,'health',id+'.json'))
    f.store.change(f.id,f.read().revision,r=>{r.paused=false})
    expect(health()).toEqual({state:'unknown'})
    time=f.link().fileWatch!.expiresAt
    expect(health().state).toBe('expired')
  } finally {Date.now=now}
})

test('Q15 一个项目超时不阻塞其他项目，迟到旧读取不得改写恢复结果',async()=>{
  const a=await watching(), b=await watching()
  await a.start()
  await b.start()
  const id=a.link().fileWatch!.id
  const wait=Promise.withResolvers<string>()
  const seen=Promise.withResolvers<void>()
  const w=new RoomFileWatches(a.store,a.dir,()=>{},async g=>{
    if(g.path===a.path) return wait.promise
    seen.resolve()
    return b.version
  },100)
  writeFileSync(join(a.dir,b.link().fileWatch!.id+'.json'),readFileSync(join(b.dir,b.link().fileWatch!.id+'.json')))
  const sweep=w.sweep([a.scope,b.scope])
  await seen.promise
  expect(a.store.watchHealth(a.read())[id]!.state).toBe('ok')
  await sweep
  expect(a.store.watchHealth(a.read())[id]!.state).toBe('timeout')
  await a.w.sweep([a.scope])
  const restored=a.store.watchHealth(a.read())[id]
  expect(restored?.state).toBe('ok')
  wait.resolve('late')
  await Bun.sleep(10)
  expect(a.store.watchHealth(a.read())[id]).toEqual(restored)
  expect(a.link().state).toBe('watching')
  expect(b.link().state).toBe('watching')
})

test('Q15 同一中断跨重启只入账一次，恢复后新事故可再次提醒，暂停立即撤下',async()=>{
  const f=await watching()
  await f.start()
  const stamp=()=>statSync(join(root,f.id+'.json')).mtimeMs
  const issue=()=>f.store.watchIssue(f.id,stamp())
  const id=f.link().fileWatch!.id
  const timeout=()=>new RoomFileWatches(new WorkspaceRoomStore(root),f.dir,()=>{},()=>new Promise(()=>{}),10).sweep([f.scope])
  const rev=f.read().revision
  await timeout()
  expect(issue()).toBe(id)
  await timeout()
  expect(f.messages()).toHaveLength(2)
  expect(f.read().revision).toBe(rev)
  await f.w.sweep([f.scope])
  expect(issue()).toBeUndefined()
  await timeout()
  expect(f.messages()).toHaveLength(3)
  expect(issue()).toBe(id)
  f.store.change(f.id,rev,r=>{r.paused=true})
  expect(issue()).toBeUndefined()
})

test('已变更的 Owner 通知精确回看历史，不能带出私聊、受控原文或错用最新版本',async()=>{
  const {reportFromTransfer}=await import('./workspace-room-notice')
  const f=fixture()
  f.goal()
  const plan=(await f.move('owner'))!
  await f.move('owner',plan.token)
  const room=f.read()
  const link=room.transfers![0]!
  const original=room.reports[0]!
  room.reports.push({...original,version:3,baseVersion:2})
  room.outdated.push(source.id)
  const view=reportFromTransfer(room,link.id,false)
  expect(view).toMatchObject({version:2,notifiedVersion:2,latestVersion:3,paragraphs:[{stale:true}]})
  expect(JSON.stringify(view)).not.toMatch(/私密问题|原始指标|51\/75/)
  expect(reportFromTransfer(room,link.id,true).version).toBe(3)
  expect(()=>reportFromTransfer(room,'unknown',false)).toThrow()
  room.evidence[0]!.adapter='mcp'
  expect(()=>reportFromTransfer(room,link.id,false)).toThrow()
  room.reports.shift()
  expect(()=>reportFromTransfer(room,link.id,false)).toThrow()
  expect(()=>reportFromTransfer(room,link.id,true)).toThrow()
})

test('只读回看不改写在途派发和现场修订号',()=>{
  const f=fixture()
  const room=f.store.change(f.id,f.read().revision,r=>{
    r.operations.push({actor:'analyst',id:'op',roundId:r.rounds[0]!.id,target:'tab',state:'dispatched',filter:'月',value:'11'})
  })
  const other=new WorkspaceRoomStore(root)
  expect(other.inspect(f.id).operations[0]!.state).toBe('dispatched')
  expect(f.read().revision).toBe(room.revision)
  expect(other.read(f.id).operations[0]!.state).toBe('unknown')
})

test('旧批准与正文冲突时阻止 Owner 和本机分镜转交，保留原始报告', async () => {
  const f=fixture()
  f.goal()
  f.store.change(f.id,f.read().revision,room=>{
    const reply=room.rounds[1]!.replies[0]!
    reply.message='**审核结论：不通过。**'
    reply.dissent=false
  })
  const before=f.read()
  await expect(f.move('owner')).rejects.toThrow('未决问题')
  await expect(f.move('storyboard')).rejects.toThrow('未决问题')
  expect(f.read().transfers).toEqual(before.transfers)
  expect(f.read().reports).toEqual(before.reports)
  expect(f.messages()).toHaveLength(0)
})

test('重开后否决、附条件和空泛批准均不能转交，准确引用材料限制不被误拦',async()=>{
  const f=fixture()
  f.goal()
  for(const message of ['审核结论：不通过（引用错误）','候选稿需要补充证据后才能通过','复核未通过，仍缺来源。','**通过**','审核结论：通过']){
    f.store.change(f.id,f.read().revision,r=>{r.rounds[1]!.replies[0]!.message=message})
    const store=new WorkspaceRoomStore(root)
    for(const destination of ['owner','storyboard'] as const){
      await expect(transferRoomReport(store,f.scope,'s',{kind:'transfer',destination,artifactId:'report',
        version:2,revision:f.read().revision},()=>{})).rejects.toThrow('未决问题')
    }
    expect(store.read(f.id).rounds[1]!.replies[0]!.message).toBe(message)
    expect(f.messages()).toHaveLength(0)
  }
  f.store.change(f.id,f.read().revision,r=>{
    r.rounds[1]!.replies[0]!.message='草稿正确保留“材料不足，仍需核实”的限制，引用与原文相符。'
  })
  expect((await f.move('owner'))?.token).toBeTruthy()
})
