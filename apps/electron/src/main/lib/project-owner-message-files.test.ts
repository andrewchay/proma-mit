import { expect, test } from 'bun:test'
import { ownerTextEvidence, parseOwnerFileSources } from './project-owner-message-files'

test('超长单行 JSON 的头中尾均可定位，截取不切开 emoji', () => {
  const source = '首' + '甲'.repeat(3998) + '😄' + '乙'.repeat(1000) + '中' + '丙'.repeat(5000) + '末'
  const result = ownerTextEvidence('data.json', source)
  expect(result.complete).toBe(false)
  expect(result.excerpts.map(part => part.line)).toEqual([1, 1, 1])
  expect(result.excerpts[1]?.text).toContain('中')
  expect(result.excerpts[2]?.text).toEndWith('末')
  const text = result.excerpts.map(part => part.text).join('')
  expect(text.length).toBeLessThanOrEqual(8000)
  expect(Buffer.from(text).toString()).toBe(text)
})

test('尾段超预算时报告真实起始行，按脱敏后的文本定位', () => {
  const source = Array.from({ length: 30 }, (_, index) => String(index).padStart(3, '0') + '字'.repeat(496)).join('\r\n')
  const result = ownerTextEvidence('data.txt', source)
  const tail = result.excerpts.at(-1)!
  expect(tail.text).toEndWith('字')
  const offset = source.replaceAll('\r\n', '\n').indexOf(tail.text)
  expect(offset).toBeGreaterThan(0)
  expect(tail.line).toBe(source.replaceAll('\r\n', '\n').slice(0, offset).split('\n').length)
})

test('办公文档仅有提取文字时不保证页面和图表覆盖，普通文本仍能标为全文', () => {
  for (const name of ['report.PDF', 'report.docx', 'report.xlsx', 'report.pptx']) {
    expect(ownerTextEvidence(name, '第一段').complete).toBe(false)
  }
  expect(ownerTextEvidence('data.csv', 'a,b\n1,2')).toEqual({ complete: true, excerpts: [{ line: 1, text: 'a,b' }, { line: 2, text: '1,2' }] })
  expect(ownerTextEvidence('note.txt', '').excerpts).toEqual([])
})

test('短附件保留 CRLF、空行后的原文行号与原样缩进，并可冻结来源', () => {
  const source = '# 活动\r\n\r\n日期：1月23日\r\n  地点：活动室 B\r\n'
  const evidence = ownerTextEvidence('notice.txt', source)
  expect(evidence).toEqual({ complete: true, excerpts: [
    { line: 1, text: '# 活动' },
    { line: 3, text: '日期：1月23日' },
    { line: 4, text: '  地点：活动室 B' },
  ] })
  const identity = { messageId: 'a'.repeat(64), filename: 'notice.txt', sha256: 'b'.repeat(64), bytes: Buffer.byteLength(source) }
  const manyRows = ownerTextEvidence('notice.txt', Array.from({ length: 12 }, (_, index) => `第 ${index + 1} 行`).join('\n'))
  const oldReceipt = { ...identity, complete: true, excerpts: [{ line: 1, text: source }] }
  expect(parseOwnerFileSources([{ ...identity, ...manyRows }])[0]?.excerpts).toHaveLength(12)
  expect(parseOwnerFileSources([oldReceipt])[0]).toEqual(oldReceipt)
})
