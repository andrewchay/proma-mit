import { createHash } from 'node:crypto'
import type { OwnerAuditKind, OwnerAuditData, OwnerManualTrial, OwnerTrialObservation } from '@gravitas/shared'
import { getProjectDb } from './project-sqlite-store'

export class OwnerAuditConflictError extends Error {
  constructor() { super('人工核对记录已变化，请重新打开历史后再保存。') }
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
}

const identity = (key: unknown) => typeof key === 'string' && /^[a-f0-9]{64}$/.test(key)
const minutes = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && n >= 0

function observation(value: unknown): value is OwnerTrialObservation {
  return object(value) && Object.keys(value).length === 6 && identity(value.key)
    && minutes(value.minutes) && typeof value.count === 'number' && Number.isSafeInteger(value.count) && value.count >= 0
    && typeof value.passed === 'boolean' && typeof value.missed === 'boolean'
    && (value.count === 0 ? value.reason === 'none' && value.minutes === 0
      : ['clarify', 'approve', 'correction', 'other'].includes(value.reason as string))
}

function validPair(value: unknown): value is OwnerManualTrial {
  if (!object(value) || Object.keys(value).length !== 5 || value.matched !== true
    || !['reminder', 'policy', 'model'].includes(value.kind as string)
    || typeof value.series !== 'number' || !Number.isSafeInteger(value.series) || value.series < 1 || value.series > 9999
    || !observation(value.before) || !observation(value.after)) return false
  return value.before.key !== value.after.key
}

// 旧版可能在一侧回执离开历史窗口后复用另一侧。允许迁移并保留原配对，新增对照不能再复用。
function checkReuse(previous: OwnerManualTrial[], next: OwnerManualTrial[]) {
  const remaining = new Map<string, number>()
  const used = new Set<string>()
  for (const pair of previous) {
    const id = JSON.stringify(pair)
    remaining.set(id, (remaining.get(id) ?? 0) + 1)
    used.add(pair.before.key)
    used.add(pair.after.key)
  }
  for (const pair of next) {
    const id = JSON.stringify(pair)
    const count = remaining.get(id) ?? 0
    if (count > 0) {
      remaining.set(id, count - 1)
      continue
    }
    if (used.has(pair.before.key) || used.has(pair.after.key)) throw new Error('回执已用于其他对照，请重新选择。')
    used.add(pair.before.key)
    used.add(pair.after.key)
  }
}

// 仅保存人工填写的字段。回执可能已超出最近 100 条，统计时仍须重新匹配本项目可核验的原始记录。
function validate(kind: OwnerAuditKind, data: unknown): asserts data is OwnerAuditData[OwnerAuditKind] {
  if (kind === 'minutes' ? object(data) && Object.entries(data).every(([id, n]) => identity(id) && minutes(n))
    : Array.isArray(data) && Array.from(data).every(validPair)) return
  throw new Error('人工核对数据格式无效，原记录已保留。')
}

function digest(projectId: string, kind: OwnerAuditKind, revision: number, payload: string) {
  return createHash('sha256').update(JSON.stringify([projectId, kind, revision, payload])).digest('hex')
}

function scope(projectId: string, kind: unknown): asserts kind is OwnerAuditKind {
  if ((kind !== 'trials' && kind !== 'minutes') || !getProjectDb().prepare('SELECT 1 FROM projects WHERE id=?').get(projectId)) {
    throw new Error('人工核对项目或记录类型无效。')
  }
}

export function readOwnerAudit(projectId: string, kind: unknown) {
  scope(projectId, kind)
  const row = getProjectDb().prepare('SELECT * FROM project_owner_manual_audit WHERE project_id=? AND kind=?')
    .get(projectId, kind) as { revision: number; payload: string; integrity_hash: string } | undefined
  if (!row) return { revision: 0, data: kind === 'minutes' ? {} : [] }
  const { revision, payload, integrity_hash } = row
  if (integrity_hash !== digest(projectId, kind, revision, payload)) throw new Error('人工核对记录校验失败，已停止写入。')
  const data: unknown = JSON.parse(payload)
  validate(kind, data)
  return { revision, data }
}

export function saveOwnerAudit(projectId: string, kind: unknown, expectedRevision: unknown, data: unknown, legacy?: unknown) {
  scope(projectId, kind)
  if (typeof expectedRevision !== 'number' || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
    throw new Error('人工核对版本无效。')
  }
  if (legacy !== undefined && (legacy !== true || expectedRevision !== 0)) throw new Error('只能向空记录迁移旧数据。')
  validate(kind, data)
  const payload = JSON.stringify(data)
  const revision = expectedRevision + 1
  const db = getProjectDb()
  db.transaction(() => {
    // 读回时同时检查完整性。清空也保留版本，防止旧窗口和旧缓存恢复已删除的记录。
    const previous = readOwnerAudit(projectId, kind)
    if (previous.revision !== expectedRevision) throw new OwnerAuditConflictError()
    if (!legacy && Array.isArray(data) && Array.isArray(previous.data)) checkReuse(previous.data, data)
    db.prepare(`INSERT INTO project_owner_manual_audit (project_id, kind, revision, payload, integrity_hash)
      VALUES (?, ?, ?, ?, ?) ON CONFLICT(project_id, kind) DO UPDATE SET
      revision=excluded.revision, payload=excluded.payload, integrity_hash=excluded.integrity_hash`)
      .run(projectId, kind, revision, payload, digest(projectId, kind, revision, payload))
  })()
  return { revision, data }
}
