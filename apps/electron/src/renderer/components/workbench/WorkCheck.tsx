import * as React from 'react'
import {atom,useAtom,useAtomValue} from 'jotai'
import type {AgentSessionMeta} from '@gravitas/shared'
import {channelsAtom} from '../../atoms/chat-atoms'
import {executingAgentSessionIdsAtom} from '../../atoms/agent-atoms'
import type {AgentTraceRunSummary,WorkCheckResult,TraceReviewEvidence} from '../../../types/agent-trace'
import {checkRun} from './work-check'

function useField<T>(value:T){
  const initial=React.useRef(value)
  return useAtom(React.useMemo(()=>atom(initial.current),[]))
}
const button='rounded-md bg-muted px-3 py-1.5 text-xs font-medium hover:bg-primary/10 disabled:opacity-50'
import {Feedback} from './Feedback'
interface Reading {
  run?:AgentTraceRunSummary
  evidence?:TraceReviewEvidence
  unknown?:number
  retries?:number
}
export function SessionCheck({session}:{session:AgentSessionMeta}){
  const [active,setActive]=useField(false)
  return <details className="mx-4 max-h-72 shrink-0 overflow-auto text-xs" onToggle={e=>setActive(e.currentTarget.open)}>
    <summary className="cursor-pointer py-1 text-muted-foreground">检查当前工作 · 运行记录与反馈</summary>
    {active&&<WorkCheck agents={[session]}/>}
  </details>
}
function RunCheck({id}:{id:string}){
  const running=useAtomValue(executingAgentSessionIdsAtom).has(id)
  const [data,setData]=useField<Reading|null>(null)
  const [generation,refresh]=useField(0)
  const [model,select]=useField('')
  const [result,setResult]=useField<WorkCheckResult|null>(null)
  const [busy,setBusy]=useField(false)
  const [error,setError]=useField('')
  const channels=useAtomValue(channelsAtom)
  const choices=channels.filter(c=>c.enabled).flatMap(c=>c.models.filter(m=>m.enabled).map(m=>({
    label:c.name+' · '+m.id,channelId:c.id,modelId:m.id,key:JSON.stringify([c.id,m.id])})))
  const selected=choices.find(c=>c.key===model)
  React.useEffect(()=>{
    let live=true
    let timer:ReturnType<typeof setTimeout>
    const api=window.electronAPI
    setResult(null)
    setData(null)
    setError('')
    const check=async()=>{
      try {
        const [traces,actions,retry]=await Promise.all([api.listAgentTraces(id),
          api.listPendingUnknownActionsForReview().catch(()=>undefined),api.getAgentRetryReview(id).catch(()=>null)])
        const run=traces.runs.slice().sort((a,b)=>b.startedAt-a.startedAt)[0]
        const evidence=run?await api.getAgentTraceReview(id,run.traceId).catch(()=>undefined):undefined
        if (live) setData({run,evidence,unknown:actions?.filter(a=>a.sessionId===id).length,
          retries:retry?.attempts.length})
      }catch{if(live) setError('无法读取此会话的运行记录，请稍后重查。')}
      if(live&&running) timer=setTimeout(check,6000)
    }
    void check()
    return ()=>{live=false;clearTimeout(timer)}
  },[id,generation,running,setData,setError,setResult])
  const {run,evidence,unknown}=data??{}
  const {diagnosis,findings}=checkRun(run,evidence,unknown)
  async function audit(token?:string){
    if (!selected || !run || running || busy) return
    setBusy(true);setError('');setResult(null)
    try {
      setResult(await window.electronAPI.checkAgentWork({sessionId:id,traceId:run.traceId,
        channelId:selected.channelId,modelId:selected.modelId,token}))
    }catch{setError('未取得复核结论。请确认已完成本轮、提问和回答可核验且模型可用。不会自动重试。')}
    finally{setBusy(false)}
  }
  return <div className="space-y-2 text-xs">
    <div className="flex flex-wrap items-center gap-2"><strong>{running?'进行中 · 每 6 秒检查':'最近一次运行'}</strong>
      {run&&<span>{new Date(run.startedAt).toLocaleString()} · 模型调用 {run.calls.length} · 工具 {run.toolCount} · 资料 {run.assetCount}</span>}
      <button className={button} disabled={busy} onClick={()=>refresh(n=>n+1)}>重新检查</button>
    </div>
    {error&&<p role="alert">{error}</p>}
    {!data&&!error&&<p>正在核对执行记录、工具回执和资料版本…</p>}
    {data&&<>
      <ul className="list-inside list-disc space-y-1">{findings.map(f=><li key={f}>{f}</li>)}
        {!!data.retries&&<li>此会话最近一次连续失败 {data.retries} 次，回到会话查看重试复盘。</li>}
      </ul>
      {!findings.length&&<p>现有执行记录未发现异常。回答是否正确仍需复核。</p>}
      {!!evidence?.tools.length&&<details><summary>查看工具执行结果</summary>
        {evidence.tools.map((t,i)=><p key={t.id}>{i+1}. {t.name} · {({ok:'成功',error:'失败',unknown:'待核对'})[t.outcome]}</p>)}</details>}
      {evidence?.ready&&!running&&<div className="space-y-2 rounded-lg bg-muted/60 p-3">
        <strong>独立复核回答</strong>
        <p>只取本轮指纹一致的提问与回答摘录（每条最多 240 字）、工具名和结果状态、资料类型与版本状态。无桌面权限，不读取文件正文。</p>
        <select className="max-w-full rounded bg-background p-1" aria-label="复核模型" disabled={busy}
          value={model} onChange={e=>{select(e.target.value);setResult(null);setError('')}}>
          <option value="">{choices.length?'选择复核模型':'请先在设置中启用模型'}</option>
          {choices.map(c=><option key={c.key} value={c.key}>{c.label}</option>)}
        </select>
        <button className={button} disabled={busy||!selected} onClick={()=>void audit()}>{busy?'处理中…':'预览复核内容'}</button>
        {result&&<p>{result.destination}</p>}
        {result&&'token' in result&&<>
          <pre className="max-h-52 overflow-auto whitespace-pre-wrap break-all">{result.system+'\n'+result.prompt}</pre>
          <p>摘录可能包含敏感信息，请检查后再发送。仅调用一次，可能产生费用。</p>
          <button className={button} disabled={busy||!selected} onClick={()=>void audit(result.token)}>确认发送并复核</button>
          <button className={button} onClick={()=>setResult(null)}>取消</button>
        </>}
        {result&&'review' in result&&<p className="whitespace-pre-wrap break-words">{result.review}</p>}
      </div>}
      <Feedback data={{...diagnosis,retries:data.retries}}/>
    </>}
  </div>
}

export function WorkCheck({agents,open}:{agents:AgentSessionMeta[];open?:(id:string)=>void}){
  const [picked,pick]=useField('')
  const running=useAtomValue(executingAgentSessionIdsAtom)
  const sessions=agents.filter(a=>!a.archived&&!a.ownerReadOnly&&!a.ownerPlanningProjectId)
    .sort((a,b)=>Number(running.has(b.id))-Number(running.has(a.id))||b.updatedAt-a.updatedAt)
  const selected=sessions.find(a=>a.id===picked)??(!picked?sessions[0]:undefined)
  React.useEffect(()=>{if (!picked&&selected) pick(selected.id)},[picked,selected,pick])
  return <section aria-label="当前工作检查" className="space-y-3 rounded-xl bg-card p-4 text-sm shadow-sm">
    <p>本机只读自查，不调用模型。无需接管桌面。项目 Owner 的受控任务请在原项目中核对。</p>
    {!sessions.length?<p>先在 Agent 中发送一条任务，执行时可回这里查看。</p>:<>
      {open&&<div className="flex items-center gap-2">
        <select aria-label="检查会话" value={selected?.id??''} className="min-w-0 max-w-[70%] rounded-md bg-muted p-2"
          onChange={e=>pick(e.target.value)}>
          {!selected&&<option value="">重新选择会话</option>}
          {sessions.map(a=><option key={a.id} value={a.id}>{running.has(a.id)?'执行中 · ':''}{a.title}</option>)}
        </select>
        {selected&&<button className={button} onClick={()=>open(selected.id)}>回到原会话</button>}
      </div>}
      {selected&&<RunCheck key={selected.id} id={selected.id}/>}
    </>}
  </section>
}
