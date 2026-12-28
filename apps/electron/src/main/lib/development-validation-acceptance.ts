import { ownerBrowserCoverageIssue } from './owner-required-checks'
/**
 * 运行验证证据的采信规则。
 *
 * 职责：判断一份运行证据能否作为评审/验收依据。
 * 边界：
 * - 只做证据侧的判定，不执行任何命令、不读取工作区文件；
 * - 采信不代表业务质量达标，只说明"这条证据可信且与本成果绑定"；
 * - command 方式沿用既有语义（退出码 0 且未超时）；browser_assertions 必须有逐项断言结果，
 *   不允许"只跑过就算通过"。
 */

import { createHash } from 'node:crypto'
import type { DevelopmentValidationEvidence, OwnerDevelopmentDeliveryArtifact } from '@gravitas/shared'
import { BROWSER_CASE_PREFIX, parseOwnerBrowserCase } from './owner-runtime-browser-case'

/** 运行证据有效期：超期须重跑，避免拿旧结果充当新鲜成功。 */
export const DEVELOPMENT_VALIDATION_EVIDENCE_VALIDITY_MS = 30 * 60 * 1000

/** 允许的时钟前偏：超过即视为伪造或时钟错乱的时间戳。 */
export const DEVELOPMENT_VALIDATION_CLOCK_SKEW_MS = 5 * 60 * 1000

export interface DevelopmentValidationVerdict {
  accepted: boolean
  reason?: string
}

function reject(reason: string): DevelopmentValidationVerdict {
  return { accepted: false, reason }
}

/**
 * 判定一份运行证据是否可采信。
 *
 * @param evidence 候选证据（可缺省，缺省即无证据）
 * @param options expectedSnapshotHash 为当前成果指纹，与证据绑定值不一致即失效
 */
export function evaluateDevelopmentValidationEvidence(
  evidence: DevelopmentValidationEvidence | undefined,
  options: { expectedSnapshotHash: string; now?: number },
): DevelopmentValidationVerdict {
  if (!evidence) return reject('缺少运行验证证据')
  const { result, freshness } = evidence
  // freshness 已覆盖身份/配置/变化集漂移，不必在此重复推导。
  if (freshness !== 'fresh') return reject(`证据不是新鲜成功（${freshness}）${evidence.reason ? `：${evidence.reason}` : ''}`)
  if (result.timedOut || result.exitCode === null) return reject('进程未确认退出，不能计为成功')
  if (result.outputTruncated) return reject('输出被截断，不能作为成功依据')
  if (result.snapshotContentHash !== options.expectedSnapshotHash) return reject('证据绑定的成果已变更，须重新验证')
  const now = options.now ?? Date.now()
  // 未来时间会让"是否过期"恒为否，等价于永久有效，必须单独拒绝。
  if (result.finishedAt > now + DEVELOPMENT_VALIDATION_CLOCK_SKEW_MS) return reject('证据完成时间在未来，不能采信')
  if (now - result.finishedAt > DEVELOPMENT_VALIDATION_EVIDENCE_VALIDITY_MS) {
    return reject(`证据已过期（有效期 ${DEVELOPMENT_VALIDATION_EVIDENCE_VALIDITY_MS / 60000} 分钟）`)
  }
  if (result.method === 'browser_assertions') {
    // 断言全通过对齐，但仍须整体状态成功：status 失败或退出码非 0 不得被采信。
    if (result.status !== 'passed' || result.exitCode !== 0) return reject(`验证状态为 ${result.status}（退出码 ${result.exitCode ?? 'null'}），不是成功`)
    const checks = result.checks ?? []
    if (checks.length === 0) return reject('浏览器断言缺少逐项结果，不能只凭退出码采信')
    if (checks.some(check => check.status === 'failed')) return reject('存在失败的断言项')
    if (!checks.some(check => check.status === 'passed')) return reject('没有任何通过的断言项')
    const issue = ownerBrowserCoverageIssue(result.command, checks)
    return issue ? reject(issue) : { accepted: true }
  }
  if (result.status !== 'passed' || result.exitCode !== 0) return reject(`验证状态为 ${result.status}，不是成功`)
  return { accepted: true }
}

/**
 * 判断一条已交接的验证证据是否已过期。
 *
 * 为什么不用交接时写下的 `expired`：那是生成时的快照，评审或验收可能在其后很久才发生。
 * 这里在判定时按 `finishedAt` 重新计算，`expired` 仅作为"生成时就已过期"的额外否决。
 */
export function isOwnerValidationEvidenceExpired(
  item: { finishedAt?: number; expired?: boolean },
  now = Date.now(),
): boolean {
  if (item.expired === true) return true
  if (typeof item.finishedAt !== 'number') return false
  // 未来时间戳视为不可采信（按过期处理），否则超期判断会被绕过。
  if (item.finishedAt > now + DEVELOPMENT_VALIDATION_CLOCK_SKEW_MS) return true
  return now - item.finishedAt > DEVELOPMENT_VALIDATION_EVIDENCE_VALIDITY_MS
}

/** 运行标准可引用完整成功回执的输出，或以准确命令定位同一条已核验回执。 */
export function containsOwnerValidationEvidenceQuote(validation: OwnerDevelopmentDeliveryArtifact['validationEvidence'] | undefined, quote: string): boolean {
  if (!quote.trim()) return false
  return Boolean(validation?.some(item => {
    const output = item.outputTail
    const trusted = item.attemptState === 'completed' && item.freshness === 'fresh' && item.status === 'passed' && item.exitCode === 0
      && item.timedOut === false && item.outputTruncated === false && typeof output === 'string'
    if (!trusted || typeof output !== 'string') return false
    return ((quote.trim().length >= 12 && output.includes(quote))
      || quote === item.command || quote === `"command":${JSON.stringify(item.command)}`
      || quote === `"rawOutputSha256":${JSON.stringify(item.rawOutputSha256)}`
      || quote === `"validationId":${JSON.stringify(item.validationId)}`
      || matchesPassedBrowserCheckTitle(item.command, output, quote))
      && Buffer.byteLength(output, 'utf8') === item.rawOutputByteLength
      && createHash('sha256').update(output, 'utf8').digest('hex') === item.rawOutputSha256
  }))
}

/** 完整的结构化断言标题可短于普通输出片段，仍须属于本次命令中实际通过的断言。 */
function matchesPassedBrowserCheckTitle(command: string, output: string, quote: string): boolean {
  const prefix = 'browser:'
  if (!command.startsWith(prefix)) return false
  let checkIds: string[]
  try {
    checkIds = command.startsWith(BROWSER_CASE_PREFIX)
      ? [`case.${parseOwnerBrowserCase(command).id}`] : command.slice(prefix.length).split('+')
  } catch { return false }
  let checks: unknown
  try { checks = JSON.parse(output) } catch { return false }
  return Array.isArray(checks) && checks.some((check: unknown) => {
    if (!check || typeof check !== 'object') return false
    const { id, title, status } = check as { id?: unknown; title?: unknown; status?: unknown }
    return status === 'passed' && title === quote && typeof id === 'string' && checkIds.includes(id)
  })
}

/** 将逐字引用的状态字段定位到唯一一条通过完整性核验的回执。 */
export function resolveOwnerValidationMetadataQuote(validation: OwnerDevelopmentDeliveryArtifact['validationEvidence'] | undefined, quote: string): string | undefined {
  if (!validation?.length) return undefined
  const matches = validation.filter(item => {
    const status = { attemptState: item.attemptState, freshness: item.freshness, status: item.status, exitCode: item.exitCode }
    const metadata = [JSON.stringify(status), JSON.stringify({ command: item.command, validationId: item.validationId, ...status, timedOut: item.timedOut })]
    return metadata.some(body => quote === body || quote === body.slice(1, -1))
      && containsOwnerValidationEvidenceQuote([item], item.command)
  })
  return matches.length === 1 ? matches[0]!.command : undefined
}

/** Reviewer 与 Owner 拿到的是交接回执，必须从同一份完整原始输出还原断言。 */
export function ownerValidationHandoffIssue(item: NonNullable<OwnerDevelopmentDeliveryArtifact['validationEvidence']>[number]): string | undefined {
  if (!item.command.startsWith('browser:')) return
  const output = item.outputTail
  if (!output || item.outputTruncated || Buffer.byteLength(output) !== item.rawOutputByteLength
    || createHash('sha256').update(output).digest('hex') !== item.rawOutputSha256) return '浏览器断言输出不完整'
  try {
    const checks: unknown = JSON.parse(output)
    if (Array.isArray(checks) && checks.every(check => typeof check?.id === 'string')) {
      return ownerBrowserCoverageIssue(item.command, checks)
    }
  } catch { /* 畸形回执按缺失处理 */ }
  return '无法核对浏览器断言'
}
