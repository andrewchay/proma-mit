import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildElectronMock } from '../testing/electron-mock'
import { closeProjectDb, createAgentExecution, createProject, createTask, initProjectDb } from '../project-sqlite-store'
import type { LanguageModelUsage } from 'ai'
import type { AgentEvent, SDKMessage } from '@gravitas/shared'
import type { RuntimeMcpService } from '../agent-runtime/runtime-mcp-service'
import type { McpClientManager } from '../agent-runtime/mcp-client'

interface CapturedStreamTextInput {
  model: unknown
  system: string
  messages: Array<{ role: string; content: unknown }>
  tools: Record<string, {
    execute?: (input: Record<string, unknown>, options: { toolCallId: string; messages: unknown[]; abortSignal?: AbortSignal; context: Record<string, never> }) => Promise<unknown>
  }>
  stopWhen: unknown
  abortSignal?: AbortSignal
}

let capturedInputs: CapturedStreamTextInput[] = []
let streamTextMode: 'text' | 'streamed-text' | 'stream-error-after-text' | 'write-tool' | 'queued-text' | 'held-text' = 'text'
let _releaseQueuedStream: (() => void) | undefined
let releaseHeldStreams: Array<() => void> = []


function usage(): LanguageModelUsage {
  return {
    inputTokens: 10,
    inputTokenDetails: { noCacheTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0 },
    outputTokens: 4,
    outputTokenDetails: { textTokens: 4, reasoningTokens: 0 },
    totalTokens: 14,
  }
}

mock.module('electron', () => buildElectronMock())

mock.module('../attachment-service', () => ({
  isImageAttachment: (mediaType: string) => mediaType.startsWith('image/'),
  saveAttachment: () => ({
    id: 'attachment-1',
    name: 'mock.txt',
    mediaType: 'text/plain',
    size: 4,
    localPath: '/tmp/mock.txt',
    createdAt: Date.now(),
  }),
  readAttachmentAsBase64: () => 'AQID',
  deleteAttachment: () => {},
  deleteConversationAttachments: () => {},
}))

mock.module('../document-parser', () => ({
  isDocumentAttachment: (mediaType: string) => mediaType === 'text/plain',
  extractTextFromAttachment: async (localPath: string) => `文档内容：${localPath}`,
}))

mock.module('@gravitas/core/providers/ai-sdk-bridge', () => ({
  AISDKStreamStepAccumulator: class MockAISDKStreamStepAccumulator {
    private text = ''

    consume(part: { type: string; text?: string; finishReason?: string }): Array<{
      text: string
      toolCalls: never[]
      toolResults: never[]
      finishReason: string
    }> {
      if (part.type === 'text-delta') {
        this.text += part.text ?? ''
        return []
      }
      if (part.type === 'finish-step') {
        return [{
          text: this.text,
          toolCalls: [],
          toolResults: [],
          finishReason: part.finishReason ?? 'stop',
        }]
      }
      return []
    }
  },
  createAgentAISDKModel: (input: Record<string, unknown>) => ({
    provider: 'mock-ai-sdk',
    input,
  }),
}))

mock.module('ai', () => ({
    Output: { json: () => ({ type: 'json' }) },
  isStepCount: (count: number) => ({ type: 'step-count', count }),
  jsonSchema: (schema: unknown) => schema,
  tool: (definition: unknown) => definition,
  streamText: (input: CapturedStreamTextInput) => {
    capturedInputs.push(input)
    const stream = (async function* () {
      if (streamTextMode === 'held-text') {
        await new Promise<void>((resolve) => { releaseHeldStreams.push(resolve) })
        yield { type: 'text-delta', id: 'held', text: '回复' }
        yield { type: 'finish-step', finishReason: 'stop', rawFinishReason: 'stop', usage: usage() }
      }
      if (streamTextMode === 'queued-text') {
        if (capturedInputs.length === 1) {
          await new Promise<void>((resolve, reject) => {
            _releaseQueuedStream = resolve
            input.abortSignal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
          })
        }
        yield { type: 'text-delta', id: `text-${capturedInputs.length}`, text: `AI SDK 第 ${capturedInputs.length} 轮回复` }
        yield { type: 'finish-step', finishReason: 'stop', rawFinishReason: 'stop', usage: usage() }
      }
      if (streamTextMode === 'streamed-text') {
        yield { type: 'text-delta', id: 'text-1', text: 'AI SDK 流式回复' }
        yield { type: 'finish-step', finishReason: 'stop', rawFinishReason: 'stop', usage: usage() }
      }
      if (streamTextMode === 'stream-error-after-text') {
        yield { type: 'text-delta', id: 'text-1', text: '半截回复' }
        throw new Error('fetch failed: socket hang up')
      }
      if (streamTextMode === 'write-tool') {
        const output = await input.tools.Write?.execute?.(
          { file_path: 'note.txt', content: 'new' },
          { toolCallId: 'tc-write', messages: [], abortSignal: input.abortSignal, context: {} },
        )
        yield { type: 'tool-result', output }
      }
    })()

    const steps = (async () => {
      if (streamTextMode === 'write-tool') {
        const output = await input.tools.Write?.execute?.(
          { file_path: 'note.txt', content: 'new' },
          { toolCallId: 'tc-write', messages: [], abortSignal: input.abortSignal, context: {} },
        )
        return [{
          text: '',
          reasoningText: undefined,
          toolCalls: [{
            toolCallId: 'tc-write',
            toolName: 'Write',
            input: { file_path: 'note.txt', content: 'new' },
          }],
          toolResults: [{
            toolCallId: 'tc-write',
            toolName: 'Write',
            input: { file_path: 'note.txt', content: 'new' },
            output,
          }],
          finishReason: 'tool-calls',
          usage: usage(),
        }]
      }
      return [{
        text: 'AI SDK 回复',
        reasoningText: undefined,
        toolCalls: [],
        toolResults: [],
        finishReason: 'stop',
        usage: usage(),
      }]
    })()

    return {
      stream,
      get steps() {
        if (streamTextMode === 'streamed-text') {
          throw new Error('streamed step path should not await result.steps')
        }
        return steps
      },
      usage: Promise.resolve(usage()),
    }
  },
}))

const { AISDKAgentAdapter } = await import('./ai-sdk-agent-adapter')

// 会话反查 Pilot 归属需读项目库；库不可用按 fail-closed 处理，测试环境补临时库。
const projectDbDir = mkdtempSync(join(tmpdir(), 'ai-sdk-adapter-'))
const previousConfigDir = process.env.PROMA_TEST_CONFIG_DIR

describe('AISDKAgentAdapter', () => {
  beforeAll(async () => {
    process.env.PROMA_TEST_CONFIG_DIR = projectDbDir
    await initProjectDb()
  })
  afterAll(() => {
    closeProjectDb()
    if (previousConfigDir === undefined) delete process.env.PROMA_TEST_CONFIG_DIR
    else process.env.PROMA_TEST_CONFIG_DIR = previousConfigDir
    rmSync(projectDbDir, { recursive: true, force: true })
  })
  beforeEach(() => {
    capturedInputs = []
    streamTextMode = 'text'
    _releaseQueuedStream = undefined
    releaseHeldStreams = []
  })

  test('Given AI SDK 等待模型信息 When 同会话并发和登记前取消 Then 首次不发请求且允许新运行', async () => {
    const adapter = new AISDKAgentAdapter()
    const input = { sessionId: 'pending-ai', prompt: 'hi', provider: 'openai' as const,
      apiKey: 'test', baseUrl: 'https://example.invalid/v1', model: 'gpt-test', cwd: '/tmp' }
    const first = adapter.query(input)[Symbol.asyncIterator]().next()
    const second = adapter.query(input)[Symbol.asyncIterator]().next()
    adapter.abort(input.sessionId)
    const results = await Promise.allSettled([first, second])
    expect(results.map(r => r.status)).toEqual(['rejected', 'rejected'])
    expect(results[0]?.status === 'rejected' && results[0].reason.name).toBe('AbortError')
    expect(results[1]?.status === 'rejected' && results[1].reason.message).toContain('已有活动运行')
    expect(capturedInputs).toHaveLength(0)
    for await (const _message of adapter.query(input)) { /* 离线替身 */ }
    expect(capturedInputs).toHaveLength(1)
  })

  test('缺少必要渠道字段时返回清晰错误', async () => {
    const adapter = new AISDKAgentAdapter()

    await expect(async () => {
      for await (const _message of adapter.query({ sessionId: 's-ai', prompt: 'hi', agentRuntime: 'ai-sdk' })) {
        // 配置不完整，不应产出消息。
      }
    }).toThrow('AI SDK Runtime 需要 provider、apiKey、baseUrl、model、cwd')
  })

  test('Given AI SDK 会话正常结束 When 旧工具被调用 Then 拒绝派发', async () => {
    const adapter = new AISDKAgentAdapter()
    let approvals = 0
    for await (const _message of adapter.query({
      sessionId: 's-ai-finished-tool', prompt: '完成', agentRuntime: 'ai-sdk', provider: 'openai',
      apiKey: 'key', baseUrl: 'https://api.openai.com/v1', model: 'gpt-test', cwd: '/tmp',
      canUseTool: async () => { approvals++; return { allowed: true } },
    })) { /* mock Provider 不连接网络 */ }
    const read = capturedInputs[0]?.tools.Read?.execute
    if (!read) throw new Error('缺少 Read 工具')
    const result = await read({ file_path: 'not-used.txt' }, { toolCallId: 'late', messages: [], context: {} })
    expect(result).toMatchObject({ isError: true })
    expect(approvals).toBe(0)
    adapter.dispose()
  })

  test('Given AI SDK 会话正在运行 When 同 ID 再次启动 Then 拒绝并保留原运行', async () => {
    streamTextMode = 'held-text'
    const adapter = new AISDKAgentAdapter()
    const input = { sessionId: 's-ai-concurrent', prompt: '运行', agentRuntime: 'ai-sdk' as const, provider: 'openai' as const,
      apiKey: 'key', baseUrl: 'https://api.openai.com/v1', model: 'gpt-test', cwd: '/tmp' }
    const first = adapter.query(input)[Symbol.asyncIterator]()
    const firstDone = first.next()
    for (let i = 0; i < 100 && releaseHeldStreams.length < 1; i++) await new Promise(resolve => setTimeout(resolve, 1))
    if (!releaseHeldStreams[0]) throw new Error('首个会话未启动')
    const second = adapter.query(input)[Symbol.asyncIterator]()
    const rejected = await Promise.race([
      second.next().then(() => false, () => true),
      new Promise<boolean>(resolve => setTimeout(() => resolve(false), 30)),
    ])
    adapter.abort(input.sessionId)
    const originalAborted = capturedInputs[0]?.abortSignal?.aborted
    for (const release of releaseHeldStreams) release()
    await firstDone
    await first.return?.()
    adapter.dispose()
    expect(rejected).toBe(true)
    expect(originalAborted).toBe(true)
  })

  test('Given 旧会话停止后同 ID 新会话启动 When 旧会话随后退出 Then 新会话仍可停止', async () => {
    streamTextMode = 'held-text'
    const adapter = new AISDKAgentAdapter()
    const input = { sessionId: 's-ai-restart', prompt: '运行', agentRuntime: 'ai-sdk' as const, provider: 'openai' as const,
      apiKey: 'key', baseUrl: 'https://api.openai.com/v1', model: 'gpt-test', cwd: '/tmp' }
    const first = adapter.query(input)[Symbol.asyncIterator]()
    const firstDone = first.next()
    for (let i = 0; i < 100 && releaseHeldStreams.length < 1; i++) await new Promise(resolve => setTimeout(resolve, 1))
    if (!releaseHeldStreams[0]) throw new Error('首个会话未启动')
    adapter.abort(input.sessionId)
    const second = adapter.query(input)[Symbol.asyncIterator]()
    const secondDone = second.next()
    for (let i = 0; i < 100 && releaseHeldStreams.length < 2; i++) await new Promise(resolve => setTimeout(resolve, 1))
    if (!releaseHeldStreams[1]) throw new Error('第二个会话未启动')
    releaseHeldStreams[0]()
    await firstDone
    await first.return?.()
    adapter.abort(input.sessionId)
    expect(capturedInputs[1]?.abortSignal?.aborted).toBe(true)
    releaseHeldStreams[1]()
    await secondDone
    await second.return?.()
    adapter.dispose()
  })

  test('手动压缩命令由 Runtime 直接处理，不发送给模型', async () => {
    const adapter = new AISDKAgentAdapter()
    const events: AgentEvent[] = []

    for await (const _message of adapter.query({
      sessionId: 's-ai-manual-compact',
      prompt: '/compact',
      requestedOperation: 'compact',
      agentRuntime: 'ai-sdk',
      provider: 'openai',
      apiKey: 'test-key',
      baseUrl: 'https://example.test',
      model: 'gpt-test',
      cwd: '/tmp',
      onAgentEvent: (event) => events.push(event),
    })) {
      // 手动压缩不应进入普通模型流。
    }

    expect(capturedInputs).toEqual([])
    expect(events).toEqual([
      { type: 'compaction_status', status: 'started' },
      { type: 'compaction_status', status: 'noop', message: '当前上下文较小，暂时无需压缩。' },
    ])
  })

  test('OpenAI-compatible provider 会通过 AI SDK 生成消息', async () => {
    const adapter = new AISDKAgentAdapter()
    const messages: SDKMessage[] = []

    for await (const message of adapter.query({
      sessionId: 's-ai',
      prompt: 'hello',
      agentRuntime: 'ai-sdk',
      provider: 'openai',
      apiKey: 'key',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-test',
      cwd: '/tmp',
    })) {
      messages.push(message)
    }

    expect(capturedInputs).toHaveLength(1)
    expect(capturedInputs[0]?.messages.at(-1)).toEqual({ role: 'user', content: 'hello' })
    expect(messages.map((message) => message.type)).toEqual(['assistant', 'result'])
  })

  test('Given Pilot 受控执行 When 发起 turn Then 模型注入受控 fetch 与输出上限；普通会话不注入', async () => {
    const project = createProject({ title: 'Pilot 接线', description: '' })
    const task = createTask(project.id, { title: '任务', description: '', workspaceId: 'workspace-a',
      assignee: { userId: 'agent-executor', displayName: '执行员工' } })
    const pilotSessionId = `pilot-session-${project.id}`
    createAgentExecution({ id: `pilot-exec-${project.id}`, projectId: project.id, entityType: 'task',
      entityId: task.id, agentId: 'executor', sessionId: pilotSessionId, prompt: '执行',
      status: 'running', pilotCommandId: `cmd-${project.id}` })

    const adapter = new AISDKAgentAdapter()
    for await (const _message of adapter.query({
      sessionId: pilotSessionId,
      prompt: 'hello',
      agentRuntime: 'ai-sdk',
      provider: 'openai',
      apiKey: 'key',
      baseUrl: 'https://api.openai.com/v1',
      model: 'glm-5.3-flash',
      cwd: '/tmp',
    })) {
      // 消费迭代器即可。
    }
    const pilotModelInput = (capturedInputs[0]?.model as { input?: { fetch?: unknown; modelId?: string } } | undefined)?.input
    expect(typeof pilotModelInput?.fetch).toBe('function')
    expect(pilotModelInput?.modelId).toBe('glm-5.3-flash')
    expect((capturedInputs[0] as unknown as { maxOutputTokens?: number }).maxOutputTokens).toBe(131_072)

    const plainSessionId = `plain-session-${project.id}`
    for await (const _message of adapter.query({
      sessionId: plainSessionId,
      prompt: 'hello',
      agentRuntime: 'ai-sdk',
      provider: 'openai',
      apiKey: 'key',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-test',
      cwd: '/tmp',
    })) {
      // 消费迭代器即可。
    }
    const plainModelInput = (capturedInputs[1]?.model as { input?: { fetch?: unknown } } | undefined)?.input
    // 普通会话也持有负向用途出口，但不因此获得Pilot/controlled许可。
    expect(typeof plainModelInput?.fetch).toBe('function')
    expect((capturedInputs[1] as unknown as { maxOutputTokens?: number }).maxOutputTokens).toBeUndefined()
  })

  test('given a user uploads a JPEG when AI SDK sends the turn then the model receives the real image block', async () => {    const adapter = new AISDKAgentAdapter()

    for await (const _message of adapter.query({
      sessionId: 's-ai-jpeg',
      prompt: '理解这幅图',
      agentRuntime: 'ai-sdk',
      provider: 'custom',
      apiKey: 'key',
      baseUrl: 'https://api.deepseek.com',
      model: 'deepseek-v4-flash-vision-exp',
      cwd: '/tmp',
      attachments: [{
        id: 'jpeg-1',
        filename: 'photo.jpg',
        mediaType: 'image/jpeg',
        size: 3,
        localPath: '/tmp/photo.jpg',
      }],
    })) {
      // 消费完整迭代器，捕获最终 streamText 请求。
    }

    expect(capturedInputs[0]?.messages.at(-1)).toEqual({
      role: 'user',
      content: [
        { type: 'text', text: '理解这幅图' },
        {
          type: 'file',
          data: { type: 'data', data: new Uint8Array([1, 2, 3]) },
          mediaType: 'image/jpeg',
        },
      ],
    })
  })

  test('工作流空授权不注册 AI SDK 工具或连接 MCP', async () => {
    const acquireClientManager = mock(async () => { throw new Error('不应连接 MCP') })
    const adapter = new AISDKAgentAdapter({ acquireClientManager })
    for await (const _message of adapter.query({
      sessionId: 'snapshot-turn', prompt: '核对当前页', agentRuntime: 'ai-sdk',
      provider: 'openai', apiKey: 'key', baseUrl: 'https://api.openai.com/v1', model: 'gpt-test',
      cwd: '/tmp', workspaceSlug: 'workspace-a', workflowCapabilityPolicy: { allowedTools: [] }, permissionMode: 'safe',
      extraTools: [{ name: 'collaboration', description: '协作', parameters: {}, execute: async () => 'unused' }],
      mcpServers: { fs: { type: 'stdio', enabled: true, command: 'node', args: [] } },
    })) { /* 消费本轮模拟响应 */ }
    expect(capturedInputs).toHaveLength(1)
    expect(Object.keys(capturedInputs[0]?.tools ?? {})).toEqual([])
    expect(acquireClientManager).not.toHaveBeenCalled()
    adapter.dispose()
  })

  test('当前页只读提问不会注册核心工具、协作工具或连接 MCP', async () => {
    const acquireClientManager = mock(async () => { throw new Error('不应连接 MCP') })
    const adapter = new AISDKAgentAdapter({ acquireClientManager })
    for await (const _message of adapter.query({
      sessionId: 'snapshot-turn', prompt: '核对当前页', agentRuntime: 'ai-sdk',
      provider: 'openai', apiKey: 'key', baseUrl: 'https://api.openai.com/v1', model: 'gpt-test',
      cwd: '/tmp', workspaceSlug: 'workspace-a', disableTools: true, permissionMode: 'safe',
      extraTools: [{ name: 'collaboration', description: '协作', parameters: {}, execute: async () => 'unused' }],
      mcpServers: { fs: { type: 'stdio', enabled: true, command: 'node', args: [] } },
    })) { /* 消费本轮模拟响应 */ }
    expect(capturedInputs).toHaveLength(1)
    expect(Object.keys(capturedInputs[0]?.tools ?? {})).toEqual([])
    expect(acquireClientManager).not.toHaveBeenCalled()
    adapter.dispose()
  })

  test('配置 MCP 时通过 runtime MCP service 加载工具并在结束后释放', async () => {
    const release = mock(() => {})
    const listAllTools = mock(async () => [{
      name: 'mcp__fs__read_file',
      description: '读取文件',
      parameters: { type: 'object', properties: {} },
      execute: async () => ({ content: 'ok' }),
    }])
    const mcpService: RuntimeMcpService = {
      acquireClientManager: mock(async () => ({
        manager: { listAllTools } as unknown as McpClientManager,
        release,
      })),
    }
    const adapter = new AISDKAgentAdapter(mcpService)

    for await (const _message of adapter.query({
      sessionId: 's-mcp',
      prompt: 'hello',
      agentRuntime: 'ai-sdk',
      provider: 'openai',
      apiKey: 'key',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-test',
      cwd: '/tmp',
      workspaceSlug: 'workspace-a',
      mcpServers: { fs: { type: 'stdio', enabled: true, command: 'node', args: [] } },
    })) {
      // 消费完整迭代器，确保 finally 释放 MCP lease。
    }

    expect(mcpService.acquireClientManager).toHaveBeenCalledTimes(1)
    expect(listAllTools).toHaveBeenCalledTimes(1)
    expect(Object.keys(capturedInputs[0]?.tools ?? {})).toContain('mcp__fs__read_file')
    expect(release).toHaveBeenCalledTimes(1)
  })

  test('Anthropic provider 会通过 AI SDK 生成消息', async () => {
    const adapter = new AISDKAgentAdapter()
    const messages: SDKMessage[] = []

    for await (const message of adapter.query({
      sessionId: 's-anthropic',
      prompt: 'hello',
      agentRuntime: 'ai-sdk',
      provider: 'anthropic',
      apiKey: 'key',
      baseUrl: 'https://api.anthropic.com',
      model: 'claude-test',
      cwd: '/tmp',
    })) {
      messages.push(message)
    }

    expect(capturedInputs).toHaveLength(1)
    expect(JSON.stringify(capturedInputs[0]?.model)).toContain('anthropic-messages')
    expect(messages.map((message) => message.type)).toEqual(['assistant', 'result'])
  })

  test('Google provider 会通过 AI SDK 生成消息', async () => {
    const adapter = new AISDKAgentAdapter()
    const messages: SDKMessage[] = []

    for await (const message of adapter.query({
      sessionId: 's-google',
      prompt: 'hello',
      agentRuntime: 'ai-sdk',
      provider: 'google',
      apiKey: 'key',
      baseUrl: 'https://generativelanguage.googleapis.com',
      model: 'gemini-test',
      cwd: '/tmp',
    })) {
      messages.push(message)
    }

    expect(capturedInputs).toHaveLength(1)
    expect(JSON.stringify(capturedInputs[0]?.model)).toContain('google-generative')
    expect(messages.map((message) => message.type)).toEqual(['assistant', 'result'])
  })

  test('AI SDK stream step 足够完整时直接从 stream 构建 SDKMessage', async () => {
    streamTextMode = 'streamed-text'
    const adapter = new AISDKAgentAdapter()
    const messages: SDKMessage[] = []

    for await (const message of adapter.query({
      sessionId: 's-streamed',
      prompt: 'hello',
      agentRuntime: 'ai-sdk',
      provider: 'openai',
      apiKey: 'key',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-test',
      cwd: '/tmp',
    })) {
      messages.push(message)
    }

    expect(messages.map((message) => message.type)).toEqual(['assistant', 'result'])
    expect(JSON.stringify(messages[0])).toContain('AI SDK 流式回复')
  })

  test('AI SDK stream part 会实时上报 AgentEvent', async () => {
    streamTextMode = 'streamed-text'
    const adapter = new AISDKAgentAdapter()
    const events: AgentEvent[] = []

    for await (const _message of adapter.query({
      sessionId: 's-events',
      prompt: 'hello',
      agentRuntime: 'ai-sdk',
      provider: 'openai',
      apiKey: 'key',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-test',
      cwd: '/tmp',
      onAgentEvent: (event) => events.push(event),
    })) {
      // 消费完整迭代器，触发 stream 消费和最终 SDKMessage 生成。
    }

    expect(events).toEqual([
      { type: 'text_delta', text: 'AI SDK 流式回复' },
      {
        type: 'usage_update',
        usage: {
          inputTokens: 10,
          contextWindow: 256_000,
          outputTokens: 4,
          cacheReadTokens: 0,
          cacheCreationTokens: 0,
        },
      },
    ])
  })

  test('AI SDK stream 已上报实时事件后遇到瞬时错误不会自动重试以免重复渲染', async () => {
    streamTextMode = 'stream-error-after-text'
    const adapter = new AISDKAgentAdapter()
    const events: AgentEvent[] = []

    await expect(async () => {
      for await (const _message of adapter.query({
        sessionId: 's-stream-error',
        prompt: 'hello',
        agentRuntime: 'ai-sdk',
        provider: 'openai',
        apiKey: 'key',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-test',
        cwd: '/tmp',
        maxRetries: 2,
        onAgentEvent: (event) => events.push(event),
      })) {
        // stream 中途失败，不应产出完整消息。
      }
    }).toThrow('fetch failed: socket hang up')

    expect(capturedInputs).toHaveLength(1)
    expect(events[0]).toEqual({ type: 'text_delta', text: '半截回复' })
    expect(events[1]).toMatchObject({
      type: 'typed_error',
      error: {
        code: 'network_error',
        canRetry: true,
      },
    })
  })

  test('当前未声明 AI SDK 支持的 provider 会被拒绝', async () => {
    const adapter = new AISDKAgentAdapter()

    await expect(async () => {
      for await (const _message of adapter.query({
        sessionId: 's-minimax',
        prompt: 'hello',
        agentRuntime: 'ai-sdk',
        provider: 'minimax',
        apiKey: 'key',
        baseUrl: 'https://api.minimaxi.com/anthropic',
        model: 'minimax-test',
        cwd: '/tmp',
      })) {
        // 当前未声明支持，不应产出消息。
      }
    }).toThrow('AI SDK Runtime 暂不支持 minimax')
  })

  test('safe 模式会拒绝写工具执行', async () => {
    streamTextMode = 'write-tool'
    const adapter = new AISDKAgentAdapter()
    const messages: SDKMessage[] = []

    for await (const message of adapter.query({
      sessionId: 's-safe',
      prompt: 'write file',
      agentRuntime: 'ai-sdk',
      provider: 'openai',
      apiKey: 'key',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-test',
      cwd: '/tmp',
      permissionMode: 'safe',
    })) {
      messages.push(message)
    }

    const toolResultMessage = messages.find((message) => message.type === 'user')
    expect(JSON.stringify(toolResultMessage)).toContain('安全模式下不允许执行写操作')
  })

  test('given a message queued with interruption when the active turn stops then it runs as the next turn with prior context', async () => {
    streamTextMode = 'queued-text'
    const adapter = new AISDKAgentAdapter()
    const iterator = adapter.query({
      sessionId: 's-queue',
      prompt: '先回答第一个问题',
      agentRuntime: 'ai-sdk',
      provider: 'openai',
      apiKey: 'key',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-test',
      cwd: '/tmp',
    })

    const stream = iterator[Symbol.asyncIterator]()
    const firstMessage = stream.next()
    await new Promise((resolve) => setTimeout(resolve, 0))
    await adapter.interruptQuery('s-queue')
    await adapter.sendQueuedMessage('s-queue', {
      type: 'user',
      message: { role: 'user', content: '继续回答第二个问题' },
      parent_tool_use_id: null,
      session_id: 's-queue',
      uuid: 'queued-1',
    })

    const first = await firstMessage
    const messages: SDKMessage[] = first.value ? [first.value] : []
    while (true) {
      const next = await stream.next()
      if (next.done) break
      messages.push(next.value)
    }

    expect(capturedInputs).toHaveLength(2)
    expect(capturedInputs[1]?.messages.map((message) => message.content)).toEqual([
      '先回答第一个问题',
      '继续回答第二个问题',
    ])
    expect(messages.map((message) => message.type)).toEqual(['assistant', 'result'])
  })
})
