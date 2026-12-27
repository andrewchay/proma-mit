import { useLayoutEffect, useMemo, useRef } from 'react'
import { atom, useAtom } from 'jotai'
import type { WorkbenchPreview } from '@gravitas/shared'

export interface ProjectCitation {
  sessionId: string
  snapshotId: string
  version: string
  range: string
  invalid?: boolean
}

export interface CitationControls {
  citation: ProjectCitation
  invalidate: () => void
  remove: () => void
}

interface Props extends CitationControls {
  agentSessionId: string
  question: string
  channelId?: string | null
  modelId?: string | null
  runtime: string
  streaming: boolean
  confirm: (clientQueueId: string) => Promise<void>
}

/** 只在本次预览中持有摘录，模型、问题、版本或会话改变时作废。 */
export function ProjectCitationCard({ citation, question, channelId, modelId, runtime, agentSessionId, streaming, remove, confirm }: Props) {
  const [review, setReview] = useAtom(useMemo(() => atom<WorkbenchPreview | null>(null), []))
  const [error, setError] = useAtom(useMemo(() => atom(''), []))
  const [busy, setBusy] = useAtom(useMemo(() => atom(false), []))
  const attempt = useRef(0)
  const { sessionId, snapshotId, range, version, invalid } = citation
  useLayoutEffect(() => {
    setReview(null)
    setBusy(false)
    setError('')
    return () => { attempt.current++ }
  }, [channelId, modelId, runtime, agentSessionId, question, sessionId, snapshotId, invalid, streaming, setReview, setBusy, setError])

  async function preview() {
    if (!channelId || !modelId || !question || invalid || busy) return
    const token = ++attempt.current
    setBusy(true)
    setError('')
    try {
      const result = await window.electronAPI.workbenchBrowser.preview({
        agentSessionId, sessionId, snapshotId, channelId, modelId, userMessage: question,
      })
      if (token === attempt.current) setReview(result)
    } catch (cause) {
      if (token === attempt.current) setError(String(cause))
    } finally {
      if (token === attempt.current) setBusy(false)
    }
  }
  return <section aria-label="本轮引用" className="mb-2 max-h-[32vh] space-y-2 overflow-auto rounded-xl bg-emerald-600/10 p-3 text-xs leading-5">
    <div className="flex items-center gap-2">
      <strong className="mr-auto">{range} · {version.slice(0, 10)}</strong>
      <button className="shrink-0 underline" disabled={busy} onClick={remove}>取消引用</button>
    </div>
    {invalid ? <p role="alert">此引用已失效。请重新读取并引用，或取消引用后继续普通对话。</p> : <>
      {review && <>
        <p className="break-words">{review.source} → {review.destination}</p>
        <pre aria-label="本轮引用原文" className="max-h-28 overflow-auto whitespace-pre-wrap break-words rounded-md bg-background p-2 font-sans">{review.text}</pre>
        <p className="break-words">问题 · {question}</p>
      </>}
      <p>本轮只发送问题、引用原文与版本信息，不带入会话历史或工具。确认后可能产生费用。</p>
      {error && <p role="alert" className="break-words text-destructive">{error}</p>}
      <button className="rounded-md bg-[#19614f] px-3 py-1.5 text-white disabled:opacity-50"
        disabled={busy || streaming || !question || !channelId || !modelId}
        onClick={() => {
          if (!review) return void preview()
          setReview(null)
          void confirm(review.clientQueueId)
        }}>{review ? '确认发送引用' : '预览本轮引用'}</button>
    </>}
  </section>
}
