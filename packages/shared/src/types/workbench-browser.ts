import type { EvidenceRef, Snapshot } from './source-contract'

/** G44 工作台浏览器的最小跨进程契约；不包含页面脚本或任意 CDP 能力。 */
export interface WorkbenchBrowserBounds {
  x: number
  y: number
  width: number
  height: number
}

export interface WorkbenchBrowserOpenInput {
  workspaceId: string
  /** 脱敏账户引用，仅用于分区隔离；不是账号或凭据。 */
  accountRef?: string
  url?: string
  bounds: WorkbenchBrowserBounds
}

export interface WorkbenchBrowserTab {
  tabId: string
  url: string
  title: string
  loading: boolean
  visible: boolean
}

export interface WorkbenchBrowserSessionState {
  sessionId: string
  tabs: WorkbenchBrowserTab[]
}

export interface WorkbenchBrowserSnapshotResult {
  tabId: string
  snapshot: Snapshot
}

export interface WorkbenchEvidenceCreateResult {
  evidence: EvidenceRef
  /** 保存证据时重新采集的当前版本，后续提问必须切换到此引用。 */
  snapshot: Snapshot
}

export interface WorkbenchEvidenceLocateResult {
  status: 'located' | 'changed'
  evidence: EvidenceRef
}

export const WORKBENCH_BROWSER_IPC_CHANNELS = {
  OPEN: 'workbench-browser:open',
  NAVIGATE: 'workbench-browser:navigate',
  CREATE_TAB: 'workbench-browser:create-tab',
  SELECT_TAB: 'workbench-browser:select-tab',
  CLOSE_TAB: 'workbench-browser:close-tab',
  CAPTURE_SNAPSHOT: 'workbench-browser:capture-snapshot',
  CREATE_EVIDENCE: 'workbench-browser:create-evidence',
  LOCATE_EVIDENCE: 'workbench-browser:locate-evidence',
  SET_BOUNDS: 'workbench-browser:set-bounds',
  CLOSE: 'workbench-browser:close',
} as const
