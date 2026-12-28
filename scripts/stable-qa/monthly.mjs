import assert from 'node:assert/strict'
import AdmZip from 'adm-zip'
import {existsSync} from 'node:fs'
import {readPickedFile} from '../../apps/electron/src/main/lib/workbench-file-source'
import {WorkspaceRoomStore,roomKey,beginRound,observeRevision} from '../../apps/electron/src/main/lib/workspace-room'
import {RoomService} from '../../apps/electron/src/main/lib/workspace-room-service'
import {prepareFileRecheck} from '../../apps/electron/src/main/lib/workspace-room-recheck'
import {recordEdit,updateReport} from '../../apps/electron/src/main/lib/workspace-room-report'
import {renderRoomReport} from '../../apps/electron/src/main/lib/workspace-room-delivery'
import {verifyAdoption} from '../../apps/electron/src/main/lib/workspace-room-adoption'

export function workbook(path,rows) {
  const zip=new AdmZip()
  const add=(key,text)=>zip.addFile('xl/'+key,Buffer.from(text))
  add('workbook.xml','<workbook xmlns:r="urn:rel"><sheets><sheet name="十一月" r:id="s1"/></sheets></workbook>')
  add('_rels/workbook.xml.rels','<Relationships><Relationship Id="s1" Target="a.xml"/></Relationships>')
  const xml=rows.map((row,i)=>'<row>'+row.map((value,j)=>{
    const ref=String.fromCharCode(65+j)+(i+1)
    return typeof value==='string'?'<c r="'+ref+'" t="inlineStr"><is><t>'+value+'</t></is></c>':
      '<c r="'+ref+'">'+(typeof value==='object'?'<f>1+1</f><v>2</v>':'<v>'+value+'</v>')+'</c>'
  }).join('')+'</row>').join('')
  add('a.xml','<worksheet><sheetData>'+xml+'</sheetData></worksheet>')
  zip.writeZip(path)
}

export async function checkMonthly(dir,log,oldAnswer='十一月 51/75 = 68.00%') {
  const store=new WorkspaceRoomStore(dir+'/monthly')
  const id=roomKey({workspaceId:'q21'})
  const path=dir+'/rate.xlsx'
  const read=()=>store.read(id)
  const location='十一月!月度成功率·十一月'
  const html=()=>renderRoomReport(read(),read().reports[0].artifactId,2)
  if(existsSync(path)&&read().reports.length===2){
    assert(html().includes('64.56%')&&!html().includes('68.00%'))
    log({q21:'reopened',percent:'64.56',version:2})
    return
  }
  workbook(path,[['月份','成功数','总数'],['十一月',51,75],['十月',43,67]])
  const old=await readPickedFile(path)
  const row=old.rows.find(r=>r.location===location)
  assert(row,'缺少可按月份重选的本地复算依据')
  const source={...row,adapter:'file',allowArchive:true,sourceId:old.snapshot.sourceId,version:old.snapshot.version,
    id:'old',capturedAt:1,gaps:[],title:old.label}
  const oldReport=store.change(id,0,r=>{
    const rid=beginRound(r,'十一月成功率','analyst','qa',[source])
    Object.assign(r.rounds[0].replies[0],{state:'done',message:'十一月 51/75 = 68.00%',citations:['old']})
    updateReport(r,{kind:'append',roundId:rid,agent:'analyst',revision:0})
    const part=r.reports[0].paragraphs[0]
    part.reviewId=beginRound(r,'复核','reviewer','qa',[source])
    r.rounds[1].edit={draftId:rid,version:0,paragraphId:part.id}
    Object.assign(r.rounds[1].replies[0],{state:'done',message:'原表数据一致',citations:['old'],approvesEdit:true})
  }).reports[0]
  const {artifactId,paragraphs}=oldReport
  const edit={version:1,paragraphId:paragraphs[0].id}
  const select=async rows=>{
    workbook(path,rows)
    const fresh=await readPickedFile(path)
    const room=store.change(id,read().revision,r=>observeRevision(r,source.sourceId,fresh.snapshot.version))
    return prepareFileRecheck(room,{kind:'recheckFile',artifactId,...edit,revision:room.revision},path)
  }
  const headers=['总数','月份','成功数']
  await assert.rejects(select([headers,[79,'',51]]),/月份/)
  await assert.rejects(select([headers,[79,'十一月',51],[75,'十一月',51]]),/月份/)
  const plan=await select([headers,[67,'十月',43],[79,'十一月',51]])
  const next=plan.sources[0]
  assert(next.text.includes('51/79')&&next.text.includes('A3')&&next.text.includes('C3'))
  const service=new RoomService(store)
  const prompts=[]
  const access={id,sessionId:'q21',recheck:plan.base,sources:()=>plan.sources,provider:()=>({
    destination:'qa',fingerprint:'qa',run:async (agent,prompt)=>{
      prompts.push(prompt)
      return JSON.stringify({message:oldAnswer,citations:[1],dissent:false})
    }})}
  const ask={audience:'independent',snapshotId:'q21',channelId:'c',modelId:'m',question:'核对十一月成功率，保留两位小数'}
  const revision=read().revision
  const {preview}=service.request(access,{kind:'preview',ask,revision})
  service.request(access,{kind:'submit',revision,token:preview.token})
  for(let i=0;i<50&&read().rounds.at(-1).replies.some(r=>r.state==='working');i++) await new Promise(resolve=>setTimeout(resolve,10))
  assert.equal(prompts.length,2)
  assert(prompts.every(p=>!p.includes('68.00%')&&!p.includes('43/67')))
  const blind=read().rounds.at(-1)
  for(const reply of blind.replies){
    assert(reply.state==='done'&&reply.dissent&&reply.verdictConflict)
    assert.throws(()=>updateReport(read(),{kind:'append',roundId:blind.id,agent:reply.agent}),/64.56%/)
  }
  const draft=store.change(id,read().revision,r=>{
    const draftId=beginRound(r,'更正','analyst','qa',[next])
    r.rounds.at(-1).edit=edit
    r.rounds.at(-1).archiveRoundId=blind.id
    Object.assign(r.rounds.at(-1).replies[0],{state:'done',message:'十一月 51/79 = 64.56%',citations:[next.id]})
    recordEdit(r)
    beginRound(r,'复核','reviewer','qa',[next])
    r.rounds.at(-1).edit={...edit,draftId}
    Object.assign(r.rounds.at(-1).replies[0],{state:'done',message:'十一月 51/79 = 64.56%',approvesEdit:true,citations:[next.id]})
    recordEdit(r)
  })
  const cmd={kind:'adopt',reviewId:draft.rounds.at(-1).id,revision:draft.revision}
  await verifyAdoption(store,id,cmd,async()=>[path],()=>{})
  store.change(id,cmd.revision,r=>updateReport(r,cmd))
  assert(html().includes('64.56%')&&!html().includes('68.00%')&&html().includes(location)&&html().includes(next.version))
  log({q07:'rejected-both',q21:'reordered',source:next.text,absentRejected:true,duplicateRejected:true,version:2})
}
