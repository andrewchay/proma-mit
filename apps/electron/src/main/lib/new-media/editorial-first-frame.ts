import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { nativeImage } from 'electron'

const maxBytes = 8 * 1024 * 1024
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])

export async function readEditorialFirstFrame(path: string) {
  const entry = await lstat(path)
  if (!entry.isFile()) throw new Error('请选择本地 PNG 或 JPEG 图片文件')
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  let bytes: Buffer
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.size < 24 || stat.size > maxBytes) throw new Error('首帧图片须小于等于 8 MB')
    bytes = Buffer.allocUnsafe(stat.size + 1)
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0)
    if (bytesRead !== stat.size) throw new Error('读取时图片文件发生变化，请重新选择')
    bytes = bytes.subarray(0, bytesRead)
  } finally {
    await file.close()
  }
  if (!bytes.subarray(0, 8).equals(pngSignature) && !bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]))) {
    throw new Error('首帧仅支持 PNG 或 JPEG 图片')
  }
  const image = nativeImage.createFromBuffer(bytes)
  if (image.isEmpty()) throw new Error('首帧图片无法解码')
  const { width, height } = image.getSize()
  const ratio = width / height
  if (width < 300 || height < 300 || width > 6000 || height > 6000 || ratio < 0.4 || ratio > 2.5) {
    throw new Error('首帧图片宽和高须为 300–6000 像素，宽高比须为 0.4–2.5')
  }
  // 本机重编码移除原文件元数据。授权与任务绑定发送给方舟的确切字节。
  const png = image.toPNG()
  if (!png.length || png.length > maxBytes) throw new Error('处理后的首帧图片超过 8 MB，请选择较小的图片')
  return {
    dataUrl: 'data:image/png;base64,' + png.toString('base64'),
    summary: { sha256: createHash('sha256').update(png).digest('hex'), width, height },
  }
}
