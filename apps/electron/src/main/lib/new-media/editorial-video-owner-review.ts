import { createHash } from 'node:crypto'
import { copyFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type {
  EditorialCopyReference, EditorialVideoOwnerAcceptance, EditorialVideoOwnerReviewDecision,
  EditorialVideoOwnerReviewMessage, EditorialVideoOwnerReviewView, OwnerMessageFile, OwnerMessageFileInput,
} from '@gravitas/shared'
import { getVideoInfo } from '../marketing/video/video-composition-service'
import { requireVerifiedEditorialVideo } from './editorial-media'
import { getOwnerManagementMessage } from '../project-owner-management-store'
import { readOwnerMessageFileOriginal } from '../project-owner-message-files'
import { getProject } from '../project-sqlite-store'
import { withDirectorDraftLock } from './director-draft-lock'
import { assertStoryboardEvidence, editorialHash, getEditorialTopicView } from './editorial-topics'
import {
  verifyVideoSources, videoReviewDigest, fileDigest, getEditorialVideoOwnerAcceptance, getEditorialVideoVersion, VIDEO_OWNER_ACCEPTANCE_KIND, videoVersionId,
} from './editorial-video-versions'
import { getNewMediaRecord, putNewMediaRecord } from './new-media-sqlite-store'

const HANDOFF_KIND = 'editorial-video-owner-handoff'

interface VideoReviewHandoff {
  id: string
  topicId: string
  projectId: string
  assetId: string
  sha256: string
  evidenceSha256: string
  reviewDigest?: string
}

function reviewFilename(assetId: string): string {
  return '视频审阅-' + assetId + '.md'
}

function requireReviewProject(projectId: string): void {
  const project = getProject(projectId)
  if (!project || project.archivedAt) throw new Error('该 Owner 项目已不可用')
}

/** 生成可附到 Owner 消息的本地证据。以明确选定的版本为准，在探测前冻结视频字节。 */
export async function prepareEditorialVideoOwnerReview(
  input: EditorialCopyReference, assetId: string, projectId: string,
): Promise<OwnerMessageFileInput> {
  requireReviewProject(projectId)
  const { path, video } = await requireVerifiedEditorialVideo(input, assetId)
  const version = await getEditorialVideoVersion(input.topicId, assetId)
  await verifyVideoSources(video, version)
  if (version?.shotEvidence || version?.storyboard?.shots.some(shot => shot.evidenceDigest)) {
    if (!version.storyboard || editorialHash(version.storyboard) !== version.sourceHash) throw new Error('成片与分镜来源版本不一致')
    assertStoryboardEvidence(version.storyboard, version.shotEvidence)
  }
  const parent = version?.parentAssetId ? await getEditorialVideoVersion(input.topicId, version.parentAssetId) : undefined
  const parentShots = parent && version && parent.assetId === version.parentAssetId && parent.draftId === version.draftId
    ? parent.shotHashes : undefined

  const scratch = await mkdtemp(join(tmpdir(), 'gravitas-video-review-'))
  try {
    const snapshot = join(scratch, 'review.mp4')
    await copyFile(path, snapshot)
    if (await fileDigest(snapshot) !== video.sha256) throw new Error('成片在读取期间发生变化，请重新选择版本')
    const info = await getVideoInfo(snapshot)
    if (!Number.isFinite(info.duration) || info.duration <= 0 || !/^[1-9]\d*x[1-9]\d*$/.test(info.resolution) || info.hasAudio === undefined) {
      throw new Error('无法核验成片的时长、画幅和音轨，请检查 FFprobe 后重试')
    }
    const shots = video.shotHashes?.map((sha256, index) => {
      const previous = parentShots?.[index]
      const difference = previous ? (previous === sha256 ? '与上一版相同' : '与上一版不同') : '缺少可比记录'
      return '| ' + (index + 1) + ' | `' + sha256 + '` | ' + difference + ' |'
    }) ?? []
    const reviewDigest = videoReviewDigest(input.fingerprint, video, version)
    const lines = [

      '# 抖音成片技术审阅清单', '',
      '- 选题 ID：`' + input.topicId + '`',
      '- 成片版本：`' + assetId + '`',
      '- 成片 SHA-256：`' + video.sha256 + '`',
      '- 交付与镜头证据摘要 ' + reviewDigest,
      '- 时长：' + info.duration + ' 秒',
      '- 画幅：' + info.resolution,
      '- 音轨：' + (info.hasAudio ? '有' : '无'),
      ...(version?.parentAssetId ? ['- 上一版：`' + version.parentAssetId + '`'] : []),
      ...(version?.revisedShotIndex !== undefined ? ['- 返工镜头：' + (version.revisedShotIndex + 1)] : []),
      ...(version?.narration ? [
        '- 本地配音 SHA-256（版本记录）：`' + version.narration.sha256 + '`',
        '- 已核对配音原件 ' + version.narration.format.toUpperCase() + ' · 来源版本 `' + version.narration.assetId + '`',
      ] : []),
      '', '## 版本记录的原始镜头摘要', '',
      ...(shots.length ? ['| 镜头 | SHA-256 | 与上一版对照 |', '|---:|---|---|', ...shots] : ['该版本没有可核对的镜头摘要。']),
      ...(version?.shotEvidence ?? []).map((item, i) =>
        '- 镜头 ' + (i + 1) + '（' + item.timeRange + '）来源记录 SHA-256：`' + editorialHash(item) + '`'),
      '', '## 需人工预览', '',
      '请打开上面的准确成片版本，核对字幕、画面、人物一致性、音画同步和内容。请在已发送的 Owner 对话中记录正式验收结论。',
      '',
    ]
    const bytes = Buffer.from(lines.join('\n'), 'utf8')
    const evidenceSha256 = createHash('sha256').update(bytes).digest('hex')
    await putNewMediaRecord<VideoReviewHandoff>(HANDOFF_KIND, {
      id: editorialHash([projectId, evidenceSha256]), topicId: input.topicId, projectId,
      assetId, sha256: video.sha256, evidenceSha256, reviewDigest,
    }, () => requireReviewProject(projectId))
    return { filename: reviewFilename(assetId), data: bytes.toString('base64') }
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

// 只接受在对应项目中已发送且与主进程生成的证据一致的附件。
async function getMessageHandoffs({ projectId, messageId }: EditorialVideoOwnerReviewMessage) {
  const message = getOwnerManagementMessage(projectId, messageId)
  const matches: Array<{ handoff: VideoReviewHandoff; file: OwnerMessageFile }> = []
  if (message?.role !== 'user') return matches
  for (const file of message.files ?? []) {
    if (!/^视频审阅-[a-f0-9-]{36}\.md$/.test(file.filename)) continue
    const handoff = await getNewMediaRecord<VideoReviewHandoff>(HANDOFF_KIND, editorialHash([projectId, file.sha256]))
    if (handoff?.projectId === projectId && handoff.evidenceSha256 === file.sha256 && reviewFilename(handoff.assetId) === file.filename) {
      matches.push({ handoff, file })
    }
  }
  return matches
}

async function getDouyinReviewVersion(topicId: string) {
  const { copies } = await getEditorialTopicView(topicId)
  const copy = copies.find(item => item.platform === 'douyin')
  const reference: EditorialCopyReference | undefined = copy?.fingerprint
    ? { topicId, platform: 'douyin', fingerprint: copy.fingerprint }
    : undefined
  return { copy, reference }
}

export async function getEditorialVideoOwnerReviews(input: EditorialVideoOwnerReviewMessage): Promise<EditorialVideoOwnerReviewView[]> {
  const views = new Map<string, EditorialVideoOwnerReviewView>()
  for (const { handoff } of await getMessageHandoffs(input)) {
    const { topicId, assetId, sha256 } = handoff
    const { copy, reference } = await getDouyinReviewVersion(topicId)
    const acceptance = await getEditorialVideoOwnerAcceptance(topicId, assetId, sha256)
    let current = false
    if (reference && copy?.videoAssetId === assetId && handoff.reviewDigest) {
      const verified = await requireVerifiedEditorialVideo(reference, assetId).catch(() => undefined)
      const version = await getEditorialVideoVersion(topicId, assetId)
      if (verified && verified.video.sha256 === sha256 && handoff.reviewDigest === videoReviewDigest(reference.fingerprint, verified.video, version)) {
        current = await verifyVideoSources(verified.video, version).then(() => true, () => false)
      }
    }
    views.set(assetId, {
      assetId, sha256, reference, current, decided: Boolean(acceptance),
      acceptance: acceptance?.projectId === input.projectId ? acceptance : undefined,
    })
  }
  return [...views.values()]
}

export async function decideEditorialVideoOwnerReview(input: EditorialVideoOwnerReviewDecision): Promise<EditorialVideoOwnerAcceptance> {
  requireReviewProject(input.projectId)
  const match = (await getMessageHandoffs(input)).find(item => item.handoff.assetId === input.assetId)
  if (!match) throw new Error('请在该 Owner 项目发送此版本的原始审阅附件后再验收')

  const { topicId, assetId, sha256, evidenceSha256 } = match.handoff
  const { copy: preview } = await getDouyinReviewVersion(topicId)
  if (!preview?.draftId || preview.videoAssetId !== assetId) throw new Error('这版成片已不是当前版本，请提交新成片重新验收')

  // 与成片保存使用同一把草稿锁，单镜返工与验收只能按提交顺序生效。
  return withDirectorDraftLock(preview.draftId, async () => {
    const { copy, reference } = await getDouyinReviewVersion(topicId)
    if (!reference || !copy || copy.draftId !== preview.draftId || copy.videoAssetId !== assetId) {
      throw new Error('这版成片已不是当前版本，请提交新成片重新验收')
    }
    readOwnerMessageFileOriginal(match.file)
    const { video } = await requireVerifiedEditorialVideo(reference, assetId)
    if (video.sha256 !== sha256) throw new Error('当前成片与已发送的审阅证据不一致')

    const version = await getEditorialVideoVersion(topicId, assetId)
    await verifyVideoSources(video, version)
    const reviewDigest = videoReviewDigest(reference.fingerprint, video, version)
    if (match.handoff.reviewDigest !== reviewDigest) throw new Error('成稿或镜头证据已变化，请重新发送审阅附件')
    const note = input.note?.trim() || undefined
    if (input.verdict === 'changes-requested' && !note) throw new Error('请填写需要返工的内容')
    const existing = await getEditorialVideoOwnerAcceptance(topicId, assetId, sha256)
    if (existing) {
      if (existing.projectId === input.projectId && existing.messageId === input.messageId && existing.evidenceSha256 === evidenceSha256
        && existing.verdict === input.verdict && existing.note === note) return existing
      throw new Error('此成片已有正式结论，请为新版本发起验收')
    }
    const acceptance: EditorialVideoOwnerAcceptance = {
      topicId, assetId, sha256, evidenceSha256, projectId: input.projectId, messageId: input.messageId,
      verdict: input.verdict, ...(note ? { note } : {}), reviewedAt: Date.now(),
    }
    await putNewMediaRecord(VIDEO_OWNER_ACCEPTANCE_KIND, { id: videoVersionId(topicId, assetId), acceptance, reviewDigest },
      () => requireReviewProject(input.projectId))
    return acceptance
  })
}
