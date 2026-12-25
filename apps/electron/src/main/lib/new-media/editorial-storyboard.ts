import type { Storyboard, StoryboardShot } from '../marketing/video/storyboard-engine'
import { assertPlainObject, requireRichText } from './new-media-ipc-validation'

export function parseStoryboard(input: unknown): Storyboard {
  if (!Array.isArray(input) || input.length < 1 || input.length > 3) throw new Error('请提供 1 到 3 个镜头')
  let duration = 0
  const shots = input.map((item, index): StoryboardShot => {
    const shot = assertPlainObject(item, '镜头')
    const seconds = shot.seconds
    if (typeof seconds !== 'number' || !Number.isInteger(seconds) || seconds < 5 || seconds > 10) {
      throw new Error('每个镜头应为 5 到 10 秒的整数')
    }
    const visual = requireRichText(shot.visual, '画面', 1500)
    const subtitle = requireRichText(shot.subtitle, '字幕', 60)
    const narration = typeof shot.narration === 'string' ? shot.narration.trim() : ''
    if (narration.length > seconds * 4) throw new Error('口播字数超过镜头时长')
    const from = duration
    duration += seconds
    return {
      shotId: String(index + 1), timeRange: from + '-' + duration + 's',
      duration: seconds, scene: '镜头 ' + (index + 1), visualDescription: visual,
      camera: '竖屏短视频', narration, subtitle, firstFramePrompt: visual,
      videoPrompt: visual, generationMethod: 'text_to_video', transitionToNext: 'cut',
    }
  })
  return { shots, totalDuration: duration, totalShots: shots.length, recommendedEngine: 'seedance', creativeDirection: '抖音竖屏成片' }
}
