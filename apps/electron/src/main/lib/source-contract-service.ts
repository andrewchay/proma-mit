/**
 * G43 主进程来源解析：shared 校验契约结构，这里实时核对现有授权与版本。
 * 不保存来源、不开放 IPC；后续浏览器和文件适配器必须提供当前权威状态。
 */
import type { SourceContractChain } from '@gravitas/shared'
import { parseSourceContractChain } from '@gravitas/shared'
import { getAgentWorkspace } from './agent-workspace-manager'
import { hasProjectWorkspaceBinding } from './project-workspace-bindings'

export interface SourceContractScope {
  workspaceId: string
  projectId?: string
}

/** 由原业务适配器读取，不接受渲染进程自行声明为当前状态。 */
export interface SourceContractAuthority {
  state: 'active' | 'revoked' | 'missing'
  currentVersion?: string
  currentPolicyRevision: string
}

export function resolveSourceContract(
  input: unknown,
  scope: SourceContractScope,
  authority: SourceContractAuthority,
): SourceContractChain {
  const contract = parseSourceContractChain(input)
  const { source, snapshot, evidence } = contract

  if (source.workspaceId !== scope.workspaceId) throw new Error('来源与当前工作区不一致')
  if (!getAgentWorkspace(scope.workspaceId)) throw new Error('当前工作区不可用')
  if (source.projectId && source.projectId !== scope.projectId) throw new Error('项目与来源不一致')
  const projectId = scope.projectId ?? source.projectId
  if (projectId && !hasProjectWorkspaceBinding(projectId, source.workspaceId)) {
    throw new Error('项目没有该工作区的读取授权')
  }

  if (authority.state !== 'active') throw new Error('来源已失效')
  if (authority.currentPolicyRevision !== source.policyRevision) throw new Error('来源策略已变化，请重新确认')
  if (!source.capabilities.includes('read')) throw new Error('来源没有读取能力')
  if (snapshot) {
    if (!source.capabilities.includes('capture')) throw new Error('来源没有采集能力')
    if (!authority.currentVersion || snapshot.version !== authority.currentVersion) {
      throw new Error('快照版本已过期，请重新采集')
    }
  }
  if (evidence && !source.capabilities.includes('locate')) throw new Error('来源没有定位能力')

  return contract
}

/** 旧会话没有来源绑定时仍走原流程；只要提供契约就必须完整通过校验。 */
export function resolveOptionalSourceContract(
  input: unknown,
  scope: SourceContractScope,
  authority: SourceContractAuthority,
): SourceContractChain | undefined {
  return input === undefined ? undefined : resolveSourceContract(input, scope, authority)
}
