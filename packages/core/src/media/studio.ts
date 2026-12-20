import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createReadStream } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { join } from 'node:path'
import { assertAsset, saveAsset, type AssetRef } from './assets.ts'

export interface StudioTools {
  ffmpeg: string
  ffprobe: string
}
interface Shot {
  asset: AssetRef
  duration: number
}
export interface CutPlan {
  ratio: '16:9' | '9:16'
  shots: readonly Shot[]
  sound: AssetRef
}

export function replaceShot(plan: CutPlan, index: number, expectedDigest: string, asset: AssetRef): CutPlan {
  if (
    !Number.isInteger(index) ||
    !plan.shots[index] ||
    plan.shots[index]!.asset.digest !== expectedDigest ||
    asset.kind === 'audio'
  )
    throw new Error('镜头或来源版本无效')
  return structuredClone({
    ...plan,
    shots: plan.shots.map((shot, i) => (i === index ? { ...shot, asset } : shot)),
  })
}
async function run(binary: string, args: string[], signal?: AbortSignal) {
  signal?.throwIfAborted()
  try {
    return (
      await promisify(execFile)(binary, args, {
        timeout: 120000,
        signal,
        maxBuffer: 1024 * 1024,
        encoding: 'utf8',
      })
    ).stdout
  } catch {
    signal?.throwIfAborted()
    throw new Error('媒体探测或合成失败，请检查格式和本机工具')
  }
}

export async function inspectClip(root: string, tools: StudioTools, asset: AssetRef, signal?: AbortSignal) {
  if (asset.kind !== 'video') throw new Error('需要视频素材')
  await assertAsset(root, asset)
  return probe(join(root, asset.filename), tools, signal)
}
async function probe(path: string, tools: StudioTools, signal?: AbortSignal) {
  const result = await run(
    tools.ffprobe,
    [
      '-v',
      'error',
      '-protocol_whitelist',
      'file',
      '-f',
      'mov',
      '-show_entries',
      'stream=codec_type,width,height,duration:format=duration',
      '-of',
      'json',
      path,
    ],
    signal,
  )
  interface Stream {
    codec_type: string
    width: number
    height: number
    duration?: string
  }
  const data: { streams: Stream[]; format: { duration: string } } = JSON.parse(result)
  const video = data.streams.find((stream) => stream.codec_type === 'video')
  const duration = Number(video?.duration ?? data.format.duration)
  if (!video || !(video.width > 0 && video.height > 0 && Number.isFinite(duration) && duration > 0))
    throw new Error('无有效视频轨')
  return {
    width: video.width,
    height: video.height,
    duration,
    audio: data.streams.some((s) => s.codec_type === 'audio'),
  }
}

// 显式使用独立配音替换原声。无论整片还是多镜头，始终写入新文件并保留源素材。
export async function compose(root: string, tools: StudioTools, input: CutPlan, signal?: AbortSignal) {
  const { shots, ratio, sound } = structuredClone(input)
  if (!['16:9', '9:16'].includes(ratio) || !shots.length || shots.length > 32 || sound.kind !== 'audio')
    throw new Error('合成计划无效')
  const [width, height] = ratio === '9:16' ? [720, 1280] : [1280, 720]
  const args = ['-nostdin', '-v', 'error', '-xerror']
  const filters: string[] = []
  let total = 0
  for (const [i, { asset, duration }] of shots.entries()) {
    if (!Number.isInteger(duration) || duration < 1 || total + duration > 300) throw new Error('镜头时长无效')
    total += duration
    args.push('-protocol_whitelist', 'file')
    if (asset.kind === 'image') {
      await assertAsset(root, asset)
      args.push('-loop', '1', '-framerate', '24')
    } else {
      const info = await inspectClip(root, tools, asset, signal)
      if (info.duration + 0.04 < duration) throw new Error('视频镜头过短')
      args.push('-f', 'mov', '-t', String(duration))
    }
    args.push('-i', join(root, asset.filename))
    filters.push(
      '[' +
        i +
        ':v:0]scale=' +
        width +
        ':' +
        height +
        ':force_original_aspect_ratio=decrease,pad=' +
        width +
        ':' +
        height +
        ':(ow-iw)/2:(oh-ih)/2,setsar=1,fps=24,trim=end_frame=' +
        duration * 24 +
        ',format=yuv420p,setpts=N/(24*TB)[v' +
        i +
        ']',
    )
  }
  await assertAsset(root, sound)
  args.push('-protocol_whitelist', 'file', '-i', join(root, sound.filename))
  filters.push(shots.map((_, i) => '[v' + i + ']').join('') + 'concat=n=' + shots.length + ':v=1:a=0[out]')
  const temp = await mkdtemp(join(root, '.render-'))
  try {
    const path = join(temp, 'clip.mp4')
    await run(
      tools.ffmpeg,
      [
        ...args,
        '-filter_complex',
        filters.join(';'),
        '-map',
        '[out]',
        '-map',
        shots.length + ':a:0',
        '-af',
        'apad',
        '-t',
        String(total),
        '-r',
        '24',
        '-fps_mode',
        'cfr',
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-c:a',
        'aac',
        '-movflags',
        '+faststart',
        path,
      ],
      signal,
    )
    const info = await probe(path, tools, signal)
    if (
      !info.audio ||
      info.width !== width ||
      info.height !== height ||
      Math.abs(info.duration - total) > 0.1
    )
      throw new Error('成片规格不符')
    const response = new Response(
      Readable.toWeb(createReadStream(path)) as unknown as ReadableStream<Uint8Array>,
    )
    const asset = await saveAsset(root, response, { kind: 'video', maxBytes: 512 * 1024 * 1024 }, signal)
    return { asset, info, shots, sound, ratio }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}
