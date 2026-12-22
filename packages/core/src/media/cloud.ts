import { VideoSubmissionError } from './provider.ts'
export interface CloudOptions {
  channelId: string
  key: string
  fetcher?: (url: string, init: RequestInit) => Promise<Response>
}
export function object(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}
export function requireText(value: unknown, max: number): asserts value is string {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new Error('文本为空或超限')
}
export function seconds(value: number, min: number, max: number) {
  if (!Number.isInteger(value) || value < min || value > max) throw new Error('时长越界')
}
export class MediaQueryError extends Error {
  constructor(
    readonly kind: 'http' | 'transport' | 'invalid-response',
    readonly httpStatus?: number,
  ) {
    super('查询未完成，请保留原任务标识')
  }
}
export function cloud(
  options: CloudOptions,
  base: string,
  extra: Record<string, string> = {},
  googleKey = false,
) {
  const { key, channelId, fetcher = fetch } = options
  requireText(channelId, 256)
  requireText(key, 8192)
  if (/\s/.test(key)) throw new Error('凭据格式错误')
  const headers: Record<string, string> = { 'Content-Type': 'application/json', ...extra }
  if (googleKey) headers['x-goog-api-key'] = key
  else headers.Authorization = 'Bearer ' + key
  return async (path: string, body: object | undefined, signal?: AbortSignal, query = false) => {
    signal?.throwIfAborted()
    const timeout = AbortSignal.timeout(300000)
    let response: Response
    try {
      response = await fetcher(base + path, {
        method: body ? 'POST' : 'GET',
        headers: { ...headers },
        redirect: 'error',
        credentials: 'omit',
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        body: body ? JSON.stringify(body) : undefined,
      })
    } catch {
      if (query) {
        signal?.throwIfAborted()
        throw new MediaQueryError('transport')
      }
      throw new VideoSubmissionError('transport')
    }
    if (!response.ok || response.redirected) {
      void response.body?.cancel().catch(() => {})
      if (query) {
        signal?.throwIfAborted()
        throw new MediaQueryError('http', response.status)
      }
      throw new VideoSubmissionError('http', response.status)
    }
    const data = object(await response.json().catch(() => null))
    if (query) {
      signal?.throwIfAborted()
      if (!Object.keys(data).length) throw new MediaQueryError('invalid-response')
    }
    return data
  }
}
