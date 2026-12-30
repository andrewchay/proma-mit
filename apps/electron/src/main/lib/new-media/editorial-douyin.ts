import { readFile, stat } from 'node:fs/promises'
import type { EditorialPublication, EditorialPublishInput } from '@gravitas/shared'
import { douyinClient, DouyinApiRejection, hasDouyinVideoScope, refreshDouyinGrant } from './adapters/douyin-open-api'
import { readDirectorDesign } from './director-design'
import { withDirectorDraftLock } from './director-draft-lock'
import { getEditorialFeedback, notifyEditorialComments, recordEditorialFeedback } from './editorial-feedback'
import { requireEditorialVideoPath } from './editorial-media'
import { editorialCopyId, requireEditorialVersion } from './editorial-topics'
import { loadNewMediaAccountSecret, saveNewMediaAccountSecret } from './new-media-account-secret-store'
import { getNewMediaAccount } from './new-media-account-service'
import { isCapabilityActive, listCapabilityFlags } from './new-media-feature-flags'
import { getNewMediaRecord, putNewMediaRecord } from './new-media-sqlite-store'
import { isWechatAccountRevoking, withWechatAccountLock } from './wechat-account-lock'

interface Publication extends EditorialPublication {
  id: string
  topicId: string
  itemId?: string
  platformAccountId?: string
}

const KIND = 'editorial-publication'
const CHANNEL = 'douyin'
const definiteRejections = new Set(['2100005', '2114006', '2114007', '2190007', '28001003', '28001007', '28001008', '28001014', '28001018', '28003017'])

async function grant(accountId: string) {
  if (isWechatAccountRevoking(accountId)) throw new Error('抖音账号正在断开')
  const account = await getNewMediaAccount(accountId)
  if (account?.platform !== CHANNEL || account.status !== 'connected' || account.credentialProtection !== 'encrypted' ||
      !account.externalAccountId || !account.credentialRef) throw new Error('请先连接抖音开放平台授权')
  const credentialRef = account.credentialRef
  const material = loadNewMediaAccountSecret(credentialRef)
  if (!material?.clientKey || !material.refreshToken) throw new Error('抖音授权凭据不可用，请重新导入')
  if (material.expiresAt && material.expiresAt - Date.now() > 60_000) return { account, token: material.accessToken, scopes: material.scopes ?? [] }
  const refreshed = await refreshDouyinGrant(material.clientKey, material.refreshToken)
  if (refreshed.openId !== account.externalAccountId) throw new Error('抖音授权返回了不同账号')
  const scopes = refreshed.material.scopes ?? material.scopes ?? []
  saveNewMediaAccountSecret(credentialRef, { ...refreshed.material, scopes }, { requireEncryption: true })
  return { account, token: refreshed.material.accessToken, scopes }
}

function assertPublishAccountActive(accountId: string): void {
  if (isWechatAccountRevoking(accountId)) throw new Error('抖音账号正在断开，未提交发布')
}

function save(record: Publication, patch: Partial<Publication> = {}): Promise<Publication> {
  return putNewMediaRecord(KIND, { ...record, ...patch, updatedAt: Date.now() })
}

export async function publishEditorialDouyin(input: EditorialPublishInput, checkConsent?: () => void): Promise<void> {
  if (input.platform !== CHANNEL) throw new Error('此入口只支持抖音视频')
  const id = editorialCopyId(input.topicId, CHANNEL)
  await withWechatAccountLock(input.accountId, async () => {
    checkConsent?.()
    const { account, token, scopes } = await grant(input.accountId)
    if (!account.externalAccountId || !hasDouyinVideoScope(scopes, 'create')) {
      throw new Error('抖音账号缺少发布权限')
    }
    if (!isCapabilityActive({ capability: 'controlled-outbound', platform: CHANNEL, accountId: account.id }, await listCapabilityFlags())) {
      throw new Error('抖音外发能力已暂停')
    }
    const current = await requireEditorialVersion(input)
    const tags = current.hashtags?.map(tag => '#' + tag.replace(/^#+/, '')).join(' ')
    const text = [current.title, current.body, tags].filter(Boolean).join('\n')
    if ([...text].length > 1000) throw new Error('抖音标题、文案和话题总长度不能超过 1000 字，请退回修改')
    const record = await withDirectorDraftLock(current.draftId, async () => {
      const copy = await requireEditorialVersion(input)
      if (copy.review?.verdict !== 'approved' || copy.missing.length) throw new Error('请先批准完整的抖音成稿')
      const previous = await getNewMediaRecord<Publication>(KIND, id)
      if (previous && (previous.accountId !== account.id || previous.fingerprint !== input.fingerprint)) throw new Error('外发已绑定其他账号或版本')
      if (previous?.platformAccountId && previous.platformAccountId !== account.externalAccountId) throw new Error('抖音档案已重新绑定，请恢复原发布账号')
      if (previous && (previous.itemId || previous.needsReconciliation)) return previous
      return save({ ...previous, id, topicId: input.topicId, accountId: account.id, draftId: copy.draftId,
        platformAccountId: account.externalAccountId, fingerprint: input.fingerprint, status: 'preparing', updatedAt: Date.now() })
    })
    if (record.itemId || record.needsReconciliation) return
    const client = douyinClient(account.externalAccountId, token, scopes)
    let submitted = false
    try {
      const path = await requireEditorialVideoPath(input)
      if ((await stat(path)).size > 128 * 1024 * 1024) throw new Error('该成片超过抖音单次上传的 128 MB 限制')
      if (!current.coverAssetId) throw new Error('抖音成稿缺少封面')
      const { png } = await readDirectorDesign(current.coverAssetId)
      const bytes = await readFile(path)
      checkConsent?.()
      assertPublishAccountActive(account.id)
      const videoId = await client.upload('video', new Blob([new Uint8Array(bytes)], { type: 'video/mp4' }), 'video.mp4')
      checkConsent?.()
      assertPublishAccountActive(account.id)
      const coverId = await client.upload('image', new Blob([new Uint8Array(png)], { type: 'image/png' }), 'cover.png')
      await requireEditorialVersion(input)
      await save(record, { status: 'submitted', needsReconciliation: true, message: '已开始提交，等待抖音回执' })
      checkConsent?.()
      assertPublishAccountActive(account.id)
      submitted = true
      const itemId = await client.publish(videoId, coverId, text)
      await save(record, { status: 'submitted', itemId, message: '抖音已受理，等待审核和公开回执' })
    } catch (error) {
      const uncertain = submitted && !(error instanceof DouyinApiRejection && definiteRejections.has(error.code))
      await save(record, {
        status: uncertain ? 'submitted' : 'failed', needsReconciliation: uncertain,
        message: uncertain ? '提交结果待核对。请先在抖音确认作品状态，避免重复发布。' : error instanceof Error ? error.message : '抖音提交失败',
      })
    }
  })
}

export async function refreshEditorialDouyin(topicId: string): Promise<void> {
  const id = editorialCopyId(topicId, CHANNEL)
  const initial = await getNewMediaRecord<Publication>(KIND, id)
  if (!initial?.itemId) return
  await withWechatAccountLock(initial.accountId, async () => {
    const record = await getNewMediaRecord<Publication>(KIND, id)
    if (!record?.itemId) return
    try {
      const { account, token, scopes } = await grant(record.accountId)
      if (record.platformAccountId && record.platformAccountId !== account.externalAccountId) throw new Error('抖音档案已重新绑定，请恢复原发布账号')
      if (!account.externalAccountId || !hasDouyinVideoScope(scopes, 'data')) throw new Error('请授权抖音作品数据查询')
      const client = douyinClient(account.externalAccountId, token, scopes)
      const result = await client.metrics(record.itemId)
      if (!result) {
        await save(record, { lastFeedbackError: record.status === 'published' ? '公开作品暂不可读' : '抖音尚未返回公开作品，可能仍在审核' })
        return
      }
      const last = (await getEditorialFeedback(id)).at(-1)
      let comments = last?.comments ?? []
      let commentError: string | undefined
      let publicConfirmed = result.publicConfirmed || record.status === 'published'
      if (scopes.includes('item.comment')) {
        try {
          comments = await client.comments(record.itemId)
          // 个人作品评论读取只针对存在且公开的视频。空评论列表也是成功回执。
          publicConfirmed = true
        }
        catch (error) { commentError = error instanceof Error ? error.message : '评论查询失败' }
      } else commentError = '请授权抖音评论查询'
      await recordEditorialFeedback(id, {
        platform: CHANNEL, source: 'platform', metrics: result.metrics, comments, commentError,
      })
      await save(record, {
        status: publicConfirmed ? 'published' : 'submitted', url: result.url ?? record.url, lastFeedbackError: undefined,
        message: publicConfirmed ? '抖音已返回公开作品回执' : '抖音已返回作品数据，公开状态仍待确认',
      })
      notifyEditorialComments(CHANNEL, last, comments)
    } catch (error) {
      await save(record, { lastFeedbackError: error instanceof Error ? error.message : '抖音反馈同步失败' })
    }
  })
}

export async function reconcileEditorialDouyin(topicId: string, itemId: string): Promise<void> {
  const id = editorialCopyId(topicId, CHANNEL)
  const initial = await getNewMediaRecord<Publication>(KIND, id)
  if (!initial?.needsReconciliation || initial.itemId) throw new Error('此作品没有待对账的抖音回执')
  await withWechatAccountLock(initial.accountId, async () => {
    const record = await getNewMediaRecord<Publication>(KIND, id)
    if (!record?.needsReconciliation || record.itemId) throw new Error('这条记录已完成对账')
    const { account, token, scopes } = await grant(record.accountId)
    if (!account.externalAccountId || account.externalAccountId !== record.platformAccountId || !hasDouyinVideoScope(scopes, 'data')) {
      throw new Error('请恢复原抖音账号并授权查询作品数据')
    }
    const result = await douyinClient(account.externalAccountId, token, scopes).metrics(itemId)
    if (!result) throw new Error('未在原抖音账号查询到这个作品 ID')
    await save(record, {
      itemId, needsReconciliation: false, url: result.url, status: result.publicConfirmed ? 'published' : 'submitted',
      message: '作品回执已核对，后续会持续同步反馈',
    })
  })
  await refreshEditorialDouyin(topicId)
}
