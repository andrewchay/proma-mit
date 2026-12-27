import {expect,test} from 'bun:test'
import type {TraceReviewEvidence} from '../../types/agent-trace'
import {WorkChecks} from './agent-work-check'
import {checkRun,roomFeedback} from '../../renderer/components/workbench/work-check'
import {WorkspaceRoomStore,beginRound,roomKey} from './workspace-room'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

const evidence:TraceReviewEvidence={traceId:'t',traceFingerprint:'abc',ready:true,reviews:[],
  messages:[{id:'m',role:'user',preview:'核对数字',match:'verified',fingerprint:'a'},
    {id:'n',role:'assistant',preview:'已完成',match:'verified',fingerprint:'b'},
    {id:'o',role:'user',preview:'不匹配的消息',match:'transcript_only',fingerprint:'x'}],
  tools:[{name:'read',outcome:'error',id:'tool'}],assets:[{ref:'隐私路径',kind:'skill',fingerprint:'file',sourceStatus:'changed'}]}
test('本机自查、预览和反馈都不发出请求，确认只发一次，换版拒绝',async()=>{
  const checks=new WorkChecks()
  let calls=0, fingerprint='one'
  const submit=(token?:string)=>checks.check({sessionId:'s',traceId:'t',modelId:'mock',channelId:'channel',token},
    async()=>evidence,()=>({destination:'local',fingerprint,run:async()=>{calls++;return '{"review":"工具失败"}'}}),()=>{})
  const preview=await submit()
  if (!('token' in preview)) throw Error()
  expect(preview.prompt).not.toContain('隐私路径')
  expect(preview.prompt).not.toContain('不匹配的消息')
  expect(calls).toBe(0)
  const results=await Promise.allSettled([submit(preview.token),submit(preview.token)])
  expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1)
  const next=await submit()
  if (!('token' in next)) throw Error()
  fingerprint='two'
  await expect(submit(next.token)).rejects.toThrow('已变化')
  expect(calls).toBe(1)
  const {findings,diagnosis}=checkRun(undefined,evidence,2)
  expect(findings.join()).toContain('工具调用失败')
  expect(findings.join()).toContain('来源已变化')
  expect(findings.join()).toContain('待人工核对')
  expect(JSON.stringify(diagnosis)).not.toContain('核对数字')
})
test('脱敏协同反馈不带资料、提问、渠道或时间线原文',()=>{
  const path=mkdtempSync(join(tmpdir(),'feedback-'))
  try {
    const r=new WorkspaceRoomStore(path).read(roomKey({workspaceId:'x'}))
    beginRound(r,'绝密问题','independent','绝密渠道',[{sourceId:'s',id:'a',version:'1',location:'绝密文件',title:'绝密表',
      text:'绝密内容',capturedAt:1,gaps:[]}])
    const data=roomFeedback(r)
    expect(data.rounds).toHaveLength(1)
    expect(JSON.stringify(data)).not.toContain('绝密')
  } finally {rmSync(path,{recursive:true,force:true})}
})
