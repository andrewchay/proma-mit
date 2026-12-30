import assert from 'node:assert/strict'
import {
  closeSync,
  constants,
  copyFileSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import { digest } from '../gravitas-m02/plan'

export interface Item {
  path: string
  mode: number
  bytes: number
  hash: string | null
}

export function segment(id: string) {
  assert(/^[a-zA-Z0-9_-]+$/.test(id), '不安全的路径分量')
  return id
}

export function sync(path: string) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

export function publish(path: string, data: unknown) {
  const tmp = path + '-' + randomUUID()
  writeFileSync(tmp, JSON.stringify(data), { flag: 'wx', mode: 0o600 })
  sync(tmp)
  renameSync(tmp, path)
  sync(dirname(path))
}

// 仅支持静止的私有目录。拒绝越界链接、活动数据库和特殊文件。
export function scan(root: string) {
  const items: Item[] = []
  const device = lstatSync(root).dev
  function walk(path: string) {
    const full = join(root, path)
    const stat = lstatSync(full)
    const mode = stat.mode & 0o7777
    assert(
      stat.dev === device && !stat.isSymbolicLink(),
      '拒绝链接或跨设备目录',
    )
    if (stat.isDirectory()) {
      assert(mode === 0o700, '隔离目录权限异常')
      items.push({ path, mode, bytes: 0, hash: null })
      for (const name of readdirSync(full).sort()) walk(join(path, name))
      return
    }
    assert(
      path && stat.isFile() && stat.nlink === 1 && mode === 0o600,
      '文件类型或权限异常',
    )
    assert(!/-(wal|shm|journal)$/i.test(path), '数据库未静止')
    items.push({
      path,
      mode,
      bytes: stat.size,
      hash: digest(readFileSync(full)),
    })
  }
  walk('')
  return items
}

export function fingerprint(items: Item[]) {
  return digest(JSON.stringify(items))
}

export function check(root: string, expected: string) {
  const entries = scan(root)
  assert.equal(fingerprint(entries), expected, '目录内容与封存清单不一致')
  return entries
}

export function copyFile(from: string, to: string) {
  copyFileSync(from, to, constants.COPYFILE_EXCL)
  sync(to)
}

export function flushDirs(root: string, entries: Item[]) {
  for (const item of [...entries].reverse())
    if (item.hash === null) sync(join(root, item.path))
  sync(dirname(root))
}

// 目标是全新空目录。复制路径只取自本次文件系统枚举，不信任外部清单中的路径。
export function clone(
  from: string,
  to: string,
  expected: string,
  firstFile?: () => void,
) {
  const entries = check(from, expected)
  for (const entry of entries) {
    if (!entry.path) continue
    const dest = join(to, entry.path)
    if (entry.hash === null) mkdirSync(dest, { mode: 0o700 })
    else {
      copyFile(join(from, entry.path), dest)
      firstFile?.()
      firstFile = undefined
    }
  }
  flushDirs(to, entries)
  check(to, expected)
  check(from, expected)
}
