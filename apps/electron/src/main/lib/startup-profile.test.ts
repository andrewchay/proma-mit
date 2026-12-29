import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir, tmpdir } from 'node:os'
import { validateIsolatedPath } from './startup-profile'
import { installResource, recoverResource } from './resource-install'

test('空路径、正式目录及其别名均拒绝，测试包和 Dev 目录不得重叠', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ar-profile-'))
  try {
    symlinkSync(homedir(), join(dir, 'home'), 'dir')
    for (const bad of [' ', 'relative', homedir(), join(dir,'home','.gravitas'), join(dir,'Gravitas Dev','config')]) {
      expect(() => validateIsolatedPath(bad, dir)).toThrow()
    }
    expect(validateIsolatedPath(join(dir,'qa'), dir)).toBe(join(dir,'qa'))
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('复制被中断或切换时退出，原资源可恢复', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ar-resource-'))
  const target = join(dir, 'current')
  try {
    mkdirSync(target)
    writeFileSync(join(target,'data'),'before')
    expect(() => installResource(join(dir,'missing'), target, () => true)).toThrow()
    renameSync(target, join(dir,'.gravitas-previous-current'))
    recoverResource(target)
    expect(readFileSync(join(target,'data'),'utf8')).toBe('before')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
