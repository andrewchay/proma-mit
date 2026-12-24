import * as React from 'react'
import { atom, useAtom, useAtomValue } from 'jotai'
import { Globe, Loader2, Plus, X } from 'lucide-react'
import type { EvidenceRef, Snapshot, WorkbenchBrowserBounds, WorkbenchBrowserSessionState } from '@gravitas/shared'
import { agentChannelIdAtom, agentModelIdAtom, currentAgentWorkspaceIdAtom } from '../../atoms/agent-atoms'
import { useCreateSession } from '../../hooks/useCreateSession'
import { toast } from 'sonner'

export const workbenchBrowserOpenAtom = atom(false)
const sessionAtom = atom<WorkbenchBrowserSessionState | null>(null)
const snapshotAtom = atom<Snapshot | null>(null)
const evidenceAtom = atom<EvidenceRef | null>(null)
const evidenceStatusAtom = atom('')
const questionAtom = atom('')
const addressAtom = atom('')
const busyAtom = atom(false)
const errorAtom = atom<string | null>(null)

function clippedBounds(element: HTMLElement): WorkbenchBrowserBounds {
  const rect = element.getBoundingClientRect()
  const left = Math.max(0, rect.left)
  const top = Math.max(0, rect.top)
  return {
    x: left,
    y: top,
    width: Math.max(0, Math.min(rect.right, window.innerWidth) - left),
    height: Math.max(0, Math.min(rect.bottom, window.innerHeight) - top),
  }
}

/** G44 首阶段：浏览与标签管理；页面取证和 Agent 问答不在此处注入。 */
export function WorkbenchBrowserPanel({ onClose }: { onClose: () => void }): React.ReactElement {
  const api = window.electronAPI?.workbenchBrowser
  const workspaceId = useAtomValue(currentAgentWorkspaceIdAtom)
  const channelId = useAtomValue(agentChannelIdAtom)
  const modelId = useAtomValue(agentModelIdAtom)
  const { createAgent } = useCreateSession()
  const [session, setSession] = useAtom(sessionAtom)
  const [snapshot, setSnapshot] = useAtom(snapshotAtom)
  const [evidence, setEvidence] = useAtom(evidenceAtom)
  const [evidenceStatus, setEvidenceStatus] = useAtom(evidenceStatusAtom)
  const [question, setQuestion] = useAtom(questionAtom)
  const [address, setAddress] = useAtom(addressAtom)
  const [busy, setBusy] = useAtom(busyAtom)
  const [error, setError] = useAtom(errorAtom)
  const contentRef = React.useRef<HTMLDivElement>(null)
  const sessionRef = React.useRef(session)
  sessionRef.current = session

  React.useEffect(() => {
    const target = contentRef.current
    if (!target) return
    const update = () => {
      const current = sessionRef.current
      if (!current || !api) return
      void api.setBounds(current.sessionId, clippedBounds(target)).catch(() => undefined)
    }
    const observer = new ResizeObserver(update)
    observer.observe(target)
    window.addEventListener('scroll', update, true)
    window.addEventListener('resize', update)
    update()
    return () => {
      observer.disconnect()
      window.removeEventListener('scroll', update, true)
      window.removeEventListener('resize', update)
    }
  }, [api])

  React.useEffect(() => () => {
    const current = sessionRef.current
    sessionRef.current = null
    if (current && api) void api.close(current.sessionId).catch(() => undefined)
    setSession(null)
    setSnapshot(null)
    setEvidence(null)
    setEvidenceStatus('')
  }, [api, setSession, setSnapshot, setEvidence, setEvidenceStatus])

  async function run(action: () => Promise<WorkbenchBrowserSessionState>): Promise<void> {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      setSession(await action())
      setSnapshot(null)
      setEvidence(null)
      setEvidenceStatus('')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  async function open(): Promise<void> {
    if (!api) return setError('当前环境不支持工作台浏览器')
    if (!workspaceId) return setError('请先选择 Agent 工作区，以隔离浏览分区')
    const target = contentRef.current
    if (!target) return
    await run(() => api.open({ workspaceId, url: address.trim() || undefined, bounds: clippedBounds(target) }))
  }

  async function capture(): Promise<void> {
    if (!session || !api || busy) return
    setBusy(true)
    setError(null)
    try {
      const result = await api.captureSnapshot(session.sessionId)
      setSnapshot(result.snapshot)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  async function saveEvidence(): Promise<void> {
    if (!session || !api || busy) return
    setBusy(true)
    setError(null)
    try {
      const result = await api.createEvidence(session.sessionId)
      setEvidence(result.evidence)
      setSnapshot(result.snapshot)
      setEvidenceStatus('已保存选区证据，可在同版页面回跳。')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally { setBusy(false) }
  }

  async function locateEvidence(): Promise<void> {
    if (!session || !evidence || !api || busy) return
    setBusy(true)
    setError(null)
    try {
      const result = await api.locateEvidence(session.sessionId, evidence.evidenceId)
      setEvidenceStatus(result.status === 'located' ? '已定位到同版证据。' : '页面已换版，已保留历史证据，未自动命中新内容。')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally { setBusy(false) }
  }

  async function ask(): Promise<void> {
    if (!session || !snapshot || !workspaceId || busy) return
    const text = question.trim()
    if (!text) return setError('请输入关于当前页的问题')
    if (!channelId || !modelId) return setError('请先在 Agent 设置中选择渠道和模型')
    const sourceSnapshot = { sessionId: session.sessionId, snapshotId: snapshot.snapshotId }
    setBusy(true)
    setError(null)
    try {
      const agentSessionId = await createAgent({ workspaceId })
      if (!agentSessionId) throw new Error('无法创建 Agent 会话')
      await window.electronAPI.sendAgentMessage({
        sessionId: agentSessionId, userMessage: text, channelId, modelId, workspaceId, sourceSnapshot,
        clientQueueId: crypto.randomUUID(),
      })
      setQuestion('')
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause)
      setError(message)
      toast.error(message)
    } finally {
      setBusy(false)
    }
  }

  async function close(): Promise<void> {
    const current = session
    if (current && api) {
      try { await api.close(current.sessionId) } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause))
        return
      }
    }
    sessionRef.current = null
    setSession(null)
    setSnapshot(null)
    setEvidence(null)
    setEvidenceStatus('')
    onClose()
  }

  const activeTab = session?.tabs.find(tab => tab.visible)
  return <section aria-label="工作台浏览器" className="overflow-hidden rounded-2xl bg-card shadow-sm ring-1 ring-border/40">
    <div className="flex flex-wrap items-center gap-2 border-b border-border/40 px-3 py-2">
      <Globe size={16} className="text-primary" aria-hidden />
      <form className="min-w-[12rem] flex-1" onSubmit={event => {
        event.preventDefault()
        if (!session) return void open()
        if (address.trim()) void run(() => api!.navigate(session.sessionId, address.trim()))
      }}>
        <input aria-label="网页地址" value={address} onChange={event => setAddress(event.target.value)}
          placeholder="输入 HTTP 或 HTTPS 地址" className="h-8 w-full rounded-md bg-background px-2 text-xs outline-none ring-1 ring-border focus:ring-ring" />
      </form>
      <button type="button" onClick={() => {
        if (!session) return void open()
        if (address.trim()) void run(() => api!.navigate(session.sessionId, address.trim()))
      }} disabled={busy || !api}
        className="rounded-md bg-primary px-2.5 py-1.5 text-xs text-primary-foreground disabled:opacity-50">
        {busy ? <Loader2 size={14} className="animate-spin" aria-label="正在打开" /> : session ? '转到' : '启用浏览'}
      </button>
      {session && <>
        <button type="button" onClick={() => void capture()} disabled={busy || !activeTab}
          className="rounded-md px-2 py-1.5 text-xs text-primary hover:bg-muted disabled:opacity-50">读取当前页</button>
        <button type="button" aria-label="新建标签" onClick={() => void run(() => api!.createTab(session.sessionId, address.trim() || undefined))}
          className="rounded-md p-1.5 text-primary hover:bg-muted"><Plus size={15} /></button>
        <button type="button" aria-label="关闭浏览" onClick={() => void close()}
          className="rounded-md p-1.5 text-muted-foreground hover:bg-muted"><X size={15} /></button>
      </>}
    </div>
    {session && session.tabs.length > 0 && <div className="flex gap-1 overflow-x-auto border-b border-border/40 px-2 py-1.5" role="tablist" aria-label="浏览器标签">
      {session.tabs.map(tab => <div key={tab.tabId} className="flex shrink-0 items-center rounded-md bg-muted/60 text-xs">
        <button type="button" role="tab" aria-selected={tab.visible} onClick={() => void run(() => api!.selectTab(session.sessionId, tab.tabId))}
          className="max-w-40 truncate px-2 py-1">{tab.title || tab.url || '新建标签页'}</button>
        <button type="button" aria-label={`关闭标签 ${tab.title || tab.tabId}`} onClick={() => void run(() => api!.closeTab(session.sessionId, tab.tabId))}
          className="px-1.5 text-muted-foreground hover:text-foreground"><X size={12} /></button>
      </div>)}
    </div>}
    {error && <p role="alert" className="bg-destructive/5 px-3 py-2 text-xs text-destructive">{error}</p>}
    {snapshot && <>
      <p role="status" className="bg-primary/5 px-3 py-2 text-xs text-primary">
        已读取当前页 · {snapshot.coverage === 'complete' ? '完整范围' : '存在缺失'} · {snapshot.snapshotId.slice(0, 8)}
      </p>
      <div className="flex flex-wrap items-center gap-2 px-3 py-2 text-xs">
        <button type="button" onClick={() => void saveEvidence()} disabled={busy} className="text-primary hover:underline">保存选区证据</button>
        {evidence && <button type="button" onClick={() => void locateEvidence()} disabled={busy} className="text-primary hover:underline">回跳证据</button>}
        {evidenceStatus && <span className="text-muted-foreground">{evidenceStatus}</span>}
      </div>
      <form className="flex flex-wrap items-center gap-2 border-t border-border/40 px-3 py-2" onSubmit={event => { event.preventDefault(); void ask() }}>
        <span className="basis-full text-[11px] text-muted-foreground">本轮只读快照 · {modelId ?? '未选模型'} · {channelId ?? '未选渠道'}</span>
        <input aria-label="关于当前页的问题" value={question} onChange={event => setQuestion(event.target.value)}
          placeholder="例如：这里怎么算的？" className="h-8 min-w-48 flex-1 rounded-md bg-background px-2 text-xs outline-none ring-1 ring-border focus:ring-ring" />
        <button type="submit" disabled={busy} className="rounded-md bg-primary px-2.5 py-1.5 text-xs text-primary-foreground disabled:opacity-50">提问当前页</button>
      </form>
    </>}
    <div ref={contentRef} aria-label="浏览器内容区域" className="grid h-[560px] min-h-80 place-items-center bg-muted/20 text-sm text-muted-foreground">
      {!session && <p>浏览在独立内存分区中进行，关闭后释放标签视图。</p>}
      {session && !activeTab && <p>当前没有打开的标签。</p>}
    </div>
  </section>
}
