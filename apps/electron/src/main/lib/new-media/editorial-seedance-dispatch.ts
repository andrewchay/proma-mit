import { createHash } from 'node:crypto'
import {
  beginTrackedAction, buildActionKey, findPendingUnknownAction, finishTrackedAction, listPendingUnknownActions,
  resolveUnknownAction,
} from '../agent-runtime/unknown-action-store'
import type { SeedanceSubmit, VideoEngineConfig } from '../marketing/video/video-generation-service'
import { getNewMediaRecord, listNewMediaRecords, putNewMediaRecord } from './new-media-sqlite-store'

export interface EditorialSeedanceJob {
  draftId: string
  fingerprint: string
  operation: string
}

interface SeedanceChannelBinding extends VideoEngineConfig {
  channelId?: string
  channelUpdatedAt?: number
}

interface AcceptedTask {
  id: string
  actionId: string
  fingerprint: string
  requestHash: string
  taskId: string
}

const kind = 'editorial-seedance-task'
const tool = 'SeedanceVideoSubmit'
export const SEEDANCE_RECONCILIATION_REQUIRED = 'Seedance 提交结果待对账，请先核对供应商任务，当前镜头不会重新提交'
export const SEEDANCE_SOURCE_CHANGED = 'Seedance 原任务与当前渠道或请求不匹配，请恢复原配置后查询'
const scope = (draftId: string) => 'editorial-video:' + draftId

function isTaskId(value: unknown): value is string {
  return typeof value === 'string' && /^[\w-]{1,256}$/.test(value)
}

/** 使用已有未知动作门禁保护 POST，已有新媒体数据库保存已知回执。 */
export function editorialSeedanceSubmit(
  job: EditorialSeedanceJob,
  shotId: string,
  config: SeedanceChannelBinding,
): SeedanceSubmit {
  const sessionId = scope(job.draftId)
  const id = [job.draftId, job.operation, shotId].join(':')
  const actionKey = buildActionKey(tool, shotId)
  return async (body, create) => {
    // 仅存请求摘要。渠道地址、凭据、提示词及素材地址留在当前进程。
    const { channelId, channelUpdatedAt, baseUrl, apiKey } = config
    const requestHash = createHash('sha256')
      .update(JSON.stringify([channelId, channelUpdatedAt, baseUrl, apiKey, body]))
      .digest('hex')
    const readReceipt = () => getNewMediaRecord<AcceptedTask>(kind, id)
    const taskFromReceipt = (saved: AcceptedTask) => {
      if (saved.requestHash !== requestHash || !isTaskId(saved.taskId)) throw new Error(SEEDANCE_SOURCE_CHANGED)
      return saved.taskId
    }

    const saved = await readReceipt()
    if (saved) {
      const task = taskFromReceipt(saved)
      const pending = await findPendingUnknownAction(sessionId, actionKey)
      if (pending?.id === saved.actionId) {
        await resolveUnknownAction({ sessionId, id: saved.actionId, resolution: 'Seedance 任务回执已核对，可查询原任务' })
      }
      return task
    }

    const ticket = await beginTrackedAction({
      sessionId, actionKey, tool, reason: '已登记 Seedance 创建请求，等待供应商任务号',
      detail: { draftId: job.draftId, shotId, receiptId: id },
    })
    if (!ticket) throw new Error(SEEDANCE_RECONCILIATION_REQUIRED)
    let taskId: string
    try {
      // 拿到派发权后再核对一次，避免并发请求在首次读取后已经完成。
      const existing = await readReceipt()
      if (existing) {
        taskId = taskFromReceipt(existing)
      } else {
        taskId = await create()
        if (!isTaskId(taskId)) throw new Error(SEEDANCE_RECONCILIATION_REQUIRED)
        await putNewMediaRecord<AcceptedTask>(kind, {
          id, taskId, actionId: ticket.id, fingerprint: job.fingerprint, requestHash,
        })
      }
    } catch (error) {
      if (error instanceof Error && error.message === SEEDANCE_SOURCE_CHANGED) {
        await finishTrackedAction(ticket, true)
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
  const [pending, receipts] = await Promise.all([
    listPendingUnknownActions(scope(draftId)),
    listNewMediaRecords<AcceptedTask>(kind, { idFrom: draftId + ':', idBefore: draftId + ';' }),
  ])
  if (pending.some(action => action.tool === tool && action.phase !== 'dispatched'
    && !receipts.some(receipt => receipt.actionId === action.id))) return 'needs-reconciliation'
  if (receipts.some(receipt => receipt.fingerprint === fingerprint)) return 'resumable'
}
