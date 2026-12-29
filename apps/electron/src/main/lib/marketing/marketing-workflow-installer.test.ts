/**
 * 营销工作流安装器测试
 *
 * 验证订阅后自动安装营销 Campaign 工作流到工作区的核心逻辑：
 * - 模板不存在时返回失败
 * - 未安装时导入为 Draft 并尝试发布
 * - 已安装且已发布时幂等跳过
 * - 已有手工 Draft 不自动发布
 * - 发布失败（能力预检不通过）时保留 Draft
 */

import { test, expect, beforeEach, afterEach } from 'bun:test'
import { mkdtempSync, rmSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

// =====================================================================
// 测试隔离：重定向配置目录到临时目录
// =====================================================================

let tempDir: string

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'marketing-workflow-test-'))
  process.env.PROMA_TEST_CONFIG_DIR = tempDir
})

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true })
  delete process.env.PROMA_TEST_CONFIG_DIR
})

// =====================================================================
// 辅助函数
// =====================================================================

/** 创建最小可用的 Workflow Definition（通过 DSL 校验） */
function createMinimalDefinition(id: string, workspaceId: string): Record<string, unknown> {
  return {
    format: 'paa.workflow',
    formatVersion: '1.0',
    id,
    workspaceId,
    teamId: 'personal',
    name: '营销 Campaign 全流程',
    description: '测试用营销工作流',
    status: 'published' as const,
    version: '1.0.0',
    trigger: { kind: 'manual' as const },
    nodes: [
      { id: 'start', kind: 'start' as const, title: '开始' },
      { id: 'end', kind: 'end' as const, title: '结束' },
    ],
    edges: [{ id: 'e1', from: 'start', to: 'end' }],
    layout: { nodes: { start: { x: 0, y: 0 }, end: { x: 200, y: 0 } } },
    createdAt: Date.now(),
    updatedAt: Date.now(),
  }
}

/** 创建模板文件到临时配置目录 */
function seedTemplate(templateId: string, version: string, definition: unknown): void {
  const templatesDir = join(tempDir, 'workflows', 'templates')
  mkdirSync(templatesDir, { recursive: true })
  const template = { id: templateId, version, definition }
  writeFileSync(join(templatesDir, `${templateId}.json`), JSON.stringify(template, null, 2), 'utf-8')
}

/** 创建最小工作区索引，使 getAgentWorkspace 能找到工作区 */
function seedWorkspaceIndex(workspaceId: string): void {
  const indexPath = join(tempDir, 'agent-workspaces.json')
  const index = {
    version: 2,
    workspaces: [
      {
        id: workspaceId,
        slug: workspaceId,
        name: workspaceId,
        teamId: 'personal',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
    ],
  }
  writeFileSync(indexPath, JSON.stringify(index, null, 2), 'utf-8')

  // 创建工作区目录结构
  const wsDir = join(tempDir, 'agent-workspaces', workspaceId)
  mkdirSync(join(wsDir, 'skills'), { recursive: true })
}

// =====================================================================
// 测试用例
// =====================================================================

test('模板不存在时返回失败', async () => {
  const { ensureMarketingWorkflowForWorkspace } = await import('./marketing-workflow-installer')
  const result = ensureMarketingWorkflowForWorkspace('test-workspace')
  expect(result.installed).toBe(false)
  expect(result.message).toContain('模板不存在')
})

test('未安装时导入为 Draft 并尝试发布', async () => {
  const definition = createMinimalDefinition('marketing-campaign-template', 'template')
  seedTemplate('marketing-campaign', '1.0.0', definition)
  seedWorkspaceIndex('test-workspace')

  const { ensureMarketingWorkflowForWorkspace } = await import('./marketing-workflow-installer')
  const result = ensureMarketingWorkflowForWorkspace('test-workspace')

  expect(result.installed).toBe(true)
  expect(result.workflowId).toBe('marketing-campaign-workflow')
  // 最小定义无能力引用，发布应成功
  expect(result.published).toBe(true)
  expect(result.message).toContain('已安装并发布')
})

test('已安装且已发布时幂等跳过', async () => {
  const definition = createMinimalDefinition('marketing-campaign-template', 'template')
  seedTemplate('marketing-campaign', '1.0.0', definition)
  seedWorkspaceIndex('test-workspace')

  const { ensureMarketingWorkflowForWorkspace } = await import('./marketing-workflow-installer')

  // 第一次安装
  const first = ensureMarketingWorkflowForWorkspace('test-workspace')
  expect(first.published).toBe(true)

  // 第二次应幂等跳过
  const second = ensureMarketingWorkflowForWorkspace('test-workspace')
  expect(second.installed).toBe(true)
  expect(second.published).toBe(true)
  expect(second.message).toContain('跳过')
})

test('已有手工 Draft 不自动发布', async () => {
  const definition = createMinimalDefinition('marketing-campaign-template', 'template')
  seedTemplate('marketing-campaign', '1.0.0', definition)
  seedWorkspaceIndex('test-workspace')

  const { ensureMarketingWorkflowForWorkspace } = await import('./marketing-workflow-installer')
  const { getWorkflowDefinition, saveWorkflowDefinition } = await import('../workflow-service')
  const { importWorkflowDefinition } = await import('@gravitas/shared/workflow')

  // 先手动安装为 Draft
  const exportFile = {
    format: 'paa.workflow.export' as const,
    formatVersion: '1.0' as const,
    exportedAt: Date.now(),
    definition,
  }
  const draft = importWorkflowDefinition(exportFile, {
    workspaceId: 'test-workspace',
    workflowId: 'marketing-campaign-workflow',
  })
  saveWorkflowDefinition({ ...draft, name: '手工草稿' })

  // 确认是 Draft
  const before = getWorkflowDefinition('marketing-campaign-workflow')
  expect(before?.status).toBe('draft')

  // 再次安装不应发布或改写用户草稿
  const result = ensureMarketingWorkflowForWorkspace('test-workspace')
  expect(result.installed).toBe(true)
  expect(result.published).toBe(false)

  const after = getWorkflowDefinition('marketing-campaign-workflow')
  expect(after?.status).toBe('draft')
  expect(after?.name).toBe('手工草稿')
  expect(after).toEqual(before)
})

test('工作流文件确实被创建', async () => {
  const definition = createMinimalDefinition('marketing-campaign-template', 'template')
  seedTemplate('marketing-campaign', '1.0.0', definition)
  seedWorkspaceIndex('test-workspace')

  const { ensureMarketingWorkflowForWorkspace } = await import('./marketing-workflow-installer')
  ensureMarketingWorkflowForWorkspace('test-workspace')

  const workflowPath = join(tempDir, 'workflows', 'marketing-campaign-workflow', 'definition.json')
  expect(existsSync(workflowPath)).toBe(true)
})

for (const pkg of ['marketing', 'outbound-sourcing']) {
  test(pkg + ' 按真实工作区 ID 安装，反向重装保留用户草稿和各自安装记录', async () => {
    const { createAgentWorkspace } = await import('../agent-workspace-manager')
    const { getWorkflowDefinition, saveWorkflowDefinition } = await import('../workflow-service')
    const { getWorkflowTemplateInstallationPath } = await import('../config-paths')
    const { ensureMarketingWorkflowForWorkspace } = await import('./marketing-workflow-installer')
    const { ensureDomainWorkflowForWorkspace, DOMAIN_WORKFLOW_BINDINGS } = await import('../domain-workflow-installer')
    const binding = DOMAIN_WORKFLOW_BINDINGS[0]!
    const template = pkg === 'marketing' ? 'marketing-campaign' : binding.templateId
    const ensure = pkg === 'marketing' ? ensureMarketingWorkflowForWorkspace
      : (id: string) => ensureDomainWorkflowForWorkspace(binding, id)
    seedTemplate(template, '1.0.0', createMinimalDefinition(template, 'template'))
    const a = createAgentWorkspace('Alpha')
    const b = createAgentWorkspace('Beta')
    expect(() => ensure(a.slug)).toThrow('工作区不存在')
    const first = ensure(a.id).workflowId
    const saved = saveWorkflowDefinition({ ...getWorkflowDefinition(first), name: 'Alpha draft', status: 'draft' })
    const second = ensure(b.id).workflowId
    expect(first).not.toBe(second)
    expect(getWorkflowDefinition(second)?.workspaceId).toBe(b.id)
    expect(ensure(b.id).workflowId).toBe(second)
    expect(ensure(a.id).published).toBe(false)
    expect(getWorkflowDefinition(first)).toEqual(saved)
    for (const [id, owner] of [[first, a.id], [second, b.id]] as const) {
      const record = await Bun.file(getWorkflowTemplateInstallationPath(id)).json()
      expect(record).toMatchObject({ workspaceId: owner, workflowId: id, templateId: template })
    }
  })
}

test('安装记录冲突时拒绝重新绑定或发布', async () => {
  const { ensureMarketingWorkflowForWorkspace: ensure } = await import('./marketing-workflow-installer')
  const { getWorkflowTemplateInstallationPath } = await import('../config-paths')
  const { getWorkflowDefinition } = await import('../workflow-service')
  seedWorkspaceIndex('alpha')
  seedTemplate('marketing-campaign', '1.0.0', createMinimalDefinition('marketing', 'template'))
  const id = ensure('alpha').workflowId
  const before = getWorkflowDefinition(id)
  writeFileSync(getWorkflowTemplateInstallationPath(id), JSON.stringify({ workflowId: id, workspaceId: 'other' }))
  expect(() => ensure('alpha')).toThrow('安装记录冲突')
  expect(getWorkflowDefinition(id)).toEqual(before)
})

test('旧 slug 草稿保留原文，不自动认领工作区', async () => {
  const { ensureMarketingWorkflowForWorkspace: ensure } = await import('./marketing-workflow-installer')
  const { createAgentWorkspace } = await import('../agent-workspace-manager')
  const { getWorkflowDefinition, saveWorkflowDefinition } = await import('../workflow-service')
  const a = createAgentWorkspace('Alpha')
  seedTemplate('marketing-campaign', '1.0.0', createMinimalDefinition('marketing', 'template'))
  const old = saveWorkflowDefinition({ ...createMinimalDefinition('marketing-campaign-workflow', a.slug), status: 'draft' })
  const scoped = ensure(a.id)
  expect(scoped.workflowId).not.toBe(old.id)
  expect(ensure(a.id).workflowId).toBe(scoped.workflowId)
  expect(getWorkflowDefinition(scoped.workflowId)?.workspaceId).toBe(a.id)
  expect(getWorkflowDefinition(old.id)).toEqual(old)
})

test('新安装索引不可写时撤回新定义，解除故障可重试', async () => {
  const { ensureMarketingWorkflowForWorkspace: ensure } = await import('./marketing-workflow-installer')
  const { getWorkflowTemplateInstallationPath, getWorkflowDefinitionPath } = await import('../config-paths')
  seedWorkspaceIndex('alpha')
  seedTemplate('marketing-campaign', '1.0.0', createMinimalDefinition('marketing', 'template'))
  const id = 'marketing-campaign-workflow'
  const blocked = getWorkflowTemplateInstallationPath(id) + '.tmp'
  mkdirSync(blocked)
  expect(() => ensure('alpha')).toThrow()
  expect(existsSync(getWorkflowDefinitionPath(id))).toBe(false)
  rmSync(blocked, { recursive: true })
  expect(ensure('alpha').published).toBe(true)
})
