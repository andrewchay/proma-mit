import { downloadAsset } from './assets.ts'
import { validMediaUrl } from './catalog.ts'
import { cloud, object, requireText, seconds, type CloudOptions } from './cloud.ts'
import { VideoSubmissionError } from './provider.ts'

export const runwayModels = {
  text_to_video: { model: 'gen4.5', kind: 'video' },
  image_to_video: { model: 'gen4.5', kind: 'video' },
  video_to_video: { model: 'aleph2', kind: 'video' },
  video_upscale: { model: 'magnific_video_upscaler_creative', kind: 'video' },
  text_to_image: { model: 'gen4_image', kind: 'image' },
  text_to_speech: { model: 'eleven_v3', kind: 'audio' },
  text_to_music: { model: 'eleven_music_v2_5', kind: 'audio' },
  sound_effect: { model: 'eleven_text_to_sound_v2', kind: 'audio' },
} as const
type Ratio = '16:9' | '9:16'
export type RunwayInput =
  | { op: 'text_to_video'; prompt: string; duration: number; ratio: Ratio }
  | {
      op: 'image_to_video'
      prompt: string
      duration: number
      ratio: Ratio
      image: string
    }
  | { op: 'video_to_video'; prompt: string; video: string }
  | {
      op: 'video_upscale'
      video: string
      resolution?: '720p' | '1k' | '2k' | '4k'
    }
  | { op: 'text_to_image'; prompt: string; ratio: Ratio }
  | { op: 'text_to_speech'; prompt: string; voice: string }
  | { op: 'sound_effect' | 'text_to_music'; prompt: string; duration: number }

function source(url: string) {
  if (!validMediaUrl(url)) throw new Error('素材必须是 HTTPS 地址')
  return url
}
function payload(input: RunwayInput) {
  if (typeof input.op !== 'string' || !Object.hasOwn(runwayModels, input.op)) throw new Error('未知生成方式')
  const { model } = runwayModels[input.op]
  if (input.op === 'video_upscale') {
    const { resolution } = input
    if (resolution !== undefined && !['720p', '1k', '2k', '4k'].includes(resolution))
      throw new Error('超分输出分辨率无效')
    return { model, videoUri: source(input.video), resolution }
  }
  const promptText = input.prompt
  requireText(promptText, input.op === 'text_to_music' ? 4100 : 1000)
  if (['text_to_image', 'text_to_video', 'image_to_video'].includes(input.op) && !('ratio' in input))
    throw new Error('缺少画幅')
  if ('ratio' in input && !['16:9', '9:16'].includes(input.ratio)) throw new Error('不支持的画幅')
  switch (input.op) {
    case 'text_to_video':
    case 'image_to_video':
      seconds(input.duration, 2, 10)
      return {
        model,
        promptText,
        ratio: input.ratio === '9:16' ? '720:1280' : '1280:720',
        duration: input.duration,
        ...(input.op === 'image_to_video' ? { promptImage: source(input.image) } : {}),
      }
    case 'video_to_video':
      return { model, videoUri: source(input.video), promptText }
    case 'text_to_image':
      return {
        model,
        promptText,
        ratio: input.ratio === '9:16' ? '1080:1920' : '1920:1080',
      }
    case 'text_to_speech':
      requireText(input.voice, 64)
      return {
        model,
        promptText,
        voice: { type: 'runway-preset', presetId: input.voice },
      }
    case 'text_to_music':
    case 'sound_effect':
      seconds(input.duration, input.op === 'text_to_music' ? 3 : 1, input.op === 'text_to_music' ? 600 : 30)
      return { model, promptText, duration: input.duration }
  }
}
interface RunwayTask {
  channelId: string
  id: string
  op: RunwayInput['op']
  model: string
  estimatedCredits?: number
}
interface RunwayCollection {
  allowedHosts: readonly string[]
  maxBytes: number
  transport: (url: string, init: RequestInit) => Promise<Response>
}

function validId(id: unknown): id is string {
  return (
    typeof id === 'string' &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(id)
  )
}
export function createRunway(options: CloudOptions) {
  const { channelId } = options
  const call = cloud(options, 'https://api.dev.runwayml.com/v1', {
    'X-Runway-Version': '2024-11-06',
  })
  async function query(task: RunwayTask, signal?: AbortSignal) {
    const { id, op } = task
    if (
      task.channelId !== channelId ||
      !validId(id) ||
      typeof op !== 'string' ||
      !Object.hasOwn(runwayModels, op) ||
      runwayModels[op].model !== task.model
    )
      throw new Error('Runway 任务不匹配')
    const data = await call('/tasks/' + id, undefined, signal, true)
    if (data.id === id) {
      switch (data.status) {
        case 'SUCCEEDED':
          if (Array.isArray(data.output) && data.output.length && data.output.every(validMediaUrl))
            return { status: 'succeeded', urls: data.output } as const
          break
        case 'RUNNING':
          return { status: 'running' } as const
        case 'THROTTLED':
        case 'PENDING':
          return { status: 'queued' } as const
        case 'FAILED':
          return { status: 'failed' } as const
        case 'CANCELLED':
          return { status: 'cancelled' } as const
      }
    }
    return { status: 'unknown' } as const
  }
  return {
    async submit(input: RunwayInput, signal?: AbortSignal): Promise<RunwayTask> {
      const { op } = input
      const body = payload(input)
      const { id, estimatedCost } = await call('/' + op, body, signal)
      if (!validId(id)) throw new VideoSubmissionError('invalid-response')
      const credits = object(estimatedCost).credits
      const estimatedCredits =
        typeof credits === 'number' && Number.isFinite(credits) && credits >= 0 ? credits : undefined
      return {
        id,
        channelId,
        op,
        model: body.model,
        ...(estimatedCredits === undefined ? {} : { estimatedCredits }),
      }
    },
    query,
    async collect(task: RunwayTask, root: string, policy: RunwayCollection, signal?: AbortSignal) {
      const result = await query(task, signal)
      if (result.status !== 'succeeded' || result.urls.length !== 1)
        throw new Error('Runway 尚无唯一可取回的产物')
      return downloadAsset(
        root,
        {
          url: result.urls[0]!,
          kind: runwayModels[task.op].kind,
          allowedHosts: policy.allowedHosts,
          maxBytes: policy.maxBytes,
        },
        policy.transport,
        signal,
      )
    },
  }
}
