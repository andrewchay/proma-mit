import type { AgentRuntime, Channel } from '@gravitas/shared'
import { isAgentCompatibleProvider } from '@gravitas/shared'

export function getAgentRuntimeChannelIds(
  channels: Channel[],
  claudeRuntimeChannelIds: string[],
  runtime: AgentRuntime = 'claude',
): string[] {
  return channels
    .filter((channel) => {
      if (!channel.enabled || !channel.models.some((model) => model.enabled)) return false
      if (!isAgentCompatibleProvider(channel.provider, runtime)) return false
      if (runtime === 'claude') return claudeRuntimeChannelIds.includes(channel.id)
      return true
    })
    .map((channel) => channel.id)
}

export function isAgentRuntimeChannelUsable(
  channels: Channel[],
  channelId: string | null | undefined,
  claudeRuntimeChannelIds: string[],
  runtime: AgentRuntime = 'claude',
): boolean {
  if (!channelId) return false
  return getAgentRuntimeChannelIds(channels, claudeRuntimeChannelIds, runtime).includes(channelId)
}

export type ModelChoice = { channelId: string; modelId: string }

/** 不能用另一个渠道的同名模型，也不能用同渠道的已停用模型。 */
export function hasEnabledModel(channels: Channel[], allowed: string[], choice: ModelChoice): boolean {
  return allowed.includes(choice.channelId) && channels.some(c => c.id === choice.channelId && c.enabled
    && c.models.some(m => m.id === choice.modelId && m.enabled))
}
