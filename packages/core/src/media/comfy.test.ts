import { test, expect } from 'bun:test'
import { createLocalVideo, workflowDigest } from './comfy.ts'
const graph = {
  '1': { class_type: 'CLIPTextEncode', inputs: { text: 'sample' } },
  '2': { class_type: 'SaveVideo', inputs: { video: ['1', 0], filename_prefix: 'output' } },
}
const config = { family: 'wan' as const, graph, promptNode: '1', outputNode: '2' }
const profile = { ...config, digest: workflowDigest(config) }
test('冻结工作流后只替换指定提示词，排队和完成按本地任务 ID 关联', async () => {
  const calls: string[] = []
  const results = [
    { prompt_id: 'p1' },
    {},
    { queue_pending: [[0, 'p1']] },
    {
      p1: {
        status: { completed: true, status_str: 'success' },
        outputs: { '2': { images: [{ filename: 'a.mp4', type: 'output', subfolder: 'clip' }] } },
      },
    },
  ]
  const api = createLocalVideo(profile, async (url, init) => {
    calls.push(url)
    if (init.method === 'POST') expect(JSON.parse(String(init.body)).prompt['1'].inputs.text).toBe('夜景')
    return Response.json(results.shift())
  })
  const task = await api.submit('夜景')
  expect(graph['1'].inputs.text).toBe('sample')
  expect(await api.query(task)).toEqual({ status: 'queued' })
  expect(await api.query(task)).toMatchObject({ status: 'succeeded', file: { filename: 'a.mp4' } })
  expect(calls.every((path) => path.startsWith('http://127.0.0.1:8188/'))).toBe(true)
  await expect(api.query({ ...task, digest: 'changed' })).rejects.toThrow()
})
test('本机离线不转云，拒绝非授权工作流和错误输出路径', async () => {
  let count = 0
  const api = createLocalVideo(
    { ...profile, family: 'ltx', digest: workflowDigest({ ...config, family: 'ltx' }) },
    async () => {
      count++
      throw new Error('offline')
    },
  )
  await expect(api.submit('hi')).rejects.toThrow('未知')
  expect(count).toBe(1)
  expect(() => createLocalVideo({ ...profile, digest: 'other' })).toThrow()
  const other = createLocalVideo(profile, async (_, init) =>
    Response.json(
      init.method === 'POST'
        ? { prompt_id: 'p1' }
        : {
            p1: {
              status: { completed: true, status_str: 'success' },
              outputs: { '2': { images: [{ filename: '../a.mp4', type: 'output', subfolder: '' }] } },
            },
          },
    ),
  )
  expect(await other.query(await other.submit('hi'))).toEqual({ status: 'unknown' })
})
test('只撤销目标排队项，不中断其他本地任务', async () => {
  const calls: string[] = []
  const results = [{ prompt_id: 'a' }, { queue_running: [[0, 'a']] }, { queue_pending: [[0, 'a']] }, {}]
  const api = createLocalVideo(profile, async (url, init) => {
    calls.push(url)
    if (calls.length === 4) expect(JSON.parse(String(init.body))).toEqual({ delete: ['a'] })
    return Response.json(results.shift())
  })
  const task = await api.submit('风')
  await expect(api.cancelPending({ ...task, id: 'b' })).rejects.toThrow()
  expect(calls).toHaveLength(1)
  expect(await api.cancelPending(task)).toBe('running')
  expect(await api.cancelPending(task)).toBe('requested')
  expect(calls.some((url) => url.includes('interrupt'))).toBe(false)
})
test('端口变化须重审，重启后仅能恢复受信记录', async () => {
  expect(() => createLocalVideo({ ...profile, port: 9999 })).toThrow()
  const task = await createLocalVideo(profile, async () => Response.json({ prompt_id: 'x' })).submit('图')
  const restored = createLocalVideo(
    profile,
    async () => Response.json({ queue_running: [[1, 'x']] }),
    (record) => record.id === 'x',
  )
  expect(await restored.query(task)).toEqual({ status: 'running' })
  await expect(restored.query({ ...task, id: 'y' })).rejects.toThrow()
})
