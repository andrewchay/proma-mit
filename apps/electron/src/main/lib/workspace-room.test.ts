import { RoomService } from './workspace-room-service'
import { afterAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beginRound, contextFor, dispatchFilter, proposeFilter, roomKey, takeControl, WorkspaceRoomStore } from './workspace-room'
import type { RoomEvidence } from '@gravitas/shared'

const root = mkdtempSync(join(tmpdir(), 'room-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))
const store = new WorkspaceRoomStore(root)
const key = (projectId: string) => roomKey({ workspaceId: 'test', projectId })
const sheet: RoomEvidence = { id: 'x', sourceId: 'book', version: '1', text: '51/75', location: 'B2', title: 'Excel', gaps: [], capturedAt: 10 }
const page = { ...sheet, sourceId: 'url', id: 'y', text: '43/67' }

test('双人独立复核上下文隔离，已发表结论可以讨论，同版不复制', () => {
  const id = key('a')
  const a = store.change(id, 0, r => {
    beginRound(r, '分析', 'independent', 'mock', [page, sheet])
    const [first, second] = r.rounds[0]!.replies
    first!.state = 'done'
    first!.message = '保密到交卷'
    expect(contextFor(r, 'discussion')).toEqual([])
    second!.state = 'done'
    expect(contextFor(r, 'independent')).toEqual([])
    expect(JSON.stringify(contextFor(r, 'discussion'))).toContain('保密到交卷')
    beginRound(r, '追问', 'analyst', 'mock', [page, sheet])
    r.rounds[1]!.replies[0]!.state = 'done'
    expect(JSON.stringify(contextFor(r, 'reviewer'))).not.toContain('追问')
  })
  expect(a.evidence).toHaveLength(2)
  expect(store.read(key('b')).rounds).toHaveLength(0)
  expect(() => store.change(id, 0, takeControl)).toThrow('已更新')
  const b = store.change(id, a.revision, r => { beginRound(r, '比较', 'independent', 'mock', [{ ...page, version: '2', id: 'z' }, sheet]) })
  expect(b.outdated).toEqual(['y'])
  const restored = new WorkspaceRoomStore(root).read(id)
  expect(restored.rounds[2]!.replies.map(m => m.state)).toEqual(['interrupted', 'interrupted'])
  expect(restored.rounds[0]!.replies[0]!.message).toBe('保密到交卷')
})

test('两位成员同目标提议合并，换目标拒绝，接管与重启不重派', () => {
  const id = key('op')
  const a = store.change(id, 0, r => {
    const round = beginRound(r, '操作', 'independent', 'mock', [page])
    for (const m of r.rounds[0]!.replies) {
      m.state = 'done'
      proposeFilter(r, round, m.agent, 't', '月份', '六月')
    }
  })
  expect(a.operations).toHaveLength(1)
  const op = a.operations[0]!.id
  expect(() => store.change(id, 1, r => dispatchFilter(r, op, 'other'))).toThrow('失效')
  const b = store.change(id, 1, r => dispatchFilter(r, op, 't'))
  expect(() => dispatchFilter(b, op, 't')).toThrow('失效')
  takeControl(b)
  expect(b.operations[0]!.state).toBe('unknown')
  const restart = new WorkspaceRoomStore(root).read(id)
  expect(restart.operations[0]!.state).toBe('unknown')
  expect(() => dispatchFilter(restart, op, 't')).toThrow('失效')
  takeControl(a)
  expect(a.operations[0]!.state).toBe('cancelled')
})

test('接管时已派发的筛选进入待核对，迟到回执及重复批准都不能再次执行', async () => {
  const id = key('approve')
  const service = new RoomService(store)
  const access = { id, sessionId:'tab', sources:()=>[page], provider:()=>{throw Error()} }
  const room = store.change(id, 0, r => {
    const round = beginRound(r, '核对', 'analyst', 'mock', [page])
    r.rounds[0]!.replies[0]!.state = 'done'
    proposeFilter(r, round, 'analyst', 'target', '月份', '十一月')
  })
  const operationId = room.operations[0]!.id
  let executions = 0
  const deferred = Promise.withResolvers<'verified'>()
  const run = () => service.approve(id,room.revision,operationId,'target',() => { executions++; return deferred.promise })
  const result = run()
  await expect(run()).rejects.toThrow()
  const paused = service.request(access,{kind:'pause'})
  deferred.resolve('verified')
  expect((await result).room.operations[0]!.state).toBe('unknown')
  const checked = service.request(access,{kind:'reconcile',operationId,revision:paused.room.revision})
  expect(checked.room.operations[0]!.state).toBe('reconciled')
  expect(executions).toBe(1)
})
