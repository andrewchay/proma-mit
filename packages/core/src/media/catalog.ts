export type VideoMode = 'text' | 'frames' | 'reference' | 'edit' | 'extend'
export type MediaRole =
  | 'first_frame'
  | 'last_frame'
  | 'reference_image'
  | 'reference_video'
  | 'reference_audio'
export interface MediaInput {
  type: MediaRole
  url: string
}
export interface VideoRequest {
  mode: VideoMode
  prompt: string
  duration: number
  ratio?: '16:9' | '9:16' | '1:1' | 'adaptive'
  resolution?: '720p' | '768p' | '1080p'
  audio?: boolean
  media?: readonly MediaInput[]
}
export interface VideoCapability {
  model: string
  modes: readonly VideoMode[]
  durations: readonly number[]
  resolutions: readonly string[]
  audio: boolean
  promptLimit: number
  limits: Partial<Record<MediaRole, number>>
  tailOnly: boolean
  adaptiveFrames: boolean
}
function seconds(min: number, max: number): number[] {
  return Array.from({ length: max - min + 1 }, (_, i) => min + i)
}

// 只登记已实现的协议子集。目录不包含凭据，也不表示某个账户已经开通。
export const catalog = {
  happywan: {
    model: 'happywan',
    modes: ['text', 'frames', 'reference', 'edit', 'extend'],
    durations: [...seconds(2, 45), -1],
    resolutions: ['720p', '1080p'],
    audio: true,
    promptLimit: 25000,
    limits: { first_frame: 1, last_frame: 1, reference_image: 50, reference_video: 10, reference_audio: 10 },
    tailOnly: true,
    adaptiveFrames: true,
  },
  seedance: {
    model: 'doubao-seedance-2-5-260628',
    modes: ['text', 'frames', 'reference'],
    durations: seconds(4, 30),
    resolutions: ['720p', '1080p'],
    audio: true,
    promptLimit: 2000,
    limits: { first_frame: 1, last_frame: 1, reference_image: 30, reference_video: 10, reference_audio: 10 },
    tailOnly: false,
    adaptiveFrames: false,
  },
  minimax: {
    model: 'MiniMax-H3',
    modes: ['text', 'frames'],
    durations: [5, 10],
    resolutions: ['768p'],
    audio: false,
    promptLimit: 7000,
    limits: { first_frame: 1 },
    tailOnly: false,
    adaptiveFrames: true,
  },
  kling: {
    model: 'kling-2.6',
    modes: ['text', 'frames'],
    durations: [5, 10],
    resolutions: ['720p', '1080p'],
    audio: true,
    promptLimit: 2500,
    limits: { first_frame: 1 },
    tailOnly: false,
    adaptiveFrames: true,
  },
} as const satisfies Record<string, VideoCapability>

export type VideoProvider = keyof typeof catalog

export function validMediaUrl(value: unknown): value is string {
  if (typeof value !== 'string' || !value.startsWith('https://')) return false
  try {
    const url = new URL(value)
    return !!url.hostname && !url.username && !url.password && !url.hash
  } catch {
    return false
  }
}

function checkKeys(input: object, keys: string[]): void {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('媒体参数必须是对象')
  if (Object.keys(input).some((key) => !keys.includes(key))) throw new Error('存在未声明的媒体参数')
}

export function videoOptions(provider: VideoProvider, mode: VideoMode, audio = false) {
  if (typeof provider !== 'string' || !Object.hasOwn(catalog, provider)) throw new Error('未知视频供应商')
  const cap: VideoCapability = catalog[provider]
  if (!cap.modes.includes(mode)) throw new Error('当前模型不支持该生成方式')
  const adaptive = mode === 'edit' || mode === 'extend' || (mode === 'frames' && cap.adaptiveFrames)
  return {
    durations: mode === 'edit' ? [-1] : cap.durations,
    ratios: adaptive
      ? ['adaptive']
      : ['16:9', '9:16', '1:1', ...(provider === 'happywan' ? ['adaptive'] : [])],
    resolutions: provider === 'kling' && audio ? ['1080p'] : cap.resolutions,
  }
}

export function validateVideo(provider: VideoProvider, request: VideoRequest): void {
  checkKeys(request, ['mode', 'prompt', 'duration', 'ratio', 'resolution', 'audio', 'media'])
  const { mode, prompt, duration, ratio, resolution, audio, media = [] } = request
  const options = videoOptions(provider, mode, audio)
  const cap: VideoCapability = catalog[provider]
  if (typeof prompt !== 'string' || !prompt.trim() || [...prompt].length > cap.promptLimit)
    throw new Error('提示词为空或过长')
  if (!options.durations.includes(duration)) throw new Error('视频时长无效')
  if (resolution !== undefined && !options.resolutions.includes(resolution)) throw new Error('分辨率不受支持')
  if (audio !== undefined && (!cap.audio || typeof audio !== 'boolean')) throw new Error('声音参数不受支持')
  if (ratio !== undefined && !options.ratios.includes(ratio)) throw new Error('画幅与生成方式不匹配')
  if (!Array.isArray(media) || (mode === 'text') !== (media.length === 0))
    throw new Error('素材与生成方式不匹配')
  const counts = new Map<MediaRole, number>()
  for (const item of media as readonly MediaInput[]) {
    checkKeys(item, ['type', 'url'])
    const { type, url } = item
    if (typeof type !== 'string' || !Object.hasOwn(cap.limits, type) || !validMediaUrl(url))
      throw new Error('素材类型或 HTTPS 地址无效')
    const frame = type === 'first_frame' || type === 'last_frame'
    if (frame !== (mode === 'frames') || (mode === 'extend' && type !== 'reference_video'))
      throw new Error('素材组合无效')
    const count = (counts.get(type) ?? 0) + 1
    if (count > (cap.limits[type] ?? 0)) throw new Error('素材数量超限')
    counts.set(type, count)
  }
  if (mode === 'frames' && !cap.tailOnly && !counts.has('first_frame')) throw new Error('需要首帧')
  if (mode === 'edit' && !counts.has('reference_video')) throw new Error('编辑需要原视频')
}
