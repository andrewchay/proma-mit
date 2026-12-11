import type { EditorialCopy, EditorialProduction } from '@gravitas/shared'
import { generateEditorialImage, generateEditorialVideo } from './editorial-media'
import { activeEditorialProductionJobs, getEditorialTopicView } from './editorial-topics'
import { putNewMediaRecord } from './new-media-sqlite-store'

const labels = { 'wechat-official-account': '公众号', xiaohongshu: '小红书', douyin: '抖音' }

async function saveJob(topicId: string, status: EditorialProduction['status'], message: string, errors: string[]): Promise<void> {
  await putNewMediaRecord('editorial-production', { id: topicId, status, message, errors, updatedAt: Date.now() })
}

export async function startEditorialProduction(topicId: string, trigger: 'director' | 'user'): Promise<boolean> {
  if (activeEditorialProductionJobs.has(topicId)) return false
  // 在第一次异步读取前认领，防止双击或 Agent 重试触发重复计费。
  activeEditorialProductionJobs.add(topicId)
  try {
    const view = await getEditorialTopicView(topicId)
    if (trigger === 'director' && (!view.topic.autoProduce || view.production)) {
      activeEditorialProductionJobs.delete(topicId)
      return false
    }
    const douyin = view.copies.find(copy => copy.platform === 'douyin')
    if (!view.copies.every(copy => copy.draftId) || !douyin?.hasStoryboard) {
      throw new Error('待三个平台文案和抖音分镜准备好后再开始批量制作')
    }
    await saveJob(topicId, 'running', '正在准备素材制作', [])
  } catch (error) {
    activeEditorialProductionJobs.delete(topicId)
    throw error
  }

  void produceEditorialAssets(topicId).catch(async () => {
    await saveJob(topicId, 'needs-attention', '素材制作未完成', ['请刷新并重试缺少的素材'])
  }).catch(() => {
    console.warn('[新媒体] 无法写入素材制作终态')
  }).finally(() => activeEditorialProductionJobs.delete(topicId))
  return true
}

async function produceEditorialAssets(topicId: string): Promise<void> {
  const errors: string[] = []
  for (const platform of ['wechat-official-account', 'xiaohongshu', 'douyin'] as const) {
    const steps = platform === 'douyin' ? ['cover', 'video'] as const : ['cover', 'illustration'] as const
    for (const step of steps) {
      const { topic, copies } = await getEditorialTopicView(topicId)
      const copy: EditorialCopy | undefined = copies.find(item => item.platform === platform)
      if (!copy?.fingerprint || copy.publication) break
      if (step === 'cover' && copy.coverAssetId) continue
      if (step === 'illustration' && !copy.missing.includes('配图')) continue
      if (step === 'video' && copy.videoAssetId) continue
      const reference = { topicId, platform, fingerprint: copy.fingerprint }
      const medium = step === 'video' ? '成片' : step === 'cover' ? '封面' : '配图'
      await saveJob(topicId, 'running', '正在制作' + labels[platform] + medium, errors)
      try {
        if (step === 'video') await generateEditorialVideo(reference, 'seedance')
        else {
          const direction = step === 'cover' ? '用可读、醒目的构图突出选题主题。' : '展示一个具体场景，帮助读者理解文章核心观点。'
          await generateEditorialImage({
            ...reference, slot: step,
            prompt: '为《' + (copy.title ?? topic.title) + '》制作' + medium + '。' + direction + '\n' +
              topic.brief.slice(0, 1000) + '\n' + (copy.body ?? '').slice(0, 1200),
          })
        }
      } catch (error) {
        errors.push(labels[platform] + medium + ' · ' + (error instanceof Error ? error.message : '生成失败'))
      }
    }
  }
  await saveJob(topicId, errors.length ? 'needs-attention' : 'ready', errors.length ? '部分素材需要处理' : '素材已可审阅', errors)
}
