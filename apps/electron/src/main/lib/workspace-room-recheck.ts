import {isMonthlyRate} from './workbench-monthly-rate'
import {randomUUID} from 'node:crypto'
import type {RoomCommand, RoomEvidence, RoomRecheck, WorkspaceSession} from '@gravitas/shared'
import {readPickedFile, digest, readSourceBytes} from './workbench-file-source'
import {roomDigest, selectedEvidence, observeRevision} from './workspace-room'
import {paragraphReferences} from './workspace-room-report'

type Input=Extract<RoomCommand,{kind:'recheckFile'}>

export interface FileRecheck {
  id:string
  files:{path:string;sourceId:string;version:string}[]
  expires:number
  token?:string
  base:RoomRecheck
  sources:RoomEvidence[]
}

/** 新文件只替换同一来源的原位置，复核员补充的引文也必须保留。 */
export function recheckInputs(room:WorkspaceSession,cmd:Input) {
  const report=room.reports.at(-1)
  const part=report?.paragraphs.find(p=>p.id===cmd.paragraphId)
  if (room.revision!==cmd.revision || report?.artifactId!==cmd.artifactId || report?.version!==cmd.version ||
      !part?.reviewId || room.paused || room.operations.some(op=>op.state==='unknown'||op.state==='dispatched') ||
      room.rounds.at(-1)?.replies.some(r=>r.state==='working')) throw new Error('请核对报告版本、复核状态和待处理动作')
  const reply=room.rounds.find(r=>r.id===part.roundId)?.replies.find(m=>m.agent===part.agent)
  if (!reply?.citations.length) throw new Error('缺少原稿引用')
  const refs=paragraphReferences(room,part,reply.citations,true).map(id=>{
    const e=room.evidence.find(s=>s.id===id)
    if (!e?.allowArchive || !e.text.trim() || !['file','webpage'].includes(e.adapter??'')) {
      throw new Error('资料需要重新授权，请手动核对')
    }
    return e
  })
  const stale=refs.filter(e=>room.outdated.includes(e.id))
  if (!stale.length || stale.some(e=>e.adapter!=='file' ||
    room.corrections?.some(c=>c.from===e.id))) throw new Error('仅支持原文件换版，其他情形请手动选择资料')
  const sourceIds=[...new Set(stale.map(s=>s.sourceId))]
  if (sourceIds.length>8) throw new Error('一次最多核对八个原文件，请分段核对')
  const relatedParagraphs=report.paragraphs.filter(p=>{
    if (p.id===part.id || !p.reviewId) return false
    const writer=room.rounds.find(r=>r.id===p.roundId)?.replies.find(m=>m.agent===p.agent)
    if (!writer) return false
    try {
      const ids=paragraphReferences(room,p,writer.citations,true)
      return ids.length===refs.length && refs.every(e=>ids.includes(e.id))
    } catch {return false}
  }).map(p=>p.id)
  return {refs,sourceIds,relatedParagraphs}
}

export async function prepareFileRecheck(room:WorkspaceSession,cmd:Input,input:string|string[]):Promise<FileRecheck> {
  const {refs,sourceIds,relatedParagraphs}=recheckInputs(room,cmd)
  const paths=typeof input==='string'?[input]:input
  if (paths.length!==sourceIds.length || !sourceIds.every(id=>paths.some(path=>'file-'+digest(path)===id))) {
    throw new Error('请同时选择本段换版的全部原文件，不要添加其他文件')
  }
  const files:FileRecheck['files']=[]
  const preview=structuredClone(room)
  const sources=[...refs]
  const changes:RoomRecheck['changes']=[]
  for (const path of paths) {
    const sourceId='file-'+digest(path)
    const reading=await readPickedFile(path).catch(()=>{throw new Error('无法读取原文件，请检查格式与权限')})
    const {version,capturedAt,missingReasons:gaps}=reading.snapshot
    files.push({path,sourceId,version})
    observeRevision(preview,sourceId,version)
    for (const [i,old] of refs.entries()) {
      if (old.sourceId!==sourceId) continue
      const rows=reading.rows.filter(row=>row.location===old.location)
      if (isMonthlyRate(old) && rows.length!==1) throw Error('月份、表头或计数缺失或不唯一，请手动核实口径')
      if (rows.length!==1 || !rows[0]?.text.trim()) throw new Error('原位置缺失或不唯一，请手动核对资料')
      const {location,text}=rows[0]!
      const next=selectedEvidence(preview,{...old,location,text,version,capturedAt,gaps,
        id:roomDigest([sourceId,version,location,text])})
      changes.push({from:old.id,to:next.id})
      sources[i]=next
    }
  }
  const {artifactId,version:baseVersion,paragraphId}=cmd
  return {id:randomUUID(),files,expires:Date.now()+120000,sources,
    base:{artifactId,version:baseVersion,paragraphId,changes,relatedParagraphs}}
}

export async function verifyFileRecheck(plan:FileRecheck) {
  for (const file of plan.files) {
    if (Date.now()>plan.expires || await readSourceBytes(file.path).then(digest,()=>undefined)!==file.version) {
      throw new Error('原文件已变化或预览已过期，请重新选择')
    }
  }
}
