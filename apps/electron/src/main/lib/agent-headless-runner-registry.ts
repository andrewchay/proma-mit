/**
 * Agent headless runner 注册表
 *
 * 用于主进程内置工具在不直接 import agent-service.ts 的情况下启动/停止真实 Agent 会话，
 * 避免 AgentOrchestrator 与 agent-service 形成难以维护的循环依赖。
 */

import type {
  AgentExternalRunSource,
  AgentMessage,
  AgentSendInput,
  SDKResultMessage,
} from '@gravitas/shared'

export interface HeadlessAgentRunResult {
  resultSubtype?: string
  stoppedByUser?: boolean
  /** Runtime 原样返回的终态 result；仅供受控审计与费用结算，不能直接视为 Provider 回执。 */
  runtimeResult?: SDKResultMessage
}

export interface HeadlessAgentRunCallbacks {
  onError: (error: string) => void
  onComplete: (messages?: AgentMessage[], result?: HeadlessAgentRunResult) => void
  onTitleUpdated: (title: string) => void
  source?: AgentExternalRunSource
  /** 发起此次 headless 运行的可见会话，用于将事件路由回其 renderer。 */
  originSessionId?: string
  /** runner 入口前同步写交接意图；崩溃窗口内是否实际执行未知，失败则不调用 runner。 */
  onRunnerInvoke?: () => void
  /**
   * Runtime 已产出首条消息（真正开始活动）后由 runner 调用；Pilot 用它写不可变
   * 开始回执。只证明启动，不证明终态与费用。
   */
  onRuntimeStarted?: () => void
  /** 主进程专用 Owner handoff 身份；只有与已claim账本/门禁全等时才允许进入runner。 */
  ownerExecution?: { commandId: string; executionId: string }
}

export type HeadlessAgentRunner = (
  input: AgentSendInput,
  callbacks: HeadlessAgentRunCallbacks,
) => Promise<void>

export type AgentStopReason = 'stop-request-accepted' | 'not-active' | 'generation-mismatch' | 'stop-failed'

export interface AgentStopResult {
  sessionId: string
  expectedGeneration?: number
  activeGeneration?: number
  /** Runtime 接受了针对目标 generation 的取消请求。 */
  requestAccepted: boolean
  /** 仅在 Runtime 同步确认执行已终止时为 true；当前内置 Runtime 均不会同步确认。 */
  stopped: boolean
  reason: AgentStopReason
  processTermination: 'VERIFIED' | 'NOT_VERIFIED'
  error?: string
}

export type AgentStopper = (sessionId: string, expectedGeneration?: number) => AgentStopResult

import { assertNoOwnerBusinessSession } from './project-owner-task-evidence'
import { getAgentExecutionBySessionId } from './project-sqlite-store'
import { assertOwnerCommandRuntimeContext } from './project-owner-execution-start'

let headlessRunner: HeadlessAgentRunner | null = null
let agentStopper: AgentStopper | null = null

export function setHeadlessAgentRunner(runner: HeadlessAgentRunner): void {
  headlessRunner = runner
}

export function setAgentStopper(stopper: AgentStopper): void {
  agentStopper = stopper
}

export async function runRegisteredHeadlessAgent(
  input: AgentSendInput,
  callbacks: HeadlessAgentRunCallbacks,
): Promise<void> {
  if (!headlessRunner) {
    throw new Error('Agent headless runner 尚未初始化')
  }
  const assertHandoff = (requireIntent: boolean): void => {
    const execution = getAgentExecutionBySessionId(input.sessionId)
    if (execution?.ownerCommandId) {
      if (!callbacks.ownerExecution || callbacks.ownerExecution.commandId !== execution.ownerCommandId
        || callbacks.ownerExecution.executionId !== execution.id) throw new Error('Owner命令必须经专用Runtime dispatcher交接')
      assertOwnerCommandRuntimeContext(execution.id, execution.ownerCommandId, input.sessionId, requireIntent)
      return
    }
    if (callbacks.ownerExecution) throw new Error('Owner handoff context不能用于非Owner execution')
    assertNoOwnerBusinessSession(input.sessionId)
  }
  assertHandoff(false)
  callbacks.onRunnerInvoke?.()
  assertHandoff(Boolean(callbacks.ownerExecution))
  await headlessRunner(input, callbacks)
}

export function stopRegisteredAgent(sessionId: string, expectedGeneration?: number): AgentStopResult {
  if (!agentStopper) {
    throw new Error('Agent stopper 尚未初始化')
  }
  return agentStopper(sessionId, expectedGeneration)
}
