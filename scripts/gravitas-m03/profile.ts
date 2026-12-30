import assert from 'node:assert/strict'
import { Database } from 'bun:sqlite'
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { digest, planPilot } from '../gravitas-m02/plan'
import type { Inventory, Session, Spec } from '../gravitas-m02/plan'
import { copyFile, publish, scan, segment, sync } from './tree'

export function pilot(inv: Inventory, spec: Spec, approved: string) {
  const plan = planPilot(inv, spec)
  const batches = plan.batches.filter((b) => !b.excluded)
  const ids = batches.map((b) => b.source)
  assert.equal(
    digest(JSON.stringify([plan.fingerprint, ids])),
    approved,
    '必须沿用确认的全选回执',
  )
  const selected = batches.flatMap((b) =>
    b.entries
      .filter((e) => e.state === '候选')
      .map((e) => {
        const row = (b.legacy ? inv.legacy : inv.current).get(e.id)
        assert(
          row?.archived &&
            row.file &&
            !row.issue &&
            !row.projectId &&
            row.workspaceId === b.source,
        )
        assert.equal(inv.current.has(e.id), !b.legacy)
        return {
          id: segment(e.id),
          source: segment(b.source),
          workspace: segment(b.workspace),
          project: b.target,
          legacy: b.legacy,
        }
      }),
  )
  const changes = new Map(selected.map((c) => [c.id, c]))
  assert.equal(selected.length, changes.size)
  const states = plan.batches.flatMap((b) => b.entries.map((e) => e.state))
  const targets = spec.targets.map((t) => t.project)
  const bindings = inv.bindings.map(([w, p], i) => [p, w, i + 1] as const)
  const additions = spec.targets
    .filter(
      (t) =>
        selected.some((c) => c.project === t.project) &&
        !inv.bindings.some(([w, p]) => w === t.workspace && p === t.project),
    )
    .map((t, i) => [t.project, t.workspace, bindings.length + i + 1] as const)
  return {
    inv,
    plan,
    approved,
    changes,
    targets,
    bindings,
    additions,
    held: states.filter((v) => v === '待核').length,
    kept: states.filter((v) => v === '保留').length,
  }
}
export type Pilot = ReturnType<typeof pilot>
const database = 'stable/projects/paa.db'
const index = 'stable/agent-sessions/index.json'
const archive = 'legacy/agent-sessions/index.json'

function sql<T>(
  root: string,
  create: boolean,
  fn: (db: Database) => T,
  readonly = false,
) {
  const db = new Database(join(root, database), {
    create,
    readonly,
    readwrite: !readonly,
    strict: true,
  })
  try {
    if (create) chmodSync(join(root, database), 0o600)
    db.exec('PRAGMA foreign_keys=ON')
    return fn(db)
  } finally {
    db.close()
  }
}

function paths(id: string, workspace: string) {
  return [
    'agent-sessions/' + segment(id) + '.jsonl',
    'attachments/' + id,
    'agent-workspaces/' + segment(workspace) + '/' + id,
  ]
}

function snapshot(p: Pilot, old: boolean) {
  const sessions = Array.from(
    (old ? p.inv.legacy : p.inv.current).values(),
    (r) => {
      const { issue, file, ...row } = r
      return { ...row, extension: { preserve: true } }
    },
  )
  return { version: 1, extension: 'unchanged', sessions }
}

// 只生成关系副本和合成载荷。目录使用空间 ID 代替真实路径。
export function seed(root: string, p: Pilot) {
  function put(path: string, data: string | Buffer) {
    const full = join(root, path)
    mkdirSync(dirname(full), { recursive: true, mode: 0o700 })
    writeFileSync(full, data, { flag: 'wx', mode: 0o600 })
  }
  put(index, JSON.stringify(snapshot(p, false)))
  put(archive, JSON.stringify(snapshot(p, true)))
  put('stable/projects/unrelated.bin', Buffer.from([0, 1, 255]))
  mkdirSync(join(root, 'legacy/empty'), { mode: 0o700 })
  for (const b of p.plan.batches) {
    const base = b.legacy ? 'legacy' : 'stable'
    const map = b.legacy ? p.inv.legacy : p.inv.current
    for (const e of b.entries) {
      if (!map.get(e.id)?.file) continue
      const [log, attachments, work] = paths(e.id, b.source)
      const tag = digest(base + e.id)
      put(join(base, log!), JSON.stringify({ synthetic: tag }) + '\n')
      put(join(base, attachments!, 'sample.bin'), Buffer.from(tag, 'hex'))
      put(join(base, work!, 'nested', 'example.txt'), tag)
    }
  }
  sql(root, true, (db) => {
    db.exec(`PRAGMA journal_mode=DELETE;
      CREATE TABLE projects(id TEXT PRIMARY KEY,title TEXT NOT NULL);
      CREATE TABLE spaces(id TEXT PRIMARY KEY,title TEXT NOT NULL);
      CREATE TABLE project_workspace_bindings(project_id TEXT REFERENCES projects(id), workspace_id TEXT REFERENCES spaces(id), created_at INTEGER NOT NULL, PRIMARY KEY(project_id,workspace_id));
      CREATE TABLE sentinel(id INTEGER PRIMARY KEY, value TEXT);
      INSERT INTO sentinel VALUES (1,'unrelated');`)
    db.transaction(() => {
      for (const [id, name] of p.inv.projects)
        db.run('INSERT INTO projects VALUES (?,?)', [id, name])
      for (const [id, name] of p.inv.spaces)
        db.run('INSERT INTO spaces VALUES (?,?)', [id, name])
      for (const row of p.bindings)
        db.run('INSERT INTO project_workspace_bindings VALUES (?,?,?)', [
          ...row,
        ])
    })()
  })
}

function readIndex(
  root: string,
  path: string,
): { sessions: Session[]; version: number; extension: string } {
  return JSON.parse(readFileSync(join(root, path), 'utf8'))
}

// 只在尚未发布的副本写入，旧索引和全部原授权保持不动。
export function migrate(root: string, p: Pilot, hit: (point: string) => void) {
  const before = scan(root)
  const live = readIndex(root, index)
  const old = new Map(readIndex(root, archive).sessions.map((r) => [r.id, r]))
  const current = new Map(live.sessions.map((r) => [r.id, r]))
  sql(root, false, (db) => {
    db.transaction(() => {
      for (const row of p.additions)
        db.run('INSERT INTO project_workspace_bindings VALUES (?,?,?)', [
          ...row,
        ])
      hit('transaction')
    })()
  })
  sync(join(root, database))
  hit('sql')
  const existing = new Set(before.map((i) => i.path))
  const expected = new Map(before.map((i) => [i.path, i]))
  for (const c of p.changes.values()) {
    const row = (c.legacy ? old : current).get(c.id)
    assert(
      row && row.workspaceId === c.source && !row.projectId && row.archived,
    )
    if (c.legacy) {
      assert(!current.has(row.id))
      const dest = paths(c.id, c.workspace)
      for (const [i, part] of paths(c.id, c.source).entries()) {
        const source = join('legacy', part)
        const target = join('stable', dest[i]!)
        assert(!existing.has(target), '目标已存在')
        if (!existing.has(source)) {
          assert(i > 0, '缺少会话文件')
          continue
        }
        for (const file of before) {
          if (file.path !== source && !file.path.startsWith(source + '/'))
            continue
          const path = target + file.path.slice(source.length)
          assert(!expected.has(path))
          for (
            let dir = dirname(path);
            !expected.has(dir);
            dir = dirname(dir)
          ) {
            expected.set(dir, { path: dir, mode: 0o700, bytes: 0, hash: null })
          }
          const out = join(root, path)
          mkdirSync(dirname(out), { recursive: true, mode: 0o700 })
          if (file.hash === null) mkdirSync(out, { mode: 0o700 })
          else copyFile(join(root, file.path), out)
          expected.set(path, { ...file, path })
        }
      }
      live.sessions.push(row)
      hit('payload')
    }
    Object.assign(row, {
      workspaceId: c.workspace,
      projectId: c.project,
      knowledgeScopeMode: 'none',
    })
  }
  publish(join(root, index), live)
  hit('index')
  const actual = scan(root)
  assert.equal(actual.length, expected.size)
  for (const item of actual) {
    if (item.path !== database && item.path !== index)
      assert.deepEqual(item, expected.get(item.path), '副本文件对账失败')
  }
  return actual
}

export function reconcile(root: string, p: Pilot, applied: boolean) {
  const original = snapshot(p, false)
  const legacy = snapshot(p, true)
  const live = readIndex(root, index)
  assert.deepEqual(
    readIndex(root, archive),
    JSON.parse(JSON.stringify(legacy)),
    '旧版索引发生变化',
  )
  const expected = new Map(
    [
      ...original.sessions,
      ...legacy.sessions.filter((s) => applied && p.changes.get(s.id)?.legacy),
    ].map((s) => [s.id, s]),
  )
  assert.equal(live.sessions.length, expected.size)
  const seen = new Set<string>()
  for (const row of live.sessions) {
    assert(!seen.has(row.id))
    seen.add(row.id)
    const source = expected.get(row.id)
    assert(source)
    const delta = applied && p.changes.get(row.id)
    const target = delta
      ? {
          ...source,
          projectId: delta.project,
          workspaceId: delta.workspace,
          knowledgeScopeMode: 'none',
        }
      : source
    assert.deepEqual(
      row,
      JSON.parse(JSON.stringify(target)),
      '会话字段或隔离状态不符',
    )
  }
  assert.deepEqual({ ...live, sessions: [] }, { ...original, sessions: [] })
  const bindings = applied ? [...p.bindings, ...p.additions] : p.bindings
  sql(
    root,
    false,
    (db) => {
      assert.deepEqual(db.query('PRAGMA integrity_check').values(), [['ok']])
      assert.deepEqual(db.query('PRAGMA foreign_key_check').values(), [])
      assert.deepEqual(
        db.query('SELECT * FROM projects ORDER BY rowid').values(),
        [...p.inv.projects],
      )
      assert.deepEqual(
        db.query('SELECT * FROM spaces ORDER BY rowid').values(),
        [...p.inv.spaces],
      )
      assert.deepEqual(db.query('SELECT * FROM sentinel').values(), [
        [1, 'unrelated'],
      ])
      assert.deepEqual(
        db
          .query('SELECT * FROM project_workspace_bindings ORDER BY rowid')
          .values(),
        bindings,
      )
    },
    true,
  )
  return {
    current: live.sessions.length,
    assigned: live.sessions.filter(
      (r) => r.projectId && p.inv.projects.has(r.projectId),
    ).length,
    bindings: bindings.length,
    projects: p.inv.projects.size,
    legacy: legacy.sessions.length,
    perProject: p.targets.map(
      (t) => live.sessions.filter((r) => r.projectId === t).length,
    ),
  }
}
