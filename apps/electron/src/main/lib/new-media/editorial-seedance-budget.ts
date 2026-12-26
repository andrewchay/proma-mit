import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { quoteMedia } from '@gravitas/core/media'
import type { EditorialSeedanceBudgetInput, EditorialSeedanceBudgetMode, EditorialSeedanceBudgetStatus, EditorialVideoFirstFrame } from '@gravitas/shared'
import { writeFileAtomic } from '@gravitas/shared/utils/node'
import { getConfigDir } from '../config-paths'

interface Channel {
  channelId?: string
  channelUpdatedAt?: number
  model?: string
  baseUrl: string
}

interface BudgetPolicy {
  channelId: string
  channelUpdatedAt: number
  model: string
  baseUrl: string
  version: string
  expiresAt: number
  perShotFen: number
  operationLimitFen: number
  mode?: EditorialSeedanceBudgetMode
}

export interface SeedanceChargeReservation {
  unit: 'CNY-fen'
  quoteVersion: string
  estimatedFen: number
  limitFen: number
  authorizedAt: number
  expiresAt: number
  actualFen: null
}

export interface SeedanceApproval {
  channelId: string
  model: string
  origin: string
  shotCount: number
  additionalFen: number
  committedFen: number
  limitFen: number
  firstFrame?: EditorialVideoFirstFrame
}

export interface SeedanceApprovalRequest {
  signal?: AbortSignal
  confirm: (details: SeedanceApproval) => Promise<boolean>
  isRevoked: () => boolean
  assertAccess?: () => void
}

export const SEEDANCE_AUTHORIZATION_PREFIX = 'Seedance 授权：'

export class SeedanceAuthorizationError extends Error {
  constructor(message: string) {
    super(SEEDANCE_AUTHORIZATION_PREFIX + message)
  }
}

const policyFile = 'editorial-seedance-budget.json'
const authorizationMs = 60 * 60_000

function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function scopedPolicyPath(channel: Channel, mode: EditorialSeedanceBudgetMode): string {
  const key = createHash('sha256').update(JSON.stringify([channel.channelId, channel.model, ...(mode === 'text' ? [] : [mode])])).digest('hex')
  return join(getConfigDir(), 'editorial-seedance-budget-' + key + '.json')
}

function policyPath(channel: Channel, mode: EditorialSeedanceBudgetMode): string {
  const scoped = scopedPolicyPath(channel, mode)
  return mode === 'text' && !existsSync(scoped) ? join(getConfigDir(), policyFile) : scoped
}

function requireBudgetChannel(channel: Channel): Required<Channel> {
  const origin = URL.parse(channel.baseUrl)
  if (!channel.channelId || !positiveInteger(channel.channelUpdatedAt) || !channel.model || origin?.protocol !== 'https:' || origin.username || origin.password
    || origin.search || origin.hash) {
    throw new SeedanceAuthorizationError('请明确选择已配置的 HTTPS 渠道和模型')
  }
  return { ...channel, channelId: channel.channelId, channelUpdatedAt: channel.channelUpdatedAt, model: channel.model }
}

function readPolicy(channel: Channel, mode: EditorialSeedanceBudgetMode): BudgetPolicy {
  const selected = requireBudgetChannel(channel)
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(policyPath(channel, mode), 'utf8'))
  } catch {
    throw new SeedanceAuthorizationError(mode === 'first-frame' ? '请先在 Seedance 视频设置配置首帧图生预算' : '缺少可用的本机费用配置 ' + policyFile)
  }
  const policy = raw as Partial<BudgetPolicy> | null
  if (!policy || policy.channelId !== channel.channelId || policy.channelUpdatedAt !== channel.channelUpdatedAt || policy.model !== channel.model || policy.baseUrl !== channel.baseUrl
    || typeof policy.version !== 'string' || !policy.version.trim()
    || !positiveInteger(policy.expiresAt) || policy.expiresAt <= Date.now()
    || !positiveInteger(policy.perShotFen) || !positiveInteger(policy.operationLimitFen) || (policy.mode ?? 'text') !== mode) {
    throw new SeedanceAuthorizationError('费用配置未核对、已过期或与当前渠道不匹配')
  }
  return {
    channelId: selected.channelId, channelUpdatedAt: selected.channelUpdatedAt, model: selected.model,
    baseUrl: selected.baseUrl, version: policy.version,
    expiresAt: policy.expiresAt, perShotFen: policy.perShotFen, operationLimitFen: policy.operationLimitFen,
  }
}

export function getSeedanceBudgetStatus(channel: Channel, mode: EditorialSeedanceBudgetMode = 'text'): EditorialSeedanceBudgetStatus {
  requireBudgetChannel(channel)
  if (!existsSync(policyPath(channel, mode))) return { status: 'missing' }
  try {
    const { perShotFen, operationLimitFen, expiresAt } = readPolicy(channel, mode)
    return { status: 'ready', perShotFen, operationLimitFen, expiresAt }
  } catch (error) {
    if (error instanceof SeedanceAuthorizationError) return { status: 'needs-review' }
    throw error
  }
}

export function saveSeedanceBudgetPolicy(channel: Channel, input: EditorialSeedanceBudgetInput, mode: EditorialSeedanceBudgetMode = 'text'): EditorialSeedanceBudgetStatus {
  const selected = requireBudgetChannel(channel)
  const { perShotFen, operationLimitFen } = input
  if (!positiveInteger(perShotFen) || !positiveInteger(operationLimitFen) || operationLimitFen < perShotFen) {
    throw new SeedanceAuthorizationError('请输入有效的每镜头费用，单作业上限至少应覆盖一个镜头')
  }
  const expiresAt = Date.now() + 24 * authorizationMs
  const policy: BudgetPolicy = {
    channelId: selected.channelId, channelUpdatedAt: selected.channelUpdatedAt, model: selected.model,
    baseUrl: selected.baseUrl, version: randomUUID(), expiresAt, perShotFen, operationLimitFen, mode,
  }
  writeFileAtomic(scopedPolicyPath(selected, mode), JSON.stringify(policy, null, 2))
  return { status: 'ready', perShotFen, operationLimitFen, expiresAt }
}

export async function approveSeedanceBudget(
  channel: Channel, missingShots: number, committedFen: number,
  request: SeedanceApprovalRequest, validateCurrent: () => Promise<void>,
  firstFrame?: EditorialVideoFirstFrame,
): Promise<() => SeedanceChargeReservation> {
  const mode = firstFrame ? 'first-frame' : 'text'
  const policy = readPolicy(channel, mode)
  const quote = quoteMedia({
    unit: 'CNY-fen', version: policy.version, expiresAt: policy.expiresAt,
    perJob: policy.perShotFen, perInputSecond: 0, perOutputSecond: 0,
  }, { inputMs: 0, outputMs: 0, copies: missingShots }, Date.now())
  if (quote.status !== 'estimated' || !Number.isSafeInteger(committedFen)
    || quote.amount > policy.operationLimitFen - committedFen) {
    throw new SeedanceAuthorizationError('本次及原有占额超出已配置的预算上限')
  }

  await validateCurrent()
  if (request.isRevoked() || !await request.confirm({
    channelId: policy.channelId, model: policy.model, origin: new URL(policy.baseUrl).origin,
    shotCount: missingShots, additionalFen: quote.amount, committedFen, limitFen: policy.operationLimitFen,
    ...(firstFrame ? { firstFrame } : {}),
  })) throw new SeedanceAuthorizationError('用户未确认外发或已撤销授权')

  const authorizedAt = Date.now()
  const expiresAt = Math.min(policy.expiresAt, authorizedAt + authorizationMs)
  const check = () => {
    if (request.isRevoked() || Date.now() >= expiresAt || JSON.stringify(readPolicy(channel, mode)) !== JSON.stringify(policy)) {
      throw new SeedanceAuthorizationError('授权或对应费率已失效，请重新确认')
    }
    return {
      unit: 'CNY-fen' as const, quoteVersion: policy.version, estimatedFen: policy.perShotFen,
      limitFen: policy.operationLimitFen, authorizedAt, expiresAt, actualFen: null,
    }
  }
  check()
  return check
}
