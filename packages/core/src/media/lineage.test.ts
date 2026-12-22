import { test, expect } from 'bun:test'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRunway, composeWithLineage, verifyLineage, type RunwayInput } from './index.ts'
const ffmpeg = Bun.which('ffmpeg'),
  ffprobe = Bun.which('ffprobe')
for (const visual of ['video', 'image'] as const)
  test.skipIf(!ffmpeg || !ffprobe)(
    'Runway 模拟返回' + visual + '与语音，下载后用真实素材合成并复核版本',
    async () => {
      const root = await mkdtemp(join(tmpdir(), 'lineage-'))
      try {
        const ids = ['497f6eca-6276-4993-bfeb-53cbbbba6f08', '497f6eca-6276-4993-bfeb-53cbbbba6f09']
        const inputs: RunwayInput[] = [
          visual === 'video'
            ? {
                op: 'text_to_video',
                prompt: 'private prompt',
                duration: 2,
                ratio: '9:16',
              }
            : { op: 'text_to_image', prompt: 'private prompt', ratio: '9:16' },
          { op: 'text_to_speech', voice: 'Leslie', prompt: 'secret phrase' },
        ]
        let submitted = 0
        const client = createRunway({
          channelId: 'demo',
          key: 'fake-key',
          fetcher: async (path, init) => {
            if (init.method === 'POST') return Response.json({ id: ids[submitted++] })
            const id = path.split('/').pop()
            return Response.json({
              id,
              status: 'SUCCEEDED',
              output: ['https://cdn.example.org/' + id + '?sig=SECRET'],
            })
          },
        })
        const sources = []
        for (const [i, input] of inputs.entries()) {
          const task = await client.submit(input)
          const file = join(root, i ? 's.wav' : visual === 'image' ? 'frame.png' : 'clip.mp4')
          await promisify(execFile)(ffmpeg!, [
            '-v',
            'error',
            '-f',
            'lavfi',
            '-i',
            i ? 'sine=duration=2' : 'color=c=teal:r=24:s=180x320:d=2',
            ...(!i && visual === 'image' ? ['-frames:v', '1', '-threads', '1', '-update', '1'] : []),
            file,
          ])
          const asset = await client.collect(JSON.parse(JSON.stringify(task)), root, {
            allowedHosts: ['cdn.example.org'],
            maxBytes: 1000000,
            transport: async (url, init) => {
              expect(url).toContain(ids[i]!)
              expect(init.headers).toBeUndefined()
              expect(init.credentials).toBe('omit')
              return new Response(await readFile(file))
            },
          })
          expect(asset.kind).toBe(i ? 'audio' : visual)
          sources.push({
            asset,
            channelId: task.channelId,
            model: task.model,
            taskId: task.id,
            request: input,
          })
        }
        const tools = { ffmpeg: ffmpeg!, ffprobe: ffprobe! }
        const plan = {
          ratio: '9:16' as const,
          shots: [{ asset: sources[0]!.asset, duration: 2 }],
          sound: sources[1]!.asset,
        }
        const { lineage, render } = await composeWithLineage(root, tools, plan, sources)
        const encoded = JSON.stringify(lineage)
        for (const forbidden of ['SECRET', 'private prompt', 'secret phrase', 'fake-key'])
          expect(encoded).not.toContain(forbidden)
        const mutable = JSON.parse(encoded)
        const verified = verifyLineage(root, mutable, lineage.version)
        mutable.manifest.output.filename = 'other'
        expect((await verified).manifest.output.filename).toBe(render.asset.filename)
        await expect(composeWithLineage(root, tools, plan, sources.slice(1))).rejects.toThrow()
        const changed = JSON.parse(encoded)
        changed.manifest.shots[0].source.requestDigest = 'new'
        await expect(verifyLineage(root, changed, lineage.version)).rejects.toThrow()
        await writeFile(join(root, render.asset.filename), 'changed')
        await expect(verifyLineage(root, lineage, lineage.version)).rejects.toThrow()
        expect(submitted).toBe(2)
      } finally {
        await rm(root, { recursive: true })
      }
    },
    30000,
  )
