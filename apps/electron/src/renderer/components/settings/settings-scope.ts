import type { WorkspaceMcpConfig } from '@gravitas/shared'

export function settingsWorkspaceId(inStudio: boolean, projectId: string | null,
  scope: { projectId: string; workspaceId: string } | null, currentId: string | null) {
  if (!inStudio) return currentId
  return scope && scope.projectId === projectId ? scope.workspaceId : null
}

/** 仅显式选取可供配置助手使用的字段。环境变量、请求头、地址和参数都可能含凭证。 */
export function mcpInventory(config: WorkspaceMcpConfig) {
  return Object.entries(config.servers).map(([name, entry]) => ({
    name, type: entry.type, enabled: entry.enabled === true,
  }))
}

export async function boundedRead<T>(read: () => Promise<T>, ms = 8000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([read(), new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('读取超时')), ms)
    })])
  } finally { clearTimeout(timer) }
}
