import { Database } from 'bun:sqlite'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  renameSync,
} from 'node:fs'
import { digest, selectBatches } from './plan'
import type { Inventory, Plan, Session } from './plan'

interface Counts {
  current: number
  assigned: number
  bindings: number
  projects: number
  legacy: number
  perProject: number[]
}
export interface Receipt {
  ids: string[]
  fingerprint: string
  before: Counts
  after: Counts
  restored: Counts
  imported: number
  updated: number
  hashes: { before: string; after: string; restored: string }
  replayWrites: number
  interruptionRestored: boolean
}
function snapshot(inv: Inventory, old: boolean) {
  return {
    version: 1,
    sessions: Array.from((old ? inv.legacy : inv.current).values(), (r) => {
      const { issue, file, ...meta } = r
      return meta
    }),
  }
}
function key(w: string, p: string) {
  return JSON.stringify([w, p])
}
function fileHash(files: string[]) {
  return digest(JSON.stringify(files.map((f) => digest(readFileSync(f)))))
}
function atomic(file: string, content: string | Buffer) {
  writeFileSync(file + '.next', content, { mode: 0o600, flag: 'wx' })
  renameSync(file + '.next', file)
}
function loadIndex(file: string): Session[] {
  return JSON.parse(readFileSync(file, 'utf8')).sessions
}
function withDb<T>(
  file: string,
  create: boolean,
  action: (db: Database) => T,
): T {
  const db = new Database(file, { create, readwrite: true, strict: true })
  try {
    db.exec('PRAGMA foreign_keys=ON')
    return action(db)
  } finally {
    db.close()
  }
}

// 只在全新临时目录操作，从不接受数据库路径。仅重建 M01 中可核对的元数据。
export function rehearse(
  inv: Inventory,
  plan: Plan,
  requested: string[],
): Receipt {
  const selected = selectBatches(plan, requested)
  const projects = [...new Set(plan.batches.map((b) => b.target))]
  const expectedBindings = new Set(inv.bindings.map(([w, p]) => key(w, p)))
  const original = snapshot(inv, false)
  const archived = snapshot(inv, true)
  const expected = new Map(original.sessions.map((r) => [r.id, r]))
  const ids = selected.map((b) => b.source)
  const fingerprint = digest(JSON.stringify([plan.fingerprint, ids]))
  let updated = 0,
    imported = 0
  for (const b of selected) {
    for (const entry of b.entries) {
      if (entry.state !== '候选') continue
      const prev = (b.legacy ? inv.legacy : inv.current).get(entry.id)
      assert(
        prev &&
          prev.archived &&
          !prev.issue &&
          prev.file &&
          !prev.projectId &&
          prev.workspaceId === b.source,
      )
      assert.equal(expected.has(entry.id), !b.legacy, '同 ID 不得覆盖')
      const { issue, file, ...meta } = prev
      expected.set(entry.id, {
        ...meta,
        workspaceId: b.workspace,
        projectId: b.target,
        knowledgeScopeMode: 'none',
      })
      expectedBindings.add(key(b.workspace, b.target))
      if (b.legacy) imported++
      else updated++
    }
  }
  const dir = mkdtempSync(join(tmpdir(), 'gravitas-m02-'))
  const files = ['paa.db', 'agent-sessions.json', 'legacy-sessions.json'].map(
    (f) => join(dir, f),
  )
  const [sql, live, old] = files as [string, string, string]
  try {
    withDb(sql, true, (db) => {
      db.exec(`
        CREATE TABLE projects(id TEXT PRIMARY KEY, title TEXT NOT NULL);
        CREATE TABLE spaces(id TEXT PRIMARY KEY, name TEXT NOT NULL);
        CREATE TABLE project_workspace_bindings(
          project_id TEXT NOT NULL REFERENCES projects(id),
          workspace_id TEXT NOT NULL REFERENCES spaces(id),
          created_at INTEGER NOT NULL, PRIMARY KEY(project_id,workspace_id)
        );
      `)
      const project = db.prepare('INSERT INTO projects VALUES(?,?)')
      const space = db.prepare('INSERT INTO spaces VALUES(?,?)')
      const link = db.prepare(
        'INSERT INTO project_workspace_bindings VALUES(?,?,0)',
      )
      db.transaction(() => {
        for (const [id, name] of inv.projects) project.run(id, name)
        for (const [id, name] of inv.spaces) space.run(id, name)
        for (const [wid, pid] of inv.bindings) link.run(pid, wid)
      })()
    })
    atomic(live, JSON.stringify(original))
    atomic(old, JSON.stringify(archived))
    const backups = files.map((f) => readFileSync(f))
    const beforeHash = fileHash(files)
    function restore() {
      files.forEach((file, i) => atomic(file, backups[i]!))
      assert.equal(fileHash(files), beforeHash, '回滚后文件指纹不一致')
    }
    function inspect(after: boolean): Counts {
      const sessions = loadIndex(live)
      const legacy = loadIndex(old)
      assert.equal(
        digest(JSON.stringify(legacy)),
        digest(JSON.stringify(archived.sessions)),
        '旧版会话投影有变更',
      )
      const byId = new Map(sessions.map((r) => [r.id, r]))
      assert.equal(byId.size, sessions.length, '副本出现重复会话')
      const target = after
        ? expected
        : new Map(original.sessions.map((r) => [r.id, r]))
      assert.equal(target.size, byId.size)
      // JSON 序列化去掉可选值后逐条对账，包含试点外记录和所有知识范围。
      for (const [id, row] of target)
        assert.deepStrictEqual(byId.get(id), JSON.parse(JSON.stringify(row)))
      return withDb(sql, false, (db) => {
        assert.deepEqual(db.query('PRAGMA integrity_check').values(), [['ok']])
        assert.equal(db.query('PRAGMA foreign_key_check').all().length, 0)
        const links = new Set(
          db
            .query<{ w: string; p: string }, []>(
              'SELECT workspace_id w,project_id p FROM project_workspace_bindings',
            )
            .all()
            .map((r) => key(r.w, r.p)),
        )
        assert.deepEqual(
          links,
          after
            ? expectedBindings
            : new Set(inv.bindings.map(([w, p]) => key(w, p))),
        )
        for (const [table, rows] of [
          ['projects', inv.projects],
          ['spaces', inv.spaces],
        ] as const) {
          const stored = db
            .query<{ id: string }, []>('SELECT id FROM ' + table)
            .all()
          assert.deepEqual(
            new Set(stored.map((x) => x.id)),
            new Set(rows.keys()),
          )
        }
        return {
          current: sessions.length,
          assigned: sessions.filter(
            (s) =>
              s.projectId &&
              s.workspaceId &&
              links.has(key(s.workspaceId, s.projectId)),
          ).length,
          bindings: links.size,
          projects: inv.projects.size,
          legacy: legacy.length,
          perProject: projects.map(
            (p) => sessions.filter((s) => s.projectId === p).length,
          ),
        }
      })
    }
    function apply(interrupt = false) {
      const index = loadIndex(live)
      const byId = new Map(index.map((r) => [r.id, r]))
      const fromOld = new Map(loadIndex(old).map((r) => [r.id, r]))
      const links = new Set<string>()
      let writes = 0
      for (const b of selected)
        for (const item of b.entries) {
          if (item.state !== '候选') continue
          const existing = byId.get(item.id)
          links.add(key(b.workspace, b.target))
          if (
            existing?.projectId === b.target &&
            existing.workspaceId === b.workspace
          )
            continue
          const src = b.legacy ? fromOld.get(item.id) : existing
          assert(
            src &&
              !src.projectId &&
              src.workspaceId === b.source &&
              (!b.legacy || !existing),
            '来源或归属已变化',
          )
          const next: Session = {
            ...src,
            projectId: b.target,
            workspaceId: b.workspace,
            knowledgeScopeMode: 'none',
          }
          if (b.legacy) index.push(next)
          else Object.assign(src, next)
          byId.set(next.id, next)
          writes++
        }
      const changed = withDb(sql, false, (db) => {
        const link = db.prepare(
          'INSERT INTO project_workspace_bindings VALUES(?,?,1) ON CONFLICT DO NOTHING',
        )
        return db.transaction(() => {
          let n = 0
          for (const pair of links) {
            const [w, p] = JSON.parse(pair)
            n += link.run(p, w).changes
          }
          return n
        })()
      })
      if (interrupt)
        throw new Error('演练中断：SQLite 已提交，会话索引尚未替换')
      if (writes) atomic(live, JSON.stringify({ version: 1, sessions: index }))
      return changed + writes
    }
    const before = inspect(false)
    assert.throws(() => apply(true), /演练中断/)
    restore()
    assert.deepEqual(inspect(false), before)
    apply()
    const after = inspect(true)
    assert.equal(after.assigned - before.assigned, updated + imported)
    assert.equal(after.current - before.current, imported)
    const afterHash = fileHash(files)
    const replayWrites = apply()
    assert.equal(replayWrites, 0)
    assert.equal(fileHash(files), afterHash)
    assert.deepEqual(inspect(true), after)
    restore()
    const restored = inspect(false)
    assert.deepEqual(restored, before)
    return {
      ids,
      fingerprint,
      before,
      after,
      restored,
      imported,
      updated,
      replayWrites,
      interruptionRestored: true,
      hashes: {
        before: beforeHash,
        after: afterHash,
        restored: fileHash(files),
      },
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

export function scenarios(inv: Inventory, plan: Plan) {
  const sources = plan.batches.filter((b) => !b.excluded).map((b) => b.source)
  return Array.from({ length: 2 ** sources.length }, (_, mask) =>
    rehearse(
      inv,
      plan,
      sources.filter((_, i) => mask & (1 << i)),
    ),
  )
}
