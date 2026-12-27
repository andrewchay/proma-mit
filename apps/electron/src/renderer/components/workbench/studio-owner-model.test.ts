import { expect, test } from 'bun:test'
import type { OwnerManagementDelegationView, OwnerManagementView, OwnerWorkbenchSnapshot, ProjectChain, ProjectDeliverable } from '@gravitas/shared'
import { canEditDelivery, deliveryVersions, ownerGate } from './studio-owner-model'

const snapshot = { projectId: 'p', tasks: [{ id: 't', responsibility: 'human', assigneeId: 'local-user' }] } as OwnerWorkbenchSnapshot
const management = { manager: { projectId: 'p', status: 'active', conversationId: 'c' }, messages: [] } as unknown as OwnerManagementView
const grant = { state: 'active', delegation: { projectId: 'p', conversationEnabled: true } } as OwnerManagementDelegationView

test('项目跟进只读取同项目和同对话的记录，不继承任务授权', () => {
  expect(ownerGate(snapshot, management, grant)).toBeNull()
  expect(() => ownerGate({ ...snapshot, projectId: 'other' }, management, grant)).toThrow()
  expect(() => ownerGate(snapshot, management, { ...grant, delegation: { ...grant.delegation!, taskId: 't' } })).toThrow()
  expect(() => ownerGate(snapshot, { ...management, messages: [{ projectId: 'p', conversationId: 'other' } as never] }, grant)).toThrow()
})
test('未授权、额度不足、未知回执与暂停时不能安排跟进', () => {
  for (const state of ['none','exhausted','expired','revoked','stale','attention'] as const) {
    expect(ownerGate(snapshot, management, { ...grant, state })).toBeTruthy()
  }
  expect(ownerGate(snapshot, { ...management, manager: { ...management.manager!, status: 'paused' } }, grant)).toContain('暂停')
  expect(ownerGate(snapshot, { ...management, manager: null }, grant)).toContain('设置目标')
})
test('项目预算确认与任务预算确认分开', () => {
  const m = { id: 'b', projectId: 'p', conversationId: 'c' } as OwnerManagementView['messages'][number]
  const view = { ...management, budgetCheckpointMessageIds: ['b'], messages: [m] }
  expect(ownerGate(snapshot, view, grant)).toContain('预算')
  expect(ownerGate(snapshot, { ...view, messages: [{ ...m, taskId: 't' }] }, grant)).toBeNull()
})
const item = { id: 'd', version: 2, status: 'submitted', taskId: 't', decisions: [{ id: 'a', version: 1 }], responsibilities: { ownerId: 'local-user' } } as ProjectDeliverable
const old = { ...item, version: 1 }
const chain = { drafts: [item], draftHistory: [old, item, { ...old, taskId: 'other' }, { ...old, id: 'other' }],
  decisions: [{ id: 'a', version: 1, status: 'decided' }], events: [{ entityId: 'd', version: 1, action: 'reject' }, { entityId: 'other', version: 2, action: 'accept' }] } as ProjectChain
test('历史版本逐版关联决定，不复用旧验收或同名任务', () => {
  const versions = deliveryVersions(chain, item)
  expect(versions.map(v => v.item.version)).toEqual([2, 1])
  expect(versions[0]?.events).toEqual([])
  expect(versions[1]?.events[0]?.action).toBe('reject')
})
test('人工验收只在当前交付版、当前决策和负责人匹配时开放', () => {
  expect(canEditDelivery(chain, item, snapshot)).toBe(true)
  expect(canEditDelivery(chain, old, snapshot)).toBe(false)
  expect(canEditDelivery({ ...chain, decisions: [] }, item, snapshot)).toBe(false)
  expect(canEditDelivery(chain, item, { ...snapshot, tasks: [] })).toBe(false)
  expect(canEditDelivery(chain, item, { ...snapshot, tasks: [{ ...snapshot.tasks![0]!, assigneeId: 'other' }] })).toBe(false)
})
test('Owner、执行产物与在调度任务不能走人工快捷验收', () => {
  expect(canEditDelivery(chain, { ...item, executionId: 'e' }, snapshot)).toBe(false)
  expect(canEditDelivery(chain, item, { ...snapshot, tasks: [{ ...snapshot.tasks![0]!, responsibility: 'owner' }] })).toBe(false)
  expect(canEditDelivery(chain, item, { ...snapshot, schedule: { taskId: 't' } as OwnerWorkbenchSnapshot['schedule'] })).toBe(false)
})
