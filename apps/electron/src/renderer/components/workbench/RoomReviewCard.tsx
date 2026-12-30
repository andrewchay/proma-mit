import { approvedRoomReview } from '@gravitas/shared'
import type {RoomCommand,RoomVerificationGap,WorkspaceSession} from '@gravitas/shared'

const permissions:Record<RoomVerificationGap['need'],string>={
  read:'补充只读资料',write:'需写入权限，当前仅可只读核对',external:'需外部操作，当前未授权',human:'待人工裁定',
}
export function verificationNotice(gap:RoomVerificationGap) {
  return permissions[gap.need]+' · '+gap.reason
}

export function openRoomDrafts(room:WorkspaceSession) {
  const report=room.reports.at(-1)
  return room.changes.filter(c=>c.artifactId===report?.artifactId && c.baseVersion===report.version &&
    !c.reviewDecisions.some(d=>d.actor==='user'))
}

interface Props {
  open:WorkspaceSession['changes']
  panel:import('react').Ref<HTMLElement>
  room:WorkspaceSession
  disabled:boolean
  act:(cmd:RoomCommand)=>void
  locate:(button:HTMLElement,ref:string)=>void
}

/** 只展示当前版本的待决修订。采用和退回都由主进程核对原修订号。 */
export function RoomReviewCard({room,open,panel,disabled,act,locate}:Props) {
  const report=room.reports.at(-1)
  if (!report) return null
  if (!open.length) return null
  const uncertain=room.operations.filter(op=>op.state==='unknown'||op.state==='dispatched')
  const evidence=new Map(room.evidence.map(e=>[e.id,e]))
  const stale=new Set(room.outdated)
  const revision=room.guidance?.findLast(item=>item.action!=='suggest')?.revision
  const rows=open.map(change=>{
    const reviews=room.rounds.filter(r=>r.edit?.draftId===change.draftId)
    const latest=reviews.at(-1)
    const reply=latest?.replies[0]
    const gap=reply?.verificationGap
    const ids=[...new Set([...change.evidenceRefs,...(reply?.citations??[])])]
    const outdated=ids.some(id=>stale.has(id)||!evidence.has(id))
    const previous=reviews.findIndex(r=>r.replies[0]?.verificationGap)
    const attempts=previous<0?0:reviews.length-previous-1
    const rejected=reviews.some(r=>r.replies[0]?.dissent)
    const state=outdated?'引用失效':latest&&latest.guidanceRevision!==revision?'口径已变，需复核':rejected?'不符合':!reply?'未检查':reply.state==='working'?'核对中':
      reply.state!=='done'?'检查中断':gap?.need==='human'?'待人工裁定':gap?'待核实':
        approvedRoomReview(room,latest,change.draftId,change.changeSet.paragraphId)?'复核通过':'证据不足'
    const position=report.paragraphs.findIndex(p=>p.id===change.changeSet.paragraphId)+1
    return {change,latest,reply,ids,state,position,gap,attempts,count:reviews.length}
  })
  const passed=rows.filter(row=>row.state==='复核通过').length
  const button='rounded-md px-2 py-1 text-primary underline disabled:opacity-50'
  return <section ref={panel} tabIndex={-1} aria-label="报告修订审阅" className="scroll-mt-24 space-y-2 rounded-lg bg-muted/60 p-3 text-xs leading-relaxed">
    <strong>第 {report.version} 版 · {passed}/{rows.length} 份候选稿复核通过</strong>
    <p>采用会生成新版本，本版其余候选稿需重新送审。不会自动发布。</p>
    {uncertain.map(op=><button key={op.id} className={button} onClick={e=>locate(e.currentTarget,op.id)}>
      网页操作待对账，暂不能采用 · 查看动作</button>)}
    {rows.map(({change,latest,reply,ids,state,position,gap,attempts,count})=>
      <details key={change.draftId} className="break-words border-t pt-1">
        <summary className="cursor-pointer">第 {position} 段 · {state}{gap&&gap.need!=='human'?' · '+permissions[gap.need]:''}</summary>
        <p>{gap?verificationNotice(gap):reply?.message||'请另一位成员核对原稿、引用和结论。'}</p>
        {gap&&<p>{attempts>=2?'补验已达上限，请人工核实后另存新稿。':
          '保留原引用，在资料对照中加入新依据，再请另一位成员复核。剩余 '+(2-attempts)+' 次补验。'}</p>}
        <p>复核发起 {count} 次 · 费用以渠道记录为准 · 未授予额外操作权限</p>
        <div className="flex flex-wrap gap-1">
          {ids.map(id=>{
            const ref=evidence.get(id)
            return ref&&<button className={button} key={id} onClick={e=>locate(e.currentTarget,id)}>
              {ref.title} · {ref.location} · {ref.version.slice(0,8)}{stale.has(id)?'（已换版）':''}</button>
          })}
        </div>
        <button className={button} onClick={e=>locate(e.currentTarget,change.draftId)}>查看送审稿</button>
        {latest&&<button className={button} onClick={e=>locate(e.currentTarget,latest.id)}>查看本轮判断</button>}
        <button className={button} disabled={disabled}
          onClick={()=>act({kind:'discard',draftId:change.draftId,revision:room.revision})}>退回此稿</button>
      </details>)}
  </section>
}
