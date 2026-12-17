import type { PerformanceActivityKind, PerformanceIncident, PerformanceNotice, PerformanceReview, PerformanceSuggestion } from '../../types/performance-monitor'

const SEVERE_STALL_MS = 1_000
export const PERFORMANCE_NOTICE_LOOKBACK_MS = 24 * 60 * 60_000

const checks: { activities: PerformanceActivityKind[]; title: string; action: string }[] = [
  { activities: ['write', 'edit'], title: '核对 Agent 写入链路', action: '分别测量文件预检、摘要计算和实际写入耗时。用同一组文件对比改动前后的主进程峰值，再调整最慢的步骤。' },
  { activities: ['pi-error', 'pi-retry'], title: '核对 Pi 请求与重试', action: '查看同一时段的会话 Trace，核对 HTTP 状态和重试间隔。时间相近只能说明事件同时发生，仍需检查主进程和渲染耗时。' },
  { activities: ['agent-progress'], title: '核对 Agent 输出链路', action: '对比同一个长回复在当前会话可见和后台运行时的延迟。分别检查运行日志写盘、IPC 消息频率和界面重绘。' },
  { activities: ['agent-start', 'agent-end'], title: '核对 Agent 启停时的工作', action: '分别测量 Agent 启动准备和结束时的状态保存。用空任务与正常任务对比，找出在哪个阶段出现延迟。' },
  { activities: ['settings'], title: '核对设置保存', action: '复现同一项设置的连续变更，分别测量配置写盘与审计写盘，再对比合并保存前后的峰值。' },
  { activities: ['workspace'], title: '核对工作区变更与补扫', action: '对比小工作区和大工作区执行同一种变更的延迟，分别记录文件枚举、摘要和界面刷新的耗时。' },
  { activities: ['input'], title: '核对输入后的界面更新', action: '在空会话和长会话重复同一种输入，用渲染进程性能记录比较输入处理、布局和绘制时间。' },
]

function countMatches(incidents: PerformanceIncident[], activities: PerformanceActivityKind[]): number {
  return incidents.filter(incident => incident.stalls.some(stall => stall.activities.some(activity => activities.includes(activity.kind)))).length
}

export function suggestPerformanceImprovements(review: PerformanceReview): PerformanceSuggestion[] {
  const total = review.incidents.length
  if (!total) return []
  const suggestions = checks.map(check => ({ ...check, count: countMatches(review.incidents, check.activities) }))
    .filter(check => check.count > 0).sort((a, b) => b.count - a.count).slice(0, 3)
    .map(check => ({ title: check.title, evidence: `${total} 份卡顿记录中，有 ${check.count} 份在这一活动附近。`, action: check.action }))
  if (!suggestions.length || review.unmatchedIncidents > 0) {
    suggestions.push({
      title: '补采卡顿时的调用栈和正常对照',
      evidence: `${review.unmatchedIncidents} 份卡顿记录缺少附近活动。现有快照只覆盖卡顿时段。`,
      action: '在同一版本记录一次正常运行和一次可复现卡顿。主进程延迟采集主线程调用栈，界面长任务采集渲染性能轨迹，再比较两次记录。',
    })
  }
  return suggestions
}

export function performanceNotification(review: PerformanceReview, lastNotifiedCapture: number, now: number): PerformanceNotice | undefined {
  const recent = review.incidents.filter(incident => incident.capturedAt >= now - PERFORMANCE_NOTICE_LOOKBACK_MS && incident.capturedAt <= now)
  const fresh = recent.filter(incident => incident.capturedAt > lastNotifiedCapture)
  if (!fresh.length) return
  let severe: { capturedAt: number; stall: PerformanceIncident['stalls'][number] } | undefined
  for (const incident of fresh) {
    for (const stall of incident.stalls) {
      if (stall.durationMs >= SEVERE_STALL_MS && (!severe || stall.durationMs > severe.stall.durationMs)) {
        severe = { capturedAt: incident.capturedAt, stall }
      }
    }
  }
  if (severe) {
    const { capturedAt, stall } = severe
    const suggestion = checks.find(check => stall.activities.some(activity => check.activities.includes(activity.kind)))
    return { capturedAt, peakMs: stall.durationMs, message: `录到 ${stall.durationMs} ms 的卡顿。建议${suggestion?.title ?? '补采卡顿时的调用栈和正常对照'}。` }
  }
  const capturedAt = Math.max(...fresh.map(incident => incident.capturedAt))
  const repeated = checks.find(check => countMatches(recent, check.activities) >= 2 && countMatches(fresh, check.activities) > 0)
  if (repeated) return { capturedAt, message: `近 24 小时内有 ${countMatches(recent, repeated.activities)} 份卡顿记录出现在相近活动中。建议${repeated.title}。` }
  if (recent.length >= 3) return { capturedAt, message: `近 24 小时内保留了 ${recent.length} 份卡顿记录。打开复盘查看活动线索和改进建议。` }
}
