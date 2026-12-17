import catalog from './model-context-catalog.generated.json'
import type { ChannelModel, ModelContextCapability, ProviderType } from '@gravitas/shared'
import { resolveModelContextCapability } from '@gravitas/shared'

// Pi 1.10 移除的旧型号沿用 1.5 的精确窗口，避免旧渠道误用更大的默认值。
const legacyWindows: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  'anthropic': {
    'claude-sonnet-4-5': 200000,
    'claude-sonnet-4-5-20250929': 200000
  },
  'google': {
    'gemini-2.5-computer-use-preview-10-2025': 128000,
    'gemini-3.1-flash-lite-preview': 1048576
  },
  'openai': {
    'gpt-4': 8192,
    'gpt-4-turbo': 128000,
    'gpt-4.1-nano': 1047576,
    'gpt-4o-2024-05-13': 128000,
    'gpt-5-chat-latest': 128000,
    'gpt-5.3-codex-spark': 128000,
    'o1': 200000,
    'o1-pro': 200000,
    'o3-mini': 200000,
    'o4-mini': 200000
  },
  'qwen-token-plan': {
    'kimi-k2.5': 262144,
  }
}

/** 精确查询厂商目录；协议类型与模型厂商可以不同。 */
export function resolveCatalogContextWindow(provider: ProviderType, modelId: string): ModelContextCapability {
  const windows: Readonly<Record<string, Readonly<Record<string, number>>>> = catalog.windows
  const originalId = modelId.trim().replace(/^models\//i, '').split('/').at(-1) ?? ''
  const vendorId = originalId.toLowerCase()
  const vendor = vendorId.startsWith('gemini-') ? 'google'
    : vendorId.startsWith('claude-') ? 'anthropic'
    : /^(gpt-|o[134](?:-|$))/.test(vendorId) ? 'openai'
    : vendorId.startsWith('deepseek-') ? 'deepseek'
    : vendorId.startsWith('glm-') ? 'zai'
    : vendorId.startsWith('minimax-') ? 'minimax'
    : provider === 'zhipu' ? 'zai'
    : provider === 'deepseek-openai' ? 'deepseek' : undefined
  const catalogProvider = vendor ?? provider
  const models = windows[catalogProvider] ?? {}
  const contextWindow = models[originalId] ?? models[vendorId]
    ?? Object.entries(models).find(([id]) => id.toLowerCase() === vendorId)?.[1]
    ?? legacyWindows[catalogProvider]?.[vendorId]
  if (contextWindow && Number.isSafeInteger(contextWindow) && contextWindow > 0) {
    return { contextWindow, source: 'catalog' }
  }
  return resolveModelContextCapability({ provider, modelId })
}

/** 先使用渠道配置与 API 元数据，再查厂商目录。 */
export async function resolveChannelContextWindow(input: {
  provider: ProviderType
  modelId: string
  channelId?: string
}): Promise<ModelContextCapability> {
  let configured: ChannelModel | undefined
  if (input.channelId) {
    const { getChannelById } = await import('./channel-manager')
    configured = getChannelById(input.channelId)?.models.find((model) => model.id === input.modelId)
  }
  const capability = resolveModelContextCapability({ provider: input.provider, modelId: input.modelId, ...configured })
  if (capability.source === 'override' || capability.source === 'api' || configured?.contextWindowSource === 'catalog') return capability
  return resolveCatalogContextWindow(input.provider, input.modelId)
}


export function modelContextEndpoint(provider: ProviderType, baseUrl: string): string {
  return JSON.stringify([provider, baseUrl.trim().replace(/\/+$/, '')])
}

/** 旧配置读取时补齐目录值；不写盘，也不覆盖 API 元数据和手动值。 */
export function enrichModelContexts(provider: ProviderType, models: ChannelModel[]): ChannelModel[] {
  return models.map((model) => {
    if (model.contextWindowSource === 'api' && typeof model.contextWindow === 'number' && Number.isSafeInteger(model.contextWindow) && model.contextWindow > 0) return model
    const capability = resolveCatalogContextWindow(provider, model.id)
    return capability.source === 'catalog'
      ? { ...model, contextWindow: capability.contextWindow, contextWindowSource: 'catalog' }
      : model
  })
}
