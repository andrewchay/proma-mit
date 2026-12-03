import { rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { PerformanceNotice, PerformanceReview, PerformanceReviewReport } from '../../types/performance-monitor'
import { listPerformanceSnapshots, PERFORMANCE_SNAPSHOT_NAME, readPerformanceFileTail } from './performance-review'
import { performanceNotification, PERFORMANCE_NOTICE_LOOKBACK_MS, suggestPerformanceImprovements } from './performance-suggestions'

export const PERFORMANCE_REVIEW_INTERVAL_MS = 5 * 60_000
const NOTIFICATION_INTERVAL_MS = 60 * 60_000
const MAX_REPORT_BYTES = 4 * 1024 * 1024

interface ReviewState {
  version: 1
  snapshot: string
  report: PerformanceReviewReport
  lastNotificationAt: number
  lastNotifiedCapture: number
  pendingNotice?: PerformanceNotice
  lastNotice?: PerformanceNotice
}

interface PerformanceSelfReviewOptions {
  directory: string
  analyze: (files: string[]) => Promise<PerformanceReview>
  notify: (message: string) => boolean
  onReport: () => void
  now?: () => number
}

export function makePerformanceReport(review: PerformanceReview, reviewedAt: number, automatic: boolean): PerformanceReviewReport {
  return { review, reviewedAt, automatic, suggestions: suggestPerformanceImprovements(review) }
}

export function createPerformanceSelfReview(options: PerformanceSelfReviewOptions) {
  const path = join(options.directory, 'performance-review.json')
  const now = options.now ?? Date.now
  let statePromise: Promise<ReviewState | undefined> | undefined
  let running: Promise<void> | undefined

  async function load(): Promise<ReviewState | undefined> {
    try {
      const { content, truncated } = await readPerformanceFileTail(path, MAX_REPORT_BYTES)
      if (truncated) return
      const state = JSON.parse(content) as Partial<ReviewState> | null
      if (state?.version === 1 && typeof state.snapshot === 'string' && PERFORMANCE_SNAPSHOT_NAME.test(state.snapshot)
        && state.report?.automatic === true && Array.isArray(state.report.review?.incidents)
        && Array.isArray(state.report.suggestions) && Number.isFinite(state.lastNotificationAt) && Number.isFinite(state.lastNotifiedCapture)) {
        return state as ReviewState
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error
    }
  }

  function readState(): Promise<ReviewState | undefined> {
    statePromise ??= load().catch(error => {
      statePromise = undefined
      throw error
    })
    return statePromise
  }

  async function save(state: ReviewState): Promise<void> {
    const temporary = `${path}.tmp`
    await writeFile(temporary, JSON.stringify(state), { mode: 0o600 })
    await rename(temporary, path)
    statePromise = Promise.resolve(state)
  }

  async function run(): Promise<void> {
    const files = await listPerformanceSnapshots(options.directory)
    const snapshot = files[0]
    if (!snapshot) return
    let state = await readState()
    const hasNewSnapshot = state?.snapshot !== snapshot
    if (!state || hasNewSnapshot) {
      const review = await options.analyze(files)
      state = {
        ...state,
        version: 1, snapshot, report: makePerformanceReport(review, now(), true),
        lastNotificationAt: state?.lastNotificationAt ?? 0, lastNotifiedCapture: state?.lastNotifiedCapture ?? 0,
      }
    }

    const checkedAt = now()
    const previous = state.pendingNotice
    let pending = previous && previous.capturedAt >= checkedAt - PERFORMANCE_NOTICE_LOOKBACK_MS ? previous : undefined
    if (hasNewSnapshot) {
      const candidate = performanceNotification(state.report.review, state.lastNotifiedCapture, checkedAt)
      if (candidate && (!pending || (candidate.peakMs ?? 0) >= (pending.peakMs ?? 0))) pending = candidate
    }
    if (hasNewSnapshot || pending !== previous) {
      state = { ...state, pendingNotice: pending }
      await save(state)
    }
    let notified = false
    try {
      if (pending && checkedAt - state.lastNotificationAt >= NOTIFICATION_INTERVAL_MS && options.notify(pending.message)) {
        const lastNotifiedCapture = Math.max(state.lastNotifiedCapture, pending.capturedAt, ...state.report.review.incidents
          .filter(incident => incident.capturedAt <= checkedAt).map(incident => incident.capturedAt))
        const updated = { ...state, lastNotificationAt: checkedAt, lastNotifiedCapture, pendingNotice: undefined, lastNotice: pending }
        statePromise = Promise.resolve(updated)
        await save(updated)
        notified = true
      }
    } finally {
      if (hasNewSnapshot || notified) options.onReport()
    }
  }

  return {
    run: () => {
      running ??= run().finally(() => { running = undefined })
      return running
    },
    getLatest: async () => {
      const state = await readState()
      return { report: state?.report, lastNotice: state?.lastNotice }
    },
  }
}
