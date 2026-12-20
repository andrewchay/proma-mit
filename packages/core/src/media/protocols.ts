import { catalog, videoOptions, type VideoProvider, type VideoRequest } from './catalog.ts'

const regions = [
  'cn-beijing',
  'ap-southeast-1',
  'ap-northeast-1',
  'eu-central-1',
  'us-east-1',
  'cn-hongkong',
] as const
export type VideoChannel =
  | { provider: 'happywan'; plan?: 'standard'; workspace: string; region: (typeof regions)[number] }
  | { provider: 'happywan'; plan: 'token' }
  | { provider: 'seedance' | 'minimax' | 'kling' }

export function endpoint(channel: VideoChannel): string {
  switch (channel.provider) {
    case 'happywan':
      if (channel.plan === 'token') return 'https://token-plan.cn-beijing.maas.aliyuncs.com/api/v1'
      if (
        (channel.plan !== undefined && channel.plan !== 'standard') ||
        !regions.includes(channel.region) ||
        typeof channel.workspace !== 'string' ||
        !/^[a-z0-9][a-z0-9-]{0,62}$/.test(channel.workspace) ||
        channel.workspace === 'token-plan'
      ) {
        throw new Error('请核对百炼业务空间和地域')
      }
      return 'https://' + channel.workspace + '.' + channel.region + '.maas.aliyuncs.com/api/v1'
    case 'seedance':
      return 'https://ark.cn-beijing.volces.com/api/v3'
    case 'minimax':
      return 'https://api.minimax.cn/v2'
    case 'kling':
      return 'https://api-singapore.klingai.com'
    default:
      throw new Error('未登记的视频渠道')
  }
}

export function submission(provider: VideoProvider, request: VideoRequest) {
  const { mode, prompt, duration, audio, media = [] } = request
  const { model } = catalog[provider]
  const options = videoOptions(provider, mode, audio)
  const resolution = request.resolution ?? options.resolutions[0]!
  const ratio = request.ratio ?? options.ratios[0]!
  const inputs = media.map(({ type, url }) => ({ type, url }))
  switch (provider) {
    case 'happywan':
      return {
        path: '/services/aigc/video-generation/video-synthesis',
        body: {
          model,
          input: inputs.length ? { prompt, media: inputs } : { prompt },
          parameters: {
            reference_task_type: mode === 'text' || mode === 'frames' ? 'auto' : mode,
            resolution: resolution.toUpperCase(),
            ratio,
            duration,
            audio,
          },
        },
      }
    case 'seedance': {
      const refs = inputs.map(({ type: role, url }) => {
        const type =
          role === 'reference_audio' ? 'audio_url' : role === 'reference_video' ? 'video_url' : 'image_url'
        return { type, role, [type]: { url } }
      })
      return {
        path: '/contents/generations/tasks',
        body: {
          model,
          content: [{ type: 'text', text: prompt }, ...refs],
          resolution,
          ratio,
          duration,
          generate_audio: audio,
        },
      }
    }
    case 'minimax':
      return {
        path: '/video_generation',
        body: {
          model,
          duration,
          resolution: resolution.toUpperCase(),
          ...(mode === 'text' ? { ratio } : {}),
          content: [
            { type: 'text', text: prompt },
            ...inputs.map(({ url }) => ({
              type: 'image_url',
              image_url: { url },
              role: 'first_frame',
            })),
          ],
        },
      }
    case 'kling': {
      const text = mode === 'text'
      return {
        path: (text ? '/text-to-video/' : '/image-to-video/') + model,
        body: {
          ...(text ? { prompt } : { contents: [{ type: 'prompt', text: prompt }, ...inputs] }),
          settings: {
            duration,
            resolution,
            audio: audio ? 'native' : 'off',
            ...(text ? { aspect_ratio: ratio } : {}),
          },
        },
      }
    }
  }
}

export function queryPath(provider: VideoProvider, id: string): string {
  switch (provider) {
    case 'happywan':
      return '/tasks/' + id
    case 'seedance':
      return '/contents/generations/tasks/' + id
    case 'minimax':
      return '/query/video_generation/' + id
    case 'kling':
      return '/tasks?task_ids=' + id
  }
}
