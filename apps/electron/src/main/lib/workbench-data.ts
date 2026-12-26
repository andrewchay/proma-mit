import { randomUUID } from 'node:crypto'
import { constants, existsSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import { Worker } from 'node:worker_threads'
import type { WorkbenchReading, WorkbenchReadRequest } from '@gravitas/shared'
import { digest, readingRows } from './workbench-file-source'

type Query = Extract<WorkbenchReadRequest, { kind: 'sqlite' }>

// 内置读取器不接收插件路径、任意 SQL 或脚本。只把用户选择的静态副本交给隔离线程。
export const sqliteReader = {
  id: 'local.sqlite', version: 1, objects: ['sqlite', 'sqlite3', 'db'],
  permissions: ['read'], runtime: 'worker', unload: 'abort-and-revoke',
} as const

const queryWorker = `
const { workerData, parentPort } = require('node:worker_threads')
const { bytes, table, column, value, driver } = workerData
require(driver)().then(SQL => {
  const db = new SQL.Database(bytes)
  try {
    db.run('PRAGMA trusted_schema = OFF')
    db.run('PRAGMA query_only = ON')
    const run = (sql, args) => db.exec(sql, args)[0]?.values || []
    if (!run("SELECT 1 FROM pragma_table_list WHERE schema='main' AND type='table' AND name=?", [table]).length) throw Error()
    const schema = run("SELECT name, hidden FROM pragma_table_xinfo(?) LIMIT 33", [table])
    if (schema.some(row => row[1] !== 0)) throw Error()
    const fields = schema.map(r => r[0])
    if (!fields.length || fields.length>32 || column && !fields.includes(column)) throw Error()
    const where = column ? ' WHERE "' + column + '" COLLATE BINARY = ?' : ''
    const stmt = db.prepare('SELECT * FROM main."' + table + '"' + where + ' LIMIT ?', column ? [value,101] : [101])
    try {
      const rows = []
      while (stmt.step()) {
        const values = stmt.get(null, { useBigInt: true })
        rows.push(values.map((v,i)=>fields[i]+'='+ (v instanceof Uint8Array ? '[二进制]' : String(v).slice(0,500))).join(' · '))
      }
      parentPort.postMessage(rows)
    } finally { stmt.free() }
  } finally { db.close() }
}).catch(()=>parentPort.postMessage(null))
`

export async function readLocalTable(path: string, request: Query, signal: AbortSignal, timeout = 3000): Promise<WorkbenchReading> {
  signal.throwIfAborted()
  const { table, column, value } = request
  const valid = (s: unknown): s is string => typeof s === 'string' && /^[\p{L}_][\p{L}\p{N}_]{0,63}$/u.test(s)
  if (!valid(table) || /^sqlite_/i.test(table) || (column !== undefined || value !== undefined) &&
    (!valid(column) || typeof value !== 'string' || value.length > 256 || value.includes('\0'))) throw new Error('请检查表名和筛选参数')
  if (!sqliteReader.objects.some(ext => '.' + ext === extname(path).toLowerCase())) throw new Error('请选择 SQLite 副本')
  const clean = () => !['-wal', '-journal'].some(suffix => existsSync(path + suffix))
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  let bytes: Buffer
  try {
    const before = await file.stat()
    if (!before.isFile() || !clean() || before.size > 16 * 1024 * 1024) throw new Error('请选择 16 MB 以内的已关闭 SQLite 副本')
    bytes = Buffer.alloc(before.size)
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0)
    const after = await file.stat()
    if (bytesRead !== before.size || before.size !== after.size || before.ctimeMs !== after.ctimeMs || !clean()
      || bytes.toString('ascii', 0, 16) !== 'SQLite format 3\0') throw new Error('数据库无效或正在变化')
  } finally { await file.close() }
  signal.throwIfAborted()
  let cleanup: (() => void) | undefined
  const data = await new Promise<string[]>((resolve, reject) => {
    const worker = new Worker(queryWorker, {
      eval: true, workerData: { bytes, table, column, value, driver: require.resolve('sql.js/dist/sql-asm.js') },
    })
    const cancel = () => reject(new Error('只读插件已卸载'))
    const timer = setTimeout(() => reject(new Error('只读查询超时')), timeout)
    signal.addEventListener('abort', cancel, { once: true })
    worker.once('message', rows => Array.isArray(rows) ? resolve(rows) : reject(new Error('请选择存在的普通表及列，最多 32 列，不含隐藏列或生成列')))
    worker.once('error', () => reject(new Error('只读插件运行失败')))
    worker.once('exit', () => reject(new Error('只读插件已停止')))
    cleanup = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
      void worker.terminate()
    }
  }).finally(() => cleanup?.())
  signal.throwIfAborted()
  if (!data.length) throw new Error('没有匹配行')
  const parsed = readingRows()
  data.slice(0, 100).forEach((line, i) => parsed.add(table + ' · 结果第 ' + (i + 1) + ' 行', line))
  const gaps = ['仅查询静态副本，每字段最多 500 字符，省略二进制', ...parsed.gaps]
  if (data.length > 100) gaps.push('仅含前 100 行')
  return {
    kind: 'connector', label: basename(path) + ' · ' + table, rows: parsed.rows,
    snapshot: {
      snapshotId: randomUUID(), capturedAt: Date.now(), sourceId: 'sqlite-' + digest(JSON.stringify([path, table, column, value])),
      version: digest(bytes), contentDigest: digest(JSON.stringify(parsed.rows)), coverage: 'partial', missingReasons: gaps,
    },
  }
}
