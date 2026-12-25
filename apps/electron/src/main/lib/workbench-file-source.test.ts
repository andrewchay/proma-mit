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
