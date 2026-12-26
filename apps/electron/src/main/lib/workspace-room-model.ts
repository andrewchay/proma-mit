import { generateText } from 'ai'
import { createAgentAISDKModel } from '@gravitas/core/providers/ai-sdk-bridge'
import { getAgentProviderProtocol, resolveAgentRuntimeBaseUrl, type RoomAgent, type RoomAsk } from '@gravitas/shared'
import { getChannelById, decryptApiKey } from './channel-manager'
import { memberInstruction } from './workspace-room-policy'
import { roomDigest } from './workspace-room'

/** 两个独立的无工具模型调用，不拼入聊天历史、技能或工作区文件。 */
export function roomProvider(ask: RoomAsk) {
  const channel = getChannelById(ask.channelId)
  if (!channel?.enabled || !channel.models.some(m => m.id === ask.modelId && m.enabled)) throw new Error('请选择已启用的渠道和模型')
  const provider = channel.provider
  const baseUrl = resolveAgentRuntimeBaseUrl(provider, 'ai-sdk', channel.baseUrl)
  const destination = [channel.name, new URL(baseUrl).origin, ask.modelId].join(' · ')
  return {
    destination,
    fingerprint: roomDigest([channel.id, channel.updatedAt, provider, baseUrl, ask.modelId]),
    async run(agent: RoomAgent, prompt: string, signal: AbortSignal) {
      const apiKey = decryptApiKey(channel.id)
      if (!apiKey) throw new Error('渠道不可用')
      const model = createAgentAISDKModel({ provider, protocol: getAgentProviderProtocol(provider, 'ai-sdk'),
        providerName: 'proma-' + provider, apiKey, baseUrl, modelId: ask.modelId })
      const result = await generateText({ model, system: memberInstruction(agent),
        prompt, maxRetries: 0, maxOutputTokens: 1600, abortSignal: AbortSignal.any([signal, AbortSignal.timeout(90_000)]) })
      return result.text
    },
  }
}
