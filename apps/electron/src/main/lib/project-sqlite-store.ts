import { capabilityDigest, capabilityRequest } from './employee-capability-request'
/**
 * 项目管理 SQLite 数据层 — Project SQLite Store
 *
 * 本地 SQLite 作为项目管理唯一数据源（弃用 NocoBase）。
 * 全部数据操作在此实现，project-service.ts 保持对外接口不变。
 *
 * 技术选型：Electron 主进程用 better-sqlite3（文件直写 + WAL，无全量导出）；
 * bun test 环境用 sql.js（WASM 内存库 + 导出持久化）——better-sqlite3 的 V8 原生绑定
 * 在 Bun 下会直接崩溃，且 Electron 主进程拿不到 node:sqlite，故测试分支保留 sql.js。
 * 两个驱动实现同一 SqliteCompat 接口，业务 SQL 完全共享。
 * 存储位置：~/.gravitas/projects/paa.db
 *
 * v1.0 — 本地 SQLite 唯一数据源
 */

import { randomUUID } from 'node:crypto'
import initSqlJs, { type Database as SqlDatabase, type Statement, type SqlJsStatic } from 'sql.js'
import { writeFileAtomic } from '@gravitas/shared/utils/node'
import { getProjectsDir } from './config-paths'
import { parseCorrection, reviewLimit } from '../../types/learning-review'
import { join } from 'node:path'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { assertTaskCompletionAllowed, emptyProjectChain } from './project-chain'
import type { ProjectChain, OwnerTaskStepLink, OwnerTaskMaterializationRecord } from '@gravitas/shared'
import { requestOwnerAutonomousScheduleWake } from './project-owner-autonomous-scheduler-events'
import { calculateReworkNoiseFloor } from './agent-employee-noise-floor'

// better-sqlite3 类型（仅类型引用；运行时在 loadNativeSqlite 中延迟 require，Bun 下不会加载）
type SqliteNativeConstructor = typeof import('better-sqlite3')
type SqliteNativeDatabase = InstanceType<SqliteNativeConstructor>
type SqliteNativeStatement = ReturnType<SqliteNativeDatabase['prepare']>
import type {
  Project,
  Task,
  TaskAssignee,
  MeetingNote,
  UserMapping,
  CreateProjectInput,
  CreateTaskInput,
  ListTasksFilter,
  KanbanBoard,
  ProjectProgress,
  SaveUserMappingInput,
  SubTask,
  CreateExecutionSubTaskInput,
  TodoRetryEvent,
  TaskDependency,
  TaskDependencyType,
  TaskBlocker,
  MyWorkItem,
  ProjectActivity,
  ProjectTemplate,
  BriefReceipt,
  AgentEmployee,
  CreateAgentEmployeeInput,
  UpdateAgentEmployeeInput,
  AgentExecution,
  CreateAgentExecutionInput,
  Member,
  MemberKind,
  MemberSource,
  CreateMemberInput,
  UpdateMemberInput,
  ListMembersFilter,
  TaskStatusDef,
  TaskStateGroup,
  CreateTaskStatusInput,
  UpdateTaskStatusInput,
  ReorderTaskInput,
  ReorderTaskResult,
} from './project-types'
import { builtinTaskStatusSeed, isCompletedStatus, isDraftStatusId, resolveStateGroup } from './task-status-logic'
import { computeReorderPlan } from './task-reorder-logic'

// ===== 数据库连接 =====

// 双驱动兼容层：向业务代码暴露统一的 prepare().get/all/run + transaction 接口。
// 生产（Electron）走 better-sqlite3 直写磁盘，测试（bun）走 sql.js 导出持久化。

type SqlParam = string | number | null

interface StmtCompat {
  get(...params: SqlParam[]): unknown
  all(...params: SqlParam[]): unknown[]
  run(...params: SqlParam[]): { changes: number }
}

interface SqliteCompat {
  prepare(sql: string): StmtCompat
  /** 执行多条 SQL（迁移用） */
  exec(sql: string): void
  /** 兼容保留：sql.js 需要显式导出落盘；better-sqlite3 写操作即时落盘，此处为空操作 */
  persist(): void
  /** 返回一个执行函数（支持嵌套：内层直接执行，由外层统一提交/回滚） */
  transaction(fn: () => void, mode?: 'immediate'): () => void
  /** 外层事务未提交时禁止跨进程 Pilot 启动交接。 */
  isTransactionActive(): boolean
  close(): void
}

let db: SqliteCompat | null = null
let sqlJsPromise: Promise<SqlJsStatic> | null = null

function loadSqlJs(): Promise<SqlJsStatic> {
  if (!sqlJsPromise) {
    sqlJsPromise = initSqlJs({
      // esbuild 打包后模块路径变化，显式从 node_modules 定位 wasm 文件
      locateFile: (file: string) => require.resolve(`sql.js/dist/${file}`),
    })
  }
  return sqlJsPromise
}

/** 是否运行在 Bun（bun test）下：better-sqlite3 的 V8 绑定会让 Bun 直接崩溃，必须走 sql.js */
function isBunRuntime(): boolean {
  return typeof process !== 'undefined' && !!process.versions.bun
}

/**
 * 读取 SQLite 主库文件的最新完整镜像。
 *
 * 生产分支（better-sqlite3）以 WAL 模式写入：已提交事务可能仍停留在 `-wal` 文件里，
 * 尚未 checkpoint 回主库。测试分支（sql.js）只能 `readFileSync` 主库文件，若不先合并
 * WAL，就会读到旧快照——表现为「执行记录/prompt 明明已提交，用测试分支读却是旧值或 0 行」。
 *
 * 合并优先走纯 JS 的 WAL 帧重放（两个运行时都可用）；格式不支持或校验失败时
 * 安全降级为直接读主库文件，不执行可能改写用户数据库的 checkpoint。
 */
async function readSqliteFileWithWalMerged(dbPath: string): Promise<Uint8Array | undefined> {
  if (!existsSync(dbPath)) return undefined
  const walPath = `${dbPath}-wal`
  const main = readFileSync(dbPath)
  if (!existsSync(walPath)) return main
  try {
    const merged = mergeWalIntoDatabaseImage(main, readFileSync(walPath))
    if (merged) return merged
  } catch {
    // 帧损坏/格式异常：不阻断启动，回退到其它路径
  }
  // WAL 损坏或格式不支持时，不尝试 checkpoint：即使声明 readonly，checkpoint 也是写操作。
  // 回退到主库快照，保持启动安全；下次由正常 SQLite 连接恢复/检查 WAL。
  return main
}

// ===== 纯 JS WAL 合并（不依赖原生绑定，Bun / Electron 均可用） =====

const SQLITE_PAGE_SIZE_OFFSET = 16
const WAL_HEADER_SIZE = 32
const WAL_FRAME_HEADER_SIZE = 24
const WAL_MAGIC = 0x377f0682
const WAL_MAGIC_LE = 0x377f0683
/** 帧校验和只覆盖帧头前 8 字节（page number + dbsize），与 SQLite walDecodeFrame 一致 */
const WAL_FRAME_CKSUM_HEADER_BYTES = 8

/**
 * 把 WAL 文件中「已提交」的页重放到主库镜像，返回合并后的完整数据库字节。
 *
 * 实现 SQLite WAL 恢复规则（对齐 src/wal.c 的 walIndexRecover / walDecodeFrame）：
 * - WAL 头条的 checksum 从 {0,0} 起算，覆盖头前 24 字节（magic/version/pageSize/seq/salt）；
 * - 帧校验承接上一帧的 checksum，先算帧头**前 8 字节**再算整页数据；
 * - 遇到校验失败即停止（SQLite 会丢弃其后所有帧，即使未损坏）；
 * - 只有最后一个**完整提交事务**（commit 帧）之前的帧才生效，未提交尾部必须忽略；
 * - WAL 中的页即当前最新状态，按 page number 覆盖到主库镜像对应偏移。
 *
 * 字节序：WAL 头/帧头里的多字节字段（pageSize、salt、checksum）一律按大端读取；
 * checksum 本身的字（word）读取字节序由 magic 决定——0x377f0682 用大端，0x377f0683 用小端。
 */
export function mergeWalIntoDatabaseImage(main: Uint8Array, wal: Uint8Array): Uint8Array | null {
  if (main.byteLength < 100 || wal.byteLength < WAL_HEADER_SIZE) return null
  const view = new DataView(wal.buffer, wal.byteOffset, wal.byteLength)
  const magic = view.getUint32(0, false)
  if (magic !== WAL_MAGIC && magic !== WAL_MAGIC_LE) return null
  // magic 0x377f0682 → checksum 按大端读字；0x377f0683 → 小端
  const checksumBigEndian = magic === WAL_MAGIC
  let walPageSize = view.getUint32(8, false)
  if (walPageSize === 1) walPageSize = 65536
  if (walPageSize <= 0 || walPageSize % 8 !== 0) return null
  const salt1 = view.getUint32(16, false)
  const salt2 = view.getUint32(20, false)

  // WAL 头校验和：从 {0,0} 起算，覆盖 [0, WAL_HEADER_SIZE-8) 即前 24 字节
  const headerChecksum = walChecksum(checksumBigEndian, 0, 0, wal, 0, WAL_HEADER_SIZE - 8)
  if (headerChecksum.s1 !== view.getUint32(24, false) || headerChecksum.s2 !== view.getUint32(28, false)) {
    return null
  }

  const frameSize = WAL_FRAME_HEADER_SIZE + walPageSize
  const frameCount = Math.floor((wal.byteLength - WAL_HEADER_SIZE) / frameSize)
  if (frameCount <= 0) return null

  // 单遍扫描：承接式校验，记录最后一个通过校验的 commit 帧
  let lastCommitFrame = -1
  let checksum = headerChecksum
  for (let i = 0; i < frameCount; i++) {
    const frameStart = WAL_HEADER_SIZE + i * frameSize
    const frame = new DataView(wal.buffer, wal.byteOffset + frameStart, WAL_FRAME_HEADER_SIZE)
    // salt 必须与 WAL 头一致，否则该帧不属于本轮 WAL
    if (frame.getUint32(8, false) !== salt1 || frame.getUint32(12, false) !== salt2) break
    let next = walChecksum(checksumBigEndian, checksum.s1, checksum.s2, wal, frameStart, WAL_FRAME_CKSUM_HEADER_BYTES)
    next = walChecksum(
      checksumBigEndian,
      next.s1,
      next.s2,
      wal,
      frameStart + WAL_FRAME_HEADER_SIZE,
      walPageSize,
    )
    if (next.s1 !== frame.getUint32(16, false) || next.s2 !== frame.getUint32(20, false)) {
      // 校验失败：WAL 尾部可能被截断，其后帧一律丢弃
      break
    }
    checksum = next
    if (frame.getUint32(4, false) !== 0) lastCommitFrame = i
  }
  if (lastCommitFrame < 0) return null

  // 重放 [0, lastCommitFrame] 内的所有页（WAL 中的页即最新状态，直接覆盖主库）
  const mergedPages = new Map<number, Uint8Array>()
  for (let i = 0; i <= lastCommitFrame; i++) {
    const frameStart = WAL_HEADER_SIZE + i * frameSize
    const pageNumber = new DataView(wal.buffer, wal.byteOffset + frameStart, WAL_FRAME_HEADER_SIZE).getUint32(0, false)
    if (pageNumber <= 0) continue
    mergedPages.set(pageNumber, wal.subarray(frameStart + WAL_FRAME_HEADER_SIZE, frameStart + frameSize))
  }
  if (mergedPages.size === 0) return null

  const pageCount = Math.max(Math.ceil(main.byteLength / walPageSize), ...mergedPages.keys())
  const merged = new Uint8Array(pageCount * walPageSize)
  merged.set(main, 0)
  for (const [pageNumber, payload] of mergedPages) {
    merged.set(payload, (pageNumber - 1) * walPageSize)
  }
  const mergedView = new DataView(merged.buffer, merged.byteOffset, 100)
  // 主库头部 page_size 写 1 代表 65536，其余按实际值写回，确保 sql.js 正确解析
  mergedView.setUint16(SQLITE_PAGE_SIZE_OFFSET, walPageSize === 65536 ? 1 : walPageSize, false)
  mergedView.setUint32(28, pageCount, false)
  return merged
}

/** SQLite WAL 滚动校验和：每 8 字节读成两个 u32，按 s1/s2 交叉累加 */
function walChecksum(
  bigEndian: boolean,
  s1: number,
  s2: number,
  buffer: Uint8Array,
  offset: number,
  length: number,
): { s1: number; s2: number } {
  const view = new DataView(buffer.buffer, buffer.byteOffset + offset, length)
  for (let i = 0; i + 8 <= length; i += 8) {
    s1 = (s1 + view.getUint32(i, bigEndian) + s2) >>> 0
    s2 = (s2 + view.getUint32(i + 4, bigEndian) + s1) >>> 0
  }
  return { s1, s2 }
}

function loadNativeSqlite(): SqliteNativeConstructor {
  // esbuild --external:better-sqlite3：原生绑定不可打包，运行时从 node_modules 解析
  return require('better-sqlite3') as SqliteNativeConstructor
}

/** 获取（或初始化）项目管理数据库 */
export function getProjectDb(): SqliteCompat {
  if (db) return db
  throwIfNotReady()
  return db!
}

let dbReady = false
let dbInitPromise: Promise<void> | null = null

/** 异步初始化数据库（Electron 启动时调用） */
export async function initProjectDb(): Promise<void> {
  if (dbReady) return
  if (dbInitPromise) return dbInitPromise
  dbInitPromise = (async () => {
    const dir = getProjectsDir()
    const dbPath = join(dir, 'paa.db')
    if (isBunRuntime()) {
      // 测试分支：sql.js 内存库 + 手动导出持久化（行为与历史版本一致）
      const SQL = await loadSqlJs()
      const existing = await readSqliteFileWithWalMerged(dbPath)
      const store = new SqlJsCompat(new SQL.Database(existing as Uint8Array | undefined), dbPath)
      migrate(store)
      db = store
    } else {
      // 生产分支：better-sqlite3 打开同一 SQLite 文件（格式与驱动无关，无数据迁移）
      const database = new (loadNativeSqlite())(dbPath)
      database.pragma('journal_mode = WAL')
      database.pragma('synchronous = NORMAL')
      // 并发写退避：主进程与外部工具（备份、诊断脚本）可能同时打开同一个 paa.db。
      // 不设 busy_timeout 时，WAL 下的写锁竞争会立刻抛 SQLITE_BUSY，
      // 而 Owner 链路是 fail-first，表现为随机的「写失败」而不是等待重试。
      database.pragma('busy_timeout = 5000')
      backupDatabaseFile(database, dbPath)
      const store = new NativeSqliteCompat(database)
      migrate(store)
      db = store
    }
    dbReady = true
  })()
  await dbInitPromise
}

/** 驱动切换/迁移前的安全网：VACUUM INTO 生成一致性快照（含 WAL 内容），失败不阻塞启动 */
function backupDatabaseFile(database: SqliteNativeDatabase, dbPath: string): void {
  try {
    const backupPath = `${dbPath}.backup`
    if (existsSync(backupPath)) rmSync(backupPath)
    database.exec(`VACUUM INTO '${backupPath.replace(/'/g, "''")}'`)
    console.log('[ProjectSqliteStore] 已生成数据库备份:', backupPath)
  } catch (error) {
    console.warn('[ProjectSqliteStore] 数据库备份失败（不阻塞启动）:', error instanceof Error ? error.message : error)
  }
}

function throwIfNotReady(): void {
  if (!dbReady) throw new Error('项目管理数据库未初始化，请先调用 initProjectDb()')
}

/** 关闭数据库（测试/退出时调用） */
export function closeProjectDb(): void {
  if (db) {
    db.persist()
    db.close()
    db = null
    dbReady = false
    dbInitPromise = null
  }
}

// ===== sql.js 实现（bun test 分支） =====

class SqlJsCompat implements SqliteCompat {
  private database: SqlDatabase
  private filePath: string
  private inTransaction = false

  constructor(database: SqlDatabase, filePath: string) {
    this.database = database
    this.filePath = filePath
  }

  /** 持久化：将内存库导出写入磁盘 */
  persist(): void {
    if (this.isTransactionActive()) return
    writeFileAtomic(this.filePath, this.database.export())
  }

  prepare(sql: string): StmtCompat {
    return new SqlJsStmt(this.database, sql, this)
  }

  /** 执行多条 SQL（迁移用） */
  exec(sql: string): void {
    this.database.exec(sql)
    this.persist()
  }

  /** 返回最近一次写操作影响的行数 */
  getRowsModified(): number {
    return this.database.getRowsModified()
  }

  isTransactionActive(): boolean {
    if (this.inTransaction) return true
    // sql.js没有公开autocommit getter；只在内存中探测，不能export一个仍开放的原始事务。
    // BEGIN/ROLLBACK不读取或修改业务数据。只将SQLite明确的嵌套事务错误判为active。
    try { this.database.run('BEGIN') }
    catch (error) {
      if (error instanceof Error && error.message.includes('cannot start a transaction within a transaction')) return true
      throw new Error('项目数据库事务状态无法核验', { cause: error })
    }
    this.database.run('ROLLBACK')
    return false
  }

  /** 事务：返回一个执行函数（支持嵌套：内层直接执行，由外层统一提交/回滚） */
  transaction(fn: () => void): () => void {
    return () => {
      if (this.isTransactionActive()) {
        // 已在外层事务中：直接执行，由外层统一提交/回滚
        fn()
        return
      }
      this.database.run('BEGIN')
      this.inTransaction = true
      try {
        fn()
        this.database.run('COMMIT')
      } catch (error) {
        try {
          this.database.run('ROLLBACK')
        } catch {
          // 回滚失败不掩盖原始错误
        }
        throw error
      } finally {
        this.inTransaction = false
        this.persist()
      }
    }
  }

  close(): void {
    this.database.close()
  }
}

class SqlJsStmt implements StmtCompat {
  private statement: Statement
  private owner: SqlJsCompat

  constructor(database: SqlDatabase, sql: string, owner: SqlJsCompat) {
    this.statement = database.prepare(sql)
    this.owner = owner
  }

  get(...params: SqlParam[]): unknown {
    try {
      this.statement.bind(params as never[])
      const row = this.statement.step() ? this.statement.getAsObject() : undefined
      return row
    } finally {
      this.statement.free()
    }
  }

  all(...params: SqlParam[]): unknown[] {
    try {
      this.statement.bind(params as never[])
      const rows: unknown[] = []
      while (this.statement.step()) rows.push(this.statement.getAsObject())
      return rows
    } finally {
      this.statement.free()
    }
  }

  run(...params: SqlParam[]): { changes: number } {
    try {
      this.statement.bind(params as never[])
      this.statement.step()
      return { changes: this.owner.getRowsModified() }
    } finally {
      this.statement.free()
      this.owner.persist()
    }
  }
}

// ===== better-sqlite3 实现（Electron 生产分支） =====

class NativeSqliteCompat implements SqliteCompat {
  private database: SqliteNativeDatabase
  private inTransaction = false

  constructor(database: SqliteNativeDatabase) {
    this.database = database
  }

  /** WAL 模式下写操作直接落盘，无需导出（兼容保留空实现） */
  persist(): void {}

  isTransactionActive(): boolean { return this.inTransaction || this.database.inTransaction }

  prepare(sql: string): StmtCompat {
    return new NativeSqliteStmt(this.database, sql)
  }

  exec(sql: string): void {
    this.database.exec(sql)
  }

  transaction(fn: () => void, mode?: 'immediate'): () => void {
    return () => {
      if (this.isTransactionActive()) {
        fn()
        return
      }
      // 对同一额度的读后写先取得写锁，避免两个进程同时读旧快照再争抢升级。
      this.database.exec(mode === 'immediate' ? 'BEGIN IMMEDIATE' : 'BEGIN')
      this.inTransaction = true
      try {
        fn()
        this.database.exec('COMMIT')
      } catch (error) {
        try {
          this.database.exec('ROLLBACK')
        } catch {
          // 回滚失败不掩盖原始错误
        }
        throw error
      } finally {
        this.inTransaction = false
      }
    }
  }

  close(): void {
    this.database.close()
  }
}

class NativeSqliteStmt implements StmtCompat {
  private statement: SqliteNativeStatement

  constructor(database: SqliteNativeDatabase, sql: string) {
    this.statement = database.prepare(sql)
  }

  // better-sqlite3 类型为 (named..., anonymous...) 双 rest 签名，统一断言为单 rest 便于展开
  get(...params: SqlParam[]): unknown {
    return (this.statement.get.bind(this.statement) as (...params: SqlParam[]) => unknown)(...params)
  }

  all(...params: SqlParam[]): unknown[] {
    return (this.statement.all.bind(this.statement) as (...params: SqlParam[]) => unknown[])(...params)
  }

  run(...params: SqlParam[]): { changes: number } {
    const run = this.statement.run.bind(this.statement) as (...params: SqlParam[]) => { changes: number }
    return { changes: run(...params).changes }
  }
}

// ===== Schema 迁移 =====

/**
 * 读取某表现有列名（走兼容层 prepare().all()，两个驱动行为一致）。
 */
function readColumnNames(database: SqliteCompat, table: string): string[] {
  const rows = database.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name?: string }>
  return rows.map((row) => row.name).filter((name): name is string => !!name)
}

function migrate(database: SqliteCompat): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS project_app_pins (
      project_id TEXT NOT NULL, domain TEXT NOT NULL, PRIMARY KEY(project_id, domain)
    );
    CREATE TABLE IF NOT EXISTS project_insight_events (
      project_id TEXT NOT NULL,
      revision INTEGER NOT NULL,
      payload TEXT NOT NULL,
      PRIMARY KEY (project_id, revision)
    );
    CREATE TABLE IF NOT EXISTS project_chain_revisions (
      project_id TEXT NOT NULL,
      revision INTEGER NOT NULL,
      payload TEXT NOT NULL,
      PRIMARY KEY (project_id, revision)
    );
    CREATE TABLE IF NOT EXISTS project_owner_managers (
      project_id TEXT NOT NULL, revision INTEGER NOT NULL CHECK (revision > 0),
      payload TEXT NOT NULL, integrity_hash TEXT NOT NULL,
      PRIMARY KEY (project_id, revision)
    );
    CREATE TABLE IF NOT EXISTS project_owner_external_sources (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      platform TEXT NOT NULL,
      bot_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      target TEXT NOT NULL,
      sender_id TEXT NOT NULL DEFAULT '',
      operator_id TEXT,
      url TEXT,
      title TEXT,
      content_hash TEXT,
      snapshot TEXT,
      webhook_token_hash TEXT,
      webhook_triggered_at INTEGER,
      due_at INTEGER,
      checked_at INTEGER,
      error TEXT,
      UNIQUE(project_id, platform, bot_id, kind, target, sender_id)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_owner_external_chat
      ON project_owner_external_sources(platform, bot_id, target, sender_id) WHERE kind = 'chat';
    CREATE INDEX IF NOT EXISTS idx_owner_external_due
      ON project_owner_external_sources(due_at) WHERE kind = 'document';
    CREATE TABLE IF NOT EXISTS project_owner_external_observations (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      source_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      observed_at INTEGER NOT NULL,
      payload TEXT NOT NULL,
      integrity_hash TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_owner_external_observed
      ON project_owner_external_observations(project_id, observed_at DESC);
    CREATE TABLE IF NOT EXISTS project_owner_rework_evaluations (
      id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      state TEXT NOT NULL, created_at INTEGER NOT NULL, payload TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_owner_rework_eval_running ON project_owner_rework_evaluations(project_id) WHERE state='running';
    CREATE TABLE IF NOT EXISTS project_owner_rework_evaluation_decisions (
      evaluation_id TEXT NOT NULL REFERENCES project_owner_rework_evaluations(id) ON DELETE CASCADE,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, decision TEXT NOT NULL, created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_owner_rework_eval_decision ON project_owner_rework_evaluation_decisions(project_id);
    CREATE TABLE IF NOT EXISTS project_owner_publications (
      id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      reference_json TEXT NOT NULL, destination_json TEXT NOT NULL, goal_revision INTEGER NOT NULL,
      plan_revision INTEGER NOT NULL, approval_hash TEXT NOT NULL, state TEXT NOT NULL,
      receipt TEXT, created_at INTEGER NOT NULL, approved_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_owner_publications_project ON project_owner_publications(project_id);
    CREATE TABLE IF NOT EXISTS project_owner_followups (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      subject_key TEXT NOT NULL,
      goal_revision INTEGER NOT NULL,
      plan_revision INTEGER NOT NULL,
      delegation_id TEXT NOT NULL,
      due_at INTEGER NOT NULL,
      check_text TEXT NOT NULL,
      remaining INTEGER NOT NULL,
      state TEXT NOT NULL,
      message_id TEXT,
      watch_execution_id TEXT,
      wake_json TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_owner_followup_active
      ON project_owner_followups(project_id, subject_key) WHERE state IN ('scheduled','queued');
    CREATE INDEX IF NOT EXISTS idx_owner_followup_due
      ON project_owner_followups(due_at, project_id) WHERE state='scheduled';
    CREATE INDEX IF NOT EXISTS idx_owner_followup_project ON project_owner_followups(project_id, subject_key);
    CREATE TABLE IF NOT EXISTS project_owner_agent_handoffs (
      session_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      source_key TEXT NOT NULL,
      payload TEXT NOT NULL,
      integrity_hash TEXT NOT NULL,
      returned_message_id TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_owner_agent_handoff_source ON project_owner_agent_handoffs(project_id, source_key);
    CREATE TABLE IF NOT EXISTS project_owner_followup_notifications (
      message_id TEXT PRIMARY KEY REFERENCES project_owner_management_messages(id) ON DELETE CASCADE,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      task_id TEXT,
      outcome TEXT NOT NULL,
      state TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      next_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_owner_followup_notification_due
      ON project_owner_followup_notifications(next_at) WHERE state='pending';
    CREATE TABLE IF NOT EXISTS project_owner_management_events (
      id TEXT PRIMARY KEY, project_id TEXT NOT NULL,
      payload TEXT NOT NULL, integrity_hash TEXT NOT NULL, consumed_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_owner_management_pending ON project_owner_management_events(project_id, consumed_at);
    CREATE INDEX IF NOT EXISTS idx_owner_management_unconsumed ON project_owner_management_events(project_id) WHERE consumed_at IS NULL;
    CREATE TABLE IF NOT EXISTS project_owner_manual_audit (
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('minutes', 'trials')),
      revision INTEGER NOT NULL CHECK (revision > 0),
      payload TEXT NOT NULL, integrity_hash TEXT NOT NULL,
      PRIMARY KEY (project_id, kind)
    );
    CREATE TABLE IF NOT EXISTS project_owner_management_messages (
      id TEXT PRIMARY KEY, project_id TEXT NOT NULL, event_id TEXT NOT NULL,
      payload TEXT NOT NULL, integrity_hash TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_owner_management_messages ON project_owner_management_messages(project_id);
    CREATE INDEX IF NOT EXISTS idx_owner_management_delivery_subject
      ON project_owner_management_messages(project_id, json_extract(payload,'$.taskId'))
      WHERE json_extract(payload,'$.kind')='delivery';
    CREATE TABLE IF NOT EXISTS project_owner_management_traces (
      id TEXT PRIMARY KEY, project_id TEXT NOT NULL, payload TEXT NOT NULL, integrity_hash TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_owner_management_traces ON project_owner_management_traces(project_id);
    CREATE TABLE IF NOT EXISTS project_owner_management_questions (
      id TEXT PRIMARY KEY, project_id TEXT NOT NULL, execution_id TEXT NOT NULL UNIQUE,
      payload TEXT NOT NULL, integrity_hash TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS project_owner_employee_interactions (
      id TEXT NOT NULL, project_id TEXT NOT NULL, request_id TEXT NOT NULL,
      revision INTEGER NOT NULL CHECK (revision > 0), payload TEXT NOT NULL, integrity_hash TEXT NOT NULL,
      PRIMARY KEY (id, revision), UNIQUE (request_id, revision)
    );
    CREATE INDEX IF NOT EXISTS idx_owner_employee_interactions ON project_owner_employee_interactions(project_id, id, revision);
    CREATE TABLE IF NOT EXISTS project_owner_management_answers (
      question_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, request_id TEXT NOT NULL,
      payload TEXT NOT NULL, integrity_hash TEXT NOT NULL, UNIQUE(project_id, request_id)
    );
    CREATE TABLE IF NOT EXISTS project_owner_management_delegations (
      id TEXT PRIMARY KEY, project_id TEXT NOT NULL, task_id TEXT, request_id TEXT NOT NULL,
      payload TEXT NOT NULL, integrity_hash TEXT NOT NULL, revoked_at INTEGER,
      UNIQUE(project_id, request_id)
    );
    CREATE TABLE IF NOT EXISTS project_owner_management_claims (
      task_id TEXT PRIMARY KEY, delegation_id TEXT NOT NULL, execution_id TEXT NOT NULL UNIQUE,
      payload TEXT NOT NULL, integrity_hash TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS project_owner_manager_profiles (
      project_id TEXT NOT NULL, revision INTEGER NOT NULL CHECK (revision > 0),
      payload TEXT NOT NULL, integrity_hash TEXT NOT NULL,
      PRIMARY KEY (project_id, revision)
    );
    CREATE TABLE IF NOT EXISTS project_owner_revisions (
      project_id TEXT NOT NULL,
      subject_key TEXT NOT NULL,
      revision INTEGER NOT NULL CHECK (revision > 0),
      payload TEXT NOT NULL,
      PRIMARY KEY (project_id, subject_key, revision)
    );
    CREATE TABLE IF NOT EXISTS project_owner_runtime_revisions (
      project_id TEXT NOT NULL, revision INTEGER NOT NULL CHECK (revision > 0), payload TEXT NOT NULL,
      PRIMARY KEY (project_id, revision)
    );
    CREATE TABLE IF NOT EXISTS project_owner_planning_links (
      id TEXT PRIMARY KEY, project_id TEXT NOT NULL, request_id TEXT NOT NULL,
      planning_task_id TEXT NOT NULL UNIQUE, input_hash TEXT NOT NULL, payload TEXT NOT NULL,
      UNIQUE(project_id, request_id)
    );
    CREATE TABLE IF NOT EXISTS project_owner_plan_revisions (
      project_id TEXT NOT NULL,
      subject_key TEXT NOT NULL,
      revision INTEGER NOT NULL CHECK (revision > 0),
      payload TEXT NOT NULL,
      PRIMARY KEY (project_id, subject_key, revision)
    );
    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active',
      archived_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      parent_id TEXT,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending',
      priority TEXT NOT NULL DEFAULT 'medium',
      assignee_user_id TEXT,
      assignee_display_name TEXT,
      created_by_user_id TEXT,
      workspace_id TEXT,
      start_date INTEGER,
      due_date INTEGER,
      completed_at INTEGER,
      completion_notes TEXT,
      risk_level TEXT,
      external_sync TEXT,
      permission_requests TEXT NOT NULL DEFAULT '[]',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_tasks_project ON tasks(project_id);
    CREATE INDEX IF NOT EXISTS idx_tasks_parent ON tasks(parent_id);
    CREATE INDEX IF NOT EXISTS idx_tasks_assignee ON tasks(assignee_user_id);

    CREATE TABLE IF NOT EXISTS execution_subtasks (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL,
      title TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      assignee_user_id TEXT,
      assignee_display_name TEXT,
      start_date INTEGER,
      due_date INTEGER,
      completed_at INTEGER,
      completion_notes TEXT,
      external_sync TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_subtasks_task ON execution_subtasks(task_id);

    CREATE TABLE IF NOT EXISTS meeting_notes (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      title TEXT NOT NULL,
      raw_content TEXT NOT NULL DEFAULT '',
      extracted_task_ids TEXT NOT NULL DEFAULT '[]',
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_notes_project ON meeting_notes(project_id);

    CREATE TABLE IF NOT EXISTS user_mappings (
      paa_user_id TEXT PRIMARY KEY,
      display_name TEXT NOT NULL DEFAULT '',
      feishu_user_id TEXT,
      feishu_union_id TEXT,
      dingtalk_user_id TEXT,
      dingtalk_union_id TEXT,
      source TEXT NOT NULL DEFAULT 'manual',
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS members (
      member_id TEXT PRIMARY KEY,
      kind TEXT NOT NULL DEFAULT 'human',
      display_name TEXT NOT NULL DEFAULT '',
      plain_name TEXT,
      feishu_user_id TEXT,
      feishu_union_id TEXT,
      dingtalk_user_id TEXT,
      dingtalk_union_id TEXT,
      department TEXT,
      source TEXT NOT NULL DEFAULT 'sync',
      active INTEGER NOT NULL DEFAULT 1,
      last_synced_at INTEGER,
      created_at INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_members_fu_id ON members(feishu_union_id);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_members_du_id ON members(dingtalk_union_id);
    CREATE INDEX IF NOT EXISTS idx_members_name ON members(plain_name);

    CREATE TABLE IF NOT EXISTS outbox_events (
      id TEXT PRIMARY KEY,
      project_id TEXT,
      entity_type TEXT,
      entity_id TEXT,
      event_type TEXT,
      retry_count INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'pending',
      error_message TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_outbox_status ON outbox_events(status);

    CREATE TABLE IF NOT EXISTS task_dependencies (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL,
      depends_on_task_id TEXT NOT NULL,
      type TEXT NOT NULL DEFAULT 'finish_to_start',
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_deps_task ON task_dependencies(task_id);

    CREATE TABLE IF NOT EXISTS pilot_intents (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      source_type TEXT NOT NULL,
      source_id TEXT NOT NULL,
      source_version TEXT NOT NULL,
      kind TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('open', 'stale')),
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_pilot_intents_project ON pilot_intents(project_id, status);

    CREATE TABLE IF NOT EXISTS pilot_command_links (
      command_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      policy_revision INTEGER NOT NULL,
      execution_id TEXT NOT NULL UNIQUE,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_pilot_command_links_project ON pilot_command_links(project_id);

    CREATE TABLE IF NOT EXISTS pilot_runtime_grants (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      policy_revision INTEGER NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('paused', 'active')),
      workspace_id TEXT NOT NULL,
      channel_id TEXT NOT NULL,
      model_id TEXT NOT NULL,
      executor_employee_id TEXT NOT NULL,
      reviewer_employee_id TEXT NOT NULL,
      max_cost_micros INTEGER NOT NULL CHECK (max_cost_micros > 0),
      max_runs INTEGER NOT NULL CHECK (max_runs > 0),
      max_rework INTEGER NOT NULL CHECK (max_rework >= 0),
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      UNIQUE (project_id, policy_revision)
    );
    CREATE TABLE IF NOT EXISTS pilot_commands (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      grant_id TEXT NOT NULL,
      idempotency_key TEXT NOT NULL,
      source_task_id TEXT NOT NULL,
      source_version INTEGER NOT NULL,
      source_hash TEXT NOT NULL,
      employee_id TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('executor', 'reviewer')),
      rework_ordinal INTEGER NOT NULL CHECK (rework_ordinal >= 0),
      reserved_cost_micros INTEGER NOT NULL CHECK (reserved_cost_micros > 0),
      actual_cost_micros INTEGER CHECK (actual_cost_micros >= 0),
      usage_evidence TEXT,
      usage_record_key TEXT,
      state TEXT NOT NULL CHECK (state IN ('reserved', 'queued', 'running', 'settled', 'released', 'needs_reconcile')),
      execution_id TEXT UNIQUE,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      UNIQUE (grant_id, idempotency_key)
    );
    CREATE INDEX IF NOT EXISTS idx_pilot_commands_project ON pilot_commands(project_id, grant_id);
    CREATE TABLE IF NOT EXISTS pilot_request_reservations (
      request_id TEXT PRIMARY KEY,
      command_id TEXT NOT NULL,
      execution_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      request_evidence_id TEXT NOT NULL,
      price_evidence_id TEXT NOT NULL,
      reserved_cost_micros INTEGER NOT NULL CHECK (reserved_cost_micros > 0),
      settled_cost_micros INTEGER CHECK (settled_cost_micros IS NULL OR settled_cost_micros >= 0),
      state TEXT NOT NULL CHECK (state IN ('reserved', 'needs_reconcile', 'settled')
        AND (state != 'settled' OR settled_cost_micros IS NOT NULL)),
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_pilot_request_reservations_command ON pilot_request_reservations(command_id);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_pilot_request_reservations_body
      ON pilot_request_reservations(execution_id, request_evidence_id);

    CREATE TABLE IF NOT EXISTS pilot_runtime_usage_receipts (
      id TEXT PRIMARY KEY,
      execution_id TEXT NOT NULL UNIQUE,
      project_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      channel_id TEXT NOT NULL,
      model_id TEXT NOT NULL,
      runtime_source TEXT NOT NULL,
      raw_payload TEXT NOT NULL,
      payload_hash TEXT NOT NULL,
      input_tokens INTEGER NOT NULL CHECK (input_tokens >= 0),
      output_tokens INTEGER NOT NULL CHECK (output_tokens >= 0),
      cost_micros INTEGER CHECK (cost_micros >= 0),
      captured_at INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_pilot_runtime_usage_payload
      ON pilot_runtime_usage_receipts(payload_hash, execution_id);

    CREATE TABLE IF NOT EXISTS pilot_runtime_start_attempts (
      execution_id TEXT PRIMARY KEY,
      command_id TEXT NOT NULL UNIQUE,
      project_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      claimed_at INTEGER NOT NULL,
      handoff_intent_at INTEGER
    );
    CREATE TRIGGER IF NOT EXISTS pilot_runtime_usage_receipts_immutable
      BEFORE UPDATE ON pilot_runtime_usage_receipts
      BEGIN SELECT RAISE(ABORT, 'Pilot Runtime usage receipt is immutable'); END;

    CREATE TRIGGER IF NOT EXISTS pilot_runtime_start_attempts_guard
      BEFORE UPDATE ON pilot_runtime_start_attempts
      WHEN OLD.execution_id != NEW.execution_id OR OLD.command_id != NEW.command_id
        OR OLD.project_id != NEW.project_id OR OLD.session_id != NEW.session_id
        OR OLD.claimed_at != NEW.claimed_at OR OLD.handoff_intent_at IS NOT NULL
        OR NEW.handoff_intent_at IS NULL OR NEW.handoff_intent_at < OLD.claimed_at
      BEGIN SELECT RAISE(ABORT, 'Pilot Runtime start attempt is immutable'); END;

    CREATE TABLE IF NOT EXISTS pilot_runtime_start_receipts (
      execution_id TEXT PRIMARY KEY,
      command_id TEXT NOT NULL UNIQUE,
      project_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      runner_name TEXT NOT NULL,
      process_id INTEGER,
      started_at INTEGER NOT NULL CHECK (started_at >= 0),
      received_at INTEGER NOT NULL CHECK (received_at >= started_at)
    );
    CREATE TRIGGER IF NOT EXISTS pilot_runtime_start_receipts_immutable
      BEFORE UPDATE ON pilot_runtime_start_receipts
      BEGIN SELECT RAISE(ABORT, 'Pilot Runtime start receipt is immutable'); END;

    CREATE TABLE IF NOT EXISTS pilot_delivery_verification_receipts (
      id TEXT PRIMARY KEY,
      execution_id TEXT NOT NULL UNIQUE,
      project_id TEXT NOT NULL,
      session_id TEXT,
      passed INTEGER NOT NULL CHECK (passed IN (0, 1)),
      passed_count INTEGER NOT NULL CHECK (passed_count >= 0),
      total_count INTEGER NOT NULL CHECK (total_count >= 0),
      report TEXT NOT NULL,
      payload_hash TEXT NOT NULL,
      checked_at INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_pilot_delivery_verification_payload
      ON pilot_delivery_verification_receipts(payload_hash, execution_id);
    CREATE TRIGGER IF NOT EXISTS pilot_delivery_verification_receipts_immutable
      BEFORE UPDATE ON pilot_delivery_verification_receipts
      BEGIN SELECT RAISE(ABORT, 'Pilot delivery verification receipt is immutable'); END;

    CREATE TABLE IF NOT EXISTS pilot_stop_escalations (
      escalation_id TEXT PRIMARY KEY,
      execution_id TEXT NOT NULL UNIQUE,
      command_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      expected_generation INTEGER,
      requested_at INTEGER NOT NULL CHECK (requested_at >= 0),
      reason TEXT NOT NULL,
      resolved_at INTEGER,
      resolution TEXT,
      resolution_evidence TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_pilot_stop_escalations_project ON pilot_stop_escalations(project_id);

    CREATE TABLE IF NOT EXISTS pilot_grant_pause_decisions (
      grant_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      policy_revision INTEGER NOT NULL,
      fingerprint TEXT NOT NULL,
      queued_targets TEXT NOT NULL,
      running_choices TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS pilot_grant_stop_requests (
      grant_id TEXT NOT NULL,
      execution_id TEXT NOT NULL UNIQUE,
      project_id TEXT NOT NULL,
      command_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('pending', 'accepted_unverified', 'unverified', 'stopper_reported')),
      requested_at INTEGER NOT NULL CHECK (requested_at >= 0),
      result_at INTEGER,
      PRIMARY KEY (grant_id, execution_id)
    );
    CREATE INDEX IF NOT EXISTS idx_pilot_grant_stop_requests_project ON pilot_grant_stop_requests(project_id);

    CREATE TABLE IF NOT EXISTS pilot_pause_decisions (
      project_id TEXT NOT NULL,
      policy_revision INTEGER NOT NULL,
      fingerprint TEXT NOT NULL,
      queued_targets TEXT NOT NULL,
      running_choices TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (project_id, policy_revision)
    );

    CREATE TABLE IF NOT EXISTS pilot_approval_resolutions (
      task_id TEXT NOT NULL,
      execution_id TEXT NOT NULL,
      grant_id TEXT NOT NULL,
      source_version INTEGER NOT NULL,
      resolved_version INTEGER NOT NULL,
      resolved_notes TEXT NOT NULL,
      decision TEXT NOT NULL CHECK (decision IN ('approved', 'rejected')),
      PRIMARY KEY (task_id, execution_id)
    );

    CREATE TABLE IF NOT EXISTS project_activities (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      entity_type TEXT,
      entity_id TEXT,
      action TEXT,
      summary TEXT,
      payload TEXT,
      actor TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_activities_project ON project_activities(project_id);

    CREATE TABLE IF NOT EXISTS project_templates (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      template_data TEXT NOT NULL DEFAULT '{}',
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS risk_assessments (
      id TEXT PRIMARY KEY,
      task_id TEXT,
      sub_task_id TEXT,
      project_id TEXT,
      overall_level TEXT,
      requires_completion_notes INTEGER NOT NULL DEFAULT 0,
      risk_items TEXT,
      suggestion TEXT,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS brief_receipts (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      union_id TEXT NOT NULL,
      brief TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending',
      content TEXT,
      form_url TEXT,
      created_at INTEGER NOT NULL,
      responded_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_briefs_task ON brief_receipts(task_id);

    CREATE TABLE IF NOT EXISTS agent_employees (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT '通用',
      role_template_id TEXT,
      avatar TEXT,
      description TEXT NOT NULL DEFAULT '',
      runtime TEXT NOT NULL DEFAULT 'proma',
      channel_id TEXT NOT NULL,
      model_id TEXT,
      workspace_id TEXT,
      workspace_ids TEXT NOT NULL DEFAULT '[]',
      workflow_id TEXT,
      system_prompt TEXT,
      skills TEXT NOT NULL DEFAULT '[]',
      enabled INTEGER NOT NULL DEFAULT 1,
      total_tasks INTEGER NOT NULL DEFAULT 0,
      completed_tasks INTEGER NOT NULL DEFAULT 0,
      avg_duration_ms INTEGER,
      failure_count INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_agent_employees_enabled ON agent_employees(enabled);

    CREATE TABLE IF NOT EXISTS agent_executions (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      executor TEXT NOT NULL DEFAULT 'headless',
      pilot_command_id TEXT,
      status TEXT NOT NULL DEFAULT 'queued',
      prompt TEXT NOT NULL DEFAULT '',
      result_summary TEXT,
      output_files TEXT NOT NULL DEFAULT '[]',
      risk_level TEXT,
      error TEXT,
      requested_permissions TEXT NOT NULL DEFAULT '[]',
      last_heartbeat_at INTEGER,
      capability_version_ids TEXT NOT NULL DEFAULT '[]',
      capability_content_hash TEXT,
      development_standard_id TEXT,
      development_standard_version TEXT,
      development_standard_hash TEXT,
      started_at INTEGER NOT NULL,
      completed_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_agent_exec_entity ON agent_executions(entity_type, entity_id);
    CREATE INDEX IF NOT EXISTS idx_agent_exec_status ON agent_executions(status);
    CREATE INDEX IF NOT EXISTS idx_agent_exec_session ON agent_executions(session_id);

    CREATE TABLE IF NOT EXISTS agent_employee_capability_versions (
      id TEXT PRIMARY KEY,
      agent_id TEXT NOT NULL,
      parent_version_id TEXT,
      version_number INTEGER NOT NULL,
      scope TEXT NOT NULL,
      workspace_id TEXT,
      content TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      status TEXT NOT NULL,
      source TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      activated_at INTEGER,
      retired_at INTEGER
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_capability_version ON agent_employee_capability_versions(agent_id, version_number);
    CREATE INDEX IF NOT EXISTS idx_agent_capability_active ON agent_employee_capability_versions(agent_id, scope, workspace_id, status);

    CREATE TABLE IF NOT EXISTS agent_employee_learning_samples (
      id TEXT PRIMARY KEY,
      agent_id TEXT NOT NULL,
      execution_id TEXT NOT NULL UNIQUE,
      project_id TEXT NOT NULL,
      task_id TEXT NOT NULL,
      capability_version_ids TEXT NOT NULL DEFAULT '[]',
      outcome TEXT NOT NULL,
      evidence_summary TEXT NOT NULL,
      privacy_status TEXT NOT NULL DEFAULT 'pending',
      created_at INTEGER NOT NULL,
      labeled_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_agent_learning_samples ON agent_employee_learning_samples(agent_id, privacy_status, created_at DESC);

    CREATE TABLE IF NOT EXISTS agent_employee_capability_audits (
      id TEXT PRIMARY KEY,
      agent_id TEXT NOT NULL,
      scope TEXT NOT NULL,
      workspace_id TEXT,
      from_version_id TEXT NOT NULL,
      to_version_id TEXT,
      action TEXT NOT NULL,
      reason TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_agent_capability_audits ON agent_employee_capability_audits(agent_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS sync_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `)

  // 历史定时跟进保留空运行引用，继续按原截止时间处理。
  const followUpColumns = readColumnNames(database, 'project_owner_followups')
  if (!followUpColumns.includes('watch_execution_id')) database.exec('ALTER TABLE project_owner_followups ADD COLUMN watch_execution_id TEXT')
  if (!followUpColumns.includes('wake_json')) database.exec('ALTER TABLE project_owner_followups ADD COLUMN wake_json TEXT')
  if (!followUpColumns.includes('file_watch_json')) database.exec('ALTER TABLE project_owner_followups ADD COLUMN file_watch_json TEXT')
  if (!followUpColumns.includes('revision')) database.exec('ALTER TABLE project_owner_followups ADD COLUMN revision INTEGER NOT NULL DEFAULT 1')
  if (!followUpColumns.includes('last_request_id')) database.exec('ALTER TABLE project_owner_followups ADD COLUMN last_request_id TEXT')

  // 非代码任务准备只保存幂等回执和一次启动确认，任务/执行仍使用权威表。
  database.exec(`CREATE TABLE IF NOT EXISTS controlled_task_preparations (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL, request_id TEXT NOT NULL,
    task_id TEXT NOT NULL UNIQUE, input_hash TEXT NOT NULL, actor TEXT NOT NULL,
    created_at INTEGER NOT NULL, confirmed_preview_hash TEXT,
    authorized_scope_hash TEXT, authorized_until INTEGER, execution_id TEXT, provider_admitted_at INTEGER,
    UNIQUE(project_id, request_id)
  )`)
  if (!readColumnNames(database, 'project_owner_planning_links').includes('source_snapshot')) {
    database.exec('ALTER TABLE project_owner_planning_links ADD COLUMN source_snapshot TEXT')
  }
  if (!readColumnNames(database, 'project_owner_planning_links').includes('assignment_snapshot')) {
    database.exec('ALTER TABLE project_owner_planning_links ADD COLUMN assignment_snapshot TEXT')
  }
  if (!readColumnNames(database, 'tasks').includes('owner_step_link_id')) {
    database.exec('ALTER TABLE tasks ADD COLUMN owner_step_link_id TEXT')
  }
  for (const [table] of [['pilot_runtime_grants'], ['pilot_commands']] as const) {
    if (!readColumnNames(database, table).includes('purpose')) {
      database.exec(`ALTER TABLE ${table} ADD COLUMN purpose TEXT NOT NULL DEFAULT 'controlled_task'`)
    }
    if (!readColumnNames(database, table).includes('owner_source_id')) {
      database.exec(`ALTER TABLE ${table} ADD COLUMN owner_source_id TEXT`)
    }
    if (!readColumnNames(database, table).includes('owner_source_integrity_hash')) {
      database.exec(`ALTER TABLE ${table} ADD COLUMN owner_source_integrity_hash TEXT`)
    }
  }
  database.exec(`CREATE TABLE IF NOT EXISTS project_owner_execution_gate_sessions (
    session_id TEXT PRIMARY KEY, execution_id TEXT NOT NULL, revalidation_id TEXT NOT NULL,
    revalidation_integrity_hash TEXT NOT NULL, content_snapshot_hash TEXT NOT NULL,
    provider_admitted_at INTEGER, created_at INTEGER NOT NULL
  )`)
  database.exec(`CREATE TABLE IF NOT EXISTS project_owner_execution_knowledge_reads (
    id TEXT PRIMARY KEY, session_id TEXT NOT NULL, execution_id TEXT NOT NULL, revalidation_id TEXT NOT NULL,
    source_id TEXT NOT NULL, knowledge_base_id TEXT, document_id TEXT, content_hash TEXT,
    char_start INTEGER, char_end INTEGER, read_at INTEGER NOT NULL
  )`)
  database.exec('CREATE INDEX IF NOT EXISTS idx_owner_gate_execution ON project_owner_execution_gate_sessions(execution_id)')
  database.exec('CREATE INDEX IF NOT EXISTS idx_owner_knowledge_reads_session ON project_owner_execution_knowledge_reads(session_id)')
  const ownerGrantTableSql = `CREATE TABLE IF NOT EXISTS project_owner_execution_grants (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL, task_id TEXT,
    purpose TEXT NOT NULL CHECK (purpose = 'owner_business_execution'),
    state TEXT NOT NULL CHECK (state IN ('active', 'paused', 'needs_reconcile', 'archived')),
    revalidation_id TEXT NOT NULL, revalidation_revision INTEGER NOT NULL, revalidation_integrity_hash TEXT NOT NULL,
    materialization_id TEXT NOT NULL, materialization_revision INTEGER NOT NULL, materialization_integrity_hash TEXT NOT NULL,
    policy_revision INTEGER NOT NULL, executor_employee_id TEXT NOT NULL, reviewer_employee_id TEXT NOT NULL,
    workspace_id TEXT NOT NULL, channel_id TEXT NOT NULL, model_id TEXT NOT NULL, runtime TEXT NOT NULL,
    dispatch_mode TEXT NOT NULL DEFAULT 'manual' CHECK (dispatch_mode IN ('manual', 'autonomous')),
    owner_management_delegation_id TEXT,
    max_cost_micros INTEGER NOT NULL CHECK (max_cost_micros > 0), max_runs INTEGER NOT NULL CHECK (max_runs > 0),
    max_rework INTEGER NOT NULL CHECK (max_rework >= 0), expires_at INTEGER NOT NULL,
    role_budgets_json TEXT NOT NULL DEFAULT '[]',
    approval_fingerprint TEXT NOT NULL, source_hash TEXT NOT NULL, request_id TEXT NOT NULL, input_hash TEXT NOT NULL,
    issued_at INTEGER NOT NULL
  )`
  database.exec(ownerGrantTableSql)
  // 旧授权一律保持人工模式；历史行不能因迁移获得自主派发权限。
  if (!readColumnNames(database, 'project_owner_execution_grants').includes('dispatch_mode')) {
    database.exec("ALTER TABLE project_owner_execution_grants ADD COLUMN dispatch_mode TEXT NOT NULL DEFAULT 'manual' CHECK (dispatch_mode IN ('manual', 'autonomous'))")
  }
  if (!readColumnNames(database, 'project_owner_execution_grants').includes('role_budgets_json')) {
    database.exec("ALTER TABLE project_owner_execution_grants ADD COLUMN role_budgets_json TEXT NOT NULL DEFAULT '[]'")
  }
  if (!readColumnNames(database, 'project_owner_execution_grants').includes('owner_management_delegation_id')) {
    database.exec('ALTER TABLE project_owner_execution_grants ADD COLUMN owner_management_delegation_id TEXT')
  }
  const grantSchema = database.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='project_owner_execution_grants'").get() as { sql?: string } | undefined
  if (grantSchema?.sql && !grantSchema.sql.includes("'archived'")) {
    database.transaction(() => {
      database.exec('DROP INDEX IF EXISTS idx_owner_grants_single_active')
      database.exec('DROP INDEX IF EXISTS idx_owner_grants_project')
      database.exec('DROP INDEX IF EXISTS idx_owner_grants_revalidation')
      database.exec('ALTER TABLE project_owner_execution_grants RENAME TO project_owner_execution_grants_before_archive')
      database.exec(ownerGrantTableSql.replace('CREATE TABLE IF NOT EXISTS project_owner_execution_grants', 'CREATE TABLE project_owner_execution_grants'))
      const columns = readColumnNames(database, 'project_owner_execution_grants').join(',')
      database.exec(`INSERT INTO project_owner_execution_grants (${columns}) SELECT ${columns} FROM project_owner_execution_grants_before_archive`)
      database.exec('DROP TABLE project_owner_execution_grants_before_archive')
    })()
  }
  // expiresAt过期阻断新预留/新发行（Stage B），不阻断对账结算与占额保留。
  database.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_owner_grants_single_active ON project_owner_execution_grants(project_id) WHERE state = 'active'")
  database.exec('CREATE INDEX IF NOT EXISTS idx_owner_grants_project ON project_owner_execution_grants(project_id, state)')
  database.exec('CREATE INDEX IF NOT EXISTS idx_owner_grants_revalidation ON project_owner_execution_grants(project_id, revalidation_id)')
  database.exec(`CREATE TABLE IF NOT EXISTS project_owner_execution_commands (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL, grant_id TEXT NOT NULL, idempotency_key TEXT NOT NULL,
    source_task_id TEXT NOT NULL, source_step_link_id TEXT NOT NULL,
    source_version INTEGER NOT NULL, source_hash TEXT NOT NULL,
    employee_id TEXT NOT NULL, role TEXT NOT NULL CHECK (role IN ('executor', 'reviewer')),
    budget_role_key TEXT,
    rework_ordinal INTEGER NOT NULL CHECK (rework_ordinal >= 0),
    reserved_cost_micros INTEGER NOT NULL CHECK (reserved_cost_micros > 0),
    actual_cost_micros INTEGER CHECK (actual_cost_micros >= 0),
    usage_evidence TEXT, usage_record_key TEXT,
    state TEXT NOT NULL CHECK (state IN ('reserved', 'queued', 'running', 'settled', 'released', 'needs_reconcile')),
    execution_id TEXT UNIQUE, ack_fingerprint TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    UNIQUE (grant_id, idempotency_key)
  )`)
  if (!readColumnNames(database, 'project_owner_execution_commands').includes('budget_role_key')) {
    database.exec('ALTER TABLE project_owner_execution_commands ADD COLUMN budget_role_key TEXT')
  }
  // 旧命令保持NULL；新Reviewer排队时冻结其实际读取的完整文本成果版本。
  if (!readColumnNames(database, 'project_owner_execution_commands').includes('text_delivery_hash')) {
    database.exec('ALTER TABLE project_owner_execution_commands ADD COLUMN text_delivery_hash TEXT')
  }
  database.exec(`CREATE TRIGGER IF NOT EXISTS owner_text_delivery_hash_immutable
    BEFORE UPDATE OF text_delivery_hash ON project_owner_execution_commands
    WHEN OLD.text_delivery_hash IS NOT NULL AND NEW.text_delivery_hash IS NOT OLD.text_delivery_hash
    BEGIN SELECT RAISE(ABORT, 'owner text delivery hash is immutable'); END`)
  database.exec(`CREATE TABLE IF NOT EXISTS project_owner_quality_actions (
    owner_execution_id TEXT PRIMARY KEY, reviewer_command_id TEXT NOT NULL,
    project_id TEXT NOT NULL, grant_id TEXT NOT NULL, task_id TEXT NOT NULL,
    payload TEXT NOT NULL, integrity_hash TEXT NOT NULL, created_at INTEGER NOT NULL
  )`)
  database.exec(`CREATE TABLE IF NOT EXISTS project_owner_rework_trials (
    executor_command_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, grant_id TEXT NOT NULL,
    source_round_id TEXT NOT NULL, prior_round_id TEXT NOT NULL, criterion TEXT NOT NULL, queued_at INTEGER NOT NULL,
    first_delivery INTEGER NOT NULL CHECK (first_delivery IN (0, 1)), UNIQUE (grant_id, criterion, first_delivery)
  )`)
  database.exec('CREATE INDEX IF NOT EXISTS owner_rework_trials_project ON project_owner_rework_trials(project_id)')
  database.exec(`CREATE TABLE IF NOT EXISTS project_owner_dispatch_controls (
    project_id TEXT NOT NULL, subject_key TEXT NOT NULL, paused INTEGER NOT NULL CHECK (paused IN (0,1)),
    revision INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (project_id, subject_key)
  )`)
  database.exec(`CREATE TABLE IF NOT EXISTS project_owner_dispatch_control_events (
    project_id TEXT NOT NULL, subject_key TEXT NOT NULL, grant_id TEXT NOT NULL, revision INTEGER NOT NULL,
    paused INTEGER NOT NULL CHECK (paused IN (0,1)), actor TEXT NOT NULL, created_at INTEGER NOT NULL,
    PRIMARY KEY (project_id, subject_key, revision)
  )`)
  database.exec('CREATE INDEX IF NOT EXISTS owner_quality_actions_reviewer ON project_owner_quality_actions(reviewer_command_id,created_at)')
  database.exec(`CREATE UNIQUE INDEX IF NOT EXISTS owner_quality_actions_effective
    ON project_owner_quality_actions(reviewer_command_id)
    WHERE json_extract(payload,'$.state') IN ('accepted','rework_authorized')`)
  database.exec(`CREATE TRIGGER IF NOT EXISTS owner_quality_actions_immutable_update
    BEFORE UPDATE ON project_owner_quality_actions BEGIN SELECT RAISE(ABORT, 'owner quality actions are immutable'); END`)
  database.exec(`CREATE TRIGGER IF NOT EXISTS owner_quality_actions_immutable_delete
    BEFORE DELETE ON project_owner_quality_actions BEGIN SELECT RAISE(ABORT, 'owner quality actions are immutable'); END`)
  database.exec('CREATE INDEX IF NOT EXISTS idx_owner_commands_project ON project_owner_execution_commands(project_id, grant_id)')
  database.exec('CREATE INDEX IF NOT EXISTS idx_owner_commands_state ON project_owner_execution_commands(project_id, state)')
  const ownerReviewTableSql = `CREATE TABLE IF NOT EXISTS project_owner_technical_reviews (
    reviewer_command_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, grant_id TEXT NOT NULL,
    task_id TEXT NOT NULL, step_link_id TEXT NOT NULL, rework_ordinal INTEGER NOT NULL CHECK (rework_ordinal >= 0),
    executor_command_id TEXT NOT NULL, executor_execution_id TEXT NOT NULL,
    reviewer_execution_id TEXT NOT NULL UNIQUE, source_hash TEXT NOT NULL,
    verdict TEXT NOT NULL CHECK (verdict IN ('approved', 'changes_requested', 'blocked')),
    validation_evidence_json TEXT NOT NULL DEFAULT '[]', validation_evidence_sha256 TEXT NOT NULL DEFAULT '4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945',
    response_json TEXT NOT NULL, response_sha256 TEXT NOT NULL CHECK (length(response_sha256) = 64),
    original_response_text TEXT, original_response_sha256 TEXT,
    created_at INTEGER NOT NULL CHECK (created_at >= 0)
  )`
  database.exec(ownerReviewTableSql)
  database.exec(`CREATE TABLE IF NOT EXISTS project_owner_counter_supplements (
    validation_id TEXT PRIMARY KEY, reviewer_command_id TEXT NOT NULL, created_at INTEGER NOT NULL,
    payload TEXT NOT NULL, integrity_hash TEXT NOT NULL
  )`)
  database.exec('CREATE INDEX IF NOT EXISTS idx_owner_counter_supplements_review ON project_owner_counter_supplements(reviewer_command_id, created_at)')
  database.exec(`CREATE TABLE IF NOT EXISTS project_owner_document_review_retries (
    previous_reviewer_id TEXT PRIMARY KEY, reviewer_id TEXT NOT NULL UNIQUE,
    grant_id TEXT NOT NULL, task_id TEXT NOT NULL, ordinal INTEGER NOT NULL,
    validation_id TEXT NOT NULL UNIQUE, payload TEXT NOT NULL, integrity_hash TEXT NOT NULL,
    UNIQUE(grant_id, task_id, ordinal)
  )`)
  const ownerReviewColumns = readColumnNames(database, 'project_owner_technical_reviews')
  if (!ownerReviewColumns.includes('validation_evidence_json')) database.exec("ALTER TABLE project_owner_technical_reviews ADD COLUMN validation_evidence_json TEXT NOT NULL DEFAULT '[]'")
  if (!ownerReviewColumns.includes('validation_evidence_sha256')) database.exec("ALTER TABLE project_owner_technical_reviews ADD COLUMN validation_evidence_sha256 TEXT NOT NULL DEFAULT '4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945'")
  if (!ownerReviewColumns.includes('original_response_text')) database.exec('ALTER TABLE project_owner_technical_reviews ADD COLUMN original_response_text TEXT')
  if (!ownerReviewColumns.includes('original_response_sha256')) database.exec('ALTER TABLE project_owner_technical_reviews ADD COLUMN original_response_sha256 TEXT')
  const ownerReviewSchema = database.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='project_owner_technical_reviews'").get() as { sql: string }
  if (/executor_command_id\s+TEXT\s+NOT\s+NULL\s+UNIQUE/i.test(ownerReviewSchema.sql)) {
    database.transaction(() => {
      database.exec('ALTER TABLE project_owner_technical_reviews RENAME TO project_owner_technical_reviews_before_retry')
      database.exec(ownerReviewTableSql)
      const columns = readColumnNames(database, 'project_owner_technical_reviews').join(',')
      database.exec(`INSERT INTO project_owner_technical_reviews (${columns}) SELECT ${columns} FROM project_owner_technical_reviews_before_retry`)
      database.exec('DROP TABLE project_owner_technical_reviews_before_retry')
    })()
  }
  database.exec('CREATE INDEX IF NOT EXISTS idx_owner_technical_reviews_executor ON project_owner_technical_reviews(executor_command_id)')
  database.exec(`CREATE TRIGGER IF NOT EXISTS project_owner_technical_reviews_guard_insert
    BEFORE INSERT ON project_owner_technical_reviews WHEN EXISTS (
      SELECT 1 FROM project_owner_technical_reviews prior
      WHERE prior.executor_command_id=NEW.executor_command_id AND NOT EXISTS (
        SELECT 1 FROM project_owner_document_review_retries retry
        WHERE retry.previous_reviewer_id=prior.reviewer_command_id AND retry.reviewer_id=NEW.reviewer_command_id
          AND retry.grant_id=NEW.grant_id AND retry.task_id=NEW.task_id AND retry.ordinal=NEW.rework_ordinal
          AND prior.project_id=NEW.project_id AND prior.grant_id=NEW.grant_id AND prior.task_id=NEW.task_id
          AND prior.rework_ordinal=NEW.rework_ordinal AND prior.executor_execution_id=NEW.executor_execution_id
          AND prior.verdict='blocked'
      )
    ) BEGIN SELECT RAISE(ABORT, 'owner technical review already exists for executor'); END`)
  database.exec('CREATE INDEX IF NOT EXISTS idx_owner_technical_reviews_task ON project_owner_technical_reviews(project_id, task_id, created_at)')
  database.exec(`CREATE TRIGGER IF NOT EXISTS project_owner_technical_reviews_immutable_update
    BEFORE UPDATE ON project_owner_technical_reviews BEGIN SELECT RAISE(ABORT, 'owner technical reviews are immutable'); END`)
  database.exec(`CREATE TRIGGER IF NOT EXISTS project_owner_technical_reviews_immutable_delete
    BEFORE DELETE ON project_owner_technical_reviews BEGIN SELECT RAISE(ABORT, 'owner technical reviews are immutable'); END`)
  database.exec(`CREATE TABLE IF NOT EXISTS project_owner_execution_stop_escalations (
    escalation_id TEXT PRIMARY KEY, execution_id TEXT NOT NULL UNIQUE, command_id TEXT NOT NULL,
    project_id TEXT NOT NULL, session_id TEXT NOT NULL, expected_generation INTEGER,
    requested_at INTEGER NOT NULL CHECK (requested_at >= 0), reason TEXT NOT NULL,
    resolved_at INTEGER, resolution TEXT, resolution_evidence TEXT
  )`)
  database.exec('CREATE INDEX IF NOT EXISTS idx_owner_stop_escalations_project ON project_owner_execution_stop_escalations(project_id)')
  database.exec(`CREATE TABLE IF NOT EXISTS project_owner_execution_start_attempts (
    execution_id TEXT PRIMARY KEY, command_id TEXT NOT NULL UNIQUE, project_id TEXT NOT NULL,
    session_id TEXT NOT NULL, claimed_at INTEGER NOT NULL, handoff_intent_at INTEGER
  )`)
  database.exec(`CREATE TABLE IF NOT EXISTS project_owner_execution_start_receipts (
    execution_id TEXT PRIMARY KEY, command_id TEXT NOT NULL UNIQUE, project_id TEXT NOT NULL,
    session_id TEXT NOT NULL, runner_name TEXT NOT NULL, process_id INTEGER,
    started_at INTEGER NOT NULL CHECK (started_at >= 0), received_at INTEGER NOT NULL CHECK (received_at >= started_at)
  )`)
  database.exec(`CREATE TABLE IF NOT EXISTS project_owner_execution_command_links (
    command_id TEXT NOT NULL, project_id TEXT NOT NULL, execution_id TEXT NOT NULL,
    revalidation_revision INTEGER NOT NULL, created_at INTEGER NOT NULL,
    upstream_handoff_version INTEGER NOT NULL DEFAULT 1 CHECK (upstream_handoff_version IN (1, 2)),
    upstream_validation_handoff INTEGER NOT NULL DEFAULT 0 CHECK (upstream_validation_handoff IN (0, 1)),
    PRIMARY KEY (command_id, execution_id)
  )`)
  if (!readColumnNames(database, 'project_owner_execution_command_links').includes('upstream_handoff_version')) {
    database.exec('ALTER TABLE project_owner_execution_command_links ADD COLUMN upstream_handoff_version INTEGER NOT NULL DEFAULT 1 CHECK (upstream_handoff_version IN (1, 2))')
  }
  if (!readColumnNames(database, 'project_owner_execution_command_links').includes('upstream_validation_handoff')) {
    database.exec('ALTER TABLE project_owner_execution_command_links ADD COLUMN upstream_validation_handoff INTEGER NOT NULL DEFAULT 0 CHECK (upstream_validation_handoff IN (0, 1))')
  }
  database.exec(`CREATE TABLE IF NOT EXISTS project_owner_execution_request_reservations (
    request_id TEXT PRIMARY KEY, command_id TEXT NOT NULL, execution_id TEXT NOT NULL, session_id TEXT NOT NULL,
    request_evidence_id TEXT NOT NULL, price_evidence_id TEXT NOT NULL,
    reserved_cost_micros INTEGER NOT NULL CHECK (reserved_cost_micros > 0),
    settled_cost_micros INTEGER CHECK (settled_cost_micros IS NULL OR settled_cost_micros >= 0),
    state TEXT NOT NULL CHECK (state IN ('reserved', 'needs_reconcile', 'settled')
      AND (state != 'settled' OR settled_cost_micros IS NOT NULL)),
    created_at INTEGER NOT NULL
  )`)
  database.exec('CREATE INDEX IF NOT EXISTS idx_owner_request_reservations_command ON project_owner_execution_request_reservations(command_id)')
  database.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_owner_request_reservations_body ON project_owner_execution_request_reservations(execution_id, request_evidence_id)')
  database.exec(`CREATE TABLE IF NOT EXISTS project_owner_late_completion_reconciliations (
    command_id TEXT PRIMARY KEY, execution_id TEXT NOT NULL UNIQUE, project_id TEXT NOT NULL, grant_id TEXT NOT NULL,
    payload TEXT NOT NULL, integrity_hash TEXT NOT NULL CHECK(length(integrity_hash)=64), created_at INTEGER NOT NULL
  )`)
  database.exec(`CREATE TRIGGER IF NOT EXISTS project_owner_late_completion_reconciliations_immutable
    BEFORE UPDATE ON project_owner_late_completion_reconciliations
    BEGIN SELECT RAISE(ABORT, 'Owner late completion reconciliation is immutable'); END`)
  database.exec(`CREATE TRIGGER IF NOT EXISTS project_owner_late_completion_reconciliations_no_delete
    BEFORE DELETE ON project_owner_late_completion_reconciliations
    BEGIN SELECT RAISE(ABORT, 'Owner late completion reconciliation is immutable'); END`)
  database.exec(`CREATE TABLE IF NOT EXISTS project_owner_late_completion_resumptions (
    command_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, grant_id TEXT NOT NULL,
    payload TEXT NOT NULL, integrity_hash TEXT NOT NULL CHECK(length(integrity_hash)=64), created_at INTEGER NOT NULL
  )`)
  database.exec(`CREATE TRIGGER IF NOT EXISTS project_owner_late_completion_resumptions_immutable
    BEFORE UPDATE ON project_owner_late_completion_resumptions
    BEGIN SELECT RAISE(ABORT, 'Owner late completion resumption is immutable'); END`)
  database.exec(`CREATE TRIGGER IF NOT EXISTS project_owner_late_completion_resumptions_no_delete
    BEFORE DELETE ON project_owner_late_completion_resumptions
    BEGIN SELECT RAISE(ABORT, 'Owner late completion resumption is immutable'); END`)
  database.exec(`CREATE TABLE IF NOT EXISTS project_owner_execution_preflight_rejections (
    execution_id TEXT PRIMARY KEY, command_id TEXT NOT NULL UNIQUE, project_id TEXT NOT NULL, grant_id TEXT NOT NULL,
    channel_id TEXT NOT NULL, model_id TEXT NOT NULL, provider_type TEXT NOT NULL, provider_protocol TEXT NOT NULL,
    price_evidence_id TEXT NOT NULL, reason_code TEXT NOT NULL CHECK (reason_code = 'reviewed_price_evidence_mismatch'),
    error_sha256 TEXT NOT NULL CHECK (length(error_sha256) = 64), created_at INTEGER NOT NULL CHECK (created_at >= 0)
  )`)
  database.exec(`CREATE TRIGGER IF NOT EXISTS project_owner_preflight_rejections_immutable
    BEFORE UPDATE ON project_owner_execution_preflight_rejections
    BEGIN SELECT RAISE(ABORT, 'Owner preflight rejection is immutable'); END`)
  database.exec(`CREATE TRIGGER IF NOT EXISTS project_owner_preflight_rejections_no_delete
    BEFORE DELETE ON project_owner_execution_preflight_rejections
    BEGIN SELECT RAISE(ABORT, 'Owner preflight rejection is immutable'); END`)
  database.exec(`CREATE TABLE IF NOT EXISTS project_owner_execution_preflight_reconciliations (
    reconciliation_id TEXT PRIMARY KEY, command_id TEXT NOT NULL UNIQUE, execution_id TEXT NOT NULL UNIQUE,
    project_id TEXT NOT NULL, grant_id TEXT NOT NULL, channel_id TEXT NOT NULL, model_id TEXT NOT NULL,
    evidence_kind TEXT NOT NULL CHECK (evidence_kind IN ('typed_preflight', 'legacy_operator_attested')),
    reason_code TEXT NOT NULL, error_sha256 TEXT NOT NULL CHECK (length(error_sha256) = 64),
    request_reservation_count INTEGER NOT NULL CHECK (request_reservation_count = 0),
    provider_console_checked_no_usage INTEGER NOT NULL CHECK (provider_console_checked_no_usage = 1),
    pre_reconciliation_usage_marker TEXT NOT NULL DEFAULT 'none' CHECK (pre_reconciliation_usage_marker IN ('none', 'runtime_unknown')),
    pre_reconciliation_usage_evidence_sha256 TEXT CHECK (pre_reconciliation_usage_evidence_sha256 IS NULL OR length(pre_reconciliation_usage_evidence_sha256) = 64),
    pre_reconciliation_usage_record_key_sha256 TEXT CHECK (pre_reconciliation_usage_record_key_sha256 IS NULL OR length(pre_reconciliation_usage_record_key_sha256) = 64),
    reserved_cost_micros INTEGER NOT NULL CHECK (reserved_cost_micros > 0),
    confirmed_fingerprint TEXT NOT NULL, actor TEXT NOT NULL CHECK (actor = 'local-user'), created_at INTEGER NOT NULL CHECK (created_at >= 0)
  )`)
  const reconciliationColumns = readColumnNames(database, 'project_owner_execution_preflight_reconciliations')
  if (!reconciliationColumns.includes('pre_reconciliation_usage_marker')) database.exec("ALTER TABLE project_owner_execution_preflight_reconciliations ADD COLUMN pre_reconciliation_usage_marker TEXT NOT NULL DEFAULT 'none' CHECK (pre_reconciliation_usage_marker IN ('none', 'runtime_unknown'))")
  if (!reconciliationColumns.includes('pre_reconciliation_usage_evidence_sha256')) database.exec('ALTER TABLE project_owner_execution_preflight_reconciliations ADD COLUMN pre_reconciliation_usage_evidence_sha256 TEXT')
  if (!reconciliationColumns.includes('pre_reconciliation_usage_record_key_sha256')) database.exec('ALTER TABLE project_owner_execution_preflight_reconciliations ADD COLUMN pre_reconciliation_usage_record_key_sha256 TEXT')
  database.exec(`CREATE TRIGGER IF NOT EXISTS project_owner_preflight_reconciliations_immutable
    BEFORE UPDATE ON project_owner_execution_preflight_reconciliations
    BEGIN SELECT RAISE(ABORT, 'Owner preflight reconciliation is immutable'); END`)
  database.exec(`CREATE TRIGGER IF NOT EXISTS project_owner_preflight_reconciliations_no_delete
    BEFORE DELETE ON project_owner_execution_preflight_reconciliations
    BEGIN SELECT RAISE(ABORT, 'Owner preflight reconciliation is immutable'); END`)
  if (!readColumnNames(database, 'agent_executions').includes('owner_command_id')) {
    database.exec('ALTER TABLE agent_executions ADD COLUMN owner_command_id TEXT')
  }
  // grant_decisions表：逐步重建扩展CHECK（revoke → +reconcile → +renew），数据保留；新库直接建最新CHECK。
  const ownerDecisionsSql = database.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='project_owner_execution_grant_decisions'").get() as { sql: string } | undefined
  const createOwnerDecisions = (name: string) => `CREATE TABLE ${name} (
    grant_id TEXT NOT NULL, project_id TEXT NOT NULL,
    action TEXT NOT NULL CHECK (action IN ('revoke', 'reconcile', 'renew')), fingerprint TEXT NOT NULL,
    impact TEXT NOT NULL, actor TEXT NOT NULL, created_at INTEGER NOT NULL,
    PRIMARY KEY (grant_id, created_at, action)
  )`
  if (!ownerDecisionsSql) {
    database.exec(`CREATE TABLE IF NOT EXISTS project_owner_execution_grant_decisions (
      grant_id TEXT NOT NULL, project_id TEXT NOT NULL,
      action TEXT NOT NULL CHECK (action IN ('revoke', 'reconcile', 'renew')), fingerprint TEXT NOT NULL,
      impact TEXT NOT NULL, actor TEXT NOT NULL, created_at INTEGER NOT NULL,
      PRIMARY KEY (grant_id, created_at, action)
    )`)
  } else if (!ownerDecisionsSql.sql.includes(`'renew'`)) {
    // 老库CHECK不含renew：复制重建（保留全部既有revoke/reconcile决定）。
    database.exec(createOwnerDecisions('project_owner_execution_grant_decisions_next'))
    database.exec(`INSERT INTO project_owner_execution_grant_decisions_next SELECT grant_id, project_id, action, fingerprint, impact, actor, created_at FROM project_owner_execution_grant_decisions`)
    database.exec(`DROP TABLE project_owner_execution_grant_decisions`)
    database.exec(`ALTER TABLE project_owner_execution_grant_decisions_next RENAME TO project_owner_execution_grant_decisions`)
  }
  // 可重建的Owner项目状态投影：只保存状态向量的摘要，用于判断是否出现需要Owner判断的变化。
  database.exec(`CREATE TABLE IF NOT EXISTS project_owner_state_projections (
    project_id TEXT PRIMARY KEY, state_hash TEXT NOT NULL, vector_json TEXT NOT NULL,
    dirty_domains_json TEXT NOT NULL, last_reconciled_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  )`)
  // 管理循环失败退避持久化：重启后沿用次数与截止，避免"重启即清空"导致高频重试。
  database.exec(`CREATE TABLE IF NOT EXISTS project_owner_management_failures (
    project_id TEXT PRIMARY KEY, failure_key TEXT NOT NULL, attempt_count INTEGER NOT NULL,
    retry_until INTEGER NOT NULL, notified INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL
  )`)
  database.exec(`CREATE TABLE IF NOT EXISTS project_owner_execution_revalidations (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL, task_id TEXT, revision INTEGER NOT NULL,
    request_id TEXT NOT NULL, payload TEXT NOT NULL, integrity_hash TEXT NOT NULL,
    UNIQUE(project_id, revision), UNIQUE(project_id, request_id)
  )`)
  database.exec(`CREATE TABLE IF NOT EXISTS project_owner_task_materializations (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL, subject_key TEXT NOT NULL,
    target_task_id TEXT, revision INTEGER NOT NULL, request_id TEXT NOT NULL,
    input_hash TEXT NOT NULL, payload TEXT NOT NULL, integrity_hash TEXT NOT NULL,
    UNIQUE(project_id, revision), UNIQUE(project_id, request_id)
  )`)
  database.exec(`CREATE TABLE IF NOT EXISTS project_owner_task_step_links (
    id TEXT PRIMARY KEY, materialization_id TEXT NOT NULL, project_id TEXT NOT NULL,
    subject_key TEXT NOT NULL, plan_fingerprint TEXT NOT NULL, step_key TEXT NOT NULL,
    task_id TEXT NOT NULL UNIQUE, payload TEXT NOT NULL, integrity_hash TEXT NOT NULL,
    UNIQUE(project_id, subject_key, plan_fingerprint, step_key)
  )`)
  database.exec(`CREATE TABLE IF NOT EXISTS project_owner_business_session_restrictions (
    session_id TEXT NOT NULL, execution_id TEXT NOT NULL, task_id TEXT NOT NULL,
    observed_at INTEGER NOT NULL, project_id TEXT, PRIMARY KEY(session_id, execution_id, task_id)
  )`)
  if (!readColumnNames(database, 'project_owner_business_session_restrictions').includes('project_id')) database.exec('ALTER TABLE project_owner_business_session_restrictions ADD COLUMN project_id TEXT')
  database.exec('CREATE INDEX IF NOT EXISTS idx_owner_business_restriction_task ON project_owner_business_session_restrictions(task_id)')
  database.exec('CREATE INDEX IF NOT EXISTS idx_owner_business_restriction_execution ON project_owner_business_session_restrictions(execution_id)')
  database.exec(`CREATE TABLE IF NOT EXISTS project_owner_execution_preparations (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL, task_id TEXT,
    revision INTEGER NOT NULL, request_id TEXT NOT NULL, payload TEXT NOT NULL,
    integrity_hash TEXT NOT NULL, UNIQUE(project_id, revision), UNIQUE(project_id, request_id)
  )`)
  database.exec(`CREATE TABLE IF NOT EXISTS project_owner_execution_terminal_evidence (
    command_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, execution_id TEXT NOT NULL,
    payload TEXT NOT NULL, integrity_hash TEXT NOT NULL, created_at INTEGER NOT NULL
  )`)
  database.exec('CREATE INDEX IF NOT EXISTS idx_owner_terminal_evidence_project ON project_owner_execution_terminal_evidence(project_id)')
  database.exec(`CREATE TABLE IF NOT EXISTS project_owner_execution_batch_supersessions (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL, previous_materialization_id TEXT NOT NULL,
    next_materialization_id TEXT NOT NULL, payload TEXT NOT NULL, integrity_hash TEXT NOT NULL, created_at INTEGER NOT NULL
  )`)
  database.exec('CREATE INDEX IF NOT EXISTS idx_owner_batch_supersessions_project ON project_owner_execution_batch_supersessions(project_id)')
  database.exec(`CREATE TABLE IF NOT EXISTS project_owner_execution_start_intents (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL, task_id TEXT, payload TEXT NOT NULL,
    integrity_hash TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('pending','completed')),
    grant_id TEXT, created_at INTEGER NOT NULL,
    recovery_status TEXT NOT NULL DEFAULT 'pending' CHECK(recovery_status IN ('pending','needs_attention'))
  )`)
  if (!readColumnNames(database, 'project_owner_execution_start_intents').includes('recovery_status'))
    database.exec("ALTER TABLE project_owner_execution_start_intents ADD COLUMN recovery_status TEXT NOT NULL DEFAULT 'pending' CHECK(recovery_status IN ('pending','needs_attention'))")
  database.exec(`CREATE TABLE IF NOT EXISTS project_owner_planning_admissions (
    link_id TEXT PRIMARY KEY, execution_id TEXT NOT NULL UNIQUE, session_id TEXT NOT NULL UNIQUE,
    request_hash TEXT NOT NULL, source_snapshot TEXT NOT NULL, admitted_at INTEGER NOT NULL CHECK (admitted_at > 0), integrity_hash TEXT
  )`)
  if (!readColumnNames(database, 'project_owner_planning_admissions').includes('integrity_hash')) database.exec('ALTER TABLE project_owner_planning_admissions ADD COLUMN integrity_hash TEXT')
  database.exec(`CREATE TABLE IF NOT EXISTS project_owner_planning_callback_evidence (
    id TEXT PRIMARY KEY, execution_id TEXT NOT NULL, payload TEXT NOT NULL
  )`)
  database.exec(`CREATE TABLE IF NOT EXISTS project_owner_planning_run_receipts (
    id TEXT PRIMARY KEY, execution_id TEXT NOT NULL, capture_hash TEXT NOT NULL, payload TEXT NOT NULL,
    UNIQUE(execution_id, capture_hash)
  )`)
  database.exec(`CREATE TABLE IF NOT EXISTS project_owner_planning_stop_requests (
    execution_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, requested_at INTEGER NOT NULL,
    CHECK (requested_at > 0)
  )`)
  database.exec(`CREATE TABLE IF NOT EXISTS project_owner_planning_run_outcomes (
    execution_id TEXT PRIMARY KEY, receipt_id TEXT NOT NULL, payload TEXT NOT NULL
  )`)
  database.exec(`CREATE TABLE IF NOT EXISTS project_owner_planning_run_recoveries (
    execution_id TEXT PRIMARY KEY, receipt_id TEXT NOT NULL, original_outcome_hash TEXT NOT NULL,
    payload TEXT NOT NULL, integrity_hash TEXT NOT NULL
  )`)
  if (!readColumnNames(database, 'controlled_task_preparations').includes('owner_planning_link_id')) {
    database.exec('ALTER TABLE controlled_task_preparations ADD COLUMN owner_planning_link_id TEXT')
  }
  if (!readColumnNames(database, 'controlled_task_preparations').includes('owner_management_delegation_id')) {
    database.exec('ALTER TABLE controlled_task_preparations ADD COLUMN owner_management_delegation_id TEXT')
  }
  if (!readColumnNames(database, 'controlled_task_preparations').includes('provider_admitted_at')) {
    database.exec('ALTER TABLE controlled_task_preparations ADD COLUMN provider_admitted_at INTEGER')
  }
  // P1：tasks 表新增 permission_requests 列（兼容旧库）
  const columns = readColumnNames(database, 'tasks')
  if (!columns.includes('controlled_preparation_id')) {
    database.exec('ALTER TABLE tasks ADD COLUMN controlled_preparation_id TEXT')
  }
  if (!columns.includes('permission_requests')) {
    database.exec(`ALTER TABLE tasks ADD COLUMN permission_requests TEXT NOT NULL DEFAULT '[]'`)
  }
  // PH2-⑤：tasks 表新增 created_by_user_id 列（兼容旧库）
  if (!columns.includes('created_by_user_id')) {
    database.exec(`ALTER TABLE tasks ADD COLUMN created_by_user_id TEXT`)
  }
  // PH2-③：tasks 表新增 workspace_id 列（AI 员工执行目标工作区）
  if (!columns.includes('workspace_id')) {
    database.exec(`ALTER TABLE tasks ADD COLUMN workspace_id TEXT`)
  }
  // 研发任务委派（M1）：tasks 表新增 development_scope 列（JSON 文本，兼容旧库）
  if (!columns.includes('development_scope')) {
    database.exec(`ALTER TABLE tasks ADD COLUMN development_scope TEXT`)
  }
  // 研发确认应用（M3）：应用操作记录（崩溃恢复与幂等依据）
  database.exec(`
    CREATE TABLE IF NOT EXISTS development_apply_operations (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL,
      delivery_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      execution_id TEXT NOT NULL,
      snapshot_id TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      repo_root TEXT NOT NULL,
      branch TEXT NOT NULL,
      base_commit TEXT NOT NULL,
      files TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      applied_at INTEGER,
      rejected_at INTEGER,
      rejected_by TEXT,
      rejection_reason TEXT,
      error TEXT
    )
  `)
  const applyColumns = readColumnNames(database, 'development_apply_operations')
  if (!applyColumns.includes('rejected_at')) database.exec('ALTER TABLE development_apply_operations ADD COLUMN rejected_at INTEGER')
  if (!applyColumns.includes('rejected_by')) database.exec('ALTER TABLE development_apply_operations ADD COLUMN rejected_by TEXT')
  if (!applyColumns.includes('rejection_reason')) database.exec('ALTER TABLE development_apply_operations ADD COLUMN rejection_reason TEXT')
  // Owner敏感动作审批：只存动作指纹与裁决，不保存可能含正文/凭据的工具参数。
  database.exec(`
    CREATE TABLE IF NOT EXISTS project_owner_action_approvals (
      request_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      command_id TEXT NOT NULL,
      execution_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      tool_name TEXT NOT NULL,
      action_fingerprint TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('pending', 'allowed', 'denied', 'invalidated')),
      requested_at INTEGER NOT NULL,
      decided_at INTEGER,
      decided_by TEXT,
      decision_reason TEXT
    )
  `)
  database.transaction(() => {
    if (!readColumnNames(database, 'project_owner_action_approvals').includes('consumed_at')) {
      database.exec('ALTER TABLE project_owner_action_approvals ADD COLUMN consumed_at INTEGER')
      // 旧版无法区分已执行与未执行的批准；不把历史批准恢复为可重放的执行权。
      database.exec("UPDATE project_owner_action_approvals SET consumed_at = COALESCE(decided_at, requested_at) WHERE status = 'allowed'")
    }
    if (!readColumnNames(database, 'project_owner_action_approvals').includes('consumption_kind')) {
      database.exec('ALTER TABLE project_owner_action_approvals ADD COLUMN consumption_kind TEXT')
      database.exec("UPDATE project_owner_action_approvals SET consumption_kind = 'legacy_unknown' WHERE consumed_at IS NOT NULL")
    }
  })()
  // 员工岗位模板 ID 只记录显式选择；旧档案不从角色文本反推。
  const empColumns = readColumnNames(database, 'agent_employees')
  if (!empColumns.includes('role_template_id')) database.exec('ALTER TABLE agent_employees ADD COLUMN role_template_id TEXT')
  // P3：agent_employees 表新增 workflow_id 列（兼容旧库）
  if (!empColumns.includes('workflow_id')) {
    database.exec(`ALTER TABLE agent_employees ADD COLUMN workflow_id TEXT`)
  }
  // 工作区集合兼容既有单工作区配置；读取时仍返回 workspace_id 作为首选项。
  if (!empColumns.includes('workspace_ids')) {
    database.exec("ALTER TABLE agent_employees ADD COLUMN workspace_ids TEXT NOT NULL DEFAULT '[]'")
    database.exec("UPDATE agent_employees SET workspace_ids = json_array(workspace_id) WHERE workspace_id IS NOT NULL AND workspace_id <> ''")
  }
  // 研发员工采用显式配置，旧档案保持普通员工语义。
  if (!empColumns.includes('execution_profile')) database.exec("ALTER TABLE agent_employees ADD COLUMN execution_profile TEXT NOT NULL DEFAULT 'general'")
  if (!empColumns.includes('permission_mode')) database.exec("ALTER TABLE agent_employees ADD COLUMN permission_mode TEXT NOT NULL DEFAULT 'safe'")
  // P3：agent_executions 表新增 executor 列（兼容旧库）
  const execColumns = readColumnNames(database, 'agent_executions')
  if (!execColumns.includes('executor')) {
    database.exec(`ALTER TABLE agent_executions ADD COLUMN executor TEXT NOT NULL DEFAULT 'headless'`)
  }
  if (!execColumns.includes('capability_version_ids')) database.exec("ALTER TABLE agent_executions ADD COLUMN capability_version_ids TEXT NOT NULL DEFAULT '[]'")
  if (!execColumns.includes('capability_content_hash')) database.exec('ALTER TABLE agent_executions ADD COLUMN capability_content_hash TEXT')
  if (!execColumns.includes('development_standard_id')) database.exec('ALTER TABLE agent_executions ADD COLUMN development_standard_id TEXT')
  if (!execColumns.includes('development_standard_version')) database.exec('ALTER TABLE agent_executions ADD COLUMN development_standard_version TEXT')
  if (!execColumns.includes('development_standard_hash')) database.exec('ALTER TABLE agent_executions ADD COLUMN development_standard_hash TEXT')
  if (!execColumns.includes('pilot_command_id')) database.exec('ALTER TABLE agent_executions ADD COLUMN pilot_command_id TEXT')
  // 活动 Pilot grant 必须保存用户确认的冻结指纹；旧测试/历史行保持 NULL，不能用于新受控命令。
  const pilotGrantColumns = readColumnNames(database, 'pilot_runtime_grants')
  if (!pilotGrantColumns.includes('approval_fingerprint')) {
    database.exec('ALTER TABLE pilot_runtime_grants ADD COLUMN approval_fingerprint TEXT')
  }
  // Pilot 费用结算必须保存与执行/session/渠道/模型绑定的用量证据；旧结算行保持 NULL，恢复时进入人工对账。
  const pilotCommandColumns = readColumnNames(database, 'pilot_commands')
  if (!pilotCommandColumns.includes('usage_evidence')) {
    database.exec('ALTER TABLE pilot_commands ADD COLUMN usage_evidence TEXT')
  }
  if (!pilotCommandColumns.includes('usage_record_key')) {
    database.exec('ALTER TABLE pilot_commands ADD COLUMN usage_record_key TEXT')
  }
  database.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_pilot_commands_usage_record
    ON pilot_commands(usage_record_key) WHERE usage_record_key IS NOT NULL`)
  // 请求子预留属于命令预留内部，不重复计入 grant；旧库只补表，不回填历史未知请求。
  database.exec(`CREATE TABLE IF NOT EXISTS pilot_request_reservations (
    request_id TEXT PRIMARY KEY,
    command_id TEXT NOT NULL,
    execution_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    request_evidence_id TEXT NOT NULL,
    price_evidence_id TEXT NOT NULL,
    reserved_cost_micros INTEGER NOT NULL CHECK (reserved_cost_micros > 0),
    settled_cost_micros INTEGER CHECK (settled_cost_micros IS NULL OR settled_cost_micros >= 0),
    state TEXT NOT NULL CHECK (state IN ('reserved', 'needs_reconcile', 'settled')
      AND (state != 'settled' OR settled_cost_micros IS NOT NULL)),
    created_at INTEGER NOT NULL
  )`)
  database.exec('CREATE INDEX IF NOT EXISTS idx_pilot_request_reservations_command ON pilot_request_reservations(command_id)')
  database.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_pilot_request_reservations_body
    ON pilot_request_reservations(execution_id, request_evidence_id)`)
  // 旧库表无 settled 列且 CHECK 不含 settled 状态：重建迁移，逐行保留原 reserved/needs_reconcile 占额。
  const requestReservationColumns = readColumnNames(database, 'pilot_request_reservations')
  if (requestReservationColumns.length > 0 && !requestReservationColumns.includes('settled_cost_micros')) {
    database.exec(`CREATE TABLE pilot_request_reservations_rebuild (
      request_id TEXT PRIMARY KEY,
      command_id TEXT NOT NULL,
      execution_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      request_evidence_id TEXT NOT NULL,
      price_evidence_id TEXT NOT NULL,
      reserved_cost_micros INTEGER NOT NULL CHECK (reserved_cost_micros > 0),
      settled_cost_micros INTEGER CHECK (settled_cost_micros IS NULL OR settled_cost_micros >= 0),
      state TEXT NOT NULL CHECK (state IN ('reserved', 'needs_reconcile', 'settled')
        AND (state != 'settled' OR settled_cost_micros IS NOT NULL)),
      created_at INTEGER NOT NULL
    );
    INSERT INTO pilot_request_reservations_rebuild
      (request_id, command_id, execution_id, session_id, request_evidence_id, price_evidence_id,
       reserved_cost_micros, settled_cost_micros, state, created_at)
      SELECT request_id, command_id, execution_id, session_id, request_evidence_id, price_evidence_id,
       reserved_cost_micros, NULL, state, created_at FROM pilot_request_reservations;
    DROP TABLE pilot_request_reservations;
    ALTER TABLE pilot_request_reservations_rebuild RENAME TO pilot_request_reservations;`)
    database.exec('CREATE INDEX IF NOT EXISTS idx_pilot_request_reservations_command ON pilot_request_reservations(command_id)')
    database.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_pilot_request_reservations_body
      ON pilot_request_reservations(execution_id, request_evidence_id)`)
  }
  if (!readColumnNames(database, 'pilot_request_reservations').includes('observed_cost_micros')) {
    // 超额不是已结算费用。以十进制文本保留超过 JS 安全整数的上游计量。
    database.exec('ALTER TABLE pilot_request_reservations ADD COLUMN observed_cost_micros TEXT')
  }
  // Runtime 终态原文单独追加保存；旧库补表后仍不能据历史 token 统计反推费用。
  database.exec(`CREATE TABLE IF NOT EXISTS pilot_runtime_usage_receipts (
    id TEXT PRIMARY KEY,
    execution_id TEXT NOT NULL UNIQUE,
    project_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    model_id TEXT NOT NULL,
    runtime_source TEXT NOT NULL,
    raw_payload TEXT NOT NULL,
    payload_hash TEXT NOT NULL,
    input_tokens INTEGER NOT NULL CHECK (input_tokens >= 0),
    output_tokens INTEGER NOT NULL CHECK (output_tokens >= 0),
    cost_micros INTEGER CHECK (cost_micros >= 0),
    captured_at INTEGER NOT NULL
  )`)
  database.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_pilot_runtime_usage_payload
    ON pilot_runtime_usage_receipts(payload_hash, execution_id)`)
  database.exec(`CREATE TRIGGER IF NOT EXISTS pilot_runtime_usage_receipts_immutable
    BEFORE UPDATE ON pilot_runtime_usage_receipts
    BEGIN SELECT RAISE(ABORT, 'Pilot Runtime usage receipt is immutable'); END`)
  // 旧库补启动交接记录表；不回填历史 running，未知边界仍按未知处理。
  database.exec(`CREATE TABLE IF NOT EXISTS pilot_runtime_start_attempts (
    execution_id TEXT PRIMARY KEY,
    command_id TEXT NOT NULL UNIQUE,
    project_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    claimed_at INTEGER NOT NULL,
    handoff_intent_at INTEGER
  )`)
  database.exec(`CREATE TRIGGER IF NOT EXISTS pilot_runtime_start_attempts_guard
    BEFORE UPDATE ON pilot_runtime_start_attempts
    WHEN OLD.execution_id != NEW.execution_id OR OLD.command_id != NEW.command_id
      OR OLD.project_id != NEW.project_id OR OLD.session_id != NEW.session_id
      OR OLD.claimed_at != NEW.claimed_at OR OLD.handoff_intent_at IS NOT NULL
      OR NEW.handoff_intent_at IS NULL OR NEW.handoff_intent_at < OLD.claimed_at
    BEGIN SELECT RAISE(ABORT, 'Pilot Runtime start attempt is immutable'); END`)
  // 实际开始回执：runner 确认 Runtime 已产出首个活动后写入；旧库不回填，启动事实仍按未知处理。
  database.exec(`CREATE TABLE IF NOT EXISTS pilot_runtime_start_receipts (
    execution_id TEXT PRIMARY KEY,
    command_id TEXT NOT NULL UNIQUE,
    project_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    runner_name TEXT NOT NULL,
    process_id INTEGER,
    started_at INTEGER NOT NULL CHECK (started_at >= 0),
    received_at INTEGER NOT NULL CHECK (received_at >= started_at)
  )`)
  database.exec(`CREATE TRIGGER IF NOT EXISTS pilot_runtime_start_receipts_immutable
    BEFORE UPDATE ON pilot_runtime_start_receipts
    BEGIN SELECT RAISE(ABORT, 'Pilot Runtime start receipt is immutable'); END`)
  // 停止请求未核验升级：保留预算并记录待人工对账；终态到达后消解。
  database.exec(`CREATE TABLE IF NOT EXISTS pilot_stop_escalations (
    escalation_id TEXT PRIMARY KEY,
    execution_id TEXT NOT NULL UNIQUE,
    command_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    expected_generation INTEGER,
    requested_at INTEGER NOT NULL CHECK (requested_at >= 0),
    reason TEXT NOT NULL,
    resolved_at INTEGER,
    resolution TEXT,
    resolution_evidence TEXT
  )`)
  database.exec(`CREATE INDEX IF NOT EXISTS idx_pilot_stop_escalations_project ON pilot_stop_escalations(project_id)`)
  // 旧库补建授权暂停时逐项待停止记录；历史决策不回填请求状态，仍由原决策只读对账。
  database.exec(`CREATE TABLE IF NOT EXISTS pilot_grant_stop_requests (
    grant_id TEXT NOT NULL,
    execution_id TEXT NOT NULL UNIQUE,
    project_id TEXT NOT NULL,
    command_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('pending', 'accepted_unverified', 'unverified', 'stopper_reported')),
    requested_at INTEGER NOT NULL CHECK (requested_at >= 0),
    result_at INTEGER,
    PRIMARY KEY (grant_id, execution_id)
  )`)
  database.exec('CREATE INDEX IF NOT EXISTS idx_pilot_grant_stop_requests_project ON pilot_grant_stop_requests(project_id)')
  // 学习样本冻结产生时的执行工作区；旧数据保持 NULL，不能按员工当前默认工作区补造。
  const learningSampleColumns = readColumnNames(database, 'agent_employee_learning_samples')
  if (!learningSampleColumns.includes('workspace_id')) database.exec('ALTER TABLE agent_employee_learning_samples ADD COLUMN workspace_id TEXT')
  database.exec('CREATE INDEX IF NOT EXISTS idx_agent_learning_scope ON agent_employee_learning_samples(agent_id, workspace_id, privacy_status)')
  // PH1-A：user_mappings 表新增 feishu_union_id 列（兼容旧库）
  const umCols = readColumnNames(database, 'user_mappings')
  if (!umCols.includes('feishu_union_id')) {
    database.exec(`ALTER TABLE user_mappings ADD COLUMN feishu_union_id TEXT`)
  }

  // 任务排序（Phase 2）：sort_order 为 REAL，列内升序即展示顺序；
  // 回填 -created_at 保持历史"最新在前"的展示顺序不变
  if (!columns.includes('sort_order')) {
    database.exec(`ALTER TABLE tasks ADD COLUMN sort_order REAL NOT NULL DEFAULT 0`)
    database.exec(`UPDATE tasks SET sort_order = -created_at WHERE sort_order = 0`)
  }
  // listTasks/reorderTask 均按 (project_id, status) 过滤 + sort_order 排序，覆盖索引
  database.exec(`CREATE INDEX IF NOT EXISTS idx_tasks_project_sort ON tasks(project_id, sort_order)`)

  // 项目列表手动拖拽排序：sort_order 为 REAL，升序即展示顺序；
  // 回填 -created_at 保持历史"最新在前"的默认顺序不变
  const projectColumns = readColumnNames(database, 'projects')
  if (!projectColumns.includes('archived_at')) {
    database.exec(`ALTER TABLE projects ADD COLUMN archived_at INTEGER`)
  }
  if (!projectColumns.includes('sort_order')) {
    database.exec(`ALTER TABLE projects ADD COLUMN sort_order REAL NOT NULL DEFAULT 0`)
    database.exec(`UPDATE projects SET sort_order = -created_at WHERE sort_order = 0`)
  }
  // AI 员工执行 token 配额（可选，NULL = 不限）
  if (!columns.includes('token_budget')) {
    database.exec(`ALTER TABLE tasks ADD COLUMN token_budget INTEGER`)
  }

  // 负责人身份统一（member 化）：tasks 表新增 assignee_member_id / created_by_member_id（兼容旧库）
  if (!columns.includes('assignee_member_id')) {
    database.exec(`ALTER TABLE tasks ADD COLUMN assignee_member_id TEXT`)
  }
  if (!columns.includes('created_by_member_id')) {
    database.exec(`ALTER TABLE tasks ADD COLUMN created_by_member_id TEXT`)
  }
  database.exec(`CREATE INDEX IF NOT EXISTS idx_tasks_assignee_member ON tasks(assignee_member_id)`)

  // State 分组状态模型（借鉴 Plane）：每项目一组可自定义状态，预置六态沿用旧字符串 id
  database.exec(`
    CREATE TABLE IF NOT EXISTS task_statuses (
      project_id TEXT NOT NULL,
      id TEXT NOT NULL,
      name TEXT NOT NULL,
      state_group TEXT NOT NULL CHECK (state_group IN ('backlog','unstarted','started','completed','cancelled','triage')),
      position INTEGER NOT NULL DEFAULT 0,
      color TEXT,
      wip_limit INTEGER,
      is_builtin INTEGER NOT NULL DEFAULT 0,
      is_default INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (project_id, id)
    );
    CREATE INDEX IF NOT EXISTS idx_task_statuses_project ON task_statuses(project_id);

    CREATE TABLE IF NOT EXISTS project_workspace_bindings (
      project_id TEXT NOT NULL,
      workspace_id TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (project_id, workspace_id)
    );
    CREATE INDEX IF NOT EXISTS idx_pwb_workspace ON project_workspace_bindings(workspace_id);
    CREATE TABLE IF NOT EXISTS project_history_work (
      project_id TEXT NOT NULL,
      workspace_id TEXT NOT NULL,
      payload TEXT NOT NULL,
      PRIMARY KEY (project_id, workspace_id)
    );
    CREATE TABLE IF NOT EXISTS project_owner_work_watch (
      project_id TEXT PRIMARY KEY,
      enabled INTEGER NOT NULL,
      revision INTEGER NOT NULL,
      next_at INTEGER NOT NULL,
      last_success_at INTEGER,
      receipt TEXT,
      last_gap TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_owner_work_watch_due ON project_owner_work_watch(next_at) WHERE enabled = 1;
    CREATE TABLE IF NOT EXISTS project_owner_watch_marks (
      project_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('viewed','milestone')),
      id TEXT NOT NULL,
      label TEXT,
      saved_at INTEGER NOT NULL,
      basis TEXT NOT NULL,
      PRIMARY KEY (project_id, kind, id)
    );
    CREATE TABLE IF NOT EXISTS project_file_change_observations (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      workspace_id TEXT NOT NULL,
      policy_revision TEXT NOT NULL,
      observed_at INTEGER NOT NULL,
      payload TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS project_file_change_policy_scopes (
      project_id TEXT NOT NULL,
      workspace_id TEXT NOT NULL,
      revision TEXT NOT NULL,
      ignore_digest TEXT NOT NULL,
      PRIMARY KEY (project_id, workspace_id)
    );
    CREATE TABLE IF NOT EXISTS project_file_change_policies (
      project_id TEXT NOT NULL,
      workspace_id TEXT NOT NULL,
      revision TEXT NOT NULL,
      enabled_at INTEGER NOT NULL,
      PRIMARY KEY (project_id, workspace_id)
    );
    CREATE TABLE IF NOT EXISTS project_web_change_observations (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      run_id TEXT NOT NULL,
      judgment TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      payload TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_web_change_observations ON project_web_change_observations(project_id, created_at);
    CREATE TABLE IF NOT EXISTS project_web_observation_feedback (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      observation_id TEXT NOT NULL,
      verdict TEXT NOT NULL,
      snooze_until INTEGER,
      created_at INTEGER NOT NULL,
      payload TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_web_observation_feedback ON project_web_observation_feedback(project_id, created_at);
  `)
  // 存量项目补种预置六态（幂等）
  const projectRows = database.prepare('SELECT id FROM projects').all() as Array<{ id: string }>
  for (const row of projectRows) {
    seedTaskStatusesForProject(database, row.id)
  }

  // 存量任务负责人身份回填（幂等）
  backfillTaskMemberIds(database)
}

/**
 * 存量任务负责人身份回填（幂等）：assignee_user_id / created_by_user_id 归一化后
 * 匹配成员目录（plain_name），命中回填 member_id，未命中自动建 human 成员。
 * 只处理 member_id 为空的行；agent- 前缀（AI 员工）不迁移；同名多成员时保持 NULL
 * 留人工确认，不猜测合并。
 */
export function backfillTaskMemberIds(database: SqliteCompat): void {
  const taskRows = database.prepare(
    `SELECT id, assignee_user_id, assignee_display_name, created_by_user_id, assignee_member_id, created_by_member_id FROM tasks`,
  ).all() as Array<{
    id: string; assignee_user_id: string | null; assignee_display_name: string | null;
    created_by_user_id: string | null; assignee_member_id: string | null; created_by_member_id: string | null;
  }>
  const pending = taskRows.filter(
    (row) => (row.assignee_user_id && !row.assignee_member_id) || (row.created_by_user_id && !row.created_by_member_id),
  )
  if (pending.length === 0) return

  const memberRows = database.prepare('SELECT member_id, display_name, plain_name FROM members').all() as Array<{
    member_id: string; display_name: string; plain_name: string | null
  }>
  const byKey = new Map<string, string>()
  const ambiguous = new Set<string>()
  for (const row of memberRows) {
    const key = normalizePersonKey(row.plain_name ?? row.display_name)
    if (!key) continue
    if (byKey.has(key)) ambiguous.add(key)
    else byKey.set(key, row.member_id)
  }

  const ensureMember = (displayName: string): string | null => {
    const key = normalizePersonKey(displayName)
    if (!key || ambiguous.has(key)) return null
    const existing = byKey.get(key)
    if (existing) return existing
    const memberId = randomUUID()
    database.prepare(
      `INSERT INTO members (member_id, kind, display_name, plain_name, source, active, created_at) VALUES (?, 'human', ?, ?, 'manual', 1, ?)`,
    ).run(memberId, displayName, displayName.trim().toLowerCase(), now())
    byKey.set(key, memberId)
    return memberId
  }

  const update = () => database.prepare(`UPDATE tasks SET assignee_member_id = ?, created_by_member_id = ? WHERE id = ?`)
  let assigneeFilled = 0
  let creatorFilled = 0
  let skipped = 0
  for (const row of pending) {
    // AI 员工体系（agent-<id>）独立维护，不在本次 member 化范围
    const assigneeSource = row.assignee_user_id && !row.assignee_user_id.startsWith('agent-')
      ? (row.assignee_display_name ?? row.assignee_user_id)
      : null
    const creatorSource = row.created_by_user_id && !row.created_by_user_id.startsWith('agent-')
      ? (row.created_by_user_id.replace(/^paa-/, ''))
      : null
    const assigneeMemberId = assigneeSource ? ensureMember(assigneeSource) : null
    const creatorMemberId = creatorSource ? ensureMember(creatorSource) : null
    if (assigneeSource && !assigneeMemberId) skipped++
    if (creatorSource && !creatorMemberId) skipped++
    if (!assigneeMemberId && !creatorMemberId) continue
    // 每行单独 prepare（SqlJsCompat 的语句在 run 后释放，不能跨 run 复用）
    update().run(
      assigneeMemberId ?? row.assignee_member_id ?? null,
      creatorMemberId ?? row.created_by_member_id ?? null,
      row.id,
    )
    if (assigneeMemberId) assigneeFilled++
    if (creatorMemberId) creatorFilled++
  }
  console.log(`[项目存储] 负责人身份回填完成：assignee ${assigneeFilled} 条，creator ${creatorFilled} 条，同名消歧跳过 ${skipped} 条`)
}

/** 为项目写入预置状态种子（幂等：INSERT OR IGNORE） */
function seedTaskStatusesForProject(database: SqliteCompat, projectId: string): void {
  const timestamp = now()
  // sql.js 包装层每次 run 后即 free 语句，循环内必须逐次 prepare（与全仓惯用法一致）
  for (const item of builtinTaskStatusSeed()) {
    database.prepare(
      `INSERT OR IGNORE INTO task_statuses (project_id, id, name, state_group, position, is_builtin, is_default, created_at)
       VALUES (?, ?, ?, ?, ?, 1, ?, ?)`
    ).run(projectId, item.id, item.name, item.stateGroup, item.position, item.isDefault ? 1 : 0, timestamp)
  }
}

// ===== 行映射工具 =====

type ProjectRow = {
  id: string; title: string; description: string; status: string;
  archived_at: number | null;
  created_at: number; updated_at: number;
  /** 项目卡片手动排序（REAL，升序即展示顺序；未排序时为 -created_at，最新在前） */
  sort_order: number;
}

type TaskRow = {
  id: string; project_id: string; parent_id: string | null;
  title: string; description: string; status: string; priority: string;
  assignee_user_id: string | null; assignee_display_name: string | null;
  assignee_member_id: string | null;
  created_by_user_id: string | null; created_by_member_id: string | null;
  workspace_id: string | null;
  start_date: number | null; due_date: number | null; completed_at: number | null;
  completion_notes: string | null; risk_level: string | null; external_sync: string | null;
  permission_requests: string | null;
  token_budget: number | null;
  development_scope: string | null;
  owner_step_link_id: string | null;
  controlled_preparation_id: string | null;
  sort_order: number;
  created_at: number; updated_at: number;
}

type SubTaskRow = {
  id: string; task_id: string; title: string; status: string;
  assignee_user_id: string | null; assignee_display_name: string | null;
  start_date: number | null; due_date: number | null; completed_at: number | null;
  completion_notes: string | null; external_sync: string | null;
  created_at: number; updated_at: number;
}

function now(): number {
  return Date.now()
}

/** 截止日以本地日历日为准：跨过该日次日零点才算逾期。 */
function isDueDateOverdue(dueDate: number | undefined, timestamp: number): boolean {
  if (dueDate === undefined || !Number.isFinite(dueDate) || dueDate <= 0) return false
  const midnight = (value: number): number => {
    const date = new Date(value)
    date.setHours(0, 0, 0, 0)
    return date.getTime()
  }
  return midnight(dueDate) < midnight(timestamp)
}

function rowToProject(row: ProjectRow): Project {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    status: row.status as Project['status'],
    archivedAt: row.archived_at ?? undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.archived_at === null || row.archived_at === undefined ? {} : { archivedAt: row.archived_at }),
    sortOrder: row.sort_order,
  }
}

function rowToTask(row: TaskRow): Task {
  const assignee: TaskAssignee | undefined =
    row.assignee_user_id ? { userId: row.assignee_user_id, displayName: row.assignee_display_name ?? row.assignee_user_id } : undefined
  return {
    id: row.id,
    projectId: row.project_id,
    parentId: row.parent_id ?? undefined,
    title: row.title,
    description: row.description,
    status: row.status as Task['status'],
    priority: row.priority as Task['priority'],
    assignee,
    assigneeMemberId: row.assignee_member_id ?? undefined,
    startDate: row.start_date ?? undefined,
    dueDate: row.due_date ?? undefined,
    completedAt: row.completed_at ?? undefined,
    completionNotes: row.completion_notes ?? undefined,
    riskLevel: (row.risk_level as Task['riskLevel'] | undefined) ?? undefined,
    externalSync: row.external_sync ? JSON.parse(row.external_sync) : undefined,
    permissionRequests: parseJsonArray(row.permission_requests),
    developmentScope: row.development_scope ? JSON.parse(row.development_scope) as Task['developmentScope'] : undefined,
    ownerStepLinkId: row.owner_step_link_id ?? undefined,
    controlledPreparationId: row.controlled_preparation_id ?? undefined,
    createdByUserId: row.created_by_user_id ?? undefined,
    createdByMemberId: row.created_by_member_id ?? undefined,
    workspaceId: row.workspace_id ?? undefined,
    tokenBudget: row.token_budget ?? undefined,
    sortOrder: row.sort_order,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function rowToSubTask(row: SubTaskRow, projectId: string, taskId?: string): SubTask {
  const assignee: TaskAssignee | undefined =
    row.assignee_user_id ? { userId: row.assignee_user_id, displayName: row.assignee_display_name ?? row.assignee_user_id } : undefined
  return {
    entityType: 'subTask',
    id: row.id,
    taskId: taskId ?? row.task_id,
    projectId,
    title: row.title,
    status: row.status as Task['status'],
    assignee,
    startDate: row.start_date ?? undefined,
    dueDate: row.due_date ?? undefined,
    completedAt: row.completed_at ?? undefined,
    completionNotes: row.completion_notes ?? undefined,
    externalSync: row.external_sync ? JSON.parse(row.external_sync) : undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

// ===== 项目 CRUD =====

export function createProject(input: CreateProjectInput): Project {
  const database = getProjectDb()
  const id = randomUUID()
  const timestamp = now()
  database.prepare(
    `INSERT INTO projects (id, title, description, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`
  ).run(id, input.title, input.description ?? '', input.status ?? 'active', timestamp, timestamp)
  seedTaskStatusesForProject(database, id)
  const row = database.prepare(`SELECT * FROM projects WHERE id = ?`).get(id) as ProjectRow
  return rowToProject(row)
}

export function listProjects(includeArchived = true): Project[] {
  const database = getProjectDb()
  const rows = database.prepare(`SELECT * FROM projects ${includeArchived ? '' : 'WHERE archived_at IS NULL'} ORDER BY sort_order ASC, created_at DESC`).all() as ProjectRow[]
  return rows.map(rowToProject)
}

export function getProject(id: string): Project | null {
  const database = getProjectDb()
  const row = database.prepare(`SELECT * FROM projects WHERE id = ?`).get(id) as ProjectRow | undefined
  return row ? rowToProject(row) : null
}

export function updateProject(id: string, updates: Partial<Omit<Project, 'id' | 'createdAt'>>): Project | null {
  const database = getProjectDb()
  const existing = database.prepare(`SELECT * FROM projects WHERE id = ?`).get(id) as ProjectRow | undefined
  if (!existing) return null
  if (updates.archivedAt !== undefined && updates.archivedAt !== null
    && (!Number.isSafeInteger(updates.archivedAt) || updates.archivedAt <= 0)) throw new Error('项目归档时间必须是有效时间戳或null')
  const next: ProjectRow = {
    ...existing,
    title: updates.title ?? existing.title,
    description: updates.description ?? existing.description,
    status: updates.status ?? existing.status,
    archived_at: updates.archivedAt === undefined ? existing.archived_at : updates.archivedAt,
    updated_at: now(),
  }
  database.prepare(
    `UPDATE projects SET title = ?, description = ?, status = ?, archived_at = ?, updated_at = ? WHERE id = ?`
  ).run(next.title, next.description, next.status, next.archived_at, next.updated_at, id)
  return rowToProject(next)
}

/** 软归档项目，保留任务、历史和 Owner 记录。 */
export function archiveProject(id: string): Project | null {
  const database = getProjectDb()
  const project = getProject(id)
  if (!project) return null
  if (project.archivedAt) return project
  const archivedAt = now()
  database.transaction(() => {
    database.prepare('UPDATE projects SET archived_at = ?, updated_at = ? WHERE id = ? AND archived_at IS NULL').run(archivedAt, archivedAt, id)
    recordProjectActivity({ projectId: id, entityType: 'project', entityId: id, action: 'archived', summary: `归档项目「${project.title}」` })
  })()
  return getProject(id)
}

/** 取消软归档，不触碰项目任务。 */
export function restoreProject(id: string): Project | null {
  const database = getProjectDb()
  const project = getProject(id)
  if (!project) return null
  if (!project.archivedAt) return project
  const restoredAt = now()
  database.transaction(() => {
    database.prepare('UPDATE projects SET archived_at = NULL, updated_at = ? WHERE id = ? AND archived_at IS NOT NULL').run(restoredAt, id)
    recordProjectActivity({ projectId: id, entityType: 'project', entityId: id, action: 'restored', summary: `取消归档项目「${project.title}」` })
  })()
  return getProject(id)
}

/**
 * 项目列表手动排序：按调用方给出的 id 顺序整体重写 sort_order。
 *
 * 项目数量级远小于任务，不做中点法增量：整表事务内重写，任意两次拖拽之间
 * 的并发更新只会丢失排序（不会损坏其他字段），可接受。
 */
export function reorderProjects(orderedIds: string[]): boolean {
  const database = getProjectDb()
  const existing = new Set(
    (database.prepare(`SELECT id FROM projects WHERE archived_at IS NULL`).all() as Array<{ id: string }>).map((r) => r.id),
  )
  // 入参必须与库内项目一一对应，否则视为过期顺序，整体拒绝
  if (orderedIds.length !== existing.size || orderedIds.some((id) => !existing.has(id))) {
    return false
  }
  // 排序不是内容更新，不动 updated_at（避免污染"最近更新"语义）
  const tx = database.transaction(() => {
    orderedIds.forEach((id, index) => {
      // 间距留 1024，未来可做单条插入而无需重写全表；
      // 注意：sql.js 测试驱动的 prepare 语句单次使用后自释放，每次循环重新 prepare
      database.prepare(`UPDATE projects SET sort_order = ? WHERE id = ?`).run((index + 1) * 1024, id)
    })
  })
  tx()
  return true
}

/** 负向用途限制：任何Run/stop/callback证据保留时不可降级普通任务；不是发送许可。 */
export function hasOwnerPlanningExecutionEvidence(executionId: string): boolean {
  return ['project_owner_planning_admissions', 'project_owner_planning_stop_requests', 'project_owner_planning_callback_evidence', 'project_owner_planning_run_receipts', 'project_owner_planning_run_outcomes'].some(table => Boolean(getProjectDb().prepare(`SELECT execution_id FROM ${table} WHERE execution_id = ? LIMIT 1`).get(executionId)))
}
/** 残余用途只限制能力，不校验positive授权；空/坏marker同样不是legacy。 */
export function hasOwnerBusinessTaskEvidence(taskId: string): boolean {
  const database = getProjectDb(), visited = new Set<string>()
  let current: string | null = taskId
  while (current) {
    // 破损/循环祖先身份不能成为可执行legacy，限制只沿真实parent关系传播。
    if (visited.has(current) || visited.size >= 256) return true
    visited.add(current)
    if (database.prepare('SELECT id FROM tasks WHERE id=? AND owner_step_link_id IS NOT NULL').get(current)
      || database.prepare('SELECT task_id FROM project_owner_business_session_restrictions WHERE task_id=? LIMIT 1').get(current)
      || database.prepare('SELECT id FROM project_owner_task_step_links WHERE task_id=? LIMIT 1').get(current)
      || database.prepare('SELECT id FROM project_owner_task_materializations WHERE target_task_id=? LIMIT 1').get(current)
      || database.prepare(`SELECT h.id FROM project_owner_task_materializations h, json_each(CASE WHEN json_valid(h.payload) THEN h.payload ELSE '{}' END, '$.links') item WHERE json_extract(item.value,'$.taskId')=? LIMIT 1`).get(current)) return true
    const row = database.prepare('SELECT parent_id FROM tasks WHERE id=?').get(current) as { parent_id: string | null } | undefined
    current = row?.parent_id ?? null
  }
  return false
}
/** 单点豁免（R7）：仅可核验的Owner命令执行豁免业务负向识别；行缺失/损坏/状态未知一律不豁免。 */
const OWNER_COMMAND_LIVE_STATES = new Set(['reserved', 'queued', 'running'])
function readVerifiableOwnerCommandLink(executionId: string): { commandId: string } | null {
  try {
    const execution = getProjectDb().prepare('SELECT owner_command_id FROM agent_executions WHERE id = ?').get(executionId) as { owner_command_id: string | null } | undefined
    if (!execution?.owner_command_id) return null
    const command = getProjectDb().prepare('SELECT execution_id, state FROM project_owner_execution_commands WHERE id = ?').get(execution.owner_command_id) as { execution_id: string | null; state: string } | undefined
    if (!command || command.execution_id !== executionId || !OWNER_COMMAND_LIVE_STATES.has(command.state)) return null
    return { commandId: execution.owner_command_id }
  } catch {
    return null
  }
}

export function hasOwnerBusinessExecutionEvidence(executionId: string): boolean {
  if (readVerifiableOwnerCommandLink(executionId)) return false
  if (getProjectDb().prepare('SELECT execution_id FROM project_owner_business_session_restrictions WHERE execution_id=? LIMIT 1').get(executionId)) return true
  const execution = getProjectDb().prepare('SELECT entity_type, entity_id FROM agent_executions WHERE id = ?').get(executionId) as { entity_type: string; entity_id: string } | undefined
  if (!execution) return false
  if (execution.entity_type === 'task') return hasOwnerBusinessTaskEvidence(execution.entity_id)
  if (execution.entity_type === 'subTask') {
    const parent = getProjectDb().prepare('SELECT task_id FROM execution_subtasks WHERE id = ?').get(execution.entity_id) as { task_id: string } | undefined
    return Boolean(parent && hasOwnerBusinessTaskEvidence(parent.task_id))
  }
  return false
}

/** 内部负向限制，不接受客户端状态/角色作为许可。 */
export function assertNoOwnerBusinessTask(taskId: string): void {
  if (hasOwnerBusinessTaskEvidence(taskId)) throw new Error('Owner业务任务仅暂停落地，执行许可与资料门禁尚未开放')
}
export function preserveOwnerBusinessSessionEvidence(sessionId: string): void {
  // queued账本用空字符串占位，不是跨执行的会话身份。
  if (!sessionId.trim()) return
  const database = getProjectDb()
  const rows = database.prepare('SELECT id, entity_type, entity_id FROM agent_executions WHERE session_id = ?').all(sessionId) as Array<{ id: string; entity_type: string; entity_id: string }>
  for (const row of rows) {
    if (!hasOwnerBusinessExecutionEvidence(row.id)) continue
    const parent = row.entity_type === 'subTask' ? database.prepare('SELECT task_id FROM execution_subtasks WHERE id=?').get(row.entity_id) as { task_id: string } | undefined : undefined
    const taskId = parent?.task_id ?? row.entity_id, projectId = getTask(taskId)?.projectId ?? getAgentExecution(row.id)?.projectId ?? null
    database.prepare('INSERT OR IGNORE INTO project_owner_business_session_restrictions(session_id,execution_id,task_id,observed_at,project_id) VALUES(?,?,?,?,?)').run(sessionId, row.id, taskId, now(), projectId)
  }
}

export function hasOwnerPlanningTaskEvidence(taskId: string): boolean {
  const database = getProjectDb()
  if (database.prepare('SELECT id FROM project_owner_planning_links WHERE planning_task_id = ?').get(taskId) || database.prepare('SELECT id FROM controlled_task_preparations WHERE task_id = ? AND owner_planning_link_id IS NOT NULL').get(taskId)) return true
  const executions = database.prepare("SELECT id FROM agent_executions WHERE entity_type = 'task' AND entity_id = ?").all(taskId) as { id: string }[]
  return executions.some(item => hasOwnerPlanningExecutionEvidence(item.id))
}
export function deleteProject(id: string): boolean {
  const database = getProjectDb()
  if (database.prepare('SELECT id FROM project_owner_task_materializations WHERE project_id=? LIMIT 1').get(id) || database.prepare('SELECT id FROM project_owner_task_step_links WHERE project_id=? LIMIT 1').get(id) || database.prepare('SELECT id FROM project_owner_execution_revalidations WHERE project_id=? LIMIT 1').get(id)) throw new Error('Owner任务材料化/重验证证据禁止项目物理删除')
  if (database.prepare('SELECT id FROM project_owner_execution_preparations WHERE project_id = ? LIMIT 1').get(id)) throw new Error('项目关联Owner执行准备证据，暂不支持物理删除，请保留证据')
  if (database.prepare('SELECT id FROM project_owner_planning_links WHERE project_id = ? LIMIT 1').get(id) || database.prepare('SELECT id FROM controlled_task_preparations WHERE project_id = ? AND owner_planning_link_id IS NOT NULL LIMIT 1').get(id) || (database.prepare('SELECT id FROM agent_executions WHERE project_id = ?').all(id) as { id: string }[]).some(item => hasOwnerPlanningExecutionEvidence(item.id))) throw new Error('项目关联Owner规划准备或Run证据，暂不支持物理删除；请暂停并保留证据')
  const existing = database.prepare(`SELECT * FROM projects WHERE id = ?`).get(id) as ProjectRow | undefined
  if (!existing) return false
  const tx = database.transaction(() => {
    database.prepare('DELETE FROM project_app_pins WHERE project_id = ?').run(id)
    database.prepare('DELETE FROM project_history_work WHERE project_id = ?').run(id)
    database.prepare('DELETE FROM project_owner_work_watch WHERE project_id = ?').run(id)
    database.prepare('DELETE FROM project_owner_watch_marks WHERE project_id = ?').run(id)
    database.prepare('DELETE FROM project_insight_events WHERE project_id = ?').run(id)
    // 级联删除项目下所有数据
    const tasks = database.prepare(`SELECT id FROM tasks WHERE project_id = ?`).all(id) as Array<{ id: string }>
    for (const task of tasks) deleteTask(task.id)
    database.prepare(`DELETE FROM meeting_notes WHERE project_id = ?`).run(id)
    database.prepare(`DELETE FROM project_activities WHERE project_id = ?`).run(id)
    database.prepare(`DELETE FROM pilot_intents WHERE project_id = ?`).run(id)
    database.prepare(`DELETE FROM pilot_command_links WHERE project_id = ?`).run(id)
    database.prepare(`DELETE FROM pilot_runtime_usage_receipts WHERE project_id = ?`).run(id)
    database.prepare(`DELETE FROM pilot_runtime_start_attempts WHERE project_id = ?`).run(id)
    database.prepare(`DELETE FROM pilot_runtime_start_receipts WHERE project_id = ?`).run(id)
    database.prepare(`DELETE FROM pilot_stop_escalations WHERE project_id = ?`).run(id)
    database.prepare(`DELETE FROM pilot_grant_stop_requests WHERE project_id = ?`).run(id)
    database.prepare(`DELETE FROM pilot_commands WHERE project_id = ?`).run(id)
    database.prepare(`DELETE FROM pilot_grant_pause_decisions WHERE project_id = ?`).run(id)
    database.prepare(`DELETE FROM pilot_runtime_grants WHERE project_id = ?`).run(id)
    database.prepare(`DELETE FROM pilot_pause_decisions WHERE project_id = ?`).run(id)
    database.prepare(`DELETE FROM outbox_events WHERE project_id = ?`).run(id)
    database.prepare(`DELETE FROM risk_assessments WHERE project_id = ?`).run(id)
    database.prepare(`DELETE FROM task_statuses WHERE project_id = ?`).run(id)
    database.prepare(`DELETE FROM project_file_change_observations WHERE project_id = ?`).run(id)
    database.prepare(`DELETE FROM project_file_change_policy_scopes WHERE project_id = ?`).run(id)
    database.prepare(`DELETE FROM project_file_change_policies WHERE project_id = ?`).run(id)
    database.prepare(`DELETE FROM project_web_change_observations WHERE project_id = ?`).run(id)
    database.prepare(`DELETE FROM project_web_observation_feedback WHERE project_id = ?`).run(id)
    database.prepare(`DELETE FROM project_workspace_bindings WHERE project_id = ?`).run(id)
    database.prepare(`DELETE FROM project_owner_manual_audit WHERE project_id = ?`).run(id)
    database.prepare(`DELETE FROM projects WHERE id = ?`).run(id)
  })
  tx()
  return (getProjectDb().prepare(`SELECT COUNT(*) AS c FROM projects WHERE id = ?`).get(id) as { c: number }).c === 0
}

// ===== 任务 CRUD =====

/** 校验整条父链，包括旧数据中的断链。永远不通过删除或改绑修补旧记录。 */
function assertTaskParent(projectId: string, id: string, parent: string | undefined | null): void {
  if (parent == null) return
  const seen = new Set([id])
  const read = getProjectDb().prepare('SELECT parent_id, project_id FROM tasks WHERE id=?')
  let current: string | null = parent
  while (current !== null) {
    if (seen.has(current)) throw new Error('父任务不能自引或成环')
    seen.add(current)
    const row = read.get(current) as Pick<TaskRow, 'parent_id' | 'project_id'> | undefined
    if (!row || row.project_id !== projectId) throw new Error('父任务不存在或跨项目')
    current = row.parent_id
  }
}

export function createTask(projectId: string, input: CreateTaskInput, preparation?: { id: string }): Task {
  if (input.parentId) assertNoOwnerBusinessTask(input.parentId)
  if (Object.hasOwn(input, 'ownerStepLinkId')) throw new Error('Owner用途标记不能从普通创建入口传入')
  return insertTask(projectId, input, randomUUID(), preparation)
}
function insertTask(projectId: string, input: CreateTaskInput, id: string, preparation?: { id: string }, ownerLinkId?: string, draft = false): Task {
  assertTaskParent(projectId, id, input.parentId)
  const database = getProjectDb()
  const timestamp = now()
  const sortOrder = -timestamp
  database.prepare(
    `INSERT INTO tasks (
      id, project_id, parent_id, title, description, status, priority,
      assignee_user_id, assignee_display_name, assignee_member_id, created_by_user_id, created_by_member_id, workspace_id, start_date, due_date, permission_requests, token_budget, development_scope, controlled_preparation_id, owner_step_link_id, sort_order, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id, projectId, input.parentId ?? null, input.title, input.description ?? '',
    draft ? 'draft' : preparation || ownerLinkId ? 'paused' : 'pending', input.priority ?? 'medium',
    input.assignee?.userId ?? null, input.assignee?.displayName ?? null,
    input.assigneeMemberId ?? null,
    input.createdByUserId ?? null, input.createdByMemberId ?? null, input.workspaceId ?? null,
    input.startDate ?? null, input.dueDate ?? null,
    JSON.stringify(input.permissionRequests ?? []), input.tokenBudget ?? null,
    input.developmentScope ? JSON.stringify(input.developmentScope) : null,
    preparation?.id ?? null, ownerLinkId ?? null, sortOrder, timestamp, timestamp
  )
  if (draft) return getTask(id)!
  recordProjectActivity({
    projectId,
    entityType: 'task',
    entityId: id,
    action: 'created',
    summary: `创建任务「${input.title}」`,
  })
  return getTask(id)!
}

let ownerBuildScope: { id: string; tasks: Set<string>; edges: Set<string> } | null = null
/** 同步、单次、未提交batch作用域；已提交关联永不变成恢复capability。 */
export function withOwnerTaskMaterializationBuild(id: string, operation: () => void): void {
  const database = getProjectDb()
  const row = database.prepare('SELECT integrity_hash FROM project_owner_task_materializations WHERE id=?').get(id) as { integrity_hash: string } | undefined
  if (!database.isTransactionActive() || ownerBuildScope || row?.integrity_hash !== 'pending') throw new Error('Owner内部落地拒绝历史或未持有本次写入作用域')
  ownerBuildScope = { id, tasks: new Set(), edges: new Set() }
  try { operation() } finally { ownerBuildScope = null }
}
/** 只能消费同事务服务端构建的精确关联；不是通用status覆盖入口。 */
function ownerMaterializationLink(linkId: string): OwnerTaskStepLink {
  const database = getProjectDb()
  if (!database.isTransactionActive()) throw new Error('Owner任务落地必须在权威事务内')
  const row = database.prepare('SELECT * FROM project_owner_task_step_links WHERE id=?').get(linkId) as { project_id: string; task_id: string; materialization_id: string; payload: string } | undefined
  if (!row) throw new Error('Owner任务关联不存在')
  if (!ownerBuildScope || ownerBuildScope.id !== row.materialization_id) throw new Error('Owner内部builder不能重放已提交关联')
  const state = database.prepare('SELECT integrity_hash FROM project_owner_task_materializations WHERE id=?').get(row.materialization_id) as { integrity_hash: string } | undefined
  if (state?.integrity_hash !== 'pending') throw new Error('Owner已提交证据不能用作恢复能力')
  const link = JSON.parse(row.payload) as OwnerTaskStepLink
  const header = database.prepare('SELECT payload FROM project_owner_task_materializations WHERE id=?').get(row.materialization_id) as { payload: string } | undefined
  const batch = header ? JSON.parse(header.payload) as OwnerTaskMaterializationRecord : null
  if (!batch || batch.purpose !== 'owner_business_task_materialization' || batch.stage !== 'paused_materialized_needs_revalidation' || link.id !== linkId || link.taskId !== row.task_id || link.projectId !== row.project_id || link.materializationId !== batch.id || batch.projectId !== link.projectId || !batch.links.some(item => item.id === link.id && item.taskId === link.taskId)) throw new Error('Owner任务关联身份不一致')
  return link
}
export function materializePausedOwnerTask(linkId: string): Task {
  const link = ownerMaterializationLink(linkId), projection = link.projection
  if (ownerBuildScope!.tasks.has(linkId)) throw new Error('Owner本次Task写入只能消费一次')
  ownerBuildScope!.tasks.add(linkId)
  if (getTask(link.taskId)) {
    if (link.kind !== 'existing_target' || projection.targetTaskId !== link.taskId) throw new Error('Owner不能重用同名或其他权威任务')
    const task = updateTaskInternal(link.taskId, { assignee: projection.assignee, workspaceId: projection.workspaceId, developmentScope: projection.developmentScope, status: 'paused' }, true)
    if (!task) throw new Error('Owner目标任务已不存在')
    if (projection.clearAssigneeMemberId !== true) throw new Error('Owner负责人变更必须明确清除旧成员身份')
    getProjectDb().prepare('UPDATE tasks SET owner_step_link_id=?,assignee_member_id=NULL WHERE id=?').run(link.id,link.taskId)
    return getTask(link.taskId)!
  }
  if (link.kind !== 'created' || projection.targetTaskId !== undefined) throw new Error('Owner目标任务不可补造')
  return insertTask(link.projectId, { title: projection.title, description: projection.description, assignee: projection.assignee, workspaceId: projection.workspaceId, developmentScope: projection.developmentScope, createdByUserId: 'local-user' }, link.taskId, undefined, link.id)
}
export function materializeOwnerTaskDependency(linkId: string, upstreamLinkId: string): TaskDependency {
  const downstream = ownerMaterializationLink(linkId), upstream = ownerMaterializationLink(upstreamLinkId)
  if (downstream.materializationId !== upstream.materializationId || downstream.projectId !== upstream.projectId || !downstream.projection.dependencies.includes(upstream.stepKey)) throw new Error('Owner依赖不属于本次冻结闭包')
  const pair = JSON.stringify([linkId,upstreamLinkId])
  if (ownerBuildScope!.edges.has(pair)) throw new Error('Owner本次依赖写入只能消费一次')
  ownerBuildScope!.edges.add(pair)
  const edge = insertTaskDependency(downstream.taskId, upstream.taskId, 'finish_to_start')
  if (edge.type !== 'finish_to_start') throw new Error('Owner依赖类型不匹配')
  return edge
}

export function listTasks(projectId: string, filter?: ListTasksFilter): Task[] {
  const database = getProjectDb()
  const conditions: string[] = ['project_id = ?']
  const params: Array<string | number> = [projectId]
  if (filter?.status) {
    conditions.push('status = ?')
    params.push(filter.status)
  } else if (!filter?.includeDrafts) {
    conditions.push("status != 'draft'")
  }
  const sql = `SELECT * FROM tasks WHERE ${conditions.join(' AND ')} ORDER BY sort_order ASC, created_at DESC`
  let rows = database.prepare(sql).all(...params) as TaskRow[]
  if (!filter?.includeSubTasks) {
    rows = rows.filter((row) => !row.parent_id)
  }
  let tasks = rows.map(rowToTask)
  if (filter?.statusGroup) {
    // 语义组过滤：状态定义在 task_statuses 表，无法进 SQL，取出后按组过滤
    const statuses = listTaskStatuses(projectId)
    const group = filter.statusGroup
    tasks = tasks.filter((task) => resolveStateGroup(task.status, statuses) === group)
  }
  if (filter?.assigneeUserId) {
    tasks = tasks.filter((task) => task.assignee?.userId === filter.assigneeUserId)
  }
  return tasks
}

export function getTask(id: string): Task | null {
  const database = getProjectDb()
  const row = database.prepare(`SELECT * FROM tasks WHERE id = ?`).get(id) as TaskRow | undefined
  return row ? rowToTask(row) : null
}

export function updateTask(id: string, updates: Partial<Omit<Task, 'id' | 'projectId' | 'createdAt'>>): Task | null {
  return updateTaskInternal(id, updates, false)
}
/** 待办建议确认写入专用：不唤醒Owner自主调度或员工派发。 */
export function updateTaskWithoutOwnerScheduleWake(id: string, updates: Partial<Omit<Task, 'id' | 'projectId' | 'createdAt'>>): Task | null {
  return updateTaskInternal(id, updates, false, false)
}
function updateTaskInternal(id: string, updates: Partial<Omit<Task, 'id' | 'projectId' | 'createdAt'>>, ownerMaterialization: boolean, wakeOwnerSchedule = true): Task | null {
  const database = getProjectDb()
  const existing = database.prepare(`SELECT * FROM tasks WHERE id = ?`).get(id) as TaskRow | undefined
  if (!existing) return null
  if (updates.parentId !== undefined) assertTaskParent(existing.project_id, id, updates.parentId)
  if (updates.parentId) assertNoOwnerBusinessTask(updates.parentId)
  if (Object.hasOwn(updates, 'ownerStepLinkId') && updates.ownerStepLinkId !== undefined) throw new Error('Owner用途标记不可普通编辑')
  if (!ownerMaterialization && hasOwnerBusinessTaskEvidence(id)) {
    const allowed = new Set(['status', 'completionNotes'])
    const canCompleteThroughNormalFlow = updates.status !== undefined && isCompletedStatus(updates.status, listTaskStatuses(existing.project_id))
    if (Object.keys(updates).some(key => !allowed.has(key)) || (updates.status !== undefined && !['paused', 'cancelled'].includes(updates.status) && !canCompleteThroughNormalFlow)) assertNoOwnerBusinessTask(id)
  }
  const statuses = listTaskStatuses(existing.project_id)
  const statusChanged = updates.status !== undefined && updates.status !== existing.status
  // draft 组进出规则：草稿是流程外待确认态，只能经 confirmTaskDraft/rejectTaskDraft 链路离开，
  // 也禁止普通更新把已确认任务改回草稿（避免绕过确认闭环）
  if (statusChanged && updates.status !== undefined) {
    const fromDraft = isDraftStatusId(existing.status)
    const toDraft = isDraftStatusId(updates.status)
    if (fromDraft !== toDraft) {
      throw new Error(
        fromDraft
          ? '草稿任务请通过「确认」或「拒绝」操作流转，不能直接改状态'
          : '任务不能通过状态编辑改回草稿（草稿仅由文档提取/AI 生成产生）',
      )
    }
  }
  if (statusChanged && updates.status !== undefined && isCompletedStatus(updates.status, statuses)) {
    const chainRow = database.prepare(
      'SELECT payload FROM project_chain_revisions WHERE project_id = ? ORDER BY revision DESC LIMIT 1',
    ).get(existing.project_id) as { payload: string } | undefined
    const parsed = chainRow ? (JSON.parse(chainRow.payload) as Partial<ProjectChain>) : {}
    assertTaskCompletionAllowed({
      ...emptyProjectChain(),
      ...parsed,
      projectDefinitionOfDone: parsed.projectDefinitionOfDone ?? [],
      taskDefinitionOfDone: parsed.taskDefinitionOfDone ?? {},
      dependencyHandoffs: parsed.dependencyHandoffs ?? [],
      serviceLevelDays: parsed.serviceLevelDays ?? 7,
    } as ProjectChain, id)
  }
  let completedAt = existing.completed_at
  if (statusChanged && updates.status !== undefined) {
    completedAt = isCompletedStatus(updates.status, statuses) ? now() : null
  }
  const next: TaskRow = {
    ...existing,
    title: updates.title ?? existing.title,
    description: updates.description ?? existing.description,
    status: updates.status ?? existing.status,
    priority: updates.priority ?? existing.priority,
    parent_id: updates.parentId !== undefined ? updates.parentId : existing.parent_id,
    assignee_user_id: updates.assignee ? updates.assignee.userId : existing.assignee_user_id,
    assignee_display_name: updates.assignee ? updates.assignee.displayName : existing.assignee_display_name,
    assignee_member_id: updates.assigneeMemberId !== undefined ? updates.assigneeMemberId : existing.assignee_member_id,
    created_by_member_id: updates.createdByMemberId !== undefined ? updates.createdByMemberId : existing.created_by_member_id,
    start_date: updates.startDate !== undefined ? updates.startDate : existing.start_date,
    due_date: updates.dueDate !== undefined ? updates.dueDate : existing.due_date,
    completed_at: completedAt,
    completion_notes: updates.completionNotes !== undefined ? updates.completionNotes : existing.completion_notes,
    risk_level: updates.riskLevel !== undefined ? updates.riskLevel : existing.risk_level,
    external_sync: updates.externalSync !== undefined ? JSON.stringify(updates.externalSync) : existing.external_sync,
    permission_requests: updates.permissionRequests !== undefined ? JSON.stringify(updates.permissionRequests) : existing.permission_requests,
    token_budget: updates.tokenBudget !== undefined ? updates.tokenBudget : existing.token_budget,
    workspace_id: Object.prototype.hasOwnProperty.call(updates, 'workspaceId')
      ? (updates.workspaceId ?? null) : existing.workspace_id,
    // developmentScope 支持“显式传 undefined”清空（与 workspaceId 旧字段同语义）
    development_scope: Object.prototype.hasOwnProperty.call(updates, 'developmentScope')
      ? (updates.developmentScope ? JSON.stringify(updates.developmentScope) : null)
      : existing.development_scope,
    updated_at: Math.max(now(), existing.updated_at + 1),
  }
  database.prepare(
    `UPDATE tasks SET
      title = ?, description = ?, status = ?, priority = ?,
      parent_id = ?, assignee_user_id = ?, assignee_display_name = ?, assignee_member_id = ?, created_by_member_id = ?, workspace_id = ?,
      start_date = ?, due_date = ?, completed_at = ?, completion_notes = ?, risk_level = ?, external_sync = ?, permission_requests = ?, token_budget = ?, development_scope = ?,
      updated_at = ?
     WHERE id = ?`
  ).run(
    next.title, next.description, next.status, next.priority,
    next.parent_id, next.assignee_user_id, next.assignee_display_name, next.assignee_member_id, next.created_by_member_id, next.workspace_id,
    next.start_date, next.due_date, next.completed_at, next.completion_notes, next.risk_level, next.external_sync, next.permission_requests, next.token_budget, next.development_scope,
    next.updated_at, id
  )
  recordProjectActivity({
    projectId: next.project_id,
    entityType: 'task',
    entityId: id,
    action: 'updated',
    summary: `更新任务「${next.title}」`,
  })
  const updated = rowToTask(next)
  if (wakeOwnerSchedule) requestOwnerAutonomousScheduleWake(next.project_id)
  return updated
}

export function deleteTask(id: string): boolean {
  assertNoOwnerBusinessTask(id)
  const database = getProjectDb()
  const related = database.prepare('SELECT task_id,depends_on_task_id FROM task_dependencies WHERE task_id=? OR depends_on_task_id=?').all(id,id) as Array<{ task_id: string; depends_on_task_id: string }>
  for (const edge of related) { assertNoOwnerBusinessTask(edge.task_id); assertNoOwnerBusinessTask(edge.depends_on_task_id) }
  if (database.prepare('SELECT id FROM project_owner_execution_preparations WHERE task_id = ? LIMIT 1').get(id)) throw new Error('任务关联Owner执行准备证据，暂不支持物理删除，请保留证据')
  if (hasOwnerPlanningTaskEvidence(id) || database.prepare("SELECT id FROM project_owner_planning_links WHERE json_extract(payload, '$.targetTaskId') = ? LIMIT 1").get(id)) throw new Error('任务关联Owner规划准备或Run证据，暂不支持物理删除；请暂停并保留证据')
  const existing = database.prepare(`SELECT * FROM tasks WHERE id = ?`).get(id) as TaskRow | undefined
  if (!existing) return false
  const tx = database.transaction(() => {
    // 级联删除子任务
    const children = database.prepare(`SELECT id FROM tasks WHERE parent_id = ?`).all(id) as Array<{ id: string }>
    for (const child of children) {
      if (getTask(child.id)?.projectId !== existing.project_id) throw new Error('跨项目子任务，拒绝级联删除')
      deleteTask(child.id)
    }
    // 删除独立执行子任务
    database.prepare(`DELETE FROM execution_subtasks WHERE task_id = ?`).run(id)
    // 删除依赖
    database.prepare(`DELETE FROM task_dependencies WHERE task_id = ? OR depends_on_task_id = ?`).run(id, id)
    // 删除风险与回执
    database.prepare(`DELETE FROM risk_assessments WHERE task_id = ?`).run(id)
    // PH2 修复：删除该任务的 outbox 重试事件与 AI 员工执行记录（避免孤儿"任务不存在"无限重试）
    database.prepare(`DELETE FROM outbox_events WHERE entity_id = ?`).run(id)
    database.prepare(`DELETE FROM agent_executions WHERE entity_id = ?`).run(id)
    database.prepare(`DELETE FROM tasks WHERE id = ?`).run(id)
  })
  tx()
  return true
}

// ===== 任务排序（Phase 2：中点法 + 间隙不足整列重编号） =====

/**
 * 拖拽排序：一次拖拽可同时改状态（跨列）与位置（列内）。
 *
 * @param id 被移动任务 ID
 * @param input 目标位置（邻居表达）与可选的新状态
 * @returns 被移动任务；触发整列重编号时附带被一并改写的任务
 */
export function reorderTask(id: string, input: ReorderTaskInput): ReorderTaskResult {
  const database = getProjectDb()
  const existing = database.prepare(`SELECT * FROM tasks WHERE id = ?`).get(id) as TaskRow | undefined
  if (!existing) throw new Error(`任务不存在: ${id}`)
  const projectId = existing.project_id
  const newStatusId = input.newStatusId ?? existing.status

  // 目标列当前任务（按 sort_order 升序），排除被移动任务
  const columnRows = database.prepare(
    `SELECT * FROM tasks WHERE project_id = ? AND status = ? AND id != ? ORDER BY sort_order ASC, created_at DESC`,
  ).all(projectId, newStatusId, id) as TaskRow[]

  // 解析落点索引：两个邻居分别定位（after=上方邻居→其下一位；before=下方邻居→其位），
  // 两者都命中时必须一致（同一路由产生的相邻对）；任一命中即采用，
  // 全部未命中（跨列拖到列首时 after 天然缺失）才回退列尾。
  let targetIndex = columnRows.length
  const afterIndex = input.afterTaskId ? columnRows.findIndex((row) => row.id === input.afterTaskId) : -1
  const beforeIndex = input.beforeTaskId ? columnRows.findIndex((row) => row.id === input.beforeTaskId) : -1
  if (afterIndex >= 0) {
    targetIndex = afterIndex + 1
  } else if (beforeIndex >= 0) {
    targetIndex = beforeIndex
  }

  const currentOrders = new Map(columnRows.map((row) => [row.id, row.sort_order]))
  const plan = computeReorderPlan(
    columnRows.map((row) => row.id),
    id,
    targetIndex,
    currentOrders,
  )

  const tx = database.transaction(() => {
    // 跨列移动需走 updateTask 的完成语义（completed_at 维护、DoD/依赖校验）
    if (newStatusId !== existing.status) {
      const updated = updateTask(id, { status: newStatusId })
      if (!updated) throw new Error(`任务不存在: ${id}`)
    }
    database.prepare(`UPDATE tasks SET sort_order = ?, updated_at = ? WHERE id = ?`).run(plan.movedSortOrder, now(), id)
    for (const item of plan.rewritten) {
      database.prepare(`UPDATE tasks SET sort_order = ?, updated_at = ? WHERE id = ?`).run(item.sortOrder, now(), item.taskId)
    }
  })
  tx()

  const task = getTask(id)!
  // 重编号后从库重读，保证返回的是落盘后的最新行
  const rewrittenTasks = plan.rewritten
    .map((item) => getTask(item.taskId))
    .filter((item): item is Task => item !== null)
  return { task, rewrittenTasks }
}

// ===== WBS 子任务 =====

export function createSubTask(parentId: string, input: Omit<CreateTaskInput, 'parentId'>): Task | null {
  const parent = getTask(parentId)
  if (!parent) return null
  return createTask(parent.projectId, {
    ...input,
    parentId,
    assignee: input.assignee ?? parent.assignee,
  })
}

export function listSubTasks(parentId: string): Task[] {
  const database = getProjectDb()
  const rows = database.prepare(
    `SELECT * FROM tasks WHERE parent_id = ? ORDER BY created_at ASC`
  ).all(parentId) as TaskRow[]
  return rows.map(rowToTask)
}

// ===== 独立执行 subTask =====

export function createExecutionSubTask(taskId: string, input: CreateExecutionSubTaskInput): SubTask | null {
  assertNoOwnerBusinessTask(taskId)
  const database = getProjectDb()
  const parent = getTask(taskId)
  if (!parent) return null
  const id = randomUUID()
  const timestamp = now()
  database.prepare(
    `INSERT INTO execution_subtasks (
      id, task_id, title, status, assignee_user_id, assignee_display_name,
      start_date, due_date, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id, taskId, input.title, 'pending',
    (input.assignee ?? parent.assignee)?.userId ?? null,
    (input.assignee ?? parent.assignee)?.displayName ?? null,
    input.startDate ?? null, input.dueDate ?? null, timestamp, timestamp
  )
  const row = database.prepare(`SELECT * FROM execution_subtasks WHERE id = ?`).get(id) as SubTaskRow
  return rowToSubTask(row, parent.projectId, taskId)
}

export function listExecutionSubTasks(taskId: string): SubTask[] {
  const database = getProjectDb()
  const parent = getTask(taskId)
  if (!parent) return []
  const rows = database.prepare(
    `SELECT * FROM execution_subtasks WHERE task_id = ? ORDER BY created_at ASC`
  ).all(taskId) as SubTaskRow[]
  return rows.map((row) => rowToSubTask(row, parent.projectId, taskId))
}

export function updateExecutionSubTask(
  id: string,
  updates: Partial<Omit<SubTask, 'id' | 'taskId' | 'projectId' | 'entityType' | 'createdAt'>>,
): SubTask | null {
  const database = getProjectDb()
  const existing = database.prepare(`SELECT * FROM execution_subtasks WHERE id = ?`).get(id) as SubTaskRow | undefined
  if (!existing) return null
  const parent = getTask(existing.task_id)
  if (!parent) return null
  if (hasOwnerBusinessTaskEvidence(parent.id) && (Object.keys(updates).some(key => key !== 'status') || (updates.status !== undefined && !['paused','cancelled'].includes(updates.status)))) assertNoOwnerBusinessTask(parent.id)
  let completedAt = existing.completed_at
  if (updates.status === 'completed') completedAt = now()
  else if (updates.status !== undefined) completedAt = null
  database.prepare(
    `UPDATE execution_subtasks SET
      title = ?, status = ?, assignee_user_id = ?, assignee_display_name = ?,
      start_date = ?, due_date = ?, completed_at = ?, completion_notes = ?, external_sync = ?, updated_at = ?
     WHERE id = ?`
  ).run(
    updates.title ?? existing.title,
    updates.status ?? existing.status,
    updates.assignee ? updates.assignee.userId : existing.assignee_user_id,
    updates.assignee ? updates.assignee.displayName : existing.assignee_display_name,
    updates.startDate !== undefined ? updates.startDate : existing.start_date,
    updates.dueDate !== undefined ? updates.dueDate : existing.due_date,
    completedAt,
    updates.completionNotes !== undefined ? updates.completionNotes : existing.completion_notes,
    updates.externalSync !== undefined ? JSON.stringify(updates.externalSync) : existing.external_sync,
    now(), id
  )
  const row = database.prepare(`SELECT * FROM execution_subtasks WHERE id = ?`).get(id) as SubTaskRow
  return rowToSubTask(row, parent.projectId)
}

export function deleteExecutionSubTask(id: string): boolean {
  const ownerParent = getProjectDb().prepare('SELECT task_id FROM execution_subtasks WHERE id=?').get(id) as { task_id: string } | undefined
  if (ownerParent) assertNoOwnerBusinessTask(ownerParent.task_id)
  return getProjectDb().prepare(`DELETE FROM execution_subtasks WHERE id = ?`).run(id).changes > 0
}

// ===== 任务草稿模式 =====

/** 关联协同记录时由主进程预留草稿主键，普通创建仍生成新主键。 */
export function createTaskDraft(projectId: string, input: CreateTaskInput, id: string = randomUUID()): Task {
  if (input.parentId) assertNoOwnerBusinessTask(input.parentId)
  if (Object.hasOwn(input, 'ownerStepLinkId')) throw new Error('Owner用途标记不能从草稿入口传入')
  return insertTask(projectId, input, id, undefined, undefined, true)
}

export function confirmTaskDraft(id: string): Task | null {
  assertNoOwnerBusinessTask(id)
  const task = getTask(id)
  if (!task || task.status !== 'draft') return null
  assertTaskParent(task.projectId, id, task.parentId)
  // 确认是 draft 离开的唯一合法通道（updateTask 已禁止普通路径 draft↔非draft），
  // 这里直接落库：draft→pending 不涉及完成组语义，无需 completed_at 维护
  const database = getProjectDb()
  database.prepare(`UPDATE tasks SET status = 'pending', updated_at = ? WHERE id = ?`).run(now(), id)
  return getTask(id)
}

export function rejectTaskDraft(id: string): boolean {
  const task = getTask(id)
  if (!task || task.status !== 'draft') return false
  return deleteTask(id)
}

// ===== 会议纪要 =====

export function updateMeetingNoteExtractedTasks(id: string, extractedTaskIds: string[]): void {
  getProjectDb().prepare(
    `UPDATE meeting_notes SET extracted_task_ids = ? WHERE id = ?`
  ).run(JSON.stringify(extractedTaskIds), id)
}

export function importMeetingNote(
  projectId: string,
  input: { title: string; rawContent: string; extractedTaskIds?: string[] }
): MeetingNote {
  const database = getProjectDb()
  const id = randomUUID()
  const timestamp = now()
  database.prepare(
    `INSERT INTO meeting_notes (id, project_id, title, raw_content, extracted_task_ids, created_at) VALUES (?, ?, ?, ?, ?, ?)`
  ).run(id, projectId, input.title, input.rawContent, JSON.stringify(input.extractedTaskIds ?? []), timestamp)
  return getMeetingNote(id)!
}

export function listMeetingNotes(projectId: string): MeetingNote[] {
  const database = getProjectDb()
  const rows = database.prepare(
    `SELECT * FROM meeting_notes WHERE project_id = ? ORDER BY created_at ASC`
  ).all(projectId) as Array<{
    id: string; project_id: string; title: string; raw_content: string;
    extracted_task_ids: string; created_at: number;
  }>
  return rows.map((row) => ({
    id: row.id,
    projectId: row.project_id,
    title: row.title,
    rawContent: row.raw_content,
    extractedTaskIds: JSON.parse(row.extracted_task_ids) as string[],
    createdAt: row.created_at,
  }))
}

export function getMeetingNote(id: string): MeetingNote | null {
  const database = getProjectDb()
  const row = database.prepare(`SELECT * FROM meeting_notes WHERE id = ?`).get(id) as {
    id: string; project_id: string; title: string; raw_content: string;
    extracted_task_ids: string; created_at: number;
  } | undefined
  if (!row) return null
  return {
    id: row.id,
    projectId: row.project_id,
    title: row.title,
    rawContent: row.raw_content,
    extractedTaskIds: JSON.parse(row.extracted_task_ids) as string[],
    createdAt: row.created_at,
  }
}

// ===== 看板与进度 =====

export function getKanbanBoard(projectId: string): KanbanBoard {
  const statuses = listTaskStatuses(projectId)
  const tasks = listTasks(projectId, { includeSubTasks: false, includeDrafts: true })
  const byStatus = new Map<string, Task[]>()
  for (const task of tasks) {
    const list = byStatus.get(task.status) ?? []
    list.push(task)
    byStatus.set(task.status, list)
  }
  return {
    columns: statuses.map((status) => ({ status, tasks: byStatus.get(status.id) ?? [] })),
  }
}

export function getProjectProgress(projectId: string): ProjectProgress {
  const statuses = listTaskStatuses(projectId)
  const tasks = listTasks(projectId, { includeSubTasks: false })
  const nonDraftTasks = tasks.filter((t) => !isDraftStatusId(t.status))
  const total = nonDraftTasks.length
  const completed = nonDraftTasks.filter((t) => isCompletedStatus(t.status, statuses)).length
  const percentage = total > 0 ? Math.round((completed / total) * 10000) / 100 : 0
  return { total, completed, percentage }
}

// ===== 任务状态定义（State 分组） =====

type TaskStatusRow = {
  project_id: string; id: string; name: string; state_group: string;
  position: number; color: string | null; wip_limit: number | null;
  is_builtin: number; is_default: number; created_at: number;
}

function rowToTaskStatus(row: TaskStatusRow): TaskStatusDef {
  return {
    id: row.id,
    projectId: row.project_id,
    name: row.name,
    stateGroup: row.state_group as TaskStateGroup,
    position: row.position,
    color: row.color ?? undefined,
    wipLimit: row.wip_limit ?? undefined,
    isBuiltin: row.is_builtin === 1,
    isDefault: row.is_default === 1,
    createdAt: row.created_at,
  }
}

export function getTaskStatus(projectId: string, statusId: string): TaskStatusDef | null {
  const row = getProjectDb().prepare(
    `SELECT * FROM task_statuses WHERE project_id = ? AND id = ?`
  ).get(projectId, statusId) as TaskStatusRow | undefined
  return row ? rowToTaskStatus(row) : null
}

/** 列出项目状态定义（按 position 排序，即看板列序） */
export function listTaskStatuses(projectId: string): TaskStatusDef[] {
  const rows = getProjectDb().prepare(
    `SELECT * FROM task_statuses WHERE project_id = ? ORDER BY position ASC, created_at ASC`
  ).all(projectId) as TaskStatusRow[]
  return rows.map(rowToTaskStatus)
}

export function createTaskStatus(projectId: string, input: CreateTaskStatusInput): TaskStatusDef {
  const database = getProjectDb()
  const statuses = listTaskStatuses(projectId)
  const insertIndex = input.afterStatusId
    ? statuses.findIndex((status) => status.id === input.afterStatusId) + 1
    : statuses.length
  if (input.afterStatusId && insertIndex === 0) throw new Error('参照状态不存在')
  const id = `sts_${randomUUID()}`
  const timestamp = now()
  const orderedIds = [
    ...statuses.slice(0, insertIndex).map((status) => status.id),
    id,
    ...statuses.slice(insertIndex).map((status) => status.id),
  ]
  const tx = database.transaction(() => {
    database.prepare(
      `INSERT INTO task_statuses (project_id, id, name, state_group, position, color, wip_limit, is_builtin, is_default, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?)`
    ).run(projectId, id, input.name, input.stateGroup, insertIndex, input.color ?? null, input.wipLimit ?? null, timestamp)
    renumberTaskStatusesByIds(database, projectId, orderedIds)
  })
  tx()
  const created = getTaskStatus(projectId, id)
  if (!created) throw new Error('状态创建失败')
  return created
}

export function updateTaskStatus(projectId: string, statusId: string, patch: UpdateTaskStatusInput): TaskStatusDef | null {
  const database = getProjectDb()
  const existing = getTaskStatus(projectId, statusId)
  if (!existing) return null
  if (patch.stateGroup !== undefined && patch.stateGroup !== existing.stateGroup) {
    const affected = database.prepare('SELECT id FROM tasks WHERE project_id=? AND status=?').all(projectId,statusId) as Array<{ id: string }>
    for (const task of affected) assertNoOwnerBusinessTask(task.id)
  }
  database.prepare(
    `UPDATE task_statuses SET name = ?, state_group = ?, color = ?, wip_limit = ? WHERE project_id = ? AND id = ?`
  ).run(
    patch.name ?? existing.name,
    patch.stateGroup ?? existing.stateGroup,
    patch.color !== undefined ? patch.color : existing.color ?? null,
    patch.wipLimit !== undefined ? patch.wipLimit : existing.wipLimit ?? null,
    projectId, statusId,
  )
  return getTaskStatus(projectId, statusId)
}

/** 删除自定义状态；该状态下任务迁移到指定状态。预置状态不可删。 */
export function deleteTaskStatus(projectId: string, statusId: string, migrateToStatusId: string): boolean {
  const database = getProjectDb()
  const existing = getTaskStatus(projectId, statusId)
  if (!existing) return false
  if (existing.isBuiltin) throw new Error('预置状态不可删除，可改名或调整顺序')
  const target = getTaskStatus(projectId, migrateToStatusId)
  if (!target) throw new Error('目标状态不存在，无法迁移任务')
  if (target.id === statusId) throw new Error('不能迁移到被删除的状态本身')
  const tx = database.transaction(() => {
    const affected = database.prepare('SELECT id FROM tasks WHERE project_id=? AND status=?').all(projectId,statusId) as Array<{ id: string }>
    for (const task of affected) assertNoOwnerBusinessTask(task.id)
    database.prepare(`UPDATE tasks SET status = ?, updated_at = ? WHERE project_id = ? AND status = ?`)
      .run(migrateToStatusId, now(), projectId, statusId)
    database.prepare(`DELETE FROM task_statuses WHERE project_id = ? AND id = ?`).run(projectId, statusId)
  })
  tx()
  return true
}

/** 按给定 id 序列重排状态（必须覆盖项目全部状态）；返回重排后的定义 */
export function reorderTaskStatuses(projectId: string, orderedIds: string[]): TaskStatusDef[] {
  const database = getProjectDb()
  const statuses = listTaskStatuses(projectId)
  const known = new Set(statuses.map((status) => status.id))
  const provided = new Set(orderedIds)
  const unknown = orderedIds.filter((id) => !known.has(id))
  if (unknown.length > 0) throw new Error(`未知状态: ${unknown.join(', ')}`)
  const missing = statuses.filter((status) => !provided.has(status.id)).map((status) => status.id)
  const finalOrder = [...orderedIds, ...missing]
  const tx = database.transaction(() => renumberTaskStatusesByIds(database, projectId, finalOrder))
  tx()
  return listTaskStatuses(projectId)
}

function renumberTaskStatusesByIds(database: SqliteCompat, projectId: string, orderedIds: string[]): void {
  // sql.js 包装层每次 run 后即 free 语句，循环内必须逐次 prepare
  orderedIds.forEach((statusId, index) => {
    database.prepare(`UPDATE task_statuses SET position = ? WHERE project_id = ? AND id = ?`).run(index, projectId, statusId)
  })
}

// ===== 任务依赖与阻塞 =====

export function listTaskDependencies(projectId: string): TaskDependency[] {
  const database = getProjectDb()
  const tasks = listTasks(projectId, { includeSubTasks: true, includeDrafts: true })
  const taskIds = tasks.map((task) => task.id)
  if (taskIds.length === 0) return []
  const placeholders = taskIds.map(() => '?').join(',')
  const rows = database.prepare(
    `SELECT * FROM task_dependencies WHERE task_id IN (${placeholders}) ORDER BY created_at ASC`
  ).all(...taskIds) as Array<{ id: string; task_id: string; depends_on_task_id: string; type: string; created_at: number }>
  return rows.map((row) => ({
    id: row.id,
    taskId: row.task_id,
    dependsOnTaskId: row.depends_on_task_id,
    type: row.type as TaskDependencyType,
    createdAt: row.created_at,
  }))
}

function dependencyWouldCycle(taskId: string, dependsOnTaskId: string, projectId: string): boolean {
  const task = getTask(taskId)
  const dependsOn = getTask(dependsOnTaskId)
  if (!task || !dependsOn || task.projectId !== dependsOn.projectId) return true
  const dependencies = listTaskDependencies(projectId)
  const outgoing = new Map<string, string[]>()
  for (const dependency of dependencies) {
    const targets = outgoing.get(dependency.taskId) ?? []
    targets.push(dependency.dependsOnTaskId)
    outgoing.set(dependency.taskId, targets)
  }
  const visited = new Set<string>()
  const stack = [dependsOnTaskId]
  while (stack.length > 0) {
    const current = stack.pop()!
    if (current === taskId) return true
    if (visited.has(current)) continue
    visited.add(current)
    stack.push(...(outgoing.get(current) ?? []))
  }
  return false
}

export function createTaskDependency(taskId: string, dependsOnTaskId: string, type: TaskDependencyType = 'finish_to_start'): TaskDependency {
  assertNoOwnerBusinessTask(taskId)
  assertNoOwnerBusinessTask(dependsOnTaskId)
  return insertTaskDependency(taskId, dependsOnTaskId, type)
}
function insertTaskDependency(taskId: string, dependsOnTaskId: string, type: TaskDependencyType): TaskDependency {
  const database = getProjectDb()
  if (taskId === dependsOnTaskId) throw new Error('任务不能依赖自身')
  const task = getTask(taskId)
  if (!task) throw new Error('任务不存在')
  if (dependencyWouldCycle(taskId, dependsOnTaskId, task.projectId)) {
    throw new Error('该依赖会形成循环，无法保存')
  }
  const existing = database.prepare(
    `SELECT * FROM task_dependencies WHERE task_id = ? AND depends_on_task_id = ?`
  ).get(taskId, dependsOnTaskId) as { id: string; task_id: string; depends_on_task_id: string; type: string; created_at: number } | undefined
  if (existing) {
    return {
      id: existing.id, taskId: existing.task_id, dependsOnTaskId: existing.depends_on_task_id,
      type: existing.type as TaskDependencyType, createdAt: existing.created_at,
    }
  }
  const id = randomUUID()
  database.prepare(
    `INSERT INTO task_dependencies (id, task_id, depends_on_task_id, type, created_at) VALUES (?, ?, ?, ?, ?)`
  ).run(id, taskId, dependsOnTaskId, type, now())
  return { id, taskId, dependsOnTaskId, type, createdAt: now() }
}

export function deleteTaskDependency(id: string): boolean {
  const edge = getProjectDb().prepare('SELECT task_id, depends_on_task_id FROM task_dependencies WHERE id=?').get(id) as { task_id: string; depends_on_task_id: string } | undefined
  if (edge) { assertNoOwnerBusinessTask(edge.task_id); assertNoOwnerBusinessTask(edge.depends_on_task_id) }
  return getProjectDb().prepare(`DELETE FROM task_dependencies WHERE id = ?`).run(id).changes > 0
}

export function listTaskBlockers(projectId: string): TaskBlocker[] {
  const chainRow = getProjectDb()
    .prepare('SELECT payload FROM project_chain_revisions WHERE project_id = ? ORDER BY revision DESC LIMIT 1')
    .get(projectId) as { payload: string } | undefined
  const handoffs = chainRow
    ? ((JSON.parse(chainRow.payload) as Partial<ProjectChain>).dependencyHandoffs ?? [])
    : []
  const tasks = listTasks(projectId, { includeSubTasks: true, includeDrafts: true })
  const dependencies = listTaskDependencies(projectId)
  const statuses = listTaskStatuses(projectId)
  const taskById = new Map(tasks.map((task) => [task.id, task]))
  return dependencies.flatMap((dependency) => {
    const prerequisite = taskById.get(dependency.dependsOnTaskId)
    const handoff = handoffs.find((item) => item.dependencyId === dependency.id)
    if (handoff?.status === 'accepted') return []
    if (handoff) {
      const reason = handoff.status === 'offered'
        ? `等待下游接收「${handoff.need}」`
        : handoff.status === 'returned'
          ? `依赖交接被退回：「${handoff.receiptComment ?? handoff.need}」`
          : `依赖交接尚未发起：「${handoff.need}」`
      return [{
        taskId: dependency.taskId,
        dependsOnTaskId: dependency.dependsOnTaskId,
        dependsOnTitle: prerequisite?.title ?? handoff.upstreamTaskId,
        type: dependency.type,
        reason,
      }]
    }
    if (!prerequisite || isCompletedStatus(prerequisite.status, statuses)) return []
    return [{
      taskId: dependency.taskId,
      dependsOnTaskId: dependency.dependsOnTaskId,
      dependsOnTitle: prerequisite.title,
      type: dependency.type,
      reason: `等待「${prerequisite.title}」完成`,
    }]
  })
}

// ===== 我的工作 =====

export function listProjectWorkItems(projectId: string): MyWorkItem[] {
  const project = getProject(projectId)
  if (!project) return []
  const statuses = listTaskStatuses(projectId)
  const tasks = listTasks(projectId, { includeSubTasks: true, includeDrafts: true })
  const nowTimestamp = Date.now()
  const taskItems: MyWorkItem[] = tasks.map((task) => ({
    entityType: 'task',
    id: task.id,
    projectId: task.projectId,
    projectTitle: project.title,
    title: task.title,
    status: task.status,
    assignee: task.assignee,
    assigneeMemberId: task.assigneeMemberId,
    createdByMemberId: task.createdByMemberId,
    startDate: task.startDate,
    dueDate: task.dueDate,
    completedAt: task.completedAt,
    completionNotes: task.completionNotes,
    externalSync: task.externalSync,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    isOverdue: !isCompletedStatus(task.status, statuses) && isDueDateOverdue(task.dueDate, nowTimestamp),
  }))
  const executionItems = tasks.flatMap((task) =>
    listExecutionSubTasks(task.id).map((subTask): MyWorkItem => ({
      ...subTask,
      projectTitle: project.title,
      parentTaskTitle: task.title,
      isOverdue: subTask.status !== 'completed' && isDueDateOverdue(subTask.dueDate, nowTimestamp),
    }))
  )
  return [...taskItems, ...executionItems]
}

/** 负责人身份归一化：去 paa- 前缀、首尾与内部空白、大小写差异，供宽松匹配 */
function normalizePersonKey(value: string): string {
  return value.replace(/^paa-/, '').trim().toLowerCase().replace(/\s+/g, '')
}

/**
 * 我的工作：按当前用户身份过滤全部项目的任务。
 * memberId 为统一成员目录 ID 时优先按 assignee_member_id 精确匹配；
 * 兼容旧 paa-<名字> 入参与迁移期未回填数据，归一化名字匹配作为兑底。
 */
export function listMyWork(memberId: string): MyWorkItem[] {
  const projects = listProjects()
  const items = projects.flatMap((project) => listProjectWorkItems(project.id))
  const isDirectoryId = !!memberId && !memberId.startsWith('paa-') && !memberId.startsWith('agent-')
  const member = isDirectoryId ? getMember(memberId) : null
  const targetKey = normalizePersonKey(member?.displayName ?? memberId)
  return items
    .filter((item) => {
      if (item.assigneeMemberId && item.assigneeMemberId === memberId) return true
      const userId = item.assignee?.userId
      if (userId && normalizePersonKey(userId) === targetKey) return true
      const displayName = item.assignee?.displayName
      return !!displayName && normalizePersonKey(displayName) === targetKey
    })
    .sort((left, right) => (left.dueDate ?? Number.MAX_SAFE_INTEGER) - (right.dueDate ?? Number.MAX_SAFE_INTEGER))
}

/** PH2-⑤：“我指派的”视图——找出由该用户发起/创建的任务（含项目名）。优先按 created_by_member_id，兑底旧 userId。 */
export function listTasksCreatedBy(creatorUserId: string): MyWorkItem[] {
  const database = getProjectDb()
  const projects = listProjects()
  const result: MyWorkItem[] = []
  const isDirectoryId = !!creatorUserId && !creatorUserId.startsWith('paa-') && !creatorUserId.startsWith('agent-')
  const member = isDirectoryId ? getMember(creatorUserId) : null
  const targetKey = normalizePersonKey(member?.displayName ?? creatorUserId)
  for (const project of projects) {
    const statuses = listTaskStatuses(project.id)
    const rows = database.prepare(`SELECT * FROM tasks WHERE created_by_user_id = ? OR created_by_member_id = ? ORDER BY created_at DESC`).all(creatorUserId, creatorUserId) as TaskRow[]
    for (const row of rows) {
      // created_by_member_id 命中当前成员，或旧 created_by_user_id/展示名归一化后一致
      const memberMatch = row.created_by_member_id === creatorUserId
      const legacyMatch = !row.created_by_member_id && !!row.created_by_user_id && normalizePersonKey(row.created_by_user_id) === targetKey
      if (!memberMatch && !legacyMatch) continue
      const task = rowToTask(row)
      result.push({
        entityType: 'task',
        id: task.id,
        projectId: task.projectId,
        projectTitle: project.title,
        title: task.title,
        status: task.status,
        assignee: task.assignee,
        assigneeMemberId: task.assigneeMemberId,
        createdByMemberId: task.createdByMemberId,
        startDate: task.startDate,
        dueDate: task.dueDate,
        createdAt: task.createdAt,
        updatedAt: task.updatedAt,
        isOverdue: !isCompletedStatus(task.status, statuses) && isDueDateOverdue(task.dueDate, Date.now()),
      })
    }
  }
  return result.sort((a, b) => (a.dueDate ?? Number.MAX_SAFE_INTEGER) - (b.dueDate ?? Number.MAX_SAFE_INTEGER))
}

// ===== 项目活动 =====

export function listProjectActivities(projectId: string): ProjectActivity[] {
  const database = getProjectDb()
  const rows = database.prepare(
    `SELECT * FROM project_activities WHERE project_id = ? ORDER BY created_at DESC LIMIT 100`
  ).all(projectId) as Array<{
    id: string; project_id: string; entity_type: string | null; entity_id: string | null;
    action: string | null; summary: string | null; payload: string | null; actor: string | null; created_at: number;
  }>
  return rows.map((row) => ({
    id: row.id,
    projectId: row.project_id,
    entityType: row.entity_type as ProjectActivity['entityType'],
    entityId: row.entity_id ?? '',
    action: row.action ?? '',
    summary: row.summary ?? '',
    payload: row.payload ? JSON.parse(row.payload) : undefined,
    actor: row.actor ?? undefined,
    createdAt: row.created_at,
  }))
}

export function recordProjectActivity(input: Omit<ProjectActivity, 'id' | 'createdAt'>): void {
  const database = getProjectDb()
  database.prepare(
    `INSERT INTO project_activities (id, project_id, entity_type, entity_id, action, summary, payload, actor, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    randomUUID(), input.projectId, input.entityType ?? null, input.entityId ?? null,
    input.action, input.summary, input.payload ? JSON.stringify(input.payload) : null, input.actor ?? null, now()
  )
}

// ===== 项目模板 =====

export function listProjectTemplates(): ProjectTemplate[] {
  const database = getProjectDb()
  const rows = database.prepare(`SELECT * FROM project_templates ORDER BY created_at DESC`).all() as Array<{
    id: string; name: string; description: string; template_data: string; created_at: number;
  }>
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    description: row.description,
    taskCount: ((JSON.parse(row.template_data) as { tasks?: unknown[] }).tasks ?? []).length,
    createdAt: row.created_at,
  }))
}

export function createProjectTemplateFromProject(
  projectId: string,
  name: string,
  description = '',
): ProjectTemplate {
  const project = getProject(projectId)
  if (!project) throw new Error('项目不存在')
  const tasks = listTasks(projectId, { includeSubTasks: true, includeDrafts: true })
  const keyByTaskId = new Map(tasks.map((task, index) => [task.id, `task-${index + 1}`]))
  const base = Date.now()
  const templateTasks = tasks.map((task) => ({
    key: keyByTaskId.get(task.id)!,
    parentKey: task.parentId ? keyByTaskId.get(task.parentId) : undefined,
    title: task.title,
    description: task.description,
    priority: task.priority,
    assignee: task.assignee,
    startOffsetDays: task.startDate ? Math.round((task.startDate - base) / 86_400_000) : undefined,
    dueOffsetDays: task.dueDate ? Math.round((task.dueDate - base) / 86_400_000) : undefined,
    executionSubTasks: listExecutionSubTasks(task.id).map((subTask) => ({
      title: subTask.title,
      assignee: subTask.assignee,
      startOffsetDays: subTask.startDate ? Math.round((subTask.startDate - base) / 86_400_000) : undefined,
      dueOffsetDays: subTask.dueDate ? Math.round((subTask.dueDate - base) / 86_400_000) : undefined,
    })),
  }))
  const database = getProjectDb()
  const id = randomUUID()
  database.prepare(
    `INSERT INTO project_templates (id, name, description, template_data, created_at) VALUES (?, ?, ?, ?, ?)`
  ).run(id, name, description, JSON.stringify({ tasks: templateTasks }), now())
  return {
    id, name, description, taskCount: templateTasks.length, createdAt: now(),
  }
}

export function applyProjectTemplate(templateId: string, projectName: string): Project {
  const database = getProjectDb()
  const row = database.prepare(`SELECT * FROM project_templates WHERE id = ?`).get(templateId) as {
    id: string; name: string; description: string; template_data: string; created_at: number;
  } | undefined
  if (!row) throw new Error('模板不存在')
  const data = JSON.parse(row.template_data) as { tasks?: Array<{
    key: string; parentKey?: string; title: string; description: string; priority: Task['priority'];
    assignee?: TaskAssignee; startOffsetDays?: number; dueOffsetDays?: number;
    executionSubTasks: Array<{ title: string; assignee?: TaskAssignee; startOffsetDays?: number; dueOffsetDays?: number }>;
  }> }
  const tasks = data.tasks ?? []
  const project = createProject({ title: projectName, description: row.description, status: 'planning' })
  const taskByKey = new Map<string, Task>()
  const base = Date.now()
  const pending = [...tasks]
  while (pending.length > 0) {
    const index = pending.findIndex((item) => !item.parentKey || taskByKey.has(item.parentKey))
    if (index < 0) throw new Error('模板 WBS 层级无效')
    const item = pending.splice(index, 1)[0]!
    const created = createTask(project.id, {
      title: item.title, description: item.description, priority: item.priority, assignee: item.assignee,
      parentId: item.parentKey ? taskByKey.get(item.parentKey)!.id : undefined,
      startDate: item.startOffsetDays === undefined ? undefined : base + item.startOffsetDays * 86_400_000,
      dueDate: item.dueOffsetDays === undefined ? undefined : base + item.dueOffsetDays * 86_400_000,
    })
    taskByKey.set(item.key, created)
    for (const subTask of item.executionSubTasks) createExecutionSubTask(created.id, {
      title: subTask.title, assignee: subTask.assignee,
      startDate: subTask.startOffsetDays === undefined ? undefined : base + subTask.startOffsetDays * 86_400_000,
      dueDate: subTask.dueOffsetDays === undefined ? undefined : base + subTask.dueOffsetDays * 86_400_000,
    })
  }
  return project
}

// ===== 用户映射 =====

export function saveUserMapping(input: SaveUserMappingInput): UserMapping {
  const database = getProjectDb()
  const existing = database.prepare(`SELECT * FROM user_mappings WHERE paa_user_id = ?`).get(input.paaUserId) as {
    paa_user_id: string; display_name: string; feishu_user_id: string | null; feishu_union_id: string | null;
    dingtalk_user_id: string | null; dingtalk_union_id: string | null; source: string; updated_at: number;
  } | undefined
  const mapping: UserMapping = {
    paaUserId: input.paaUserId,
    displayName: input.displayName,
    // 仅覆盖入参提供的字段；未提供的保留既有值（避免把另一平台、同名的旧映射清空）
    feishuUserId: input.feishuUserId ?? existing?.feishu_user_id ?? undefined,
    feishuUnionId: input.feishuUnionId ?? existing?.feishu_union_id ?? undefined,
    dingtalkUserId: input.dingtalkUserId ?? existing?.dingtalk_user_id ?? undefined,
    dingTalkUnionId: input.dingTalkUnionId ?? existing?.dingtalk_union_id ?? undefined,
    source: 'manual',
    updatedAt: now(),
  }
  if (existing) {
    database.prepare(
      `UPDATE user_mappings SET display_name = ?, feishu_user_id = ?, feishu_union_id = ?, dingtalk_user_id = ?, dingtalk_union_id = ?, updated_at = ? WHERE paa_user_id = ?`
    ).run(
      mapping.displayName, mapping.feishuUserId ?? null, mapping.feishuUnionId ?? null,
      mapping.dingtalkUserId ?? null, mapping.dingTalkUnionId ?? null, mapping.updatedAt, input.paaUserId
    )
  } else {
    database.prepare(
      `INSERT INTO user_mappings (paa_user_id, display_name, feishu_user_id, feishu_union_id, dingtalk_user_id, dingtalk_union_id, source, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      mapping.paaUserId, mapping.displayName, mapping.feishuUserId ?? null, mapping.feishuUnionId ?? null,
      mapping.dingtalkUserId ?? null, mapping.dingTalkUnionId ?? null, 'manual', mapping.updatedAt
    )
  }
  return mapping
}

export function getUserMapping(paaUserId: string): UserMapping | null {
  const database = getProjectDb()
  const row = database.prepare(`SELECT * FROM user_mappings WHERE paa_user_id = ?`).get(paaUserId) as {
    paa_user_id: string; display_name: string; feishu_user_id: string | null; feishu_union_id: string | null;
    dingtalk_user_id: string | null; dingtalk_union_id: string | null; source: string; updated_at: number;
  } | undefined
  if (!row) return null
  return {
    paaUserId: row.paa_user_id,
    displayName: row.display_name,
    feishuUserId: row.feishu_user_id ?? undefined,
    feishuUnionId: row.feishu_union_id ?? undefined,
    dingtalkUserId: row.dingtalk_user_id ?? undefined,
    dingTalkUnionId: row.dingtalk_union_id ?? undefined,
    source: row.source as UserMapping['source'],
    updatedAt: row.updated_at,
  }
}

export function listUserMappings(): UserMapping[] {
  const database = getProjectDb()
  const rows = database.prepare(`SELECT * FROM user_mappings ORDER BY updated_at DESC`).all() as Array<{
    paa_user_id: string; display_name: string; feishu_user_id: string | null; feishu_union_id: string | null;
    dingtalk_user_id: string | null; dingtalk_union_id: string | null; source: string; updated_at: number;
  }>
  return rows.map((row) => ({
    paaUserId: row.paa_user_id,
    displayName: row.display_name,
    feishuUserId: row.feishu_user_id ?? undefined,
    feishuUnionId: row.feishu_union_id ?? undefined,
    dingtalkUserId: row.dingtalk_user_id ?? undefined,
    dingTalkUnionId: row.dingtalk_union_id ?? undefined,
    source: row.source as UserMapping['source'],
    updatedAt: row.updated_at,
  }))
}

export function deleteUserMapping(paaUserId: string): boolean {
  return getProjectDb().prepare(`DELETE FROM user_mappings WHERE paa_user_id = ?`).run(paaUserId).changes > 0
}

// ===== Members（成员档案） =====

function mapMemberRow(row: {
  member_id: string; kind: string; display_name: string; plain_name: string | null;
  feishu_user_id: string | null; feishu_union_id: string | null;
  dingtalk_user_id: string | null; dingtalk_union_id: string | null;
  department: string | null; source: string; active: number; last_synced_at: number | null; created_at: number;
}): Member {
  return {
    memberId: row.member_id,
    kind: row.kind as MemberKind,
    displayName: row.display_name,
    plainName: row.plain_name ?? undefined,
    feishuUserId: row.feishu_user_id ?? undefined,
    feishuUnionId: row.feishu_union_id ?? undefined,
    dingtalkUserId: row.dingtalk_user_id ?? undefined,
    dingtalkUnionId: row.dingtalk_union_id ?? undefined,
    department: row.department ?? undefined,
    source: row.source as MemberSource,
    active: row.active === 1,
    lastSyncedAt: row.last_synced_at ?? undefined,
    createdAt: row.created_at,
  }
}

/** 新建成员；memberId 省略自动生成，plain_name 自动小写。 */
export function createMember(input: CreateMemberInput): Member {
  const database = getProjectDb()
  const memberId = input.memberId ?? randomUUID()
  const nowTs = now()
  database.prepare(
    `INSERT INTO members
      (member_id, kind, display_name, plain_name, feishu_user_id, feishu_union_id, dingtalk_user_id, dingtalk_union_id, department, source, active, last_synced_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
  ).run(
    memberId, input.kind ?? 'human', input.displayName,
    normalizePlainName(input.displayName),
    input.feishuUserId ?? null, input.feishuUnionId ?? null,
    input.dingtalkUserId ?? null, input.dingtalkUnionId ?? null,
    input.department ?? null, input.source ?? 'sync', nowTs, nowTs
  )
  return getMember(memberId)!
}

function normalizePlainName(name: string): string {
  return name.trim().toLowerCase()
}

/** 按主键读成员；不存在返回 null。 */
export function getMember(memberId: string): Member | null {
  const database = getProjectDb()
  const row = database.prepare(`SELECT * FROM members WHERE member_id = ?`).get(memberId)
  if (!row) return null
  return mapMemberRow(row as Parameters<typeof mapMemberRow>[0])
}

/** 按唯一平台字段查询（union_id 优先级最高）。 */
export function findMember(query: {
  feishuUnionId?: string
  dingtalkUnionId?: string
  feishuUserId?: string
  dingtalkUserId?: string
  displayName?: string
}): Member | null {
  const database = getProjectDb()
  if (query.feishuUnionId) {
    const r = database.prepare(`SELECT * FROM members WHERE feishu_union_id = ?`).get(query.feishuUnionId)
    if (r) return mapMemberRow(r as Parameters<typeof mapMemberRow>[0])
  }
  if (query.dingtalkUnionId) {
    const r = database.prepare(`SELECT * FROM members WHERE dingtalk_union_id = ?`).get(query.dingtalkUnionId)
    if (r) return mapMemberRow(r as Parameters<typeof mapMemberRow>[0])
  }
  if (query.feishuUserId) {
    const r = database.prepare(`SELECT * FROM members WHERE feishu_user_id = ?`).get(query.feishuUserId)
    if (r) return mapMemberRow(r as Parameters<typeof mapMemberRow>[0])
  }
  if (query.dingtalkUserId) {
    const r = database.prepare(`SELECT * FROM members WHERE dingtalk_user_id = ?`).get(query.dingtalkUserId)
    if (r) return mapMemberRow(r as Parameters<typeof mapMemberRow>[0])
  }
  if (query.displayName) {
    const r = database.prepare(`SELECT * FROM members WHERE plain_name = ? LIMIT 1`).get(normalizePlainName(query.displayName))
    if (r) return mapMemberRow(r as Parameters<typeof mapMemberRow>[0])
  }
  return null
}

/** 按显示名查所有同名成员（返回全部、按创建时间稳定排序，供成员同步消歧用）。 */
export function findMembersByName(displayName: string): Member[] {
  const database = getProjectDb()
  const rows = database.prepare(`SELECT * FROM members WHERE plain_name = ? ORDER BY created_at ASC`).all(normalizePlainName(displayName)) as Array<Parameters<typeof mapMemberRow>[0]>
  return rows.map(mapMemberRow)
}

/** 按名字确保成员存在：归一化名字（大小写/空白不敏感）命中返回首个，否则创建 human 成员。任务指派统一入口。 */
export function ensureMemberByName(displayName: string): Member {
  const trimmed = displayName.trim()
  if (!trimmed) throw new Error('成员名字不能为空')
  const key = normalizePersonKey(trimmed)
  const hit = listMembers({ kind: 'human' }).find((m) => normalizePersonKey(m.displayName) === key)
  if (hit) return hit
  return createMember({ kind: 'human', displayName: trimmed, source: 'manual' })
}

/** 更新成员（未提供的字段保留原值；如需清空请显式处理）。 */
export function updateMember(memberId: string, patch: UpdateMemberInput): Member | null {
  const database = getProjectDb()
  const existing = getMember(memberId)
  if (!existing) return null
  const next: Member = {
    ...existing,
    displayName: patch.displayName ?? existing.displayName,
    feishuUserId: patch.feishuUserId ?? existing.feishuUserId,
    feishuUnionId: patch.feishuUnionId ?? existing.feishuUnionId,
    dingtalkUserId: patch.dingtalkUserId ?? existing.dingtalkUserId,
    dingtalkUnionId: patch.dingtalkUnionId ?? existing.dingtalkUnionId,
    department: patch.department ?? existing.department,
    kind: patch.kind ?? existing.kind,
    source: patch.source ?? existing.source,
    active: patch.active ?? existing.active,
  }
  if (patch.displayName) next.plainName = normalizePlainName(patch.displayName)
  database.prepare(
    `UPDATE members SET
       kind = ?, display_name = ?, plain_name = ?,
       feishu_user_id = ?, feishu_union_id = ?, dingtalk_user_id = ?, dingtalk_union_id = ?,
       department = ?, source = ?, active = ?
     WHERE member_id = ?`
  ).run(
    next.kind, next.displayName, next.plainName ?? null,
    next.feishuUserId ?? null, next.feishuUnionId ?? null,
    next.dingtalkUserId ?? null, next.dingtalkUnionId ?? null,
    next.department ?? null, next.source, next.active ? 1 : 0, memberId
  )
  return getMember(memberId)
}

/** 更新同步时间戳（用于增量同步）。 */
export function touchMemberSync(memberId: string): void {
  getProjectDb().prepare(`UPDATE members SET last_synced_at = ? WHERE member_id = ?`).run(now(), memberId)
}

/** 列出成员（支持 kind / activeOnly / 关键字过滤）。 */
export function listMembers(filter: ListMembersFilter = {}): Member[] {
  const database = getProjectDb()
  const conds: string[] = []
  const params: Array<string | number | null> = []
  if (filter.kind) {
    conds.push(`kind = ?`)
    params.push(filter.kind)
  }
  if (filter.activeOnly) {
    conds.push(`active = 1`)
  }
  if (filter.q) {
    conds.push(`plain_name LIKE ?`)
    params.push(`%${normalizePlainName(filter.q)}%`)
  }
  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : ''
  const rows = database.prepare(`SELECT * FROM members ${where} ORDER BY display_name ASC`).all(...params) as Array<Parameters<typeof mapMemberRow>[0]>
  return rows.map(mapMemberRow)
}

/** 删除成员（物理删除）。 */
export function deleteMember(memberId: string): boolean {
  return getProjectDb().prepare(`DELETE FROM members WHERE member_id = ?`).run(memberId).changes > 0
}

// ===== Outbox（钉钉调用失败重试） =====

export function listDingTalkTodoRetries(projectId: string): TodoRetryEvent[] {
  const database = getProjectDb()
  const rows = database.prepare(
    `SELECT * FROM outbox_events
     WHERE project_id = ? AND event_type IN ('dingtalk.create_todo', 'dingtalk.update_todo_status', 'feishu.create_todo', 'feishu.update_todo_status')
       AND status IN ('pending', 'failed', 'processing')
     ORDER BY created_at DESC`
  ).all(projectId) as Array<{
    id: string; project_id: string | null; entity_type: string | null; entity_id: string | null;
    event_type: string | null; retry_count: number; status: string; error_message: string | null; created_at: number;
  }>
  return rows.map((row) => ({
    id: row.id,
    projectId: row.project_id ?? undefined,
    entityType: row.entity_type as TodoRetryEvent['entityType'],
    entityId: row.entity_id ?? '',
    eventType: row.event_type as TodoRetryEvent['eventType'],
    retryCount: row.retry_count,
    status: row.status as TodoRetryEvent['status'],
    errorMessage: row.error_message ?? undefined,
    createdAt: row.created_at,
  }))
}

export function getOutboxEvent(id: string): {
  id: string; projectId?: string; entityType: 'task' | 'subTask'; entityId: string;
  eventType: TodoRetryEvent['eventType']; status: string; retryCount: number; errorMessage?: string;
} | null {
  const database = getProjectDb()
  const row = database.prepare(`SELECT * FROM outbox_events WHERE id = ?`).get(id) as {
    id: string; project_id: string | null; entity_type: string | null; entity_id: string | null;
    event_type: string | null; retry_count: number; status: string; error_message: string | null; created_at: number;
  } | undefined
  if (!row) return null
  return {
    id: row.id,
    projectId: row.project_id ?? undefined,
    entityType: row.entity_type as 'task' | 'subTask',
    entityId: row.entity_id ?? '',
    eventType: row.event_type as TodoRetryEvent['eventType'],
    status: row.status,
    retryCount: row.retry_count,
    errorMessage: row.error_message ?? undefined,
  }
}

export function enqueueOutboxEvent(input: {
  projectId?: string; entityType: 'task' | 'subTask'; entityId: string;
  eventType: TodoRetryEvent['eventType']; errorMessage?: string;
}): string {
  const database = getProjectDb()
  const id = randomUUID()
  database.prepare(
    `INSERT INTO outbox_events (id, project_id, entity_type, entity_id, event_type, retry_count, status, error_message, created_at)
     VALUES (?, ?, ?, ?, ?, 0, 'pending', ?, ?)`
  ).run(id, input.projectId ?? null, input.entityType, input.entityId, input.eventType, input.errorMessage ?? null, now())
  return id
}

export function markOutboxEvent(id: string, status: TodoRetryEvent['status'], errorMessage?: string): boolean {
  const database = getProjectDb()
  const row = database.prepare(`SELECT retry_count FROM outbox_events WHERE id = ?`).get(id) as { retry_count: number } | undefined
  if (!row) return false
  database.prepare(
    `UPDATE outbox_events SET status = ?, error_message = ?, retry_count = ? WHERE id = ?`
  ).run(status, errorMessage ?? null, status === 'failed' ? row.retry_count + 1 : row.retry_count, id)
  return true
}

// ===== 风险评估 =====

export function saveRiskAssessment(input: {
  taskId?: string; subTaskId?: string; projectId: string;
  overallLevel: string; requiresCompletionNotes: boolean; riskItems?: unknown[]; suggestion?: string;
}): string {
  const database = getProjectDb()
  const id = randomUUID()
  database.prepare(
    `INSERT INTO risk_assessments (id, task_id, sub_task_id, project_id, overall_level, requires_completion_notes, risk_items, suggestion, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id, input.taskId ?? null, input.subTaskId ?? null, input.projectId,
    input.overallLevel, input.requiresCompletionNotes ? 1 : 0,
    input.riskItems ? JSON.stringify(input.riskItems) : null, input.suggestion ?? null, now()
  )
  return id
}

export function listRiskAssessments(projectId: string): Array<{
  id: string; taskId?: string; subTaskId?: string; projectId: string;
  overallLevel: string; requiresCompletionNotes: boolean; riskItems?: unknown[]; suggestion?: string; createdAt: number;
}> {
  const database = getProjectDb()
  const rows = database.prepare(
    `SELECT * FROM risk_assessments WHERE project_id = ? ORDER BY created_at DESC`
  ).all(projectId) as Array<{
    id: string; task_id: string | null; sub_task_id: string | null; project_id: string;
    overall_level: string; requires_completion_notes: number; risk_items: string | null; suggestion: string | null; created_at: number;
  }>
  return rows.map((row) => ({
    id: row.id,
    taskId: row.task_id ?? undefined,
    subTaskId: row.sub_task_id ?? undefined,
    projectId: row.project_id,
    overallLevel: row.overall_level,
    requiresCompletionNotes: row.requires_completion_notes === 1,
    riskItems: row.risk_items ? JSON.parse(row.risk_items) : undefined,
    suggestion: row.suggestion ?? undefined,
    createdAt: row.created_at,
  }))
}

// ===== Brief 回执 =====

export interface BriefReceiptRow {
  id: string; task_id: string; project_id: string; union_id: string; brief: string;
  status: string; content: string | null; form_url: string | null;
  created_at: number; responded_at: number | null;
}

export function createBriefReceipt(input: {
  taskId: string; projectId: string; unionId: string; brief: string; formUrl?: string;
}): BriefReceipt {
  const database = getProjectDb()
  const id = randomUUID()
  database.prepare(
    `INSERT INTO brief_receipts (id, task_id, project_id, union_id, brief, status, content, form_url, created_at, responded_at)
     VALUES (?, ?, ?, ?, ?, 'pending', NULL, ?, ?, NULL)`
  ).run(id, input.taskId, input.projectId, input.unionId, input.brief, input.formUrl ?? null, now())
  return getBriefReceipt(id)!
}

export function getBriefReceipt(id: string): BriefReceipt | null {
  const database = getProjectDb()
  const row = database.prepare(`SELECT * FROM brief_receipts WHERE id = ?`).get(id) as BriefReceiptRow | undefined
  return row ? rowToBriefReceipt(row) : null
}

export function listBriefReceiptsByTask(taskId: string): BriefReceipt[] {
  const database = getProjectDb()
  const rows = database.prepare(
    `SELECT * FROM brief_receipts WHERE task_id = ? ORDER BY created_at DESC`
  ).all(taskId) as BriefReceiptRow[]
  return rows.map(rowToBriefReceipt)
}

export function listBriefReceiptsByProject(projectId: string): BriefReceipt[] {
  const database = getProjectDb()
  const rows = database.prepare(
    `SELECT * FROM brief_receipts WHERE project_id = ? ORDER BY created_at DESC`
  ).all(projectId) as BriefReceiptRow[]
  return rows.map(rowToBriefReceipt)
}

export function updateBriefReceipt(id: string, patch: { status?: BriefReceipt['status']; content?: string; respondedAt?: number; formUrl?: string }): BriefReceipt | null {
  const database = getProjectDb()
  const existing = getBriefReceipt(id)
  if (!existing) return null
  database.prepare(
    `UPDATE brief_receipts SET status = ?, content = ?, responded_at = ?, form_url = ? WHERE id = ?`
  ).run(
    patch.status ?? existing.status,
    patch.content !== undefined ? patch.content : existing.content ?? null,
    patch.respondedAt ?? existing.respondedAt ?? null,
    patch.formUrl !== undefined ? patch.formUrl : existing.formUrl ?? null,
    id
  )
  return getBriefReceipt(id)
}

function rowToBriefReceipt(row: BriefReceiptRow): BriefReceipt {
  return {
    id: row.id,
    taskId: row.task_id,
    projectId: row.project_id,
    unionId: row.union_id,
    brief: row.brief,
    status: row.status as BriefReceipt['status'],
    content: row.content ?? undefined,
    formUrl: row.form_url ?? undefined,
    createdAt: row.created_at,
    respondedAt: row.responded_at ?? undefined,
  }
}

// ===== AI 员工（Agent Employee） =====

type AgentEmployeeRow = {
  id: string; name: string; role: string; role_template_id: string | null; avatar: string | null; description: string;
  runtime: string; channel_id: string; model_id: string | null; workspace_id: string | null; workspace_ids: string | null;
  execution_profile: string; permission_mode: string;
  workflow_id: string | null; system_prompt: string | null; skills: string | null; enabled: number; total_tasks: number;
  completed_tasks: number; avg_duration_ms: number | null; failure_count: number;
  created_at: number; updated_at: number;
}

type AgentExecutionRow = {
  owner_command_id: string | null;
  id: string; project_id: string; entity_type: string; entity_id: string; agent_id: string;
  session_id: string; executor: string | null; pilot_command_id: string | null; status: string; prompt: string; result_summary: string | null;
  output_files: string | null; risk_level: string | null; error: string | null;
  requested_permissions: string | null; last_heartbeat_at: number | null;
  capability_version_ids: string | null; capability_content_hash: string | null;
  development_standard_id: string | null; development_standard_version: string | null; development_standard_hash: string | null;
  started_at: number; completed_at: number | null;
}

function rowToAgentEmployee(row: AgentEmployeeRow): AgentEmployee {
  return {
    id: row.id,
    name: row.name,
    role: row.role,
    roleTemplateId: row.role_template_id ?? undefined,
    avatar: row.avatar ?? undefined,
    description: row.description,
    runtime: row.runtime as AgentEmployee['runtime'],
    channelId: row.channel_id,
    modelId: row.model_id ?? undefined,
    workspaceId: row.workspace_id ?? undefined,
    workspaceIds: parseJsonArray(row.workspace_ids).length > 0
      ? parseJsonArray(row.workspace_ids)
      : row.workspace_id ? [row.workspace_id] : [],
    executionProfile: row.execution_profile as AgentEmployee['executionProfile'],
    permissionMode: row.permission_mode as AgentEmployee['permissionMode'],
    workflowId: row.workflow_id ?? undefined,
    systemPrompt: row.system_prompt ?? undefined,
    skills: parseJsonArray(row.skills),
    enabled: row.enabled === 1,
    totalTasks: row.total_tasks,
    completedTasks: row.completed_tasks,
    avgDurationMs: row.avg_duration_ms ?? undefined,
    failureCount: row.failure_count,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function rowToAgentExecution(row: AgentExecutionRow): AgentExecution {
  return {
    id: row.id,
    projectId: row.project_id,
    entityType: row.entity_type as AgentExecution['entityType'],
    entityId: row.entity_id,
    agentId: row.agent_id,
    sessionId: row.session_id,
    executor: (row.executor as AgentExecution['executor']) ?? 'headless',
    pilotCommandId: row.pilot_command_id ?? undefined,
    ownerCommandId: row.owner_command_id ?? undefined,
    status: row.status as AgentExecution['status'],
    prompt: row.prompt,
    resultSummary: row.result_summary ?? undefined,
    outputFiles: parseJsonArray(row.output_files),
    riskLevel: (row.risk_level as AgentExecution['riskLevel']) ?? undefined,
    error: row.error ?? undefined,
    requestedPermissions: parseJsonArray(row.requested_permissions),
    lastHeartbeatAt: row.last_heartbeat_at ?? undefined,
    capabilityVersionIds: parseJsonArray(row.capability_version_ids),
    capabilityContentHash: row.capability_content_hash ?? undefined,
    developmentStandardId: row.development_standard_id ?? undefined,
    developmentStandardVersion: row.development_standard_version ?? undefined,
    developmentStandardHash: row.development_standard_hash ?? undefined,
    startedAt: row.started_at,
    completedAt: row.completed_at ?? undefined,
  }
}

function parseJsonArray(value: string | null): string[] {
  if (!value) return []
  try {
    const parsed = JSON.parse(value)
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
  } catch {
    return []
  }
}

export function listAgentEmployees(): AgentEmployee[] {
  const database = getProjectDb()
  const rows = database.prepare(`SELECT * FROM agent_employees ORDER BY created_at DESC`).all() as AgentEmployeeRow[]
  return rows.map(rowToAgentEmployee)
}

export function getAgentEmployee(id: string): AgentEmployee | null {
  const database = getProjectDb()
  const row = database.prepare(`SELECT * FROM agent_employees WHERE id = ?`).get(id) as AgentEmployeeRow | undefined
  return row ? rowToAgentEmployee(row) : null
}

export function createAgentEmployee(input: CreateAgentEmployeeInput): AgentEmployee {
  const database = getProjectDb()
  const id = randomUUID()
  const now = Date.now()
  database.prepare(
    `INSERT INTO agent_employees
     (id, name, role, role_template_id, avatar, description, runtime, channel_id, model_id, workspace_id, workspace_ids, workflow_id, system_prompt, skills, execution_profile, permission_mode, enabled, total_tasks, completed_tasks, avg_duration_ms, failure_count, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, 0, NULL, 0, ?, ?)`
  ).run(
    id,
    input.name,
    input.role ?? '通用',
    input.roleTemplateId ?? null,
    input.avatar ?? null,
    input.description ?? '',
    input.runtime ?? 'ai-sdk',
    input.channelId,
    input.modelId ?? null,
    input.workspaceIds?.[0] ?? input.workspaceId ?? null,
    JSON.stringify(input.workspaceIds ?? (input.workspaceId ? [input.workspaceId] : [])),
    input.workflowId ?? null,
    input.systemPrompt ?? null,
    JSON.stringify(input.skills ?? []),
    input.executionProfile ?? 'general',
    input.permissionMode ?? 'safe',
    now,
    now,
  )
  return getAgentEmployee(id)!
}

export function updateAgentEmployee(id: string, patch: UpdateAgentEmployeeInput): AgentEmployee | null {
  const database = getProjectDb()
  const existing = getAgentEmployee(id)
  if (!existing) return null
  const merged: AgentEmployee = { ...existing, ...patch, id, createdAt: existing.createdAt, updatedAt: Date.now() }
  database.prepare(
    `UPDATE agent_employees SET
       name = ?, role = ?, role_template_id = ?, avatar = ?, description = ?, runtime = ?, channel_id = ?, model_id = ?,
       workspace_id = ?, workspace_ids = ?, workflow_id = ?, system_prompt = ?, skills = ?, execution_profile = ?, permission_mode = ?, enabled = ?, updated_at = ?
     WHERE id = ?`
  ).run(
    merged.name,
    merged.role,
    merged.roleTemplateId ?? null,
    merged.avatar ?? null,
    merged.description,
    merged.runtime,
    merged.channelId,
    merged.modelId ?? null,
    merged.workspaceIds?.[0] ?? merged.workspaceId ?? null,
    JSON.stringify(merged.workspaceIds ?? (merged.workspaceId ? [merged.workspaceId] : [])),
    merged.workflowId ?? null,
    merged.systemPrompt ?? null,
    JSON.stringify(merged.skills ?? []),
    merged.executionProfile ?? 'general',
    merged.permissionMode ?? 'safe',
    merged.enabled ? 1 : 0,
    merged.updatedAt,
    id,
  )
  return getAgentEmployee(id)
}

export function deleteAgentEmployee(id: string): boolean {
  return getProjectDb().prepare(`DELETE FROM agent_employees WHERE id = ?`).run(id).changes > 0
}

/** 执行完成后更新员工统计（不覆盖手动编辑字段）。 */
export function bumpAgentEmployeeStats(id: string, input: { completed?: boolean; failed?: boolean; durationMs?: number }): void {
  const existing = getAgentEmployee(id)
  if (!existing) return
  const completedTasks = existing.completedTasks + (input.completed ? 1 : 0)
  const failureCount = existing.failureCount + (input.failed ? 1 : 0)
  let avgDurationMs = existing.avgDurationMs
  if (input.durationMs !== undefined && input.durationMs > 0) {
    const base = existing.totalTasks
    avgDurationMs = base > 0
      ? Math.round(((existing.avgDurationMs ?? 0) * base + input.durationMs) / (base + 1))
      : input.durationMs
  }
  getProjectDb().prepare(
    `UPDATE agent_employees SET total_tasks = ?, completed_tasks = ?, avg_duration_ms = ?, failure_count = ?, updated_at = ? WHERE id = ?`
  ).run(existing.totalTasks + 1, completedTasks, avgDurationMs ?? null, failureCount, Date.now(), id)
}

// ===== AI 员工执行记录 =====

export function createAgentExecution(input: CreateAgentExecutionInput): AgentExecution {
  const parent = input.entityType === 'subTask' ? getProjectDb().prepare('SELECT task_id FROM execution_subtasks WHERE id=?').get(input.entityId) as { task_id: string } | undefined : undefined
  if (!input.ownerCommandId) assertNoOwnerBusinessTask(parent?.task_id ?? input.entityId)
  else {
    // 豁免路径：ownerCommandId指向的命令必须可核验且与execution输入全等。
    const command = getProjectDb().prepare('SELECT project_id, source_task_id, employee_id, execution_id, state FROM project_owner_execution_commands WHERE id = ?').get(input.ownerCommandId) as { project_id: string; source_task_id: string; employee_id: string; execution_id: string | null; state: string } | undefined
    if (!command || command.project_id !== input.projectId || command.source_task_id !== input.entityId
      || command.employee_id !== input.agentId || command.execution_id !== input.id
      || !OWNER_COMMAND_LIVE_STATES.has(command.state)) {
      assertNoOwnerBusinessTask(parent?.task_id ?? input.entityId)
    }
  }
  const existingSession = getProjectDb().prepare('SELECT session_id FROM project_owner_business_session_restrictions WHERE session_id=? LIMIT 1').get(input.sessionId)
  const sessionExecutions = getProjectDb().prepare('SELECT id FROM agent_executions WHERE session_id=?').all(input.sessionId) as Array<{ id: string }>
  if (input.sessionId.trim() && (existingSession || sessionExecutions.some(row => hasOwnerBusinessExecutionEvidence(row.id)))) throw new Error('Owner受限会话不能创建其他执行身份')
  const database = getProjectDb()
  const now = input.startedAt ?? Date.now()
  database.prepare(
    `INSERT INTO agent_executions
     (id, project_id, entity_type, entity_id, agent_id, session_id, executor, pilot_command_id, owner_command_id, status, prompt, result_summary, output_files, risk_level, error, requested_permissions, last_heartbeat_at, capability_version_ids, capability_content_hash, development_standard_id, development_standard_version, development_standard_hash, started_at, completed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, '[]', NULL, NULL, ?, NULL, ?, ?, ?, ?, ?, ?, NULL)`
  ).run(
    input.id,
    input.projectId,
    input.entityType,
    input.entityId,
    input.agentId,
    input.sessionId,
    input.executor ?? 'headless',
    input.pilotCommandId ?? null,
    input.ownerCommandId ?? null,
    input.status ?? 'queued',
    input.prompt,
    JSON.stringify(input.requestedPermissions ?? []),
    JSON.stringify(input.capabilityVersionIds ?? []),
    input.capabilityContentHash ?? null,
    input.developmentStandardId ?? null,
    input.developmentStandardVersion ?? null,
    input.developmentStandardHash ?? null,
    now,
  )
  return getAgentExecution(input.id)!
}

export function getAgentExecution(id: string): AgentExecution | null {
  const database = getProjectDb()
  const row = database.prepare(`SELECT * FROM agent_executions WHERE id = ?`).get(id) as AgentExecutionRow | undefined
  return row ? rowToAgentExecution(row) : null
}

/** 按 sessionId 反查 AI 员工执行（workflow 执行 sessionId 形如 `workflow:<runId>`）。 */
export function getAgentExecutionBySessionId(sessionId: string): AgentExecution | null {
  const database = getProjectDb()
  const row = database.prepare(`SELECT * FROM agent_executions WHERE session_id = ? LIMIT 1`).get(sessionId) as AgentExecutionRow | undefined
  return row ? rowToAgentExecution(row) : null
}

export function updateAgentExecution(id: string, patch: Partial<Omit<AgentExecution, 'id' | 'projectId' | 'entityType' | 'entityId' | 'agentId' | 'pilotCommandId' | 'startedAt'>>): AgentExecution | null {
  const database = getProjectDb()
  const existing = getAgentExecution(id)
  if (!existing) return null
  if (hasOwnerBusinessExecutionEvidence(id)) {
    preserveOwnerBusinessSessionEvidence(existing.sessionId)
    if (patch.sessionId !== undefined || patch.status === 'queued' || patch.status === 'running' || patch.status === 'completed' || patch.prompt !== undefined || patch.requestedPermissions !== undefined || patch.capabilityVersionIds !== undefined || patch.capabilityContentHash !== undefined) throw new Error('Owner业务执行不能更换会话、能力或变为运行/完成')
  }
  const merged: AgentExecution = { ...existing, ...patch, id: existing.id }
  database.prepare(
    `UPDATE agent_executions SET
       session_id = ?, status = ?, result_summary = ?, output_files = ?, risk_level = ?, error = ?,
       requested_permissions = ?, last_heartbeat_at = ?, completed_at = ?, prompt = ?, capability_version_ids = ?, capability_content_hash = ?,
       development_standard_id = ?, development_standard_version = ?, development_standard_hash = ?
     WHERE id = ?`
  ).run(
    merged.sessionId,
    merged.status,
    merged.resultSummary ?? null,
    JSON.stringify(merged.outputFiles ?? []),
    merged.riskLevel ?? null,
    merged.error ?? null,
    JSON.stringify(merged.requestedPermissions ?? []),
    merged.lastHeartbeatAt ?? null,
    merged.completedAt ?? null,
    merged.prompt,
    JSON.stringify(merged.capabilityVersionIds ?? []),
    merged.capabilityContentHash ?? null,
    merged.developmentStandardId ?? null,
    merged.developmentStandardVersion ?? null,
    merged.developmentStandardHash ?? null,
    id,
  )
  return getAgentExecution(id)
}

export function listAgentExecutionsByEntity(entityType: 'task' | 'subTask', entityId: string): AgentExecution[] {
  const database = getProjectDb()
  const rows = database.prepare(
    `SELECT * FROM agent_executions WHERE entity_type = ? AND entity_id = ? ORDER BY started_at DESC`
  ).all(entityType, entityId) as AgentExecutionRow[]
  return rows.map(rowToAgentExecution)
}

export function listRunningAgentExecutions(): AgentExecution[] {
  const database = getProjectDb()
  const rows = database.prepare(
    `SELECT * FROM agent_executions WHERE status IN ('queued', 'running') ORDER BY started_at ASC`
  ).all() as AgentExecutionRow[]
  return rows.map(rowToAgentExecution)
}

export function listAgentExecutionsByAgent(agentId: string, limit = 50): AgentExecution[] {
  const database = getProjectDb()
  const rows = database.prepare(
    `SELECT * FROM agent_executions WHERE agent_id = ? ORDER BY started_at DESC LIMIT ?`
  ).all(agentId, limit) as AgentExecutionRow[]
  return rows.map(rowToAgentExecution)
}

export function listAgentExecutionsByProject(projectId: string): AgentExecution[] {
  const database = getProjectDb()
  const rows = database.prepare(
    `SELECT * FROM agent_executions WHERE project_id = ? ORDER BY started_at DESC`
  ).all(projectId) as AgentExecutionRow[]
  return rows.map(rowToAgentExecution)
}

type CapabilityVersionRow = {
  id: string; agent_id: string; parent_version_id: string | null; version_number: number; scope: string; workspace_id: string | null;
  content: string; content_hash: string; status: string; source: string; created_at: number; activated_at: number | null; retired_at: number | null;
}
type LearningSampleRow = {
  id: string; agent_id: string; execution_id: string; project_id: string; task_id: string; workspace_id: string | null; capability_version_ids: string;
  outcome: string; evidence_summary: string; privacy_status: string; created_at: number; labeled_at: number | null;
}

function rowToCapabilityVersion(row: CapabilityVersionRow): import('./project-types').AgentEmployeeCapabilityVersion {
  return { id: row.id, agentId: row.agent_id, parentVersionId: row.parent_version_id ?? undefined, versionNumber: row.version_number, scope: row.scope as import('./project-types').AgentEmployeeCapabilityScope, workspaceId: row.workspace_id ?? undefined, content: row.content, contentHash: row.content_hash, status: row.status as import('./project-types').AgentEmployeeCapabilityStatus, source: row.source as 'manual' | 'evolution', createdAt: row.created_at, activatedAt: row.activated_at ?? undefined, retiredAt: row.retired_at ?? undefined }
}

export function listAgentEmployeeCapabilityVersions(agentId: string): import('./project-types').AgentEmployeeCapabilityVersion[] {
  return (getProjectDb().prepare('SELECT * FROM agent_employee_capability_versions WHERE agent_id = ? ORDER BY version_number DESC').all(agentId) as CapabilityVersionRow[]).map(rowToCapabilityVersion)
}

export function getActiveAgentEmployeeCapabilityVersions(agentId: string, workspaceId?: string): import('./project-types').AgentEmployeeCapabilityVersion[] {
  const rows = getProjectDb().prepare('SELECT * FROM agent_employee_capability_versions WHERE agent_id = ? AND status = ? AND (scope = ? OR (scope = ? AND workspace_id = ?)) ORDER BY version_number ASC').all(agentId, 'active', 'role', 'workspace', workspaceId ?? null) as CapabilityVersionRow[]
  return rows.map(rowToCapabilityVersion)
}

export function createAgentEmployeeCapabilityVersion(input: Omit<import('./project-types').AgentEmployeeCapabilityVersion, 'id' | 'createdAt'>): import('./project-types').AgentEmployeeCapabilityVersion {
  const database = getProjectDb()
  const id = randomUUID()
  const timestamp = Date.now()
  database.prepare('INSERT INTO agent_employee_capability_versions (id, agent_id, parent_version_id, version_number, scope, workspace_id, content, content_hash, status, source, created_at, activated_at, retired_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(id, input.agentId, input.parentVersionId ?? null, input.versionNumber, input.scope, input.workspaceId ?? null, input.content, capabilityDigest(input.content), input.status, input.source, timestamp, input.activatedAt ?? null, input.retiredAt ?? null)
  const row = getProjectDb().prepare('SELECT * FROM agent_employee_capability_versions WHERE id = ?').get(id) as CapabilityVersionRow
  return rowToCapabilityVersion(row)
}

/**
 * 能力依赖图：只用显式 ID 关联 role / workspace 版本，不从名称推断关系。
 * 用于判断替换某个 role 版本时，哪些工作区版本与其父链相关。
 */
export function getAgentEmployeeCapabilityDependencyGraph(agentId: string): { nodes: Array<{ id: string; scope: string; workspaceId?: string; versionNumber: number; status: string; parentVersionId?: string }>; blockedBy: Array<{ workspaceVersionId: string; roleVersionId: string }> } {
  const versions = listAgentEmployeeCapabilityVersions(agentId)
  const nodes = versions.map((version) => ({ id: version.id, scope: version.scope, workspaceId: version.workspaceId, versionNumber: version.versionNumber, status: version.status, parentVersionId: version.parentVersionId }))
  const roleIds = new Set(versions.filter((version) => version.scope === 'role').map((version) => version.id))
  // 工作区版本的父链指向 role 版本时，视为显式依赖。
  const blockedBy = versions
    .filter((version) => version.scope === 'workspace' && version.parentVersionId && roleIds.has(version.parentVersionId))
    .map((version) => ({ workspaceVersionId: version.id, roleVersionId: version.parentVersionId! }))
  return { nodes, blockedBy }
}

export function adoptAgentEmployeeCapabilityVersion(
  input: Omit<import('./project-types').AgentEmployeeCapabilityVersion, 'id' | 'createdAt' | 'status' | 'activatedAt'>,
  options: { validateEvidence?: () => void; auditReason?: string } = {},
): import('./project-types').AgentEmployeeCapabilityVersion {
  const { detectCapabilityConflicts, formatConflictMessage, hasBlockingConflict } = require('./agent-employee-capability-conflict') as typeof import('./agent-employee-capability-conflict')
  const database = getProjectDb()
  let adopted: import('./project-types').AgentEmployeeCapabilityVersion | undefined

  database.transaction(() => {
    options.validateEvidence?.()
    // 冲突检查必须与 CAS 和写入处于同一事务，避免检查后 peer 被并发替换。
    const activeRows = database.prepare("SELECT * FROM agent_employee_capability_versions WHERE agent_id = ? AND status = 'active'").all(input.agentId) as CapabilityVersionRow[]
    const activeVersions = activeRows.map(rowToCapabilityVersion)
    const sameScope = activeVersions.find((version) => version.scope === input.scope && (version.workspaceId ?? undefined) === input.workspaceId)

    // 有父版本时必须精确匹配当前 active；无父版本只允许真正的空基线。
    if (input.parentVersionId ? sameScope?.id !== input.parentVersionId : Boolean(sameScope)) {
      throw new Error('能力版本已变化，请基于当前版本重新评测后再推广')
    }

    const candidatePairs = input.scope === 'workspace'
      ? [{ roleContent: activeVersions.find((version) => version.scope === 'role')?.content, workspaceContent: input.content }]
      : [
        { roleContent: input.content, workspaceContent: undefined },
        ...activeVersions
          .filter((version) => version.scope === 'workspace')
          .map((version) => ({ roleContent: input.content, workspaceContent: version.content })),
      ]
    for (const pair of candidatePairs) {
      const findings = detectCapabilityConflicts(pair)
      if (hasBlockingConflict(findings)) throw new Error(`能力组合校验未通过：\n${formatConflictMessage(findings)}`)
    }

    const auditReason = options.auditReason?.trim()
    if (input.source === 'evolution' && (!auditReason || auditReason.length > 1000)) throw new Error('能力推广必须记录审批理由，且不能超过 1000 字')

    const timestamp = Date.now()
    if (sameScope) {
      const result = database.prepare("UPDATE agent_employee_capability_versions SET status = 'superseded', retired_at = ? WHERE id = ? AND status = 'active'").run(timestamp, sameScope.id)
      if (result.changes !== 1) throw new Error('能力版本已变化，请基于当前版本重新评测后再推广')
    }

    const id = randomUUID()
    database.prepare('INSERT INTO agent_employee_capability_versions (id, agent_id, parent_version_id, version_number, scope, workspace_id, content, content_hash, status, source, created_at, activated_at, retired_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
      id,
      input.agentId,
      input.parentVersionId ?? null,
      input.versionNumber,
      input.scope,
      input.workspaceId ?? null,
      input.content,
      capabilityDigest(input.content),
      'active',
      input.source,
      timestamp,
      timestamp,
      input.retiredAt ?? null,
    )
    const row = database.prepare('SELECT * FROM agent_employee_capability_versions WHERE id = ?').get(id) as CapabilityVersionRow
    adopted = rowToCapabilityVersion(row)
    if (input.source === 'evolution') {
      database.prepare("INSERT INTO agent_employee_capability_audits (id, agent_id, scope, workspace_id, from_version_id, to_version_id, action, reason, actor_id, created_at) VALUES (?, ?, ?, ?, ?, ?, 'adopt', ?, 'local-user', ?)").run(
        randomUUID(), input.agentId, input.scope, input.workspaceId ?? null, input.parentVersionId ?? 'baseline', id, auditReason!, timestamp,
      )
    }
  })()

  return adopted!
}

export function getAgentEmployeeCapabilityObservations(agentId: string): import('./project-types').AgentEmployeeCapabilityObservation[] {
  const versionIds = listAgentEmployeeCapabilityVersions(agentId).map((version) => version.id)
  const executions = getProjectDb().prepare('SELECT status, capability_version_ids, started_at, completed_at FROM agent_executions WHERE agent_id = ?').all(agentId) as Array<{ status: string; capability_version_ids: string | null; started_at: number; completed_at: number | null }>
  const samples = getProjectDb().prepare('SELECT capability_version_ids, outcome, privacy_status FROM agent_employee_learning_samples WHERE agent_id = ?').all(agentId) as Array<{ capability_version_ids: string; outcome: string; privacy_status: string }>
  return versionIds.map((versionId) => {
    const matchedExecutions = executions.filter((execution) => parseJsonArray(execution.capability_version_ids).includes(versionId))
    const matchedSamples = samples.filter((sample) => parseJsonArray(sample.capability_version_ids).includes(versionId))
    return {
      versionId,
      executionCount: matchedExecutions.length,
      completedCount: matchedExecutions.filter((item) => item.status === 'completed').length,
      failedCount: matchedExecutions.filter((item) => item.status === 'failed').length,
      cancelledCount: matchedExecutions.filter((item) => item.status === 'cancelled').length,
      staleCount: matchedExecutions.filter((item) => item.status === 'stale').length,
      acceptedSamples: matchedSamples.filter((item) => item.outcome === 'accepted').length,
      changesRequestedSamples: matchedSamples.filter((item) => item.outcome === 'changes_requested').length,
      failedSamples: matchedSamples.filter((item) => item.outcome === 'failed').length,
      cancelledSamples: matchedSamples.filter((item) => item.outcome === 'cancelled').length,
      pendingSamples: matchedSamples.filter((item) => item.privacy_status === 'pending').length,
      sanitizedSamples: matchedSamples.filter((item) => item.privacy_status === 'sanitized').length,
      excludedSamples: matchedSamples.filter((item) => item.privacy_status === 'excluded').length,
      lastExecutedAt: matchedExecutions.length ? Math.max(...matchedExecutions.map((item) => item.completed_at ?? item.started_at)) : undefined,
    }
  })
}

/**
 * 版本健康指标：只陈述本地记录，不冒充外部质量结论。
 * 取消不计入自动负向信号，样本量不足时明确返回 null 并要求更多观察。
 */
export function getAgentEmployeeCapabilityHealth(agentId: string, windowDays = 30, now = Date.now()): import('./project-types').AgentEmployeeCapabilityHealth[] {
  const since = now - windowDays * 24 * 60 * 60 * 1000
  const executions = getProjectDb().prepare('SELECT status, capability_version_ids, started_at, completed_at FROM agent_executions WHERE agent_id = ?').all(agentId) as Array<{ status: string; capability_version_ids: string | null; started_at: number; completed_at: number | null }>
  const samples = getProjectDb().prepare('SELECT capability_version_ids, outcome, privacy_status, created_at FROM agent_employee_learning_samples WHERE agent_id = ?').all(agentId) as Array<{ capability_version_ids: string; outcome: string; privacy_status: string; created_at: number }>
  const observedExecutions = executions.filter((execution) => (execution.completed_at ?? execution.started_at) >= since)
  const observedSamples = samples.filter((sample) => sample.created_at >= since)
  // 人工判断来自项目链，执行完成不能代替业务验收；仅纳入已脱敏且未排除的样本。
  const allHumanSamples = listAgentEmployeeLearningSamples(agentId).filter((sample) => sample.privacyStatus === 'sanitized' && sample.outcome !== 'manual_excluded')
  const humanSamples = allHumanSamples.filter((sample) => sample.createdAt >= since)
  const noiseFloor = calculateReworkNoiseFloor(allHumanSamples.flatMap((sample) => sample.ownerJudgment ? [{ at: sample.createdAt, outcome: sample.ownerJudgment.outcome }] : []), now)
  const versions = listAgentEmployeeCapabilityVersions(agentId)
  const statsFor = (versionId: string) => {
    const matchedExecutions = observedExecutions.filter((execution) => parseJsonArray(execution.capability_version_ids).includes(versionId))
    const matchedSamples = observedSamples.filter((sample) => parseJsonArray(sample.capability_version_ids).includes(versionId))
    const eligibleHumanSamples = humanSamples.filter((sample) => sample.capabilityVersionIds.includes(versionId))
    const eligible = matchedSamples.filter((sample) => sample.privacy_status !== 'excluded' && sample.outcome !== 'manual_excluded')
    const executionDecided = eligible.filter((sample) => sample.privacy_status === 'sanitized' && sample.outcome !== 'cancelled')
    const failed = executionDecided.filter((sample) => sample.outcome === 'failed').length
    // 执行状态只描述运行结果；返工率必须来自已核验的本机 Owner 判断。
    const ownerDecisions = eligibleHumanSamples.filter((sample) => sample.capabilityVersionIds.includes(versionId) && sample.ownerJudgment)
    const ownerRework = ownerDecisions.filter((sample) => sample.ownerJudgment?.outcome === 'changes_requested').length
    const cancelled = eligible.filter((sample) => sample.outcome === 'cancelled').length
    const ratio = (value: number, total: number): number | null => total === 0 ? null : Math.round((value / total) * 1000) / 1000
    return {
      executionCount: matchedExecutions.length,
      reworkRate: ratio(ownerRework, ownerDecisions.length),
      failureRate: ratio(failed, executionDecided.length),
      cancellationRate: ratio(cancelled, eligible.length),
      decidedSampleCount: ownerDecisions.length,
      executionDecidedSampleCount: executionDecided.length,
      humanJudgmentEligibleCount: eligibleHumanSamples.length,
      humanAcceptedCount: eligibleHumanSamples.filter((sample) => sample.ownerJudgment?.outcome === 'business_accepted').length,
      humanChangesRequestedCount: eligibleHumanSamples.filter((sample) => sample.ownerJudgment?.outcome === 'changes_requested').length,
      // 两类信号分别要求各自样本充足，避免运行状态替代人工判断。
      sampleSufficient: ownerDecisions.length >= 5,
      executionSampleSufficient: executionDecided.length >= 5,
      reworkNoiseFloor: noiseFloor.standardDeviation,
      historicalReworkRate: noiseFloor.meanReworkRate,
      noiseFloorMode: noiseFloor.mode,
      noiseFloorWindowCount: noiseFloor.windowCount,
      reworkDeltaExceedsNoiseFloor: null,
      lastExecutedAt: matchedExecutions.length ? Math.max(...matchedExecutions.map((item) => item.completed_at ?? item.started_at)) : undefined,
    }
  }
  return versions.map((version) => {
    const stats = statsFor(version.id)
    // 同 scope 对比：优先父版本，否则取同 scope 下最近的另一个版本作为参照。
    const sameScope = versions.filter((item) => item.id !== version.id && item.scope === version.scope && item.workspaceId === version.workspaceId)
    const comparison = version.parentVersionId && versions.some((item) => item.id === version.parentVersionId)
      ? versions.find((item) => item.id === version.parentVersionId)!
      : sameScope.sort((left, right) => right.versionNumber - left.versionNumber)[0]
    if (!comparison) return { versionId: version.id, windowDays, ...stats, comparisonComparable: false }
    const comparisonStats = statsFor(comparison.id)
    const delta = (current: number | null, base: number | null): number | null => current === null || base === null ? null : Math.round((current - base) * 1000) / 1000
    const reworkRateDelta = delta(stats.reworkRate, comparisonStats.reworkRate)
    const comparisonComparable = stats.sampleSufficient && comparisonStats.sampleSufficient
    return {
      versionId: version.id,
      windowDays,
      ...stats,
      comparisonVersionId: comparison.id,
      reworkRateDelta,
      failureRateDelta: delta(stats.failureRate, comparisonStats.failureRate),
      // 双方都样本充足才认为可比，避免用极小样本制造“改善”错觉。
      comparisonComparable,
      reworkDeltaExceedsNoiseFloor: comparisonComparable && stats.noiseFloorMode === 'historical' && stats.reworkNoiseFloor !== null && reworkRateDelta !== null
        ? Math.abs(reworkRateDelta) > stats.reworkNoiseFloor
        : null,
    }
  })
}

/**
 * 保留期预览：只计算“会被清理”的对象与数量，不删除任何数据。
 * 保留期未配置（null）时始终返回空，确保默认不清理。
 */
export function previewAgentEmployeeLearningSampleRetention(agentId: string, retentionDays: number | null, now = Date.now()): { total: number; expired: number; expiredIds: string[]; cutoff?: number } {
  const total = (getProjectDb().prepare('SELECT COUNT(*) AS count FROM agent_employee_learning_samples WHERE agent_id = ?').get(agentId) as { count: number }).count
  if (retentionDays === null) return { total, expired: 0, expiredIds: [] }
  if (!Number.isInteger(retentionDays) || retentionDays < 1) throw new Error('保留期必须是大于 0 的整数天')
  const cutoff = now - retentionDays * 24 * 60 * 60 * 1000
  const rows = getProjectDb().prepare('SELECT id FROM agent_employee_learning_samples WHERE agent_id = ? AND created_at < ? ORDER BY created_at ASC').all(agentId, cutoff) as Array<{ id: string }>
  return { total, expired: rows.length, expiredIds: rows.map((row) => row.id), cutoff }
}

/** 显式删除已过期样本；调用方必须先展示预览并取得用户确认。 */
export function deleteAgentEmployeeLearningSamples(ids: string[]): number {
  if (ids.length === 0) return 0
  const database = getProjectDb()
  const placeholders = ids.map(() => '?').join(',')
  const result = database.prepare(`DELETE FROM agent_employee_learning_samples WHERE id IN (${placeholders})`).run(...ids)
  return typeof result.changes === 'number' ? result.changes : 0
}

/**
 * 回滚影响预览：只描述“会与不会”发生什么，不修改任何数据。
 * 历史执行绑定冻结版本，永远不受回滚影响。
 */
function validateRestoredCapability(current: ReturnType<typeof rowToCapabilityVersion>, parent?: CapabilityVersionRow) {
  if (current.parentVersionId && (!parent || parent.status !== 'superseded' || parent.scope !== current.scope ||
    (parent.workspace_id ?? undefined) !== current.workspaceId)) throw new Error('父版本缺失或范围已变，无法回滚')
  const restored = listAgentEmployeeCapabilityVersions(current.agentId).filter(v => v.status === 'active' && v.id !== current.id)
  if (parent) restored.push({ ...rowToCapabilityVersion(parent), status: 'active' })
  const workspaces = current.scope === 'role'
    ? new Set([undefined, ...restored.map(v => v.workspaceId)]) : new Set([current.workspaceId])
  for (const workspace of workspaces) {
    capabilityRequest(current.agentId, workspace, restored.filter(v => v.scope === 'role' || v.workspaceId === workspace))
  }
}

export function previewAgentEmployeeCapabilityRollback(agentId: string, versionId: string): import('./project-types').AgentEmployeeCapabilityRollbackPreview {
  const database = getProjectDb()
  const row = database.prepare('SELECT * FROM agent_employee_capability_versions WHERE id = ? AND agent_id = ?').get(versionId, agentId) as CapabilityVersionRow | undefined
  if (!row) throw new Error('能力版本不存在')
  const version = rowToCapabilityVersion(row)
  if (version.status !== 'active') throw new Error('只能预览当前 active 能力版本的回滚影响')
  const parent = version.parentVersionId
    ? database.prepare('SELECT * FROM agent_employee_capability_versions WHERE id = ? AND agent_id = ?').get(version.parentVersionId, agentId) as CapabilityVersionRow | undefined
    : undefined
  validateRestoredCapability(version, parent)
  const activeExecutions = (database.prepare("SELECT COUNT(*) AS count FROM agent_executions WHERE agent_id = ? AND status IN ('queued','running')").get(agentId) as { count: number }).count
  // 回滚按 scope 生效，同 scope 的工作区版本不会自动改变。
  const dependencies = version.scope === 'role'
    ? getAgentEmployeeCapabilityDependencyGraph(agentId).blockedBy.filter((edge) => edge.roleVersionId === version.id).length
    : 0
  return {
    versionId: version.id,
    scope: version.scope,
    workspaceId: version.workspaceId,
    targetVersionId: parent?.id,
    targetVersionNumber: parent?.version_number,
    // 无父版本时回到基线，即不再附加任何能力文本。
    targetIsBaseline: !parent,
    activeExecutionCount: activeExecutions,
    dependentWorkspaceVersionCount: dependencies,
    historicalExecutionsUnaffected: true,
    note: '回滚只影响后续任务；进行中的执行保持已冻结版本，历史执行不会被改写。',
  }
}

export function rollbackAgentEmployeeCapabilityVersion(agentId: string, versionId: string, reason: string): import('./project-types').AgentEmployeeCapabilityRollbackAudit {
  const trimmedReason = reason.trim()
  if (!trimmedReason || trimmedReason.length > 1000) throw new Error('回滚原因不能为空且不能超过 1000 字符')
  const database = getProjectDb()
  let audit: import('./project-types').AgentEmployeeCapabilityRollbackAudit | undefined
  database.transaction(() => {
    const currentRow = database.prepare('SELECT * FROM agent_employee_capability_versions WHERE id = ? AND agent_id = ?').get(versionId, agentId) as CapabilityVersionRow | undefined
    if (!currentRow) throw new Error('能力版本不存在')
    const current = rowToCapabilityVersion(currentRow)
    if (current.status !== 'active') throw new Error('只能回滚当前 active 能力版本')
    const parentRow = current.parentVersionId
      ? database.prepare('SELECT * FROM agent_employee_capability_versions WHERE id = ? AND agent_id = ?').get(current.parentVersionId, agentId) as CapabilityVersionRow | undefined
      : undefined
    validateRestoredCapability(current, parentRow)
    const timestamp = Date.now()
    database.prepare("UPDATE agent_employee_capability_versions SET status = 'rolled_back', retired_at = ? WHERE id = ?").run(timestamp, current.id)
    if (parentRow) database.prepare("UPDATE agent_employee_capability_versions SET status = 'active', activated_at = ?, retired_at = NULL WHERE id = ?").run(timestamp, parentRow.id)
    const id = randomUUID()
    database.prepare("INSERT INTO agent_employee_capability_audits (id, agent_id, scope, workspace_id, from_version_id, to_version_id, action, reason, actor_id, created_at) VALUES (?, ?, ?, ?, ?, ?, 'rollback', ?, 'local-user', ?)").run(id, agentId, current.scope, current.workspaceId ?? null, current.id, parentRow?.id ?? null, trimmedReason, timestamp)
    audit = { id, agentId, scope: current.scope, workspaceId: current.workspaceId, fromVersionId: current.id, toVersionId: parentRow?.id, reason: trimmedReason, actorId: 'local-user', createdAt: timestamp }
  })()
  return audit!
}

export function listAgentEmployeeCapabilityRollbackAudits(agentId: string): import('./project-types').AgentEmployeeCapabilityRollbackAudit[] {
  const rows = getProjectDb().prepare("SELECT * FROM agent_employee_capability_audits WHERE agent_id = ? AND action = 'rollback' ORDER BY created_at DESC").all(agentId) as Array<{ id: string; agent_id: string; scope: string; workspace_id: string | null; from_version_id: string; to_version_id: string | null; reason: string; actor_id: string; created_at: number }>
  return rows.map((row) => ({ id: row.id, agentId: row.agent_id, scope: row.scope as import('./project-types').AgentEmployeeCapabilityScope, workspaceId: row.workspace_id ?? undefined, fromVersionId: row.from_version_id, toVersionId: row.to_version_id ?? undefined, reason: row.reason, actorId: row.actor_id, createdAt: row.created_at }))
}

export function createAgentEmployeeLearningSample(input: Omit<import('./project-types').AgentEmployeeLearningSample, 'id' | 'createdAt'>): import('./project-types').AgentEmployeeLearningSample {
  const id = randomUUID()
  const timestamp = Date.now()
  // 只在样本创建时从权威任务解析一次，随后冻结；任务后续改绑不会改写历史样本。
  const taskWorkspaceId = getTask(input.taskId)?.workspaceId
  const workspaceId = input.workspaceId ?? taskWorkspaceId
  getProjectDb().prepare('INSERT OR IGNORE INTO agent_employee_learning_samples (id, agent_id, execution_id, project_id, task_id, workspace_id, capability_version_ids, outcome, evidence_summary, privacy_status, created_at, labeled_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(id, input.agentId, input.executionId, input.projectId, input.taskId, workspaceId ?? null, JSON.stringify(input.capabilityVersionIds), input.outcome, input.evidenceSummary, input.privacyStatus, timestamp, input.labeledAt ?? null)
  const row = getProjectDb().prepare('SELECT * FROM agent_employee_learning_samples WHERE execution_id = ?').get(input.executionId) as LearningSampleRow
  return { id: row.id, agentId: row.agent_id, executionId: row.execution_id, projectId: row.project_id, taskId: row.task_id, workspaceId: row.workspace_id ?? undefined, capabilityVersionIds: parseJsonArray(row.capability_version_ids), outcome: row.outcome as import('./project-types').AgentEmployeeLearningOutcome, evidenceSummary: row.evidence_summary, privacyStatus: row.privacy_status as 'pending' | 'sanitized' | 'excluded', createdAt: row.created_at, labeledAt: row.labeled_at ?? undefined }
}

export function listAgentEmployeeLearningSamples(agentId: string): import('./project-types').AgentEmployeeLearningSample[] {
  const database = getProjectDb()
  const rows = database.prepare('SELECT * FROM agent_employee_learning_samples WHERE agent_id = ? ORDER BY created_at DESC').all(agentId) as LearningSampleRow[]
  const chains = new Map<string, import('@gravitas/shared').ProjectChain | null>()
  return rows.map((row) => {
    if (!chains.has(row.project_id)) {
      const record = database.prepare('SELECT payload FROM project_chain_revisions WHERE project_id = ? ORDER BY revision DESC LIMIT 1').get(row.project_id) as { payload: string } | undefined
      chains.set(row.project_id, record ? JSON.parse(record.payload) as import('@gravitas/shared').ProjectChain : null)
    }
    const chain = chains.get(row.project_id)
    const matchingDraft = (item: NonNullable<typeof chain>['events'][number]) => chain?.draftHistory?.find((draft) =>
      draft.id === item.entityId && draft.version === item.version && draft.taskId === row.task_id && draft.executionId === row.execution_id && draft.execution?.id === row.execution_id && draft.execution.agentId === row.agent_id)
    const event = [...(chain?.events ?? [])].reverse().find((item) =>
      (item.action === 'accept' || item.action === 'reject' || item.action === 'auto_accept') && matchingDraft(item))
    // 当前只有本机公共入口固定 local-user；其他身份是否真实由人操作尚无可核验证据。
    // 先选择最新关联事件，不能跳过未知身份后误用更早的判断。
    const ownerJudgment = event && event.action !== 'auto_accept' && event.actor === 'local-user' && matchingDraft(event)?.responsibilities?.reviewerId === event.actor ? {
      outcome: event.action === 'accept' ? 'business_accepted' as const : 'changes_requested' as const,
      ...(event.reasonCode ? { reasonCode: event.reasonCode } : {}),
      deliveryId: event.entityId, deliveryVersion: event.version, actor: event.actor, eventId: event.id, at: event.at,
    } : undefined
    return { id: row.id, agentId: row.agent_id, executionId: row.execution_id, projectId: row.project_id, taskId: row.task_id, workspaceId: row.workspace_id ?? undefined, capabilityVersionIds: parseJsonArray(row.capability_version_ids), outcome: row.outcome as import('./project-types').AgentEmployeeLearningOutcome, evidenceSummary: row.evidence_summary, privacyStatus: row.privacy_status as 'pending' | 'sanitized' | 'excluded', createdAt: row.created_at, labeledAt: row.labeled_at ?? undefined, ...(ownerJudgment ? { ownerJudgment } : {}) }
  })
}

export function reviewAgentEmployeeLearningSample(id: string, evidenceSummary: string): import('./project-types').AgentEmployeeLearningSample | null {
  const summary = evidenceSummary.trim()
  if (!summary || summary.length > reviewLimit) throw new Error(`审核摘要不能为空且不能超过 ${reviewLimit} 字符`)
  parseCorrection(summary)
  const database = getProjectDb()
  const existing = database.prepare('SELECT * FROM agent_employee_learning_samples WHERE id = ?').get(id) as LearningSampleRow | undefined
  if (!existing) return null
  if (existing.privacy_status === 'excluded') throw new Error('已排除的学习样本不能重新启用')
  database.prepare("UPDATE agent_employee_learning_samples SET evidence_summary = ?, privacy_status = 'sanitized', labeled_at = ? WHERE id = ?").run(summary, Date.now(), id)
  const row = database.prepare('SELECT * FROM agent_employee_learning_samples WHERE id = ?').get(id) as LearningSampleRow
  return { id: row.id, agentId: row.agent_id, executionId: row.execution_id, projectId: row.project_id, taskId: row.task_id, workspaceId: row.workspace_id ?? undefined, capabilityVersionIds: parseJsonArray(row.capability_version_ids), outcome: row.outcome as import('./project-types').AgentEmployeeLearningOutcome, evidenceSummary: row.evidence_summary, privacyStatus: row.privacy_status as 'pending' | 'sanitized' | 'excluded', createdAt: row.created_at, labeledAt: row.labeled_at ?? undefined }
}

export function excludeAgentEmployeeLearningSample(id: string): import('./project-types').AgentEmployeeLearningSample | null {
  const database = getProjectDb()
  database.prepare("UPDATE agent_employee_learning_samples SET outcome = 'manual_excluded', privacy_status = 'excluded', labeled_at = ? WHERE id = ?").run(Date.now(), id)
  const row = database.prepare('SELECT * FROM agent_employee_learning_samples WHERE id = ?').get(id) as LearningSampleRow | undefined
  return row ? { id: row.id, agentId: row.agent_id, executionId: row.execution_id, projectId: row.project_id, taskId: row.task_id, workspaceId: row.workspace_id ?? undefined, capabilityVersionIds: parseJsonArray(row.capability_version_ids), outcome: row.outcome as import('./project-types').AgentEmployeeLearningOutcome, evidenceSummary: row.evidence_summary, privacyStatus: row.privacy_status as 'pending' | 'sanitized' | 'excluded', createdAt: row.created_at, labeledAt: row.labeled_at ?? undefined } : null
}

// ===== sync_meta（跨平台同步元信息，持久化到 DB 防重启丢失） =====

/** 读取一条同步元信息（不存在返回 null）。 */
export function getSyncMeta(key: string): string | null {
  const database = getProjectDb()
  const row = database.prepare(`SELECT value FROM sync_meta WHERE key = ?`).get(key) as { value: string } | undefined
  return row?.value ?? null
}

/** 写入一条同步元信息（存在则覆盖）。 */
export function setSyncMeta(key: string, value: string): void {
  const database = getProjectDb()
  database.prepare(
    `INSERT INTO sync_meta (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  ).run(key, value, Date.now())
}
