import { useMemo } from 'react'
import { atom, useAtomValue, useSetAtom } from 'jotai'
import type { OwnerAuditData, OwnerAuditKind, OwnerAuditSnapshot, OwnerManagementApi } from '@gravitas/shared'

type AuditApi = Pick<OwnerManagementApi, 'getOwnerAudit' | 'saveOwnerAudit'>
const prefixes = { minutes: 'owner-reply-minutes:', trials: 'owner-trials:v1:' }
interface State<K extends OwnerAuditKind> {
  snapshot?: OwnerAuditSnapshot<K>
  error?: string
  saving?: boolean
  warning?: string
}

/** 旧缓存只可初始化空库。已提交但未清理的同一份缓存可安全重试，不能复活已移除的对照。 */
export async function loadOwnerAudit<K extends OwnerAuditKind>(api: AuditApi, projectId: string, kind: K): Promise<State<K>> {
  const key = prefixes[kind] + projectId
  const response = await api.getOwnerAudit({ projectId, kind })
  if (!response.ok) return { error: response.error.message }
  let snapshot = response.value
  let raw: string | null
  try { raw = window.localStorage.getItem(key) } catch {
    return snapshot.revision ? { snapshot } : { error: '无法检查旧版人工记录，已停止写入。' }
  }
  if (raw === null) return { snapshot }
  if (!snapshot.revision) {
    let data: OwnerAuditData[K]
    try { data = JSON.parse(raw) } catch { return { error: '旧版人工记录损坏，已保留原数据并停止写入。' } }
    const saved = await api.saveOwnerAudit({ projectId, kind, data, expectedRevision: 0, legacy: true })
    if (saved.ok) snapshot = saved.value
    else if (saved.error.code === 'conflict') {
      const latest = await api.getOwnerAudit({ projectId, kind })
      if (!latest.ok) return { error: latest.error.message }
      snapshot = latest.value
    } else return { error: '人工记录迁移失败，已保留旧数据。' + saved.error.message }
  }
  try {
    if (raw !== JSON.stringify(snapshot.data) || window.localStorage.getItem(key) !== raw) {
      return { snapshot, warning: '旧缓存与项目记录不同，已保留旧缓存并使用项目记录。' }
    }
    window.localStorage.removeItem(key)
  } catch { return { snapshot, warning: '已保存到项目，旧缓存暂未清理。' } }
  return { snapshot }
}

// 主窗口启动时顺序迁移未打开的项目，单项失败保留原值，打开历史后可单独重试并显示原因。
export async function migrateOwnerAudit(api: AuditApi) {
  let keys: string[]
  try { keys = Object.keys(window.localStorage) } catch { return }
  for (const key of keys) {
    const kind = (['minutes', 'trials'] as const).find(k => key.startsWith(prefixes[k]))
    if (!kind) continue
    const id = key.slice(prefixes[kind].length)
    if (!id) continue
    try { await loadOwnerAudit(api, id, kind) } catch { /* 保留旧数据，主窗口其他功能继续初始化。 */ }
  }
}

function auditAtoms<K extends OwnerAuditKind>(projectId: string, kind: K) {
  const state = atom<State<K>>({})
  state.onMount = set => {
    let active = true
    void loadOwnerAudit(window.electronAPI.paa.project, projectId, kind)
      .then(value => { if (active) set(value) })
      .catch(() => { if (active) set({ error: '人工记录读取失败，请重新打开历史。' }) })
    return () => { active = false }
  }
  const save = atom(null, async (get, set, data: OwnerAuditData[K]) => {
    const current = get(state)
    if (!current.snapshot || current.saving) return false
    set(state, { ...current, error: undefined, saving: true })
    try {
      const result = await window.electronAPI.paa.project.saveOwnerAudit({
        projectId, kind, data, expectedRevision: current.snapshot.revision,
      })
      if (result.ok) {
        set(state, { snapshot: result.value, warning: current.warning })
        return true
      }
      if (result.error.code === 'conflict') {
        const latest = await window.electronAPI.paa.project.getOwnerAudit({ projectId, kind })
        if (latest.ok) {
          set(state, { ...current, snapshot: latest.value, error: '其他窗口已修改记录，已载入最新版本。请核对后再保存。' })
          return false
        }
      }
      set(state, { ...current, error: result.error.message })
    } catch { set(state, { ...current, error: '无法确认人工记录是否保存，请重新打开历史核对。' }) }
    return false
  })
  return { state, save }
}

export function useOwnerAudit<K extends OwnerAuditKind>(projectId: string, kind: K) {
  const { state, save } = useMemo(() => auditAtoms(projectId, kind), [projectId, kind])
  return { ...useAtomValue(state), save: useSetAtom(save) }
}
