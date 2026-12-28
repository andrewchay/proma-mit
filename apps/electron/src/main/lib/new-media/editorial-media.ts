import { randomUUID } from 'node:crypto'
import { copyFile, lstat, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { nativeImage } from 'electron'
import type { EditorialCopyReference, EditorialImageInput, EditorialVideoEngine, EditorialVideoSelection, EditorialVideoShotRevision, NewMediaContentDraft } from '@gravitas/shared'
import { getNewMediaDir } from '../config-paths'
import { registerPromaFilePath } from '../local-file-protocol'
import { resolveFrameGeneratorConfig, runCreativeVideoPipeline } from '../marketing/creative-video-service'
import { generateFrames } from '../marketing/video/frame-generator'
import { composeVideo, getVideoInfo } from '../marketing/video/video-composition-service'
import type { Storyboard } from '../marketing/video/storyboard-engine'
import { readDirectorDesign, saveDirectorRasterImage } from './director-design'
import { renderDirectorSvg } from './director-design-renderer'
import { withDirectorDraftLock } from './director-draft-lock'
import { saveDouyinDraft } from './douyin-operations'
import type { readEditorialFirstFrame } from './editorial-first-frame'
import { assertStoryboardEvidence, createEditorialTopic, editorialHash, getEditorialTopicView, requireEditorialVersion } from './editorial-topics'
import type { EditorialStoryboardRecord } from './editorial-topics'
import {
  assertVideoBase, editorialVideoPath, fileDigest, getEditorialVideoVersion, VIDEO_VERSION_KIND, videoVersionId,
  type EditorialVideoRecord, type EditorialVideoVersionRecord,
} from './editorial-video-versions'
import { editorialNarrationPath, renderEditorialNarration, snapshotNarration } from './editorial-narration'
import { parseStoryboard } from './editorial-storyboard'
import { requireRichText } from './new-media-ipc-validation'
import { editorialSeedanceReceiptId, SEEDANCE_RECONCILIATION_REQUIRED, SEEDANCE_SOURCE_CHANGED } from './editorial-seedance-dispatch'
import { SEEDANCE_AUTHORIZATION_PREFIX, SeedanceAuthorizationError, type SeedanceApprovalRequest } from './editorial-seedance-budget'
import { getNewMediaRecord, putNewMediaRecord, putNewMediaRecords } from './new-media-sqlite-store'

const generating = new Set<string>()
const runCommand = promisify(execFile)

async function withMediaJob<T>(draftId: string, run: () => Promise<T>): Promise<T> {
  if (generating.has(draftId)) throw new Error('此稿件正在生成素材，请等待本次制作完成')
  generating.add(draftId)
  try {
    return await run()
  } finally {
    generating.delete(draftId)
  }
}

async function assertEditableVersion(input: EditorialCopyReference): Promise<void> {
  const copy = await requireEditorialVersion(input)
  if (copy.publication) throw new Error('该版本已开始外发，无法替换素材')
}

function coverDimensions(platform: EditorialCopyReference['platform'], slot: EditorialImageInput['slot']) {
  if (platform === 'wechat-official-account') return slot === 'cover' ? { width: 900, height: 383 } : { width: 900, height: 506 }
  if (platform === 'douyin') return { width: 1080, height: 1920 }
  return { width: 1080, height: 1440 }
}

function renderGeneratedPng(bytes: Buffer, width: number, height: number): Buffer {
  const image = nativeImage.createFromBuffer(bytes)
  if (image.isEmpty()) throw new Error('生图服务没有返回有效图片')
  const size = image.getSize()
  const cropWidth = Math.min(size.width, Math.round(size.height * width / height))
  const cropHeight = Math.min(size.height, Math.round(size.width * height / width))
  return image.crop({
    x: Math.floor((size.width - cropWidth) / 2), y: Math.floor((size.height - cropHeight) / 2),
    width: cropWidth, height: cropHeight,
  }).resize({ width, height, quality: 'best' }).toPNG()
}

export async function generateEditorialImage(input: EditorialImageInput): Promise<void> {
  const copy = await requireEditorialVersion(input)
  if (copy.publication) throw new Error('已开始外发，无法替换配图')
  if (input.slot === 'illustration' && input.platform === 'douyin') throw new Error('抖音配图请在成片分镜中安排')
  const config = resolveFrameGeneratorConfig()
  if (!config) throw new Error('尚未配置 Proma Cloud 生图凭据')
  const prompt = requireRichText(input.prompt, '画面描述', 3000)
  const dimensions = coverDimensions(input.platform, input.slot)
  const requestPrompt = [
    prompt,
    '将主体构图放在画面中央，预留裁切空间。素材用于' + input.platform + '，画幅为 ' + dimensions.width + '×' + dimensions.height + '。',
    '只生成画面，不绘制水印、商标或大段文字。',
  ].join('\n')
  await withMediaJob(copy.draftId, async () => {
    const root = join(getNewMediaDir(), 'editorial-assets')
    await mkdir(root, { recursive: true })
    const scratch = await mkdtemp(join(root, 'image-'))
    try {
      const [result] = await generateFrames([{ shotId: 'cover', prompt: requestPrompt }], scratch, config)
      if (!result?.success) throw new Error('生图服务未完成生成，请核对渠道后重试')
      if ((await stat(result.path)).size > 20_000_000) throw new Error('生图文件过大，无法处理')
      const bytes = await readFile(result.path)
      let png = renderGeneratedPng(bytes, dimensions.width, dimensions.height)
      if (input.platform === 'wechat-official-account' && input.slot === 'illustration' && png.length > 1024 * 1024) {
        png = renderGeneratedPng(bytes, 800, 450)
        if (png.length > 1024 * 1024) png = renderGeneratedPng(bytes, 640, 360)
      }
      const bodyIndex = input.slot === 'illustration' ? input.illustrationIndex ?? 1 : undefined
      await saveDirectorRasterImage(copy.draftId, {
        role: bodyIndex === undefined ? 'cover' : 'body', bodyIndex,
        alt: copy.title,
      }, png, () => assertEditableVersion(input))
    } finally {
      await rm(scratch, { recursive: true, force: true })
    }
  })
}

export async function saveEditorialStoryboard(
  topicId: string, draftId: string, shots: unknown, assertActive: () => void,
): Promise<void> {
  const storyboard = parseStoryboard(shots)
  await withDirectorDraftLock(draftId, async () => {
    const { copies } = await getEditorialTopicView(topicId)
    const copy = copies.find(item => item.platform === 'douyin')
    if (!copy?.script || copy.draftId !== draftId || copy.publication) throw new Error('请先保存该选题当前的抖音脚本')
    const current = await getNewMediaRecord<EditorialStoryboardRecord>('editorial-storyboard', draftId)
    if (current?.shotEvidence) throw new Error('该分镜已绑定资料，不能用普通分镜覆盖，请在工作台重新核对出处')
    await putNewMediaRecord<EditorialStoryboardRecord>('editorial-storyboard', {
      id: draftId, scriptHash: editorialHash(copy.script), storyboard,
    }, assertActive)
  })
}

// 本地样片无需用其他模型生成文案或分镜，也不会在创建时提交视频任务。
export async function createEditorialVideoSample() {
  const title = 'Seedance 一镜样片'
  const visual = '竖屏微距镜头，一滴清水落入浅蓝色水面，圆形涟漪向外扩散，固定相机，自然柔光，纯色背景。'
  const subtitle = '一滴水的涟漪'
  const topic = await createEditorialTopic({ title, brief: visual })
  const draft = await saveDouyinDraft({ title, caption: subtitle, script: visual, hashtags: [] }, {
    planId: topic.planIds.douyin, beforeWrite: () => {},
  })
  await saveEditorialStoryboard(topic.id, draft.id, [{ seconds: 5, visual, subtitle }], () => {})
  return topic
}

function escapeXml(text: string): string {
  return text.replace(/[<>&]/g, char => char === '<' ? '&lt;' : char === '>' ? '&gt;' : '&amp;')
}

function checkTimeline(seconds: number | undefined, expected: number, label: string): void {
  if (seconds === undefined || !Number.isFinite(seconds) || Math.abs(seconds - expected) > 0.1) {
    throw new Error(label + '画面时长与证据时间轴不符，未保存成片')
  }
}

async function burnEditorialCaptions(input: string, output: string, storyboard: Storyboard, scratch: string): Promise<void> {
  const filter: string[] = []
  const files: string[] = ['-i', input]
  let previous = '0:v'
  let from = 0
  for (const [index, shot] of storyboard.shots.entries()) {
    const captionPath = join(scratch, 'caption-' + index + '.png')
    const caption = [...shot.subtitle.replace(/\s+/g, ' ').trim()]
    const lines = [caption.slice(0, 24).join(''), caption.slice(24, 48).join(''), caption.slice(48).join('')].filter(Boolean)
    const text = lines.map((line, lineIndex) =>
      '<text x="540" y="' + (50 + lineIndex * 50) + '" text-anchor="middle" font-size="40" font-family="sans-serif" fill="#fff">' + escapeXml(line) + '</text>',
    ).join('')
    const height = 22 + lines.length * 50
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1080 ' + height + '"><rect width="1080" height="' + height + '" fill="#101010"/>' + text + '</svg>'
    await writeFile(captionPath, await renderDirectorSvg(svg, { width: 1080, height }))
    const to = from + shot.duration
    const result = 'caption' + index
    filter.push("[" + previous + "][" + (index + 1) + ":v]overlay=x=(W-w)/2:y=H-h-240:enable='gte(t," + from + ")*lt(t," + to + ")'[" + result + "]")
    files.push('-i', captionPath)
    previous = result
    from = to
  }
  await runCommand('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-y', ...files, '-filter_complex_threads', '1',
    '-filter_complex', filter.join(';'), '-map', '[' + previous + ']', '-map', '0:a?',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart', output,
  ], { timeout: 5 * 60_000 })
}

function shotPath(assetId: string, index: number): string {
  return editorialVideoPath(assetId).replace(/\.mp4$/, '-shot-' + (index + 1) + '.mp4')
}

async function snapshotReusableShots(
  record: EditorialVideoRecord | undefined, expectedHash: string, count: number, index: number, scratch: string,
): Promise<Array<string | undefined>> {
  if (!record?.shotHashes || record.shotHashes.length !== count || index >= count || record.sourceHash !== expectedHash) {
    throw new Error('当前分镜没有可复用的镜头素材，请先生成全片')
  }
  const copies: Array<string | undefined> = []
  for (const [shotIndex, hash] of record.shotHashes.entries()) {
    if (shotIndex === index) {
      copies.push(undefined)
      continue
    }
    const source = shotPath(record.rawShotAssetId ?? record.assetId, shotIndex)
    const snapshot = join(scratch, 'reused-shot-' + shotIndex + '.mp4')
    if (!(await lstat(source).catch(() => undefined))?.isFile()) throw new Error('原镜头素材不可读，请重新生成全片')
    await copyFile(source, snapshot)
    if (await fileDigest(snapshot) !== hash) throw new Error('原镜头素材已修改，请重新生成全片')
    copies.push(snapshot)
  }
  return copies
}

function reviseStoryboard(storyboard: Storyboard, revision: EditorialVideoShotRevision): Storyboard {
  const source = storyboard.shots[revision.index]
  if (!source) throw new Error('镜头不存在')
  if (source.evidenceDigest && revision.subtitle?.trim() && revision.subtitle.trim() !== source.subtitle) {
    throw new Error('事实字幕已绑定资料，请先在工作台重新核对出处')
  }
  const visual = revision.visual?.trim() || source.visualDescription
  const subtitle = revision.subtitle?.trim() || source.subtitle
  const shots = storyboard.shots.map((shot, index) => index === revision.index ?
    { ...shot, visualDescription: visual, videoPrompt: visual, firstFramePrompt: visual, subtitle } : shot)
  return { ...storyboard, shots }
}

export async function generateEditorialVideo(
  input: EditorialCopyReference, selection: EditorialVideoEngine | EditorialVideoSelection, revision?: EditorialVideoShotRevision,
  seedanceApproval?: SeedanceApprovalRequest,
  frame?: Awaited<ReturnType<typeof readEditorialFirstFrame>> & { sourceHash: string },
): Promise<string> {
  const copy = await requireEditorialVersion(input)
  if (input.platform !== 'douyin' || !copy.hasStoryboard || copy.publication) throw new Error('请先准备该版本的抖音分镜')
  const original = await getNewMediaRecord<EditorialStoryboardRecord>('editorial-storyboard', copy.draftId)
  if (!original) throw new Error('该草稿的分镜不存在')
  if (frame && (typeof selection === 'string' || selection.engine !== 'seedance' || !selection.channelId || !seedanceApproval)) {
    throw new SeedanceAuthorizationError('请在工作台选择明确的方舟渠道并确认首帧外发')
  }
  assertStoryboardEvidence(original.storyboard, original.shotEvidence)
  const sourceHash = editorialHash(original.storyboard)
  if (frame && frame.sourceHash !== sourceHash) throw new Error('选择首帧时分镜已更新，请重新选择')
  const assertAccess = () => {
    if (seedanceApproval?.isRevoked()) throw new SeedanceAuthorizationError('本次授权已撤销，已发送的任务可在任务记录中核对')
    seedanceApproval?.assertAccess?.()
  }
  return withMediaJob(copy.draftId, async () => {
    assertAccess()
    const ffmpeg = await runCommand('ffmpeg', ['-hide_banner', '-filters'], { timeout: 5000 }).catch(() => undefined)
    if (!ffmpeg || !/\boverlay\s+VV/.test(ffmpeg.stdout)) throw new Error('成片需要可用的 FFmpeg 视频工具')
    const root = join(getNewMediaDir(), 'editorial-assets')
    await mkdir(root, { recursive: true })
    const scratch = await mkdtemp(join(root, 'video-'))
    try {
      let storyboard = original.storyboard
      let renderInput = storyboard
      let reusableShots: Array<string | undefined> | undefined
      const previous = await getNewMediaRecord<EditorialVideoRecord>('editorial-video', copy.draftId)
      const narration = revision && previous
        ? (await getEditorialVideoVersion(input.topicId, previous.assetId))?.narration
        : undefined
      const narrationSnapshot = join(scratch, 'reuse-narration')
      if (narration) {
        await copyVerifiedAsset(editorialNarrationPath(narration), narrationSnapshot, narration.sha256)
      }
      if (revision) {
        reusableShots = await snapshotReusableShots(previous, sourceHash, storyboard.shots.length, revision.index, scratch)
        storyboard = reviseStoryboard(storyboard, revision)
        const one = storyboard.shots[revision.index]
        if (!one) throw new Error('镜头不存在')
        renderInput = { ...storyboard, shots: [one], totalShots: 1, totalDuration: one.duration }
      }
      const frameShot = frame && renderInput.shots.length === 1 ? renderInput.shots[0] : undefined
      if (frame && !frameShot) throw new Error('请选择一镜样片或单镜头重做来使用首帧图片')
      if (frameShot) renderInput = { ...renderInput, shots: [{ ...frameShot, generationMethod: 'image_to_video' }] }
      const editorialSeedanceJob = {
        draftId: copy.draftId, fingerprint: input.fingerprint,
        operation: editorialHash([input.fingerprint, sourceHash, revision, ...(frame && frameShot ? [frameShot.shotId, frame.summary.sha256] : [])]),
        firstFrame: frame && frameShot ? { dataUrl: frame.dataUrl, summary: frame.summary, shotId: frameShot.shotId } : undefined,
        assertAccess,
      }
      const result = await runCreativeVideoPipeline({
        assetsRoot: scratch, storyboard: renderInput, aspectRatio: '9:16', burnSubtitles: false,
        editorialSeedanceJob,
        ...(seedanceApproval ? { editorialSeedanceApproval: {
          ...seedanceApproval,
          validateDraft: async () => {
            assertAccess()
            await assertEditableVersion(input)
            const latest = await getNewMediaRecord<EditorialStoryboardRecord>('editorial-storyboard', copy.draftId)
            if (!latest || editorialHash(latest.storyboard) !== sourceHash) {
              throw new SeedanceAuthorizationError('分镜已更新，请重新打开当前稿件')
            }
          },
        } } : {}),
        ...(typeof selection === 'string' ? { engine: selection } : { engineSelection: selection }),
      })
      assertAccess()
      if (!result.success || !result.finalVideoPath || result.rawVideoPaths.length !== renderInput.shots.length) {
        const blockingError = result.shots.find(shot =>
          shot.error === SEEDANCE_RECONCILIATION_REQUIRED || shot.error === SEEDANCE_SOURCE_CHANGED
          || shot.error?.startsWith(SEEDANCE_AUTHORIZATION_PREFIX),
        )?.error
        throw new Error(blockingError ?? '视频管线未生成所需镜头，请检查视频渠道并重试')
      }
      let rawPaths = result.rawVideoPaths
      let stitched = result.finalVideoPath
      if (revision && reusableShots) {
        rawPaths = reusableShots.map(path => path ?? result.rawVideoPaths[0]!)
        stitched = join(scratch, 'revision.mp4')
        const composition = await composeVideo({ inputVideos: rawPaths, outputPath: stitched, outputFormat: { resolution: '1080x1920' } })
        if (!composition.success) throw new Error('镜头已生成，重新拼接未成功')
      }
      if (original.shotEvidence) {
        await Promise.all(rawPaths.map(async (path, index) => {
          const { videoDuration } = await getVideoInfo(path)
          checkTimeline(videoDuration, storyboard.shots[index]!.duration, '镜头 ' + (index + 1))
        }))
      }
      const captionedPath = join(scratch, 'captioned.mp4')
      await burnEditorialCaptions(stitched, captionedPath, storyboard, scratch)
      const renderedPath = narration ? join(scratch, 'with-narration.mp4') : captionedPath
      if (narration) await renderEditorialNarration(captionedPath, narrationSnapshot, narration.format, renderedPath)
      const [sha256, shotHashes, info] = await Promise.all([
        fileDigest(renderedPath), Promise.all(rawPaths.map(fileDigest)), getVideoInfo(renderedPath),
      ])
      if (original.shotEvidence) checkTimeline(info.videoDuration, storyboard.totalDuration, '成片')
      if (info.resolution !== '1080x1920' || !Number.isFinite(info.duration) || info.duration <= 0 || (narration && !info.hasAudio)) {
        throw new Error('成片校验失败，未生成可读取的竖屏视频')
      }
      return await withDirectorDraftLock(copy.draftId, async () => {
        assertAccess()
        await assertEditableVersion(input)
        const [current, draft] = await Promise.all([
          getNewMediaRecord<EditorialStoryboardRecord>('editorial-storyboard', copy.draftId),
          getNewMediaRecord<NewMediaContentDraft>('content-draft', copy.draftId),
        ])
        if (!current || current.scriptHash !== editorialHash(draft?.douyinScript ?? '') || editorialHash(current.storyboard) !== sourceHash) {
          throw new Error('生成期间脚本或分镜已修改，请用新版本制作')
        }
        await assertVideoBase(copy.draftId, previous)
        const assetId = randomUUID()
        const video: EditorialVideoRecord = {
          id: copy.draftId, assetId, sourceHash: editorialHash(storyboard), sha256, shotHashes,
        }
        const storyboardRecord: EditorialStoryboardRecord = { ...current, storyboard }
        const version: EditorialVideoVersionRecord = {
          ...video,
          id: videoVersionId(input.topicId, assetId),
          draftId: copy.draftId,
          createdAt: Date.now(),
          parentAssetId: previous?.assetId,
          scriptHash: current.scriptHash,
          storyboard,
          shotEvidence: current.shotEvidence,
          revisedShotIndex: revision?.index,
          hasAudio: info.hasAudio,
          narration,
          shotSources: rawPaths.map((_, index) => {
            if (revision && index !== revision.index) return { reusedFromAssetId: previous?.assetId }
            const shotId = storyboard.shots[index]?.shotId
            const engine = typeof selection === 'string' ? selection : selection.engine
            const seedanceReceiptId = engine === 'seedance' && shotId
              ? editorialSeedanceReceiptId(editorialSeedanceJob, shotId) : undefined
            return typeof selection === 'string' ? { engine, seedanceReceiptId } : {
              engine, model: selection.model, channelId: selection.channelId,
              channelUpdatedAt: selection.channelUpdatedAt, seedanceReceiptId,
            }
          }),
        }
        await saveEditorialVideoFiles({
          topicId: input.topicId, video, version, previous, current, storyboardRecord, renderedPath, rawPaths, beforeWrite: assertAccess,
        })
        return assetId
      })
    } finally {
      await rm(scratch, { recursive: true, force: true })
    }
  })
}

interface SaveEditorialVideoFiles {
  topicId: string
  video: EditorialVideoRecord
  version: EditorialVideoVersionRecord
  previous?: EditorialVideoRecord
  current: EditorialStoryboardRecord
  storyboardRecord?: EditorialStoryboardRecord
  renderedPath: string
  rawPaths?: string[]
  newNarrationPath?: string
  beforeWrite?: () => void
}

async function copyVerifiedAsset(source: string, target: string, sha256: string): Promise<void> {
  if (!(await lstat(source).catch(() => undefined))?.isFile()) throw new Error('来源素材不可读')
  await copyFile(source, target)
  if (await fileDigest(target) !== sha256) throw new Error('来源素材已修改或损坏')
}

/** 调用方持有稿件锁，并已校验当前成稿。先落不可变文件，再事务提交索引。 */
async function saveEditorialVideoFiles({
  topicId, video, version, previous, current, storyboardRecord, renderedPath, rawPaths = [], newNarrationPath, beforeWrite,
}: SaveEditorialVideoFiles): Promise<void> {
  const { assetId } = video
  const records: Array<{ kind: string; value: { id: string } }> = [
    { kind: 'editorial-video', value: video },
    { kind: VIDEO_VERSION_KIND, value: version },
  ]
  if (storyboardRecord) records.push({ kind: 'editorial-storyboard', value: storyboardRecord })
  if (previous && !await getEditorialVideoVersion(topicId, previous.assetId)) {
    const matchingSource = previous.sourceHash === editorialHash(current.storyboard)
    const archived: EditorialVideoVersionRecord = {
      ...previous, id: videoVersionId(topicId, previous.assetId), draftId: video.id,
      ...(matchingSource ? { scriptHash: current.scriptHash, storyboard: current.storyboard, shotEvidence: current.shotEvidence } : {}),
    }
    records.push({ kind: VIDEO_VERSION_KIND, value: archived })
  }

  const output = editorialVideoPath(assetId)
  const savedFiles = rawPaths.map((path, index) => {
    const digest = video.shotHashes?.[index]
    if (!digest) throw new Error('成片缺少镜头摘要')
    return { source: path, target: shotPath(assetId, index), digest }
  })
  const narration = version.narration
  if (newNarrationPath && narration) {
    savedFiles.push({ source: newNarrationPath, target: editorialNarrationPath(narration), digest: narration.sha256 })
  }
  try {
    for (const { source, target, digest } of savedFiles) await copyVerifiedAsset(source, target, digest)
    await rename(renderedPath, output)
    await putNewMediaRecords(records, beforeWrite)
  } catch (error) {
    const persisted = await getEditorialVideoVersion(topicId, assetId).catch(() => null)
    if (persisted === undefined) {
      await Promise.allSettled([output, ...savedFiles.map(file => file.target)].map(path => rm(path, { force: true })))
    }
    throw error
  }
}

export async function replaceEditorialVideoNarration(input: EditorialCopyReference, selectedPath: string): Promise<void> {
  const copy = await requireEditorialVersion(input)
  if (input.platform !== 'douyin' || !copy.videoAssetId || copy.publication) throw new Error('该成片当前不可替换配音')
  await withMediaJob(copy.draftId, async () => {
    const current = await getNewMediaRecord<EditorialStoryboardRecord>('editorial-storyboard', copy.draftId)
    const previous = await getNewMediaRecord<EditorialVideoRecord>('editorial-video', copy.draftId)
    if (!current || !previous || previous.assetId !== copy.videoAssetId || previous.sourceHash !== editorialHash(current.storyboard)) {
      throw new Error('成片与当前分镜不匹配')
    }
    const scratch = await mkdtemp(join(getNewMediaDir(), 'editorial-assets', 'narration-'))
    try {
      const assetId = randomUUID()
      const videoSnapshot = join(scratch, 'original.mp4')
      await copyVerifiedAsset(editorialVideoPath(previous.assetId), videoSnapshot, previous.sha256)
      const newNarrationPath = join(scratch, 'source-audio')
      const narration = await snapshotNarration(selectedPath, newNarrationPath, assetId)
      const renderedPath = join(scratch, 'narrated.mp4')
      await renderEditorialNarration(videoSnapshot, newNarrationPath, narration.format, renderedPath)
      const [info, originalInfo, sha256] = await Promise.all([
        getVideoInfo(renderedPath), getVideoInfo(videoSnapshot), fileDigest(renderedPath),
      ])
      if (current.shotEvidence) checkTimeline(info.videoDuration, current.storyboard.totalDuration, '配音成片')
      if (!info.hasAudio || info.resolution !== originalInfo.resolution || info.duration <= 0
        || !Number.isFinite(info.duration) || Math.abs(info.duration - originalInfo.duration) > 0.25) {
        throw new Error('配音成片检查失败，原成片仍可使用')
      }
      await withDirectorDraftLock(copy.draftId, async () => {
        await assertEditableVersion(input)
        const video: EditorialVideoRecord = {
          ...previous, assetId, sha256, rawShotAssetId: previous.rawShotAssetId ?? previous.assetId,
        }
        const version: EditorialVideoVersionRecord = {
          ...video, id: videoVersionId(input.topicId, assetId), draftId: copy.draftId,
          parentAssetId: previous.assetId, createdAt: Date.now(), hasAudio: true, narration,
          scriptHash: current.scriptHash, storyboard: current.storyboard, shotEvidence: current.shotEvidence,
          shotSources: previous.shotHashes?.map(() => ({ reusedFromAssetId: video.rawShotAssetId })),
        }
        await saveEditorialVideoFiles({ topicId: input.topicId, video, version, previous, current, renderedPath, newNarrationPath })
      })
    } finally {
      await rm(scratch, { recursive: true, force: true })
    }
  })
}

export async function requireVerifiedEditorialVideo(input: EditorialCopyReference, assetId?: string) {
  const copy = await requireEditorialVersion(input)
  const target = assetId ?? copy.videoAssetId
  if (input.platform !== 'douyin' || !target) throw new Error('当前成稿没有可用视频')
  const video = target === copy.videoAssetId
    ? await getNewMediaRecord<EditorialVideoRecord>('editorial-video', copy.draftId)
    : await getEditorialVideoVersion(input.topicId, target)
  if (video?.assetId !== target) throw new Error('这段成片不属于当前选题')
  const path = editorialVideoPath(target)
  if (await fileDigest(path).catch(() => undefined) !== video.sha256) throw new Error('视频文件缺失、已修改或损坏')
  return { path, video }
}

export async function requireEditorialVideoPath(input: EditorialCopyReference, assetId?: string): Promise<string> {
  return (await requireVerifiedEditorialVideo(input, assetId)).path
}

export async function getEditorialAssetUrl(input: EditorialCopyReference, assetId: string): Promise<string> {
  const copy = await requireEditorialVersion(input)
  if (assetId === copy.videoAssetId || copy.videoVersions?.some(version => version.assetId === assetId)) {
    return registerPromaFilePath(await requireEditorialVideoPath(input, assetId))
  }
  if (assetId !== copy.coverAssetId && !copy.illustrationAssetIds.includes(assetId)) throw new Error('这张图片不属于当前成稿')
  const { png } = await readDirectorDesign(assetId)
  return 'data:image/png;base64,' + png.toString('base64')
}
