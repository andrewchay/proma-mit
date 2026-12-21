import { expect, test } from 'bun:test'
import type { OwnerManagementMessage, OwnerWorkbenchSnapshot } from '@gravitas/shared'
import { getOwnerWaitingLabel, hasCompletedOwnerDelivery } from './project-owner-progress-state'
import { buildProjectViewModel, type WorkbenchProject } from './project-owner-workbench-model'

const project: WorkbenchProject = { id: 'p', title: '测试项目', description: '', status: 'planning', createdAt: 1, updatedAt: 1 }
const snapshot: OwnerWorkbenchSnapshot = { projectId: 'p', errors: [], decisions: [], planChanges: [], tasks: [], runs: [] }
const schedule = { projectId: 'p', reason: '', committedCostMicros: 0, reservedCostMicros: 0, runReservations: 0 }

test('Given 没有实际执行事实 When 调度准备或 Owner 管理回合排队 Then 不显示执行中', () => {
  for (const state of ['no_grant', 'ready', 'running', 'waiting'] as const) {
    const row = buildProjectViewModel(project, { snapshot: { ...snapshot, schedule: { ...schedule, state },
      runs: [{ id: 'owner', taskId: 'internal', title: 'Owner 管理运行', management: true, state: 'queued', updatedAt: 1 }] } })
    expect(row.status).not.toBe('running')
    expect(row.progress).toBeUndefined()
  }
})

test('Given 费用待核对、授权过时或项目暂停 When 生成项目状态 Then 保留真实卡点', () => {
  for (const state of ['needs_reconcile', 'stale', 'expired'] as const) {
    const row = buildProjectViewModel(project, { snapshot: { ...snapshot, schedule: { ...schedule, state, reason: '缺少可信回执' } } })
    expect(row).toMatchObject({ status: 'blocked', blocker: '缺少可信回执' })
  }
  expect(buildProjectViewModel(project, { snapshot: { ...snapshot, paused: true, schedule: { ...schedule, state: 'paused' } } }).status).toBe('paused')
  expect(buildProjectViewModel(project, { error: '读取失败' })).toMatchObject({ status: 'unavailable', errors: ['读取失败'] })
})

test('Given 待验收、待资源或新问题 When 调度停等 Then 只列需要人工处理的动作', () => {
  const row = (state: NonNullable<OwnerWorkbenchSnapshot['schedule']>) => buildProjectViewModel(project, { snapshot: { ...snapshot, schedule: state } })
  expect(row({ ...schedule, state: 'waiting', nextAction: 'await_business_acceptance' })).toMatchObject({ status: 'acceptance', decisions: [{ id: 'acceptance' }] })
  expect(row({ ...schedule, state: 'waiting', nextAction: 'await_local_resources' })).toMatchObject({ status: 'waiting', decisions: [], next: '等待本机资源恢复' })
  expect(row({ ...schedule, state: 'waiting', deliveryPublished: true, waitingQuestion: { taskId: 'child' } }))
    .toMatchObject({ status: 'decision', decisions: [{ id: 'question', taskId: 'child' }] })
})

test('Given 项目对话使用历史任务级消息 When 读取等待文案 Then 不跨任务且保留预算提示', () => {
  const message: OwnerManagementMessage = {
    id: 'm', eventId: 'e', projectId: 'p', conversationId: 'c', taskId: 'task-a',
    role: 'assistant', kind: 'plan_proposal', content: '', createdAt: 1,
  }
  expect(getOwnerWaitingLabel([message], 'task-b')).toBeNull()
  expect(getOwnerWaitingLabel([message], 'task-a', 'exhausted')).toBe('等待项目预算决定')
})

test('改目标以后旧交付不能覆盖新的规划失败，驳回变更和其他任务不影响交付', () => {
  const delivery = { kind: 'delivery', eventId: 'owner-delivery:g:1', delivery: { planVersion: 1 } } as OwnerManagementMessage
  const change = { kind: 'change_decision', changeDecision: { action: 'apply' } } as OwnerManagementMessage
  const done = (...messages: OwnerManagementMessage[]) => hasCompletedOwnerDelivery(messages, [{ grantId: 'g', state: 'settled' }], undefined, 1, 'g')
  expect(done(delivery, change, { kind: 'attention' } as OwnerManagementMessage)).toBe(false)
  expect(done(delivery, { ...change, taskId: 'other' })).toBe(true)
  expect(done(delivery, { kind: 'change_decision', changeDecision: { action: 'dismiss' } } as OwnerManagementMessage)).toBe(true)
  expect(done(change, delivery)).toBe(true)
})
