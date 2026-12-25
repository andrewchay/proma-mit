import type { EditorialVideoFirstFrame, EditorialVideoTask, NewMediaContentDraft } from '@gravitas/shared'
import { listEditorialVideoOptions } from '../marketing/video/video-catalog-service'
import { resolveSelectedVideoEngine } from '../marketing/video/video-credential-resolver'
import { readSeedanceTaskStatus } from '../marketing/video/video-generation-service'
import { withDirectorDraftLock } from './director-draft-lock'
import {
  EDITORIAL_SEEDANCE_TASK_KIND, editorialSeedanceChannelHash, editorialSeedanceReceiptId,
  isSeedanceTaskId, readEditorialSeedanceActivity, type EditorialSeedanceReceipt,
} from './editorial-seedance-dispatch'
import { editorialHash, requireEditorialTopic } from './editorial-topics'
import { listEditorialVideoVersionRecords, type EditorialVideoVersionRecord } from './editorial-video-versions'
import { getNewMediaRecord, listNewMediaRecords, putNewMediaRecord } from './new-media-sqlite-store'

function availableChannels() {
  return listEditorialVideoOptions().flatMap(option => {
    if (option.engine !== 'seedance' || !option.channelId) return []
    try {
      const config = resolveSelectedVideoEngine(option)
      return [{ hash: editorialSeedanceChannelHash(config), config, label: option.label }]
    } catch {
      return []
    }
  })
}

async function readTopicTasks(topicId: string) {
  const [topic, versions, drafts] = await Promise.all([
    requireEditorialTopic(topicId), listEditorialVideoVersionRecords(topicId), listNewMediaRecords<NewMediaContentDraft>('content-draft'),
  ])
  const draftIds = new Set(versions.map(version => version.draftId).filter(Boolean))
  for (const draft of drafts) {
    if (draft.directorPlanId === topic.planIds.douyin && draft.platformCopies.douyin) draftIds.add(draft.id)
  }
  const byDraft = await Promise.all([...draftIds].map(async draftId => [draftId, await readEditorialSeedanceActivity(draftId)] as const))
  return { versions, byDraft: new Map(byDraft) }
}

type Association = EditorialVideoTask['versions'][number]['association']
type VersionTask = { id: string; association: Association }

function findVersionTasks(versions: readonly EditorialVideoVersionRecord[], receiptsByDraft: ReadonlyMap<string, EditorialSeedanceReceipt[]>) {
  const byAsset = new Map(versions.map(version => [version.assetId, version]))
  const verified = new Map<string, VersionTask>()
  function find(version: EditorialVideoVersionRecord, index: number, visited: Set<string>): VersionTask | undefined {
    const key = version.assetId + ':' + index
    if (visited.has(key)) return
    visited.add(key)
    const priorLink = verified.get(key)
    if (priorLink) return priorLink
    const source = version.shotSources?.[index]
    if (!source) return
    const receipts = receiptsByDraft.get(version.draftId) ?? []
    if (source.seedanceReceiptId) {
      return receipts.some(receipt => receipt.id === source.seedanceReceiptId) ? { id: source.seedanceReceiptId, association: 'recorded' } : undefined
    }
    if (source.reusedFromAssetId) {
      const previous = byAsset.get(source.reusedFromAssetId)
      if (!previous || previous.draftId !== version.draftId || !version.shotHashes?.[index]
        || previous.shotHashes?.[index] !== version.shotHashes[index]) return
      const parent = find(previous, index, visited)
      if (parent) return { id: parent.id, association: 'reused' }
    }
    // 旧版只回连无父版本的成片。需要完整镜头身份、已确认预留时间和唯一精确的历史作业键。
    const shotId = version.storyboard?.shots[index]?.shotId
    if (source.engine !== 'seedance' || version.parentAssetId || version.revisedShotIndex !== undefined
      || !shotId || !version.createdAt || !version.shotHashes?.[index]) return
    const createdAt = version.createdAt
    const matching = receipts.filter(receipt => receipt.reservation
      && (receipt.acceptedAt ?? receipt.reservation.authorizedAt) <= createdAt
      && receipt.id === editorialSeedanceReceiptId({
        draftId: version.draftId, fingerprint: receipt.fingerprint,
        operation: editorialHash([receipt.fingerprint, version.sourceHash, undefined]),
      }, shotId))
    if (matching.length === 1) return { id: matching[0]!.id, association: 'historical' }
  }
  const links = new Map<string, EditorialVideoTask['versions']>()
  for (const version of versions) {
    for (let i = 0; i < (version.shotSources?.length ?? 0); i++) {
      const task = find(version, i, new Set())
      if (!task) continue
      verified.set(version.assetId + ':' + i, task)
      const list = links.get(task.id) ?? []
      if (!list.some(link => link.assetId === version.assetId)) list.push({ assetId: version.assetId, association: task.association })
      links.set(task.id, list)
    }
  }
  return links
}

export async function listEditorialVideoTasks(topicId: string): Promise<EditorialVideoTask[]> {
  const { versions, byDraft } = await readTopicTasks(topicId)
  const links = findVersionTasks(versions, new Map([...byDraft].map(([draftId, activity]) => [draftId, activity.receipts])))
  const channels = availableChannels()
  const tasks: EditorialVideoTask[] = []
  for (const { receipts, pending } of byDraft.values()) {
    for (const receipt of receipts) {
      const channel = receipt.channelHash ? channels.find(candidate => candidate.hash === receipt.channelHash) : undefined
      const taskId = isSeedanceTaskId(receipt.taskId) ? receipt.taskId : undefined
      tasks.push({
        id: receipt.id, taskId, submittedAt: receipt.acceptedAt ?? receipt.reservation?.authorizedAt,
        shotId: receipt.id.split(':').at(-1),
        model: receipt.selection?.model ?? channel?.config.model,
        channelLabel: channel?.label,
        requested: receipt.requested,
        firstFrame: receipt.firstFrame,
        estimatedFen: receipt.reservation?.estimatedFen,
        actualFen: receipt.reservation?.actualFen ?? undefined,
        provider: receipt.provider,
        versions: links.get(receipt.id) ?? [],
        canQuery: Boolean(channel?.config.model && taskId),
      })
    }
    for (const action of pending) {
      const detail = action.detail
      const entry = detail.reservation as { estimatedFen?: unknown } | undefined
      const frame = detail.firstFrame as Partial<EditorialVideoFirstFrame> | undefined
      tasks.push({
        id: action.id, submittedAt: Date.parse(action.createdAt) || undefined,
        submission: action.phase === 'dispatched' ? 'dispatching' : 'unreconciled',
        shotId: typeof detail.shotId === 'string' ? detail.shotId : undefined,
        firstFrame: frame && typeof frame.sha256 === 'string' && /^[a-f0-9]{64}$/.test(frame.sha256)
          && typeof frame.width === 'number' && typeof frame.height === 'number'
          ? { sha256: frame.sha256, width: frame.width, height: frame.height } : undefined,
        estimatedFen: typeof entry?.estimatedFen === 'number' && Number.isSafeInteger(entry.estimatedFen) && entry.estimatedFen > 0
          ? entry.estimatedFen : undefined,
        versions: [], canQuery: false,
      })
    }
  }
  return tasks.sort((a, b) => (b.submittedAt ?? 0) - (a.submittedAt ?? 0))
}

export async function queryEditorialVideoTask(topicId: string, receiptId: string) {
  const { byDraft } = await readTopicTasks(topicId)
  const matches = [...byDraft].flatMap(([draftId, { receipts }]) =>
    receipts.filter(receipt => receipt.id === receiptId).map(receipt => ({ draftId, receipt })))
  const match = matches.length === 1 ? matches[0] : undefined
  if (!match || !isSeedanceTaskId(match.receipt.taskId)) throw new Error('此选题没有可查询的原任务')
  const { draftId, receipt } = match
  const channel = receipt.channelHash ? availableChannels().find(candidate => candidate.hash === receipt.channelHash) : undefined
  if (!channel?.config.model) throw new Error('请恢复提交时的原渠道、模型和凭据后再查询')
  const status = await readSeedanceTaskStatus(receipt.taskId, channel.config, channel.config.model)
  const saved = await withDirectorDraftLock(draftId, async () => {
    const current = await getNewMediaRecord<EditorialSeedanceReceipt>(EDITORIAL_SEEDANCE_TASK_KIND, receipt.id)
    if (!current || current.taskId !== receipt.taskId || current.requestHash !== receipt.requestHash) {
      throw new Error('查询期间原任务记录已变化')
    }
    if (current.provider && (current.provider.checkedAt > status.checkedAt
      || (['succeeded', 'failed', 'cancelled', 'expired'].includes(current.provider.status)
        && ['queued', 'running', 'unknown'].includes(status.status)))) return current.provider
    await putNewMediaRecord(EDITORIAL_SEEDANCE_TASK_KIND, { ...current, provider: status })
    return status
  })
  return saved
}
