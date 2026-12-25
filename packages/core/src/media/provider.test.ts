import { expect, test } from 'bun:test'
import { createVideoProvider, type VideoChannel, type VideoTransport } from './provider.ts'
import type { VideoRequest } from './catalog.ts'

const url = 'https://example.org/video.mp4'
const request: VideoRequest = { mode: 'text', prompt: '流星', duration: 5, ratio: '9:16' }
const wan: VideoChannel = { provider: 'happywan', region: 'cn-beijing', workspace: 'ws-test' }
const samples: Array<[VideoChannel, unknown, unknown, string, string]> = [
  [
    wan,
    { output: { task_id: '123' } },
    { output: { task_id: '123', task_status: 'SUCCEEDED', video_url: url } },
    '/video-generation/video-synthesis',
    '/tasks/123',
  ],
  [
    { provider: 'seedance' },
    { id: '123' },
    { id: '123', status: 'succeeded', content: { video_url: url } },
    '/contents/generations/tasks',
    '/contents/generations/tasks/123',
  ],
  [
    { provider: 'minimax' },
    { task_id: '123' },
    { task: { status: 'succeeded', content: { url } } },
    '/v2/video_generation',
    '/v2/query/video_generation/123',
  ],
  [
    { provider: 'kling' },
    { code: 0, data: { id: '123' } },
    { code: 0, data: [{ id: '123', status: 'succeeded', outputs: [{ type: 'video', url }] }] },
    '/text-to-video/kling-2.6',
    '/tasks?task_ids=123',
  ],
]

function fixture(channel: VideoChannel, ...results: unknown[]) {
  const calls: Parameters<VideoTransport>[0][] = []
  const client = createVideoProvider(
    channel,
    async (call) => {
      calls.push(call)
      return Response.json(results.shift())
    },
    'channel-a',
  )
  return { client, calls }
}

for (const [channel, created, result, post, get] of samples) {
  test(channel.provider + ' 仅提交一次，序列化恢复后只查原任务', async () => {
    const { client, calls } = fixture(channel, created, result)
    const task = await client.submit(request)
    expect(task.taskId).toBe('123')
    expect(await client.query(JSON.parse(JSON.stringify(task)))).toMatchObject({ status: 'succeeded', url })
    expect(calls.map((call) => call.method)).toEqual(['POST', 'GET'])
    expect(calls[0]!.url.endsWith(post)).toBe(true)
    expect(calls[1]!.url.endsWith(get)).toBe(true)
  })
}

test('HappyWan 区分标准 API 与套餐，编辑和延长只发送明确参数', async () => {
  const { client, calls } = fixture(wan, { output: { task_id: 'a' } })
  const media = [{ type: 'reference_video', url }] as const
  const task = await client.submit({ mode: 'edit', media, prompt: '换色', duration: -1 })
  expect(calls[0]).toMatchObject({
    headers: { 'X-DashScope-Async': 'enable' },
    body: {
      model: 'happywan',
      input: { media },
      parameters: { reference_task_type: 'edit', ratio: 'adaptive', duration: -1 },
    },
  })
  expect(calls[0]!.url).toStartWith('https://ws-test.cn-beijing.')
  const plan = fixture({ provider: 'happywan', plan: 'token' }, { output: { task_id: 'b' } })
  await expect(plan.client.query(task)).rejects.toThrow()
  await plan.client.submit({ mode: 'extend', media, prompt: '向后延长', duration: 10 })
  expect(plan.calls).toHaveLength(1)
  expect(plan.calls[0]!.url).toStartWith('https://token-plan.cn-beijing.')
  expect(plan.calls[0]!.body).toMatchObject({ parameters: { reference_task_type: 'extend' } })
})

test('首帧请求遵循各家输入格式', async () => {
  const image: VideoRequest = {
    mode: 'frames',
    duration: 5,
    prompt: '转身',
    media: [{ type: 'first_frame', url }],
  }
  for (const [channel, created] of samples) {
    const { client, calls } = fixture(channel, created)
    await client.submit(image)
    const { body } = calls[0]!
    switch (channel.provider) {
      case 'happywan':
        expect(body).toMatchObject({ input: { media: image.media } })
        break
      case 'minimax':
        expect(body).not.toHaveProperty('ratio')
        expect(body).toHaveProperty('content.1.role', 'first_frame')
        break
      case 'seedance':
        expect(body).toHaveProperty('content.1.image_url.url', url)
        expect(body).toHaveProperty('ratio', 'adaptive')
        break
      case 'kling':
        expect(calls[0]!.url).toEndWith('/image-to-video/kling-2.6')
        expect(body).toHaveProperty('contents.1.type', 'first_frame')
    }
  }
})

test('未知提交不重发，错误不透传上游敏感文本', async () => {
  let count = 0
  const client = createVideoProvider(
    wan,
    async () => {
      count++
      throw new Error('secret')
    },
    'channel-a',
  )
  await expect(client.submit(request)).rejects.toThrow('提交结果未知')
  expect(count).toBe(1)
})

test('查询时拒绝跨渠道、跨模型、无效 ID，不产生网络调用', async () => {
  const { client, calls } = fixture(wan, { output: { task_id: 'abc' } })
  const task = await client.submit(request)
  for (const patch of [
    { channelId: 'other' },
    { model: 'other' },
    { taskId: '../abc' },
    { taskId: 'abc?x=y' },
  ]) {
    await expect(client.query({ ...task, ...patch })).rejects.toThrow()
  }
  expect(calls).toHaveLength(1)
})

test('成功缺片、错误任务、过期、非 HTTPS 和状态不明均不得报成功', async () => {
  const output = { task_id: 'abc', task_status: 'SUCCEEDED', video_url: url }
  const { client, calls } = fixture(
    wan,
    { output },
    ...[
      { video_url: undefined },
      { task_id: 'other' },
      { task_status: 'UNKNOWN' },
      { video_url: 'file:///tmp/a' },
      { task_status: 'new' },
    ].map((patch) => ({ output: { ...output, ...patch } })),
  )
  const task = await client.submit(request)
  for (let i = 0; i < 5; i++) expect(await client.query(task)).toEqual({ status: 'unknown' })
  expect(calls.filter((call) => call.method === 'POST')).toHaveLength(1)
})

test('Seedance 保留素材角色、音轨选项和排队、运行、取消、失败状态', async () => {
  const { client, calls } = fixture(
    { provider: 'seedance' },
    { id: 'a' },
    ...['queued', 'running', 'cancelled', 'failed'].map((status) => ({ id: 'a', status })),
  )
  const task = await client.submit({
    ...request,
    mode: 'reference',
    audio: true,
    duration: 30,
    media: [
      { type: 'reference_audio', url },
      { type: 'reference_image', url },
      { type: 'reference_video', url },
    ],
  })
  expect(calls[0]!.body).toMatchObject({
    duration: 30,
    generate_audio: true,
    content: [
      { type: 'text', text: request.prompt },
      { type: 'audio_url', role: 'reference_audio', audio_url: { url } },
      { type: 'image_url', role: 'reference_image', image_url: { url } },
      { type: 'video_url', role: 'reference_video', video_url: { url } },
    ],
  })
  for (const status of ['queued', 'running', 'cancelled', 'failed'] as const)
    expect(await client.query(task)).toEqual({ status })
})

test('可灵批量查询按任务 ID 匹配，拒绝重复或业务错误', async () => {
  const target = { id: 'a', status: 'succeeded', outputs: [{ type: 'video', url }] }
  const { client, calls } = fixture(
    { provider: 'kling' },
    { code: 0, data: { id: 'a' } },
    { code: 0, data: [{ id: 'b', status: 'failed' }, target] },
    { code: 0, data: [target, target] },
    { code: 1, data: [target] },
  )
  const task = await client.submit({ ...request, audio: true })
  expect(calls[0]!.body).toMatchObject({ settings: { audio: 'native', resolution: '1080p' } })
  expect(await client.query(task)).toEqual({ status: 'succeeded', url })
  expect(await client.query(task)).toEqual({ status: 'unknown' })
  expect(await client.query(task)).toEqual({ status: 'unknown' })
})

test('调用前已取消或素材不合法时零请求，拒绝伪造业务空间', async () => {
  const { client, calls } = fixture(wan)
  await expect(client.submit(request, AbortSignal.abort())).rejects.toThrow()
  await expect(client.submit({ ...request, duration: 46 })).rejects.toThrow()
  expect(calls).toHaveLength(0)
  expect(() => fixture({ provider: 'happywan', workspace: 'evil.org/', region: 'cn-beijing' })).toThrow()
})

test('MiniMax 仅按请求关联的回执需要标识，显式 ID 冲突时禁止使用', async () => {
  const task = { status: 'succeeded', content: { url } }
  const { client } = fixture(
    { provider: 'minimax' },
    { task_id: 'abc' },
    { task },
    { task: { ...task, task_id: 'other' } },
  )
  const ref = await client.submit(request)
  expect(await client.query(ref)).toEqual({ status: 'succeeded', url, association: 'request-only' })
  expect(await client.query(ref)).toEqual({ status: 'unknown' })
})

test('取消后迟到的创建保留对账 ID，迟到查询不再交付', async () => {
  const submit = new AbortController()
  const query = new AbortController()
  const client = createVideoProvider(
    wan,
    async ({ method }) => {
      if (method === 'POST') submit.abort()
      else query.abort()
      return Response.json({ output: { task_id: 'a', task_status: 'SUCCEEDED', video_url: url } })
    },
    'channel-a',
  )
  const task = await client.submit(request, submit.signal)
  expect(task.taskId).toBe('a')
  await expect(client.query(task, query.signal)).rejects.toThrow()
})

test('限流与鉴权失败保留状态码，不回传错误正文', async () => {
  const client = createVideoProvider(
    wan,
    async ({ method }) => new Response('secret', { status: method === 'POST' ? 429 : 403 }),
    'channel-a',
  )
  await expect(client.submit(request)).rejects.toMatchObject({ kind: 'http', httpStatus: 429 })
  const task = await fixture(wan, { output: { task_id: 'a' } }).client.submit(request)
  expect(await client.query(task)).toEqual({ status: 'unknown', errorKind: 'http', httpStatus: 403 })
})

test('HappyWan 套餐支持自适应时长与画幅，恢复时保留原端点及型号', async () => {
  const channel = { provider: 'happywan', plan: 'token' } as const
  const { client, calls } = fixture(channel, { output: { task_id: 'old' } })
  const task = await client.submit({ ...request, ratio: 'adaptive', duration: -1 })
  expect(calls[0]!.body).toMatchObject({ parameters: { duration: -1, ratio: 'adaptive' } })
  const restored = fixture(channel, { model: 'happywan', output: { task_id: 'old', task_status: 'SUCCEEDED', video_url: url } })
  expect(await restored.client.query(structuredClone(task))).toEqual({ status: 'succeeded', url })
  expect(restored.calls.map(call => call.method)).toEqual(['GET'])
})

test('Seedance 的历史超时返回终态，已有回执的错误型号不得替代', async () => {
  const seedance = { provider: 'seedance' } as const
  const { client } = fixture(seedance, { id: 'old' })
  const task = await client.submit(request)
  const restored = fixture(seedance,
    { id: 'old', status: 'expired' },
    { id: 'old', model: 'doubao-seedance-2-6', status: 'succeeded', content: { video_url: url } },
  )
  expect(await restored.client.query(task)).toEqual({ status: 'expired' })
  expect(await restored.client.query(task)).toEqual({ status: 'unknown' })
  expect(restored.calls.map(call => call.method)).toEqual(['GET', 'GET'])
})

test('MiniMax H3 只使用任务类型与模型都匹配的成片，保留旧回执关联方式', async () => {
  const channel = { provider: 'minimax' } as const
  const { client } = fixture(channel, { task_id: 'old' })
  const ref = await client.submit(request)
  const task = { id: 'old', model: 'MiniMax-H3', status: 'succeeded', content: { url }, task_type: 'generation' }
  const restored = fixture(channel,
    { task: { ...task, task_type: 'regeneration' } },
    { task: { ...task, model: 'another' } },
    { task, base_resp: { status_code: 1001 } },
    { task },
  )
  for (let index = 0; index < 3; index++) expect(await restored.client.query(ref)).toEqual({ status: 'unknown' })
  expect(await restored.client.query(ref)).toEqual({ status: 'succeeded', url })
  expect(restored.calls.every(call => call.method === 'GET')).toBe(true)
})

test('可灵按旧模型恢复后拒绝跨模型和多个不明确的输出', async () => {
  const channel = { provider: 'kling' } as const
  const { client } = fixture(channel, { code: 0, data: { id: 'old' } })
  const ref = await client.submit(request)
  const item = { id: 'old', status: 'succeeded', outputs: [{ type: 'video', url }] }
  const restored = fixture(channel,
    { code: 0, data: [{ ...item, model: 'kling-3.0' }] },
    { code: 0, data: [{ ...item, outputs: [...item.outputs, { type: 'video', url: url + '?b' }] }] },
    { code: 0, data: [{ ...item, model: 'kling-2.6' }] },
  )
  expect(await restored.client.query(ref)).toEqual({ status: 'unknown' })
  expect(await restored.client.query(ref)).toEqual({ status: 'unknown' })
  expect(await restored.client.query(ref)).toEqual({ status: 'succeeded', url })
})
