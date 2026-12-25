import { describe, test, expect } from 'bun:test'
import { buildSeedanceContent, generateVideoWithSeedance, readSeedanceTaskStatus, type VideoGenerationRequest } from './video-generation-service'

/**
 * video-generation-service 单元测试
 *
 * 覆盖 Seedance content 组装逻辑（image_to_video 首帧图）：
 *  - 文生视频仅含 text（提示词 + --ratio/--fps/--resolution/--duration 参数）
 *  - 图生视频在 text 后追加 image_url 首帧图（支持 base64 data URL 与公网 URL）
 *  - 图生视频缺首帧图时降级为仅 text（由上层保证降级）
 */

function baseRequest(overrides: Partial<VideoGenerationRequest> = {}): VideoGenerationRequest {
  return {
    prompt: '产品展示',
    engine: 'seedance',
    method: 'text_to_video',
    duration: 5,
    aspectRatio: '9:16',
    ...overrides,
  }
}

describe('buildSeedanceContent', () => {
  test('文生视频仅含 text content，且携带生成参数', () => {
    const content = buildSeedanceContent(baseRequest())
    expect(content).toHaveLength(1)
    expect(content[0]?.type).toBe('text')
    const text = content[0]?.text ?? ''
    expect(text).toContain('产品展示')
    expect(text).toContain('--ratio 9:16')
    expect(text).toContain('--fps 24')
    expect(text).toContain('--resolution 720p')
    expect(text).toContain('--duration 5')
  })

  test('图生视频追加 image_url 首帧图（base64 data URL）', () => {
    const content = buildSeedanceContent(
      baseRequest({ method: 'image_to_video', firstFrameImage: 'data:image/png;base64,AAAA' }),
    )
    expect(content).toHaveLength(2)
    expect(content[0]?.type).toBe('text')
    expect(content[1]).toEqual({
      type: 'image_url',
      image_url: { url: 'data:image/png;base64,AAAA' },
    })
  })

  test('图生视频支持公网 URL 首帧图', () => {
    const content = buildSeedanceContent(
      baseRequest({ method: 'image_to_video', firstFrameImage: 'https://example.com/frame.png' }),
    )
    expect(content).toHaveLength(2)
    expect(content[1]).toEqual({
      type: 'image_url',
      image_url: { url: 'https://example.com/frame.png' },
    })
  })

  test('图生视频缺首帧图时降级为仅 text', () => {
    const content = buildSeedanceContent(baseRequest({ method: 'image_to_video' }))
    expect(content).toHaveLength(1)
    expect(content[0]?.type).toBe('text')
  })
})

describe('Seedance 受控任务回执', () => {
  const id = 'cgt-qa'
  const model = 'qa-model'
  const config = { apiKey: 'test', baseUrl: 'https://qa.invalid' }
  const videoUrl = 'https://qa.invalid/movie.mp4'
  for (const [fields, accepted] of [
    [{ id, model }, true], [{ task_id: id, model }, true], [{ id, task_id: id, model }, true],
    [{ model }, false], [{ id }, false], [{}, false],
    [{ id: 'wrong', model }, false], [{ id, model: 'wrong' }, false],
    [{ id, task_id: 'other', model }, false], [{ id: null, task_id: id, model }, false],
  ] as const) {
    test(`Given ${JSON.stringify(fields)} When 成功回执到达 Then 自动轮询和手动查询均${accepted ? '接受' : '拒绝'}该回执`, async () => {
      const originalFetch = globalThis.fetch
      const urls: string[] = []
      try {
        globalThis.fetch = (async (url: string) => {
          urls.push(String(url))
          return Response.json({ ...fields, status: 'succeeded', content: { video_url: videoUrl } })
        }) as unknown as typeof fetch
        const result = await generateVideoWithSeedance(baseRequest({ model }), config, async () => id)
        expect(result.taskId).toBe(id)
        expect(result.status).toBe(accepted ? 'success' : 'failed')
        expect(result.videoUrl).toBe(accepted ? videoUrl : undefined)
        const read = readSeedanceTaskStatus(id, config, model)
        if (accepted) expect((await read).status).toBe('succeeded')
        else await expect(read).rejects.toThrow('任务号或模型')
        const queryUrl = config.baseUrl + '/contents/generations/tasks/' + id
        expect(urls).toEqual([queryUrl, queryUrl])
      } finally {
        globalThis.fetch = originalFetch
      }
    })
  }
})
