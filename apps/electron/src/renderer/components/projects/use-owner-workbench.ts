import { atom, useAtom } from 'jotai'
import { useEffect, useMemo, useRef } from 'react'
import type { WorkbenchRead } from './project-owner-workbench-model'

const READ_CONCURRENCY = 6
const REFRESH_INTERVAL_MS = 30_000

/** 有界首屏读取，后续只刷新变更项目；运行中的旧响应不能覆盖新一轮读取。 */
export function useOwnerWorkbench(projectIds: readonly string[], refreshVersion: number): ReadonlyMap<string, WorkbenchRead> {
  const readingsAtom = useMemo(() => atom(new Map<string, WorkbenchRead>()), [])
  const [readings, setReadings] = useAtom(readingsAtom)
  const refreshRef = useRef<(() => void) | undefined>(undefined)
  const projectKey = JSON.stringify([...projectIds].sort())
  useEffect(() => {
    const ids = new Set(JSON.parse(projectKey) as string[])
    const api = window.electronAPI?.paa?.project
    let disposed = false
    let active = 0
    const pending = new Set<string>()
    const revisions = new Map<string, number>()
    setReadings(current => new Map([...current].filter(([id]) => ids.has(id))))

    const drain = () => {
      while (!disposed && active < READ_CONCURRENCY && pending.size) {
        const id = pending.values().next().value!
        pending.delete(id)
        const revision = revisions.get(id)
        active += 1
        void Promise.resolve().then(async (): Promise<WorkbenchRead> => {
          const result = await api?.getOwnerWorkbench?.({ projectId: id })
          if (!result) return { error: '项目摘要接口不可用' }
          if (!result.ok) return { error: result.error.message }
          return result.value.projectId === id ? { snapshot: result.value } : { error: '项目摘要身份不匹配' }
        }).catch((error: unknown): WorkbenchRead => ({ error: error instanceof Error ? error.message : '项目摘要读取失败' }))
          .then(result => {
            if (!disposed && revisions.get(id) === revision) setReadings(current => {
              if (disposed || revisions.get(id) !== revision) return current
              return new Map(current).set(id, result)
            })
          })
          .finally(() => { active -= 1; drain() })
      }
    }
    const refresh = (targets: Iterable<string>) => {
      for (const id of targets) {
        if (!ids.has(id)) continue
        revisions.set(id, (revisions.get(id) ?? 0) + 1)
        pending.add(id)
      }
      drain()
    }
    const changed = new Set<string>()
    let timer: ReturnType<typeof setTimeout> | undefined
    const invalidate = ({ projectId }: { projectId?: string }) => {
      if (!projectId || !ids.has(projectId)) return
      changed.add(projectId)
      if (timer) return
      timer = setTimeout(() => { timer = undefined; refresh(changed); changed.clear() }, 100)
    }
    const subscriptions = [
      api?.onOwnerManagementChanged?.(invalidate),
      api?.onProjectActivityChanged?.(invalidate),
      api?.onPollStatusChanged?.(invalidate),
    ]
    refreshRef.current = () => refresh(ids)
    const interval = setInterval(() => { if (document.visibilityState === 'visible') refresh(ids) }, REFRESH_INTERVAL_MS)
    return () => {
      disposed = true
      refreshRef.current = undefined
      clearTimeout(timer)
      clearInterval(interval)
      for (const off of subscriptions) off?.()
    }
  }, [projectKey, setReadings])

  useEffect(() => { refreshRef.current?.() }, [projectKey, refreshVersion])
  return readings
}
