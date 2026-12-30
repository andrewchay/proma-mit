import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { EditorialCopyReference, OwnerMessageFileInput } from '@gravitas/shared'
import type { CreativeVideoPipelineOptions } from '../marketing/creative-video-service'
import { buildElectronMock } from '../testing/electron-mock'
import { composeVideo } from '../marketing/video/video-composition-service'

const rasterizer = Bun.which('rsvg-convert')
mock.module('electron', () => buildElectronMock())
mock.module('./director-design-renderer', () => ({
  DIRECTOR_DESIGN_WIDTH: 1080,
  DIRECTOR_DESIGN_HEIGHT: 1440,
  validateDirectorSvg: () => {},
  renderDirectorSvg: async (svg: string) => rasterizer
    ? execFileSync(rasterizer, [], { input: svg, timeout: 5000 })
    : Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64'),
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
        '-v', 'error', '-f', 'lavfi', '-i', 'color=c=' + color + ':s=180x320:r=30:d=' + (shot.visualDescription === '短片夹具' ? 5 : shot.duration),
        '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=' + shot.duration,
        '-c:v', 'libx264', '-c:a', 'aac', path,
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
const { closeNewMediaDb, putNewMediaRecord, deleteNewMediaRecord } = await import('./new-media-sqlite-store')
const { decideEditorialVideoOwnerReview, getEditorialVideoOwnerReviews, prepareEditorialVideoOwnerReview } = await import('./editorial-video-owner-review')
const projectStore = await import('../project-sqlite-store')
const ownerManagement = await import('../project-owner-management-store')
const { saveProjectOwnerGoalDraft } = await import('../project-owner-goal-service')
const { prepareOwnerMessageFiles, readOwnerMessageFileOriginal, withOwnerImportedFiles } = await import('../project-owner-message-files')
const { fileDigest, editorialNarrationPath, getEditorialVideoVersion, VIDEO_VERSION_KIND, videoVersionId } = await import('./editorial-video-versions')

const originalConfig = process.env.PROMA_TEST_CONFIG_DIR
let temporaryRoot: string
beforeAll(async () => {
  temporaryRoot = mkdtempSync(join(tmpdir(), 'gravitas-video-history-'))
  const configDir = join(temporaryRoot, '配置 路径')
  await mkdir(configDir)
  process.env.PROMA_TEST_CONFIG_DIR = configDir
  await projectStore.initProjectDb()
})
afterAll(() => {
  projectStore.closeProjectDb()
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


function projectWithOwner() {
  const { id } = projectStore.createProject({ title: '成片验收夹具', description: '' })
  ownerManagement.recordOwnerManagementGoal(saveProjectOwnerGoalDraft(id, 0, { objective: '审阅成片' }))
  const manager = ownerManagement.getOwnerManager(id)!
  return { projectId: id, conversationId: manager.conversationId }
}

async function sendOwnerReview(project: ReturnType<typeof projectWithOwner>, file: OwnerMessageFileInput) {
  const message = await withOwnerImportedFiles(project.conversationId, { raw: [file] }, files => ({
    result: ownerManagement.appendOwnerManagementMessage({
      projectId: project.projectId, eventId: randomUUID(), role: 'user', kind: 'conversation', content: '审阅这个成片版本', ...files,
    }),
    retained: true,
  }))
  return { projectId: project.projectId, messageId: message.id }
}

const testWithVideoTools = Bun.which('ffmpeg') && Bun.which('ffprobe') ? test : test.skip
testWithVideoTools('单镜重做归档旧版、保留其余镜头和音轨，重开库后按选题读取并校验摘要', async () => {
  const topic = await fixture('历史成片')
  const project = projectWithOwner()
  const otherProject = projectWithOwner()
  const { projectId } = project
  const firstId = await generateEditorialVideo((await current(topic.id)).reference, 'seedance')
  const first = await current(topic.id)
  expect(first.copy.videoAssetId).toBe(firstId)
  const firstPath = await requireEditorialVideoPath(first.reference)
  const firstManifest = await getEditorialVideoVersion(topic.id, firstId)
  expect(firstManifest?.hasAudio).toBe(true)

  // 模拟升级前数据库，仅保留旧的当前成片记录。
  await deleteNewMediaRecord(VIDEO_VERSION_KIND, videoVersionId(topic.id, firstId))
  const initialPacket = await prepareEditorialVideoOwnerReview(first.reference, firstId, projectId)
  const request = { assetId: firstId, verdict: 'approved' as const, note: '首版验收通过' }
  await expect(decideEditorialVideoOwnerReview({ ...request, projectId, messageId: 'unsent' })).rejects.toThrow('原始审阅附件')
  const forwarded = await sendOwnerReview(otherProject, initialPacket)
  expect(await getEditorialVideoOwnerReviews(forwarded)).toEqual([])
  await expect(decideEditorialVideoOwnerReview({ ...forwarded, ...request })).rejects.toThrow('原始审阅附件')
  const firstMessage = await sendOwnerReview(project, initialPacket)
  const firstDecision = { ...firstMessage, ...request }
  expect(await getEditorialVideoOwnerReviews(firstMessage)).toEqual([expect.objectContaining({ assetId: firstId, current: true, decided: false })])
  const attempts = await Promise.all([decideEditorialVideoOwnerReview(firstDecision), decideEditorialVideoOwnerReview(firstDecision)])
  const approved = attempts[0]
  expect(attempts[1]).toEqual(approved)
  expect(approved).toMatchObject({ ...firstDecision, topicId: topic.id, sha256: firstManifest?.sha256 })
  await expect(decideEditorialVideoOwnerReview({ ...firstDecision, verdict: 'changes-requested' })).rejects.toThrow('已有正式结论')
  expect((await current(topic.id)).copy.videoOwnerAcceptance).toMatchObject(approved)

  await generateEditorialVideo(first.reference, 'seedance', { index: 0, visual: '重做', subtitle: '修订版' })
  expect(generations.slice(-2)).toEqual([['第一个镜头', '第二个镜头'], ['重做']])
  expect(seedanceJobs.at(-1)).toMatchObject({ draftId: first.copy.draftId, fingerprint: first.reference.fingerprint })
  expect(seedanceJobs.at(-2)?.operation).not.toBe(seedanceJobs.at(-1)?.operation)

  closeNewMediaDb()
  projectStore.closeProjectDb()
  await projectStore.initProjectDb()
  const second = await current(topic.id)
  const secondId = second.copy.videoAssetId!
  expect(secondId).not.toBe(firstId)
  expect(second.copy.videoOwnerAcceptance).toBeUndefined()
  expect(second.copy.videoVersions?.find(version => version.assetId === firstId)?.ownerAcceptance).toMatchObject(approved)
  expect(await getEditorialVideoOwnerReviews(firstMessage)).toEqual([expect.objectContaining({ current: false, acceptance: expect.objectContaining(approved) })])
  await expect(decideEditorialVideoOwnerReview(firstDecision)).rejects.toThrow('重新验收')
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
  const historicalReview = await prepareEditorialVideoOwnerReview(second.reference, firstId, projectId)
  const historicalFacts = Buffer.from(historicalReview.data, 'base64').toString('utf8')
  expect(historicalReview.filename).toBe('视频审阅-' + firstId + '.md')
  expect(historicalFacts).toContain(firstManifest.sha256)
  expect(historicalFacts).not.toContain(manifest.sha256)

  const review = await prepareEditorialVideoOwnerReview(second.reference, secondId, projectId)
  const forgedReview = { filename: review.filename, data: Buffer.from('同名但不同内容').toString('base64') }
  const forgedMessage = await sendOwnerReview(project, forgedReview)
  expect(await getEditorialVideoOwnerReviews(forgedMessage)).toEqual([])
  await expect(decideEditorialVideoOwnerReview({ ...firstMessage, ...request, assetId: secondId })).rejects.toThrow('原始审阅附件')
  const secondMessage = await sendOwnerReview(project, review)
  const secondDecision = { ...secondMessage, assetId: secondId, verdict: 'approved' as const }
  const changed = { ...manifest, revisedShotIndex: 1 }
  await putNewMediaRecord(VIDEO_VERSION_KIND, changed)
  await expect(decideEditorialVideoOwnerReview(secondDecision)).rejects.toThrow('镜头证据已变化')
  await putNewMediaRecord(VIDEO_VERSION_KIND, manifest)
  await expect(decideEditorialVideoOwnerReview({ ...secondDecision, verdict: 'changes-requested' })).rejects.toThrow('填写需要返工')
  const approvedPath = await requireEditorialVideoPath(second.reference)
  const unchangedBytes = await readFile(approvedPath)
  await appendFile(approvedPath, '改动')
  await expect(decideEditorialVideoOwnerReview(secondDecision)).rejects.toThrow('已修改或损坏')
  expect((await current(topic.id)).copy.videoOwnerAcceptance).toBeUndefined()
  await writeFile(approvedPath, unchangedBytes)
  expect(await decideEditorialVideoOwnerReview(secondDecision)).toMatchObject({ ...secondDecision, sha256: manifest.sha256 })
  expect((await current(topic.id)).copy.videoOwnerAcceptance?.messageId).toBe(secondMessage.messageId)
  await putNewMediaRecord(VIDEO_VERSION_KIND, changed)
  expect((await current(topic.id)).copy.videoOwnerAcceptance).toBeUndefined()
  await putNewMediaRecord(VIDEO_VERSION_KIND, manifest)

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
  await expect(prepareEditorialVideoOwnerReview((await current(another.id)).reference, firstId, projectId)).rejects.toThrow('不属于当前选题')
  await expect(prepareEditorialVideoOwnerReview(first.reference, firstId, projectId)).rejects.toThrow('成稿版本已更新')
  await expect(requireEditorialVideoPath(first.reference)).rejects.toThrow('成稿版本已更新')
  await appendFile(firstPath, '变更')
  await expect(requireEditorialVideoPath(second.reference, firstId)).rejects.toThrow('已修改或损坏')
  await expect(prepareEditorialVideoOwnerReview(second.reference, firstId, projectId)).rejects.toThrow('已修改或损坏')
  const secondPath = await requireEditorialVideoPath(second.reference)
  await appendFile(secondPath.replace(/\.mp4$/, '-shot-2.mp4'), '变更')
  await expect(prepareEditorialVideoOwnerReview(second.reference, secondId, projectId)).rejects.toThrow('镜头 2 原片')
  expect((await current(topic.id)).copy.videoOwnerAcceptance).toBeUndefined()
  expect((await current(topic.id)).copy.videoVersions?.find(v => v.assetId === secondId)?.ownerAcceptance).toBeDefined()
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
  const long = join(temporaryRoot, '超长配音.wav')
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=600:duration=25', long])
  await expect(replaceEditorialVideoNarration(base.reference, long)).rejects.toThrow('配音超过画面时长')
  expect((await current(topic.id)).copy.videoAssetId).toBe(previous?.assetId)
  await replaceEditorialVideoNarration(base.reference, audio)
  await expect(replaceEditorialVideoNarration(base.reference, audio)).rejects.toThrow('成稿版本已更新')
  const named = await current(topic.id)
  const version = await getEditorialVideoVersion(topic.id, named.copy.videoAssetId!)
  const narration = version?.narration
  if (!version || !narration) throw new Error('缺少配音来源')
  const project = projectWithOwner()
  const packet = await prepareEditorialVideoOwnerReview(named.reference, version.assetId, project.projectId)
  const message = await sendOwnerReview(project, packet)
  const request = { ...message, assetId: version.assetId, verdict: 'changes-requested' as const, note: '调整首镜字幕' }
  const voicePath = editorialNarrationPath(narration)
  const originalVoice = await readFile(voicePath)
  await appendFile(voicePath, '改动')
  await expect(decideEditorialVideoOwnerReview(request)).rejects.toThrow('配音原件')
  expect((await getEditorialVideoOwnerReviews(message))[0]?.current).toBe(false)
  await writeFile(voicePath, originalVoice)
  expect(await decideEditorialVideoOwnerReview(request)).toMatchObject({ ...request, sha256: version.sha256 })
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
  expect(revised.copy.videoOwnerAcceptance).toBeUndefined()
  expect(revised.copy.videoVersions?.find(item => item.assetId === version.assetId)?.ownerAcceptance).toMatchObject(request)
  expect(revisedManifest?.shotHashes?.[1]).toEqual(previous?.shotHashes?.[1])
  expect(revisedManifest?.narration).toEqual(narration)
  expect(await fileDigest(editorialNarrationPath(narration))).toBe(narration.sha256)
  expect(await requireEditorialVideoPath(revised.reference, version?.assetId)).toBe(dubbedPath)
  await appendFile(editorialNarrationPath(narration), '篡改配音')
  const requestsBeforeTamper = generations.length
  await expect(generateEditorialVideo(revised.reference, 'seedance', { index: 0 })).rejects.toThrow('来源素材已修改或损坏')
  expect(generations).toHaveLength(requestsBeforeTamper)
}, 60_000)

testWithVideoTools('Given 三份资料 When 合成 30 秒成片并重做第二镜 Then 其余原片摘要稳定且 Owner 只验收所选版本', async () => {
  const { createEvidenceStoryboard } = await import('./editorial-evidence')
  const { getVideoInfo } = await import('../marketing/video/video-composition-service')
  const rows = [1, 2, 3].map(i => ({
    snapshot: {
      sourceId: 'source-' + i, snapshotId: 'snapshot-' + i, version: 'v' + i,
      capturedAt: Date.now(), missingReasons: [], coverage: 'complete' as const, contentDigest: 'a'.repeat(64),
    },
    label: '资料' + i, location: '第 2 行', text: '第' + i + '季收入 ' + i + '万元，其他原文',
  }))
  const shots = rows.map((row, i) => ({
    seconds: 10, subtitle: row.text.split('，')[0]!, visual: '画面' + i, citation: i + 1,
  }))
  const before = generations.length
  const topic = await createEvidenceStoryboard({ title: '三镜对照', comparisonId: 'test', shots }, rows, { workspaceId: 'workspace-a' }, () => {})
  const initial = await current(topic.id)
  expect((await getEditorialTopicView(topic.id)).topic.brief).toBe(shots.map(shot => shot.subtitle).join('\n'))
  expect(generations).toHaveLength(before)
  expect(initial.copy.shotEvidence?.map(e => e.timeRange)).toEqual(['0-10s', '10-20s', '20-30s'])
  expect(JSON.stringify(initial.copy)).not.toContain('其他原文')
  const firstId = await generateEditorialVideo(initial.reference, 'seedance')
  const first = await current(topic.id)
  const { findVideoImpacts } = await import('./editorial-evidence')
  const newFile = {
    label: '资料2', kind: 'file' as const, snapshot: { ...rows[1]!.snapshot, version: 'v3' },
    rows: [{ location: '第 2 行', text: '第2季收入 2万元，图示已更正' }],
  }
  // Q25 同一份资料换版，报告两段需重核，视频只返工命中的画面，事实字幕保持原引用。
  const { knowledgeVersionChanges } = await import('../project-owner-knowledge-impact')
  const { assertVideoBase } = await import('./editorial-video-versions')
  const previous = rows[1]!.snapshot
  const references = ['month', 'summary'].map(stepKey => ({
    stepKey, sourceId: previous.sourceId, documentId: previous.snapshotId, contentHash: previous.version,
  }))
  const affected = knowledgeVersionChanges(references, [], receipt =>
    receipt.sourceId === newFile.snapshot.sourceId ? newFile.snapshot.version : receipt.contentHash)
  expect([...affected.keys()].sort()).toEqual(['month', 'summary'])
  const impacts = await findVideoImpacts(newFile, { workspaceId: 'workspace-a' })
  expect(impacts).toEqual([{ title: topic.title, assetId: firstId, shots: [{ index: 1, state: 'changed' }] }])
  expect(await findVideoImpacts(newFile, { workspaceId: 'workspace-b' })).toEqual([])
  const unchanged = { ...newFile, rows: [{ location: rows[1]!.location, text: rows[1]!.text }] }
  expect(await findVideoImpacts(unchanged, { workspaceId: 'workspace-a' })).toEqual([])
  expect((await findVideoImpacts({ ...newFile, rows: [] }, { workspaceId: 'workspace-a' }))[0]?.shots[0]?.state).toBe('unresolved')
  const original = await getEditorialVideoVersion(topic.id, firstId)
  expect(original?.shotHashes).toHaveLength(3)
  const project = projectWithOwner()
  const { projectId } = project
  const packet = await prepareEditorialVideoOwnerReview(first.reference, firstId, projectId)
  expect(Buffer.from(packet.data, 'base64').toString()).toContain('镜头 2（10-20s）来源记录')
  const handoff = await sendOwnerReview(project, packet)
  await decideEditorialVideoOwnerReview({ ...handoff, assetId: firstId, verdict: 'approved', note: '通过' })
  await expect(generateEditorialVideo(first.reference, 'seedance', { index: 1, subtitle: '虚构收入' })).rejects.toThrow('事实字幕')
  const index = impacts[0]!.shots[0]!.index
  await assertVideoBase(original!.draftId, original)
  const secondId = await generateEditorialVideo(first.reference, 'seedance', { index, visual: '重做' })
  // 模拟旧任务迟到，执行与生产保存事务相同的版本检查。
  await expect(assertVideoBase(original!.draftId, original)).rejects.toThrow('迟到结果')
  const next = await current(topic.id)
  expect(next.copy.videoOwnerAcceptance).toBeUndefined()
  const revisedPacket = await prepareEditorialVideoOwnerReview(next.reference, secondId, projectId)
  const nextMessage = await sendOwnerReview(project, revisedPacket)
  await decideEditorialVideoOwnerReview({ ...nextMessage, assetId: secondId, verdict: 'approved', note: '已复核第二镜' })
  expect((await current(topic.id)).copy.videoOwnerAcceptance?.assetId).toBe(secondId)
  const revised = await getEditorialVideoVersion(topic.id, secondId)
  expect(revised?.shotEvidence).toEqual(original?.shotEvidence)
  expect(revised?.shotHashes?.map((hash, i) => hash === original!.shotHashes![i])).toEqual([true, false, true])
  expect(generations.slice(before)).toEqual([['画面0', '画面1', '画面2'], ['重做']])
  await expect(generateEditorialVideo(first.reference, 'seedance', { index: 1, visual: '旧版' })).rejects.toThrow()
  for (const assetId of [firstId, secondId]) {
    const info = await getVideoInfo(await requireEditorialVideoPath(next.reference, assetId))
    expect(Math.abs(info.duration - 30)).toBeLessThan(0.5)
    if (rasterizer) {
      for (const at of [5, 15, 25]) {
        const frame = execFileSync('ffmpeg', [
          '-v', 'error', '-ss', String(at), '-i', await requireEditorialVideoPath(next.reference, assetId),
          '-frames:v', '1', '-vf', 'crop=1080:72:0:1608,format=gray', '-f', 'rawvideo', '-',
        ], { timeout: 5000 })
        expect(frame.filter(pixel => pixel > 200).length).toBeGreaterThan(100)
      }
    }
  }
}, 120_000)

testWithVideoTools('Given 10 秒证据镜头 When 画面只有 5 秒而音频仍有 10 秒 Then 拒绝失配且不登记成片', async () => {
  const { createEvidenceStoryboard } = await import('./editorial-evidence')
  const topic = await createEvidenceStoryboard({
    title: '时长冲突', comparisonId: 'check',
    shots: [{ seconds: 10, visual: '短片夹具', subtitle: '收入', citation: 1 }],
  }, [{
    snapshot: { sourceId: 'file', snapshotId: 'id', version: 'v1', capturedAt: Date.now(), missingReasons: [], coverage: 'complete', contentDigest: 'b'.repeat(64) },
    label: '保密文件名', location: '第 1 行', text: '收入',
  }], { workspaceId: 'workspace-a' }, () => {})
  await expect(generateEditorialVideo((await current(topic.id)).reference, 'seedance')).rejects.toThrow('画面时长')
  expect((await current(topic.id)).copy.videoAssetId).toBeUndefined()
}, 30_000)
