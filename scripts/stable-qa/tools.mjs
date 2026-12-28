import assert from 'node:assert/strict'
import { bindRuntimeSessionIdentity } from '../../apps/electron/src/main/lib/agent-runtime/runtime-session-identity'
import { manualControl, readDuringAgentControl, runControlledInteraction } from '../../apps/electron/src/main/lib/agent-runtime/tool-impls/controlled-interaction'
import { listPendingUnknownActions } from '../../apps/electron/src/main/lib/agent-runtime/unknown-action-store'
import { runPiCodemode } from '../../apps/electron/src/main/lib/adapters/pi-codemode'

// 真实动作登记、接管和跨进程恢复。目标与接收端均为本地假件。
export async function checkTools(dir,log,restart) {
  const identity={sessionId:'qa-g52-unknown',cwd:dir,runtime:'pi'}
  const boundSession={}
  bindRuntimeSessionIdentity(boundSession,identity)
  const ctx={...identity,boundSession}
  let clicks=0
  const action=(route,capture=()=>()=>true)=>runControlledInteraction({
    ctx,route,tool:'QA',actionKey:(route==='web'?'web-bridge':'computer-use')+':click:qa',
    capture,detail:{},audit:()=>{},hint:'重新观察',confirmHint:'核对',
    async run(current){
      clicks++
      assert(current())
      try { manualControl('take'); assert(current.signal.aborted) }
      finally { manualControl('return') }
      return {result:{toolCallId:'',content:'late'}}
    },
  })
  if (!restart) {
    const observe=async()=>({toolCallId:'',content:'fixture'})
    for(const key of ['account','window','screen']){
      const route=key==='account'?'web':'desktop'
      const state={account:1,window:1,screen:1}
      const old=await action(route,()=>{
        const original=JSON.stringify(state)
        state[key]++
        return ()=>original===JSON.stringify(state)
      })
      assert.match(old.content,/重新观察/)
      await readDuringAgentControl(ctx,observe)
      assert.match((await action(route)).content,/重新观察/)
      await readDuringAgentControl(ctx,observe,route)
    }
    assert.equal(clicks,0)
    assert.match((await action('desktop')).content,/结果未知/)
  }
  assert.match((await action('web')).content,/结果未知/)
  assert.equal((await listPendingUnknownActions(ctx.sessionId)).length,1)
  assert.equal(clicks,restart?0:1)
  log({q22:restart?'restart':'first',syntheticTarget:true,clicks,crossToolBlocked:true,pending:1})
  if(!restart) await compareReads(log)
}

// 每次读取仍经过工具入口。测量的是外层请求和内层读取，不外推模型成本。
async function compareReads(log){
  const signal=new AbortController().signal
  const isolation=await runPiCodemode('return [typeof fetch,typeof process,typeof require]',()=>assert.fail(),signal)
  assert.deepEqual(JSON.parse(isolation.text),['undefined','undefined','undefined'])
  async function trial(size,batch,fault){
    const start=performance.now()
    const ids=Array.from({length:size},(_,i)=>i+1)
    const rows=[]
    let reads=0,requests=0
    const execute=async(name,args)=>{
      assert.equal(name,'Read')
      const id=Number(args.file_path)
      reads++
      const value=fault==='omit' && id===3 ? [] : [{id,version:1,value:id*2}]
      return {isError:fault==='fail' && id===13,result:{content:[{type:'text',text:JSON.stringify(value)}]}}
    }
    const step=batch?12:1
    for(let i=0;i<size;i+=step){
      requests++
      if(batch){
        const code='const result=[]; for (const id of '+JSON.stringify(ids.slice(i,i+step))+') result.push(...JSON.parse(await tools.Read({file_path:String(id)}))); return result'
        try { rows.push(...JSON.parse((await runPiCodemode(code,execute,signal)).text)) }
        catch(e) {
          if(fault!=='fail'||reads!==13) throw e
          assert.match(String(e),/Read 调用失败/)
          break
        }
      } else rows.push(...JSON.parse((await execute('Read',{file_path:String(i+1)})).result.content[0].text))
    }
    const missing=ids.filter(id=>!rows.some(r=>r.id===id && r.version===1 && r.value===id*2))
    const complete=missing.length===0 && rows.length===size
    log({q23:size,batch,fault,requests,reads,ms:Math.round(performance.now()-start),modelCalls:0,cost:0,complete,missing})
    assert.equal(complete,!fault)
    if(fault==='omit') assert.deepEqual(missing,[3])
    if(fault==='fail') assert.deepEqual(missing,ids.slice(12))
    return rows
  }
  for(const size of [1,5,25,100]) assert.deepEqual(await trial(size,false),await trial(size,true))
  await trial(5,true,'omit')
  await trial(25,true,'fail')
}
