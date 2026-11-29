/**
 * 多账号窗口隔离的纯逻辑。
 *
 * 不测 BrowserWindow 本身（那需要 Electron 运行时），
 * 只测 partition 拼装与账号路由——串号正是从这两处漏的。
 */
import { describe, expect, test } from 'bun:test'
import { describePartition, resolveHandoffWindow } from './xiaohongshu-draft-browser'

describe('describePartition', () => {
  test('不同账号得到不同 partition', () => {
    expect(describePartition('account-a')).not.toBe(describePartition('account-b'))
  })

  test('partition 带账号标识，便于调试时辨认', () => {
    expect(describePartition('account-a')).toContain('account-a')
  })

  test('历史哨兵值用旧的共享 partition，保证旧交接还能打开', () => {
    expect(describePartition('legacy-default')).toBe('persist:gravitas-xiaohongshu-creator')
  })

  test('普通账号带前缀', () => {
    expect(describePartition('account-a')).toBe('persist:gravitas-xiaohongshu-creator-account-a')
  })

  test('空账号抛错，不静默退化成共享 partition', () => {
    expect(() => describePartition('  ')).toThrow('账号')
  })
})

describe('resolveHandoffWindow', () => {
  test('找不到该 handoff 的窗口时返回 undefined', () => {
    expect(resolveHandoffWindow(new Map(), 'handoff-x')).toBeUndefined()
  })

  test('按 handoffId 找到对应窗口', () => {
    const windows = new Map([['account-a', { handoffId: 'handoff-1', window: {} as never }]])
    expect(resolveHandoffWindow(windows, 'handoff-1')?.handoffId).toBe('handoff-1')
  })

  test('不同账号的窗口互不干扰', () => {
    const windows = new Map([
      ['account-a', { handoffId: 'handoff-1', window: {} as never }],
      ['account-b', { handoffId: 'handoff-2', window: {} as never }],
    ])
    expect(resolveHandoffWindow(windows, 'handoff-1')?.handoffId).toBe('handoff-1')
    expect(resolveHandoffWindow(windows, 'handoff-2')?.handoffId).toBe('handoff-2')
  })
})
