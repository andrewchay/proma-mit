import {monthlyConflict} from './workbench-monthly-rate'
import { extname } from 'node:path'
import type { IpcMainInvokeEvent } from 'electron'
import type { RoomEvidence, WorkspaceSession } from '@gravitas/shared'
import { writeFileAtomic } from '@gravitas/shared/utils/node'
import { paragraphReferences } from './workspace-room-report'
import { sealed } from './workspace-room'

/** 任何模型或来源文本都只放在静态文本节点。导出不附带会话、私聊、原始摘录或网页链接。 */
function text(value:string) {
  return value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
}

export function renderRoomReport(room:WorkspaceSession, artifactId:string, version:number) {
  const report=room.reports.at(-1)
  if (!report || report.artifactId!==artifactId || report.version!==version) throw new Error('报告已更新，请核对当前版本')
  const references=new Map<string,RoomEvidence>()
  const content=report.paragraphs.map((part,i)=>{
    const round=room.rounds.find(r=>r.id===part.roundId)
    const answer=round?.replies.find(m=>m.agent===part.agent)
    if (!round || sealed(round) || !answer?.message || answer.state!=='done' || !answer.citations.length) {
      throw new Error('存在未完成的结论，无法导出')
    }
    const issue=monthlyConflict(room.evidence.filter(e=>round.evidence.includes(e.id)),answer.message,answer.citations)
    if(issue) throw Error(issue)
    const refs=paragraphReferences(room,part,answer.citations,true).map(id=>{
      const item=room.evidence.find(s=>s.id===id)
      if (!item || room.outdated.includes(id)) throw new Error('报告引用已换版，请先更新相应段落并复核')
      references.set(id,item)
      const index=[...references.keys()].indexOf(id)+1
      return '<a href="#ref-'+index+'">['+index+']</a>'
    })
    const role=round.userEditOf?'用户编辑':part.agent==='analyst'?'分析员':'复核员'
    const status=part.reviewId?'已交叉复核':answer.dissent?'存在异议':'用户选入'
    const audit=round.archiveRoundId && room.rounds.find(r=>r.id===round.archiveRoundId)?.recheck
    const provenance=audit && audit.artifactId===artifactId && audit.paragraphId===part.id && part.reviewId
      ? '<small>第 '+audit.version+' 版换版后双人独立核对 · 文件为重选版本，其他引用沿用历史摘录</small>' : ''
    return '<section><h2>第 '+(i+1)+' 段 · '+role+' · '+status+'</h2>'+provenance+'<p>'+text(answer.message)+'</p>'+refs.join(' ')+'</section>'
  })
  const sources=[...references.values()].map((item,i)=>
    '<li id="ref-'+(i+1)+'"><b>'+text(item.title)+'</b> · '+text(item.location)+
    (item.filters?.length?' · '+text(item.filters.join('，')):'')+
    '<br>采集于 '+new Date(item.capturedAt).toISOString()+' · 版本 '+text(item.version)+
    (item.gaps.length?'<br>范围说明 · '+text(item.gaps.join('，')):'')+'</li>')
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>项目协同报告 · 第 ${version} 版</title>
<style>
body{margin:auto;padding:5vw;max-width:720px;overflow-wrap:anywhere;font:16px/1.7 system-ui;color:#1f2937}
header{border-bottom:2px solid #17776c;padding-bottom:1rem}
h1{font-size:1.8rem;margin:0}h2{font-size:1rem;color:#13655c}
section{padding:1rem 0;border-bottom:1px solid #ddd;break-inside:avoid}
p{white-space:pre-wrap}a{color:#13655c}li,header{font-size:.85rem;color:#506173}
li{padding:.4rem}li:target{background:#e9f8f2}
</style></head><body><header><h1>项目协同报告 · 第 ${version} 版</h1>
${new Date(report.at).toISOString()} · 成果编号 ${text(artifactId)}</header>
<main>${content.join('')}</main><footer><h2>引用资料</h2><ol>${sources.join('')}</ol>
<small>以上结论对应采集时的资料版本。请回到原项目核对最新数据。</small></footer></body></html>`
}

export async function saveRoomReport(event:IpcMainInvokeEvent, artifactId:string, version:number, read:()=>WorkspaceSession, verify:()=>Promise<void>) {
  const {dialog,BrowserWindow}=require('electron') as typeof import('electron')
  const owner=BrowserWindow.fromWebContents(event.sender)
  if (!owner) throw new Error('无法确认导出窗口')
  const html=renderRoomReport(read(),artifactId,version)
  const file=await dialog.showSaveDialog(owner,{
    title:'保存报告正文和来源版本，不包括讨论记录及原始摘录',
    defaultPath:'项目协同报告-v'+version+'.html',
    filters:[{name:'离线 HTML',extensions:['html']}],
  })
  if (file.canceled || !file.filePath) return '已取消导出'
  if (extname(file.filePath).toLowerCase()!=='.html') throw new Error('请选择 HTML 文件')
  // 系统保存对话框期间可能已撤权或换版，落盘前再次核对。
  await verify()
  if (renderRoomReport(read(),artifactId,version)!==html) throw new Error('报告已变化，请重新核对')
  writeFileAtomic(file.filePath,html)
  return '已保存第 '+version+' 版报告'
}
