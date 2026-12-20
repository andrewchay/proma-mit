import { expect, test } from 'bun:test'
import { createHttpVideoProvider } from './index.ts'

const channel = { provider: 'happywan', plan: 'token' } as const
const input = { mode: 'text', prompt: '海景', duration: 45, ratio: '9:16' } as const
test('传输层只向固定套餐端点发送授权头，凭据不进任务记录', async () => {
  const calls: RequestInit[] = []
  const apiKey = 'sk-sp-example'
  const client = createHttpVideoProvider(channel, {
    channelId: 'test',
    apiKey,
    fetcher: async (url, init) => {
      expect(url).toStartWith('https://token-plan.cn-beijing.maas.aliyuncs.com/api/v1/')
      calls.push(init)
      return Response.json({ output: { task_id: 'a', task_status: 'RUNNING' } })
    },
  })
  const task = await client.submit(input)
  expect(JSON.stringify(task)).not.toContain(apiKey)
  expect(await client.query(task)).toEqual({ status: 'running' })
  expect(JSON.parse(String(calls[0]!.body))).toMatchObject({ parameters: { duration: 45, ratio: '9:16' } })
  expect(calls[1]!.body).toBeUndefined()
  for (const init of calls) {
    expect(init.redirect).toBe('error')
    expect(init.headers).toMatchObject({ Authorization: 'Bearer ' + apiKey })
  }
})

test('套餐与标准密钥不混用', () => {
  expect(() => createHttpVideoProvider(channel, { channelId: 'a', apiKey: 'wrong' })).toThrow()
  expect(() =>
    createHttpVideoProvider(
      { provider: 'happywan', workspace: 'ws', region: 'cn-beijing' },
      { channelId: 'a', apiKey: 'sk-sp-test' },
    ),
  ).toThrow()
})

test('服务异常、无效 JSON 和空回执都不会触发第二次提交', async () => {
  for (const response of [new Response('secret', { status: 502 }), new Response('bad'), Response.json({})]) {
    let attempts = 0
    const client = createHttpVideoProvider(channel, {
      channelId: 'a',
      apiKey: 'sk-sp-test',
      fetcher: async () => {
        attempts++
        return response
      },
    })
    await expect(client.submit(input)).rejects.toThrow('提交结果未知')
    expect(attempts).toBe(1)
  }
})
