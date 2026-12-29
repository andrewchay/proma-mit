import { resolveChannelContextWindow, resolveCatalogContextWindow } from '../model-context-capability'
import { resolvePiBaseUrl } from './pi-runtime-base-url'
export { resolvePiBaseUrl } from './pi-runtime-base-url'
import { join } from 'node:path'
import type { Api, Model } from '@earendil-works/pi-ai'
import type { ModelRuntime } from '@earendil-works/pi-coding-agent'
import type { ProviderType } from '@gravitas/shared'
import { allowsKeylessChannel, resolveAgentWireProtocol, PROVIDER_DEFAULT_URLS, resolveKimiRequiredThinkingProfile } from '@gravitas/shared'
import { getConfigDir } from '../config-paths'
import { getEffectiveProxyUrl } from '../proxy-settings-service'
import { loadPiCodingAgent } from './pi-sdk-loader'
import { resolveDeepSeekImageSupport } from '../../../types/vision-relay'

export interface PiModelRegistrationInput {
  sessionId: string
  provider: ProviderType
  apiKey: string
  baseUrl: string
  modelId: string
  channelId?: string
}

export interface PiModelRegistration {
  modelRuntime: ModelRuntime
  providerId: string
  model: Model<Api>
  agentDir: string
}

interface PiProviderConfigInput {
  name?: string
  baseUrl?: string
  apiKey?: string
  api?: Api
  authHeader?: boolean
  headers?: Record<string, string>
  compat?: Model<Api>['compat']
  models?: Array<{
    id: string
    name: string
    api?: Api
    baseUrl?: string
    reasoning: boolean
    thinkingLevelMap?: Model<Api>['thinkingLevelMap']
    input: ('text' | 'image')[]
    cost: Model<Api>['cost']
    contextWindow: number
    maxTokens: number
    headers?: Record<string, string>
    compat?: Model<Api>['compat']
  }>
}

export function resolvePiApi(provider: ProviderType): Api {
  switch (resolveAgentWireProtocol(provider, 'pi')) {
    case 'openai-responses': return 'openai-responses'
    case 'openai-codex-responses': return 'openai-codex-responses'
    case 'google-generative': return 'google-generative-ai'
    case 'openai-chat': return 'openai-completions'
    case 'anthropic-messages': return 'anthropic-messages'
  }
  throw new Error(`Pi 不支持渠道 ${provider} 的请求协议`)
}

export function shouldUsePiAuthHeader(provider: ProviderType): boolean {
  return provider !== 'google'
}

export function resolvePiMaxTokens(provider: ProviderType): number {
  if (provider === 'qwen') return 16_384
  if (provider === 'kimi-coding') return 32_768
  return 64_000
}

/**
 * 按模型 ID 推断 contextWindow（Pi SDK 自动压缩阈值依赖此值）。
 *
 * 按精确型号查询厂商目录；未收录型号回退到 256K。
 */
export function inferPiContextWindow(modelId: string | undefined | null): number {
  return resolveCatalogContextWindow('kimi-api', modelId ?? '').contextWindow
}

export function resolvePiInputModalities(
  provider: ProviderType,
  modelId: string,
  baseUrl = PROVIDER_DEFAULT_URLS[provider],
): ('text' | 'image')[] {
  if (resolveDeepSeekImageSupport(baseUrl, modelId) === false) return ['text']
  if (provider !== 'kimi-coding') return ['text', 'image']

  const normalizedModelId = modelId.trim().toLowerCase()
  return normalizedModelId === 'k3'
    || normalizedModelId === 'k3-256k'
    || normalizedModelId === 'kimi-k3'
    ? ['text', 'image']
    : ['text']
}

type PiModelCost = Model<Api>['cost']

/**
 * 请求级费用闸门的价格输入。
 * 仅当渠道端点是该 provider 的官方默认地址且 Pi 目录收录该模型时使用目录价；
 * 第三方中转或未收录模型保持 0，闸门会将其视为“实际支出未知”并失败关闭。
 */
export async function resolvePiModelCost(provider: ProviderType, baseUrl: string, modelId: string): Promise<PiModelCost> {
  const unknownCost: PiModelCost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
  const official = PROVIDER_DEFAULT_URLS[provider]
  if (!official || baseUrl !== official) return unknownCost
  const { getBuiltinModel } = await import('@earendil-works/pi-ai/providers/all')
  const lookup = getBuiltinModel as unknown as (catalogProvider: string, id: string) => { cost?: PiModelCost } | undefined
  const cost = lookup(provider, modelId)?.cost
  if (!cost) return unknownCost
  return { input: cost.input, output: cost.output, cacheRead: cost.cacheRead, cacheWrite: cost.cacheWrite }
}

function buildPiModelConfig(input: PiModelRegistrationInput, api: Api, baseUrl: string, cost: PiModelCost, contextWindow: number): NonNullable<PiProviderConfigInput['models']>[number] {
  const model: NonNullable<PiProviderConfigInput['models']>[number] = {
    id: input.modelId,
    name: input.modelId,
    api,
    baseUrl,
    reasoning: true,
    input: resolvePiInputModalities(input.provider, input.modelId, baseUrl),
    cost,
    contextWindow,
    maxTokens: Math.min(resolvePiMaxTokens(input.provider), Math.max(1, Math.floor(contextWindow / 4))),
  }

  if (input.provider === 'google') {
    model.thinkingLevelMap = { off: null }
  }

  if (input.provider === 'kimi-coding') {
    model.headers = { 'User-Agent': 'KimiCLI/1.5' }
    model.compat = { allowEmptySignature: true, forceAdaptiveThinking: true } as Model<Api>['compat']
  }

  if (input.provider === 'qwen') {
    model.reasoning = input.modelId.startsWith('qwen3')
    model.compat = {
      supportsStore: false,
      supportsDeveloperRole: false,
      supportsReasoningEffort: false,
      supportsUsageInStreaming: false,
      supportsStrictMode: false,
      maxTokensField: 'max_tokens',
      ...(input.modelId.startsWith('qwen3') ? { thinkingFormat: 'qwen' } : {}),
    } as Model<Api>['compat']
  }

  return model
}

export function resolvePiProviderId(provider: ProviderType, sessionId: string): string {
  return `proma-${provider}-${sessionId}`.replace(/[^A-Za-z0-9_-]/g, '-')
}

export async function registerPiModelFromChannel(input: PiModelRegistrationInput): Promise<PiModelRegistration> {
  const agentDir = join(getConfigDir(), 'pi-runtime')
  if (input.provider === 'openai-codex') {
    if (!input.channelId) throw new Error('ChatGPT 订阅需要渠道 ID')
    const { createCodexRuntime } = await import('./codex-runtime')
    const modelRuntime = await createCodexRuntime(input.channelId)
    const model = modelRuntime.getModel('openai-codex', input.modelId)
    if (!model) throw new Error(`ChatGPT 订阅不支持模型 ${input.modelId}，请刷新模型列表`)
    return { modelRuntime, providerId: 'openai-codex', model, agentDir }
  }
  const capability = await resolveChannelContextWindow(input)
  const providerId = resolvePiProviderId(input.provider, input.sessionId)
  const api = resolvePiApi(input.provider)
  const baseUrl = resolvePiBaseUrl(input.provider, input.baseUrl)
  const local = allowsKeylessChannel(input.provider, baseUrl)
  // Pi SDK 的 Chat Completions 客户端要求非空字符串，本机免密连接使用占位值。
  const apiKey = input.apiKey || (local ? 'local' : '')
  const { ModelRuntime } = await loadPiCodingAgent()

  // Pi 模型请求跟随 Proma 代理设置（Pi SDK 支持通过 env 传递代理变量）
  const proxyUrl = local ? undefined : await getEffectiveProxyUrl()
  const proxyEnv = proxyUrl?.trim()
    ? { HTTPS_PROXY: proxyUrl.trim(), HTTP_PROXY: proxyUrl.trim() }
    : undefined

  const modelRuntime = await ModelRuntime.create({
    authPath: join(agentDir, 'auth.json'),
    modelsPath: null,
    allowModelNetwork: false,
    ...(proxyEnv ? { env: proxyEnv } : {}),
  })

  const channelModel = buildPiModelConfig(input, api, baseUrl, await resolvePiModelCost(input.provider, baseUrl, input.modelId), capability.contextWindow)
  // 同名中转或不同协议的思考参数可能不同，只继承匹配的官方目录约束。
  const official = PROVIDER_DEFAULT_URLS[input.provider]
  if (official && baseUrl === resolvePiBaseUrl(input.provider, official)) {
    const catalogProvider = input.provider === 'openai-responses' ? 'openai'
      : input.provider === 'deepseek-openai' ? 'deepseek'
      : input.provider === 'zhipu' ? 'zai' : input.provider
    const builtin = modelRuntime.getModel(catalogProvider, input.modelId)
    if (builtin?.thinkingLevelMap && (builtin.api === api || catalogProvider === 'openai')) {
      channelModel.thinkingLevelMap = builtin.thinkingLevelMap
    }
  }
  if (resolveKimiRequiredThinkingProfile(input.modelId)) {
    // Pi 根据映射裁剪可选档位。没有 max 映射的自定义模型会被 SDK 降为 high。
    channelModel.thinkingLevelMap = { off: null, minimal: null, low: 'low', medium: null, high: 'high', xhigh: null, max: 'max' }
    if (api === 'anthropic-messages') {
      channelModel.compat = { ...channelModel.compat, forceAdaptiveThinking: true } as Model<Api>['compat']
    }
  }
  const config: PiProviderConfigInput = {
    name: `Proma ${input.provider}`,
    baseUrl,
    api,
    apiKey,
    authHeader: shouldUsePiAuthHeader(input.provider),
    models: [channelModel],
  }

  modelRuntime.registerProvider(providerId, config)
  await modelRuntime.setRuntimeApiKey(providerId, apiKey)

  const model = modelRuntime.getModel(providerId, input.modelId)
  if (!model) {
    throw new Error(`Pi Runtime 模型注册失败：${providerId}/${input.modelId}`)
  }

  return { modelRuntime, providerId, model, agentDir }
}

/** ChatGPT (Codex) 订阅的 Pi SDK 内置模型目录（无需登录凭据即可列出）。 */
export async function listCodexModels(): Promise<{ id: string; name: string }[]> {
  const { getModels } = await loadPiAiCompat()
  return [...getModels('openai-codex')].map((m) => ({ id: m.id, name: m.name }))
}

async function loadPiAiCompat(): Promise<{ getModels: (providerId: string) => Iterable<{ id: string; name: string }> }> {
  // pi-ai 的 models.generated 提供 per-provider 目录；经 pi-coding-agent 的 SDK 出口加载
  const sdk = await loadPiCodingAgent()
  const runtime = await sdk.ModelRuntime.create({ allowModelNetwork: false })
  const models = runtime.getModels('openai-codex')
  return { getModels: () => models }
}
