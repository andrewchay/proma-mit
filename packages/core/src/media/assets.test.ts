import { test, expect } from 'bun:test'
import { mkdtemp, readFile, rm, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { saveAsset, downloadAsset, assertAsset } from './assets.ts'
const bytes = Uint8Array.from([
  0, 0, 0, 20, 102, 116, 121, 112, 105, 115, 111, 109, 0, 0, 0, 0, 105, 115, 111, 109,
])
const url = 'https://cdn.example.org/a?sig=secret'
const policy = { url, allowedHosts: ['cdn.example.org'], maxBytes: 64, kind: 'video' as const }
test('同内容复用、换版不覆盖，签名链接不进素材记录', async () => {
  const root = await mkdtemp(join(tmpdir(), 'media-'))
  try {
    const first = await downloadAsset(root, policy, async (_, init) => {
      expect(init.redirect).toBe('error')
      return new Response(bytes)
    })
    const same = await saveAsset(root, new Response(bytes), policy)
    expect(same).toEqual(first)
    expect(JSON.stringify(first)).not.toContain('secret')
    const second = await saveAsset(root, new Response(new Uint8Array([...bytes, 1])), policy)
    expect(second.digest).not.toBe(first.digest)
    expect(Array.from(await readFile(join(root, first.filename)))).toEqual([...bytes])
    await assertAsset(root, first)
    await expect(assertAsset(root, { ...first, filename: '../file' })).rejects.toThrow()
  } finally {
    await rm(root, { recursive: true })
  }
})
test('超限、截断、类型错配、来源不符和取消不留半成品', async () => {
  const root = await mkdtemp(join(tmpdir(), 'media-'))
  try {
    for (const body of [
      new Response(new Uint8Array(120)),
      new Response('html'),
      new Response(bytes, { headers: { 'content-length': '30' } }),
      new Response(bytes, { status: 206 }),
    ]) {
      await expect(saveAsset(root, body, policy)).rejects.toThrow()
    }
    let sends = 0
    for (const target of [
      'https://cdn.example.org.evil.org/',
      'http://cdn.example.org/',
      'https://127.0.0.1/',
    ]) {
      await expect(
        downloadAsset(root, { ...policy, url: target }, async () => {
          sends++
          return new Response(bytes)
        }),
      ).rejects.toThrow()
    }
    expect(sends).toBe(0)
    await expect(saveAsset(root, new Response(bytes), policy, AbortSignal.abort())).rejects.toThrow()
    expect(await readdir(root)).toEqual([])
  } finally {
    await rm(root, { recursive: true })
  }
})

test('流中断不泄漏签名，提前拒收停止下载', async () => {
  const root = await mkdtemp(join(tmpdir(), 'broken-'))
  try {
    let stopped = false
    const stream = new ReadableStream<Uint8Array>({
      cancel() {
        stopped = true
      },
    })
    await expect(
      saveAsset(root, new Response(stream, { headers: { 'content-length': '200' } }), policy),
    ).rejects.toThrow()
    expect(stopped).toBe(true)
    const broken = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(new Error(url))
      },
    })
    await expect(saveAsset(root, new Response(broken), policy)).rejects.toThrow('媒体传输中断')
    expect(await readdir(root)).toEqual([])
  } finally {
    await rm(root, { recursive: true })
  }
})
