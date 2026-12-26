import { afterAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { WorkbenchReading } from '@gravitas/shared'

const root = mkdtempSync(join(tmpdir(), 'g55-'))
const previous = process.env.PROMA_TEST_CONFIG_DIR
process.env.PROMA_TEST_CONFIG_DIR = root
const { changeWatch, checkWatch } = await import('./workbench-watch')
afterAll(() => {
  if (previous === undefined) delete process.env.PROMA_TEST_CONFIG_DIR
  else process.env.PROMA_TEST_CONFIG_DIR = previous
  rmSync(root, { recursive: true, force: true })
})

function page(rate: number, filter = 'jan'): WorkbenchReading {
  return {
    label: '合成看板', kind: 'webpage', rows: [{ location: '第 1 行', text: '留存 ' + rate + '%' }],
    snapshot: {
      filterDigest: filter, snapshotId: 'selected', sourceId: 'cache', version: '1',
      contentDigest: 'digest', capturedAt: Date.now(), coverage: 'complete', missingReasons: [],
    },
  }
}
const start = () => ({ kind: 'start' as const, snapshotId: 'selected', row: 0, minutes: 1, until: Date.now() + 600000 })
const monitor = (projectId: string) => ({
  scope: { workspaceId: 'ws', projectId }, valid: () => true, capture: async () => page(68),
  impacts: async () => [{ title: '测试', assetId: 'asset', shots: [{ index: 1, state: 'changed' as const }] }],
  notify: (_body: string) => {},
})

test('同筛选仅提醒一次，跨身份不可见，改变筛选与失效登录不会覆盖上次成功', async () => {
  const m = monitor('a')
  const notices: string[] = []
  m.notify = body => notices.push(body)
  const first = changeWatch(m.scope, start(), page(64))!
  expect(changeWatch({ ...m.scope, accountRef: 'other' }, { kind: 'status' })).toBeNull()
  const changed = (await checkWatch(m, first.revision))!
  expect(changed.changes).toBe(1)
  expect(changed.impacts[0]!.shots[0]!.index).toBe(1)
  const again = (await checkWatch(m, changed.revision))!
  expect(notices).toHaveLength(1)
  m.capture = async () => page(81, 'feb')
  const wrong = (await checkWatch(m, again.revision))!
  expect(wrong.problem).toContain('筛选')
  expect(wrong.lastSuccess).toBe(again.lastSuccess)
  m.capture = async () => { throw new Error('登录失效') }
  const failed = (await checkWatch(m, wrong.revision))!
  expect(failed.problem).toContain('登录')
  expect(failed.changes).toBe(1)
  expect(failed.lastSuccess).toBe(again.lastSuccess)
  expect(() => changeWatch(m.scope, { kind: 'pause', revision: first.revision })).toThrow('已变化')
})

test('休眠后并发检查只补查一次，暂停和取消均挡住迟到回执', async () => {
  const m = monitor('b')
  let calls = 0
  let release!: () => void
  const notices: string[] = []
  m.notify = body => notices.push(body)
  m.capture = async () => { calls++; await new Promise<void>(r => { release = r }); return page(68) }
  const first = changeWatch(m.scope, start(), page(64))!
  const paused = changeWatch(m.scope, { kind: 'pause', revision: first.revision })!
  const resumed = changeWatch(m.scope, { kind: 'resume', revision: paused.revision })!
  const job = checkWatch(m)
  await checkWatch(m)
  expect(calls).toBe(1)
  const stopped = changeWatch(m.scope, { kind: 'pause', revision: resumed.revision })!
  release()
  expect(await job).toBeNull()
  const modified = changeWatch(m.scope, { kind: 'edit', revision: stopped.revision, until: Date.now() + 600000, minutes: 3 })!
  expect(modified.state).toBe('paused')
  const active = changeWatch(m.scope, { kind: 'resume', revision: modified.revision })!
  const second = checkWatch(m)
  changeWatch(m.scope, { kind: 'cancel', revision: active.revision })
  release()
  expect(await second).toBeNull()
  expect(notices).toHaveLength(0)
  expect(changeWatch(m.scope, { kind: 'status' })).toBeNull()
})

test('到期、撤权、重复指标和未绑定项目均不能推进', async () => {
  const m = monitor('c')
  const year = page(66)
  year.rows[0]!.text = '2025年收入 12万'
  expect(() => changeWatch(m.scope, start(), year)).toThrow('只含一项')
  const duplicate = page(66)
  duplicate.rows.push(...page(75).rows)
  expect(() => changeWatch(m.scope, start(), duplicate)).toThrow('不唯一')
  expect(() => changeWatch({ workspaceId: 'ws' }, start(), page(66))).toThrow('绑定')
  const first = changeWatch(m.scope, start(), page(66))!
  await expect(checkWatch({ ...m, valid: () => false }, first.revision)).rejects.toThrow('失效')
  const clock = Date.now
  try {
    Date.now = () => first.until
    expect((await checkWatch(m))?.state).toBe('expired')
    expect(() => changeWatch(m.scope, { kind: 'resume', revision: first.revision })).toThrow('到期')
  } finally { Date.now = clock }
})

test('指标只变更数字格式时不提醒，真正变化后才更新影响范围', async () => {
  const m = monitor('format')
  const first = changeWatch(m.scope, start(), page(1000))!
  const formatted = page(1000)
  formatted.rows[0]!.text = '留存 +1,000.00%'
  m.capture = async () => formatted
  const notices: string[] = []
  m.notify = body => notices.push(body)
  const same = (await checkWatch(m, first.revision))!
  expect(same.changes).toBe(0)
  expect(same.problem).toBeUndefined()
  expect(notices).toHaveLength(0)
  m.capture = async () => page(1001)
  expect((await checkWatch(m, same.revision))!.changes).toBe(1)
  expect(notices).toHaveLength(1)
})

test('影响分析异常不误报登录失效，不吞掉下轮变化', async () => {
  const m = monitor('impact')
  const first = changeWatch(m.scope, start(), page(64))!
  const failed = (await checkWatch({ ...m, impacts: async () => { throw new Error('读取失败') } }, first.revision))!
  expect(failed.problem).toContain('成片')
  expect(failed.lastSuccess).toBe(first.lastSuccess)
  expect(failed.changes).toBe(0)
  expect((await checkWatch(m, failed.revision))!.changes).toBe(1)
})

test('核对成片期间撤权时丢弃结果，不改写基线或发送提醒', async () => {
  const m = monitor('revoked')
  const first = changeWatch(m.scope, start(), page(64))!
  const notices: string[] = []
  m.notify = body => notices.push(body)
  let allowed = true
  const result = await checkWatch({
    ...m, valid: () => allowed,
    impacts: async () => {
      allowed = false
      return m.impacts()
    },
  }, first.revision)
  expect(result).toBeNull()
  expect(notices).toHaveLength(0)
  expect(changeWatch(m.scope, { kind: 'status' })).toEqual(first)
})
