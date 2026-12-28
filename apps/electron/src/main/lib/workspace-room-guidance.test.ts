import {test,expect} from 'bun:test'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {RoomService} from './workspace-room-service'
import {roomKey,WorkspaceRoomStore} from './workspace-room'

test('协同现场仅保留用户确认的有效口径，拒绝缺少理由的决定和过期变更',()=>{
  const dir=mkdtempSync(join(tmpdir(),'room-guidance-'))
  try {
    const service=new RoomService(new WorkspaceRoomStore(dir))
    const access={id:roomKey({workspaceId:'only'}),sessionId:'a',sources:()=>[],provider:()=>{throw Error('不得调用模型')}}
    const command={kind:'guidance',action:'confirm',text:'按订单去重',reason:'去掉重复订单',revision:0} as const
    const room=service.request(access,command).room
    expect(room.guidance?.[0]?.text).toBe('按订单去重')
    expect(()=>service.request(access,command)).toThrow('更新')
    expect(()=>service.request(access,{...command,revision:1,reason:' '})).toThrow('理由')
    expect(()=>service.request(access,{...command,revision:1,text:'x'.repeat(501)})).toThrow('口径')
    expect(()=>service.request(access,{...command,revision:1,action:'execute' as 'confirm'})).toThrow('口径')
  } finally {rmSync(dir,{recursive:true,force:true})}
})

test('同一现场重开后可撤销口径，查询和重复翻页不增加覆盖或重置停滞计时',async()=>{
  const {checkGuidance,checkCoverage}=await import('../../../../../scripts/stable-qa/scope.mjs')
  const dir=mkdtempSync(join(tmpdir(),'room-scope-'))
  try {
    const events:unknown[]=[]
    for (let i=0;i<2;i++) {
      await checkGuidance(dir,(value:unknown)=>events.push(value))
      checkCoverage(dir,(value:unknown)=>events.push(value))
    }
    expect(events).toHaveLength(4)
  } finally {rmSync(dir,{recursive:true,force:true})}
})
