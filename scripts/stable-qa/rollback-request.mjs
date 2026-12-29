import assert from 'node:assert/strict'
import {readFileSync, writeFileSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
import * as store from '../../apps/electron/src/main/lib/project-sqlite-store'
import {dispatchTaskToAgent, AGENT_ASSIGNEE_PREFIX} from '../../apps/electron/src/main/lib/agent-employee-service'
import {bindWorkspaceToProject} from '../../apps/electron/src/main/lib/project-workspace-bindings'
import {capabilityDigest} from '../../apps/electron/src/main/lib/employee-capability-request'

// 使用实际的工作区能力版本和请求构造器，回环端独立检查最后发出的内容。
export async function checkEmployeeRequest(dir, workspaceId, channelId, modelId, restart, bodies, log) {
  const file = dir + '/request-versions.json'
  if (!restart) {
    const {id: projectId} = store.createProject({title:'能力回滚对照',description:''})
    bindWorkspaceToProject(projectId,workspaceId)
    const {id: agentId} = store.createAgentEmployee({name:'回滚验证',role:'检查',description:'',channelId,modelId,workspaceIds:[workspaceId],runtime:'ai-sdk',permissionMode:'safe'})
    const adopt = (versionNumber, content, parentVersionId) => store.adoptAgentEmployeeCapabilityVersion({
      agentId,workspaceId,scope:'workspace',source:'manual',versionNumber,content,contentHash:capabilityDigest(content),parentVersionId,
    })
    const base = adopt(1, 'base-' + randomUUID())
    const candidate = adopt(2, 'revised-' + randomUUID(), base.id)
    writeFileSync(file, JSON.stringify({agentId,projectId,workspaceId,base,candidate}))
  }
  const data = JSON.parse(readFileSync(file, 'utf8'))
  const {agentId, base, candidate} = data
  const expected = restart ? base : candidate
  const other = restart ? candidate : base
  assert.equal(store.listAgentEmployeeCapabilityRollbackAudits(agentId).length, restart ? 1 : 0)
  // 只更新每次重开的临时回环地址。任务不携带任何能力内容，由正式派发入口读取。
  if (restart) store.updateAgentEmployee(agentId, {channelId})
  const start = bodies.length
  const task = store.createTask(data.projectId, {
    title:'核对回执 ' + restart, description:'仅回复收到，无需使用工具。', workspaceId:data.workspaceId,
    assignee:{userId:AGENT_ASSIGNEE_PREFIX+agentId,displayName:'回滚验证'},
  })
  await dispatchTaskToAgent(task)
  const executions = () => store.listAgentExecutionsByEntity('task', task.id)
  for (let i=0; i<120 && ['queued','running'].includes(executions()[0]?.status); i++) {
    await new Promise(resolve => setTimeout(resolve,100))
  }
  assert.equal(executions().length,1)
  const [run] = executions()
  assert.equal(run.status,'completed',run.error || run.status)
  assert.deepEqual(run.capabilityVersionIds,[expected.id])
  assert.equal(run.capabilityContentHash,capabilityDigest(expected.content))
  const inputs = bodies.slice(start)
  assert.equal(inputs.filter(text=>text.includes(expected.content)).length,1)
  assert(!inputs.some(text=>text.includes(other.content)))
  if (!restart) store.rollbackAgentEmployeeCapabilityVersion(agentId, candidate.id, '隔离回滚')
  assert.deepEqual(store.getActiveAgentEmployeeCapabilityVersions(agentId,data.workspaceId).map(v=>v.id),[base.id])
  assert.equal(store.listAgentEmployeeCapabilityRollbackAudits(agentId).length,1)
  log({scenario:'E11',restart,entry:'dispatchTaskToAgent',execution:run.status,version:expected.versionNumber,
    matchedRequests:1,unexpected:0,audits:1})
}
