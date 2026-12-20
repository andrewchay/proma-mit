import { createHash, randomUUID } from 'node:crypto'
import { open, link, unlink, type FileHandle } from 'node:fs/promises'
import { constants } from 'node:fs'
import { isIP } from 'node:net'
import { join } from 'node:path'
import { validMediaUrl } from './catalog.ts'

export type AssetKind = 'video' | 'image' | 'audio'
export interface AssetPolicy {
  kind: AssetKind
  maxBytes: number
}
export interface AssetRef {
  kind: AssetKind
  digest: string
  filename: string
  size: number
}
interface DownloadPolicy extends AssetPolicy {
  url: string
  allowedHosts: readonly string[]
}

export function mp4Header(data: Buffer, size = data.length) {
  if (data.length < 12) return false
  const box = data.readUInt32BE(0)
  return (
    box >= 16 &&
    box <= size &&
    box % 4 === 0 &&
    data.toString('latin1', 4, 8) === 'ftyp' &&
    /^(isom|iso[2-9]|mp4[12]|avc1|M4V |dash)/.test(data.toString('latin1', 8, 12))
  )
}

function extension(data: Buffer, kind: AssetKind, size: number) {
  const start = data.toString('latin1', 0, 12)
  if (kind === 'video' && mp4Header(data, size)) return 'mp4'
  if (kind === 'image') {
    if (start.startsWith('\x89PNG\r\n\x1a\n')) return 'png'
    if (start.startsWith('\xff\xd8\xff')) return 'jpg'
    if (start.startsWith('RIFF') && start.endsWith('WEBP')) return 'webp'
  }
  if (kind === 'audio') {
    if (start.startsWith('RIFF') && start.endsWith('WAVE')) return 'wav'
    if (start.startsWith('ID3') || /^\xff[\xfb\xfa\xf3\xf2]/.test(start)) return 'mp3'
    if (start.startsWith('fLaC')) return 'flac'
    if (start.slice(4) === 'ftypM4A ') return 'm4a'
  }
  throw new Error('媒体文件头和目标类型不符')
}

async function describe(file: FileHandle, kind: AssetKind, maxBytes: number): Promise<AssetRef> {
  const size = (await file.stat()).size
  if (size < 12 || size > maxBytes) throw new Error('媒体文件大小不符')
  const header = Buffer.alloc(12)
  await file.read(header, 0, 12, 0)
  const ext = extension(header, kind, size)
  const hash = createHash('sha256')
  for await (const chunk of file.createReadStream({ start: 0, end: size - 1, autoClose: false }))
    hash.update(chunk)
  const digest = hash.digest('hex')
  return { kind, size, digest, filename: digest + '.' + ext }
}

/** 只在调用方提供的受信目录内核对内容，不跟随同名符号链接。 */
export async function assertAsset(root: string, ref: AssetRef) {
  if (!/^[a-f0-9]{64}\.[a-z0-9]{3,4}$/.test(ref.filename)) throw new Error('素材文件名无效')
  const file = await open(
    join(root, ref.filename),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  )
  try {
    if (!(await file.stat()).isFile()) throw new Error('素材不是普通文件')
    const actual = await describe(file, ref.kind, ref.size)
    if (actual.filename !== ref.filename || actual.digest !== ref.digest || actual.size !== ref.size)
      throw new Error('素材已变化')
  } finally {
    await file.close()
  }
}

export async function saveAsset(
  root: string,
  response: Response,
  policy: AssetPolicy,
  signal?: AbortSignal,
): Promise<AssetRef> {
  try {
    return await writeAsset(root, response, policy, signal)
  } finally {
    if (response.body && !response.body.locked) void response.body.cancel().catch(() => {})
  }
}

async function writeAsset(root: string, response: Response, policy: AssetPolicy, signal?: AbortSignal) {
  const { kind, maxBytes } = policy
  const expected = response.headers.get('content-length')
  if (
    response.status !== 200 ||
    response.redirected ||
    !response.body ||
    !Number.isSafeInteger(maxBytes) ||
    maxBytes <= 0 ||
    (expected !== null && (!/^\d+$/.test(expected) || Number(expected) > maxBytes))
  )
    throw new Error('媒体响应无效或超限')
  signal?.throwIfAborted()
  const temp = join(root, randomUUID() + '.part')
  const file = await open(temp, 'wx+', 0o600)
  try {
    let size = 0
    const reader = response.body.getReader()
    const stop = () => {
      void reader.cancel().catch(() => {})
    }
    signal?.addEventListener('abort', stop, { once: true })
    try {
      while (true) {
        signal?.throwIfAborted()
        const { value, done } = await reader.read().catch(() => {
          signal?.throwIfAborted()
          throw new Error('媒体传输中断')
        })
        if (done) break
        size += value.byteLength
        if (size > maxBytes) throw new Error('素材超限')
        await file.writeFile(value)
      }
    } finally {
      signal?.removeEventListener('abort', stop)
      stop()
    }
    signal?.throwIfAborted()
    if (expected !== null && size !== Number(expected)) throw new Error('素材下载不完整')
    const ref = await describe(file, kind, maxBytes)
    signal?.throwIfAborted()
    try {
      await link(temp, join(root, ref.filename))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      await assertAsset(root, ref)
    }
    return ref
  } finally {
    try {
      await file.close()
    } finally {
      await unlink(temp)
    }
  }
}

// 传输由已授权的出口提供，负责 DNS 与网络地址策略。这里再核对精确来源并禁止重定向。
export async function downloadAsset(
  root: string,
  policy: DownloadPolicy,
  transport: (url: string, init: RequestInit) => Promise<Response>,
  signal?: AbortSignal,
) {
  const { url, allowedHosts } = policy
  if (!validMediaUrl(url)) throw new Error('素材链接无效')
  const { hostname, port } = new URL(url)
  if (
    port ||
    !allowedHosts.includes(hostname) ||
    isIP(hostname) ||
    !hostname.includes('.') ||
    hostname.includes(':') ||
    hostname.endsWith('.localhost')
  )
    throw new Error('素材来源未获准')
  const timeout = AbortSignal.timeout(120000)
  const active = signal ? AbortSignal.any([signal, timeout]) : timeout
  active.throwIfAborted()
  const response = await transport(url, { redirect: 'error', credentials: 'omit', signal: active }).catch(
    () => {
      throw new Error('素材下载失败')
    },
  )
  return saveAsset(root, response, policy, active)
}
