import { join } from 'node:path'
import { isWorkflowToolAllowed, type McpServerEntry, type WorkflowCapabilityPolicy } from '@gravitas/shared'

interface ScopedInput {
  workflowCapabilityPolicy?: WorkflowCapabilityPolicy
  mcpServers?: Record<string, McpServerEntry>
  disableTools?: boolean
}

// 与 Claude 入口使用同一冻结上限。先限制连接，再限制适配器最终注册表。
export function scopeWorkflowInput<T extends ScopedInput>(input: T): T {
  const policy = input.workflowCapabilityPolicy
  if (!policy) return input
  const names = new Set((policy.mcpServers ?? []).map(server => server.name))
  const servers = Object.entries(input.mcpServers ?? {}).filter(([name]) => names.has(name))
  return {
    ...input,
    mcpServers: Object.fromEntries(servers),
    disableTools: input.disableTools || (!servers.length && !policy.allowedTools?.length),
  }
}

export function workflowTools<T extends { name: string }>(tools: T[], policy?: WorkflowCapabilityPolicy): T[] {
  if (!policy) return tools
  const names = (policy.mcpServers ?? []).map(server => server.name)
  return tools.filter(tool => isWorkflowToolAllowed(tool.name, policy, names))
}

export function workflowSkillPaths(root: string | undefined, policy: WorkflowCapabilityPolicy): string[] {
  if (!root) return []
  return (policy.skills ?? []).map(({ slug }) => {
    if (!slug || slug === '.' || slug === '..' || /[\\/\0]/.test(slug)) throw Error('工作流技能目录无效')
    return join(root, slug)
  })
}
