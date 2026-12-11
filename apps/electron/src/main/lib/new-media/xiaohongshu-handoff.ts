import { createHash, randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { basename } from 'node:path'
import AdmZip from 'adm-zip'
import type {
  NewMediaContentDraft,
  XiaohongshuHandoff,
  XiaohongshuHandoffAuditEntry,
} from '@gravitas/shared'
import type { NewMediaAuditEntry } from './new-media-audit'
import { appendNewMediaAudit, createNewMediaAuditEntry, listNewMediaAudit } from './new-media-audit'
import { getNewMediaRecord, listNewMediaRecords } from './new-media-sqlite-store'
import { getNewMediaAccount } from './new-media-account-service'
import { getLatestDirectorDesign, readDirectorDesign, listDirectorBodyImages } from './director-design'
import { withDirectorDraftLock } from './director-draft-lock'
import { getDirectorPlan } from './director-workflow'
import type { XiaohongshuEditorCopy } from './xiaohongshu-draft-editor'

const DRAFT_KIND = 'content-draft'
const HANDOFF_KIND = 'xiaohongshu-handoff'

/**
 * 历史记录的账号哨兵值。
 *
 * 多账号改造之前的 handoff 没有 accountId。给它们一个固定的哨兵值，
 * 让它们继续用旧的共享 partition——这样旧交接仍然能打开，
 * 而新建的交接走账号隔离。历史记录会一直留在共享 partition 上——
 * 目前没有重新绑定的入口，要换号只能新建草稿。
 */
export const LEGACY_XHS_ACCOUNT_ID = 'legacy-default'

/** 发布交接审计统一写入 new-media-audit，读取时映射回既有形状。 */
function audit(handoffId: string, event: XiaohongshuHandoffAuditEntry['event'], actor: string, detail: string, metadata?: Record<string, unknown>) {
  return createNewMediaAuditEntry({ domain: 'handoff', event, actor, subjectId: handoffId, detail, metadata })
}

async function persistHandoff(record: XiaohongshuHandoff, entry: Promise<NewMediaAuditEntry>, beforeWrite?: () => void): Promise<void> {
  await appendNewMediaAudit(await entry, [{ kind: HANDOFF_KIND, value: record }], beforeWrite)
}

function safeName(title: string): string {
  const value = title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').replace(/\s+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '')
  return (value || 'xiaohongshu-draft').slice(0, 48)
}

/** 历史记录没有 accountId，统一回填哨兵值。 */
function withLegacyAccount(handoff: XiaohongshuHandoff): XiaohongshuHandoff {
  return { ...handoff, accountId: handoff.accountId ?? LEGACY_XHS_ACCOUNT_ID }
}

async function requireHandoff(handoffId: string): Promise<XiaohongshuHandoff> {
  const value = await getNewMediaRecord<XiaohongshuHandoff>(HANDOFF_KIND, handoffId)
  if (!value) throw new Error('小红书发布交接不存在')
  return withLegacyAccount(value)
}

async function requireDraft(draftId: string): Promise<NewMediaContentDraft> {
  const draft = await getNewMediaRecord<NewMediaContentDraft>(DRAFT_KIND, draftId)
  if (!draft) throw new Error('内容草稿不存在')
  if (!draft.platformCopies.xiaohongshu) throw new Error('草稿不包含小红书版本')
  return draft
}

/**
 * 准备发布交接。
 *
 * 账号放在第二位且必填——与 preload / IPC 的参数顺序保持一致。
 * 顺序不一致的话，新调用方写 `(draftId, accountId)` 能编译通过，
 * 却在运行时把账号当成了封面 id。
 */
export async function prepareXiaohongshuHandoff(draftId: string, accountId: string, expectedDesignAssetId?: string | null): Promise<XiaohongshuHandoff> {
  return withDirectorDraftLock(draftId, () => prepareXiaohongshuHandoffLocked(draftId, accountId, expectedDesignAssetId))
}

async function prepareXiaohongshuHandoffLocked(draftId: string, accountId: string, expectedDesignAssetId?: string | null): Promise<XiaohongshuHandoff> {
  const trimmedAccountId = accountId.trim()
  if (!trimmedAccountId) throw new Error('必须指定发布账号')
  // 账号必须真实存在且是小红书账号。否则任意字符串都能建出一个隔离的
  // 浏览器资料目录；更糟的是传 'legacy-default' 会静默落回共享登录态，
  // 正是这个特性要防的事。
  const account = await getNewMediaAccount(trimmedAccountId)
  if (!account) throw new Error('发布账号不存在')
  if (account.platform !== 'xiaohongshu') throw new Error('该账号不是小红书账号')
  const draft = await requireDraft(draftId)
  const existing = (await listNewMediaRecords<XiaohongshuHandoff>(HANDOFF_KIND)).find((item) => item.draftId === draftId)
  if (existing) {
    if (expectedDesignAssetId !== undefined && (existing.designAssetId ?? null) !== expectedDesignAssetId) throw new Error('交接绑定的封面与当前预览不一致，请刷新后检查')
    // 已有交接时不能静默忽略新选的账号——那会变成「发到了我没选的那个号」。
    const boundAccountId = existing.accountId ?? LEGACY_XHS_ACCOUNT_ID
    if (boundAccountId !== trimmedAccountId) {
      throw new Error(`这篇草稿已绑定账号「${boundAccountId}」，要换号请新建草稿`)
    }
    return withLegacyAccount(existing)
  }
  const copy = draft.platformCopies.xiaohongshu!
  const design = await getLatestDirectorDesign(draftId)
  if (expectedDesignAssetId !== undefined && (design?.id ?? null) !== expectedDesignAssetId) throw new Error('封面已变化，请刷新并重新检查')
  const now = Date.now()
  const handoff: XiaohongshuHandoff = {
    id: randomUUID(),
    draftId,
    accountId: trimmedAccountId,
    status: 'draft_ready',
    packageVersion: 1,
    packageFileName: `${safeName(copy.title)}-小红书交付包.zip`,
    ...(design ? { designAssetId: design.id } : {}),
    warnings: design ? ['请检查封面文字、素材授权及平台对 AI 生成内容的标识要求。'] : ['当前草稿未关联封面或媒体素材，请在小红书发布页补充并核验。'],
    createdAt: now,
    updatedAt: now,
  }
  await persistHandoff(handoff, audit(handoff.id, 'prepared', 'local-user', '已准备小红书发布交接；尚未对外发布。', {
    draftId: handoff.draftId,
    packageVersion: handoff.packageVersion,
    warningCount: handoff.warnings.length,
  }))
  return handoff
}

export async function listXiaohongshuHandoffs(): Promise<XiaohongshuHandoff[]> {
  return (await listNewMediaRecords<XiaohongshuHandoff>(HANDOFF_KIND)).map(withLegacyAccount)
}

export async function getPreparedXiaohongshuHandoff(draftId: string): Promise<XiaohongshuHandoff> {
  const handoff = (await listXiaohongshuHandoffs()).find(item => item.draftId === draftId)
  if (!handoff) throw new Error('请先在新媒体工作台预览并准备这篇小红书交接。')
  return handoff
}

export async function getXiaohongshuBrowserDraft(handoffId: string): Promise<XiaohongshuEditorCopy> {
  const handoff = await requireHandoff(handoffId)
  if (handoff.status === 'user_confirmed_published') throw new Error('这篇内容已确认发布，请新建草稿。')
  const draft = await requireDraft(handoff.draftId)
  const plan = draft.directorPlanId ? await getDirectorPlan(draft.directorPlanId) : null
  if (plan?.status !== 'confirmed' || plan.channel !== 'xiaohongshu') throw new Error('请先确认小红书运营方案并准备交接。')
  const copy = draft.platformCopies.xiaohongshu!
  const tags = copy.hashtags.map(tag => tag.startsWith('#') ? tag : '#' + tag)
  return { title: copy.title, body: [copy.body.trim(), tags.join(' ')].filter(Boolean).join('\n\n') }
}

export async function readXiaohongshuHandoffCover(handoffId: string): Promise<Buffer> {
  const handoff = await requireHandoff(handoffId)
  if (!handoff.designAssetId) throw new Error('这篇交接没有可保存的封面。')
  const design = await readDirectorDesign(handoff.designAssetId)
  if (design.asset.draftId !== handoff.draftId) throw new Error('设计素材与草稿不匹配')
  return design.png
}

export async function recordXiaohongshuDraftReadback(handoffId: string, beforeRecord?: () => void): Promise<void> {
  const { draftId } = await requireHandoff(handoffId)
  await withDirectorDraftLock(draftId, async () => {
    const handoff = await requireHandoff(handoffId)
    beforeRecord?.()
    if (handoff.status === 'user_confirmed_published' || handoff.draftReadbackAt !== undefined) return
    const now = Date.now()
    await persistHandoff(
      { ...handoff, draftReadbackAt: now, updatedAt: now },
      audit(handoffId, 'draft_readback_verified', 'local-user', '已核对小红书草稿页显示的标题与正文。'),
      beforeRecord,
    )
  })
}

export async function buildXiaohongshuHandoffPackage(handoffId: string): Promise<Buffer> {
  const handoff = await requireHandoff(handoffId)
  const draft = await requireDraft(handoff.draftId)
  const copy = draft.platformCopies.xiaohongshu!
  const content = [copy.title, '', copy.body, '', copy.hashtags.join(' ')].join('\n').trimEnd() + '\n'
  const design = handoff.designAssetId ? await readDirectorDesign(handoff.designAssetId) : undefined
  if (design && design.asset.draftId !== draft.id) throw new Error('设计素材与草稿不匹配')
  const illustrations = await Promise.all((await listDirectorBodyImages(draft.id)).map(async asset => ({
    name: 'image-' + asset.bodyIndex + '.png', png: (await readDirectorDesign(asset.id)).png,
  })))
  const manifest = {
    schemaVersion: 1,
    platform: 'xiaohongshu',
    draftId: draft.id,
    handoffId: handoff.id,
    generatedAt: new Date().toISOString(),
    files: ['content.txt', 'content.json', 'README.md', ...(design ? ['cover.png'] : []), ...(design?.svg.length ? ['cover.svg'] : []), ...illustrations.map(item => item.name)],
    warnings: handoff.warnings,
    publicationSemantics: '该文件仅表示本地发布交接，不代表内容已在小红书发布。',
  }
  const readme = [
    '# 小红书发布交付包',
    '',
    '1. 打开小红书官方 App 或创作后台。',
    '2. 复制 `content.txt` 中的标题、正文和标签。',
    design ? '3. 检查封面、配图、素材授权及平台标识要求。' : '3. 补充并核验封面、图片或视频素材。',
    '4. 由账号操作者检查后手动确认发布。',
    '',
    '本交付包不会登录账号、调用私有接口或自动发布。',
  ].join('\n')
  const zip = new AdmZip()
  zip.addFile('content.txt', Buffer.from(content, 'utf-8'))
  zip.addFile('content.json', Buffer.from(JSON.stringify({ title: copy.title, body: copy.body, hashtags: copy.hashtags }, null, 2), 'utf-8'))
  zip.addFile('manifest.json', Buffer.from(JSON.stringify(manifest, null, 2), 'utf-8'))
  zip.addFile('README.md', Buffer.from(readme, 'utf-8'))
  if (design) zip.addFile('cover.png', design.png)
  if (design?.svg.length) zip.addFile('cover.svg', design.svg)
  for (const item of illustrations) zip.addFile(item.name, item.png)
  return zip.toBuffer()
}

export async function exportXiaohongshuHandoff(handoffId: string, destinationPath: string, actor = 'local-user'): Promise<XiaohongshuHandoff> {
  if (!destinationPath.trim()) throw new Error('导出路径不能为空')
  const { draftId } = await requireHandoff(handoffId)
  return withDirectorDraftLock(draftId, () => exportXiaohongshuHandoffLocked(handoffId, destinationPath, actor))
}

async function exportXiaohongshuHandoffLocked(handoffId: string, destinationPath: string, actor: string): Promise<XiaohongshuHandoff> {
  const handoff = await requireHandoff(handoffId)
  if (handoff.status === 'user_confirmed_published') throw new Error('已确认发布的交接不能重新导出')
  const buffer = await buildXiaohongshuHandoffPackage(handoffId)
  writeFileSync(destinationPath, buffer)
  const sha256 = createHash('sha256').update(buffer).digest('hex')
  const exported: XiaohongshuHandoff = {
    ...handoff,
    status: 'handed_off',
    packageFileName: basename(destinationPath),
    packageSha256: sha256,
    handedOffAt: Date.now(),
    handedOffBy: actor,
    updatedAt: Date.now(),
  }
  await persistHandoff(exported, audit(handoff.id, 'exported', actor, `已导出交付包 ${exported.packageFileName}；未发生真实发布。`, {
    draftId: exported.draftId,
    packageFileName: exported.packageFileName,
    packageSha256: sha256,
    destinationIsCustomPath: basename(destinationPath) !== exported.packageFileName,
  }))
  return exported
}

export async function confirmXiaohongshuPublished(handoffId: string, actor: string): Promise<XiaohongshuHandoff> {
  const { draftId } = await requireHandoff(handoffId)
  return withDirectorDraftLock(draftId, () => confirmXiaohongshuPublishedLocked(handoffId, actor))
}

async function confirmXiaohongshuPublishedLocked(handoffId: string, actor: string): Promise<XiaohongshuHandoff> {
  const handoff = await requireHandoff(handoffId)
  const confirmedBy = actor.trim()
  if (!confirmedBy) throw new Error('确认人不能为空')
  if (handoff.status === 'draft_ready' && handoff.draftReadbackAt === undefined) throw new Error('必须先完成发布交接，才能由用户确认已发布')
  if (handoff.status === 'user_confirmed_published') return handoff
  const confirmed: XiaohongshuHandoff = {
    ...handoff,
    status: 'user_confirmed_published',
    confirmedAt: Date.now(),
    confirmedBy,
    updatedAt: Date.now(),
  }
  await persistHandoff(confirmed, audit(handoff.id, 'user_confirmed_published', confirmedBy, '由用户确认内容已在小红书发布；该状态不是平台 API 回执。', {
    draftId: handoff.draftId,
    confirmationSource: 'user',
  }))
  return confirmed
}

/** 读取交接绑定的账号 id；历史记录回填哨兵值。 */
export async function requireHandoffAccountId(handoffId: string): Promise<{ accountId: string }> {
  const handoff = await requireHandoff(handoffId)
  return { accountId: handoff.accountId }
}

export async function getXiaohongshuHandoffAudit(handoffId: string): Promise<XiaohongshuHandoffAuditEntry[]> {
  const order = ['prepared', 'exported', 'draft_readback_verified', 'user_confirmed_published']
  const entries = await listNewMediaAudit({ domain: 'handoff', subjectId: handoffId })
  return entries
    .map((entry) => ({
      id: entry.id,
      handoffId: entry.subjectId,
      event: entry.event as XiaohongshuHandoffAuditEntry['event'],
      actor: entry.actor,
      detail: entry.detail,
      createdAt: entry.createdAt,
    }))
    .sort((left, right) => order.indexOf(left.event) - order.indexOf(right.event))
}
