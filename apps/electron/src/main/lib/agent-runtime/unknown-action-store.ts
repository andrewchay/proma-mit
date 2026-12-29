/**
 * 未知结果动作的持久化登记。
 *
 * 桌面动作、受管浏览器、MCP 工具调用在失败时会被判为「结果未知」——动作可能已经
 * 生效。此前这只是一个返回给模型的提示：模型完全可以在下一轮直接再调一次同一个
 * 动作，造成重复点击、重复提交、重复下单。提示不具备约束力。
 *
 * 这里把未知结果落盘，并在执行入口拦住"同一个动作的重复调用"，直到有人明确处理：
 * - 记录：动作指纹（工具 + 目标）、理由、时间；
 * - 拦截：同会话同指纹存在 pending 记录时，执行入口直接拒绝；
 * - 解除：`resolveUnknownAction` 由上层在取得可核验结果或用户明确确认后调用。
 *
 * 未知状态本身是事实，不会因为"下一个动作成功了"自动消失——成功的动作可能是
 * 另一次点击，不构成对上一次的核验。
 *
 * 崩溃恢复：派发前登记会写入本进程的 boot 标识（phase=dispatched）。应用在派发后异常
 * 退出时不会有人写结算事件，重启加载时这些记录会被识别为"上次运行中断"（phase=interrupted），
 * 保留 pending 继续拦截重试，并补一条可审计的中断事件说明为什么结果未知。
 */

import { createHash, randomUUID } from 'node:crypto'
import { appendFile, mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { getConfigDir } from '../config-paths'

/** 一次「登记之后发生了什么」。dispatched 表示已派发待结算，interrupted 表示上次运行中断。 */
export type UnknownActionPhase = 'unknown' | 'dispatched' | 'interrupted'

export interface UnknownActionRecord {
  id: string
  sessionId: string
  /** 动作指纹（工具 + 目标），用于判断"是不是同一个动作"。 */
  actionKey: string
  tool: string
  detail: Record<string, unknown>
  /** 判定为未知的依据。 */
  reason: string
  createdAt: string
  status: 'pending' | 'resolved'
  phase: UnknownActionPhase
  /** 派发前登记时所在的进程实例；用来判断该动作是否由"上一次运行"遗留。 */
  bootId?: string
  /** 应用在派发后中断的时间；存在即表示这条记录不是本次运行产生。 */
  interruptedAt?: string
  resolvedAt?: string
  resolution?: string
  /** 用户已确认动作生效的时间；确认后仍保留 pending，持续阻止同一动作重试。 */
  acknowledgedAt?: string
}

interface StoredEvent {
  type: 'unknown' | 'dispatched' | 'unknown_failed' | 'interrupted' | 'confirmed_applied' | 'resolved'
  id: string
  sessionId: string
  actionKey: string
  tool?: string
  detail?: Record<string, unknown>
  reason?: string
  createdAt: string
  bootId?: string
  resolution?: string
}

const FILE_NAME = 'unknown-actions.jsonl'
/** 本进程实例标识。每次进程启动不同；测试用 __resetUnknownActionCacheForTest 模拟重启。 */
let bootId = randomUUID()
let pending = new Map<string, UnknownActionRecord>()
let loadPromise: Promise<void> | undefined
const inFlight = new Set<string>()

const cacheKey = (sessionId: string, actionKey: string): string => `${sessionId}\u0000${actionKey}`
const filePath = (): string => join(getConfigDir(), FILE_NAME)
const INTERRUPTED_REASON = '应用在动作派发后中断，结果未知：请先核对目标系统，再决定是否需要处理'

function toRecord(event: StoredEvent): UnknownActionRecord {
  const phase: UnknownActionPhase = event.type === 'dispatched' ? 'dispatched' : 'unknown'
  return {
    id: event.id,
    sessionId: event.sessionId,
    actionKey: event.actionKey,
    tool: event.tool ?? '',
    detail: event.detail ?? {},
    reason: event.reason ?? '',
    createdAt: event.createdAt,
    status: 'pending',
    phase,
    ...(event.type === 'dispatched' && event.bootId ? { bootId: event.bootId } : {}),
  }
}

async function readEvents(): Promise<StoredEvent[]> {
  let text: string
  try {
    text = await readFile(filePath(), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  return text.split('\n').filter((line) => line.trim()).map((line) => {
    const event = JSON.parse(line) as StoredEvent
    const knownType = event?.type === 'unknown' || event?.type === 'dispatched' || event?.type === 'unknown_failed' ||
      event?.type === 'interrupted' || event?.type === 'confirmed_applied' || event?.type === 'resolved'
    if (!event || !knownType ||
      typeof event.id !== 'string' || typeof event.sessionId !== 'string' ||
      typeof event.actionKey !== 'string' || typeof event.createdAt !== 'string') {
      throw new Error('未知动作登记文件损坏，不能安全执行动作')
    }
    return event
  })
}

/** 所有并发调用等待同一次重建，错误时保持关闭并允许下次重新读取。 */
async function ensureLoaded(): Promise<void> {
  if (!loadPromise) {
    loadPromise = (async () => {
      const records = new Map<string, UnknownActionRecord>()
      for (const event of await readEvents()) {
        const key = cacheKey(event.sessionId, event.actionKey)
        if (event.type === 'unknown' || event.type === 'dispatched') {
          records.set(key, toRecord(event))
          continue
        }
        const current = records.get(key)
        // 同一指纹可能已有新记录，旧动作的后续事件不能改写或解除新记录。
        if (current?.id !== event.id) continue
        if (event.type === 'resolved') {
          records.delete(key)
          continue
        }
        if (event.type === 'interrupted') {
          // 中断标记一旦写明就保留：它解释的是"为什么这条结果未知"。
          records.set(key, { ...current, phase: 'interrupted', interruptedAt: event.createdAt, reason: event.reason ?? INTERRUPTED_REASON })
          continue
        }
        if (event.type === 'unknown_failed') {
          records.set(key, { ...current, phase: 'unknown', reason: event.reason ?? current.reason })
          continue
        }
        records.set(key, {
          ...current,
          resolution: event.resolution,
          acknowledgedAt: event.createdAt,
        })
      }
      pending = records
      // 多实例模式无法根据 bootId 判断另一进程是否已退出；保留待核对状态。
      if (process.env.PROMA_ALLOW_MULTI_INSTANCE !== '1') await reconcileInterruptedActions()
    })().catch((error: unknown) => {
      loadPromise = undefined
      throw error
    })
  }
  await loadPromise
}

/**
 * 把「上次运行派发后未结算」的记录标记为中断。
 *
 * 只认 bootId 与当前进程不同的 dispatched 记录：本次运行仍在途的动作不会被误标。
 * 标记必须先落内存（拦截重试立刻生效），落盘失败只损失一条审计事件，不阻断门禁。
 */
async function reconcileInterruptedActions(): Promise<UnknownActionRecord[]> {
  const interrupted: UnknownActionRecord[] = []
  for (const [key, record] of pending) {
    if (record.phase !== 'dispatched' || !record.bootId || record.bootId === bootId) continue
    const interruptedAt = new Date().toISOString()
    const next: UnknownActionRecord = {
      ...record,
      phase: 'interrupted',
      interruptedAt,
      reason: `${INTERRUPTED_REASON}（派发于 ${record.createdAt}，原登记：${record.reason}）`,
    }
    pending.set(key, next)
    interrupted.push(next)
    try {
      await append({
        type: 'interrupted',
        id: record.id,
        sessionId: record.sessionId,
        actionKey: record.actionKey,
        reason: next.reason,
        createdAt: interruptedAt,
      })
    } catch (error) {
      console.warn('[未知动作] 中断标记落盘失败，内存门禁仍生效:', error)
    }
  }
  return interrupted
}

/**
 * 显式触发一次崩溃对账并返回本次发现的遗留记录。
 *
 * 加载时已自动执行一次；启动流程可再调用以拿到数量，用于提示"上次运行有 N 条动作未结算"。
 */
export async function reconcileUnknownActionsAfterRestart(): Promise<UnknownActionRecord[]> {
  await ensureLoaded()
  return [...pending.values()].filter((record) => record.phase === 'interrupted')
}

async function append(event: StoredEvent): Promise<void> {
  await mkdir(getConfigDir(), { recursive: true })
  await appendFile(filePath(), `${JSON.stringify(event)}\n`, 'utf8')
}

/** 构造动作指纹：同一工具 + 同一目标视为"同一个动作"。 */
export function buildActionKey(tool: string, target: string): string {
  return `${tool}:${target}`
}

/** 稳定序列化：对象键排序，保证同参数不同书写顺序得到同一指纹。 */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null)
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`).join(',')}}`
}

/** 别名共用的动作指纹。登记文件中不写入地址、启动参数或请求正文。 */
export function operationDigest(value: unknown): string {
  return createHash('sha256').update(stableStringify(value)).digest('hex')
}

/** 稳定的短哈希，用于把长参数压进指纹（不追求密码学强度）。 */
export function hashDetail(value: unknown): string {
  let hash = 5381
  const text = typeof value === 'string' ? value : stableStringify(value ?? null)
  for (let index = 0; index < text.length; index += 1) {
    hash = ((hash << 5) + hash + text.charCodeAt(index)) | 0
  }
  return Math.abs(hash).toString(36)
}

/** 登记一次结果未知的动作。 */
export async function recordUnknownAction(input: {
  sessionId: string
  tool: string
  actionKey: string
  detail?: Record<string, unknown>
  reason: string
  /** dispatched=已派发待结算（崩溃对账依据）；unknown=已经确认结果未知（默认）。 */
  phase?: 'unknown' | 'dispatched'
}): Promise<UnknownActionRecord> {
  await ensureLoaded()
  const phase: UnknownActionPhase = input.phase ?? 'unknown'
  const record: UnknownActionRecord = {
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    sessionId: input.sessionId,
    actionKey: input.actionKey,
    tool: input.tool,
    detail: input.detail ?? {},
    reason: input.reason,
    createdAt: new Date().toISOString(),
    status: 'pending',
    phase,
    ...(phase === 'dispatched' ? { bootId } : {}),
  }
  pending.set(cacheKey(record.sessionId, record.actionKey), record)
  await append({
    type: phase === 'dispatched' ? 'dispatched' : 'unknown',
    id: record.id,
    sessionId: record.sessionId,
    actionKey: record.actionKey,
    tool: record.tool,
    detail: record.detail,
    reason: record.reason,
    createdAt: record.createdAt,
    ...(phase === 'dispatched' ? { bootId } : {}),
  })
  return record
}

/** 在调用外部服务前登记；并发重复动作不能同时进入。 */
export async function beginTrackedAction(input: {
  sessionId: string
  tool: string
  actionKey: string
  detail?: Record<string, unknown>
  reason: string
  operationKeys?: string[]
}): Promise<UnknownActionRecord | undefined> {
  await ensureLoaded()
  const key = cacheKey(input.sessionId, input.actionKey)
  if (pending.has(key) || inFlight.has(key)) return undefined
  const aliases = input.operationKeys ?? []
  const locks = aliases.map(alias => cacheKey(input.sessionId, alias))
  if (locks.some(lock => inFlight.has(lock))) return undefined
  if (aliases.length) {
    for (const record of pending.values()) {
      if (record.sessionId !== input.sessionId) continue
      const stored = record.detail.operationKeys
      if (Array.isArray(stored) && stored.some(alias => aliases.includes(alias))) return undefined
    }
  }
  // 先同时占用主键和别名，待登记可见后由 pending 负责跨调用、跨重启拦截。
  inFlight.add(key)
  for (const lock of locks) inFlight.add(lock)
  try {
    const detail = aliases.length ? { ...input.detail, operationKeys: aliases } : input.detail
    return await recordUnknownAction({ ...input, detail, phase: 'dispatched' })
  } catch (error) {
    inFlight.delete(key)
    throw error
  } finally {
    for (const lock of locks) inFlight.delete(lock)
  }
}

/** 成功响应落盘后解除；失败时追加实际原因并保留门禁。 */
export async function finishTrackedAction(record: UnknownActionRecord, completed: boolean, reason?: string): Promise<void> {
  const key = cacheKey(record.sessionId, record.actionKey)
  inFlight.delete(key)
  if (completed) {
    await resolveUnknownAction({ sessionId: record.sessionId, id: record.id, resolution: reason ?? '服务调用已返回成功' })
    return
  }

  const failedAt = new Date().toISOString()
  const failureReason = reason ?? record.reason
  await append({
    type: 'unknown_failed',
    id: record.id,
    sessionId: record.sessionId,
    actionKey: record.actionKey,
    reason: failureReason,
    createdAt: failedAt,
  })
  if (pending.get(key)?.id === record.id) {
    // 失败原因已明确：phase 回到 unknown，重启时不再被当成本次引入的新崩溃。
    pending.set(key, { ...record, phase: 'unknown', reason: failureReason })
  }
}

/** 查询同会话同指纹是否有未解除的未知结果。 */
export async function findPendingUnknownAction(
  sessionId: string,
  actionKey: string,
): Promise<UnknownActionRecord | undefined> {
  await ensureLoaded()
  return pending.get(cacheKey(sessionId, actionKey))
}

/** 列出会话内所有未解除的未知结果。 */
export async function listPendingUnknownActions(sessionId: string): Promise<UnknownActionRecord[]> {
  await ensureLoaded()
  return [...pending.values()].filter((record) => record.sessionId === sessionId)
}

/** 列出本机仍被门禁拦截的未知动作，供设置中的只读待核对面板使用。 */
export async function listPendingUnknownActionsForReview(): Promise<UnknownActionRecord[]> {
  await ensureLoaded()
  return [...pending.values()]
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
    .slice(0, 300)
}

/** 持久化“已生效”的人工结论，但不解除 pending：同一动作之后也不能重试。 */
export async function confirmUnknownActionApplied(input: {
  sessionId: string
  id: string
  resolution: string
}): Promise<UnknownActionRecord | undefined> {
  await ensureLoaded()
  const key = [...pending.entries()].find(([, item]) => item.id === input.id && item.sessionId === input.sessionId)?.[0]
  const record = key ? pending.get(key) : undefined
  if (!key || !record || inFlight.has(key) || (record.phase === 'dispatched' && record.bootId !== bootId)) return undefined

  const acknowledgedAt = new Date().toISOString()
  await append({
    type: 'confirmed_applied',
    id: record.id,
    sessionId: record.sessionId,
    actionKey: record.actionKey,
    createdAt: acknowledgedAt,
    resolution: input.resolution,
  })
  const confirmed = { ...record, resolution: input.resolution, acknowledgedAt }
  if (pending.get(key)?.id === record.id) pending.set(key, confirmed)
  return confirmed
}

/**
 * 解除未知状态。
 *
 * 只能在取得可核验结果或用户明确处理后调用；调用方必须给出处理依据，
 * 便于事后审计"为什么允许继续"。
 */
export async function resolveUnknownAction(input: {
  sessionId: string
  /** 按 id 或指纹解除，二选一。 */
  id?: string
  actionKey?: string
  resolution: string
}): Promise<UnknownActionRecord | undefined> {
  await ensureLoaded()
  const record = input.id
    ? [...pending.values()].find((item) => item.id === input.id && item.sessionId === input.sessionId)
    : input.actionKey
      ? pending.get(cacheKey(input.sessionId, input.actionKey))
      : undefined
  if (!record || inFlight.has(cacheKey(record.sessionId, record.actionKey)) || (record.phase === 'dispatched' && record.bootId !== bootId)) return undefined

  const resolvedAt = new Date().toISOString()
  await append({
    type: 'resolved',
    id: record.id,
    sessionId: record.sessionId,
    actionKey: record.actionKey,
    createdAt: resolvedAt,
    resolution: input.resolution,
  })
  const key = cacheKey(record.sessionId, record.actionKey)
  if (pending.get(key)?.id === record.id) pending.delete(key)
  return { ...record, status: 'resolved', resolvedAt, resolution: input.resolution }
}

/** 执行入口的拦截判定：返回拦截文案，未登记时返回 undefined。 */
export async function blockIfUnknownAction(input: {
  sessionId: string
  tool: string
  actionKey: string
  confirmHint: string
}): Promise<string | undefined> {
  const record = await findPendingUnknownAction(input.sessionId, input.actionKey)
  if (!record) return undefined
  if (record.acknowledgedAt) {
    return (
      `${input.tool} 拒绝执行：同一次动作（${record.actionKey}）已确认生效` +
      `（${record.resolution ?? '用户确认'}，确认于 ${record.acknowledgedAt}）。` +
      '该人工结论已持久化，仍禁止重试；可用 ListUnknownActions 查看待处理记录。'
    )
  }
  return (
    `${input.tool} 拒绝执行：同一次动作（${record.actionKey}）在 ${record.createdAt} 的结果未知（${record.reason}），` +
    `动作可能已经生效。${input.confirmHint}` +
    `确认后调用 ResolveUnknownAction（action_key=${record.actionKey}）由用户核对并解除，` +
    `或用 ListUnknownActions 查看本会话全部待处理动作；未经用户确认不会放行（也可调用 resolveUnknownAction）。`
  )
}

/** 仅供测试：清空内存状态并轮换 bootId，等价于"进程重启后重新读盘"。 */
export function __resetUnknownActionCacheForTest(): void {
  pending = new Map()
  inFlight.clear()
  loadPromise = undefined
  bootId = randomUUID()
}
