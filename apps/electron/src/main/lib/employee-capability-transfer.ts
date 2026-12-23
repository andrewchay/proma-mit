import { createHash } from 'node:crypto'
import { scanSampleForSensitiveContent } from './agent-employee-sample-scan'
import { getGovernancePolicy } from './employee-capability-governance-policy'
import * as store from './project-sqlite-store'
import type { AgentEmployeeLearningSample } from './project-types'

export interface CapabilityTransferSource {
  agentId: string
  versionId: string
  contentHash: string
}

/** 只允许迁移来源员工已激活的角色级方法。来源样本用于分隔项目，正文不进入目标评测。 */
export function prepareCapabilityTransfer(sourceAgentId: string, targetAgentId: string) {
  if (!sourceAgentId || sourceAgentId === targetAgentId) throw new Error('请选择不同的来源员工')
  if (!store.getAgentEmployee(sourceAgentId)?.enabled) throw new Error('来源 AI 员工不存在或已停用')
  const version = store.getActiveAgentEmployeeCapabilityVersions(sourceAgentId).find((item) => item.scope === 'role')
  const content = version?.content.trim()
  if (!version || !content) throw new Error('来源员工没有已激活的角色级方法')
  if (scanSampleForSensitiveContent(content).length > 0) throw new Error('来源方法包含疑似敏感信息，须先在来源侧脱敏')
  const sourceProjectIds = new Set(store.listAgentEmployeeLearningSamples(sourceAgentId).map((sample) => sample.projectId))
  return {
    content,
    sourceProjectIds,
    minTargetSamples: Math.max(3, getGovernancePolicy().minSanitizedSamples),
    evidence: { agentId: sourceAgentId, versionId: version.id, contentHash: createHash('sha256').update(content).digest('hex') } satisfies CapabilityTransferSource,
  }
}

export function assertCapabilityTransferEvidence(
  source: CapabilityTransferSource,
  targetAgentId: string,
  samples: readonly AgentEmployeeLearningSample[],
): void {
  const current = prepareCapabilityTransfer(source.agentId, targetAgentId)
  if (current.evidence.versionId !== source.versionId || current.evidence.contentHash !== source.contentHash) {
    throw new Error('来源方法已变化，请重新运行迁移评测')
  }
  if (samples.length < current.minTargetSamples || samples.some((sample) => current.sourceProjectIds.has(sample.projectId))) {
    throw new Error('目标迁移评测样本不再满足独立项目范围，请重新运行评测')
  }
}
