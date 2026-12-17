import { constants } from 'node:fs'
import { open, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import type {
  PerformanceActivity, PerformanceActivityKind, PerformanceIncident, PerformanceLogSource, PerformanceReview, PerformanceStall,
} from '../../types/performance-monitor'

export const PERFORMANCE_STALL_THRESHOLD_MS = 200
export const PERFORMANCE_SNAPSHOT_LIMIT = 10
export const PERFORMANCE_SNAPSHOT_NAME = /^performance-\d+\.json$/
const MATCH_WINDOW_MS = 3_000
const MAX_LOG_BYTES = 2 * 1024 * 1024
const MAX_SNAPSHOT_BYTES = 256 * 1024

type Coverage = PerformanceReview['logCoverage'][PerformanceLogSource]
type ActivityRecord = Record<string, unknown>
interface Snapshot extends PerformanceIncident { inputs: PerformanceActivity[] }

function record(value: unknown): ActivityRecord | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as ActivityRecord : undefined
}

function timestamp(value: unknown): number | undefined {
  const time = typeof value === 'string' ? Date.parse(value) : value
  return typeof time === 'number' && Number.isSafeInteger(time) && time > 0 && time <= 8.64e15 ? time : undefined
}

export async function readPerformanceFileTail(path: string, maxBytes: number): Promise<{ content: string; truncated: boolean }> {
  const flags = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0)
  const file = await open(path, flags)
  try {
    const info = await file.stat()
    if (!info.isFile()) throw new Error('诊断记录须为普通文件')
    const start = Math.max(0, info.size - maxBytes)
    const buffer = Buffer.alloc(info.size - start)
    let length = 0
    while (length < buffer.length) {
      const { bytesRead } = await file.read(buffer, length, buffer.length - length, start + length)
      if (!bytesRead) break
      length += bytesRead
    }
    let content = buffer.toString('utf8', 0, length)
    if (start > 0) {
      // 跳过可能从一条 JSONL 记录中间开始的第一行。
      const firstLineBreak = content.indexOf('\n')
      content = firstLineBreak < 0 ? '' : content.slice(firstLineBreak + 1)
    }
    return { content, truncated: start > 0 || length < buffer.length }
  } finally {
    await file.close()
  }
}

function parseSnapshot(value: unknown): Snapshot | undefined {
  const snapshot = record(value)
  const capturedAt = timestamp(snapshot?.capturedAt)
  if (!snapshot || snapshot.version !== 1 || !capturedAt || !Array.isArray(snapshot.main) || !Array.isArray(snapshot.renderer)) return

  const stalls: PerformanceStall[] = []
  const inputs: PerformanceActivity[] = []
  for (const item of Array.isArray(snapshot.pi) ? snapshot.pi : []) {
    const activity = record(item)
    const time = timestamp(activity?.timestamp)
    const kind = activity?.kind
    if (time && time <= capturedAt && time >= capturedAt - 30_000 && (kind === 'pi-response' || kind === 'pi-error' || kind === 'pi-retry')) {
      inputs.push({ kind, timestamp: time })
    }
  }
  for (const [kind, samples] of [['main', snapshot.main], ['renderer', snapshot.renderer]] as const) {
    for (const item of samples) {
      const sample = record(item)
      const time = timestamp(sample?.timestamp)
      if (!sample || !time || time > capturedAt || time < capturedAt - 30_000) continue
      if (kind === 'renderer' && sample.kind === 'input') inputs.push({ kind: 'input', timestamp: time })
      if (kind === 'renderer' && sample.kind !== 'long-task') continue
      const durationMs = kind === 'main' ? sample.delayMs : sample.durationMs
      if (typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs >= PERFORMANCE_STALL_THRESHOLD_MS) {
        stalls.push({ kind, timestamp: time, durationMs, activities: [] })
      }
    }
  }
  const appVersion = typeof snapshot.appVersion === 'string' && /^\d+\.\d+\.\d+(?:[-+][\w.-]{1,40})?$/.test(snapshot.appVersion)
    ? snapshot.appVersion : undefined
  return { capturedAt, appVersion, stalls, inputs }
}

function parseActivity(source: PerformanceLogSource, value: unknown): PerformanceActivity | undefined {
  const row = record(value)
  if (!row) return
  let kind: PerformanceActivityKind | undefined
  let time: number | undefined
  switch (source) {
    case 'runs':
      if (row.source !== 'agent') return
      if (row.status === 'started') kind = 'agent-start'
      if (row.status === 'progress') kind = 'agent-progress'
      if (row.status === 'completed' || row.status === 'failed') kind = 'agent-end'
      time = timestamp(row.timestamp)
      break
    case 'file-mutations':
      if (row.type !== 'intent') return
      if (row.tool === 'Write') kind = 'write'
      if (row.tool === 'Edit') kind = 'edit'
      time = timestamp(row.createdAt)
      break
    case 'config-audit':
      if (row.category === 'settings' || row.category === 'workspace') kind = row.category
      time = timestamp(row.at)
      break
  }
  if (kind && time) return { kind, timestamp: time }
}

async function readActivities(source: PerformanceLogSource, path: string, relevant: (time: number) => boolean, output: PerformanceActivity[]): Promise<Coverage> {
  try {
    const { content, truncated } = await readPerformanceFileTail(path, MAX_LOG_BYTES)
    let incomplete = truncated
    const lines = content.split('\n')
    for (const [index, line] of lines.entries()) {
      if (index > 0 && index % 128 === 0) await setImmediate()
      if (!line.trim()) continue
      try {
        const activity = parseActivity(source, JSON.parse(line))
        if (activity && relevant(activity.timestamp)) output.push(activity)
      } catch {
        incomplete = true
      }
    }
    return incomplete ? 'partial' : 'read'
  } catch {
    return 'unavailable'
  }
}

function monthFile(time: number): string {
  const date = new Date(time)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}.jsonl`
}

function mergeStallWindows(stallTimes: number[]): { start: number; end: number }[] {
  const windows: { start: number; end: number }[] = []
  for (const time of stallTimes.sort((a, b) => a - b)) {
    const start = time - MATCH_WINDOW_MS
    const end = time + MATCH_WINDOW_MS
    const previous = windows.at(-1)
    if (previous && previous.end >= start) previous.end = end
    else windows.push({ start, end })
  }
  return windows
}

/** 以卡顿样本时间为准，保留每类活动中最近的一条证据。 */
function nearbyActivities(activities: PerformanceActivity[], time: number): PerformanceActivity[] {
  const closest = new Map<PerformanceActivityKind, PerformanceActivity>()
  let lo = 0
  let hi = activities.length
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2)
    if (activities[mid]!.timestamp < time - MATCH_WINDOW_MS) lo = mid + 1
    else hi = mid
  }
  for (let index = lo; index < activities.length; index++) {
    const activity = activities[index]!
    if (activity.timestamp > time + MATCH_WINDOW_MS) break
    const previous = closest.get(activity.kind)
    if (!previous || Math.abs(activity.timestamp - time) < Math.abs(previous.timestamp - time)) closest.set(activity.kind, activity)
  }
  return [...closest.values()].sort((a, b) => Math.abs(a.timestamp - time) - Math.abs(b.timestamp - time))
}

export async function listPerformanceSnapshots(directory: string): Promise<string[]> {
  try {
    return (await readdir(directory)).filter(file => PERFORMANCE_SNAPSHOT_NAME.test(file)).sort().reverse().slice(0, PERFORMANCE_SNAPSHOT_LIMIT)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return []
  }
}

export async function reviewPerformanceHistory(directory: string, configDir: string, snapshotNames?: string[]): Promise<PerformanceReview> {
  const snapshots: Snapshot[] = []
  let skippedSnapshots = 0
  const names = snapshotNames ?? await listPerformanceSnapshots(directory)
  for (const name of names) {
    try {
      const { content, truncated } = await readPerformanceFileTail(join(directory, name), MAX_SNAPSHOT_BYTES)
      const snapshot = truncated ? undefined : parseSnapshot(JSON.parse(content))
      if (snapshot?.stalls.length) snapshots.push(snapshot)
      else skippedSnapshots++
    } catch {
      skippedSnapshots++
    }
  }
  snapshots.sort((a, b) => b.capturedAt - a.capturedAt)

  const activities: PerformanceActivity[] = []
  const stallTimes = snapshots.flatMap(snapshot => snapshot.stalls.map(stall => stall.timestamp))
  const windows = mergeStallWindows(stallTimes)
  const relevant = (time: number): boolean => windows.some(({ start, end }) => time >= start && time <= end)
  const logCoverage: PerformanceReview['logCoverage'] = { runs: 'unavailable', 'file-mutations': 'unavailable', 'config-audit': 'unavailable' }
  if (stallTimes.length) {
    const months = new Set(stallTimes.flatMap(time => [monthFile(time - MATCH_WINDOW_MS), monthFile(time + MATCH_WINDOW_MS)]))
    const runCoverage: Coverage[] = []
    for (const month of months) runCoverage.push(await readActivities('runs', join(configDir, 'runs', month), relevant, activities))
    if (runCoverage.every(value => value === 'read')) logCoverage.runs = 'read'
    else if (runCoverage.some(value => value !== 'unavailable')) logCoverage.runs = 'partial'
    logCoverage['file-mutations'] = await readActivities('file-mutations', join(configDir, 'file-mutations.jsonl'), relevant, activities)
    logCoverage['config-audit'] = await readActivities('config-audit', join(configDir, 'config-audit', 'events.jsonl'), relevant, activities)
  }

  const seen = new Set<string>()
  const incidents: PerformanceIncident[] = []
  const counts = new Map<PerformanceActivityKind, number>()
  let unmatchedIncidents = 0
  for (const { inputs, stalls, ...snapshot } of snapshots) {
    const candidates = [...activities, ...inputs].sort((a, b) => a.timestamp - b.timestamp)
    const uniqueStalls = stalls.filter(stall => {
      const key = `${stall.kind}:${stall.timestamp}:${stall.durationMs}`
      if (seen.has(key)) return false
      seen.add(key)
      return true
    }).sort((a, b) => a.timestamp - b.timestamp)
    if (!uniqueStalls.length) continue
    const kinds = new Set<PerformanceActivityKind>()
    for (const stall of uniqueStalls) {
      stall.activities = nearbyActivities(candidates, stall.timestamp)
      for (const activity of stall.activities) kinds.add(activity.kind)
    }
    if (!kinds.size) unmatchedIncidents++
    for (const kind of kinds) counts.set(kind, (counts.get(kind) ?? 0) + 1)
    incidents.push({ ...snapshot, stalls: uniqueStalls })
  }
  const patterns = [...counts].map(([kind, incidentCount]) => ({ kind, incidentCount })).sort((a, b) => b.incidentCount - a.incidentCount)
  return { incidents, skippedSnapshots, matchWindowMs: MATCH_WINDOW_MS, logCoverage, patterns, unmatchedIncidents }
}
