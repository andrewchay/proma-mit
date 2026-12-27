import {outdatedReportRefs,type WorkspaceSession} from '@gravitas/shared'
import type {AgentTraceRunSummary,TraceReviewEvidence} from '../../../types/agent-trace'

declare const __APP_VERSION__:string
const build=typeof __APP_VERSION__==='string'?__APP_VERSION__:'test'
const count=(n:number,label:string)=>n? n+' '+label:''
export function checkRun(run:AgentTraceRunSummary|undefined,e:TraceReviewEvidence|undefined,unknown:number|undefined) {
  const tools=e?.tools??[]
  const assets=e?.assets??[]
  const findings=[
    !run?'未找到运行记录，请查看原会话。':'',
    run&&!e?'无法读取本轮明细。受控会话请回所属项目复核。':'',
    e&&!e.ready?'记录仍在更新或未完整采集，暂不能判定完成。':'',
    unknown===undefined?'无法读取未知动作清单。':count(unknown,'个动作待人工核对，请勿重复执行。'),
    count(tools.filter(t=>t.outcome==='error').length,'次工具调用失败，请查看后续是否已修复。'),
    count(tools.filter(t=>t.outcome==='unknown').length,'次工具调用尚无明确结果。'),
    count(assets.filter(a=>['changed','missing'].includes(a.sourceStatus??'')).length,'份来源已变化或丢失，请重新核对。'),
    count(assets.filter(a=>!a.sourceStatus || a.sourceStatus==='unverified').length,'份来源尚未核验版本。'),
    count(run?.calls.filter(c=>Number(c.httpStatus)>=400).length??0,'次模型请求返回错误状态。'),
    e&&!e.messages.some(m=>m.match==='verified'&&m.role==='assistant')?'缺少可验证的回答，无法判断交付质量。':'',
  ].filter(Boolean)
  return {findings,diagnosis:{build,at:run?.startedAt,ended:!!run?.endedAt,capture:run?.captureStatus,
    calls:run?.calls.map(c=>c.httpStatus??null),trace:e?.traceFingerprint.slice(0,12),
    tools:tools.map(t=>t.outcome),assets:assets.map(a=>a.sourceStatus??'unverified'),unknown,findings}}
}

export function roomFeedback(room:WorkspaceSession) {
  return {build,session:room.id.slice(0,12),revision:room.revision,paused:room.paused,
    stale:outdatedReportRefs(room).size,report:room.reports.at(-1)?.version,
    rounds:room.rounds.slice(-8).map(r=>({at:r.at,id:r.id.slice(0,8),audience:r.audience,
      calls:r.contexts?.map(c=>({agent:c.agent,request:c.promptDigest.slice(0,12),
        history:c.historyRounds.length,sources:c.evidenceRefs.length})),
      replies:r.replies.map(m=>({agent:m.agent,state:m.state,failure:m.failure,citations:m.citations.length}))})),
    operations:room.operations.slice(-12).map(o=>({id:o.id.slice(0,8),actor:o.actor,state:o.state})),
    transfers:room.transfers?.slice(-8).map(t=>({to:t.destination,version:t.version,state:t.state,watch:t.fileWatch?.status})),
    events:room.timeline.slice(-12).map(({actor,at})=>({actor,at}))}
}
