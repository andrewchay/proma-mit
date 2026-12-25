/** 仅由 electron-builder 在临时配置中运行。所有模型响应均在进程内模拟。 */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import type { AssistantMessage, ToolCall } from '@earendil-works/pi-ai'
import { Type } from 'typebox'
import { createPendingMcp } from './adapters/pi-pending-mcp'
import { loadPiCodingAgent } from './adapters/pi-sdk-loader'
import { acquireMcpClientManager, clearMcpClientCache } from './agent-runtime/mcp-client-cache'
import { ElectronRuntimeMcpService } from './agent-runtime/runtime-mcp-service'

const semver: { validRange(range: string): string | null; satisfies(version: string, range: string): boolean } = require('semver')
const importEsm = new Function('specifier', 'return import(specifier)') as <T>(specifier: string) => Promise<T>
const namespace = 'mcp__fixture'
const toolName = namespace + '__echo'
const marker = 'LOCAL_MCP_RESULT'

function readPackage(directory: string): { name: string; version: string; dependencies?: Record<string, string>; gravitasTestBuild?: boolean } {
  return JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'))
}

function assertPackagedVersions() {
  const appRoot = dirname(__dirname)
  assert.equal(process.versions.electron !== undefined && appRoot.endsWith('app.asar'), true, '运行时检查必须读取最终 app.asar')
  const app = readPackage(appRoot)
  const modules = join(appRoot, 'node_modules')
  const dependencies = app.dependencies ?? {}
  for (const [name, declared] of Object.entries(dependencies)) {
    if (declared.startsWith('workspace:')) continue // 内部 workspace 已编译进产物。
    const range = declared.startsWith('npm:') ? declared.slice(declared.lastIndexOf('@') + 1) : declared
    assert(semver.validRange(range), `无法核验运行时依赖 ${name} 的版本声明 ${declared}`)
    const { version } = readPackage(join(modules, name))
    assert(semver.satisfies(version, range), `安装包依赖 ${name} 声明 ${declared}，实际 ${version}`)
  }
  const scope = join(modules, '@earendil-works')
  const piVersion = dependencies['@earendil-works/pi-coding-agent']
  for (const name of readdirSync(scope).filter(name => name.startsWith('pi-'))) {
    const pkg = readPackage(join(scope, name))
    assert.equal(pkg.version, piVersion, `安装包 Pi 家族版本不一致：${pkg.name}`)
    for (const [dependency, expected] of Object.entries(pkg.dependencies ?? {})) {
      if (dependency.startsWith('@earendil-works/pi-')) {
        assert.equal(readPackage(join(modules, dependency)).version, expected, `${pkg.name} 的 Pi 依赖版本不匹配：${dependency}`)
      }
    }
  }
}

const fixture = String.raw`
const readline = require('node:readline')
readline.createInterface({ input: process.stdin }).on('line', line => {
  const q = JSON.parse(line)
  if (q.id === undefined) return
  let result
  if (q.method === 'initialize') result = { protocolVersion: q.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } }
  if (q.method === 'tools/list') result = { tools: [{ name: 'echo', description: '读取本地固定值', inputSchema: { type: 'object', properties: {} } }] }
  if (q.method === 'tools/call' && process.argv.includes('quit-on-call')) process.exit(1)
  if (q.method === 'tools/call' && q.params.name === 'echo') result = { content: [{ type: 'text', text: 'LOCAL_MCP_RESULT' }] }
  const response = result ? { result } : { error: { code: -32601, message: 'Method not found' } }
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: q.id, ...response }) + '\n')
})
`

// 只在隔离 QA 包内制造断线，确认两个共享连接的会话不会互相终止。
async function assertMcpIsolation(cwd: string, fixturePath: string): Promise<void> {
  const healthy = { type: 'stdio' as const, enabled: true, command: process.execPath, args: [fixturePath], env: { ELECTRON_RUN_AS_NODE: '1' } }
  const faulty = { ...healthy, args: [fixturePath, 'quit-on-call'] }
  const acquire = () => acquireMcpClientManager('qa-isolation', { healthy, faulty }, cwd, {})
  const a = await acquire()
  try {
    const b = await acquire()
    try {
      assert.equal(a.manager, b.manager)
      const read = () => b.manager.executeTool('healthy', 'echo', {}, { cwd, sessionId: 'healthy-session' })
      const [failed, parallel] = await Promise.all([
        a.manager.executeTool('faulty', 'echo', {}, { cwd, sessionId: 'interrupted-session' }),
        read(),
      ])
      assert.equal(failed.isError, true)
      assert.match(String(failed.content), /结果未知/)
      assert.equal(parallel.isError, false)
      assert.equal(String(parallel.content).includes(marker), true)
      const next = await acquire()
      try {
        assert.notEqual(next.manager, a.manager)
        assert((await next.manager.listAllTools()).some(tool => tool.name === 'mcp__faulty__echo'))
        a.release()
        const after = await read()
        assert.equal(after.isError, false)
        assert.equal(String(after.content).includes(marker), true)
      } finally {
        next.release()
      }
    } finally {
      b.release()
    }
  } finally {
    a.release()
  }
  console.log('GRAVITAS_QA_MCP_ISOLATION_OK: 并发调用、异常退出、重连及原会话复用通过')
}

async function run() {
  assertPackagedVersions()
  const cwd = mkdtempSync(join(tmpdir(), 'gravitas-pi-package-'))
  const previousConfig = process.env.PROMA_TEST_CONFIG_DIR
  process.env.PROMA_TEST_CONFIG_DIR = cwd
  const controller = new AbortController()
  const fixturePath = join(cwd, 'fixture.cjs')
  try {
    writeFileSync(fixturePath, fixture)
    const { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } = await loadPiCodingAgent()
    const { createAssistantMessageEventStream } = await importEsm<typeof import('@earendil-works/pi-ai')>('@earendil-works/pi-ai')
    const settingsManager = SettingsManager.inMemory()
    const factory = createPendingMcp(new ElectronRuntimeMcpService(), {
      workspaceSlug: 'package-smoke', cwd,
      mcpServers: { fixture: { type: 'stdio', enabled: true, command: process.execPath, args: [fixturePath], env: { ELECTRON_RUN_AS_NODE: '1' } } },
    }, controller.signal, tools => tools.map(tool => ({
      name: tool.name, label: tool.name, description: tool.description, parameters: Type.Unsafe(tool.parameters),
      async execute(_id, input, signal) {
        const result = await tool.execute(input, { cwd, sessionId: 'pi-package-smoke', abortSignal: signal })
        assert.equal(result.isError, false, String(result.content))
        return { content: [{ type: 'text', text: String(result.content) }], details: {} }
      },
    })))
    const resourceLoader = new DefaultResourceLoader({
      cwd, agentDir: cwd, settingsManager, noExtensions: true, noSkills: true,
      noContextFiles: true, noPromptTemplates: true, noThemes: true, extensionFactories: [factory],
    })
    await resourceLoader.reload()
    assert.deepEqual(resourceLoader.getExtensions().errors, [], 'Pi MCP 扩展加载失败')
    const modelRuntime = await ModelRuntime.create({ authPath: join(cwd, 'auth.json'), modelsPath: null, allowModelNetwork: false })
    await modelRuntime.setRuntimeApiKey('openai', 'local-mock')

    const model = modelRuntime.getModel('openai', 'gpt-6.3-astra')
    assert(model, '包内 Pi 缺少烟测模型')
    const { session } = await createAgentSession({
      cwd, agentDir: cwd, settingsManager, resourceLoader, modelRuntime,
      sessionManager: SessionManager.inMemory(cwd), model, noTools: 'builtin',
    })
    let phase: 'text' | 'mcp' = 'text'
    let request = 0
    const called: string[] = []
    session.agent.streamFunction = (activeModel, context) => {
      const stream = createAssistantMessageEventStream()
      let content: AssistantMessage['content'] = [{ type: 'text', text: 'TEXT_OK' }]
      if (phase === 'mcp') {
        request++
        const call: ToolCall | undefined = request === 1
          ? { type: 'toolCall', id: 'wait', name: 'WaitForMcp', arguments: { namespace } }
          : request === 2 ? { type: 'toolCall', id: 'echo', name: toolName, arguments: {} } : undefined
        if (call) {
          assert(context.messages.some(message => message.role === 'system' && message.toolsAdded?.some(tool => tool.name === call.name)), `模型未看到工具 ${call.name}`)
          content = [call]
        } else {
          assert.equal(request, 3)
          const result = context.messages.findLast(message => message.role === 'toolResult')
          assert(result?.role === 'toolResult' && !result.isError)
          assert(result.content.some(part => part.type === 'text' && part.text.includes(marker)), 'MCP 结果未送回模型')
          content = [{ type: 'text', text: marker }]
        }
      }
      const stopReason = content[0]?.type === 'toolCall' ? 'toolUse' : 'stop'
      const message: AssistantMessage = {
        role: 'assistant', content, model: activeModel.id, api: activeModel.api, provider: activeModel.provider,
        timestamp: Date.now(), stopReason,
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      }
      stream.push({ type: 'start', partial: message })
      stream.push({ type: 'done', reason: stopReason, message })
      return stream
    }
    const reply = () => {
      const last = session.agent.state.messages.at(-1)
      assert(last?.role === 'assistant' && last.stopReason === 'stop')
      return last.content.filter(part => part.type === 'text').map(part => part.text).join('')
    }
    const unsubscribe = session.agent.subscribe(event => {
      if (event.type === 'tool_execution_end') {
        assert.equal(event.isError, false, `工具执行失败：${event.toolName}`)
        called.push(event.toolName)
      }
    })
    try {
      await session.prompt('仅回复纯文本')
      assert.equal(reply(), 'TEXT_OK')
      assert.deepEqual(called, [])
      phase = 'mcp'
      await session.prompt('读取本地 MCP 固定值')
      assert.equal(reply(), marker)
      assert.deepEqual(called, ['WaitForMcp', toolName])
    } finally {
      unsubscribe()
      session.dispose()
    }
    if (readPackage(dirname(__dirname)).gravitasTestBuild === true) await assertMcpIsolation(cwd, fixturePath)
    console.log('GRAVITAS_PACKAGED_PI_OK: app.asar 依赖、Pi 纯文本、本地 MCP 调用均通过')
  } finally {
    controller.abort()
    await clearMcpClientCache()
    if (previousConfig === undefined) delete process.env.PROMA_TEST_CONFIG_DIR
    else process.env.PROMA_TEST_CONFIG_DIR = previousConfig
    rmSync(cwd, { recursive: true, force: true })
  }
}

void run().catch(error => {
  console.error(error)
  process.exitCode = 1
})
