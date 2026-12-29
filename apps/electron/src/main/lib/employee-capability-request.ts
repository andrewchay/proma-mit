import { createHash } from 'node:crypto'
import type { AgentEmployeeCapabilityVersion } from './project-types'
import { detectCapabilityConflicts, hasBlockingConflict } from './agent-employee-capability-conflict'

export const capabilityDigest = (text: string) => createHash('sha256').update(text).digest('hex')

/** 新委托只使用当前角色及该工作区的一份快照。既有执行仍引用派工时冻结的正文。 */
export function capabilityRequest(agentId: string, workspaceId: string | undefined, versions: AgentEmployeeCapabilityVersion[]) {
  const scopes = new Set<string>()
  for (const v of versions) {
    if (v.agentId !== agentId || v.status !== 'active' || scopes.has(v.scope) ||
      (v.scope === 'role' ? v.workspaceId != null : v.scope !== 'workspace' || !workspaceId || v.workspaceId !== workspaceId)) {
      throw new Error('能力版本与员工或工作区不符')
    }
    if (capabilityDigest(v.content) !== v.contentHash) throw new Error('能力正文已变化，请重新评测')
    scopes.add(v.scope)
  }
  const conflicts = detectCapabilityConflicts({
    roleContent: versions.find(v => v.scope === 'role')?.content,
    workspaceContent: versions.find(v => v.scope === 'workspace')?.content,
  })
  if (hasBlockingConflict(conflicts)) throw new Error('恢复后的能力组合存在冲突，请重新评测')
  const content = versions.map(v => v.content).filter(Boolean).join('\n\n')
  return { versionIds: versions.map(v => v.id), hash: capabilityDigest(content),
    prompt: content ? '\n\n## 已冻结员工能力版本\n' + content : '' }
}
