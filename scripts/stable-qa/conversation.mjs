import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {existsSync,writeFileSync,readFileSync} from 'node:fs'
import {createProject,listAgentExecutionsByProject} from '../../apps/electron/src/main/lib/project-sqlite-store'
import {createAgentEmployee,updateAgentEmployee} from '../../apps/electron/src/main/lib/agent-employee-service'
import {createAgentWorkspace} from '../../apps/electron/src/main/lib/agent-workspace-manager'
import {createChannel} from '../../apps/electron/src/main/lib/channel-manager'
import {bindWorkspaceToProject} from '../../apps/electron/src/main/lib/project-workspace-bindings'
import {saveProjectOwnerGoalDraft} from '../../apps/electron/src/main/lib/project-owner-goal-service'
import {getProjectOwnerPlanningContext} from '../../apps/electron/src/main/lib/project-owner-plan-service'
import {getOwnerRuntimeBinding,saveOwnerRuntimeBinding} from '../../apps/electron/src/main/lib/project-owner-runtime-binding'
import {reconcileOwnerManagement} from '../../apps/electron/src/main/lib/project-owner-management-loop'
import {getOwnerManager} from '../../apps/electron/src/main/lib/project-owner-management-store'
import {sendOwnerManagementMessage,withOwnerConversationContext} from '../../apps/electron/src/main/lib/project-owner-management-conversation'

// 只切换隔离配置，未授予模型调用或对外动作权限。
export function checkConversation(dir,log){
  const file=dir+'/conversation.json'
  const restart=existsSync(file)
  if(!restart){
    const projectId=createProject({title:'Q16 消息边界',description:'合成样例'}).id
    const workspaceId=createAgentWorkspace('Q16 核对').id
    bindWorkspaceToProject(projectId,workspaceId)
    const channel=createChannel({name:'QA 离线',provider:'openai',baseUrl:'http://127.0.0.1:1/v1',apiKey:'qa-only',enabled:true,
      models:['deepseek-flash','deepseek-pro'].map(id=>({id,name:id,enabled:true}))})
    const carrier=createAgentEmployee({name:'Owner',role:'规划',description:'',executionProfile:'controlled',permissionMode:'safe',runtime:'ai-sdk',channelId:channel.id,modelId:'deepseek-flash',workspaceIds:[workspaceId]})
    saveProjectOwnerGoalDraft(projectId,0,{objective:'整理范围'})
    const bind=revision=>saveOwnerRuntimeBinding(projectId,revision,{ownerName:'Owner',carrierId:carrier.id,workspaceId,changeReason:'隔离配置切换'})
    const before=bind(0)
    reconcileOwnerManagement(projectId)
    const send=content=>sendOwnerManagementMessage({projectId,conversationId:getOwnerManager(projectId).conversationId,requestId:randomUUID(),expectedGoalRevision:1,content})
    const a=send('100 · 整理范围')
    const b=send('101 · 保留原表')
    const c=send('102 · 加入附录')
    const first=withOwnerConversationContext(getProjectOwnerPlanningContext(projectId),a.id).conversation
    assert(!first.messages.some(item=>item.id===b.id||item.id===c.id))
    updateAgentEmployee(carrier.id,{modelId:'deepseek-pro'})
    const after=bind(before.revision)
    assert.notEqual(before.modelId,after.modelId)
    writeFileSync(file,JSON.stringify({projectId,ids:[a.id,b.id,c.id],through:first.historyThroughMessageId}))
  }
  const {projectId,ids,through}=JSON.parse(readFileSync(file,'utf8'))
  assert.equal(getOwnerRuntimeBinding(projectId).modelId,'deepseek-pro')
  const context=getProjectOwnerPlanningContext(projectId)
  const messages=(id,end)=>withOwnerConversationContext(context,id,end).conversation.messages.map(m=>m.id).filter(id=>ids.includes(id))
  assert.deepEqual(messages(ids[0],through),ids.slice(0,1))
  assert.deepEqual(messages(ids[2]).slice(-2),ids.slice(1))
  assert.throws(()=>messages(ids[0],ids[2]),/跨入下一轮/)
  assert.equal(listAgentExecutionsByProject(projectId).length,0)
  log({q16:restart?'restart':'switch',first:[100],later:[101,102],executions:0})
}
