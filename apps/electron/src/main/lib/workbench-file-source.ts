import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import { encodeFileEvidenceLocator, type FileEvidenceLocator, type WorkbenchReading } from '@gravitas/shared'
import { readOfficeEvidence } from './file-preview-service'

export const readingFormats = ['txt', 'md', 'csv', 'pdf', 'xlsx', 'docx', 'pptx']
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
    const excerpt = text.slice(0, Math.min(4000, 200_000 - size))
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

export async function readPickedFile(path: string): Promise<WorkbenchReading> {
  const ext = extname(path).toLowerCase()
  if (!readingFormats.includes(ext.slice(1))) throw new Error('暂不支持该文件格式')
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  const result = readingRows()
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

  if (ext === '.pdf') {
    const parse = (await import('pdf-parse/lib/pdf-parse.js')).default
    let page = 0
    const doc = await parse(Uint8Array.from(bytes), {
      max: 100,
      pagerender: async item => {
        const current = item.pageNumber
        page++
        const text = (await item.getTextContent()).items.map(part => part.str).join(' ')
        if (!text.trim()) result.gaps.add('部分页没有文字层，未做 OCR')
        result.add(`第 ${current} 页`, text, { kind: 'pdf', page: current })
        return ''
      },
    })
    if (doc.numpages > page) result.gaps.add('未读取所有 PDF 页面')
    result.gaps.add('仅提取 PDF 文字层')
  } else if (['.xlsx', '.docx', '.pptx'].includes(ext)) {
    for (const row of readOfficeEvidence(bytes, ext)) {
      if (!result.add(row.location, row.text, row.coordinate)) break
    }
    result.gaps.add(ext === '.xlsx' ? '仅提取单元格存储值，公式未重算' : '仅提取正文，不含图像和备注')
  } else {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    if (text.includes('\0')) throw new Error('请选择 UTF-8 文本文件')
    result.lines(text, ext)
  }
  if (!result.rows.length) throw new Error('没有可读文字，扫描页需先做 OCR')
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
