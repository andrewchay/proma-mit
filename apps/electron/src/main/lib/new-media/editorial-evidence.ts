import { randomUUID } from 'node:crypto'
import type { EditorialShotEvidence, NewMediaContentDraft, Snapshot, WorkbenchReading, WorkbenchScope, WorkbenchStoryboardInput, WorkbenchVideoImpact } from '@gravitas/shared'
import { parseStoryboard } from './editorial-storyboard'
import { editorialHash, prepareEditorialTopic, type EditorialStoryboardRecord } from './editorial-topics'
import { requireRichText } from './new-media-ipc-validation'
import { VIDEO_VERSION_KIND, type EditorialVideoVersionRecord } from './editorial-video-versions'
import { listNewMediaRecords, putNewMediaRecords } from './new-media-sqlite-store'

interface EvidenceRow { snapshot: Snapshot; label: string; location: string; text: string }

/** 不触发总监、模型或发布。简报、草稿、原文出处与分镜同时保存，避免撤权留下半份选题。 */
export async function createEvidenceStoryboard(
  input: WorkbenchStoryboardInput, rows: EvidenceRow[], scope: WorkbenchScope, check: () => void,
  transfer?: {id:string; roomId:string; artifactId:string; version:number; evidenceRefs:string[]},
) {
  const title = requireRichText(input.title, '选题', 200)
  if (!Array.isArray(input.shots) || input.shots.length < 1 || input.shots.length > 3) throw new Error('请选择 1 至 3 个镜头')
  const storyboard = parseStoryboard(input.shots.map(shot => ({
    visual: shot.visual, subtitle: shot.subtitle, seconds: shot.seconds,
  })))
  const shotEvidence = storyboard.shots.map((shot, i): EditorialShotEvidence => {
    const citation = input.shots[i]!.citation
    const row = rows[citation - 1]
    if (!Number.isSafeInteger(citation) || !row) throw new Error('镜头引用不在本次对照中')
    const quote = shot.subtitle
    if (!quote || !row.text.includes(quote)) throw new Error('镜头 ' + (i + 1) + ' 的字幕必须是所选原文的连续片段')
    const { sourceId, snapshotId, version, capturedAt, missingReasons } = row.snapshot
    const evidence = {
      sourceId: scopedSource(scope, sourceId), snapshotId, version, capturedAt, missingReasons, label: row.label, location: row.location,
      quote, rowDigest: editorialHash(row.text), timeRange: shot.timeRange,
    }
    shot.evidenceDigest = editorialHash(evidence)
    return evidence
  })
  // 简报会进入封面和配图提示。文件名、坐标及摘要只保存在本机版本记录。
  const body = shotEvidence.map(item => item.quote).join('\n')
  const { topic, records } = prepareEditorialTopic({ title, brief: body, autoProduce: false })
  const script = storyboard.shots.map(shot => [shot.timeRange, shot.visualDescription, shot.subtitle].join('\n')).join('\n\n')
  const draft: NewMediaContentDraft = {
    id: randomUUID(), directorPlanId: topic.planIds.douyin, createdAt: topic.createdAt,
    sourceText: body, platformCopies: { douyin: { title, body, hashtags: [] } }, douyinScript: script,
  }
  const record: EditorialStoryboardRecord = { id: draft.id, scriptHash: editorialHash(script), storyboard, shotEvidence }
  // 与分镜同事务留存回执。协同记录写入中断后只按 ID 对账，不再次建稿。
  const receipt=transfer ? [{kind:'workspace-storyboard-receipt',value:{...transfer,topicId:topic.id,draftId:draft.id}}] : []
  await putNewMediaRecords([...records, { kind: 'content-draft', value: draft }, { kind: 'editorial-storyboard', value: record },...receipt], check)
  return { id: topic.id, title }
}

function scopedSource(scope: WorkbenchScope, sourceId: string) {
  return editorialHash([scope.workspaceId, scope.projectId, scope.accountRef, sourceId])
}

/** 用户主动与本机已归档的版本对照。只读定位，不把新内容当成已批准的重做指令。 */
export async function findVideoImpacts(file: WorkbenchReading, scope: WorkbenchScope): Promise<WorkbenchVideoImpact[]> {
  if (file.kind !== 'file' && file.kind !== 'webpage') throw new Error('仅支持文件和网页版本核对')
  const source = scopedSource(scope, file.snapshot.sourceId)
  const positions = new Map(file.rows.map(row => [row.location, row.text]))
  const versions = await listNewMediaRecords<EditorialVideoVersionRecord>(VIDEO_VERSION_KIND)
  const titles = new Map((await listNewMediaRecords<NewMediaContentDraft>('content-draft')).map(draft =>
    [draft.id, draft.platformCopies.douyin?.title]))
  const impacts: WorkbenchVideoImpact[] = []
  for (const version of versions) {
    const shots: WorkbenchVideoImpact['shots'] = []
    version.shotEvidence?.forEach((item, index) => {
      if (item.sourceId !== source || item.version === file.snapshot.version) return
      const row = positions.get(item.location)
      if (row === undefined) shots.push({ index, state: 'unresolved' })
      else if (editorialHash(row) !== item.rowDigest) shots.push({ index, state: 'changed' })
    })
    if (shots.length) impacts.push({ assetId: version.assetId, title: titles.get(version.draftId) ?? '历史成片', shots })
  }
  return impacts
}
