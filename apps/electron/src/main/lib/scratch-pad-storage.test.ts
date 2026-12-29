import { expect, test } from 'bun:test'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readScratchPad, writeScratchPad } from './scratch-pad-storage'

test('便签仅缺失视为空，保存后关窗写入优先，允许主动清空', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ar08-note-'))
  try {
    const file = join(dir, 'scratch-pad.md')
    expect(readScratchPad(file)).toBe('')
    expect(() => readScratchPad(dir)).toThrow()
    writeScratchPad(file, '编辑中')
    writeScratchPad(file, '关窗前')
    expect(readScratchPad(file)).toBe('关窗前')
    writeScratchPad(file, '')
    expect(readScratchPad(file)).toBe('')
    expect(readdirSync(dir)).toEqual(['scratch-pad.md'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
