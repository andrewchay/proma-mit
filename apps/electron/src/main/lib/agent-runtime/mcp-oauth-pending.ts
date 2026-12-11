import type { McpAuthResolution } from '@gravitas/shared'

/**
 * MCP OAuth 授权 pending 注册表
 *
 * 当 MCP 服务器触发 authorization_code 授权码流程时，transport.connect 会抛出
 * UnauthorizedError。此时将 transport.finishAuth 回调按 workspaceSlug:serverName
 * 注册到本表。用户在浏览器完成授权后，DeepLink 回到 proma-mit://mcp-auth?code=...&...
 * 主进程根据 URL 中的 workspace/server 查找对应 finishAuth 并完成 token 交换。
 */

export interface PendingMcpOAuth {
  workspaceSlug: string
  serverName: string
  /** OAuth state 期望值，用于回调时校验 */
  expectedState: string
  finishAuth: (authorizationCode: string) => Promise<void>
  authorizationUrl?: string
  configKey?: string
  expiresAt: number
}

const pending = new Map<string, PendingMcpOAuth>()

function makeKey(workspaceSlug: string, serverName: string): string {
  return `${workspaceSlug}:${serverName}`
}

/** 注册一个等待授权的 MCP OAuth 会话 */
export function registerPendingMcpOAuth(
  workspaceSlug: string,
  serverName: string,
  expectedState: string,
  finishAuth: (code: string) => Promise<void>,
  request?: { authorizationUrl: string; configKey: string },
): void {
  for (const [key, value] of pending) {
    if (value.expiresAt <= Date.now()) pending.delete(key)
  }
  pending.set(makeKey(workspaceSlug, serverName), {
    workspaceSlug, serverName, expectedState, finishAuth, ...request, expiresAt: Date.now() + 10 * 60_000,
  })
}

export function getPendingMcpOAuth(workspaceSlug: string, serverName: string): PendingMcpOAuth | undefined {
  const entry = pending.get(makeKey(workspaceSlug, serverName))
  if (entry && entry.expiresAt > Date.now()) return entry
}

/** 仅消费匹配 state 的有效回调，旧浏览器标签不会清除新请求。 */
export function takePendingMcpOAuth(state: string): PendingMcpOAuth | undefined {
  for (const [key, entry] of pending) {
    if (entry.expectedState === state && entry.expiresAt > Date.now()) {
      pending.delete(key)
      return entry
    }
  }
}

export async function completeMcpOAuthCallback(callbackUrl: string, protocol: string): Promise<McpAuthResolution | undefined> {
  const url = URL.parse(callbackUrl)
  if (url?.protocol !== `${protocol}:` || url.hostname !== 'mcp-auth') return
  const state = url.searchParams.get('state')
  const code = url.searchParams.get('code')
  const denied = url.searchParams.has('error')
  if (!state || (!code && !denied)) return
  const request = takePendingMcpOAuth(state)
  if (!request) return
  const { workspaceSlug, serverName } = request
  if (!code || denied) return { workspaceSlug, serverName, error: '授权已取消，请重新连接。' }
  try {
    await request.finishAuth(code)
    return { workspaceSlug, serverName }
  } catch {
    return { workspaceSlug, serverName, error: '获取 MCP 访问令牌失败，请重新连接。' }
  }
}
