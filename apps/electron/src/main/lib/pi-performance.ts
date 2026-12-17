import type { PerformanceActivity } from '../../types/performance-monitor'

// 仅保存最近 30 秒的时间和事件种类，不记录请求、会话标识和响应头。
const recent: PerformanceActivity[] = []

export function markPiActivity(kind: 'pi-response' | 'pi-error' | 'pi-retry'): void {
  const timestamp = Date.now()
  while (recent.length >= 256 || (recent[0] && recent[0].timestamp < timestamp - 30_000)) recent.shift()
  recent.push({ kind, timestamp })
}

export function piActivities(capturedAt: number): PerformanceActivity[] {
  return recent.filter(item => item.timestamp >= capturedAt - 30_000 && item.timestamp <= capturedAt)
}
