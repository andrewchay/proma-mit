import { createHash, randomUUID } from 'node:crypto'
import { closeSync, constants, fstatSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DevelopmentSnapshotFile } from '@gravitas/shared'
import { ownerSnapshotHasFilePathQuote, readOwnerMetadataQuote } from './project-owner-quote'

export const READ_OWNER_SNAPSHOT_TOOL = 'ReadOwnerSnapshot'
export const OWNER_INLINE_SNAPSHOT_BYTES = 32 * 1024
export const OWNER_REVIEW_EVIDENCE_ONLY_CONTENT = '完整源码保存在已核验的冻结快照。请参照独立评审逐项证据及验证回执。'
const PAGE_CHARS = 4000
const MAX_READ_RANGES = 8192
const MAX_LEDGER_BYTES = 1024 * 1024

export interface OwnerSnapshotFile {
  file: DevelopmentSnapshotFile
  oldContent: string | null
  newContent: string | null
  attachmentBaseline?: { sha256: string; content: string }
}

type Side = 'before' | 'after'
interface ReadRange { file: number; side: Side; start: number; end: number }

export function ownerSnapshotDigest(content: string): string {
  return createHash('sha256').update(content).digest('hex')
}

function lineStarts(text: string): number[] {
  const starts = [0]
  for (const match of text.matchAll(/\r\n|\r|\n/g)) starts.push(match.index + match[0].length)
  return starts
}

/** 定位可能变化的行。只排除逐行相同的首尾；没有基线的文件保留完整范围。 */
function changedLines(before: string | null, after: string | null) {
  if (before === null || after === null) return null
  const beforeLines = before.split(/(?<=\n)|(?<=\r)(?!\n)/)
  const afterLines = after.split(/(?<=\n)|(?<=\r)(?!\n)/)
  let start = 0, suffix = 0
  while (start < Math.min(beforeLines.length, afterLines.length) && beforeLines[start] === afterLines[start]) start++
  while (suffix < Math.min(beforeLines.length, afterLines.length) - start
    && beforeLines[beforeLines.length - 1 - suffix] === afterLines[afterLines.length - 1 - suffix]) suffix++
  return { startLine: start + 1, beforeEndLine: beforeLines.length - suffix, afterEndLine: afterLines.length - suffix }
}

function sourceForSide(file: OwnerSnapshotFile, side: Side) {
  return side === 'before' ? file.oldContent ?? file.attachmentBaseline?.content ?? null : file.newContent
}

export function ownerSnapshotDirectory(files: readonly OwnerSnapshotFile[]): string {
  return JSON.stringify({ files: files.map((entry, index) => {
    const { file, newContent, attachmentBaseline } = entry
    const before = sourceForSide(entry, 'before')
    return {
      id: `F${index + 1}`,
      path: file.path,
      change: file.changeType,
      beforeLines: before ? lineStarts(before).length : 0,
      afterLines: newContent ? lineStarts(newContent).length : 0,
      changedLines: changedLines(before, newContent),
      ...(attachmentBaseline ? { uploadedBaselineSha256: attachmentBaseline.sha256 } : {}),
    }
  }) })
}

export function readOwnerSnapshotPage(files: readonly OwnerSnapshotFile[], input: unknown) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('请指定快照文件编号和起始位置')
  const { fileId, side = 'after', line = 1, column = 1, query, ...other } = input as Record<string, unknown>
  const index = typeof fileId === 'string' && /^F[1-9]\d{0,2}$/.test(fileId) ? Number(fileId.slice(1)) : 0
  const file = files[index - 1]
  if (!file || (side !== 'before' && side !== 'after') || !Number.isSafeInteger(line) || !Number.isSafeInteger(column)
    || Number(line) < 1 || Number(column) < 1 || Object.keys(other).length) throw new Error('快照文件编号或位置无效')
  const source = sourceForSide(file, side)
  if (source === null) throw new Error('此快照版本没有该文件')
  const starts = lineStarts(source)
  const lineIndex = Number(line) - 1
  const start = starts[lineIndex]! + Number(column) - 1
  if (lineIndex >= starts.length || start >= (starts[lineIndex + 1] ?? source.length + 1)) throw new Error('快照起始行列超出范围')
  if (start < source.length && /[\uDC00-\uDFFF]/.test(source[start]!)) throw new Error('起始列位于 Unicode 字符内部')
  const cursor = (offset: number) => {
    let currentLine = lineIndex
    while (currentLine + 1 < starts.length && starts[currentLine + 1]! <= offset) currentLine++
    return { fileId, side, line: currentLine + 1, column: offset - starts[currentLine]! + 1 }
  }
  if (query !== undefined) {
    if (typeof query !== 'string' || !query.trim() || query.length > 200) throw new Error('搜索词须包含 1–200 个字符')
    const matches = []
    let nextOffset = source.indexOf(query, start)
    while (nextOffset !== -1 && matches.length < 12) {
      matches.push(cursor(nextOffset))
      nextOffset = source.indexOf(query, nextOffset + query.length)
    }
    return { range: null, result: { fileId, side, matches, next: nextOffset < 0 ? null : cursor(nextOffset) } }
  }
  let end = Math.min(start + PAGE_CHARS, source.length)
  if (end < source.length && (/[\uDC00-\uDFFF]/.test(source[end]!) || source[end - 1] === '\r' && source[end] === '\n')) end--
  const range: ReadRange = { file: index, side, start, end }
  return {
    range,
    result: { fileId, path: file.file.path, side, line, column, text: source.slice(start, end),
      next: end === source.length ? null : cursor(end) },
  }
}

function ledgerPath(directory: string, executionId: string): string {
  return join(directory, `owner-snapshot-reads-${ownerSnapshotDigest(executionId)}.json`)
}

export function readOwnerSnapshotLog(directory: string, executionId: string, contentSha256: string) {
  const path = ledgerPath(directory, executionId)
  let fd: number
  try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK) } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return { ranges: [] as ReadRange[], lastProgressAt: undefined }
    throw cause
  }
  let value: { executionId: string; contentSha256: string; ranges: ReadRange[]; lastProgressAt?: number }
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.size > MAX_LEDGER_BYTES) throw new Error('快照读取记录文件无效')
    value = JSON.parse(readFileSync(fd, 'utf8')) as typeof value
  } finally { closeSync(fd) }
  if (value.executionId !== executionId || value.contentSha256 !== contentSha256 || !Array.isArray(value.ranges)
    || value.ranges.length > MAX_READ_RANGES || value.ranges.some(range => !range || !Number.isSafeInteger(range.file)
      || range.file < 1 || (range.side !== 'before' && range.side !== 'after') || !Number.isSafeInteger(range.start)
      || !Number.isSafeInteger(range.end) || range.start < 0 || range.start >= range.end)) throw new Error('快照读取记录不匹配')
  const at = value.lastProgressAt
  return { ranges:value.ranges, lastProgressAt:at && Number.isSafeInteger(at) && at > 0 ? at : undefined }
}

export function readOwnerSnapshotRanges(directory: string, executionId: string, contentSha256: string) {
  return readOwnerSnapshotLog(directory, executionId, contentSha256).ranges
}

export function recordOwnerSnapshotRange(directory: string, executionId: string, contentSha256: string, range: ReadRange): void {
  if (range.start === range.end) return
  const ranges = readOwnerSnapshotRanges(directory, executionId, contentSha256)
  if (ranges.some(item => item.file === range.file && item.side === range.side && item.start <= range.start && item.end >= range.end)) return
  const merged = mergeRanges([...ranges, range])
  if (merged.length > MAX_READ_RANGES) throw new Error('快照读取区间过多，请连续读取同一个段落')
  const path = ledgerPath(directory, executionId)
  const temp = `${path}.${randomUUID()}.tmp`
  try {
    writeFileSync(temp, JSON.stringify({ executionId, contentSha256, lastProgressAt: Date.now(), ranges: merged }), { flag: 'wx', mode: 0o600 })
    renameSync(temp, path)
  } finally {
    rmSync(temp, { force: true })
  }
}

function mergeRanges(ranges: readonly ReadRange[]) {
  return [...ranges].map(item => ({...item})).sort((a, b) => a.file - b.file || a.side.localeCompare(b.side) || a.start - b.start)
    .reduce<ReadRange[]>((result, item) => {
      const previous = result.at(-1)
      if (previous?.file === item.file && previous.side === item.side && previous.end >= item.start) previous.end = Math.max(previous.end, item.end)
      else result.push(item)
      return result
    }, [])
}

/** 完整覆盖只按本次实际返回的正文计数。搜索命中、空文件和目录展示不计。 */
export function ownerSnapshotReadReport(files: readonly OwnerSnapshotFile[], ranges: readonly ReadRange[]) {
  const coverage = { after: { read: 0, total: 0 }, before: { read: 0, total: 0 } }
  const missing: string[] = []
  const unread: string[] = []
  let complete = 0
  const groups = new Map<string, ReadRange[]>()
  for (const range of ranges) {
    const file = files[range.file - 1]
    const source = file && sourceForSide(file, range.side)
    const insidePair = (i:number) => /[\uDC00-\uDFFF]/.test(source?.charAt(i) ?? '')
    if (!source || !Number.isSafeInteger(range.start) || !Number.isSafeInteger(range.end) ||
        range.start < 0 || range.start >= range.end || range.end > source.length ||
        insidePair(range.start) || insidePair(range.end)) throw Error('快照读取区间超出原文')
  }
  for (const range of mergeRanges(ranges)) {
    const key = range.file + range.side
    const group = groups.get(key) ?? []
    group.push(range)
    groups.set(key,group)
  }
  for (const [i,file] of files.entries()) {
    for (const side of ['before','after'] as const) {
      const source = sourceForSide(file,side)
      if (!source) continue
      const pages = groups.get((i+1)+side) ?? []
      coverage[side].total += Buffer.byteLength(source)
      for (const page of pages) coverage[side].read += Buffer.byteLength(source.slice(page.start,page.end))
      if (side !== 'after') continue
      const id = 'F'+(i+1)
      if (!pages.length) unread.push(id)
      else if (pages.length === 1 && pages[0]!.start === 0 && pages[0]!.end === source.length) complete++
      else {
        let cursor = 0
        const gaps: string[] = []
        for (const {start,end} of pages) {
          if (cursor < start) gaps.push((cursor+1)+'–'+start)
          cursor = end
        }
        if (cursor < source.length) gaps.push((cursor+1)+'–'+source.length)
        missing.push(id+' 缺 '+gaps.join('、'))
      }
    }
  }
  const total = complete + missing.length + unread.length
  const summary = '新版非空文件完整覆盖 '+complete+'/'+total+'，部分读取 '+missing.length+'，未读 '+unread.length
  const details = [unread.length ? '未读 '+unread.join('、') : '',
    missing.length ? '缺失位置（UTF-16，从 1 起） '+missing.join('，') : ''].filter(Boolean)
  return {coverage, summary, details, complete, total}
}

export function ownerSnapshotReadCoverage(files: readonly OwnerSnapshotFile[], ranges: readonly ReadRange[]) {
  return ownerSnapshotReadReport(files,ranges).coverage
}

/** 仅反映快照读取进展，不因进程仍在或重复翻页而更新。 */
export function snapshotProgress(start:number, last:number|undefined, pending:boolean, now=Date.now()) {
  if (pending) return '等待用户审批'
  if (last !== undefined && (last > now || last < start)) return '读取时间待核实'
  if (now - (last ?? start) >= 120_000) return '执行中，至少 2 分钟未新增读取'
  return last ? '执行中，近期有新增读取' : '执行中，尚未观察到新增读取'
}

export function ownerSnapshotReadContainsQuote(files: readonly OwnerSnapshotFile[], ranges: readonly ReadRange[], quote: string): boolean {
  const metadata = readOwnerMetadataQuote(quote)
  if (metadata) return metadata.kind === 'path' && ownerSnapshotHasFilePathQuote(files, quote)
  return ranges.some(range => {
    const file = files[range.file - 1]
    const source = range.side === 'before' ? file?.oldContent : file?.newContent
    return source?.slice(range.start, range.end).includes(quote) ?? false
  })
}
