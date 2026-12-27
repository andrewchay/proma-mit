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
type Grant = {scope:Scope; linkId:string; path:string; canonical:string; expiresAt:number}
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
  private sweeping=false
  constructor(private store:WorkspaceRoomStore, private dir:string, private checkScope:(scope:Scope)=>void,
    private readVersion:Probe=probe) {}

  private path(id:string) {
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error('文件授权无效')
    return join(this.dir,id+'.json')
  }

  async start(scope:Scope,linkId:string,revision:number,path:string,check:()=>void) {
    const key=roomKey(scope)
    const sourceId='file-'+digest(path)
    const validate=()=>{
      check()
      this.checkScope(scope)
      const room=this.store.read(key)
      const link=room.transfers?.find(t=>t.id===linkId && t.destination==='owner')
      if (room.paused || room.revision!==revision || link?.state!=='watching' ||
          link.fileWatch?.status==='active' || link.ownerScope!==ownerScope(scope.projectId)) {
        throw new Error('请核对跟进状态与项目目标')
      }
      const source=linkedFile(room,link,sourceId)
      if (!source || !isAbsolute(path)) throw new Error('请选取该报告引用的原文件')
      return source
    }
    const source=validate()
    const id=randomUUID()
    const expiresAt=Date.now()+7*86400000
    const canonical=await canonicalPath(path).catch(()=>{throw new Error('无法定位原文件，请检查文件和权限')})
    const grant:Grant={scope:{projectId:scope.projectId,workspaceId:scope.workspaceId,accountRef:scope.accountRef},
      linkId,path,canonical,expiresAt}
    validate()
    const version=await this.readVersion(grant).catch(()=>{throw new Error('原文件无法核验，请检查文件和权限')})
    validate()
    if (version!==source.version) {
      this.store.change(key,revision,r=>observeRevision(r,sourceId,version))
      syncRoomTransfers(this.store,scope)
      throw new Error('原文件已换版，请先重新复核')
    }
    writeFileAtomic(this.path(id),JSON.stringify(grant))
    try {
      this.store.change(key,revision,r=>{
        r.transfers!.find(t=>t.id===linkId)!.fileWatch={id,sourceId,expiresAt,status:'active'}
        logRoom(r,'user','已允许本机核对「'+source.title+'」版本，有效期 7 天',linkId)
      })
    } catch(error) {
      this.remove(id)
      throw error
    }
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
    const source=linkedFile(room,link,rule.sourceId)
    if (!source || room.reports.at(-1)?.version!==link.version || link.evidenceRefs.some(ref=>room.outdated.includes(ref))) {
      syncRoomTransfers(this.store,scope)
      return
    }
    return {room,source,link,rule}
  }

  async check(scope:Scope,id:string) {
    const before=this.active(scope,id)
    if (!before) return
    let version:string|undefined
    try {
      const grant:Grant=JSON.parse(readFileSync(this.path(id),'utf8'))
      if (roomKey(grant.scope)!==roomKey(scope) || grant.linkId!==before.link.id ||
        grant.expiresAt!==before.rule.expiresAt || 'file-'+digest(grant.path)!==before.source.sourceId) {
        throw new Error('文件授权不匹配')
      }
      version=await this.readVersion(grant)
    } catch { /* 文件失联或授权记录无法验证时，旧版不能继续交付。 */ }
    const live=this.active(scope,id)
    if (!live || live.room.revision!==before.room.revision) return
    if (version===live.source.version) return 'same'
    this.store.change(live.room.id,live.room.revision,r=>{
      const link=r.transfers!.find(t=>t.id===live.link.id)!
      link.fileWatch!.status=version?'changed':'unavailable'
      logRoom(r,'system',version?'后台核对发现原文件换版':'原文件无法核验，请重新选择并复核',link.id)
      observeRevision(r,live.source.sourceId,version??'unavailable-'+id)
    })
    syncRoomTransfers(this.store,scope)
    this.remove(id)
    return 'changed'
  }

  async sweep(scopes:Scope[] = []) {
    if (this.sweeping) return
    this.sweeping=true
    try {
      // 单独从协同记录发现授权丢失的跟进；绝不按不匹配的范围读取文件。
      const seen=new Set<string>()
      for (const scope of scopes) {
        try {
          const room=this.store.read(roomKey(scope))
          for (const t of room.transfers ?? []) {
            if (t.fileWatch?.status!=='active') continue
            seen.add(t.fileWatch.id)
            await this.check(scope,t.fileWatch.id)
          }
        } catch { console.warn('[协同] 无法核对项目文件授权') }
      }
      for (const name of readdirSync(this.dir)) {
        if (seen.has(name.slice(0,-5))) continue
        if (!/^[0-9a-f-]{36}\.json$/.test(name)) continue
        try {
          const grant:Grant=JSON.parse(readFileSync(join(this.dir,name),'utf8'))
          await this.check(grant.scope,name.slice(0,-5))
        } catch { console.warn('[协同] 单项文件跟进暂不可用') }
      }
    } catch(error) {
      if ((error as NodeJS.ErrnoException).code!=='ENOENT') console.warn('[协同] 无法读取文件跟进列表')
    } finally { this.sweeping=false }
  }
}
