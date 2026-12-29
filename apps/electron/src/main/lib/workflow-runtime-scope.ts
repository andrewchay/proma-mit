import { isDeepStrictEqual } from 'node:util'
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

// 每个已持有持久租约的尝试只分配一次派发权，跨轮次和重建工具表共享。
const dispatches = new WeakMap<WorkflowCapabilityPolicy, {
  name: string
  claim: (name: string, args: unknown) => void
}>()

export function bindWorkflowDispatch(policy: WorkflowCapabilityPolicy, name: string, args: object, key: string, check: (keyed: boolean) => void, retry = false) {
  let claimed = false
  dispatches.set(policy, { name, claim(actual, input) {
    if (claimed || actual !== name) throw Error('工作流工具调用已派发或名称不符')
    const fields = ['idempotency_key', 'idempotencyKey']
    const supplied = fields.filter(field => input && typeof input === 'object' && Object.hasOwn(input, field))
    if ((retry && !supplied.length) || supplied.some(field => (input as Record<string, unknown>)[field] !== key))
      throw Error('工作流重试必须携带原幂等键，禁止替换')
    if (!isDeepStrictEqual(args, input) && !fields.some(field =>
      !Object.hasOwn(args, field) && isDeepStrictEqual({ ...args, [field]: key }, input))) {
      throw Error('工作流工具参数与已解析输入不符')
    }
    check(supplied.length > 0)
    claimed = true
  } })
  return () => claimed
}

export function claimWorkflowDispatch(policy: WorkflowCapabilityPolicy | undefined, name: string, input: unknown) {
  if (!policy) return
  if (name === 'ReadSkill') {
    const slug = (input as { skill_slug?: unknown } | undefined)?.skill_slug
    if (typeof slug !== 'string' || !policy.skills?.some(item => item.slug === slug)) throw Error('工作流未授权该技能')
  }
  dispatches.get(policy)?.claim(name, input)
}

export function workflowTools<T extends { name: string }>(tools: T[], policy?: WorkflowCapabilityPolicy, inputIndex = 0): T[] {
  if (!policy) return tools
  const names = (policy.mcpServers ?? []).map(server => server.name)
  const dispatch = dispatches.get(policy)
  const allowed = tools.filter(tool => isWorkflowToolAllowed(tool.name, policy, names))
  return allowed.filter(tool => !dispatch || tool.name === dispatch.name).map(tool => {
    if (!dispatch && tool.name !== 'ReadSkill') return tool
    if (!('execute' in tool) || typeof tool.execute !== 'function') throw Error('工作流工具不可执行')
    const execute = tool.execute
    return { ...tool, async execute(...args: unknown[]) {
      claimWorkflowDispatch(policy, tool.name, args[inputIndex])
      return Reflect.apply(execute, tool, args)
    } }
  })
}

export function workflowSkillPaths(root: string | undefined, policy: WorkflowCapabilityPolicy): string[] {
  if (!root) return []
  return (policy.skills ?? []).map(({ slug }) => {
    if (!slug || slug === '.' || slug === '..' || /[\\/\0]/.test(slug)) throw Error('工作流技能目录无效')
    return join(root, slug)
  })
}
