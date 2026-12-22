import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { open, writeFile } from 'node:fs/promises'
import { extname } from 'node:path'
import { promisify } from 'node:util'
import { editorialVideoPath, fileDigest, type EditorialNarration } from './editorial-video-versions'

const run = promisify(execFile)
const maxAudioBytes = 32 * 1024 * 1024

export function editorialNarrationPath(narration: EditorialNarration): string {
  if (!['wav', 'mp3', 'm4a'].includes(narration.format)) throw new Error('配音格式无效')
  return editorialVideoPath(narration.assetId).replace(/\.mp4$/, '-narration.' + narration.format)
}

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

export async function renderEditorialNarration(
  video: string, audio: string, format: EditorialNarration['format'], output: string,
): Promise<void> {
  try {
    const { stdout } = await run('ffprobe', [
      '-v', 'error', '-protocol_whitelist', 'file', '-f', 'mov', '-select_streams', 'v:0',
      '-show_entries', 'stream=duration', '-of', 'default=noprint_wrappers=1:nokey=1', video,
    ], { timeout: 10000 })
    const duration = Number(stdout.trim())
    if (!Number.isFinite(duration) || duration <= 0) throw new Error('成片时长未知')
    await run('ffmpeg', [
      '-nostdin', '-loglevel', 'error', '-xerror',
      '-protocol_whitelist', 'file', '-f', 'mov', '-i', video,
      '-protocol_whitelist', 'file', '-f', format === 'm4a' ? 'mov' : format, '-i', audio,
      '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'aac', '-af', 'apad',
      '-t', String(duration), '-movflags', '+faststart', output,
    ], { timeout: 60_000 })
  } catch {
    throw new Error('无法合成配音，请确认音频可播放且本机 FFmpeg 可用')
  }
}
