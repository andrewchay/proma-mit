import * as React from 'react'
import { atom, useAtom } from 'jotai'
import { toast } from 'sonner'
import type { AgentTraceCaptureStatus, AgentTraceList } from '../../../types/agent-trace'
import { Button } from '@/components/ui/button'
import { AgentTraceReview } from './AgentTraceReview'

const CAPTURE_LABEL: Record<AgentTraceCaptureStatus, string> = {
  captured: '已保存原文', partial: '部分采集', session_only: '仅会话', missing: '缺失',
}

export function AgentTracePanel({ sessionId }: { sessionId: string }): React.ReactElement {
  const stateAtom = React.useMemo(() => atom<AgentTraceList | null>(null), [sessionId])
  const [data, setData] = useAtom(stateAtom)

  const load = React.useCallback(async () => {
    try { setData(await window.electronAPI.listAgentTraces(sessionId)) }
    catch { toast.error('无法读取此会话的 Trace') }
  }, [sessionId, setData])

  React.useEffect(() => { void load() }, [load])

  const authorize = async (): Promise<void> => {
    try {
      const expiresAt = await window.electronAPI.authorizeNextAgentTrace(sessionId)
      if (expiresAt) await load()
    } catch (error) {
      toast.error(error instanceof Error ? error.message.replace(/^.*?Error: /, '') : '无法授权原文采集')
    }
  }

  const exportOriginal = async (traceId: string, callId: string): Promise<void> => {
    try {
      if (await window.electronAPI.exportAgentTraceOriginal(sessionId, traceId, callId)) toast.success('模型原文已导出')
    } catch {
      toast.error('无法导出这次调用的原文')
    }
  }

  return (
    <section className="space-y-3 rounded-xl bg-muted/30 p-3 text-xs" aria-label="模型调用追溯">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-medium">模型调用追溯</h3>
        <div className="flex flex-wrap gap-2">
          <Button variant="ghost" size="sm" onClick={() => void load()}>刷新</Button>
          <Button variant="outline" size="sm" onClick={() => void authorize()}>授权下一次原文采集</Button>
        </div>
      </div>
      {data?.authorizationExpiresAt && (
        <p role="status" className="text-muted-foreground">已授权下一条手动消息，{new Date(data.authorizationExpiresAt).toLocaleTimeString()} 到期。</p>
      )}
      {data?.runs.length === 0 && (
        <p className="text-muted-foreground">
          {data.hasSessionHistory ? '仅会话。已有历史可用于人工回看。' : '当前没有会话或模型调用记录。'}
        </p>
      )}
      {data?.runs.map((run) => (
        <details key={run.traceId} className="rounded-lg bg-background/70 p-2.5">
          <summary className="cursor-pointer tabular-nums">
            {new Date(run.startedAt).toLocaleString()} · {CAPTURE_LABEL[run.captureStatus]} · {run.calls.length ? `${run.calls.length} 次请求记录` : '无逐次请求记录'}
          </summary>
          <p className="mt-2 break-all text-muted-foreground">{run.runtime} · {run.toolCount} 条工具调用 · {run.assetCount} 个资产指纹 · {run.traceId}</p>
          {run.pi && (
            <div className="mt-2 break-words text-muted-foreground tabular-nums">
              <p>Pi HTTP {run.pi.httpStatuses.join(' → ') || '未观测'} · 重试 {run.pi.retries} 次（含 HTTP {run.pi.httpRetries} 次，已知计划等待 {run.pi.retryDelayMs} ms） · 失败消息 {run.pi.errors} 条</p>
              {run.pi.messages > 0 && <p>用量记录 {run.pi.messages} 条（含扩展 {run.pi.extra} 条） · 输入 / 输出 {run.pi.inputTokens} / {run.pi.outputTokens} · 缓存读 / 写 {run.pi.cacheRead} / {run.pi.cacheWrite} · 已知估算费用 {run.pi.messages > run.pi.unpriced ? '$' + run.pi.knownCostUsd.toFixed(6) : '未知'}{run.pi.unpriced > 0 && `（${run.pi.unpriced} 条未计价）`}</p>}
            </div>
          )}
          {run.calls.map((call) => (
            <div key={call.callId} className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1">
              <code className="break-all text-muted-foreground">{call.callId}</code>
              <span>{CAPTURE_LABEL[call.captureStatus]}</span>
              {call.httpStatus !== undefined && <span>HTTP {call.httpStatus}</span>}
              {call.endedAt !== undefined && <span>{call.endedAt - call.startedAt} ms</span>}
              {call.captureStatus === 'captured' && (
                <Button size="sm" variant="ghost" onClick={() => void exportOriginal(run.traceId, call.callId)}>导出原文</Button>
              )}
            </div>
          ))}
          <AgentTraceReview sessionId={sessionId} traceId={run.traceId} />
        </details>
      ))}
    </section>
  )
}
