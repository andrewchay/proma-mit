import { createVideoProvider, type VideoChannel } from './provider.ts'

interface HttpOptions {
  channelId: string
  apiKey: string
  fetcher?: (url: string, init: RequestInit) => Promise<Response>
}

/** 仅供已获授权的主进程使用。固定端点，禁止跟随重定向，不暴露凭据给任务记录。 */
export function createHttpVideoProvider(channel: VideoChannel, options: HttpOptions) {
  const { channelId, apiKey, fetcher = fetch } = options
  if (!apiKey || /\s/.test(apiKey)) throw new Error('视频渠道凭据无效')
  if (channel.provider === 'happywan' && (channel.plan === 'token') !== apiKey.startsWith('sk-sp-')) {
    throw new Error('百炼凭据与套餐不匹配')
  }
  return createVideoProvider(
    channel,
    ({ url, method, headers, body, signal }) => {
      const timeout = AbortSignal.timeout(30_000)
      return fetcher(url, {
        method,
        redirect: 'error',
        credentials: 'omit',
        headers: { ...headers, Authorization: 'Bearer ' + apiKey },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      })
    },
    channelId,
  )
}
