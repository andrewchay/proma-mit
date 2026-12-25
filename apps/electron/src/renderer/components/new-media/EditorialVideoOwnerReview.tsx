import { useEffect, useMemo, useRef } from 'react'
import { atom, useAtom, useSetAtom } from 'jotai'
import type { EditorialCopyReference } from '@gravitas/shared'
import { stageVideoOwnerReviewAtom } from '@/atoms/new-media-owner-review'

interface ProjectOption { id: string; title: string; archivedAt?: number }

function isAvailableProject(value: unknown): value is ProjectOption {
  if (!value || typeof value !== 'object') return false
  const project = value as Partial<ProjectOption>
  return typeof project.id === 'string' && typeof project.title === 'string' && !project.archivedAt
}

const button = 'rounded-lg bg-muted px-3 py-2 text-sm font-medium hover:bg-muted/70 disabled:opacity-45'

export function EditorialVideoOwnerReview({ reference, assetId, disabled }: {
  reference: EditorialCopyReference
  assetId: string
  disabled: boolean
}) {
  const [state, update] = useAtom(useMemo(() => atom({
    open: false, busy: false, projects: [] as ProjectOption[], projectId: '', error: '',
  }), []))
  const stage = useSetAtom(stageVideoOwnerReviewAtom)
  const projects = window.electronAPI.paa.project
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  async function open() {
    update({ open: true, busy: true, projects: [], projectId: '', error: '' })
    try {
      const available = (await projects.listProjects()).filter(isAvailableProject)
      update(current => ({ ...current, projects: available, busy: false }))
    } catch {
      update(current => ({ ...current, busy: false, error: '无法读取 Owner 项目' }))
    }
  }

  async function handoff() {
    if (!state.projectId || state.busy || disabled) return
    update(current => ({ ...current, busy: true, error: '' }))
    try {
      const file = await window.electronAPI.paa.newMedia.editorial.prepareVideoOwnerReview(reference, assetId, state.projectId)
      const project = await projects.getProject(state.projectId)
      if (!mounted.current) return
      if (!isAvailableProject(project) || project.id !== state.projectId) throw new Error('该 Owner 项目已不可用')
      stage({ projectId: project.id, file })
      update(current => ({ ...current, open: false, busy: false }))
    } catch (error) {
      update(current => ({ ...current, busy: false, error: error instanceof Error ? error.message : '无法准备审阅草稿' }))
    }
  }

  if (!state.open) return <button type="button" className={button} disabled={disabled} onClick={() => void open()}>交给 Owner 审阅</button>
  return <form className="flex w-full flex-wrap items-center gap-2" onSubmit={event => { event.preventDefault(); void handoff() }}>
    <select aria-label="Owner 审阅项目" className="min-w-40 rounded-lg bg-muted px-3 py-2 text-sm" value={state.projectId}
      disabled={state.busy || disabled} onChange={event => {
        const projectId = event.currentTarget.value
        update(current => ({ ...current, projectId }))
      }}>
      <option value="">选择 Owner 项目</option>
      {state.projects.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
    </select>
    <button className={button} disabled={state.busy || disabled || !state.projectId}>加入 Owner 对话草稿</button>
    <button className={button} type="button" disabled={state.busy} onClick={() => update(current => ({ ...current, open: false }))}>取消</button>
    {state.error && <p role="alert" className="w-full text-sm text-destructive">{state.error}</p>}
    {state.busy && <p role="status" className="w-full text-sm text-muted-foreground">正在准备审阅</p>}
    {!state.busy && !state.error && !state.projects.length && <p role="status" className="w-full text-sm text-muted-foreground">没有可用的 Owner 项目</p>}
  </form>
}
