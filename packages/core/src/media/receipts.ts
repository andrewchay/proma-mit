import { validMediaUrl, type VideoProvider } from './catalog.ts'

export type VideoResult = (
  | { status: 'queued' | 'running' | 'failed' | 'cancelled' | 'expired' | 'unknown' }
  | { status: 'succeeded'; url: string }
) & {
  association?: 'request-only'
  httpStatus?: number
  errorKind?: 'http' | 'transport' | 'invalid-response'
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

export function validTaskId(id: unknown): id is string {
  return typeof id === 'string' && /^[a-zA-Z0-9_-]{1,256}$/.test(id)
}

function matchesIfPresent(expected: string, actual: unknown): boolean {
  return actual === undefined || expected === actual
}

export function createdId(provider: VideoProvider, value: unknown, model: string): unknown {
  const body = record(value)
  switch (provider) {
    case 'happywan':
      return !body.code && matchesIfPresent(model, body.model) ? record(body.output).task_id : undefined
    case 'seedance':
      return !body.error && matchesIfPresent(model, body.model) ? body.id : undefined
    case 'minimax':
      return (!body.base_resp || record(body.base_resp).status_code === 0) && !body.error
        ? body.task_id
        : undefined
    case 'kling':
      return body.code === 0 && matchesIfPresent(model, record(body.data).model) ? record(body.data).id : undefined
  }
}

function result(state: unknown, url: unknown): VideoResult {
  switch (typeof state === 'string' ? state.toLowerCase() : '') {
    case 'submitted':
    case 'pending':
    case 'queued':
      return { status: 'queued' }
    case 'running':
    case 'processing':
      return { status: 'running' }
    case 'failed':
      return { status: 'failed' }
    case 'canceled':
    case 'cancelled':
      return { status: 'cancelled' }
    case 'succeeded':
      if (validMediaUrl(url)) return { status: 'succeeded', url }
  }
  return { status: 'unknown' }
}

export function receipt(provider: VideoProvider, id: string, value: unknown, model: string): VideoResult {
  const body = record(value)
  switch (provider) {
    case 'happywan': {
      const output = record(body.output)
      if (output.task_id !== id || !matchesIfPresent(model, body.model)) return { status: 'unknown' }
      return result(output.task_status, output.video_url)
    }
    case 'seedance':
      if (body.id !== id || !matchesIfPresent(model, body.model)) return { status: 'unknown' }
      if (body.status === 'expired') return { status: 'expired' }
      return result(body.status, record(body.content).video_url)
    case 'minimax': {
      const task = record(body.task)
      const ids = [body.task_id, task.task_id, task.id].filter((key) => key !== undefined)
      if (
        (body.base_resp && record(body.base_resp).status_code !== 0) ||
        !matchesIfPresent(model, task.model) ||
        !matchesIfPresent('generation', task.task_type) ||
        ids.some((key) => key !== id)
      )
        return { status: 'unknown' }
      const state = result(task.status, record(task.content).url)
      // 部分 V2 回执只依赖查询路径，独立验收不能据此声称供应商回传了匹配的 ID。
      return ids.length ? state : { ...state, association: 'request-only' }
    }
    case 'kling': {
      if (body.code !== 0 || !Array.isArray(body.data)) return { status: 'unknown' }
      const matches = body.data.map(record).filter((item) => item.id === id)
      if (matches.length !== 1 || !matchesIfPresent(model, matches[0]!.model)) return { status: 'unknown' }
      const { status, outputs } = matches[0]!
      const videos = Array.isArray(outputs)
        ? outputs.map(record).filter((item) => item.type === 'video')
        : []
      return result(status, videos.length === 1 ? videos[0]!.url : undefined)
    }
  }
}
