import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { getWorkspaceMcpConfig } from './agent-workspace-manager'
import { getWorkspaceMcpPath } from './config-paths'

const root = mkdtempSync(join(tmpdir(), 'gravitas-mcp-settings-'))
const previous = process.env.PROMA_TEST_CONFIG_DIR
let path: string

beforeAll(() => {
  process.env.PROMA_TEST_CONFIG_DIR = root
  path = getWorkspaceMcpPath('qa-settings')
  if (relative(root, path).startsWith('..')) throw new Error('未使用隔离配置')
  mkdirSync(dirname(path), { recursive: true })
})

afterAll(() => {
  if (previous === undefined) delete process.env.PROMA_TEST_CONFIG_DIR
  else process.env.PROMA_TEST_CONFIG_DIR = previous
  rmSync(root, { recursive: true, force: true })
})

test('新工作区未创建配置与已保存空配置均可进入编辑页', () => {
  expect(getWorkspaceMcpConfig('qa-settings', true)).toEqual({ servers: {} })
  writeFileSync(path, '{}')
  expect(getWorkspaceMcpConfig('qa-settings', true)).toEqual({ servers: {} })
})

test('配置损坏时设置页拒绝将其显示为空列表，原文件保持不变', () => {
  for (const text of ['{broken', 'null', '[]', '{"servers":[]}', '{"servers":{"missing":null}}', '{"unknown":true}']) {
    writeFileSync(path, text)
    expect(() => getWorkspaceMcpConfig('qa-settings', true)).toThrow('无法读取 MCP 配置')
    expect(readFileSync(path, 'utf8')).toBe(text)
  }
})

test('运行时可降级，文件修复后编辑页和运行时都能读取原有服务及停用状态', () => {
  writeFileSync(path, '{broken')
  expect(getWorkspaceMcpConfig('qa-settings')).toEqual({ servers: {} })
  const config: import('@gravitas/shared').WorkspaceMcpConfig = { servers: {
    remote: { type: 'http', url: 'https://example.invalid/mcp', enabled: false },
    local: { type: 'stdio', command: 'example', args: ['--local'], enabled: true },
  } }
  const saved = JSON.stringify(config, null, 2)
  writeFileSync(path, saved)
  expect(getWorkspaceMcpConfig('qa-settings', true)).toEqual(config)
  expect(getWorkspaceMcpConfig('qa-settings')).toEqual(config)
  expect(readFileSync(path, 'utf8')).toBe(saved)
})
