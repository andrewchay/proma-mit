import { validMediaUrl } from './catalog.ts'
import { cloud, requireText, seconds, type CloudOptions } from './cloud.ts'
import { endpoint, queryPath } from './protocols.ts'
import { createdId, receipt, validTaskId } from './receipts.ts'
import { VideoSubmissionError, type VideoTask } from './provider.ts'

export type KlingDirection =
  | {
      mode: 'motion'
      image: string
      video: string
      sourceSeconds: number
      orientation: 'image' | 'video'
      prompt: string
      keepAudio: boolean
    }
  | {
      mode: 'storyboard'
      firstFrame: string
      shots: readonly { duration: number; prompt: string }[]
      elements: readonly { name: string; id: string }[]
    }
export const directionModels = { motion: 'kling-2.6', storyboard: 'kling-3.0' } as const
function prepare(input: KlingDirection) {
  if (input.mode === 'motion') {
    requireText(input.prompt, 2500)
    if (
      !validMediaUrl(input.video) ||
      !validMediaUrl(input.image) ||
      !['video', 'image'].includes(input.orientation) ||
      typeof input.keepAudio !== 'boolean'
    )
      throw new Error('动作参考无效')
    if (
      !Number.isFinite(input.sourceSeconds) ||
      input.sourceSeconds < 3 ||
      input.sourceSeconds > (input.orientation === 'video' ? 30 : 10)
    )
      throw new Error('动作时长超限')
    return {
      contents: [
        { type: 'prompt', text: input.prompt },
        { type: 'image', url: input.image },
        { type: 'video', url: input.video },
      ],
      settings: {
        character_orientation: input.orientation,
        audio: input.keepAudio ? 'original' : 'off',
        resolution: '1080p',
      },
    }
  }
  if (
    input.mode !== 'storyboard' ||
    !validMediaUrl(input.firstFrame) ||
    !Array.isArray(input.shots) ||
    input.shots.length < 2 ||
    input.shots.length > 6 ||
    !Array.isArray(input.elements) ||
    input.elements.length > 3
  )
    throw new Error('分镜参数无效')
  let duration = 0
  const parts: string[] = []
  for (const shot of input.shots) {
    seconds(shot.duration, 1, 15)
    requireText(shot.prompt, 512)
    if (shot.prompt.includes(';')) throw new Error('镜头提示词含保留分隔符')
    duration += shot.duration
    parts.push('shot ' + (parts.length + 1) + ', ' + shot.duration + ', ' + shot.prompt + ';')
  }
  seconds(duration, 3, 15)
  const text = parts.join(' ')
  requireText(text, 3072)
  const names = new Set<string>()
  const elements = []
  for (const { name, id } of input.elements) {
    if (
      !validTaskId(id) ||
      typeof name !== 'string' ||
      !/^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(name) ||
      [...names].some((other) => name.includes(other) || other.includes(name))
    )
      throw new Error('元素标识无效或重叠')
    names.add(name)
    elements.push({ type: 'element', id: name, element_id: id })
  }
  const references = new Set<string>()
  for (const match of text.matchAll(/(?<![a-zA-Z0-9._%+-])@([a-zA-Z][a-zA-Z0-9_]*)?/g)) {
    if (!match[1]) throw new Error('元素引用无效')
    references.add(match[1])
  }
  if (references.size !== names.size || [...references].some((name) => !names.has(name)))
    throw new Error('元素与提示词不匹配')
  return {
    contents: [{ type: 'prompt', text }, { type: 'first_frame', url: input.firstFrame }, ...elements],
    settings: { multi_shot: true, duration, resolution: '1080p', audio: 'off' },
  }
}
export function createKlingDirector(
  options: CloudOptions,
  verifiedDuration?: (url: string) => number | undefined,
) {
  const base = endpoint({ provider: 'kling' })
  const { channelId } = options
  const call = cloud(options, base)
  return {
    async submit(input: KlingDirection, signal?: AbortSignal): Promise<VideoTask> {
      const body = prepare(input)
      if (input.mode === 'motion' && verifiedDuration?.(input.video) !== input.sourceSeconds)
        throw new Error('需要匹配的动作视频时长记录')
      const model = directionModels[input.mode]
      const data = await call(
        (input.mode === 'motion' ? '/motion-control/' : '/image-to-video/') + model,
        body,
        signal,
      )
      const taskId = createdId('kling', data, model)
      if (!validTaskId(taskId)) throw new VideoSubmissionError('invalid-response')
      return { channelId, endpoint: base, model, taskId }
    },
    async query(task: VideoTask, signal?: AbortSignal) {
      const { taskId } = task
      if (
        !validTaskId(taskId) ||
        task.endpoint !== base ||
        task.channelId !== channelId ||
        !Object.values<string>(directionModels).includes(task.model)
      )
        throw new Error('可灵任务不匹配')
      return receipt('kling', taskId, await call(queryPath('kling', taskId), undefined, signal, true), task.model)
    },
  }
}
