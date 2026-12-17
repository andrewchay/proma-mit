import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { appendFile, lstat, mkdir, open, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { AgentRuntime, AgentStreamPayload, SDKAssistantMessage, SDKResultMessage, SDKUserMessage } from '@gravitas/shared'
import type { AgentTraceCallSummary, AgentTraceList, AgentTraceRunSummary } from '../../types/agent-trace'
import { getAgentSessionMessagesPath, getConfigDir } from './config-paths'

const AUTHORIZATION_MS = 10 * 60_000
const MAX_RAW_CALLS = 16
const MAX_REQUEST_BYTES = 256 * 1024
const MAX_EVENTS = 1024
const MAX_RECENT_RUNS = 20
const MAX_RUN_BYTES = 2 * 1024 * 1024
const authorizedUntil = new Map<string, number>()
const activeTrace = new AsyncLocalStorage<AgentTrace | undefined>()
const runningTraces = new Map<string, Set<AgentTrace>>()

interface TraceIdentity {
  sessionId: string
  runtime: AgentRuntime
  workspaceId?: string
  projectId?: string
  parentSessionId?: string
  channelId?: string
  provider?: string
  modelId?: string
  triggeredBy?: 'user' | 'automation' | 'delegation'
  permissionMode?: string
  allowRaw?: boolean
  opaqueTransport?: boolean
}

interface CallResult {
  httpStatus?: number
  responseBytes?: number
  responseHash?: string
  responseComplete?: boolean
  transportError?: boolean
  rawResponse?: { body: Buffer; contentType?: string }
}

interface CallCapture {
  callId: string
  captureRaw: boolean
  finish(result: CallResult): void
  identifyTool(toolUseId: string): void
}

export function traceHash(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex')
}

export function traceFolder(sessionId: string): string {
  return join(getConfigDir(), 'agent-traces', traceHash(sessionId))
}

function originalsFolder(sessionId: string): string {
  return join(getConfigDir(), 'agent-trace-originals', traceHash(sessionId))
}

/** 授权只在内存保留，只有主窗口发起的下一轮手动消息能消耗。 */
export function authorizeNextAgentTrace(sessionId: string): number {
  const now = Date.now()
  for (const [id, expires] of authorizedUntil) if (expires <= now) authorizedUntil.delete(id)
  const expiresAt = now + AUTHORIZATION_MS
  authorizedUntil.set(sessionId, expiresAt)
  return expiresAt
}

export function getAgentTrace(sessionId: string | undefined): AgentTrace | undefined {
  const trace = activeTrace.getStore()
  return trace?.sessionId === sessionId ? trace : undefined
}

export async function runWithAgentTrace<T>(identity: TraceIdentity | undefined, run: (trace?: AgentTrace) => Promise<T>): Promise<T> {
  if (!identity) return activeTrace.run(undefined, run)
  const { sessionId, allowRaw, ...facts } = identity
  const now = Date.now()
  const expiresAt = allowRaw ? authorizedUntil.get(sessionId) : undefined
  if (allowRaw) authorizedUntil.delete(sessionId)
  const parent = getAgentTrace(identity.parentSessionId)
  let trace: AgentTrace
  try { trace = new AgentTrace(sessionId, facts, now, expiresAt !== undefined && now < expiresAt ? expiresAt : undefined, parent?.id) }
  catch {
    console.warn('[Agent Trace] 本地记录无法初始化')
    return activeTrace.run(undefined, run)
  }
  const running = runningTraces.get(sessionId) ?? new Set<AgentTrace>()
  running.add(trace)
  runningTraces.set(sessionId, running)
  parent?.child(sessionId, trace.id)
  try {
    return await activeTrace.run(trace, run, trace)
  } catch (error) {
    trace.complete('failed')
    throw error
  } finally {
    await trace.close()
    running.delete(trace)
    if (running.size === 0) runningTraces.delete(sessionId)
  }
}

export async function purgeAgentTraces(sessionId: string): Promise<void> {
  authorizedUntil.delete(sessionId)
  const paths = [traceFolder(sessionId), originalsFolder(sessionId)]
  await Promise.all([...(runningTraces.get(sessionId) ?? [])].map((trace) => trace.close()))
  await Promise.all(paths.map((dir) => rm(dir, { recursive: true, force: true })))
}

export class AgentTrace {
  readonly id = randomUUID()
  private readonly file: string
  private readonly calls = new Set<CallCapture>()
  private readonly drains = new Set<Promise<void>>()
  private readonly toolOrigins = new Map<string, string>()
  private readonly observedTools = new Set<string>()
  private readonly assets = new Set<string>()
  private pending: Promise<void> = Promise.resolve()
  private eventCount = 0
  private rawCalls = 0
  private closed = false
  private closePromise?: Promise<void>
  private failed = false
  private truncated = false
  private outcome: 'completed' | 'failed' | 'stopped' | 'unknown' = 'unknown'

  constructor(
    readonly sessionId: string,
    facts: Omit<TraceIdentity, 'sessionId' | 'allowRaw'>,
    startedAt: number,
    private readonly rawAuthorizationExpiresAt?: number,
    parentTraceId?: string,
  ) {
    this.file = join(traceFolder(sessionId), `${startedAt}-${this.id}.jsonl`)
    this.record('run_started', { ...facts, startedAt, parentTraceId, rawAuthorizationExpiresAt })
  }

  private enqueue(operation: () => Promise<void>): void {
    this.pending = this.pending.then(operation).catch(() => {
      if (!this.failed) console.warn('[Agent Trace] 本地记录写入失败')
      this.failed = true
    })
  }

  private record(kind: string, fields: Record<string, unknown>): void {
    if (this.closed) return
    if (kind !== 'run_ended' && this.eventCount >= MAX_EVENTS) {
      this.truncated = true
      return
    }
    const first = this.eventCount++ === 0
    const line = `${JSON.stringify({ version: 1, traceId: this.id, sessionId: this.sessionId, at: Date.now(), kind, ...fields })}\n`
    this.enqueue(async () => {
      if (first) await mkdir(traceFolder(this.sessionId), { recursive: true, mode: 0o700 })
      await appendFile(this.file, line, { mode: 0o600 })
    })
  }

  piResponse(status: number): void {
    if (Number.isInteger(status) && status >= 100 && status < 600) this.record('pi_response', { status })
  }

  piRetry(source: 'sdk' | 'stream' | 'http', delayMs?: number): void {
    this.record('pi_retry', { source, delayMs })
  }

  piUsage(usage: import('@earendil-works/pi-ai').Usage, source: 'assistant' | 'error' | 'extra'): void {
    // 仅保存计数，不保存响应头、报错正文或模型输出。目录价为零时费用未知。
    this.record('pi_usage', {
      source, input: usage?.input, output: usage?.output,
      cacheRead: usage?.cacheRead, cacheWrite: usage?.cacheWrite, cost: usage?.cost?.total,
    })
  }

  input(text: string): void {
    if (text) this.record('user_input', { inputHash: traceHash(text) })
  }

  userMessage(messageId: string, text: string): void {
    this.record('user_message', { messageId, messageHash: traceHash(text) })
  }

  child(childSessionId: string, childTraceId: string): void {
    this.record('child_trace', { childSessionId, childTraceId })
  }

  complete(outcome: 'completed' | 'failed' | 'stopped'): void {
    if (this.outcome !== 'failed' || outcome === 'stopped') this.outcome = outcome
  }

  beginCall(requestBody: string | undefined): CallCapture | undefined {
    if (this.closed || this.closePromise || this.eventCount >= MAX_EVENTS - 1) {
      this.truncated = true
      return undefined
    }
    const callId = randomUUID()
    const startedAt = Date.now()
    const captureRaw = requestBody !== undefined && Buffer.byteLength(requestBody) <= MAX_REQUEST_BYTES
      && startedAt < (this.rawAuthorizationExpiresAt ?? 0) && this.rawCalls < MAX_RAW_CALLS
    if (captureRaw) this.rawCalls++
    this.record('call_started', {
      callId, startedAt,
      requestHash: requestBody === undefined ? undefined : traceHash(requestBody),
      assetWatermark: this.assets.size,
    })
    const call: CallCapture = {
      callId, captureRaw,
      identifyTool: (toolUseId) => {
        if (toolUseId.length <= 256 && this.toolOrigins.size < MAX_EVENTS) this.toolOrigins.set(toolUseId, callId)
      },
      finish: ({ rawResponse, ...result }) => {
        if (!this.calls.delete(call)) return
        const endedAt = Date.now()
        if (captureRaw && rawResponse && result.responseComplete && requestBody !== undefined) {
          this.saveRaw(callId, requestBody, rawResponse, result, endedAt)
        } else {
          this.record('call_ended', { callId, endedAt, ...result, captureStatus: 'partial' })
        }
      },
    }
    this.calls.add(call)
    return call
  }

  trackDrain(drain: Promise<void>): void {
    this.drains.add(drain)
    void drain.finally(() => this.drains.delete(drain))
  }

  private saveRaw(callId: string, requestBody: string, response: NonNullable<CallResult['rawResponse']>, result: CallResult, endedAt: number): void {
    // 原文与索引分开。仅写请求体与响应体，不写 URL、请求头或响应头中的凭据。
    const dir = originalsFolder(this.sessionId)
    const ref = `${callId}.json`
    this.enqueue(async () => {
      let captureStatus: 'captured' | 'partial' = 'partial'
      try {
        for (const path of [dirname(dir), dir]) {
          await mkdir(path, { recursive: true, mode: 0o700 })
          const entry = await lstat(path)
          if (!entry.isDirectory() || entry.isSymbolicLink() || (process.platform !== 'win32' && (entry.mode & 0o077) !== 0)) {
            throw new Error('Trace 原文目录不具备私有权限')
          }
        }
        await writeFile(join(dir, ref), JSON.stringify({
          version: 1, traceId: this.id, callId, requestBody, responseEncoding: 'base64',
          responseBody: response.body.toString('base64'), contentType: response.contentType,
        }), { mode: 0o600, flag: 'wx' })
        captureStatus = 'captured'
      } catch {
        console.warn('[Agent Trace] 原文未能写入私有目录')
      }
      const originalRef = captureStatus === 'captured' ? ref : undefined
      await appendFile(this.file, `${JSON.stringify({ version: 1, traceId: this.id, sessionId: this.sessionId,
        at: endedAt, kind: 'call_ended', callId, endedAt, ...result, captureStatus, originalRef })}\n`, { mode: 0o600 })
    })
  }

  asset(kind: 'skill' | 'knowledge' | 'artifact', id: string, fingerprint: string, sourceFingerprint?: string): void {
    // ID 可能含文件名。记录其稳定指纹，仍可与原资产或文件账本核对。
    const ref = `${kind}:${traceHash(id)}:${fingerprint}`
    if (this.assets.has(ref) || this.assets.size >= MAX_EVENTS) return
    this.assets.add(ref)
    this.record('asset_observed', { assetKind: kind, assetRef: ref, fingerprint, sourceFingerprint, assetSequence: this.assets.size })
  }

  observe(payload: AgentStreamPayload): void {
    if (payload.kind === 'agent_event' && payload.event.type === 'tool_start') {
      const { toolName, toolUseId, input, parentToolUseId } = payload.event
      this.tool('tool_use', toolUseId, input, { toolName, parentToolUseId })
    } else if (payload.kind === 'agent_event' && payload.event.type === 'tool_result') {
      const { toolUseId, result, isError, parentToolUseId } = payload.event
      this.tool('tool_result', toolUseId, result, { isError, parentToolUseId })
    } else if (payload.kind === 'sdk_message') {
      const message = payload.message
      if (message.type === 'result') {
        const result = message as SDKResultMessage
        this.record('runtime_result', {
          reportedSuccess: result.subtype === 'success', inputTokens: result.usage?.input_tokens,
          outputTokens: result.usage?.output_tokens, costUsd: result.total_cost_usd,
        })
        return
      }
      if ((message.type !== 'assistant' && message.type !== 'user') || message.isReplay
        || ('_partial' in message && message._partial)) return
      const sdk = message as SDKAssistantMessage | SDKUserMessage
      if (!Array.isArray(sdk.message?.content)) return
      for (const block of sdk.message.content) {
        if (block.type === 'tool_use' && typeof block.id === 'string') this.tool('tool_use', block.id, block.input, { toolName: block.name, messageId: sdk.uuid })
        if (block.type === 'tool_result' && typeof block.tool_use_id === 'string') this.tool('tool_result', block.tool_use_id, block.content ?? '', { isError: block.is_error, messageId: sdk.uuid })
      }
      if (sdk.type === 'assistant' && sdk.uuid) {
        const text = traceMessageText(sdk)
        this.record('assistant_message', { messageId: sdk.uuid, resolvedModel: sdk.message.model, messageHash: text ? traceHash(text) : undefined })
      }
    } else if (payload.kind === 'proma_event' && payload.event.type === 'permission_resolved') {
      this.record('permission_decision', { requestId: payload.event.requestId, decision: payload.event.behavior })
    }
  }

  private tool(kind: 'tool_use' | 'tool_result', toolUseId: string, value: unknown, fields: Record<string, unknown>): void {
    const dedupKey = `${kind}:${toolUseId}`
    if (toolUseId.length > 256 || this.observedTools.has(dedupKey) || this.observedTools.size >= MAX_EVENTS) return
    const data = typeof value === 'string' ? value : JSON.stringify(value)
    this.observedTools.add(dedupKey)
    const safeFields = Object.fromEntries(Object.entries(fields).filter(([, field]) => typeof field === 'boolean' || typeof field === 'string' && field.length <= 256))
    this.record(kind, { ...safeFields, toolUseId, callId: this.toolOrigins.get(toolUseId), fingerprint: data === undefined ? undefined : traceHash(data) })
  }

  close(): Promise<void> {
    return this.closePromise ??= this.finish()
  }

  private async finish(): Promise<void> {
    await Promise.all(this.drains)
    for (const call of this.calls) call.finish({ responseComplete: false })
    this.record('run_ended', { truncated: this.truncated, outcome: this.outcome })
    this.closed = true
    await this.pending
  }
}

export function traceMessageText(message: SDKAssistantMessage | SDKUserMessage): string {
  const content = message.message?.content
  if (!Array.isArray(content)) return ''
  return content.flatMap((block) => block.type === 'text' && typeof block.text === 'string' ? [block.text] : []).join('\n')
}

/** 从本会话 Trace 目录按精确 ID 取证，读取上限与瀑布图一致。 */
export async function readAgentTraceLedger(sessionId: string, traceId: string): Promise<{ fingerprint: string; rows: Record<string, unknown>[] }> {
  if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/.test(traceId)) throw new Error('Trace 标识无效')
  const dir = traceFolder(sessionId)
  const names = (await readdir(dir)).filter((name) => /^\d{13}-[\da-f-]{36}\.jsonl$/.test(name) && name.endsWith(`-${traceId}.jsonl`))
  if (names.length !== 1) throw new Error('当前会话无此 Trace，或记录重复')
  const file = await open(join(dir, names[0]!), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await file.stat()
    if (!info.isFile() || info.size > MAX_RUN_BYTES) throw new Error('Trace 记录无法核验')
    const bytes = Buffer.alloc(info.size)
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0)
    if (bytesRead !== info.size || (await file.stat()).size !== info.size) throw new Error('Trace 正在写入，请稍候刷新')
    const rows = bytes.toString('utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>)
    if (rows[0]?.kind !== 'run_started' || rows.some((row) => row?.version !== 1 || row.sessionId !== sessionId || row.traceId !== traceId)) {
      throw new Error('Trace 与当前会话不匹配')
    }
    return { fingerprint: traceHash(bytes), rows }
  } finally {
    await file.close()
  }
}

export async function listAgentTraces(sessionId: string): Promise<AgentTraceList> {
  const directory = traceFolder(sessionId)
  const files = await readdir(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  const names = files.filter((name) => /^\d{13}-[\da-f-]{36}\.jsonl$/.test(name)).sort().slice(-MAX_RECENT_RUNS).reverse()
  const runs = (await Promise.all(names.map((name) => readTraceSummary(join(directory, name))))).flatMap((run) => run ? [run] : [])
  const history = await stat(getAgentSessionMessagesPath(sessionId)).catch(() => undefined)
  const expiresAt = authorizedUntil.get(sessionId)
  return { runs, hasSessionHistory: Boolean(history?.isFile() && history.size > 0), authorizationExpiresAt: expiresAt && expiresAt > Date.now() ? expiresAt : undefined }
}

/** IPC 另行确认导出。只允许导出当前会话中确实保存过原文的调用。 */
export async function readAgentTraceOriginal(sessionId: string, traceId: string, callId: string): Promise<string> {
  const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/
  if (!uuid.test(traceId) || !uuid.test(callId)) throw new Error('Trace 调用标识无效')
  const { runs } = await listAgentTraces(sessionId)
  const run = runs.find((item) => item.traceId === traceId)
  if (!run?.calls.some((call) => call.callId === callId && call.captureStatus === 'captured')) {
    throw new Error('当前会话无此调用的原文')
  }
  const handle = await open(join(originalsFolder(sessionId), `${callId}.json`), constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const info = await handle.stat()
    if (!info.isFile() || info.size > MAX_RUN_BYTES) throw new Error('Trace 原文格式无效')
    const text = await handle.readFile('utf8')
    const original = JSON.parse(text) as { traceId?: string; callId?: string; requestBody?: string; responseBody?: string }
    if (original.traceId !== traceId || original.callId !== callId
      || typeof original.requestBody !== 'string' || typeof original.responseBody !== 'string') throw new Error('Trace 原文与调用不匹配')
    const log = await readFile(join(traceFolder(sessionId), `${run.startedAt}-${run.traceId}.jsonl`), 'utf8')
    const rows = log.split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>)
    const starts = rows.find((row) => row.callId === callId && row.kind === 'call_started')
    const ends = rows.find((row) => row.callId === callId && row.kind === 'call_ended')
    if (traceHash(original.requestBody) !== starts?.requestHash
      || traceHash(Buffer.from(original.responseBody, 'base64')) !== ends?.responseHash) throw new Error('Trace 原文与指纹不匹配')
    return text
  } finally {
    await handle.close()
  }
}

async function readTraceSummary(path: string): Promise<AgentTraceRunSummary | undefined> {
  if ((await stat(path)).size > MAX_RUN_BYTES) return undefined
  const raw = await readFile(path, 'utf8')
  const calls = new Map<string, AgentTraceCallSummary>()
  let summary: AgentTraceRunSummary | undefined
  let sessionEvidence = false
  let truncated = false
  let opaqueTransport = false
  for (const line of raw.split('\n')) {
    if (!line) continue
    let row: Record<string, unknown>
    try { row = JSON.parse(line) as Record<string, unknown> } catch { truncated = true; continue }
    if (row?.version !== 1) continue
    if (row.kind === 'run_started' && typeof row.traceId === 'string' && typeof row.runtime === 'string' && typeof row.startedAt === 'number') {
      summary = { traceId: row.traceId, startedAt: row.startedAt, runtime: row.runtime, captureStatus: 'missing', calls: [], toolCount: 0, assetCount: 0 }
      opaqueTransport = row.opaqueTransport === true
    } else if (summary && row.traceId === summary.traceId) {
      if (row.kind === 'run_ended' && typeof row.at === 'number') { summary.endedAt = row.at; truncated ||= row.truncated === true }
      if (row.kind === 'user_input' || row.kind === 'assistant_message') sessionEvidence = true
      if (row.kind === 'pi_response' || row.kind === 'pi_retry' || row.kind === 'pi_usage') {
        const pi = summary.pi ??= { httpStatuses: [] as number[], retries: 0, httpRetries: 0, extra: 0, retryDelayMs: 0, errors: 0,
          inputTokens: 0, outputTokens: 0, cacheRead: 0, cacheWrite: 0, knownCostUsd: 0, unpriced: 0, messages: 0 }
        const count = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
        if (row.kind === 'pi_response' && typeof row.status === 'number') pi.httpStatuses.push(row.status)
        if (row.kind === 'pi_retry') {
          pi.retries++
          if (row.source === 'http') pi.httpRetries++
          pi.retryDelayMs += count(row.delayMs)
        }
        if (row.kind === 'pi_usage') {
          pi.messages++
          if (row.source === 'error') pi.errors++
          if (row.source === 'extra') pi.extra++
          pi.inputTokens += count(row.input)
          pi.outputTokens += count(row.output)
          pi.cacheRead += count(row.cacheRead)
          pi.cacheWrite += count(row.cacheWrite)
          if (count(row.cost)) pi.knownCostUsd += count(row.cost)
          else pi.unpriced++
        }
      }
      if (row.kind === 'tool_use') summary.toolCount++
      if (row.kind === 'asset_observed') summary.assetCount++
      if (row.kind === 'call_started' && typeof row.callId === 'string' && typeof row.startedAt === 'number') {
        calls.set(row.callId, { callId: row.callId, startedAt: row.startedAt, captureStatus: 'partial' })
      }
      if (row.kind === 'call_ended' && typeof row.callId === 'string') {
        const call = calls.get(row.callId)
        if (!call) continue
        if (typeof row.endedAt === 'number') call.endedAt = row.endedAt
        if (typeof row.httpStatus === 'number') call.httpStatus = row.httpStatus
        if (row.captureStatus === 'captured') call.captureStatus = 'captured'
      }
    }
  }
  if (!summary) return undefined
  summary.calls = [...calls.values()]
  summary.captureStatus = calls.size > 0
    ? summary.endedAt && !truncated && !opaqueTransport && summary.calls.every((call) => call.captureStatus === 'captured') ? 'captured' : 'partial'
    : sessionEvidence ? 'session_only' : 'missing'
  return summary
}
