/**
 * 正文图片上传。
 *
 * 用注入的 upload 替身，全程不出网。重点验证：
 * - 任一图片本地预检失败时，整体不发请求（避免半成品）；
 * - 上传顺序与序号对应，失败即中止；
 * - 平台没返回 url 时不能静默成功。
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { WechatBodyImage } from '@gravitas/shared'
import { clearNewMediaRecordsForTests, closeNewMediaDb } from './new-media-sqlite-store'
import type { EnsureWechatMediaInput, EnsureWechatMediaResult } from './adapters/wechat-direct-media-service'
import { describeBodyImageFailures, uploadBodyImages } from './wechat-content-images'

let testDir = ''
/** 最小合法 PNG 头，让魔数校验通过。 */
const PNG_HEADER = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

beforeAll(() => { testDir = mkdtempSync(join(tmpdir(), 'gravitas-nm-images-')); process.env.PROMA_TEST_CONFIG_DIR = testDir })
afterEach(async () => { await clearNewMediaRecordsForTests() })
afterAll(() => { closeNewMediaDb(); delete process.env.PROMA_TEST_CONFIG_DIR; rmSync(testDir, { recursive: true, force: true }) })

function writeImage(name: string, bytes: Buffer = Buffer.concat([PNG_HEADER, Buffer.alloc(64, 1)])): string {
  const path = join(testDir, name)
  writeFileSync(path, bytes)
  return path
}

function image(index: number, localPath: string, source: 'generated' | 'uploaded' | 'imported' = 'uploaded'): WechatBodyImage {
  return { index, source, alt: '', localPath }
}

/** 记录调用的上传替身；返回固定 URL。 */
function fakeUpload(options: { failOn?: number; noUrlOn?: number } = {}) {
  const calls: EnsureWechatMediaInput[] = []
  const upload = async (input: EnsureWechatMediaInput): Promise<EnsureWechatMediaResult> => {
    calls.push(input)
    const position = calls.length
    if (options.failOn === position) throw new Error('平台频控')
    return {
      reused: false,
      asset: {
        id: `asset-${position}`,
        accountId: input.accountId,
        type: input.type,
        mode: input.mode,
        sha256: '',
        byteLength: input.bytes.byteLength,
        format: 'png',
        sourceFileName: input.fileName,
        currentUrl: options.noUrlOn === position ? undefined : `https://mmbiz.qpic.cn/${position}.png`,
        uploads: [],
        createdAt: 0,
        updatedAt: 0,
      },
    } as EnsureWechatMediaResult
  }
  return { upload, calls }
}

describe('uploadBodyImages', () => {
  test('空清单不发请求', async () => {
    const { upload, calls } = fakeUpload()
    const result = await uploadBodyImages([], { credentialRef: 'ref', accountId: 'acc', upload })
    expect(result.urls.size).toBe(0)
    expect(result.failures).toHaveLength(0)
    expect(calls).toHaveLength(0)
  })

  test('按序上传并返回序号到 URL 的映射', async () => {
    const first = writeImage('a.png')
    const second = writeImage('b.png')
    const { upload, calls } = fakeUpload()
    const result = await uploadBodyImages([image(1, first), image(2, second)], { credentialRef: 'ref', accountId: 'acc', upload })
    expect(result.failures).toHaveLength(0)
    expect(result.urls.get(1)).toContain('1.png')
    expect(result.urls.get(2)).toContain('2.png')
    expect(calls).toHaveLength(2)
    // 正文图必须走 inline 模式，走 permanent 会占用素材库且拿不到 url。
    expect(calls.every((call) => call.mode === 'inline')).toBe(true)
  })

  test('文件不存在时整体不发请求', async () => {
    const exists = writeImage('ok.png')
    const { upload, calls } = fakeUpload()
    const result = await uploadBodyImages(
      [image(1, exists), image(2, join(testDir, 'missing.png'))],
      { credentialRef: 'ref', accountId: 'acc', upload },
    )
    expect(result.failures).toHaveLength(1)
    expect(result.failures[0]?.reason).toContain('图片不存在')
    expect(calls).toHaveLength(0)
  })

  test('超过 1MB 时本地拒绝', async () => {
    const big = writeImage('big.png', Buffer.concat([PNG_HEADER, Buffer.alloc(1024 * 1024 + 1, 1)]))
    const { upload, calls } = fakeUpload()
    const result = await uploadBodyImages([image(1, big)], { credentialRef: 'ref', accountId: 'acc', upload })
    expect(result.failures[0]?.reason).toContain('1MB')
    expect(calls).toHaveLength(0)
  })

  test('非图片内容被魔数校验拒绝', async () => {
    const fake = join(testDir, 'not-image.png')
    writeFileSync(fake, Buffer.from('这不是图片'))
    const { upload, calls } = fakeUpload()
    const result = await uploadBodyImages([image(1, fake)], { credentialRef: 'ref', accountId: 'acc', upload })
    expect(result.failures[0]?.reason).toContain('无法识别图片格式')
    expect(calls).toHaveLength(0)
  })

  test('上传中途失败时中止，不再上传后续图片', async () => {
    const paths = [writeImage('1.png'), writeImage('2.png'), writeImage('3.png')]
    const { upload, calls } = fakeUpload({ failOn: 2 })
    const result = await uploadBodyImages(paths.map((path, index) => image(index + 1, path)), { credentialRef: 'ref', accountId: 'acc', upload })
    expect(calls).toHaveLength(2)
    expect(result.urls.size).toBe(1)
    expect(result.failures[0]).toMatchObject({ index: 2 })
    expect(result.failures[0]?.reason).toContain('频控')
  })

  test('平台未返回 url 时报错而不是静默成功', async () => {
    const path = writeImage('a.png')
    const { upload } = fakeUpload({ noUrlOn: 1 })
    const result = await uploadBodyImages([image(1, path)], { credentialRef: 'ref', accountId: 'acc', upload })
    expect(result.urls.size).toBe(0)
    expect(result.failures[0]?.reason).toContain('未返回图片 URL')
  })

  test('生成图登记 AIGC 来源，用户图登记上传来源', async () => {
    const first = writeImage('a.png')
    const second = writeImage('b.png')
    const { upload, calls } = fakeUpload()
    await uploadBodyImages(
      [image(1, first, 'generated'), image(2, second, 'uploaded')],
      { credentialRef: 'ref', accountId: 'acc', upload },
    )
    expect(calls[0]?.provenance).toMatchObject({ kind: 'generated' })
    expect(calls[1]?.provenance).toMatchObject({ kind: 'uploaded' })
  })

  test('beforeRequest 抛错时直接中止，不进入上传', async () => {
    const path = writeImage('a.png')
    const { upload, calls } = fakeUpload()
    // 撤权/取消属于「必须立刻停手」的信号，不能降级成可聚合的 failures。
    await expect(uploadBodyImages([image(1, path)], {
      credentialRef: 'ref',
      accountId: 'acc',
      upload,
      beforeRequest: () => { throw new Error('账号正在断开') },
    })).rejects.toThrow('账号正在断开')
    expect(calls).toHaveLength(0)
  })
})

describe('describeBodyImageFailures', () => {
  test('格式化多张失败', () => {
    expect(describeBodyImageFailures([{ index: 1, reason: 'a' }, { index: 3, reason: 'b' }])).toBe('第 1 张：a；第 3 张：b')
  })

  test('无失败时返回空串', () => {
    expect(describeBodyImageFailures([])).toBe('')
  })
})
