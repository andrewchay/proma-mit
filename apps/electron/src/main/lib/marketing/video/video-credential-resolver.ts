/**
 * 视频引擎凭据解析器 — 渠道（模型配置页）优先，环境变量兜底
 *
 * 视频生成（Seedance / MiniMax H3）不再直接依赖 process.env，
 * 而是优先从「模型配置页」渠道中解析：
 *   - seedance    → doubao 渠道（火山方舟），apiKey + baseUrl（归一化 /api/v3）
 *   - minimax-h3  → minimax 渠道，apiKey + 视频专用 baseUrl（/anthropic → /v1）
 *
 * 未找到可用渠道时回退到旧的 process.env.VOLCENGINE_API_KEY / MINIMAX_API_KEY。
 */
import { listChannels, listConfiguredChannels, decryptApiKey } from '../../channel-manager'
import type { Channel, EditorialVideoEngine, EditorialVideoSelection } from '@gravitas/shared'
import type { VideoEngineConfig } from './video-generation-service'

// ============================================================
// 常量
// ============================================================

/** 火山方舟默认 Base URL（与 doubao 渠道预设一致） */
const ARK_DEFAULT_BASE_URL = 'https://ark.cn-beijing.volces.com/api/v3'

/** MiniMax 视频 API 默认 Base URL */

/** Seedance 默认模型（doubao 渠道未显式配置 seedance 模型时使用） */
export const SEEDANCE_DEFAULT_MODEL = 'doubao-seedance-2-5-260628'

// ============================================================
// 类型
// ============================================================

export interface ResolvedVideoEngineConfig extends VideoEngineConfig {
  /** 凭据来源：channel = 渠道配置，env = 环境变量 */
  source: 'channel' | 'env'
  /** 命中的渠道 ID（source === 'channel' 时存在） */
  channelId?: string
  /** 命中的渠道名称 */
  channelName?: string
  channelUpdatedAt?: number
  /** 当前引擎选中的模型 ID */
  model?: string
}

// ============================================================
// 工具函数
// ============================================================

/** 归一化火山方舟 Base URL：保证以 /api/v3 结尾 */
function normalizeArkBaseUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '')
  if (/\/api\/v\d+$/.test(trimmed)) return trimmed
  try {
    const pathname = new URL(trimmed).pathname
    if (pathname !== '/' && pathname !== '') return trimmed
  } catch {
    // 非法 URL 原样返回，交由引擎调用报错
  }
  return `${trimmed}/api/v3`
}


/** 安全解密渠道 key（解密失败按无凭据处理） */
function safeDecryptApiKey(channelId: string): string {
  try {
    return decryptApiKey(channelId)
  } catch (error) {
    console.warn('[视频凭据] 渠道 API Key 解密失败:', (error as Error).message)
    return ''
  }
}

/** 在渠道中查找第一个 enabled 且 key 非空的指定 provider 渠道；可指定 channelId 精确命中 */
function findUsableChannel(
  provider: Channel['provider'],
  pickModel: ((models: Channel['models']) => string | undefined) | undefined,
  channelId: string | undefined,
  channels: readonly Channel[],
): { id: string; name: string; updatedAt: number; baseUrl: string; apiKey: string; model?: string } | undefined {
  for (const ch of channels) {
    if (channelId && ch.id !== channelId) continue
    if (!ch.enabled) continue
    if (ch.provider !== provider) continue
    const key = safeDecryptApiKey(ch.id)
    if (!key) continue
    return {
      id: ch.id,
      name: ch.name,
      updatedAt: ch.updatedAt,
      baseUrl: ch.baseUrl,
      apiKey: key,
      model: pickModel?.(ch.models),
    }
  }
  return undefined
}

// ============================================================
// 解析器
// ============================================================

/** 从 doubao 渠道模型中挑选 seedance 系列模型 ID（用于视频生成） */
function pickSeedanceModel(models: Channel['models']): string | undefined {
  const seedance = models.find((m) => m.enabled && /seedance/i.test(m.id)) ?? models.find((m) => /seedance/i.test(m.id))
  return seedance?.id
}

/** 解析 Seedance（火山方舟）引擎配置：doubao 渠道优先，环境变量兜底 */
export function resolveSeedanceConfig(channelId?: string, channels = listChannels()): ResolvedVideoEngineConfig {
  const ch = findUsableChannel('doubao', pickSeedanceModel, channelId, channels)
  if (ch) {
    return {
      apiKey: ch.apiKey,
      baseUrl: normalizeArkBaseUrl(ch.baseUrl),
      source: 'channel',
      channelId: ch.id,
      channelName: ch.name,
      channelUpdatedAt: ch.updatedAt,
      model: ch.model ?? SEEDANCE_DEFAULT_MODEL,
    }
  }

  return {
    apiKey: process.env.VOLCENGINE_API_KEY ?? '',
    baseUrl: ARK_DEFAULT_BASE_URL,
    source: 'env',
    model: SEEDANCE_DEFAULT_MODEL,
  }
}

/** MiniMax 视频 V2 默认根（国内站） */
const MINIMAX_VIDEO_V2_DEFAULT = 'https://api.minimax.cn/v2'

/** 从渠道 baseUrl 归一化出 V2 根（兼容误填 /anthropic、/v1、/v2 结尾） */
function deriveMiniMaxVideoV2BaseUrl(baseUrl: string): string {
  const bare = baseUrl.trim().replace(/\/+$/, '').replace(/\/(v\d+|anthropic)$/, '')
  return `${bare}/v2`
}

/** 从渠道模型中挑选 H3 系模型（缺省用官方 MiniMax-H3） */
function pickMiniMaxVideoModel(models: Channel['models']): string | undefined {
  return (models.find((m) => m.enabled && /H3/i.test(m.id)) ?? models.find((m) => /H3/i.test(m.id)))?.id
}

/** 解析 MiniMax H3 引擎配置：minimax-video 渠道优先 → minimax 渠道 → 环境变量兜底 */
export function resolveMiniMaxConfig(channelId?: string, channels = listChannels()): ResolvedVideoEngineConfig {
  const videoCh = findUsableChannel('minimax-video', pickMiniMaxVideoModel, channelId, channels)
  if (videoCh) {
    return {
      apiKey: videoCh.apiKey,
      baseUrl: deriveMiniMaxVideoV2BaseUrl(videoCh.baseUrl),
      source: 'channel',
      channelId: videoCh.id,
      channelName: videoCh.name,
      channelUpdatedAt: videoCh.updatedAt,
      model: videoCh.model ?? 'MiniMax-H3',
    }
  }
  const ch = findUsableChannel('minimax', undefined, channelId, channels)
  if (ch) {
    return {
      apiKey: ch.apiKey,
      baseUrl: deriveMiniMaxVideoV2BaseUrl(ch.baseUrl),
      source: 'channel',
      channelId: ch.id,
      channelName: ch.name,
      channelUpdatedAt: ch.updatedAt,
      model: 'MiniMax-H3',
    }
  }

  return {
    apiKey: process.env.MINIMAX_API_KEY ?? '',
    baseUrl: MINIMAX_VIDEO_V2_DEFAULT,
    source: 'env',
    model: 'MiniMax-H3',
  }
}

/** 按引擎解析配置；可显式指定渠道 ID（缺省自动选首个可用渠道） */
export function resolveVideoEngineConfig(
  engine: EditorialVideoEngine,
  channelId?: string,
  channels?: Channel[],
): ResolvedVideoEngineConfig {
  return engine === 'minimax-h3' ? resolveMiniMaxConfig(channelId, channels) : resolveSeedanceConfig(channelId, channels)
}

/** 兼容旧配置的缺省模型，有显式 Seedance 列表时仅允许启用项。 */
export function selectableVideoModels(config: ResolvedVideoEngineConfig, channel?: Channel): string[] {
  if (!config.model) return []
  const explicit = channel?.provider === 'doubao' ? channel.models.filter(m => /seedance/i.test(m.id)) : []
  const candidates = explicit.length ? explicit.filter(m => m.enabled).map(m => m.id) : [config.model]
  return [...new Set(candidates)].filter(id => !channel?.models.some(m => m.id === id && m.enabled === false))
}

/** 使用提交时的渠道快照校验选项，避免旧选项转到其他凭据、模型或渠道。 */
export function resolveSelectedVideoEngine(selection: EditorialVideoSelection): ResolvedVideoEngineConfig {
  const channels = listConfiguredChannels()
  const config = resolveVideoEngineConfig(selection.engine, selection.channelId, channels)
  const channel = channels.find(candidate => candidate.id === selection.channelId)
  if (!config.apiKey || config.channelId !== selection.channelId || !selectableVideoModels(config, channel).includes(selection.model)
    || config.channelUpdatedAt !== selection.channelUpdatedAt) {
    throw new Error('所选视频渠道或模型已变更，请刷新后重新选择')
  }
  return { ...config, model: selection.model }
}
