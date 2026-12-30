import type { EditorialPublication, EditorialPublishInput, WechatPublishRecord } from '@gravitas/shared'
import { sendSystemNotification } from '../system-notification-service'
import { listWechatArticleMetrics, syncWechatArticleMetrics, WECHAT_ANALYTICS_LIMITS } from './adapters/wechat-direct-analytics-service'
import { getWechatPublish, pollWechatPublishStatus } from './adapters/wechat-direct-publish-service'
import { isWechatCommentSyncEnabled, listWechatComments, syncWechatComments } from './adapters/wechat-direct-comment-service'
import type { ControlledActionRequest } from './controlled-actions'
import { approveControlledAction, executeControlledAction, listControlledActions, requestControlledAction } from './controlled-actions'
import { withDirectorDraftLock } from './director-draft-lock'
import { getEditorialFeedback, notifyEditorialComments, recordEditorialFeedback } from './editorial-feedback'
import { editorialCopyId, requireEditorialTopic, requireEditorialVersion } from './editorial-topics'
import { getNewMediaAccount } from './new-media-account-service'
import { isCapabilityActive, listCapabilityFlags } from './new-media-feature-flags'
import { getNewMediaRecord, listNewMediaRecords, putNewMediaRecord } from './new-media-sqlite-store'
import { isWechatAccountRevoking } from './wechat-account-lock'
import { getWechatDirectorSyncDetail, syncDirectorWechatDraft } from './wechat-director-sync'

const CHANNEL = 'wechat-official-account'
const KIND = 'editorial-publication'
const busy = new Set<string>()
const dateInChina = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' })
const DAY = 86_400_000
type PublicationRecord = EditorialPublication & { id: string; topicId: string; lastMetricDay?: string; platformAccountId?: string }

async function withPublication<T>(id: string, work: () => Promise<T>): Promise<T> {
  if (busy.has(id)) throw new Error('该公众号发布记录正在处理')
  busy.add(id)
  try {
    return await work()
  } finally {
    busy.delete(id)
  }
}

async function requireConnectedWechat(accountId: string) {
  const account = await getNewMediaAccount(accountId)
  if (isWechatAccountRevoking(accountId) || account?.platform !== CHANNEL || account.status !== 'connected' ||
      account.credentialProtection !== 'encrypted' || !account.credentialRef || !account.wechatDirect?.ipWhitelistConfigured) {
    throw new Error('请先安全连接公众号并配置出口 IP 白名单')
  }
  return { ...account, credentialRef: account.credentialRef }
}

async function save(record: PublicationRecord, patch: Partial<PublicationRecord>): Promise<PublicationRecord> {
  return putNewMediaRecord(KIND, { ...record, ...patch, updatedAt: Date.now() })
}

function publicationStatus(record: WechatPublishRecord): EditorialPublication['status'] {
  if (record.status === 'published') return 'published'
  if (record.status === 'publishing' || record.status === 'submit_requested' || record.status === 'unknown') return 'submitted'
  return 'failed'
}

export async function publishEditorialWechat(input: EditorialPublishInput, checkConsent?: () => void): Promise<void> {
  if (input.platform !== CHANNEL) throw new Error('此入口只支持公众号')
  const id = editorialCopyId(input.topicId, CHANNEL)
  await withPublication(id, async () => {
    const current = await requireEditorialVersion(input)
    const assetId = current.coverAssetId
    if (!assetId) throw new Error('请先准备公众号封面')
    const account = await requireConnectedWechat(input.accountId)
    if (!isCapabilityActive({ capability: 'controlled-outbound', platform: CHANNEL, accountId: account.id }, await listCapabilityFlags())) {
      throw new Error('公众号外发能力已暂停')
    }
    if (!account.capabilities.publish) throw new Error('该公众号尚未开通发布与状态查询权限')
    const record = await withDirectorDraftLock(current.draftId, async () => {
      const copy = await requireEditorialVersion(input)
      if (copy.review?.verdict !== 'approved' || copy.missing.length || !copy.coverAssetId) throw new Error('请先批准完整成稿')
      const previous = await getNewMediaRecord<PublicationRecord>(KIND, id)
      if (previous) {
        if (previous.fingerprint !== input.fingerprint || previous.accountId !== input.accountId) throw new Error('已有发布记录绑定了其他版本或账号')
        if (previous.platformAccountId && previous.platformAccountId !== account.wechatDirect?.appId) throw new Error('公众号档案已重新绑定，请恢复原发布账号')
        if (previous.status === 'submitted' || previous.status === 'published') return previous
      }
      return putNewMediaRecord<PublicationRecord>(KIND, {
        ...previous, id, topicId: input.topicId, accountId: input.accountId,
        platformAccountId: account.wechatDirect?.appId,
        draftId: current.draftId, fingerprint: input.fingerprint, status: 'preparing', updatedAt: Date.now(),
      })
    })
    if (record.status === 'submitted' || record.status === 'published') return
    let latest = record
    try {
      checkConsent?.()
      const remote = await syncDirectorWechatDraft({
        draftId: record.draftId, accountId: record.accountId, assetId,
      }, { assertCurrentDraft: async () => { await requireEditorialVersion(input); checkConsent?.() }, openComments: isWechatCommentSyncEnabled(account) })
      const actions = await listControlledActions()
      let action = actions.find(item => item.id === latest.actionId)
        ?? actions.find(item => item.kind === 'publish' && item.platform === CHANNEL && item.targetId === remote.id && item.accountId === record.accountId && item.status !== 'rejected')
      if (!action) {
        action = await requestControlledAction({
          kind: 'publish', platform: CHANNEL, targetId: remote.id, accountId: record.accountId, summary: '已审定选题的公众号成稿',
        })
      }
      latest = await save(latest, { actionId: action.id })
      if (action.status === 'executed') {
        await save(latest, { status: 'submitted', message: '已提交微信，等待平台发布回执' })
        return
      }
      if (action.status === 'pending_approval') action = await approveControlledAction(action.id)
      if (action.status !== 'approved') throw new Error('已有外发记录需先核对，请在外发审批中处理')
      const result = await executeControlledAction(action.id, undefined, checkConsent)
      if (result.status !== 'executed') throw new Error('微信发布请求未完成，请在外发审批中核对')
      await save(latest, { status: 'submitted', message: '已提交微信，等待平台发布回执' })
    } catch (error) {
      await save(latest, { status: 'failed', message: error instanceof Error ? error.message.slice(0, 400) : '发布未完成' })
    }
  })
}

async function findPublishRecord(record: PublicationRecord): Promise<WechatPublishRecord | undefined> {
  if (record.actionId) {
    const action = await getNewMediaRecord<ControlledActionRequest>('controlled-action', record.actionId)
    const publishRecordId = action?.receipt?.details?.publishRecordId
    if (typeof publishRecordId === 'string') {
      const persisted = await getWechatPublish(publishRecordId)
      if (persisted?.accountId === record.accountId) return persisted
    }
  }
  // 提交请求和记回执之间中断时，依据同一账号、同一平台草稿从原账本恢复。
  const sync = await getWechatDirectorSyncDetail(record.draftId, record.accountId)
  if (!sync?.remoteDraftId) return undefined
  const history = await listNewMediaRecords<WechatPublishRecord>('wechat-publish')
  return history.find(item => item.accountId === record.accountId && item.draftId === sync.remoteDraftId)
}

export function wechatMetricsIdentity(articleUrl: string | undefined): string | undefined {
  const url = articleUrl ? URL.parse(articleUrl) : null
  if (url?.protocol !== 'https:' || url.hostname !== 'mp.weixin.qq.com') return undefined
  const message = url.searchParams.get('mid')
  const slot = url.searchParams.get('idx')
  if (message && slot && /^\d+$/.test(message) && /^[1-9]\d*$/.test(slot)) return message + '_' + slot
  return undefined
}

async function reconcileEditorialWechat(record: PublicationRecord): Promise<void> {
  const found = await findPublishRecord(record)
  if (!found) {
    await save(record, { lastFeedbackError: '暂未找到公众号平台回执' })
    return
  }
  if (!found.publishId && ['submit_requested', 'publishing', 'unknown'].includes(found.status)) {
    await save(record, { status: 'submitted', lastFeedbackError: '微信提交结果尚未确认，请从发布回执核对' })
    return
  }
  const account = await requireConnectedWechat(record.accountId)
  if (record.platformAccountId && record.platformAccountId !== account.wechatDirect?.appId) throw new Error('公众号档案已重新绑定，请恢复原发布账号')
  const context = { accountId: account.id, credentialRef: account.credentialRef }
  const remote = ['published', 'failed', 'rejected', 'deleted'].includes(found.status)
    ? found : await pollWechatPublishStatus(context, found.id)
  const current = await save(record, {
    status: publicationStatus(remote),
    message: remote.transitions.at(-1)?.note ?? '已读取平台发布回执',
    url: remote.articleUrl && URL.parse(remote.articleUrl)?.origin === 'https://mp.weixin.qq.com' ? remote.articleUrl : undefined,
    lastFeedbackError: undefined,
  })
  if (current.status !== 'published' || !remote.publishedAt) return
  const msgid = wechatMetricsIdentity(remote.articleUrl) ?? (remote.msgDataId && /^\d+$/.test(remote.msgDataId) ? remote.msgDataId + '_1' : undefined)
  if (!msgid) {
    await save(current, { lastFeedbackError: '发布回执缺少可与统计接口精确匹配的文章标识' })
    return
  }
  const last = (await getEditorialFeedback(record.id)).at(-1)
  let comments = last?.comments ?? []
  let commentError: string | undefined
  if (isWechatCommentSyncEnabled(account)) {
    const [parsedDataId, index] = msgid.split('_')
    const msgDataId = remote.msgDataId ?? parsedDataId
    if (msgDataId && index) {
      const articleIndex = Number(index) - 1
      try {
        await syncWechatComments(context, { msgDataId, articleIndex, limit: 60 })
        comments = (await listWechatComments(account.id, msgDataId)).filter(item => item.articleIndex === articleIndex)
          .slice(0, 60)
          .map(item => ({ id: item.userCommentId, text: item.content.slice(0, 1000), createdAt: item.createTime && item.createTime * 1000 }))
      } catch (error) { commentError = error instanceof Error ? error.message.slice(0, 250) : '公众号评论同步失败' }
    }
  } else commentError = '当前账号尚未开通留言权限'
  let metrics = last?.metrics ?? {}
  let metricDate = last?.metricDate
  let checkedDay = current.lastMetricDay
  let metricError: string | undefined
  if (!account.capabilities.readMetrics) {
    metricError = '当前账号尚未开通图文统计权限'
  } else {
    const source = 'articlesummary'
    const day = checkedDay ? new Date(Date.parse(checkedDay + 'T00:00:00Z') + DAY).toISOString().slice(0, 10) : dateInChina.format(remote.submittedAt ?? remote.publishedAt)
    const available = dateInChina.format(Date.now() - DAY * WECHAT_ANALYTICS_LIMITS.bySource[source].latencyDays)
    if (day <= available) {
      const find = async () => (await listWechatArticleMetrics(record.accountId, source))
        .find(row => row.msgid === msgid && row.date === day && Object.keys(row.metrics).length > 0)
      try {
        let result = await find()
        if (!result) {
          await syncWechatArticleMetrics(context, { source, beginDate: day, endDate: day })
          result = await find()
        }
        checkedDay = day
        if (result) {
          metrics = result.metrics
          metricDate = result.date
        }
      } catch (error) { metricError = error instanceof Error ? error.message.slice(0, 250) : '公众号数据同步失败' }
    }
  }
  await recordEditorialFeedback(record.id, { platform: CHANNEL, source: 'platform', metrics, metricDate, comments, metricError, commentError })
  const report = metricDate && metricDate !== last?.metricDate ? { capturedAt: Date.now(), metrics } : current.report
  await save(current, { report, lastMetricDay: checkedDay, lastFeedbackError: metricError })
  notifyEditorialComments(CHANNEL, last, comments)
  if (!current.report && report) {
    const topic = await requireEditorialTopic(record.topicId)
    sendSystemNotification({ title: '公众号首份数据已到达', body: topic.title + ' · 打开新媒体选题查看反馈。', force: true })
  }
}

export async function refreshEditorialWechat(topicId: string): Promise<void> {
  const id = editorialCopyId(topicId, CHANNEL)
  await withPublication(id, async () => {
    const record = await getNewMediaRecord<PublicationRecord>(KIND, id)
    if (!record) return
    try {
      await reconcileEditorialWechat(record)
    } catch (error) {
      const newest = await getNewMediaRecord<PublicationRecord>(KIND, id) ?? record
      await save(newest, { lastFeedbackError: error instanceof Error ? error.message.slice(0, 300) : '反馈查询失败' })
    }
  })
}

function shouldCheckPublication(record: PublicationRecord, now: number): boolean {
  if (['preparing', 'submitted'].includes(record.status)) return now - record.updatedAt >= 60_000
  return record.status === 'published' && now - record.updatedAt >= 60 * 60_000
}

let monitoring = false

export function startEditorialFeedbackMonitor(): void {
  if (monitoring) return
  monitoring = true
  let ticking = false
  const tick = async (): Promise<void> => {
    if (ticking) return
    ticking = true
    try {
      const pending = (await listNewMediaRecords<PublicationRecord & { itemId?: string }>(KIND)).filter(record =>
        (record.id === editorialCopyId(record.topicId, CHANNEL) || record.itemId && record.id === editorialCopyId(record.topicId, 'douyin')) &&
        shouldCheckPublication(record, Date.now()))
        .sort((a, b) => a.updatedAt - b.updatedAt)
      for (const record of pending.slice(0, 10)) {
        if (record.id === editorialCopyId(record.topicId, 'douyin')) {
          await (await import('./editorial-douyin')).refreshEditorialDouyin(record.topicId)
        } else if (!busy.has(record.id)) await refreshEditorialWechat(record.topicId)
      }
    } catch (error) {
      console.warn('[新媒体] 选题反馈监控失败', error instanceof Error ? error.message : '未知错误')
    } finally {
      ticking = false
    }
  }
  void tick()
  setInterval(() => { void tick() }, 60_000).unref()
}
