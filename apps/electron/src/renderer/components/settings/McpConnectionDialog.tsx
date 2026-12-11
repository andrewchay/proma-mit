import * as React from 'react'
import { atom, useAtom } from 'jotai'
import { ExternalLink, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import type { McpConnectionResult } from '@gravitas/shared'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'

interface McpConnectionDialogProps {
  workspaceSlug: string
  name: string
  onClose: () => void
}

export function McpConnectionDialog({ workspaceSlug, name, onClose }: McpConnectionDialogProps): React.ReactElement {
  const connectionAtom = React.useMemo(() => atom<McpConnectionResult | 'connecting' | null>(null), [])
  const [connection, setConnection] = useAtom(connectionAtom)
  const connect = React.useCallback(async () => {
    setConnection('connecting')
    try {
      setConnection(await window.electronAPI.connectMcpServer(workspaceSlug, name))
    } catch (error) {
      setConnection({ status: 'failed', message: error instanceof Error ? error.message : '连接失败' })
    }
  }, [setConnection, workspaceSlug, name])

  React.useEffect(() => window.electronAPI.onMcpAuthResolved(({ workspaceSlug: workspace, serverName, error }) => {
    if (workspace !== workspaceSlug || serverName !== name) return
    if (error) setConnection({ status: 'failed', message: error })
    else void connect()
  }), [workspaceSlug, name, setConnection, connect])

  const result = connection === 'connecting' ? null : connection
  const authorizationUrl = result?.status === 'authorization_required' ? result.authorizationUrl : null
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{authorizationUrl ? 'MCP 服务器需要授权' : '连接 MCP 服务器'}</DialogTitle>
          <DialogDescription>{name}</DialogDescription>
        </DialogHeader>
        <div className="text-sm text-muted-foreground" role="status">
          {connection === 'connecting' && '正在连接服务器…'}
          {result?.status === 'connected' && '连接成功。启用此服务器后即可在 Agent 会话中使用。'}
          {result?.status === 'failed' && result.message}
          {authorizationUrl && '请在系统浏览器中登录并完成授权。返回 Gravitas 后将自动复测连接。'}
          {connection === null && '连接已保存的服务器。如果需要 OAuth，授权入口会显示在这里。'}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>关闭</Button>
          {authorizationUrl && <Button type="button" variant="outline" onClick={() => { void connect() }}>重新连接</Button>}
          {authorizationUrl ? (
            <Button type="button" onClick={() => {
              void window.electronAPI.openExternal(authorizationUrl).catch(() => toast.error('无法打开授权页，请重试'))
            }}>
              <ExternalLink size={14} />
              打开授权页
            </Button>
          ) : result?.status !== 'connected' && (
            <Button type="button" disabled={connection === 'connecting'} onClick={() => { void connect() }}>
              {connection === 'connecting' && <Loader2 size={14} className="animate-spin" />}
              {result?.status === 'failed' ? '重试连接' : '连接服务器'}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
