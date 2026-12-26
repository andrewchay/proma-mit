import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PROJECT_IPC_CHANNELS as channels } from '@gravitas/shared'
import { closeProjectDb, createProject, deleteProject, getProjectDb, initProjectDb } from './project-sqlite-store'
import { registerProjectOwnerGoalIpcHandlers } from './project-owner-goal-ipc'

const dir = mkdtempSync(join(tmpdir(), 'owner-audit-'))
const previous = process.env.PROMA_TEST_CONFIG_DIR
const handlers = new Map<string, (event: unknown, request: unknown) => unknown>()
beforeAll(async () => {
  process.env.PROMA_TEST_CONFIG_DIR = dir
  await initProjectDb()
  registerProjectOwnerGoalIpcHandlers({ handle: (name, handler) => handlers.set(name, handler) })
})
afterAll(() => {
  closeProjectDb()
  if (previous === undefined) delete process.env.PROMA_TEST_CONFIG_DIR
  else process.env.PROMA_TEST_CONFIG_DIR = previous
  rmSync(dir, { recursive: true, force: true })
})

const read = (request: unknown) => handlers.get(channels.GET_OWNER_AUDIT)!(null, request)
const save = (request: unknown) => handlers.get(channels.SAVE_OWNER_AUDIT)!(null, request)
const project = () => createProject({ title: '人工核对', description: '' }).id
const answer = 'a'.repeat(64)
const before = { key: '1'.repeat(64), count: 1, reason: 'approve', minutes: 1.5, passed: true, missed: false }
const pair = { kind: 'policy', series: 1, matched: true, before, after: { ...before, key: '2'.repeat(64) } }

test('人工分钟与配对分别持久化，重开旧项目数据库仍能读取，跨项目隔离，删除项目级联清理', async () => {
  const projectId = project(), other = project()
  const minutes = { projectId, kind: 'minutes' }, trials = { projectId, kind: 'trials' }
  expect(read(minutes)).toEqual({ ok: true, value: { revision: 0, data: {} } })
  expect(save({ ...minutes, expectedRevision: 0, data: { [answer]: 0 } })).toMatchObject({ ok: true })
  expect(save({ ...trials, expectedRevision: 0, data: [pair] })).toMatchObject({ ok: true })
  closeProjectDb()
  await initProjectDb()
  expect(read(minutes)).toEqual({ ok: true, value: { revision: 1, data: { [answer]: 0 } } })
  expect(read(trials)).toEqual({ ok: true, value: { revision: 1, data: [pair] } })
  expect(read({ ...trials, projectId: other })).toEqual({ ok: true, value: { revision: 0, data: [] } })
  expect(deleteProject(projectId)).toBe(true)
  expect(getProjectDb().prepare('SELECT * FROM project_owner_manual_audit WHERE project_id=?').all(projectId)).toHaveLength(0)
  expect(read(minutes)).toMatchObject({ ok: false })
})

test('并发旧版本不能覆盖新值，清空后保留版本，损坏记录禁止读写', () => {
  const scope = { projectId: project(), kind: 'minutes' }
  const write = { ...scope, expectedRevision: 0, data: { [answer]: 2.5 } }
  expect(save(write)).toMatchObject({ ok: true })
  expect(save({ ...write, data: {} })).toMatchObject({ ok: false, error: { code: 'conflict' } })
  expect(save({ ...scope, expectedRevision: 1, data: {} })).toEqual({ ok: true, value: { revision: 2, data: {} } })
  expect(save(write)).toMatchObject({ ok: false })
  getProjectDb().prepare("UPDATE project_owner_manual_audit SET payload='[]' WHERE project_id=?").run(scope.projectId)
  expect(read(scope)).toMatchObject({ ok: false })
  expect(save({ ...write, expectedRevision: 2 })).toMatchObject({ ok: false })
})

test('拒绝越界身份、私有正文、伪造费用、无效分钟及复用回执，失败不落库', () => {
  const projectId = project(), request = { projectId, kind: 'trials', data: [pair], expectedRevision: 0 }
  for (const data of [[{ ...pair, price: 1 }], [{ ...pair, series: -1 }], [{ ...pair, matched: false }],
    [{ ...pair, after: before }], [pair, pair], [{ ...pair, after: { ...pair.after, minutes: Infinity } }], [null], {}]) {
    expect(save({ ...request, data })).toMatchObject({ ok: false })
  }
  for (const data of [null, { text: '原文' }, { [answer]: -1 }, { [answer]: '2' }, []]) {
    expect(save({ ...request, kind: 'minutes', data })).toMatchObject({ ok: false })
  }
  for (const change of [{ kind: 'other' }, { projectId: 'missing' }, { actor: 'system' }, { expectedRevision: -1 }]) {
    expect(save({ ...request, ...change })).toMatchObject({ ok: false })
  }
  expect(read({ projectId, kind: 'trials' })).toEqual({ ok: true, value: { revision: 0, data: [] } })
})

test('旧配对共用部分回执时允许一次迁移，移除或追加不冲突记录仍可保存，不能再复用', () => {
  const scope = { projectId: project(), kind: 'trials' }
  const repeat = { ...pair, before: pair.after, after: { ...before, key: '3'.repeat(64) } }
  const extra = { ...pair, before: { ...before, key: '4'.repeat(64) }, after: { ...before, key: '5'.repeat(64) } }
  const original = [pair, repeat]
  expect(save({ ...scope, expectedRevision: 0, data: original })).toMatchObject({ ok: false })
  expect(save({ ...scope, expectedRevision: 0, legacy: true, data: original })).toMatchObject({ ok: true })
  expect(read(scope)).toMatchObject({ ok: true, value: { data: original } })
  expect(save({ ...scope, expectedRevision: 1, legacy: true, data: [] })).toMatchObject({ ok: false })
  expect(save({ ...scope, expectedRevision: 1, data: [...original, extra] })).toMatchObject({ ok: true })
  expect(save({ ...scope, expectedRevision: 2, data: [repeat, extra] })).toMatchObject({ ok: true })
  expect(save({ ...scope, expectedRevision: 3, data: [pair, repeat, extra] })).toMatchObject({ ok: false })
})
