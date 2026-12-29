import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {WORKFLOW_FORMAT} from '@gravitas/shared'
import {createAgentWorkspace} from '../../apps/electron/src/main/lib/agent-workspace-manager'
import {runRegisteredHeadlessAgent} from '../../apps/electron/src/main/lib/agent-headless-runner-registry'
import {createWorkflowRun,publishWorkflowDefinition,saveWorkflowDefinition} from '../../apps/electron/src/main/lib/workflow-service'
import {executeWorkflowAgentNode} from '../../apps/electron/src/main/lib/workflow-agent-executor'
import {getAgentExecution} from '../../apps/electron/src/main/lib/project-sqlite-store'

// 用 Q17 的同一受限会话做四次负向尝试。工作流只替换会话工厂，保留真实节点执行器。
export async function checkRestrictedSession(wc,dir,log,restart) {
  const {commandId,executionId,session}=JSON.parse(readFileSync(dir+'/dispatch.json','utf8'))
  const input={sessionId:session,userMessage:'只读',agentRuntime:'pi'}
  const initial=getAgentExecution(executionId)
  assert.equal(initial.sessionId,session)
  assert.equal(initial.ownerCommandId,commandId)
  let invoked=0
  const callbacks={onRunnerInvoke(){invoked++},onComplete(){invoked++},onError(){invoked++},onTitleUpdated(){}}
  await assert.rejects(runRegisteredHeadlessAgent(input,{...callbacks,ownerExecution:{commandId,executionId:'stale'}}),/dispatcher/)
  await assert.rejects(runRegisteredHeadlessAgent(input,callbacks),/dispatcher/)
  assert.equal(invoked,0)
  // Agent 可在 IPC 入口拒绝，或先接收消息再通过同会话错误流告知运行时拒绝。
  const error=await wc.executeJavaScript(`(async input=>{
    const api=window.electronAPI
    let release,timer
    const result=new Promise(resolve=>{
      release=api.onAgentStreamError(event=>{if(event.sessionId===input.sessionId) resolve(event.error)})
      timer=setTimeout(()=>resolve('未收到拒绝回执'),5000)
    })
    try {
      await api.sendAgentMessage(input)
      return await result
    } catch(e) { return String(e) }
    finally { release(); clearTimeout(timer) }
  })(${JSON.stringify(input)})`)
  assert.match(error,/Owner业务会话用途受限|Owner命令仅允许经专用dispatcher/)
  const id='qa-restricted-'+Number(restart)
  const workspaceId=createAgentWorkspace('跨入口隔离 '+restart).id
  const now=Date.now()
  saveWorkflowDefinition({
    format:WORKFLOW_FORMAT,formatVersion:'1.0',id,workspaceId,name:'受限会话不可复用',status:'draft',version:'0.1.0',
    trigger:{kind:'manual'},createdAt:now,updatedAt:now,
    nodes:[{id:'start',kind:'start',title:'开始'},{id:'read',kind:'agent',title:'只读',
      config:{prompt:input.userMessage},capabilityPolicy:{skills:[],mcpServers:[],allowedTools:[]}},{id:'end',kind:'end',title:'结束'}],
    edges:[{id:'a',from:'start',to:'read'},{id:'b',from:'read',to:'end'}],
    layout:{nodes:{start:{x:0,y:0},read:{x:100,y:0},end:{x:200,y:0}}},
  })
  publishWorkflowDefinition(id,{version:'1.0.0'})
  const run=createWorkflowRun(id,{})
  const result=await executeWorkflowAgentNode(id,run.id,'read','qa-isolated',undefined,{sessionFactory:{create:()=>({id:session})}})
  assert.equal(result.nodeRuns.read.error?.code,'agent_execution_failed')
  assert.match(result.nodeRuns.read.error.message,/dispatcher/)
  assert.deepEqual(getAgentExecution(executionId),initial)
  assert.equal(readFileSync(dir+'/receiver.log','utf8'),commandId+'\n')
  log({scenario:'AR19-restricted',restart,owner:'stale',employee:'unbound',agent:'ipc',workflow:'node',blocked:4,receipts:1})
}
