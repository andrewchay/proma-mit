import { afterAll, expect, test } from 'bun:test'
import AdmZip from 'adm-zip'
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readPickedFile } from './workbench-file-source'

const root = mkdtempSync(join(tmpdir(), 'workbench-file-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

function office(ext: string, entries: Record<string, string>) {
  const path = join(root, '原文.' + ext)
  const zip = new AdmZip()
  for (const [key, text] of Object.entries(entries)) zip.addFile(key, Buffer.from(text))
  zip.writeZip(path)
  return readPickedFile(path)
}

test('Given 工作簿含隐藏行列与远端单元格 When 打开原文 Then 排除隐藏值并按实际表和单元格定位', async () => {
  const book = await office('xlsx', {
    'xl/workbook.xml': '<workbook xmlns:r="urn:rel"><sheets><sheet name="甲" r:id="s1"/><sheet name="乙" r:id="s2"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="s1" Target="a.xml"/><Relationship Id="s2" Target="/xl/b.xml"/></Relationships>',
    'xl/a.xml': '<worksheet><cols><col min="1" max="2" hidden="true"/></cols><sheetData><row hidden="1"><c r="D2"><v>789</v></c></row><row><c r="A302"><v>123</v></c><c r="AT302"><v>68</v></c></row></sheetData></worksheet>',
    'xl/b.xml': '<worksheet><sheetData><row><c r="B3"><v>12</v></c></row></sheetData></worksheet>',
  })
  expect(book.rows.map(r => [r.location, r.text])).toEqual([['甲!AT302', '68'], ['乙!B3', '12']])
  expect(book.rows[0]?.locator?.value).toContain('AT302')
})

test('Given 首段和首页为空 When 读取文档和演示文稿 Then 保留原始段落和页号', async () => {
  const doc = await office('docx', { 'word/document.xml': '<document><p/><p><t>原</t><t>文</t></p></document>' })
  expect(doc.rows.map(r => [r.location, r.text])).toEqual([['段落 2', '原文']])
  const slides = await office('pptx', {
    'ppt/slides/slide2.xml': '<slide><p><t>第二页</t></p></slide>',
    'ppt/slides/slide1.xml': '<slide/>',
  })
  expect(slides.rows.map(r => [r.location, r.text])).toEqual([['第 2 张', '第二页']])
})

test('Given 长文与空行 When 提取摘录 Then 保留原行号并明确标注截断', async () => {
  const path = join(root, '长文.md')
  writeFileSync(path, '\n' + '字'.repeat(4001) + '\n内容'.repeat(2500))
  const doc = await readPickedFile(path)
  expect(doc.rows.length).toBe(2500)
  expect(doc.rows[0]?.location).toBe('第 2 行')
  expect(doc.rows[0]?.text.length).toBe(4000)
  expect(doc.snapshot.coverage).toBe('partial')
  expect(doc.snapshot.missingReasons.length).toBe(2)
  expect(JSON.stringify(doc)).not.toContain(root)
})

test('Given 软链接或无效文本 When 打开文件 Then 不跟随链接也不以乱码构造证据', async () => {
  const path = join(root, '来源.txt')
  writeFileSync(path, '原文')
  const link = join(root, '链接.txt')
  symlinkSync(path, link)
  await expect(readPickedFile(link)).rejects.toThrow()
  writeFileSync(path, Buffer.from([255, 255]))
  await expect(readPickedFile(path)).rejects.toThrow()
})

test('扫描文字仅在页内合并词框，保留低置信提示并排除越界词', async () => {
  const { scannedLines } = await import('./workbench-pdf-evidence')
  const tsv = [
    [1,1,0,0,0,0,0,0,1000,2000,-1,''],
    [5,1,1,1,1,1,100,200,200,100,93.5,'Sales'],
    [5,1,1,1,1,2,320,200,80,100,52.1,'86'],
    [5,1,1,1,2,1,990,200,80,100,99,'invalid'],
  ].map(row => row.join('\t')).join('\n')
  const rows = scannedLines(tsv, 3)
  expect(rows).toHaveLength(1)
  expect(rows[0]?.location).toContain('52%')
  expect(rows[0]).toMatchObject({ text: 'Sales 86', coordinate: { page: 3, region: { x: 0.1, y: 0.1, width: 0.3, height: 0.05 } } })
})

test('SRT 与 WebVTT 按时间定位，跳过反向时间、注释和错误片段', async () => {
  for (const ext of ['vtt','srt']) {
    const path = join(root, '访谈.' + ext)
    const intro = ext === 'vtt' ? 'WEBVTT\n\nNOTE 不应引用\n\nchapter\n00:01.020 --> 00:02.500 align:start' : '1\n00:00:01,020 --> 00:00:02,500'
    writeFileSync(path, intro + '\n原话\n第二行\n\n2\n00:03.000 --> 00:02.000\n不要引用')
    const result = await readPickedFile(path)
    expect(result.rows).toHaveLength(1)
    expect(result.rows[0]?.text).toBe('原话\n第二行')
    expect(JSON.parse(result.rows[0]!.locator!.value)).toEqual({ kind: 'media', startMs: 1020, endMs: 2500 })
    expect(result.snapshot.missingReasons.length).toBe(2)
  }
})

test('OCR 只保留首张渲染图的有效词框，后续页面不能重算其坐标', async () => {
  const { scannedLines } = await import('./workbench-pdf-evidence')
  const tsv = [
    [1,1,0,0,0,0,0,0,100,100,-1,''],
    [5,1,1,1,1,1,50,20,40,10,80,'原页'],
    [5,1,1,1,1,2,'',10,5,10,90,'缺坐标'],
    [5,2,1,1,1,1,10,20,10,10,80,'错页'],
    [1,2,0,0,0,0,0,0,40,40,-1,''],
    [5,2,1,1,1,1,10,20,10,10,80,'第二页'],
  ].map(row => row.join('\t')).join('\n')
  expect(scannedLines(tsv, 7)).toMatchObject([{ text: '原页', coordinate: { page: 7, region: { x: 0.5, y: 0.2, width: 0.4, height: 0.1 } } }])
})

test('字幕定位剔除多重时间轴和参数，缺少空行时不把下段字幕归给上一段', async () => {
  const path = join(root, '时间.vtt')
  writeFileSync(path, [
    'WEBVTT', '00:01.000 --> 00:02.000 --> 00:03.000\n错误',
    '00:03.000 --> 00:04.000\n上一段\n00:04.000 --> 00:05.000\n下一段',
    '00:05.000 --> 00:06.000 align:start position:20%\n有效',
  ].join('\n\n'))
  expect((await readPickedFile(path)).rows.map(row => [row.location, row.text])).toEqual([['00:05.000 --> 00:06.000', '有效']])
})

test('大量字幕块明确提示读取上限，截断不拆分表情字符', async () => {
  const path = join(root, '上限.srt')
  writeFileSync(path, '00:00:01,000 --> 00:00:02,000\n' + '字'.repeat(3999) + '😀\n\n' + 'NOTE\n\n'.repeat(10000))
  const result = await readPickedFile(path)
  expect(result.rows[0]?.text).toBe('字'.repeat(3999))
  expect(result.snapshot.missingReasons).toContain('仅检查前 10000 个字幕块')
  expect(result.snapshot.missingReasons).toContain('部分长段落已截断')
})

test('源码按原始行号只读，保留空行偏移且不执行内容', async () => {
  const path = join(root, 'check.ts')
  writeFileSync(path, '\n\nthrow new Error("不可执行")')
  const result = await readPickedFile(path)
  expect(result.rows[0]?.location).toBe('第 3 行')
  expect(result.rows[0]?.text).toContain('throw new Error')
})
