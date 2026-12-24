import { catalog, validateVideo, type VideoRequest } from './catalog.ts'
import { endpoint, queryPath, submission, type VideoChannel } from './protocols.ts'
import { createdId, receipt, validTaskId, type VideoResult } from './receipts.ts'

export type { VideoChannel, VideoResult }

export class VideoSubmissionError extends Error {
  constructor(
    readonly kind: 'http' | 'transport' | 'invalid-response',
    readonly httpStatus?: number,
  ) {
    super('提交结果未知，请先对账，禁止自动重发')
  }
}

export interface VideoTask {
  channelId: string
  endpoint: string
  model: string
  taskId: string
}

export interface VideoCall {
  method: 'POST' | 'GET'
  url: string
  headers: Record<string, string>
  body?: object
  signal?: AbortSignal
}

// 由主进程在授权后注入渠道专属传输。协议层不读密钥、不触发轮询、不自动重试。
export type VideoTransport = (call: VideoCall) => Promise<Response>

export function createVideoProvider(channel: VideoChannel, transport: VideoTransport, channelId: string) {
  if (typeof channelId !== 'string' || !channelId.trim()) throw new Error('缺少渠道标识')
  const base = endpoint(channel)
  const { provider } = channel
  const model = catalog[provider].model

  async function submit(request: VideoRequest, signal?: AbortSignal): Promise<VideoTask> {
    validateVideo(provider, request)
    signal?.throwIfAborted()
    const { path, body } = submission(provider, request)
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (provider === 'happywan') headers['X-DashScope-Async'] = 'enable'
    // 发出后断网或取消仍可能已计费。缺回执时交由上层对账，不能重新创建。
    let response: Response
    try {
      response = await transport({ method: 'POST', url: base + path, headers, body, signal })
    } catch {
      throw new VideoSubmissionError('transport')
    }
    if (!response.ok || response.redirected) {
      void response.body?.cancel().catch(() => {})
      throw new VideoSubmissionError('http', response.status)
    }
    const taskId = createdId(provider, await response.json().catch(() => null), model)
    if (!validTaskId(taskId)) throw new VideoSubmissionError('invalid-response')
    // 创建后即使用户取消也要保留任务标识，以便对账。
    return { channelId, endpoint: base, model, taskId }
  }

  async function query(task: VideoTask, signal?: AbortSignal): Promise<VideoResult> {
    const { taskId } = task
    if (
      task.channelId !== channelId ||
      task.endpoint !== base ||
      task.model !== model ||
      !validTaskId(taskId)
    ) {
      throw new Error('视频任务与渠道、端点或模型不匹配')
    }
    signal?.throwIfAborted()
    try {
      const response = await transport({
        method: 'GET',
        url: base + queryPath(provider, taskId),
        headers: {},
        signal,
      })
      signal?.throwIfAborted()
      if (!response.ok || response.redirected) {
        void response.body?.cancel().catch(() => {})
        return { status: 'unknown', errorKind: 'http', httpStatus: response.status }
      }
      const data: unknown = await response.json().catch(() => null)
      signal?.throwIfAborted()
      if (data === null) return { status: 'unknown', errorKind: 'invalid-response' }
      return receipt(provider, taskId, data, model)
    } catch {
      signal?.throwIfAborted()
      return { status: 'unknown', errorKind: 'transport' }
    }
  }

  return { submit, query }
}
