import { createHash } from 'node:crypto'
import { getAgentTrace } from './agent-trace'

const MAX_RESPONSE_BYTES = 512 * 1024
const MAX_SSE_LINE = 64 * 1024
const END_OF_STREAM_GRACE_MS = 250

/** 只接受确实从响应观察到的工具 ID；工具事件晚到或格式未知时仅按 traceId 关联。 */
function toolIds(json: string): string[] {
  if (!json.includes('"tool_calls"') && !json.includes('"tool_use"') && !json.includes('"function_call"')) return []
  try {
    const body = JSON.parse(json) as {
      choices?: Array<{ delta?: { tool_calls?: Array<{ id?: unknown }> }; message?: { tool_calls?: Array<{ id?: unknown }> } }>
      content_block?: { type?: string; id?: unknown }
      item?: { type?: string; call_id?: unknown }
    }
    const ids = (Array.isArray(body.choices) ? body.choices : []).flatMap((choice) => {
      const tools = choice?.delta?.tool_calls ?? choice?.message?.tool_calls
      return Array.isArray(tools) ? tools.map((tool) => tool?.id) : []
    })
    if (body.content_block?.type === 'tool_use') ids.push(body.content_block.id)
    if (body.item?.type === 'function_call') ids.push(body.item.call_id)
    return ids.filter((id): id is string => typeof id === 'string')
  } catch {
    return []
  }
}

function observeSseEvents(identify: (id: string) => void): (data: Uint8Array) => boolean {
  const decoder = new TextDecoder()
  let tail = ''
  let discarding = false
  let terminal = false
  return (data) => {
    // 跳过超长行，继续识别其后的事件。诊断缓冲区不得随 SSE 内容增长。
    const lines = (tail + decoder.decode(data, { stream: true })).split('\n')
    tail = lines.pop() ?? ''
    for (const line of lines) {
      if (!discarding && line.length <= MAX_SSE_LINE && line.startsWith('data:')) {
        const data = line.slice(5).trim()
        terminal ||= data === '[DONE]' || /"type"\s*:\s*"(?:message_stop|response\.completed|response\.failed|response\.incomplete)"/.test(data)
        for (const id of toolIds(data)) identify(id)
      }
      discarding = false
    }
    if (tail.length > MAX_SSE_LINE || discarding) { tail = ''; discarding = true }
    return terminal
  }
}

/** 在现有模型出口旁路观测。尽量直接传递原响应，通过同一消费流增量计算摘要。 */
export function traceModelFetch(sessionId: string, baseFetch: typeof fetch): typeof fetch {
  const trace = getAgentTrace(sessionId)
  if (!trace) return baseFetch
  return Object.assign(async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const method = init?.method ?? (input instanceof Request ? input.method : undefined)
    if (method?.toUpperCase() !== 'POST') return baseFetch(input, init)
    const requestBody = typeof init?.body === 'string' ? init.body : undefined
    const call = trace.beginCall(requestBody)
    if (!call) return baseFetch(input, init)
    let response: Response
    try {
      response = await baseFetch(input, init)
    } catch (error) {
      call.finish({ transportError: true })
      throw error
    }
    const httpStatus = response.status
    // 重定向可能改写真实出站请求；保留状态，但拒绝声称可完整还原。
    if (!response.body || response.redirected || init?.signal?.aborted) {
      call.finish({ httpStatus, responseComplete: false })
      return response
    }
    const contentType = response.headers.get('content-type')?.split(';', 1)[0]?.trim()
    const hash = createHash('sha256')
    let chunks: Buffer[] | undefined = call.captureRaw ? [] : undefined
    let bytes = 0
    const observe = contentType === 'text/event-stream' ? observeSseEvents(call.identifyTool) : undefined
    let terminal = false
    const ingest = (data: Uint8Array): void => {
      bytes += data.byteLength
      hash.update(data)
      if (bytes > MAX_RESPONSE_BYTES) chunks = undefined
      if (chunks) chunks.push(Buffer.from(data))
      if (observe) terminal = observe(data)
    }
    const finish = (complete: boolean): void => {
      const rawResponse = complete && chunks ? { body: Buffer.concat(chunks, bytes), contentType } : undefined
      call.finish({ httpStatus, responseBytes: bytes, responseHash: hash.digest('hex'), responseComplete: complete, rawResponse })
      chunks = undefined
    }
    const reader = response.body.getReader()
    let finished = false
    const end = (complete: boolean): void => {
      if (finished) return
      finished = true
      finish(complete)
    }
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const chunk = await reader.read()
          if (finished) return
          if (chunk.done) { end(true); controller.close(); return }
          ingest(chunk.value)
          controller.enqueue(chunk.value)
        } catch (error) {
          end(false)
          controller.error(error)
        }
      },
      cancel(reason) {
        // Pi/OpenAI 读到协议终止帧后会取消读取。授权采集时短暂读完剩余字节，
        // 只有确认 HTTP EOF 才算完整。主动停止、未到终止帧或超限时按原语义取消。
        if (terminal && chunks && !init?.signal?.aborted) {
          let timeout: ReturnType<typeof setTimeout>
          const drain = Promise.race([
            new Promise<void>((resolve) => { timeout = setTimeout(resolve, END_OF_STREAM_GRACE_MS) }),
            (async () => {
              try {
                while (!finished && chunks && !init?.signal?.aborted) {
                  const chunk = await reader.read()
                  if (finished) return
                  if (chunk.done) { end(true); return }
                  ingest(chunk.value)
                }
              } catch { /* 未确认完整响应时保留部分记录。 */ }
            })(),
          ]).finally(() => {
            clearTimeout(timeout)
            if (!finished) { end(false); void reader.cancel(reason).catch(() => {}) }
          })
          trace.trackDrain(drain)
          return drain
        }
        end(false)
        return reader.cancel(reason)
      },
    }, { highWaterMark: 0 })
    const observed = new Response(stream, { status: response.status, statusText: response.statusText, headers: response.headers })
    Object.defineProperties(observed, {
      url: { value: response.url }, redirected: { value: response.redirected }, type: { value: response.type },
    })
    return observed
  }, { preconnect: baseFetch.preconnect ?? (() => {}) })
}
