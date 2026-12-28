import {join} from 'node:path'
import {isRestrictedAdapter, type RoomReportView, type WorkspaceSession} from '@gravitas/shared'
import {getConfigDir} from './config-paths'
import {getOwnerManagementMessage} from './project-owner-management-store'
import {roomKey, WorkspaceRoomStore} from './workspace-room'
import {roomEntries} from './workspace-room-entries'

/** 只返回报告正文和已存档的引用位置。私聊、原文、权限和操作不进入通知视图。 */
export function reportFromTransfer(room:WorkspaceSession, id:string, latest:boolean): RoomReportView {
  const [link,duplicate]=room.transfers?.filter(t=>t.id===id) ?? []
  if (!link || duplicate || link.destination!=='owner') throw Error('无法确认转交记录')
  const versions=room.reports.filter(v=>v.artifactId===link.artifactId)
  const current=versions.at(-1)
  const original=versions.find(v=>v.version===link.version)
  if (!current || !original || versions.some((v,i)=>i>0 && v.version<=versions[i-1]!.version)) {
    throw Error('原报告版本缺失或不唯一')
  }
  const report=latest ? current : original
  const paragraphs=report.paragraphs.map(part=>{
    const round=room.rounds.find(r=>r.id===part.roundId)
    const author=round?.replies.find(r=>r.agent===part.agent)
    const review=part.reviewId ? room.rounds.find(r=>r.id===part.reviewId) : undefined
    if (!author?.message || author.state!=='done' || !author.citations.length ||
        (part.reviewId && (review?.edit?.draftId!==part.roundId || review.edit.paragraphId!==part.id))) {
      throw Error('报告段落或复核记录不完整')
    }
    for (const ref of [...(round?.evidence ?? []),...(review?.evidence ?? [])]) {
      const source=room.evidence.find(e=>e.id===ref)
      if (!source?.allowArchive || isRestrictedAdapter(source.adapter)) throw Error('此段使用了受控或未归档资料')
    }
    const ids=[...new Set([...author.citations,...(review?.replies[0]?.citations ?? [])])]
    const references=ids.map(ref=>{
      const source=room.evidence.find(e=>e.id===ref)
      if (!source?.allowArchive || isRestrictedAdapter(source.adapter) || (report===original && !link.evidenceRefs.includes(ref))) {
        throw Error('报告引用不在可回看范围内')
      }
      return source.title+' · '+source.location+' · '+source.version.slice(0,12)
    })
    return {text:author.message, stale:ids.some(ref=>room.outdated.includes(ref)), references}
  })
  return {version:report.version,notifiedVersion:original.version,latestVersion:current.version,paragraphs}
}

export function readReportNotice(projectId:string,messageId:string,latest:boolean): RoomReportView {
  if (typeof projectId!=='string'||typeof messageId!=='string'||typeof latest!=='boolean') throw Error('通知定位参数无效')
  const message=getOwnerManagementMessage(projectId,messageId)
  const target=message?.role==='assistant' && message.kind==='reply' &&
    /^room-([a-f0-9-]{36})-(watching|changed)$/.exec(message.eventId)
  if (!target) throw Error('找不到本项目的报告通知')
  const directory=join(getConfigDir(),'workspace-rooms')
  const store=new WorkspaceRoomStore(directory)
  // 只在当前项目仍绑定的工作区和账号中查找，拒绝来自消息正文的路径或版本号。
  let result:RoomReportView|undefined
  for (const entry of roomEntries(directory)) {
    if (!entry.updatedAt || entry.projectId!==projectId) continue
    const room=store.inspect(roomKey(entry))
    const link=room.transfers?.find(t=>t.id===target[1])
    if (!link) continue
    if (result || !message.content.startsWith('协同报告 '+link.artifactId+' 第 '+link.version+' 版 · ')) {
      throw Error('通知与报告版本不一致')
    }
    result=reportFromTransfer(room,link.id,latest)
  }
  if (!result) throw Error('原工作区已解绑或报告不可用')
  return result
}
