import { describe, expect, test } from 'bun:test'
import { generateText, type LanguageModelUsage, type TextStreamPart, type ToolSet } from 'ai'
import { AISDKStreamPartConverter, AISDKStreamStepAccumulator, consumeAISDKStream, createAgentAISDKModel } from './ai-sdk-bridge.ts'
import type { StreamEvent } from './types.ts'

interface ModelProbe {
  provider: string
  modelId: string
  config?: {
    baseURL?: string
  }
}

function usage(): LanguageModelUsage {
  return {
    inputTokens: 12,
    inputTokenDetails: {
      noCacheTokens: 10,
      cacheReadTokens: 2,
      cacheWriteTokens: 0,
    },
    outputTokens: 5,
    outputTokenDetails: {
      textTokens: 5,
      reasoningTokens: 0,
    },
    totalTokens: 17,
  }
}

async function* parts(items: TextStreamPart<ToolSet>[]): AsyncIterable<TextStreamPart<ToolSet>> {
  yield* items
}

describe('AI SDK bridge', () => {
  test('Given OpenAI-compatible 模型使用受控 fetch When 出口拒绝 Then Provider HTTP 零发送', async () => {
    let sent = 0
    let intercepted = 0
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => { sent++; return new Response('unexpected') } })
    try {
      const model = createAgentAISDKModel({ provider: 'openai', protocol: 'openai-chat', modelId: 'offline',
        baseUrl: `http://127.0.0.1:${server.port}/v1`, apiKey: 'offline-only',
        fetch: Object.assign(async (_request: RequestInfo | URL, init?: RequestInit) => {
          intercepted++
          const body = init?.body
          expect(typeof body).toBe('string')
          expect(JSON.parse(body as string)).toMatchObject({ model: 'offline' })
          throw new Error('本地预算出口拒绝')
        }, { preconnect: globalThis.fetch.preconnect }),
      })
      await expect(generateText({ model, prompt: '不应发送', maxOutputTokens: 3, maxRetries: 0 }))
        .rejects.toThrow('本地预算出口拒绝')
      expect(intercepted).toBe(1)
      expect(sent).toBe(0)
    } finally { server.stop(true) }
  })

  test('given supported Agent protocols then provider-specific AI SDK models are created', () => {
    const anthropic = createAgentAISDKModel({
      provider: 'anthropic',
      protocol: 'anthropic-messages',
      baseUrl: 'https://api.anthropic.com',
      apiKey: 'key',
      modelId: 'claude-test',
    }) as unknown as ModelProbe
    const google = createAgentAISDKModel({
      provider: 'google',
      protocol: 'google-generative',
      baseUrl: 'https://generativelanguage.googleapis.com',
      apiKey: 'key',
      modelId: 'gemini-test',
    }) as unknown as ModelProbe
    const openai = createAgentAISDKModel({
      provider: 'openai',
      protocol: 'openai-chat',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'key',
      modelId: 'gpt-test',
    }) as unknown as ModelProbe

    expect(anthropic.provider).toBe('proma-anthropic')
    expect(anthropic.modelId).toBe('claude-test')
    expect(google.provider).toBe('proma-google')
    expect(google.config?.baseURL).toBe('https://generativelanguage.googleapis.com/v1beta')
    expect(openai.provider).toBe('proma-openai-compatible.chat')
  })

  test('given text and reasoning stream parts then Proma stream events are emitted', () => {
    const converter = new AISDKStreamPartConverter()

    expect(converter.convert({ type: 'text-delta', id: 'text-1', text: '你好' })).toEqual([
      { type: 'chunk', delta: '你好' },
    ])
    expect(converter.convert({ type: 'reasoning-start', id: 'reasoning-1' })).toEqual([
      { type: 'reasoning_block_start' },
    ])
    expect(converter.convert({ type: 'reasoning-delta', id: 'reasoning-1', text: '分析中' })).toEqual([
      { type: 'reasoning', delta: '分析中' },
    ])
    expect(converter.convert({ type: 'reasoning-end', id: 'reasoning-1' })).toEqual([
      { type: 'reasoning_block_stop' },
    ])
  })

  test('given incremental tool input then duplicate final tool-call start is suppressed', () => {
    const converter = new AISDKStreamPartConverter()

    expect(converter.convert({ type: 'tool-input-start', id: 'call-1', toolName: 'read_file' })).toEqual([
      { type: 'tool_call_start', toolCallId: 'call-1', toolName: 'read_file' },
    ])
    expect(converter.convert({ type: 'tool-input-delta', id: 'call-1', delta: '{"path":' })).toEqual([
      { type: 'tool_call_delta', toolCallId: 'call-1', argumentsDelta: '{"path":' },
    ])
    expect(converter.convert({
      type: 'tool-call',
      toolCallId: 'call-1',
      toolName: 'read_file',
      input: { path: 'README.md' },
      dynamic: true,
    })).toEqual([
      { type: 'tool_call_delta', toolCallId: 'call-1', argumentsDelta: '{"path":"README.md"}' },
    ])
  })

  test('given finish and error parts then terminal events are emitted', async () => {
    const events: StreamEvent[] = []

    await consumeAISDKStream(parts([
      { type: 'finish', finishReason: 'tool-calls', rawFinishReason: 'tool_calls', totalUsage: usage() },
      { type: 'error', error: new Error('boom') },
    ]), (event) => events.push(event))

    expect(events).toEqual([
      {
        type: 'usage',
        usage: {
          input_tokens: 12,
          output_tokens: 5,
          total_tokens: 17,
          cache_read_input_tokens: 2,
          cache_creation_input_tokens: 0,
        },
      },
      { type: 'done', stopReason: 'tool_use' },
      { type: 'error', error: 'boom' },
    ])
  })

  test('given AI SDK step stream then reusable step snapshots are accumulated', () => {
    const accumulator = new AISDKStreamStepAccumulator()

    expect(accumulator.consume({ type: 'text-delta', id: 'text-1', text: '先读文件' })).toEqual([])
    expect(accumulator.consume({
      type: 'tool-call',
      toolCallId: 'call-1',
      toolName: 'Read',
      input: { file_path: 'README.md' },
      dynamic: true,
    })).toEqual([])
    expect(accumulator.consume({
      type: 'tool-result',
      toolCallId: 'call-1',
      toolName: 'Read',
      input: { file_path: 'README.md' },
      output: { content: 'hello' },
      dynamic: true,
    })).toEqual([])

    expect(accumulator.consume({
      type: 'finish-step',
      finishReason: 'tool-calls',
      rawFinishReason: 'tool_calls',
      usage: usage(),
    } as TextStreamPart<ToolSet>)).toEqual([
      {
        text: '先读文件',
        toolCalls: [{ toolCallId: 'call-1', toolName: 'Read', input: { file_path: 'README.md' } }],
        toolResults: [{
          toolCallId: 'call-1',
          toolName: 'Read',
          input: { file_path: 'README.md' },
          output: { content: 'hello' },
        }],
        finishReason: 'tool_use',
        usage: usage(),
      },
    ])
    expect(accumulator.consume({ type: 'finish', finishReason: 'stop', rawFinishReason: 'stop', totalUsage: usage() })).toEqual([])
  })
})

test('Given Responses 渠道 When 实际组装请求 Then 仅调用 responses，协议冲突不回退', async () => {
  const urls: string[] = []
  const input = { provider: 'openai-responses' as const, protocol: 'openai-chat' as const, modelId: 'offline',
    apiKey: 'offline', baseUrl: 'https://example.invalid/v1',
    fetch: Object.assign(async (url: RequestInfo | URL) => {
      urls.push(String(url))
      throw new Error('离线截断')
    }, { preconnect: globalThis.fetch.preconnect }) }
  const model = createAgentAISDKModel(input)
  await expect(generateText({ model, prompt: '测试', maxRetries: 0 })).rejects.toThrow('离线截断')
  expect(urls).toEqual(['https://example.invalid/v1/responses'])
  expect(() => createAgentAISDKModel({ ...input, protocol: 'anthropic-messages' })).toThrow('协议')
})
