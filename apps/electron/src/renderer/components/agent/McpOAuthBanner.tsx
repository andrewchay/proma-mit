/**
 * McpOAuthBanner — MCP OAuth 授权提示横幅
 *
 * 当 MCP 服务器需要用户完成 OAuth 授权时显示，引导用户在浏览器中完成授权。
 * 授权完成后 DeepLink 会自动清除对应请求；用户也可以手动关闭提示。
 */

import type * as React from 'react'
import { useAtom } from 'jotai'
import { KeyRound, X, ExternalLink } from 'lucide-react'
import { toast } from 'sonner'
import { allPendingMcpOAuthRequestsAtom } from '@/atoms/agent-atoms'

interface McpOAuthBannerProps {
  sessionId: string
}

export function McpOAuthBanner({ sessionId }: McpOAuthBannerProps): React.ReactElement | null {
  const [allRequests, setAllRequests] = useAtom(allPendingMcpOAuthRequestsAtom)
  const requests = allRequests.get(sessionId) ?? []
  const request = requests[0]
  if (!request) return null

  const handleDismiss = (): void => {
    setAllRequests((prev) => {
      const map = new Map(prev)
      const remaining = (map.get(sessionId) ?? []).filter((item) => item !== request)
      if (remaining.length) map.set(sessionId, remaining)
      else map.delete(sessionId)
      return map
    })
  }

  const { authorizationUrl } = request

  return (
    <div className="mx-4 mb-3 rounded-xl bg-card shadow-lg overflow-hidden animate-in slide-in-from-bottom-2 duration-200">
      <div className="flex items-center justify-between px-3 py-2">
        <div className="flex items-center gap-2">
          <KeyRound className="size-4 text-primary" />
          <span className="text-sm font-medium">MCP 服务器需要授权</span>
          {requests.length > 1 && (
            <span className="text-xs text-muted-foreground">(+{requests.length - 1})</span>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          <span className="text-xs text-muted-foreground font-mono">{request.serverName}</span>
          <button
            type="button"
            className="size-5 flex items-center justify-center rounded-md text-muted-foreground/50 hover:text-foreground hover:bg-muted/60 transition-colors"
            onClick={handleDismiss}
            title="关闭提示"
          >
            <X className="size-3.5" />
          </button>
        </div>
      </div>

      <div className="px-3 pb-2 space-y-1.5">
        <p className="text-xs text-foreground">
          请在浏览器中完成 <span className="font-medium">{request.serverName}</span> 的 OAuth 授权。
          授权完成后，新一轮对话会重新连接服务器。
        </p>
        {authorizationUrl && (
          <button
            type="button"
            className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
            onClick={() => {
              void window.electronAPI.openExternal(authorizationUrl).catch(() => toast.error('无法打开授权页，请重试'))
            }}
          >
            <ExternalLink className="size-3" />
            打开授权页
          </button>
        )}
      </div>

    </div>
  )
}
