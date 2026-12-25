/**
 * 评测运行器：把评测闭环接到真实渠道与真实模型。
 *
 * 提供三样生产接入件：
 * 1. `resolveEvalChannel(benchmark)` —— 解析评测用的渠道与凭据（benchmark.runtime.channelId 优先，
 *    否则用应用默认 Agent 渠道）。
 * 2. `buildEvalDelegate(channelInfo)` —— 生成一个真实 SubAgentDelegate：内部用
 *    `ProviderAgnosticAgentAdapter.query` 在隔离沙箱 cwd 里跑被测子代理，返回其文本输出。
 * 3. `buildBuiltinStateGuard(targetAgentId)` —— 对内置 sub-agent（buildBuiltinAgents）做
 *    版本化快照/候选应用/回滚的 StateGuard。
 *
 * 与现有主路径解耦：评测完全旁路，不写入用户真实 session；只在评测沙箱运行。
 */

import { getChannelById, decryptApiKey } from '../../channel-manager'
import { getSettings } from '../../settings-service'
import { ProviderAgnosticAgentAdapter } from '../../adapters/provider-agnostic-agent-adapter'
import { resolveAgentRuntimeBaseUrl } from '@gravitas/shared'
import type { ProviderType } from '@gravitas/shared'
import type { SubAgentDelegate } from './evaluator'
import type { BenchmarkConfig } from './types'
import { openTrace } from './trace-writer'
import { resolveEvalTargetCapability } from './eval-target-capability'

// 内置 sub-agent 状态快照/回滚（纯逻辑）
import { readBuiltinPrompt } from './builtin-agent-state'
export { buildBuiltinStateGuard, readBuiltinPrompt } from './builtin-agent-state'

/** 评测渠道依赖（由 resolveEvalChannel 组装，注入 delegate）。 */
export interface EvalChannelInfo {
  channelId: string
  provider: ProviderType
  apiKey: string
  baseUrl: string
  modelId: string
}

/** 解析评测渠道。 */
export function resolveEvalChannel(benchmark: BenchmarkConfig): EvalChannelInfo {
  const channelId = benchmark.runtime.channelId ?? getSettings().agentChannelId
  if (!channelId) {
    throw new Error('没有可用 Agent 渠道：请在设置中选择默认 Agent 渠道，或在 benchmark.runtime.channelId 指定')
  }
  const channel = getChannelById(channelId)
  if (!channel) throw new Error(`评测渠道不存在: ${channelId}`)
  const modelId = benchmark.runtime.modelId || channel.models.find((m) => m.enabled)?.id
  if (!modelId) throw new Error(`评测渠道 ${channel.name} 未配置可用模型`)
  return {
    channelId,
    provider: channel.provider,
    apiKey: decryptApiKey(channelId),
    baseUrl: resolveAgentRuntimeBaseUrl(channel.provider, 'proma', channel.baseUrl),
    modelId,
  }
}

/**
 * 评判独立性判定（纯函数，可单测）。
 *
 * 综述基准（arXiv:2607.13104 §8.1.2）：驱动更新的 judge 与报告终值的 judge 必须独立，
 * 否则形成自我确认循环。保守要求模型标识不同；这只是配置区分，不证明实际独立性。
 */
export function computeJudgeIndependence(
  evalChannel: Pick<EvalChannelInfo, 'channelId' | 'modelId'>,
  judgeChannel: Pick<EvalChannelInfo, 'channelId' | 'modelId'>,
): boolean {
  const testedModel = evalChannel.modelId.trim().toLowerCase(), judgeModel = judgeChannel.modelId.trim().toLowerCase()
  return Boolean(testedModel && judgeModel && testedModel !== judgeModel)
}

/**
 * 解析评判渠道（benchmark.judgeRuntime 存在时）。
 *
 * 未指定 channelId 时沿用 benchmark.runtime.channelId ?? 全局默认渠道；
 * 未指定 modelId 时用该渠道第一个 enabled 模型。
 * 返回 null 表示未配置模型评判；只有未指定评判函数时才使用规则打分。
 */
export function resolveJudgeChannel(
  benchmark: BenchmarkConfig,
  evalChannel: EvalChannelInfo,
): { channel: EvalChannelInfo; independent: boolean } | null {
  const judgeRef = benchmark.judgeRuntime
  if (!judgeRef) return null
  const channelId = judgeRef.channelId ?? benchmark.runtime.channelId ?? getSettings().agentChannelId
  if (!channelId) {
    throw new Error('没有可用评判渠道：请在设置中选择默认 Agent 渠道，或在 benchmark.judgeRuntime.channelId 指定')
  }
  const channel = getChannelById(channelId)
  if (!channel) throw new Error(`评判渠道不存在: ${channelId}`)
  const modelId = judgeRef.modelId || channel.models.find((m) => m.enabled)?.id
  if (!modelId) throw new Error(`评判渠道 ${channel.name} 未配置可用模型`)
  const judgeChannel: EvalChannelInfo = {
    channelId,
    provider: channel.provider,
    apiKey: decryptApiKey(channelId),
    baseUrl: resolveAgentRuntimeBaseUrl(channel.provider, 'proma', channel.baseUrl),
    modelId,
  }
  return { channel: judgeChannel, independent: computeJudgeIndependence(evalChannel, judgeChannel) }
}

/**
 * 生成真实 SubAgentDelegate：在隔离沙箱里运行被测子代理，并把完整决策序列写入 per-run trace。
 * 系统提示 = 内置子代理 prompt + 评测任务（协议返回在 prompt 内已要求）。
 */
export function buildEvalDelegate(channel: EvalChannelInfo, defaultTarget?: import('./types').EvalTarget): SubAgentDelegate {
  return async (input) => {
    // 每个 Case 都创建独立 adapter。评测会连续执行多个 Case，复用已 dispose 的 adapter
    // 会导致后续 Case 在模型请求前失败并被误记为 0 分。
    const adapter = new ProviderAgnosticAgentAdapter()
    const ctx = { provider: channel.provider, apiKey: channel.apiKey, baseUrl: channel.baseUrl, model: channel.modelId }
    const messages: import('@gravitas/shared').SDKMessage[] = []
    const runId = input.runId ?? `eval-${Date.now()}`
    const target = input.target ?? defaultTarget ?? { type: 'agent' as const, id: input.agentName }
    const capability = resolveEvalTargetCapability(target)
    // 打开 per-run trace（写入完整决策序列，供回放/诊断/自演化 evidence）
    const trace = openTrace({
      runId,
      benchmarkId: '',
      caseId: '',
      run: 0,
      agentVersion: 0,
      model: ctx.model,
      systemPrompt: input.systemPrompt ?? capability.systemPrompt,
      createdAt: new Date().toISOString(),
    })
    try {
      trace.appendRaw({
        event: 'resolved_eval_target',
        target: capability.target,
        source: capability.source,
        version: capability.version,
        contentHash: capability.contentHash,
        registeredToolNames: capability.runtimeTools.map((tool) => tool.name),
      })
      for await (const msg of adapter.query({
        sessionId: runId,
        prompt: input.task,
        model: ctx.model,
        provider: ctx.provider,
        apiKey: ctx.apiKey,
        baseUrl: ctx.baseUrl,
        cwd: input.workspaceDir,
        // 系统提示 = 被测能力目录内容；候选 systemPrompt 仅在自演化时覆盖它。
        systemPrompt: input.systemPrompt ?? capability.systemPrompt,
        historyMessages: [],
        runtimeTools: capability.runtimeTools,
        // 员工样本只评测冻结的文本策略，不能注入工作区工具、路径或额外指令。
        ...(target.type === 'employee_capability' ? { disableTools: true, systemPromptMode: 'direct' as const } : {}),
        permissionMode: 'bypassPermissions',
        maxTurns: input.maxTurns ?? 12,
        abortSignal: input.abortSignal,
      })) {
        messages.push(msg)
        // 逐条写入 trace（含 tool_use / tool_result 决策序列）
        trace.append(msg)
      }
      // 回收集合 assistant 文本
      const texts: string[] = []
      for (const msg of messages) {
        if (msg.type === 'assistant') {
          const content = (msg as { message?: { content?: unknown } }).message?.content
          if (Array.isArray(content)) {
            for (const block of content as Array<{ type?: string; text?: string }>) {
              if (block?.type === 'text' && typeof block.text === 'string') texts.push(block.text)
            }
          }
        }
      }
      if (target.type === 'employee_capability' && !texts.some(text => text.trim())) throw new Error('员工评测未返回正文')
      return { text: texts.join('\n\n') || '（评测：子代理未返回文本）', trace: { runId, tracePath: trace.tracePath } }
    } finally {
      trace.close()
      adapter.dispose()
    }
  }
}
