import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from '@earendil-works/pi-coding-agent'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import type { McpClientManager } from '../agent-runtime/mcp-client'
import { createPendingMcp } from './pi-pending-mcp'
import { createPiMcpTools } from './pi-tool-bridge'

test('慢 MCP 不阻塞会话或快速服务，等待后注册到真实 Pi 会话，关闭释放租约', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'pi-pending-'))
  const controller = new AbortController()
  const slow = Promise.withResolvers<void>()
  const released: string[] = []
  const checked: string[] = []
  const late = Promise.withResolvers<void>()
  const entry = { type: 'stdio' as const, enabled: true, command: 'mock' }
  const factory = createPendingMcp({
    async acquireClientManager({ mcpServers }) {
      const server = Object.keys(mcpServers)[0]!
      if (server === 'slow') await slow.promise
      if (server === 'late') await late.promise
      const manager = { listAllTools: async () => [{
        name: 'mcp__' + server + '__get', description: '测试', parameters: { type: 'object', properties: {} },
      }] } as unknown as McpClientManager
      return { manager, release: () => { released.push(server) } }
    },
  }, { cwd, workspaceSlug: 'local', mcpServers: { fast: entry, slow: entry, late: entry } }, controller.signal,
    tools => createPiMcpTools({
      toolContext: { cwd, sessionId: 'test' }, mcpTools: tools, assertToolSession: () => {},
      canUseTool: async name => { checked.push(name); return { allowed: false, message: '拒绝执行' } },
    }))
  try {
    const settingsManager = SettingsManager.inMemory()
    const resourceLoader = new DefaultResourceLoader({ cwd, agentDir: cwd, settingsManager, noExtensions: true,
      noSkills: true, noContextFiles: true, noPromptTemplates: true, noThemes: true, extensionFactories: [factory] })
    await resourceLoader.reload()
    expect(resourceLoader.getExtensions().errors).toEqual([])
    const modelRuntime = await ModelRuntime.create({ authPath: join(cwd, 'auth.json'), modelsPath: null, allowModelNetwork: false })
    const { session } = await createAgentSession({ cwd, agentDir: cwd, modelRuntime, resourceLoader, settingsManager,
      sessionManager: SessionManager.inMemory(cwd), model: modelRuntime.getModel('openai', 'gpt-6.3-astra'), noTools: 'builtin' })
    try {
      expect(session.getActiveToolNames().sort()).toEqual(['WaitForMcp', 'mcp__fast__get'])
      const wait = session.agent.state.tools.find(tool => tool.name === 'WaitForMcp')!
      const result = wait.execute('wait', { namespace: 'mcp__slow' })
      slow.resolve()
      expect((await result).content).toContainEqual({ type: 'text', text: 'mcp__slow__get' })
      expect(session.getActiveToolNames()).toContain('mcp__slow__get')
      const tool = session.agent.state.tools.find(item => item.name === 'mcp__slow__get')!
      const denied = await tool.execute('denied', {})
      expect(denied.details).toMatchObject({ isError: true })
      expect(checked).toEqual(['mcp__slow__get'])
      const waiting = wait.execute('cancel', { namespace: 'mcp__late' })
      controller.abort()
      await expect(waiting).rejects.toThrow('取消')
      late.resolve()
      await Bun.sleep(0)
      expect(session.getActiveToolNames()).not.toContain('mcp__late__get')
    } finally {
      controller.abort()
      session.dispose()
    }
    expect(released.sort()).toEqual(['fast', 'late', 'slow'])
  } finally {
    controller.abort()
    slow.resolve()
    late.resolve()
    rmSync(cwd, { recursive: true, force: true })
  }
})

test('旧版 Pi 没有待连接命名空间 API 时仍能等待并注册 MCP 工具', async () => {
  const controller = new AbortController()
  const registered: Parameters<ExtensionAPI['registerTool']>[0][] = []
  const manager = { listAllTools: async () => [{
    name: 'mcp__blender__get_objects_summary',
    description: '读取场景',
    parameters: { type: 'object', properties: {} },
  }] } as unknown as McpClientManager
  const factory = createPendingMcp({
    async acquireClientManager() { return { manager, release: () => {} } },
  }, {
    cwd: process.cwd(), workspaceSlug: '3d-game',
    mcpServers: { blender: { type: 'stdio', enabled: true, command: 'blender-mcp' } },
  }, controller.signal, tools => createPiMcpTools({
    toolContext: { cwd: process.cwd(), sessionId: 'legacy-pi' },
    mcpTools: tools, assertToolSession: () => {},
  }))
  try {
    await factory({ registerTool: tool => { registered.push(tool as unknown as typeof registered[number]) } } as ExtensionAPI)
    const wait = registered.find(tool => tool.name === 'WaitForMcp')
    expect(wait).toBeDefined()
    const result = await wait!.execute('wait', { namespace: 'mcp__blender' }, undefined, undefined, {} as never)
    expect(result.content).toContainEqual({ type: 'text', text: 'mcp__blender__get_objects_summary' })
    expect(registered.some(tool => tool.name === 'mcp__blender__get_objects_summary')).toBe(true)
  } finally {
    controller.abort()
  }
})
