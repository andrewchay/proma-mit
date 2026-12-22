import { mp4Header } from './assets.ts'
import { cloud, object, requireText, seconds, type CloudOptions } from './cloud.ts'
import { VideoSubmissionError } from './provider.ts'
import { validTaskId } from './receipts.ts'

export const googleModels = {
  omni: 'gemini-omni-1.2-flash',
  veo: 'veo-3.1-generate-001',
} as const
interface ClipInput {
  prompt: string
  duration: number
  ratio: '16:9' | '9:16'
}
interface VeoInput extends ClipInput {
  image?: { bytes: Uint8Array; mimeType: 'image/png' | 'image/jpeg' }
}

function veoImage(image: NonNullable<VeoInput['image']>) {
  const { bytes, mimeType } = image
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 12 || bytes.byteLength > 10 * 1024 * 1024)
    throw new Error('Veo 首帧图片大小无效')
  const buffer = Buffer.from(bytes)
  const header = buffer.toString('hex', 0, 8)
  if (
    (mimeType === 'image/png' && header !== '89504e470d0a1a0a') ||
    (mimeType === 'image/jpeg' && !header.startsWith('ffd8ff')) ||
    !['image/png', 'image/jpeg'].includes(mimeType)
  )
    throw new Error('Veo 首帧格式与内容不匹配')
  return { mimeType, bytesBase64Encoded: buffer.toString('base64') }
}

interface Interaction {
  channelId: string
  model: string
  id: string
}
interface Operation {
  channelId: string
  name: string
}
type ClipResult =
  | { status: 'unknown' | 'failed' | 'running' | 'cancelled' }
  | { status: 'succeeded'; bytes: Uint8Array }

function validate(input: ClipInput) {
  requireText(input.prompt, 2000)
  if (!['16:9', '9:16'].includes(input.ratio)) throw new Error('画幅无效')
}
function inline(data: unknown, mime: unknown): ClipResult {
  if (
    mime !== 'video/mp4' ||
    typeof data !== 'string' ||
    data.length > 180000000 ||
    data.length % 4 ||
    /[^A-Za-z0-9+/=]/.test(data)
  )
    return { status: 'unknown' }
  const bytes = Buffer.from(data, 'base64')
  if (!mp4Header(bytes) || bytes.toString('base64') !== data) return { status: 'unknown' }
  return { status: 'succeeded', bytes }
}
function omniResult(data: Record<string, unknown>): ClipResult {
  if (data.status === 'failed') return { status: 'failed' }
  if (data.status === 'cancelled') return { status: 'cancelled' }
  if (data.status === 'in_progress' || data.status === 'queued') return { status: 'running' }
  if (data.status !== 'completed' || !Array.isArray(data.steps)) return { status: 'unknown' }
  const clips = data.steps
    .map(object)
    .filter((step) => step.type === 'model_output')
    .flatMap((step) => (Array.isArray(step.content) ? step.content.map(object) : []))
    .filter((item) => item.type === 'video')
  return clips.length === 1 ? inline(clips[0]!.data, clips[0]!.mime_type) : { status: 'unknown' }
}
export function createOmni(options: CloudOptions) {
  const { channelId } = options
  const model = googleModels.omni
  const call = cloud(options, 'https://generativelanguage.googleapis.com/v1beta/interactions', {}, true)
  function check(task: Interaction) {
    if (task.channelId !== channelId || task.model !== model || !validTaskId(task.id))
      throw new Error('交互来源不匹配')
  }
  return {
    async generate(input: ClipInput, previous?: Interaction, signal?: AbortSignal) {
      validate(input)
      seconds(input.duration, 3, 15)
      if (previous) check(previous)
      const data = await call(
        '',
        {
          model,
          input: input.prompt,
          previous_interaction_id: previous?.id,
          response_format: {
            type: 'video',
            duration: input.duration + 's',
            aspect_ratio: input.ratio,
          },
        },
        signal,
      )
      if (!validTaskId(data.id) || data.model !== model) throw new VideoSubmissionError('invalid-response')
      const task = { channelId, model, id: data.id }
      return {
        task,
        ...(signal?.aborted ? { status: 'unknown' as const } : omniResult(data)),
      }
    },
    async query(task: Interaction, signal?: AbortSignal): Promise<ClipResult> {
      check(task)
      const id = task.id
      const data = await call('/' + id, undefined, signal, true)
      return data.id === id && data.model === model ? omniResult(data) : { status: 'unknown' }
    },
  }
}

// Cloud 端使用 OAuth 访问令牌，限定区域及项目，不接受响应中的任意查询地址。
export function createVeo(options: CloudOptions & { project: string }) {
  const { project, channelId } = options
  if (typeof project !== 'string' || !/^(?:[a-z][a-z0-9-]{4,28}[a-z0-9]|[0-9]{6,20})$/.test(project))
    throw new Error('Google Cloud 项目无效')
  const resource =
    'projects/' + project + '/locations/us-central1/publishers/google/models/' + googleModels.veo
  const call = cloud(options, 'https://us-central1-aiplatform.googleapis.com/v1/' + resource)
  const prefix = resource + '/operations/'
  function matches(name: unknown): name is string {
    return typeof name === 'string' && name.startsWith(prefix) && validTaskId(name.slice(prefix.length))
  }
  return {
    async submit(input: VeoInput, signal?: AbortSignal): Promise<Operation> {
      validate(input)
      if (![4, 6, 8].includes(input.duration)) throw new Error('Veo 时长无效')
      const image = input.image === undefined ? undefined : veoImage(input.image)
      const { name } = await call(
        ':predictLongRunning',
        {
          instances: [{ prompt: input.prompt, ...(image ? { image } : {}) }],
          parameters: {
            aspectRatio: input.ratio,
            durationSeconds: input.duration,
            sampleCount: 1,
            generateAudio: true,
          },
        },
        signal,
      )
      if (!matches(name)) throw new VideoSubmissionError('invalid-response')
      return { channelId, name }
    },
    async query(task: Operation, signal?: AbortSignal): Promise<ClipResult> {
      const { name } = task
      if (!matches(name) || task.channelId !== channelId) throw new Error('长任务不属于当前项目')
      const data = await call(':fetchPredictOperation', { operationName: name }, signal, true)
      if (data.name !== name) return { status: 'unknown' }
      if (data.error) return { status: 'failed' }
      if (data.done === false || data.done === undefined) return { status: 'running' }
      const videos = object(data.response).videos
      if (data.done !== true || !Array.isArray(videos) || videos.length !== 1) return { status: 'unknown' }
      const clip = object(videos[0])
      return inline(clip.bytesBase64Encoded, clip.mimeType)
    },
  }
}
