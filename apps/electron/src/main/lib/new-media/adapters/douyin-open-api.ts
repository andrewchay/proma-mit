import type { EditorialFeedbackComment } from '@gravitas/shared'
import type { AuthorizationMaterial } from '../platform-adapter'

const BASE = 'https://open.douyin.com'
const WEBSITE_VIDEO = '/api/douyin/v1/video/'

export function hasDouyinVideoScope(scopes: string[], kind: 'create' | 'data'): boolean {
  return scopes.includes('video.' + kind + '.bind') || scopes.includes('video.' + kind)
}

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

export class DouyinApiRejection extends Error {
  constructor(readonly code: string) {
    super('抖音开放平台拒绝操作（错误码 ' + code + '）')
  }
}

async function request(path: string, init: RequestInit, transport = fetch): Promise<Record<string, unknown>> {
  const response = await transport(new URL(path, BASE), { ...init, redirect: 'error', signal: AbortSignal.timeout(120_000) })
  if (!response.ok) throw new Error('抖音开放平台请求失败（HTTP ' + response.status + '）')
  const envelope = object(await response.json())
  const data = object(envelope.data)
  const number = data.error_code ?? object(envelope.extra).error_code
  if (number !== undefined && String(number) !== '0') {
    const code = /^\d+$/.test(String(number)) ? String(number) : '未知'
    throw new DouyinApiRejection(code)
  }
  if (!Object.keys(data).length) throw new Error('抖音开放平台没有返回可识别的回执')
  return data
}

export async function refreshDouyinGrant(clientKey: string, refreshToken: string, transport = fetch): Promise<{ openId: string; material: AuthorizationMaterial }> {
  const body = new FormData()
  body.set('client_key', clientKey)
  body.set('grant_type', 'refresh_token')
  body.set('refresh_token', refreshToken)
  const data = await request('/oauth/refresh_token/', {
    method: 'POST', body,
  }, transport)
  const expiry = Number(data.expires_in)
  if (typeof data.access_token !== 'string' || !data.access_token || typeof data.open_id !== 'string' || !data.open_id || !Number.isFinite(expiry) || expiry <= 0) {
    throw new Error('抖音授权响应缺少账号、令牌或有效期')
  }
  return { openId: data.open_id, material: {
    accessToken: data.access_token, clientKey, refreshToken: typeof data.refresh_token === 'string' ? data.refresh_token : refreshToken,
    expiresAt: Date.now() + expiry * 1000, requireEncryption: true,
    scopes: typeof data.scope === 'string' ? data.scope.split(/[ ,]+/).filter(Boolean) : undefined,
  } }
}

export function douyinClient(openId: string, accessToken: string, scopes: string[], transport = fetch) {
  const websiteWrite = scopes.includes('video.create.bind')
  const websiteRead = scopes.includes('video.data.bind')
  function call(path: string, query: Record<string, string>, body?: FormData | Record<string, unknown>) {
    const params = new URLSearchParams({ open_id: openId, ...query })
    const headers = new Headers({ 'access-token': accessToken })
    if (!(body instanceof FormData)) headers.set('content-type', 'application/json')
    return request(path + '?' + params, {
      method: body ? 'POST' : 'GET', headers, body: body instanceof FormData ? body : body && JSON.stringify(body),
    }, transport)
  }

  async function upload(kind: 'video' | 'image', file: Blob, filename: string): Promise<string> {
    const body = new FormData()
    body.append(kind, file, filename)
    const data = await call(websiteWrite ? WEBSITE_VIDEO + 'upload_' + kind + '/' : '/' + kind + '/upload/', {}, body)
    const mediaId = object(data[kind])[kind + '_id']
    if (typeof mediaId !== 'string' || !mediaId) throw new Error('抖音上传回执缺少素材标识')
    return mediaId
  }

  return {
    upload,
    async publish(videoId: string, coverId: string, text: string): Promise<string> {
      const data = await call(websiteWrite ? WEBSITE_VIDEO + 'create_video/' : '/video/create/', {}, {
        video_id: videoId, custom_cover_image_url: coverId, text,
      })
      if (typeof data.item_id !== 'string' || !data.item_id) throw new Error('抖音返回的发布回执缺少作品标识')
      return data.item_id
    },
    async metrics(itemId: string) {
      const data = await call(websiteRead ? WEBSITE_VIDEO + 'video_data/' : '/video/data/', {}, { item_ids: [itemId] })
      const row = Array.isArray(data.list) ? data.list.map(object).find(item => item.item_id === itemId) : undefined
      if (!row) return undefined
      if (row.create_time === 0 || typeof row.video_status === 'number' && row.video_status !== 5) return undefined
      const url = typeof row.share_url === 'string' ? URL.parse(row.share_url) : null
      const shareUrl = url?.protocol === 'https:' && ['www.douyin.com', 'www.iesdouyin.com'].includes(url.hostname) && !url.port && !url.username && !url.password
        ? url.href : undefined
      const metrics: Record<string, number> = {}
      for (const [key, value] of Object.entries(object(row.statistics))) {
        if (/^[a-z_]+_count$/.test(key) && typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) metrics[key] = value
      }
      return { metrics, url: shareUrl, publicConfirmed: row.video_status === 5 || !websiteRead && typeof row.create_time === 'number' && row.create_time > 0 }
    },
    async comments(itemId: string): Promise<EditorialFeedbackComment[]> {
      const comments = new Map<string, EditorialFeedbackComment>()
      let cursor = 0
      for (let page = 0; page < 3; page++) {
        const data = await call('/item/comment/list/', { item_id: itemId, count: '20', cursor: String(cursor), sort_type: 'time' })
        if (!Array.isArray(data.list)) break
        for (const record of data.list.map(object)) {
          if (typeof record.comment_id !== 'string' || !record.comment_id || typeof record.content !== 'string') continue
          comments.set(record.comment_id, {
            id: record.comment_id, text: record.content.slice(0, 1000),
            createdAt: typeof record.create_time === 'number' ? record.create_time * 1000 : undefined,
          })
        }
        if (data.has_more !== true || typeof data.cursor !== 'number' || data.cursor === cursor) break
        cursor = data.cursor
      }
      return [...comments.values()]
    },
  }
}
