import type { RuntimeToolDefinition } from './agent-runtime/types'

const epochs = new Map<string, number>()
export function revokeCapability(key: string) {
  epochs.set(key, (epochs.get(key) ?? 0) + 1)
}

export function leaseCurrent(key: string) {
  const epoch = epochs.get(key)
  return () => epochs.get(key) === epoch
}

export function guardTool(tool: RuntimeToolDefinition, key: string, allowed: () => boolean): RuntimeToolDefinition {
  const current = leaseCurrent(key)
  return { ...tool, execute(input, ctx) {
    if (!current() || !allowed()) return Promise.resolve({ content: '工具已停用或授权已变化，请重新加载', isError: true, toolCallId: '' })
    return tool.execute(input, ctx)
  } }
}

export const mcpKey = (slug: string, server: string) => JSON.stringify(['mcp', slug, server])
