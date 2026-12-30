import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { open, writeFile } from 'node:fs/promises'
import { extname } from 'node:path'
import { promisify } from 'node:util'
import { fileDigest, type EditorialNarration } from './editorial-video-versions'

const run = promisify(execFile)
const maxAudioBytes = 32 * 1024 * 1024

/** 只读取用户在系统文件选择器中明确选中的普通文件。 */
export async function snapshotNarration(source: string, target: string, assetId: string): Promise<EditorialNarration> {
  const format = extname(source).slice(1).toLowerCase()
  if (format !== 'wav' && format !== 'mp3' && format !== 'm4a') throw new Error('请选择 WAV、MP3 或 M4A 配音文件')
  const file = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await file.stat()
    if (!info.isFile() || info.size === 0 || info.size > maxAudioBytes) throw new Error('配音文件为空或超过 32 MB')
    const bytes = Buffer.alloc(info.size + 1)
    let length = 0
    while (length < bytes.length) {
      const { bytesRead } = await file.read(bytes, length, bytes.length - length, length)
      if (!bytesRead) break
      length += bytesRead
    }
    if (length !== info.size || (await file.stat()).mtimeMs !== info.mtimeMs) throw new Error('读取期间配音文件已变更')
    await writeFile(target, bytes.subarray(0, length), { flag: 'wx', mode: 0o600 })
    return { assetId, format, sha256: await fileDigest(target) }
  } finally {
    await file.close()
  }
}

// 只检测本机快照的首个目标流，避免将容器总时长或封面图误作音频长度。
async function streamSeconds(path: string, format: string, stream: 'a:0' | 'v:0'): Promise<number> {
  const { stdout } = await run('ffprobe', [
    '-v', 'error', '-protocol_whitelist', 'file', '-f', format, '-select_streams', stream,
    '-show_entries', 'stream=duration', '-of', 'default=noprint_wrappers=1:nokey=1', path,
  ], { timeout: 10000 })
  const seconds = Number(stdout.trim())
  if (!Number.isFinite(seconds) || seconds <= 0) throw new Error('配音或画面时长未知')
  return seconds
}

export async function renderEditorialNarration(
  video: string, audio: string, format: EditorialNarration['format'], output: string,
): Promise<void> {
  const audioFormat = format === 'm4a' ? 'mov' : format
  const [duration, voiceDuration] = await Promise.all([
    streamSeconds(video, 'mov', 'v:0'), streamSeconds(audio, audioFormat, 'a:0'),
  ]).catch(() => { throw new Error('无法读取配音或画面时长，请确认文件可播放且本机 FFprobe 可用') })
  // 与分镜时间轴一致，允许编码起止误差 0.1 秒。短配音沿用补静音。
  if (voiceDuration - duration > 0.1) {
    throw new Error('配音超过画面时长（' + voiceDuration.toFixed(2) + ' 秒 / ' + duration.toFixed(2) + ' 秒），请先裁剪配音，原版已保留')
  }
  try {
    await run('ffmpeg', [
      '-nostdin', '-loglevel', 'error', '-xerror',
      '-protocol_whitelist', 'file', '-f', 'mov', '-i', video,
      '-protocol_whitelist', 'file', '-f', audioFormat, '-i', audio,
      '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'aac', '-af', 'apad',
      '-t', String(duration), '-movflags', '+faststart', output,
    ], { timeout: 60_000 })
  } catch {
    throw new Error('无法合成配音，请确认音频可播放且本机 FFmpeg 可用')
  }
}
