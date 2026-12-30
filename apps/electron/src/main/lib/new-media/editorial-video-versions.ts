import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import type { EditorialVideoEngine, EditorialVideoOwnerAcceptance, EditorialVideoVersion } from '@gravitas/shared'
import { getNewMediaDir } from '../config-paths'
import type { Storyboard } from '../marketing/video/storyboard-engine'
import { getNewMediaRecord, listNewMediaRecords } from './new-media-sqlite-store'

export interface EditorialVideoRecord {
  id: string
  assetId: string
  sourceHash: string
  sha256: string
  shotHashes?: string[]
  rawShotAssetId?: string
}

interface EditorialShotSource {
  reusedFromAssetId?: string
  engine?: EditorialVideoEngine
  model?: string
  channelId?: string
  channelUpdatedAt?: number
  seedanceReceiptId?: string
}

export interface EditorialNarration {
  assetId: string
  format: 'wav' | 'mp3' | 'm4a'
  sha256: string
}

export interface EditorialVideoVersionRecord extends EditorialVideoRecord, EditorialVideoVersion {
  draftId: string
  parentAssetId?: string
  scriptHash?: string
  storyboard?: Storyboard
  shotEvidence?: import('@gravitas/shared').EditorialShotEvidence[]
  narration?: EditorialNarration
  shotSources?: EditorialShotSource[]
}

export const VIDEO_VERSION_KIND = 'editorial-video-version'

export function videoVersionId(topicId: string, assetId: string): string {
  return topicId + ':' + assetId
}

export function getEditorialVideoVersion(topicId: string, assetId: string): Promise<EditorialVideoVersionRecord | undefined> {
  return getNewMediaRecord(VIDEO_VERSION_KIND, videoVersionId(topicId, assetId))
}

export const VIDEO_OWNER_ACCEPTANCE_KIND = 'editorial-video-owner-acceptance'

// 文件内容相同也可能换过脚本、单镜来源或配音。历史回执保留，当前交付必须逐项匹配。
export function videoReviewDigest(fingerprint: string, video: EditorialVideoRecord, version?: EditorialVideoVersionRecord) {
  return createHash('sha256').update(JSON.stringify([
    fingerprint, video.assetId, video.sha256, video.sourceHash, video.shotHashes, video.rawShotAssetId,
    version?.draftId, version?.assetId, version?.sha256, version?.sourceHash, version?.parentAssetId,
    version?.revisedShotIndex, version?.scriptHash, version?.storyboard, version?.shotHashes,
    version?.shotEvidence, version?.shotSources, version?.narration,
  ])).digest('hex')
}

export async function getEditorialVideoOwnerAcceptance(topicId: string, assetId: string, sha256: string,
  current?: { fingerprint: string; video: EditorialVideoRecord }): Promise<EditorialVideoOwnerAcceptance | undefined> {
  const record = await getNewMediaRecord<{ acceptance: EditorialVideoOwnerAcceptance; reviewDigest?: string }>(VIDEO_OWNER_ACCEPTANCE_KIND, videoVersionId(topicId, assetId))
  const result = record?.acceptance
  if (result && current) {
    const version = await getEditorialVideoVersion(topicId, assetId)
    if (record?.reviewDigest !== videoReviewDigest(current.fingerprint, current.video, version)) return undefined
    try { await verifyVideoSources(current.video, version) } catch { return undefined }
    if (await fileDigest(editorialVideoPath(assetId)).catch(() => undefined) !== sha256) return undefined
  }
  return result?.topicId === topicId && result.assetId === assetId && result.sha256 === sha256 ? result : undefined
}

export function listEditorialVideoVersionRecords(topicId: string): Promise<EditorialVideoVersionRecord[]> {
  // 记录键按「选题 UUID:素材 UUID」命名，利用现有复合主键读取该选题范围。
  return listNewMediaRecords(VIDEO_VERSION_KIND, { idFrom: topicId + ':', idBefore: topicId + ';' })
}

export async function listEditorialVideoVersions(topicId: string): Promise<EditorialVideoVersion[]> {
  const records = await listEditorialVideoVersionRecords(topicId)
  records.sort((first, second) => (second.createdAt ?? 0) - (first.createdAt ?? 0))
  return Promise.all(records.map(async ({ assetId, sha256, createdAt, revisedShotIndex, hasAudio, narration }) => ({
    assetId, createdAt, revisedShotIndex, hasAudio, hasNarration: narration ? true : undefined,
    ownerAcceptance: await getEditorialVideoOwnerAcceptance(topicId, assetId, sha256),
  })))
}

export function editorialVideoPath(assetId: string): string {
  if (!/^[a-f0-9-]{36}$/.test(assetId)) throw new Error('成片标识无效')
  return join(getNewMediaDir(), 'editorial-assets', assetId + '.mp4')
}

export function editorialNarrationPath(narration: EditorialNarration): string {
  if (!['wav', 'mp3', 'm4a'].includes(narration.format)) throw new Error('配音格式无效')
  return editorialVideoPath(narration.assetId).replace(/\.mp4$/, '-narration.' + narration.format)
}

export function shotPath(assetId: string, index: number): string {
  return editorialVideoPath(assetId).replace(/\.mp4$/, '-shot-' + (index + 1) + '.mp4')
}

/** 新版按登记的原始文件核对。没有来源摘要的历史导入不推断来源。 */
export async function verifyVideoSources(video: EditorialVideoRecord, version?: EditorialVideoVersionRecord): Promise<void> {
  if (version && (version.assetId !== video.assetId || version.sha256 !== video.sha256
    || version.sourceHash !== video.sourceHash || version.rawShotAssetId !== video.rawShotAssetId
    || JSON.stringify(version.shotHashes) !== JSON.stringify(video.shotHashes))) {
    throw new Error('成片版本与审阅记录不一致')
  }
  const source = video.rawShotAssetId ?? video.assetId
  for (const [index, hash] of (video.shotHashes ?? []).entries()) {
    if (!hash || await fileDigest(shotPath(source, index)).catch(() => undefined) !== hash) {
      throw new Error('镜头 ' + (index + 1) + ' 原片缺失或已变更，请还原来源后再验收')
    }
  }
  const audio = version?.narration
  if (audio && (!audio.sha256 || await fileDigest(editorialNarrationPath(audio)).catch(() => undefined) !== audio.sha256)) {
    throw new Error('配音原件缺失或已变更，请还原原件或重新配音')
  }
}

export async function fileDigest(path: string): Promise<string> {
  const file = await lstat(path)
  if (!file.isFile()) throw new Error('视频素材文件不可读')
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

/** 在草稿锁内、落盘前复核派发时的成片。脚本相同也可能已经重导出。 */
export async function assertVideoBase(draftId: string, base?: EditorialVideoRecord): Promise<void> {
  const current = await getNewMediaRecord<EditorialVideoRecord>('editorial-video', draftId)
  if (!!current !== !!base || current?.assetId !== base?.assetId || current?.sha256 !== base?.sha256
    || current?.sourceHash !== base?.sourceHash) {
    throw new Error('生成期间成片已换版，迟到结果不能覆盖当前版本')
  }
}
