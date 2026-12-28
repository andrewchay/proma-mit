import { readFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { writeFileAtomic } from '@gravitas/shared/utils/node'
import { getConfigDir } from '../../config-paths'
import type { ToolResult } from '@gravitas/core'
import type { InteractionCheck } from '../../web-automation-backend'
import type { ToolContext } from '../types'
import { requireBoundSessionId } from '../runtime-session-identity'
import { beginTrackedAction, blockIfUnknownAction, finishTrackedAction, listPendingUnknownActions } from '../unknown-action-store'
import { describeDispatchedActionFailure } from './external-action-outcome'

const active = new Map<string, { route: 'desktop' | 'web'; stop: AbortController }>()
const paused = new Set<string>()
let takeover = false
let epoch = 0
let manual = false

type Route = 'web' | 'desktop'
// 每个运行时只记观察代次，交还后旧页面和桌面均失效。读取状态不能解除限制。
const observations = new WeakMap<object, Record<Route, number>>()
function observed(ctx: ToolContext): Record<Route, number> {
  const owner = ctx.boundSession!
  let seen = observations.get(owner)
  if (!seen) {
    seen = { web: epoch, desktop: epoch }
    observations.set(owner, seen)
  }
  return seen
}

// 接管跨所有会话和重启生效。交还仅解除全局暂停，不能清掉未知结果或会话级拒绝。
export function manualControl(action: 'status' | 'take' | 'return'): boolean {
  const path = join(getConfigDir(), 'manual-control.lock')
  if (action === 'take') {
    manual = true
    epoch++
    for (const entry of active.values()) entry.stop.abort()
    writeFileAtomic(path, 'paused')
  } else if (action === 'return') {
    try { unlinkSync(path) } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e }
    manual = false
    epoch++
  } else if (action !== 'status') throw new Error('未知接管请求')
  if (manual) return true
  try { readFileSync(path); return true } catch (e) { return (e as NodeJS.ErrnoException).code !== 'ENOENT' }
}

export function stopWebInteraction(sessionId: string): void {
  const entry = active.get(sessionId)
  if (entry?.route === 'web') entry.stop.abort()
}

/** 用户接管期间禁止采集屏幕，接管开始前已发出的截图也不得交给模型。 */
function captureReadGuard(ctx: ToolContext): () => boolean {
  const { sessionId, boundSession, abortSignal } = ctx
  const initialEpoch = epoch
  return () => {
    if (takeover || manualControl('status') || paused.has(sessionId) || epoch !== initialEpoch || abortSignal?.aborted
      || ctx.sessionId !== sessionId || ctx.boundSession !== boundSession || ctx.abortSignal !== abortSignal) return false
    try { return requireBoundSessionId(boundSession, ctx) === sessionId } catch { return false }
  }
}

export async function readDuringAgentControl(ctx: ToolContext, read: (sessionId: string, valid: () => boolean) => Promise<ToolResult>, route?: Route): Promise<ToolResult> {
  const valid = captureReadGuard(ctx)
  if (!valid()) return refused('接管中或授权失效，拒绝读取。')
  const response = await read(ctx.sessionId, valid)
  if (!valid()) return refused('接管或授权状态已变化，已丢弃读取结果。')
  if (route && !response.isError) observed(ctx)[route] = epoch
  return response
}

/** 交接开始时立即使所有等待派发的旧动作失效。取消后同会话要再次取得用户的明确答复。 */
export async function withUserTakeover(ctx: ToolContext, ask: () => Promise<boolean>): Promise<boolean> {
  if (takeover || manualControl('status') || ctx.abortSignal?.aborted) return false
  const { sessionId, boundSession, abortSignal } = ctx
  if (!captureReadGuard(ctx)() && !paused.has(sessionId)) return false
  if (!boundSession) return false
  observed(ctx)
  takeover = true
  epoch++
  for (const entry of active.values()) entry.stop.abort()
  paused.add(sessionId)
  try {
    const awaitingEpoch = epoch
    if (!await ask() || epoch !== awaitingEpoch || manualControl('status') || abortSignal?.aborted || ctx.abortSignal !== abortSignal || ctx.sessionId !== sessionId || ctx.boundSession !== boundSession) return false
    try { requireBoundSessionId(boundSession, ctx) } catch { return false }
    paused.delete(sessionId)
    return true
  } finally {
    takeover = false
  }
}

interface Interaction {
  ctx: ToolContext
  route: 'desktop' | 'web'
  tool: string
  actionKey: string
  detail: Record<string, unknown>
  hint: string
  confirmHint: string
  capture: () => () => boolean
  run: (stillCurrent: InteractionCheck) => Promise<{ result: ToolResult; detail?: Record<string, unknown> }>
  audit: (sessionId: string, detail: Record<string, unknown>) => void
}

function refused(content: string): ToolResult { return { toolCallId: '', isError: true, content } }

/** 读取和紧急停止不经过此入口。各会话独立，但同一时刻只有一个动作能控制系统桌面。 */
export async function runControlledInteraction(input: Interaction): Promise<ToolResult> {
  const { ctx, route, tool, actionKey, detail, confirmHint } = input
  if (ctx.planModeEntered || ctx.permissionMode === 'plan') return refused('计划模式只允许读取，未执行操作。')
  const { sessionId } = ctx
  if (active.has(sessionId) || (route === 'desktop' && [...active.values()].some(entry => entry.route === 'desktop'))) {
    return refused('已有操作在途，请等待结果后重新核对目标。')
  }
  const entry = { route, stop: new AbortController() }
  const readable = captureReadGuard(ctx)
  const current = () => !entry.stop.signal.aborted && !ctx.planModeEntered && ctx.permissionMode !== 'plan' && readable()
  if (!current()) return refused('操作已暂停或身份失效，请先完成用户接管或重新确认授权。')
  const seen = observed(ctx)
  active.set(sessionId, entry)
  try {
    let unchanged: () => boolean
    try { unchanged = input.capture() } catch { return refused('无法核实当前操作目标，未执行。请重新观察。') }
    const blocked = await blockIfUnknownAction({ sessionId, tool, actionKey, confirmHint })
    if (blocked) return refused(blocked)
    const pending = await listPendingUnknownActions(sessionId)
    if (pending.some(item => !item.acknowledgedAt && /^(computer-use|web-bridge):/.test(item.actionKey))) {
      return refused('上一项页面或桌面操作结果未知，拒绝执行。请先使用 ListUnknownActions 核查并由用户确认。')
    }
    if (!current()) return refused('已接管、撤权或取消，未执行。')
    if (seen[route] !== epoch) {
      return refused(route === 'web' ? '目标已失效，请先用 WebBridgeObserve 或 WebBridgeSnapshot 重新观察。'
        : '目标已失效，请先用 ComputerUseScreenshot 重新观察。')
    }
    const tracked = await beginTrackedAction({ sessionId, tool, actionKey, detail, reason: '动作已登记，结果待确认' })
    if (!tracked) return refused('同一动作正在执行或等待核对，禁止重复派发')
    const signal = ctx.abortSignal ? AbortSignal.any([ctx.abortSignal, entry.stop.signal]) : entry.stop.signal
    const stillCurrent = Object.assign(() => {
      try { return current() && unchanged() } catch { return false }
    }, { signal })
    if (!stillCurrent()) {
      seen[route] = -1
      const reason = '派发前目标、焦点、权限或接管状态变化，未执行。请重新观察并确认。'
      await finishTrackedAction(tracked, true, reason)
      input.audit(sessionId, { ...detail, outcome: 'not_applied', reason })
      return refused(reason)
    }
    try {
      const response = await input.run(stillCurrent)
      if (!current() || (route === 'desktop' && !stillCurrent())) {
        throw new Error('派发后目标焦点变化、接管或撤权，需核对实际结果')
      }
      await finishTrackedAction(tracked, true)
      input.audit(sessionId, { ...detail, ...response.detail, outcome: 'applied' })
      return response.result
    } catch (cause) {
      seen[route] = -1
      const failure = describeDispatchedActionFailure(tool, cause, input.hint)
      input.audit(sessionId, { ...detail, outcome: failure.outcome, error: failure.reason })
      await finishTrackedAction(tracked, false, failure.reason)
      return refused(failure.message)
    }
  } finally {
    active.delete(sessionId)
  }
}
