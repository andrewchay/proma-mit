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
export interface LocalVideoRequirements {
  minimumFreeVramBytes?: number
  modelInputs?: readonly { nodeId: string; input: string }[]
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

function modelChoices(metadata: Record<string, unknown>, inputName: string): unknown[] | undefined {
  const inputs = object(metadata.input)
  const field = object(inputs.required)[inputName] ?? object(inputs.optional)[inputName]
  if (!Array.isArray(field)) return
  if (Array.isArray(field[0])) return field[0]
  if (field[0] === 'COMBO') {
    const choices = object(field[1]).options
    if (Array.isArray(choices)) return choices
  }
}

function primaryFreeVram(devices: unknown[]): number | undefined {
  // ComfyUI 将当前主设备放在首位，空闲的备用 GPU 不能替主设备通过预检。
  const { type, vram_free: bytes } = object(devices[0])
  if (
    typeof type === 'string' &&
    type !== 'cpu' &&
    typeof bytes === 'number' &&
    Number.isSafeInteger(bytes) &&
    bytes >= 0
  )
    return bytes
}

interface ProbeIssue {
  kind:
    | 'memory-unknown'
    | 'insufficient-memory'
    | 'missing-node'
    | 'api-node'
    | 'model-unverified'
    | 'missing-model'
  node?: string
  input?: string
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
  async function probe(requirements: LocalVideoRequirements = {}, signal?: AbortSignal) {
    const { minimumFreeVramBytes, modelInputs = [] } = requirements
    if (
      (minimumFreeVramBytes !== undefined &&
        (!Number.isSafeInteger(minimumFreeVramBytes) || minimumFreeVramBytes < 1)) ||
      !Array.isArray(modelInputs) ||
      modelInputs.some(
        (entry) =>
          !entry ||
          typeof entry.nodeId !== 'string' ||
          typeof entry.input !== 'string' ||
          !Object.hasOwn(graph, entry.nodeId) ||
          typeof graph[entry.nodeId]?.inputs[entry.input] !== 'string',
      )
    )
      throw new Error('本地预检要求无效')

    const classes = [...new Set(Object.values(graph).map((node) => node.class_type))]
    if (
      classes.length > 64 ||
      classes.some(
        (name) =>
          typeof name !== 'string' ||
          !name.trim() ||
          /[\u0000-\u001f/\\]/.test(name) ||
          name === '.' ||
          name === '..',
      )
    )
      throw new Error('预检节点类型无效或过多')
    signal?.throwIfAborted()
    const timeout = AbortSignal.timeout(5000)
    const active = signal ? AbortSignal.any([signal, timeout]) : timeout
    const issues: ProbeIssue[] = []
    let freeVramBytes: number | undefined
    try {
      const stats = await read('/system_stats', active)
      if (!Array.isArray(stats.devices)) return { status: 'unavailable' } as const
      freeVramBytes = primaryFreeVram(stats.devices)
      if (minimumFreeVramBytes !== undefined) {
        if (freeVramBytes === undefined) issues.push({ kind: 'memory-unknown' })
        else if (freeVramBytes < minimumFreeVramBytes) issues.push({ kind: 'insufficient-memory' })
      }

      const manifests = new Map<string, Record<string, unknown>>()
      for (const node of classes) {
        const result = await read('/object_info/' + encodeURIComponent(node), active)
        const metadata = object(result[node])
        if (!Object.keys(metadata).length) issues.push({ kind: 'missing-node', node })
        else if (metadata.api_node === true) issues.push({ kind: 'api-node', node })
        manifests.set(node, metadata)
      }

      for (const { nodeId, input } of modelInputs) {
        const node = graph[nodeId]!
        const metadata = manifests.get(node.class_type)!
        if (!Object.keys(metadata).length) continue
        const choices = modelChoices(metadata, input)
        if (!choices) issues.push({ kind: 'model-unverified', node: nodeId, input })
        else if (!choices.includes(node.inputs[input]))
          issues.push({ kind: 'missing-model', node: nodeId, input })
      }
      return { status: issues.length ? 'blocked' : 'ready', freeVramBytes, issues } as const
    } catch {
      signal?.throwIfAborted()
      return { status: 'unavailable' } as const
    }
  }

  return {
    probe,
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
      const response = await send('/queue', signal, { delete: [id] })
      void response.body?.cancel().catch(() => {})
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
