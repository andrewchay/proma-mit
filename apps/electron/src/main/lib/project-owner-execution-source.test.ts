import { expect, test } from 'bun:test'
import { parseOwnerExecutionInput } from './project-owner-execution-source'

function input(executionKind: 'development' | 'controlled', extra: Record<string, unknown> = {}) {
  return { requestId: 'prepare-1', expectedPreparationRevision: 0, expectedPolicyRevision: null, expectedGoalRevision: 1, expectedPlanRevision: 2,
    selectedStepKeys: ['fix'], executionKind, ...(executionKind === 'development' ? { developmentScope: { workspaceId: 'workspace-1', targetPaths: ['src/app.ts'], allowedPaths: ['src/'], verificationCommands: ['bun test'] } } : {}),
    executorEmployeeId: 'executor-1', reviewerEmployeeId: 'reviewer-1', roleAssignments: [{ roleKey: 'developer', employeeId: 'executor-1' }],
    workspaceId: 'workspace-1', knowledgeSourceIds: [], maxCostMicros: 1000, maxRuns: 2, maxRework: 1, expiresAt: Date.now() + 60_000, changeReason: 'Owner质量管理', ...extra }
}

test('Given代码执行准备明确委托质量决定 When解析冻结输入 Then允许代码成果契约且不伪造文本交付', () => {
  expect(parseOwnerExecutionInput(input('development', { qualityManagementVersion: 1 }))).toMatchObject({ executionKind: 'development', qualityManagementVersion: 1 })
  expect(() => parseOwnerExecutionInput(input('controlled', { qualityManagementVersion: 1 }))).toThrow('完整成果')
})


test('Given自主修改授权 When解析执行范围 Then必须绑定研发范围和质量委托', () => {
  const parsed = parseOwnerExecutionInput(input('development', { qualityManagementVersion: 1, autonomousWorkspaceEditVersion: 1 }))
  expect(parsed.autonomousWorkspaceEditVersion).toBe(1)
  expect(() => parseOwnerExecutionInput(input('development', { autonomousWorkspaceEditVersion: 1 }))).toThrow('研发范围与质量委托')
  expect(() => parseOwnerExecutionInput(input('controlled', { textDeliveryVersion: 1, qualityManagementVersion: 1, autonomousWorkspaceEditVersion: 1 }))).toThrow('研发范围与质量委托')
  expect(parseOwnerExecutionInput(input('development', { qualityManagementVersion: 1 })).autonomousWorkspaceEditVersion).toBeUndefined()
})

import { linkSync, mkdtempSync, rmSync, symlinkSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installSkillFiles } from './skill-files'
import { freezeSkillFiles } from './project-owner-execution-source'

test('Owner 冻结内置来源回执并拒绝篡改、隐藏文件和链接', () => {
  const dir = mkdtempSync(join(tmpdir(), 'owner-origin-'))
  try {
    const root = join(dir, 'skills')
    const src = join(dir, 'src')
    const target = join(root, 'coach')
    const receipt = join(target, '.gravitas-origin.json')
    mkdirSync(src)
    mkdirSync(root)
    writeFileSync(join(src, 'SKILL.md'), 'original')
    installSkillFiles(src, target, 'builtin:coach')
    expect(freezeSkillFiles(root).map(x => x.path)).toEqual(['coach/.gravitas-origin.json', 'coach/SKILL.md'])
    writeFileSync(join(target, 'SKILL.md'), 'changed')
    expect(() => freezeSkillFiles(root)).toThrow()
    writeFileSync(join(target, 'SKILL.md'), 'original')
    writeFileSync(join(target, '.secret'), 'blocked')
    expect(() => freezeSkillFiles(root)).toThrow()
    rmSync(join(target, '.secret'))
    linkSync(receipt, join(dir, 'copy'))
    expect(() => freezeSkillFiles(root)).toThrow()
    rmSync(receipt)
    symlinkSync(join(dir, 'copy'), receipt)
    expect(() => freezeSkillFiles(root)).toThrow()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
