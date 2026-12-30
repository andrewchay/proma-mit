import { legacyVideoProvider, listMediaModels } from '@gravitas/core/media'
import type { Channel, EditorialVideoEngine, EditorialVideoOption } from '@gravitas/shared'
import { listConfiguredChannels } from '../../channel-manager'
import { resolveVideoEngineConfig, selectableVideoModels, type ResolvedVideoEngineConfig } from './video-credential-resolver'

const engines = [
  { engine: 'seedance', label: 'Seedance', providers: ['doubao'] },
  { engine: 'minimax-h3', label: 'MiniMax', providers: ['minimax-video', 'minimax'] },
] as const

function toVideoOption(
  engine: EditorialVideoEngine, label: string, config: ResolvedVideoEngineConfig, channel?: Channel,
): EditorialVideoOption | undefined {
  if (!config.apiKey || !config.model || config.channelId !== channel?.id) return undefined
  const provider = legacyVideoProvider(engine)
  const operations = provider ? listMediaModels([{
    channelId: config.channelId ?? 'environment',
    provider,
    enabled: true,
    models: [config.model],
  }], { kind: 'video' }).map(entry => entry.operation).filter(operation => operation === 'text' || operation === 'frames') : []
  return {
    engine,
    model: config.model,
    channelId: channel?.id,
    channelUpdatedAt: channel?.updatedAt,
    label: channel?.name ? label + ' · ' + channel.name : label + ' · 环境变量',
    availability: channel ? 'configured' : 'environment',
    operations,
  }
}

/** 工作台与 Agent 共用可选项，凭据和端点始终留在主进程。 */
export function listEditorialVideoOptions(): EditorialVideoOption[] {
  const channels = listConfiguredChannels()
  const options: EditorialVideoOption[] = []
  for (const { engine, label, providers } of engines) {
    const candidates = channels.filter(channel => channel.enabled && providers.some(provider => channel.provider === provider))
    for (const channel of candidates) {
      const config = resolveVideoEngineConfig(engine, channel.id, channels)
      for (const model of selectableVideoModels(config, channel)) {
        const option = toVideoOption(engine, label, { ...config, model }, channel)
        if (option) options.push(option)
      }
    }
    const fallback = resolveVideoEngineConfig(engine, undefined, channels)
    if (fallback.source === 'env') {
      const option = toVideoOption(engine, label, fallback)
      if (option) options.push(option)
    }
  }
  return options
}
