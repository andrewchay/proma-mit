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
      Response.json({ model, id: 'abc', status: 'completed', steps: [{ type: 'user_input', content }] }),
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
    { name, done: true, response: { videos: [{ mimeType: 'video/mp4', bytesBase64Encoded: clip }] } },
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
        steps: [{ type: 'model_output', content: [{ ...content[0], data: clip.slice(0, 16) }] }],
      })
    },
  })
  const result = await api.generate(prompt, undefined, controller.signal)
  expect(result.status).toBe('unknown')
  expect(result.task.id).toBe('v1_1')
  expect((await api.query(result.task)).status).toBe('unknown')
})
