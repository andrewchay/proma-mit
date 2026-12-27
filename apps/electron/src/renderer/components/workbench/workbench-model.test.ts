import { expect, test } from 'bun:test'
import type { AgentSessionMeta, OwnerWorkbenchSnapshot, WorkspaceFileEvent } from '@gravitas/shared'
import { buildProjectViewModel, type WorkbenchProject } from '../projects/project-owner-workbench-model'
import { homeFocus, nextWorkbenchFollowUp, pendingWorkbenchItems, recentWorkbenchActivity, recentWorkbenchItems } from './workbench-model'

const project: WorkbenchProject = { id: 'p1', title: '资料复核', status: 'active', description: '', createdAt: 1, updatedAt: 2 }
const session: AgentSessionMeta = { id: 's1', title: '整理报告', createdAt: 1, updatedAt: 30, workspaceId: 'ws1' }

test('只汇总当前项目的待决策、权威验收和待批准的外发记录', () => {
  const row = buildProjectViewModel(project, { snapshot: {
    projectId: project.id, planChanges: [],
    decisions: [{ id: 'q1', title: '确认资料范围', taskId: 'source-task' }],
    schedule: { projectId: project.id, state: 'waiting', taskId: 'execution-step', nextAction: 'await_business_acceptance',
      reason: '等待业务验收', committedCostMicros: 0, reservedCostMicros: 0, runReservations: 0 },
    errors: [],
  } })
  const approval = { id: 'approval', targetId: 'draft', kind: 'publish' as const, platform: 'xiaohongshu' as const,
    summary: '审核发布申请', status: 'pending_approval' as const, requestedAt: 20, attempts: 0 }
  const items = pendingWorkbenchItems([row, { ...row, project: { ...project, id: 'archived', archivedAt: 2 } }],
    [approval, { ...approval, id: 'done', status: 'approved' }])
  expect(items.map(item => item.category)).toEqual(['decision', 'acceptance', 'approval'])
  expect(items[0]?.target).toEqual({ kind: 'project', projectId: 'p1', taskId: 'source-task', focus: 'discussion' })
  // 执行步骤 ID 不是 Owner 对话关联的业务任务 ID。
  expect(items[1]?.target).toEqual({ kind: 'project', projectId: 'p1', taskId: undefined, focus: 'decisions' })
  expect(items[2]?.target).toEqual({ kind: 'approval', actionId: 'approval' })
})

test('只用有路径证据的文件打开 Review，旧相对路径回来源会话', () => {
  const event: WorkspaceFileEvent = {
    id: 'new', sessionId: session.id, at: 10, action: 'write', filePath: 'output/report.html', resolvedPath: '/original/output/report.html',
  }
  const result = recentWorkbenchItems([session, { ...session, id: 'archived', archived: true }], [], new Set(), [
    event,
    { ...event, id: 'older', at: 8, resolvedPath: undefined },
    { ...event, id: 'legacy', at: 9, filePath: 'legacy.md', resolvedPath: undefined },
    { ...event, id: 'archived-event', at: 11, sessionId: 'archived' },
    { ...event, id: 'gone', at: 12, action: 'delete', filePath: '/original/gone.md', resolvedPath: undefined },
  ], new Map([[session.id, { filePath: '/original/gone.md', previewOnly: true }]]))
  expect(result.files.map(item => item.title)).toEqual(['report.html', 'legacy.md'])
  expect(result.files[0]?.target).toEqual({ kind: 'file', sessionId: session.id, filePath: '/original/output/report.html' })
  expect(result.files[1]?.target).toEqual({ kind: 'session', mode: 'agent', sessionId: session.id })
  expect(result.conversations.map(item => item.title)).toEqual(['整理报告'])
})

test('接下来使用真实的定时检查，跳过暂停、排队和条件唤醒', () => {
  const dueAt = 4000
  const scheduled = { id: 'scheduled', state: 'scheduled' as const, check: '检查回执', dueAt }
  const snapshot: OwnerWorkbenchSnapshot = { projectId: project.id, decisions: [], errors: [], planChanges: [], followUp: scheduled }
  const projects = [
    buildProjectViewModel({ ...project, id: 'paused' }, { snapshot: { ...snapshot, projectId: 'paused', followUp: { ...scheduled, dueAt: 1000 }, paused: true } }),
    buildProjectViewModel({ ...project, id: 'queued' }, { snapshot: { ...snapshot, projectId: 'queued', followUp: { ...scheduled, dueAt: 2000, state: 'queued' } } }),
    buildProjectViewModel({ ...project, id: 'conditional' }, { snapshot: { ...snapshot, projectId: 'conditional', followUp: { ...scheduled, dueAt: 3000, waitsForExecution: true } } }),
    buildProjectViewModel(project, { snapshot }),
  ]
  expect(nextWorkbenchFollowUp(projects)?.project.id).toBe(project.id)
  expect(nextWorkbenchFollowUp(projects)?.followUp.dueAt).toBe(dueAt)
})

test('已交付但没有等待业务验收的项目仅显示最近动态', () => {
  const row = buildProjectViewModel(project, { snapshot: {
    projectId: project.id, decisions: [], errors: [], planChanges: [],
    delivery: 'delivered', latestDeliveryAt: 20,
    schedule: { projectId: project.id, state: 'archived', deliveryPublished: true, nextAction: 'none',
      reason: '已交付', committedCostMicros: 0, reservedCostMicros: 0, runReservations: 0 },
  } })
  expect(pendingWorkbenchItems([row], [])).toEqual([])
  expect(recentWorkbenchActivity([row], [])).toMatchObject([{ title: 'Owner 已交付成果', at: 20 }])
})

test('规划失败后管理授权已到期时，待办定位到授权设置，保留原错误供回查', () => {
  const snapshot: OwnerWorkbenchSnapshot = {
    projectId: project.id, planChanges: [], errors: [], decisions: [], managementAuthorizationRequired: true,
    runs: [{ id: 'r', taskId: 'plan', title: 'Owner 管理运行', management: true, state: 'failed', error: '计划步骤存在未知字段', updatedAt: 2 }],
    schedule: { projectId: project.id, state: 'needs_reconcile', nextAction: 'human_decision', reason: '规划失败',
      committedCostMicros: 0, reservedCostMicros: 0, runReservations: 0 },
  }
  const row = buildProjectViewModel(project, { snapshot })
  expect(row.blocker).toBe('项目管理授权需要确认')
  expect(pendingWorkbenchItems([row], [])[0]?.target).toMatchObject({ projectId: project.id, focus: 'decisions' })
  expect(snapshot.runs?.[0]?.error).toBe('计划步骤存在未知字段')
  expect(buildProjectViewModel(project, { snapshot: { ...snapshot, managementAuthorizationRequired: false } }).blocker).toBe('计划步骤存在未知字段')
  expect(buildProjectViewModel(project, { snapshot: { ...snapshot, paused: true } }).decisions).toEqual([])
})

test('已有交付后安排新跟进、重试或管理运行，项目状态继续反映尚未履行的工作', () => {
  const snapshot: OwnerWorkbenchSnapshot = { projectId: project.id, decisions: [], errors: [], planChanges: [],
    delivery: 'accepted', latestDeliveryAt: 20,
    schedule: { projectId: project.id, state: 'archived', deliveryPublished: true, nextAction: 'none',
      reason: '已交付', committedCostMicros: 0, reservedCostMicros: 0, runReservations: 0 } }
  const followUp = { id: 'file', state: 'scheduled' as const, check: '等报告', filePath: '新版.csv', dueAt: 10000 }
  const render = (changes: Partial<OwnerWorkbenchSnapshot>) => buildProjectViewModel(project, { snapshot: { ...snapshot, ...changes } })
  expect(render({}).status).toBe('completed')
  expect(render({ followUp })).toMatchObject({ status: 'waiting', next: '等待工作区文件 新版.csv' })
  expect(render({ followUp: { ...followUp, state: 'queued' } }).status).toBe('ready')
  expect(render({ retryAt: 123456 }).status).toBe('waiting')
  expect(render({ followUp, paused: true }).status).toBe('paused')
  expect(render({ runs: [{ id: 'r', taskId: 't', title: '正在复核', state: 'running', updatedAt: 21, management: true }] }))
    .toMatchObject({ status: 'running', current: '正在复核' })
})

test('已关闭或归档项目不会抢占工作台下一条跟进', () => {
  const snapshot: OwnerWorkbenchSnapshot = { projectId: project.id, decisions: [], errors: [], planChanges: [],
    followUp: { id: 'old', state: 'scheduled', check: '旧提醒', dueAt: 1000 } }
  const rows = [buildProjectViewModel({ ...project, archivedAt: 1 }, { snapshot }),
    buildProjectViewModel({ ...project, status: 'cancelled' }, { snapshot }),
    buildProjectViewModel({ ...project, status: 'completed' }, { snapshot })]
  expect(nextWorkbenchFollowUp(rows)).toBeUndefined()
})

test('未来跟进与当前计划并存时保留正在推进的动作及等待资源提示', () => {
  const schedule = { projectId: project.id, reason: '当前计划', committedCostMicros: 0, reservedCostMicros: 0, runReservations: 0 }
  const render = (state: 'ready' | 'waiting', nextAction: 'execute' | 'await_local_resources') => buildProjectViewModel(project, {
    snapshot: { projectId: project.id, decisions: [], errors: [], planChanges: [],
      followUp: { id: 'later', state: 'scheduled', check: '五分钟后复查', dueAt: 300000 },
      schedule: { ...schedule, state, nextAction } },
  })
  expect(render('ready', 'execute')).toMatchObject({ status: 'ready', next: '执行当前步骤' })
  expect(render('waiting', 'await_local_resources')).toMatchObject({ status: 'waiting', next: '等待本机资源恢复' })
})

test('首页保留待决策定位，其次选跟进和最近项目，忽略归档和取消', () => {
  const first = buildProjectViewModel(project, { snapshot: {
    projectId: project.id, planChanges: [], decisions: [{ id: 'q', title: '选择范围', taskId: 't' }], errors: [],
  } })
  const rows = [first, { ...first, project: { ...project, id: 'p2', updatedAt: 10 } }]
  const pending = pendingWorkbenchItems([first], [])
  expect(pending[0]?.target).toBe(homeFocus(rows, pending, 'p2')?.target)
  expect(homeFocus(rows, [], 'p1')?.row).toBe(first)
  expect(homeFocus(rows, [])?.row.project.id).toBe('p2')
  expect(rows[0]).toBe(first)
  expect(homeFocus([{ ...first, project: { ...project, archivedAt: 1 } },
    { ...first, project: { ...project, status: 'cancelled' } }], pending)).toBeNull()
  expect(homeFocus([], [])).toBeNull()
})
