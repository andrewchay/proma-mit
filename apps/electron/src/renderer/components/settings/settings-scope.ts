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

export type InventoryItem = ReturnType<typeof mcpInventory>[number]

/** 重新核对选定的服务。诊断结果只包含固定提示，不转发服务端错误。 */
export async function probeService(slug: string, server: InventoryItem,
  api: Pick<typeof window.electronAPI, 'getWorkspaceMcpConfig'|'testMcpServer'|'connectMcpServer'> = window.electronAPI) {
  const {name, type, enabled} = server
  try {
    const fresh = await boundedRead(() => api.getWorkspaceMcpConfig(slug))
    const entry = Object.hasOwn(fresh.servers, name) && fresh.servers[name]
    if (!enabled || !entry || entry.type !== type || !entry.enabled) return {ok:false, text:'配置已变化，请刷新'}
    if (type === 'stdio') {
      const result = await api.testMcpServer(name, { enabled, type, command: entry.command })
      return {ok:result.success, text:result.success ? '命令检查通过，未启动服务' : '命令检查失败，请核对路径'}
    }
    const result = await api.connectMcpServer(slug, name)
    return {ok:result.status==='connected', text:result.status === 'connected' ? '本次连接成功' : result.status === 'authorization_required'
      ? '需要授权，请在 MCP 配置中连接' : '连接失败，请检查服务地址或授权后重试'}
  } catch {return {ok:false,text:'检查失败，请核对配置后重试'}}
}
