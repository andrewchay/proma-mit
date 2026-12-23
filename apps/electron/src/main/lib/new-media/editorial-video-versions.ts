import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import type { EditorialVideoEngine, EditorialVideoVersion } from '@gravitas/shared'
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

export async function listEditorialVideoVersions(topicId: string): Promise<EditorialVideoVersion[]> {
  // 记录键按「选题 UUID:素材 UUID」命名，利用现有复合主键读取该选题范围。
  const records = await listNewMediaRecords<EditorialVideoVersionRecord>(VIDEO_VERSION_KIND, {
    idFrom: topicId + ':', idBefore: topicId + ';',
  })
  records.sort((first, second) => (second.createdAt ?? 0) - (first.createdAt ?? 0))
  return records.map(({ assetId, createdAt, revisedShotIndex, hasAudio, narration }) => ({
    assetId, createdAt, revisedShotIndex, hasAudio, hasNarration: narration ? true : undefined,
  }))
}

export function editorialVideoPath(assetId: string): string {
  if (!/^[a-f0-9-]{36}$/.test(assetId)) throw new Error('成片标识无效')
  return join(getNewMediaDir(), 'editorial-assets', assetId + '.mp4')
}

export async function fileDigest(path: string): Promise<string> {
  const file = await lstat(path)
  if (!file.isFile()) throw new Error('视频素材文件不可读')
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}
