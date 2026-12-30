import { afterAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = mkdtempSync(join(tmpdir(), 'workbench-mcp-'))
const old = process.env.PROMA_TEST_CONFIG_DIR
process.env.PROMA_TEST_CONFIG_DIR = root
const { createAgentWorkspace } = await import('./agent-workspace-manager')
const { getWorkspaceMcpPath } = await import('./config-paths')
const { clearMcpClientCache } = await import('./agent-runtime/mcp-client-cache')
const { connectResourceList, enabledResourceServers } = await import('./workbench-connector')

afterAll(async () => {
  await clearMcpClientCache()
  if (old === undefined) delete process.env.PROMA_TEST_CONFIG_DIR
  else process.env.PROMA_TEST_CONFIG_DIR = old
  rmSync(root, { recursive: true, force: true })
})

const script = `
  const input = require('node:readline').createInterface({input: process.stdin})
  const uri = 'notes://local/fixture?token=PRIVATE'
  input.on('line', line => {
    const request = JSON.parse(line)
    if (request.id === undefined) return
    let result
    if (request.method === 'initialize') result = {protocolVersion: request.params.protocolVersion, capabilities:{resources:{}}, serverInfo:{name:'qa',version:'1'}}
    else if (request.method === 'resources/list') result = {resources:[{name:'留存记录', uri},{name:'错误来源',uri:'notes://other'},{name:'多份',uri:'notes://multi'}]}
    else if (request.method === 'resources/read' && request.params.uri === uri) result = {contents:[{uri, mimeType:'text/plain', text:'本月 43/67'}]}
    else if (request.params.uri === 'notes://other') result = {contents:[{uri, text:'错误来源'}]}
    else if (request.params.uri === 'notes://multi') result = {contents:[{uri:request.params.uri, text:'第一条'}, {uri,text:'未授权'}]}
    else process.exit(1)
    process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:request.id,result})+'\\n')
  })
  input.on('close',()=>process.exit(0))
`

test('Given 本机 MCP stdio 资源 When 用户点选并撤权 Then 不暴露 URI、拒绝未选账户和旧摘录', async () => {
  const workspace = createAgentWorkspace('资料读取隔离')
  const scope = { workspaceId: workspace.id }
  const path = getWorkspaceMcpPath(workspace.slug)
  const entry = { enabled: true, type: 'stdio', command: process.execPath, args: ['-e', script] }
  writeFileSync(path, JSON.stringify({ servers: { local: entry, other: { ...entry, enabled: false } } }))
  expect(enabledResourceServers(workspace.id)).toEqual([{ id: 'local', label: 'local' }])
  await expect(connectResourceList(scope, 'other')).rejects.toThrow('未启用')
  const connection = await connectResourceList(scope, 'local')
  try {
    expect(connection.choices[0]?.label).toBe('留存记录')
    expect(JSON.stringify(connection.choices)).not.toContain('PRIVATE')
    await expect(connection.read('forged')).rejects.toThrow('请选择')
    for (const choice of connection.choices.slice(1)) await expect(connection.read(choice.id)).rejects.toThrow('不可读取')
    expect(connection.choices.length).toBe(3)
    const data = await connection.read(connection.choices[0]!.id)
    expect(data.rows[0]?.text).toBe('本月 43/67')
    expect(JSON.stringify(data)).not.toContain('PRIVATE')
    writeFileSync(path, '{"servers":{}}')
    expect(connection.check).toThrow('授权已变化')
    await expect(connection.read(connection.choices[0]!.id)).rejects.toThrow('授权已变化')
    writeFileSync(path, JSON.stringify({ servers: { local: entry, other: { ...entry, enabled: false } } }))
    expect(connection.check).toThrow('授权已变化')
    const renewed = await connectResourceList(scope, 'local')
    try {
      await expect(renewed.read(connection.choices[0]!.id)).rejects.toThrow('请选择')
      expect((await renewed.read(renewed.choices[0]!.id)).rows[0]?.text).toBe('本月 43/67')
      expect(connection.check).toThrow('授权已变化')
    } finally { renewed.release() }
  } finally { connection.release() }
}, 15000)

test('三个本机服务各有两个工作区，相同资源名称与 URI 也不能跨连接读取', async () => {
  const connections: Awaited<ReturnType<typeof connectResourceList>>[] = []
  try {
    for (const name of ['issues', 'messages', 'drive']) {
      for (const account of ['A', 'B']) {
        const workspace = createAgentWorkspace(name + account)
        const entry = { enabled: true, type: 'stdio', command: process.execPath,
          args: ['-e', script.replace('本月 43/67', name + account)] }
        writeFileSync(getWorkspaceMcpPath(workspace.slug), JSON.stringify({ servers: { local: entry } }))
        const link = await connectResourceList({ workspaceId: workspace.id, accountRef: account }, 'local')
        connections.push(link)
        const data = await link.read(link.choices[0]!.id)
        expect(data.rows[0]?.text).toBe(name + account)
      }
    }
    for (const current of connections) {
      for (const other of connections) {
        if (current !== other) await expect(current.read(other.choices[0]!.id)).rejects.toThrow('请选择')
      }
    }
  } finally {
    for (const link of connections) link.release()
  }
}, 30_000)

test('释放一份资源租约立即拒绝旧读取，最后一份释放后重连新进程', async () => {
  const workspace = createAgentWorkspace('资源租约隔离')
  const scope = { workspaceId: workspace.id }
  const entry = { enabled: true, type: 'stdio', command: process.execPath,
    args: ['-e', script.replace("'本月 43/67'", 'String(process.pid)')] }
  writeFileSync(getWorkspaceMcpPath(workspace.slug), JSON.stringify({ servers: { local: entry } }))
  const connect = () => connectResourceList(scope, 'local')
  const first = await connect()
  const read = async (link: typeof first) => (await link.read(link.choices[0]!.id)).rows[0]!.text
  try {
    const sibling = await connect()
    const pid = await read(first)
    try {
      first.release()
      first.release()
      expect(await read(sibling)).toBe(pid)
      expect(first.check).toThrow('已断开')
      await expect(read(first)).rejects.toThrow('已断开')
    } finally { sibling.release() }
    const renewed = await connect()
    try {
      expect(await read(renewed)).not.toBe(pid)
      renewed.release('handoff')
      expect(renewed.check).not.toThrow()
      await expect(read(renewed)).rejects.toThrow('已断开')
      writeFileSync(getWorkspaceMcpPath(workspace.slug), '{"servers":{}}')
      expect(renewed.check).toThrow('授权已变化')
    }
    finally { renewed.release() }
  } finally { first.release() }
}, 15000)
