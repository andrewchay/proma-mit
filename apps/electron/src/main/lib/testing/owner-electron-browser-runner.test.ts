import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ownerTestElectronBinary } from './owner-electron-browser-runner'

test('原生验证只使用工作树内同版 Electron，拒绝错误版本和替换路径', () => {
  const root = mkdtempSync(join(tmpdir(), 'electron-runtime-check-'))
  try {
    const pkg = join(root, 'node_modules/electron')
    const relative = 'Electron.app/Contents/MacOS/Electron'
    mkdirSync(join(pkg, 'dist/Electron.app/Contents/MacOS'), { recursive: true })
    writeFileSync(join(pkg, 'package.json'), JSON.stringify({ version: '1.0.1' }))
    writeFileSync(join(pkg, 'path.txt'), relative)
    writeFileSync(join(pkg, 'dist', relative), '', { mode: 0o755 })
    writeFileSync(join(pkg, 'dist/version'), '1.0.0')
    expect(() => ownerTestElectronBinary(root)).toThrow('不一致')
    writeFileSync(join(pkg, 'dist/version'), '1.0.1')
    expect(ownerTestElectronBinary(root)).toBe(join(pkg, 'dist', relative))
    writeFileSync(join(pkg, 'path.txt'), 'wrong')
    expect(() => ownerTestElectronBinary(root)).toThrow('不一致')
  } finally { rmSync(root, { recursive: true, force: true }) }
})
