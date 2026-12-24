import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAgentWorkspace, deleteAgentWorkspace } from './agent-workspace-manager'
import { closeProjectDb, createProject, initProjectDb } from './project-sqlite-store'
import { bindWorkspaceToProject } from './project-workspace-bindings'
import { resolveOptionalSourceContract, resolveSourceContract } from './source-contract-service'

const temp = mkdtempSync(join(tmpdir(), 'gravitas-g43-'))
let projectId = ''
let otherProjectId = ''
let workspaceId = ''

beforeAll(async () => {
  process.env.PROMA_TEST_CONFIG_DIR = join(temp, 'config')
  const root = join(temp, 'workspace')
  mkdirSync(root, { recursive: true })
  await initProjectDb()
  projectId = createProject({ title: 'G43 项目', description: '' }).id
  otherProjectId = createProject({ title: '未授权项目', description: '' }).id
  workspaceId = createAgentWorkspace('G43 工作区', root).id
  bindWorkspaceToProject(projectId, workspaceId)
})

afterAll(() => {
  closeProjectDb()
  deleteAgentWorkspace(workspaceId)
  rmSync(temp, { recursive: true, force: true })
  delete process.env.PROMA_TEST_CONFIG_DIR
})

const digest = (value: string) => value.repeat(64)
const authority = { state: 'active' as const, currentVersion: 'v1', currentPolicyRevision: 'policy-1' }
const scope = () => ({ workspaceId, projectId })

function validChain() {
  return {
    source: {
      sourceId: 'source-1', kind: 'webpage', workspaceId, projectId,
      capabilities: ['describe', 'capture', 'read', 'locate'], policyRevision: 'policy-1',
    },
    view: {
      viewId: 'view-1', tabId: 'tab-1', sessionId: 'session-1', sourceId: 'source-1', navigationEpoch: 1, sampleSequence: 1,
    },
    snapshot: {
      snapshotId: 'snapshot-1', sourceId: 'source-1', capturedAt: 1000, version: 'v1',
      contentDigest: digest('b'), coverage: 'complete', missingReasons: [],
    },
    evidence: {
      evidenceId: 'evidence-1', snapshotId: 'snapshot-1', locator: { kind: 'html', value: 'main' },
      quoteDigest: digest('c'), sourceRoot: 'source-1', version: 'v1',
    },
  }
}

describe('G43 主进程来源解析', () => {
  test('Given 旧会话没有来源契约 When 继续发送 Then 保持原有兼容路径', () => {
    expect(resolveOptionalSourceContract(undefined, scope(), authority)).toBeUndefined()
  })

  test('Given 当前项目与工作区已绑定 When 解析同版只读来源 Then 返回完整契约', () => {
    const result = resolveSourceContract(validChain(), scope(), authority)
    expect(result.source.workspaceId).toBe(workspaceId)
    expect(result.snapshot?.version).toBe('v1')
  })

  test('Given 项目未绑定或来源属于其他项目 When 解析来源 Then 拒绝越权读取', () => {
    expect(() => resolveSourceContract(validChain(), { workspaceId, projectId: otherProjectId }, authority)).toThrow('项目与来源不一致')

    const unbound = validChain()
    unbound.source.projectId = otherProjectId
    expect(() => resolveSourceContract(unbound, { workspaceId, projectId: otherProjectId }, authority)).toThrow('项目没有该工作区的读取授权')
  })

  test('Given 来源被撤销或策略已经换版 When 解析来源 Then 失效引用不可继续使用', () => {
    expect(() => resolveSourceContract(validChain(), scope(), { ...authority, state: 'revoked' })).toThrow('来源已失效')
    expect(() => resolveSourceContract(validChain(), scope(), { ...authority, currentPolicyRevision: 'policy-2' })).toThrow('来源策略已变化')
  })

  test('Given 当前来源已有新版本 When 使用旧快照 Then 拒绝把旧版当作当前版本', () => {
    expect(() => resolveSourceContract(validChain(), scope(), { ...authority, currentVersion: 'v2' })).toThrow('快照版本已过期')
  })

  test('Given 来源缺少读取、采集或定位能力 When 解析对应契约 Then 拒绝超出声明能力', () => {
    const noRead = validChain()
    noRead.source.capabilities = ['describe', 'capture', 'locate']
    expect(() => resolveSourceContract(noRead, scope(), authority)).toThrow('来源没有读取能力')

    const noCapture = validChain()
    noCapture.source.capabilities = ['describe', 'read', 'locate']
    expect(() => resolveSourceContract(noCapture, scope(), authority)).toThrow('来源没有采集能力')

    const noLocate = validChain()
    noLocate.source.capabilities = ['describe', 'capture', 'read']
    expect(() => resolveSourceContract(noLocate, scope(), authority)).toThrow('来源没有定位能力')
  })

  test('Given 来源试图跨工作区复用 When 解析来源 Then 拒绝借用其他工作区身份', () => {
    expect(() => resolveSourceContract(validChain(), { workspaceId: 'workspace-other', projectId }, authority)).toThrow('来源与当前工作区不一致')
  })
})
