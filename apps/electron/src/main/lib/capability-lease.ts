import type { RuntimeToolDefinition } from './agent-runtime/types'

const epochs = new Map<string, number>()
export function revokeCapability(key: string) {
  epochs.set(key, (epochs.get(key) ?? 0) + 1)
}

export function leaseCurrent(key: string) {
  const epoch = epochs.get(key)
  return () => epochs.get(key) === epoch
}

type Execute = RuntimeToolDefinition['execute']
const wrapped = new WeakMap<Execute, Execute>()
export const registeredHandler = (execute: Execute) => wrapped.get(execute) ?? execute

export function guardTool(tool: RuntimeToolDefinition, key: string, allowed: () => boolean): RuntimeToolDefinition {
  const current = leaseCurrent(key)
  const guarded: RuntimeToolDefinition = { ...tool, execute(input, ctx) {
    if (!current() || !allowed()) return Promise.resolve({ content: '工具已停用或授权已变化，请重新加载', isError: true, toolCallId: '' })
    return tool.execute(input, ctx)
  } }
  wrapped.set(guarded.execute, tool.execute)
  return guarded
}

export const mcpKey = (slug: string, server: string) => JSON.stringify(['mcp', slug, server])

// 配置读取时即绑定授权代次，等待代理或模型初始化期间不得借用新代次。
const snapshots = new WeakMap<object, { key: string; current: () => boolean }>()
export function bindMcpSnapshot(entry: object, key: string): void {
  snapshots.set(entry, { key, current: leaseCurrent(key) })
}

export function mcpSnapshotCurrent(entry: object, key: string): boolean {
  const snapshot = snapshots.get(entry)
  return !snapshot || (snapshot.key === key && snapshot.current())
}
