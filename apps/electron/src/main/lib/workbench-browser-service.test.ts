import { expect, test } from 'bun:test'
import { normalizeWorkbenchBrowserUrl, workbenchBrowserPartition } from './workbench-browser-service'

test('Given 不同工作区或账户 When 计算工作台分区 Then 彼此隔离且不默认持久化', () => {
  const base = workbenchBrowserPartition('workspace-a', 'account-a')
  expect(workbenchBrowserPartition('workspace-a', 'account-a')).toBe(base)
  expect(workbenchBrowserPartition('workspace-a', 'account-b')).not.toBe(base)
  expect(workbenchBrowserPartition('workspace-b', 'account-a')).not.toBe(base)
  expect(base).toMatch(/^gravitas-workbench-[a-f0-9]{24}$/)
  expect(base).not.toContain('persist:')
  expect(base).not.toContain('account-a')
})

test('Given 工作台地址 When 规范化 Then 仅允许 HTTP 与 HTTPS', () => {
  expect(normalizeWorkbenchBrowserUrl('localhost:3000')).toBe('http://localhost:3000/')
  expect(normalizeWorkbenchBrowserUrl('example.com')).toBe('https://example.com/')
  expect(() => normalizeWorkbenchBrowserUrl('file:///tmp/private.txt')).toThrow('只支持 HTTP 或 HTTPS')
  expect(() => normalizeWorkbenchBrowserUrl('javascript:alert(1)')).toThrow('只支持 HTTP 或 HTTPS')
})
