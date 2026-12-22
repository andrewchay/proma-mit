import { test, expect } from 'bun:test'
import { createOmni, createVeo } from './google.ts'
const clip = 'AAAAFGZ0eXBpc29tAAAAAGlzb20='
const prompt = { prompt: '清晨', duration: 6, ratio: '9:16' } as const
const model = 'gemini-omni-1.2-flash'
const content = [{ type: 'video', mime_type: 'video/mp4', data: clip }]
const options = { key: 'fake', channelId: 'g' }
test('Omni 只取模型输出，续改绑定原交互，凭据不入 URL', async () => {
  const calls: RequestInit[] = []
  const api = createOmni({
    ...options,
    fetcher: async (url, init) => {
      expect(url).not.toContain('fake')
      calls.push(init)
      return Response.json({
        id: 'v1_1',
        model,
        status: 'completed',
        steps: [
          { type: 'user_input', content },
          { type: 'model_output', content },
        ],
      })
    },
  })
  const result = await api.generate(prompt)
  expect(result.status).toBe('succeeded')
  await api.generate(prompt, result.task)
  expect(JSON.parse(String(calls[1]!.body))).toMatchObject({
    previous_interaction_id: 'v1_1',
    response_format: { duration: '6s', aspect_ratio: '9:16' },
  })
  await expect(api.generate(prompt, { ...result.task, channelId: 'x' })).rejects.toThrow()
  expect(calls).toHaveLength(2)
})
test('Omni 缺成片提示未知，禁止把输入当结果', async () => {
  const api = createOmni({
    ...options,
    fetcher: async () =>
      Response.json({
        model,
        id: 'abc',
        status: 'completed',
        steps: [{ type: 'user_input', content }],
      }),
  })
  expect((await api.generate(prompt)).status).toBe('unknown')
  await expect(api.generate({ ...prompt, duration: 16 })).rejects.toThrow()
})
test('Veo 只查询同项目长任务，完成时解析内嵌视频', async () => {
  const name =
    'projects/demo-123/locations/us-central1/publishers/google/models/veo-3.1-generate-001/operations/a'
  const responses = [
    { name },
    { name, done: false },
    {
      name,
      done: true,
      response: {
        videos: [{ mimeType: 'video/mp4', bytesBase64Encoded: clip }],
      },
    },
    { name: 'other', done: true, error: {} },
  ]
  const api = createVeo({
    ...options,
    project: 'demo-123',
    fetcher: async (url, init) => {
      if (url.endsWith(':fetchPredictOperation'))
        expect(JSON.parse(String(init.body))).toEqual({ operationName: name })
      return Response.json(responses.shift())
    },
  })
  const task = await api.submit(prompt)
  await expect(api.query({ ...task, name: name.replace('demo-123', 'other') })).rejects.toThrow()
  expect((await api.query(task)).status).toBe('running')
  expect((await api.query(task)).status).toBe('succeeded')
  expect((await api.query(task)).status).toBe('unknown')
})

test('本机取消不能证明供应商已取消，截断 MP4 不能交付', async () => {
  const controller = new AbortController()
  const api = createOmni({
    ...options,
    fetcher: async () => {
      controller.abort()
      return Response.json({
        id: 'v1_1',
        model,
        status: 'completed',
        steps: [
          {
            type: 'model_output',
            content: [{ ...content[0], data: clip.slice(0, 16) }],
          },
        ],
      })
    },
  })
  const result = await api.generate(prompt, undefined, controller.signal)
  expect(result.status).toBe('unknown')
  expect(result.task.id).toBe('v1_1')
  expect((await api.query(result.task)).status).toBe('unknown')
})

test('Veo 首帧只接受经过格式检查的内嵌图，OAuth 渠道恢复沿用原长任务', async () => {
  const name =
    'projects/demo-123/locations/us-central1/publishers/google/models/veo-3.1-generate-001/operations/a'
  const image = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
    'base64',
  )
  const calls: Array<{ url: string; init: RequestInit }> = []
  const cloud = {
    ...options,
    project: 'demo-123',
    fetcher: async (url: string, init: RequestInit) => {
      calls.push({ url, init })
      return Response.json(url.endsWith(':fetchPredictOperation') ? { name, done: false } : { name })
    },
  }
  const api = createVeo(cloud)
  await expect(api.submit({ ...prompt, image: { bytes: image, mimeType: 'image/jpeg' } })).rejects.toThrow(
    '格式',
  )
  expect(calls).toHaveLength(0)
  const task = await api.submit({
    ...prompt,
    image: { bytes: image, mimeType: 'image/png' },
  })
  expect(calls[0]!.init.headers).toMatchObject({
    Authorization: 'Bearer fake',
  })
  expect(JSON.parse(String(calls[0]!.init.body))).toMatchObject({
    instances: [
      {
        prompt: prompt.prompt,
        image: {
          bytesBase64Encoded: image.toString('base64'),
          mimeType: 'image/png',
        },
      },
    ],
  })
  const restored = createVeo(cloud)
  expect(await restored.query(structuredClone(task))).toEqual({
    status: 'running',
  })
  expect(calls.map((call) => call.url.split(':').at(-1))).toEqual([
    'predictLongRunning',
    'fetchPredictOperation',
  ])
})

test('Gemini Omni 重开客户端可读取历史交互，改稿继续传原 ID 与独立 API Key', async () => {
  const calls: RequestInit[] = []
  const config = {
    ...options,
    fetcher: async (_: string, init: RequestInit) => {
      calls.push(init)
      return Response.json({
        id: calls.length === 3 ? 'v1_next' : 'v1_original',
        model,
        status: 'completed',
        steps: [{ type: 'model_output', content }],
      })
    },
  }
  const initial = await createOmni(config).generate(prompt)
  const restored = createOmni(config)
  expect(await restored.query(structuredClone(initial.task))).toMatchObject({
    status: 'succeeded',
  })
  expect(await restored.generate({ ...prompt, prompt: '修改光线' }, initial.task)).toMatchObject({
    task: { id: 'v1_next' },
  })
  expect(calls[2]!.headers).toMatchObject({ 'x-goog-api-key': 'fake' })
  expect(calls[2]!.headers).not.toHaveProperty('Authorization')
  expect(JSON.parse(String(calls[2]!.body))).toMatchObject({
    previous_interaction_id: 'v1_original',
  })
})
