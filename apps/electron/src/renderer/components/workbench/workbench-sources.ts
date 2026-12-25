import { atom } from 'jotai'
import type { NewMediaControlledAction, ProactiveApproval, WorkspaceFileEvent } from '@gravitas/shared'
import { readWorkbenchProjects, sameWorkbenchProjects } from './workbench-model'
import type { WorkbenchProject } from '../projects/project-owner-workbench-model'

type LoadStatus = 'idle' | 'loading' | 'ready' | 'error'

interface SourceState<T> {
  data: T
  status: LoadStatus
  request?: symbol
}

/** 工作台只保存来源的只读视图，旧回执不能覆盖较新的刷新。 */
function workbenchSource<T>(
  initial: T,
  read: () => Promise<T>,
  same?: (previous: T, next: T) => boolean,
) {
  const state = atom<SourceState<T>>({ data: initial, status: 'idle' })
  const refresh = atom(null, async (get, set) => {
    const request = Symbol()
    set(state, previous => ({ ...previous, status: 'loading', request }))
    try {
      const data = await read()
      const previous = get(state)
      if (previous.request === request) {
        set(state, { data: same?.(previous.data, data) ? previous.data : data, status: 'ready' })
      }
    } catch {
      const previous = get(state)
      if (previous.request === request) set(state, { data: previous.data, status: 'error' })
    }
  })
  return [state, refresh] as const
}

export const [workbenchProjectsAtom, refreshWorkbenchProjectsAtom] = workbenchSource<WorkbenchProject[]>(
  [],
  async () => readWorkbenchProjects(await window.electronAPI.paa.project.listProjects(false)),
  sameWorkbenchProjects,
)

export const [workbenchFilesAtom, refreshWorkbenchFilesAtom] = workbenchSource<WorkspaceFileEvent[]>(
  [],
  () => window.electronAPI.listFileEvents({ limit: 150 }),
)

export const [workbenchApprovalsAtom, refreshWorkbenchApprovalsAtom] = workbenchSource<NewMediaControlledAction[]>(
  [],
  async () => (await window.electronAPI.paa.newMedia.controlledOutbound.list()).filter(action => action.status === 'pending_approval'),
)

export const [workbenchCapabilityApprovalsAtom, refreshWorkbenchCapabilityApprovalsAtom] = workbenchSource<ProactiveApproval[]>(
  [],
  () => window.electronAPI.paa.agentEmployees.listCapabilityApprovals(),
)
