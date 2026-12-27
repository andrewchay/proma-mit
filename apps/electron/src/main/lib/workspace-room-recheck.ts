import {randomUUID} from 'node:crypto'
import type {RoomCommand, RoomEvidence, RoomRecheck, WorkspaceSession} from '@gravitas/shared'
import {readPickedFile, digest, readSourceBytes} from './workbench-file-source'
import {roomDigest, selectedEvidence, observeRevision} from './workspace-room'
import {paragraphReferences} from './workspace-room-report'

type Input=Extract<RoomCommand,{kind:'recheckFile'}>

export interface FileRecheck {
  id:string
  path:string
  expires:number
  version:string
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
  if (!stale.length || stale.some(e=>e.adapter!=='file' || e.sourceId!==stale[0]?.sourceId ||
    room.corrections?.some(c=>c.from===e.id))) throw new Error('仅支持同一文件换版，其他情形请手动选择资料')
  return {refs,sourceId:stale[0]!.sourceId}
}

export async function prepareFileRecheck(room:WorkspaceSession,cmd:Input,path:string):Promise<FileRecheck> {
  const {refs,sourceId}=recheckInputs(room,cmd)
  if ('file-'+digest(path)!==sourceId) throw new Error('请选择对应段落引用的原文件')
  const reading=await readPickedFile(path).catch(()=>{throw new Error('无法读取原文件，请检查格式与权限')})
  const {version,capturedAt,missingReasons:gaps}=reading.snapshot
  // 选择时原文件可能已再次变化。仅在预览副本中计算新一代引用。
  const preview=structuredClone(room)
  observeRevision(preview,sourceId,version)
  const changes:RoomRecheck['changes']=[]
  const sources=refs.map(old=>{
    if (old.sourceId!==sourceId) return old
    const rows=reading.rows.filter(row=>row.location===old.location)
    if (rows.length!==1 || !rows[0]?.text.trim()) throw new Error('原位置缺失或不唯一，请手动核对资料')
    const {location,text}=rows[0]
    const next=selectedEvidence(preview,{...old,location,text,version,capturedAt,gaps,
      id:roomDigest([sourceId,version,location,text])})
    changes.push({from:old.id,to:next.id})
    return next
  })
  const {artifactId,version:baseVersion,paragraphId}=cmd
  return {id:randomUUID(),path,expires:Date.now()+120000,version,sources,
    base:{artifactId,version:baseVersion,paragraphId,changes}}
}

/** 用户看过预览后仍可能再次改表。失配时不能把旧预览送给成员。 */
export async function verifyFileRecheck(plan:FileRecheck) {
  if (Date.now()>plan.expires || await readSourceBytes(plan.path).then(digest,()=>undefined)!==plan.version) {
    throw new Error('原文件已变化或预览已过期，请重新选择')
  }
}
