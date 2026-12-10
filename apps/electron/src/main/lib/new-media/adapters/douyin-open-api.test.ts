import { describe, expect, test } from 'bun:test'
import { douyinClient, DouyinApiRejection, refreshDouyinGrant } from './douyin-open-api'

function transport(handler: (url: URL, init: RequestInit) => Response): typeof fetch {
  const fake: typeof fetch = Object.assign(
    async (input: string | URL | Request, init: RequestInit = {}) => handler(new URL(input instanceof Request ? input.url : input), init),
    { preconnect: () => {} },
  )
  return fake
}

describe('抖音官方发布适配器', () => {
  test('刷新用户授权、提交带自定义封面的已审视频，按该回执拉取数据和评论', async () => {
    const itemId = '@id/a+b='
    const requests: string[] = []
    const route = transport((url, init) => {
      expect(url.origin).toBe('https://open.douyin.com')
      expect(init.redirect).toBe('error')
      requests.push(url.pathname)
      if (url.pathname === '/oauth/refresh_token/') {
        const body = init.body as FormData
        expect(body.get('refresh_token')).toBe('refresh-fixture')
        return Response.json({ data: { open_id: 'owner-fixture', access_token: 'token-fixture', expires_in: 3600, scope: 'video.create.bind,video.data.bind,item.comment' } })
      }
      expect(url.searchParams.get('open_id')).toBe('owner-fixture')
      expect(new Headers(init.headers).get('access-token')).toBe('token-fixture')
      expect(url.href).not.toContain('token-fixture')
      if (url.pathname === '/api/douyin/v1/video/upload_video/') return Response.json({ data: { video: { video_id: 'clip-fixture' } } })
      if (url.pathname === '/api/douyin/v1/video/upload_image/') return Response.json({ data: { image: { image_id: 'image-fixture' } } })
      if (url.pathname === '/api/douyin/v1/video/create_video/') {
        expect(JSON.parse(String(init.body))).toEqual({ video_id: 'clip-fixture', custom_cover_image_url: 'image-fixture', text: '已批准' })
        return Response.json({ data: { item_id: itemId } })
      }
      if (url.pathname === '/api/douyin/v1/video/video_data/') {
        expect(JSON.parse(String(init.body))).toEqual({ item_ids: [itemId] })
        return Response.json({ data: { list: [
          { item_id: 'other', statistics: { play_count: 999 } },
          { item_id: itemId, share_url: 'https://www.douyin.com/video/123', statistics: { play_count: 45 } },
        ] } })
      }
      expect(url.pathname).toBe('/item/comment/list/')
      expect(url.searchParams.get('item_id')).toBe(itemId)
      expect(url.searchParams.get('sort_type')).toBe('time')
      return Response.json({ data: { list: [{ comment_id: 'comment-one', content: '怎么应用？', create_time: 5 }] } })
    })
    const { openId, material } = await refreshDouyinGrant('client-fixture', 'refresh-fixture', route)
    expect(material.scopes).toEqual(['video.create.bind', 'video.data.bind', 'item.comment'])
    const client = douyinClient(openId, material.accessToken, material.scopes ?? [], route)
    const video = await client.upload('video', new Blob(['clip']), 'clip.mp4')
    const cover = await client.upload('image', new Blob(['cover']), 'cover.png')
    expect(await client.publish(video, cover, '已批准')).toBe(itemId)
    expect(await client.metrics(itemId)).toEqual({ url: 'https://www.douyin.com/video/123', metrics: { play_count: 45 }, publicConfirmed: false })
    expect(await client.comments(itemId)).toEqual([{ id: 'comment-one', text: '怎么应用？', createdAt: 5000 }])
    expect(requests).toHaveLength(6)
  })

  test('明确拒绝和提交结果未知保留不同的错误语义', async () => {
    const rejected = douyinClient('owner-fixture', 'fixture', ['video.create'], transport(() => Response.json({ data: { error_code: 2100005 } })))
    await expect(rejected.publish('clip', 'cover', '稿件')).rejects.toBeInstanceOf(DouyinApiRejection)
    const unknown = douyinClient('owner-fixture', 'fixture', ['video.create'], transport(() => Response.json({ data: { error_code: 0 } })))
    await expect(unknown.publish('clip', 'cover', '稿件')).rejects.toThrow('缺少作品标识')
  })
  test('旧版私密作品回执不会当成公开作品', async () => {
    const client = douyinClient('owner-fixture', 'fixture', ['video.data'], transport(url => {
      expect(url.pathname).toBe('/video/data/')
      return Response.json({ data: { list: [{ item_id: 'private', create_time: 0, statistics: { play_count: 5 } }] } })
    }))
    expect(await client.metrics('private')).toBeUndefined()
  })
})
