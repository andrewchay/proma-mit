import type { EditorialPublication, EditorialPublishInput, EditorialXhsFeedbackInput } from '@gravitas/shared'
import { withDirectorDraftLock } from './director-draft-lock'
import { readDirectorDesign } from './director-design'
import { getEditorialFeedback, recordEditorialFeedback } from './editorial-feedback'
import { editorialCopyId, editorialHash, requireEditorialVersion } from './editorial-topics'
import { getNewMediaAccount } from './new-media-account-service'
import { getNewMediaRecord, putNewMediaRecord } from './new-media-sqlite-store'
import { fillXiaohongshuEditorialDraft, openXiaohongshuDraftBrowser } from './xiaohongshu-draft-browser'
import { prepareXiaohongshuHandoff } from './xiaohongshu-handoff'

const CHANNEL = 'xiaohongshu'
const KIND = 'editorial-publication'
const noteMetrics = ['view_count', 'like_count', 'comment_count', 'collect_count', 'share_count']
const pending = new Set<string>()

export async function prepareEditorialXiaohongshu(input: EditorialPublishInput, fill: boolean): Promise<void> {
  const copy = await requireEditorialVersion(input)
  if (input.platform !== CHANNEL || copy.review?.verdict !== 'approved' || copy.missing.length) throw new Error('请先批准完整的小红书成稿')
  const handoff = await prepareXiaohongshuHandoff(copy.draftId, input.accountId, copy.coverAssetId)
  await requireEditorialVersion(input)
  await openXiaohongshuDraftBrowser(handoff.id)
  if (fill) {
    if (!copy.coverAssetId) throw new Error('请先生成小红书封面')
    const images = await Promise.all([copy.coverAssetId, ...copy.illustrationAssetIds].map(async id => {
      const { asset, png } = await readDirectorDesign(id)
      if (asset.draftId !== copy.draftId) throw new Error('图片与已审稿件不匹配')
      return png
    }))
    await fillXiaohongshuEditorialDraft(handoff.id, images, async () => {
      const latest = await requireEditorialVersion(input)
      if (latest.review?.verdict !== 'approved' || latest.publication) throw new Error('请核对当前已审版本')
    })
  }
}

export async function recordEditorialXiaohongshu(input: EditorialXhsFeedbackInput): Promise<void> {
  if (input.platform !== CHANNEL) throw new Error('此入口只支持小红书')
  const url = URL.parse(input.url)
  if (url?.origin !== 'https://www.xiaohongshu.com' || url.username || url.password ||
      !/^\/(?:explore|discovery\/item)\/[a-f0-9]{24}\/?$/i.test(url.pathname)) {
    throw new Error('请填写小红书笔记原文链接（www.xiaohongshu.com），可从分享链接打开后复制')
  }
  const noteId = url.pathname.split('/').filter(Boolean).at(-1)
  const cleanUrl = 'https://www.xiaohongshu.com/explore/' + noteId
  const id = editorialCopyId(input.topicId, CHANNEL)
  if (pending.has(id)) throw new Error('正在记录该笔记的回执')
  pending.add(id)
  try {
    const first = await requireEditorialVersion(input)
    await withDirectorDraftLock(first.draftId, async () => {
      const copy = await requireEditorialVersion(input)
      if (copy.review?.verdict !== 'approved' || copy.missing.length) throw new Error('请先批准完整的小红书成稿')
      const account = await getNewMediaAccount(input.accountId)
      if (account?.platform !== CHANNEL) throw new Error('请选择小红书账号')
      const previous = await getNewMediaRecord<EditorialPublication>(KIND, id)
      if (previous && (previous.accountId !== account.id || previous.url !== cleanUrl || previous.fingerprint !== input.fingerprint)) {
        throw new Error('已有回执已绑定到其他账号、作品或版本')
      }
      const metrics: Record<string, number> = {}
      for (const key of noteMetrics) {
        const value = input.metrics[key]
        if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) metrics[key] = value
      }
      const last = (await getEditorialFeedback(id)).at(-1)
      if (Object.keys(metrics).length || input.commentTexts.length) {
        const comments = new Map(last?.comments.map(comment => [comment.id, comment]))
        for (const text of input.commentTexts.map(item => item.trim()).filter(Boolean).slice(0, 60)) {
          const clean = text.slice(0, 1000)
          const commentId = editorialHash(clean)
          comments.set(commentId, { id: commentId, text: clean })
        }
        await recordEditorialFeedback(id, {
          platform: CHANNEL, source: 'creator-input', metrics: { ...last?.metrics, ...metrics }, comments: [...comments.values()].slice(-60),
        })
      }
      const record = {
        id, topicId: input.topicId, accountId: account.id, draftId: copy.draftId, fingerprint: input.fingerprint,
        status: 'published', url: cleanUrl, updatedAt: Date.now(), message: '已登记操作者确认发布的小红书笔记',
      } satisfies EditorialPublication & { id: string; topicId: string }
      await putNewMediaRecord(KIND, record)
    })
  } finally {
    pending.delete(id)
  }
}
