import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveAndReadFile, resolveFilePath } from './file-preview-service'

test('Given 交付路径已失效且其他目录存在同名文档 When 精确打开链接 Then 不回退到其他文档', () => {
  const directory = mkdtempSync(join(tmpdir(), 'gravitas-document-link-'))
  try {
    const originalPath = join(directory, 'original', '报告.md')
    const otherDir = join(directory, 'other')
    const otherPath = join(otherDir, '报告.md')
    mkdirSync(otherDir)
    writeFileSync(otherPath, '其他报告')

    expect(resolveFilePath(originalPath, [otherDir], true)).toBeNull()
    expect(resolveFilePath('original/报告.md', [directory], true)).toBeNull()
    expect(resolveAndReadFile(originalPath, [otherDir], true)).toBeNull()
    expect(resolveFilePath(originalPath, [otherDir])).toBe(otherPath)
    expect(resolveFilePath('报告.md', [otherDir], true)).toBe(otherPath)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
