import type { AgentSendInput } from '@gravitas/shared'
import * as projectStore from './project-sqlite-store'
import { assertOwnerCommandRuntimeContext } from './project-owner-execution-start'
import { assertNoOwnerBusinessSession } from './project-owner-task-evidence'
import { resolveOwnerPlanningSession } from './project-owner-planning-source'

/** 主进程四入口共用。执行主体只从账本解析，来源标签和客户端载荷均不能授予 Owner 权限。 */
export function admitAgentRun(input: AgentSendInput, binding?: { commandId: string; executionId: string }) {
  const ownerExecution = projectStore.getAgentExecutionBySessionId(input.sessionId)
  if (ownerExecution?.ownerCommandId) {
    if (!binding || binding.commandId !== ownerExecution.ownerCommandId
      || binding.executionId !== ownerExecution.id) throw new Error('Owner命令仅允许经专用dispatcher进入Runtime')
    assertOwnerCommandRuntimeContext(ownerExecution.id, ownerExecution.ownerCommandId, input.sessionId, true)
    const frozenRuntime = projectStore.getAgentEmployee(ownerExecution.agentId)?.runtime
    if (!['ai-sdk', 'pi'].includes(input.agentRuntime ?? '') || input.agentRuntime !== frozenRuntime) throw new Error('Owner业务Runtime与已确认员工不匹配')
    if (input.customMcpServers || input.mentionedMcpServers?.length
      || input.mentionedSkills?.length || input.mentionedSessionIds?.length || input.mentionedAgentEmployees?.length
      || input.workflowCapabilityPolicy || input.attachments?.length) throw new Error('Owner业务Runtime不允许MCP、Skills、Workflow、附件或委派上下文')
  } else {
    if (binding) throw new Error('Owner dispatcher context不能用于非Owner execution')
    assertNoOwnerBusinessSession(input.sessionId)
  }
  const owner = resolveOwnerPlanningSession(input.sessionId)
  if (owner && ownerExecution?.ownerCommandId) throw new Error('规划与执行身份冲突')
  return { owner, business: Boolean(ownerExecution?.ownerCommandId) }
}
