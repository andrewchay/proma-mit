import { describe, expect, test } from 'bun:test'
import { assertFileEvidenceCovered, encodeFileEvidenceLocator, parseFileEvidenceLocator, type FileEvidenceLocator } from './file-evidence'

describe('G48 多格式定位契约', () => {
  test('PDF 页区、XLSX 跨表单元格、CSV 行与文档段落可往返', () => {
    const locators: FileEvidenceLocator[] = [
      { kind: 'pdf', page: 2, region: { x: 0.1, y: 0.2, width: 0.4, height: 0.3 } },
      { kind: 'xlsx', sheet: 'Sheet 1', startCell: 'B2', endCell: 'D5' },
      { kind: 'csv', line: 12 },
      { kind: 'document', paragraph: 8 },
    ]
    for (const locator of locators) expect(parseFileEvidenceLocator(encodeFileEvidenceLocator(locator))).toEqual(locator)
  })

  test('PPT 页、HTML 选区和音视频时段可往返', () => {
    const locators: FileEvidenceLocator[] = [
      { kind: 'ppt', slide: 3 },
      { kind: 'html', selector: 'main table tbody tr:nth-child(2)' },
      { kind: 'media', startMs: 1000, endMs: 2500 },
    ]
    for (const locator of locators) expect(parseFileEvidenceLocator(encodeFileEvidenceLocator(locator))).toEqual(locator)
  })

  test('拒绝越界页码、区域与倒序时间', () => {
    expect(() => encodeFileEvidenceLocator({ kind: 'pdf', page: 2, region: { x: 0.8, y: 0, width: 0.3, height: 1 } })).toThrow('超出页面')
    expect(() => encodeFileEvidenceLocator({ kind: 'media', startMs: 2000, endMs: 1000 })).toThrow('时段无效')
    expect(() => assertFileEvidenceCovered({ kind: 'pdf', page: 3 }, { textAvailable: true, pageCount: 2 })).toThrow('超出本次读取范围')
  })

  test('XLSX 按工作表及真实行列上限核对覆盖范围', () => {
    const coverage = { textAvailable: true, sheets: [{ name: '汇总', rowCount: 20, columnCount: 4 }] }
    expect(() => assertFileEvidenceCovered({ kind: 'xlsx', sheet: '汇总', startCell: 'A1', endCell: 'D20' }, coverage)).not.toThrow()
    expect(() => assertFileEvidenceCovered({ kind: 'xlsx', sheet: '其他', startCell: 'A1' }, coverage)).toThrow('工作表')
    expect(() => assertFileEvidenceCovered({ kind: 'xlsx', sheet: '汇总', startCell: 'E1' }, coverage)).toThrow('超出本次读取范围')
  })

  test('CSV、文档和 PPT 的越界位置均被拒绝', () => {
    expect(() => assertFileEvidenceCovered({ kind: 'csv', line: 4 }, { textAvailable: true, lineCount: 3 })).toThrow('超出')
    expect(() => assertFileEvidenceCovered({ kind: 'document', paragraph: 4 }, { textAvailable: true, paragraphCount: 3 })).toThrow('超出')
    expect(() => assertFileEvidenceCovered({ kind: 'ppt', slide: 4 }, { textAvailable: true, slideCount: 3 })).toThrow('超出')
  })

  test('扫描件缺文字层和媒体超时长均不产生证据', () => {
    expect(() => assertFileEvidenceCovered({ kind: 'pdf', page: 1 }, { textAvailable: false, pageCount: 1 })).toThrow('缺少可读文字层')
    expect(() => assertFileEvidenceCovered({ kind: 'media', startMs: 0, endMs: 3000 }, { textAvailable: false, durationMs: 2000 })).toThrow('超出文件范围')
  })

  test('类型不一致、非法单元格与无效 JSON 均被拒绝', () => {
    expect(() => parseFileEvidenceLocator({ kind: 'csv', value: 'not-json' })).toThrow('JSON')
    expect(() => parseFileEvidenceLocator({ kind: 'csv', value: '{"kind":"pdf","line":1}' })).toThrow('类型不一致')
    expect(() => encodeFileEvidenceLocator({ kind: 'xlsx', sheet: 'S', startCell: '1A' })).toThrow('起始单元格无效')
  })
})
