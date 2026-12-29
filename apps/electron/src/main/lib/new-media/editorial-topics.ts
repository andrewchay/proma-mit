import { createHash, randomUUID } from 'node:crypto'
import { NEW_MEDIA_PLATFORMS } from '@gravitas/shared'
import type {
  EditorialCopy, EditorialCopyReference, EditorialProduction, EditorialPublication, EditorialReview,
  EditorialReviewInput, EditorialTopic, EditorialTopicInput, EditorialTopicView,
  NewMediaContentDraft, NewMediaPlatform,
} from '@gravitas/shared'
import type { Storyboard } from '../marketing/video/storyboard-engine'
import { getLatestDirectorDesign, listDirectorBodyImages } from './director-design'
import { buildEditorialRecap, getEditorialFeedback } from './editorial-feedback'
import { withDirectorDraftLock } from './director-draft-lock'
import { getNewMediaRecord, listNewMediaRecords, putNewMediaRecord, putNewMediaRecords } from './new-media-sqlite-store'
import { requireRichText } from './new-media-ipc-validation'
import { getEditorialSeedanceRecovery } from './editorial-seedance-dispatch'
import { getEditorialVideoOwnerAcceptance, listEditorialVideoVersions, type EditorialVideoRecord } from './editorial-video-versions'

export interface EditorialStoryboardRecord {
  id: string
  scriptHash: string
  storyboard: Storyboard
  shotEvidence?: EditorialCopy['shotEvidence']
}

export const activeEditorialProductionJobs = new Set<string>()

export function editorialHash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

export function assertStoryboardEvidence(storyboard: Storyboard, evidence: EditorialCopy['shotEvidence']) {
  if (!evidence && !storyboard.shots.some(shot => shot.evidenceDigest)) return
  if (!evidence || evidence.length !== storyboard.shots.length || storyboard.shots.some((shot, i) => {
    const item = evidence[i]
    return !item || item.quote !== shot.subtitle || item.timeRange !== shot.timeRange || editorialHash(item) !== shot.evidenceDigest
  })) throw new Error('镜头来源记录与分镜版本不一致，请重新核对')
}

export function prepareEditorialTopic(input: EditorialTopicInput) {
  const title = requireRichText(input.title, '选题', 200)
  const brief = requireRichText(input.brief, '创作简报', 10000)
  const id = randomUUID()
  const now = Date.now()
  const planIds = { xiaohongshu: randomUUID(), 'wechat-official-account': randomUUID(), douyin: randomUUID() }
  const topic = { id, title, brief, autoProduce: input.autoProduce === true, planIds, createdAt: now }
  const brandSnapshot = { id, name: title, brief, revision: 1, createdAt: now }
  // 点击「创建并开始制作」授权这份简报的三渠道制作。发布仍由用户确认成稿后授权。
  const records = [
    { kind: 'editorial-topic', value: topic },
    ...NEW_MEDIA_PLATFORMS.map((channel) => ({
      kind: 'director-plan',
      value: {
        id: planIds[channel], brandId: id, brandSnapshot, channel, proposal: brief,
        status: 'confirmed', createdAt: now, confirmedAt: now,
      },
    })),
  ]
  return { topic, records }
}

export async function createEditorialTopic(input: EditorialTopicInput): Promise<EditorialTopic> {
  const { topic, records } = prepareEditorialTopic(input)
  await putNewMediaRecords(records)
  return topic
}

export function listEditorialTopics(): Promise<EditorialTopic[]> {
  return listNewMediaRecords('editorial-topic')
}

export async function requireEditorialTopic(topicId: string): Promise<EditorialTopic> {
  const topic = await getNewMediaRecord<EditorialTopic>('editorial-topic', topicId)
  if (!topic) throw new Error('选题不存在')
  return topic
}

export function editorialCopyId(topicId: string, platform: NewMediaPlatform): string {
  return topicId + ':' + platform
}

async function editorialCopyView(topic: EditorialTopic, platform: NewMediaPlatform, drafts: NewMediaContentDraft[]): Promise<EditorialCopy> {
  const id = editorialCopyId(topic.id, platform)
  const publication = await getNewMediaRecord<EditorialPublication>('editorial-publication', id)
  // 已授权的外发记录固定到本次草稿。新稿不能覆盖已发生的平台动作。
  const draft = publication
    ? drafts.find(item => item.id === publication.draftId)
    : drafts.find(item => item.directorPlanId === topic.planIds[platform] && item.platformCopies[platform])
  const copy = draft?.platformCopies[platform]
  if (!copy || !draft) return { platform, illustrationAssetIds: [], hasStoryboard: false, missing: ['文案'], publication }

  const [cover, illustrations, storyboard, video, review, videoVersions] = await Promise.all([
    getLatestDirectorDesign(draft.id),
    listDirectorBodyImages(draft.id),
    platform === 'douyin' ? getNewMediaRecord<EditorialStoryboardRecord>('editorial-storyboard', draft.id) : undefined,
    platform === 'douyin' ? getNewMediaRecord<EditorialVideoRecord>('editorial-video', draft.id) : undefined,
    getNewMediaRecord<EditorialReview>('editorial-review', id),
    platform === 'douyin' ? listEditorialVideoVersions(topic.id) : undefined,
  ])
  const liveStoryboard = storyboard?.scriptHash === editorialHash(draft.douyinScript ?? '') ? storyboard : undefined
  if (liveStoryboard) assertStoryboardEvidence(liveStoryboard.storyboard, liveStoryboard.shotEvidence)
  const videoAssetId = liveStoryboard && video?.sourceHash === editorialHash(liveStoryboard.storyboard) ? video.assetId : undefined
  const illustrationAssetIds = illustrations.map(asset => asset.id)
  const fingerprint = editorialHash([
    draft.id, copy, draft.douyinScript, draft.bodyImages, cover?.id, illustrationAssetIds, videoAssetId,
  ])
  const missing: string[] = []
  if (!cover) missing.push('封面')
  if (platform === 'douyin' && !videoAssetId) missing.push('短视频成片')
  if (platform !== 'douyin' && illustrationAssetIds.length === 0 && !draft.bodyImages?.length) missing.push('配图')
  return {
    platform, draftId: draft.id, ...copy, script: draft.douyinScript, coverAssetId: cover?.id,
    illustrationAssetIds, videoAssetId, videoShotCount: videoAssetId ? video?.shotHashes?.length : undefined, hasStoryboard: Boolean(liveStoryboard), fingerprint, missing,
    shotEvidence: liveStoryboard?.shotEvidence,
    storyboardShotCount: liveStoryboard?.storyboard.shots.length,
    videoVersions,
    videoOwnerAcceptance: videoAssetId && video
      ? await getEditorialVideoOwnerAcceptance(topic.id, videoAssetId, video.sha256, { fingerprint, video })
      : undefined,
    videoRecovery: platform === 'douyin' && liveStoryboard
      ? await getEditorialSeedanceRecovery(draft.id, fingerprint).catch(() => 'unavailable' as const)
      : undefined,
    review: review?.fingerprint === fingerprint ? review : undefined,
    publication,
  }
}

export async function getEditorialTopicView(topicId: string): Promise<EditorialTopicView> {
  const [topic, drafts, job] = await Promise.all([
    requireEditorialTopic(topicId), listNewMediaRecords<NewMediaContentDraft>('content-draft'),
    getNewMediaRecord<EditorialProduction>('editorial-production', topicId),
  ])
  const copies = await Promise.all(NEW_MEDIA_PLATFORMS.map(platform => editorialCopyView(topic, platform, drafts)))
  const history = await Promise.all(NEW_MEDIA_PLATFORMS.map(platform => getEditorialFeedback(editorialCopyId(topic.id, platform))))
  for (const [index, copy] of copies.entries()) copy.feedback = history[index]?.at(-1)
  const production = job?.status === 'running' && !activeEditorialProductionJobs.has(topicId)
    ? { ...job, status: 'interrupted' as const, message: '上一次制作已中断，可重新生成缺少的素材' }
    : job
  return { topic, copies, production, recap: buildEditorialRecap(history) }
}

export async function requireEditorialVersion(input: EditorialCopyReference): Promise<EditorialCopy & { draftId: string }> {
  const view = await getEditorialTopicView(input.topicId)
  const copy = view.copies.find(item => item.platform === input.platform)
  if (!copy?.draftId || copy.fingerprint !== input.fingerprint) throw new Error('成稿版本已更新，请刷新后重新核对')
  return { ...copy, draftId: copy.draftId }
}

export async function reviewEditorialCopy(input: EditorialReviewInput): Promise<EditorialReview> {
  const preview = await requireEditorialVersion(input)
  return withDirectorDraftLock(preview.draftId, async () => {
    const copy = await requireEditorialVersion(input)
    if (copy.publication) throw new Error('已开始发布交接，请在既有发布记录中处理')
    if (input.verdict === 'approved' && copy.missing.length) throw new Error('请先补齐' + copy.missing.join('、'))
    const note = input.note?.trim()
    if (input.verdict === 'changes-requested' && !note) throw new Error('请填写要修改的内容')
    return putNewMediaRecord('editorial-review', {
      id: editorialCopyId(input.topicId, input.platform),
      fingerprint: input.fingerprint, verdict: input.verdict, note, reviewedAt: Date.now(),
    })
  })
}
