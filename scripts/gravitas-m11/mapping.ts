/** 输入为静止备份的字节和元数据，只返回候选。没有正式目录写入口。 */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Database } from 'bun:sqlite'
import type { AgentSessionMeta } from '../../packages/shared/src/types/agent'
import { builtinTaskStatusSeed } from '../../apps/electron/src/main/lib/task-status-logic'

export interface Mapping {
  workspaceId: string
  projectId: string
  title: string
}
export interface Inventory {
  sessions: AgentSessionMeta[]
  workspaces: { id: string; rootPath?: string }[]
  readable: Set<string>
}
export function preview(inv: Inventory, selected: Mapping[]) {
  const { sessions, workspaces, readable } = inv
  const byId = new Map(sessions.map(row => [row.id, row]))
  const targets = new Map(selected.map(m => [m.workspaceId, m]))
  assert(selected.length && targets.size === selected.length && byId.size === sessions.length, '重复或空选择')
  const unique = (rows: string[]) => new Set(rows).size === selected.length
  assert(unique(selected.map(row => row.projectId)) && unique(selected.map(row => row.title.trim().toLowerCase())), '项目重复')
  for (const m of selected) {
    assert(m.projectId && m.title.trim() && m.workspaceId, '映射信息缺失')
    const spaces = workspaces.filter(w => w.id === m.workspaceId)
    const path = spaces[0]?.rootPath
    assert(spaces.length === 1 && (!path || workspaces.filter(w => w.rootPath === path).length === 1), '工作空间或路径有歧义')
  }
  const held = new Set<string>()
  const links = new Map<string, Set<string>>()
  function connect(a: string, b: string) {
    if (!links.has(a)) links.set(a, new Set())
    links.get(a)!.add(b)
  }
  for (const s of sessions) {
    const selectedRow = targets.has(s.workspaceId ?? '')
    if (selectedRow && (!readable.has(s.id) || s.projectId || s.collaborationProjectId || s.ownerHandoff ||
        s.ownerReadOnly || s.ownerPlanningProjectId || s.sourceAutomationId || s.goalId || s.manualWorking ||
        s.explicitKnowledgeBaseIds?.length || (s.knowledgeScopeMode && s.knowledgeScopeMode !== 'none') ||
        (s.sourceDelegationId && !s.parentSessionId))) held.add(s.id)
    for (const id of [s.parentSessionId, s.rootSessionId]) {
      if (!id) continue
      connect(id, s.id)
      connect(s.id, id)
      if (byId.get(id)?.workspaceId !== s.workspaceId) held.add(s.id)
    }
    if (!selectedRow) continue
    let root = s
    const seen = new Set<string>()
    while (root.parentSessionId) {
      const parent = byId.get(root.parentSessionId)
      if (!parent || seen.has(parent.id)) { held.add(s.id); break }
      seen.add(parent.id)
      root = parent
    }
    if (s.rootSessionId && root.id !== s.rootSessionId) held.add(s.id)
  }
  // 任何一环存在冲突时保留整个会话树，不能只移动父会话。
  for (const id of held) for (const other of links.get(id) ?? []) held.add(other)
  const changed = new Map<string, string>()
  const result = sessions.map(s => {
    const target = targets.get(s.workspaceId ?? '')
    if (!target || held.has(s.id)) return s
    changed.set(s.id, target.projectId)
    return { ...s, projectId: target.projectId, knowledgeScopeMode: 'none' as const }
  })
  for (const m of selected) assert(result.some(s => changed.get(s.id) === m.projectId && !s.parentSessionId && !s.archived), '没有可续接的主会话')
  return { sessions: result, changed, held: sessions.filter(s => targets.has(s.workspaceId ?? '') && held.has(s.id)).map(s => s.id) }
}

export function stage(snapshot: Uint8Array, inv: Inventory, selected: Mapping[], now: number) {
  const plan = preview(inv, selected)
  // WAL 格式的静止备份须在独立临时目录打开，不能直接反序列化。
  const dir = mkdtempSync(join(tmpdir(), 'gravitas-mapping-'))
  const path = join(dir, 'paa.db')
  let connection: Database | undefined
  try {
    writeFileSync(path, snapshot, { flag: 'wx', mode: 0o600 })
    const db = new Database(path, { readwrite: true })
    connection = db
    db.exec('PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF')
    const projects = db.query('SELECT id,title FROM projects').all() as { id:string; title:string }[]
    db.transaction(() => {
      for (const m of selected) {
        assert(!projects.some(p => p.id === m.projectId || p.title.trim().toLowerCase() === m.title.trim().toLowerCase()), '项目已存在')
        assert(!db.query('SELECT 1 FROM project_workspace_bindings WHERE workspace_id=?').get(m.workspaceId), '已有绑定')
        db.run('INSERT INTO projects (id,title,description,status,created_at,updated_at) VALUES (?,?,?, ?,?,?)',
          [m.projectId,m.title,'','active',now,now])
        for (const item of builtinTaskStatusSeed()) {
          db.run('INSERT INTO task_statuses (project_id,id,name,state_group,position,is_builtin,is_default,created_at) VALUES (?,?,?,?,?,1,?,?)',
            [m.projectId,item.id,item.name,item.stateGroup,item.position,Number(item.isDefault),now])
        }
        db.run('INSERT INTO project_workspace_bindings (project_id,workspace_id,created_at) VALUES (?,?,?)',[m.projectId,m.workspaceId,now])
      }
      assert.deepEqual(db.query('PRAGMA foreign_key_check').all(), [])
      assert.deepEqual(db.query('PRAGMA integrity_check').values(), [['ok']])
    })()
    const checkpoint = db.query('PRAGMA wal_checkpoint(TRUNCATE)').values()[0]
    assert(checkpoint && checkpoint[0] === 0, '数据库快照未完成')
    db.close()
    connection = undefined
    return { ...plan, database: readFileSync(path) }
  } finally {
    connection?.close()
    rmSync(dir, { recursive: true, force: true })
  }
}
