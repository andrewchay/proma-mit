import { isRestrictedAdapter } from '@gravitas/shared'
import { randomUUID } from 'node:crypto'
import type { RoomTransfer, RoomTransferCommand, RoomTransferPreview, WorkbenchScope, WorkspaceSession } from '@gravitas/shared'
import { logRoom, roomDigest, roomKey, type WorkspaceRoomStore } from './workspace-room'
import { renderRoomReport } from './workspace-room-delivery'
import { paragraphReferences } from './workspace-room-report'

type Scope = WorkbenchScope & {projectId:string}
type Request = Extract<RoomTransferCommand,{kind:'transfer'}>
const previews=new Map<string,{digest:string;token:string;until:number}>()

export function clearRoomTransfer(session:string) {
  previews.delete(session)
}

/** 只绑定已有项目管理主体。提醒不创建自主执行授权，也不把报告或员工私聊放入 Owner 提示。 */
export function ownerScope(projectId:string) {
  const {getOwnerManager}=require('./project-owner-management-store') as typeof import('./project-owner-management-store')
  const {getProjectOwnerGoalDraft}=require('./project-owner-goal-service') as typeof import('./project-owner-goal-service')
  const {getProject}=require('./project-sqlite-store') as typeof import('./project-sqlite-store')
  const project=getProject(projectId)
  const manager=getOwnerManager(projectId)
  const goal=getProjectOwnerGoalDraft(projectId)
  if (!project || project.archivedAt!=null || ['cancelled','completed'].includes(project.status) || !goal || manager?.status!=='active') {
    throw new Error('请先为本项目保存目标并启用项目 Owner')
  }
  return roomDigest([projectId,manager.ownerId,manager.conversationId,manager.revision,goal.revision])
}

function changed(room:WorkspaceSession,link:RoomTransfer) {
  const latest=room.reports.at(-1)
  return latest?.artifactId!==link.artifactId || latest.version!==link.version ||
    link.evidenceRefs.some(id=>room.outdated.includes(id) || !room.evidence.some(e=>e.id===id))
}

/** 重开和观察换版时补齐跨存储回执。稳定事件 ID 使 Owner 消息在崩溃后仍只有一条。 */
export function syncRoomTransfers(store:WorkspaceRoomStore,scope:Scope) {
  const key=roomKey(scope)
  const room=store.read(key)
  if (!room.transfers?.length || room.paused) return
  for (const link of room.transfers) {
    if (link.state==='cancelled' || link.state==='blocked' || link.state==='changed') continue
    const stale=changed(room,link)
    if (link.destination==='storyboard') {
      if (!stale || link.state!=='saved') continue
      link.state='changed'
    } else {
      try {
        if (link.ownerScope!==ownerScope(scope.projectId)) link.state='blocked'
      } catch { link.state='blocked' }
      if (link.state!=='blocked') {
        if (!stale && link.state==='watching') continue
        const {appendOwnerManagementMessage}=require('./project-owner-management-store') as typeof import('./project-owner-management-store')
        const state=stale?'changed':'watching'
        const subject='协同报告 '+link.artifactId+' 第 '+link.version+' 版 · '+link.evidenceRefs.length+' 条引用'
        const reason=link.fileWatch?.status==='unavailable'?' 文件暂时无法核验':' 已换版或纠错'
        appendOwnerManagementMessage({projectId:scope.projectId,eventId:'room-'+link.id+'-'+state,role:'assistant',kind:'reply',
          content:subject+(stale?reason+'，请回到工作台复核。原跟进已停止。':' 已接手。协同空间记录到证据或报告变化时提醒，禁止自动改稿或发布。')+
            '\n引用编号 '+link.evidenceRefs.join('、')})
        link.state=state
      }
    }
    const state=link.state
    const label=link.destination==='owner'?'项目 Owner':'分镜草稿'
    store.change(key,store.read(key).revision,r=>{
      const current=r.transfers!.find(t=>t.id===link.id)!
      current.state=state
      if (state!=='watching' && current.fileWatch?.status==='active') current.fileWatch.status='stopped'
      logRoom(r,'system',label+' · 第 '+link.version+' 版 · '+(state==='blocked'?'项目目标或 Owner 已变化，请重新确认':
        state==='changed'?'原报告或证据已变化，需重新复核':'已接手变化提醒'),link.id)
    })
  }
}

function plan(room:WorkspaceSession,cmd:Request,scope:Scope) {
  if (cmd.destination!=='owner' && cmd.destination!=='storyboard') throw new Error('未知接手方')
  if (room.paused || room.operations.some(o=>['unknown','dispatched'].includes(o.state)) ||
      room.rounds.at(-1)?.replies.some(m=>m.state==='working')) throw new Error('请先恢复协同并完成核对')
  renderRoomReport(room,cmd.artifactId,cmd.version)
  const report=room.reports.at(-1)!
  if (room.transfers?.some(t=>t.destination===cmd.destination && t.artifactId===cmd.artifactId && t.version===cmd.version &&
      t.state!=='cancelled' && t.state!=='blocked')) throw new Error('该版本已经提交，请查看原回执')
  const ids=new Set<string>()
  const paragraphs=report.paragraphs.map(p=>{
    if (!p.reviewId) throw new Error('请先改写并交叉复核报告中的每一段')
    const draft=room.rounds.find(r=>r.id===p.roundId)!
    const review=room.rounds.find(r=>r.id===p.reviewId)!
    // 未显式引用的材料也可能被复述。含受控上下文的改稿和审稿不能被转存为分镜。
    if ([...draft.evidence,...review.evidence].some(id=>{
      const e=room.evidence.find(item=>item.id===id)
      return !e?.allowArchive || isRestrictedAdapter(e.adapter)
    })) throw new Error('该段落的上下文包含受控资料，请改用可归档的选区返工并复核')
    const reply=draft.replies.find(m=>m.agent===p.agent)!
    const refs=paragraphReferences(room,p,reply.citations,true)
    for (const id of refs) ids.add(id)
    return {refs,text:reply.message!}
  })
  const evidence=[...ids].map(id=>room.evidence.find(e=>e.id===id)!)
  if (!evidence.length || evidence.some(e=>!e.allowArchive || !e.text.trim() || isRestrictedAdapter(e.adapter))) {
    throw new Error('受控或未存档的引文不能转交，请重新选取可归档资料并复核')
  }
  const locations=evidence.map(e=>e.title+' · '+e.location+' · '+e.version.slice(0,10))
  const {artifactId,version,destination}=cmd
  const summary={artifactId,version,destination,locations}
  if (destination==='owner') return {summary,evidence,owner:ownerScope(scope.projectId)}
  if (evidence.length>3) throw new Error('本机分镜支持 1 至 3 条不同引用，请缩小报告范围')
  const shots=evidence.map((e,index)=>({
    citation:index+1,seconds:5,subtitle:Array.from(e.text.trim()).slice(0,30).join(''),
    visual:paragraphs.filter(p=>p.refs.includes(e.id)).map(p=>p.text).join('\n'),
  }))
  if (shots.some(s=>s.visual.length>1500)) throw new Error('分镜说明超出 1500 字，请先精简报告')
  return {summary:{...summary,shots},evidence,shots}
}

async function reconcile(store:WorkspaceRoomStore,key:string,id:string,check:()=>void) {
  const {getNewMediaRecord}=await import('./new-media/new-media-sqlite-store')
  const receipt=await getNewMediaRecord<{topicId:string;roomId:string;artifactId:string;version:number;evidenceRefs:string[]}>('workspace-storyboard-receipt',id)
  check()
  const room=store.read(key)
  const item=room.transfers?.find(t=>t.id===id && t.destination==='storyboard')
  // 只有持久记录证明尚未进入写入阶段，才允许用户核对后重新预览。
  if (item?.state==='pending' && item.preparingStoryboard && !receipt) {
    store.change(key,room.revision,r=>{
      r.transfers!.find(t=>t.id===id)!.state='cancelled'
      logRoom(r,'system','已核实分镜写入尚未开始，原批准失效，可重新预览',id)
    })
    return
  }
  if (!item || !receipt || receipt.roomId!==key || receipt.artifactId!==item.artifactId || receipt.version!==item.version ||
      roomDigest(receipt.evidenceRefs)!==roomDigest(item.evidenceRefs)) throw new Error('未找到匹配回执，保留待核对，不自动重试')
  if (item.state!=='pending') return
  store.change(key,room.revision,r=>{
    const link=r.transfers!.find(t=>t.id===id)!
    link.state=changed(room,item)?'changed':'saved'
    link.topicId=receipt.topicId
    logRoom(r,'system','第 '+item.version+' 版 · 已保存至本机选题 · '+receipt.topicId,id)
  })
}

export async function transferRoomReport(store:WorkspaceRoomStore,scope:Scope,session:string,cmd:RoomTransferCommand,
  check:()=>void):Promise<RoomTransferPreview|undefined> {
  check()
  const key=roomKey(scope)
  const room=store.read(key)
  if (room.revision!==cmd.revision) throw new Error('协同现场已更新，请刷新')
  if (cmd.kind==='stopOwner') {
    store.change(key,room.revision,r=>{
      const link=r.transfers?.find(t=>t.id===cmd.id && t.destination==='owner' && (t.state==='watching'||t.state==='pending'))
      if (!link) throw new Error('跟进已结束')
      link.state='cancelled'
      if (link.fileWatch?.status==='active') link.fileWatch.status='stopped'
      logRoom(r,'user','已停止项目 Owner 跟进第 '+link.version+' 版',link.id)
    })
    return
  }
  if (cmd.kind==='checkStoryboard') {
    if (!room.transfers?.some(t=>t.id===cmd.id && t.destination==='storyboard' && t.state==='pending')) throw new Error('没有待核对分镜')
    await reconcile(store,key,cmd.id,check)
    return
  }
  if (cmd.kind!=='transfer') throw new Error('未知操作')
  const proposal=plan(room,cmd,scope)
  const {artifactId,version,destination}=cmd
  const digest=roomDigest([key,room.revision,proposal])
  if (cmd.token===undefined) {
    const token=randomUUID()
    previews.set(session,{token,digest,until:Date.now()+120000})
    return {...proposal.summary,token}
  }
  const preview=previews.get(session)
  previews.delete(session)
  if (!preview || preview.until<Date.now() || preview.token!==cmd.token || preview.digest!==digest) throw new Error('转交范围已变更，请重新预览')
  const id=randomUUID()
  const evidenceRefs=proposal.evidence.map(e=>e.id)
  const saved=store.change(key,room.revision,r=>{
    ;(r.transfers??=[]).push({id,artifactId,version,destination,state:'pending',preparingStoryboard:destination==='storyboard'||undefined,evidenceRefs,ownerScope:proposal.owner,at:Date.now()})
    logRoom(r,'user','第 '+version+' 版 · 已批准'+(destination==='owner'?'交给项目 Owner 跟进变化':'保存本地分镜'),id)
  })
  if (destination==='owner') {
    syncRoomTransfers(store,scope)
    return
  }
  const {createEvidenceStoryboard}=await import('./new-media/editorial-evidence')
  const rows=proposal.evidence.map(e=>({label:e.title,location:e.location,text:e.text,snapshot:{
    sourceId:e.sourceId,snapshotId:e.id,version:e.version,capturedAt:e.capturedAt,contentDigest:roomDigest(e.text),
    coverage:'partial' as const,missingReasons:e.gaps,
  }}))
  let writeStarted=false
  try {
    await createEvidenceStoryboard({comparisonId:id,title:'协同报告 '+artifactId.slice(0,8)+' 第 '+version+' 版',shots:proposal.shots!},
    rows,scope,()=>{
      check()
      if (store.read(key).revision!==saved.revision) throw new Error('协同现场已变化，未写入分镜')
      store.change(key,saved.revision,r=>{
        delete r.transfers!.find(t=>t.id===id)!.preparingStoryboard
      })
      writeStarted=true
    },{id,roomId:key,artifactId,version,evidenceRefs})
  } catch (error) {
    // 写入前校验失败可重新提议。进入事务后即使回执丢失也绝不自动补发。
    if (!writeStarted) {
      store.change(key,store.read(key).revision,r=>{
        const item=r.transfers!.find(t=>t.id===id)!
        if (item.state==='pending') item.state='cancelled'
        logRoom(r,'system','分镜未开始写入，请重新预览',id)
      })
    }
    throw error
  }
  await reconcile(store,key,id,check)
}
