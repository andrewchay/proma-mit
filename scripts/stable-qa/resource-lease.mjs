import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { getWorkspaceMcpPath } from '../../apps/electron/src/main/lib/config-paths'
import { createAgentWorkspace } from '../../apps/electron/src/main/lib/agent-workspace-manager'
import { connectResourceList } from '../../apps/electron/src/main/lib/workbench-connector'

// 只在新建的隔离工作区启动本地 stdio 服务，以进程号区分共享和重连。
const fixture = `
  const input = require('node:readline').createInterface({ input: process.stdin })
  const uri = 'notes://fixture'
  input.on('line', line => {
    const { method, id, params } = JSON.parse(line)
    if (id === undefined) return
    let result
    if (method === 'initialize') result = {
      protocolVersion: params.protocolVersion, capabilities: { resources: {} }, serverInfo: { name: 'qa', version: '1' }
    }
    else if (method === 'resources/list') result = { resources: [{ name: '样本', uri }] }
    else if (method === 'resources/read' && params.uri === uri) result = { contents: [{ uri, text: String(process.pid) }] }
    else process.exit(1)
    console.log(JSON.stringify({ jsonrpc: '2.0', id, result }))
  })
  input.on('close', () => process.exit(0))
`

export async function checkResourceLease(dir, restart) {
  const workspace = createAgentWorkspace('连接器隔离 ' + (restart ? '重开' : '首启'))
  const path = getWorkspaceMcpPath(workspace.slug)
  const file = dir + '/lease-fixture.cjs'
  writeFileSync(file, fixture)
  const local = { enabled: true, type: 'stdio', command: process.execPath, args: [file], env: { ELECTRON_RUN_AS_NODE: '1' } }
  writeFileSync(path, JSON.stringify({ servers: { local } }))
  const connect = () => connectResourceList({ workspaceId: workspace.id }, 'local')
  const read = async link => (await link.read(link.choices[0].id)).rows[0].text
  const first = await connect()
  try {
    const pid = await read(first)
    assert.match(pid, /^\d+$/)
    const other = await connect()
    try {
      first.release()
      await assert.rejects(read(first), /已断开/)
      assert.equal(await read(other), pid)
    } finally { other.release() }
    const next = await connect()
    try {
      assert.notEqual(await read(next), pid)
      await assert.rejects(next.read(first.choices[0].id), /请选择/)
      writeFileSync(path, '{"servers":{}}')
      assert.throws(next.check, /授权已变化/)
    } finally { next.release() }
  } finally { first.release() }
}
