import { test, expect } from 'bun:test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { saveAsset, assertAsset } from './assets.ts'
import { compose, inspectClip, replaceShot } from './studio.ts'
const ffmpeg = Bun.which('ffmpeg'),
  ffprobe = Bun.which('ffprobe')
test.skipIf(!ffmpeg || !ffprobe)(
  '真实 FFmpeg 合成、单镜换版、保留旧版、检查画幅音轨并拒绝过短镜头',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'studio-'))
    const tools = { ffmpeg: ffmpeg!, ffprobe: ffprobe! }
    const duration = process.env.MEDIA_LONG_TEST === '1' ? 15 : 1
    async function sample(src: string, file: string) {
      const path = join(root, file)
      await promisify(execFile)(tools.ffmpeg, [
        '-v',
        'error',
        '-f',
        'lavfi',
        '-i',
        src,
        ...(file.endsWith('png') ? ['-frames:v', '1'] : []),
        path,
      ])
      return saveAsset(root, new Response(await readFile(path)), {
        kind: file.endsWith('png') ? 'image' : 'audio',
        maxBytes: 5000000,
      })
    }
    try {
      const a = await sample('color=c=red:s=180x320', 'a.png')
      const b = await sample('color=c=blue:s=180x320', 'b.png')
      const sound = await sample('sine=frequency=440:duration=' + duration * 2, 'tone.wav')
      const plan = {
        ratio: '9:16' as const,
        shots: [
          { asset: a, duration },
          { asset: b, duration },
        ],
        sound,
      }
      const first = await compose(root, tools, plan)
      expect(first.info).toMatchObject({ width: 720, height: 1280, audio: true })
      expect(first.info.duration).toBeCloseTo(duration * 2, 1)
      const next = replaceShot(plan, 1, b.digest, a)
      expect(next.shots[0]).toEqual(plan.shots[0])
      expect(() => replaceShot(plan, 1, a.digest, b)).toThrow()
      const second = await compose(root, tools, next)
      expect(second.asset.digest).not.toBe(first.asset.digest)
      await assertAsset(root, first.asset)
      expect((await inspectClip(root, tools, second.asset)).audio).toBe(true)
      await expect(
        compose(root, tools, { ...plan, shots: [{ asset: first.asset, duration: 2 * duration + 1 }] }),
      ).rejects.toThrow('过短')
    } finally {
      await rm(root, { recursive: true })
    }
  },
  120000,
)
test('新版修改时长和配音不改变旧版', () => {
  const asset = { kind: 'image' as const, digest: 'a', size: 20, filename: 'a.png' }
  const plan = {
    ratio: '16:9' as const,
    shots: [
      { asset, duration: 2 },
      { asset, duration: 2 },
    ],
    sound: { ...asset, kind: 'audio' as const },
  }
  const next = replaceShot(plan, 0, 'a', asset)
  next.shots[1]!.duration = 9
  next.sound.digest = 'b'
  expect(plan.shots[1]!.duration).toBe(2)
  expect(plan.sound.digest).toBe('a')
})
