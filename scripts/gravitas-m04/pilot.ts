// 只操作本机预制的隔离副本。根目录和选择清单都必须与前序回执一致。
import assert from 'node:assert/strict'
import { isDeepStrictEqual } from 'node:util'
import {
  readdirSync,
  lstatSync,
  readFileSync,
  realpathSync,
  existsSync,
  writeFileSync,
  renameSync,
} from 'node:fs'
import { join, resolve, relative, sep, isAbsolute } from 'node:path'
import { Database } from 'bun:sqlite'
import { digest, readReport } from '../gravitas-m02/plan'
import type { Session, Spec } from '../gravitas-m02/plan'
import { pilot } from '../gravitas-m03/profile'
import { segment, publish } from '../gravitas-m03/tree'

import {
  redirect,
  clearOldExecutionPaths,
  type Workspace,
} from '../gravitas-m06/redirect'

interface Meta extends Session {
  activeWorktree?: unknown
  forkSourceDir?: unknown
  piSessionFile?: string
  explicitKnowledgeBaseIds?: string[]
}
function read<T>(file: string): T {
  assert.equal(realpathSync(file), file)
  return JSON.parse(readFileSync(file, 'utf8'))
}
export function inside(root: string, file: string) {
  const rel = relative(root, file)
  assert(rel && !rel.startsWith('..' + sep) && rel !== '..' && !isAbsolute(rel))
  assert.equal(realpathSync(file), file)
  const s = lstatSync(file)
  assert(s.isFile() && s.nlink === 1)
  return file
}

export function context() {
  const [workspace, approval] = process.argv.slice(2)
  assert(workspace && approval)
  const root = realpathSync(workspace)
  assert(
    process.argv[5] === undefined || process.argv[5] === '--separate-worktree',
  )
  const separate = process.argv[5] === '--separate-worktree'
  const stage = separate ? 'M06' : 'M04'
  const trial = join(root, stage, 'trial')
  const candidate = join(trial, 'candidate')
  const current = join(trial, 'base/stable')
  const old = join(trial, 'base/legacy')
  for (const d of [trial, current, old, candidate])
    assert.equal(realpathSync(d), d)
  assert((lstatSync(trial).mode & 0o777) === 0o700)
  const spec = read<Spec>(join(root, 'M02/pilot.json'))
  const p = pilot(
    readReport(
      readFileSync(join(root, 'M01/Gravitas-M01-2026-12-30.html'), 'utf8'),
      spec.sourceHash,
    ),
    spec,
    approval,
  )
  assert.deepEqual(read(join(root, stage, 'selection.json')), [
    ...p.changes.values(),
  ])
  const sessions = (dir: string) =>
    read<{ version: number; sessions: Meta[] }>(
      join(dir, 'agent-sessions.json'),
    )
  const spaces = (dir: string) =>
    new Map(
      read<{ workspaces: Workspace[] }>(
        join(dir, 'agent-workspaces.json'),
      ).workspaces.map((x) => [x.id, x]),
    )
  const live = sessions(current),
    legacy = sessions(old)
  const now = spaces(current),
    previous = spaces(old)
  if (separate) {
    const { project, workspace: fresh } = read<{
      project: string
      workspace: Workspace
    }>(join(trial, 'new.json'))
    const path = join(root, 'work', segment(fresh.slug))
    assert.equal(realpathSync(path), path)
    assert(lstatSync(join(path, '.git')).isFile())
    const targets = spec.targets.filter((t) => t.project === project)
    assert.equal(targets.length, 1)
    redirect(p, targets[0]!, [...now.values()], fresh, path)
    now.set(fresh.id, fresh)
    const before = read<{ workspaces: Workspace[] }>(
      join(current, 'agent-workspaces.json'),
    )
    assert.deepEqual(read(join(candidate, 'agent-workspaces.json')), {
      ...before,
      workspaces: [...before.workspaces, fresh],
    })
  }
  for (const [index, inv] of [
    [live, p.inv.current],
    [legacy, p.inv.legacy],
  ] as const) {
    assert(
      index.sessions.length === inv.size &&
        new Set(index.sessions.map((x) => x.id)).size === inv.size,
    )
    for (const row of index.sessions) {
      const m = inv.get(row.id)
      assert(
        m &&
          row.workspaceId === m.workspaceId &&
          row.projectId === m.projectId &&
          !!row.archived === m.archived &&
          row.parentSessionId === m.parentSessionId &&
          row.rootSessionId === m.rootSessionId &&
          row.knowledgeScopeMode === m.knowledgeScopeMode,
        '离线清单已变化',
      )
    }
  }
  const rows = new Map(
    [...live.sessions, ...legacy.sessions].map((r) => [r.id, r]),
  )
  const mappings = [...p.changes.values()].map((c) => {
    const before = rows.get(c.id)!
    assert(
      before.workspaceId === c.source &&
        before.archived &&
        !before.projectId &&
        !before.explicitKnowledgeBaseIds?.length,
    )
    const src = c.legacy ? old : current
    const slug = (c.legacy ? previous : now).get(c.source)!.slug
    const dest = now.get(c.workspace)!.slug
    for (const name of [slug, dest])
      assert(name && !name.includes('/') && !['.', '..'].includes(name))
    const ws = join('agent-workspaces', slug, c.id)
    const target = join(candidate, 'agent-workspaces', dest, c.id)
    assert.equal(realpathSync(target), target)
    const log = join('agent-sessions', segment(c.id) + '.jsonl')
    const originalLog = inside(src, join(src, log))
    const out = inside(candidate, join(candidate, log))
    const after: Meta = {
      ...before,
      workspaceId: c.workspace,
      projectId: c.project,
      knowledgeScopeMode: 'none',
    }
    if (separate) {
      clearOldExecutionPaths(after)
      const binding = join(target, 'development-worktree.json')
      assert(
        !lstatSync(binding, { throwIfNoEntry: false }),
        '必须单独核验历史执行目录',
      )
    }
    if (before.piSessionFile) {
      const path = before.piSessionFile.split('/sdk-config/sessions/')
      assert(path.length === 2 && path[1] && !path[1].includes('/'))
      const rel = join('sdk-config/sessions', path[1])
      after.piSessionFile = inside(candidate, join(candidate, rel))
      assert(
        digest(readFileSync(after.piSessionFile)) ===
          digest(readFileSync(inside(src, join(src, rel)))),
      )
    }
    return { ...c, originalLog, out, ws, target, after }
  })
  const byId = new Map(mappings.map((c) => [c.id, c.after]))
  const expected = {
    ...live,
    sessions: [
      ...live.sessions.map((r) => byId.get(r.id) ?? r),
      ...mappings.filter((c) => c.legacy).map((c) => c.after),
    ],
  }
  const dbFile = inside(candidate, join(candidate, 'projects/paa.db'))
  for (const ext of ['-wal', '-shm', '-journal'])
    if (existsSync(dbFile + ext)) inside(candidate, dbFile + ext)
  return {
    p,
    trial,
    candidate,
    expected,
    live,
    mappings,
    dbFile,
    sessions,
    separate,
    now,
  }
}

// 仅重定位结构化附件路径与用户上传标记。消息中的普通路径、代码和工具输出原样保留。
export function remap(line: string, localize: (v: string) => string) {
  if (!line.includes('<attached_files>') && !line.includes('"localPath"'))
    return line
  const row = JSON.parse(line)
  if (row.type !== 'user') return line
  let changed = false
  function replace(s: string) {
    return s.replace(/<attached_files>[\s\S]*?<\/attached_files>/g, (block) =>
      block.replace(
        /^(-\s+.+?:\s+)(.+)$/gm,
        (_, prefix: string, path: string) => {
          changed = true
          return prefix + localize(path.trim())
        },
      ),
    )
  }
  function visit(v: unknown) {
    if (!v || typeof v !== 'object') return
    const r = v as Record<string, unknown>
    if (typeof r.localPath === 'string') {
      r.localPath = localize(r.localPath)
      changed = true
    }
    for (const x of Object.values(r)) visit(x)
  }
  const msg = row.message
  if (typeof msg?.content === 'string') msg.content = replace(msg.content)
  else if (Array.isArray(msg?.content))
    for (const item of msg.content)
      if (item?.type === 'text' && typeof item.text === 'string')
        item.text = replace(item.text)
  visit(row._attachments)
  visit(msg?._attachments)
  return changed ? JSON.stringify(row) : line
}

export function run(mode: 'apply' | 'verify') {
  const { p, trial, candidate, expected, live, mappings, dbFile, sessions } =
    context()
  const applying = mode === 'apply'
  const receipt = join(trial, 'original-bindings.json')
  if (applying) assert(!existsSync(receipt), '此副本已经处理过')
  assert(
    realpathSync(join(candidate, 'agent-sessions')) ===
      join(candidate, 'agent-sessions'),
  )
  assert(
    realpathSync(join(candidate, 'projects')) === join(candidate, 'projects'),
  )
  assert(
    isDeepStrictEqual(sessions(candidate), applying ? live : expected),
    '活动索引不符合预期',
  )
  const files = new Set<string>()
  let edits = 0
  for (const m of mappings) {
    const logs = [[m.originalLog, m.out] as const]
    const dir = join(m.originalLog, '..', 'compaction-archive', m.id)
    if (existsSync(dir)) {
      assert.equal(realpathSync(dir), dir)
      for (const name of readdirSync(dir)) {
        assert(/^\d+-[a-f0-9-]+\.jsonl$/i.test(name))
        logs.push([
          inside(dir, join(dir, name)),
          inside(
            candidate,
            join(candidate, 'agent-sessions/compaction-archive', m.id, name),
          ),
        ])
      }
    }
    for (const [source, out] of logs) {
      const src = readFileSync(source, 'utf8')
      const mapped = src
        .split('\n')
        .map((line) =>
          remap(line, (path) => {
            const prefix = '/' + m.ws + '/'
            const pos = path.indexOf(prefix)
            assert(
              pos > 0 &&
                path
                  .slice(0, pos)
                  .endsWith(m.legacy ? '/.proma' : '/.gravitas'),
              '附件跨出试点范围',
            )
            const file = inside(
              m.target,
              resolve(m.target, path.slice(pos + prefix.length)),
            )
            files.add(file)
            return file
          }),
        )
        .join('\n')
      assert.equal(
        digest(readFileSync(out)),
        digest(applying ? src : mapped),
        '历史文件发生变化',
      )
      if (src !== mapped) {
        edits++
        if (applying) {
          writeFileSync(out + '.tmp', mapped, { flag: 'wx', mode: 0o600 })
          renameSync(out + '.tmp', out)
        }
      }
    }
  }
  const original = new Set(
    p.inv.bindings.map(([w, k]) => JSON.stringify([k, w])),
  )
  const db = new Database(dbFile, {
    create: false,
    readwrite: applying,
    readonly: !applying,
  })
  try {
    const bindings = () =>
      db
        .query(
          'SELECT project_id,workspace_id,created_at FROM project_workspace_bindings ORDER BY project_id,workspace_id',
        )
        .values()
    const validate = () => {
      assert.deepEqual(db.query('PRAGMA integrity_check').values(), [['ok']])
      assert.deepEqual(db.query('PRAGMA foreign_key_check').values(), [])
      const projects = db.query('SELECT id,title FROM projects').values()
      assert(
        projects.length === p.inv.projects.size &&
          projects.every(([id, t]) => p.inv.projects.get(String(id)) === t),
      )
    }
    validate()
    if (applying) {
      const initial = bindings()
      assert(
        initial.length === original.size &&
          initial.every(([k, w]) => original.has(JSON.stringify([k, w]))),
      )
      assert(!existsSync(receipt))
      publish(receipt, initial)
      db.transaction(() => {
        for (const [k, w] of p.additions)
          db.run(
            'INSERT INTO project_workspace_bindings(project_id,workspace_id,created_at) VALUES (?,?,?)',
            [k, w, Date.now()],
          )
      })()
      validate()
    }
    const all = bindings()
    assert.deepEqual(
      all.filter(([k, w]) => original.has(JSON.stringify([k, w]))),
      read(receipt),
    )
    assert(
      all.length === original.size + p.additions.length &&
        p.additions.every(([k, w]) => all.some(([a, b]) => a === k && b === w)),
    )
  } finally {
    db.close()
  }
  if (applying) publish(join(candidate, 'agent-sessions.json'), expected)
  assert(isDeepStrictEqual(sessions(candidate), expected), '索引重开不一致')
  return {
    count: expected.sessions.length,
    changes: mappings.length,
    held: p.held,
    kept: p.kept,
    files: files.size,
    edits,
    pi: mappings.filter((m) => m.after.piSessionFile).length,
  }
}
if (import.meta.main) {
  const mode = process.argv[4]
  assert(mode === 'apply' || mode === 'verify')
  console.log(run(mode))
}
