import { beforeAll, afterAll } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const boundaryTestDir = mkdtempSync(join(tmpdir(), 'gravitas-pi-boundary-'))
const originalBoundaryDir = process.env.PROMA_TEST_CONFIG_DIR
process.env.PROMA_TEST_CONFIG_DIR = boundaryTestDir
const boundaryStore = await import('../project-sqlite-store')
beforeAll(async () => { await boundaryStore.initProjectDb() })
afterAll(() => { boundaryStore.closeProjectDb(); if (originalBoundaryDir === undefined) delete process.env.PROMA_TEST_CONFIG_DIR; else process.env.PROMA_TEST_CONFIG_DIR = originalBoundaryDir; rmSync(boundaryTestDir, { recursive: true, force: true }) })
import { describe, expect, mock, spyOn, test } from 'bun:test'
import { buildElectronMock } from '../testing/electron-mock'
import type { Context, Model } from '@earendil-works/pi-ai'
import { normalizeContext } from '@earendil-works/pi-ai'
import { streamSimple } from '@earendil-works/pi-ai/api/openai-completions'
import type { AgentEvent, SDKMessage } from '@gravitas/shared'


mock.module('electron', () => buildElectronMock())
mock.module('../controlled-provider-boundary', () => ({
  assertControlledPermissionChange: () => {},
  createControlledProviderFetch: () => globalThis.fetch,
  guardControlledPiToolContext: (_sessionId: string, context: unknown) => context,
  guardControlledPiModelRuntime: () => {},
  hasOwnerCommandExecutionSession: (sessionId: string) => sessionId === 's-owner-pi-request-gate' || sessionId === 's-owner-pi-code',
  isControlledProviderSession: () => false,
}))

let ownerToolNamesForTest: ReadonlySet<string> | null = null
let ownerWriteCandidateForTest = false
const actualOwnerExecutionGates = await import('../project-owner-execution-gates')
mock.module('../project-owner-execution-gates', () => ({
  ...actualOwnerExecutionGates,
  getOwnerExecutionToolNames: () => ownerToolNamesForTest,
  isOwnerWorkspaceFileActionCandidate: (_sessionId: string, toolName: string) => ownerWriteCandidateForTest && toolName === 'Write',
}))

mock.module('../attachment-service', () => ({
  getMimeType: () => 'application/octet-stream',
  isImageAttachment: (mediaType: string) => mediaType.startsWith('image/'),
  readAttachmentAsBase64: () => 'AQID',
  deleteAttachment: () => {},
  deleteConversationAttachments: () => {},
  saveAttachment: async () => ({ path: '/tmp/mock', fileName: 'mock.png', mimeType: 'image/png', size: 1 }),
}))

// 上下文压缩的摘要调用走 @gravitas/core 的 ProviderAdapter + streamSSE；
// 这里给出固定 ContextPacket，避免溢出恢复测试打到真实网络。
mock.module('@gravitas/core', () => ({
  getAdapter: () => ({
    providerType: 'deepseek',
    buildStreamRequest: () => ({ url: 'http://mock', headers: {}, body: '{}' }),
    parseSSELine: () => [],
  }),
  streamSSE: async (opts: { onEvent: (event: { type: string; delta?: string }) => void }) => {
    opts.onEvent({
      type: 'chunk',
      delta: JSON.stringify({
        version: 1,
        summary: '较早历史已压缩为摘要。',
        facts: ['用户要求继续任务。'],
        decisions: ['保留最近消息。'],
        openTasks: ['继续当前回合。'],
        importantFiles: [],
        toolState: [],
      }),
    })
    opts.onEvent({ type: 'done' })
  },
}))

let capturedSessionOptions: { noTools?: 'builtin'; customTools?: Array<{ name: string }>; thinkingLevel?: import('@gravitas/shared').AgentThinkingLevel } | undefined
interface MockPiSessionManager {
  sessionId: string
  messages: Array<{ role?: string; content?: unknown }>
  getSessionId(): string
  newSession(options?: { id?: string }): undefined
  appendMessage(message: { role?: string; content?: unknown }): string
}
let capturedPiSessionManager: MockPiSessionManager | undefined
function getCapturedPiSessionManager(): MockPiSessionManager | undefined {
  return capturedPiSessionManager
}
let capturedAgent: {
  toolExecution: string
  prepareRequest?: (request: { context: { messages: unknown[] } }, signal?: AbortSignal) => Promise<unknown>
  onPayload?: (payload: unknown, model: unknown) => Promise<unknown>
  beforeToolCall?: (context: { toolCall: { name: string } }, signal?: AbortSignal) => Promise<{ block?: boolean; terminate?: boolean } | undefined>
} | undefined
let previousPrepareCalls = 0
let previousPayloadCalls = 0
let previousToolCalls = 0
let mockBeforePrompt: (() => Promise<void>) | undefined
let mockAfterPrompt: (() => Promise<void>) | undefined
let capturedSettings: { images?: { blockImages?: boolean }; compaction?: { enabled?: boolean }; retry?: { enabled?: boolean; provider?: { maxRetries?: number } }; cacheWarming?: 'streaming' | 'off' } | undefined
let capturedSystemPromptOverride: (() => string) | undefined
let promptGate: Promise<void> | undefined
let abortCallCount = 0
let disposeCallCount = 0
let sessionActivated = false
let registrationGate: Promise<void> | undefined
let registrationStarted = false
let sessionCreationError: Error | undefined
let unverifiedExtension = false
interface MockPiEvent {
  type: string
  message?: unknown
  messages?: []
  [key: string]: unknown
}
let promptEvents: MockPiEvent[] = []
let promptEventBatches: MockPiEvent[][] = []
let promptCallCount = 0
let promptErrors: Error[] = []
interface CapturedPiPrompt {
  text: string
  options?: {
    expandPromptTemplates?: boolean
    images?: Array<{ type: 'image'; data: string; mimeType: string }>
  }
}
let capturedPrompts: CapturedPiPrompt[] = []

/**
 * 构造足以触发压缩的早期历史。
 *
 * 规模必须同时满足两条：早期文本超过 MIN_SUMMARY_SOURCE_CHARS（2,000 字符，否则
 * 「可压缩内容过少」直接 noop），且历史总量明显超过 256K 窗口的保留目标（51,200 token，
 * 否则 keepRecent 会吃下全部历史、earlyCount 归零）。
 */
function makeLargeHistory(tag: string): SDKMessage[] {
  return Array.from({ length: 400 }, (_, index) => ({
    type: index % 2 === 0 ? 'user' : 'assistant',
    message: { content: [{ type: 'text', text: `消息 ${index}（${tag}）：${'较早的历史内容。'.repeat(20)}` }] },
    parent_tool_use_id: null,
    uuid: `${tag}-${index}`,
  } as unknown as SDKMessage))
}

function getCapturedSessionOptions(): typeof capturedSessionOptions {
  return capturedSessionOptions
}

function getCapturedSettings(): typeof capturedSettings {
  return capturedSettings
}

function getCapturedSystemPrompt(): string {
  return capturedSystemPromptOverride?.() ?? ''
}

mock.module('./pi-sdk-loader', () => ({
  loadPiCodingAgent: async () => ({
    DefaultResourceLoader: class {
      constructor(options: { systemPromptOverride?: () => string }) {
        capturedSystemPromptOverride = options.systemPromptOverride
      }
      async reload(): Promise<void> {}
      getExtensions() { return { extensions: unverifiedExtension ? [{}] : [], errors: [] } }
    },
    SessionManager: {
      inMemory: (_cwd?: string, options?: { id?: string }, entries?: Array<{ message: { role?: string; content?: unknown } }>) => {
        const manager: MockPiSessionManager = {
          sessionId: options?.id ?? 'pi-mock-session',
          messages: entries?.map(entry => entry.message) ?? [],
          getSessionId() { return this.sessionId },
          newSession(newOptions) { this.sessionId = newOptions?.id ?? 'pi-mock-session'; this.messages = []; return undefined },
          appendMessage(message) { this.messages.push(message); return `entry-${this.messages.length}` },
        }
        capturedPiSessionManager = manager
        return manager
      },
    },
    SettingsManager: {
      inMemory: (settings: NonNullable<typeof capturedSettings>) => {
        capturedSettings = settings
        return {}
      },
    },
    createAgentSession: async (options: NonNullable<typeof capturedSessionOptions> & { sessionManager?: MockPiSessionManager }) => {
      if (sessionCreationError) throw sessionCreationError
      capturedSessionOptions = options
      sessionActivated = true
      const listeners: Array<(event: MockPiEvent) => void> = []
      const state: { messages: unknown[] } = { messages: [] }
      const agent = {
        toolExecution: 'parallel',
        prepareRequest: async () => { previousPrepareCalls++; return undefined },
        onPayload: async (payload: unknown) => { previousPayloadCalls++; return payload },
        beforeToolCall: async () => { previousToolCalls++; return undefined },
      }
      capturedAgent = agent
      return {
        session: {
          state,
          agent,
          getActiveToolNames: () => options.customTools?.map((tool) => tool.name) ?? [],
          subscribe(listener: (event: MockPiEvent) => void) {
            listeners.push(listener)
            return () => {}
          },
          async prompt(text: string, options?: CapturedPiPrompt['options']) {
            if (mockBeforePrompt) await mockBeforePrompt()
            capturedPrompts.push({ text, options })
            capturedPiSessionManager?.appendMessage({ role: 'user', content: [{ type: 'text', text }] })
            const promptError = promptErrors.shift()
            if (promptError) {
              promptCallCount += 1
              throw promptError
            }
            await promptGate
            promptCallCount += 1
            const events = promptEventBatches.shift() ?? promptEvents
            for (const event of events) {
              if (event.type === 'message_end' && event.message) state.messages.push(event.message)
              for (const listener of listeners) listener(event)
            }
            for (const listener of listeners) listener({ type: 'agent_end', messages: [] })
            if (mockAfterPrompt) await mockAfterPrompt()
          },
          async abort() { abortCallCount += 1 },
          dispose() { disposeCallCount += 1 },
        },
      }
    },
  }),
}))

const actualPiModelRegistry = await import('./pi-model-registry')

mock.module('./pi-model-registry', () => ({
  ...actualPiModelRegistry,
  registerPiModelFromChannel: async () => {
    registrationStarted = true
    await registrationGate
    return { agentDir: '/tmp/pi-agent', modelRuntime: {}, model: { contextWindow: 256_000 } }
  },
}))

// 压缩落盘走会话 JSONL；这里用内存实现，避免测试依赖真实文件系统时序。
const piSessionHistory = new Map<string, SDKMessage[]>()
mock.module('../agent-session-manager', () => ({
  getAgentSessionSDKMessages: (id: string): SDKMessage[] => piSessionHistory.get(id) ?? [],
  compactSDKMessages: (id: string, summary: string, keepRecent: number, contextPacket?: unknown): SDKMessage[] => {
    const all = piSessionHistory.get(id) ?? []
    const kept = all.slice(Math.max(0, all.length - Math.max(0, Math.min(keepRecent, all.length))))
    const boundary = { type: 'system', subtype: 'compact_boundary', session_id: id, summary, contextPacket } as unknown as SDKMessage
    const result = [boundary, ...kept]
    piSessionHistory.set(id, result)
    return result
  },
  getAgentSessionMeta: () => undefined,
  updateAgentSessionMeta: () => {},
}))

const { PiAgentAdapter, resolveFirstTokenTimeoutMs, resolvePromptIdleTimeoutMs, shouldTreatStreamAsIdle, PI_PROMPT_FIRST_TOKEN_MAX_TIMEOUT_MS } = await import('./pi-agent-adapter')
const visionRelay = await import('../vision-relay-service')

describe('resolveFirstTokenTimeoutMs（首 token 宽限自适应）', () => {
  test('小上下文用流中空闲阈值下限（120s）', () => {
    expect(resolveFirstTokenTimeoutMs(0)).toBe(120_000)
    expect(resolveFirstTokenTimeoutMs(50_000)).toBe(120_000)
  })

  test('按 500 tokens/s 线性放大：16 万 token → 320s', () => {
    expect(resolveFirstTokenTimeoutMs(160_000)).toBe(320_000)
  })

  test('超大上下文封顶 480s', () => {
    expect(resolveFirstTokenTimeoutMs(10_000_000)).toBe(PI_PROMPT_FIRST_TOKEN_MAX_TIMEOUT_MS)
  })

  test('工具/重试活动不结束首 token 阶段，真实模型活动后才回到 120s', () => {
    expect(resolvePromptIdleTimeoutMs(false, 320_000)).toBe(320_000)
    expect(resolvePromptIdleTimeoutMs(true, 320_000)).toBe(120_000)
  })
})

describe('shouldTreatStreamAsIdle（空闲看门狗判定）', () => {
  test('工具执行期间即使静默超过阈值也不判定挂起', () => {
    // wait_for_delegations 合法等待可达 2 小时，期间无任何 Pi 事件
    expect(shouldTreatStreamAsIdle(1, 3_600_000, 120_000)).toBe(false)
    expect(shouldTreatStreamAsIdle(2, 10_000_000, 120_000)).toBe(false)
  })

  test('无在飞工具时按静默时长阈值判定', () => {
    expect(shouldTreatStreamAsIdle(0, 119_000, 120_000)).toBe(false)
    expect(shouldTreatStreamAsIdle(0, 120_000, 120_000)).toBe(true)
    expect(shouldTreatStreamAsIdle(0, 300_000, 120_000)).toBe(true)
  })

  test('在飞工具数不会出现负值语义（end 多于 start 时按 0 计）', () => {
    expect(shouldTreatStreamAsIdle(-1, 300_000, 120_000)).toBe(true)
  })
})

describe('PiAgentAdapter', () => {
  test.each([
    ['k3.1-pro', undefined, 'low'],
    ['k3.2-flash', 'off', 'low'],
    ['k3.1-pro-highspeed', 'max', 'max'],
    ['kimi-for-coding', 'off', 'off'],
  ] as const)('Kimi 模型 %s 的思考档位 %s 以 %s 启动 Pi', async (model, thinkingLevel, expected) => {
    const adapter = new PiAgentAdapter()
    try {
      for await (const _message of adapter.query({
        sessionId: `test-thinking-${model}`, prompt: '你好', agentRuntime: 'pi',
        provider: 'kimi-coding', apiKey: 'test-key', baseUrl: 'https://example.test', model, cwd: '/tmp', thinkingLevel,
      })) { /* 使用模拟的 Pi 会话 */ }
      expect(getCapturedSessionOptions()?.thinkingLevel).toBe(expected)
    } finally {
      adapter.dispose()
    }
  })

  test('Given Pi 会话已创建 When 初始化校验失败 Then 释放会话与 MCP 引用', async () => {
    let releases = 0
    const manager = { listAllTools: async () => [] } as unknown as import('../agent-runtime/mcp-client').McpClientManager
    const adapter = new PiAgentAdapter({ acquireClientManager: async () => ({ manager, release: () => { releases++ } }) })
    const input = { sessionId: 'pi-session-setup-failure', prompt: '运行', agentRuntime: 'pi' as const, provider: 'deepseek' as const,
      apiKey: 'test-key', baseUrl: 'https://example.test', model: 'test-model', cwd: '/tmp', workspaceSlug: 'test', runtimeBudgetLimitUsd: 1,
      mcpServers: { test: { type: 'stdio' as const, command: 'mock', enabled: true } } }
    disposeCallCount = 0
    unverifiedExtension = true
    try {
      await expect(adapter.query(input)[Symbol.asyncIterator]().next()).rejects.toThrow('Pi 有限费用模式禁止未核验')
      expect(disposeCallCount).toBe(1)
      expect(releases).toBe(1)
      const read = getCapturedSessionOptions()?.customTools?.find(tool => tool.name === 'Read') as unknown as { execute(id: string, input: Record<string, unknown>, signal: AbortSignal): Promise<{ details?: { isError?: boolean } }> } | undefined
      if (!read) throw new Error('缺少 Read 工具')
      expect((await read.execute('late', { file_path: 'not-used.txt' }, new AbortController().signal)).details?.isError).toBe(true)
      unverifiedExtension = false
      const retried = adapter.query({ ...input, mcpServers: undefined, runtimeBudgetLimitUsd: undefined })[Symbol.asyncIterator]()
      await retried.next()
      await retried.return?.()
    } finally { unverifiedExtension = false; adapter.dispose() }
  })

  test('Given Pi 已取得 MCP 引用 When 会话创建失败 Then 释放引用且会话可重试', async () => {
    let releases = 0
    const manager = { listAllTools: async () => [] } as unknown as import('../agent-runtime/mcp-client').McpClientManager
    const adapter = new PiAgentAdapter({ acquireClientManager: async () => ({ manager, release: () => { releases++ } }) })
    const input = { sessionId: 'pi-mcp-session-failure', prompt: '运行', agentRuntime: 'pi' as const, provider: 'deepseek' as const,
      apiKey: 'test-key', baseUrl: 'https://example.test', model: 'test-model', cwd: '/tmp', workspaceSlug: 'test',
      mcpServers: { test: { type: 'stdio' as const, command: 'mock', enabled: true } } }
    try {
      sessionCreationError = new Error('Pi 会话创建失败')
      await expect(adapter.query(input)[Symbol.asyncIterator]().next()).rejects.toThrow('Pi 会话创建失败')
      expect(releases).toBe(1)
      sessionCreationError = undefined
      const retried = adapter.query({ ...input, mcpServers: undefined })[Symbol.asyncIterator]()
      await retried.next()
      await retried.return?.()
    } finally { sessionCreationError = undefined; adapter.dispose() }
  })

  test('Given Pi 已取得 MCP 引用 When 工具列表读取失败 Then 释放引用且会话可重试', async () => {
    let releases = 0
    const manager = { listAllTools: async () => { throw new Error('MCP 工具列表读取失败') } } as unknown as import('../agent-runtime/mcp-client').McpClientManager
    const adapter = new PiAgentAdapter({ acquireClientManager: async () => ({ manager, release: () => { releases++ } }) })
    const input = { sessionId: 'pi-mcp-list-failure', prompt: '运行', agentRuntime: 'pi' as const, provider: 'deepseek' as const,
      apiKey: 'test-key', baseUrl: 'https://example.test', model: 'test-model', cwd: '/tmp', workspaceSlug: 'test',
      mcpServers: { test: { type: 'stdio' as const, command: 'mock', enabled: true } } }
    try {
      await expect(adapter.query(input)[Symbol.asyncIterator]().next()).rejects.toThrow('MCP 工具列表读取失败')
      expect(releases).toBe(1)
      const retried = adapter.query({ ...input, mcpServers: undefined })[Symbol.asyncIterator]()
      await retried.next()
      await retried.return?.()
    } finally { adapter.dispose() }
  })

  test('Given Pi 正在初始化 When 同 ID 再次启动 Then 拒绝并保留原运行', async () => {
    let releaseRegistration: (() => void) | undefined
    registrationGate = new Promise<void>(resolve => { releaseRegistration = resolve })
    registrationStarted = false
    const adapter = new PiAgentAdapter()
    const input = { sessionId: 's-pi-start-guard', prompt: '运行', agentRuntime: 'pi' as const, provider: 'deepseek' as const,
      apiKey: 'test-key', baseUrl: 'https://example.test', model: 'test-model', cwd: '/tmp' }
    const first = adapter.query(input)[Symbol.asyncIterator]()
    const firstDone = first.next()
    for (let i = 0; i < 100 && !registrationStarted; i++) await new Promise(resolve => setTimeout(resolve, 1))
    if (!registrationStarted) throw new Error('Pi 初始化未开始')
    const second = adapter.query(input)[Symbol.asyncIterator]()
    const rejected = await Promise.race([
      second.next().then(() => false, () => true),
      new Promise<boolean>(resolve => setTimeout(() => resolve(false), 30)),
    ])
    releaseRegistration?.()
    await firstDone
    await first.return?.()
    registrationGate = undefined
    adapter.dispose()
    expect(rejected).toBe(true)
  })

  test('Given Pi 初始化中被停止 When 初始化结束 Then 不发送 Provider 请求', async () => {
    let releaseRegistration: (() => void) | undefined
    registrationGate = new Promise<void>(resolve => { releaseRegistration = resolve })
    registrationStarted = false
    const promptCount = capturedPrompts.length
    const adapter = new PiAgentAdapter()
    const input = { sessionId: 's-pi-start-cancel', prompt: '运行', agentRuntime: 'pi' as const, provider: 'deepseek' as const,
      apiKey: 'test-key', baseUrl: 'https://example.test', model: 'test-model', cwd: '/tmp' }
    const first = adapter.query(input)[Symbol.asyncIterator]()
    const firstDone = first.next().catch(() => undefined)
    for (let i = 0; i < 100 && !registrationStarted; i++) await new Promise(resolve => setTimeout(resolve, 1))
    if (!registrationStarted) throw new Error('Pi 初始化未开始')
    adapter.abort(input.sessionId)
    await expect(adapter.query(input)[Symbol.asyncIterator]().next()).rejects.toThrow('Pi 会话已有活动运行')
    releaseRegistration?.()
    await firstDone
    await first.return?.()
    expect(capturedPrompts.length).toBe(promptCount)
    registrationGate = undefined
    adapter.dispose()
  })

  test('工作流在 Pi 实际注册表只保留允许的工具', async () => {
    const adapter = new PiAgentAdapter()
    for (const allowedTools of [[], ['Read']]) {
      capturedSessionOptions = undefined
      for await (const _message of adapter.query({
        sessionId: 's-workflow-' + allowedTools.length, prompt: '测试', agentRuntime: 'pi',
        provider: 'deepseek', apiKey: 'test-key', baseUrl: 'https://example.test', model: 'test-model', cwd: '/tmp',
        workflowCapabilityPolicy: { allowedTools },
      })) { /* 本地模拟 */ }
      expect(getCapturedSessionOptions()?.customTools?.map(tool => tool.name)).toEqual(allowedTools)
    }
    adapter.dispose()
  })

  test('Owner Pi执行只暴露用途白名单并注入边界说明', async () => {
    ownerToolNamesForTest = new Set(['SearchKnowledge', 'ReadKnowledgeSource'])
    capturedSessionOptions = undefined
    capturedSystemPromptOverride = undefined
    const adapter = new PiAgentAdapter()
    for await (const _message of adapter.query({
      sessionId: 's-owner-pi-tool-filter', prompt: '读取项目资料', agentRuntime: 'pi',
      provider: 'deepseek', apiKey: 'test-key', baseUrl: 'https://example.test', model: 'test-model', cwd: '/tmp',
    })) { /* mock Pi session不连接Provider */ }
    expect(getCapturedSessionOptions()?.customTools?.map(tool => tool.name).sort()).toEqual(['ReadKnowledgeSource', 'SearchKnowledge'])
    expect(getCapturedSystemPrompt()).toContain('没有Shell、普通Read、Grep、Glob、MCP或子代理')
    expect(getCapturedSystemPrompt()).not.toContain('- Bash:')
    expect(getCapturedSystemPrompt()).not.toContain('WebSearch 或 WebFetch')
    expect(getCapturedSystemPrompt()).not.toContain('WebBridgeNavigate')
    ownerToolNamesForTest = null
    adapter.dispose()
  })

  test('Owner Pi 命令仅在有只读资料权限时注册 Codemode', async () => {
    for (const extra of [[], ['Write'], ['Read']]) {
      ownerToolNamesForTest = new Set(['SearchKnowledge', 'ReadKnowledgeSource', ...extra])
      const adapter = new PiAgentAdapter()
      capturedSessionOptions = undefined
      try {
        for await (const _message of adapter.query({
          sessionId: 's-owner-pi-code', prompt: '汇总资料', agentRuntime: 'pi',
          provider: 'deepseek', apiKey: 'test-key', baseUrl: 'https://example.test', model: 'test-model', cwd: '/tmp',
          canUseTool: async () => ({ allowed: true }),
        })) { /* 使用离线会话 */ }
        const names = getCapturedSessionOptions()?.customTools?.map(tool => tool.name).sort()
        expect(names).toEqual(['SearchKnowledge', 'ReadKnowledgeSource', ...(extra.length ? extra : ['Codemode'])].sort())
      } finally {
        ownerToolNamesForTest = null
        adapter.dispose()
      }
    }
  })

  test('Owner工作区写入候选进入逐次权限回调', async () => {
    ownerToolNamesForTest = new Set(['SearchKnowledge', 'ReadKnowledgeSource', 'Write', 'Edit'])
    ownerWriteCandidateForTest = true
    let approvalCalls = 0
    capturedSessionOptions = undefined
    const adapter = new PiAgentAdapter()
    mockBeforePrompt = async () => {
      const write = getCapturedSessionOptions()?.customTools?.find(tool => tool.name === 'Write') as unknown as { execute: (id: string, input: Record<string, unknown>) => Promise<unknown> } | undefined
      if (!write) throw new Error('Owner Pi工具桥缺少Write候选')
      await write.execute('write-approval', { file_path: 'result.txt', content: '未获批准不得写入' })
    }
    try {
      for await (const _message of adapter.query({
        sessionId: 's-owner-pi-write-approval', prompt: '写入成果', agentRuntime: 'pi',
        provider: 'deepseek', apiKey: 'test-key', baseUrl: 'https://example.test', model: 'test-model', cwd: '/tmp',
        canUseTool: async () => { approvalCalls++; return { allowed: false, message: '等待人工审批' } },
      })) { /* mock Pi session不连接Provider */ }
      expect(approvalCalls).toBe(1)
    } finally { mockBeforePrompt = undefined }
    ownerToolNamesForTest = null
    ownerWriteCandidateForTest = false
    adapter.dispose()
  })

  test('Owner Pi命令禁用重试与压缩，未决用量阻断Pi工具桥', async () => {
    const project = boundaryStore.createProject({ title: 'Owner Pi 门禁', description: '' })
    const task = boundaryStore.createTask(project.id, { title: '受控执行', description: '' })
    const sessionId = 's-owner-pi-request-gate', executionId = 'owner-pi-request-gate', commandId = 'owner-pi-command-gate'
    boundaryStore.createAgentExecution({ id: executionId, projectId: project.id, entityType: 'task', entityId: task.id, agentId: 'pi-employee', sessionId, prompt: '受控执行', status: 'running' })
    const database = boundaryStore.getProjectDb()
    database.prepare('UPDATE agent_executions SET owner_command_id=? WHERE id=?').run(commandId, executionId)
    database.prepare(`INSERT INTO project_owner_execution_request_reservations
      (request_id, command_id, execution_id, session_id, request_evidence_id, price_evidence_id, reserved_cost_micros, settled_cost_micros, state, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 1, NULL, 'needs_reconcile', ?)`)
      .run('owner-pi-unknown-request', commandId, executionId, sessionId, 'a'.repeat(64), 'test-price-evidence', Date.now())
    promptEvents = []
    capturedSettings = undefined
    capturedSessionOptions = undefined
    const adapter = new PiAgentAdapter()
    mockBeforePrompt = async () => {
      const readTool = getCapturedSessionOptions()?.customTools?.find(tool => tool.name === 'Read')
      if (!readTool) throw new Error('Owner Pi工具桥缺少Read工具')
      const read = readTool as unknown as { execute(toolCallId: string, params: Record<string, unknown>, signal: AbortSignal): Promise<unknown> }
      await expect(read.execute('owner-pi-read', { path: 'should-not-run.txt' }, new AbortController().signal))
        .rejects.toThrow('Owner请求费用/用量尚未确认')
    }
    try {
      for await (const _message of adapter.query({
        sessionId, prompt: '受控执行', agentRuntime: 'pi', provider: 'zhipu', apiKey: 'fake',
        baseUrl: 'http://127.0.0.1:9/api/paas/v4', model: 'glm-5.3-flash', cwd: '/tmp',
        canUseTool: async () => ({ allowed: true }),
      })) { /* mock session不连接Provider */ }
    } finally { mockBeforePrompt = undefined }

    expect(getCapturedSettings()?.retry?.enabled).toBe(false)
    expect(getCapturedSettings()?.retry?.provider?.maxRetries).toBe(0)
    expect(getCapturedSettings()?.cacheWarming).toBe('off')
    expect(getCapturedSettings()?.compaction?.enabled).toBe(false)
  })

  test('Given Pi 会话正常结束 When 旧工具再次调用 Then 不进入权限流程', async () => {
    let approvalCalls = 0
    const adapter = new PiAgentAdapter()
    for await (const _message of adapter.query({
      sessionId: 's-pi-finished-tool', prompt: '完成', agentRuntime: 'pi', provider: 'deepseek',
      apiKey: 'test-key', baseUrl: 'https://example.test', model: 'test-model', cwd: '/tmp',
      canUseTool: async () => { approvalCalls++; return { allowed: true } },
    })) { /* mock Pi session不连接Provider */ }
    const read = getCapturedSessionOptions()?.customTools?.find(tool => tool.name === 'Read') as unknown as { execute(id: string, input: Record<string, unknown>, signal: AbortSignal): Promise<{ details?: { isError?: boolean } }> } | undefined
    if (!read) throw new Error('缺少 Read 工具')
    const result = await read.execute('finished', { file_path: 'not-used.txt' }, new AbortController().signal)
    expect(result.details?.isError).toBe(true)
    expect(approvalCalls).toBe(0)
    adapter.dispose()
  })

  test('given required channel fields are missing then query fails with a helpful error', async () => {
    const adapter = new PiAgentAdapter()

    await expect(async () => {
      for await (const _message of adapter.query({ sessionId: 's-pi', prompt: 'hello', agentRuntime: 'pi' })) {
        // 配置不完整，不应产出消息。
      }
    }).toThrow('Pi Runtime 需要 provider、apiKey、baseUrl、model、cwd')
  })

  test('abort and dispose are safe when no Pi session is active', () => {
    const adapter = new PiAgentAdapter()

    expect(() => adapter.abort('s-pi')).not.toThrow()
    expect(() => adapter.dispose()).not.toThrow()
  })

  const overflowEvent = {
    type: 'message_end',
    message: {
      role: 'assistant', content: [], model: 'test-model', timestamp: Date.now(),
      usage: { input: 0, output: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: 'error', errorMessage: '400: litellm.ContextWindowExceededError',
    },
  }

  async function sendDocuments(files: Record<string, string>, batches: MockPiEvent[][] = [], task = '分析') {
    capturedPrompts = []
    promptEvents = []
    promptEventBatches = batches
    const attachments = Object.entries(files).map(([filename, content]) => {
      const localPath = join(boundaryTestDir, filename)
      writeFileSync(localPath, content)
      // 故意低报文件大小，确保读取前以磁盘大小为准。
      return { id: filename, filename, localPath, size: 1, mediaType: 'text/plain' }
    })
    const refs = attachments.map(file => `- ${file.filename}: ${file.localPath}`).join('\n')
    const adapter = new PiAgentAdapter()
    const messages: SDKMessage[] = []
    try {
      for await (const message of adapter.query({
        sessionId: 's-pi-docs', agentRuntime: 'pi', provider: 'deepseek', model: 'test-model',
        baseUrl: 'https://example.test', apiKey: 'test-key', cwd: boundaryTestDir, attachments,
        prompt: `<attached_files>\n${refs}\n</attached_files>\n${task}`,
        canUseTool: async () => ({ allowed: true }),
      })) messages.push(message)
      return messages
    } finally {
      promptEventBatches = []
      adapter.dispose()
    }
  }

  test('Pi 保留大文件和数据集路径，仅内联小文档', async () => {
    await sendDocuments({
      'sample.jsonl': '{"data":42}\n'.repeat(442000), 'small.csv': 'tiny-data',
      'large.txt': 'large-content'.repeat(12000), 'note.md': 'note-content',
    })
    expect(capturedPrompts).toHaveLength(1)
    const text = capturedPrompts[0]!.text
    expect(text).toContain(join(boundaryTestDir, 'sample.jsonl'))
    expect(text).toContain('note-content')
    expect(text).not.toContain('tiny-data')
    expect(text).not.toContain('large-content')
    expect(text.length).toBeLessThan(1024)
  })

  test('Pi 附件使请求超预算时先改用路径，首次请求就不带正文', async () => {
    await sendDocuments({ 'note.md': '附件'.repeat(21000) }, [], '中'.repeat(134000))
    expect(capturedPrompts).toHaveLength(1)
    expect(capturedPrompts[0]!.text).toContain(join(boundaryTestDir, 'note.md'))
    expect(capturedPrompts[0]!.text).not.toContain('附件附件')
  })

  test('Pi 抛出超限异常时也仅用路径重试，重建的历史不含首次请求', async () => {
    promptErrors = [new Error('400: litellm.ContextWindowExceededError')]
    try {
      await sendDocuments({ 'note.md': 'note-content' })
      expect(capturedPrompts).toHaveLength(2)
      expect(capturedPrompts[1]!.text).not.toContain('note-content')
      expect(getCapturedPiSessionManager()?.messages).toHaveLength(1)
      expect(JSON.stringify(getCapturedPiSessionManager()?.messages)).not.toContain('note-content')
    } finally {
      promptErrors = []
    }
  })

  test('Pi 以错误消息返回超限时隐藏中间错误，仅用路径重试一次', async () => {
    const messages = await sendDocuments({ 'note.md': 'note-content' }, [[overflowEvent], []])
    expect(capturedPrompts).toHaveLength(2)
    expect(capturedPrompts[0]!.text).toContain('note-content')
    expect(capturedPrompts[1]!.text).not.toContain('note-content')
    expect(capturedPrompts[1]!.text).toContain(join(boundaryTestDir, 'note.md'))
    expect(messages.filter(item => item.type === 'assistant')).toHaveLength(0)
  })

  test('Pi 连续超限只报告最后一次失败', async () => {
    const messages = await sendDocuments({ 'note.md': 'note-content' }, [[overflowEvent], [overflowEvent]])
    expect(capturedPrompts).toHaveLength(2)
    expect(messages.filter(item => item.type === 'assistant')).toHaveLength(1)
  })

  test('Pi 已启动工具时不得因超限重放本轮', async () => {
    const messages = await sendDocuments({ 'note.md': 'note-content' }, [[
      { type: 'tool_execution_start', toolCallId: 'write-1', toolName: 'Write', args: {} }, overflowEvent,
    ]])
    expect(capturedPrompts).toHaveLength(1)
    expect(messages.some(item => item.type === 'assistant')).toBe(true)
  })

  test('Pi 用户正文自身超预算时不发起请求', async () => {
    await expect(sendDocuments({}, [], '中'.repeat(900000))).rejects.toThrow('超过可用预算')
    expect(capturedPrompts).toHaveLength(0)
  })

  test('Given Pi 回合因上下文超限失败 When 有历史可压 Then 压缩后重跑本回合', async () => {
    capturedPrompts = []
    promptEvents = []
    promptErrors = [new Error('maximum context length exceeded: 300000 tokens')]
    const events: AgentEvent[] = []
    const adapter = new PiAgentAdapter()
    // 历史必须足够大，否则压缩会因「可压缩早期内容过少」直接 noop。
    const history = makeLargeHistory('overflow')
    const currentUserMessage = {
      type: 'user',
      message: { content: [{ type: 'text', text: '继续' }] },
      parent_tool_use_id: null,
      uuid: 'overflow-current-user',
    } as unknown as SDKMessage
    piSessionHistory.set('s-pi-overflow-recovery', [...history, currentUserMessage])
    capturedPiSessionManager = undefined

    try {
      for await (const _message of adapter.query({
        sessionId: 's-pi-overflow-recovery',
        prompt: '继续',
        agentRuntime: 'pi',
        provider: 'deepseek',
        apiKey: 'test-key',
        baseUrl: 'https://example.test',
        model: 'test-model',
        cwd: '/tmp',
        historyMessages: history,
        currentUserMessage,
        canUseTool: async () => ({ allowed: true }),
        onAgentEvent: (event) => events.push(event),
      })) { /* 溢出后应压缩并重跑一次 */ }
    } finally {
      promptErrors = []
      promptEvents = []
    }

    // 首次失败 + 压缩后重跑成功 = 两次 prompt。
    expect(capturedPrompts).toHaveLength(2)
    expect(events.some((event) => event.type === 'compaction_status' && event.status === 'succeeded')).toBe(true)
    const currentTurnEntries = getCapturedPiSessionManager()?.messages.filter(message => {
      if (message.role !== 'user') return false
      if (message.content === '继续') return true
      if (!Array.isArray(message.content)) return false
      return message.content.some(block => typeof block === 'object' && block !== null && 'text' in block && block.text === '继续')
    })
    expect(currentTurnEntries).toHaveLength(1)
    piSessionHistory.delete('s-pi-overflow-recovery')
  })

  test('Given Pi 回合因上下文超限失败 When 已恢复过一次 Then 不再重复压缩', async () => {
    capturedPrompts = []
    promptEvents = []
    promptErrors = [
      new Error('maximum context length exceeded: 300000 tokens'),
      new Error('maximum context length exceeded: 300000 tokens'),
    ]
    const adapter = new PiAgentAdapter()
    const history = makeLargeHistory('overflow-twice')

    try {
      await expect(async () => {
        for await (const _message of adapter.query({
          sessionId: 's-pi-overflow-once',
          prompt: '继续',
          agentRuntime: 'pi',
          provider: 'deepseek',
          apiKey: 'test-key',
          baseUrl: 'https://example.test',
          model: 'test-model',
          cwd: '/tmp',
          historyMessages: history,
          canUseTool: async () => ({ allowed: true }),
        })) { /* 第二次溢出应向上抛出，不再递归压缩 */ }
      }).toThrow('maximum context length exceeded')
    } finally {
      promptErrors = []
      promptEvents = []
    }

    // 只允许一次恢复：两次 prompt（原始 + 恢复后的重跑）。
    expect(capturedPrompts).toHaveLength(2)
  })

  test('Given 有限费用门禁中的 Pi 回合超出上下文 When 失败 Then 不发起门禁外的摘要请求', async () => {
    capturedPrompts = []
    promptEvents = []
    promptErrors = [new Error('maximum context length exceeded: 300000 tokens')]
    const events: AgentEvent[] = []
    const adapter = new PiAgentAdapter()
    const history = makeLargeHistory('overflow-budget-gated')

    try {
      await expect(async () => {
        for await (const _message of adapter.query({
          sessionId: 's-pi-overflow-budget-gated',
          prompt: '继续',
          agentRuntime: 'pi',
          provider: 'deepseek',
          apiKey: 'test-key',
          baseUrl: 'https://example.test',
          model: 'test-model',
          cwd: '/tmp',
          historyMessages: history,
          runtimeBudgetLimitUsd: 0.5,
          canUseTool: async () => ({ allowed: true }),
          onAgentEvent: (event) => events.push(event),
        })) { /* 费用门禁不允许发出额外摘要请求 */ }
      }).toThrow('maximum context length exceeded')
    } finally {
      promptErrors = []
      promptEvents = []
    }

    expect(capturedPrompts).toHaveLength(1)
    expect(events.some(event => event.type === 'compaction_status')).toBe(false)
  })

  test('given the user requests compact when Pi handles the turn then compaction runs directly without prompting the model', async () => {
    capturedPrompts = []
    const events: AgentEvent[] = []
    const adapter = new PiAgentAdapter()

    for await (const _message of adapter.query({
      sessionId: 's-pi-manual-compact',
      prompt: '/compact',
      requestedOperation: 'compact',
      agentRuntime: 'pi',
      provider: 'deepseek',
      apiKey: 'test-key',
      baseUrl: 'https://example.test',
      model: 'test-model',
      cwd: '/tmp',
      canUseTool: async () => ({ allowed: true }),
      onAgentEvent: (event) => events.push(event),
    })) {
      // 手动压缩不应进入普通模型 prompt。
    }

    expect(capturedPrompts).toEqual([])
    expect(events).toEqual([
      { type: 'compaction_status', status: 'started' },
      { type: 'compaction_status', status: 'noop', message: '当前上下文较小，暂时无需压缩。' },
    ])
  })

  test('ChatGPT OAuth 订阅下手动 compact 给出兼容性提示且不初始化 Provider', async () => {
    capturedPrompts = []
    capturedSessionOptions = undefined
    const adapter = new PiAgentAdapter()

    await expect(async () => {
      for await (const _message of adapter.query({
        sessionId: 's-pi-codex-compact', prompt: '/compact', requestedOperation: 'compact', agentRuntime: 'pi',
        provider: 'openai-codex', apiKey: 'oauth-session-placeholder', baseUrl: '',
        model: 'gpt-5.5', cwd: '/tmp', channelId: 'codex-channel',
      })) { /* Codex OAuth 不得进入通用摘要 API 或 Pi session。 */ }
    }).toThrow('ChatGPT 订阅渠道暂不支持独立压缩')

    expect(capturedPrompts).toEqual([])
    expect(capturedSessionOptions).toBeUndefined()
  })

  test('Pi 有限费用模式下手动 compact 在 Provider/会话初始化前被拒绝', async () => {
    capturedPrompts = []
    const adapter = new PiAgentAdapter()
    await expect(async () => {
      for await (const _message of adapter.query({
        sessionId: 's-pi-compact-budget', prompt: '/compact', requestedOperation: 'compact', agentRuntime: 'pi',
        provider: 'deepseek', apiKey: 'test-key', baseUrl: 'https://example.test',
        model: 'test-model', cwd: '/tmp', runtimeBudgetLimitUsd: 0.5,
      })) { /* 费用模式不得进入模型 */ }
    }).toThrow('禁止未纳入请求门禁的压缩调用')
    expect(capturedPrompts).toEqual([])
  })

  test('given Pi starts a session when P0 tools are configured then Pi built-ins are disabled and only the Proma bridge is enabled', async () => {
    capturedSessionOptions = undefined
    capturedSettings = undefined
    capturedSystemPromptOverride = undefined
    promptGate = undefined
    promptEvents = []
    promptEventBatches = []
    promptCallCount = 0
    capturedPrompts = []
    const adapter = new PiAgentAdapter()

    for await (const _message of adapter.query({
      sessionId: 's-pi-bridge',
      prompt: '读取 README.md',
      agentRuntime: 'pi',
      provider: 'deepseek',
      apiKey: 'test-key',
      baseUrl: 'https://example.test',
      model: 'test-model',
      cwd: '/tmp',
      canUseTool: async () => ({ allowed: true }),
    })) {
      // mock session 不返回消息。
    }

    const sessionOptions = getCapturedSessionOptions()
    if (!sessionOptions) throw new Error('Pi session 未创建')
    expect(sessionOptions.noTools).toBe('builtin')
    expect(sessionOptions.customTools?.map((tool) => tool.name)).toEqual(expect.arrayContaining([
      'Read', 'Write', 'Edit', 'Grep', 'Bash', 'Codemode',
      'EnterPlanMode', 'ExitPlanMode', 'AskUserQuestion', 'Agent',
      'WebSearch', 'WebFetch',
      'RecallMemory', 'AddMemory',
      'WebBridgeSnapshot', 'ComputerUseScreenshot',
    ]))
    expect(sessionOptions.customTools?.some((tool) => tool.name === 'bash')).toBe(false)
    expect(sessionOptions.customTools?.some((tool) => tool.name === 'CompactContext')).toBe(false)
    expect(getCapturedSettings()?.compaction?.enabled).toBe(false)
    expect(getCapturedSettings()?.retry?.enabled).toBe(true)
    expect(getCapturedSettings()?.retry?.provider?.maxRetries).toBeUndefined()
    expect(getCapturedSettings()?.cacheWarming).toBe('streaming')
    expect(getCapturedSettings()?.images?.blockImages).toBe(false)
    expect(getCapturedSystemPrompt()).toContain('使用 WebSearch 或 WebFetch')
    expect(getCapturedSystemPrompt()).toContain('征求同意')
    expect(getCapturedSystemPrompt()).toContain('绝不能先调用 WebBridgeScreenshot')
  })

  test('有调用级预算时安装 Pi 请求/工具钩子并保留 coding-agent 原钩子；缺费阻断下一请求及工具', async () => {
    promptEvents = [{ type: 'message_end', message: {
      role: 'assistant', usage: { cost: { total: Number.NaN } }, stopReason: 'stop', content: [],
    } }]
    previousPrepareCalls = 0
    previousToolCalls = 0
    const adapter = new PiAgentAdapter()
    await expect(async () => {
      for await (const _message of adapter.query({
        sessionId: 's-pi-budget-hooks', prompt: '离线预算', agentRuntime: 'pi',
        provider: 'deepseek', apiKey: 'test-key', baseUrl: 'https://example.test',
        model: 'test-model', cwd: '/tmp', runtimeBudgetLimitUsd: 0.5, canUseTool: async () => ({ allowed: true }),
      })) { /* mock 不触发真实 Provider */ }
    }).toThrow('Pi 有限费用执行待对账')
    expect(getCapturedSessionOptions()?.customTools?.some(tool => tool.name === 'Codemode')).toBe(false)
    expect(capturedAgent?.prepareRequest).toBeDefined()
    expect(getCapturedSettings()?.retry?.enabled).toBe(false)
    expect(getCapturedSettings()?.retry?.provider?.maxRetries).toBe(0)
    expect(getCapturedSettings()?.cacheWarming).toBe('off')
    const request = { context: { messages: [] } }
    // query 已结束；从订阅事件观察到费用未知，预算快照必须拒绝后续请求。
    await expect(capturedAgent?.prepareRequest?.(request)).rejects.toThrow('费用门禁阻断')
    expect(previousPrepareCalls).toBe(0) // 已有阻断时不得先跑旧 hook
    expect(await capturedAgent?.beforeToolCall?.({ toolCall: { name: 'Write' } })).toMatchObject({ block: true, terminate: true })
    expect(previousToolCalls).toBe(0)
    promptEvents = []
  })

  test('有限费用请求体必须已有请求准入；无准入不能调用既有 payload 钩子', async () => {
    promptEvents = []
    previousPayloadCalls = 0
    mockBeforePrompt = async () => {
      await expect(capturedAgent?.onPayload?.({ model: 'test-model' }, {})).rejects.toThrow('Provider 请求体门禁阻断')
      expect(previousPayloadCalls).toBe(0)
    }
    try {
      const adapter = new PiAgentAdapter()
      await expect(async () => {
        for await (const _message of adapter.query({
          sessionId: 's-pi-payload-gate', prompt: '离线请求体', agentRuntime: 'pi',
          provider: 'deepseek', apiKey: 'test-key', baseUrl: 'https://example.test',
          model: 'test-model', cwd: '/tmp', runtimeBudgetLimitUsd: 0.5,
        })) { /* 离线 mock */ }
      }).toThrow('Provider 请求体没有有效的模型请求准入')
    } finally { mockBeforePrompt = undefined }
  })

  test('Pi 预算钩子拒绝没有请求准入的回执；不得把费用看似有效当作工具放行', async () => {
    promptEvents = [{ type: 'message_end', message: {
      role: 'assistant', usage: { cost: { total: 0.1 } }, stopReason: 'stop', content: [],
    } }]
    previousToolCalls = 0
    const adapter = new PiAgentAdapter()
    await expect(async () => {
      for await (const _message of adapter.query({
        sessionId: 's-pi-budget-allowed', prompt: '离线预算', agentRuntime: 'pi',
        provider: 'deepseek', apiKey: 'test-key', baseUrl: 'https://example.test',
        model: 'test-model', cwd: '/tmp', runtimeBudgetLimitUsd: 0.5,
      })) { /* mock 不触发真实 Provider */ }
    }).toThrow('Pi 有限费用执行待对账')
    // mock 不执行 SDK 的 prepareRequest；无准入的费用回执必须 fail-closed。
    expect(await capturedAgent?.beforeToolCall?.({ toolCall: { name: 'Read' } })).toMatchObject({ block: true })
    expect(previousToolCalls).toBe(0)
    promptEvents = []
  })

  test('Pi adapter 已准入请求但没有费用回执时，正常 resolve 仍不得报告完成', async () => {
    promptEvents = []
    mockBeforePrompt = async () => { await capturedAgent?.prepareRequest?.({ context: { messages: [] } }) }
    try {
      const adapter = new PiAgentAdapter()
      await expect(async () => {
        for await (const _message of adapter.query({
          sessionId: 's-pi-budget-no-receipt', prompt: '离线预算', agentRuntime: 'pi',
          provider: 'deepseek', apiKey: 'test-key', baseUrl: 'https://example.test',
          model: 'test-model', cwd: '/tmp', runtimeBudgetLimitUsd: 0.5,
        })) { /* mock 不触发真实 Provider */ }
      }).toThrow('模型请求没有 Runtime 费用回执')
    } finally { mockBeforePrompt = undefined }
  })

  test('Pi adapter 费用达到阈值后 prompt 虽正常 resolve，也不得向外报告完成', async () => {
    promptEvents = [{ type: 'message_end', message: {
      role: 'assistant', usage: { cost: { total: 0.5 } }, stopReason: 'stop', content: [],
    } }]
    mockBeforePrompt = async () => { await capturedAgent?.prepareRequest?.({ context: { messages: [] } }) }
    try {
      const adapter = new PiAgentAdapter()
      await expect(async () => {
        for await (const _message of adapter.query({
          sessionId: 's-pi-budget-at-limit', prompt: '离线预算', agentRuntime: 'pi',
          provider: 'deepseek', apiKey: 'test-key', baseUrl: 'https://example.test',
          model: 'test-model', cwd: '/tmp', runtimeBudgetLimitUsd: 0.5,
        })) { /* mock 不触发真实 Provider */ }
      }).toThrow('Pi 有限费用执行待对账')
    } finally { mockBeforePrompt = undefined; promptEvents = [] }
  })

  test('Pi adapter 按请求前准入计费且保留 coding-agent 原工具钩子', async () => {
    promptEvents = [{ type: 'message_end', message: {
      role: 'assistant', usage: { cost: { total: 0.1 } }, stopReason: 'stop', content: [],
    } }]
    previousPrepareCalls = 0
    previousPayloadCalls = 0
    previousToolCalls = 0
    mockBeforePrompt = async () => {
      await capturedAgent?.prepareRequest?.({ context: { messages: [] } })
      expect(await capturedAgent?.onPayload?.({ model: 'test-model' }, {})).toEqual({ model: 'test-model' })
    }
    mockAfterPrompt = async () => {
      expect(await capturedAgent?.beforeToolCall?.({ toolCall: { name: 'Read' } })).toBeUndefined()
    }
    try {
      const adapter = new PiAgentAdapter()
      for await (const _message of adapter.query({
        sessionId: 's-pi-budget-admitted', prompt: '离线预算', agentRuntime: 'pi',
        provider: 'deepseek', apiKey: 'test-key', baseUrl: 'https://example.test',
        model: 'test-model', cwd: '/tmp', runtimeBudgetLimitUsd: 0.5,
      })) { /* mock 不触发真实 Provider */ }
      expect(previousPrepareCalls).toBe(1)
      expect(previousPayloadCalls).toBe(1)
      expect(previousToolCalls).toBe(1)
    } finally { mockBeforePrompt = undefined; mockAfterPrompt = undefined; promptEvents = [] }
  })

  test('given a user uploads a JPEG when Pi sends the turn then the model receives the real image block', async () => {
    capturedPrompts = []
    const adapter = new PiAgentAdapter()
    const relayEnabled = spyOn(visionRelay, 'isVisionRelayConfigured').mockReturnValue(true)

    try {
      for await (const _message of adapter.query({
        sessionId: 's-pi-jpeg',
        prompt: '理解这幅图',
        agentRuntime: 'pi',
        provider: 'deepseek-openai',
        apiKey: 'test-key',
        baseUrl: 'https://api.deepseek.com',
        model: 'deepseek-v4-flash',
        cwd: '/tmp',
        attachments: [{
          id: 'jpeg-1',
          filename: 'photo.jpg',
          mediaType: 'image/jpeg',
          size: 3,
          localPath: '/tmp/photo.jpg',
        }],
      })) { /* mock session 不返回消息。 */ }
      expect(getCapturedSessionOptions()?.customTools?.some((tool) => tool.name === 'VisionRelay')).toBe(false)
      expect(getCapturedSettings()?.images?.blockImages).toBe(false)
    } finally {
      relayEnabled.mockRestore()
    }

    expect(capturedPrompts).toEqual([{
      text: '理解这幅图',
      options: {
        expandPromptTemplates: false,
        images: [{ type: 'image', data: 'AQID', mimeType: 'image/jpeg' }],
      },
    }])

    const sentPrompt = capturedPrompts[0]
    if (!sentPrompt) throw new Error('Pi 未生成 prompt')
    let finalPayload: Record<string, unknown> | undefined
    const model: Model<'openai-completions'> = {
      id: 'deepseek-v4-flash',
      name: 'deepseek-v4-flash',
      api: 'openai-completions',
      provider: 'custom',
      baseUrl: 'https://api.deepseek.com/v1',
      reasoning: true,
      input: ['text', 'image'],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 1_000_000,
      maxTokens: 64_000,
    }
    const context: Context = {
      messages: [{
        role: 'user',
        content: [
          { type: 'text', text: sentPrompt.text },
          ...(sentPrompt.options?.images ?? []),
        ],
        timestamp: 1,
      }],
    }
    const serialized = streamSimple(model, normalizeContext(context), {
      apiKey: 'test-key',
      onPayload: (payload) => {
        finalPayload = payload as Record<string, unknown>
        throw new Error('payload captured')
      },
    })
    await serialized.result()

    const apiMessages = finalPayload?.messages as Array<Record<string, unknown>> | undefined
    expect(apiMessages?.at(-1)?.content).toEqual([
      { type: 'text', text: '理解这幅图' },
      { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,AQID' } },
    ])
  })

  test('V4 Pro 用当前轮附件 ID 调用已启用的视觉渠道，主模型只接收文本', async () => {
    capturedPrompts = []
    const relayEnabled = spyOn(visionRelay, 'isVisionRelayConfigured').mockReturnValue(true)
    const inspect = spyOn(visionRelay, 'inspectImageWithVisionRelay').mockResolvedValue({
      ok: true,
      result: { status: 'ok', source: { filename: 'upload.png' }, result: { answer: '蓝色方块' }, safety: { untrustedSource: true } },
    })
    const attachment = { id: 'upload-1', filename: 'upload.png', localPath: '/tmp/upload.png', mediaType: 'image/png', size: 3 }
    mockBeforePrompt = async () => {
      const tools = getCapturedSessionOptions()?.customTools as Array<{
        name: string
        execute: (id: string, args: { attachmentId: string }) => Promise<unknown>
      }> | undefined
      const relay = tools?.find((tool) => tool.name === 'VisionRelay')
      if (!relay) throw new Error('缺少图片中转工具')
      expect(await relay.execute('foreign', { attachmentId: 'other-turn' })).toMatchObject({ details: { isError: true } })
      expect(await relay.execute('upload', { attachmentId: attachment.id })).toMatchObject({ details: { isError: false } })
    }
    try {
      const adapter = new PiAgentAdapter()
      for await (const _message of adapter.query({
        sessionId: 's-pi-text-image-relay', prompt: '图片是什么颜色？', agentRuntime: 'pi',
        provider: 'deepseek', apiKey: 'test-key', baseUrl: 'https://api.deepseek.com/anthropic',
        model: 'deepseek-v4-pro', cwd: '/tmp', attachments: [attachment],
      })) { /* mock session 不访问真实网络。 */ }
      expect(capturedPrompts[0]?.text).toContain('upload-1')
      expect(capturedPrompts[0]?.options?.images).toBeUndefined()
      expect(getCapturedSettings()?.images?.blockImages).toBe(true)
      expect(inspect).toHaveBeenCalledTimes(1)
      expect(inspect.mock.calls[0]?.[0]).toMatchObject({ attachment })
    } finally {
      mockBeforePrompt = undefined
      inspect.mockRestore()
      relayEnabled.mockRestore()
    }
  })

  test('given Pi emits completed messages before agent_end then messages are forwarded without waiting for final replay', async () => {
    promptEvents = [{
      type: 'message_end',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: '工具完成后的说明' }],
        usage: { input: 1, output: 2, totalTokens: 3, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        model: 'test-model',
        stopReason: 'stop',
      },
    }]
    const adapter = new PiAgentAdapter()
    const messages = []

    for await (const message of adapter.query({
      sessionId: 's-pi-stream',
      prompt: '完成工具后说明',
      agentRuntime: 'pi',
      provider: 'deepseek',
      apiKey: 'test-key',
      baseUrl: 'https://example.test',
      model: 'test-model',
      cwd: '/tmp',
      canUseTool: async () => ({ allowed: true }),
    })) {
      messages.push(message)
    }

    expect(messages).toHaveLength(1)
    expect(messages[0]).toMatchObject({
      type: 'assistant',
      message: { content: [{ type: 'text', text: '工具完成后的说明' }] },
    })
    promptEvents = []
  })

  test('given Pi completes a native tool loop then tool results and the final summary are forwarded from one prompt', async () => {
    promptCallCount = 0
    promptEventBatches = [[
      {
        type: 'message_end',
        message: {
          role: 'assistant', content: [{ type: 'toolCall', id: 'write-1', name: 'Write', arguments: { file_path: 'test.md', content: '内容' } }],
          usage: { input: 1, output: 2, totalTokens: 3, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
          model: 'test-model', stopReason: 'toolUse', timestamp: Date.now(),
        },
      }, {
        type: 'message_end',
        message: {
          role: 'toolResult', toolCallId: 'write-1', toolName: 'Write', isError: false,
          content: [{ type: 'text', text: '文件已写入' }], timestamp: Date.now(),
        },
      }, {
        type: 'message_end',
        message: {
          role: 'assistant', content: [{ type: 'text', text: '已完成，并已写入 test.md。' }],
          usage: { input: 2, output: 3, totalTokens: 5, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
          model: 'test-model', stopReason: 'stop', timestamp: Date.now(),
        },
      },
    ]]
    const adapter = new PiAgentAdapter()
    const messages = []

    for await (const message of adapter.query({
      sessionId: 's-pi-tool-continuation', prompt: '写入 test.md 后总结', agentRuntime: 'pi',
      provider: 'deepseek', apiKey: 'test-key', baseUrl: 'https://example.test', model: 'test-model', cwd: '/tmp',
      canUseTool: async () => ({ allowed: true }),
    })) {
      messages.push(message)
    }

    expect(promptCallCount).toBe(1)
    expect(messages).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'user' }),
      expect.objectContaining({ type: 'assistant', message: expect.objectContaining({ content: [{ type: 'text', text: '已完成，并已写入 test.md。' }] }) }),
    ]))
    promptEventBatches = []
  })

  test('given Pi streams an assistant message then it emits a partial snapshot before the final message', async () => {
    promptEvents = [
      {
        type: 'message_update',
        message: {
          role: 'assistant', content: [{ type: 'text', text: '正在总结' }],
          usage: { input: 1, output: 1, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
          model: 'test-model', stopReason: 'stop', timestamp: Date.now(),
        },
      },
      {
        type: 'message_end',
        message: {
          role: 'assistant', content: [{ type: 'text', text: '正在总结，操作完成。' }],
          usage: { input: 1, output: 2, totalTokens: 3, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
          model: 'test-model', stopReason: 'stop', timestamp: Date.now(),
        },
      },
    ]
    const adapter = new PiAgentAdapter()
    const messages: Array<Record<string, unknown>> = []

    for await (const message of adapter.query({
      sessionId: 's-pi-partial', prompt: '总结', agentRuntime: 'pi',
      provider: 'deepseek', apiKey: 'test-key', baseUrl: 'https://example.test', model: 'test-model', cwd: '/tmp',
      canUseTool: async () => ({ allowed: true }),
    })) {
      messages.push(message as Record<string, unknown>)
    }

    expect(messages.some((message) => message._partial === true)).toBe(true)
    expect(messages.some((message) => message.type === 'assistant' && message._partial !== true)).toBe(true)
    promptEvents = []
  })

  test('given Pi schedules a native retry then it hides the transient error and reports retry lifecycle', async () => {
    promptEvents = [
      {
        type: 'message_end',
        message: {
          role: 'assistant', content: [{ type: 'text', text: '暂态输出' }],
          usage: { input: 1, output: 1, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
          model: 'test-model', stopReason: 'error', errorMessage: '网络暂时中断', timestamp: Date.now(),
        },
      },
      { type: 'agent_end', messages: [], willRetry: true },
      { type: 'auto_retry_start', attempt: 1, maxAttempts: 2, delayMs: 1000, errorMessage: '网络暂时中断' },
      { type: 'auto_retry_end', success: true, attempt: 1 },
      {
        type: 'message_end',
        message: {
          role: 'assistant', content: [{ type: 'text', text: '重试成功后的总结' }],
          usage: { input: 2, output: 2, totalTokens: 4, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
          model: 'test-model', stopReason: 'stop', timestamp: Date.now(),
        },
      },
    ]
    const adapter = new PiAgentAdapter()
    const messages = []
    const events: Array<{ type: string }> = []

    for await (const message of adapter.query({
      sessionId: 's-pi-retry', prompt: '重试', agentRuntime: 'pi',
      provider: 'deepseek', apiKey: 'test-key', baseUrl: 'https://example.test', model: 'test-model', cwd: '/tmp',
      canUseTool: async () => ({ allowed: true }),
      onAgentEvent: (event) => events.push(event),
    })) {
      messages.push(message)
    }

    expect(messages).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ error: expect.anything() }),
    ]))
    expect(messages).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'assistant', message: expect.objectContaining({ content: [{ type: 'text', text: '重试成功后的总结' }] }) }),
    ]))
    expect(events.map((event) => event.type)).toEqual(['retrying', 'retry_cleared'])
    promptEvents = []
  })

  test('given Pi retries a disconnected prompt when the user uploaded a JPEG then the recovered turn does not inject the image twice', async () => {
    capturedPrompts = []
    promptErrors = [new Error('fetch failed: socket hang up')]
    promptEvents = []
    const adapter = new PiAgentAdapter()

    for await (const _message of adapter.query({
      sessionId: 's-pi-image-retry',
      prompt: '理解这幅图',
      agentRuntime: 'pi',
      provider: 'deepseek',
      apiKey: 'test-key',
      baseUrl: 'https://example.test',
      model: 'deepseek-v4-flash-vision-exp',
      cwd: '/tmp',
      attachments: [{
        id: 'jpeg-retry',
        filename: 'photo.jpg',
        mediaType: 'image/jpeg',
        size: 3,
        localPath: '/tmp/photo.jpg',
      }],
      canUseTool: async () => ({ allowed: true }),
    })) {
      // 首次断流后由同一 Pi session 恢复。
    }

    expect(capturedPrompts).toHaveLength(2)
    expect(capturedPrompts[0]?.options?.images).toEqual([
      { type: 'image', data: 'AQID', mimeType: 'image/jpeg' },
    ])
    expect(capturedPrompts[1]?.options?.images).toBeUndefined()
    promptErrors = []
  })

  test('有限费用模式下 prompt 断流不得由 adapter 再次调用 Pi；费用未知需人工对账', async () => {
    capturedPrompts = []
    promptErrors = [new Error('fetch failed: socket hang up')]
    promptEvents = []
    const adapter = new PiAgentAdapter()
    try {
      await expect(async () => {
        for await (const _message of adapter.query({
          sessionId: 's-pi-budget-retry', prompt: '离线断流', agentRuntime: 'pi',
          provider: 'deepseek', apiKey: 'test-key', baseUrl: 'https://example.test',
          model: 'test-model', cwd: '/tmp', runtimeBudgetLimitUsd: 0.5,
        })) { /* mock 不触发真实 Provider */ }
      }).toThrow('fetch failed')
      expect(capturedPrompts).toHaveLength(1)
    } finally { promptErrors = []; promptEvents = [] }
  })

  test('given native compaction ends without a result then it does not emit a false compact boundary', async () => {
    promptEvents = [
      { type: 'compaction_start', reason: 'threshold' },
      { type: 'compaction_end', reason: 'threshold', aborted: false, errorMessage: 'Auto-compaction failed' },
    ]
    const adapter = new PiAgentAdapter()
    const messages = []

    for await (const message of adapter.query({
      sessionId: 's-pi-compaction-failed', prompt: '继续', agentRuntime: 'pi',
      provider: 'deepseek', apiKey: 'test-key', baseUrl: 'https://example.test', model: 'test-model', cwd: '/tmp',
      canUseTool: async () => ({ allowed: true }),
    })) {
      messages.push(message)
    }

    expect(messages).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'system', subtype: 'compact_boundary' }),
    ]))
    promptEvents = []
  })

  test('Given Pi 会话被直接停止 When 旧工具带未取消的 signal 调用 Then 不进入权限流程', async () => {
    let resolvePrompt: (() => void) | undefined
    promptGate = new Promise<void>((resolve) => { resolvePrompt = resolve })
    sessionActivated = false
    capturedSessionOptions = undefined
    let approvals = 0
    const adapter = new PiAgentAdapter()
    const iterator = adapter.query({
      sessionId: 's-pi-direct-abort-tools', prompt: '等待取消', agentRuntime: 'pi',
      provider: 'deepseek', apiKey: 'test-key', baseUrl: 'https://example.test', model: 'test-model', cwd: '/tmp',
      canUseTool: async () => { approvals += 1; return { allowed: true } },
    })[Symbol.asyncIterator]()
    const nextMessage = iterator.next()
    try {
      for (let attempt = 0; attempt < 20 && !sessionActivated; attempt += 1) await Promise.resolve()
      if (!sessionActivated) throw new Error('Pi session 未进入活动状态')
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
      const read = getCapturedSessionOptions()?.customTools?.find((tool) => tool.name === 'Read') as unknown as { execute(id: string, input: Record<string, unknown>, signal: AbortSignal): Promise<{ details?: { isError?: boolean } }> } | undefined
      if (!read) throw new Error('缺少 Read 工具')
      adapter.abort('s-pi-direct-abort-tools')
      const result = await read.execute('test', { file_path: 'not-used.txt' }, new AbortController().signal)
      expect(result.details?.isError).toBe(true)
      expect(approvals).toBe(0)
    } finally {
      resolvePrompt?.()
      await nextMessage
      promptGate = undefined
      adapter.dispose()
    }
  })

  test('Given Pi 会话正在运行 When 同 ID 再次启动 Then 原会话仍可停止', async () => {
    let releasePrompt: (() => void) | undefined
    promptGate = new Promise<void>(resolve => { releasePrompt = resolve })
    sessionActivated = false
    abortCallCount = 0
    const adapter = new PiAgentAdapter()
    const input = { sessionId: 's-pi-active-guard', prompt: '运行', agentRuntime: 'pi' as const, provider: 'deepseek' as const,
      apiKey: 'test-key', baseUrl: 'https://example.test', model: 'test-model', cwd: '/tmp' }
    const first = adapter.query(input)[Symbol.asyncIterator]()
    const firstDone = first.next()
    for (let i = 0; i < 100 && !sessionActivated; i++) await new Promise(resolve => setTimeout(resolve, 1))
    if (!sessionActivated) throw new Error('Pi 会话未启动')
    await expect(adapter.query(input)[Symbol.asyncIterator]().next()).rejects.toThrow('Pi 会话已有活动运行')
    adapter.abort(input.sessionId)
    expect(abortCallCount).toBe(1)
    releasePrompt?.()
    await firstDone
    await first.return?.()
    promptGate = undefined
    adapter.dispose()
  })

  test('Given Pi 旧会话停止后同 ID 新会话启动 When 旧会话随后退出 Then 新会话仍可停止', async () => {
    let releaseFirst: (() => void) | undefined
    let releaseSecond: (() => void) | undefined
    promptGate = new Promise<void>(resolve => { releaseFirst = resolve })
    sessionActivated = false
    abortCallCount = 0
    const adapter = new PiAgentAdapter()
    const oldCaller = new AbortController()
    const input = { sessionId: 's-pi-restart', prompt: '运行', agentRuntime: 'pi' as const, provider: 'deepseek' as const,
      apiKey: 'test-key', baseUrl: 'https://example.test', model: 'test-model', cwd: '/tmp' }
    const first = adapter.query({ ...input, abortSignal: oldCaller.signal })[Symbol.asyncIterator]()
    const firstDone = first.next()
    for (let i = 0; i < 100 && !sessionActivated; i++) await new Promise(resolve => setTimeout(resolve, 1))
    if (!sessionActivated) throw new Error('首个 Pi 会话未启动')
    await new Promise(resolve => setTimeout(resolve, 0))
    adapter.abort(input.sessionId)
    promptGate = new Promise<void>(resolve => { releaseSecond = resolve })
    sessionActivated = false
    const second = adapter.query(input)[Symbol.asyncIterator]()
    const secondDone = second.next()
    for (let i = 0; i < 100 && !sessionActivated; i++) await new Promise(resolve => setTimeout(resolve, 1))
    if (!sessionActivated) throw new Error('第二个 Pi 会话未启动')
    await new Promise(resolve => setTimeout(resolve, 0))
    oldCaller.abort()
    expect(abortCallCount).toBe(1)
    releaseFirst?.()
    await firstDone
    await first.return?.()
    adapter.abort(input.sessionId)
    expect(abortCallCount).toBe(2)
    releaseSecond?.()
    await secondDone
    await second.return?.()
    promptGate = undefined
    adapter.dispose()
  })

  test('given an active Pi turn when it is cancelled then the Pi session is released', async () => {
    let resolvePrompt: (() => void) | undefined
    promptGate = new Promise<void>((resolve) => { resolvePrompt = resolve })
    abortCallCount = 0
    disposeCallCount = 0
    sessionActivated = false
    const adapter = new PiAgentAdapter()
    const iterator = adapter.query({
      sessionId: 's-pi-cancel',
      prompt: '等待取消',
      agentRuntime: 'pi',
      provider: 'deepseek',
      apiKey: 'test-key',
      baseUrl: 'https://example.test',
      model: 'test-model',
      cwd: '/tmp',
      canUseTool: async () => ({ allowed: true }),
    })[Symbol.asyncIterator]()
    const nextMessage = iterator.next()
    for (let attempt = 0; attempt < 10 && !sessionActivated; attempt += 1) {
      await Promise.resolve()
    }
    if (!sessionActivated) throw new Error('Pi session 未进入活动状态')
    await new Promise<void>((resolve) => setTimeout(resolve, 0))

    adapter.abort('s-pi-cancel')
    resolvePrompt?.()
    await nextMessage
    adapter.abort('s-pi-cancel')

    expect(abortCallCount).toBe(1)
    expect(disposeCallCount).toBe(1)
    promptGate = undefined
  })
})
