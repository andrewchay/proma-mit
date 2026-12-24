import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SourceMetricSet } from '@gravitas/shared'
import { createAgentWorkspace, deleteAgentWorkspace } from './agent-workspace-manager'
import { closeProjectDb, createProject, initProjectDb } from './project-sqlite-store'
import { bindWorkspaceToProject } from './project-workspace-bindings'
import { compareAuthorizedSourceMetrics } from './source-comparison-service'

const temp = mkdtempSync(join(tmpdir(), 'gravitas-g49-'))
let workspaceId = ''
let projectId = ''
let otherProjectId = ''

beforeAll(async () => {
  process.env.PROMA_TEST_CONFIG_DIR = join(temp, 'config')
  mkdirSync(join(temp, 'workspace'))
  await initProjectDb()
  workspaceId = createAgentWorkspace('G49', join(temp, 'workspace')).id
  projectId = createProject({ title: '授权项目', description: '' }).id
  otherProjectId = createProject({ title: '未授权项目', description: '' }).id
  bindWorkspaceToProject(projectId, workspaceId)
})

afterAll(() => {
  closeProjectDb()
  deleteAgentWorkspace(workspaceId)
  rmSync(temp, { recursive: true, force: true })
  delete process.env.PROMA_TEST_CONFIG_DIR
})

function metricSet(sourceId: string): SourceMetricSet {
  return {
    source: { sourceId, kind: 'webpage', workspaceId, projectId, capabilities: ['capture', 'read'], policyRevision: 'policy-1' },
    snapshot: {
      snapshotId: `${sourceId}-snapshot`, sourceId, capturedAt: 100, version: 'v1', contentDigest: sourceId === 'A' ? 'a'.repeat(64) : 'b'.repeat(64),
      coverage: 'complete', missingReasons: [],
    },
    metrics: [{ key: 'retention', label: '留存率', value: sourceId === 'A' ? 64.2 : 68, unit: '%' }],
  }
}

const authority = () => ({ state: 'active' as const, currentVersion: 'v1', currentPolicyRevision: 'policy-1' })

test('Given 每个来源均有当前授权 When 比较 Then 返回显式版本的结果', () => {
  const result = compareAuthorizedSourceMetrics([metricSet('A'), metricSet('B')], { workspaceId, projectId }, authority)
  expect(result.metrics[0]!.values.map(value => value.sourceId)).toEqual(['A', 'B'])
})

test('Given 任一来源越权或版本过期 When 比较 Then 整批拒绝而不产生结论', () => {
  expect(() => compareAuthorizedSourceMetrics([metricSet('A')], { workspaceId, projectId: otherProjectId }, authority)).toThrow('项目与来源不一致')
  expect(() => compareAuthorizedSourceMetrics([metricSet('A')], { workspaceId, projectId }, () => ({ ...authority(), currentVersion: 'v2' }))).toThrow('快照版本已过期')
})
