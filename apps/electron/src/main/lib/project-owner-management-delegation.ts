/** v6 规划协议允许的输出上限；与运行时校验、费用上界和授权记录保持同一口径。 */
export const OWNER_PLANNING_MAX_OUTPUT_TOKENS_V6 = 32768
export const OWNER_PLANNING_MAX_OUTPUT_TOKENS_LEGACY = 8192

/** 只有 GLM-5.3 系（长推理、v6 协议）使用 32768；其余模型维持既有 8192 上界。 */
export function ownerPlanningOutputCeiling(modelId: string, provider: string): 8192 | 32768 {
  return provider === 'zhipu' && /^glm-5\.3(?:-flash|-flashx)?$/i.test(modelId) ? OWNER_PLANNING_MAX_OUTPUT_TOKENS_V6 : OWNER_PLANNING_MAX_OUTPUT_TOKENS_LEGACY
}

/** 有界管理委托：复用Owner零工具出口，永久占用每次保守上界；无退款或未知状态自动重试。 */
import { parseOwnerDispatchLimits, remainingOwnerDispatchMicros } from './project-owner-dispatch-window'
import { createHash, randomUUID } from 'node:crypto'
import type { OwnerInitialPlanningRecovery, OwnerManagementAttentionCheck, OwnerManagementDelegation, OwnerManagementDelegationInput, OwnerManagementDelegationPreview, OwnerManagementDelegationView, OwnerManagerProfile } from '@gravitas/shared'
import { decideAttentionCarryover } from './project-owner-attention-carryover-policy'
import { getAgentProviderProtocol } from '@gravitas/shared'
import * as store from './project-sqlite-store'
import { getChannelById } from './channel-manager'
import { getAgentWorkspace } from './agent-workspace-manager'
import { getOwnerCarrierFacts, getOwnerRuntimeBinding, ownerCarrierBindingMatches, OWNER_INITIAL_PLAN_RETRY_PREFIX, OWNER_QUALITY_RETRY_PREFIX, ownerInitialPlanRetryRequestId } from './project-owner-runtime-binding'
import { matchesCurrentBoundRevisionRetry } from './project-owner-plan-service'
import { assertLocalActorEnabled, confirmProjectOwnerPlanDraft, getProjectOwnerPlanDraft, getProjectOwnerPlanningContext } from './project-owner-plan-service'
import { getProjectOwnerGoalDraft } from './project-owner-goal-service'
import { ownerObservationNeedsReconciliation, appendOwnerManagementMessage, getOwnerManagementMessage, getOwnerManager, recordOwnerManagementDelegationConfirmed } from './project-owner-management-store'
import { getPilotReviewedPriceEvidence, getPilotReviewedPriceEvidenceForModel } from './project-pilot-request-evidence'
import { readOwnerPlanningSnapshot, resolveOwnerPlanningTask } from './project-owner-planning-source'
import { requestOwnerManagementWake } from './project-owner-management-events'
import { readOwnerPlanningApiKey } from './owner-planning-configuration'
import { OWNER_PLANNING_V6_INPUT_TOKEN_CEILING, usesBoundedOwnerPlanningEnvelope } from './project-owner-planning-envelope'

interface Row { payload: string; integrity_hash: string }
interface GrantRow extends Row { revoked_at: number | null }
interface OwnerUsageTariff {
  priceEvidenceId: string
  priceEvidenceHash: string
  channelId: string
  modelId: string
  maxInputTokens: number
  maxOutputTokens: number
}
interface Claim { taskId: string; executionId: string; delegationId: string; reservedCostMicros: number; usageTariff?: OwnerUsageTariff }

function ownerUsageTariff(source: NonNullable<ReturnType<typeof resolveOwnerPlanningTask>>, delegation: OwnerManagementDelegation): OwnerUsageTariff | undefined {
  const channel = getChannelById(source.binding.channelId)
  // 使用签发委托时已核准的美元预算费率。国内直连牌价 ¥0.80/M、¥2.80/M 由原费率在 USDCNY ≥ 5.6 时覆盖。
  // 国内牌价与换算复核来源：open.bigmodel.cn/pricing；fred.stlouisfed.org/series/DEXCHUS（2026-11-13）。
  // 人员安排使用 v5 和较小输出上限；发送端同样强制 GLM 请求字节包络。
  const boundedProtocol = source.link.protocolVersion === '6'
    || (source.link.protocolVersion === '5' && source.link.purpose === 'owner_execution_assignment')
  if (!boundedProtocol || !channel?.enabled || channel.provider !== 'zhipu') return undefined
  const endpoint = channel.baseUrl.replace(/\/$/, '')
  if (endpoint !== 'https://api.z.ai/api/paas/v4' && endpoint !== 'https://open.bigmodel.cn/api/paas/v4') return undefined
  const price = getPilotReviewedPriceEvidence(delegation.priceEvidenceId)
  if (!price || price.evidenceId !== 'zai-glm-5.3-flash-2026-09-28' || price.model !== source.binding.modelId || price.providerKind !== 'openai') return undefined
  return { priceEvidenceId: price.evidenceId, priceEvidenceHash: hash(price), channelId: channel.id, modelId: price.model,
    maxInputTokens: Math.min(price.maxModelInputTokens, OWNER_PLANNING_V6_INPUT_TOKEN_CEILING), maxOutputTokens: source.link.maxOutputTokens }
}
const hash = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex')
function safeOutcomeDetail(detail: string | undefined): string | undefined {
  if (!detail) return undefined
  const safe = detail.replace(/\bBearer\s+\S+/gi, 'Bearer [已隐藏凭证]')
    .replace(/\bsk-[A-Za-z0-9_-]{12,}\b/g, '[已隐藏凭证]')
    .replace(/\b(api[_-]?key|authorization|token)\s*[:=]\s*\S+/gi, '$1=[已隐藏凭证]')
    .replace(/\s+/g, ' ').trim().slice(0, 600)
  return safe || undefined
}
function read<T>(row: Row): T {
  const value: unknown = JSON.parse(row.payload)
  if (!value || typeof value !== 'object' || hash(value) !== row.integrity_hash) throw new Error('Owner管理委托记录损坏，请保留原件核查')
  return value as T
}
function object(raw: unknown, fields: string[]): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).some(key => !fields.includes(key))) throw new Error('Owner管理委托字段无效')
  return raw as Record<string, unknown>
}
const fields = ['dispatchLimits', 'projectId', 'taskId', 'requestId', 'maxRequests', 'maxCostMicros', 'expiresAt', 'startApproval', 'autonomousExecution', 'autonomousWorkspaceEditVersion', 'initialPlanningRecovery']
const MAX_MANAGEMENT_REQUESTS = 12
function parse(raw: unknown): OwnerManagementDelegationInput {
  const value = object(raw, fields)
  for (const key of ['projectId', 'requestId', ...(value.taskId === undefined ? [] : ['taskId'])]) {
    if (typeof value[key] !== 'string' || !value[key].trim() || value[key] !== value[key].trim() || value[key].length > 128) throw new Error('Owner管理委托身份无效')
  }
  if (!Number.isSafeInteger(value.maxRequests) || Number(value.maxRequests) < 1 || (!value.autonomousExecution && Number(value.maxRequests) > MAX_MANAGEMENT_REQUESTS)
    || (value.autonomousExecution !== undefined && value.autonomousExecution !== true)
    || (value.autonomousWorkspaceEditVersion !== undefined && (value.autonomousWorkspaceEditVersion !== 1 || value.autonomousExecution !== true))
    || !Number.isSafeInteger(value.maxCostMicros) || Number(value.maxCostMicros) < 1 || Number(value.maxCostMicros) > 100_000_000
    || !Number.isSafeInteger(value.expiresAt)) throw new Error('Owner管理委托额度或期限无效')
  const dispatchLimits = value.dispatchLimits === undefined ? undefined : parseOwnerDispatchLimits(value.dispatchLimits, Number(value.maxCostMicros))
  let startApproval: OwnerManagementDelegationInput['startApproval']
  if (value.startApproval !== undefined) {
    const approval = object(value.startApproval, ['expectedGoalRevision', 'expectedPlanRevision', 'planFingerprint', 'contextFingerprint'])
    if (!Number.isSafeInteger(approval.expectedGoalRevision) || Number(approval.expectedGoalRevision) < 1
      || !Number.isSafeInteger(approval.expectedPlanRevision) || Number(approval.expectedPlanRevision) < 1
      || typeof approval.planFingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(approval.planFingerprint)
      || typeof approval.contextFingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(approval.contextFingerprint)) throw new Error('Owner方案启动确认绑定无效')
    startApproval = { expectedGoalRevision: Number(approval.expectedGoalRevision), expectedPlanRevision: Number(approval.expectedPlanRevision), planFingerprint: approval.planFingerprint, contextFingerprint: approval.contextFingerprint }
  }
  let initialPlanningRecovery: OwnerInitialPlanningRecovery | undefined
  if (value.initialPlanningRecovery !== undefined) {
    const recovery = object(value.initialPlanningRecovery, ['delegationId', 'executionId', 'receiptId'])
    const { delegationId, executionId, receiptId } = recovery
    if (startApproval || typeof delegationId !== 'string' || !delegationId || delegationId.length > 128
      || typeof executionId !== 'string' || !executionId || executionId.length > 128
      || typeof receiptId !== 'string' || !/^[a-f0-9]{64}$/.test(receiptId)) throw new Error('首次规划恢复来源无效')
    initialPlanningRecovery = { delegationId, executionId, receiptId }
  }
  return { ...(dispatchLimits ? { dispatchLimits } : {}), ...(initialPlanningRecovery ? { initialPlanningRecovery } : {}), projectId: value.projectId as string, ...(typeof value.taskId === 'string' ? { taskId: value.taskId } : {}), requestId: value.requestId as string,
    maxRequests: Number(value.maxRequests), maxCostMicros: Number(value.maxCostMicros), expiresAt: Number(value.expiresAt), ...(value.autonomousExecution ? { autonomousExecution: true as const } : {}), ...(value.autonomousWorkspaceEditVersion === 1 ? { autonomousWorkspaceEditVersion: 1 as const } : {}), ...(startApproval ? { startApproval } : {}) }
}
function scope(projectId: string, taskId?: string, conversationEnabled = false, executionFollowupEnabled = false, fullDeliveryReviewEnabled = false, qualityDecisionEnabled = false, authorizedGoalRevision?: number) {
  assertLocalActorEnabled()
  const manager = getOwnerManager(projectId), binding = getOwnerRuntimeBinding(projectId)
  if (!manager || manager.status !== 'active' || !binding) throw new Error('Owner管理者未启用或尚无有效模型配置')
  const facts = getOwnerCarrierFacts(projectId, binding.carrierId, binding.workspaceId)
  if (!ownerCarrierBindingMatches(binding, facts)) throw new Error('Owner管理配置已变化，请重新确认')
  const channel = getChannelById(binding.channelId)
  if (!channel?.enabled) throw new Error('Owner管理渠道不可用')
  const protocol = getAgentProviderProtocol(channel.provider, binding.runtime)
  const kind = protocol === 'openai-chat' ? 'openai' : protocol === 'anthropic-messages' ? 'anthropic' : 'google'
  const price = getPilotReviewedPriceEvidenceForModel(binding.modelId, kind)
  if (!price || price.maxModelOutputTokens < 8192) throw new Error(`当前 Owner 模型「${binding.modelId}」暂不支持项目预算内的持续管理。请点击“更换 Owner 模型”选择支持的模型，再核对项目预算；添加渠道模型不会自动切换项目 Owner。`)
  const context = getProjectOwnerPlanningContext(projectId, taskId)
  // 只把「配置内容」纳入指纹：revision / savedAt / changeReason 是版本元数据，
  // 同一份配置被重新保存（哪怕只是换了变更说明）也会让它们变化。
  // 若把它们算进 scopeHash，已签发的委托会因「配置已变化」失效，而实际配置一个字节都没改。
  const { revision: _revision, savedAt: _savedAt, changeReason: _changeReason, ...bindingContent } = binding
  // 不保存渠道凭据；配置/资料摘要用于每次发送前复核。
  // 澄清资料的新增只走有答复回执的目标版本链。原授权仍绑定确认时的资料版本。
  let sources = context.sources
  if (authorizedGoalRevision !== undefined && authorizedGoalRevision < context.goal.revision) {
    const { readOwnerGoalFileSources } = require('./project-owner-management-store') as typeof import('./project-owner-management-store')
    const pinned = readOwnerGoalFileSources({ ...context.goal, revision: authorizedGoalRevision })
    sources = { ...sources, goalFiles: pinned.length ? pinned : undefined }
  }
  const scopeHash = hash({ ownerId: manager.ownerId, binding: bindingContent, configurationFingerprint: facts.carrierConfigurationFingerprint, sources, price,
    ...(conversationEnabled ? { conversationEnabled: true } : {}), ...(executionFollowupEnabled ? { executionFollowupEnabled: true } : {}),
    ...(fullDeliveryReviewEnabled ? { fullDeliveryReviewEnabled: true } : {}), ...(qualityDecisionEnabled ? { qualityDecisionEnabled: true } : {}) })
  // 旧算法：完整 binding（含 revision/savedAt/changeReason）。历史上 flags 是逐个加入的，
  // 因此穷举 16 种组合，任一命中即视为同一份配置。
  const legacyBase = { ownerId: manager.ownerId, binding, configurationFingerprint: facts.carrierConfigurationFingerprint, sources, price }
  const legacyScopeHashes = new Set<string>()
  for (let mask = 0; mask < 16; mask++) {
    legacyScopeHashes.add(hash({ ...legacyBase,
      ...(mask & 1 ? { conversationEnabled: true } : {}), ...(mask & 2 ? { executionFollowupEnabled: true } : {}),
      ...(mask & 4 ? { fullDeliveryReviewEnabled: true } : {}), ...(mask & 8 ? { qualityDecisionEnabled: true } : {}) }))
  }
  const outputCeiling = ownerPlanningOutputCeiling(binding.modelId, getChannelById(binding.channelId)!.provider)
  const inputCeiling = usesBoundedOwnerPlanningEnvelope(binding.modelId, channel.provider)
    ? Math.min(price.maxModelInputTokens, OWNER_PLANNING_V6_INPUT_TOKEN_CEILING) : price.maxModelInputTokens
  const perRequestCeilingMicros = Number((BigInt(inputCeiling) * BigInt(price.inputMicrosPerMillion) + BigInt(outputCeiling) * BigInt(price.outputMicrosPerMillion) + 999999n) / 1000000n) + price.extraCostCeilingMicros
  if (!Number.isSafeInteger(perRequestCeilingMicros) || perRequestCeilingMicros < 1) throw new Error('Owner管理请求费用上界无效')
  return { binding, context, scopeHash, legacyScopeHashes, perRequestCeilingMicros, priceEvidenceId: price.evidenceId, outputCeiling }
}
export function previewOwnerManagementDelegation(raw: unknown): OwnerManagementDelegationPreview {
  const input = parse(raw), current = scope(input.projectId, input.taskId, true, true, true, true)
  readOwnerPlanningApiKey(current.binding.channelId)
  if (input.startApproval) {
    const plan = getProjectOwnerPlanDraft(input.projectId, input.taskId), context = getProjectOwnerPlanningContext(input.projectId, input.taskId)
    if (!plan || plan.state !== 'proposed' || plan.goalRevision !== input.startApproval.expectedGoalRevision || plan.revision !== input.startApproval.expectedPlanRevision
      || plan.planFingerprint !== input.startApproval.planFingerprint || plan.contextFingerprint !== input.startApproval.contextFingerprint
      || context.goal.revision !== input.startApproval.expectedGoalRevision || context.fingerprint !== input.startApproval.contextFingerprint)
      throw new Error('待确认方案或目标来源已变化；请重新审阅当前方案')
  }
  if (input.expiresAt <= Date.now() || input.expiresAt > Date.now() + 7 * 86400000) throw new Error('Owner管理委托期限须在未来七天内')
  const prior = historicalUsage(input.projectId)
  if (input.maxRequests <= prior.usedRequests) throw new Error('累计管理请求次数不足以继续一次请求，请提高请求上限')
  if (input.maxCostMicros < prior.reservedCostMicros + current.perRequestCeilingMicros) throw new Error('预算不足以覆盖历史预留和一次保守请求上界，请调整累计预算或使用单次确认')
  assertOwnerModelBudgetAvailable({ projectBudgetMicros: input.maxCostMicros,
    ownerModelMicros: getOwnerModelBudgetUsage(input.projectId, input.maxCostMicros).ownerModelMicros,
    nextReservedMicros: current.perRequestCeilingMicros })
  let recoveryBudget: OwnerManagementDelegationPreview['recoveryBudget']
  if (input.initialPlanningRecovery) {
    const view = getOwnerManagementDelegation(input.projectId, input.taskId)
    if (!view.initialPlanningRecovery || hash(view.initialPlanningRecovery) !== hash(input.initialPlanningRecovery))
      throw new Error('首次规划恢复来源已变化，请重新核对当前项目')
    recoveryBudget = { reservedMicros: prior.reservedCostMicros,
      remainingMicros: input.maxCostMicros - prior.reservedCostMicros - current.perRequestCeilingMicros }
  }
  const body = { ...input, ...(recoveryBudget ? { recoveryBudget } : {}), conversationEnabled: true as const, executionFollowupEnabled: true as const, fullDeliveryReviewEnabled: true as const, qualityDecisionEnabled: true as const, scopeHash: current.scopeHash, goalContentHash: hash(current.context.goal), bindingRevision: current.binding.revision, goalRevision: current.context.goal.revision, modelId: current.binding.modelId, workspaceName: getAgentWorkspace(current.binding.workspaceId)!.name, priceEvidenceId: current.priceEvidenceId, perRequestCeilingMicros: current.perRequestCeilingMicros, maxOutputTokens: current.outputCeiling }
  return { ...body, previewHash: hash(body) }
}
function latest(projectId: string, taskId?: string): { delegation: OwnerManagementDelegation; row: GrantRow } | null {
  const row = store.getProjectDb().prepare('SELECT payload, integrity_hash, revoked_at FROM project_owner_management_delegations WHERE project_id = ? AND task_id IS ? ORDER BY rowid DESC LIMIT 1').get(projectId, taskId ?? null) as GrantRow | undefined
  if (!row) return null
  const delegation = read<OwnerManagementDelegation>(row)
  if (delegation.projectId !== projectId || delegation.taskId !== taskId) throw new Error('Owner管理委托主体不一致')
  return { delegation, row }
}
function claims(id: string): Claim[] {
  return (store.getProjectDb().prepare('SELECT payload, integrity_hash FROM project_owner_management_claims WHERE delegation_id = ? ORDER BY rowid').all(id) as Row[]).map(row => {
    const claim = read<Claim>(row)
    if (claim.delegationId !== id) throw new Error('Owner管理占额身份不一致')
    return claim
  })
}
/** Owner模型开销占项目总预算的比例上限；超出必须由用户新增明确授权。 */
export const OWNER_MODEL_BUDGET_RATIO = 0.2

export interface OwnerModelBudgetUsage {
  projectBudgetMicros: number
  ownerModelLimitMicros: number
  ownerModelMicros: number
  /** 仅可信 Runtime 报告的实际费用。 */
  ownerModelSettledMicros: number
  /** 完整官方渠道用量按审核费率计算的费用上界。 */
  ownerModelRatedUsageMicros: number
  ownerModelInFlightMicros: number
  executionMicros: number
  remainingOwnerModelMicros: number
}

/** 按上限取整，保证占比永不因四舍五入越过上限。 */
export function ownerModelBudgetLimit(projectBudgetMicros: number): number {
  if (!Number.isSafeInteger(projectBudgetMicros) || projectBudgetMicros < 1) throw new Error('项目总预算无效')
  return Math.floor(projectBudgetMicros * OWNER_MODEL_BUDGET_RATIO)
}

/** 下一请求也必须装入 20% 上限；包络过大时拒绝发送，不能先消费再申请。 */
export function assertOwnerModelBudgetAvailable(input: { projectBudgetMicros: number; ownerModelMicros: number; nextReservedMicros: number }): void {
  if (!Number.isSafeInteger(input.ownerModelMicros) || input.ownerModelMicros < 0) throw new Error('Owner模型占额记录无效')
  const next = input.nextReservedMicros
  if (!Number.isSafeInteger(next) || next < 0) throw new Error('Owner下一请求预留无效')
  const limit = ownerModelBudgetLimit(input.projectBudgetMicros)
  if (input.ownerModelMicros >= limit || next > limit - input.ownerModelMicros) {
    const requiredOwnerMicros = BigInt(input.ownerModelMicros) + BigInt(Math.max(next, 1))
    const minimumCents = (requiredOwnerMicros * 5n + 9999n) / 10000n
    const minimumBudget = `$${minimumCents / 100n}.${String(minimumCents % 100n).padStart(2, '0')}`
    const amount = (micros: number): string => `$${(micros / 1_000_000).toFixed(6)}`
    throw new Error(`Owner模型占额 ${amount(input.ownerModelMicros)}，下一请求最多预留 ${amount(next)}，超过当前项目预算的${OWNER_MODEL_BUDGET_RATIO * 100}%上限 ${amount(limit)}。按当前占额和请求上界，累计项目预算至少 ${minimumBudget}；请调整预算并重新核对授权，或缩小请求包络。历史未知费用按预留计入，并非实际账单。`)
  }
}

/**
 * 单个请求的Owner模型开销：
 * 正式回执可报告实际费用；只有冻结的官方渠道费率和完整终态用量才能算出可核验上界。
 */
function claimCostMicros(claim: Claim, database = store.getProjectDb()): { micros: number; source: 'reported' | 'rated' | 'reserved' } {
  const rows = database.prepare('SELECT id FROM project_owner_planning_run_receipts WHERE execution_id = ? ORDER BY rowid DESC')
    .all(claim.executionId) as { id: string }[]
  const { getOwnerPlanningRunReceipt } = require('./project-owner-planning-run-service') as typeof import('./project-owner-planning-run-service')
  const reportedMicros = (id: string): number | null => {
    try {
      const receipt = getOwnerPlanningRunReceipt(id)
      const usd = receipt?.cost.usd
      return receipt?.executionId === claim.executionId && receipt.cost.source === 'runtime_reported'
        && typeof usd === 'number' && Number.isFinite(usd) && usd >= 0 ? Math.ceil(usd * 1_000_000) : null
    } catch { return null }
  }
  if (claim.usageTariff && rows.length > 1) {
    // 终态回执不唯一时保守占用，后到的较小回执不能释放额度。
    const micros = rows.reduce((ceiling, row) => Math.max(ceiling, reportedMicros(row.id) ?? 0), claim.reservedCostMicros)
    return { micros, source: 'reserved' }
  }
  const row = rows[0]
  if (row) {
    const reported = reportedMicros(row.id)
    if (reported !== null) return { micros: reported, source: 'reported' }
    try {
      const receipt = getOwnerPlanningRunReceipt(row.id)
      const tariff = claim.usageTariff
      if (receipt?.executionId === claim.executionId && receipt.planningTaskId === claim.taskId && tariff
        && receipt.validTerminal && !receipt.stopped && receipt.error === null && receipt.runtimeSource === 'ai-sdk'
        && receipt.requestHash && receipt.channelId === tariff.channelId && receipt.modelId === tariff.modelId
        && receipt.runtimeResult?.subtype === 'success' && receipt.runtimeResult.finish_reason === 'stop') {
        const price = getPilotReviewedPriceEvidence(tariff.priceEvidenceId)
        const input = receipt.usage?.inputTokens
        const output = receipt.usage?.outputTokens
        if (price?.model === tariff.modelId && hash(price) === tariff.priceEvidenceHash
          && typeof input === 'number' && Number.isSafeInteger(input) && input > 0 && input <= tariff.maxInputTokens
          && typeof output === 'number' && Number.isSafeInteger(output) && output > 0 && output <= tariff.maxOutputTokens
          && receipt.runtimeResult.usage.input_tokens === input && receipt.runtimeResult.usage.output_tokens === output) {
          const micros = Number((BigInt(input) * BigInt(price.inputMicrosPerMillion)
            + BigInt(output) * BigInt(price.outputMicrosPerMillion) + 999999n) / 1000000n) + price.extraCostCeilingMicros
          if (Number.isSafeInteger(micros) && micros <= claim.reservedCostMicros) return { micros, source: 'rated' }
        }
      }
    } catch { /* 回执损坏时按预留保守占用。 */ }
  }
  return { micros: claim.reservedCostMicros, source: 'reserved' }
}

export function readOwnerDecisionCharge(projectId: string, executionId: string, receiptId: string) {
  const db = store.getProjectDb()
  const row = db.prepare(`SELECT c.task_id,c.delegation_id FROM project_owner_management_claims c
    JOIN project_owner_management_delegations d ON d.id=c.delegation_id
    WHERE d.project_id=? AND c.execution_id=?`).get(projectId, executionId) as { task_id: string; delegation_id: string } | undefined
  if (!row) return
  const claim = getOwnerManagementClaim(row.task_id)
  const { getOwnerPlanningRunReceipt } = require('./project-owner-planning-run-service') as typeof import('./project-owner-planning-run-service')
  const receipt = getOwnerPlanningRunReceipt(receiptId)
  if (!claim || claim.executionId !== executionId || claim.delegationId !== row.delegation_id ||
    receipt?.projectId !== projectId || receipt.executionId !== executionId || receipt.planningTaskId !== row.task_id) return
  const charge = claimCostMicros(claim)
  if (!Number.isSafeInteger(charge.micros) || charge.micros < 0) return
  return charge
}

/** Owner 模型开销分别统计实际费用、审核费率用量上界与未知预留。 */
export function getOwnerModelBudgetUsage(projectId: string, projectBudgetMicros: number, excludeExecutionId?: string): OwnerModelBudgetUsage {
  const rows = store.getProjectDb().prepare('SELECT id, payload, integrity_hash FROM project_owner_management_delegations WHERE project_id = ? ORDER BY rowid').all(projectId) as Array<{ id: string } & Row>
  const entries = rows.flatMap(row => claims(row.id)).filter(claim => claim.executionId !== excludeExecutionId)
  let ownerModelMicros = 0, ownerModelSettledMicros = 0, ownerModelRatedUsageMicros = 0
  for (const claim of entries) {
    const cost = claimCostMicros(claim)
    ownerModelMicros += cost.micros
    if (cost.source === 'reported') ownerModelSettledMicros += cost.micros
    if (cost.source === 'rated') ownerModelRatedUsageMicros += cost.micros
  }
  const execution = historicalUsage(projectId).executionReservedCostMicros
  const limit = ownerModelBudgetLimit(projectBudgetMicros)
  if (!Number.isSafeInteger(ownerModelMicros) || ownerModelMicros < 0) throw new Error('Owner模型占额记录无效，请保留账本核对')
  return { projectBudgetMicros, ownerModelLimitMicros: limit, ownerModelMicros, ownerModelSettledMicros, ownerModelRatedUsageMicros, ownerModelInFlightMicros: ownerModelMicros - ownerModelSettledMicros - ownerModelRatedUsageMicros, executionMicros: execution, remainingOwnerModelMicros: Math.max(0, limit - ownerModelMicros) }
}

/** 使用与预算检查点相同的项目累计占额口径。 */
export function readOwnerWorkbenchBudget(projectId: string): import('@gravitas/shared').OwnerWorkbenchBudget | undefined {
  const delegation = latest(projectId)?.delegation
  if (!delegation) return
  const limitMicros = delegation.maxCostMicros
  const usage = getOwnerModelBudgetUsage(projectId, limitMicros)
  return { scope: 'project', limitMicros, committedMicros: usage.ownerModelMicros + usage.executionMicros }
}

function historicalUsage(projectId: string): { usedRequests: number; reservedCostMicros: number; managementReservedCostMicros: number; executionReservedCostMicros: number } {
  const rows = store.getProjectDb().prepare('SELECT id, payload, integrity_hash FROM project_owner_management_delegations WHERE project_id = ? ORDER BY rowid').all(projectId) as Array<{ id: string } & Row>
  const delegations = rows.map(row => {
    const delegation = read<OwnerManagementDelegation>(row)
    if (delegation.id !== row.id || delegation.projectId !== projectId) throw new Error('Owner管理委托历史主体不一致')
    return delegation
  })
  const ids = delegations.map(item => item.id)
  if (!ids.length) return { usedRequests: 0, reservedCostMicros: 0, managementReservedCostMicros: 0, executionReservedCostMicros: 0 }
  const entryList = ids.flatMap(claims)
  const managementReserved = entryList.reduce((sum, claim) => {
    const cost = claim.usageTariff ? claimCostMicros(claim) : null
    // 旧委托按原总预算契约计；具备新费率证据的用量上界可释放未消耗的预留。
    return sum + (cost?.micros ?? claim.reservedCostMicros)
  }, 0)
  const placeholders = ids.map(() => '?').join(',')
  const execution = store.getProjectDb().prepare(`SELECT COALESCE(SUM(CASE
    WHEN c.state='released' THEN 0
    WHEN c.state='settled' AND c.actual_cost_micros IS NOT NULL THEN c.actual_cost_micros
    WHEN c.actual_cost_micros > c.reserved_cost_micros THEN c.actual_cost_micros
    ELSE c.reserved_cost_micros END), 0) AS reserved
    FROM project_owner_execution_commands c
    JOIN project_owner_execution_grants g ON g.id=c.grant_id
    WHERE g.owner_management_delegation_id IN (${placeholders}) AND c.project_id=?`).get(...ids, projectId) as { reserved: number }
  const total = managementReserved + execution.reserved
  if (!Number.isSafeInteger(total) || total < 0) throw new Error('Owner项目预算占额无效，请保留账本核对')
  return { usedRequests: entryList.length, reservedCostMicros: total, managementReservedCostMicros: managementReserved, executionReservedCostMicros: execution.reserved }
}
function budgetCheckpoint(delegation: OwnerManagementDelegation) {
  if (!delegation.autonomousExecution) return null
  const { projectId, maxCostMicros } = delegation
  const usage = getOwnerModelBudgetUsage(projectId, maxCostMicros)
  const committed = usage.ownerModelMicros + usage.executionMicros
  for (const percent of [50, 75]) {
    const eventId = `owner-budget:${projectId}:${maxCostMicros}:${percent}`
    const readMessage = (role: 'user' | 'assistant', kind: 'conversation' | 'attention', id: string) =>
      getOwnerManagementMessage(projectId, hash({ eventId: id, role, kind }))
    const prompt = readMessage('assistant', 'attention', eventId)
    const approval = getOwnerManagementMessage(projectId, hash({ eventId: `${eventId}:continued`, role: 'assistant', kind: 'reply' }))
    if (!approval && (prompt || committed >= Math.ceil(maxCostMicros * percent / 100))) {
      return { eventId, percent, prompt, reply: `继续预算 ${percent}%` }
    }
  }
  return null
}

export function readOwnerProjectBudgetCheckpoint(projectId: string, taskId?: string) {
  const current = latest(projectId, taskId)
  if (!current || current.row.revoked_at !== null || current.delegation.expiresAt <= Date.now()) return null
  return budgetCheckpoint(current.delegation)
}

export function reportOwnerProjectBudgetCheckpoint(projectId: string, taskId?: string): boolean {
  const checkpoint = readOwnerProjectBudgetCheckpoint(projectId, taskId)
  if (!checkpoint) return false
  if (!checkpoint.prompt) appendOwnerManagementMessage({
    projectId, ...(taskId ? { taskId } : {}), eventId: checkpoint.eventId, role: 'assistant', kind: 'attention',
    content: `项目已达到 ${checkpoint.percent}% 的预算检查点，按已结算费用和仍占用的预留核对。已暂停新增付费工作，已启动的请求仍可能产生费用。要在原预算内继续，请回复「${checkpoint.reply}」。`,
  })
  return true
}

function assertOwnerBudgetCheckpointClear(delegation: OwnerManagementDelegation): void {
  if (budgetCheckpoint(delegation)) throw new Error('已到项目预算检查点，等待你在 Owner 对话中确认继续')
}

/** 用于执行命令排队时，与管理调用共享同一项目总预算；未知/未结算命令按完整预留额占用。 */
export function assertOwnerManagementBudgetReservationAvailable(delegationId: string, additionalCostMicros: number): void {
  if (!Number.isSafeInteger(additionalCostMicros) || additionalCostMicros <= 0) throw new Error('Owner项目预算新增占额无效')
  const row = store.getProjectDb().prepare('SELECT payload, integrity_hash, revoked_at FROM project_owner_management_delegations WHERE id=?').get(delegationId) as GrantRow | undefined
  if (!row || row.revoked_at !== null) throw new Error('项目总预算授权已撤销或缺失')
  const delegation = read<OwnerManagementDelegation>(row)
  const current = getOwnerManagementDelegation(delegation.projectId, delegation.taskId)
  if (!['active', 'exhausted'].includes(current.state) || current.delegation?.id !== delegationId) throw new Error(current.detail || '项目总预算授权已失效')
  if (current.reservedCostMicros + additionalCostMicros > delegation.maxCostMicros) throw new Error('项目总预算余额不足，须先确认增量预算')
  assertOwnerBudgetCheckpointClear(delegation)
}

/** 用于执行命令排队时，与管理调用共享同一项目总预算；未知/未结算命令按完整预留额占用。 */
export function getOwnerManagementBudgetReservationRemaining(delegationId: string): number {
  const row = store.getProjectDb().prepare('SELECT payload, integrity_hash, revoked_at FROM project_owner_management_delegations WHERE id=?').get(delegationId) as GrantRow | undefined
  if (!row || row.revoked_at !== null) throw new Error('项目总预算授权已撤销或缺失')
  const delegation = read<OwnerManagementDelegation>(row)
  const current = getOwnerManagementDelegation(delegation.projectId, delegation.taskId)
  if (!['active', 'exhausted'].includes(current.state) || current.delegation?.id !== delegationId) throw new Error(current.detail || '项目总预算授权已失效')
  assertOwnerBudgetCheckpointClear(delegation)
  const remaining = Math.max(0, delegation.maxCostMicros - current.reservedCostMicros)
  return delegation.dispatchLimits
    ? Math.min(remaining, remainingOwnerDispatchMicros(delegation.projectId, delegation.dispatchLimits, Date.now()))
    : remaining
}
/** 新目标修订必须有原问题→答复→目标的精确证据；人工改目标不能继承旧委托。 */
function assertGoalLineage(delegation: OwnerManagementDelegation, currentRevision: number): void {
  const root = store.getProjectDb().prepare('SELECT payload FROM project_owner_revisions WHERE project_id = ? AND subject_key = ? AND revision = ?').get(delegation.projectId, delegation.taskId ? `task:${delegation.taskId}` : 'project', delegation.goalRevision) as { payload: string } | undefined
  if (!root || hash(JSON.parse(root.payload)) !== delegation.goalContentHash) throw new Error('Owner管理委托的原目标内容已变化')
  if (currentRevision < delegation.goalRevision) throw new Error('Owner目标已回退')
  for (let revision = delegation.goalRevision + 1; revision <= currentRevision; revision++) {
    const rows = store.getProjectDb().prepare('SELECT payload, integrity_hash FROM project_owner_management_answers WHERE project_id = ? AND json_extract(payload, \'$.goal.revision\') = ?').all(delegation.projectId, revision) as Row[]
    const answer = rows.map(row => read<{ questionId: string; observationId?: string; goal: { revision: number; goal: { taskId?: string } } }>(row)).find(item => item.goal.goal.taskId === delegation.taskId)
    const questionRow = answer ? store.getProjectDb().prepare('SELECT payload, integrity_hash FROM project_owner_management_questions WHERE id = ? AND project_id = ?').get(answer.questionId, delegation.projectId) as Row | undefined : undefined
    const question = questionRow ? read<{ goalRevision: number; taskId?: string }>(questionRow) : null
    const goal = store.getProjectDb().prepare('SELECT payload FROM project_owner_revisions WHERE project_id = ? AND subject_key = ? AND revision = ?').get(delegation.projectId, delegation.taskId ? `task:${delegation.taskId}` : 'project', revision) as { payload: string } | undefined
    if (!answer || !question || question.goalRevision !== revision - 1 || question.taskId !== delegation.taskId || goal?.payload !== JSON.stringify(answer.goal)) throw new Error('Owner目标已人工修订，需要重新确认管理范围')
    if (answer.observationId) {
      const { getAuthorizedProjectFileChangeObservation } = require('./project-file-change-observations') as typeof import('./project-file-change-observations')
      if (!getAuthorizedProjectFileChangeObservation(delegation.projectId, answer.observationId)) throw new Error('Owner补充资料的工作区观察授权已失效')
    }
  }
}
function assertCurrent(delegation: OwnerManagementDelegation): void {
  if (!delegation.autonomousExecution && delegation.maxRequests > MAX_MANAGEMENT_REQUESTS) throw new Error('管理委托超过当前调用安全上限，请重新确认预算与期限')
  const current = scope(delegation.projectId, delegation.taskId, delegation.conversationEnabled === true, delegation.executionFollowupEnabled === true, delegation.fullDeliveryReviewEnabled === true, delegation.qualityDecisionEnabled === true, delegation.goalRevision)
  // 配置内容一致即视为当前：revision 只作历史标识，不参与「是否变化」判定。
  // 同时接受旧算法（含版本元数据）算出的哈希，以兼容存量委托。
  const scopeMatches = current.scopeHash === delegation.scopeHash || current.legacyScopeHashes.has(delegation.scopeHash)
  if (!scopeMatches || current.perRequestCeilingMicros !== delegation.perRequestCeilingMicros) throw new Error('Owner管理委托的配置、资料或价格已变化')
  assertGoalLineage(delegation, current.context.goal.revision)
}
function canRecoverInitialPlanning(delegation: OwnerManagementDelegation, taskId: string): boolean {
  const { projectId } = delegation
  const db = store.getProjectDb()
  if (getProjectOwnerPlanDraft(projectId, delegation.taskId)
    || db.prepare('SELECT 1 FROM project_owner_execution_commands WHERE project_id = ? LIMIT 1').get(projectId)
    || db.prepare("SELECT 1 FROM agent_executions WHERE project_id = ? AND status IN ('queued', 'running') LIMIT 1").get(projectId)) return false
  const frozen = readOwnerPlanningSnapshot(taskId, { allowUnknownPromptForHistory: true })
  return Boolean(frozen && !frozen.link.conversationMessageId && frozen.link.planRevision === 0)
}

/** 恢复前的对话仍可查阅，后续续签也不把这些旧消息重新加入待办。 */
export function getOwnerInitialPlanningRecoveryCutoff(projectId: string, taskId?: string): number | undefined {
  const row = store.getProjectDb().prepare(`SELECT payload, integrity_hash FROM project_owner_management_delegations
    WHERE project_id = ? AND task_id IS ? AND json_type(payload, '$.initialPlanningRecovery') = 'object'
    ORDER BY rowid DESC LIMIT 1`).get(projectId, taskId ?? null) as Row | undefined
  return row ? read<OwnerManagementDelegation>(row).issuedAt : undefined
}

/** 恢复委托的首笔请求必须对应持久授权事件准备的规划。 */
function pendingOwnerInitialPlanningRecovery(delegation: OwnerManagementDelegation): string | undefined {
  if (!delegation.initialPlanningRecovery || claims(delegation.id).length > 0) return undefined
  return `delegation:${delegation.id}`
}

export function getPendingOwnerInitialPlanningRecovery(projectId: string, taskId?: string): string | undefined {
  const found = latest(projectId, taskId)
  return found ? pendingOwnerInitialPlanningRecovery(found.delegation) : undefined
}

export function getOwnerManagementDelegation(projectId: string, taskId?: string): OwnerManagementDelegationView {
  const found = latest(projectId, taskId)
  if (!found) return { delegation: null, state: 'none', usedRequests: 0, reservedCostMicros: 0, detail: '' }
  const { delegation, row } = found, entries = claims(delegation.id)
  const usage = historicalUsage(projectId)
  const base = { delegation, ...usage, ...(row.revoked_at === null ? {} : { revokedAt: row.revoked_at }), ownerModelBudget: (() => {
    const budget = getOwnerModelBudgetUsage(projectId, delegation.maxCostMicros)
    return { limitMicros: budget.ownerModelLimitMicros, usedMicros: budget.ownerModelMicros, settledMicros: budget.ownerModelSettledMicros, ratedUsageMicros: budget.ownerModelRatedUsageMicros, inFlightMicros: budget.ownerModelInFlightMicros, remainingMicros: budget.remainingOwnerModelMicros, ratio: OWNER_MODEL_BUDGET_RATIO }
  })() }
  let requestPending = false
  let rejectedProtocolReply = false
  let localConfigurationFailure = false
  for (const entry of entries) {
    const execution = store.getAgentExecution(entry.executionId)
    if (execution && ['queued', 'running'].includes(execution.status)) {
      requestPending = true
      continue
    }
    const runs = require('./project-owner-planning-run-service') as typeof import('./project-owner-planning-run-service')
    const value = runs.getOwnerPlanningRunOutcome(entry.executionId)
    const receipt = value ? runs.getOwnerPlanningRunReceipt(value.receiptId) : null
    if (receipt && runs.isUnsentOwnerPlanningConfigurationFailure(entry.executionId, receipt.id)) {
      localConfigurationFailure = true
      continue
    }
    // 优先用 outcome 里的显式标记判断「模型响应未通过协议校验」。
    // 历史记录没有该标记，回退到旧的文案前缀匹配以保持兼容。
    const protocolRejected = Boolean(receipt && value && (
      value.protocolRejected === true
      || (receipt.purpose === 'owner_planning' && (value.detail.startsWith('Owner规划') || ['Owner质量决定未按准确标准逐项判断或引用不符', 'Owner质量决定与准确评审/成果不匹配'].includes(value.detail)))
      || (receipt.purpose === 'owner_execution_assignment' && (value.detail.startsWith('Owner安排') || value.detail.startsWith('Owner人员安排')))))
    const rejectedReply = value?.state === 'failed'
      && protocolRejected
      && receipt?.validTerminal === true
      && receipt.error === null
      && receipt.runtimeResult?.subtype === 'success'
    const supersededRevision = value?.state === 'stale' && value.detail === runs.OWNER_BOUND_REVISION_SUPERSEDED
      && receipt?.validTerminal === true && !receipt.stopped && receipt.error === null && claimCostMicros(entry).source !== 'reserved'
    rejectedProtocolReply ||= rejectedReply
    let reason: OwnerManagementAttentionCheck['reason'] | null = null
    if (!execution) reason = 'missing_execution'
    else if (!value) reason = 'missing_outcome'
    else if (!receipt) reason = 'missing_receipt'
    else if (!receipt.usage) reason = 'missing_usage'
    else if (!Number.isSafeInteger(receipt.usage.inputTokens) || !Number.isSafeInteger(receipt.usage.outputTokens)) reason = 'invalid_usage'
    else if (receipt.runtimeResult?.finish_reason === 'length' || Number(receipt.usage.outputTokens) > delegation.maxOutputTokens) reason = 'output_limit'
    else if (!['proposed', 'needs_clarification', 'replied'].includes(value?.state ?? '') && !rejectedReply && !supersededRevision) reason = 'non_continueable_outcome'
    if (reason) {
      const requestId = receipt?.runtimeResult?.provider_request_id, responseId = receipt?.runtimeResult?.provider_response_id, outcomeDetail = safeOutcomeDetail(value?.detail)
      // 阻断证据即使缺少历史快照也应可见。只有绑定完整时才显示具体阶段。
      let phase: OwnerManagementAttentionCheck['phase']
      let isQualityRetry = false
      if (receipt?.executionId === entry.executionId && receipt.projectId === projectId) {
        try {
          const snapshot = readOwnerPlanningSnapshot(entry.taskId, { allowUnknownPromptForHistory: true })
          if (snapshot?.link.id === receipt.linkId && snapshot.link.projectId === projectId && snapshot.link.targetTaskId === taskId) {
            isQualityRetry = snapshot.link.requestId.startsWith(OWNER_QUALITY_RETRY_PREFIX)
            if (snapshot.link.purpose === 'owner_execution_assignment') phase = 'assignment'
            else if (snapshot.context.conversation?.deliveryReview?.qualityDecisionVersion === 1) phase = 'quality_decision'
            else phase = snapshot.link.conversationMessageId ? 'conversation' : 'planning'
          }
        } catch { /* 保留原回执，只省略无法验证的阶段。 */ }
      }
      let retryExists = false
      if (phase === 'quality_decision' && !isQualityRetry && receipt?.runtimeResult?.finish_reason === 'length') {
        const retry = store.getProjectDb().prepare(`SELECT l.planning_task_id,c.execution_id FROM project_owner_planning_links l
          LEFT JOIN project_owner_management_claims c ON c.task_id=l.planning_task_id AND c.delegation_id=?
          WHERE l.project_id=? AND l.request_id=?`).get(delegation.id, projectId, `${OWNER_QUALITY_RETRY_PREFIX}${entry.executionId}:${delegation.id}`) as { execution_id: string | null } | undefined
        retryExists = Boolean(retry)
        if (retry?.execution_id) {
          const { readOwnerQualityActionByExecution } = require('./project-owner-quality-actions') as typeof import('./project-owner-quality-actions')
          const action = readOwnerQualityActionByExecution(retry.execution_id)
          // 原费用仍计入历史账本。仅在同一已授权续验形成通过或授权内返工决定后解除原阻断。
          if (action?.projectId === projectId && (action.state === 'accepted' || action.state === 'rework_authorized')) continue
        }
      }
      const lateUsage = receipt?.projectId === projectId && receipt.planningTaskId === entry.taskId
        ? runs.readLateOwnerPlanningUsage(receipt) : undefined
      const attentionCheck: OwnerManagementAttentionCheck = {
        ...(lateUsage ? { lateUsage } : {}),
        ...(phase ? { phase } : {}),
        ...(phase === 'quality_decision' && !isQualityRetry && !retryExists && receipt?.runtimeResult?.finish_reason === 'length'
          && row.revoked_at === null && delegation.expiresAt > Date.now() ? { retryExecutionId: entry.executionId } : {}),
        ...(receipt?.runtimeResult?.finish_reason === 'length' ? { finishReason: 'length' as const } : {}),
        executionStatus: execution?.status ?? 'missing', outcomeState: value?.state ?? 'missing', reason,
        requestStartedAt: execution?.startedAt ?? null, receiptCapturedAt: receipt?.capturedAt ?? null,
        inputTokens: receipt?.usage?.inputTokens ?? null, outputTokens: receipt?.usage?.outputTokens ?? null,
        costSource: receipt?.cost.source ?? 'missing', costUsd: receipt?.cost.usd ?? null,
        ...(receipt?.modelId ? { modelId: receipt.modelId } : {}),
        ...(outcomeDetail ? { outcomeDetail } : {}),
        ...(typeof requestId === 'string' && requestId.trim() ? { providerRequestId: requestId } : {}),
        ...(typeof responseId === 'string' && responseId.trim() ? { providerResponseId: responseId } : {}),
      }
      const initialPlanningRecovery = entries.length === 1
        && execution?.status === 'failed' && value?.state === 'failed' && receipt?.purpose === 'owner_planning'
        && !receipt.validTerminal && !receipt.stopped && !receipt.responseText.trim() && receipt.cost.source === 'unknown'
        && (reason === 'missing_usage' || (reason === 'invalid_usage' && receipt.usage?.inputTokens === null && receipt.usage.outputTokens === null))
        && canRecoverInitialPlanning(delegation, entry.taskId)
        ? { delegationId: delegation.id, executionId: execution.id, receiptId: receipt.id } : undefined
      return { ...base, ...(initialPlanningRecovery ? { initialPlanningRecovery } : {}), state: 'attention', detail: '上次管理请求没有满足继续处理所需的运行或用量证据；请查看原请求核对信息，不会自动重试。', attentionCheck }
    }
  }
  // 未知或失败请求的费用核对优先于委托漂移提示，避免把实际中断原因藏在重新授权状态后面。
  if (row.revoked_at !== null) return { ...base, state: 'revoked', detail: '管理委托已撤销；已发出的请求费用和远端停止状态须另核对。' }
  if (localConfigurationFailure) return { ...base, state: 'stale', detail: '上次在本地配置检查阶段失败，未进入模型请求发送。请保存服务凭据后重新核对项目预算；原失败和保守预留仍保留，不自动重发，也不补造模型用量或账单。' }
  if (delegation.expiresAt <= Date.now()) return { ...base, state: 'expired', detail: '管理委托已到期。' }
  try { assertCurrent(delegation) } catch (cause) { return { ...base, state: 'stale', detail: cause instanceof Error ? cause.message : '管理范围需重新确认' } }
  if ((!delegation.autonomousExecution && base.usedRequests >= delegation.maxRequests) || base.reservedCostMicros + delegation.perRequestCeilingMicros > delegation.maxCostMicros) return { ...base, ...(requestPending ? { requestPending } : {}), state: 'exhausted', detail: delegation.autonomousExecution ? '项目总预算预留已用尽。实际费用另按运行证据核对。' : '管理请求额度或费用预留已用尽。实际费用另按运行证据核对。' }
  try { assertOwnerModelBudgetAvailable({ projectBudgetMicros: delegation.maxCostMicros,
    ownerModelMicros: base.ownerModelBudget.usedMicros, nextReservedMicros: delegation.perRequestCeilingMicros }) }
  catch (cause) { return { ...base, ...(requestPending ? { requestPending } : {}), state: 'exhausted', detail: cause instanceof Error ? cause.message : 'Owner占比额度不足' } }
  const detail = delegation.qualityDecisionEnabled ? '管理委托有效；Owner可按完整成果与独立检查提出质量决定，只有当前业务许可覆盖时才执行验收或有限返工。' : delegation.fullDeliveryReviewEnabled ? '管理委托有效；可读取准确完整文本成果和逐项检查并分析，不包含自动验收或员工执行许可。' : delegation.executionFollowupEnabled ? '管理委托有效；可在约定额度内主动分析员工结果、停滞和到期情况；不包含员工执行或成果自动验收许可。' : delegation.conversationEnabled ? '管理委托有效；只允许已确认范围内的受限规划、对话及安排，不包含员工执行许可。' : '旧管理委托有效；仅含受限规划和安排，不包含持续对话或员工执行许可。'
  return { ...base, state: 'active', detail: rejectedProtocolReply ? `上一条Owner响应未通过协议校验；原请求不会重试，费用未知仍按保守预留占用项目额度。${detail}` : detail }
}
export function confirmOwnerManagementDelegation(raw: unknown): OwnerManagementDelegation {
  const value = object(raw, ['input', 'previewHash']), input = parse(value.input)
  if (typeof value.previewHash !== 'string' || !/^[a-f0-9]{64}$/.test(value.previewHash)) throw new Error('管理委托确认指纹无效')
  const db = store.getProjectDb()
  if (db.isTransactionActive()) throw new Error('管理委托不能在未提交外层事务中发行')
  let result: OwnerManagementDelegation | undefined
  db.transaction(() => {
    assertLocalActorEnabled()
    const old = db.prepare('SELECT payload, integrity_hash FROM project_owner_management_delegations WHERE project_id = ? AND request_id = ?').get(input.projectId, input.requestId) as Row | undefined
    if (old) {
      const saved = read<OwnerManagementDelegation>(old)
      if (saved.previewHash !== value.previewHash || fields.some(field => {
        const previous = saved[field as keyof OwnerManagementDelegation], next = input[field as keyof OwnerManagementDelegationInput]
        return previous !== next && !(previous !== undefined && next !== undefined && typeof previous === 'object' && typeof next === 'object' && hash(previous) === hash(next))
      })) throw new Error('管理委托请求ID已用于不同确认')
      result = saved; return
    }
    const preview = previewOwnerManagementDelegation(input)
    if (preview.previewHash !== value.previewHash) throw new Error('管理委托预览已变化，请重新确认')
    const current = getOwnerManagementDelegation(input.projectId, input.taskId)
    const currentRevoked = current.delegation ? (db.prepare('SELECT revoked_at FROM project_owner_management_delegations WHERE id=? AND project_id=?').get(current.delegation.id, input.projectId) as { revoked_at: number | null } | undefined)?.revoked_at != null : false
    if (current.delegation && hasActiveOwnerManagementRequest(current.delegation.id)) throw new Error('上次管理请求仍在运行，请先核对请求状态')
    const increasesExhaustedBudget = current.state === 'exhausted' && current.delegation
      && input.maxCostMicros > current.delegation.maxCostMicros
    if (current.delegation && (current.state === 'stale' || increasesExhaustedBudget || input.initialPlanningRecovery)) {
      // 在同一事务中关闭旧授权并保存新额度，历史请求及占额继续计入。
      db.prepare('UPDATE project_owner_management_delegations SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ? AND project_id = ?').run(Date.now(), current.delegation.id, input.projectId)
    } else if (current.delegation && !currentRevoked && !['revoked', 'expired'].includes(current.state)) {
      throw new Error('请先撤销已有管理委托，再确认新范围')
    }
    if (input.startApproval) confirmProjectOwnerPlanDraft(input.projectId, input.startApproval.expectedGoalRevision, input.startApproval.expectedPlanRevision, input.taskId)
    result = { ...preview, id: randomUUID(), issuedAt: Date.now() }
    db.prepare('INSERT INTO project_owner_management_delegations (id, project_id, task_id, request_id, payload, integrity_hash, revoked_at) VALUES (?, ?, ?, ?, ?, ?, NULL)').run(result.id, input.projectId, input.taskId ?? null, input.requestId, JSON.stringify(result), hash(result))
    const goal = getProjectOwnerGoalDraft(input.projectId, input.taskId)
    if (!goal) throw new Error('Owner目标已不存在，不能启动管理委托')
    // 首次授权也必须形成持久事件。仅发进程内唤醒会依赖旧规划链接补偿，
    // 而已有方案/旧事件已消费时可能没有后续动作，用户只会看到额度卡片。
    recordOwnerManagementDelegationConfirmed(input.projectId, goal.revision, result.id, input.taskId)
  })()
  if (!result) throw new Error('管理委托发行失败')
  requestOwnerManagementWake(input.projectId)
  return result
}
export function revokeOwnerManagementDelegation(projectId: string, id: string): OwnerManagementDelegationView {
  assertLocalActorEnabled()
  const row = store.getProjectDb().prepare('SELECT payload, integrity_hash FROM project_owner_management_delegations WHERE id = ? AND project_id = ?').get(id, projectId) as Row | undefined
  if (!row) throw new Error('管理委托不存在或不属于当前项目')
  const delegation = read<OwnerManagementDelegation>(row)
  store.getProjectDb().prepare('UPDATE project_owner_management_delegations SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?').run(Date.now(), id)
  return getOwnerManagementDelegation(projectId, delegation.taskId)
}

// ===== 长期 Owner profile =====

/** 单次续签窗口的时长上限，与 `previewOwnerManagementDelegation` 的七天约束保持一致。 */
const PROFILE_MAX_EXPIRES_IN_HOURS = 7 * 24

export function getOwnerManagerProfile(projectId: string): OwnerManagerProfile | null {
  const row = store.getProjectDb()
    .prepare('SELECT payload, integrity_hash FROM project_owner_manager_profiles WHERE project_id = ? ORDER BY revision DESC LIMIT 1')
    .get(projectId) as Row | undefined
  if (!row) return null
  const value = read<OwnerManagerProfile>(row)
  if (value.schemaVersion !== 1 || value.projectId !== projectId) throw new Error('Owner profile 主体不一致')
  return value
}

/**
 * 保存（或更新）项目的长期 Owner profile。
 *
 * `expectedRevision` 为 0 表示新建；否则必须与当前 revision 一致，防止并发覆盖。
 * profile 只保存额度与期限模板——指令、技能、权限等仍是运行时绑定的事实，
 * 不在这里复制，避免出现「profile 说一套、绑定做一套」的双份真相。
 */
export function saveOwnerManagerProfile(
  projectId: string,
  expectedRevision: number,
  input: { maxCostMicros: number; maxRequests: number; expiresInHours: number },
): OwnerManagerProfile {
  assertLocalActorEnabled()
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw new Error('Owner profile 版本无效')
  if (!Number.isSafeInteger(input.maxCostMicros) || input.maxCostMicros < 1 || input.maxCostMicros > 100_000_000) throw new Error('Owner profile 费用上限无效')
  if (!Number.isSafeInteger(input.maxRequests) || input.maxRequests < 1) throw new Error('Owner profile 请求次数上限无效')
  if (!Number.isSafeInteger(input.expiresInHours) || input.expiresInHours < 1 || input.expiresInHours > PROFILE_MAX_EXPIRES_IN_HOURS) {
    throw new Error(`Owner profile 期限须在 1 至 ${PROFILE_MAX_EXPIRES_IN_HOURS} 小时之间`)
  }
  const db = store.getProjectDb()
  let result: OwnerManagerProfile | undefined
  db.transaction(() => {
    const current = getOwnerManagerProfile(projectId)
    const currentRevision = current?.revision ?? 0
    if (currentRevision !== expectedRevision) throw new Error('Owner profile 已更新，请重新读取')
    const now = Date.now()
    const next: OwnerManagerProfile = {
      schemaVersion: 1, projectId, revision: currentRevision + 1,
      maxCostMicros: input.maxCostMicros, maxRequests: input.maxRequests, expiresInHours: input.expiresInHours,
      createdAt: current?.createdAt ?? now, updatedAt: now,
    }
    db.prepare('INSERT INTO project_owner_manager_profiles (project_id, revision, payload, integrity_hash) VALUES (?, ?, ?, ?)')
      .run(projectId, next.revision, JSON.stringify(next), hash(next))
    result = next
  })()
  if (!result) throw new Error('Owner profile 没有产生结果')
  return result
}

export function deleteOwnerManagerProfile(projectId: string, expectedRevision: number): void {
  assertLocalActorEnabled()
  const current = getOwnerManagerProfile(projectId)
  if (!current || current.revision !== expectedRevision) throw new Error('Owner profile 已更新，请重新读取')
  // 逻辑删除：写一条墓碑记录，保留审计连续性（不物理删除历史 revision）。
  const tombstone: OwnerManagerProfile = { ...current, revision: current.revision + 1, expiresInHours: 0, updatedAt: Date.now() }
  store.getProjectDb().prepare('INSERT INTO project_owner_manager_profiles (project_id, revision, payload, integrity_hash) VALUES (?, ?, ?, ?)')
    .run(projectId, tombstone.revision, JSON.stringify(tombstone), hash(tombstone))
}

/**
 * 在委托到期后按 profile 自动续签。
 *
 * 设计约束（每一条都对应一个安全属性）：
 * - **只续已到期**：未到期、已撤销、配置漂移、额度耗尽都不续签，返回 null 让调用方走原路径。
 * - **不抬高生命周期预算**：额度和次数取自 profile，而累计花费由 `historicalUsage` 全量统计；
 *   续签只是开一个新窗口，不会让「已花掉的钱」回退。
 * - **配置漂移硬拒绝**：续签前重跑完整 `previewOwnerManagementDelegation`（内含 `scope` 校验），
 *   任何一项配置变化都会抛错——自动续签绝不能掩盖漂移。
 * - **无 profile 不续签**：没有配置长期 profile 的项目行为完全不变。
 */
export function renewExpiredOwnerManagementDelegation(projectId: string, taskId?: string): OwnerManagementDelegation | null {
  assertLocalActorEnabled()
  const profile = getOwnerManagerProfile(projectId)
  // 逻辑删除的墓碑（expiresInHours=0）视同未配置。
  if (!profile || profile.expiresInHours < 1) return null

  const current = latest(projectId, taskId)
  if (!current) return null
  // 只有「自然到期」可以自动续签；撤销与漂移必须人工处理。
  if (current.row.revoked_at !== null) return null
  if (current.delegation.expiresAt > Date.now()) return null

  // 重跑完整校验：配置漂移会在这里抛错，从而阻止续签。
  let preview: OwnerManagementDelegationPreview
  try {
    assertCurrent(current.delegation)
    preview = previewOwnerManagementDelegation({
      projectId,
      ...(taskId ? { taskId } : {}),
      requestId: randomUUID(),
      maxRequests: profile.maxRequests,
      maxCostMicros: profile.maxCostMicros,
      expiresAt: Date.now() + profile.expiresInHours * 3600000,
      ...(current.delegation.autonomousExecution ? { autonomousExecution: true as const } : {}),
      ...(current.delegation.autonomousWorkspaceEditVersion === 1 ? { autonomousWorkspaceEditVersion: 1 as const } : {}),
    })
  } catch {
    // 漂移/额度不足等：保持 expired，交由人工重新确认。
    return null
  }
  return confirmOwnerManagementDelegation({ input: {
    projectId,
    ...(taskId ? { taskId } : {}),
    requestId: preview.requestId,
    maxRequests: profile.maxRequests,
    maxCostMicros: profile.maxCostMicros,
    expiresAt: preview.expiresAt,
    ...(current.delegation.autonomousExecution ? { autonomousExecution: true as const } : {}),
    ...(current.delegation.autonomousWorkspaceEditVersion === 1 ? { autonomousWorkspaceEditVersion: 1 as const } : {}),
  }, previewHash: preview.previewHash })
}
export function getOwnerManagementClaim(taskId: string): Claim | null {
  const row = store.getProjectDb().prepare('SELECT payload, integrity_hash FROM project_owner_management_claims WHERE task_id = ?').get(taskId) as Row | undefined
  const value = row ? read<Claim>(row) : null
  if (value && value.taskId !== taskId) throw new Error('Owner管理占额任务不一致')
  return value
}
export function hasAccountedOwnerManagementRun(taskId: string, executionId: string): boolean {
  const claim = getOwnerManagementClaim(taskId)
  if (claim?.executionId !== executionId) return false
  const receipts = store.getProjectDb().prepare('SELECT 1 FROM project_owner_planning_run_receipts WHERE execution_id=? LIMIT 2').all(executionId)
  return receipts.length === 1 && claimCostMicros(claim).source !== 'reserved'
}
/** 只读调度提示；真正占额仍须在排队事务中重新检查。 */
export function hasActiveOwnerManagementRequest(delegationId: string): boolean {
  return claims(delegationId).some(item => ['queued', 'running'].includes(store.getAgentExecution(item.executionId)?.status ?? ''))
}
export function assertOwnerQualityRetryBudget(view: OwnerManagementDelegationView): void {
  const grant = view.delegation
  const found = grant && latest(grant.projectId, grant.taskId)
  if (!grant || !found || found.delegation.id !== grant.id || found.row.revoked_at !== null || grant.expiresAt <= Date.now()
    || !grant.qualityDecisionEnabled || !grant.executionFollowupEnabled || !grant.fullDeliveryReviewEnabled || !grant.conversationEnabled) {
    throw new Error('原管理授权已撤销、过期或不包含成果验收')
  }
  assertCurrent(grant)
  if (view.reservedCostMicros + grant.perRequestCeilingMicros > grant.maxCostMicros
    || (!grant.autonomousExecution && view.usedRequests >= grant.maxRequests)) throw new Error('没有可用于继续验收的预算，原费用预留仍保留')
  assertOwnerModelBudgetAvailable({ projectBudgetMicros: grant.maxCostMicros,
    ownerModelMicros: getOwnerModelBudgetUsage(grant.projectId, grant.maxCostMicros).ownerModelMicros,
    nextReservedMicros: grant.perRequestCeilingMicros })
}

/** 在受控排队同事务占额，确保失败回滚且双击不创建第二次调用。 */
export function claimOwnerManagementTask(taskId: string, executionId: string): void {
  const db = store.getProjectDb()
  if (!db.isTransactionActive()) throw new Error('Owner管理占额必须与执行排队同事务')
  const source = resolveOwnerPlanningTask(taskId)
  if (!source) throw new Error('管理委托只适用于Owner受限推理')
  const view = getOwnerManagementDelegation(source.link.projectId, source.link.targetTaskId)
  // 与对话层、调度器共用同一判定：上一条请求只是「结论不可继续」且仍在预算内时，
  // 新消息照常占额发送。旧请求保持原记录、不重试、不补造用量。
  const qualityRetry = require('./project-owner-quality-retry') as typeof import('./project-owner-quality-retry')
  const isQualityRetry = source.link.requestId.startsWith(OWNER_QUALITY_RETRY_PREFIX)
  if (isQualityRetry) {
    assertOwnerQualityRetryBudget(view)
    if (!view.delegation || !qualityRetry.canStartOwnerQualityRetry(source.link, view.delegation.id)) throw new Error('续验来源或原授权已变化')
  }
  if ((view.state !== 'active' && decideAttentionCarryover(view) !== 'proceed' && !isQualityRetry) || !view.delegation) throw new Error(view.detail || '没有有效管理委托')
  if (source.link.requestId.startsWith(OWNER_INITIAL_PLAN_RETRY_PREFIX)
    && (view.state !== 'active' || !view.delegation.autonomousExecution
      || source.link.requestId !== ownerInitialPlanRetryRequestId(view.delegation.id, source.link.goalRevision))) throw new Error('首份规划纠正的原授权已变化')
  if (!matchesCurrentBoundRevisionRetry(source.link, view.delegation.id)) throw new Error('交付修订纠正的原意见、交付版本或授权已变化')
  const recoveryRequest = pendingOwnerInitialPlanningRecovery(view.delegation)
  if (recoveryRequest && (source.link.requestId !== recoveryRequest || source.link.purpose !== 'owner_planning'
    || source.link.conversationMessageId || source.link.goalRevision !== view.delegation.goalRevision))
    throw new Error('Owner须先按恢复确认的目标完成首次规划请求')
  if (ownerObservationNeedsReconciliation(source.context.conversation?.executionObservation)) throw new Error('员工执行待人工对账，已停止自动跟进')
  if (source.context.conversation?.executionObservation && view.delegation.executionFollowupEnabled !== true) throw new Error('旧管理委托不包含业务结果主动跟进，请重新确认管理范围')
  if (source.context.conversation?.deliveryReview && view.delegation.fullDeliveryReviewEnabled !== true) throw new Error('旧管理委托未包含完整成果读取，请重新确认管理范围')
  if (source.context.conversation?.deliveryReview?.qualityDecisionVersion === 1 && view.delegation.qualityDecisionEnabled !== true) throw new Error('旧管理委托未包含质量决定')
  if (source.link.conversationMessageId && view.delegation.conversationEnabled !== true) throw new Error('旧管理委托不包含持续对话，请重新确认管理范围')
  if (hasActiveOwnerManagementRequest(view.delegation.id)) throw new Error('Owner已有管理请求运行，等待当前结果')
  assertOwnerModelBudgetAvailable({ projectBudgetMicros: view.delegation.maxCostMicros, ownerModelMicros: getOwnerModelBudgetUsage(view.delegation.projectId, view.delegation.maxCostMicros).ownerModelMicros, nextReservedMicros: view.delegation.perRequestCeilingMicros })
  assertOwnerBudgetCheckpointClear(view.delegation)
  const usageTariff = ownerUsageTariff(source, view.delegation)
  const claim: Claim = { taskId, executionId, delegationId: view.delegation.id, reservedCostMicros: view.delegation.perRequestCeilingMicros, ...(usageTariff ? { usageTariff } : {}) }
  db.prepare('UPDATE controlled_task_preparations SET owner_management_delegation_id = ? WHERE task_id = ?').run(claim.delegationId, taskId)
  db.prepare('INSERT INTO project_owner_management_claims (task_id, delegation_id, execution_id, payload, integrity_hash) VALUES (?, ?, ?, ?, ?)').run(taskId, claim.delegationId, executionId, JSON.stringify(claim), hash(claim))
}
/** 有占额证据就不能退回普通确认路径；撤销、到期或来源漂移均拒绝新发送。 */
export function assertOwnerManagementTask(executionId: string): boolean {
  const execution = store.getAgentExecution(executionId)
  if (!execution || execution.entityType !== 'task') return false
  const claim = getOwnerManagementClaim(execution.entityId)
  const marker = store.getProjectDb().prepare('SELECT owner_management_delegation_id FROM controlled_task_preparations WHERE task_id = ?').get(execution.entityId) as { owner_management_delegation_id: string | null } | undefined
  if (!claim && !marker?.owner_management_delegation_id) return false
  if (!claim || marker?.owner_management_delegation_id !== claim.delegationId) throw new Error('Owner管理占额证据缺失或不一致，不能降级普通确认')
  const source = resolveOwnerPlanningTask(execution.entityId)
  const found = source ? latest(source.link.projectId, source.link.targetTaskId) : null
  if (!source || !found || claim.executionId !== executionId || claim.delegationId !== found.delegation.id || found.row.revoked_at !== null || found.delegation.expiresAt <= Date.now()) throw new Error('Owner管理请求的委托已撤销、过期或身份不一致')
  const qualityRetry = require('./project-owner-quality-retry') as typeof import('./project-owner-quality-retry')
  if (source.link.requestId.startsWith(OWNER_QUALITY_RETRY_PREFIX) && !qualityRetry.canStartOwnerQualityRetry(source.link, claim.delegationId)) throw new Error('续验来源已变化')
  if (!matchesCurrentBoundRevisionRetry(source.link, claim.delegationId)) throw new Error('交付修订纠正的原意见、交付版本或授权已变化')
  if (source.binding.carrierId !== execution.agentId || execution.projectId !== source.link.projectId) throw new Error('Owner管理执行主体不一致')
  if (ownerObservationNeedsReconciliation(source.context.conversation?.executionObservation)) throw new Error('员工执行待人工对账，已停止自动跟进')
  if (source.context.conversation?.executionObservation && found.delegation.executionFollowupEnabled !== true) throw new Error('管理许可未包含业务结果主动跟进')
  if (source.context.conversation?.deliveryReview && found.delegation.fullDeliveryReviewEnabled !== true) throw new Error('管理许可未包含完整成果读取')
  if (source.context.conversation?.deliveryReview?.qualityDecisionVersion === 1 && found.delegation.qualityDecisionEnabled !== true) throw new Error('管理许可未包含质量决定')
  if (source.link.conversationMessageId && found.delegation.conversationEnabled !== true) throw new Error('管理许可未包含持续对话')
  assertCurrent(found.delegation)
  const usage = historicalUsage(found.delegation.projectId)
  if ((!found.delegation.autonomousExecution && usage.usedRequests > found.delegation.maxRequests) || usage.reservedCostMicros > found.delegation.maxCostMicros || claim.reservedCostMicros !== found.delegation.perRequestCeilingMicros || source.link.maxOutputTokens > ownerPlanningOutputCeiling(source.binding.modelId, getChannelById(source.binding.channelId)!.provider)) throw new Error('Owner管理占额超限或与请求不一致')
  // 排除自身后再计入整笔冻结预留，既不重复占额，也不绕过本次上限。
  assertOwnerModelBudgetAvailable({ projectBudgetMicros: found.delegation.maxCostMicros, ownerModelMicros: getOwnerModelBudgetUsage(found.delegation.projectId, found.delegation.maxCostMicros, executionId).ownerModelMicros, nextReservedMicros: claim.reservedCostMicros })
  return true
}
