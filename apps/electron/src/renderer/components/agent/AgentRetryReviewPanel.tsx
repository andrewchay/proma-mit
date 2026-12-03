import { useEffect } from 'react'
import { useAtomValue, useSetAtom } from 'jotai'
import { agentRetryReviewAtom, receiveAgentRetryReviewAtom } from '@/atoms/agent-retry-review'
import { agentRetryBlockers } from '../../../types/agent-retry-review'

export function AgentRetryReviewPanel({ sessionId }: { sessionId: string }): React.ReactElement | null {
  const report = useAtomValue(agentRetryReviewAtom(sessionId))
  const receive = useSetAtom(receiveAgentRetryReviewAtom)
  useEffect(() => {
    let current = true
    void window.electronAPI.getAgentRetryReview?.(sessionId).then(value => {
      if (current && value) receive(value)
    }).catch(() => {})
    return () => { current = false }
  }, [sessionId, receive])
  if (!report) return null

  const blocker = agentRetryBlockers[report.blocker]
  const elapsed = Math.max(0, Math.round((report.lastFailureAt - report.firstFailureAt) / 1000))
  return (
    <details className="mx-4 my-2 shrink-0 rounded-lg bg-muted/65 px-3 py-2 text-sm">
      <summary className="cursor-pointer font-medium">
        最近重试复盘 · {report.toolName} 连续失败 {report.attempts.length} 次
      </summary>
      <div className="space-y-2 pt-2">
        <p>{blocker.label} · 从首次到末次失败 {elapsed} 秒 · {new Date(report.lastFailureAt).toLocaleString()}</p>
        <p className="text-muted-foreground">{blocker.suggestion}</p>
        <ol className="space-y-1 text-xs text-muted-foreground" aria-label="失败的工具调用记录">
          {report.attempts.map(attempt => (
            <li key={attempt.toolUseId}><time dateTime={new Date(attempt.failedAt).toISOString()}>{new Date(attempt.failedAt).toLocaleTimeString()}</time> · <code className="break-all">{attempt.toolUseId}</code></li>
          ))}
        </ol>
      </div>
    </details>
  )
}
