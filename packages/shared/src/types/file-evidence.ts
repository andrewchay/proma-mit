import type { SourceEvidenceLocator } from './source-contract'

/** G48 跨格式定位值；JSON 只保存结构化坐标，不包含文件正文或路径。 */
export type FileEvidenceLocator =
  | { kind: 'pdf'; page: number; region?: { x: number; y: number; width: number; height: number } }
  | { kind: 'xlsx'; sheet: string; startCell: string; endCell?: string }
  | { kind: 'csv'; line: number }
  | { kind: 'document'; paragraph: number }
  | { kind: 'ppt'; slide: number }
  | { kind: 'html'; selector: string }
  | { kind: 'media'; startMs: number; endMs: number }

export interface FileEvidenceCoverage {
  textAvailable: boolean
  pageCount?: number
  sheets?: Array<{ name: string; rowCount: number; columnCount: number }>
  lineCount?: number
  paragraphCount?: number
  slideCount?: number
  durationMs?: number
}

type UnknownRecord = Record<string, unknown>

function record(value: unknown): UnknownRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('定位值格式无效')
  return value as UnknownRecord
}

function text(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 4096) throw new Error(`${label}无效`)
  return value
}

function integer(value: unknown, label: string, minimum = 1): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum) throw new Error(`${label}无效`)
  return value
}

function unit(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) throw new Error(`${label}无效`)
  return value
}

function cell(value: unknown, label: string): { column: number; row: number } {
  const normalized = text(value, label).toUpperCase()
  const match = /^([A-Z]+)([1-9]\d*)$/.exec(normalized)
  if (!match) throw new Error(`${label}无效`)
  const column = [...match[1]!].reduce((total, letter) => total * 26 + letter.charCodeAt(0) - 64, 0)
  return { column, row: Number(match[2]) }
}

export function encodeFileEvidenceLocator(locator: FileEvidenceLocator): SourceEvidenceLocator {
  // 先解析一轮，避免调用方经类型断言写入越界结构。
  return { kind: locator.kind, value: JSON.stringify(parseFileEvidenceLocator({ kind: locator.kind, value: JSON.stringify(locator) })) }
}

export function parseFileEvidenceLocator(locator: SourceEvidenceLocator): FileEvidenceLocator {
  let raw: unknown
  try { raw = JSON.parse(locator.value) } catch { throw new Error('定位值必须是 JSON') }
  const value = record(raw)
  if (value.kind !== locator.kind) throw new Error('定位类型不一致')
  switch (locator.kind) {
    case 'pdf': {
      const result: Extract<FileEvidenceLocator, { kind: 'pdf' }> = { kind: 'pdf', page: integer(value.page, 'PDF 页码') }
      if (value.region !== undefined) {
        const region = record(value.region)
        const normalized = { x: unit(region.x, '区域 x'), y: unit(region.y, '区域 y'), width: unit(region.width, '区域宽度'), height: unit(region.height, '区域高度') }
        if (normalized.width === 0 || normalized.height === 0 || normalized.x + normalized.width > 1 || normalized.y + normalized.height > 1) throw new Error('PDF 区域超出页面')
        result.region = normalized
      }
      return result
    }
    case 'xlsx': {
      const start = cell(value.startCell, '起始单元格')
      const end = value.endCell === undefined ? start : cell(value.endCell, '结束单元格')
      if (end.column < start.column || end.row < start.row) throw new Error('单元格范围顺序无效')
      return { kind: 'xlsx', sheet: text(value.sheet, '工作表'), startCell: text(value.startCell, '起始单元格').toUpperCase(), ...(value.endCell === undefined ? {} : { endCell: text(value.endCell, '结束单元格').toUpperCase() }) }
    }
    case 'csv': return { kind: 'csv', line: integer(value.line, 'CSV 行号') }
    case 'document': return { kind: 'document', paragraph: integer(value.paragraph, '文档段落') }
    case 'ppt': return { kind: 'ppt', slide: integer(value.slide, '幻灯片页码') }
    case 'html': return { kind: 'html', selector: text(value.selector, 'HTML 选择器') }
    case 'media': {
      const startMs = integer(value.startMs, '媒体开始时间', 0)
      const endMs = integer(value.endMs, '媒体结束时间', 0)
      if (endMs <= startMs) throw new Error('媒体时段无效')
      return { kind: 'media', startMs, endMs }
    }
    default: throw new Error('不是支持的文件定位类型')
  }
}

/** 校验定位是否落在本次真实读取覆盖内；缺失能力不得被当成完整证据。 */
export function assertFileEvidenceCovered(locator: FileEvidenceLocator, coverage: FileEvidenceCoverage): void {
  if (!coverage.textAvailable && locator.kind !== 'media') throw new Error('当前文件缺少可读文字层')
  switch (locator.kind) {
    case 'pdf':
      if (!coverage.pageCount || locator.page > coverage.pageCount) throw new Error('PDF 页码超出本次读取范围')
      break
    case 'xlsx': {
      const sheet = coverage.sheets?.find(item => item.name === locator.sheet)
      if (!sheet) throw new Error('工作表不在本次读取范围内')
      const start = cell(locator.startCell, '起始单元格')
      const end = locator.endCell ? cell(locator.endCell, '结束单元格') : start
      if (start.row > sheet.rowCount || end.row > sheet.rowCount || start.column > sheet.columnCount || end.column > sheet.columnCount) {
        throw new Error('单元格超出本次读取范围')
      }
      break
    }
    case 'csv':
      if (!coverage.lineCount || locator.line > coverage.lineCount) throw new Error('CSV 行号超出本次读取范围')
      break
    case 'document':
      if (!coverage.paragraphCount || locator.paragraph > coverage.paragraphCount) throw new Error('文档段落超出本次读取范围')
      break
    case 'ppt':
      if (!coverage.slideCount || locator.slide > coverage.slideCount) throw new Error('幻灯片页码超出本次读取范围')
      break
    case 'media':
      if (coverage.durationMs === undefined || locator.endMs > coverage.durationMs) throw new Error('媒体时段超出文件范围')
      break
    case 'html':
      break
  }
}
