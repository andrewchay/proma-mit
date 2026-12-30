import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import {
  linkSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { digest, planPilot } from '../gravitas-m02/plan'
import type { Inventory } from '../gravitas-m02/plan'
import { migrate, pilot, seed } from './profile'
import { createLab, run, state } from './recovery'
import { check, scan } from './tree'

function fixture() {
  const row = { archived: true, file: true, issue: '' }
  const inv: Inventory = {
    projects: new Map([
      ['p', '目标'],
      ['q', '原授权'],
    ]),
    spaces: new Map([['w', '目标']]),
    legacySpaces: new Map([
      ['v', '原目录'],
      ['x', '同名目录'],
    ]),
    candidates: new Map([
      ['v', { space: 'w', level: '高一致' }],
      ['x', { space: 'w', level: '路径冲突' }],
    ]),
    bindings: [['w', 'q']],
    current: new Map([
      ['a', { ...row, id: 'a', workspaceId: 'w' }],
      ['b', { ...row, id: 'b', workspaceId: 'w', projectId: 'p' }],
      ['c', { ...row, id: 'c', workspaceId: 'w', projectId: 'q' }],
    ]),
    legacy: new Map([
      ['d', { ...row, id: 'd', workspaceId: 'v' }],
      [
        'e',
        {
          ...row,
          id: 'e',
          workspaceId: 'v',
          parentSessionId: 'd',
          rootSessionId: 'd',
        },
      ],
      ['f', { ...row, id: 'f', workspaceId: 'x' }],
    ]),
  }
  const spec = {
    sourceHash: 'synthetic',
    targets: [{ project: 'p', workspace: 'w', legacy: 'v', conflict: 'x' }],
  }
  const approved = digest(
    JSON.stringify([planPilot(inv, spec).fingerprint, ['w', 'v']]),
  )
  return pilot(inv, spec, approved)
}

function isolated(fn: (dir: string) => void) {
  const path = mkdtempSync(join(tmpdir(), 'test-m03-'))
  try {
    fn(path)
  } finally {
    rmSync(path, { recursive: true, force: true })
  }
}
function stop(point: string) {
  return (at: string) => {
    if (at === point) throw new Error('中断')
  }
}

test('恢复发布、幂等、撤销后保留原授权及全部隔离记录', () =>
  isolated((dir) => {
    const p = fixture()
    const job = createLab(dir, p)
    expect([p.held, p.kept]).toEqual([2, 1])
    for (const at of [
      'backup-copy',
      'backed',
      'transaction',
      'sql',
      'payload',
      'index',
      'ready',
    ]) {
      expect(() => run(job, p, 'apply', stop(at))).toThrow('中断')
      check(join(job.root, state(job).active), job.before)
    }
    const result = run(job, p, 'apply')
    expect(result.counts).toEqual({
      current: 5,
      assigned: 5,
      bindings: 2,
      projects: 2,
      legacy: 3,
      perProject: [4],
    })
    expect(run(job, p, 'apply')).toEqual(result)
    const active = join(job.root, state(job).active)
    expect(
      readFileSync(join(active, 'stable/attachments/d/sample.bin')),
    ).toEqual(readFileSync(join(active, 'legacy/attachments/d/sample.bin')))
    expect(
      scan(active).some((i) => i.path === 'stable/agent-sessions/f.jsonl'),
    ).toBe(false)
    expect(() => run(job, p, 'rollback', stop('restore-copy'))).toThrow('中断')
    expect(() => run(job, p, 'apply')).toThrow()
    const restored = run(job, p, 'rollback')
    expect(restored.hash).toBe(job.before)
    expect(restored.counts.bindings).toBe(1)
    expect(run(job, p, 'rollback')).toEqual(restored)
    expect(() => run(job, p, 'apply')).toThrow()
  }))

for (const target of ['backup', 'active', 'candidate'] as const) {
  test('发布前拒绝内容漂移 ' + target, () =>
    isolated((dir) => {
      const p = fixture()
      const job = createLab(dir, p)
      expect(() => run(job, p, 'apply', stop('ready'))).toThrow('中断')
      const s = state(job)
      writeFileSync(
        join(job.root, s[target]!, 'stable/projects/unrelated.bin'),
        'changed',
      )
      expect(() => run(job, p, 'apply')).toThrow()
      expect(state(job)).toEqual(s)
    }),
  )
}

test('损坏的备份不能覆盖已迁移的副本', () =>
  isolated((dir) => {
    const p = fixture()
    const job = createLab(dir, p)
    const result = run(job, p, 'apply')
    const s = state(job)
    writeFileSync(
      join(job.root, s.backup!, 'legacy/agent-sessions/index.json'),
      '{}',
    )
    expect(() => run(job, p, 'rollback')).toThrow()
    check(join(job.root, s.active), result.hash)
  }))

test('拒绝并发写入与错误的确认指纹', () =>
  isolated((dir) => {
    const p = fixture()
    const job = createLab(dir, p)
    expect(() => run({ ...job, approved: 'changed' }, p, 'apply')).toThrow()
    const db = new Database(join(job.root, 'lock.db'))
    try {
      db.exec('BEGIN IMMEDIATE')
      expect(() => run(job, p, 'apply')).toThrow()
      expect(state(job).phase).toBe('initial')
    } finally {
      db.close()
    }
    expect(run(job, p, 'apply').phase).toBe('applied')
  }))

test('目标已有文件时不得覆盖', () =>
  isolated((dir) => {
    const p = fixture()
    seed(dir, p)
    const file = join(dir, 'stable/agent-sessions/d.jsonl')
    writeFileSync(file, 'existing', { mode: 0o600 })
    expect(() => migrate(dir, p, () => {})).toThrow('目标已存在')
    expect(readFileSync(file, 'utf8')).toBe('existing')
  }))

for (const kind of ['symlink', 'hardlink', 'wal', 'journal', 'shm']) {
  test('拒绝不安全快照 ' + kind, () =>
    isolated((dir) => {
      const file = join(dir, 'file')
      writeFileSync(file, 'data', { mode: 0o600 })
      if (kind === 'symlink') symlinkSync(file, join(dir, 'link'))
      else if (kind === 'hardlink') linkSync(file, join(dir, 'link'))
      else writeFileSync(file + '-' + kind, 'active', { mode: 0o600 })
      expect(() => scan(dir)).toThrow()
    }),
  )
}

test('活动副本损坏时普通回滚拒绝覆盖，显式恢复从备份重建并保留损坏现场', () =>
  isolated((dir) => {
    const p = fixture()
    const job = createLab(dir, p)
    run(job, p, 'apply')
    const damaged = join(job.root, state(job).active, 'stable/projects/paa.db')
    writeFileSync(damaged, 'broken')
    expect(() => run(job, p, 'rollback')).toThrow()
    expect(() => run(job, p, 'recover', stop('restore-copy'))).toThrow('中断')
    expect(run(job, p, 'recover').hash).toBe(job.before)
    expect(readFileSync(damaged, 'utf8')).toBe('broken')
  }))
