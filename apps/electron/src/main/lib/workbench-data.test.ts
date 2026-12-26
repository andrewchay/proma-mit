import { afterAll, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readLocalTable } from './workbench-data'

const root = mkdtempSync(join(tmpdir(), 'g51-'))
const path = join(root, '回归.db')
const db = new Database(path)
db.exec('CREATE TABLE 留存 (月份 TEXT, 比例 TEXT); CREATE VIEW 视图 AS SELECT * FROM 留存;')
for (let i = 0; i < 105; i++) db.run('INSERT INTO 留存 VALUES (?,?)', [String(i), '68%'])
db.exec('CREATE TABLE 生成列(a TEXT, g TEXT GENERATED ALWAYS AS (a), b TEXT)')
db.close()
afterAll(() => rmSync(root, { recursive: true, force: true }))
const query = { kind: 'sqlite' as const, table: '留存' }
const signal = new AbortController().signal

test('SQLite 精确筛选和行数边界，不改源文件', async () => {
  const original = readFileSync(path)
  const all = await readLocalTable(path, query, signal)
  expect(all.rows).toHaveLength(100)
  expect(all.snapshot.missingReasons).toContain('仅含前 100 行')
  const result = await readLocalTable(path, { ...query, column: '月份', value: '2' }, signal)
  expect(result.rows.map(r => r.text)).toEqual(['月份=2 · 比例=68%'])
  expect(readFileSync(path).equals(original)).toBe(true)
})
test('只允许普通表，条件作为值传入，超时和卸载均停止', async () => {
  await expect(readLocalTable(path, { ...query, table: '生成列' }, signal)).rejects.toThrow('普通表')
  await expect(readLocalTable(path, { ...query, table: '视图' }, signal)).rejects.toThrow('普通表')
  await expect(readLocalTable(path, { ...query, table: '留存;' }, signal)).rejects.toThrow('参数')
  await expect(readLocalTable(path, { ...query, column: '月份', value: "2' OR '1'='1" }, signal)).rejects.toThrow('没有匹配')
  await expect(readLocalTable(path, query, signal, 1)).rejects.toThrow('超时')
  await expect(readLocalTable(path, query, AbortSignal.abort())).rejects.toThrow()
})

test('精确筛选不继承表的忽略大小写规则，长整数不丢精度', async () => {
  const copy = join(root, '精确.db')
  const db = new Database(copy)
  db.exec(`CREATE TABLE 项目 (代码 TEXT COLLATE NOCASE, 编号 INTEGER);
    INSERT INTO 项目 VALUES ('ABC', 9007199254740993), ('abc', 2);`)
  db.close()
  const result = await readLocalTable(copy, { ...query, table: '项目', column: '代码', value: 'ABC' }, signal)
  expect(result.rows.map(row => row.text)).toEqual(['代码=ABC · 编号=9007199254740993'])
})
