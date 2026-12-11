import type { EditorialFeedbackSnapshot, EditorialRecap, NewMediaPlatform } from '@gravitas/shared'
import { sendSystemNotification } from '../system-notification-service'
import { getNewMediaRecord, putNewMediaRecord } from './new-media-sqlite-store'

const label: Record<NewMediaPlatform, string> = { douyin: '抖音', xiaohongshu: '小红书', 'wechat-official-account': '公众号' }
const displayMetrics: Record<string, string> = {
  play_count: '播放量', view_count: '浏览量', int_page_read_count: '阅读次数',
  digg_count: '点赞', like_count: '点赞', share_count: '分享', comment_count: '评论',
  add_to_fav_count: '收藏', collect_count: '收藏',
}

interface History {
  id: string
  snapshots: EditorialFeedbackSnapshot[]
}

export async function getEditorialFeedback(id: string): Promise<EditorialFeedbackSnapshot[]> {
  return (await getNewMediaRecord<History>('editorial-feedback', id))?.snapshots ?? []
}

export function notifyEditorialComments(platform: NewMediaPlatform, previous: EditorialFeedbackSnapshot | undefined, comments: EditorialFeedbackSnapshot['comments']): void {
  const seen = new Set(previous?.comments.map(comment => comment.id))
  const count = comments.filter(comment => !seen.has(comment.id)).length
  if (count > 0) sendSystemNotification({
    title: label[platform] + '有新反馈', body: '本次收到 ' + count + ' 条评论，打开新媒体选题查看。', force: true,
  })
}

export async function recordEditorialFeedback(id: string, input: Omit<EditorialFeedbackSnapshot, 'id' | 'capturedAt'>): Promise<void> {
  const snapshots = await getEditorialFeedback(id)
  const now = Date.now()
  // 频繁轮询可能得到相同结果。保留内容发生变化的时间点和独立失败状态。
  const last = snapshots.at(-1)
  if (last && JSON.stringify(input.metrics) === JSON.stringify(last.metrics) &&
      JSON.stringify(input.comments) === JSON.stringify(last.comments) &&
      input.source === last.source && input.metricDate === last.metricDate && input.metricError === last.metricError && input.commentError === last.commentError) return
  const snapshot = { ...input, id: id + ':' + now, capturedAt: now }
  await putNewMediaRecord<History>('editorial-feedback', { id, snapshots: [...snapshots.slice(-89), snapshot] })
}

export function buildEditorialRecap(history: EditorialFeedbackSnapshot[][]): EditorialRecap | undefined {
  const observations: string[] = []
  const nextActions: string[] = []
  const questions = new Map<string, { text: string; references: Set<string> }>()
  for (const snapshots of history) {
    const current = snapshots.at(-1)
    if (!current) continue
    const prior = snapshots.slice(0, -1).findLast(snapshot => snapshot.source === current.source && !snapshot.metricError &&
      (!current.metricDate || snapshot.metricDate && snapshot.metricDate < current.metricDate))
    const platform = label[current.platform]
    const signals = Object.entries(displayMetrics).flatMap(([key, name]) => {
      const total = current.metrics[key]
      if (total === undefined) return []
      const baseline = prior?.metrics[key]
      const delta = baseline === undefined || baseline === total ? '' : '（较上次 ' + (total > baseline ? '+' : '') + (total - baseline) + '）'
      return [name + ' ' + total.toLocaleString('zh-CN') + delta]
    })
    const scope = current.metricDate ? ' · 单日数据 ' + current.metricDate : ''
    if (signals.length) observations.push(platform + scope + ' · ' + signals.join('，') + (current.source === 'creator-input' ? '（创作后台人工记录）' : ''))
    if (current.metricError) observations.push(platform + ' · 数据暂不可用。' + current.metricError)
    if (current.commentError) observations.push(platform + ' · 评论暂不可用。' + current.commentError)
    if (current.comments.length) observations.push(platform + ' · 本次已收集 ' + current.comments.length + ' 条评论样本')
    for (const comment of current.comments) {
      const text = comment.text.replace(/\s+/g, ' ').trim().slice(0, 100)
      if (!/[？?]|怎么|如何|是否|能否|为什么/.test(text)) continue
      const key = text.toLowerCase().replace(/[\p{P}\s]/gu, '')
      if (!key) continue
      const entry = questions.get(key) ?? { text, references: new Set<string>() }
      entry.references.add(current.platform + ':' + comment.id)
      questions.set(key, entry)
    }
    if (!prior && signals.length) nextActions.push('为' + platform + '保留本次数据作为基线，复查下一次同口径变化。')
  }
  for (const question of [...questions.values()].sort((a, b) => b.references.size - a.references.size).slice(0, 3)) {
    nextActions.unshift('用下一条内容回答读者提问「' + question.text + '」，补上具体案例或证据。')
  }
  if (!observations.length && !nextActions.length) return undefined
  if (!nextActions.length && history.some(snapshots => Object.keys(snapshots.at(-1)?.metrics ?? {}).length > 0)) {
    nextActions.push('为下一轮指定一个变量（开头、封面或案例），观察同平台同口径指标。')
  }
  return { observations, nextActions: [...new Set(nextActions)] }
}
