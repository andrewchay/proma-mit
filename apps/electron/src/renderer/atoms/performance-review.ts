import { atom } from 'jotai'
import type { AutomaticPerformanceReviewStatus, PerformanceReviewReport } from '../../types/performance-monitor'

type ReviewState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'ready'; report: PerformanceReviewReport }

export const performanceReviewAtom = atom<ReviewState>({ status: 'idle' })
export const automaticPerformanceReviewAtom = atom<AutomaticPerformanceReviewStatus | null>(null)

export const refreshAutomaticPerformanceReviewAtom = atom(null, async (get, set) => {
  try {
    const status = await window.electronAPI.getAutomaticPerformanceReview()
    const current = get(automaticPerformanceReviewAtom)
    if ((status.report?.reviewedAt ?? 0) >= (current?.report?.reviewedAt ?? 0)) set(automaticPerformanceReviewAtom, status)
  } catch {
    // 自动报告暂不可读时，保留已加载的报告和手动诊断入口。
  }
})

export const requestPerformanceReviewAtom = atom(null, async (get, set) => {
  if (get(performanceReviewAtom).status === 'loading') return
  set(performanceReviewAtom, { status: 'loading' })
  try {
    set(performanceReviewAtom, { status: 'ready', report: await window.electronAPI.reviewPerformanceHistory() })
  } catch {
    set(performanceReviewAtom, { status: 'error' })
  }
})
