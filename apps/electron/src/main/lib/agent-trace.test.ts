import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { normalizeContext, type Model } from '@earendil-works/pi-ai'
import { streamSimple } from '@earendil-works/pi-ai/api/openai-completions'
import { authorizeNextAgentTrace, getAgentTrace, listAgentTraces, purgeAgentTraces, readAgentTraceOriginal, runWithAgentTrace, traceHash } from './agent-trace'
import { traceModelFetch } from './agent-trace-fetch'

const url = 'https://provider.example/v1/chat/completions'
const identity = { sessionId: 'trace-session', runtime: 'pi' as const, provider: 'openai', workspaceId: 'workspace' }
const requestBody = JSON.stringify({ messages: [{ role: 'user', content: '本机私有会话正文' }] })
const toolUseId = 'tool-wire-1'
const sse = `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ id: toolUseId }] } }] })}\n\ndata: [DONE]\n\n`
let config: string
let previousConfig: string | undefined

beforeEach(async () => {
  config = await mkdtemp(join(tmpdir(), 'gravitas-agent-trace-'))
  previousConfig = process.env.PROMA_TEST_CONFIG_DIR
  process.env.PROMA_TEST_CONFIG_DIR = config
})

afterEach(async () => {
  if (previousConfig === undefined) delete process.env.PROMA_TEST_CONFIG_DIR
  else process.env.PROMA_TEST_CONFIG_DIR = previousConfig
  await rm(config, { recursive: true, force: true })
})

function provider(response: string): typeof fetch {
  return Object.assign(async (_input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    expect(init?.headers).toEqual({ authorization: 'Bearer private-key' })
    return new Response(response, { status: 200, headers: { 'content-type': 'text/event-stream' } })
  }, { preconnect: () => {} })
}

function modelCall(sessionId: string, stream = sse, body = requestBody): Promise<Response> {
  return traceModelFetch(sessionId, provider(stream))(url, { method: 'POST', headers: { authorization: 'Bearer private-key' }, body })
}

async function metadata(sessionId: string): Promise<string> {
  const directory = join(config, 'agent-traces', traceHash(sessionId))
  const files = await readdir(directory)
  return (await Promise.all(files.map((file) => readFile(join(directory, file), 'utf8')))).join('')
}

describe('会话 Trace 取证', () => {
  test('默认保存指纹，按真实响应工具 ID 把工具结果接回逐次调用', async () => {
    await runWithAgentTrace(identity, async (trace) => {
      trace?.input('原用户提问')
      trace?.asset('skill', 'skill-name', traceHash('旧版 Skill'))
      expect(await (await modelCall(identity.sessionId)).text()).toBe(sse)
      trace?.observe({ kind: 'agent_event', event: { type: 'tool_start', toolName: 'QueryExample', toolUseId, input: { sql: '私有查询' } } })
      trace?.observe({ kind: 'agent_event', event: { type: 'tool_result', toolUseId, result: '私有结果', isError: false } })
    })
    const { runs } = await listAgentTraces(identity.sessionId)
    expect(runs).toHaveLength(1)
    expect(runs[0]).toMatchObject({ captureStatus: 'partial', toolCount: 1, assetCount: 1 })
    const callId = runs[0]!.calls[0]!.callId
    const text = await metadata(identity.sessionId)
    const events = text.trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>)
    expect(events.find((event) => event.kind === 'call_started')).toMatchObject({ callId, assetWatermark: 1, requestHash: traceHash(requestBody) })
    expect(events.find((event) => event.kind === 'call_ended')).toMatchObject({ callId, responseHash: traceHash(sse), responseComplete: true })
    expect(events.find((event) => event.kind === 'tool_result')).toMatchObject({ callId, fingerprint: traceHash('私有结果') })
    for (const secret of ['私有', 'private-key', '原用户提问', '旧版 Skill']) expect(text).not.toContain(secret)
    await expect(readdir(join(config, 'agent-trace-originals'))).rejects.toThrow()
  })

  test('同一会话的一次性授权能逐字节核对 20 个测试调用，随后回到仅指纹', async () => {
    for (let trial = 0; trial < 2; trial++) {
      authorizeNextAgentTrace(identity.sessionId)
      await runWithAgentTrace({ ...identity, allowRaw: true, sessionId: 'other-session' }, async () => {
        expect(getAgentTrace(identity.sessionId)).toBeUndefined()
        expect(await (await modelCall('other-session')).text()).toBe(sse)
      })
      await runWithAgentTrace({ ...identity, allowRaw: true }, async () => {
        for (let i = 0; i < 10; i++) {
          const body = JSON.stringify({ trial, i })
          expect(await (await modelCall(identity.sessionId, sse, body)).text()).toBe(sse)
        }
      })
    }
    const { runs } = await listAgentTraces(identity.sessionId)
    expect(runs.flatMap((run) => run.calls)).toHaveLength(20)
    for (const [r, run] of runs.entries()) {
      expect(run.captureStatus).toBe('captured')
      for (const [i, call] of run.calls.entries()) {
        const text = await readAgentTraceOriginal(identity.sessionId, run.traceId, call.callId)
        expect(text).not.toContain('private-key')
        const original = JSON.parse(text) as { requestBody: string; responseBody: string }
        expect(original.requestBody).toBe(JSON.stringify({ trial: 1 - r, i }))
        expect(Buffer.from(original.responseBody, 'base64').toString()).toBe(sse)
        await expect(readAgentTraceOriginal('other-session', run.traceId, call.callId)).rejects.toThrow('无此调用')
      }
    }
    await runWithAgentTrace({ ...identity, allowRaw: true }, async () => {
      await (await modelCall(identity.sessionId)).text()
    })
    expect((await listAgentTraces(identity.sessionId)).runs[0]?.captureStatus).toBe('partial')
    expect((await listAgentTraces('other-session')).runs.every((run) => run.captureStatus === 'partial')).toBe(true)
  })

  test('中断和超出原文上限的调用保留部分状态', async () => {
    authorizeNextAgentTrace(identity.sessionId)
    await runWithAgentTrace({ ...identity, allowRaw: true }, async () => {
      const response = await modelCall(identity.sessionId)
      await response.body?.cancel()
      const large = 'x'.repeat(513 * 1024)
      expect(await (await modelCall(identity.sessionId, large)).text()).toBe(large)
    })
    const { runs } = await listAgentTraces(identity.sessionId)
    expect(runs[0]?.calls.map((call) => call.captureStatus)).toEqual(['partial', 'partial'])
    await expect(readdir(join(config, 'agent-trace-originals'))).rejects.toThrow()
  })

  test('历史正文仍可按仅会话查看，未观测到内容的运行记作缺失', async () => {
    const dir = join(config, 'agent-sessions')
    await mkdir(dir)
    const file = join(dir, 'old-session.jsonl')
    await writeFile(file, '{"role":"user","content":"旧消息"}\n')
    expect(await listAgentTraces('old-session')).toMatchObject({ runs: [], hasSessionHistory: true })
    await runWithAgentTrace({ sessionId: 'new-session', runtime: 'claude' }, async () => {})
    expect((await listAgentTraces('new-session')).runs[0]?.captureStatus).toBe('missing')
  })

  test('Pi SDK 在最终 HTTP 请求处采集，且消费端仍收到完整响应', async () => {
    const model: Model<'openai-completions'> = {
      id: 'trace-model', name: 'Trace model', api: 'openai-completions', provider: 'custom',
      baseUrl: 'https://provider.example/v1', reasoning: false, input: ['text'],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 8192, maxTokens: 4096,
    }
    const stream = [
      { id: 'r1', object: 'chat.completion.chunk', model: model.id, choices: [{ index: 0, delta: { content: '已完成' }, finish_reason: null }] },
      { id: 'r1', object: 'chat.completion.chunk', model: model.id, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
    ].map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n'
    let sentBody: string | undefined
    const fetchFn = Object.assign(async (_input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      if (typeof init?.body === 'string') sentBody = init.body
      return new Response(stream, { headers: { 'content-type': 'text/event-stream' } })
    }, { preconnect: () => {} })
    authorizeNextAgentTrace(identity.sessionId)
    await runWithAgentTrace({ ...identity, allowRaw: true }, async () => {
      const result = await streamSimple(model, normalizeContext({
        systemPrompt: '测试系统上下文', messages: [{ role: 'user', content: '测试边界', timestamp: 1 }],
      }), { apiKey: 'stub-key', fetch: traceModelFetch(identity.sessionId, fetchFn) }).result()
      expect(result.content).toContainEqual({ type: 'text', text: '已完成' })
    })
    if (sentBody === undefined) throw new Error('Pi SDK 未发送测试请求')
    expect(sentBody).toContain('测试系统上下文')
    const run = (await listAgentTraces(identity.sessionId)).runs[0]!
    expect(run.captureStatus).toBe('captured')
    const original = JSON.parse(await readAgentTraceOriginal(identity.sessionId, run.traceId, run.calls[0]!.callId)) as { requestBody: string; responseBody: string }
    expect(original.requestBody).toBe(sentBody)
    expect(Buffer.from(original.responseBody, 'base64').toString()).toBe(stream)
    const rawFile = join(config, 'agent-trace-originals', traceHash(identity.sessionId), `${run.calls[0]!.callId}.json`)
    const fileBody = JSON.parse(await readFile(rawFile, 'utf8')) as Record<string, unknown>
    await writeFile(rawFile, JSON.stringify({ ...fileBody, requestBody: '篡改后的正文' }))
    await expect(readAgentTraceOriginal(identity.sessionId, run.traceId, run.calls[0]!.callId)).rejects.toThrow('原文与指纹不匹配')
    await purgeAgentTraces(identity.sessionId)
    expect((await listAgentTraces(identity.sessionId)).runs).toHaveLength(0)
    await expect(readdir(join(config, 'agent-trace-originals', traceHash(identity.sessionId)))).rejects.toThrow()
  })
})

test('Pi 重试和扩展用量按来源记录，零价不冒充免费，不重复叠加最终汇总', async () => {
  await runWithAgentTrace(identity, async trace => {
    trace?.piResponse(429)
    trace?.piRetry('http')
    trace?.piResponse(200)
    trace?.piRetry('stream', 1000)
    const usage = { input: 10, output: 5, cacheRead: 2, cacheWrite: 3, totalTokens: 20,
      cost: { input: 0.01, output: 0.02, cacheRead: 0, cacheWrite: 0, total: 0.03 } }
    trace?.piUsage(usage, 'assistant')
    trace?.piUsage({ ...usage, cost: { ...usage.cost, total: 0 } }, 'extra')
  })
  const { runs } = await listAgentTraces(identity.sessionId)
  expect(runs[0]?.pi).toMatchObject({ httpStatuses: [429, 200], retries: 2, httpRetries: 1, retryDelayMs: 1000,
    inputTokens: 20, outputTokens: 10, cacheRead: 4, cacheWrite: 6, extra: 1, knownCostUsd: 0.03, unpriced: 1 })
  expect(runs[0]?.calls).toEqual([])
})
