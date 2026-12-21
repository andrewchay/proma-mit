import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PROJECT_IPC_CHANNELS, type OwnerWorkbenchSnapshot, type ProjectOwnerGoalResult } from '@gravitas/shared'
import { buildElectronMock } from './testing/electron-mock'
import { buildProjectViewModel } from '../../renderer/components/projects/project-owner-workbench-model'

mock.module('electron', () => buildElectronMock())
const directory = mkdtempSync(join(tmpdir(), 'owner-workbench-'))
process.env.PROMA_TEST_CONFIG_DIR = directory
const store = await import('./project-sqlite-store')
const { registerProjectOwnerGoalIpcHandlers } = await import('./project-owner-goal-ipc')
const { saveProjectOwnerGoalDraft } = await import('./project-owner-goal-service')
const { appendOwnerManagementMessage } = await import('./project-owner-management-store')
const { getProjectOwnerPlanningContext, saveProjectOwnerPlanDraft, confirmProjectOwnerPlanDraft } = await import('./project-owner-plan-service')
const { prepareOwnerPublication } = await import('./project-owner-publication')

type Result = ProjectOwnerGoalResult<OwnerWorkbenchSnapshot>
let readIpc: (event: unknown, request: unknown) => Result
beforeAll(async () => {
  await store.initProjectDb()
  registerProjectOwnerGoalIpcHandlers({ handle: (channel, handler) => {
    if (channel === PROJECT_IPC_CHANNELS.GET_OWNER_WORKBENCH) readIpc = handler as typeof readIpc
  } })
})
afterAll(() => { store.closeProjectDb(); rmSync(directory, { recursive: true, force: true }) })

function read(projectId: string) {
  const result = readIpc(null, { projectId })
  if (!result.ok) throw new Error(result.error.message)
  return result.value
}

// 41 个项目使用真实 SQLite。性能预算另由 project-owner-load-budget.test.ts 断言。
test('Given 1、10、30 个项目 When 读取真实 SQLite 摘要 Then 任务和执行状态只来自各自项目', () => {
  for (const count of [1, 10, 30]) {
    const projects = Array.from({ length: count }, (_, i) => store.createProject({ title: `项目 ${count}.${i}`, description: '', status: 'planning' }))
    for (const [index, project] of projects.entries()) {
      const task = store.createTask(project.id, { title: project.title + ' 的任务', description: '', assignee: { userId: 'agent-owner', displayName: '员工' } })
      if (index % 3 === 0) {
        const run = store.createAgentExecution({ id: randomUUID(), projectId: project.id, entityType: 'task', entityId: task.id, agentId: 'employee', sessionId: '', prompt: '仅留在运行账本', status: 'queued' })
        store.updateAgentExecution(run.id, { status: 'failed', error: '工作区离线', completedAt: Date.now() })
      }
      if (index % 3 === 1) store.createAgentExecution({ id: randomUUID(), projectId: project.id, entityType: 'task', entityId: task.id, agentId: 'employee', sessionId: 'live', prompt: '仅留在运行账本', status: 'running' })
      const snapshot = read(project.id)
      expect(snapshot.errors).toEqual([])
      expect(snapshot.tasks).toMatchObject([{ id: task.id, title: project.title + ' 的任务', responsibility: 'owner' }])
      const row = buildProjectViewModel(project, { snapshot })
      expect(row.status).toBe(index % 3 === 0 ? 'blocked' : index % 3 === 1 ? 'running' : 'planning')
      expect(row.progress).toEqual({ completed: 0, total: 1, percent: 0 })
      expect(JSON.stringify(snapshot)).not.toContain('仅留在运行账本')
    }
  }
  expect(readIpc(null, { projectId: 'missing' }).ok).toBe(false)
  expect(readIpc(null, { projectId: 'p', taskId: 'unsupported' }).ok).toBe(false)
}, 15_000)

test('Given 已查看项目 When 新任务落盘、后台刷新并重启 Then 摘要只包含上次查看之后的本项目变化', async () => {
  const project = store.createProject({ title: '项目变化', description: '' })
  const other = store.createProject({ title: '其他项目', description: '' })
  const original = store.createTask(project.id, { title: '原任务', description: '' })
  const first = readIpc(null, { projectId: project.id, visit: true })
  expect(first.ok).toBe(true)
  if (!first.ok) throw new Error(first.error.message)
  expect(first.value.visit?.changes.map(item => item.id)).toContain(original.id)
  await new Promise(resolve => setTimeout(resolve, 4))
  const recent = store.createTask(project.id, { title: '新任务', description: '' })
  store.createTask(other.id, { title: '另一个项目的任务', description: '' })
  expect(read(project.id).visit).toBeUndefined()
  store.closeProjectDb()
  await store.initProjectDb()
  const second = readIpc(null, { projectId: project.id, visit: true })
  expect(second.ok).toBe(true)
  if (!second.ok) throw new Error(second.error.message)
  expect(second.value.visit?.previousAt).toBe(first.value.visit?.through)
  expect(second.value.visit?.changes.map(item => item.id)).toEqual([recent.id])
})

test('Given 自定义完成状态和历史内部规划 When 读取任务 Then 进度以业务任务为准并保留归档数据', () => {
  const project = store.createProject({ title: '业务任务', description: '' })
  const task = store.createTask(project.id, { title: '业务', description: '' })
  const subTask = store.createExecutionSubTask(task.id, { title: '待核对子任务' })!
  const status = store.createTaskStatus(project.id, { name: '评审闭环', stateGroup: 'completed' })
  store.updateTask(task.id, { status: status.id })
  const carrier = store.createTask(project.id, { title: '历史规划载体', description: '' })
  const execution = store.createAgentExecution({ id: 'historic-planning-run', projectId: project.id, entityType: 'task', entityId: carrier.id, agentId: 'owner', sessionId: 'history', prompt: 'private' })
  store.getProjectDb().prepare('INSERT INTO project_owner_planning_run_receipts (id, execution_id, capture_hash, payload) VALUES (?, ?, ?, ?)')
    .run('historic-receipt', execution.id, 'fixture', '{}')

  const archive = store.archiveProject(project.id)!
  const snapshot = read(project.id)
  expect(snapshot.errors).toEqual([])
  expect(snapshot.tasks?.map(item => item.id)).toEqual([task.id, subTask.id])
  expect(snapshot.tasks?.[1]).toMatchObject({ parentId: task.id, executionSubTask: true })
  const row = buildProjectViewModel(archive, { snapshot })
  expect(row.status).toBe('archived')
  expect(row.progress).toEqual({ completed: 1, total: 1, percent: 100 })
  expect(row.decisions).toHaveLength(0)
  expect(store.restoreProject(project.id)?.archivedAt).toBeUndefined()
  expect(read(project.id).tasks).toEqual(snapshot.tasks)
})

test('Given 当前版本已由 Owner 交付 When 用户可选验收或准备发布 Then 保留对应版本与授权依据', () => {
  const project = store.createProject({ title: '交付项目', description: '' })
  const goal = saveProjectOwnerGoalDraft(project.id, 0, { objective: '完成可验收成果' })
  const plan = saveProjectOwnerPlanDraft(project.id, goal.revision, 0, {
    expectedContextFingerprint: getProjectOwnerPlanningContext(project.id).fingerprint,
    summary: '交付说明', assumptions: [], risks: [], changeReason: '首次提交',
    steps: [{ key: 'brief', title: '梳理需求', outcome: '需求简报', acceptanceCriteria: ['范围明确'], dependencies: [], roleKey: 'requirements-analyst' }],
  })
  expect(read(project.id).decisions).toEqual([{ id: `plan:${plan.revision}`, title: '审阅当前方案' }])
  confirmProjectOwnerPlanDraft(project.id, goal.revision, plan.revision)
  expect(read(project.id).decisions).toEqual([])
  const content = '成果完整正文'
  const artifactHash = createHash('sha256').update(content).digest('hex')
  const message = appendOwnerManagementMessage({ projectId: project.id, eventId: 'workbench-delivery', role: 'assistant', kind: 'delivery', content: '交付通知',
    delivery: { schemaVersion: 1, planVersion: plan.planVersion, items: [
      { stepKey: 'brief', title: '简报', acceptanceCriteria: ['范围明确'], content, artifactHash, ownerDecision: '符合标准', reviewerSummary: '通过' },
    ] } })
  const reference = { messageId: message.id, artifactHash, stepKey: 'brief' }
  expect(read(project.id)).toMatchObject({ delivery: 'delivered', latestDeliveryAt: message.createdAt, decisions: [] })
  appendOwnerManagementMessage({ projectId: project.id, eventId: 'workbench-accepted', role: 'user', kind: 'conversation', content: '通过',
    goalRevision: goal.revision, deliveryReference: reference, deliveryReviewDecision: 'accepted' })
  expect(read(project.id).delivery).toBe('accepted')

  store.getProjectDb().prepare("INSERT INTO project_owner_external_sources(id,project_id,platform,bot_id,kind,target,sender_id) VALUES (?,?,'feishu','bot','chat',?,'sender')")
    .run('destination', project.id, 'chat-fixture')
  const publication = prepareOwnerPublication(project.id, reference, 'destination')
  const snapshot = read(project.id)
  expect(snapshot.errors).toEqual([])
  expect(snapshot.decisions).toMatchObject([{ id: publication.id, title: '确认对外发布', destination: 'deliveries', publication: { reference, destinationId: 'destination' } }])
  expect(JSON.stringify(snapshot)).not.toContain(content)
  const archived = store.archiveProject(project.id)!
  expect(archived.archivedAt).toBeTruthy()
  expect(read(project.id).decisions).toEqual([])
})
