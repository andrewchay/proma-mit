/**
 * 文档解析服务单元测试
 */

import { describe, test, expect, beforeEach, afterAll, afterEach } from 'bun:test'
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getConfigDir } from './config-paths'
import { extractTextFromAttachment, extractTextFromFile } from './document-parser'

const originalConfigDir = process.env.PROMA_TEST_CONFIG_DIR
const testConfigDir = mkdtempSync(join(tmpdir(), 'proma-doc-parser-config-'))
process.env.PROMA_TEST_CONFIG_DIR = testConfigDir

afterAll(() => {
  if (originalConfigDir === undefined) delete process.env.PROMA_TEST_CONFIG_DIR
  else process.env.PROMA_TEST_CONFIG_DIR = originalConfigDir
  rmSync(testConfigDir, { recursive: true, force: true })
})

describe('文档解析服务', () => {
  let tempDir: string

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'proma-doc-parser-test-'))
  })

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true })
  })

  test('extractTextFromFile 读取文本文件', async () => {
    const filePath = join(tempDir, 'note.txt')
    writeFileSync(filePath, 'hello world', 'utf-8')
    const text = await extractTextFromFile(filePath)
    expect(text).toBe('hello world')
  })

  test('读取带交叉引用表的小型 PDF', async () => {
    const stream = 'BT /F1 12 Tf 25 150 Td (PDF facts) Tj ET'
    const objects = [
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
      `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    ]
    let pdf = '%PDF-1.4\n'
    const offsets = objects.map((object, index) => {
      const offset = pdf.length
      pdf += `${index + 1} 0 obj\n${object}\nendobj\n`
      return String(offset).padStart(10, '0')
    })
    const xref = pdf.length
    pdf += `xref\n0 6\n0000000000 65535 f \n${offsets.map(offset => `${offset} 00000 n \n`).join('')}`
    pdf += `trailer\n<< /Root 1 0 R /Size 6 >>\nstartxref\n${xref}\n%%EOF\n`
    const filePath = join(tempDir, 'small.pdf')
    writeFileSync(filePath, pdf, 'ascii')
    expect((await extractTextFromFile(filePath)).trim()).toBe('PDF facts')
    const { readPickedFile } = await import('./workbench-file-source')
    const reading = await readPickedFile(filePath)
    expect(reading.rows[0]).toMatchObject({ text: 'PDF facts', location: '第 1 页', locator: { kind: 'pdf' } })
  })

  test('extractTextFromAttachment 支持相对路径', async () => {
    // 模拟 Chat 附件相对路径：需要在配置目录 attachments/ 下
    const configDir = getConfigDir()
    const conversationId = `test-conv-${Date.now()}`
    const attachmentDir = join(configDir, 'attachments', conversationId)
    mkdirSync(attachmentDir, { recursive: true })
    const filePath = join(attachmentDir, 'note.txt')
    writeFileSync(filePath, '相对路径内容', 'utf-8')

    const text = await extractTextFromAttachment(`${conversationId}/note.txt`)
    expect(text).toBe('相对路径内容')

    rmSync(attachmentDir, { recursive: true, force: true })
  })

  test('extractTextFromAttachment 支持配置目录下的绝对路径', async () => {
    const configDir = getConfigDir()
    const agentDir = join(configDir, 'agent-workspaces', 'test-ws', `test-session-${Date.now()}`)
    mkdirSync(agentDir, { recursive: true })
    const filePath = join(agentDir, 'note.txt')
    writeFileSync(filePath, '绝对路径内容', 'utf-8')

    const text = await extractTextFromAttachment(filePath)
    expect(text).toBe('绝对路径内容')

    rmSync(agentDir, { recursive: true, force: true })
  })

  test('extractTextFromAttachment 拒绝配置目录外的绝对路径', async () => {
    const filePath = join(tempDir, 'note.txt')
    writeFileSync(filePath, '越界内容', 'utf-8')

    await expect(extractTextFromAttachment(filePath)).rejects.toThrow('附件路径不在安全目录内')
  })
})
