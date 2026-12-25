import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { EditorialCopyReference } from '@gravitas/shared'
import { buildElectronMock } from '../testing/electron-mock'

mock.module('electron', () => buildElectronMock())

const { createEditorialTopic, getEditorialTopicView, reviewEditorialCopy } = await import('./editorial-topics')
const { createDirectorWechatDraft, createDirectorXiaohongshuDraft, getDirectorPlan } = await import('./director-workflow')
const { saveDouyinDraft } = await import('./douyin-operations')
const { saveDirectorRasterImage } = await import('./director-design')
const { closeNewMediaDb, putNewMediaRecord } = await import('./new-media-sqlite-store')
const { saveEditorialStoryboard } = await import('./editorial-media')
const { startEditorialProduction } = await import('./editorial-production')
const { publishEditorialWechat, refreshEditorialWechat, wechatMetricsIdentity } = await import('./editorial-wechat')
const { recordEditorialXiaohongshu } = await import('./editorial-xiaohongshu')

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64')
const temp = mkdtempSync(join(tmpdir(), 'editorial-topics-'))
const originalConfig = process.env.PROMA_TEST_CONFIG_DIR
beforeAll(() => { process.env.PROMA_TEST_CONFIG_DIR = temp })
afterAll(() => {
  closeNewMediaDb()
  if (originalConfig === undefined) delete process.env.PROMA_TEST_CONFIG_DIR
  else process.env.PROMA_TEST_CONFIG_DIR = originalConfig
  rmSync(temp, { recursive: true, force: true })
})

test('一个选题关联三份总监成稿，生图变化后原批准不再生效', async () => {
  const topic = await createEditorialTopic({ title: '一次选题', brief: '整理一个例子' })
  expect((await getEditorialTopicView(topic.id)).copies.map(copy => copy.missing)).toEqual([['文案'], ['文案'], ['文案']])
  for (const id of Object.values(topic.planIds)) {
    expect(await getDirectorPlan(id)).toMatchObject({ status: 'confirmed', brandSnapshot: { brief: topic.brief } })
  }
  const wechat = await createDirectorWechatDraft({ planId: topic.planIds['wechat-official-account'], title: '微信文章', body: '文章正文' })
  await createDirectorXiaohongshuDraft({ planId: topic.planIds.xiaohongshu, title: '小红书笔记', body: '笔记正文', hashtags: [] })
  const douyin = await saveDouyinDraft({
    title: '抖音视频', caption: '发布说明', script: '一句口播', hashtags: [],
  }, { planId: topic.planIds.douyin, beforeWrite: () => {} })
  await saveEditorialStoryboard(topic.id, douyin.id, [{ seconds: 10, visual: '一位讲解者', subtitle: '镜头标题' }], () => {})
  const initial = (await getEditorialTopicView(topic.id)).copies
  expect(initial.map(copy => copy.title)).toEqual(['小红书笔记', '微信文章', '抖音视频'])
  expect(initial.find(copy => copy.platform === 'douyin')).toMatchObject({ hasStoryboard: true, missing: ['封面', '短视频成片'] })
  const reference = (fingerprint: string): EditorialCopyReference => ({ topicId: topic.id, platform: 'wechat-official-account', fingerprint })
  await expect(reviewEditorialCopy({ ...reference(initial[1]!.fingerprint!), verdict: 'approved' })).rejects.toThrow('请先补齐')
  await saveDirectorRasterImage(wechat.id, { role: 'cover' }, png, async () => {})
  await saveDirectorRasterImage(wechat.id, { role: 'body', bodyIndex: 1 }, png, async () => {})
  const assembled = (await getEditorialTopicView(topic.id)).copies[1]!
  expect(assembled.missing).toEqual([])
  expect(assembled.body).toContain('(nm-img:1)')
  const approved = reference(assembled.fingerprint!)
  await reviewEditorialCopy({ ...approved, verdict: 'approved' })
  expect((await getEditorialTopicView(topic.id)).copies[1]?.review?.verdict).toBe('approved')
  await saveDirectorRasterImage(wechat.id, { role: 'cover' }, png, async () => {})
  expect((await getEditorialTopicView(topic.id)).copies[1]?.review).toBeUndefined()
  await expect(publishEditorialWechat({ ...approved, accountId: 'unknown' })).rejects.toThrow('成稿版本已更新')
  await expect(reviewEditorialCopy({ ...approved, verdict: 'approved' })).rejects.toThrow('成稿版本已更新')
})

test('公众号只回填与平台回执精确匹配的已发布作品统计', async () => {
  const topic = await createEditorialTopic({ title: '复盘', brief: '观察已发布的公众号内容' })
  const draft = await createDirectorWechatDraft({ planId: topic.planIds['wechat-official-account'], title: '统计示例', body: '稿件' })
  const accountId = 'editorial-wechat-test'
  const publishedAt = Date.now() - 4 * 86400000
  const day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(publishedAt)
  const articleUrl = 'https://mp.weixin.qq.com/s/shortlink'
  const metric = { accountId, source: 'articlesummary', date: day, title: '统计示例', capturedAt: publishedAt, updatedAt: publishedAt }
  await putNewMediaRecord('connected-account', {
    id: accountId, platform: 'wechat-official-account', status: 'connected', credentialRef: 'fixture',
    credentialProtection: 'encrypted', wechatDirect: { ipWhitelistConfigured: true }, capabilities: { readMetrics: true },
  })
  await putNewMediaRecord('editorial-publication', {
    id: topic.id + ':wechat-official-account', topicId: topic.id, draftId: draft.id, accountId,
    fingerprint: 'test-v1', status: 'submitted', actionId: 'editorial-action', updatedAt: publishedAt,
  })
  await putNewMediaRecord('controlled-action', { id: 'editorial-action', receipt: { details: { publishRecordId: 'editorial-receipt' } } })
  await putNewMediaRecord('wechat-publish', {
    id: 'editorial-receipt', accountId, status: 'published', articleUrl, msgDataId: '123', publishedAt, transitions: [],
  })
  await putNewMediaRecord('wechat-article-metric', { ...metric, id: 'wrong', msgid: '124_1', metrics: { share_count: 999 } })
  await putNewMediaRecord('wechat-article-metric', { ...metric, id: 'match', msgid: '123_1', metrics: { share_count: 3 } })
  const followingDay = new Date(Date.parse(day + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10)
  await putNewMediaRecord('wechat-article-metric', { ...metric, id: 'next-day', date: followingDay, msgid: '123_1', metrics: { share_count: 7 } })
  // Electron 的通知权限属于运行环境，测试只验收已保存的反馈。
  await refreshEditorialWechat(topic.id)
  expect((await getEditorialTopicView(topic.id)).copies[1]?.publication).toMatchObject({
    status: 'published', url: articleUrl, report: { metrics: { share_count: 3 } },
  })
  await refreshEditorialWechat(topic.id)
  const next = await getEditorialTopicView(topic.id)
  expect(next.copies[1]?.feedback).toMatchObject({ metricDate: followingDay, metrics: { share_count: 7 } })
  expect(next.recap?.observations.join(' ')).toContain('较上次 +4')
  expect(wechatMetricsIdentity('https://mp.weixin.qq.com/s?mid=123&idx=1')).toBe('123_1')
  expect(wechatMetricsIdentity('https://example.com/?mid=123&idx=1')).toBeUndefined()
})

test('小红书反馈绑定已审版本、账号和笔记链接，并从真实输入生成复盘', async () => {
  const topic = await createEditorialTopic({ title: '小红书复盘', brief: '记录已发布笔记的评论和数据' })
  const draft = await createDirectorXiaohongshuDraft({ planId: topic.planIds.xiaohongshu, title: '访视表', body: '第一篇正文', hashtags: [] })
  await saveDirectorRasterImage(draft.id, { role: 'cover' }, png, async () => {})
  await saveDirectorRasterImage(draft.id, { role: 'body', bodyIndex: 1 }, png, async () => {})
  const accountId = 'xhs-editorial-feedback-test'
  await putNewMediaRecord('connected-account', { id: accountId, platform: 'xiaohongshu' })
  const fingerprint = (await getEditorialTopicView(topic.id)).copies[0]?.fingerprint
  if (!fingerprint) throw new Error('缺少稿件指纹')
  const reference = { topicId: topic.id, platform: 'xiaohongshu', fingerprint } as const
  const payload = {
    ...reference, accountId, url: 'https://www.xiaohongshu.com/explore/0123456789abcdef01234567?from=creator',
    metrics: { view_count: 100 }, commentTexts: ['如何处理缺失访视？'],
  }
  await expect(recordEditorialXiaohongshu(payload)).rejects.toThrow('请先批准')
  await reviewEditorialCopy({ ...reference, verdict: 'approved' })
  await recordEditorialXiaohongshu(payload)
  const view = await getEditorialTopicView(topic.id)
  expect(view.copies[0]?.publication).toMatchObject({ accountId, status: 'published', url: payload.url.split('?')[0] })
  expect(view.copies[0]?.feedback).toMatchObject({ source: 'creator-input', metrics: { view_count: 100 } })
  expect(view.recap?.nextActions.join(' ')).toContain('如何处理缺失访视')
  await expect(recordEditorialXiaohongshu({ ...payload, url: payload.url.replace('01234567?', '01234568?') })).rejects.toThrow('绑定')
})

test('模型只能在选题明确授权且三份文案与分镜齐备后启动制作', async () => {
  const manual = await createEditorialTopic({ title: '先审文案', brief: '图片由用户稍后制作' })
  expect(await startEditorialProduction(manual.id, 'director')).toBe(false)
  expect((await getEditorialTopicView(manual.id)).production).toBeUndefined()
  const automatic = await createEditorialTopic({ title: '自动制作', brief: '允许模型生成素材', autoProduce: true })
  await expect(startEditorialProduction(automatic.id, 'director')).rejects.toThrow('待三个平台文案和抖音分镜')
  expect((await getEditorialTopicView(automatic.id)).production).toBeUndefined()
})

test('Given 工作台资料 When 落盘前撤权 Then 不留选题、草稿和分镜', async () => {
  const { createEvidenceStoryboard } = await import('./editorial-evidence')
  const { listNewMediaRecords } = await import('./new-media-sqlite-store')
  const inspect = async () => Promise.all(['editorial-topic', 'content-draft', 'editorial-storyboard', 'director-plan'].map(kind => listNewMediaRecords(kind)))
  const before = await inspect()
  const row = {
    snapshot: {
      sourceId: 'local', snapshotId: 'id', version: 'v1', capturedAt: Date.now(),
      contentDigest: 'a'.repeat(64), coverage: 'complete' as const, missingReasons: [],
    },
    label: '材料', location: '第 1 行', text: '收入 68 元',
  }
  await expect(createEvidenceStoryboard({
    title: '撤权测试', comparisonId: 'test', shots: [{ citation: 1, seconds: 5, visual: '卡片', subtitle: '68 元' }],
  }, [row], { workspaceId: 'account' }, () => { throw new Error('已撤权') })).rejects.toThrow('已撤权')
  expect(await inspect()).toEqual(before)
})
