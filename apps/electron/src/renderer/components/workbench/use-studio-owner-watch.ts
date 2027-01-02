import { useEffect, useState } from 'react'
import type { StudioOwnerWatch } from '@gravitas/shared'

/** 两个项目页面共用同一只读回执，检查仍由主进程负责。 */
export function useStudioOwnerWatch(projectId: string, busy = false) {
  const api = window.electronAPI.paa.project
  const [data, setData] = useState<StudioOwnerWatch>()
  const [error, setError] = useState(false)
  const [refresh, reload] = useState(0)
  const nextAt = data?.nextAt
  useEffect(() => {
    if (busy) return
    if (!api.studioOwnerWatch) { setError(true); return }
    let active = true
    api.studioOwnerWatch({ projectId, kind:'read' })
      .then(next => { if (active) { setData(next); setError(false) } })
      .catch(() => { if (active) setError(true) })
    return () => { active = false }
  }, [api,projectId,refresh,busy])

  useEffect(() => {
    if (busy) return
    const readVisible = () => { if (document.visibilityState === 'visible') reload(value=>value+1) }
    const timer = nextAt == null ? undefined : window.setTimeout(readVisible,Math.max(nextAt-Date.now(),15_000))
    document.addEventListener('visibilitychange',readVisible)
    window.addEventListener('focus',readVisible)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange',readVisible)
      window.removeEventListener('focus',readVisible)
    }
  }, [nextAt,refresh,busy])
  return { data, setData, error, setError, reload }
}
