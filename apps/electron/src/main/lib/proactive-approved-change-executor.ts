import type { CreateProactiveScheduleInput, ProactiveApproval } from '@gravitas/shared'
import { createMonitor } from './monitor-service'
import { createMemoryItem } from './memory-plugin-service'
import { createApprovedWorkspaceSkill } from './agent-workspace-manager'
import type { CreateMonitorInput } from './monitor-service'
import type { MemoryItemKind } from './memory-plugin-service'
import { adoptAgentEmployeeCapabilityVersion, getActiveAgentEmployeeCapabilityVersions, getAgentEmployee, listAgentEmployeeLearningSamples } from './project-sqlite-store'
import { createHash } from 'node:crypto'
import { fingerprintCapabilityEvidence } from './employee-capability-evidence'
import { assertCapabilityTransferEvidence } from './employee-capability-transfer'

export interface ApprovedChangeExecutorDependencies {
  createSchedule: (input: CreateProactiveScheduleInput) => void
}

/**
 * 执行用户已确认的主动变更。
 *
 * 该入口只认识结构化的审批 payload；涉及文件的 Skill 创建被限制在显式工作区的
 * skills/ 目录中，其他未知类型一律失败并由 ApprovalService 记录执行错误。
 */
export async function executeApprovedChange(
  approval: ProactiveApproval,
  dependencies: ApprovedChangeExecutorDependencies,
): Promise<void> {
  const change = approval.proposedChange
  if (!isRecord(change) || typeof change.type !== 'string') throw new Error('审批变更格式无效')

  switch (change.type) {
    case 'memory_write': {
      if (!isString(change.title) || !isString(change.content)) throw new Error('记忆审批缺少标题或内容')
      createMemoryItem({
        title: change.title,
        content: change.content,
        kind: normalizeMemoryKind(change.kind),
        tags: stringArray(change.tags),
        confidence: typeof change.confidence === 'number' && change.confidence >= 0 && change.confidence <= 1 ? change.confidence : 0.8,
        sourceRunId: approval.runId ?? null,
        sourceSessionId: isNullableString(change.sourceSessionId) ? change.sourceSessionId : null,
      })
      return
    }
    case 'schedule_create': {
      if (!isRecord(change.input)) throw new Error('定时任务审批缺少创建参数')
      dependencies.createSchedule(change.input as unknown as CreateProactiveScheduleInput)
      return
    }
    case 'monitor_create': {
      if (!isRecord(change.input)) throw new Error('监听任务审批缺少创建参数')
      createMonitor(change.input as unknown as CreateMonitorInput)
      return
    }
    case 'employee_capability_adopt': {
      if (approval.sourceType !== 'employee_capability') throw new Error('员工能力候选必须来自专用审批')
      if (!isString(change.agentId) || !isString(change.scope) || !isString(change.content) || !isString(change.contentHash) || !isNumber(change.versionNumber)) {
        throw new Error('员工能力推广审批缺少必要字段')
      }
      const employee = getAgentEmployee(change.agentId)
      if (!employee) throw new Error('目标 AI 员工不存在或已删除')
      if (!employee.enabled) throw new Error('目标 AI 员工已停用，不能推广能力')
      if (change.scope !== 'role' && change.scope !== 'workspace') throw new Error('员工能力 scope 非法')
      if (change.scope === 'workspace') {
        if (!isString(change.workspaceId)) throw new Error('工作区能力推广必须指定 workspaceId')
        const allowedWorkspaceIds = new Set([employee.workspaceId, ...(employee.workspaceIds ?? [])].filter((id): id is string => Boolean(id)))
        if (!allowedWorkspaceIds.has(change.workspaceId)) throw new Error('目标工作区不在该员工获准服务的范围内')
      }
      if (createHash('sha256').update(change.content).digest('hex') !== change.contentHash) throw new Error('能力内容 hash 校验失败')
      const evidenceIds = stringArray(change.evidenceSampleIds)
      if (!Array.isArray(change.evidenceSampleIds) || evidenceIds.length !== change.evidenceSampleIds.length || evidenceIds.length < 3 || new Set(evidenceIds).size !== evidenceIds.length) {
        throw new Error('能力推广缺少有效的独立证据引用，请重新生成候选')
      }
      const agentId = change.agentId
      adoptAgentEmployeeCapabilityVersion({
        agentId: change.agentId,
        parentVersionId: typeof change.parentVersionId === 'string' ? change.parentVersionId : undefined,
        versionNumber: change.versionNumber,
        scope: change.scope,
        workspaceId: typeof change.workspaceId === 'string' ? change.workspaceId : undefined,
        content: change.content,
        contentHash: change.contentHash,
        source: 'evolution',
        retiredAt: undefined,
      }, { auditReason: approval.decisionReason ?? '', validateEvidence: () => {
        const currentEmployee = getAgentEmployee(agentId)
        if (!currentEmployee?.enabled) throw new Error('目标 AI 员工已停用或删除，不能推广能力')
        if (change.scope === 'workspace' && ![currentEmployee.workspaceId, ...(currentEmployee.workspaceIds ?? [])].includes(typeof change.workspaceId === 'string' ? change.workspaceId : undefined)) {
          throw new Error('目标工作区不在该员工获准服务的范围内')
        }
        const evidence = listAgentEmployeeLearningSamples(agentId).filter((sample) => evidenceIds.includes(sample.id))
        if (evidence.length !== evidenceIds.length || evidence.some((sample) => sample.privacyStatus !== 'sanitized' || sample.outcome === 'manual_excluded' || (change.scope === 'workspace' && sample.workspaceId !== change.workspaceId))) {
          throw new Error('能力推广证据已删除、排除或不属于目标工作区，请重新生成候选')
        }
        if (!isString(change.evidenceFingerprint) || fingerprintCapabilityEvidence(evidence) !== change.evidenceFingerprint) throw new Error('能力推广证据已变更或缺少冻结摘要，请重新生成候选')
        if (isRecord(change.evaluation) && change.scope === 'workspace') {
          const inheritedRole = getActiveAgentEmployeeCapabilityVersions(agentId).find((version) => version.scope === 'role')
          if (inheritedRole?.id !== change.evaluation.inheritedRoleVersionId) throw new Error('目标角色基线已变化，请重新评测')
        }
        if (isRecord(change.evaluation) && change.evaluation.transferSource !== undefined) {
          const source = change.evaluation.transferSource
          if (!isRecord(source) || !isString(source.agentId) || !isString(source.versionId) || !isString(source.contentHash)) {
            throw new Error('迁移审批缺少来源方法版本')
          }
          assertCapabilityTransferEvidence({ agentId: source.agentId, versionId: source.versionId, contentHash: source.contentHash }, agentId, evidence)
        }
      } })
      return
    }
    case 'skill_create': {
      if (!isString(change.workspaceId) || !isString(change.name) || !isString(change.content)) {
        throw new Error('Skill 审批缺少目标工作区、名称或内容')
      }
      createApprovedWorkspaceSkill(change.workspaceId, change.name, change.content)
      return
    }
    default:
      throw new Error(`审批变更类型暂不支持执行: ${change.type}`)
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function isNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string'
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

function normalizeMemoryKind(value: unknown): MemoryItemKind {
  const kinds: MemoryItemKind[] = ['preference', 'correction', 'sop', 'diary', 'fact', 'unknown']
  return typeof value === 'string' && kinds.includes(value as MemoryItemKind) ? value as MemoryItemKind : 'unknown'
}
