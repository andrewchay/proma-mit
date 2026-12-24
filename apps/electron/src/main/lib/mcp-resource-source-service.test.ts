import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAgentWorkspace, deleteAgentWorkspace } from './agent-workspace-manager'
import { closeProjectDb, createProject, initProjectDb } from './project-sqlite-store'
import { bindWorkspaceToProject, unbindWorkspaceFromProject } from './project-workspace-bindings'
import { listMcpResourcesForServer, readMcpResourceSource, registerMcpResourceSource, revokeMcpResourceSource, type McpResourceManager } from './mcp-resource-source-service'

const temp = mkdtempSync(join(tmpdir(), 'gravitas-g50-'))
let workspaceId = ''
let projectId = ''
let otherProjectId = ''

beforeAll(async () => {
  process.env.PROMA_TEST_CONFIG_DIR = join(temp, 'config')
  mkdirSync(join(temp, 'workspace'))
  await initProjectDb()
  workspaceId = createAgentWorkspace('G50', join(temp, 'workspace')).id
  projectId = createProject({ title: '连接器项目', description: '' }).id
  otherProjectId = createProject({ title: '其他项目', description: '' }).id
  bindWorkspaceToProject(projectId, workspaceId)
})
afterAll(() => {
  closeProjectDb()
  deleteAgentWorkspace(workspaceId)
  rmSync(temp, { recursive: true, force: true })
  delete process.env.PROMA_TEST_CONFIG_DIR
})

function manager(content = '只读资源正文') {
  const calls = { list: 0, read: 0 }
  const value: McpResourceManager = {
    listAllResources: async () => {
      calls.list += 1
      return [{ server: 'server-a', resources: [{ uri: 'memo:current', name: '当前笔记', mimeType: 'text/plain', secret: '不返回' }] }]
    },
    readResourceFromServer: async (server, uri) => {
      calls.read += 1
      return server === 'server-a' && uri === 'memo:current' ? { content, mimeType: 'text/plain' } : undefined
    },
  }
  return { value, calls }
}

function input(sourceId: string) {
  return { sourceId, server: 'server-a', uri: 'memo:current', workspaceId, projectId, accountRef: 'account-a', policyRevision: 'policy-1' }
}

test('Given 指定服务器声明资源 When 注册并读取 Then 返回绑定来源和可复算快照', async () => {
  const { value } = manager()
  const resources = await listMcpResourcesForServer(value, 'server-a')
  expect(resources).toEqual([{ uri: 'memo:current', name: '当前笔记', mimeType: 'text/plain' }])
  const source = await registerMcpResourceSource(value, input('source-a'))
  const result = await readMcpResourceSource(value, source.sourceId)
  expect(result.content).toBe('只读资源正文')
  expect(result.snapshot.sourceId).toBe('source-a')
  expect(result.snapshot.version).toMatch(/^[a-f0-9]{64}$/)
})

test('Given 来源撤权或项目解绑 When 再次读取 Then 不调用 MCP 且旧记录不能扩大权限', async () => {
  const revoked = manager()
  await registerMcpResourceSource(revoked.value, input('source-revoked'))
  expect(revokeMcpResourceSource('source-revoked')).toBe(true)
  await expect(readMcpResourceSource(revoked.value, 'source-revoked')).rejects.toThrow('授权已撤销')
  expect(revoked.calls.read).toBe(0)

  const unbound = manager()
  await registerMcpResourceSource(unbound.value, input('source-unbound'))
  unbindWorkspaceFromProject(projectId, workspaceId)
  await expect(readMcpResourceSource(unbound.value, 'source-unbound')).rejects.toThrow('读取授权')
  expect(unbound.calls.read).toBe(0)
  bindWorkspaceToProject(projectId, workspaceId)
})

test('Given 客户端只能按 URI 跨服务器猜测 When 读取工作台来源 Then 失败关闭', async () => {
  const value: McpResourceManager = {
    listAllResources: async () => [{ server: 'server-a', resources: [{ uri: 'memo:current' }] }],
  }
  await registerMcpResourceSource(value, input('source-legacy'))
  await expect(readMcpResourceSource(value, 'source-legacy')).rejects.toThrow('按服务器隔离读取')
})

test('Given 未声明 URI、未注册来源或未授权项目 When 注册读取 Then 均被拒绝', async () => {
  const { value } = manager()
  await expect(registerMcpResourceSource(value, { ...input('source-missing'), uri: 'memo:other' })).rejects.toThrow('没有声明')
  await expect(readMcpResourceSource(value, 'not-registered')).rejects.toThrow('未注册')
  await expect(registerMcpResourceSource(value, { ...input('source-other'), projectId: otherProjectId })).rejects.toThrow('读取授权')
})
