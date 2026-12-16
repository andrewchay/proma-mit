/**
 * Pi Runtime 真实 API smoke 测试。
 *
 * 默认不请求网络；设置 PROMA_PI_REAL_API=1 后运行配置完整的模型。
 * Ollama / LM Studio 的本机端点可留空 API Key，需显式指定模型。
 * 为了减少重复配置，默认复用 PROMA_AI_SDK_* 环境变量。
 * 2026-07-20 已手动验证通过：DeepSeek、Google、Kimi Coding Plan、Zhipu、Qwen。
 * 用法示例：
 *   PROMA_PI_REAL_API=1 PROMA_AI_SDK_QWEN_API_KEY=... bun test apps/electron/src/main/lib/adapters/pi-agent-adapter.real.test.ts
 */

import { afterAll, describe, expect, mock, test } from 'bun:test'
import { buildElectronMock } from '../testing/electron-mock'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ProviderType, SDKMessage } from '@gravitas/shared'
import { allowsKeylessChannel, getAgentCompatibleProviders, PROVIDER_DEFAULT_URLS } from '@gravitas/shared'

const tempConfigDir = mkdtempSync(join(tmpdir(), 'proma-pi-real-config-'))
process.env.PROMA_TEST_CONFIG_DIR = tempConfigDir


mock.module('electron', () => buildElectronMock())

mock.module('../attachment-service', () => ({
  isImageAttachment: (mediaType: string) => mediaType.startsWith('image/'),
  getMimeType: (ext: string) => `image/${ext.replace('.', '')}`,
  readAttachmentAsBase64: (localPath: string) => `base64:${localPath}`,
  deleteAttachment: () => {},
  deleteConversationAttachments: () => {},
  saveAttachment: async () => ({ path: '/tmp/mock', fileName: 'mock.png', mimeType: 'image/png', size: 1 }),
  openFileDialog: async () => null,
}))

mock.module('../document-parser', () => ({
  isSupportedDocumentExtension: (extension: string) => extension === '.txt',
  isDocumentAttachment: (mediaType: string) => mediaType === 'text/plain',
  extractTextFromAttachment: async (localPath: string) => `文档内容：${localPath}`,
}))

const { PiAgentAdapter } = await import('./pi-agent-adapter')

interface PiSmokeProviderCase {
  provider: ProviderType
  apiKeyEnv: string
  fallbackApiKeyEnv?: string
  modelEnv: string
  defaultModel: string
  baseUrlEnv: string
  defaultBaseUrl: string
}

interface ActivePiSmokeProviderCase extends PiSmokeProviderCase {
  apiKey: string
  model: string
  baseUrl: string
}

const PI_SMOKE_MATRIX: readonly PiSmokeProviderCase[] = [
  {
    provider: 'anthropic',
    apiKeyEnv: 'PROMA_AI_SDK_ANTHROPIC_API_KEY',
    fallbackApiKeyEnv: 'ANTHROPIC_API_KEY',
    modelEnv: 'PROMA_AI_SDK_ANTHROPIC_MODEL',
    defaultModel: 'claude-3-5-haiku-latest',
    baseUrlEnv: 'PROMA_AI_SDK_ANTHROPIC_BASE_URL',
    defaultBaseUrl: PROVIDER_DEFAULT_URLS.anthropic,
  },
  {
    provider: 'google',
    apiKeyEnv: 'PROMA_AI_SDK_GOOGLE_API_KEY',
    fallbackApiKeyEnv: 'GOOGLE_GENERATIVE_AI_API_KEY',
    modelEnv: 'PROMA_AI_SDK_GOOGLE_MODEL',
    defaultModel: 'gemini-3.5-flash',
    baseUrlEnv: 'PROMA_AI_SDK_GOOGLE_BASE_URL',
    defaultBaseUrl: PROVIDER_DEFAULT_URLS.google,
  },
  {
    provider: 'openai',
    apiKeyEnv: 'PROMA_AI_SDK_OPENAI_API_KEY',
    fallbackApiKeyEnv: 'OPENAI_API_KEY',
    modelEnv: 'PROMA_AI_SDK_OPENAI_MODEL',
    defaultModel: 'gpt-4o-mini',
    baseUrlEnv: 'PROMA_AI_SDK_OPENAI_BASE_URL',
    defaultBaseUrl: PROVIDER_DEFAULT_URLS.openai,
  },
  {
    provider: 'deepseek',
    apiKeyEnv: 'PROMA_AI_SDK_DEEPSEEK_API_KEY',
    fallbackApiKeyEnv: 'DEEPSEEK_API_KEY',
    modelEnv: 'PROMA_PI_DEEPSEEK_MODEL',
    defaultModel: 'deepseek-v4-pro',
    baseUrlEnv: 'PROMA_PI_DEEPSEEK_BASE_URL',
    defaultBaseUrl: PROVIDER_DEFAULT_URLS.deepseek,
  },
  {
    provider: 'deepseek-openai',
    apiKeyEnv: 'PROMA_AI_SDK_DEEPSEEK_API_KEY',
    fallbackApiKeyEnv: 'DEEPSEEK_API_KEY',
    modelEnv: 'PROMA_PI_DEEPSEEK_OPENAI_MODEL',
    defaultModel: 'deepseek-chat',
    baseUrlEnv: 'PROMA_PI_DEEPSEEK_OPENAI_BASE_URL',
    defaultBaseUrl: PROVIDER_DEFAULT_URLS['deepseek-openai'],
  },
  {
    provider: 'kimi-api',
    apiKeyEnv: 'PROMA_AI_SDK_KIMI_API_KEY',
    fallbackApiKeyEnv: 'MOONSHOT_API_KEY',
    modelEnv: 'PROMA_PI_KIMI_API_MODEL',
    defaultModel: 'kimi-k2.6',
    baseUrlEnv: 'PROMA_PI_KIMI_API_BASE_URL',
    defaultBaseUrl: PROVIDER_DEFAULT_URLS['kimi-api'],
  },
  {
    provider: 'kimi-coding',
    apiKeyEnv: 'PROMA_AI_SDK_KIMI_CODING_API_KEY',
    modelEnv: 'PROMA_AI_SDK_KIMI_CODING_MODEL',
    defaultModel: 'kimi-for-coding',
    baseUrlEnv: 'PROMA_AI_SDK_KIMI_CODING_BASE_URL',
    defaultBaseUrl: PROVIDER_DEFAULT_URLS['kimi-coding'],
  },
  {
    provider: 'zhipu',
    apiKeyEnv: 'PROMA_AI_SDK_ZHIPU_API_KEY',
    modelEnv: 'PROMA_AI_SDK_ZHIPU_MODEL',
    defaultModel: 'glm-4-flash',
    baseUrlEnv: 'PROMA_AI_SDK_ZHIPU_BASE_URL',
    defaultBaseUrl: PROVIDER_DEFAULT_URLS.zhipu,
  },
  {
    provider: 'minimax',
    apiKeyEnv: 'PROMA_PI_MINIMAX_API_KEY',
    fallbackApiKeyEnv: 'MINIMAX_API_KEY',
    modelEnv: 'PROMA_PI_MINIMAX_MODEL',
    defaultModel: 'MiniMax-M2.7',
    baseUrlEnv: 'PROMA_PI_MINIMAX_BASE_URL',
    defaultBaseUrl: PROVIDER_DEFAULT_URLS.minimax,
  },
  {
    provider: 'doubao',
    apiKeyEnv: 'PROMA_AI_SDK_DOUBAO_API_KEY',
    modelEnv: 'PROMA_AI_SDK_DOUBAO_MODEL',
    defaultModel: 'doubao-seed-1-6-flash-250615',
    baseUrlEnv: 'PROMA_AI_SDK_DOUBAO_BASE_URL',
    defaultBaseUrl: PROVIDER_DEFAULT_URLS.doubao,
  },
  {
    provider: 'qwen',
    apiKeyEnv: 'PROMA_AI_SDK_QWEN_API_KEY',
    fallbackApiKeyEnv: 'DASHSCOPE_API_KEY',
    modelEnv: 'PROMA_AI_SDK_QWEN_MODEL',
    defaultModel: 'qwen-turbo',
    baseUrlEnv: 'PROMA_AI_SDK_QWEN_BASE_URL',
    defaultBaseUrl: PROVIDER_DEFAULT_URLS.qwen,
  },
  {
    provider: 'qwen-anthropic',
    apiKeyEnv: 'PROMA_AI_SDK_QWEN_ANTHROPIC_API_KEY',
    fallbackApiKeyEnv: 'DASHSCOPE_API_KEY',
    modelEnv: 'PROMA_AI_SDK_QWEN_ANTHROPIC_MODEL',
    defaultModel: 'qwen-turbo',
    baseUrlEnv: 'PROMA_AI_SDK_QWEN_ANTHROPIC_BASE_URL',
    defaultBaseUrl: PROVIDER_DEFAULT_URLS['qwen-anthropic'],
  },
  {
    provider: 'qwen-token-plan',
    apiKeyEnv: 'PROMA_AI_SDK_QWEN_TOKEN_PLAN_API_KEY',
    modelEnv: 'PROMA_AI_SDK_QWEN_TOKEN_PLAN_MODEL',
    defaultModel: 'qwen3.8-max-preview',
    baseUrlEnv: 'PROMA_AI_SDK_QWEN_TOKEN_PLAN_BASE_URL',
    defaultBaseUrl: PROVIDER_DEFAULT_URLS['qwen-token-plan'],
  },
  {
    provider: 'openai-responses',
    apiKeyEnv: 'PROMA_AI_SDK_OPENAI_RESPONSES_API_KEY',
    fallbackApiKeyEnv: 'OPENAI_API_KEY',
    modelEnv: 'PROMA_AI_SDK_OPENAI_RESPONSES_MODEL',
    defaultModel: 'gpt-4o-mini',
    baseUrlEnv: 'PROMA_AI_SDK_OPENAI_RESPONSES_BASE_URL',
    defaultBaseUrl: PROVIDER_DEFAULT_URLS['openai-responses'],
  },
  {
    provider: 'ark-coding-plan',
    apiKeyEnv: 'PROMA_AI_SDK_ARK_CODING_PLAN_API_KEY',
    modelEnv: 'PROMA_AI_SDK_ARK_CODING_PLAN_MODEL',
    defaultModel: 'doubao-seed-2.0-code',
    baseUrlEnv: 'PROMA_AI_SDK_ARK_CODING_PLAN_BASE_URL',
    defaultBaseUrl: PROVIDER_DEFAULT_URLS['ark-coding-plan'],
  },
  {
    provider: 'zhipu-coding',
    apiKeyEnv: 'PROMA_AI_SDK_ZHIPU_CODING_API_KEY',
    modelEnv: 'PROMA_AI_SDK_ZHIPU_CODING_MODEL',
    defaultModel: 'glm-5.3',
    baseUrlEnv: 'PROMA_AI_SDK_ZHIPU_CODING_BASE_URL',
    defaultBaseUrl: PROVIDER_DEFAULT_URLS['zhipu-coding'],
  },
  {
    provider: 'zhipu-coding-team',
    apiKeyEnv: 'PROMA_AI_SDK_ZHIPU_CODING_TEAM_API_KEY',
    modelEnv: 'PROMA_AI_SDK_ZHIPU_CODING_TEAM_MODEL',
    defaultModel: 'glm-5.3',
    baseUrlEnv: 'PROMA_AI_SDK_ZHIPU_CODING_TEAM_BASE_URL',
    defaultBaseUrl: PROVIDER_DEFAULT_URLS['zhipu-coding-team'],
  },
  {
    provider: 'xai',
    apiKeyEnv: 'PROMA_AI_SDK_XAI_API_KEY',
    fallbackApiKeyEnv: 'XAI_API_KEY',
    modelEnv: 'PROMA_AI_SDK_XAI_MODEL',
    defaultModel: 'grok-3-mini',
    baseUrlEnv: 'PROMA_AI_SDK_XAI_BASE_URL',
    defaultBaseUrl: PROVIDER_DEFAULT_URLS.xai,
  },
  {
    provider: 'xiaomi',
    apiKeyEnv: 'PROMA_AI_SDK_XIAOMI_API_KEY',
    modelEnv: 'PROMA_AI_SDK_XIAOMI_MODEL',
    defaultModel: 'mimo-v2.5-flash',
    baseUrlEnv: 'PROMA_AI_SDK_XIAOMI_BASE_URL',
    defaultBaseUrl: PROVIDER_DEFAULT_URLS.xiaomi,
  },
  {
    provider: 'github-copilot',
    apiKeyEnv: 'PROMA_AI_SDK_GITHUB_COPILOT_API_KEY',
    modelEnv: 'PROMA_AI_SDK_GITHUB_COPILOT_MODEL',
    defaultModel: 'gpt-4o-mini',
    baseUrlEnv: 'PROMA_AI_SDK_GITHUB_COPILOT_BASE_URL',
    defaultBaseUrl: PROVIDER_DEFAULT_URLS['github-copilot'],
  },
  {
    provider: 'openai-codex',
    apiKeyEnv: 'PROMA_AI_SDK_OPENAI_CODEX_API_KEY',
    modelEnv: 'PROMA_AI_SDK_OPENAI_CODEX_MODEL',
    defaultModel: 'gpt-5-codex',
    baseUrlEnv: 'PROMA_AI_SDK_OPENAI_CODEX_BASE_URL',
    defaultBaseUrl: PROVIDER_DEFAULT_URLS['openai-codex'],
  },
  {
    provider: 'openrouter',
    apiKeyEnv: 'PROMA_AI_SDK_OPENROUTER_API_KEY',
    modelEnv: 'PROMA_PI_OPENROUTER_MODEL',
    defaultModel: '',
    baseUrlEnv: 'PROMA_PI_OPENROUTER_BASE_URL',
    defaultBaseUrl: PROVIDER_DEFAULT_URLS.openrouter,
  },
  {
    provider: 'siliconflow',
    apiKeyEnv: 'PROMA_AI_SDK_SILICONFLOW_API_KEY',
    modelEnv: 'PROMA_PI_SILICONFLOW_MODEL',
    defaultModel: '',
    baseUrlEnv: 'PROMA_PI_SILICONFLOW_BASE_URL',
    defaultBaseUrl: PROVIDER_DEFAULT_URLS.siliconflow,
  },
  {
    provider: 'ollama',
    apiKeyEnv: 'PROMA_AI_SDK_OLLAMA_API_KEY',
    modelEnv: 'PROMA_PI_OLLAMA_MODEL',
    defaultModel: '',
    baseUrlEnv: 'PROMA_PI_OLLAMA_BASE_URL',
    defaultBaseUrl: PROVIDER_DEFAULT_URLS.ollama,
  },
  {
    provider: 'lm-studio',
    apiKeyEnv: 'PROMA_AI_SDK_LM_STUDIO_API_KEY',
    modelEnv: 'PROMA_PI_LM_STUDIO_MODEL',
    defaultModel: '',
    baseUrlEnv: 'PROMA_PI_LM_STUDIO_BASE_URL',
    defaultBaseUrl: PROVIDER_DEFAULT_URLS['lm-studio'],
  },
  {
    provider: 'custom',
    apiKeyEnv: 'PROMA_AI_SDK_CUSTOM_API_KEY',
    modelEnv: 'PROMA_AI_SDK_CUSTOM_MODEL',
    defaultModel: '',
    baseUrlEnv: 'PROMA_AI_SDK_CUSTOM_BASE_URL',
    defaultBaseUrl: '',
  },
]

function getEnvValue(primary: string, fallback?: string): string | undefined {
  return process.env[primary] ?? (fallback ? process.env[fallback] : undefined)
}

function resolveActiveCase(entry: PiSmokeProviderCase): ActivePiSmokeProviderCase | undefined {
  const apiKey = getEnvValue(entry.apiKeyEnv, entry.fallbackApiKeyEnv) ?? ''
  const model = process.env[entry.modelEnv] ?? entry.defaultModel
  const baseUrl = process.env[entry.baseUrlEnv] ?? entry.defaultBaseUrl
  if (!model || !baseUrl || (!apiKey && !allowsKeylessChannel(entry.provider, baseUrl))) return undefined

  return { ...entry, apiKey, model, baseUrl }
}

function extractAssistantText(messages: SDKMessage[]): string {
  return messages
    .filter((message) => message.type === 'assistant')
    .flatMap((message) => {
      const content = (message as { message?: { content?: Array<{ type: string; text?: string }> } }).message?.content ?? []
      return content
        .filter((block) => block.type === 'text' && typeof block.text === 'string')
        .map((block) => block.text ?? '')
    })
    .join('\n')
}

function summarizeMessages(messages: SDKMessage[]): string {
  if (messages.length === 0) return '未产出任何 SDKMessage'
  return JSON.stringify(messages.map((message) => {
    if (message.type !== 'assistant') return { type: message.type }
    const assistant = message as {
      type: 'assistant'
      message?: {
        stop_reason?: string
        model?: string
        content?: Array<{ type: string; text?: string; thinking?: string; name?: string }>
      }
      error?: { message?: string; errorType?: string }
    }
    return {
      type: assistant.type,
      model: assistant.message?.model,
      stopReason: assistant.message?.stop_reason,
      error: assistant.error?.message,
      content: assistant.message?.content?.map((block) => ({
        type: block.type,
        text: block.text?.slice(0, 160),
        thinking: block.thinking?.slice(0, 160),
        name: block.name,
      })),
    }
  }), null, 2)
}

const shouldRunRealPiSmoke = process.env.PROMA_PI_REAL_API === '1'
const activeCases = shouldRunRealPiSmoke
  ? PI_SMOKE_MATRIX
    .map(resolveActiveCase)
    .filter((entry): entry is ActivePiSmokeProviderCase => entry !== undefined)
  : []

describe('Pi Runtime smoke matrix 配置', () => {
  test('matrix 覆盖所有声明支持 Pi runtime 的 provider', () => {
    expect(PI_SMOKE_MATRIX.map((entry) => entry.provider).sort()).toEqual(
      getAgentCompatibleProviders('pi').sort(),
    )
  })

  test('非 custom provider 默认 baseURL 与渠道默认值保持一致', () => {
    for (const entry of PI_SMOKE_MATRIX) {
      if (entry.provider === 'custom') continue
      expect(entry.defaultBaseUrl).toBe(PROVIDER_DEFAULT_URLS[entry.provider])
    }
  })
})

;(activeCases.length > 0 ? describe : describe.skip)('Pi Runtime 真实 API smoke', () => {
  for (const entry of activeCases) {
    test(`${entry.provider} 可以完成最小文本响应`, async () => {
      const adapter = new PiAgentAdapter()
      const messages: SDKMessage[] = []

      for await (const message of adapter.query({
        sessionId: `pi-smoke-${entry.provider}-${Date.now()}`,
        prompt: '请只回复 OK 两个字母，不要解释。',
        agentRuntime: 'pi',
        provider: entry.provider,
        apiKey: entry.apiKey,
        baseUrl: entry.baseUrl,
        model: entry.model,
        cwd: process.cwd(),
      })) {
        messages.push(message)
      }

      const assistantText = extractAssistantText(messages)
      if (assistantText.length === 0) {
        throw new Error(`${entry.provider} 未产出 assistant 文本。消息摘要：${summarizeMessages(messages)}`)
      }
      expect(assistantText.length > 0).toBe(true)
    }, 90_000)
  }
})

afterAll(() => {
  delete process.env.PROMA_TEST_CONFIG_DIR
  if (existsSync(tempConfigDir)) rmSync(tempConfigDir, { recursive: true, force: true })
})
