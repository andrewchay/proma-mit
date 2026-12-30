import assert from 'node:assert/strict'
import { Database } from 'bun:sqlite'
import {
  chmodSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
} from 'node:fs'
import { basename, join } from 'node:path'
import { digest } from '../gravitas-m02/plan'
import { migrate, reconcile, seed } from './profile'
import type { Pilot } from './profile'
import {
  check,
  clone,
  fingerprint,
  flushDirs,
  publish,
  scan,
  segment,
  sync,
} from './tree'

export interface Job {
  root: string
  approved: string
  before: string
}
interface State {
  job: string
  phase: 'initial' | 'backed' | 'ready' | 'applied' | 'restoring' | 'restored'
  active: string
  backup?: string
  candidate?: string
  after?: string
  restored?: string
}
function identity(job: Job) {
  return digest(JSON.stringify([job.root, job.approved, job.before]))
}

export function createLab(parent: string, p: Pilot): Job {
  const root = mkdtempSync(join(realpathSync(parent), 'm03-'))
  const base = mkdtempSync(join(root, 'base-'))
  seed(base, p)
  const entries = scan(base)
  reconcile(base, p, false)
  flushDirs(base, entries)
  const job = { root, approved: p.approved, before: fingerprint(entries) }
  publish(join(root, 'job.json'), job)
  const lock = new Database(join(root, 'lock.db'), { create: true })
  lock.exec('CREATE TABLE writer(id INTEGER PRIMARY KEY)')
  lock.close()
  chmodSync(join(root, 'lock.db'), 0o600)
  publish(join(root, 'manifest.json'), entries)
  publish(join(root, 'state.json'), {
    job: identity(job),
    phase: 'initial',
    active: basename(base),
  })
  sync(parent)
  return job
}

export function state(job: Job): State {
  const s: State = JSON.parse(
    readFileSync(join(job.root, 'state.json'), 'utf8'),
  )
  assert.equal(s.job, identity(job), '运行回执不匹配')
  assert(
    ['initial', 'backed', 'ready', 'applied', 'restoring', 'restored'].includes(
      s.phase,
    ),
  )
  assert.match(segment(s.active), /^(base|next|restore)-/)
  return s
}

// 隔离执行器只认一个原子发布的状态指针。未发布的目录永不复用，保留供排查。
export function run(
  job: Job,
  p: Pilot,
  action: 'apply' | 'rollback' | 'recover',
  hit: (at: string) => void = () => {},
) {
  const { root, approved, before } = job
  assert.equal(approved, p.approved)
  assert.equal(root, realpathSync(root))
  assert(
    /^m03-[a-zA-Z0-9]+$/.test(basename(root)) &&
      (lstatSync(root).mode & 0o777) === 0o700,
  )
  for (const name of ['lock.db', 'manifest.json', 'state.json']) {
    const file = lstatSync(join(root, name))
    assert(file.isFile() && file.nlink === 1)
  }
  const lock = new Database(join(root, 'lock.db'), {
    readwrite: true,
    create: false,
  })
  try {
    lock.exec('PRAGMA busy_timeout=0; BEGIN IMMEDIATE')
    assert.equal(digest(readFileSync(join(root, 'manifest.json'))), before)
    let s = state(job)
    const dir = (name: string) => join(root, segment(name))
    const fresh = (prefix: string) =>
      basename(mkdtempSync(join(root, prefix + '-')))
    const save = (delta: Partial<State>) => {
      s = { ...s, ...delta }
      publish(join(root, 'state.json'), s)
      hit(s.phase)
    }
    function verify() {
      if (s.phase !== 'initial') {
        assert(s.backup && s.backup.startsWith('backup-'))
        check(dir(s.backup), before)
      }
      const migrated = s.phase === 'applied' || s.phase === 'restoring'
      if (migrated)
        assert(
          s.after && s.active === s.candidate && s.active.startsWith('next-'),
        )
      else if (s.phase === 'restored')
        assert(s.active === s.restored && s.active.startsWith('restore-'))
      else assert(s.active.startsWith('base-'))
      const entries = check(dir(s.active), migrated ? s.after! : before)
      const counts = reconcile(dir(s.active), p, migrated)
      return {
        phase: s.phase,
        hash: fingerprint(entries),
        files: entries.filter((e) => e.hash !== null).length,
        counts,
      }
    }
    function restore(emergency: boolean) {
      assert(s.backup && s.backup.startsWith('backup-'))
      const restored = fresh('restore')
      clone(dir(s.backup), dir(restored), before, () => hit('restore-copy'))
      reconcile(dir(restored), p, false)
      if (!emergency) verify()
      check(dir(restored), before)
      save({ phase: 'restored', active: restored, restored })
      return verify()
    }
    // 仅显式灾难恢复允许跳过损坏的活动副本，原目录保留待查。
    if (action === 'recover' && s.phase !== 'restored') {
      assert(
        s.phase !== 'initial' && s.backup && s.backup.startsWith('backup-'),
      )
      check(dir(s.backup), before)
      return restore(true)
    }
    const current = verify()
    if (s.phase === 'restored' && action !== 'apply') return current
    if (action === 'apply') {
      if (s.phase === 'applied') return current
      assert(
        ['initial', 'backed', 'ready'].includes(s.phase),
        '回滚后必须重新确认',
      )
      if (s.phase === 'initial') {
        const backup = fresh('backup')
        clone(dir(s.active), dir(backup), before, () => hit('backup-copy'))
        save({ phase: 'backed', backup })
      }
      if (s.phase === 'backed') {
        const candidate = fresh('next')
        clone(dir(s.backup!), dir(candidate), before)
        const entries = migrate(dir(candidate), p, hit)
        flushDirs(dir(candidate), entries)
        reconcile(dir(candidate), p, true)
        save({ phase: 'ready', candidate, after: fingerprint(entries) })
      }
      assert(
        s.phase === 'ready' &&
          s.candidate &&
          s.candidate.startsWith('next-') &&
          s.after,
      )
      check(dir(s.candidate), s.after)
      reconcile(dir(s.candidate), p, true)
      verify()
      save({ phase: 'applied', active: s.candidate })
    } else {
      assert.equal(action, 'rollback')
      assert(
        s.phase === 'applied' || s.phase === 'restoring',
        '仅回滚已发布的迁移',
      )
      if (s.phase === 'applied') save({ phase: 'restoring' })
      return restore(false)
    }
    return verify()
  } finally {
    lock.close()
  }
}
