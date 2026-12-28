import { randomUUID } from 'node:crypto'
import { readFileSync, readdirSync, rmSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { basename, dirname, join, isAbsolute } from 'node:path'
import type { RoomTransfer, WorkbenchScope, WorkspaceSession } from '@gravitas/shared'
import { writeFileAtomic } from '@gravitas/shared/utils/node'
import { digest, readSourceBytes } from './workbench-file-source'
import { logRoom, observeRevision, roomKey, type WorkspaceRoomStore } from './workspace-room'
import { ownerScope, syncRoomTransfers } from './workspace-room-transfer'

type Scope = WorkbenchScope & {projectId:string}
type Target={path:string;canonical:string}
type Grant = Target & {scope:Scope;linkId:string;expiresAt:number;additional?:Target[]}
type Probe = (grant:Grant)=>Promise<string>

function linkedFile(room:WorkspaceSession, link:RoomTransfer, sourceId:string) {
  return room.evidence.find(e=>link.evidenceRefs.includes(e.id) && e.sourceId===sourceId &&
    e.adapter==='file' && e.allowArchive && !room.outdated.includes(e.id))
}

// 只解析所在目录，文件本身仍由 O_NOFOLLOW 打开，包括首次授权时。
async function canonicalPath(path:string) {
  return join(await realpath(dirname(path)),basename(path))
}

async function probe({path,canonical}:Grant) {
  if (await canonicalPath(path)!==canonical) throw new Error('原路径已改变')
  return digest(await readSourceBytes(canonical))
}

/** 仅主进程持有原路径。授权先写入独立文件，随后用现场修订号激活，孤立授权不可用于读取。 */
export class RoomFileWatches {
  private pending=new Set<string>()
  constructor(private store:WorkspaceRoomStore, private dir:string, private checkScope:(scope:Scope)=>void,
    private readVersion:Probe=probe, private timeoutMs=30_000) {}

  private path(id:string) {
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error('文件授权无效')
    return join(this.dir,id+'.json')
  }

  async start(scope:Scope,linkId:string,revision:number,selection:string|string[],check:()=>void) {
    const key=roomKey(scope)
    const paths=typeof selection==='string'?[selection]:selection
    if (!paths.length || paths.length>8 || new Set(paths).size!==paths.length) throw new Error('请选择一至八份不同的原件')
    const sourceIds=paths.map(path=>'file-'+digest(path))
    const validate=()=>{
      check()
      this.checkScope(scope)
      const room=this.store.read(key)
      const link=room.transfers?.find(t=>t.id===linkId && t.destination==='owner')
      if (room.paused || room.revision!==revision || link?.state!=='watching' ||
          link.fileWatch?.status==='active' || link.ownerScope!==ownerScope(scope.projectId)) {
        throw new Error('请核对跟进状态与项目目标')
      }
      return sourceIds.map((sourceId,i)=>{
        const source=linkedFile(room,link,sourceId)
        if (!source || !isAbsolute(paths[i]!)) throw new Error('请选取该报告引用的原文件')
        return source
      })
    }
    const sources=validate()
    const id=randomUUID()
    const expiresAt=Date.now()+7*86400000
    const shared={scope:{projectId:scope.projectId,workspaceId:scope.workspaceId,accountRef:scope.accountRef},linkId,expiresAt}
    const targets:Target[]=[]
    const changed:{sourceId:string;version:string}[]=[]
    for (const [i,path] of paths.entries()) {
      const canonical=await canonicalPath(path).catch(()=>{throw new Error('无法定位原文件，请检查文件和权限')})
      validate()
      const version=await this.readVersion({...shared,path,canonical}).catch(()=>{throw new Error('原文件无法核验，请检查文件和权限')})
      validate()
      if (version!==sources[i]!.version) changed.push({sourceId:sourceIds[i]!,version})
      targets.push({path,canonical})
    }
    if (changed.length) {
      this.store.change(key,revision,r=>{for (const item of changed) observeRevision(r,item.sourceId,item.version)})
      syncRoomTransfers(this.store,scope)
      throw new Error('原文件已换版，请先重新复核')
    }
    const grant:Grant={...shared,...targets[0]!,additional:targets.slice(1)}
    writeFileAtomic(this.path(id),JSON.stringify(grant))
    try {
      this.store.change(key,revision,r=>{
        r.transfers!.find(t=>t.id===linkId)!.fileWatch={id,sourceId:sourceIds[0]!,sourceIds:sourceIds.length>1?sourceIds:undefined,expiresAt,status:'active'}
        logRoom(r,'user','已允许本机核对 '+sources.length+' 份原件版本，有效期 7 天',linkId)
      })
    } catch(error) {
      this.remove(id)
      throw error
    }
    this.store.recordWatch(key,id,'ok')
  }

  remove(id:string) {
    rmSync(this.path(id),{force:true})
  }

  stop(scope:Scope,linkId:string,revision:number) {
    const room=this.store.change(roomKey(scope),revision,r=>{
      const rule=r.transfers?.find(t=>t.id===linkId)?.fileWatch
      if (rule?.status!=='active') throw new Error('文件检查已结束')
      rule.status='stopped'
      logRoom(r,'user','已停止后台文件检查，保留工作台变化提醒',linkId)
    })
    this.remove(room.transfers!.find(t=>t.id===linkId)!.fileWatch!.id)
  }

  /** 每次读取前后重新核验，暂停、解绑或到期时不采纳迟到结果。 */
  private active(scope:Scope,id:string) {
    const key=roomKey(scope)
    const room=this.store.read(key)
    const link=room.transfers?.find(t=>t.fileWatch?.id===id && t.destination==='owner')
    const rule=link?.fileWatch
    // 换版落盘后、Owner 消息入库前退出时，仅补齐原事件，不能重新读取文件。
    if (link?.state==='watching' && (rule?.status==='changed' || rule?.status==='unavailable')) {
      if (room.paused) return
      try { this.checkScope(scope) } catch {
        this.store.change(key,room.revision,r=>{
          r.transfers!.find(t=>t.id===link.id)!.state='blocked'
          logRoom(r,'system','项目绑定已变化，停止通知',link.id)
        })
        this.remove(id)
        return
      }
      syncRoomTransfers(this.store,scope)
    }
    if (link?.state!=='watching' || rule?.status!=='active') {
      this.remove(id)
      return
    }
    const expired=Date.now()>=rule.expiresAt
    let blocked=false
    try {
      this.checkScope(scope)
      blocked=link.ownerScope!==ownerScope(scope.projectId)
    } catch { blocked=true }
    if (expired || blocked) {
      this.store.change(key,room.revision,r=>{
        const t=r.transfers!.find(item=>item.id===link.id)!
        t.fileWatch!.status=blocked?'stopped':'expired'
        if (blocked) t.state='blocked'
        logRoom(r,'system',blocked?'绑定或目标已变化，停止跟进':'文件授权已到期，后台检查停止',link.id)
      })
      this.remove(id)
      return
    }
    if (room.paused) return
    const sourceIds=rule.sourceIds??[rule.sourceId]
    if (!sourceIds.length || sourceIds.some(sourceId=>!linkedFile(room,link,sourceId)) || room.reports.at(-1)?.version!==link.version || link.evidenceRefs.some(ref=>room.outdated.includes(ref))) {
      syncRoomTransfers(this.store,scope)
      return
    }
    return {room,sourceIds,link,rule}
  }

  async check(scope:Scope,id:string) {
    const before=this.active(scope,id)
    if (!before) return
    if (this.pending.has(id)) return
    this.pending.add(id)
    // 读操作可能无法取消。过期回调不得继续打开下一份文件或写入协同记录。
    let current=true
    let timer:ReturnType<typeof setTimeout>|undefined
    const deadline=Date.now()+this.timeoutMs
    const until=new Promise<'timeout'>(resolve=>{timer=setTimeout(()=>resolve('timeout'),this.timeoutMs)})
    try {
      const result=await Promise.race([until,this.probeGroup(scope,id,before,()=>current && Date.now()<deadline)])
      if (result==='timeout') {
        if (this.active(scope,id)?.room.revision===before.room.revision) {
          this.store.recordWatch(before.room.id,id,'timeout')
          const health=this.store.watchHealth(before.room)[id]
          if (health?.state==='timeout' && health.gapFrom) {
            const {appendOwnerManagementMessage}=require('./project-owner-management-store') as typeof import('./project-owner-management-store')
            const content='第 '+before.link.version+' 版报告的文件检查超时，期间是否换版未知。请从工作台的「检查中断」打开这条跟进。'
            appendOwnerManagementMessage({projectId:scope.projectId,eventId:'room-'+id+'-timeout-'+health.gapFrom,role:'assistant',kind:'reply',content})
          }
        }
        return
      }
      return result
    } finally {
      current=false
      clearTimeout(timer)
      this.pending.delete(id)
    }
  }

  private async probeGroup(scope:Scope,id:string,before:NonNullable<ReturnType<RoomFileWatches['active']>>,valid:()=>boolean) {
    const versions=new Map<string,string>()
    try {
      const grant:Grant=JSON.parse(readFileSync(this.path(id),'utf8'))
      const targets=[grant,...(grant.additional??[])]
      if (roomKey(grant.scope)!==roomKey(scope) || grant.linkId!==before.link.id ||
        grant.expiresAt!==before.rule.expiresAt || targets.length!==before.sourceIds.length ||
        targets.some((t,i)=>'file-'+digest(t.path)!==before.sourceIds[i])) throw new Error('文件授权不匹配')
      for (const [i,{path,canonical}] of targets.entries()) {
        if (!valid()) return 'timeout'
        if (this.active(scope,id)?.room.revision!==before.room.revision) return
        try { versions.set(before.sourceIds[i]!,await this.readVersion({...grant,path,canonical})) }
        catch { /* 记录失联，只失效受影响的来源。 */ }
      }
    } catch { /* 无法核对整组授权，所有对应来源需复核。 */ }
    if (!valid()) return 'timeout'
    const live=this.active(scope,id)
    if (!live || live.room.revision!==before.room.revision) return
    const changed=live.sourceIds.filter(sourceId=>versions.get(sourceId)!==linkedFile(live.room,live.link,sourceId)?.version)
    const missing=versions.size!==live.sourceIds.length
    this.store.recordWatch(live.room.id,id,missing?'unavailable':'ok')
    if (!changed.length) return 'same'
    this.store.change(live.room.id,live.room.revision,r=>{
      const link=r.transfers!.find(t=>t.id===live.link.id)!
      link.fileWatch!.status=missing?'unavailable':'changed'
      logRoom(r,'system',missing?'原文件无法核验，请重新选择并复核':'后台核对发现原文件换版',link.id)
      for (const sourceId of changed) observeRevision(r,sourceId,versions.get(sourceId)??'unavailable-'+id)
    })
    syncRoomTransfers(this.store,scope)
    this.remove(id)
    return 'changed'
  }

  private async inspect(scope:Scope,id:string) {
    const result=await this.check(scope,id)
    if (result!=='same') return
    const live=this.active(scope,id)
    if (!live || live.rule.warnedAt || live.rule.expiresAt-Date.now()>86400000) return
    const {appendOwnerManagementMessage}=require('./project-owner-management-store') as typeof import('./project-owner-management-store')
    const content='第 '+live.link.version+' 版报告的 '+live.sourceIds.length+' 份原件授权将在 24 小时内到期。需要继续检查时，请在项目协同中重新选择原件。'
    appendOwnerManagementMessage({projectId:scope.projectId,eventId:'room-'+id+'-expiring',role:'assistant',kind:'reply',content})
    this.store.change(live.room.id,live.room.revision,r=>{
      r.transfers!.find(t=>t.id===live.link.id)!.fileWatch!.warnedAt=Date.now()
      logRoom(r,'system',content,live.link.id)
    })
  }

  async sweep(scopes:Scope[] = []) {
    const tasks:Promise<void>[]=[]
    const enqueue=(scope:Scope,id:string)=>{
      if (this.pending.has(id)) return
      tasks.push(this.inspect(scope,id).catch(()=>{console.warn('[协同] 单项文件跟进暂不可用')}))
    }
    try {
      // 单独从协同记录发现授权丢失的跟进；绝不按不匹配的范围读取文件。
      const seen=new Set<string>()
      for (const scope of scopes) {
        try {
          const room=this.store.watchCandidate(roomKey(scope))
          for (const t of room?.transfers ?? []) {
            if (!t.fileWatch || t.state!=='watching' || !['active','changed','unavailable'].includes(t.fileWatch.status)) continue
            seen.add(t.fileWatch.id)
            enqueue(scope,t.fileWatch.id)
          }
        } catch { console.warn('[协同] 无法核对项目文件授权') }
      }
      for (const name of readdirSync(this.dir)) {
        if (seen.has(name.slice(0,-5))) continue
        if (!/^[0-9a-f-]{36}\.json$/.test(name)) continue
        try {
          const grant:Grant=JSON.parse(readFileSync(join(this.dir,name),'utf8'))
          enqueue(grant.scope,name.slice(0,-5))
        } catch { console.warn('[协同] 单项文件跟进暂不可用') }
      }
    } catch(error) {
      if ((error as NodeJS.ErrnoException).code!=='ENOENT') console.warn('[协同] 无法读取文件跟进列表')
    }
    await Promise.all(tasks)
  }
}
