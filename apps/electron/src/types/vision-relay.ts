import { PROVIDER_DEFAULT_URLS } from '@gravitas/shared'

/** 兼容型号的图片能力由渠道端点决定。 */
export function resolveDeepSeekImageSupport(baseUrl: string, modelId: string): boolean | undefined {
  const id = modelId.trim().toLowerCase()
  if (/^deepseek-v4-pro(?:-0813)?$/.test(id)) return false

  const endpoint = baseUrl.trim().replace(/\/+$/, '')
  const openAI = PROVIDER_DEFAULT_URLS['deepseek-openai']
  const anthropic = PROVIDER_DEFAULT_URLS.deepseek
  const official = endpoint === openAI || endpoint === `${openAI}/v1`
    || endpoint === anthropic || endpoint === `${anthropic}/v1` || endpoint === `${anthropic}/v1/messages`
  if (official && ['deepseek-flash', 'deepseek-v4-flash', 'deepseek-v4-flash-vision-exp'].includes(id)) return true
  return undefined
}

export function isVisionRelayEligibleForModel(baseUrl: string, modelId: string): boolean {
  const support = resolveDeepSeekImageSupport(baseUrl, modelId)
  // 旧版 Flash 的第三方端点可能仍提供纯文本模型，保留用户已可配置的中转路径。
  return support === false || (support === undefined && modelId.trim().toLowerCase() === 'deepseek-v4-flash')
}
