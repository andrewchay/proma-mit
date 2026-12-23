import { copyFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { EditorialCopyReference, OwnerMessageFileInput } from '@gravitas/shared'
import { getVideoInfo } from '../marketing/video/video-composition-service'
import { requireVerifiedEditorialVideo } from './editorial-media'
import { fileDigest, getEditorialVideoVersion } from './editorial-video-versions'

/** 生成可附到 Owner 消息的本地证据。以明确选定的版本为准，在探测前冻结视频字节。 */
export async function prepareEditorialVideoOwnerReview(
  input: EditorialCopyReference, assetId: string,
): Promise<OwnerMessageFileInput> {
  const { path, video } = await requireVerifiedEditorialVideo(input, assetId)
  const version = await getEditorialVideoVersion(input.topicId, assetId)
  if (version && (version.assetId !== assetId || version.sha256 !== video.sha256 || version.sourceHash !== video.sourceHash)) {
    throw new Error('成片版本与审阅记录不一致')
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
    const lines = [
      '# 抖音成片技术审阅清单', '',
      '- 选题 ID：`' + input.topicId + '`',
      '- 成片版本：`' + assetId + '`',
      '- 成片 SHA-256：`' + video.sha256 + '`',
      '- 时长：' + info.duration + ' 秒',
      '- 画幅：' + info.resolution,
      '- 音轨：' + (info.hasAudio ? '有' : '无'),
      ...(version?.parentAssetId ? ['- 上一版：`' + version.parentAssetId + '`'] : []),
      ...(version?.revisedShotIndex !== undefined ? ['- 返工镜头：' + (version.revisedShotIndex + 1)] : []),
      ...(version?.narration ? ['- 本地配音 SHA-256（版本记录）：`' + version.narration.sha256 + '`'] : []),
      '', '## 版本记录的原始镜头摘要', '',
      ...(shots.length ? ['| 镜头 | SHA-256 | 与上一版对照 |', '|---:|---|---|', ...shots] : ['该版本没有可核对的镜头摘要。']),
      '', '## 需人工预览', '',
      '请在新媒体选题工作台打开上面的准确成片版本，核对字幕、画面、人物一致性、音画同步和内容。此清单仅记录文件技术指标和版本信息。',
      '',
    ]
    return { filename: '视频审阅-' + assetId + '.md', data: Buffer.from(lines.join('\n'), 'utf8').toString('base64') }
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}
