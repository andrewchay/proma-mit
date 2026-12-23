import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { quoteMedia } from '@gravitas/core/media'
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
}

export interface SeedanceApprovalRequest {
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

function readPolicy(channel: Channel): BudgetPolicy {
  const origin = URL.parse(channel.baseUrl)
  if (!channel.channelId || !positiveInteger(channel.channelUpdatedAt) || !channel.model || origin?.protocol !== 'https:' || origin.username || origin.password
    || origin.search || origin.hash) {
    throw new SeedanceAuthorizationError('请明确选择已配置的 HTTPS 渠道和模型')
  }
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(join(getConfigDir(), policyFile), 'utf8'))
  } catch {
    throw new SeedanceAuthorizationError('缺少可用的本机费用配置 ' + policyFile)
  }
  const policy = raw as Partial<BudgetPolicy> | null
  if (!policy || policy.channelId !== channel.channelId || policy.channelUpdatedAt !== channel.channelUpdatedAt || policy.model !== channel.model || policy.baseUrl !== channel.baseUrl
    || typeof policy.version !== 'string' || !policy.version.trim()
    || !positiveInteger(policy.expiresAt) || policy.expiresAt <= Date.now()
    || !positiveInteger(policy.perShotFen) || !positiveInteger(policy.operationLimitFen)) {
    throw new SeedanceAuthorizationError('费用配置未核对、已过期或与当前渠道不匹配')
  }
  return {
    channelId: channel.channelId, channelUpdatedAt: channel.channelUpdatedAt, model: channel.model,
    baseUrl: channel.baseUrl, version: policy.version,
    expiresAt: policy.expiresAt, perShotFen: policy.perShotFen, operationLimitFen: policy.operationLimitFen,
  }
}

export async function approveSeedanceBudget(
  channel: Channel, missingShots: number, committedFen: number,
  request: SeedanceApprovalRequest, validateCurrent: () => Promise<void>,
): Promise<() => SeedanceChargeReservation> {
  const policy = readPolicy(channel)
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
  })) throw new SeedanceAuthorizationError('用户未确认外发或已撤销授权')

  const authorizedAt = Date.now()
  const expiresAt = Math.min(policy.expiresAt, authorizedAt + authorizationMs)
  const check = () => {
    if (request.isRevoked() || Date.now() >= expiresAt || JSON.stringify(readPolicy(channel)) !== JSON.stringify(policy)) {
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
