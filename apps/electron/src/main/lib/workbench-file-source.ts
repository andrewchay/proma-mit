import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import { encodeFileEvidenceLocator, type FileEvidenceLocator, type WorkbenchReading } from '@gravitas/shared'
import { readPdfEvidence } from './workbench-pdf-evidence'
import { monthlyRows } from './workbench-monthly-rate'
import { readOfficeEvidence } from './file-preview-service'

export const readingFormats = ['txt', 'md', 'csv', 'pdf', 'xlsx', 'docx', 'pptx', 'vtt', 'srt', 'ts', 'tsx', 'js', 'jsx', 'py', 'sql', 'r', 'go', 'rs', 'java']
const maxBytes = 12 * 1024 * 1024
export const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')

export function readingRows() {
  const rows: WorkbenchReading['rows'] = []
  const gaps = new Set<string>()
  let size = 0
  function add(location: string, raw: string, coordinate?: FileEvidenceLocator) {
    if (rows.length >= 2500 || size >= 200_000) {
      gaps.add('达到读取上限，未包含后续内容')
      return false
    }
    const text = raw.trim()
    if (!text) return true
    const excerpt = text.slice(0, Math.min(4000, 200_000 - size)).replace(/[\uD800-\uDBFF]$/, '')
    if (!excerpt) {
      gaps.add('达到读取上限，未包含后续内容')
      return false
    }
    if (text.length > excerpt.length) gaps.add('部分长段落已截断')
    size += excerpt.length
    rows.push({ location, text: excerpt, locator: coordinate && encodeFileEvidenceLocator(coordinate) })
    return true
  }
  function lines(text: string, format?: string) {
    for (const [i, line] of text.split(/\r\n?|\n/).entries()) {
      const lineNumber = i + 1
      if (!add(`第 ${lineNumber} 行`, line, format === '.csv' ? { kind: 'csv', line: lineNumber }
        : format ? { kind: 'document', paragraph: lineNumber } : undefined)) break
    }
  }
  return { rows, gaps, add, lines }
}

function timestamp(value: string) {
  const match = /^(?:(\d{2,6}):)?([0-5]\d):([0-5]\d)[,.](\d{3})$/.exec(value)
  if (!match) return NaN
  return ((Number(match[1] ?? 0) * 60 + Number(match[2])) * 60 + Number(match[3])) * 1000 + Number(match[4])
}

function readTimedText(text: string, result: ReturnType<typeof readingRows>) {
  result.gaps.add('仅定位字幕时间段，未核验音视频内容与时长')
  const blocks = text.replace(/\r\n?/g, '\n').trim().split(/\n[ \t]*\n+/, 10_001)
  if (blocks.length > 10_000) result.gaps.add('仅检查前 10000 个字幕块')
  for (const block of blocks.slice(0, 10_000)) {
    if (/^(WEBVTT|NOTE|STYLE|REGION)(?:\s|$)/.test(block)) continue
    // 可选的标识行之后必须只有一条时间轴。设置参数不参与定位。
    const [first = '', second = ''] = block.split('\n', 2)
    const timing = first.includes('-->') ? first : second
    const offset = timing === first ? 0 : first.length + 1
    const caption = block.slice(offset + timing.length + 1)
    const [start = '', arrow, end = ''] = timing.trim().split(/[ \t]+/, 3)
    const startMs = timestamp(start)
    const endMs = timestamp(end)
    if (arrow !== '-->' || block.indexOf('-->') !== block.lastIndexOf('-->') || !(startMs < endMs) || !caption.trim()) {
      result.gaps.add('部分字幕缺少有效时间或文字，已跳过')
      continue
    }
    if (!result.add(start + ' --> ' + end, caption, { kind: 'media', startMs, endMs })) break
  }
}

/** 后台核对仅计算源文件版本，不解析原文或调用模型。 */
export async function readSourceBytes(path:string) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  let bytes: Buffer
  try {
    const before = await handle.stat()
    if (!before.isFile() || before.size > maxBytes) throw new Error('请选择 12 MB 以内的普通文件')
    bytes = Buffer.alloc(before.size)
    let offset = 0
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset)
      if (!bytesRead) throw new Error('文件已变化，请重新选择')
      offset += bytesRead
    }
    const after = await handle.stat()
    if (after.size !== before.size || after.ctimeMs !== before.ctimeMs) throw new Error('读取时文件已变化')
  } finally { await handle.close() }

  return bytes
}

export async function readPickedFile(path: string): Promise<WorkbenchReading> {
  const ext = extname(path).toLowerCase()
  if (!readingFormats.includes(ext.slice(1))) throw new Error('暂不支持该文件格式')
  const result = readingRows()
  const bytes = await readSourceBytes(path)

  if (ext === '.pdf') {
    const pdf = await readPdfEvidence(bytes)
    for (const gap of pdf.gaps) result.gaps.add(gap)
    for (const row of pdf.rows) {
      if (!result.add(row.location, row.text, row.coordinate)) break
    }
  } else if (['.xlsx', '.docx', '.pptx'].includes(ext)) {
    const cells:Parameters<typeof monthlyRows>[0]=[]
    for (const row of readOfficeEvidence(bytes, ext)) {
      if (!result.add(row.location, row.text, row.coordinate)) break
      if (ext==='.xlsx' && cells.length<=5000) cells.push({...row,text:row.text.trim()})
    }
    if (ext==='.xlsx' && cells.length<=5000 && !result.gaps.size) {
      for(const item of monthlyRows(cells)) if (!result.add(item.location,item.text)) break
    }
    result.gaps.add(ext === '.xlsx' ? '仅提取单元格存储值，公式未重算' : '仅提取正文，不含图像和备注')
  } else {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    if (text.includes('\0')) throw new Error('请选择 UTF-8 文本文件')
    if (ext === '.srt' || ext === '.vtt') readTimedText(text, result)
    else result.lines(text, ext)
  }
  if (!result.rows.length) throw new Error(ext === '.pdf' ? '没有可读文字，' + [...result.gaps].slice(0, 2).join('，') : '没有可读文字或有效时间段')
  const version = digest(bytes)
  return {
    label: basename(path), kind: 'file', rows: result.rows,
    snapshot: {
      sourceId: 'file-' + digest(path), snapshotId: randomUUID(), version, capturedAt: Date.now(),
      contentDigest: digest(JSON.stringify(result.rows)), coverage: result.gaps.size ? 'partial' : 'complete',
      missingReasons: [...result.gaps],
    },
  }
}
