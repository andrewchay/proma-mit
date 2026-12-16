import { useEffect, useMemo } from 'react'
import { atom, useAtom, useSetAtom } from 'jotai'
import type { OpenOwnerAgentHandoffRequest, OwnerAgentHandoff } from '@gravitas/shared'
import { activeViewAtom } from '@/atoms/active-view'
import { agentSessionsAtom, currentAgentWorkspaceIdAtom } from '@/atoms/agent-atoms'
import { ownerConversationNavigationAtom } from '@/atoms/project-owner-management-atoms'
import { useOpenSession } from '@/hooks/useOpenSession'

export function OwnerAgentHandoffButton({ request }: { request: OpenOwnerAgentHandoffRequest }) {
  const { openSession } = useOpenSession()
  const setSessions = useSetAtom(agentSessionsAtom)
  const setWorkspace = useSetAtom(currentAgentWorkspaceIdAtom)
  const stateAtom = useMemo(() => atom({ busy: false, error: '' }), [request.projectId, request.taskId, request.questionId, request.deliveryReference?.messageId, request.deliveryReference?.stepKey, request.deliveryReference?.artifactHash])
  const [state, setState] = useAtom(stateAtom)
  const start = async () => {
    if (state.busy) return
    setState({ busy: true, error: '' })
    try {
      const response = await window.electronAPI.paa.project.openOwnerAgentHandoff(request)
      if (!response.ok) throw new Error(response.error.message)
      const { session, handoff } = response.value
      setSessions(sessions => [session, ...sessions.filter(item => item.id !== session.id)])
      setWorkspace(handoff.workspaceId)
      openSession('agent', session.id, session.title)
      setState({ busy: false, error: '' })
    } catch (error) {
      setState({ busy: false, error: error instanceof Error ? error.message : '无法打开 Agent 接手会话' })
    }
  }
  return <div className="mb-2">
    <button type="button" disabled={state.busy} className="rounded-lg bg-primary/10 px-3 py-2 text-sm text-primary disabled:opacity-50" onClick={() => void start()}>
      {state.busy ? '正在打开会话…' : '在 Agent 中接手'}
    </button>
    {state.error && <p role="alert" className="mt-1 text-xs text-destructive">{state.error}</p>}
  </div>
}

export function OwnerAgentHandoffBanner({ sessionId, streaming }: { sessionId: string; streaming: boolean }) {
  const stateAtom = useMemo(() => atom<{ handoff?: OwnerAgentHandoff; busy: boolean; evidence: string; error: string }>({ busy: false, evidence: '', error: '' }), [sessionId])
  const [state, setState] = useAtom(stateAtom)
  const navigate = useSetAtom(ownerConversationNavigationAtom)
  const setView = useSetAtom(activeViewAtom)
  useEffect(() => {
    let active = true
    const read = window.electronAPI?.paa?.project?.getOwnerAgentHandoff
    if (!read) return
    void read({ sessionId }).then(response => {
      if (!active) return
      if (!response.ok) throw new Error(response.error.message)
      if (response.value) setState(previous => ({ ...previous, handoff: response.value! }))
    }).catch(error => { if (active) setState(previous => ({ ...previous, error: error instanceof Error ? error.message : '无法读取 Owner 交接' })) })
    return () => { active = false }
  }, [sessionId, setState])
  const handoff = state.handoff
  if (!handoff) return state.error ? <p role="alert" className="mx-3 mt-2 text-xs text-destructive">{state.error}</p> : null
  function openOwner(handoff: OwnerAgentHandoff, messageId = handoff.returnedMessageId) {
    navigate({
      projectId: handoff.projectId, taskId: handoff.taskId, at: Date.now(),
      ...(messageId ? { decision: { id: messageId, title: 'Agent 交回结果', target: { kind: 'message', id: messageId } } } : {}),
    })
    setView('projects')
  }
  async function returnToOwner(current: OwnerAgentHandoff) {
    if (state.busy || streaming) return
    setState(previous => ({ ...previous, busy: true, error: '' }))
    try {
      const response = await window.electronAPI.paa.project.returnOwnerAgentHandoff({ sessionId, evidence: state.evidence })
      if (!response.ok) throw new Error(response.error.message)
      const messageId = response.value.id
      setState(previous => ({ ...previous, busy: false, handoff: { ...current, returnedMessageId: messageId } }))
      openOwner(current, messageId)
    } catch (error) {
      setState(previous => ({ ...previous, busy: false, error: error instanceof Error ? error.message : '无法交回 Owner' }))
    }
  }
  return <section aria-label="Owner 接手与回传" className="mx-3 mt-2 space-y-2 rounded-xl bg-muted/60 px-3 py-2 text-sm">
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <span className="font-medium">{handoff.projectTitle}{handoff.taskTitle ? ` · ${handoff.taskTitle}` : ''}</span>
      <span className="text-xs text-muted-foreground">{handoff.workspaceName}</span>
      {handoff.deliveryTitle && <span className="min-w-0 truncate text-xs text-muted-foreground">{handoff.deliveryTitle} · 版本 {handoff.deliveryReference?.artifactHash.slice(0, 12)}</span>}
      <button type="button" className="ml-auto text-xs text-primary underline" onClick={() => openOwner(handoff)}>{handoff.returnedMessageId ? '查看已交回结果' : '返回项目 Owner'}</button>
    </div>
    {handoff.questions.length > 0 && <details className="text-xs text-muted-foreground">
      <summary className="cursor-pointer">交接时待处理的问题（{handoff.questions.length}）</summary>
      <ul className="mt-1 list-disc pl-4">{handoff.questions.map((question, index) => <li key={index}>{question}</li>)}</ul>
    </details>}
    {!handoff.returnedMessageId && <p className="text-xs text-muted-foreground">你在 Agent 中发起的运行使用会话的模型和权限。交回后，Owner 按本项目现有的授权和剩余预算处理。</p>}
    {!handoff.returnedMessageId && <div className="flex flex-wrap items-end gap-2">
      <label className="min-w-48 flex-1 space-y-1 text-xs"><span>补充证据（选填）</span>
        <textarea className="block w-full resize-y rounded-md border bg-background px-2 py-1.5" rows={1} maxLength={4000} disabled={state.busy} value={state.evidence}
          onChange={event => { const evidence = event.target.value; setState(previous => ({ ...previous, evidence })) }} placeholder="例如 diff、CI 运行链接、报告版本或数据来源" />
      </label>
      <button type="button" className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground disabled:opacity-50"
        disabled={streaming || state.busy} onClick={() => void returnToOwner(handoff)}>{state.busy ? '正在交回…' : '将本轮结果交回 Owner'}</button>
    </div>}
    {state.error && <p role="alert" className="text-xs text-destructive">{state.error}</p>}
  </section>
}
