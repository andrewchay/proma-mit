import { useLayoutEffect, useMemo, useRef } from 'react'
import { atom, useAtom } from 'jotai'
import { Link2, X } from 'lucide-react'
import type { WorkbenchPreview, StudioSourceRef } from '@gravitas/shared'

export interface ProjectCitation extends StudioSourceRef {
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
  // biome-ignore lint/correctness/useExhaustiveDependencies: 任一发送条件变化均须撤销旧预览。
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
  return <section aria-label="本轮引用" className="gv-reference gv-scroll">
    <div className="flex items-center gap-2">
      <span className="gv-pill min-w-0" title={range}><Link2 size={14}/><b className="truncate">{range}</b></span>
      <span className="gv-caption mr-auto">{version.slice(0, 8)}</span>
      <button className="gv-button shrink-0" disabled={busy} onClick={remove} title="取消引用" aria-label="取消引用"><X size={14}/></button>
    </div>
    {invalid ? <p role="alert">此引用已失效。请重新读取并引用，或取消引用后继续普通对话。</p> : <>
      {review && <>
        <p className="break-words">{review.source} → {review.destination}</p>
        <pre aria-label="本轮引用原文" className="max-h-28 overflow-auto whitespace-pre-wrap break-words rounded-md bg-background p-2 font-sans">{review.text}</pre>
        <p className="break-words">问题 · {question}</p>
      </>}
      <p className="gv-caption">{review ? '仅发送本轮问题、原文和版本信息。确认后可能产生费用。' : !modelId || !channelId ? '请先选择可用的渠道和模型。' : '只读提问 · 不带历史和工具。输入问题后预览。'}</p>
      {error && <p role="alert" className="break-words text-destructive">{error}</p>}
      <button className="gv-button gv-primary"
        disabled={busy || streaming || !question || !channelId || !modelId}
        onClick={() => {
          if (!review) return void preview()
          setReview(null)
          void confirm(review.clientQueueId)
        }}>{review ? '确认发送引用' : '预览本轮引用'}</button>
    </>}
  </section>
}
