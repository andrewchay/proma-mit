import { useAtomValue } from 'jotai'
import { automaticPerformanceReviewAtom, performanceReviewAtom } from '@/atoms/performance-review'
import type { PerformanceActivityKind, PerformanceLogSource, PerformanceStall } from '../../../types/performance-monitor'

const activityLabels: Record<PerformanceActivityKind, string> = {
  write: 'Agent 准备写文件',
  edit: 'Agent 准备编辑文件',
  'pi-response': 'Pi 收到模型响应',
  'pi-error': 'Pi 模型请求异常',
  'pi-retry': 'Pi 模型重试',
  'agent-progress': 'Agent 运行进展',
  'agent-start': 'Agent 开始运行',
  'agent-end': 'Agent 结束运行',
  settings: '设置变更',
  workspace: '工作区变更',
  input: '界面输入',
}

const logLabels: Record<PerformanceLogSource, string> = {
  runs: 'Agent 运行记录',
  'file-mutations': '文件变更账本',
  'config-audit': '配置审计',
}

function formatTime(time: number): string {
  return new Date(time).toLocaleString()
}

function formatOffset(offset: number): string {
  if (offset === 0) return '同一毫秒'
  return `卡顿采样${offset < 0 ? '前' : '后'} ${Math.abs(offset)} ms`
}

function stallLabel(stall: PerformanceStall): string {
  const kind = stall.kind === 'main' ? '主进程延迟' : '界面长任务'
  return `${kind} ${stall.durationMs} ms`
}

function StallDetails({ stall }: { stall: PerformanceStall }): React.ReactElement {
  return (
    <li className="space-y-1">
      <p className="font-medium tabular-nums">
        {formatTime(stall.timestamp)} · {stallLabel(stall)}
      </p>
      {stall.activities.length ? (
        <ul className="space-y-0.5 pl-4 text-muted-foreground">
          {stall.activities.map(activity => (
            <li key={activity.kind}>{activityLabels[activity.kind]} · {formatOffset(activity.timestamp - stall.timestamp)}</li>
          ))}
        </ul>
      ) : <p className="pl-4 text-muted-foreground">附近没有可对应的活动记录。</p>}
    </li>
  )
}

export function PerformanceReviewPanel(): React.ReactElement | null {
  const state = useAtomValue(performanceReviewAtom)
  const automaticStatus = useAtomValue(automaticPerformanceReviewAtom)
  const automatic = automaticStatus?.report
  const lastNotice = automaticStatus?.lastNotice
  if (state.status === 'loading') return <p className="text-sm text-muted-foreground" role="status">正在对照本地卡顿和活动记录…</p>
  const manual = state.status === 'ready' ? state.report : undefined
  const report = !manual || (automatic && automatic.reviewedAt >= manual.reviewedAt) ? automatic : manual
  if (!report && state.status === 'error') return <p className="text-sm text-muted-foreground" role="status">无法读取卡顿记录。请稍后重试。</p>
  if (!report) return null
  const { review, suggestions } = report
  const coverage = Object.keys(logLabels) as PerformanceLogSource[]
  const partial = coverage.filter(source => review.logCoverage[source] === 'partial').map(source => logLabels[source])
  const unavailable = coverage.filter(source => review.logCoverage[source] === 'unavailable').map(source => logLabels[source])
  return (
    <section className="space-y-3 rounded-xl bg-muted/50 p-4 text-sm" aria-label="卡顿回顾">
      <h3 className="font-semibold">卡顿回顾</h3>
      <p className="text-muted-foreground">{report.automatic ? '自动复盘' : '手动分析'} · {formatTime(report.reviewedAt)}</p>
      {lastNotice && <p className="rounded-lg bg-background/75 p-3">最近提醒 · {formatTime(lastNotice.capturedAt)} · {lastNotice.message}</p>}
      {state.status === 'error' && <p role="status">本次手动分析未完成，以下是最近一次自动复盘。</p>}
      <p role="status">
        {review.incidents.length ? (
          <>分析了 {review.incidents.length} 份卡顿记录，{review.unmatchedIncidents} 份没有匹配到附近活动。</>
        ) : '暂无可分析的自动卡顿记录。'}
      </p>
      {review.skippedSnapshots > 0 && <p className="text-muted-foreground">{review.skippedSnapshots} 份快照无法读取或没有符合条件的卡顿样本。</p>}
      {review.incidents.length > 0 && (
        <>
          {review.patterns.length > 0 && (
            <ul className="flex flex-wrap gap-x-5 gap-y-1" aria-label="活动出现次数">
              {review.patterns.map(({ kind, incidentCount }) => (
                <li key={kind} className="tabular-nums">{activityLabels[kind]} <span className="text-muted-foreground">{incidentCount}/{review.incidents.length} 份</span></li>
              ))}
            </ul>
          )}
          <p className="text-muted-foreground">对照卡顿采样点前后各 {review.matchWindowMs / 1000} 秒。活动靠近卡顿仅表示时间相关，现有记录也缺少正常运行的对照样本。</p>
          {partial.length > 0 && <p className="text-muted-foreground">仅能读取部分记录：{partial.join('、')}。</p>}
          {unavailable.length > 0 && <p className="text-muted-foreground">暂无可读取的记录：{unavailable.join('、')}。</p>}
          {suggestions.length > 0 && (
            <section className="space-y-2" aria-label="改进建议">
              <h4 className="font-semibold">改进建议</h4>
              <ul className="space-y-2">
                {suggestions.map(suggestion => (
                  <li key={suggestion.title} className="rounded-lg bg-background/75 p-3">
                    <p className="font-medium">{suggestion.title}</p>
                    <p className="text-muted-foreground">{suggestion.evidence}</p>
                    <p>{suggestion.action}</p>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <div className="space-y-2">
            {review.incidents.map(({ capturedAt, appVersion, stalls }) => {
              const peak = stalls.reduce((highest, stall) => stall.durationMs > highest.durationMs ? stall : highest)
              return (
                <details key={capturedAt} className="rounded-lg bg-background/75 px-3 py-2">
                  <summary className="cursor-pointer font-medium tabular-nums">
                    {formatTime(peak.timestamp)} · {stallLabel(peak)}{appVersion ? ` · ${appVersion}` : ''}
                  </summary>
                  <ul className="space-y-2 pt-2">
                    {stalls.map(stall => <StallDetails key={`${stall.kind}:${stall.timestamp}:${stall.durationMs}`} stall={stall} />)}
                  </ul>
                </details>
              )
            })}
          </div>
        </>
      )}
    </section>
  )
}
