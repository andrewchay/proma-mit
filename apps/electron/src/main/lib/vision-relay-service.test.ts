import { afterAll, describe, expect, mock, test } from 'bun:test'
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildElectronMock } from './testing/electron-mock'
import { isVisionRelayEligibleForModel, resolveDeepSeekImageSupport } from '../../types/vision-relay'

mock.module('electron', () => buildElectronMock())

const attachmentDir = mkdtempSync(join(tmpdir(), 'gravitas-vision-relay-'))
const attachmentPath = join(attachmentDir, 'upload.png')
writeFileSync(attachmentPath, Buffer.from('AQID', 'base64'))
afterAll(() => rmSync(attachmentDir, { recursive: true, force: true }))

const attachmentService = await import('./attachment-service')
mock.module('./attachment-service', () => ({
  ...attachmentService,
  readAttachmentAsBase64: (path: string) => {
    if (path !== attachmentPath) throw new Error('非测试附件')
    return 'AQID'
  },
}))

const visionConfig = { enabled: true, channelId: 'vision', modelId: 'deepseek-flash' }
mock.module('./settings-service', () => ({ getSettings: () => ({ visionRelay: visionConfig }) }))
mock.module('./channel-manager', () => ({
  decryptApiKey: () => 'test-key',
  getChannelById: () => ({
    provider: 'deepseek-openai',
    baseUrl: 'https://api.deepseek.com',
    enabled: true,
    models: ['deepseek-flash', 'deepseek-v4-pro'].map((id) => ({ id, enabled: true })),
  }),
}))
mock.module('./proxy-settings-service', () => ({ getEffectiveProxyUrl: async () => undefined }))

const payloads: Record<string, unknown>[] = []
mock.module('./proxy-fetch', () => ({
  getFetchFn: () => async (_url: string, init: RequestInit) => {
    payloads.push(JSON.parse(String(init.body)))
    const description = JSON.stringify({ answer: '蓝色方块', observations: [], limitations: [] })
    const event = JSON.stringify({ choices: [{ delta: { content: description } }] })
    return new Response('data: ' + event + '\n\ndata: [DONE]\n\n')
  },
}))

const { inspectImageWithVisionRelay } = await import('./vision-relay-service')
const official = 'https://api.deepseek.com'
const attachment = {
  id: 'one', filename: 'upload.png', mediaType: 'image/png', localPath: attachmentPath, size: 3,
}

describe('图片中转', () => {
  test('官方 Flash 及旧别名直传图片，第三方旧别名保留中转选项', () => {
    for (const id of ['deepseek-flash', 'deepseek-v4-flash', 'deepseek-v4-flash-vision-exp']) {
      expect(resolveDeepSeekImageSupport(official, id)).toBe(true)
      expect(isVisionRelayEligibleForModel(official, id)).toBe(false)
    }
    expect(isVisionRelayEligibleForModel(official + '/anthropic/', 'deepseek-v4-flash')).toBe(false)
    expect(isVisionRelayEligibleForModel('https://api.deepseek.com.example.test', 'deepseek-v4-flash')).toBe(true)
    expect(isVisionRelayEligibleForModel(official, 'DEEPSEEK-V4-PRO')).toBe(true)
    expect(isVisionRelayEligibleForModel(official, 'gpt-4o')).toBe(false)
  })

  test('Pro 的附件由所选视觉渠道读取，并返回文本描述', async () => {
    const result = await inspectImageWithVisionRelay({ attachment, instruction: '是什么颜色？' })
    expect(result).toMatchObject({ ok: true, result: { source: { filename: 'upload.png' }, result: { answer: '蓝色方块' } } })
    expect(payloads.at(-1)).toMatchObject({
      model: 'deepseek-flash',
      messages: [
        { role: 'system' },
        { role: 'user', content: [
          { type: 'image_url', image_url: { url: 'data:image/png;base64,AQID' } },
          { type: 'text', text: '是什么颜色？' },
        ] },
      ],
    })
  })

  test('文本模型作为中转目标以及工作区外的图片均不会发出请求', async () => {
    const before = payloads.length
    visionConfig.modelId = 'deepseek-v4-pro'
    try {
      expect(await inspectImageWithVisionRelay({ attachment })).toMatchObject({ code: 'VISION_ROUTE_UNAVAILABLE' })
    } finally {
      visionConfig.modelId = 'deepseek-flash'
    }
    const root = mkdtempSync(join(tmpdir(), 'gravitas-vision-workspace-'))
    try {
      const link = join(root, 'outside.png')
      symlinkSync(attachmentPath, link)
      expect(await inspectImageWithVisionRelay({ imagePath: link, allowedRoots: [root] }))
        .toMatchObject({ code: 'VISION_FILE_NOT_AUTHORIZED' })
      expect(payloads).toHaveLength(before)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
