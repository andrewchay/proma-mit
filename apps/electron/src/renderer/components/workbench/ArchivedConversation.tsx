import { useEffect, useState } from 'react'
import type { SDKMessage } from '@gravitas/shared'
import type { ProjectArchiveScope } from '../../../types/project-archive'
import { projectSessions } from '../projects/project-sessions'
import { AgentMessages } from '../agent/AgentMessages'
import { SessionErrorBoundary } from '../tabs/SessionErrorBoundary'

interface Props extends ProjectArchiveScope {
  id: string
  busy: boolean
  close: () => void
  restore: () => void
}

export function ArchivedConversation({ id, projectId, workspaceId, busy, close, restore }: Props) {
  const [messages, setMessages] = useState<SDKMessage[]>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let active = true
    async function load() {
      const api = window.electronAPI
      const fresh = await api.listAgentSessions()
      if (!active) return
      if (!projectSessions(fresh, projectId, workspaceId, true).some(row => row.id === id)) {
        throw new Error('归档会话归属已变化')
      }
      const history = await api.getAgentSessionTranscript(id)
      if (active) setMessages(history)
    }
    void load().catch(() => { if (active) setFailed(true) })
    return () => { active = false }
  }, [id, projectId, workspaceId])

  return <section className="flex min-h-0 flex-1 flex-col" aria-label="归档预览">
    <div className="flex items-center gap-2 border-b px-3 py-2 text-xs">
      <span className="mr-auto text-muted-foreground">已归档 · 只读</span>
      <button className="gv-button" disabled={busy} onClick={close}>关闭预览</button>
      <button className="gv-button gv-primary" disabled={busy || !messages?.length} onClick={restore}>恢复并打开</button>
    </div>
    {failed || messages?.length === 0 ? <p role="alert" className="p-3">未能读取归档对话，请刷新后重试。</p>
      : messages ? <SessionErrorBoundary sessionId={id}>
        <AgentMessages sessionId={id} readOnly messagesLoaded streaming={false} persistedSDKMessages={messages}/>
      </SessionErrorBoundary> : <p className="p-3">正在加载历史对话…</p>}
  </section>
}
