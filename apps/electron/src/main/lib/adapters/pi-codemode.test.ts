import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from '@earendil-works/pi-coding-agent'
import { buildPiHistorySessionEntries } from './pi-message-adapter'
import { createPiCodemode, ownerCodemodeReads, runPiCodemode } from './pi-codemode'
import type { ExtensionToolContext } from '@earendil-works/pi-coding-agent'

const rows = Array.from({ length: 100 }, (_, i) => ({ id: i, review: i % 10 === 0, title: '合成任务' + i }))
const calls: string[] = []
const execute: ExtensionToolContext['executeTool'] = async (name, args) => {
  calls.push(name)
  const denied = JSON.stringify(args).includes('denied')
  return {
    toolCall: { id: 'offline', type: 'toolCall', name, arguments: {} },
    result: { content: [{ type: 'text', text: denied ? '权限拒绝' : JSON.stringify(rows) }], details: { isError: denied } },
    isError: false,
  }
}
const signal = new AbortController().signal

test('隔离执行两次只读调用并仅返回汇总', async () => {
  calls.length = 0
  const result = await runPiCodemode(`
    const rows = JSON.parse(await tools.Read({file_path: 'rows.json'}))
    const matches = JSON.parse(await tools.Grep({regex: 'review'}))
    return rows.filter(row => row.review).length + matches.length
  `, execute, signal)
  expect(result).toEqual({ text: '110', calls: 2 })
  expect(calls).toEqual(['Read', 'Grep'])
})

test('脚本没有网络、进程、Shell 或写入能力', async () => {
  const result = await runPiCodemode('return [typeof fetch,typeof process,typeof require]', execute, signal)
  expect(JSON.parse(result.text)).toEqual(Array(3).fill('undefined'))
  for (const tool of ['Bash', 'Write']) {
    await expect(runPiCodemode(`await tools.${tool}({})`, execute, signal)).rejects.toThrow('does not exist')
  }
})

test('捕获异常也不能将权限拒绝伪装成成功或继续派发', async () => {
  calls.length = 0
  await expect(runPiCodemode(`
    try { await tools.Read({file_path:'denied'}) } catch {}
    try { await tools.Read({file_path:'second'}) } catch {}
    return '成功'
  `, execute, signal)).rejects.toThrow('权限拒绝')
  expect(calls).toEqual(['Read'])
})

test('限制调用次数、返回长度和取消后的派发', async () => {
  calls.length = 0
  await expect(runPiCodemode('for(let i=0;i<13;i++) await tools.Read({file_path:"a"})', execute, signal)).rejects.toThrow('12')
  expect(calls.length).toBe(12)
  await expect(runPiCodemode('return "x".repeat(17000)', execute, signal)).rejects.toThrow('16384')
  await expect(runPiCodemode('return 1', execute, AbortSignal.abort())).rejects.toThrow()
})

test('真实 Pi 会话的嵌套调用经过权限桥且带父调用 ID', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'pi-code-'))
  const previous = process.env.PROMA_TEST_CONFIG_DIR
  process.env.PROMA_TEST_CONFIG_DIR = cwd
  const code = 'return await tools.Read({file_path:"private.txt"})'
  const approvals: string[] = []
  const events: string[] = []
  try {
    const settingsManager = SettingsManager.inMemory()
    const resourceLoader = new DefaultResourceLoader({ cwd, agentDir: cwd, settingsManager, noExtensions: true,
      noSkills: true, noContextFiles: true, noPromptTemplates: true, noThemes: true })
    await resourceLoader.reload()
    const modelRuntime = await ModelRuntime.create({ authPath: join(cwd, 'auth.json'), modelsPath: null, allowModelNetwork: false })
    const entries = buildPiHistorySessionEntries([{
      role: 'assistant', api: 'openai-completions', model: 'offline', provider: 'openai', timestamp: Date.now(),
      content: [{ type: 'toolCall', name: 'Codemode', id: 'parent', arguments: { code } }], stopReason: 'toolUse',
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    }])
    const { createPiToolBridge } = await import('./pi-tool-bridge')
    const tools = createPiToolBridge({
      toolContext: { cwd, sessionId: 'offline' }, assertToolSession: () => {},
      canUseTool: async name => { approvals.push(name); return { allowed: false, message: '测试拒绝' } },
    })
    const { session } = await createAgentSession({ cwd, agentDir: cwd, modelRuntime, resourceLoader, settingsManager,
      sessionManager: SessionManager.inMemory(cwd, undefined, entries), model: modelRuntime.getModel('openai', 'gpt-6.3-astra'),
      noTools: 'builtin', customTools: [...tools.filter(tool => tool.name === 'Read'), createPiCodemode(signal, () => {})] })
    try {
      session.agent.toolExecution = 'sequential'
      session.subscribe(event => {
        if (event.type === 'tool_execution_start' || event.type === 'tool_execution_end') {
          events.push([event.type, event.parentToolCallId, event.toolName].join('/'))
        }
      })
      const mode = session.agent.state.tools.find(tool => tool.name === 'Codemode')!
      await expect(mode.execute('parent', { code }, signal)).rejects.toThrow('测试拒绝')
      expect(approvals).toEqual(['Read'])
      expect(events).toEqual(['tool_execution_start/parent/Read', 'tool_execution_end/parent/Read'])
    } finally {
      session.dispose()
    }
  } finally {
    if (previous === undefined) delete process.env.PROMA_TEST_CONFIG_DIR
    else process.env.PROMA_TEST_CONFIG_DIR = previous
    rmSync(cwd, { recursive: true, force: true })
  }
})

test('Owner 只读任务只能使用当前资料工具，空权限和写入任务不启用脚本', async () => {
  for (const extra of ['Read', 'Write', 'Edit', 'Bash', 'Grep', 'Mcp']) {
    expect(ownerCodemodeReads(new Set(['SearchKnowledge', extra]))).toEqual([])
  }
  expect(ownerCodemodeReads(new Set(['AskUserQuestion']))).toEqual([])
  const scope = ownerCodemodeReads(new Set(['ReadOwnerSnapshot', 'AskUserQuestion']))
  calls.length = 0
  const result = await runPiCodemode('return JSON.parse(await tools.ReadOwnerSnapshot({})).length', execute, signal, scope)
  expect(result.text).toBe('100')
  for (const tool of ['Read', 'Grep', 'Write', 'AskUserQuestion', 'SearchKnowledge']) {
    await expect(runPiCodemode(`await tools.${tool}({})`, execute, signal, scope)).rejects.toThrow('does not exist')
  }
  expect(calls).toEqual(['ReadOwnerSnapshot'])
  await expect(runPiCodemode('return await tools.Read({})', execute, signal, [])).rejects.toThrow()
})

test('Owner 读取期间撤销授权后丢弃脚本结果', async () => {
  let revoked = false
  const tool = createPiCodemode(signal, async () => {
    if (revoked) throw new Error('授权已撤销')
  }, ['SearchKnowledge'])
  const ctx = { executeTool: async (...args: Parameters<typeof execute>) => {
    revoked = true
    return execute(...args)
  } } as unknown as ExtensionToolContext
  await expect(tool.execute('owner', { code: 'await tools.SearchKnowledge({}); return 42' }, signal, undefined, ctx))
    .rejects.toThrow('授权已撤销')
})
