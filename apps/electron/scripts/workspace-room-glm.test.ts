import { expect, mock, test } from 'bun:test'

test('官方 GLM-5.3-Flash 与 GLM-5.4 预览与实际推理上限一致，其他渠道保持原值，截断不重试', async () => {
  const baseUrl = 'https://open.bigmodel.cn/api/paas/v4'
  const models = ['glm-5.3-flash', 'glm-5.4', 'glm-other']
  const original = globalThis.fetch
  const calls: { url: string; max: number }[] = []
  mock.module('../src/main/lib/channel-manager', () => ({
    getChannelById: (id: string) => ({
      id,
      name: '模拟',
      enabled: true,
      provider: 'zhipu',
      baseUrl: id === 'qa' ? baseUrl : 'https://test.invalid/v4',
      models: models.map(id => ({ id, enabled: true })),
    }),
    decryptApiKey: () => 'synthetic',
  }))
  globalThis.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init)
    const body = (await req.json()) as { max_tokens: number; model: string }
    calls.push({ url: req.url, max: body.max_tokens })
    return Response.json({
      id: 'example',
      model: body.model,
      object: 'chat.completion',
      created: 1,
      choices: [{ index: 0, finish_reason: 'length', message: { role: 'assistant', content: '' } }],
      usage: { prompt_tokens: 30, completion_tokens: body.max_tokens, total_tokens: body.max_tokens + 30 },
    })
  }, original)
  try {
    const { roomProvider } = await import('../src/main/lib/workspace-room-model')
    const { RoomOutputLimitError } = await import('../src/main/lib/workspace-room-policy')
    for (const modelId of models) for (const channelId of ['qa', 'other']) {
      const provider = roomProvider({ modelId, channelId, snapshotId: 's', audience: 'reviewer', question: '核验' })
      expect(provider.destination.includes('16,384')).toBe(channelId === 'qa' && modelId !== 'glm-other')
      await expect(provider.run('reviewer', '核验', AbortSignal.timeout(5000))).rejects.toBeInstanceOf(
        RoomOutputLimitError,
      )
    }
    expect(calls).toEqual(models.flatMap(id => [
      { url: baseUrl + '/chat/completions', max: id === 'glm-other' ? 1600 : 16384 },
      { url: 'https://test.invalid/v4/chat/completions', max: 1600 },
    ]))
  } finally {
    globalThis.fetch = original
    mock.restore()
  }
})
