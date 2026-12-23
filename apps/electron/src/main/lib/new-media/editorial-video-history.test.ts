import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { appendFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { EditorialCopyReference } from '@gravitas/shared'
import type { CreativeVideoPipelineOptions } from '../marketing/creative-video-service'
import { buildElectronMock } from '../testing/electron-mock'
import { composeVideo } from '../marketing/video/video-composition-service'

mock.module('electron', () => buildElectronMock())
mock.module('./director-design-renderer', () => ({
  DIRECTOR_DESIGN_WIDTH: 1080,
  DIRECTOR_DESIGN_HEIGHT: 1440,
  validateDirectorSvg: () => {},
  renderDirectorSvg: async () => Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64'),
}))

const generations: string[][] = []
const seedanceJobs: CreativeVideoPipelineOptions['editorialSeedanceJob'][] = []
mock.module('../marketing/creative-video-service', () => ({
  resolveFrameGeneratorConfig: () => undefined,
  runCreativeVideoPipeline: async ({ assetsRoot, storyboard, editorialSeedanceJob }: CreativeVideoPipelineOptions) => {
    seedanceJobs.push(editorialSeedanceJob)
    generations.push(storyboard.shots.map(shot => shot.visualDescription))
    const rawVideoPaths = storyboard.shots.map((shot, index) => {
      const path = join(assetsRoot, "镜头 '原片' " + index + '.mp4')
      const color = shot.visualDescription === '重做' ? 'green' : shot.shotId === '1' ? 'blue' : 'red'
      execFileSync('ffmpeg', [
        '-v', 'error', '-f', 'lavfi', '-i', 'color=c=' + color + ':s=180x320:r=30:d=5',
        '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=5',
        '-c:v', 'libx264', '-c:a', 'aac', '-shortest', path,
      ], { timeout: 20000, stdio: 'pipe' })
      return path
    })
    const finalVideoPath = join(assetsRoot, '拼接 成片.mp4')
    const result = await composeVideo({ inputVideos: rawVideoPaths, outputPath: finalVideoPath })
    if (!result.success) throw new Error(result.error)
    return { success: true, rawVideoPaths, finalVideoPath, shots: [] }
  },
}))

const { createEditorialTopic, getEditorialTopicView } = await import('./editorial-topics')
const { generateEditorialVideo, saveEditorialStoryboard, requireEditorialVideoPath, replaceEditorialVideoNarration } = await import('./editorial-media')
const { saveDouyinDraft } = await import('./douyin-operations')
const { closeNewMediaDb, deleteNewMediaRecord } = await import('./new-media-sqlite-store')
const { editorialNarrationPath } = await import('./editorial-narration')
const { prepareEditorialVideoOwnerReview } = await import('./editorial-video-owner-review')
const { prepareOwnerMessageFiles, readOwnerMessageFileOriginal } = await import('../project-owner-message-files')
const { fileDigest, getEditorialVideoVersion, VIDEO_VERSION_KIND, videoVersionId } = await import('./editorial-video-versions')

const originalConfig = process.env.PROMA_TEST_CONFIG_DIR
let temporaryRoot: string
beforeAll(async () => {
  temporaryRoot = mkdtempSync(join(tmpdir(), 'gravitas-video-history-'))
  const configDir = join(temporaryRoot, '配置 路径')
  await mkdir(configDir)
  process.env.PROMA_TEST_CONFIG_DIR = configDir
})
afterAll(() => {
  closeNewMediaDb()
  if (originalConfig === undefined) delete process.env.PROMA_TEST_CONFIG_DIR
  else process.env.PROMA_TEST_CONFIG_DIR = originalConfig
  rmSync(temporaryRoot, { recursive: true, force: true })
})

async function fixture(title: string) {
  const topic = await createEditorialTopic({ title, brief: '使用合成素材测试' })
  const draft = await saveDouyinDraft({ title, caption: '说明', script: '说明脚本', hashtags: [] }, { planId: topic.planIds.douyin, beforeWrite: () => {} })
  await saveEditorialStoryboard(topic.id, draft.id, [
    { seconds: 5, visual: '第一个镜头', subtitle: '第一幕' },
    { seconds: 5, visual: '第二个镜头', subtitle: '第二幕' },
  ], () => {})
  return topic
}
async function current(topicId: string) {
  const copy = (await getEditorialTopicView(topicId)).copies.find(item => item.platform === 'douyin')
  if (!copy?.fingerprint) throw new Error('缺少当前版本')
  const reference: EditorialCopyReference = { topicId, platform: 'douyin', fingerprint: copy.fingerprint }
  return { copy, reference }
}


const testWithVideoTools = Bun.which('ffmpeg') && Bun.which('ffprobe') ? test : test.skip
testWithVideoTools('单镜重做归档旧版、保留其余镜头和音轨，重开库后按选题读取并校验摘要', async () => {
  const topic = await fixture('历史成片')
  const firstId = await generateEditorialVideo((await current(topic.id)).reference, 'seedance')
  const first = await current(topic.id)
  expect(first.copy.videoAssetId).toBe(firstId)
  const firstPath = await requireEditorialVideoPath(first.reference)
  const firstManifest = await getEditorialVideoVersion(topic.id, firstId)
  expect(firstManifest?.hasAudio).toBe(true)

  // 模拟升级前数据库，仅保留旧的当前成片记录。
  await deleteNewMediaRecord(VIDEO_VERSION_KIND, videoVersionId(topic.id, firstId))
  await generateEditorialVideo(first.reference, 'seedance', { index: 0, visual: '重做', subtitle: '修订版' })
  expect(generations.slice(-2)).toEqual([['第一个镜头', '第二个镜头'], ['重做']])
  expect(seedanceJobs.at(-1)).toMatchObject({ draftId: first.copy.draftId, fingerprint: first.reference.fingerprint })
  expect(seedanceJobs.at(-2)?.operation).not.toBe(seedanceJobs.at(-1)?.operation)

  closeNewMediaDb()
  const second = await current(topic.id)
  const secondId = second.copy.videoAssetId!
  expect(secondId).not.toBe(firstId)
  expect(second.copy.videoVersions?.map(version => version.assetId)).toContain(firstId)
  const manifest = await getEditorialVideoVersion(topic.id, secondId)
  expect(manifest).toMatchObject({ parentAssetId: firstId, revisedShotIndex: 0, hasAudio: true, shotSources: [
    { engine: 'seedance' }, { reusedFromAssetId: firstId },
  ] })
  if (!manifest?.shotHashes || !firstManifest?.shotHashes) throw new Error('缺少镜头摘要')
  expect(manifest.shotHashes[0]).not.toEqual(firstManifest.shotHashes[0])
  expect(manifest.shotHashes[1]).toEqual(firstManifest.shotHashes[1])
  expect(manifest.storyboard?.shots.map(shot => shot.visualDescription)).toEqual(['重做', '第二个镜头'])
  const archived = await getEditorialVideoVersion(topic.id, firstId)
  expect(archived?.storyboard?.shots.map(shot => shot.visualDescription)).toEqual(['第一个镜头', '第二个镜头'])
  expect(await requireEditorialVideoPath(second.reference, firstId)).toBe(firstPath)
  expect(await fileDigest(firstPath)).toBe(firstManifest?.sha256)
  const historicalReview = await prepareEditorialVideoOwnerReview(second.reference, firstId)
  const historicalFacts = Buffer.from(historicalReview.data, 'base64').toString('utf8')
  expect(historicalReview.filename).toBe('视频审阅-' + firstId + '.md')
  expect(historicalFacts).toContain(firstManifest.sha256)
  expect(historicalFacts).not.toContain(manifest.sha256)

  const review = await prepareEditorialVideoOwnerReview(second.reference, secondId)
  const [ownerFile] = await prepareOwnerMessageFiles('owner-review-fixture', undefined, [review], [])
  if (!ownerFile) throw new Error('Owner 未读到审阅附件')
  const revisedFacts = readOwnerMessageFileOriginal(ownerFile).toString('utf8')
  expect(ownerFile).toMatchObject({ filename: review.filename, complete: true })
  expect(ownerFile.excerpts).toContainEqual(expect.objectContaining({ text: '- 成片 SHA-256：`' + manifest.sha256 + '`' }))
  expect(revisedFacts).toContain('成片 SHA-256：`' + manifest.sha256 + '`')
  expect(revisedFacts).toContain('画幅：1080x1920')
  expect(revisedFacts).toContain('音轨：有')
  expect(revisedFacts).toContain('时长：')
  expect(revisedFacts).toContain('返工镜头：1')
  expect(revisedFacts).toContain('| 1 | `' + manifest.shotHashes[0] + '` | 与上一版不同 |')
  expect(revisedFacts).toContain('| 2 | `' + manifest.shotHashes[1] + '` | 与上一版相同 |')
  expect(revisedFacts).not.toContain('第二个镜头')
  expect(revisedFacts).not.toContain(temporaryRoot)
  expect(revisedFacts).toContain('需人工预览')

  const another = await fixture('其他选题')
  await expect(requireEditorialVideoPath((await current(another.id)).reference, firstId)).rejects.toThrow('不属于当前选题')
  await expect(prepareEditorialVideoOwnerReview((await current(another.id)).reference, firstId)).rejects.toThrow('不属于当前选题')
  await expect(prepareEditorialVideoOwnerReview(first.reference, firstId)).rejects.toThrow('成稿版本已更新')
  await expect(requireEditorialVideoPath(first.reference)).rejects.toThrow('成稿版本已更新')
  await appendFile(firstPath, '变更')
  await expect(requireEditorialVideoPath(second.reference, firstId)).rejects.toThrow('已修改或损坏')
  await expect(prepareEditorialVideoOwnerReview(second.reference, firstId)).rejects.toThrow('已修改或损坏')
  const secondPath = await requireEditorialVideoPath(second.reference)
  await appendFile(secondPath.replace(/\.mp4$/, '-shot-2.mp4'), '变更')
  const requestsBeforeTamper = generations.length
  await expect(generateEditorialVideo(second.reference, 'seedance', { index: 0 })).rejects.toThrow('原镜头素材已修改')
  expect(generations).toHaveLength(requestsBeforeTamper)
  expect((await current(topic.id)).copy.videoAssetId).toBe(secondId)
}, 60_000)

testWithVideoTools('本地配音保留原画面、生成新版本并在单镜重做和重开库后沿用', async () => {
  const topic = await fixture('本地配音')
  await generateEditorialVideo((await current(topic.id)).reference, 'seedance')
  const base = await current(topic.id)
  const previous = await getEditorialVideoVersion(topic.id, base.copy.videoAssetId!)
  const oldPath = await requireEditorialVideoPath(base.reference)
  const audio = join(temporaryRoot, '测试配音.wav')
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=880:duration=3', audio])

  await expect(replaceEditorialVideoNarration(base.reference, oldPath)).rejects.toThrow('请选择')
  expect((await current(topic.id)).copy.videoAssetId).toBe(previous?.assetId)
  await replaceEditorialVideoNarration(base.reference, audio)
  await expect(replaceEditorialVideoNarration(base.reference, audio)).rejects.toThrow('成稿版本已更新')
  const named = await current(topic.id)
  const version = await getEditorialVideoVersion(topic.id, named.copy.videoAssetId!)
  const narration = version?.narration
  if (!narration) throw new Error('缺少配音来源')
  expect(version).toMatchObject({ parentAssetId: previous?.assetId, rawShotAssetId: previous?.assetId, hasAudio: true })
  expect(narration.sha256).toBe(await fileDigest(audio))
  expect(named.copy.videoVersions).toContainEqual(expect.objectContaining({ assetId: version?.assetId, hasNarration: true }))
  expect(await requireEditorialVideoPath(named.reference, previous?.assetId)).toBe(oldPath)
  const dubbedPath = await requireEditorialVideoPath(named.reference)
  const streamDigest = (path: string, stream: 'v' | 'a') => execFileSync('ffmpeg', [
    '-v', 'error', '-i', path, '-map', '0:' + stream + ':0', '-c', 'copy', '-f', 'hash', '-',
  ], { encoding: 'utf8' })
  expect(streamDigest(dubbedPath, 'v')).toBe(streamDigest(oldPath, 'v'))
  expect(streamDigest(dubbedPath, 'a')).not.toBe(streamDigest(oldPath, 'a'))
  await Bun.write(audio, '原文件已更改')
  closeNewMediaDb()
  const restored = await current(topic.id)
  await generateEditorialVideo(restored.reference, 'seedance', { index: 0, visual: '重做' })
  const revised = await current(topic.id)
  const revisedManifest = await getEditorialVideoVersion(topic.id, revised.copy.videoAssetId!)
  expect(revisedManifest?.shotHashes?.[1]).toEqual(previous?.shotHashes?.[1])
  expect(revisedManifest?.narration).toEqual(narration)
  expect(await fileDigest(editorialNarrationPath(narration))).toBe(narration.sha256)
  expect(await requireEditorialVideoPath(revised.reference, version?.assetId)).toBe(dubbedPath)
  await appendFile(editorialNarrationPath(narration), '篡改配音')
  const requestsBeforeTamper = generations.length
  await expect(generateEditorialVideo(revised.reference, 'seedance', { index: 0 })).rejects.toThrow('来源素材已修改或损坏')
  expect(generations).toHaveLength(requestsBeforeTamper)
}, 60_000)
