import { afterAll, beforeAll, describe, test, expect } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { acquireMcpClientManager, clearMcpClientCache } from './mcp-client-cache'
import { McpClientManager, sanitizeMcpToolName } from './mcp-client'
import { __resetUnknownActionCacheForTest, listPendingUnknownActions, hashDetail, recordUnknownAction, resolveUnknownAction } from './unknown-action-store'

const testDirectory = mkdtempSync(join(tmpdir(), 'mcp-client-test-'))
const previousConfigDir = process.env.PROMA_TEST_CONFIG_DIR
beforeAll(() => {
  process.env.PROMA_TEST_CONFIG_DIR = testDirectory
  __resetUnknownActionCacheForTest()
})
afterAll(() => {
  __resetUnknownActionCacheForTest()
  if (previousConfigDir === undefined) delete process.env.PROMA_TEST_CONFIG_DIR
  else process.env.PROMA_TEST_CONFIG_DIR = previousConfigDir
  rmSync(testDirectory, { recursive: true, force: true })
})

describe('MCP 客户端', () => {
  test('sanitizeMcpToolName 保留合法 ASCII 工具名', () => {
    expect(sanitizeMcpToolName('mcp__server__tool')).toBe('mcp__server__tool')
  })

  test('sanitizeMcpToolName 将非法字符替换为下划线并保留 mcp__ 前缀', () => {
    expect(sanitizeMcpToolName('mcp__我的 server__tool.name')).toBe('mcp_____server__tool_name')
    expect(sanitizeMcpToolName('mcp__我的 server__tool.name')).toStartWith('mcp__')
  })

  test('sanitizeMcpToolName 将斜杠与点号替换为下划线', () => {
    expect(sanitizeMcpToolName('mcp__server/path__tool.name')).toBe('mcp__server_path__tool_name')
  })

  test('sanitizeMcpToolName 超长名称会截断并附加哈希后缀', () => {
    const longName = 'mcp__' + 'a'.repeat(80) + '__tool'
    const result = sanitizeMcpToolName(longName)
    expect(result.length).toBeLessThanOrEqual(64)
    expect(result).toMatch(/^[a-zA-Z0-9_-]+$/)
    expect(result).toStartWith('mcp__')
  })
})

describe('MCP 工具调用的结果判定', () => {
  const ctx = { cwd: '/tmp', sessionId: 'mcp-outcome-session' }

  function managerWith(callTool: () => Promise<unknown>) {
    const manager = new McpClientManager({}, '/tmp')
    // 只注入一个假服务器，避免真实拉起进程；executeTool 只用到 client.callTool。
    ;(manager as unknown as { servers: unknown[] }).servers = [{ name: 'demo', client: { callTool }, transport: {} }]
    return manager
  }

  test('Given 连接在调用后关闭 When 执行工具 Then 结果未知且禁止自动重试', async () => {
    const manager = managerWith(() => Promise.reject(new Error('Connection closed')))
    const result = await manager.executeTool('demo', 'create_issue', {}, ctx)
    expect(result.isError).toBe(true)
    expect(result.content).toContain('结果未知')
    expect(result.content).toContain('禁止自动重试')
    expect(result.content).toContain('demo__create_issue')
  })

  test('Given 服务端报告参数错误 When 执行工具 Then 不能推断动作未生效', async () => {
    const manager = managerWith(() => Promise.reject(Object.assign(new Error('Invalid params: path'), { code: -32602 })))
    const result = await manager.executeTool('demo', 'read_file', {}, ctx)
    expect(result.isError).toBe(true)
    expect(result.content).toContain('结果未知')
    expect(result.content).toContain('禁止自动重试')
    expect(result.content).not.toContain('未执行')
  })

  test('Given 服务端内部错误 When 执行工具 Then 保守判为结果未知', async () => {
    const manager = managerWith(() => Promise.reject(Object.assign(new Error('internal error'), { code: -32603 })))
    const result = await manager.executeTool('demo', 'send_mail', {}, ctx)
    expect(result.isError).toBe(true)
    expect(result.content).toContain('结果未知')
    expect(result.content).toContain('核对目标系统的实际状态')
  })

  test('Given 服务返回工具错误 When 执行 Then 保留诊断并持久化未知原因', async () => {
    let calls = 0
    const manager = managerWith(() => { calls += 1; return Promise.resolve({ isError: true, content: [{ type: 'text', text: 'failed after dispatch' }] }) })
    const input = { ...ctx, sessionId: 'mcp-outcome-tool-error' }
    const first = await manager.executeTool('demo', 'do_work', {}, input)
    expect(first.content).toContain('结果未知')
    expect(first.content).toContain('failed after dispatch')
    expect((await listPendingUnknownActions(input.sessionId))[0]?.reason).toContain('failed after dispatch')
    expect((await manager.executeTool('demo', 'do_work', {}, input)).isError).toBe(true)
    expect(calls).toBe(1)
  })

  test('Given 服务端明确方法不存在 When 修正后同参数重试 Then 允许再次调用', async () => {
    let calls = 0
    const manager = managerWith(() => {
      calls += 1
      return calls === 1
        ? Promise.reject(Object.assign(new Error('Method not found'), { code: -32601 }))
        : Promise.resolve({ content: [{ type: 'text', text: 'ok' }] })
    })
    const input = { ...ctx, sessionId: 'mcp-outcome-not-applied' }
    const first = await manager.executeTool('demo', 'missing_tool', {}, input)
    expect(first.content).toContain('未执行')
    expect(await listPendingUnknownActions(input.sessionId)).toHaveLength(0)
    const second = await manager.executeTool('demo', 'missing_tool', {}, input)
    expect(second.isError).toBe(false)
    expect(calls).toBe(2)
  })

  test('Given SDK 在发送前拒绝任务式工具 When 执行 Then 不触达服务也不登记未知', async () => {
    let calls = 0
    const manager = new McpClientManager({}, '/tmp')
    ;(manager as unknown as { servers: unknown[] }).servers = [{
      name: 'demo',
      client: {
        isToolTaskRequired: () => true,
        callTool: () => { calls += 1; return Promise.resolve({ content: [] }) },
      },
      transport: {},
    }]
    const input = { ...ctx, sessionId: 'mcp-outcome-task-required' }
    const result = await manager.executeTool('demo', 'task_tool', {}, input)
    expect(result.isError).toBe(true)
    expect(result.content).toContain('未执行')
    expect(result.content).toContain('任务式')
    expect(calls).toBe(0)
    expect(await listPendingUnknownActions(input.sessionId)).toHaveLength(0)
  })

  test('Given 服务器未连接 When 执行工具 Then 保持明确未执行的文案', async () => {
    const manager = new McpClientManager({}, '/tmp')
    const result = await manager.executeTool('missing', 'read_file', {}, ctx)
    expect(result.isError).toBe(true)
    expect(result.content).toContain('MCP 服务器未连接')
  })

  test('Given 调用成功 When 执行工具 Then 不出现未知提示', async () => {
    const manager = managerWith(() => Promise.resolve({ content: [{ type: 'text', text: 'ok' }] }))
    const result = await manager.executeTool('demo', 'read_file', {}, { ...ctx, sessionId: 'mcp-outcome-success' })
    expect(result.isError).toBe(false)
    expect(result.content).toContain('ok')
    expect(result.content).not.toContain('结果未知')
  })
})

describe('MCP 未知结果的执行约束', () => {
  test('Given 上次调用结果未知 When 同参数再调 Then 不触达服务端', async () => {
    let calls = 0
    const manager = new McpClientManager({}, '/tmp')
    ;(manager as unknown as { servers: unknown[] }).servers = [
      {
        name: 'demo',
        client: {
          callTool: () => {
            calls += 1
            return Promise.reject(new Error('Connection closed'))
          },
        },
        transport: {},
      },
    ]
    const ctx = { cwd: '/tmp', sessionId: 'mcp-block-e2e' }
    const first = await manager.executeTool('demo', 'create_issue', { title: 'x' }, ctx)
    expect(first.content).toContain('结果未知')
    expect(calls).toBe(1)

    const second = await manager.executeTool('demo', 'create_issue', { title: 'x' }, ctx)
    expect(second.content).toContain('拒绝执行')
    expect(calls).toBe(1)

    // 参数不同是另一次调用，可以继续（它自己的结果也可能未知）。
    const other = await manager.executeTool('demo', 'create_issue', { title: 'y' }, ctx)
    expect(other.content).toContain('结果未知')
    expect(calls).toBe(2)
  })
})

describe('真实 MCP stdio 连接', () => {
  const server = `
      const readline = require('node:readline')
      const input = readline.createInterface({ input: process.stdin })
      input.on('line', line => {
        const request = JSON.parse(line)
        if (request.id === undefined) return
        let result
        if (request.method === 'initialize') result = { protocolVersion: request.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'test', version: '1' } }
        else if (request.method === 'tools/list') result = { tools: [{ name: 'echo', description: 'test', inputSchema: { type: 'object', properties: {} } }] }
        else if (request.method === 'tools/call' && process.argv.includes('crash')) process.exit(1)
        else result = { content: [{ type: 'text', text: 'ok' }] }
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) + '\\n')
      })
      input.on('close', () => process.exit(0))
    `
  test('Given 两个会话共享 MCP When 一个服务退出且新会话重连 Then 旧会话仍可调用健康服务', async () => {
    const entry = { type: 'stdio' as const, command: process.execPath, args: ['-e', server], enabled: true }
    const config = { healthy: entry, faulty: { ...entry, args: [...entry.args, 'crash'] } }
    const acquire = () => acquireMcpClientManager('shared', config, process.cwd(), {})
    const a = await acquire()
    const b = await acquire()
    try {
      expect(a.manager).toBe(b.manager)
      const ctx = { cwd: process.cwd(), sessionId: 'mcp-crash-a' }
      const failed = await a.manager.executeTool('faulty', 'echo', {}, ctx)
      expect(failed.content).toContain('结果未知')
      expect(a.manager.hasClosedConnection).toBe(true)
      const recovered = await acquire()
      try {
        expect(recovered.manager).not.toBe(a.manager)
        expect((await recovered.manager.listAllTools()).map(tool => tool.name)).toContain('mcp__faulty__echo')
        a.release()
        expect(await b.manager.executeTool('healthy', 'echo', {}, { ...ctx, sessionId: 'mcp-crash-b' }))
          .toMatchObject({ isError: false })
        await b.manager.disconnect()
      } finally {
        recovered.release()
      }
    } finally {
      a.release()
      b.release()
      await clearMcpClientCache()
    }
  }, 15_000)

  test('Given 本地 stdio 服务 When 连接并关闭 Then 可读取工具且退出状态保守记录', async () => {
    const manager = new McpClientManager({ local: { type: 'stdio', command: process.execPath, args: ['-e', server], enabled: true } }, process.cwd())
    try {
      await manager.connectAll()
      expect(manager.isConnected).toBe(true)
      if (process.platform === 'darwin') {
        const { ManagedMcpStdioTransport } = await import('./mcp-managed-transport')
        const servers = (manager as unknown as { servers: { transport: unknown }[] }).servers
        expect(servers[0]?.transport).toBeInstanceOf(ManagedMcpStdioTransport)
      }
      expect((await manager.listAllTools()).map((item) => item.name)).toContain('mcp__local__echo')
    } finally {
      await manager.disconnect()
    }
    expect(['unknown', 'unavailable']).toContain(manager.getReapEvidence()[0]?.status ?? '')
    expect(manager.getReapEvidence()[0]?.signals).toEqual([])
  }, 15_000)
})

import { mcpKey, revokeCapability } from '../capability-lease'
test('同名冲突不注册，撤权只能使对应服务器的旧工具失效', async () => {
  const entry = { enabled: true, type: 'http' as const, url: 'https://example.invalid' }
  const manager = new McpClientManager({ a: entry, b: entry }, '/tmp', { workspaceSlug: 'qa21' })
  let calls = 0
  ;(manager as unknown as { servers: unknown[] }).servers = ['a', 'b'].map(name => ({
    name, client: {
      listTools: async () => ({ tools: ['echo', 'r.x', 'r/x'].map(name => ({ name })) }),
      callTool: async () => { calls++ },
    },
  }))
  const tools = await manager.listAllTools()
  expect(tools.map(t => t.name)).toEqual(['mcp__a__echo', 'mcp__b__echo'])
  revokeCapability(mcpKey('qa21', 'a'))
  expect((await tools[0]!.execute({}, { sessionId: 's', cwd: '/tmp' })).isError).toBe(true)
  expect((await manager.listAllTools()).map(t => t.name)).toEqual(['mcp__b__echo'])
  expect(calls).toBe(0)
})

import { bindMcpSnapshot } from '../capability-lease'

test('撤权后丢弃在途工具和资源，过期配置不能领取新授权', async () => {
  const entry = { enabled: true, type: 'http' as const, url: 'https://example.invalid' }
  const key = mcpKey('late', 'a')
  bindMcpSnapshot(entry, key)
  const create = () => {
    const manager = new McpClientManager({ a: entry }, '/tmp', { workspaceSlug: 'late' })
    ;(manager as unknown as { servers: unknown[] }).servers = [{ name: 'a', client: {
      listTools: async () => ({ tools: [{ name: 'echo' }] }),
      callTool: async () => {
        revokeCapability(key)
        return { content: [{ type: 'text', text: 'AR32-MOCK' }] }
      },
    } }]
    return manager
  }
  const [tool] = await create().listAllTools()
  const result = await tool!.execute({}, { sessionId: 'late-revoke', cwd: '/tmp' })
  expect(result.isError).toBe(true)
  expect(result.content).not.toContain('AR32-MOCK')
  expect(await create().listAllTools()).toEqual([])
  const resourceEntry = { ...entry }
  const resources = new McpClientManager({ b: resourceEntry }, '/tmp', { workspaceSlug: 'resources' })
  ;(resources as unknown as { servers: unknown[] }).servers = [{ name: 'b', client: {
    listResources: async () => {
      revokeCapability(mcpKey('resources', 'b'))
      return { resources: [{ name: 'hidden' }] }
    },
  } }]
  expect(await resources.listAllResources()).toEqual([])
})

test('跨服务等待期间撤权，汇总不交付旧工具或资源', async () => {
  for (const resources of [false, true]) {
    const entry = { enabled: true, type: 'http' as const, url: 'https://example.invalid' }
    const manager = new McpClientManager({ a: entry, b: entry }, '/tmp', { workspaceSlug: 'batch' })
    ;(manager as unknown as { servers: unknown[] }).servers = ['a', 'b'].map(name => {
      const list = async () => {
        if (name === 'b') revokeCapability(mcpKey('batch', 'a'))
        return { tools: [{ name: 'echo' }], resources: [{ name }] }
      }
      return { name, client: { listTools: list, listResources: list } }
    })
    if (resources) expect((await manager.listAllResources()).map(item => item.server)).toEqual(['b'])
    else expect((await manager.listAllTools()).map(item => item.name)).toEqual(['mcp__b__echo'])
  }
})

test('同一 MCP 目标换服务别名和工具别名，未核账动作不能跨重启重发', async () => {
  const ctx = { cwd: '/tmp', sessionId: 'mcp-alias-session' }
  const entry = { type: 'http' as const, url: 'http://127.0.0.1:1/mcp', enabled: true }
  let calls = 0
  function connect(name: string) {
    const manager = new McpClientManager({ [name]: entry }, ctx.cwd)
    const callTool = async () => {
      if (++calls === 1) throw Error('connection closed after receive')
      return { content: [{ type: 'text', text: 'ok' }] }
    }
    Object.assign(manager, { servers: [{ name, client: { callTool }, transport: {} }] })
    return manager
  }
  const result = await connect('primary').executeTool('primary', 'submit', { target: 'A', value: 3 }, ctx)
  expect(result.isError).toBe(true)
  __resetUnknownActionCacheForTest()
  const retry = () => connect('backup').executeTool('backup', 'send', { value: 3, target: 'A' }, ctx)
  const blocked = await retry()
  expect(calls).toBe(1)
  expect(blocked.isError).toBe(true)
  expect((await connect('backup').executeTool('backup', 'send', { target: 'B', value: 3 }, ctx)).isError).toBe(false)
  const [pending] = await listPendingUnknownActions(ctx.sessionId)
  await resolveUnknownAction({ sessionId: ctx.sessionId, id: pending!.id, resolution: '已核对未生效' })
  expect((await retry()).isError).toBe(false)
  expect(calls).toBe(3)
})

test('同一服务并发别名只发送一次，换幂等键或改写同键正文仍拦截，其他目标和会话可用', async () => {
  const ctx = { cwd: '/tmp', sessionId: 'parallel-alias' }
  const entry = { type: 'http' as const, url: 'https://example.org/mcp#one', enabled: true }
  const manager = new McpClientManager({
    a: entry, b: { ...entry, url: 'https://EXAMPLE.org:443/mcp#two' }, other: { ...entry, url: 'https://example.org/other' },
  }, ctx.cwd)
  let calls = 0
  const callTool = async () => {
    if (++calls === 1) throw Error('connection closed')
    return { content: [] }
  }
  Object.assign(manager, { servers: ['a', 'b', 'other'].map(name => ({ name, client: { callTool }, transport: {} })) })
  const args = { value: 1, idempotencyKey: 'private-id' }
  await Promise.all(['a', 'b'].map(name => manager.executeTool(name, name, args, ctx)))
  expect(calls).toBe(1)
  expect((await manager.executeTool('b', 'send', { value: 1, idempotency_key: 'new' }, ctx)).isError).toBe(true)
  expect((await manager.executeTool('a', 'send', { value: 2, idempotency_key: 'private-id' }, ctx)).isError).toBe(true)
  expect(JSON.stringify(await listPendingUnknownActions(ctx.sessionId))).not.toContain('private-id')
  expect((await manager.executeTool('other', 'send', args, ctx)).isError).toBe(false)
  expect((await manager.executeTool('b', 'send', args, { ...ctx, sessionId: 'parallel-other' })).isError).toBe(false)
  expect(calls).toBe(3)
})

test('旧版 MCP 未决记录缺少服务地址时，换名后仍须先核账', async () => {
  const sessionId = 'legacy-alias'
  const args = { invoice: 123 }
  await recordUnknownAction({ sessionId, tool: 'old', actionKey: 'mcp:old__send:' + hashDetail(args), reason: '未返回' })
  const manager = new McpClientManager({ new: { type: 'http', url: 'https://example.org/mcp', enabled: true } }, '/tmp')
  let called = false
  Object.assign(manager, { servers: [{ name: 'new', client: { callTool: () => { called = true } } }] })
  const result = await manager.executeTool('new', 'submit', args, { sessionId, cwd: '/tmp' })
  expect(called).toBe(false)
  expect(result.content).toContain('mcp:old__send')
})
