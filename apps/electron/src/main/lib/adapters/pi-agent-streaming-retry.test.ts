import { beforeAll, afterAll } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const boundaryTestDir = mkdtempSync(join(tmpdir(), 'gravitas-pi-boundary-'))
const originalBoundaryDir = process.env.PROMA_TEST_CONFIG_DIR
process.env.PROMA_TEST_CONFIG_DIR = boundaryTestDir
const boundaryStore = await import('../project-sqlite-store')
beforeAll(async () => { await boundaryStore.initProjectDb() })
afterAll(() => { boundaryStore.closeProjectDb(); if (originalBoundaryDir === undefined) delete process.env.PROMA_TEST_CONFIG_DIR; else process.env.PROMA_TEST_CONFIG_DIR = originalBoundaryDir; rmSync(boundaryTestDir, { recursive: true, force: true }) })
/**
 * Pi Agent 适配器：断流自动重试
 *
 * 验证 runPromptChain 遇到瞬时网络/断流错误（Pi SDK 内部 retry 耗尽后抛出）
 * 时，会重新驱动同一 session.prompt 续传，而不是直接抛给上层导致断流失败。
 */

import { describe, expect, mock, test, beforeEach, afterEach } from 'bun:test'
import { buildElectronMock } from '../testing/electron-mock'

mock.module('electron', () => buildElectronMock())
mock.module('../attachment-service', () => ({
  getMimeType: () => 'application/octet-stream',
  isImageAttachment: () => false,
  readAttachmentAsBase64: () => 'base64:mock',
  deleteAttachment: () => {},
  deleteConversationAttachments: () => {},
  saveAttachment: async () => ({ path: '/tmp/mock', fileName: 'mock.png', mimeType: 'image/png', size: 1 }),
}))
mock.module('../document-parser', () => ({
  isSupportedDocumentExtension: () => false,
  isDocumentAttachment: () => false,
  extractTextFromAttachment: async () => '',
}))

let promptCalls = 0
let promptErrors: string[] = []
let streaming = false
const streamingAtPromptCalls: boolean[] = []
let abortCalls = 0

mock.module('./pi-sdk-loader', () => ({
  loadPiCodingAgent: async () => ({
    DefaultResourceLoader: class {
      constructor() {}
      async reload(): Promise<void> {}
    },
    SessionManager: { inMemory: () => ({}) },
    SettingsManager: { inMemory: () => ({}) },
    createAgentSession: async () => ({
      session: {
        state: { messages: [] },
        agent: { toolExecution: 'parallel' },
        subscribe: (callback: (event: { type: string; message?: { role: string } }) => void) => {
          return () => {}
        },
        async prompt() {
          promptCalls += 1
          streamingAtPromptCalls.push(streaming)
          if (promptErrors.length > 0) {
            const err = promptErrors.shift()!
            // 模拟看门狗场景：错误抛出时旧 prompt 仍在 streaming，稍后才真正退出
            streaming = true
            // 1300ms > 重试退避 1000ms：保证守卫在重试时仍看到 streaming，必须 abort + 等待
            setTimeout(() => { streaming = false }, 1300)
            throw new Error(err)
          }
        },
        get isStreaming() {
          return streaming
        },
        async steer() {},
        async followUp() {},
        async abort() {
          abortCalls += 1
        },
        dispose() {},
      },
    }),
  }),
}))

mock.module('./pi-model-registry', () => ({
  inferPiContextWindow: () => 256_000,
  registerPiModelFromChannel: async () => ({
    agentDir: '/tmp/pi-agent',
    modelRuntime: {},
    providerId: 'proma-test',
    model: { contextWindow: 1_000_000 },
  }),
}))

const { PiAgentAdapter, waitForPiSessionIdle } = await import('./pi-agent-adapter')

async function runQuery(adapter: InstanceType<typeof PiAgentAdapter>, prompt: string): Promise<string[]> {
  const stream = adapter.query({
    sessionId: 's-pi-retry',
    prompt,
    agentRuntime: 'pi',
    provider: 'deepseek',
    apiKey: 'test-key',
    baseUrl: 'https://example.test',
    model: 'deepseek-v4-pro',
    cwd: '/tmp',
    permissionMode: 'bypassPermissions',
    canUseTool: async () => ({ allowed: true }),
  })
  const results: string[] = []
  for await (const msg of stream) {
    results.push((msg as { type: string }).type)
  }
  return results
}

describe('Pi 断流自动重试', () => {
  beforeEach(() => {
    promptCalls = 0
    promptErrors = []
    streaming = false
    streamingAtPromptCalls.length = 0
    abortCalls = 0
  })

  afterEach(() => {
    mock.restore()
  })

  test('prompt 抛瞬时断流错误后自动重试同一条 prompt', async () => {
    promptErrors = ['Stream ended without finish_reason']
    const adapter = new PiAgentAdapter()
    await runQuery(adapter, '你好')
    // 第一次抛错 + 重试成功 = 2 次 prompt
    expect(promptCalls).toBe(2)
  })

  test('prompt 抛 Anthropic 断流错误后自动重试', async () => {
    promptErrors = ['Anthropic stream ended before message_stop']
    const adapter = new PiAgentAdapter()
    await runQuery(adapter, '你好')
    expect(promptCalls).toBe(2)
  })

  test('非网络错误不重试，直接抛给上层', async () => {
    promptErrors = ['invalid_api_key']
    const adapter = new PiAgentAdapter()
    await expect(runQuery(adapter, '你好')).rejects.toThrow('invalid_api_key')
    expect(promptCalls).toBe(1)
  })

  test('重试前等待旧 prompt 真正退出 streaming，不撞 already processing', async () => {
    promptErrors = ['Stream ended without finish_reason']
    const adapter = new PiAgentAdapter()
    await runQuery(adapter, '你好')
    expect(promptCalls).toBe(2)
    // 第一次 prompt 前会话未 streaming；抛错瞬间进入 streaming，
    // 重试守卫必须等它退出后才发起第二次 prompt。
    expect(streamingAtPromptCalls[0]).toBe(false)
    expect(streamingAtPromptCalls[1]).toBe(false)
    expect(abortCalls).toBe(1)
  }, 15000)

  test('中止后到期仍 streaming 时明确失败，不继续重复发送', async () => {
    let localAbortCalls = 0
    const session = {
      get isStreaming() { return true },
      async abort() { localAbortCalls += 1 },
    }

    await expect(waitForPiSessionIdle(session, 20, 2)).rejects.toThrow('仍处于 processing')
    expect(localAbortCalls).toBe(1)
  })

  test('断流重试超过上限后抛错', async () => {
    promptErrors = ['Stream ended without finish_reason', 'Stream ended without finish_reason', 'Stream ended without finish_reason', 'Stream ended without finish_reason']
    const adapter = new PiAgentAdapter()
    await expect(runQuery(adapter, '你好')).rejects.toThrow('Stream ended without finish_reason')
    // 初始 1 次 + 3 次重试 = 4 次（MAX_PROMPT_RETRIES=3）
    expect(promptCalls).toBe(4)
  }, 15000)
})
