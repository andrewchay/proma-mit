import type { ExtensionFactory, ToolDefinition } from '@earendil-works/pi-coding-agent'
import { Type } from 'typebox'
import { sanitizeMcpToolName } from '../agent-runtime/mcp-client'
import type { RuntimeMcpAcquireInput, RuntimeMcpService } from '../agent-runtime/runtime-mcp-service'
import type { RuntimeToolDefinition } from '../agent-runtime/types'

/** 各服务独立连接，等待工具只返回已注册名称，实际执行仍经 Gravitas 权限桥。 */
export function createPendingMcp(service: RuntimeMcpService, input: RuntimeMcpAcquireInput, signal: AbortSignal,
  bridge: (tools: RuntimeToolDefinition[]) => ToolDefinition[]): ExtensionFactory {
  return (pi) => {
    const pending = new Map<string, Promise<string>>()
    for (const [name, entry] of Object.entries(input.mcpServers)) {
      if (!entry.enabled) continue
      const namespace = sanitizeMcpToolName('mcp__' + name)
      if (pending.has(namespace)) throw new Error('MCP 服务名称规范化后重复')
      const connect = async () => {
        signal.throwIfAborted()
        let needsAuth = false
        const lease = await service.acquireClientManager({
          ...input, mcpServers: { [name]: entry },
          onMcpAuthRequired(payload) {
            needsAuth = true
            if (!signal.aborted) input.onMcpAuthRequired?.(payload)
          },
        })
        if (signal.aborted) {
          lease.release()
          throw new Error('会话已结束')
        }
        signal.addEventListener('abort', lease.release, { once: true })
        const tools = await lease.manager.listAllTools(signal)
        signal.throwIfAborted()
        if (needsAuth) throw new Error('需要登录，请完成授权后重试')
        if (!tools.length) throw new Error('连接失败或没有可用工具')
        const definitions = bridge(tools)
        if (definitions.some(tool => !tool.name.startsWith('mcp__')) || new Set(definitions.map(tool => tool.name)).size !== definitions.length) {
          throw new Error('MCP 工具名称无效或重复')
        }
        for (const tool of definitions) pi.registerTool(tool)
        return definitions.map(tool => tool.name).join(', ')
      }
      const ready = connect()
      pending.set(namespace, ready)
      // 旧版 Pi 仍可通过 WaitForMcp 等待工具注册。
      // 始终观察后台失败，避免没有会话等待时产生未处理拒绝。
      void ready.catch(() => undefined)
      pi.registerPendingNamespace?.({ name: namespace }, ready)
    }
    if (!pending.size) return
    pi.registerTool({
      name: 'WaitForMcp', label: '等待 MCP 服务',
      description: '仅在需要尚未出现的 MCP 工具时等待对应服务。返回可用工具名称，再按其参数调用。服务名 ' + [...pending.keys()].join(', '),
      parameters: Type.Object({ namespace: Type.String() }),
      async execute(_id, { namespace }, abort) {
        const ready = pending.get(namespace)
        if (!ready) throw new Error('未知 MCP 服务')
        const stop = AbortSignal.any([signal, AbortSignal.timeout(30_000), ...(abort ? [abort] : [])])
        stop.throwIfAborted()
        const text = await Promise.race([ready, new Promise<never>((_, reject) => {
          stop.addEventListener('abort', () => reject(new Error('MCP 等待已取消或超时')), { once: true })
        })])
        return { content: [{ type: 'text', text }], details: {} }
      },
    })
  }
}
