import { createHash } from 'node:crypto'
import { object, requireText } from './cloud.ts'
import { saveAsset } from './assets.ts'
import { validTaskId } from './receipts.ts'
import { VideoSubmissionError } from './provider.ts'

interface NodeSpec {
  class_type: string
  inputs: Record<string, unknown>
}
type Graph = Record<string, NodeSpec>
export interface LocalProfile {
  family: 'wan' | 'ltx'
  graph: Graph
  digest: string
  promptNode: string
  outputNode: string
  port?: number
}
export interface LocalTask {
  id: string
  endpoint: string
  family: LocalProfile['family']
  digest: string
  outputNode: string
  promptNode: string
}
export function workflowDigest({
  graph,
  family,
  port = 8188,
  promptNode,
  outputNode,
}: Omit<LocalProfile, 'digest'>) {
  return createHash('sha256')
    .update(JSON.stringify({ family, port, promptNode, outputNode, graph }))
    .digest('hex')
}
function outputFile(value: unknown) {
  const { filename, subfolder, type } = object(value)
  if (
    type !== 'output' ||
    typeof filename !== 'string' ||
    !/^[-a-zA-Z0-9_. ]+\.mp4$/i.test(filename) ||
    typeof subfolder !== 'string' ||
    (subfolder !== '' && !subfolder.split('/').every((p) => /^[-a-zA-Z0-9_ ]+$/.test(p)))
  )
    return
  return { filename, subfolder, type: 'output' }
}

// 仅接收本机用户预先审阅并锁定摘要的 API 格式工作流。调用方不得从模型消息中直接构造配置。
export function createLocalVideo(
  profile: LocalProfile,
  fetcher: (url: string, init: RequestInit) => Promise<Response> = fetch,
  isRecorded?: (task: Readonly<LocalTask>) => boolean,
) {
  const { family, graph, port = 8188, digest, promptNode, outputNode } = structuredClone(profile)
  if (
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    !['wan', 'ltx'].includes(family) ||
    workflowDigest(profile) !== digest ||
    graph[promptNode]?.class_type !== 'CLIPTextEncode' ||
    typeof graph[promptNode]?.inputs.text !== 'string' ||
    !['SaveVideo', 'VHS_VideoCombine'].includes(graph[outputNode]?.class_type ?? '')
  )
    throw new Error('工作流版本或节点无效')
  const endpoint = 'http://127.0.0.1:' + port
  const issued = new Set<string>()
  const binding = { family, endpoint, digest, promptNode, outputNode }
  function check(task: LocalTask) {
    if (
      !validTaskId(task.id) ||
      Object.entries(binding).some(([key, value]) => task[key as keyof LocalTask] !== value)
    )
      throw new Error('本地任务来源不匹配')
    if (!issued.has(task.id) && isRecorded?.({ ...binding, id: task.id }) !== true)
      throw new Error('缺少本地任务记录')
    return task.id
  }
  async function send(path: string, signal?: AbortSignal, body?: object) {
    const timeout = AbortSignal.timeout(60000)
    const response = await fetcher(endpoint + path, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      redirect: 'error',
      credentials: 'omit',
    })
    if (!response.ok || response.redirected) throw new Error('本地引擎未返回有效响应')
    return response
  }
  async function read(path: string, signal?: AbortSignal) {
    const data = object(await (await send(path, signal)).json())
    signal?.throwIfAborted()
    return data
  }
  async function queue(id: string, signal?: AbortSignal) {
    const data = await read('/queue', signal)
    function has(rows: unknown) {
      return Array.isArray(rows) && rows.some((row) => Array.isArray(row) && row[1] === id)
    }
    if (has(data.queue_running)) return 'running'
    if (has(data.queue_pending)) return 'queued'
    return 'unknown'
  }
  async function query(task: LocalTask, signal?: AbortSignal) {
    const id = check(task)
    signal?.throwIfAborted()
    try {
      const history = await read('/history/' + id, signal)
      if (!Object.hasOwn(history, id)) return { status: await queue(id, signal) } as const
      const entry = object(history[id])
      const state = object(entry.status)
      if (state.status_str === 'error') return { status: 'failed' } as const
      if (state.completed === true && state.status_str === 'success') {
        const output = object(object(entry.outputs)[outputNode])
        const files = [output.images, output.videos, output.gifs].flatMap((items) =>
          Array.isArray(items) ? items.map(outputFile).filter((file) => !!file) : [],
        )
        if (files.length === 1) return { status: 'succeeded', file: files[0]! } as const
      }
    } catch {
      signal?.throwIfAborted()
    }
    return { status: 'unknown' } as const
  }
  return {
    async submit(prompt: string, signal?: AbortSignal): Promise<LocalTask> {
      requireText(prompt, 5000)
      signal?.throwIfAborted()
      const copy = structuredClone(graph)
      copy[promptNode]!.inputs.text = prompt
      try {
        const { prompt_id: id } = object(await (await send('/prompt', signal, { prompt: copy })).json())
        if (validTaskId(id)) {
          issued.add(id)
          return { ...binding, id }
        }
      } catch {
        throw new VideoSubmissionError('transport')
      }
      throw new VideoSubmissionError('invalid-response')
    },
    query,
    async cancelPending(task: LocalTask, signal?: AbortSignal) {
      const id = check(task)
      const status = await queue(id, signal)
      if (status !== 'queued') return status
      await send('/queue', signal, { delete: [id] })
      return 'requested'
    },
    async collect(task: LocalTask, root: string, maxBytes: number, signal?: AbortSignal) {
      const result = await query(task, signal)
      if (result.status !== 'succeeded') throw new Error('尚无可取回的本地成片')
      const response = await send('/view?' + new URLSearchParams(result.file), signal)
      return saveAsset(root, response, { kind: 'video', maxBytes }, signal)
    },
  }
}
