import { createHash } from 'node:crypto'
import type { EditorialVideoFirstFrame, EditorialVideoProviderStatus, EditorialVideoTaskSpecs } from '@gravitas/shared'
import {
  beginTrackedAction, buildActionKey, findPendingUnknownAction, finishTrackedAction, listPendingUnknownActions,
  resolveUnknownAction,
} from '../agent-runtime/unknown-action-store'
import type { SeedanceSubmit, VideoEngineConfig } from '../marketing/video/video-generation-service'
import {
  approveSeedanceBudget, SeedanceAuthorizationError, type SeedanceApprovalRequest, type SeedanceChargeReservation,
} from './editorial-seedance-budget'
import { getNewMediaRecord, listNewMediaRecords, putNewMediaRecord } from './new-media-sqlite-store'

export interface EditorialSeedanceJob {
  draftId: string
  fingerprint: string
  operation: string
  firstFrame?: { shotId: string; dataUrl: string; summary: EditorialVideoFirstFrame }
  assertAccess?: () => void
}

interface SeedanceChannelBinding extends VideoEngineConfig {
  channelId?: string
  channelUpdatedAt?: number
  model?: string
}

export interface EditorialSeedanceReceipt {
  id: string
  actionId: string
  fingerprint: string
  channelHash?: string
  requestHash: string
  taskId: string
  reservation?: SeedanceChargeReservation
  acceptedAt?: number
  selection?: { channelId: string; channelUpdatedAt: number; model: string }
  requested?: EditorialVideoTaskSpecs
  provider?: EditorialVideoProviderStatus
  firstFrame?: EditorialVideoFirstFrame
}

export interface EditorialSeedanceApproval extends SeedanceApprovalRequest {
  validateDraft: () => Promise<void>
}

interface ApprovedDispatch {
  reserve: (shotId: string) => SeedanceChargeReservation
  validateCurrent: () => Promise<void>
}

export const EDITORIAL_SEEDANCE_TASK_KIND = 'editorial-seedance-task'
const kind = EDITORIAL_SEEDANCE_TASK_KIND
const tool = 'SeedanceVideoSubmit'
export const SEEDANCE_RECONCILIATION_REQUIRED = 'Seedance 提交结果待对账，请先核对供应商任务，当前镜头不会重新提交'
export const SEEDANCE_SOURCE_CHANGED = 'Seedance 原任务与当前渠道或请求不匹配，请恢复原配置后查询'
const scope = (draftId: string) => 'editorial-video:' + draftId

export function editorialSeedanceReceiptId(job: EditorialSeedanceJob, shotId: string): string {
  return [job.draftId, job.operation, shotId].join(':')
}

export function editorialSeedanceChannelHash(config: SeedanceChannelBinding): string {
  return createHash('sha256')
    .update(JSON.stringify([config.channelId, config.channelUpdatedAt, config.baseUrl, config.apiKey, config.model]))
    .digest('hex')
}

async function hasUnreconciledDispatch(sessionId: string): Promise<boolean> {
  for (const action of await listPendingUnknownActions(sessionId)) {
    if (action.tool !== tool) continue
    const id = action.detail.receiptId
    const receipt = typeof id === 'string' ? await getNewMediaRecord<EditorialSeedanceReceipt>(kind, id) : undefined
    if (!receipt || receipt.actionId !== action.id || !isSeedanceTaskId(receipt.taskId)) return true
    // 受理回执与旧动作已能匹配。仍在本进程派发时，继续等待该动作自行结算。
    if (!await resolveUnknownAction({
      sessionId, id: action.id, resolution: 'Seedance 已受理回执已核对，原占额随回执保留',
    })) return true
  }
  return false
}

export async function prepareEditorialSeedanceDispatch(
  job: EditorialSeedanceJob, shotIds: readonly string[], config: SeedanceChannelBinding,
  approval: EditorialSeedanceApproval | undefined, validateChannel: () => void,
): Promise<ApprovedDispatch | undefined> {
  if (job.firstFrame && (shotIds.length !== 1 || shotIds[0] !== job.firstFrame.shotId)) {
    throw new SeedanceAuthorizationError('首帧图片须为单镜头指定并经工作台授权')
  }
  if (!approval) return
  const receipts = await Promise.all(shotIds.map(shotId => getNewMediaRecord<EditorialSeedanceReceipt>(kind, editorialSeedanceReceiptId(job, shotId))))
  const missing = new Set(shotIds.filter((_, index) => !receipts[index]))
  if (!missing.size || await hasUnreconciledDispatch(scope(job.draftId))) return
  if (process.env.PROMA_ALLOW_MULTI_INSTANCE === '1') {
    throw new SeedanceAuthorizationError('多实例模式无法安全登记同一费用，请关闭其他实例')
  }
  const expectedChannel = editorialSeedanceChannelHash(config)
  let committedFen = 0
  for (const receipt of receipts) {
    if (!receipt) continue
    const reservation = receipt.reservation
    if (!reservation || reservation.unit !== 'CNY-fen'
      || !Number.isSafeInteger(reservation.estimatedFen) || reservation.estimatedFen <= 0) {
      throw new SeedanceAuthorizationError('同一作业有费用未知的旧任务，请先完成对账')
    }
    if (receipt.channelHash !== expectedChannel) {
      throw new SeedanceAuthorizationError('同一作业的已受理镜头绑定原渠道与凭据')
    }
    committedFen += reservation.estimatedFen
  }
  const validateCurrent = async () => {
    await approval.validateDraft()
    validateChannel()
  }
  const reserve = await approveSeedanceBudget(config, missing.size, committedFen, approval, validateCurrent, job.firstFrame?.summary)
  return {
    validateCurrent,
    reserve(shotId) {
      if (!missing.has(shotId)) throw new SeedanceAuthorizationError('该镜头不在本次外发范围内')
      return reserve()
    },
  }
}

export function isSeedanceTaskId(value: unknown): value is string {
  return typeof value === 'string' && /^[\w-]{1,256}$/.test(value)
}

/** 使用已有未知动作门禁保护 POST，已有新媒体数据库保存已知回执。 */
export function editorialSeedanceSubmit(
  job: EditorialSeedanceJob,
  shotId: string,
  config: SeedanceChannelBinding,
  approval?: ApprovedDispatch,
): SeedanceSubmit {
  const sessionId = scope(job.draftId)
  const id = editorialSeedanceReceiptId(job, shotId)
  const actionKey = buildActionKey(tool, shotId)
  return async (body, create, previousBody) => {
    job.assertAccess?.()
    // 仅存请求摘要。渠道地址、凭据、提示词及素材地址留在当前进程。
    const { channelId, channelUpdatedAt, baseUrl, apiKey } = config
    const hashRequest = (value: typeof body) => createHash('sha256')
      .update(JSON.stringify([channelId, channelUpdatedAt, baseUrl, apiKey, value]))
      .digest('hex')
    const requestHash = hashRequest(body)
    const readReceipt = () => getNewMediaRecord<EditorialSeedanceReceipt>(kind, id)
    const taskFromReceipt = (saved: EditorialSeedanceReceipt) => {
      const matchesPrevious = previousBody && saved.requestHash === hashRequest(previousBody)
      if ((!matchesPrevious && saved.requestHash !== requestHash) || !isSeedanceTaskId(saved.taskId)) throw new Error(SEEDANCE_SOURCE_CHANGED)
      return saved.taskId
    }

    const saved = await readReceipt()
    if (saved) {
      const task = taskFromReceipt(saved)
      const pending = await findPendingUnknownAction(sessionId, actionKey)
      if (pending?.id === saved.actionId) {
        await resolveUnknownAction({ sessionId, id: saved.actionId, resolution: 'Seedance 任务回执已核对，可查询原任务' })
      }
      job.assertAccess?.()
      return task
    }

    if (await hasUnreconciledDispatch(sessionId)) {
      throw new Error(SEEDANCE_RECONCILIATION_REQUIRED)
    }
    if (!approval) throw new SeedanceAuthorizationError('新任务需要在工作台确认提示词外发与费用')
    const frame = job.firstFrame
    const image = body.content[1]
    const matchedFrame = frame && frame.shotId === shotId && image?.type === 'image_url' && image.role === 'first_frame'
      && image.text === undefined && image.image_url?.url === frame.dataUrl
    if (body.model !== config.model || body.content.length !== (frame ? 2 : 1) || (frame && !matchedFrame) || body.content[0]?.type !== 'text'
      || typeof body.content[0].text !== 'string' || body.content[0].image_url !== undefined) {
      throw new SeedanceAuthorizationError(frame ? '首帧请求与授权图片不符' : '当前授权仅允许所选 Seedance 模型接收镜头提示词')
    }
    await approval.validateCurrent()
    const reservation = approval.reserve(shotId)
    // 预留与派发意图在同一条 G10 事件内持久化，写入失败时禁止 POST。
    const ticket = await beginTrackedAction({
      sessionId, actionKey, tool, reason: '已登记 Seedance 创建请求与费用预留，等待供应商任务号',
      detail: { draftId: job.draftId, shotId, receiptId: id, reservation, firstFrame: frame?.summary },
    })
    if (!ticket) throw new Error(SEEDANCE_RECONCILIATION_REQUIRED)
    let taskId: string
    let posted = false
    try {
      // 拿到派发权后再核对一次，避免并发请求在首次读取后已经完成。
      const existing = await readReceipt()
      if (existing) {
        taskId = taskFromReceipt(existing)
      } else {
        await approval.validateCurrent()
        job.assertAccess?.()
        approval.reserve(shotId)
        posted = true
        taskId = await create()
        if (!isSeedanceTaskId(taskId)) throw new Error(SEEDANCE_RECONCILIATION_REQUIRED)
        await putNewMediaRecord<EditorialSeedanceReceipt>(kind, {
          id, taskId, actionId: ticket.id, fingerprint: job.fingerprint, channelHash: editorialSeedanceChannelHash(config), requestHash, reservation,
          acceptedAt: Date.now(),
          firstFrame: frame?.summary,
          selection: channelId && channelUpdatedAt !== undefined && config.model
            ? { channelId, channelUpdatedAt, model: config.model } : undefined,
          requested: body.resolution ? { resolution: body.resolution, ratio: body.ratio, duration: body.duration } : undefined,
        })
      }
    } catch (error) {
      if (!posted) {
        await finishTrackedAction(ticket, true, 'Seedance 请求确认未发出，释放本次费用预留')
        throw error
      }
      await finishTrackedAction(ticket, false, SEEDANCE_RECONCILIATION_REQUIRED)
      throw new Error(SEEDANCE_RECONCILIATION_REQUIRED)
    }
    await finishTrackedAction(ticket, true)
    return taskId
  }
}

export async function getEditorialSeedanceRecovery(draftId: string, fingerprint: string) {
  const { receipts, pending } = await readEditorialSeedanceActivity(draftId)
  if (pending.some(action => action.phase !== 'dispatched')) return 'needs-reconciliation'
  if (receipts.some(receipt => receipt.fingerprint === fingerprint)) return 'resumable'
}

export async function readEditorialSeedanceActivity(draftId: string) {
  const [receipts, pending] = await Promise.all([
    listNewMediaRecords<EditorialSeedanceReceipt>(kind, { idFrom: draftId + ':', idBefore: draftId + ';' }),
    listPendingUnknownActions(scope(draftId)),
  ])
  const acceptedActionIds = new Set(receipts.map(receipt => receipt.actionId))
  return {
    receipts,
    pending: pending.filter(action => action.tool === tool && !acceptedActionIds.has(action.id)),
  }
}
