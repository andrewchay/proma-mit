import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { FileEvidenceLocator } from '@gravitas/shared'

type PdfLocator = Extract<FileEvidenceLocator, { kind: 'pdf' }>
type PdfRow = { location: string; text: string; coordinate: PdfLocator }
const execute = promisify(execFile)
const binary = (name: string) => ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin'].map(dir => join(dir, name)).find(path => existsSync(path))

/** 逐行合并同一页内的词框。OCR 坐标是页面比例，不能当作原文校验。 */
export function scannedLines(tsv: string, page: number): PdfRow[] {
  const lines = new Map<string, { words: string[]; left: number; top: number; right: number; bottom: number; confidence: number }>()
  let imageId: string | undefined
  let width = 0
  let height = 0
  for (const row of tsv.split(/\r?\n/)) {
    const fields = row.split('\t', 12)
    if (fields[0] === '1' && imageId) break
    const [x = NaN, y = NaN, w = NaN, h = NaN, confidence = NaN] = fields.slice(6, 11).map(value => value.trim() ? Number(value) : NaN)
    if (![x, y, w, h].every(Number.isSafeInteger) || w <= 0 || h <= 0) continue
    if (fields[0] === '1') {
      imageId = fields[1]
      width = w
      height = h
      continue
    }
    const word = fields[11]?.trim()
    if (fields[0] !== '5' || !imageId || fields[1] !== imageId || !word || x < 0 || y < 0 || x + w > width || y + h > height
      || !Number.isFinite(confidence) || confidence < 0 || confidence > 100) continue
    const key = fields.slice(1, 5).join('/')
    const line = lines.get(key) ?? { words: [] as string[], left: x, top: y, right: 0, bottom: 0, confidence }
    line.words.push(word)
    line.left = Math.min(x, line.left)
    line.top = Math.min(y, line.top)
    line.right = Math.max(x + w, line.right)
    line.bottom = Math.max(y + h, line.bottom)
    line.confidence = Math.min(confidence, line.confidence)
    lines.set(key, line)
    if (lines.size > 2500) break
  }
  return [...lines.values()].map((line, i) => ({
    location: '第 ' + page + ' 页 · OCR 第 ' + (i + 1) + ' 行 · 最低置信度 ' + Math.floor(line.confidence) + '%，待核对',
    text: line.words.join(' '),
    coordinate: { kind: 'pdf', page, region: { x: line.left / width, y: line.top / height,
      width: (line.right - line.left) / width, height: (line.bottom - line.top) / height } },
  }))
}

export async function readPdfEvidence(bytes: Buffer) {
  const parse = (await import('pdf-parse/lib/pdf-parse.js')).default
  const pages = new Map<number, string>()
  const gaps = new Set<string>()
  const doc = await parse(Uint8Array.from(bytes), {
    max: 100,
    pagerender: async page => {
      const text = (await page.getTextContent()).items.map(item => item.str).join(' ').trim()
      if (text.length > 4000) gaps.add('部分长段落已截断')
      pages.set(page.pageNumber, text.slice(0, 4000))
      return ''
    },
  })
  const rows: PdfRow[] = []
  const render = binary('pdftoppm')
  const ocr = binary('tesseract')
  let directory: string | undefined
  const deadline = Date.now() + 15_000
  let attempts = 0
  const options = () => {
    const remaining = deadline - Date.now()
    if (remaining <= 0) throw new Error('本机 OCR 超时')
    return { encoding: 'utf8' as const, timeout: Math.min(5000, remaining), maxBuffer: 2_000_000, killSignal: 'SIGKILL' as const }
  }
  if (doc.numpages > 100) gaps.add('未读取所有 PDF 页面，仅检查前 100 页')
  try {
    for (let page = 1; page <= Math.min(100, doc.numpages); page++) {
      if (rows.length >= 2500) {
        gaps.add('达到读取上限，未包含后续内容')
        break
      }
      const text = pages.get(page)
      const location = '第 ' + page + ' 页'
      if (text) {
        rows.push({ location, text, coordinate: { kind: 'pdf', page } })
        continue
      }
      if (!render || !ocr || attempts >= 6 || Date.now() >= deadline) {
        gaps.add(location + (render && ocr ? '超出本机 OCR 限额' : '缺少本机 OCR 工具'))
        continue
      }
      attempts++
      try {
        if (!directory) {
          directory = await mkdtemp(join(tmpdir(), 'gravitas-pdf-'))
          await writeFile(join(directory, 'input.pdf'), bytes, { flag: 'wx', mode: 0o600 })
        }
        const output = join(directory, String(page))
        await execute(render, ['-f', String(page), '-l', String(page), '-scale-to', '1800', '-singlefile', '-png', join(directory, 'input.pdf'), output], options())
        const result = await execute(ocr, [output + '.png', 'stdout', '-l', 'chi_sim+eng', '--psm', '6', 'tsv'], options())
        const lines = scannedLines(result.stdout, page)
        const remaining = 2500 - rows.length
        if (lines.length > remaining) gaps.add('达到读取上限，未包含后续内容')
        rows.push(...lines.slice(0, remaining))
        gaps.add(location + (lines.length ? '为本机 OCR 推断，须与原件核对' : '无文字层，OCR 未识别文字'))
      } catch { gaps.add(location + '本机 OCR 失败，未读取该页') }
    }
  } finally {
    if (directory) await rm(directory, { recursive: true, force: true })
  }
  gaps.add('未核验 PDF 图表、文字层以外内容及原件是否缺页')
  return { rows, gaps }
}
