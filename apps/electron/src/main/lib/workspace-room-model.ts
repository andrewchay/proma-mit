import { generateText, NoObjectGeneratedError, Output } from 'ai'
import { createAgentAISDKModel } from '@gravitas/core/providers/ai-sdk-bridge'
import {
  allowsKeylessChannel,
  getAgentProviderProtocol,
  resolveAgentRuntimeBaseUrl,
  type RoomAgent,
  type RoomAsk,
} from '@gravitas/shared'
import { getChannelById, decryptApiKey } from './channel-manager'
import { memberInstruction, RoomOutputLimitError } from './workspace-room-policy'
import { roomDigest } from './workspace-room'

/** 两个独立的无工具模型调用，不拼入聊天历史、技能或工作区文件。 */
export function roomProvider(ask: RoomAsk) {
  const channel = getChannelById(ask.channelId)
  if (!channel?.enabled || !channel.models.some((m) => m.id === ask.modelId && m.enabled))
    throw new Error('请选择已启用的渠道和模型')
  const provider = channel.provider
  const baseUrl = resolveAgentRuntimeBaseUrl(provider, 'ai-sdk', channel.baseUrl)
  const local = allowsKeylessChannel(provider, baseUrl)
  const ollama = local && provider === 'ollama'
  // 这些型号默认思考，推理与可见答案共用生成额度。仅对官方渠道调整，并在预览明确上限。
  const reasoning = provider === 'zhipu' && ['glm-5.3-flash', 'glm-5.4'].includes(ask.modelId)
    && baseUrl.replace(/\/$/, '') === 'https://open.bigmodel.cn/api/paas/v4'
  const maxOutputTokens = reasoning ? 16_384 : 1600
  const destination = [channel.name, new URL(baseUrl).origin, ask.modelId].join(' · ') + (reasoning ? ' · 含思考最多 16,384 输出 token' : '')
  return {
    destination,
    fingerprint: roomDigest([channel.id, channel.updatedAt, provider, baseUrl, ask.modelId, maxOutputTokens]),
    async run(agent: RoomAgent, prompt: string, signal: AbortSignal, system = memberInstruction(agent, ask.edit)) {
      const apiKey = decryptApiKey(channel.id) || (local ? 'local' : '')
      if (!apiKey) throw new Error('渠道不可用')
      const model = createAgentAISDKModel({
        provider,
        protocol: getAgentProviderProtocol(provider, 'ai-sdk'),
        providerName: 'proma-' + provider,
        apiKey,
        baseUrl,
        modelId: ask.modelId,
      })
      const result = await generateText({
        model,
        system,
        // 本机 Ollama 的思考输出与正文共用上限，短结构化答复需留出完整交卷空间。
        ...(ollama
          ? { output: Output.json(), providerOptions: { openai: { reasoningEffort: 'none' } }, temperature: 0 }
          : {}),
        prompt,
        maxRetries: 0,
        maxOutputTokens,
        abortSignal: AbortSignal.any([signal, AbortSignal.timeout(reasoning ? 240_000 : 90_000)]),
      }).catch((cause: unknown) => {
        // 本机 JSON 模式可能在 SDK 返回正文之前即拒绝非法对象。
        if (NoObjectGeneratedError.isInstance(cause)) return { finishReason: 'error', text: '' }
        throw cause
      })
      if (result.finishReason === 'length') throw new RoomOutputLimitError()
      return result.text
    },
  }
}
