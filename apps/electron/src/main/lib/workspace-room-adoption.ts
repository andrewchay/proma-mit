import type {RoomCommand} from '@gravitas/shared'
import {digest,readSourceBytes} from './workbench-file-source'
import {observeRevision,type WorkspaceRoomStore} from './workspace-room'
import {updateReport} from './workspace-room-report'

/** 采用只复验本段作者与复核员的文件。选取的路径仅在本次确认期间有效。 */
export async function verifyAdoption(
  store:WorkspaceRoomStore, id:string, cmd:Extract<RoomCommand,{kind:'adopt'}>,
  pick:(names:string[])=>Promise<string[]>, check:()=>void,
) {
  const preview=store.read(id)
  if (preview.revision!==cmd.revision) throw Error('协同现场已更新，请刷新')
  // 使用读出的副本预演同一套规则。实际采用仍由原命令按修订号同步提交。
  updateReport(preview,cmd)
  const review=preview.rounds.find(r=>r.id===cmd.reviewId)!
  const files=new Map<string,{title:string;version:string}>()
  // 采用规则已保证复核员引用覆盖原稿，额外引用也须检查。
  for (const ref of review.replies[0]!.citations) {
    const item=preview.evidence.find(e=>e.id===ref)
    if (!item) throw Error('缺少原稿引用，请重新核对')
    if (item.adapter!=='file' && !item.sourceId.startsWith('file-')) continue
    const prior=files.get(item.sourceId)
    if (prior && prior.version!==item.version) throw Error('引用混用不同版本，请重新核对')
    files.set(item.sourceId,item)
  }
  if (!files.size) return
  const paths=await pick([...files.values()].map(f=>f.title))
  check()
  const selected=new Map(paths.map(path=>['file-'+digest(path),path]))
  if (paths.length!==files.size || [...files.keys()].some(key=>!selected.has(key))) {
    throw Error('未采用，请选齐本段引用的原文件')
  }
  const changes=new Map<string,string>()
  for (const [sourceId,path] of selected) {
    check()
    const version=await readSourceBytes(path).then(digest,()=>{throw Error('无法读取原文件，未采用修订')})
    if (files.get(sourceId)!.version!==version) changes.set(sourceId,version)
  }
  check()
  if (changes.size) {
    store.change(id,cmd.revision,room=>{
      for (const [sourceId,version] of changes) observeRevision(room,sourceId,version)
    })
    throw Error('原文件已换版，未采用修订，请复核受影响段落')
  }
}
