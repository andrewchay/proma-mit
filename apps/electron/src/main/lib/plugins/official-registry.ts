import type { PluginManifest } from '@gravitas/shared'
import type { BuiltinPluginRuntime } from '../plugin-manager'

// ===== 内置插件注册表 =====

/** 灵动岛插件运行时（联动 dynamic-island-service） */
function dynamicIslandRuntime(): BuiltinPluginRuntime {
  const manifest: PluginManifest = {
    schemaVersion: 1,
    id: 'com.gravitas.dynamic-island',
    version: '1.0.0',
    name: '灵动岛通知',
    description: '在 macOS 刘海下方显示 Agent 任务状态、审批提醒与完成通知',
    publisher: 'Proma',
    platforms: ['darwin'],
    activationEvents: ['onAppReady'],
    subscriptions: ['app.started', 'app.progress', 'app.waiting_action', 'app.completed', 'app.failed'],
    surfaces: ['overlay', 'settings'],
    permissions: {
      events: true,
      overlay: true,
      openSession: true,
    },
    entrypoints: {},
  }
  return {
    manifest,
    isEnabled: () => {
      try {
        // 延迟 require 避免循环依赖
        const { isDynamicIslandPrimary } = require('../dynamic-island/dynamic-island-service') as { isDynamicIslandPrimary: () => boolean }
        return isDynamicIslandPrimary()
      } catch {
        return false
      }
    },
    setEnabled: async (enabled) => {
      try {
        const { getDynamicIslandService } = require('../dynamic-island/dynamic-island-service') as { getDynamicIslandService: () => { setEnabled: (enabled: boolean) => Promise<unknown> } }
        await getDynamicIslandService().setEnabled(enabled)
        return true
      } catch {
        return false
      }
    },
    isSupported: () => process.platform === 'darwin',
  }
}

/** 内置插件注册表（按 id） */
export const BUILTIN_RUNTIMES = new Map<string, () => BuiltinPluginRuntime>([
  ['com.gravitas.dynamic-island', dynamicIslandRuntime],
  // Computer Use 插件：把系统级桌面控制工具以「插件贡献 agent-tools」方式提供
  ['com.gravitas.computer-use', () => require('./computer-use-plugin').computerUsePluginRuntime()],
  // Marketing 插件：把营销领域工具以「插件贡献 agent-tools」方式提供（试点）
  ['com.gravitas.marketing', () => require('./marketing-plugin').marketingPluginRuntime()],
  ['com.gravitas.new-media', () => require('./new-media-plugin').newMediaPluginRuntime()],
  ['com.gravitas.outbound-sourcing', () => require('./outbound-sourcing-plugin').outboundSourcingPluginRuntime()],
  // Academic 插件：学术助手（Pro 订阅能力，工具注入前先验签权益快照）
  ['com.gravitas.academic', () => require('./academic-plugin').academicPluginRuntime()],
  // STE 简化写作插件：向每个 Agent 会话注入输出风格底线规则（contribute-prompts）
  ['com.gravitas.ste-writing', () => require('./ste-writing-plugin').steWritingPluginRuntime()],
])

/** 目录名与内置插件 runtime ID 的稳定映射；未知目录不得绕过插件启用状态。 */
const DIRECTORY_TOOLSET_RUNTIME_IDS: Record<string, string> = {
  marketing: 'com.gravitas.marketing',
  'outbound-sourcing': 'com.gravitas.outbound-sourcing',
  'computer-use': 'com.gravitas.computer-use',
}

export function directoryRuntime(id: string) {
  return Object.hasOwn(DIRECTORY_TOOLSET_RUNTIME_IDS, id) ? DIRECTORY_TOOLSET_RUNTIME_IDS[id] : undefined
}

function directoryEnabled(id: string) {
  const runtimeId = directoryRuntime(id)
  const plugin = runtimeId && BUILTIN_RUNTIMES.get(runtimeId)?.()
  return !!plugin && plugin.isEnabled() && plugin.isSupported()
}

export function directoryAllowed(id: string, domain?: string) {
  if (!directoryEnabled(id)) return false
  if (id !== 'marketing' || domain === 'shared') return true
  const plugin = require('./marketing-plugin') as typeof import('./marketing-plugin')
  return !!domain && plugin.readSubscribedCapabilities().includes(domain)
}

export const directoryPromptAllowed = (id: string) => id !== 'marketing' && directoryEnabled(id)
