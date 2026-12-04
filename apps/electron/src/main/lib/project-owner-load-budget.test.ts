import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildElectronMock } from './testing/electron-mock'

mock.module('electron', () => buildElectronMock())
const directory = mkdtempSync(join(tmpdir(), 'owner-load-fixture-'))
process.env.PROMA_TEST_CONFIG_DIR = directory
const store = await import('./project-sqlite-store')
const goals = await import('./project-owner-goal-service')
const management = await import('./project-owner-management-store')
const projection = await import('./project-owner-state-projection')
const { listOwnerReconcileProjects } = await import('./project-owner-management-loop')
const { getOwnerManagementConversation } = await import('./project-owner-management-questions')
beforeAll(() => store.initProjectDb())
afterAll(() => { store.closeProjectDb(); rmSync(directory, { recursive: true, force: true }) })

function measure<T>(fn: () => T) {
  const original = store.getProjectDb().prepare
  const db = store.getProjectDb()
  let reads = 0, writes = 0
  db.prepare = (query: string) => {
    if (/^\s*(SELECT|WITH)\b/i.test(query)) reads++
    else if (/^\s*(UPDATE|INSERT|DELETE)\b/i.test(query)) writes++
    return original.call(db, query)
  }
  const start = performance.now()
  try {
    const value = fn()
    return { value, reads, writes, ms: performance.now() - start }
  } finally { db.prepare = original }
}
function project(title: string) {
  const item = store.createProject({ title, description: '' })
  goals.saveProjectOwnerGoalDraft(item.id, 0, { objective: '完成项目交付' })
  for (const event of management.listPendingOwnerManagementEvents(item.id)) management.consumeOwnerManagementEvent(event)
  return item
}

test('Given相同项目和历史 When首屏摘要与按需调度替代旧路径 Then只读取有限数据且空闲周期不写投影', () => {
  const active = Array.from({ length: 5 }, (_, i) => project('活跃项目 ' + i))
  const shown = active[0]!
  for (let i = 0; i < 150; i++) management.appendOwnerManagementMessage({
    projectId: shown.id, eventId: 'fixture-message-' + i, role: 'assistant', kind: 'reply', content: '历史消息',
  })
  for (const item of active) projection.reconcileOwnerStateProjection(item.id, 100)
  const oldFirstScreen = measure(() => getOwnerManagementConversation(shown.id))
  const firstScreen = measure(() => getOwnerManagementConversation(shown.id, 'summary'))
  expect(firstScreen.value.messages.length).toBeLessThan(oldFirstScreen.value.messages.length)
  expect(firstScreen.value.olderMessagesAvailable).toBe(true)
  const archived = Array.from({ length: 35 }, (_, i) => project('已归档项目 ' + i))
  for (const item of archived) store.archiveProject(item.id)
  const archivedFirstScreen = measure(() => getOwnerManagementConversation(shown.id, 'summary'))
  expect(archivedFirstScreen.reads).toBe(firstScreen.reads)
  expect(archivedFirstScreen.value.messages).toHaveLength(firstScreen.value.messages.length)

  const oldSweep = measure(() => {
    for (const item of store.listProjects(false)) {
      if (management.getOwnerManager(item.id)?.status !== 'active') continue
      // 旧周期每次生成向量并更新投影时间，即使哈希相同。
      projection.buildOwnerStateVector(item.id)
      store.getProjectDb().prepare('UPDATE project_owner_state_projections SET updated_at = updated_at WHERE project_id = ?').run(item.id)
    }
  })
  const pendingSweep = measure(() => {
    for (const id of listOwnerReconcileProjects('pending')) projection.reconcileOwnerStateProjection(id, 150)
  })
  expect(pendingSweep.writes).toBe(0)
  expect(pendingSweep.reads).toBeLessThan(oldSweep.reads)
  const recovery = measure(() => listOwnerReconcileProjects('recovery').map(id => projection.reconcileOwnerStateProjection(id, 200)))
  expect(recovery.value).toHaveLength(5)
  expect(recovery.writes).toBe(0)
  expect(projection.readOwnerStateProjection(shown.id)?.lastReconciledAt).toBe(100)

  const before = goals.getProjectOwnerGoalDraft(shown.id)!
  goals.saveProjectOwnerGoalDraft(shown.id, before.revision, { objective: '核对交付版本' })
  expect(listOwnerReconcileProjects('pending')).toEqual([shown.id])
  const all = getOwnerManagementConversation(shown.id, 'history')
  expect(all.messages.length).toBeGreaterThan(100)
  expect(store.listAgentExecutionsByProject(shown.id)).toHaveLength(0)
  console.info('[Owner SQLite 验收]', JSON.stringify({ firstScreen: { baselineMessages: oldFirstScreen.value.messages.length, summaryMessages: firstScreen.value.messages.length,
    baselineMs: oldFirstScreen.ms, summaryMs: firstScreen.ms, readsBeforeArchive: firstScreen.reads, readsAfterArchive: archivedFirstScreen.reads },
    idleSweep: { baseline: oldSweep, pending: pendingSweep }, modelRequests: 0 }))
})
