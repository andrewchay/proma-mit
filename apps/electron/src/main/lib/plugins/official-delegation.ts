import type { AgentThinkingLevel, PromaPermissionMode } from '@gravitas/shared'

export function isDirectorRoleAgent(name: string): boolean {
  return name === 'new-media-copywriter' || name === 'new-media-designer'
}

export function directorRolePermissionMode(name: string, parentMode: PromaPermissionMode): PromaPermissionMode {
  return isDirectorRoleAgent(name) ? 'safe' : parentMode
}

/** 官方角色只收窄父权限。模型建议不能覆盖用户选择。 */
export function delegationPolicy(name: string, parent: PromaPermissionMode, provider: string,
  model: string | undefined, preference: () => AgentThinkingLevel | undefined) {
  const textOnly = isDirectorRoleAgent(name)
  return {
    permissionMode: directorRolePermissionMode(name, parent),
    disableTools: textOnly,
    systemPromptMode: textOnly ? 'direct' as const : 'standard' as const,
    ...(name === 'new-media-designer' && provider === 'zhipu' && model?.toLowerCase() === 'glm-5.3-flash'
      ? { thinkingLevel: preference() ?? 'low' as const } : {}),
  }
}
