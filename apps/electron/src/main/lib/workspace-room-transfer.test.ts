import {afterAll,expect,mock,test} from 'bun:test'
import {mkdtempSync,rmSync} from 'node:fs'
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
