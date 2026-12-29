import assert from 'node:assert/strict'
import {readFileSync, writeFileSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
import * as store from '../../apps/electron/src/main/lib/project-sqlite-store'
import {capabilityDigest, capabilityRequest} from '../../apps/electron/src/main/lib/employee-capability-request'

// 使用实际的工作区能力版本和请求构造器，回环端独立检查最后发出的内容。
export function prepareRollbackRequest(dir, workspaceId, channelId, restart) {
  const file = dir + '/request-versions.json'
  if (!restart) {
    const {id: agentId} = store.createAgentEmployee({name:'回滚验证',role:'检查',description:'',channelId})
    const adopt = (versionNumber, content, parentVersionId) => store.adoptAgentEmployeeCapabilityVersion({
      agentId,workspaceId,scope:'workspace',source:'manual',versionNumber,content,contentHash:capabilityDigest(content),parentVersionId,
    })
    const base = adopt(1, 'base-' + randomUUID())
    const candidate = adopt(2, 'revised-' + randomUUID(), base.id)
    writeFileSync(file, JSON.stringify({agentId,workspaceId,base,candidate}))
  }
  const data = JSON.parse(readFileSync(file, 'utf8'))
  const {agentId, base, candidate} = data
  const request = () => capabilityRequest(agentId, data.workspaceId, store.getActiveAgentEmployeeCapabilityVersions(agentId, data.workspaceId))
  const current = request()
  const expected = restart ? base : candidate
  assert.deepEqual(current.versionIds, [expected.id])
  assert.equal(store.listAgentEmployeeCapabilityRollbackAudits(agentId).length, restart ? 1 : 0)
  return {
    workspaceId: data.workspaceId,
    prompt: '请回答收到。' + current.prompt,
    accept(text) {
      assert(text.includes(expected.content))
      assert(!text.includes(restart ? candidate.content : base.content))
      if (!restart) store.rollbackAgentEmployeeCapabilityVersion(agentId, candidate.id, '隔离回滚')
      assert.deepEqual(request().versionIds, [base.id])
      assert.equal(store.listAgentEmployeeCapabilityRollbackAudits(agentId).length, 1)
    },
  }
}
