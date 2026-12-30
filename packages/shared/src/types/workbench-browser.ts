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
  projectId?: string
  restoreTabs?: boolean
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
  canGoBack?: boolean
  canGoForward?: boolean
}

export interface WorkbenchBrowserSessionState {
  sessionId: string
  tabs: WorkbenchBrowserTab[]
}

export type WorkbenchCaptureMode = 'page' | 'selection' | 'region'

export interface WorkbenchBrowserSnapshotResult {
  /** 只有用户主动选取的摘录会返回，用于发送前复核。 */
  excerpt?: string
  tabId: string
  snapshot: Snapshot
}

/** 预览仅返回主进程已冻结的本轮正文，不重新访问网页。 */
export interface WorkbenchPreviewRequest {
  /** 项目内续问绑定已有会话，旧入口确认后才创建会话。 */
  agentSessionId?: string
  sessionId: string
  snapshotId: string
  channelId: string
  modelId: string
  userMessage: string
}

export interface WorkbenchPreview {
  clientQueueId: string
  text: string
  source: string
  destination: string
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

export type WorkbenchScope = Pick<WorkbenchBrowserOpenInput, 'workspaceId' | 'projectId' | 'accountRef'>

export interface WorkbenchPage {
  url: string
  title: string
  at: number
}

export interface WorkbenchExcerpt extends WorkbenchPage {
  quote: string
  evidence: EvidenceRef
}

/** 仅保留对照版本、被修正的序号与位置，不复制文件名、网址或原文。 */
export interface WorkbenchCorrection {
  at: number
  from: string
  to: string
  changes: Array<{
    citation: number
    before: Pick<WorkbenchPick, 'row' | 'numberIndex'>
    after: Pick<WorkbenchPick, 'row' | 'numberIndex'>
  }>
}

export interface WorkbenchLibrary {
  corrections?: WorkbenchCorrection[]
  history: WorkbenchPage[]
  bookmarks: WorkbenchPage[]
  tabs: WorkbenchPage[]
  active: number
  excerpts: WorkbenchExcerpt[]
}

export type WorkbenchLibraryAction =
  | { kind: 'clear-history' }
  | { kind: 'clear-corrections' }
  | { kind: 'clear-file-questions' }
  | { kind: 'forget-tabs' }
  | { kind: 'remove-bookmark'; url: string }
  | { kind: 'remove-evidence'; evidenceId: string }

export const WORKBENCH_BROWSER_IPC_CHANNELS = {
  DATA: 'workbench-browser:data',
  WATCH: 'workbench-browser:watch',
  CONTROL: 'workbench-browser:control',
  READ: 'workbench-browser:read',
  COMPARE: 'workbench-browser:compare',
  STORYBOARD: 'workbench-browser:storyboard',
  FILE_QUESTIONS: 'workbench-browser:file-questions',
  LOCATE_ANSWER: 'workbench-browser:locate-answer',
  VIDEO_IMPACT: 'workbench-browser:video-impact',
  REMOVE: 'workbench-browser:remove',
  RESOURCES: 'workbench-browser:resources',
  OPEN: 'workbench-browser:open',
  LIBRARY: 'workbench-browser:library',
  SYNC: 'workbench-browser:sync',
  BOOKMARK: 'workbench-browser:bookmark',
  TRAVEL: 'workbench-browser:travel',
  NAVIGATE: 'workbench-browser:navigate',
  CREATE_TAB: 'workbench-browser:create-tab',
  SELECT_TAB: 'workbench-browser:select-tab',
  CLOSE_TAB: 'workbench-browser:close-tab',
  ROOM: 'workbench-browser:room',
  TEAM: 'workbench-browser:team',
  ROOMS: 'workbench-browser:rooms',
  REPORT_NOTICE: 'workbench-browser:report-notice',
  PREVIEW: 'workbench-browser:preview',
  CAPTURE_SNAPSHOT: 'workbench-browser:capture-snapshot',
  CREATE_EVIDENCE: 'workbench-browser:create-evidence',
  LOCATE_EVIDENCE: 'workbench-browser:locate-evidence',
  SET_BOUNDS: 'workbench-browser:set-bounds',
  CLOSE: 'workbench-browser:close',
} as const

/** 资料只在本机选取，页面不传文件路径或连接器 URI。 */
export interface WorkbenchReading {
  snapshot: Snapshot
  label: string
  kind: 'file' | 'webpage' | 'connector'
  rows: Array<{ location: string; text: string; locator?: import('./source-contract').SourceEvidenceLocator }>
}
export interface WorkbenchPick {
  snapshotId: string
  row: number
  /** 选中的数字在原文中的序号，主进程重新解析，不采信渲染层传值。 */
  numberIndex?: number
}
export interface WorkbenchFileQuestion {
  turnId?: string
  currentRow?: number
  /** 仅主动核对时返回，历史索引不保存答复正文。 */
  excerpts?: string[]
  sessionId: string
  at: number
  comparison: string
  citation: number
  row: number
  numberIndex?: number
  corrected: boolean
  state: 'same' | 'changed' | 'unchanged' | 'unresolved'
}

export interface WorkbenchVideoImpact {
  title: string
  assetId: string
  shots: Array<{ index: number; state: 'changed' | 'unresolved' }>
}

export interface WorkbenchStoryboardInput {
  comparisonId: string
  title: string
  shots: Array<{ citation: number; visual: string; subtitle: string; seconds: number }>
}

export interface WorkbenchComparison {
  snapshot: Snapshot
  text: string
  warnings: string[]
  difference?: string
}
export interface WorkbenchResource {
  id: string
  label: string
}
export type WorkbenchReadRequest =
  | { kind: 'file'; verifySnapshotId?: string }
  | { kind: 'webpage'; snapshotId: string }
  | { kind: 'connector'; resourceId: string }
  | { kind: 'sqlite'; table: string; column?: string; value?: string }

export interface WorkbenchDataStatus {
  enabled: boolean
  history: Array<{ snapshotId: string; label: string; capturedAt: number; version: string }>
}

export type WorkbenchWatchAction =
  | { kind: 'start'; snapshotId: string; row: number; minutes: number; until: number }
  | { kind: 'edit'; revision: string; minutes: number; until: number }
  | { kind: 'pause' | 'resume' | 'cancel' | 'check'; revision: string }
  | { kind: 'status' }

export interface WorkbenchWatch {
  revision: string
  state: 'active' | 'paused' | 'expired'
  minutes: number
  until: number
  next: number
  lastSuccess: number
  lastAttempt?: number
  problem?: string
  lastChange?: number
  changes: number
  location: string
  impacts: WorkbenchVideoImpact[]
}

/** 内置资料插件的能力上限。声明只来自应用，外部服务不能通过资源元数据提权。 */
export const workbenchAdapters = {
  webpage: { name:'网页', version:1, read:true, select:true, observe:true, action:'filter', archive:true, memberAccess:'selection', unload:'close' },
  file: { name:'文件', version:1, read:true, select:true, observe:false, action:'none', archive:true, memberAccess:'selection', unload:'remove' },
  sqlite: { name:'SQLite', version:1, read:true, select:true, observe:false, action:'none', archive:false, memberAccess:'restricted', unload:'unload' },
  mcp: { name:'MCP', version:1, read:true, select:true, observe:false, action:'none', archive:false, memberAccess:'restricted', unload:'disconnect' },
} as const

export type WorkbenchAdapter = keyof typeof workbenchAdapters

/** 主进程和界面共用同一份受控来源清单，未登记的能力不接受授权命令。 */
export function isRestrictedAdapter(key:unknown):key is RestrictedAdapter {
  return typeof key==='string' && Object.hasOwn(workbenchAdapters,key) &&
    workbenchAdapters[key as WorkbenchAdapter].memberAccess==='restricted'
}
export type RestrictedAdapter = {
  [K in WorkbenchAdapter]:typeof workbenchAdapters[K]['memberAccess'] extends 'restricted' ? K : never
}[WorkbenchAdapter]
