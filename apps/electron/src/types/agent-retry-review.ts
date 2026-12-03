export const AGENT_RETRY_REVIEW_IPC = {
  GET: 'agent-retry-review:get',
  UPDATED: 'agent-retry-review:updated',
} as const

export type AgentRetryBlocker = 'permission' | 'missing' | 'timeout' | 'rate-limit' | 'other'

export interface AgentRetryReview {
  sessionId: string
  toolName: string
  blocker: AgentRetryBlocker
  firstFailureAt: number
  lastFailureAt: number
  attempts: { toolUseId: string; failedAt: number }[]
}

export const agentRetryBlockers: Record<AgentRetryBlocker, { label: string; suggestion: string }> = {
  permission: { label: '访问权限不足', suggestion: '先检查工作区范围和所需权限。确认范围后再决定是否申请授权或改用可访问的资源。' },
  missing: { label: '找不到所需资源', suggestion: '核对文件、目录或资源标识。用一次只读检查确认它是否存在，再更正输入。' },
  timeout: { label: '执行超时或连接失败', suggestion: '先确认依赖是否可用，再缩小请求或拆分任务。恢复前可以暂停这一步。' },
  'rate-limit': { label: '请求受限', suggestion: '等限流窗口结束，再减少并发或改用已配置的渠道。' },
  other: { label: '同一错误反复发生', suggestion: '打开这几次调用的结果，核对第一条失败原因。确认改变了哪项条件或改用其他方法后，再试下一次。' },
}
