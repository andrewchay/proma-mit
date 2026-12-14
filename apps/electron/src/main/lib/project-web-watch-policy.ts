import type { ProjectWebWatchConfig, ProjectWebWatchRun } from './project-web-watch-service'
import type { WatchSourceItem } from './project-web-watch-agent-reach'

/** 逾期计划在启动后最多触发一次；后续覆盖区间从上次成功时间开始计算。 */
export function isProjectWebWatchDue(config: Pick<ProjectWebWatchConfig, 'enabled' | 'localTime' | 'lastAttemptAt'>, now: Date): boolean {
  if (!config.enabled) return false
  const parts = config.localTime.split(':').map((part) => Number(part ?? ''))
  const hour = parts[0] ?? Number.NaN
  const minute = parts[1] ?? Number.NaN
  if (!Number.isInteger(hour) || hour < 0 || hour > 23 || !Number.isInteger(minute) || minute < 0 || minute > 59) return false
  if (now.getHours() < hour || (now.getHours() === hour && now.getMinutes() < minute)) return false
  const lastAttempt = config.lastAttemptAt ? new Date(config.lastAttemptAt) : undefined
  return !lastAttempt || lastAttempt.toDateString() !== now.toDateString()
}

const DAY_MS = 24 * 60 * 60 * 1000
const MAX_CONSECUTIVE_FAILURE_NOTICES = 3

/** 一天最多一条成功提醒：同一天已提醒过就不再打扰。 */
export function shouldNotifySuccess(config: Pick<ProjectWebWatchConfig, 'lastNotifiedAt'>, now: number): boolean {
  if (!config.lastNotifiedAt) return true
  return new Date(config.lastNotifiedAt).toDateString() !== new Date(now).toDateString()
}

/** 失败 24 小时最多一条；连续失败达到 3 次后只在项目页显示，不再弹系统通知。 */
export function shouldNotifyFailure(config: Pick<ProjectWebWatchConfig, 'lastFailureNotifiedAt'>, failures: number, now: number): boolean {
  if (!Number.isSafeInteger(failures) || failures < 1) return false
  if (failures >= MAX_CONSECUTIVE_FAILURE_NOTICES) return false
  if (!config.lastFailureNotifiedAt) return true
  return now - config.lastFailureNotifiedAt >= DAY_MS
}
/** 历史按时间倒序。失败的分析不会把待复核版本误记为已分析。 */
export function selectChangedWebSources(sources: WatchSourceItem[], recentRuns: ProjectWebWatchRun[]): WatchSourceItem[] {
  const normalize = (snippet: string) => snippet.replace(/\s+/g, ' ').trim()
  const knownVersions = new Map<string, string>()
  for (const run of recentRuns) {
    if (run.status !== 'success') continue
    const retry = new Set(run.analysisState === 'needs_retry' ? run.newSources.map(source => source.url) : [])
    for (const source of run.sources) {
      if (!knownVersions.has(source.url) && !retry.has(source.url)) knownVersions.set(source.url, normalize(source.snippet))
    }
  }
  return sources.filter(source => knownVersions.get(source.url) !== normalize(source.snippet))
}
