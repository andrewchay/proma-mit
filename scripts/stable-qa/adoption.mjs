import assert from 'node:assert/strict'
import {existsSync,writeFileSync,readFileSync} from 'node:fs'
import {WorkspaceRoomStore,roomKey,beginRound,selectedEvidence} from '../../apps/electron/src/main/lib/workspace-room'
import {recordEdit,updateReport} from '../../apps/electron/src/main/lib/workspace-room-report'
import {renderRoomReport} from '../../apps/electron/src/main/lib/workspace-room-delivery'
import {digest,readPickedFile} from '../../apps/electron/src/main/lib/workbench-file-source'
import {verifyAdoption} from '../../apps/electron/src/main/lib/workspace-room-adoption'

// 模拟交卷与文件选择，真实落盘、读原件、采用和渲染。两段各有独立来源。
export async function checkAdoption(dir,log) {
  const store=new WorkspaceRoomStore(dir+'/adoption')
  const id=roomKey({workspaceId:'q08'})
  const read=()=>store.read(id)
  const file=dir+'/nov.csv', other=dir+'/oct.csv', checkpoint=dir+'/adoption.json'
  const evidence=async path=>{
    const {snapshot,rows,label}=await readPickedFile(path)
    const {version,sourceId,capturedAt}=snapshot
    const {text,location}=rows[0]
    return selectedEvidence(read(),{id:digest(sourceId+version),version,sourceId,text,location,capturedAt,title:label,adapter:'file',allowArchive:true,gaps:[]})
  }
  function answer(room,src,agent,message) {
    const rid=beginRound(room,'分月核对',agent,'qa',[src])
    Object.assign(room.rounds.at(-1).replies[0],{state:'done',message,citations:[src.id]})
    return rid
  }
  function propose(src) {
    const r=store.change(id,read().revision,room=>{
      const edit={paragraphId:room.reports.at(-1).paragraphs[0].id,version:2}
      const draftId=answer(room,src,'analyst','修订 '+src.text)
      room.rounds.at(-1).edit=edit
      recordEdit(room)
      answer(room,src,'reviewer','已核对原表，修订后的数值与 '+src.text+' 一致。')
      room.rounds.at(-1).edit={...edit,draftId}
      room.rounds.at(-1).replies[0].approvesEdit=true
      recordEdit(room)
    })
    return {kind:'adopt',reviewId:r.rounds.at(-1).id,revision:r.revision}
  }
  async function accept(cmd,paths=[file],check=()=>{}) {
    await verifyAdoption(store,id,cmd,async()=>paths,check)
    return store.change(id,cmd.revision,r=>updateReport(r,cmd))
  }
  if(!existsSync(checkpoint)) {
    writeFileSync(file,'十一月 51/75')
    writeFileSync(other,'十月 43/67')
    const refs=await Promise.all([file,other].map(evidence))
    store.change(id,0,room=>{
      for(const ref of refs) {
        const roundId=answer(room,ref,'analyst',ref.text)
        updateReport(room,{kind:'append',roundId,agent:'analyst',revision:0})
      }
    })
    const cmd=propose(refs[0])
    const before=read()
    await assert.rejects(accept(cmd,[other]),/原文件/)
    await assert.rejects(accept(cmd,[]),/原文件/)
    await assert.rejects(accept(cmd,[file],()=>{throw Error('撤权')}),/撤权/)
    assert.deepEqual(read(),before)
    store.change(id,cmd.revision,r=>r.operations.push({id:'pending',roundId:cmd.reviewId,actor:'reviewer',target:'qa',filter:'月份',value:'十一月',state:'unknown'}))
    await assert.rejects(accept({...cmd,revision:read().revision}),/对账/)
    store.change(id,read().revision,r=>r.operations[0].state='verified')
    cmd.revision=read().revision
    writeFileSync(file,'十一月 51/79')
    await assert.rejects(accept(cmd),/换版/)
    const stale=read()
    assert.deepEqual(stale.outdated,[refs[0].id])
    assert.deepEqual(stale.reports,before.reports)
    assert.throws(()=>renderRoomReport(stale,stale.reports[1].artifactId,2),/换版/)
    writeFileSync(checkpoint,JSON.stringify(cmd))
    log({q08:'replaced',invalid:stale.outdated.length,retained:1,version:2})
    return
  }
  const old=JSON.parse(readFileSync(checkpoint,'utf8'))
  const previous=read().reports[1]
  await assert.rejects(accept(old),/更新/)
  await assert.rejects(accept({...old,revision:read().revision}),/换版/)
  const current=read().reports.length===3 ? read() : await accept(propose(await evidence(file)))
  assert.deepEqual(current.reports[1],previous)
  assert.deepEqual(current.reports[2].paragraphs[1],previous.paragraphs[1])
  const html=renderRoomReport(current,previous.artifactId,3)
  assert(html.includes('51/79')&&html.includes('43/67')&&!html.includes('51/75'))
  assert.deepEqual(current.operations.map(op=>op.state),['verified'])
  assert.equal(current.transfers?.length??0,0)
  assert(!JSON.stringify(current).includes(dir))
  await assert.rejects(accept(old),/更新/)
  log({q08:'reopened',oldApprovalRejected:true,version:3,unchangedSecond:true,transfers:0})
}
