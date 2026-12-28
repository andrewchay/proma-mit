import assert from 'node:assert/strict'
import {RoomService} from '../../apps/electron/src/main/lib/workspace-room-service'
import {beginRound,WorkspaceRoomStore,roomKey} from '../../apps/electron/src/main/lib/workspace-room'
import {updateReport,recordEdit} from '../../apps/electron/src/main/lib/workspace-room-report'
import {renderRoomReport} from '../../apps/electron/src/main/lib/workspace-room-delivery'

const gap={need:'write',reason:'需改写源表才能排除重复计数，请提供去重明细。'}
const original={id:'a',sourceId:'summary',title:'原表',text:'共 35 份',location:'第 2 行',version:'v1',capturedAt:1,gaps:[],adapter:'webpage',allowArchive:true}
const extra={...original,id:'b',sourceId:'detail',title:'去重明细',text:'已按订单号去重，35 份'}
const more={...original,id:'c',sourceId:'audit',title:'签字记录',text:'复核确认 35 份'}
export function makeDraft(room,source,paragraphId,message) {
  const roundId=beginRound(room,'改写','analyst','qa',[source])
  const round=room.rounds.at(-1)
  round.edit={version:room.reports.at(-1).version,paragraphId}
  Object.assign(round.replies[0],{state:'done',message,citations:[source.id]})
  recordEdit(room)
  return roundId
}

export async function checkReview(dir,log,mode='resolved') {
  const id=roomKey({workspaceId:'counter-'+mode})
  const store=new WorkspaceRoomStore(dir+'/counter')
  const read=()=>store.read(id)
  if(read().reports.length){
    const r=read()
    assert.equal(r.changes[0].reviewDecisions[0].decision,'not_verified')
    assert.equal(r.reports.length,mode==='resolved'?2:1)
    assert.equal(r.operations.length,0)
    assert.equal(r.changes[0].reviewDecisions.at(-1).decision,mode==='resolved'?'accepted':'not_verified')
    log({q09:'reopened',mode,versions:r.reports.length,actions:0})
    return
  }
  const service=new RoomService(store)
  let calls=0
  const sources=[original]
  let result={message:'未检查去重依据',citations:[1],approvesEdit:true,dissent:false,verificationGap:gap,
    filter:{label:'月份',value:'五月'}}
  const access={id,sessionId:'qa',sources:()=>sources,provider:()=>({destination:'模拟',fingerprint:'test',
    run:async (_,prompt)=>{calls++; assert(!prompt.includes('需改写源表'));return JSON.stringify(result)}})}
  let draftId
  const r=store.change(id,0,room=>{
    const rid=beginRound(room,'核实份数','analyst','qa',[original])
    Object.assign(room.rounds[0].replies[0],{state:'done',message:'35 份',citations:['a']})
    updateReport(room,{kind:'append',agent:'analyst',roundId:rid})
    draftId=makeDraft(room,original,room.reports[0].paragraphs[0].id,'去重后 35 份')
  })
  const edit={...r.rounds.at(-1).edit,draftId}
  const ask={question:'核对重复计数',snapshotId:'qa',channelId:'qa',modelId:'qa',audience:'reviewer',edit}
  const request=cmd=>service.request(access,{...cmd,revision:read().revision})
  const preview=()=>request({kind:'preview',ask}).preview
  async function submit(input=ask){
    const {preview:p}=request({kind:'preview',ask:input})
    assert.deepEqual(p.contexts[0].tools,[])
    request({kind:'submit',token:p.token})
    for(let i=0;i<60&&read().rounds.at(-1).replies[0].state==='working';i++) await new Promise(resolve=>setTimeout(resolve,10))
    const round=read().rounds.at(-1)
    assert.equal(round.replies[0].state,'done')
    return round
  }
  const blocked=await submit()
  assert.equal(read().changes[0].reviewDecisions[0].decision,'not_verified')
  assert.equal(blocked.replies[0].verificationGap.need,'write')
  assert(!blocked.replies[0].dissent&&!blocked.replies[0].approvesEdit)
  assert.throws(()=>request({kind:'adopt',reviewId:blocked.id}))
  assert.throws(preview,/新增/)
  sources.push({...original,id:'clone',sourceId:'copy'})
  assert.throws(preview,/新增/)
  sources.pop()
  assert.equal(calls,1)
  result={message:'独立事项仍可完成',citations:[1],dissent:false}
  await submit({...ask,edit:undefined,question:'另查原始份数'})
  sources.push(extra)
  if(mode==='resolved'){
    result={message:'去重明细与 35 份一致',citations:[1,2],approvesEdit:true,dissent:false}
    const reviewed=await submit()
    const cmd={kind:'adopt',reviewId:reviewed.id,revision:read().revision}
    assert.equal(reviewed.replies[0].approvesEdit,true)
    const current=service.request(access,cmd).room
    assert.throws(()=>service.request(access,cmd),/更新/)
    assert(renderRoomReport(current,r.reports[0].artifactId,2).includes('去重明细'))
    assert(!current.transfers?.length)
  } else {
    result={message:'仍缺证明',citations:[1,2],verificationGap:{need:'human',reason:'需要业务人员确认'}}
    await submit()
    assert.throws(preview,/新增/)
    sources.push(more)
    result.citations.push(3)
    await submit()
    assert.throws(preview,/上限/)
  }
  assert.equal(read().operations.length,0)
  assert.equal(calls,mode==='resolved'?3:4)
  log({q09:mode,calls,independent:1,decision:read().changes[0].reviewDecisions.map(d=>d.decision),actions:0})
}

// 复用隔离项目和真实 IPC，不向主进程注入审批权限。
export function addReviewFixture(room,src) {
  const report=room.reports.at(-1)
  const labels=['本月人数','上月人数','两期口径','时间范围']
  for (let i=0;i<labels.length;i++) {
    const paragraphId=report.paragraphs[i].id
    const draftId=makeDraft(room,src,paragraphId,labels[i]+' · 51/75')
    if(i===2) continue
    beginRound(room,'检查'+labels[i],'reviewer','qa',[src])
    const review=room.rounds.at(-1)
    review.edit={draftId,paragraphId,version:report.version}
    Object.assign(review.replies[0],{state:'done',message:['人数与原表相符','引文只支持本月，不能列为上月','','需人工确认截止日'][i],
      citations:[src.id],approvesEdit:i===0,dissent:i===1})
    if(i===3) review.replies[0].verificationGap={need:'human',reason:'请确认截止日期再补入签字记录'}
    recordEdit(room)
  }
}

export async function checkReviewPanel({read,run,until,shot,wc,log}) {
  const panel='document.querySelector(\'[aria-label="报告修订审阅"]\')'
  await until(panel+'?.querySelectorAll("details").length===4')
  const statuses=await run('Array.from('+panel+'.querySelectorAll("summary")).map(s=>s.innerText)')
  for(const [i,state] of ['复核通过','不符合','未检查','待人工裁定'].entries()) assert(statuses[i].includes(state))
  await run('Array.from('+panel+'.previousElementSibling.querySelectorAll("button")).find(b=>b.textContent.includes("审阅修订")).click();true')
  await until('document.activeElement==='+panel)
  const covered=await run(panel+'.getBoundingClientRect().top<'+panel+'.previousElementSibling.getBoundingClientRect().bottom')
  assert.equal(covered,false,'固定导航遮挡审阅标题')

  await shot('review',wc)
  const before=read()
  const second=panel+'.querySelectorAll("details")[1]'
  await run(second+'.open=true;'+second+'.querySelector("button").click();true')
  await until('document.activeElement?.dataset.roomRef==="x" && document.activeElement.open')
  await shot('citation',wc)
  await run('Array.from('+second+'.querySelectorAll("button")).find(b=>b.innerText==="退回此稿").click();true')
  await until(panel+'?.querySelectorAll("details").length===3')
  const after=read()
  assert.equal(after.changes[1].reviewDecisions.at(-1).actor,'user')
  assert.equal(after.changes[1].reviewDecisions.at(-1).decision,'rejected')
  for(const i of [0,2,3]) assert.deepEqual(after.changes[i],before.changes[i])
  assert.deepEqual(after.reports,before.reports)
  assert.equal(after.revision,before.revision+1)
  log({q10:statuses,covered,focus:'x',rejected:2,remaining:3,version:after.reports.at(-1).version})
}
