import { expect, test } from 'bun:test'
import { listMediaModels, legacyVideoProvider, quoteMedia, compareMediaRuns } from './directory.ts'
test('按实际启用的渠道和模型过滤，隐藏凭据、禁用项和未开通能力', () => {
  const channel = {
    channelId: 'c',
    enabled: true,
    apiKey: 'secret',
    provider: 'runway',
    models: ['eleven_v3', 'gen4.5'],
  }
  const items = listMediaModels([channel, { ...channel, channelId: 'd', enabled: false }])
  expect(items.map((x) => x.operation).sort()).toEqual(['image_to_video', 'text_to_speech', 'text_to_video'])
  expect(JSON.stringify(items)).not.toContain('secret')
  expect(listMediaModels([channel], { kind: 'audio' })).toHaveLength(1)
  expect(legacyVideoProvider('minimax-h3')).toBe('minimax')
  expect(legacyVideoProvider('seedance')).toBe('seedance')
  expect(legacyVideoProvider('unknown')).toBeUndefined()
})
test('本地筛选排除全部云通道，套餐不用于自动跟进', () => {
  const local = { channelId: 'l', provider: 'comfy', models: ['wan', 'ltx'], enabled: true }
  const plan = { channelId: 'p', provider: 'happywan-token', models: ['happywan'], enabled: true }
  expect(listMediaModels([local, plan], { localOnly: true })).toHaveLength(2)
  expect(listMediaModels([plan], { automatic: true })).toHaveLength(0)
  expect(listMediaModels([plan])).toHaveLength(5)
})
test('费用按明确报价逐项计入参考素材、输出和次数，过期和缺失不能返回零', () => {
  const rate = {
    expiresAt: 100,
    unit: 'CNY',
    version: 'a',
    perOutputSecond: 10,
    perInputSecond: 20,
    perJob: 5,
  }
  expect(quoteMedia(rate, { inputMs: 2000, outputMs: 5000, copies: 2 }, 99)).toMatchObject({
    amount: 190,
    unit: 'CNY',
  })
  expect(quoteMedia(rate, { inputMs: 0, outputMs: 5000, copies: 1 }, 100).status).toBe('unknown')
  expect(quoteMedia(undefined, { inputMs: 1, outputMs: 1, copies: 1 }, 1).status).toBe('unknown')
  expect(quoteMedia(rate, { inputMs: NaN, outputMs: 1, copies: 1 }, 1).status).toBe('unknown')
})
test('对照仅接受同简报同成本单位的真实记录，失败与未知费用不能被隐去', () => {
  const a = {
    brief: 'v1',
    model: 'm',
    id: 'a',
    accepted: true,
    cost: 12,
    unit: 'CNY',
    elapsedMs: 2000,
    manualMs: 10,
    source: 'real' as const,
  }
  const b = { ...a, id: 'b', accepted: false, cost: null }
  expect(compareMediaRuns([a, b])).toEqual([
    { model: 'm', attempts: 2, accepted: 1, cost: null, unit: 'CNY', elapsedMs: 4000, manualMs: 20 },
  ])
  expect(() => compareMediaRuns([a, a])).toThrow()
  expect(() => compareMediaRuns([a, { ...b, unit: 'credits' }])).toThrow()
  expect(() => compareMediaRuns([a, { ...b, source: 'mock' }])).toThrow()
  expect(() => compareMediaRuns([a, { ...b, brief: 'v2' }])).toThrow()
})
test('毫秒边界不多收，渠道 ID 跨本地与云重复时拒绝返回', () => {
  const rate = {
    expiresAt: 100,
    unit: '分',
    version: 'a',
    perOutputSecond: 100,
    perInputSecond: 0,
    perJob: 0,
  }
  expect(quoteMedia(rate, { inputMs: 0, outputMs: 70, copies: 1 }, 1)).toMatchObject({ amount: 7 })
  const local = { channelId: 'x', enabled: true, provider: 'comfy', models: ['wan'] }
  expect(() => listMediaModels([local, { ...local, provider: 'runway' }], { localOnly: true })).toThrow(
    '重复',
  )
})
