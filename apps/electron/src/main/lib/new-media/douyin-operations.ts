import { createHash, randomUUID } from 'node:crypto'
import type { NewMediaConnectedAccount, DouyinDraftInput, DouyinMetricsInput, DouyinPublication, DouyinPublicationPlanInput, NewMediaContentDraft } from '@gravitas/shared'
import { getDirectorPlan } from './director-workflow'
import { withDirectorDraftLock } from './director-draft-lock'
import { withWechatAccountLock } from './wechat-account-lock'
import { getNewMediaAccount } from './new-media-account-service'
import { appendNewMediaAudit, createNewMediaAuditEntry } from './new-media-audit'
import { requireFutureTimestamp, requireRichText, requireString, requireStringArray } from './new-media-ipc-validation'
import { getNewMediaRecord, listNewMediaRecords, putNewMediaRecord } from './new-media-sqlite-store'

const PUBLICATION_KIND = 'douyin-publication'
const DRAFT_KIND = 'content-draft'

async function requireDouyinDraft(draftId: string): Promise<NewMediaContentDraft> {
  const draft = await getNewMediaRecord<NewMediaContentDraft>(DRAFT_KIND, draftId)
  if (!draft?.platformCopies.douyin) throw new Error('抖音草稿不存在')
  return draft
}

export async function saveDouyinDraft(input: DouyinDraftInput, director?: { planId: string; beforeWrite: () => void }): Promise<NewMediaContentDraft> {
  const title = requireRichText(input.title, '标题', 200)
  const caption = requireRichText(input.caption, '发布文案', 5000)
  const script = requireRichText(input.script, '拍摄脚本', 20000)
  const topics = requireStringArray(input.hashtags, '话题', { allowEmpty: true }).map(tag => tag.replace(/^#+/, '').trim())
  const hashtags = [...new Set(topics.filter(Boolean))].map(tag => `#${tag}`)
  const draftId = input.draftId ?? randomUUID()

  return withDirectorDraftLock(draftId, async () => {
    if (director) {
      const plan = await getDirectorPlan(director.planId)
      if (plan.channel !== 'douyin' || plan.status !== 'confirmed') throw new Error('请先确认抖音运营方案')
    }
    const existing = input.draftId ? await requireDouyinDraft(draftId) : undefined
    if (existing && (await getPublication(draftId))?.reported) throw new Error('作品已登记发布，请新建草稿制作新版')
    return putNewMediaRecord<NewMediaContentDraft>(DRAFT_KIND, {
      ...existing,
      id: draftId,
      ...(director ? { directorPlanId: director.planId } : {}),
      sourceText: caption,
      platformCopies: { ...existing?.platformCopies, douyin: { title, body: caption, hashtags } },
      douyinScript: script,
      douyinRevision: randomUUID(),
      createdAt: existing?.createdAt ?? Date.now(),
    }, director?.beforeWrite)
  })
}

function getPublication(draftId: string): Promise<DouyinPublication | undefined> {
  return getNewMediaRecord(PUBLICATION_KIND, draftId)
}

export async function listDouyinPublications(): Promise<DouyinPublication[]> {
  return listNewMediaRecords(PUBLICATION_KIND)
}

function planDigest(draft: NewMediaContentDraft, account: NewMediaConnectedAccount, scheduledAt?: number) {
  const copy = draft.platformCopies.douyin!
  return createHash('sha256').update(JSON.stringify([
    draft.id, draft.douyinRevision, copy.title, copy.body, copy.hashtags, draft.douyinScript, draft.directorPlanId,
    account.id, account.updatedAt, account.displayName, account.douyinHandle, account.externalAccountId, scheduledAt,
  ])).digest('hex')
}

export async function planDouyinPublication(input: DouyinPublicationPlanInput): Promise<DouyinPublication> {
  return withWechatAccountLock(input.accountId, () => withDirectorDraftLock(input.draftId, async () => {
    const draft = await requireDouyinDraft(input.draftId)
    const previous = await getPublication(input.draftId)
    if (previous?.reported) throw new Error('作品已登记发布')
    const scheduledAt = input.scheduledAt === undefined ? undefined : requireFutureTimestamp(input.scheduledAt, '计划发布时间')
    const account = await getNewMediaAccount(input.accountId)
    if (account?.platform !== 'douyin') throw new Error('请选择已登记的抖音账号')
    if (draft.douyinRevision !== input.draftRevision) throw new Error('草稿版本已变化，请刷新后重新核对')
    return putNewMediaRecord<DouyinPublication>(PUBLICATION_KIND, {
      id: input.draftId,
      draftRevision: draft.douyinRevision,
      accountUpdatedAt: account.updatedAt,
      planDigest: planDigest(draft, account, scheduledAt),
      accountId: account.id,
      accountName: account.douyinHandle ? `${account.displayName}（${account.douyinHandle}）` : account.displayName,
      scheduledAt,
      metrics: [],
    })
  }))
}

function normalizeWorkUrl(value: unknown): string {
  const text = requireString(value, '作品链接', 2048)
  const url = URL.parse(text)
  if (url?.protocol === 'https:' && !url.username && !url.password && !url.port) {
    if (['www.douyin.com', 'douyin.com'].includes(url.hostname) && /^\/video\/\d+\/?$/.test(url.pathname)) {
      return `https://www.douyin.com${url.pathname.replace(/\/$/, '')}`
    }
    if (url.hostname === 'v.douyin.com' && /^\/[a-z0-9_-]+\/?$/i.test(url.pathname)) {
      return `https://v.douyin.com${url.pathname.replace(/\/$/, '')}/`
    }
  }
  throw new Error('请输入抖音视频作品链接或 v.douyin.com 分享短链')
}

export async function recordDouyinPublication(draftId: string, accountId: string, workUrl: unknown, expectedDigest: unknown): Promise<DouyinPublication> {
  const url = normalizeWorkUrl(workUrl)
  return withWechatAccountLock(accountId, () => withDirectorDraftLock(draftId, async () => {
    const publication = await getPublication(draftId)
    if (!publication) throw new Error('请先选择拟发布的抖音账号')
    if (publication.accountId !== accountId) throw new Error('发布计划的账号已变更，请刷新后核对发布账号')
    if (publication.reported?.url === url) return publication
    if (publication.reported) throw new Error('该草稿已经登记了作品链接')
    const account = await getNewMediaAccount(publication.accountId)
    if (account?.platform !== 'douyin') throw new Error('原计划账号已移除，请重新选择拟发布账号')
    const draft = await requireDouyinDraft(draftId)
    if (!publication.planDigest || publication.planDigest !== expectedDigest ||
      publication.planDigest !== planDigest(draft, account, publication.scheduledAt)) {
      throw new Error('草稿、账号或计划版本已变化，请核对并重新保存发布计划')
    }
    const recorded: DouyinPublication = {
      ...publication,
      accountName: account.douyinHandle ? `${account.displayName}（${account.douyinHandle}）` : account.displayName,
      reported: { url, recordedAt: Date.now() },
    }
    const audit = await createNewMediaAuditEntry({
      domain: 'handoff', event: 'user_confirmed_published', actor: 'local-user', subjectId: draftId,
      detail: '用户在抖音发布后手动登记了作品链接。',
      metadata: { platform: 'douyin', accountId, planDigest: publication.planDigest },
    })
    await appendNewMediaAudit(audit, [{ kind: PUBLICATION_KIND, value: recorded }])
    return recorded
  }))
}

export async function recordDouyinMetrics(input: DouyinMetricsInput): Promise<DouyinPublication> {
  const { draftId, views, likes, comments, shares } = input
  if ([views, likes, comments, shares].some(value => !Number.isSafeInteger(value) || value < 0)) {
    throw new Error('播放、点赞、评论和分享数必须是非负整数')
  }
  return withDirectorDraftLock(draftId, async () => {
    const publication = await getPublication(draftId)
    if (!publication?.reported) throw new Error('请先登记已发布作品的链接')
    const previous = publication.metrics.at(-1)
    if (previous?.views === views && previous.likes === likes && previous.comments === comments && previous.shares === shares) return publication
    return putNewMediaRecord<DouyinPublication>(PUBLICATION_KIND, {
      ...publication, metrics: [...publication.metrics, { views, likes, comments, shares, recordedAt: Date.now() }],
    })
  })
}
