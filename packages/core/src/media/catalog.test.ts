import { describe, expect, test } from 'bun:test'
import { catalog, validateVideo, type VideoRequest } from './catalog.ts'

const base: VideoRequest = { mode: 'text', prompt: '窗外下雪', duration: 5 }
const url = 'https://example.org/asset'
describe('媒体目录只声明适配器实际接受的能力', () => {
  for (const provider of Object.keys(catalog) as Array<keyof typeof catalog>) {
    test(provider + ' 接受文生与首帧，拒绝未声明字段和本地路径', () => {
      validateVideo(provider, base)
      const image = { ...base, mode: 'frames', media: [{ type: 'first_frame', url }] } as const
      validateVideo(provider, image)
      expect(() =>
        validateVideo(provider, { ...image, media: [{ type: 'first_frame', url: 'file:///tmp/a' }] }),
      ).toThrow()
      expect(() => validateVideo(provider, Object.assign({}, base, { model: 'other' }))).toThrow()
    })
  }
  test('HappyWan 接受 45 秒与 70 份参考，越界、混用和非法编辑均拒绝', () => {
    const media = Array.from({ length: 70 }, (_, i) => ({
      type:
        i < 50
          ? ('reference_image' as const)
          : i < 60
            ? ('reference_audio' as const)
            : ('reference_video' as const),
      url,
    }))
    const request: VideoRequest = { ...base, mode: 'reference', media, duration: 45 }
    validateVideo('happywan', request)
    for (const patch of [
      { duration: 46 },
      { media: [...media, media[0]!] },
      { mode: 'edit' },
      { mode: 'frames' },
    ] as const) {
      expect(() => validateVideo('happywan', { ...request, ...patch })).toThrow()
    }
    expect(() => validateVideo('seedance', request)).toThrow()
  })
  test('按模型约束时长、声音、首尾帧与比例', () => {
    const tail: VideoRequest = { ...base, mode: 'frames', media: [{ type: 'last_frame', url }] }
    validateVideo('happywan', tail)
    expect(() => validateVideo('seedance', tail)).toThrow()
    const seedanceFrame: VideoRequest = { ...tail, ratio: 'adaptive', media: [{ type: 'first_frame', url }] }
    validateVideo('seedance', seedanceFrame)
    expect(() => validateVideo('seedance', { ...seedanceFrame, ratio: '9:16' })).toThrow('画幅与生成方式不匹配')
    expect(() => validateVideo('kling', { ...base, duration: 6 })).toThrow()
    expect(() => validateVideo('kling', { ...base, audio: true, resolution: '720p' })).toThrow()
    expect(() => validateVideo('minimax', { ...base, audio: true })).toThrow()
    expect(() =>
      validateVideo('minimax', { ...tail, ratio: '9:16', media: [{ type: 'first_frame', url }] }),
    ).toThrow()
  })
})

test('非字符串角色不能绕过素材数量校验，空素材应明确报错', () => {
  for (const item of [null, { type: ['reference_image'], url }]) {
    const bad: VideoRequest = JSON.parse(JSON.stringify({ ...base, mode: 'reference', media: [item] }))
    expect(() => validateVideo('happywan', bad)).toThrow(/媒体参数|素材类型/)
  }
})
