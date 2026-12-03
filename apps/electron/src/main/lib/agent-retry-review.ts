import { createHash } from 'node:crypto'
import type { AgentStreamPayload } from '@gravitas/shared'
import type { AgentRetryBlocker, AgentRetryReview } from '../../types/agent-retry-review'

const MAX_SESSIONS = 64
const MAX_CALL_IDS = 256
const RETRY_WINDOW_MS = 5 * 60_000
const FAILURE_THRESHOLD = 3

interface Call {
  toolName: string
  input: string
  order: number
}

interface FailureSeries {
  fingerprint: string
  lastResultOrder: number
  attempts: AgentRetryReview['attempts']
}

interface Run {
  token: symbol
  order: number
  calls: Map<string, Call>
  completed: Set<string>
  failures?: FailureSeries
  notified: boolean
}

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

/** 仅为有限大小的 JSON 参数生成稳定摘要；大参数不参与比较。 */
function inputDigest(input: unknown): string | undefined {
  let budget = 16_384
  function encode(value: unknown, depth: number): string {
    if (--budget < 0 || depth > 8) throw new Error('参数超出比较范围')
    if (Array.isArray(value)) {
      if (value.length > budget) throw new Error('参数超出比较范围')
      return `[${value.map(item => encode(item, depth + 1)).join(',')}]`
    }
    if (value !== null && typeof value === 'object') {
      const fields = Object.keys(value)
      if (fields.length > budget) throw new Error('参数超出比较范围')
      fields.sort()
      const object = value as Record<string, unknown>
      return `{${fields.map(key => `${encode(key, depth + 1)}:${encode(object[key], depth + 1)}`).join(',')}}`
    }
    if (typeof value === 'string' && value.length > budget) throw new Error('参数超出比较范围')
    const text = JSON.stringify(value)
    budget -= text?.length ?? 0
    if (budget < 0 || text === undefined) throw new Error('参数超出比较范围')
    return text
  }
  try { return digest(encode(input, 0)) } catch { return undefined }
}

function errorText(content: unknown): string {
  if (typeof content === 'string') return content.length <= 8192 ? content.trim() : ''
  if (!Array.isArray(content) || content.length > 16) return ''
  const texts: string[] = []
  let length = 0
  for (const item of content) {
    if (item?.type !== 'text' || typeof item.text !== 'string') continue
    length += item.text.length
    if (length > 8192) return ''
    texts.push(item.text)
  }
  return texts.join('\n').trim()
}

function classify(error: string): AgentRetryBlocker {
  const text = error.slice(0, 1024)
  if (/EACCES|EPERM|permission denied|access denied|权限不足|拒绝访问|路径越界/i.test(text)) return 'permission'
  if (/ENOENT|not found|no such file|找不到|不存在/i.test(text)) return 'missing'
  if (/rate.limit|too many requests|HTTP\s*429|限流|请求过于频繁/i.test(text)) return 'rate-limit'
  if (/ETIMEDOUT|ECONNREFUSED|timed? out|timeout|超时|连接失败/i.test(text)) return 'timeout'
  return 'other'
}

export class AgentRetryReviewMonitor {
  private readonly runs = new Map<string, Run>()

  observe(sessionId: string, token: symbol, payload: AgentStreamPayload, now: number): AgentRetryReview | undefined {
    if (payload.kind === 'proma_event' && ['permission_request', 'ask_user_request', 'exit_plan_mode_request', 'mcp_auth_required'].includes(payload.event.type)) {
      const run = this.runs.get(sessionId)
      if (run?.token === token) run.failures = undefined
      return
    }
    if (payload.kind === 'agent_event') {
      const event = payload.event
      if ((event.type !== 'tool_start' && event.type !== 'tool_result') || event.parentToolUseId) return
      const run = this.getRun(sessionId, token)
      if (event.type === 'tool_start') this.startCall(run, event.toolUseId, event.toolName, event.input)
      else return this.finishCall(sessionId, run, event.toolUseId, event.isError, event.result, now)
      return
    }
    if (payload.kind !== 'sdk_message') return
    const message = payload.message
    if ((message.type !== 'assistant' && message.type !== 'user') || message.isReplay || message.parent_tool_use_id
      || '_partial' in message && message._partial === true) return

    let finding: AgentRetryReview | undefined
    const raw = message.message
    if (!raw || typeof raw !== 'object' || !('content' in raw) || !Array.isArray(raw.content)) return
    for (const block of raw.content) {
      if (!block || typeof block !== 'object') continue
      if (block.type === 'tool_use' && message.type === 'assistant' && typeof block.id === 'string' && typeof block.name === 'string') {
        this.startCall(this.getRun(sessionId, token), block.id, block.name, block.input)
      } else if (block.type === 'tool_result' && message.type === 'user' && typeof block.tool_use_id === 'string') {
        const run = this.runs.get(sessionId)
        if (run?.token === token) {
          const result = this.finishCall(sessionId, run, block.tool_use_id, block.is_error === true, block.content, now)
          finding ??= result
        }
      }
    }
    return finding
  }

  finishRun(sessionId: string): void {
    this.runs.delete(sessionId)
  }

  private getRun(sessionId: string, token: symbol): Run {
    const existing = this.runs.get(sessionId)
    if (existing?.token === token) return existing
    const run: Run = { token, calls: new Map(), completed: new Set(), order: 0, notified: false }
    this.runs.delete(sessionId)
    this.runs.set(sessionId, run)
    if (this.runs.size > MAX_SESSIONS) this.runs.delete(this.runs.keys().next().value!)
    return run
  }

  private startCall(run: Run, id: string, toolName: string, input: unknown): void {
    if (run.notified || run.completed.has(id) || !id || id.length > 256 || !/^[\w.-]{1,120}$/.test(toolName)) return
    const fingerprint = inputDigest(input)
    if (!fingerprint) { run.calls.delete(id); return }
    const order = run.calls.get(id)?.order ?? ++run.order
    run.calls.set(id, { toolName, input: fingerprint, order })
    if (run.calls.size > MAX_CALL_IDS) run.calls.delete(run.calls.keys().next().value!)
  }

  private finishCall(sessionId: string, run: Run, id: string, failed: boolean, content: unknown, now: number): AgentRetryReview | undefined {
    if (run.notified || run.completed.has(id)) return
    const call = run.calls.get(id)
    run.calls.delete(id)
    run.completed.add(id)
    if (run.completed.size > MAX_CALL_IDS) run.completed.delete(run.completed.values().next().value!)
    const order = ++run.order
    const reason = failed ? errorText(content) : ''
    if (!call || !reason) { run.failures = undefined; return }
    const blocker = classify(reason)
    const fingerprint = `${call.toolName}:${call.input}:${blocker === 'other' ? digest(reason) : blocker}`
    const previous = run.failures
    const attempt = { toolUseId: id, failedAt: now }
    if (!previous || previous.fingerprint !== fingerprint || now - previous.attempts[0]!.failedAt > RETRY_WINDOW_MS) {
      run.failures = { fingerprint, attempts: [attempt], lastResultOrder: order }
      return
    }
    // 同一批并发调用可能碰到共同故障，只有在上次失败后发起的调用才算重试。
    if (call.order <= previous.lastResultOrder) return
    previous.attempts.push(attempt)
    previous.lastResultOrder = order
    if (previous.attempts.length < FAILURE_THRESHOLD) return
    run.notified = true
    return { sessionId, toolName: call.toolName, blocker, firstFailureAt: previous.attempts[0]!.failedAt, lastFailureAt: now, attempts: previous.attempts }
  }
}
