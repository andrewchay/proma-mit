import { test, expect } from 'bun:test'
import { createRunway, runwayModels, type RunwayInput } from './runway.ts'
const url = 'https://cdn.example.org/asset'
const id = '497f6eca-6276-4993-bfeb-53cbbbba6f08'
const examples: RunwayInput[] = [
  { op: 'text_to_video', prompt: '天际', duration: 5, ratio: '9:16' },
  { op: 'image_to_video', image: url, prompt: '日落', duration: 5, ratio: '16:9' },
  { op: 'video_to_video', video: url, prompt: '换色' },
  { op: 'video_upscale', video: url },
  { op: 'text_to_image', ratio: '16:9', prompt: '红日' },
  { op: 'text_to_speech', voice: 'Leslie', prompt: '你好' },
  { op: 'text_to_music', duration: 30, prompt: '钢琴' },
  { op: 'sound_effect', duration: 5, prompt: '脚步声' },
]
for (const input of examples)
  test('Runway ' + input.op + ' 按版本提交与恢复', async () => {
    const calls: Array<[string, RequestInit]> = []
    const api = createRunway({
      channelId: 'demo',
      key: 'fake',
      fetcher: async (path, init) => {
        calls.push([path, init])
        return Response.json(init.method === 'POST' ? { id } : { id, status: 'SUCCEEDED', output: [url] })
      },
    })
    const task = await api.submit(input)
    expect(await api.query(task)).toEqual({ status: 'succeeded', urls: [url] })
    expect(calls[0]![0]).toEndWith('/v1/' + input.op)
    expect(calls[0]![1].headers).toMatchObject({ 'X-Runway-Version': '2024-11-06' })
    expect(JSON.parse(String(calls[0]![1].body)).model).toBe(runwayModels[input.op].model)
    expect(calls[1]![0]).toEndWith('/tasks/' + id)
  })
test('错误输入不计费，跨账户、错 ID 和无成片禁止交付', async () => {
  let sends = 0
  const api = createRunway({
    key: 'fake',
    channelId: 'a',
    fetcher: async () => {
      sends++
      return Response.json(
        sends === 1
          ? { id }
          : { id: sends === 2 ? 'other' : id, status: 'SUCCEEDED', output: sends === 2 ? [url] : [] },
      )
    },
  })
  await expect(api.submit({ op: 'text_to_music', duration: 601, prompt: '风' })).rejects.toThrow()
  await expect(api.submit({ op: 'video_upscale', video: 'file:///x' })).rejects.toThrow()
  expect(sends).toBe(0)
  const task = await api.submit(examples[0]!)
  await expect(api.query({ ...task, channelId: 'b' })).rejects.toThrow()
  expect(await api.query(task)).toEqual({ status: 'unknown' })
  expect(await api.query(task)).toEqual({ status: 'unknown' })
})
test('缺失画幅拒绝出站，查询限流保留状态码', async () => {
  const api = createRunway({
    key: 'fake',
    channelId: 'a',
    fetcher: async (_, init) =>
      init.method === 'GET' ? new Response('secret', { status: 429 }) : Response.json({ id }),
  })
  await expect(api.submit(JSON.parse('{"op":"text_to_image","prompt":"hi"}'))).rejects.toThrow('画幅')
  await expect(api.query(await api.submit(examples[0]!))).rejects.toMatchObject({
    kind: 'http',
    httpStatus: 429,
  })
})
