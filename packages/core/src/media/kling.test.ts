import { test, expect } from 'bun:test'
import { createKlingDirector } from './kling.ts'
const url = 'https://cdn.example.org/a'
const shots = [
  { prompt: '@hero 入场', duration: 3 },
  { prompt: '镜头拉远', duration: 2 },
]
const board = { mode: 'storyboard' as const, firstFrame: url, shots, elements: [{ name: 'hero', id: '123' }] }
test('多镜头精确计时并引用已有元素，动作控制使用独立端点', async () => {
  const calls: Array<[string, RequestInit]> = []
  const api = createKlingDirector(
    {
      key: 'fake',
      channelId: 'a',
      fetcher: async (path, init) => {
        calls.push([path, init])
        return Response.json({
          code: 0,
          data: init.method === 'GET' ? [{ id: '123', status: 'processing' }] : { id: '123' },
        })
      },
    },
    (source) => (source === url ? 6 : undefined),
  )
  const task = await api.submit(board)
  expect(JSON.parse(String(calls[0]![1].body))).toMatchObject({
    settings: { duration: 5, multi_shot: true },
    contents: [
      { type: 'prompt', text: 'shot 1, 3, @hero 入场; shot 2, 2, 镜头拉远;' },
      { type: 'first_frame', url },
      { type: 'element', id: 'hero', element_id: '123' },
    ],
  })
  expect(await api.query(task)).toEqual({ status: 'running' })
  await api.submit({
    mode: 'motion',
    image: url,
    video: url,
    prompt: '挥手',
    orientation: 'image',
    sourceSeconds: 6,
    keepAudio: false,
  })
  expect(calls[2]![0]).toEndWith('/motion-control/kling-2.6')
  expect(JSON.parse(String(calls[2]![1].body)).settings.audio).toBe('off')
})
test('拒绝无来源的角色引用、镜头分隔符和超长动作', async () => {
  let calls = 0
  const api = createKlingDirector({
    key: 'fake',
    channelId: 'a',
    fetcher: async () => {
      calls++
      return new Response()
    },
  })
  await expect(api.submit({ ...board, elements: [] })).rejects.toThrow()
  await expect(
    api.submit({ ...board, shots: [...shots, { duration: 3, prompt: 'x; shot 1' }] }),
  ).rejects.toThrow()
  await expect(
    api.submit({
      mode: 'motion',
      image: url,
      video: url,
      prompt: '挥手',
      orientation: 'image',
      sourceSeconds: 15,
      keepAudio: false,
    }),
  ).rejects.toThrow()
  expect(calls).toBe(0)
})
test('角色别名不能互相包含', async () => {
  const api = createKlingDirector({
    key: 'fake',
    channelId: 'a',
    fetcher: async () => {
      throw new Error('不应出站')
    },
  })
  await expect(
    api.submit({ ...board, elements: [...board.elements, { name: 'hero2', id: '124' }] }),
  ).rejects.toThrow('元素')
})
test('邮件地址不算元素，中文可紧邻别名，无原片记录时不提交动作', async () => {
  const api = createKlingDirector({
    key: 'fake',
    channelId: 'a',
    fetcher: async () => Response.json({ code: 0, data: { id: '123' } }),
  })
  expect(
    (await api.submit({ ...board, shots: [{ prompt: '请@hero读 wang@gmail.com', duration: 3 }, shots[1]!] }))
      .taskId,
  ).toBe('123')
  await expect(
    api.submit({
      mode: 'motion',
      image: url,
      video: url,
      prompt: '挥手',
      orientation: 'video',
      sourceSeconds: 6,
      keepAudio: false,
    }),
  ).rejects.toThrow('时长记录')
})
