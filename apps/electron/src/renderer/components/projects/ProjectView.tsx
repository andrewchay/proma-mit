import { OwnerExternalSourcesPanel } from './OwnerExternalSourcesPanel'
import { ProjectWebWatchHistory, type ProjectWebWatchRunView } from './ProjectWebWatchHistory'
import { ownerConversationNavigationAtom, ownerConversationNoticesAtom } from '../../atoms/project-owner-management-atoms'
import { ownerTaskListRefreshSignalAtom } from '../../atoms/project-owner-task-atoms'
import { selectTaskExecution, executionStopMessage } from './project-task-execution-state'
import type { UserMappingInput } from '@gravitas/shared'
import { AGENT_REACH_PARAM_LABELS, AGENT_REACH_WATCH_TEMPLATES, type WebWatchSource } from '@gravitas/shared'
/**
 * ProjectView - 项目管理模块主视图（P1.1 版本）
 *
 * v0.1 → v0.2: 支持项目详情、会议纪要导入、Agent 任务提取、草稿确认
 */

import * as React from 'react'
import { mergeTaskSnapshot, ProjectRefresh, tasksForProject } from './project-task-view-sync'
import { useState, useEffect, useCallback, useMemo } from "react"
import { DndContext, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core'
import { SortableContext, arrayMove, rectSortingStrategy, useSortable } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { atom, useAtom, useAtomValue, useSetAtom, useStore } from "jotai"
import { userProfileAtom } from "@/atoms/user-profile"
import { activeViewAtom, enterStudioAtom } from "@/atoms/active-view"
import { appModeAtom } from "@/atoms/app-mode"
import { agentSessionsAtom, currentAgentSessionIdAtom } from "@/atoms/agent-atoms"
import type { AgentEmployeeResult, AgentExecutionResult, MemberResult } from '@gravitas/shared'
import { AgentTeamPanel, AgentExecutionBadge } from './AgentTeamPanel'
import { ProjectChainPanel } from './ProjectChainPanel'
import { ProjectPilotOverview } from './ProjectPilotOverview'
import { ProjectOwnerHome } from './ProjectOwnerHome'
import { ProjectDetailsPlacement } from './ProjectDetailsPlacement'
import { OwnerProjectWorkbench, WorkbenchProjectRow, type OpenWorkbenchProject, type WorkbenchTab } from './OwnerProjectWorkbench'
import { OwnerWorkbenchProjectDetails } from './OwnerWorkbenchProjectDetails'
import { OwnerPublicationPanel } from './OwnerPublicationPanel'
import { buildProjectViewModel, type ProjectViewModel, type WorkbenchProject } from './project-owner-workbench-model'
import { useOwnerWorkbench } from './use-owner-workbench'
import type { OwnerWorkbenchDecision } from '@gravitas/shared'
import { CreateProjectTaskDialog } from './CreateProjectTaskDialog'
import { ControlledTaskStartButton } from './ControlledTaskStartButton'
import { TaskReviewPanel } from './TaskReviewPanel'
import { TaskOwnerGoalEntry } from './TaskOwnerGoalEntry'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet'
import { ProjectKnowledgePanel } from './ProjectKnowledgePanel'
import { bindProjectWorkspace, createProjectDedicatedWorkspace, ProjectWorkspacesPanel } from './ProjectWorkspacesPanel'
import { KanbanBoard } from './kanban/KanbanBoard'
import { GANTT_GROUP_BAR_COLORS, ganttBarColor, sortTasksByUrgency, ganttDependencyPath, GANTT_ROW_STEP } from './project-flow-metrics'
import { DueDateBadge } from './DueDateBadge'
import { ScheduleView } from '../calendar/ScheduleView'
import {
  setProjectTasksAtom,
  setProjectTaskStatusesAtom,
  pollStatusChangedAtom,
} from '@/atoms/project-atoms'
import { openSessionInStore } from '@/lib/open-session'

/**
 * 看板容器：拉取看板数据写入 Jotai（任务表 + 状态定义），
 * 供 KanbanBoard 拖拽乐观更新使用。
 */
function KanbanBoardContainer({ projectId, onDataChanged, revision }: {
  revision: readonly Task[]
  projectId: string
  onDataChanged?: () => void
}): React.ReactElement {
  const setProjectTasks = useSetAtom(setProjectTasksAtom)
  const setProjectTaskStatuses = useSetAtom(setProjectTaskStatusesAtom)

  // 拉取看板并写入 Jotai（KanbanBoard 内做乐观更新，落库走 reorderTask IPC）
  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const board = await callProjectAPI<KanbanBoard>('getKanbanBoard', projectId)
        if (cancelled) return
        setProjectTasks({ projectId, tasks: board.columns.flatMap((col) => col.tasks) })
        setProjectTaskStatuses({ projectId, statuses: board.columns.map((col) => col.status) })
      } catch {
        // 加载失败静默，保持现有列
      }
    })()
    return () => {
      cancelled = true
    }
  }, [projectId, revision, setProjectTasks, setProjectTaskStatuses])

  return <KanbanBoard projectId={projectId} onChanged={onDataChanged} />
}

/** by-task 权限申请选项（P1） */
const PERMISSION_OPTIONS: { value: string; label: string }[] = [
  { value: 'bash', label: '⚡ 执行命令 (Bash)' },
  { value: 'write', label: '✏️ 写文件 (Write)' },
  { value: 'web', label: '🌐 联网 (Web)' },
]

/** 外部通讯录联系人（飞书/钉钉）候选结果。 */
interface ExternalContact {
  platform: "feishu" | "dingtalk"
  userId: string
  unionId?: string
  name: string
}

interface ContactPickerProps {
  value: string
  onChange: (name: string) => void
  placeholder?: string
  /** PH1-B：是否把 AI 员工也纳入统一选择（与真人互斥） */
  includeAgents?: boolean
  /** PH1-B：选中统一成员（AI 员工等非真人）时回调；真人仍走 onChange */
  onMemberSelect?: (member: MemberResult) => void
}

/**
 * 负责人选择器：输入关键字实时搜索飞书/钉钉通讯录，选中后自动写入用户映射。
 * assignee.userId 仍使用 paa-<name>，映射表在新选时写入平台真实 ID，
 * 保证任务同步(SYNC_TASK)无需再手工配置平台 ID。
 */
function ContactPicker({ value, onChange, placeholder, includeAgents, onMemberSelect }: ContactPickerProps): React.ReactElement {
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [_searching, setSearching] = useState(false)
  const [members, setMembers] = useState<MemberResult[]>([])
  const [feishuUsers, setFeishuUsers] = useState<ExternalContact[]>([])
  const [dingtalkUsers, setDingtalkUsers] = useState<ExternalContact[]>([])
  const [feishuError, setFeishuError] = useState("")
  const [dingtalkError, setDingtalkError] = useState("")
  const inputRef = React.useRef<HTMLInputElement | null>(null)
  const wrapRef = React.useRef<HTMLDivElement | null>(null)

  // 加载成员目录：默认仅真人；includeAgents 时统一列出真人 + AI 员工（PH1-B）
  const loadMembers = useCallback(async (kw?: string) => {
    try {
      if (includeAgents) {
        const list = await window.electronAPI.paa.project.listMemberDirectory({ activeOnly: true, q: kw })
        setMembers(list)
        return
      }
      const list = await window.electronAPI.paa.project.listMembers({ activeOnly: true, q: kw })
      setMembers(list.filter((m) => m.kind === "human"))
    } catch {
      setMembers([])
    }
  }, [includeAgents])

  const runSearch = useCallback(async (kw: string) => {
    setLoading(true)
    setSearching(true)
    // 同步刷新本地成员目录 + 实时搜通讯录
    void loadMembers(kw)
    try {
      const res: { feishu: { ok: boolean; users: ExternalContact[]; error?: string }; dingtalk: { ok: boolean; users: ExternalContact[]; error?: string } } =
        await callProjectAPI("searchContactsAll", kw)
      setFeishuUsers(res.feishu.ok ? res.feishu.users : [])
      setDingtalkUsers(res.dingtalk.ok ? res.dingtalk.users : [])
      setFeishuError(res.feishu.ok ? "" : (res.feishu.error ?? "飞书通讯录不可用"))
      setDingtalkError(res.dingtalk.ok ? "" : (res.dingtalk.error ?? "钉钉通讯录不可用"))
    } catch (err) {
      setFeishuUsers([])
      setDingtalkUsers([])
      setFeishuError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
      setSearching(false)
    }
  }, [loadMembers])

  // 关闭下拉：点击外部
  useEffect(() => {
    function onDocClick(ev: MouseEvent) {
      if (wrapRef.current && !wrapRef.current.contains(ev.target as Node)) setOpen(false)
    }
    document.addEventListener("mousedown", onDocClick)
    return () => document.removeEventListener("mousedown", onDocClick)
  }, [])

  const pick = async (c: ExternalContact) => {
    const name = c.name
    const paaUserId = `paa-${name}`
    try {
      const existing = await callProjectAPI<Partial<UserMappingInput> | null>("getUserMapping", paaUserId)
      const base = existing && typeof existing === "object" ? existing : {}
      const mapping = {
        paaUserId,
        displayName: name,
        feishuUserId: c.platform === "feishu" ? c.userId : (base.feishuUserId ?? undefined),
        feishuUnionId: c.platform === "feishu" ? (c.unionId ?? base.feishuUnionId ?? undefined) : (base.feishuUnionId ?? undefined),
        dingtalkUserId: c.platform === "dingtalk" ? c.userId : (base.dingtalkUserId ?? undefined),
        dingTalkUnionId: c.platform === "dingtalk" ? (c.unionId ?? base.dingTalkUnionId ?? undefined) : (base.dingTalkUnionId ?? undefined),
      }
      await callProjectAPI("saveUserMapping", mapping)
    } catch (err) {
      console.error("写入用户映射失败:", err)
    }
    onChange(name)
    setOpen(false)
  }

  // 从成员目录选中：真人写映射 + onChange；AI员工走 onMemberSelect（由父级设 agent-<id>）
  const pickMember = async (m: MemberResult) => {
    const name = m.displayName
    if (m.kind === 'agent') {
      // 先 onChange（内部可能清 agentId），再 onMemberSelect 设 agentId，避免被清掉
      onChange(name)
      onMemberSelect?.(m)
      setOpen(false)
      return
    }
    const paaUserId = `paa-${name}`
    try {
      const existing = await callProjectAPI<Partial<UserMappingInput> | null>("getUserMapping", paaUserId)
      const base = existing && typeof existing === "object" ? existing : {}
      await callProjectAPI("saveUserMapping", {
        paaUserId,
        displayName: name,
        feishuUserId: m.feishuUserId ?? base.feishuUserId ?? undefined,
        feishuUnionId: m.feishuUnionId ?? base.feishuUnionId ?? undefined,
        dingtalkUserId: m.dingtalkUserId ?? base.dingtalkUserId ?? undefined,
        dingTalkUnionId: m.dingtalkUnionId ?? base.dingTalkUnionId ?? undefined,
      })
    } catch (err) {
      console.error("写入成员映射失败:", err)
    }
    onChange(name)
    setOpen(false)
  }

  // 展开首搜：聚焦时加载本地成员目录，无关键字时同步搜索通讯录
  const handleFocus = () => {
    setOpen(true)
    void loadMembers(value.trim())
    if (!value.trim()) runSearch("")
  }

  return (
    <div ref={wrapRef} className="relative">
      <input
        ref={inputRef}
        type="text"
        value={value}
        onChange={(e) => { onChange(e.target.value); setOpen(true); runSearch(e.target.value) }}
        onFocus={handleFocus}
        placeholder={placeholder ?? "搜索通讯录负责人（飞书/钉钉）"}
        className="w-full px-3 py-2 text-sm border rounded-md bg-background"
      />
      {open && (
        <div className="absolute z-50 mt-1 w-full max-h-64 overflow-auto rounded-md border bg-card shadow-lg">
          {loading && <div className="px-3 py-2 text-xs text-muted-foreground">搜索通讯录中…</div>}
          {!loading && (
            <>
              {/* 本地成员目录（PH1-A/B）：includeAgents 时统一列出真人 + AI员工；否则仅真人 */}
              {members.length > 0 && (
                <>
                  {includeAgents && members.some((m) => m.kind === 'human') && (
                    <div className="px-3 py-1 text-[10px] font-medium text-muted-foreground bg-accent/50">团队成员</div>
                  )}
                  {members
                    .filter((m) => m.kind === 'human')
                    .map((m) => (
                      <button key={`mem-${m.memberId}`} onClick={() => pickMember(m)} className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-accent">
                        <span className="inline-block h-5 w-5 shrink-0 rounded-full bg-foreground/15 text-center text-[10px] leading-5 text-foreground/60">{m.displayName.slice(0, 1)}</span>
                        <span className="truncate">{m.displayName}</span>
                        {(m.feishuUserId || m.dingtalkUserId) && (
                          <span className="ml-auto shrink-0 text-[10px] text-muted-foreground">{[m.feishuUserId && '飞书', m.dingtalkUserId && '钉钉'].filter(Boolean).join('·')}</span>
                        )}
                      </button>
                    ))}
                  {includeAgents && members.some((m) => m.kind === 'agent') && (
                    <div className="px-3 py-1 text-[10px] font-medium text-muted-foreground bg-accent/50">AI 员工</div>
                  )}
                  {members
                    .filter((m) => m.kind === 'agent')
                    .map((m) => (
                      <button key={`mem-${m.memberId}`} onClick={() => pickMember(m)} className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-accent">
                        <span className="inline-block h-5 w-5 shrink-0 rounded-full bg-primary/10 text-primary text-center text-[10px] leading-5">{m.displayName.slice(0, 1)}</span>
                        <span className="truncate">🤖 {m.displayName}</span>
                        {m.role && <span className="ml-auto shrink-0 text-[10px] text-muted-foreground">{m.role}</span>}
                      </button>
                    ))}
                </>
              )}
              {feishuUsers.length > 0 && (
                <div className="px-3 py-1 text-[10px] font-medium text-muted-foreground bg-accent/50">飞书</div>
              )}
              {feishuUsers.map((c) => (
                <button key={`fs-${c.userId}`} onClick={() => pick(c)} className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-accent">
                  <span className="inline-block h-5 w-5 shrink-0 rounded-full bg-[#3370FF] text-center text-[10px] leading-5 text-white">{c.name.slice(0, 1)}</span>
                  <span className="truncate">{c.name}</span>
                </button>
              ))}
              {dingtalkUsers.length > 0 && (
                <div className="px-3 py-1 text-[10px] font-medium text-muted-foreground bg-accent/50">钉钉</div>
              )}
              {dingtalkUsers.map((c) => (
                <button key={`dd-${c.userId}`} onClick={() => pick(c)} className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-accent">
                  <span className="inline-block h-5 w-5 shrink-0 rounded-full bg-[#0089FF] text-center text-[10px] leading-5 text-white">{c.name.slice(0, 1)}</span>
                  <span className="truncate">{c.name}</span>
                </button>
              ))}
            </>
          )}
          {!loading && (feishuUsers.length === 0 && dingtalkUsers.length === 0 && members.length === 0) && (
            <div className="px-3 py-2 text-xs text-muted-foreground">
              未找到匹配成员。{feishuError && <div>飞书：{feishuError}</div>}{dingtalkError && <div>钉钉：{dingtalkError}</div>}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

// ===== 类型定义（与主进程服务层对应） =====

type Project = WorkbenchProject

interface SubTask {
  id: string
  title: string
  status: 'pending' | 'completed'
  createdAt: number
}

/** 独立执行 subTask：归属 Task，但不属于 WBS 层级。 */
interface ExecutionSubTask {
  entityType: 'subTask'
  id: string
  taskId: string
  projectId: string
  title: string
  status: 'draft' | 'pending' | 'in_progress' | 'paused' | 'completed'
  assignee?: { userId: string; displayName: string }
  startDate?: number
  dueDate?: number
  completedAt?: number
  completionNotes?: string
  externalSync?: Record<string, { taskId: string; status: string; syncedAt?: number }>
  createdAt: number
  updatedAt: number
}

interface Task {
  id: string
  projectId: string
  /** 父任务 ID，存在时该任务为子任务 */
  parentId?: string
  title: string
  description: string
  status: 'draft' | 'pending' | 'in_progress' | 'paused' | 'completed'
  priority: 'low' | 'medium' | 'high' | 'critical'
  assignee?: { userId: string; displayName: string }
  /** 负责人对应的统一成员目录 ID */
  assigneeMemberId?: string
  /** 发起/创建者对应的统一成员目录 ID */
  createdByMemberId?: string
  startDate?: number
  dueDate?: number
  completedAt?: number
  externalSync?: Record<string, { taskId: string; status: string; syncedAt: number }>
  riskLevel?: 'low' | 'medium' | 'high' | 'critical'
  completionNotes?: string
  permissionRequests?: string[]
  controlledPreparationId?: string
  /** AI 员工执行 token 配额（可选）：累计消耗超限即中止执行，任务回退待人工处理 */
  tokenBudget?: number
  /** 看板/列表展示排序键（升序；拖拽中点法维护，新建任务为创建时刻的负值=最新在前） */
  sortOrder: number
  /** @deprecated 子任务已升级为独立 Task，请使用 parentId 关联 */
  subTasks?: SubTask[]
  createdAt: number
  updatedAt: number
}

interface MeetingNote {
  id: string
  projectId: string
  title: string
  rawContent: string
  extractedTaskIds: string[]
  createdAt: number
}

type ProjectTaskStateGroup = 'backlog' | 'unstarted' | 'started' | 'completed' | 'cancelled' | 'triage'

interface ProjectTaskStatus {
  id: string
  projectId: string
  name: string
  stateGroup: ProjectTaskStateGroup
  position: number
  color?: string
  wipLimit?: number
  isBuiltin: boolean
  isDefault: boolean
  createdAt: number
}

interface KanbanColumn {
  status: ProjectTaskStatus
  tasks: Task[]
}

interface KanbanBoard {
  columns: KanbanColumn[]
}

interface TodoRetryEvent {
  id: string
  entityType: 'task' | 'subTask'
  entityId: string
  retryCount: number
  status: 'pending' | 'processing' | 'failed' | 'completed'
  eventType: 'dingtalk.create_todo' | 'dingtalk.update_todo_status'
  errorMessage?: string
}

interface TaskDependency {
  id: string
  taskId: string
  dependsOnTaskId: string
  type: 'finish_to_start' | 'start_to_start' | 'finish_to_finish' | 'start_to_finish'
}

interface TaskBlocker {
  taskId: string
  dependsOnTaskId: string
  dependsOnTitle: string
  type: TaskDependency['type']
  reason: string
}

interface MyWorkItem {
  entityType: 'task' | 'subTask'
  id: string
  title: string
  status: 'draft' | 'pending' | 'in_progress' | 'paused' | 'completed'
  dueDate?: number
  projectTitle: string
  parentTaskTitle?: string
  isOverdue: boolean
}

interface ProjectAlert {
  id: string
  type: 'overdue' | 'blocked' | 'high_risk'
  severity: 'warning' | 'critical'
  title: string
  description: string
}

/** Agent 工作区（新建任务指定 AI 员工执行工作区用） */
interface AgentWorkspaceResult {
  id?: string
  name: string
  slug: string
}

interface ProjectActivity {
  id: string
  entityType: 'task' | 'subTask'
  entityId: string
  action: string
  summary: string
  actor?: string
  createdAt: number
}

interface ProjectSummary {
  markdown: string
  completed: number
  total: number
  overdueCount: number
  blockedCount: number
  highRiskCount: number
  todoRetryCount: number
}

// ===== 主进程 API 调用 =====

async function callProjectAPI<T>(method: string, ...args: unknown[]): Promise<T> {
  const api = (window as unknown as { electronAPI?: { paa?: { project?: Record<string, (...args: unknown[]) => Promise<unknown>> } } }).electronAPI?.paa?.project
  if (!api) throw new Error('Project API 未初始化')
  const fn = api[method]
  if (!fn) throw new Error(`Project API 方法不存在: ${method}`)
  return fn(...args) as Promise<T>
}

/**
 * 按名字确保成员目录有该成员，返回 memberId；失败返回 undefined（回退旧 paa-<名字> 路径）。
 * 任务指派统一写 member_id 的入口，不再新增临时拼接的 paa-<名字> 身份。
 */
async function resolveMemberId(displayName: string): Promise<string | undefined> {
  try {
    const member = await callProjectAPI<{ memberId: string }>('ensureMemberByName', displayName)
    return member.memberId
  } catch {
    return undefined
  }
}

// ===== UI 组件 =====

export function ProjectView(): React.ReactElement {
  const [projects, setProjects] = useState<Project[]>([])
  const [isLoading, setIsLoading] = useState(true)
  const [teamOpen, setTeamOpen] = useAtom(useMemo(() => atom(false), []))
  const [projectsError, setProjectsError] = useState('')
  const [refreshVersion, setRefreshVersion] = useState(0)
  const selectedAtom = useMemo(() => atom<{
    project: Project
    tab: WorkbenchTab
    decision?: OwnerWorkbenchDecision
  } | null>(null), [])
  const [selected, setSelected] = useAtom(selectedAtom)
  const [ownerNavigation, navigateToOwner] = useAtom(ownerConversationNavigationAtom)
  const project = projects.find(item => item.id === selected?.project.id) ?? selected?.project
  const readings = useOwnerWorkbench(projects.filter(item => !item.archivedAt || item.id === project?.id).map(item => item.id)
    .concat(project && !projects.some(item => item.id === project.id) ? [project.id] : []), refreshVersion)
  const notices = useAtomValue(ownerConversationNoticesAtom)
  const rows = useMemo(() => projects.map(item => {
    const row = buildProjectViewModel(item, readings.get(item.id))
    const notice = !item.archivedAt ? notices.get(item.id) : undefined
    return notice ? { ...row, notice, updatedAt: Math.max(row.updatedAt, notice.createdAt) } : row
  }), [projects, readings, notices])
  const detailRow = project ? buildProjectViewModel(project, readings.get(project.id)) : undefined
  const localNavigation = React.useRef<typeof ownerNavigation>(null)
  const returnFocus = React.useRef<HTMLElement | null>(null)
  const listRequest = React.useRef(0)

  const openProject: OpenWorkbenchProject = (projectId, tab = 'todos', decision) => {
    const item = projects.find(candidate => candidate.id === projectId)
    if (!item) return
    if (!selected) returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const target = decision ? { projectId, taskId: decision.taskId, decision, at: Date.now() } : null
    localNavigation.current = target
    navigateToOwner(target)
    setSelected({ project: item, tab, decision })
  }

  useEffect(() => {
    if (!ownerNavigation || ownerNavigation === localNavigation.current) return
    let cancelled = false
    void callProjectAPI<Project | null>('getProject', ownerNavigation.projectId).then(item => {
      if (!cancelled && item?.id === ownerNavigation.projectId) {
        const decision = ownerNavigation.decision
        setSelected({ project: item, tab: decision?.destination === 'deliveries' ? 'chain' : 'owner', decision })
      }
    }).catch(cause => console.warn('[Owner对话] 打开项目失败', cause))
    return () => { cancelled = true }
  }, [ownerNavigation, setSelected])

  const loadProjects = useCallback(async () => {
    const request = ++listRequest.current
    try {
      const data = await callProjectAPI<Project[]>('listProjects', true)
      if (request === listRequest.current) { setProjects(data); setProjectsError('') }
    } catch (error) {
      if (request === listRequest.current) setProjectsError(error instanceof Error ? error.message : '项目列表读取失败')
    } finally {
      if (request === listRequest.current) setIsLoading(false)
    }
  }, [])

  useEffect(() => { void loadProjects(); return () => { listRequest.current += 1 } }, [loadProjects])
  const refresh = () => { void loadProjects(); setRefreshVersion(version => version + 1) }
  const close = () => { navigateToOwner(null); setSelected(null) }

  return <div className="flex h-full flex-col bg-background">
    <header className="flex items-center justify-between gap-3 border-b border-border/60 px-5 py-3">
      <h1 className="text-xl font-semibold tracking-tight">项目 Owner</h1>
      <div className="flex gap-2">
        <button type="button" onClick={() => setTeamOpen(true)} className="titlebar-no-drag rounded-md border px-3 py-1.5 text-xs hover:bg-muted">AI 员工团队</button>
        <button type="button" onClick={refresh} className="titlebar-no-drag rounded-md border px-3 py-1.5 text-xs hover:bg-muted">刷新</button>
      </div>
    </header>
    <main className="min-h-0 flex-1 overflow-auto px-4 py-4 md:px-6">
      {projectsError && <p role="alert" className="mb-3 text-sm text-destructive">项目列表读取失败：{projectsError}</p>}
      <ProjectList projects={projects} rows={rows} isLoading={isLoading || Boolean(projectsError && !projects.length)}
        onSelectProject={item => openProject(item.id)} onOpenProject={openProject} onProjectsChange={setProjects} />
    </main>
    <Sheet open={teamOpen} onOpenChange={setTeamOpen}>
      <SheetContent aria-describedby={undefined} className="titlebar-no-drag w-[min(100%,48rem)] overflow-auto sm:max-w-none">
        <SheetTitle>AI 员工团队</SheetTitle>
        {teamOpen && <AgentTeamPanel />}
      </SheetContent>
    </Sheet>
    <Sheet open={Boolean(project)} onOpenChange={open => { if (!open) close() }}>
      {project && selected && <SheetContent aria-describedby={undefined}
        onCloseAutoFocus={event => { if (returnFocus.current?.isConnected) { event.preventDefault(); returnFocus.current.focus() } }}
        className="titlebar-no-drag flex w-[min(100%,48rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-none">
        <SheetTitle className="sr-only">{project.title} 项目详情</SheetTitle>
        <ProjectDetail key={project.id} project={project} workbenchRow={detailRow} requestedTab={selected.tab} publication={selected.decision?.publication}
          onBack={close} onRefresh={refresh} onWorkbenchDecision={decision => {
            openProject(project.id, decision.destination === 'deliveries' ? 'chain' : 'owner', decision)
          }} />
      </SheetContent>}
    </Sheet>
  </div>
}

// ===== 头部 =====

function _MyWorkPanel({ memberId, fallbackUserId }: { memberId?: string; fallbackUserId: string }): React.ReactElement {
  const [items, setItems] = useState<MyWorkItem[]>([])
  const [mode, setMode] = useState<'received' | 'created'>('received')
  const [isLoading, setIsLoading] = useState(true)
  const [status, setStatus] = useState<'all' | MyWorkItem['status']>('all')

  const load = useCallback(async () => {
    setIsLoading(true)
    try {
      // received=分派给我的；created=我发起的。身份优先用绑定的成员目录 ID，未绑定时回退旧 paa-<名字>
      const identity = memberId ?? fallbackUserId
      setItems(mode === 'received'
        ? await callProjectAPI<MyWorkItem[]>('listMyWork', identity)
        : await callProjectAPI<MyWorkItem[]>('listTasksCreatedBy', identity))
    } catch (error) {
      console.error('加载我的工作失败:', error)
    } finally {
      setIsLoading(false)
    }
  }, [memberId, fallbackUserId, mode])

  useEffect(() => { void load() }, [load])
  const visible = status === 'all' ? items : items.filter((item) => item.status === status)

  // 按截止日期分组：逾期 → 今天 → 明天 → 未来 7 天 → 更晚 → 无日期；已完成单独立组置底
  const groups = React.useMemo(() => {
    const startOfToday = new Date(); startOfToday.setHours(0, 0, 0, 0)
    const dayMs = 86_400_000
    const buckets: Record<string, MyWorkItem[] | undefined> = {
      overdue: [], today: [], tomorrow: [], week: [], later: [], none: [], done: [],
    }
    for (const item of visible) {
      if (item.status === 'completed') { buckets.done!.push(item); continue }
      if (item.dueDate === undefined) { buckets.none!.push(item); continue }
      const days = Math.floor((item.dueDate - startOfToday.getTime()) / dayMs)
      if (days < 0) buckets.overdue!.push(item)
      else if (days === 0) buckets.today!.push(item)
      else if (days === 1) buckets.tomorrow!.push(item)
      else if (days <= 7) buckets.week!.push(item)
      else buckets.later!.push(item)
    }
    const labels: Array<[string, string, string]> = [
      ['overdue', '已逾期', 'text-red-600'],
      ['today', '今天', 'text-blue-600'],
      ['tomorrow', '明天', 'text-muted-foreground'],
      ['week', '未来 7 天', 'text-muted-foreground'],
      ['later', '更晚', 'text-muted-foreground'],
      ['none', '无截止日期', 'text-muted-foreground'],
      ['done', '已完成', 'text-muted-foreground'],
    ]
    return labels
      .map(([key, label, colorClass]) => ({ key, label, colorClass, items: buckets[key]! }))
      .filter((group) => group.items.length > 0)
  }, [visible])
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <h2 className="text-lg font-medium">我的工作</h2>
          <div className="flex rounded-lg bg-muted p-0.5">
            <button onClick={() => setMode('received')} className={`rounded-md px-2.5 py-1 text-xs ${mode === 'received' ? 'bg-background shadow-sm font-medium' : 'text-muted-foreground'}`}>指派给我</button>
            <button onClick={() => setMode('created')} className={`rounded-md px-2.5 py-1 text-xs ${mode === 'created' ? 'bg-background shadow-sm font-medium' : 'text-muted-foreground'}`}>我指派的</button>
          </div>
        </div>
        <select value={status} onChange={(event) => setStatus(event.target.value as typeof status)} className="rounded border bg-background px-2 py-1 text-sm">
          <option value="all">全部状态</option><option value="pending">待处理</option><option value="in_progress">进行中</option><option value="paused">已暂停</option><option value="completed">已完成</option><option value="cancelled">已取消</option>
        </select>
      </div>
      {mode === 'received' && !memberId && (
        <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          尚未绑定成员身份，部分历史指派可能无法匹配。请在「设置 &gt; 基础设置」中选择“我的成员身份”。
        </div>
      )}
      {isLoading ? <p className="text-sm text-muted-foreground">加载中...</p> : visible.length === 0 ? <p className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">{mode === 'received' ? '当前没有分配给你的工作项' : '你还没有发起/指派任何任务'}</p> : (
        <div className="space-y-4">{groups.map((group) => (
          <div key={group.key} className="space-y-2">
            <div className={`text-xs font-medium ${group.colorClass}`}>
              {group.label}（{group.items.length}）
            </div>
            {group.items.map((item) => (
              <div key={`${item.entityType}-${item.id}`} className={`flex items-center gap-3 rounded-lg border p-3 ${item.isOverdue ? 'border-red-200 bg-red-50/40' : 'bg-card'}`}>
                <span className={`rounded px-1.5 py-0.5 text-xs ${item.entityType === 'task' ? 'bg-blue-100 text-blue-700' : 'bg-emerald-100 text-emerald-700'}`}>{item.entityType === 'task' ? 'Task' : 'subTask'}</span>
                <div className="min-w-0 flex-1"><div className={`truncate text-sm font-medium ${item.status === 'completed' ? 'line-through text-muted-foreground' : ''}`}>{item.title}</div><div className="text-xs text-muted-foreground">{item.projectTitle}{item.parentTaskTitle ? ` · ${item.parentTaskTitle}` : ''}{item.dueDate ? ` · 截止 ${new Date(item.dueDate).toLocaleDateString()}` : ''}</div></div>
                {item.isOverdue && <span className="text-xs text-red-600">已逾期</span>}
                <span className="text-xs text-muted-foreground">{item.status}</span>
              </div>
            ))}
          </div>
        ))}</div>
      )}
    </div>
  )
}

// ===== 项目列表 =====

export function ProjectList({
  projects,
  isLoading,
  onSelectProject,
  onProjectsChange,
  rows = projects.map(project => buildProjectViewModel(project)),
  onOpenProject,
}: {
  projects: Project[]
  isLoading: boolean
  rows?: ProjectViewModel[]
  onSelectProject: (p: Project) => void
  onOpenProject?: OpenWorkbenchProject
  onProjectsChange: React.Dispatch<React.SetStateAction<Project[]>>
}): React.ReactElement {
  const [showCreate, setShowCreate] = useState(false)
  const [newTitle, setNewTitle] = useState('')
  const [newDesc, setNewDesc] = useState('')
  const [isCreating, setIsCreating] = useState(false)
  const [workspaceRecovery, setWorkspaceRecovery] = useState<{ projectId: string; reason: string } | null>(null)
  const creatingRef = React.useRef(false)
  const reorderingRef = React.useRef(false)
  /** 新项目的工作空间来源：默认创建 Owner 专用工作区，也可绑定已有工作区 */
  const [workspaceMode, setWorkspaceMode] = useState<'new' | 'existing'>('new')
  const [existingWorkspaceId, setExistingWorkspaceId] = useState('')
  const [workspaceOptions, setWorkspaceOptions] = useState<Array<{ id: string; name: string; rootPath?: string | null }>>([])
  const open: OpenWorkbenchProject = onOpenProject ?? (id => {
    const project = projects.find(item => item.id === id)
    if (project) onSelectProject(project)
  })

  // 拖拽排序：5px 阈值以下仍算点击（与看板一致），避免卡片上的点击被拖拽吞掉
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
  )

  const handleDragEnd = async (event: DragEndEvent) => {
    const { active, over } = event
    if (!over || active.id === over.id || reorderingRef.current) return
    const oldIndex = projects.findIndex((p) => p.id === active.id)
    const newIndex = projects.findIndex((p) => p.id === over.id)
    if (oldIndex < 0 || newIndex < 0) return
    const next = arrayMove(projects, oldIndex, newIndex)
    const ids = next.filter(project => !project.archivedAt).map(project => project.id)
    reorderingRef.current = true
    try {
      if (!await callProjectAPI<boolean>('reorderProjects', ids)) throw new Error('顺序与库内项目不一致')
      const order = new Map(ids.map((id, index) => [id, index]))
      onProjectsChange(current => [...current].sort((left, right) => (order.get(left.id) ?? ids.length) - (order.get(right.id) ?? ids.length)))
    } catch (err) {
      alert('项目排序失败：' + (err instanceof Error ? err.message : String(err)))
    } finally {
      reorderingRef.current = false
    }
  }

  const handleCreate = async () => {
    if (creatingRef.current || !newTitle.trim()) return
    if (workspaceMode === 'existing' && !existingWorkspaceId) {
      alert('请选择要绑定的现有工作区，或改选「创建新的 Owner 专用工作区」。')
      return
    }
    creatingRef.current = true
    setIsCreating(true)
    try {
      setWorkspaceRecovery(null)
      let project: Project
      try {
        project = await callProjectAPI<Project>('createProject', {
          title: newTitle,
          description: newDesc,
        })
      } catch (err) {
        console.error('创建项目失败:', err)
        alert('创建项目失败: ' + (err instanceof Error ? err.message : String(err)))
        return
      }
      // 绑定失败时保留已创建的项目，提示用户到「工作区」页签补绑。
      try {
        const workspaceId = workspaceMode === 'new' ? (await createProjectDedicatedWorkspace(project.id)).id : existingWorkspaceId
        await bindProjectWorkspace(project.id, workspaceId)
      } catch (err) {
        setWorkspaceRecovery({ projectId: project.id, reason: err instanceof Error ? err.message : String(err) })
      }
      onProjectsChange(current => current.some(item => item.id === project.id) ? current : [...current, project])
      setNewTitle('')
      setNewDesc('')
      setExistingWorkspaceId('')
      setWorkspaceMode('new')
      setShowCreate(false)
    } finally {
      creatingRef.current = false
      setIsCreating(false)
    }
  }

  // 打开创建面板时加载现有工作区目录，供「使用现有工作区」选择
  useEffect(() => {
    if (!showCreate) return
    let cancelled = false
    window.electronAPI.listAgentWorkspaces()
      .then((list) => { if (!cancelled) setWorkspaceOptions(list) })
      .catch(() => { if (!cancelled) setWorkspaceOptions([]) })
    return () => { cancelled = true }
  }, [showCreate])

  const handleDelete = async (id: string) => {
    if (!confirm('确定删除此项目？项目内所有任务将被一并删除。')) return
    try {
      if (await callProjectAPI<boolean>('deleteProject', id)) onProjectsChange(current => current.filter(item => item.id !== id))
    } catch (err) {
      console.error('删除项目失败:', err)
      alert('删除项目失败: ' + (err instanceof Error ? err.message : String(err)))
    }
  }

  const handleArchiveToggle = async (project: Project) => {
    try {
      const updated = await callProjectAPI<Project | null>(project.archivedAt ? 'restoreProject' : 'archiveProject', project.id)
      if (updated) onProjectsChange(current => current.map(item => item.id === updated.id ? updated : item))
    } catch (error) {
      alert(`项目${project.archivedAt ? '恢复' : '归档'}失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  return (
    <div className="relative mx-auto w-full max-w-[105rem] space-y-4">
      {!showCreate && <button type="button" onClick={() => setShowCreate(true)}
        disabled={isLoading} className="absolute right-0 top-0 rounded-md bg-primary px-3 py-1.5 text-xs text-primary-foreground hover:bg-primary/90 disabled:opacity-50">
        + 新建项目
      </button>}

      {workspaceRecovery && <details className="rounded-lg bg-muted/50 p-3 text-sm" open>
        <summary className="cursor-pointer font-medium">项目已创建，请补绑工作空间</summary>
        <p role="status" className="my-2 text-xs text-muted-foreground">{workspaceRecovery.reason}</p>
        <ProjectWorkspacesPanel key={workspaceRecovery.projectId} projectId={workspaceRecovery.projectId} />
      </details>}
      {showCreate && (
        <fieldset disabled={isCreating} className="min-w-0 p-4 bg-card rounded-lg border space-y-3">
          <h3 className="text-sm font-medium">新建项目</h3>
          <input
            type="text"
            placeholder="项目名称"
            value={newTitle}
            onChange={(e) => setNewTitle(e.target.value)}
            className="w-full px-3 py-2 text-sm border rounded-md bg-background"
          />
          <textarea
            placeholder="项目描述（可选）"
            value={newDesc}
            onChange={(e) => setNewDesc(e.target.value)}
            className="w-full px-3 py-2 text-sm border rounded-md bg-background resize-none h-20"
          />
          <fieldset className="space-y-2 rounded-md border p-3">
            <legend className="px-1 text-sm font-medium">项目工作空间</legend>
            <label className="flex items-start gap-2 text-sm">
              <input type="radio" name="project-workspace-mode" className="mt-1" checked={workspaceMode === 'new'} onChange={() => setWorkspaceMode('new')} />
              <span><span className="font-medium">创建新的 Owner 专用工作区</span>
                <span className="mt-0.5 block text-xs text-muted-foreground">带本地 Git 目录，支持 Owner 写入代码与运行核验；创建项目后自动绑定。</span></span>
            </label>
            <label className="flex items-start gap-2 text-sm">
              <input type="radio" name="project-workspace-mode" className="mt-1" checked={workspaceMode === 'existing'} onChange={() => setWorkspaceMode('existing')} />
              <span><span className="font-medium">使用现有工作区</span>
                <span className="mt-0.5 block text-xs text-muted-foreground">绑定一个已创建的工作区；本地项目目录支持代码写入，纯托管工作区只能做文本交付。</span></span>
            </label>
            {workspaceMode === 'existing' && (
              <select
                value={existingWorkspaceId}
                onChange={(e) => setExistingWorkspaceId(e.target.value)}
                className="w-full rounded-md border bg-background px-3 py-2 text-sm"
              >
                <option value="">选择工作区…</option>
                {workspaceOptions.map((workspace) => (
                  <option key={workspace.id} value={workspace.id}>
                    {workspace.name}{workspace.rootPath ? '（本地项目）' : '（托管）'}
                  </option>
                ))}
              </select>
            )}
            <p className="text-xs text-muted-foreground">每个项目需要一个工作空间作为执行与资料环境；创建后可在项目「工作区」页签调整绑定。</p>
          </fieldset>
          <div className="flex gap-2">
            <button
              onClick={handleCreate}
              disabled={workspaceMode === 'existing' && !existingWorkspaceId}
              className="px-3 py-1.5 text-sm bg-primary text-primary-foreground rounded-md disabled:opacity-50"
            >
              {isCreating ? '正在创建…' : '创建'}
            </button>
            <button
              onClick={() => setShowCreate(false)}
              className="px-3 py-1.5 text-sm border rounded-md"
            >
              取消
            </button>
          </div>
        </fieldset>
      )}

      <OwnerProjectWorkbench rows={rows} isLoading={isLoading} onOpen={open} renderProjects={(visible, layout, sortable) => {
        const rowProps = (row: ProjectViewModel) => ({
          row, layout, onOpen: open,
          onDelete: () => { void handleDelete(row.project.id) },
          onArchive: () => { void handleArchiveToggle(row.project) },
        })
        const grid = layout === 'card' ? 'grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3' : 'rounded-xl bg-card shadow-sm ring-1 ring-border/60'
        if (!sortable) return <div className={grid}>{visible.map(row => <WorkbenchProjectRow key={row.project.id} {...rowProps(row)} />)}</div>
        return <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={event => void handleDragEnd(event)}>
          <SortableContext items={visible.map(row => row.project.id)} strategy={rectSortingStrategy}>
            <div className={grid}>{visible.map(row => <SortableWorkbenchRow key={row.project.id} {...rowProps(row)} />)}</div>
          </SortableContext>
        </DndContext>
      }} />
    </div>
  )
}

function SortableWorkbenchRow(props: React.ComponentProps<typeof WorkbenchProjectRow>): React.ReactElement {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: props.row.project.id })
  return <div ref={setNodeRef} style={{ transform: CSS.Translate.toString(transform), transition, opacity: isDragging ? 0.4 : 1 }}>
    <WorkbenchProjectRow {...props} drag={{ ...attributes, ...listeners }} />
  </div>
}

// ===== 高层项目风险徽标（项目/看板 tab 共用） =====

interface ProjectAlertLite {
  type: string
  severity: 'warning' | 'critical'
}

/** 从告警聚合出 high-level 风险概览：等级 + 关键计数 */
function summarizeProjectRisk(alerts: ProjectAlertLite[]): {
  level: 'none' | 'warning' | 'critical'
  criticalCount: number
  warningCount: number
  overdueCount: number
} {
  const criticalCount = alerts.filter((a) => a.severity === 'critical').length
  const warningCount = alerts.filter((a) => a.severity === 'warning').length
  const overdueCount = alerts.filter((a) => a.type === 'overdue').length
  const level = criticalCount > 0 ? 'critical' : warningCount > 0 ? 'warning' : 'none'
  return { level, criticalCount, warningCount, overdueCount }
}

/** 项目卡片上的单行风险徽标：无风险显示绿色「风险正常」，有风险显示红/橙计数 */
function ProjectRiskBadge({ projectId, className = '' }: { projectId: string; className?: string }): React.ReactElement {
  const [alerts, setAlerts] = useState<ProjectAlertLite[]>([])

  useEffect(() => {
    callProjectAPI<ProjectAlertLite[]>('listProjectAlerts', projectId)
      .then(setAlerts)
      .catch(() => setAlerts([]))
  }, [projectId])

  const { level, criticalCount, warningCount, overdueCount } = summarizeProjectRisk(alerts)

  if (level === 'none') {
    return (
      <div className={`flex items-center gap-1.5 text-xs text-green-700 bg-green-50 rounded px-2 py-1 w-fit ${className}`}>
        <span className="inline-block h-1.5 w-1.5 rounded-full bg-green-500" />
        风险正常
      </div>
    )
  }
  const isCritical = level === 'critical'
  return (
    <div className={`flex items-center gap-3 text-xs rounded px-2 py-1 w-fit ${isCritical ? 'text-red-700 bg-red-50' : 'text-amber-700 bg-amber-50'} ${className}`}>
      <span className="flex items-center gap-1.5 font-medium">
        <span className={`inline-block h-1.5 w-1.5 rounded-full ${isCritical ? 'bg-red-500' : 'bg-amber-500'}`} />
        {isCritical ? '关键风险' : '风险关注'}
      </span>
      {criticalCount > 0 && <span>关键告警 {criticalCount}</span>}
      {warningCount - criticalCount > 0 && <span>警告 {warningCount - criticalCount}</span>}
      {overdueCount > 0 && <span>逾期 {overdueCount}</span>}
    </div>
  )
}

// ===== 项目详情 =====

function ProjectDetail({
  project,
  onBack,
  onRefresh,
  workbenchRow,
  requestedTab,
  publication,
  onWorkbenchDecision,
}: {
  project: Project
  onBack: () => void
  onRefresh: () => void
  workbenchRow?: ProjectViewModel
  requestedTab: WorkbenchTab
  publication?: OwnerWorkbenchDecision['publication']
  onWorkbenchDecision: (decision: OwnerWorkbenchDecision) => void
}): React.ReactElement {
  const [detailTab, setDetailTab] = useState<'pilot' | 'tasks' | 'notes' | 'board' | 'gantt' | 'dependencies' | 'activity' | 'risk' | 'brief' | 'chain' | 'knowledge' | 'workspaces' | 'aicost' | 'web-watch' | 'owner-sources'>('pilot')
  const visitedDetailTabs = React.useRef(new Set<string>())
  visitedDetailTabs.current.add(detailTab)
  const primaryTabAtom = useMemo(() => atom<WorkbenchTab>(requestedTab), [project.id, requestedTab])
  const enterStudio = useSetAtom(enterStudioAtom)
  const [primaryTab, setPrimaryTab] = useAtom(primaryTabAtom)
  const visitStateAtom = useMemo(() => atom<{ visit?: import('@gravitas/shared').OwnerWorkbenchSnapshot['visit']; error?: string }>({}), [project.id])
  const [visitState, setVisitState] = useAtom(visitStateAtom)
  const visitRequest = React.useRef<ReturnType<typeof window.electronAPI.paa.project.getOwnerWorkbench> | null>(null)
  useEffect(() => {
    const getWorkbench = window.electronAPI?.paa?.project?.getOwnerWorkbench
    if (primaryTab !== 'todos' || !getWorkbench) return
    let active = true
    visitRequest.current ??= getWorkbench({ projectId: project.id, visit: true })
    void visitRequest.current.then(result => {
      if (active) setVisitState(result.ok ? { visit: result.value.visit } : { error: result.error.message })
    }).catch(() => { if (active) setVisitState({ error: '无法读取项目变化摘要' }) })
    return () => { active = false }
  }, [primaryTab, project.id, setVisitState])
  // 详情区随一级页签直接展示；首次打开后保持挂载，避免看板与表单状态丢失。
  const detailsActive = primaryTab === 'pilot'
  const [detailsHost, setDetailsHost] = useState<HTMLDivElement | null>(null)
  const [detailsWasOpened, setDetailsWasOpened] = useState(requestedTab === 'pilot')
  const showOwner = useCallback(() => { setPrimaryTab('owner') }, [setPrimaryTab])
  const showDeliveries = useCallback(() => { setPrimaryTab('chain') }, [setPrimaryTab])
  const [ownerNavigation, navigateToOwner] = useAtom(ownerConversationNavigationAtom)
  const ownerTaskId = ownerNavigation?.projectId === project.id ? ownerNavigation.taskId : undefined
  useEffect(() => {
    if (ownerNavigation?.projectId === project.id && requestedTab !== 'chain') {
      showOwner()
      setDetailTab(ownerNavigation.taskId ? 'tasks' : 'pilot')
    }
  }, [ownerNavigation, project.id, requestedTab, showOwner])
  const [pilotTaskFocus, setPilotTaskFocus] = useState<{ taskId: string; subTaskId?: string } | null>(null)
  // R-P1-01：项目概览无任务/顶部 CTA 打开统一创建入口
  const [showOverviewCreate, setShowOverviewCreate] = useState(false)
  useEffect(() => { if (detailTab !== 'tasks') setPilotTaskFocus(null) }, [detailTab])
  const [isEditingProject, setIsEditingProject] = useState(false)
  const [editTitle, setEditTitle] = useState(project.title)
  const [editDesc, setEditDesc] = useState(project.description)
  const [tasks, setTasks] = useState<Task[]>([])
  const [taskStatuses, setTaskStatuses] = useState<ProjectTaskStatus[]>([])
  const [notes, setNotes] = useState<MeetingNote[]>([])
  const [pollingStatus, setPollingStatus] = useState<Record<string, boolean>>({})
  const [isPollingLoading, setIsPollingLoading] = useState<Record<string, boolean>>({})
  const [riskReport, setRiskReport] = useState<{
    overallRiskLevel: string
    summary: string
    highRiskTasks: string[]
    suggestions: string[]
    progress: string
  } | null>(null)
  const [isGeneratingReport, setIsGeneratingReport] = useState(false)
  const [todoRetries, setTodoRetries] = useState<TodoRetryEvent[]>([])
  const [retryingEventIds, setRetryingEventIds] = useState<Set<string>>(new Set())
  const [dependencies, setDependencies] = useState<TaskDependency[]>([])
  const [blockers, setBlockers] = useState<TaskBlocker[]>([])
  const [dependencyTasks, setDependencyTasks] = useState<Task[]>([])
  const [projectAlerts, setProjectAlerts] = useState<ProjectAlert[]>([])
  const [activities, setActivities] = useState<ProjectActivity[]>([])
  const [summary, setSummary] = useState<ProjectSummary | null>(null)
  const [isGeneratingSummary, setIsGeneratingSummary] = useState(false)
  const [isSendingSummary, setIsSendingSummary] = useState(false)
  const [isSendingFeishuSummary, setIsSendingFeishuSummary] = useState(false)

  const refresh = useMemo(() => new ProjectRefresh(), [project.id])
  const [unavailable, setUnavailable] = useState<string[]>([])
  useEffect(() => () => refresh.clear(), [refresh])
  const report = useCallback((source: string, failed: boolean) => {
    setUnavailable(prev => failed === prev.includes(source) ? prev :
      failed ? [...prev, source] : prev.filter(item => item !== source))
  }, [])
  const readTasks = useCallback(() => refresh.read('任务',
    () => callProjectAPI<Task[]>('listTasks', project.id, { includeSubTasks: true, includeDrafts: true }),
    all => {
      setTasks(tasksForProject(project.id, all))
      setDependencyTasks(all)
    }, report), [refresh, project.id, report])

  const loadData = useCallback(async () => {
    const read = <T,>(source: string, method: string, apply: (rows: T[]) => void) =>
      refresh.read(source, () => callProjectAPI<T[]>(method, project.id), apply, report)
    await Promise.all([
      readTasks(),
      read<MeetingNote>('会议纪要', 'listMeetingNotes', setNotes),
      read<TodoRetryEvent>('待办重试', 'listDingTalkTodoRetries', setTodoRetries),
      read<TaskDependency>('依赖', 'listTaskDependencies', setDependencies),
      read<TaskBlocker>('阻塞', 'listTaskBlockers', setBlockers),
      read<ProjectAlert>('提醒', 'listProjectAlerts', setProjectAlerts),
      read<ProjectActivity>('动态', 'listProjectActivities', setActivities),
      read<ProjectTaskStatus>('任务状态', 'listTaskStatuses', setTaskStatuses),
    ])
  }, [project.id, refresh, report, readTasks])

  const applyTasksChange = useCallback((next: Task[]) => {
    setTasks(next)
    setDependencyTasks(current => mergeTaskSnapshot(current, next, task => Boolean(task.parentId) || task.status === 'draft'))
    void readTasks()
  }, [readTasks])

  const ownerTasksRefreshed = useAtomValue(ownerTaskListRefreshSignalAtom)
  React.useEffect(() => {
    if (detailsActive && ownerTasksRefreshed?.projectId === project.id) void loadData()
  }, [detailsActive, ownerTasksRefreshed, project.id, loadData])

  // PH2-③：AI 员工执行/活动变化时自动刷新项目数据（修复“已完成但显示进行中”)
  React.useEffect(() => {
    if (!detailsActive) return
    const off = window.electronAPI?.paa?.project?.onProjectActivityChanged?.((payload) => {
      if (!payload?.projectId || payload.projectId === project.id) {
        void loadData()
      }
    })
    // 兜底轮询：即使 activity 推送被错过/mount 在别的视图，也让看板/任务列表随后台真实状态收敛
    const timer = window.setInterval(() => {
      void loadData()
    }, 5 * 60 * 1000)
    return () => {
      off?.()
      window.clearInterval(timer)
    }
  }, [detailsActive, loadData, project.id])

  // 外部轮询状态变化 → 刷新（变化由全局 ProjectPollListenersInitializer 写入 atom，此处只消费本项目）
  const pollChanged = useAtomValue(pollStatusChangedAtom)
  const lastPollAtRef = React.useRef(0)
  React.useEffect(() => {
    if (!detailsActive || !pollChanged || pollChanged.at === lastPollAtRef.current) return
    lastPollAtRef.current = pollChanged.at
    if (pollChanged.projectId === project.id) {
      void loadData()
    }
  }, [detailsActive, pollChanged, project.id, loadData])

  const handleSaveProject = async () => {
    if (!editTitle.trim()) return
    try {
      await callProjectAPI<Project>('updateProject', project.id, {
        title: editTitle,
        description: editDesc,
      })
      setIsEditingProject(false)
      onRefresh()
    } catch (err) {
      console.error('保存项目失败:', err)
      alert('保存失败')
    }
  }

  const handleCreateTemplate = async () => {
    const name = prompt('模板名称', `${project.title} 模板`)
    if (!name?.trim()) return
    try {
      await callProjectAPI('createProjectTemplate', project.id, name.trim(), project.description)
      alert('项目模板已保存，可在项目管理设置中应用。')
    } catch (error) {
      alert('保存模板失败: ' + (error instanceof Error ? error.message : String(error)))
    }
  }

  const handleGenerateSummary = async () => {
    setIsGeneratingSummary(true)
    try {
      setSummary(await callProjectAPI<ProjectSummary>('generateProjectSummary', project.id))
    } catch (error) {
      alert('生成项目摘要失败: ' + (error instanceof Error ? error.message : String(error)))
    } finally {
      setIsGeneratingSummary(false)
    }
  }

  const handleSendSummaryToDingTalk = async () => {
    if (!confirm('确认将当前项目摘要发送到已配置的钉钉机器人？')) return
    setIsSendingSummary(true)
    try {
      const sent = await callProjectAPI<ProjectSummary>('sendProjectSummaryToDingTalk', project.id)
      setSummary(sent)
      alert('项目摘要已发送到钉钉')
    } catch (error) {
      alert('发送失败: ' + (error instanceof Error ? error.message : String(error)))
    } finally {
      setIsSendingSummary(false)
    }
  }

  const handleSendSummaryToFeishu = async () => {
    const chatId = prompt('输入已在飞书设置中绑定的 chatId')
    if (!chatId?.trim()) return
    setIsSendingFeishuSummary(true)
    try {
      const sent = await callProjectAPI<ProjectSummary>('sendProjectSummaryToFeishu', project.id, chatId.trim())
      setSummary(sent)
      alert('项目摘要已发送到飞书')
    } catch (error) {
      alert('发送失败: ' + (error instanceof Error ? error.message : String(error)))
    } finally {
      setIsSendingFeishuSummary(false)
    }
  }

  useEffect(() => {
    if (detailsActive) void loadData()
  }, [detailsActive, loadData])

  const handleStartPolling = async (platform: 'feishu' | 'dingtalk') => {
    const key = `${platform}`
    setIsPollingLoading((prev) => ({ ...prev, [key]: true }))
    try {
      await callProjectAPI('startPolling', project.id, platform, 30000)
      setPollingStatus((prev) => ({ ...prev, [key]: true }))
    } catch (err) {
      console.error(`启动 ${platform} 轮询失败:`, err)
      alert(`启动轮询失败: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setIsPollingLoading((prev) => ({ ...prev, [key]: false }))
    }
  }

  const handleStopPolling = async (platform: 'feishu' | 'dingtalk') => {
    const key = `${platform}`
    setIsPollingLoading((prev) => ({ ...prev, [key]: true }))
    try {
      await callProjectAPI('stopPolling', project.id, platform)
      setPollingStatus((prev) => ({ ...prev, [key]: false }))
    } catch (err) {
      console.error(`停止 ${platform} 轮询失败:`, err)
    } finally {
      setIsPollingLoading((prev) => ({ ...prev, [key]: false }))
    }
  }

  const handleGenerateRiskReport = async () => {
    setIsGeneratingReport(true)
    try {
      const report = await callProjectAPI<{
        overallRiskLevel: string
        summary: string
        highRiskTasks: string[]
        suggestions: string[]
        progress: string
      }>('generateRiskReport', project.id)
      setRiskReport(report)
      setDetailTab('risk')
      setPrimaryTab('pilot')
    } catch (err) {
      console.error('生成风险报告失败:', err)
      alert('生成风险报告失败: ' + (err instanceof Error ? err.message : String(err)))
    } finally {
      setIsGeneratingReport(false)
    }
  }

  /** 将 outbox 事件类型映射为人类可读标签（区分平台与动作） */
  const outboxEventLabel = (eventType: string): string => {
    const map: Record<string, string> = {
      'dingtalk.create_todo': '钉钉 · 创建 Todo',
      'dingtalk.update_todo_status': '钉钉 · 更新 Todo 状态',
      'feishu.create_todo': '飞书 · 创建 Todo',
      'feishu.update_todo_status': '飞书 · 更新 Todo 状态',
      'agent.dispatch': 'AI 员工 · 派发执行',
    }
    return map[eventType] ?? eventType
  }

  const handleRetryTodo = async (eventId: string) => {
    setRetryingEventIds((previous) => new Set(previous).add(eventId))
    try {
      const success = await callProjectAPI<boolean>('retryDingTalkTodo', eventId)
      if (!success) throw new Error('外部平台待办重试未成功')
      await loadData()
    } catch (err) {
      alert('重试失败: ' + (err instanceof Error ? err.message : String(err)))
    } finally {
      setRetryingEventIds((previous) => {
        const next = new Set(previous)
        next.delete(eventId)
        return next
      })
    }
  }

  // PH2 修复：任务/实体已不存在时，丢弃这条卡死的重试（而非无限"任务不存在"）
  const handleDismissRetryTodo = async (eventId: string): Promise<void> => {
    if (!confirm('确定丢弃这条待重试同步？任务或实体已不存在时会卡死在这里。')) return
    try {
      await callProjectAPI<boolean>('dismissRetryTodo', eventId)
      await loadData()
    } catch (err) {
      alert('操作失败: ' + (err instanceof Error ? err.message : String(err)))
    }
  }

  const hasExternalCompletedTasks = tasks.some(
    (t) =>
      t.status !== 'completed' &&
      (t.externalSync?.feishu?.status === 'completed' || t.externalSync?.dingtalk?.status === 'completed')
  )

  const riskLevelColor = (level: string): string => {
    const map: { low: string; medium: string; high: string; critical: string } = {
      low: 'bg-gray-100 text-gray-700',
      medium: 'bg-yellow-100 text-yellow-700',
      high: 'bg-orange-100 text-orange-700',
      critical: 'bg-red-100 text-red-700',
    }
    const key = level as keyof typeof map
    return map[key] ?? map.medium
  }

  const riskLevelLabel = (level: string): string => {
    const map: { low: string; medium: string; high: string; critical: string } = {
      low: '低风险',
      medium: '中风险',
      high: '高风险',
      critical: '严重风险',
    }
    const key = level as keyof typeof map
    return map[key] ?? '未知'
  }

  const preview = primaryTab === 'todos' || primaryTab === 'runs' || primaryTab === 'changes' ? primaryTab : undefined
  const switchTab = (tab: WorkbenchTab) => {
    if (tab === 'pilot') setDetailsWasOpened(true)
    setPrimaryTab(tab)
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <header className="flex items-center gap-4 border-b py-3 pl-5 pr-12">
        <button type="button" onClick={onBack} className="titlebar-no-drag text-sm text-muted-foreground hover:text-foreground">← 返回</button>
        <h2 className="min-w-0 flex-1 truncate text-lg font-semibold">{project.title}</h2>
        {!project.archivedAt && <button type="button" className="rounded-lg bg-primary/10 px-3 py-1.5 text-xs font-medium text-primary hover:bg-primary/15"
          onClick={() => enterStudio(project.id)}>打开项目工作台</button>}
        {project.archivedAt && <span className="rounded bg-muted px-2 py-1 text-xs text-muted-foreground">已归档</span>}
      </header>
      <nav role="tablist" aria-label="项目导航" className="flex shrink-0 flex-wrap gap-x-4 border-b border-border/60 px-5 text-sm">
        {([{ key: 'todos', label: '项目待办' }, { key: 'runs', label: '执行记录' }, { key: 'changes', label: '方案变化' }, { key: 'owner', label: 'Owner 对话' }, { key: 'chain', label: '交付物' }, { key: 'pilot', label: '更多' }] as const).map(item =>
          <button role="tab" aria-selected={primaryTab === item.key} key={item.key} type="button" className="border-b-2 border-transparent py-2.5 text-muted-foreground hover:text-foreground aria-selected:border-primary aria-selected:font-medium aria-selected:text-foreground" onClick={() => switchTab(item.key)}>{item.label}</button>)}
      </nav>
      <main className="min-h-0 flex-1 overflow-auto px-4 py-4 md:px-5">
        <div className="mx-auto w-full max-w-7xl">
          {preview && <OwnerWorkbenchProjectDetails row={workbenchRow} tab={preview} visit={visitState.visit} visitError={visitState.error}
            onRuns={() => switchTab('runs')} onChanges={() => switchTab('changes')} onDecision={decision => {
            switchTab(decision.destination === 'deliveries' ? 'chain' : 'owner')
            onWorkbenchDecision(decision)
          }} onTask={(taskId, executionParentId) => {
            setPilotTaskFocus(executionParentId ? { taskId: executionParentId, subTaskId: taskId } : { taskId })
            setDetailTab('tasks')
            switchTab('pilot')
          }} />}
          {primaryTab === 'chain' && publication && <div className="mb-4"><OwnerPublicationPanel projectId={project.id} reference={publication.reference} initialDestination={publication.destinationId} initiallyOpen /></div>}
          {!preview && primaryTab !== 'pilot' && ownerTaskId && <button type="button" className="px-4 py-2 text-sm text-primary underline" onClick={() => { navigateToOwner(null); showOwner() }}>返回项目 Owner</button>}
          {!preview && <ProjectOwnerHome projectId={project.id} taskId={ownerTaskId} showProjectDetails={primaryTab !== 'owner'} projectDetailsKind={primaryTab === 'chain' || primaryTab === 'pilot' ? primaryTab : undefined} onProjectDetailsHost={setDetailsHost} onShowOwner={showOwner} onShowDeliveries={showDeliveries} />}
          <ProjectDetailsPlacement key={project.id} target={detailsHost} visible={detailsActive}>{detailsWasOpened && <div hidden={!detailsActive} className="mt-6 rounded-xl bg-card p-4 shadow-sm">
      {unavailable.length > 0 && <div role="status" className="px-3 py-2 text-sm text-muted-foreground">
        {unavailable.join('、')}暂时无法刷新，已保留可用记录。
        <button className="ml-2 underline" onClick={() => void loadData()}>重试</button>
      </div>}
      {/* 项目操作栏 */}
      <div className="flex flex-wrap items-start justify-between gap-3 px-3 py-3">
        <div className="flex-1">
          {isEditingProject ? (
            <div className="space-y-2">
              <input
                type="text"
                value={editTitle}
                onChange={(e) => setEditTitle(e.target.value)}
                className="w-full px-2 py-1 text-sm border rounded-md bg-background"
                placeholder="项目名称"
              />
              <input
                type="text"
                value={editDesc}
                onChange={(e) => setEditDesc(e.target.value)}
                className="w-full px-2 py-1 text-sm border rounded-md bg-background"
                placeholder="项目描述"
              />
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">{project.description}</p>
          )}
        </div>
        <details className="rounded-lg bg-muted/40 px-3 py-2 text-sm">
          <summary className="cursor-pointer font-medium">项目操作</summary>
          <div className="mt-3 flex flex-wrap items-center gap-2">
          <button onClick={() => void handleCreateTemplate()} className="text-xs px-3 py-1.5 rounded border hover:bg-muted transition-colors" title="将当前项目结构保存为模板">存为模板</button>
          {/* 编辑项目按钮 */}
          {isEditingProject ? (
            <>
              <button
                onClick={handleSaveProject}
                className="text-xs px-3 py-1.5 rounded bg-primary text-primary-foreground hover:bg-primary/90 transition-colors"
              >
                保存
              </button>
              <button
                onClick={() => {
                  setIsEditingProject(false)
                  setEditTitle(project.title)
                  setEditDesc(project.description)
                }}
                className="text-xs px-3 py-1.5 rounded border hover:bg-muted transition-colors"
              >
                取消
              </button>
            </>
          ) : (
            <button
              onClick={() => setIsEditingProject(true)}
              className="text-xs px-3 py-1.5 rounded border hover:bg-muted transition-colors"
              title="编辑项目"
            >
              编辑
            </button>
          )}
          {/* 外部状态变化提示 */}
          {hasExternalCompletedTasks && (
            <span className="text-xs px-2 py-1 rounded bg-amber-50 text-amber-700" title="有外部 Todo 已完成，但本地任务未标记完成">
              ⚠️ 外部有更新
            </span>
          )}
          {/* 刷新 */}
          <button
            onClick={() => loadData()}
            className="text-xs px-3 py-1.5 rounded border hover:bg-muted transition-colors"
            title="刷新数据"
          >
            刷新
          </button>
          {/* 风险报告按钮 */}
          <button
            onClick={() => void handleGenerateSummary()}
            disabled={isGeneratingSummary}
            className="text-xs px-3 py-1.5 rounded bg-teal-50 text-teal-700 hover:bg-teal-100 transition-colors disabled:opacity-50"
            title="生成可复制的项目摘要"
          >
            {isGeneratingSummary ? '...' : '项目摘要'}
          </button>
          <button
            onClick={handleGenerateRiskReport}
            disabled={isGeneratingReport}
            className="text-xs px-3 py-1.5 rounded bg-purple-50 text-purple-600 hover:bg-purple-100 transition-colors disabled:opacity-50"
            title="生成项目风险报告"
          >
            {isGeneratingReport ? '...' : '📊 风险报告'}
          </button>
          {/* 轮询控制 */}
          {(['feishu', 'dingtalk'] as const).map((platform) => {
            const key = `${platform}`
            const isRunning = pollingStatus[key]
            const isLoading = isPollingLoading[key]
            return (
              <button
                key={platform}
                onClick={() => (isRunning ? handleStopPolling(platform) : handleStartPolling(platform))}
                disabled={isLoading}
                className={`text-xs px-3 py-1.5 rounded transition-colors disabled:opacity-50 ${
                  isRunning
                    ? 'bg-red-50 text-red-600 hover:bg-red-100'
                    : platform === 'feishu'
                    ? 'bg-blue-50 text-blue-600 hover:bg-blue-100'
                    : 'bg-orange-50 text-orange-600 hover:bg-orange-100'
                }`}
                title={isRunning ? `停止 ${platform === 'feishu' ? '飞书' : '钉钉'} 轮询` : `启动 ${platform === 'feishu' ? '飞书' : '钉钉'} 轮询`}
              >
                {isLoading ? '...' : isRunning ? `停止${platform === 'feishu' ? '飞书' : '钉钉'}` : `${platform === 'feishu' ? '飞书' : '钉钉'}轮询`}
              </button>
            )
          })}
          </div>
        </details>
      </div>

      {/* 任务、资料和交付治理集中在更多视图。 */}
      {primaryTab === 'pilot' && <div className="flex flex-wrap gap-1 px-3 pt-2 border-b" aria-label="项目详情分类">
        {([
          { key: 'pilot', label: '概览' },
          { key: 'tasks', label: '任务' },
          { key: 'knowledge', label: '资料' },
          { key: 'chain', label: '交付治理' },
          { key: 'web-watch', label: '外网扫描' },
          { key: 'owner-sources', label: 'Owner 来源' },
          { key: 'workspaces', label: '工作空间' },
          { key: 'notes', label: '会议纪要' },
          { key: 'board', label: '看板' },
          { key: 'gantt', label: '甘特' },
          { key: 'dependencies', label: `依赖${blockers.length > 0 ? ` · ${blockers.length} 阻塞` : ''}` },
          { key: 'activity', label: '活动' },
          { key: 'risk', label: '风险报告' },
          { key: 'aicost', label: 'AI 成本' },
        ] as const).map((tab) => (
          <button
            key={tab.key}
            onClick={() => setDetailTab(tab.key)}
            className={`px-3 py-2 text-sm font-medium border-b-2 transition-colors ${
              detailTab === tab.key
                ? 'border-primary text-primary'
                : 'border-transparent text-muted-foreground hover:text-foreground'
            }`}
          >
            {tab.label}
            {tab.key === 'risk' && riskReport && (
              <span className={`ml-1.5 inline-block w-2 h-2 rounded-full ${
                riskReport.overallRiskLevel === 'low' ? 'bg-green-500' :
                riskReport.overallRiskLevel === 'medium' ? 'bg-yellow-500' :
                riskReport.overallRiskLevel === 'high' ? 'bg-orange-500' : 'bg-red-500'
              }`} />
            )}
          </button>
        ))}
      </div>}

      {todoRetries.length > 0 && (
        <div className="mx-6 mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
          <div className="mb-2 font-medium">外部平台 Todo 有 {todoRetries.length} 条待重试同步</div>
          <div className="space-y-1">
            {todoRetries.map((event) => (
              <div key={event.id} className="flex items-center gap-2 text-xs">
                <span className="flex-1">{event.entityType === 'task' ? 'Task' : 'subTask'} #{event.entityId} · {outboxEventLabel(event.eventType)} · 已尝试 {event.retryCount} 次{event.errorMessage ? ` · ${event.errorMessage}` : ''}</span>
                <button
                  onClick={() => void handleRetryTodo(event.id)}
                  disabled={retryingEventIds.has(event.id)}
                  className="rounded bg-amber-600 px-2 py-1 text-white disabled:opacity-50"
                >{retryingEventIds.has(event.id) ? '重试中...' : '重试'}</button>
                <button
                  onClick={() => void handleDismissRetryTodo(event.id)}
                  className="rounded bg-gray-300 px-2 py-1 text-gray-700 hover:bg-gray-400"
                >关闭</button>
              </div>
            ))}
          </div>
        </div>
      )}

      {projectAlerts.length > 0 && (
        <div className="mx-6 mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
          <div className="mb-2 font-medium">项目告警（{projectAlerts.length}）</div>
          <div className="space-y-1">
            {projectAlerts.slice(0, 5).map((alert) => <div key={alert.id} className="text-xs"><span className={alert.severity === 'critical' ? 'font-semibold text-red-700' : 'font-medium'}>{alert.title}</span> · {alert.description}</div>)}
            {projectAlerts.length > 5 && <div className="text-xs text-muted-foreground">另有 {projectAlerts.length - 5} 条告警，请前往依赖与风险报告查看。</div>}
          </div>
        </div>
      )}

      {summary && (
        <div className="mx-6 mt-3 rounded-lg border bg-card p-3 text-sm">
          <div className="mb-2 flex items-center justify-between"><span className="font-medium">项目摘要</span><div className="flex gap-2"><button onClick={() => void navigator.clipboard?.writeText(summary.markdown)} className="rounded border px-2 py-1 text-xs">复制 Markdown</button><button onClick={() => void handleSendSummaryToFeishu()} disabled={isSendingFeishuSummary} className="rounded bg-blue-600 px-2 py-1 text-xs text-white disabled:opacity-50">{isSendingFeishuSummary ? '发送中...' : '发飞书'}</button><button onClick={() => void handleSendSummaryToDingTalk()} disabled={isSendingSummary} className="rounded bg-orange-600 px-2 py-1 text-xs text-white disabled:opacity-50">{isSendingSummary ? '发送中...' : '发钉钉'}</button></div></div>
          <pre className="max-h-56 overflow-auto whitespace-pre-wrap text-xs text-muted-foreground">{summary.markdown}</pre>
        </div>
      )}

      {/* 详情内容 */}
      <div className="flex-1 overflow-auto p-6">
        {detailTab === 'pilot' && <ProjectPilotOverview projectId={project.id} refreshKey={pollChanged} onCreateTask={() => setShowOverviewCreate(true)} onOpenSource={(intent, task) => {
          if (intent.sourceType === 'approval') return
          if (intent.sourceType === 'task') {
            setPilotTaskFocus({
              taskId: task?.rootTaskId ?? intent.sourceId,
              subTaskId: task?.parentTaskId === task?.rootTaskId ? intent.sourceId : undefined,
            })
            setDetailTab('tasks')
          } else {
            setDetailTab('chain')
          }
        }} />}
        {detailTab === 'owner-sources' && <OwnerExternalSourcesPanel key={project.id} projectId={project.id} />}
        {detailTab === 'web-watch' && <ProjectWebWatchPanel key={project.id} projectId={project.id} projectTitle={project.title} projectDescription={project.description} />}
        {visitedDetailTabs.current.has('chain') && <div hidden={detailTab !== 'chain'}><ProjectChainPanel key={project.id} projectId={project.id} tasks={dependencyTasks} dependencies={dependencies} blockers={blockers} refreshTasks={loadData} /></div>}
        <CreateProjectTaskDialog
          open={showOverviewCreate}
          onClose={() => setShowOverviewCreate(false)}
          projectId={project.id}
          onCreated={() => { setShowOverviewCreate(false); void loadData() }}
        />
        {detailTab === 'knowledge' && <ProjectKnowledgePanel key={project.id} projectId={project.id} />}
        {detailTab === 'workspaces' && <ProjectWorkspacesPanel key={project.id} projectId={project.id} />}
        {visitedDetailTabs.current.has('tasks') && <div hidden={detailTab !== 'tasks'}>
          <TaskList
            projectId={project.id}
            tasks={tasks}
            statuses={taskStatuses}
            onTasksChange={applyTasksChange}
            onReviewChanged={loadData}
            focusTaskId={pilotTaskFocus?.taskId}
            focusSubTaskId={pilotTaskFocus?.subTaskId}
          />
        </div>}
        {detailTab === 'notes' && (
          <MeetingNotesPanel
            projectId={project.id}
            notes={notes}
            onNotesChange={setNotes}
            onTasksChange={() => { void loadData() }}
          />
        )}
        {detailTab === 'board' && (
          <KanbanBoardContainer revision={dependencyTasks} projectId={project.id} onDataChanged={loadData} />
        )}
        {detailTab === 'gantt' && (
          <GanttView tasks={dependencyTasks} statuses={taskStatuses} dependencies={dependencies} blockers={blockers} />
        )}
        {detailTab === 'dependencies' && (
          <DependencyPanel
            tasks={dependencyTasks}
            dependencies={dependencies}
            blockers={blockers}
            onChanged={() => void loadData()}
          />
        )}
        {detailTab === 'activity' && (
          <ActivityPanel activities={activities} />
        )}
        {detailTab === 'brief' && (
          <BriefPanel projectId={project.id} tasks={tasks} />
        )}
        {detailTab === 'aicost' && (
          <ProjectAiCostPanel projectId={project.id} />
        )}
        {detailTab === 'risk' && (
          <div className="space-y-6">
            {riskReport ? (
              <>
                {/* 风险等级卡片 */}
                <div className={`p-6 rounded-lg border ${riskLevelColor(riskReport.overallRiskLevel)}`}>
                  <div className="flex items-center gap-3">
                    <div className="text-2xl font-bold">
                      {riskLevelLabel(riskReport.overallRiskLevel)}
                    </div>
                    <div className="text-sm opacity-80">
                      {riskReport.progress}
                    </div>
                  </div>
                  <p className="mt-2 text-sm leading-relaxed">{riskReport.summary}</p>
                </div>

                {/* 高风险任务 */}
                {riskReport.highRiskTasks.length > 0 && (
                  <div className="p-4 rounded-lg border bg-card">
                    <h3 className="text-sm font-semibold mb-3">⚠️ 高风险任务</h3>
                    <div className="space-y-2">
                      {riskReport.highRiskTasks.map((task, i) => (
                        <div key={i} className="flex items-start gap-2 text-sm">
                          <span className="text-red-500 mt-0.5">•</span>
                          <span>{task}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* 建议措施 */}
                {riskReport.suggestions.length > 0 && (
                  <div className="p-4 rounded-lg border bg-card">
                    <h3 className="text-sm font-semibold mb-3">💡 建议措施</h3>
                    <div className="space-y-2">
                      {riskReport.suggestions.map((suggestion, i) => (
                        <div key={i} className="flex items-start gap-2 text-sm">
                          <span className="text-blue-500 mt-0.5">{i + 1}.</span>
                          <span className="text-muted-foreground">{suggestion}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </>
            ) : (
              <div className="flex flex-col items-center justify-center h-64 text-muted-foreground">
                <p>暂无风险报告</p>
                <p className="text-sm mt-2">点击上方「📊 风险报告」按钮生成</p>
              </div>
            )}
          </div>
        )}
      </div>
            </div>}</ProjectDetailsPlacement>
        </div>
      </main>
    </div>
  )
}

interface ProjectWebWatchConfigView {
  projectId: string
  enabled: boolean
  topics: string[]
  sources?: WebWatchSource[]
  localTime: string
  lastSuccessAt?: number
}

interface WebObservationQualityView {
  observations: number
  byJudgment: Record<string, number>
  duplicateRate: number | null
  insufficientRate: number | null
  factsTotal: number
  factsWithoutPublishedAt: number
  inferencesTotal: number
  truncatedObservations: number
  feedback: { helpful: number; irrelevant: number; snooze: number }
}

/** 渲染进程侧监控源上限；主进程保存校验为准，这里只做按钮禁用与提示。 */
const MAX_WATCH_SOURCES = 10

/** 监控源编辑器：模板下拉 + 动态参数表单 + 源列表（启停 / 删除）。 */
function WebWatchSourcesEditor({ sources, onChange }: { sources: WebWatchSource[]; onChange: (next: WebWatchSource[]) => void }): React.ReactElement {
  const [templateKey, setTemplateKey] = useState('github/search')
  const [paramText, setParamText] = useState<Record<string, string>>({})
  const template = AGENT_REACH_WATCH_TEMPLATES.find((item) => `${item.channel}/${item.action}` === templateKey) ?? AGENT_REACH_WATCH_TEMPLATES[0]
  if (!template) return <p className="text-sm text-muted-foreground">暂无可用的监控源模板。</p>

  const addSource = () => {
    const params: Record<string, string | number> = {}
    for (const name of template.requiredParams) {
      const value = (paramText[name] ?? '').trim()
      if (!value) return
      params[name] = value
    }
    const limitText = (paramText.limit ?? '').trim()
    if (limitText) {
      const limit = Number(limitText)
      if (Number.isInteger(limit) && limit > 0) params.limit = limit
    }
    const firstValue = template.requiredParams.map((name) => (paramText[name] ?? '').trim()).filter(Boolean)[0]
    onChange([...sources, {
      id: crypto.randomUUID(),
      channel: template.channel,
      action: template.action,
      params,
      label: firstValue ? `${template.label}：${firstValue}` : template.label,
      enabled: true,
      addedAt: Date.now(),
    }])
    setParamText({})
  }

  return (
    <div className="grid gap-2">
      <span className="text-sm">监控源（agent-reach 渠道，最多 {MAX_WATCH_SOURCES} 个）</span>
      {sources.map((source) => (
        <div key={source.id} className="flex items-center gap-2 rounded-md border bg-background px-3 py-2 text-sm">
          <input type="checkbox" checked={source.enabled} onChange={(event) => onChange(sources.map((item) => item.id === source.id ? { ...item, enabled: event.target.checked } : item))} />
          <span className="min-w-0 flex-1 truncate">{source.label}</span>
          <span className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">{source.channel}</span>
          <button type="button" onClick={() => onChange(sources.filter((item) => item.id !== source.id))} className="text-xs text-muted-foreground hover:text-foreground">删除</button>
        </div>
      ))}
      <div className="flex flex-wrap items-center gap-2">
        <select value={templateKey} onChange={(event) => { setTemplateKey(event.target.value); setParamText({}) }} className="rounded-md border bg-background px-2 py-2 text-sm">
          {AGENT_REACH_WATCH_TEMPLATES.map((item) => <option key={`${item.channel}/${item.action}`} value={`${item.channel}/${item.action}`}>{item.label}</option>)}
        </select>
        {template.requiredParams.map((name) => (
          <input key={name} value={paramText[name] ?? ''} onChange={(event) => setParamText({ ...paramText, [name]: event.target.value })} placeholder={AGENT_REACH_PARAM_LABELS[name] ?? name} className="w-44 rounded-md border bg-background px-2 py-2 text-sm" />
        ))}
        {template.optionalParams.map((name) => (
          <input key={name} type="number" min={1} max={50} value={paramText[name] ?? ''} onChange={(event) => setParamText({ ...paramText, [name]: event.target.value })} placeholder={`${AGENT_REACH_PARAM_LABELS[name] ?? name}（可选）`} className="w-28 rounded-md border bg-background px-2 py-2 text-sm" />
        ))}
        <button type="button" onClick={addSource} disabled={sources.length >= MAX_WATCH_SOURCES || template.requiredParams.some((name) => !(paramText[name] ?? '').trim())} className="rounded-md border px-3 py-2 text-sm disabled:opacity-50">添加</button>
      </div>
      <p className="text-xs text-muted-foreground">需要本机已安装 agent-reach CLI；B站 / V2EX / GitHub 渠道免登录。监控源采集不消耗 AI 额度。</p>
    </div>
  )
}

export function ProjectWebWatchPanel({ projectId, projectTitle, projectDescription }: { projectId: string; projectTitle: string; projectDescription: string }): React.ReactElement {
  const [config, setConfig] = useState<ProjectWebWatchConfigView>({ projectId, enabled: false, topics: [], sources: [], localTime: '09:00' })
  const [topicsText, setTopicsText] = useState('')
  const [sources, setSources] = useState<WebWatchSource[]>([])
  const [runs, setRuns] = useState<ProjectWebWatchRunView[]>([])
  const [quality, setQuality] = useState<WebObservationQualityView | null>(null)
  const [saving, setSaving] = useAtom(useMemo(() => atom(false), []))
  const [running, setRunning] = useAtom(useMemo(() => atom(false), []))
  const busy = saving || running
  const [message, setMessage] = useState('')
  const load = useCallback(async (keepDraft = false) => {
    const [saved, history, summary] = await Promise.all([
      callProjectAPI<ProjectWebWatchConfigView>('getWebWatch', projectId),
      callProjectAPI<ProjectWebWatchRunView[]>('listWebWatchRuns', projectId),
      callProjectAPI<WebObservationQualityView>('getWebObservationQuality', projectId, Date.now() - 7 * 24 * 60 * 60 * 1000),
    ])
    if (keepDraft) {
      setConfig(current => ({ ...current, enabled: saved.enabled, lastSuccessAt: saved.lastSuccessAt }))
    } else {
      setConfig(saved)
      setTopicsText(saved.topics.join('\n'))
      setSources(saved.sources ?? [])
    }
    setRuns(history)
    setQuality(summary)
  }, [projectId])
  useEffect(() => { void load().catch((error) => setMessage(error instanceof Error ? error.message : String(error))) }, [load])

  const save = async (enabled = config.enabled) => {
    setSaving(true)
    setMessage('')
    try {
      const next = await callProjectAPI<ProjectWebWatchConfigView>('saveWebWatch', {
        projectId, enabled, topics: topicsText.split('\n').map((item) => item.trim()).filter(Boolean), localTime: config.localTime, sources,
      })
      setConfig(next)
      setSources(next.sources ?? [])
      setMessage('设置已保存')
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)) }
    finally { setSaving(false) }
  }
  const pause = async () => {
    setSaving(true)
    try {
      await callProjectAPI<ProjectWebWatchConfigView>('saveWebWatch', { projectId, pauseOnly: true })
      setConfig(current => ({ ...current, enabled: false }))
      setMessage('已暂停。已发出的请求可能仍会返回，旧结果将被忽略。')
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)) }
    finally { setSaving(false) }
  }
  const runNow = async () => {
    setRunning(true)
    setMessage('正在搜索并分析公开网页…')
    try {
      const run = await callProjectAPI<ProjectWebWatchRunView>('runWebWatch', projectId)
      await load(true)
      setMessage(run.skipReason === 'config_changed' ? '扫描设置已变化，旧结果已忽略'
        : run.status === 'skipped' ? '本轮已跳过，请查看扫描历史' : '扫描完成')
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)) }
    finally { setRunning(false) }
  }

  return <section className="mx-auto max-w-4xl space-y-5">
    <div className="rounded-xl bg-card p-5 shadow-sm">
      <h2 className="text-lg font-semibold">每日公开网络扫描</h2>
      <p className="mt-1 text-sm text-muted-foreground">按主题搜索公开网页，结合项目现状整理变化、影响和建议。每个来源会保留链接；不会自动修改任务或联系他人。</p>
      <div className="mt-4 grid gap-4">
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={config.enabled} onChange={(event) => setConfig({ ...config, enabled: event.target.checked })} />每天自动扫描</label>
        <label className="grid gap-1 text-sm">扫描时间（本地时间）<input type="time" className="w-40 rounded-md border bg-background px-3 py-2" value={config.localTime} onChange={(event) => setConfig({ ...config, localTime: event.target.value })} /></label>
        <label className="grid gap-1 text-sm">扫描主题（每行一个，最多 8 个；配置监控源后可为空）<textarea className="min-h-24 rounded-md border bg-background px-3 py-2" placeholder={`${projectTitle}\n${projectDescription}`} value={topicsText} onChange={(event) => setTopicsText(event.target.value)} /></label>
        <WebWatchSourcesEditor sources={sources} onChange={setSources} />
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <button onClick={() => void save()} disabled={busy} className="rounded-md bg-primary px-3 py-2 text-sm text-primary-foreground disabled:opacity-50">保存设置</button>
        <button onClick={() => void save(true)} disabled={busy} className="rounded-md border px-3 py-2 text-sm disabled:opacity-50">启用每日扫描</button>
        <button onClick={() => void pause()} disabled={saving} className="rounded-md border px-3 py-2 text-sm disabled:opacity-50">暂停扫描</button>
        <button onClick={() => void runNow()} disabled={busy} className="rounded-md border px-3 py-2 text-sm disabled:opacity-50">立即扫描</button>
        {message && <span role="status" className="text-sm text-muted-foreground">{message}</span>}
      </div>
      <p className="mt-3 text-xs text-muted-foreground">主题搜索需要 WebSearch（Tavily 或秘塔）凭据和一个已启用的 AI 渠道；监控源需要本机已安装 agent-reach CLI。应用离线错过计划后，启动时补扫一次，覆盖上次成功扫描至今。</p>
      {config.lastSuccessAt && <p className="mt-2 text-xs text-muted-foreground">上次成功：{new Date(config.lastSuccessAt).toLocaleString()}</p>}
    </div>
    <ProjectWebWatchHistory runs={runs} />
    <div className="rounded-xl bg-card p-5 shadow-sm">
      <h3 className="font-medium">观察质量（近 7 天）</h3>
      <p className="mt-1 text-xs text-muted-foreground">用于观察期评估：判断分布、重复率、证据不足率与发布时间可靠性。比率为空表示还没有观察记录。</p>
      {quality && quality.observations > 0 ? <div className="mt-3 grid gap-2 text-sm sm:grid-cols-2">
        <p>观察条数：{quality.observations}</p>
        <p>值得了解：{quality.byJudgment.attention ?? 0} 次 · 需要决定：{quality.byJudgment.decision_required ?? 0} 次</p>
        <p>重复率：{quality.duplicateRate === null ? '无数据' : `${Math.round(quality.duplicateRate * 100)}%`}</p>
        <p>证据不足率：{quality.insufficientRate === null ? '无数据' : `${Math.round(quality.insufficientRate * 100)}%`}</p>
        <p>事实 {quality.factsTotal} 条，其中发布时间未确认 {quality.factsWithoutPublishedAt} 条</p>
        <p>推断 {quality.inferencesTotal} 条 · 上下文被截断 {quality.truncatedObservations} 次</p>
        <p className="sm:col-span-2">你的反馈：有帮助 {quality.feedback.helpful} · 不相关 {quality.feedback.irrelevant} · 暂不关注 {quality.feedback.snooze}</p>
        <p className="sm:col-span-2 text-xs text-muted-foreground">这些是本地账本的统计，不含遗漏评估与准确性判断；后者需要你对照实际关心的变化来看。</p>
      </div> : <p className="mt-3 text-sm text-muted-foreground">近 7 天还没有观察记录。开启每日扫描或点“立即扫描”后，这里会出现统计。</p>}
    </div>
  </section>
}


function ActivityPanel({ activities }: { activities: ProjectActivity[] }): React.ReactElement {
  if (activities.length === 0) return <div className="rounded-lg border border-dashed p-10 text-center text-sm text-muted-foreground">暂无活动记录。后续的任务创建、状态、负责人、日期和 Todo 同步变化会出现在这里。</div>
  return <div className="space-y-3">{activities.map((activity) => (
    <div key={activity.id} className="flex gap-3 rounded-lg border bg-card p-3">
      <span className={`mt-0.5 rounded px-1.5 py-0.5 text-xs ${activity.entityType === 'task' ? 'bg-blue-100 text-blue-700' : 'bg-emerald-100 text-emerald-700'}`}>{activity.entityType === 'task' ? 'Task' : 'subTask'}</span>
      <div className="min-w-0 flex-1"><p className="text-sm">{activity.summary}</p><p className="mt-1 text-xs text-muted-foreground">{new Date(activity.createdAt).toLocaleString('zh-CN')}{activity.actor ? ` · ${activity.actor}` : ''}</p></div>
    </div>
  ))}</div>
}

/** 项目 AI 成本面板：本项目所有 AI 员工执行的 token/费用聚合（按员工分组 + 超限任务清单） */
function ProjectAiCostPanel({ projectId }: { projectId: string }): React.ReactElement {
  const [cost, setCost] = useState<{
    totalTokens: number
    totalCostUsd: number
    overBudgetTasks: Array<{ taskId: string; title: string; budget: number; used: number }>
    byAgent: Array<{ agentId: string; agentName: string; tokens: number; costUsd: number; taskCount: number }>
  } | null>(null)

  useEffect(() => {
    let cancelled = false
    const load = () => {
      callProjectAPI<{
        totalTokens: number
        totalCostUsd: number
        overBudgetTasks: Array<{ taskId: string; title: string; budget: number; used: number }>
        byAgent: Array<{ agentId: string; agentName: string; tokens: number; costUsd: number; taskCount: number }>
      }>('getProjectAiCost', projectId)
        .then((data) => { if (!cancelled) setCost(data) })
        .catch(() => { if (!cancelled) setCost(null) })
    }
    load()
    const timer = window.setInterval(load, 60_000)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [projectId])

  if (!cost) {
    return <div className="rounded-lg border border-dashed p-10 text-center text-sm text-muted-foreground">加载 AI 成本数据…</div>
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-sm font-semibold">AI 员工成本</h3>
          <p className="text-xs text-muted-foreground">本项目 AI 员工执行的 token 消耗与费用聚合（每 60s 刷新）。</p>
        </div>
      </div>

      {/* 汇总卡片 */}
      <div className="grid grid-cols-2 gap-3">
        <div className="rounded-lg bg-card border p-3">
          <div className="text-[11px] text-muted-foreground">累计 Token</div>
          <div className="text-lg font-semibold mt-0.5">{cost.totalTokens.toLocaleString()}</div>
        </div>
        <div className="rounded-lg bg-card border p-3">
          <div className="text-[11px] text-muted-foreground">累计费用（USD）</div>
          <div className="text-lg font-semibold mt-0.5">${cost.totalCostUsd.toFixed(4)}</div>
        </div>
      </div>

      {/* 超限任务清单 */}
      {cost.overBudgetTasks.length > 0 && (
        <div className="rounded-lg border border-red-200 bg-red-50 p-3">
          <div className="text-xs font-medium text-red-700 mb-2">⚠ 配额超限任务（{cost.overBudgetTasks.length}）</div>
          <div className="space-y-1">
            {cost.overBudgetTasks.map((item) => (
              <div key={item.taskId} className="text-xs text-red-900">
                <span className="font-medium">{item.title}</span> — 已用 {item.used.toLocaleString()} / 预算 {item.budget.toLocaleString()}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 按员工分组 */}
      {cost.byAgent.length === 0 ? (
        <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
          本项目还没有 AI 员工执行记录
        </div>
      ) : (
        <div className="rounded-lg border bg-card divide-y">
          {cost.byAgent.map((agent) => (
            <div key={agent.agentId} className="flex items-center justify-between px-3 py-2 text-xs">
              <span className="font-medium">🤖 {agent.agentName}</span>
              <span className="flex items-center gap-3 text-muted-foreground">
                <span>{agent.taskCount} 次执行</span>
                <span className="font-medium text-foreground">{agent.tokens.toLocaleString()} tokens</span>
                <span>${agent.costUsd.toFixed(4)}</span>
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function GanttView({ tasks, statuses, dependencies, blockers }: { tasks: Task[]; statuses: ProjectTaskStatus[]; dependencies: TaskDependency[]; blockers: TaskBlocker[] }): React.ReactElement {
  const datedTasks = tasks.filter((task) => task.startDate || task.dueDate)
  if (datedTasks.length === 0) {
    return <div className="rounded-lg border border-dashed p-10 text-center text-sm text-muted-foreground">为 Task 设置开始日期或截止日期后，将在这里显示甘特计划。</div>
  }
  const day = 86_400_000
  const starts = datedTasks.map((task) => task.startDate ?? task.createdAt)
  const ends = datedTasks.map((task) => task.dueDate ?? task.startDate ?? task.createdAt + day)
  const rangeStart = Math.min(...starts)
  const rangeEnd = Math.max(...ends, rangeStart + day)
  const range = Math.max(rangeEnd - rangeStart, day)
  const blockerIds = new Set(blockers.map((blocker) => blocker.taskId))

  // 语义组解析：跨状态逻辑只认组（与 task-status-logic 口径一致；渲染层就地实现避免跨层引用）
  const groupOf = (statusId: string): ProjectTaskStateGroup =>
    statuses.find((s) => s.id === statusId)?.stateGroup ?? (statusId === 'completed' ? 'completed' : 'unstarted')

  // 按优先级排序（critical → high → medium → low），同级按截止日更紧的在前；无截止日期排最后
  const PRIORITY_WEIGHT: Record<Task['priority'], number> = { critical: 0, high: 1, medium: 2, low: 3 }
  const sortedTasks = [...datedTasks].sort((a, b) => {
    const byPriority = PRIORITY_WEIGHT[a.priority] - PRIORITY_WEIGHT[b.priority]
    if (byPriority !== 0) return byPriority
    const aDue = a.dueDate ?? Number.MAX_SAFE_INTEGER
    const bDue = b.dueDate ?? Number.MAX_SAFE_INTEGER
    return aDue - bDue
  })
  const now = Date.now()

  /** 单行状态标注：超期 → 红；高风险/关键风险 → 橙/红；阻塞 → 琥珀 ● */
  const renderStatusMarks = (task: Task): React.ReactNode => {
    const isOverdue = groupOf(task.status) !== 'completed' && task.dueDate !== undefined && task.dueDate < now
    const riskLevel = task.riskLevel
    return (
      <>
        {blockerIds.has(task.id) && <span className="mr-1 text-amber-600" title="被前置任务阻塞">●</span>}
        {isOverdue && <span className="mr-1 rounded bg-red-100 px-1 text-[10px] font-medium text-red-700" title={`已超期（截止 ${new Date(task.dueDate!).toLocaleDateString()}）`}>超期</span>}
        {(riskLevel === 'high' || riskLevel === 'critical') && (
          <span className={`mr-1 rounded px-1 text-[10px] font-medium ${riskLevel === 'critical' ? 'bg-red-100 text-red-700' : 'bg-orange-100 text-orange-700'}`} title={`任务风险等级：${riskLevel === 'critical' ? '关键' : '高'}`}>风险</span>
        )}
      </>
    )
  }

  // 依赖连线数据：任务 id → 行号 / 时间条百分比区间（与行渲染同源，避免公式漂移）；阻塞依赖标红
  const taskIndexById = new Map(sortedTasks.map((task, index) => [task.id, index] as const))
  const taskSpanById = new Map(sortedTasks.map((task) => {
    const start = task.startDate ?? task.createdAt
    const end = Math.max(task.dueDate ?? start + day, start + day)
    const left = Math.max(0, ((start - rangeStart) / range) * 100)
    const width = Math.max(1.5, ((end - start) / range) * 100)
    return [task.id, { left, right: left + width, width }] as const
  }))
  // 阻塞标红精确到边（同一任务可能只有部分前置依赖处于阻塞态），与 blockerIds（行标注用）分开维护
  const blockedEdgeKeys = new Set(blockers.map((b) => `${b.taskId}|${b.dependsOnTaskId}`))
  const links = dependencies
    .map((dep) => {
      if (dep.taskId === dep.dependsOnTaskId) return null
      // 方向：dependsOnTaskId 是前置/上游（from），taskId 是后置/下游（to）——箭头指向下游任务
      const fromIdx = taskIndexById.get(dep.dependsOnTaskId)
      const toIdx = taskIndexById.get(dep.taskId)
      const fromSpan = taskSpanById.get(dep.dependsOnTaskId)
      const toSpan = taskSpanById.get(dep.taskId)
      if (fromIdx === undefined || toIdx === undefined || !fromSpan || !toSpan) return null
      const { d } = ganttDependencyPath(
        {
          from: { index: fromIdx, startPct: fromSpan.left, endPct: fromSpan.right },
          to: { index: toIdx, startPct: toSpan.left, endPct: toSpan.right },
        },
        dep.type,
      )
      return { id: dep.id, d, blocked: blockedEdgeKeys.has(`${dep.taskId}|${dep.dependsOnTaskId}`) }
    })
    .filter((link): link is NonNullable<typeof link> => link !== null)

  return (
    <div className="space-y-3 overflow-x-auto">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-sm font-semibold">Task 甘特图</h3>
          <p className="text-xs text-muted-foreground">按优先级排序（紧急 → 高 → 中 → 低）；时间条按状态语义组着色，超期/阻塞/高风险覆盖标注。</p>
        </div>
        <span className="text-xs text-muted-foreground">
          {dependencies.length} 条依赖 · {blockers.length} 项阻塞
          <span className="inline-flex items-center gap-1 ml-2"><span className="inline-block w-4 border-t border-gray-400" />依赖</span>
          <span className="inline-flex items-center gap-1"><span className="inline-block w-4 border-t-2 border-red-500" />阻塞生效中</span>
        </span>
      </div>
      {/* 语义组图例（与看板列同口径） */}
      <div className="flex items-center gap-3 text-xs text-muted-foreground">
        {([
          ['unstarted', '待处理'],
          ['started', '进行中'],
          ['completed', '已完成'],
          ['backlog', '草稿'],
          ['triage', '分诊'],
          ['cancelled', '已取消'],
        ] as Array<[ProjectTaskStateGroup, string]>).map(([group, label]) => (
          <span key={group} className="inline-flex items-center gap-1">
            <span className={`inline-block h-2 w-4 rounded ${GANTT_GROUP_BAR_COLORS[group]}`} />
            {label}
          </span>
        ))}
        <span className="inline-flex items-center gap-1"><span className="inline-block h-2 w-4 rounded bg-red-500" />超期</span>
      </div>
      <div className="min-w-[760px] rounded-lg border bg-card p-3">
        <div className="mb-2 ml-[220px] flex justify-between text-xs text-muted-foreground"><span>{new Date(rangeStart).toLocaleDateString()}</span><span>{new Date(rangeEnd).toLocaleDateString()}</span></div>
        <div className="relative">
          <div className="space-y-2" style={{ minHeight: Math.max(0, sortedTasks.length * GANTT_ROW_STEP - 8) }}>{sortedTasks.map((task) => {
            const { left, width } = taskSpanById.get(task.id)!
            return <div key={task.id} className="flex items-center gap-3">
              <div className={`w-[205px] truncate text-xs ${task.parentId ? 'pl-4' : ''}`} title={task.title}>
                <span className={`mr-1 rounded px-1 text-[10px] font-medium ${task.priority === 'critical' ? 'bg-red-100 text-red-700' : task.priority === 'high' ? 'bg-orange-100 text-orange-700' : task.priority === 'medium' ? 'bg-blue-100 text-blue-700' : 'bg-gray-100 text-gray-600'}`}>
                  {task.priority === 'critical' ? '紧急' : task.priority === 'high' ? '高' : task.priority === 'medium' ? '中' : '低'}
                </span>
                {renderStatusMarks(task)}
                {task.title}
              </div>
              <div className="relative h-6 flex-1 rounded bg-muted/50">
                <div
                  className={`absolute top-1 h-4 rounded ${ganttBarColor(task, { blocked: blockerIds.has(task.id), now, statuses })}`}
                  style={{ left: `${left}%`, width: `${width}%` }}
                  title={`${task.startDate ? new Date(task.startDate).toLocaleDateString() : '创建日'} → ${task.dueDate ? new Date(task.dueDate).toLocaleDateString() : '未设截止日期'}｜优先级 ${task.priority}${task.riskLevel ? `｜风险 ${task.riskLevel}` : ''}`}
                />
              </div>
            </div>
          })}</div>
          {links.length > 0 && (
            <svg
              className="pointer-events-none absolute inset-y-0 left-[217px] right-0"
              style={{ width: 'calc(100% - 217px)' }}
              height={sortedTasks.length * GANTT_ROW_STEP}
              viewBox={`0 0 100 ${sortedTasks.length * GANTT_ROW_STEP}`}
              preserveAspectRatio="none"
            >
              <defs>
                <marker id="gantt-arrow" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto">
                  <path d="M 0 0 L 6 3 L 0 6 z" className="fill-gray-400" />
                </marker>
                <marker id="gantt-arrow-red" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto">
                  <path d="M 0 0 L 6 3 L 0 6 z" className="fill-red-500" />
                </marker>
              </defs>
              {links.map((link) => (
                <path
                  key={link.id}
                  d={link.d}
                  fill="none"
                  className={link.blocked ? 'stroke-red-500' : 'stroke-gray-400 opacity-60'}
                  strokeWidth={link.blocked ? 1.5 : 1}
                  markerEnd={link.blocked ? 'url(#gantt-arrow-red)' : 'url(#gantt-arrow)'}
                  vectorEffect="non-scaling-stroke"
                />
              ))}
            </svg>
          )}
        </div>
      </div>
    </div>
  )
}

function DependencyPanel({
  tasks,
  dependencies,
  blockers,
  onChanged,
}: {
  tasks: Task[]
  dependencies: TaskDependency[]
  blockers: TaskBlocker[]
  onChanged: () => void
}): React.ReactElement {
  const [taskId, setTaskId] = useState('')
  const [dependsOnTaskId, setDependsOnTaskId] = useState('')
  const [type, setType] = useState<TaskDependency['type']>('finish_to_start')
  const [isSaving, setIsSaving] = useState(false)
  const titles = new Map(tasks.map((task) => [task.id, task.title]))

  const createDependency = async () => {
    if (!taskId || !dependsOnTaskId || taskId === dependsOnTaskId) return
    setIsSaving(true)
    try {
      await callProjectAPI('createTaskDependency', taskId, dependsOnTaskId, type)
      setDependsOnTaskId('')
      onChanged()
    } catch (error) {
      alert(error instanceof Error ? error.message : String(error))
    } finally {
      setIsSaving(false)
    }
  }

  const removeDependency = async (id: string) => {
    try {
      await callProjectAPI('deleteTaskDependency', id)
      onChanged()
    } catch (error) {
      alert(error instanceof Error ? error.message : String(error))
    }
  }

  return (
    <div className="space-y-5">
      {blockers.length > 0 && (
        <section className="rounded-lg bg-amber-50 p-4 text-amber-950">
          <h3 className="mb-2 text-sm font-semibold">当前阻塞（{blockers.length}）</h3>
          <div className="space-y-1 text-sm">
            {blockers.map((blocker) => (
              <div key={`${blocker.taskId}-${blocker.dependsOnTaskId}`}>“{titles.get(blocker.taskId) ?? blocker.taskId}”：{blocker.reason}</div>
            ))}
          </div>
        </section>
      )}
      <section className="rounded-lg border bg-card p-4">
        <h3 className="mb-3 text-sm font-semibold">添加前置依赖</h3>
        <div className="grid gap-2 md:grid-cols-4">
          <select value={taskId} onChange={(event) => setTaskId(event.target.value)} className="rounded border bg-background px-2 py-1.5 text-sm">
            <option value="">选择当前任务</option>
            {tasks.map((task) => <option key={task.id} value={task.id}>{task.title}</option>)}
          </select>
          <select value={dependsOnTaskId} onChange={(event) => setDependsOnTaskId(event.target.value)} className="rounded border bg-background px-2 py-1.5 text-sm">
            <option value="">选择前置任务</option>
            {tasks.filter((task) => task.id !== taskId).map((task) => <option key={task.id} value={task.id}>{task.title}</option>)}
          </select>
          <select value={type} onChange={(event) => setType(event.target.value as TaskDependency['type'])} className="rounded border bg-background px-2 py-1.5 text-sm">
            <option value="finish_to_start">完成后开始</option>
            <option value="start_to_start">开始后开始</option>
            <option value="finish_to_finish">完成后完成</option>
            <option value="start_to_finish">开始后完成</option>
          </select>
          <button onClick={() => void createDependency()} disabled={isSaving || !taskId || !dependsOnTaskId || taskId === dependsOnTaskId} className="rounded bg-primary px-3 py-1.5 text-sm text-primary-foreground disabled:opacity-50">{isSaving ? '保存中...' : '添加依赖'}</button>
        </div>
      </section>
      <section className="rounded-lg border bg-card p-4">
        <h3 className="mb-3 text-sm font-semibold">依赖关系</h3>
        {dependencies.length === 0 ? <p className="text-sm text-muted-foreground">暂无依赖关系</p> : (
          <div className="space-y-2">
            {dependencies.map((dependency) => (
              <div key={dependency.id} className="flex items-center gap-2 rounded bg-muted/50 px-3 py-2 text-sm">
                <span className="flex-1">{titles.get(dependency.taskId) ?? dependency.taskId} ← {titles.get(dependency.dependsOnTaskId) ?? dependency.dependsOnTaskId}</span>
                <span className="text-xs text-muted-foreground">{dependency.type}</span>
                <button onClick={() => void removeDependency(dependency.id)} className="text-xs text-red-600 hover:text-red-800">移除</button>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  )
}

// ===== 任务列表 =====

function TaskList({
  projectId,
  tasks,
  statuses,
  onTasksChange,
  onReviewChanged,
  focusTaskId,
  focusSubTaskId,
}: {
  projectId: string
  tasks: Task[]
  statuses: ProjectTaskStatus[]
  onTasksChange: (tasks: Task[]) => void
  onReviewChanged: () => void
  focusTaskId?: string | null
  focusSubTaskId?: string
}): React.ReactElement {
  const currentUserProfile = useAtomValue(userProfileAtom)
  // 展示层紧迫度排序：逾期未完成 > 优先级 > DDL 升序；完成组沉底。纯展示，不影响看板 sort_order。
  const sortedTasks = useMemo(
    () => sortTasksByUrgency(tasks, statuses),
    [tasks, statuses],
  )
  const [showCreate, setShowCreate] = useState(false)
  const [showGuidedCreate, setShowGuidedCreate] = useState(false)
  const [createError, setCreateError] = useState('')
  const [newTitle, setNewTitle] = useState('')
  const [newDesc, setNewDesc] = useState('')
  const [newPriority, setNewPriority] = useState<Task['priority']>('medium')
  const [newAssigneeName, setNewAssigneeName] = useState('')
  const [newAgentId, setNewAgentId] = useState('')
  const [newPermissions, setNewPermissions] = useState<string[]>([])
  const [newDependsOnTaskIds, setNewDependsOnTaskIds] = useState<string[]>([])
  const [agentEmployees, setAgentEmployees] = useState<AgentEmployeeResult[]>([])
  const [newDueDate, setNewDueDate] = useState('')
  const [newTokenBudget, setNewTokenBudget] = useState('')
  const [newTokenBudgetPreset, setNewTokenBudgetPreset] = useState('')
  const [workspaces, setWorkspaces] = useState<AgentWorkspaceResult[]>([])
  const [newWorkspaceId, setNewWorkspaceId] = useState('')
  const [syncingTaskIds, setSyncingTaskIds] = useState<Set<string>>(new Set())
  const [reviewTaskId, setReviewTaskId] = useState<string | null>(null)
  useEffect(() => {
    if (!focusTaskId || !sortedTasks.some((task) => task.id === focusTaskId)) return
    document.getElementById(`project-task-${focusTaskId}`)?.scrollIntoView({ block: 'center' })
  }, [focusTaskId, sortedTasks])

  React.useEffect(() => {
    window.electronAPI.paa.agentEmployees.list()
      .then((emps) => setAgentEmployees(emps.filter((e) => e.enabled)))
      .catch(() => setAgentEmployees([]))
    window.electronAPI.listAgentWorkspaces()
      .then((ws) => setWorkspaces(ws))
      .catch(() => setWorkspaces([]))
  }, [])

  const handleCreate = async () => {
    if (!newTitle.trim()) return
    // R-P0-04：高级表单无法配置研发范围，指派 AI 员工时必须走引导流程，避免创建无 developmentScope 的半有效任务
    if (newAgentId) {
      setCreateError('已选择 AI 员工：普通表单无法配置执行范围。请关闭后使用「+ 新建任务」→「交给 AI 完成」，任务才能进入交付链。')
      return
    }
    setCreateError('')
    try {
      const input: {
        title: string
        description: string
        priority?: Task['priority']
        assignee?: { userId: string; displayName: string }
        assigneeMemberId?: string
        dueDate?: number
        permissionRequests?: string[]
        createdByUserId?: string
        createdByMemberId?: string
        workspaceId?: string
        tokenBudget?: number
      } = {
        title: newTitle.trim(),
        description: newDesc.trim(),
        priority: newPriority,
        createdByUserId: `paa-${currentUserProfile.userName}`,
        ...(newWorkspaceId ? { workspaceId: newWorkspaceId } : {}),
      }
      // 创建者/负责人统一确保成员目录存在并写 member_id（身份权威键）
      const creatorMemberId = await resolveMemberId(currentUserProfile.userName)
      if (creatorMemberId) input.createdByMemberId = creatorMemberId
      if (newAgentId) {
        const emp = agentEmployees.find((e) => e.id === newAgentId)
        input.assignee = { userId: `agent-${newAgentId}`, displayName: emp ? `🤖 ${emp.name}` : 'AI 员工' }
      } else if (newAssigneeName.trim()) {
        input.assignee = {
          userId: `paa-${newAssigneeName.trim()}`,
          displayName: newAssigneeName.trim(),
        }
        const assigneeMemberId = await resolveMemberId(newAssigneeName.trim())
        if (assigneeMemberId) input.assigneeMemberId = assigneeMemberId
      }
      if (newDueDate) {
        input.dueDate = new Date(`${newDueDate}T00:00:00`).getTime()
      }
      if (newPermissions.length > 0) {
        input.permissionRequests = newPermissions
      }
      if (newTokenBudget.trim()) {
        const tokenBudget = Number(newTokenBudget)
        if (!Number.isSafeInteger(tokenBudget) || tokenBudget <= 0) throw new Error('Token 配额必须是正整数')
        input.tokenBudget = tokenBudget
      }
      const task = await callProjectAPI<Task>('createTask', projectId, input)
      // PH2-④：新建任务时选择的依赖（depends upon 已有任务）
      for (const dependsOnId of newDependsOnTaskIds) {
        await callProjectAPI('createTaskDependency', task.id, dependsOnId, 'finish_to_start').catch((err) => console.error('创建依赖失败:', err))
      }
      onTasksChange([...tasks, task])
      setNewTitle('')
      setNewDesc('')
      setNewPriority('medium')
      setNewAssigneeName('')
      setNewAgentId('')
      setNewPermissions([])
      setNewDependsOnTaskIds([])
      setNewWorkspaceId('')
      setNewDueDate('')
      setNewTokenBudget('')
      setNewTokenBudgetPreset('')
      setShowCreate(false)
    } catch (err) {
      console.error('创建任务失败:', err)
    }
  }

  const handleStatusChange = async (taskId: string, status: Task['status']) => {
    try {
      await callProjectAPI<Task>('updateTask', taskId, { status })
      onTasksChange(tasks.map((t) => (t.id === taskId ? { ...t, status } : t)))
    } catch (err) {
      console.error('更新任务状态失败:', err)
    }
  }

  const handleDelete = async (taskId: string) => {
    if (!confirm('确定删除此任务？')) return
    try {
      await callProjectAPI<boolean>('deleteTask', taskId)
      onTasksChange(tasks.filter((t) => t.id !== taskId))
    } catch (err) {
      console.error('删除任务失败:', err)
    }
  }

  const handleSync = async (taskId: string, platform: 'feishu' | 'dingtalk') => {
    setSyncingTaskIds((prev) => new Set(prev).add(taskId))
    try {
      const result = await callProjectAPI<{ success: boolean; error?: string }>('syncTask', taskId, platform)
      if (result.success) {
        alert(`${platform === 'feishu' ? '飞书' : '钉钉'} Todo 同步成功`)
        // 刷新任务数据以获取 externalSync 更新
        const updatedTask = await callProjectAPI<Task>('getTask', taskId)
        if (updatedTask) {
          onTasksChange(tasks.map((t) => (t.id === taskId ? updatedTask : t)))
        }
      } else {
        alert(`同步失败: ${result.error || '未知错误'}`)
      }
    } catch (err) {
      console.error('同步失败:', err)
      alert('同步失败: ' + (err instanceof Error ? err.message : String(err)))
    } finally {
      setSyncingTaskIds((prev) => {
        const next = new Set(prev)
        next.delete(taskId)
        return next
      })
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-medium">任务列表 ({tasks.length})</h2>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setShowGuidedCreate(true)}
            className="px-4 py-2 text-sm bg-primary text-primary-foreground rounded-md hover:bg-primary/90 transition-colors"
          >
            + 新建任务
          </button>
          <button
            onClick={() => setShowCreate((prev) => !prev)}
            className="px-3 py-2 text-xs text-muted-foreground hover:text-foreground"
            title="权限申请、依赖、Token 配额等高级字段"
          >
            高级选项
          </button>
        </div>
      </div>

      {showCreate && (
        <div className="p-4 bg-card rounded-lg border space-y-3">
          <h3 className="text-sm font-medium">高级新建（指派 AI 员工请用「+ 新建任务」引导流程）</h3>
          {createError && <p role="alert" className="rounded-md bg-destructive/10 p-2 text-xs text-destructive">{createError}</p>}
          <input
            type="text"
            placeholder="任务标题"
            value={newTitle}
            onChange={(e) => setNewTitle(e.target.value)}
            className="w-full px-3 py-2 text-sm border rounded-md bg-background"
          />
          <textarea
            placeholder="任务描述"
            value={newDesc}
            onChange={(e) => setNewDesc(e.target.value)}
            className="w-full px-3 py-2 text-sm border rounded-md bg-background resize-none h-20"
          />
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="text-xs text-muted-foreground">优先级</label>
              <select
                value={newPriority}
                onChange={(e) => setNewPriority(e.target.value as Task['priority'])}
                className="w-full px-3 py-2 text-sm border rounded-md bg-background"
              >
                <option value="low">低</option>
                <option value="medium">中</option>
                <option value="high">高</option>
                <option value="critical">严重</option>
              </select>
            </div>
            <div>
              <label className="text-xs text-muted-foreground">负责人</label>
              <ContactPicker
                value={newAssigneeName}
                onChange={(name) => { setNewAssigneeName(name); setNewAgentId('') }}
                placeholder="搜索负责人（真人 / AI员工）"
                includeAgents
                onMemberSelect={(m) => {
                  // 选中 AI 员工：设 agentId 并清空真人名
                  if (m.kind === 'agent') {
                    const id = m.memberId.replace(/^agent-/, '')
                    setNewAgentId(id)
                  }
                }}
              />
            </div>
            {agentEmployees.length > 0 && (
              <div>
                <label className="text-xs text-muted-foreground">AI 员工（可选，优先于真人负责人）</label>
                <select
                  value={newAgentId}
                  onChange={(e) => { setNewAgentId(e.target.value); if (e.target.value) setNewAssigneeName('') }}
                  className="w-full px-3 py-2 text-sm border rounded-md bg-background"
                >
                  <option value="">不指派 AI 员工</option>
                  {agentEmployees.map((emp) => (
                    <option key={emp.id} value={emp.id}>🤖 {emp.name} · {emp.role}</option>
                  ))}
                </select>
              </div>
            )}
            <div>
              <label className="text-xs text-muted-foreground">执行工作区</label>
              <select
                value={newWorkspaceId}
                onChange={(e) => setNewWorkspaceId(e.target.value)}
                className="w-full px-3 py-2 text-sm border rounded-md bg-background"
              >
                <option value="">{newAgentId && (agentEmployees.find((employee) => employee.id === newAgentId)?.workspaceIds?.length ?? 0) > 1 ? '请选择该 AI 员工的执行工作区' : '（默认工作区）'}</option>
                {workspaces.filter((ws) => {
                  const employee = agentEmployees.find((item) => item.id === newAgentId)
                  const ids = employee?.workspaceIds?.length ? employee.workspaceIds : employee?.workspaceId ? [employee.workspaceId] : []
                  return ids.length === 0 || ids.includes(ws.id ?? ws.slug)
                }).map((ws) => (
                  <option key={ws.id ?? ws.slug} value={ws.id ?? ws.slug}>{ws.name}</option>
                ))}
              </select>
              <p className="mt-1 text-[11px] text-muted-foreground">AI 员工有多个工作区时必须明确选择，避免跨项目执行。</p>
            </div>
            <div>
              <label className="text-xs text-muted-foreground">截止日期</label>
              <input
                type="date"
                value={newDueDate}
                onChange={(e) => setNewDueDate(e.target.value)}
                className="w-full px-3 py-2 text-sm border rounded-md bg-background"
              />
            </div>
            <div>
              <label className="text-xs text-muted-foreground">Token 配额（AI 员工执行上限，可选）</label>
              <select
                value={newTokenBudgetPreset}
                onChange={(e) => {
                  const value = e.target.value
                  setNewTokenBudgetPreset(value)
                  setNewTokenBudget(value === 'custom' || value === '' ? '' : value)
                }}
                className="w-full px-3 py-2 text-sm border rounded-md bg-background"
                title="AI 员工执行累计消耗超过该值将自动中止，任务回退待人工处理"
              >
                <option value="">不限</option>
                <option value="500000">500K</option>
                <option value="1000000">1M</option>
                <option value="5000000">5M</option>
                <option value="10000000">10M</option>
                <option value="50000000">50M</option>
                <option value="100000000">100M</option>
                <option value="custom">自定义</option>
              </select>
              {newTokenBudgetPreset === 'custom' && <input
                type="number"
                min={1}
                placeholder="输入 Token 整数"
                value={newTokenBudget}
                onChange={(e) => setNewTokenBudget(e.target.value)}
                className="mt-2 w-full px-3 py-2 text-sm border rounded-md bg-background"
              />}
            </div>
          </div>
          <div>
            <label className="text-xs text-muted-foreground">权限申请（AI 员工执行时生效；默认只读安全模式）</label>
            <div className="flex flex-wrap gap-2 mt-1">
              {PERMISSION_OPTIONS.map((perm) => (
                <label key={perm.value} className="flex items-center gap-1.5 text-xs px-2 py-1 rounded-md border cursor-pointer hover:bg-muted/40">
                  <input
                    type="checkbox"
                    checked={newPermissions.includes(perm.value)}
                    onChange={(e) => setNewPermissions((prev) => e.target.checked ? [...prev, perm.value] : prev.filter((p) => p !== perm.value))}
                  />
                  {perm.label}
                </label>
              ))}
            </div>
          </div>
          <div>
            <label className="text-xs text-muted-foreground">依赖任务（可选，多选；不选则创建无依赖任务）</label>
            <div className="flex flex-wrap gap-1.5 mt-1 max-h-28 overflow-auto">
              {tasks.length === 0 && <span className="text-xs text-muted-foreground">（暂无已有任务可依赖）</span>}
              {tasks.map((t) => (
                <label key={t.id} className="flex items-center gap-1.5 text-xs px-2 py-1 rounded-md border cursor-pointer hover:bg-muted/40">
                  <input
                    type="checkbox"
                    checked={newDependsOnTaskIds.includes(t.id)}
                    onChange={(e) => setNewDependsOnTaskIds((prev) => e.target.checked ? [...prev, t.id] : prev.filter((id) => id !== t.id))}
                  />
                  <span className="max-w-[160px] truncate">{t.title}</span>
                </label>
              ))}
            </div>
          </div>
          <div className="flex gap-2">
            <button onClick={handleCreate} className="px-3 py-1.5 text-sm bg-primary text-primary-foreground rounded-md">创建</button>
            <button onClick={() => setShowCreate(false)} className="px-3 py-1.5 text-sm border rounded-md">取消</button>
          </div>
        </div>
      )}

      {sortedTasks.length === 0 ? (
        <div className="text-center py-12 text-muted-foreground">
          <p>暂无任务</p>
          <p className="text-sm mt-2">点击上方「新建任务」或导入会议纪要自动提取</p>
        </div>
      ) : (
        <div className="space-y-2">
          {sortedTasks.map((task) => (
            <div key={task.id} id={`project-task-${task.id}`} className={focusTaskId === task.id ? 'rounded-lg ring-2 ring-primary ring-offset-2' : undefined}>
              <TaskItem
                task={task}
                statuses={statuses}
                isSyncing={syncingTaskIds.has(task.id)}
                onStatusChange={handleStatusChange}
                onDelete={handleDelete}
                onSync={handleSync}
                onTaskUpdate={(updatedTask) => onTasksChange(tasks.map((t) => (t.id === updatedTask.id ? updatedTask : t)))}
                onOpenReview={() => setReviewTaskId(task.id)}
                focusSubTaskId={focusTaskId === task.id ? focusSubTaskId : undefined}
              />
            </div>
          ))}
        </div>
      )}
      <Dialog open={reviewTaskId !== null} onOpenChange={(open) => { if (!open) setReviewTaskId(null) }}>
        <DialogContent className="max-h-[85vh] max-w-3xl overflow-y-auto">
          <DialogHeader><DialogTitle>任务交付审阅</DialogTitle></DialogHeader>
          {reviewTaskId && <TaskReviewPanel taskId={reviewTaskId} onChanged={onReviewChanged} />}
        </DialogContent>
      </Dialog>
      <CreateProjectTaskDialog
        open={showGuidedCreate}
        onClose={() => setShowGuidedCreate(false)}
        projectId={projectId}
        onCreated={() => {
          void callProjectAPI<Task[]>('listTasks', projectId)
            .then((items) => { if (Array.isArray(items)) onTasksChange(items) })
            .catch((err) => console.error('刷新任务列表失败:', err))
        }}
      />
    </div>
  )
}

function TaskItem({
  task,
  statuses,
  isSyncing,
  onStatusChange,
  onDelete,
  onSync,
  onTaskUpdate,
  onOpenReview,
  focusSubTaskId,
}: {
  task: Task
  statuses: ProjectTaskStatus[]
  isSyncing: boolean
  onStatusChange: (taskId: string, status: Task['status']) => void
  onDelete: (taskId: string) => void
  onSync: (taskId: string, platform: 'feishu' | 'dingtalk') => void
  onTaskUpdate: (task: Task) => void
  onOpenReview: () => void
  focusSubTaskId?: string
}): React.ReactElement {
  const [showRiskModal, setShowRiskModal] = useState(false)
  const [showCompletionModal, setShowCompletionModal] = useState(false)
  const [showEditModal, setShowEditModal] = useState(false)
  const [riskResult, setRiskResult] = useState<{
    riskLevel: string
    requiresCompletionNotes: boolean
    summary: string
  } | null>(null)
  const [isAssessing, setIsAssessing] = useState(false)
  const [completionNotes, setCompletionNotes] = useState('')
  const [isSavingNotes, setIsSavingNotes] = useState(false)
  const [isSavingEdit, setIsSavingEdit] = useState(false)
  const [editForm, setEditForm] = useState({
    title: task.title,
    description: task.description,
    priority: task.priority,
    assigneeName: task.assignee?.displayName ?? '',
    agentAssigneeId: task.assignee?.userId?.startsWith('agent-') ? task.assignee.userId.slice('agent-'.length) : '',
    permissions: task.permissionRequests ?? [],
    startDate: task.startDate ? new Date(task.startDate).toISOString().split('T')[0] : '',
    dueDate: task.dueDate ? new Date(task.dueDate).toISOString().split('T')[0] : '',
  })
  const [subTasksExpanded, setSubTasksExpanded] = useState(Boolean(focusSubTaskId))
  const [subTasks, setSubTasks] = useState<Task[]>([])
  const [subTasksLoading, setSubTasksLoading] = useState(false)
  const [newSubTaskTitle, setNewSubTaskTitle] = useState('')
  const [executionSubTasksExpanded, setExecutionSubTasksExpanded] = useState(false)
  const [executionSubTasks, setExecutionSubTasks] = useState<ExecutionSubTask[]>([])
  const [executionSubTasksLoading, setExecutionSubTasksLoading] = useState(false)
  const [newExecutionSubTaskTitle, setNewExecutionSubTaskTitle] = useState('')
  const [editingExecutionSubTask, setEditingExecutionSubTask] = useState<ExecutionSubTask | null>(null)
  const [executionSubTaskEdit, setExecutionSubTaskEdit] = useState({ title: '', assigneeName: '', startDate: '', dueDate: '', completionNotes: '' })
  const [isSavingExecutionSubTask, setIsSavingExecutionSubTask] = useState(false)

  // AI 员工任务：查询最新执行状态（P0）
  const isAgentTask = task.assignee?.userId?.startsWith('agent-') ?? false
  const [agentExecStatus, setAgentExecStatus] = useState<AgentExecutionResult['status'] | null>(null)
  const [agentExecutionId, setAgentExecutionId] = useState<string | null>(null)
  const [agentSessionId, setAgentSessionId] = useState<string | null>(null)
  const [isStoppingAgent, setIsStoppingAgent] = useState(false)
  const agentStopFeedbackAtom = useMemo(() => atom<string | null>(null), [])
  const executionRefreshEpochAtom = useMemo(() => atom(0), [])
  const [agentStopFeedback, setAgentStopFeedback] = useAtom(agentStopFeedbackAtom)
  const [executionRefreshEpoch, setExecutionRefreshEpoch] = useAtom(executionRefreshEpochAtom)
  const onExecutionTaskUpdate = React.useRef(onTaskUpdate)
  onExecutionTaskUpdate.current = onTaskUpdate
  const store = useStore()
  const [tokenUsage, setTokenUsage] = useState<{ totalTokens: number; activeSessionTokens: number } | null>(null)
  const [agentEmployees, setAgentEmployees] = useState<AgentEmployeeResult[]>([])
  useEffect(() => {
    window.electronAPI.paa.agentEmployees.list()
      .then((emps) => setAgentEmployees(emps.filter((e) => e.enabled)))
      .catch(() => setAgentEmployees([]))
  }, [])
  // biome-ignore lint/correctness/useExhaustiveDependencies: 权威任务版本与显式启动/停止刷新必须触发回读，不能仅依赖尚未更新的本地执行状态。
  useEffect(() => {
    if (!isAgentTask) return
    let cancelled = false
    let loading = false
    const refresh = async (): Promise<void> => {
      if (loading || cancelled) return
      loading = true
      try {
        const executions = await window.electronAPI.paa.agentEmployees.listExecutionsByEntity('task', task.id)
        if (cancelled) return
        const current = selectTaskExecution(executions)
        const terminalTransition = current && current.status !== 'running' && current.status !== 'queued'
          && (agentExecStatus === 'running' || agentExecStatus === 'queued')
        const latestTask = terminalTransition ? await callProjectAPI<Task | null>('getTask', task.id) : null
        if (cancelled) return
        if (latestTask) onExecutionTaskUpdate.current(latestTask)
        setAgentExecStatus(current?.status ?? null)
        if (current && current.status !== 'running' && current.status !== 'queued') {
          setAgentStopFeedback((previous) => previous?.startsWith('已发送停止请求') ? `执行记录已更新为${current.status}；底层操作与实际费用以执行证据为准。` : previous)
        }
        setAgentExecutionId(current?.id ?? null)
        setAgentSessionId(current?.sessionId && !current.sessionId.startsWith('workflow:') ? current.sessionId : null)
        if (task.tokenBudget || current?.status === 'running') {
          const usage = await window.electronAPI.paa.project.getTaskTokenUsage(task.id)
          if (!cancelled) setTokenUsage({ totalTokens: usage.totalTokens, activeSessionTokens: usage.activeSessionTokens })
        }
      } catch (error) { if (!cancelled) console.error('刷新员工执行状态失败:', error) }
      finally { loading = false }
    }
    void refresh()
    const timer = agentExecStatus === 'running' || agentExecStatus === 'queued' ? window.setInterval(() => void refresh(), 2000) : undefined
    return () => { cancelled = true; if (timer !== undefined) window.clearInterval(timer) }
  }, [isAgentTask, task.id, task.updatedAt, agentExecStatus, task.tokenBudget, executionRefreshEpoch])

  // 展开时异步加载子任务
  useEffect(() => {
    if (!subTasksExpanded) return
    let cancelled = false
    setSubTasksLoading(true)
    callProjectAPI<Task[]>('listSubTasks', task.id)
      .then((items) => {
        if (!cancelled) setSubTasks(items)
      })
      .catch((err) => console.error('加载子任务失败:', err))
      .finally(() => setSubTasksLoading(false))
    return () => { cancelled = true }
  }, [subTasksExpanded, task.id])
  useEffect(() => {
    if (!focusSubTaskId || !subTasks.some((item) => item.id === focusSubTaskId)) return
    document.getElementById(`project-subtask-${focusSubTaskId}`)?.scrollIntoView({ block: 'center' })
  }, [focusSubTaskId, subTasks])

  useEffect(() => {
    if (!executionSubTasksExpanded) return
    let cancelled = false
    setExecutionSubTasksLoading(true)
    callProjectAPI<ExecutionSubTask[]>('listExecutionSubTasks', task.id)
      .then((items) => {
        if (!cancelled) setExecutionSubTasks(items)
      })
      .catch((err) => console.error('加载执行 subTask 失败:', err))
      .finally(() => setExecutionSubTasksLoading(false))
    return () => { cancelled = true }
  }, [executionSubTasksExpanded, task.id])

  const hasFeishu = task.externalSync?.feishu
  const hasDingtalk = task.externalSync?.dingtalk
  const hasRisk = task.riskLevel
  const needsCompletionNotes = task.riskLevel === 'high' || task.riskLevel === 'critical'
  const assigneeStatusGroup = statuses.find((s) => s.id === task.status)?.stateGroup
  const isTaskDone = assigneeStatusGroup === 'completed' || assigneeStatusGroup === 'cancelled'

  const handleOpenAgentSession = async () => {
    if (!agentSessionId) return
    const sessions = await window.electronAPI.listAgentSessions()
    const session = sessions.find((item) => item.id === agentSessionId)
    if (!session) {
      alert('该 AI 员工会话暂不可用。')
      return
    }
    store.set(agentSessionsAtom, sessions)
    openSessionInStore(store, { type: 'agent', sessionId: session.id })
  }

  const handleStopAgentExecution = async () => {
    if (!agentExecutionId) return
    setIsStoppingAgent(true)
    try {
      const result = await window.electronAPI.paa.agentEmployees.cancelExecution(agentExecutionId)
      setAgentStopFeedback(executionStopMessage(result))
      setAgentExecStatus(result.status)
      setExecutionRefreshEpoch((value) => value + 1)
      const updatedTask = await callProjectAPI<Task>('getTask', task.id)
      if (updatedTask) onTaskUpdate(updatedTask)
    } catch (error) {
      setAgentStopFeedback(`停止请求失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setIsStoppingAgent(false)
    }
  }

  const handleAssessRisk = async () => {
    setIsAssessing(true)
    try {
      const result = await callProjectAPI<{
        riskLevel: string
        requiresCompletionNotes: boolean
        summary: string
      }>('assessTaskRisk', task.id)
      setRiskResult(result)
      setShowRiskModal(true)
      // 更新任务数据
      const updatedTask = await callProjectAPI<Task>('getTask', task.id)
      if (updatedTask) {
        onTaskUpdate(updatedTask)
      }
    } catch (err) {
      console.error('风险评估失败:', err)
      alert('风险评估失败: ' + (err instanceof Error ? err.message : String(err)))
    } finally {
      setIsAssessing(false)
    }
  }

  const handleSaveCompletionNotes = async () => {
    if (!completionNotes.trim()) return
    setIsSavingNotes(true)
    try {
      await callProjectAPI('saveCompletionNotes', task.id, completionNotes)
      setShowCompletionModal(false)
      setCompletionNotes('')
      // 刷新任务
      const updatedTask = await callProjectAPI<Task>('getTask', task.id)
      if (updatedTask) {
        onTaskUpdate(updatedTask)
      }
    } catch (err) {
      console.error('保存完成纪要失败:', err)
      alert('保存失败: ' + (err instanceof Error ? err.message : String(err)))
    } finally {
      setIsSavingNotes(false)
    }
  }

  const handleSaveEdit = async () => {
    if (!editForm.title.trim()) return
    setIsSavingEdit(true)
    try {
      const updates: Partial<Task> = {
        title: editForm.title,
        description: editForm.description,
        priority: editForm.priority,
        permissionRequests: editForm.permissions,
      }
      // assignee：AI 员工优先；否则真人（或清空）。真人统一确保成员目录并写 member_id
      if (editForm.agentAssigneeId) {
        const emp = agentEmployees.find((e) => e.id === editForm.agentAssigneeId)
        updates.assignee = { userId: `agent-${editForm.agentAssigneeId}`, displayName: emp ? `🤖 ${emp.name}` : 'AI 员工' }
        updates.assigneeMemberId = undefined
      } else if (editForm.assigneeName.trim()) {
        updates.assignee = {
          userId: `paa-${editForm.assigneeName.trim()}`,
          displayName: editForm.assigneeName.trim(),
        }
        updates.assigneeMemberId = await resolveMemberId(editForm.assigneeName.trim())
      } else {
        updates.assignee = undefined
        updates.assigneeMemberId = undefined
      }
      if (editForm.dueDate) {
        updates.dueDate = new Date(editForm.dueDate + 'T00:00:00').getTime()
      } else {
        updates.dueDate = undefined
      }
      if (editForm.startDate) {
        updates.startDate = new Date(editForm.startDate + 'T00:00:00').getTime()
      }
      await callProjectAPI<Task>('updateTask', task.id, updates)
      setShowEditModal(false)
      const updatedTask = await callProjectAPI<Task>('getTask', task.id)
      if (updatedTask) {
        onTaskUpdate(updatedTask)
      }
    } catch (err) {
      console.error('保存任务失败:', err)
      alert('保存失败: ' + (err instanceof Error ? err.message : String(err)))
    } finally {
      setIsSavingEdit(false)
    }
  }

  const completedSubCount = subTasks.filter((s) => s.status === 'completed').length
  const totalSubCount = subTasks.length

  const handleAddSubTask = async () => {
    const title = newSubTaskTitle.trim()
    if (!title) return
    try {
      await callProjectAPI<Task>('createSubTask', task.id, { title, description: '' })
      setNewSubTaskTitle('')
      const items = await callProjectAPI<Task[]>('listSubTasks', task.id)
      setSubTasks(items)
    } catch (err) {
      console.error('添加子任务失败:', err)
      alert('添加子任务失败: ' + (err instanceof Error ? err.message : String(err)))
    }
  }

  const handleToggleSubTask = async (subId: string) => {
    try {
      const sub = subTasks.find((s) => s.id === subId)
      if (!sub) return
      const nextStatus = sub.status === 'completed' ? 'pending' : 'completed'
      await callProjectAPI<Task>('updateTask', subId, { status: nextStatus })
      const items = await callProjectAPI<Task[]>('listSubTasks', task.id)
      setSubTasks(items)
    } catch (err) {
      console.error('更新子任务失败:', err)
    }
  }

  const handleDeleteSubTask = async (subId: string) => {
    try {
      await callProjectAPI<boolean>('deleteTask', subId)
      const items = await callProjectAPI<Task[]>('listSubTasks', task.id)
      setSubTasks(items)
    } catch (err) {
      console.error('删除子任务失败:', err)
    }
  }

  const refreshExecutionSubTasks = async () => {
    setExecutionSubTasks(await callProjectAPI<ExecutionSubTask[]>('listExecutionSubTasks', task.id))
  }

  const handleAddExecutionSubTask = async () => {
    const title = newExecutionSubTaskTitle.trim()
    if (!title) return
    try {
      await callProjectAPI<ExecutionSubTask>('createExecutionSubTask', task.id, { title })
      setNewExecutionSubTaskTitle('')
      await refreshExecutionSubTasks()
    } catch (err) {
      console.error('添加执行 subTask 失败:', err)
      alert('添加执行 subTask 失败: ' + (err instanceof Error ? err.message : String(err)))
    }
  }

  const handleExecutionSubTaskStatus = async (subTaskId: string, status: ExecutionSubTask['status']) => {
    try {
      await callProjectAPI<ExecutionSubTask>('updateExecutionSubTask', subTaskId, { status })
      await refreshExecutionSubTasks()
    } catch (err) {
      console.error('更新执行 subTask 失败:', err)
    }
  }

  const handleDeleteExecutionSubTask = async (subTaskId: string) => {
    try {
      await callProjectAPI<boolean>('deleteExecutionSubTask', subTaskId)
      await refreshExecutionSubTasks()
    } catch (err) {
      console.error('删除执行 subTask 失败:', err)
    }
  }

  const openExecutionSubTaskEdit = (subTask: ExecutionSubTask) => {
    setEditingExecutionSubTask(subTask)
    setExecutionSubTaskEdit({
      title: subTask.title,
      assigneeName: subTask.assignee?.displayName ?? '',
      startDate: subTask.startDate ? new Date(subTask.startDate).toISOString().slice(0, 10) : '',
      dueDate: subTask.dueDate ? new Date(subTask.dueDate).toISOString().slice(0, 10) : '',
      completionNotes: subTask.completionNotes ?? '',
    })
  }

  const saveExecutionSubTaskEdit = async () => {
    if (!editingExecutionSubTask || !executionSubTaskEdit.title.trim()) return
    setIsSavingExecutionSubTask(true)
    try {
      const updates: Partial<ExecutionSubTask> = {
        title: executionSubTaskEdit.title.trim(),
        completionNotes: executionSubTaskEdit.completionNotes.trim() || undefined,
        startDate: executionSubTaskEdit.startDate ? new Date(`${executionSubTaskEdit.startDate}T00:00:00`).getTime() : undefined,
        dueDate: executionSubTaskEdit.dueDate ? new Date(`${executionSubTaskEdit.dueDate}T00:00:00`).getTime() : undefined,
      }
      if (executionSubTaskEdit.assigneeName.trim()) {
        updates.assignee = {
          userId: `paa-${executionSubTaskEdit.assigneeName.trim()}`,
          displayName: executionSubTaskEdit.assigneeName.trim(),
        }
        // 执行 subTask 同样确保成员目录存在（listMyWork 归一化兑底依赖 display 一致性）
        await resolveMemberId(executionSubTaskEdit.assigneeName.trim())
      }
      await callProjectAPI<ExecutionSubTask>('updateExecutionSubTask', editingExecutionSubTask.id, updates)
      setEditingExecutionSubTask(null)
      await refreshExecutionSubTasks()
    } catch (err) {
      console.error('保存执行 subTask 失败:', err)
      alert('保存执行 subTask 失败: ' + (err instanceof Error ? err.message : String(err)))
    } finally {
      setIsSavingExecutionSubTask(false)
    }
  }

  return (
    <>
      <div
        className={`p-3 rounded-lg border flex flex-col items-stretch gap-3 ${
          task.status === 'completed' ? 'bg-muted/50' : 'bg-card'
        }`}
      >
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className={`text-xs px-2 py-0.5 rounded-full ${priorityColor(task.priority)}`}>
              {priorityLabel(task.priority)}
            </span>
            {/* 任务行直达权威 Review，不必先切换看板。 */}
            <button type="button" onClick={onOpenReview} className={`font-medium text-sm truncate text-left hover:text-primary hover:underline ${task.status === 'completed' ? 'line-through text-muted-foreground' : ''}`} title="查看任务交付与验证">
              {task.title}
            </button>
            <TaskOwnerGoalEntry projectId={task.projectId} taskId={task.id} taskTitle={task.title} />
            {/* AI 员工执行状态（P0） */}
            {isAgentTask && agentExecStatus && (
              <AgentExecutionBadge status={agentExecStatus} />
            )}
            {/* token 配额可见性：设了预算显示 已用/预算，接近或超限标色 */}
            {isAgentTask && (task.tokenBudget || tokenUsage) && (
              <span
                className={`text-[10px] px-1.5 py-0.5 rounded font-medium ${
                  task.tokenBudget && tokenUsage && tokenUsage.totalTokens > task.tokenBudget
                    ? 'bg-red-100 text-red-700'
                    : task.tokenBudget && tokenUsage && tokenUsage.totalTokens > task.tokenBudget * 0.8
                      ? 'bg-amber-100 text-amber-700'
                      : 'bg-gray-100 text-gray-600'
                }`}
                title={task.tokenBudget
                  ? `Token 配额：已消耗 ${tokenUsage?.totalTokens ?? 0} / ${task.tokenBudget}${tokenUsage && tokenUsage.activeSessionTokens > 0 ? `（进行中会话 ${tokenUsage.activeSessionTokens}）` : ''}`
                  : `已消耗 ${tokenUsage?.totalTokens ?? 0} tokens（未设配额）`}
              >
                ⚡ {tokenUsage?.totalTokens ?? 0}{task.tokenBudget ? ` / ${task.tokenBudget}` : ''}
              </span>
            )}
            {/* 风险等级指示器 */}
            {hasRisk && (
              <span
                className={`text-xs px-1.5 py-0.5 rounded ${riskLevelBadge(task.riskLevel!)}`}
                title={riskResult?.summary || ''}
              >
                风险: {riskLabel(task.riskLevel!)}
              </span>
            )}
            {/* 同步状态指示器 */}
            {hasFeishu && (
              <span className="text-xs px-1.5 py-0.5 rounded bg-blue-50 text-blue-600" title={`飞书: ${task.externalSync?.feishu?.status ?? 'unknown'}`}>
                飞书
              </span>
            )}
            {hasDingtalk && (
              <span className="text-xs px-1.5 py-0.5 rounded bg-orange-50 text-orange-600" title={`钉钉: ${task.externalSync?.dingtalk?.status ?? 'unknown'}`}>
                钉钉
              </span>
            )}
            {/* 完成纪要标记 */}
            {task.completionNotes && (
              <span className="text-xs px-1.5 py-0.5 rounded bg-green-50 text-green-600" title="已完成纪要">
                已纪要
              </span>
            )}
          </div>
          <p className="text-xs text-muted-foreground mt-1 break-words [overflow-wrap:anywhere]">{task.description}</p>
          {agentStopFeedback && <p role="status" className="mt-1 text-xs text-muted-foreground">{agentStopFeedback}</p>}
          {(task.assignee || (!isTaskDone && !!task.dueDate)) && (
            <div className="mt-1 flex items-center gap-1 flex-wrap">
              {task.assignee && (
                <span
                  className={`text-xs px-1.5 py-0.5 rounded ${isAgentTask ? 'bg-blue-100 text-blue-700' : 'bg-gray-100 text-gray-600'}`}
                >
                  {isAgentTask ? '🤖' : '👤'} {task.assignee.displayName}
                </span>
              )}
              <DueDateBadge dueDate={task.dueDate} isDone={isTaskDone} />
            </div>
          )}
          {needsCompletionNotes && !task.completionNotes && task.status === 'completed' && (
            <p className="text-xs text-amber-600 mt-1">⚠️ 高风险任务，请填写完成纪要</p>
          )}
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {isAgentTask && agentSessionId && (
            <button
              onClick={() => void handleOpenAgentSession()}
              className="text-xs px-2 py-1 rounded bg-blue-50 text-blue-700 hover:bg-blue-100 transition-colors"
              title="打开 AI 员工会话，查看实时输出、工具活动和历史记录"
            >
              {agentExecStatus === 'running' ? '查看实时输出' : '查看执行会话'}
            </button>
          )}
          {isAgentTask && (agentExecStatus === 'queued' || agentExecStatus === 'running') && (
            <button
              onClick={() => void handleStopAgentExecution()}
              disabled={isStoppingAgent}
              className="text-xs px-2 py-1 rounded bg-red-50 text-red-700 hover:bg-red-100 transition-colors disabled:opacity-50"
              title="停止当前 AI 员工执行；不会删除 worktree 或已有执行证据"
            >
              {isStoppingAgent ? '停止中…' : '停止执行'}
            </button>
          )}
          {task.controlledPreparationId && task.status !== 'completed' && !agentExecStatus && (
            <ControlledTaskStartButton taskId={task.id} revision={task.updatedAt} onChanged={async () => {
              setExecutionRefreshEpoch((value) => value + 1)
              const latest = await callProjectAPI<Task | null>('getTask', task.id)
              if (latest) onTaskUpdate(latest)
            }} />
          )}
          {task.controlledPreparationId && task.status !== 'completed' && agentExecStatus && agentExecStatus !== 'running' && agentExecStatus !== 'queued' && (
            <p className="text-xs text-muted-foreground max-w-44" title="受控任务一次准备只启动一次；请查看执行会话或在项目主页继续计划审阅与执行授权">
              已有执行记录，不能重复启动；请查看执行会话。
            </p>
          )}
          {/* 编辑任务按钮 */}
          <button
            onClick={() => setShowEditModal(true)}
            className="text-xs px-2 py-1 rounded border hover:bg-muted transition-colors"
            title="编辑任务"
          >
            编辑
          </button>
          {/* 风险评估按钮 */}
          <button
            onClick={handleAssessRisk}
            disabled={isAssessing}
            className="text-xs px-2 py-1 rounded bg-purple-50 text-purple-600 hover:bg-purple-100 transition-colors disabled:opacity-50"
            title="评估任务风险"
          >
            {isAssessing ? '评估中...' : '评估风险'}
          </button>
          {/* 完成纪要按钮（高风险任务） */}
          {needsCompletionNotes && !task.completionNotes && (
            <button
              onClick={() => setShowCompletionModal(true)}
              className="text-xs px-2 py-1 rounded bg-green-50 text-green-600 hover:bg-green-100 transition-colors"
              title="填写完成纪要"
            >
              写纪要
            </button>
          )}
          {/* 同步按钮 */}
          {task.assignee && !isSyncing && (
            <>
              <button
                onClick={() => onSync(task.id, 'feishu')}
                className="text-xs px-2 py-1 rounded bg-blue-50 text-blue-600 hover:bg-blue-100 transition-colors"
                title="同步到飞书 Todo"
              >
                飞书
              </button>
              <button
                onClick={() => onSync(task.id, 'dingtalk')}
                className="text-xs px-2 py-1 rounded bg-orange-50 text-orange-600 hover:bg-orange-100 transition-colors"
                title="同步到钉钉 Todo"
              >
                钉钉
              </button>
            </>
          )}
          {isSyncing && (
            <span className="text-xs text-muted-foreground">同步中...</span>
          )}
          {/* 子任务入口按钮 */}
          <button
            onClick={() => setSubTasksExpanded((v) => !v)}
            className="text-xs px-2 py-1 rounded bg-primary/10 text-primary hover:bg-primary/20 transition-colors"
            title="拆解子任务"
          >
            {subTasksExpanded ? '▼' : '▶'} 子任务{totalSubCount > 0 ? ` (${completedSubCount}/${totalSubCount})` : ''}
          </button>
          <button
            onClick={() => setExecutionSubTasksExpanded((v) => !v)}
            className="text-xs px-2 py-1 rounded bg-emerald-50 text-emerald-700 hover:bg-emerald-100 transition-colors"
            title="管理可执行 subTask"
          >
            {executionSubTasksExpanded ? '▼' : '▶'} 执行项{executionSubTasks.length > 0 ? ` (${executionSubTasks.filter((item) => item.status === 'completed').length}/${executionSubTasks.length})` : ''}
          </button>
          <select
            value={task.status}
            onChange={(e) => onStatusChange(task.id, e.target.value as Task['status'])}
            className="text-xs px-2 py-1 border rounded-md bg-background"
          >
            {statuses.map((status) => (
              <option key={status.id} value={status.id}>{status.name}</option>
            ))}
          </select>
          <button
            onClick={() => onDelete(task.id)}
            className="text-xs text-red-500 hover:text-red-700"
          >
            删除
          </button>
        </div>
      </div>

      {/* 独立执行 subTask：不会写入 Task.parentId。 */}
      {executionSubTasksExpanded && (
        <div className="mt-2 ml-4 pl-4 border-l-2 border-emerald-200 space-y-2">
          <p className="text-xs font-medium text-emerald-700">执行 subTask（独立 Todo 与完成回调）</p>
          {executionSubTasksLoading && <div className="text-xs text-muted-foreground">加载中...</div>}
          {!executionSubTasksLoading && executionSubTasks.map((subTask) => (
            <div key={subTask.id} className="flex items-center gap-2 rounded bg-emerald-50/50 px-2 py-1">
              <span className={`flex-1 text-xs ${subTask.status === 'completed' ? 'line-through text-muted-foreground' : ''}`}>
                {subTask.title}
                {subTask.externalSync?.dingtalk && <span className="ml-2 text-orange-600">钉钉 {subTask.externalSync.dingtalk.status}</span>}
              </span>
              <select
                value={subTask.status}
                onChange={(event) => handleExecutionSubTaskStatus(subTask.id, event.target.value as ExecutionSubTask['status'])}
                className="text-xs px-1 py-0.5 border rounded bg-background"
              >
                <option value="pending">待处理</option>
                <option value="in_progress">进行中</option>
                <option value="paused">已暂停</option>
                <option value="completed">已完成</option>
              </select>
              <button onClick={() => openExecutionSubTaskEdit(subTask)} className="text-xs text-emerald-700 hover:text-emerald-900">编辑</button>
              <button onClick={() => handleDeleteExecutionSubTask(subTask.id)} className="text-xs text-red-500 hover:text-red-700">删除</button>
            </div>
          ))}
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={newExecutionSubTaskTitle}
              onChange={(event) => setNewExecutionSubTaskTitle(event.target.value)}
              onKeyDown={(event) => { if (event.key === 'Enter') void handleAddExecutionSubTask() }}
              placeholder="输入可执行 subTask，按回车添加"
              className="flex-1 px-2 py-1 text-xs border rounded-md bg-background"
            />
            <button
              onClick={() => void handleAddExecutionSubTask()}
              disabled={!newExecutionSubTaskTitle.trim()}
              className="px-2 py-1 text-xs bg-emerald-600 text-white rounded-md disabled:opacity-50"
            >添加</button>
          </div>
        </div>
      )}

      {/* 子任务拆解区域 */}
      <div className="mt-2 pl-4 border-l-2 border-muted">
        {subTasksExpanded && (
          <div className="mt-2 space-y-2">
            {subTasksLoading && (
              <div className="text-xs text-muted-foreground">加载中...</div>
            )}
            {!subTasksLoading && subTasks.map((sub) => (
              <div key={sub.id} id={`project-subtask-${sub.id}`} className={`flex items-center gap-2 group ${focusSubTaskId === sub.id ? 'rounded-md bg-accent ring-2 ring-primary' : ''}`}>
                <input
                  type="checkbox"
                  checked={sub.status === 'completed'}
                  onChange={() => handleToggleSubTask(sub.id)}
                  className="h-4 w-4 rounded border"
                />
                <span
                  className={`flex-1 text-xs ${
                    sub.status === 'completed' ? 'line-through text-muted-foreground' : ''
                  }`}
                >
                  {sub.title}
                </span>
                <button
                  onClick={() => handleDeleteSubTask(sub.id)}
                  className="text-xs text-red-500 opacity-0 group-hover:opacity-100 transition-opacity hover:text-red-700"
                >
                  删除
                </button>
              </div>
            ))}
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={newSubTaskTitle}
                onChange={(e) => setNewSubTaskTitle(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleAddSubTask()
                }}
                placeholder="输入子任务，按回车添加"
                className="flex-1 px-2 py-1 text-xs border rounded-md bg-background"
              />
              <button
                onClick={handleAddSubTask}
                disabled={!newSubTaskTitle.trim()}
                className="px-2 py-1 text-xs bg-primary text-primary-foreground rounded-md disabled:opacity-50"
              >
                添加
              </button>
            </div>
          </div>
        )}
      </div>

      {/* 风险评估结果弹窗 */}
      {showRiskModal && riskResult && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50" onClick={() => setShowRiskModal(false)}>
          <div className="bg-card p-6 rounded-lg border shadow-lg max-w-md w-full mx-4" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-lg font-semibold mb-4">风险评估结果</h3>
            <div className="space-y-3">
              <div className="flex items-center gap-2">
                <span className="text-sm text-muted-foreground">风险等级:</span>
                <span className={`text-sm font-medium px-2 py-0.5 rounded ${riskLevelBadge(riskResult.riskLevel as Task['riskLevel'])}`}>
                  {riskLabel(riskResult.riskLevel as Task['riskLevel'])}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-sm text-muted-foreground">需要完成纪要:</span>
                <span className="text-sm font-medium">
                  {riskResult.requiresCompletionNotes ? '是' : '否'}
                </span>
              </div>
              <div>
                <span className="text-sm text-muted-foreground">分析摘要:</span>
                <p className="text-sm mt-1 bg-muted p-3 rounded">{riskResult.summary}</p>
              </div>
            </div>
            <div className="flex justify-end mt-4">
              <button
                onClick={() => setShowRiskModal(false)}
                className="px-4 py-2 text-sm bg-primary text-primary-foreground rounded-md"
              >
                关闭
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 完成纪要弹窗 */}
      {showCompletionModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50" onClick={() => setShowCompletionModal(false)}>
          <div className="bg-card p-6 rounded-lg border shadow-lg max-w-lg w-full mx-4" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-lg font-semibold mb-2">填写完成纪要</h3>
            <p className="text-sm text-muted-foreground mb-4">
              任务: {task.title}
              {task.riskLevel && (
                <span className={`ml-2 px-1.5 py-0.5 rounded text-xs ${riskLevelBadge(task.riskLevel)}`}>
                  风险: {riskLabel(task.riskLevel)}
                </span>
              )}
            </p>
            <textarea
              value={completionNotes}
              onChange={(e) => setCompletionNotes(e.target.value)}
              placeholder="请描述完成过程中的关键决策、遇到的问题、测试结果等..."
              className="w-full px-3 py-2 text-sm border rounded-md bg-background resize-none h-32"
            />
            <div className="flex justify-end gap-2 mt-4">
              <button
                onClick={() => setShowCompletionModal(false)}
                className="px-4 py-2 text-sm border rounded-md"
              >
                取消
              </button>
              <button
                onClick={handleSaveCompletionNotes}
                disabled={isSavingNotes || !completionNotes.trim()}
                className="px-4 py-2 text-sm bg-primary text-primary-foreground rounded-md disabled:opacity-50"
              >
                {isSavingNotes ? '保存中...' : '保存'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 编辑任务弹窗 */}
      {showEditModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50" onClick={() => setShowEditModal(false)}>
          <div className="bg-card p-6 rounded-lg border shadow-lg max-w-lg w-full mx-4" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-lg font-semibold mb-4">编辑任务</h3>
            <div className="space-y-3">
              <div>
                <label className="text-xs text-muted-foreground">标题</label>
                <input
                  type="text"
                  value={editForm.title}
                  onChange={(e) => setEditForm((f) => ({ ...f, title: e.target.value }))}
                  className="w-full px-3 py-2 text-sm border rounded-md bg-background"
                />
              </div>
              <div>
                <label className="text-xs text-muted-foreground">描述</label>
                <textarea
                  value={editForm.description}
                  onChange={(e) => setEditForm((f) => ({ ...f, description: e.target.value }))}
                  className="w-full px-3 py-2 text-sm border rounded-md bg-background resize-none h-20"
                />
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="text-xs text-muted-foreground">优先级</label>
                  <select
                    value={editForm.priority}
                    onChange={(e) => setEditForm((f) => ({ ...f, priority: e.target.value as Task['priority'] }))}
                    className="w-full px-3 py-2 text-sm border rounded-md bg-background"
                  >
                    <option value="low">低</option>
                    <option value="medium">中</option>
                    <option value="high">高</option>
                    <option value="critical">严重</option>
                  </select>
                </div>
                <div>
                  <label className="text-xs text-muted-foreground">开始日期</label>
                  <input
                    type="date"
                    value={editForm.startDate}
                    onChange={(e) => setEditForm((f) => ({ ...f, startDate: e.target.value }))}
                    className="w-full px-3 py-2 text-sm border rounded-md bg-background"
                  />
                </div>
                <div>
                  <label className="text-xs text-muted-foreground">截止日期</label>
                  <input
                    type="date"
                    value={editForm.dueDate}
                    onChange={(e) => setEditForm((f) => ({ ...f, dueDate: e.target.value }))}
                    className="w-full px-3 py-2 text-sm border rounded-md bg-background"
                  />
                </div>
              </div>
              <div>
                <label className="text-xs text-muted-foreground">负责人</label>
                <ContactPicker value={editForm.assigneeName} onChange={(name) => setEditForm((f) => ({ ...f, assigneeName: name, agentAssigneeId: '' }))} />
                {agentEmployees.length > 0 && (
                  <div className="mt-2">
                    <select
                      value={editForm.agentAssigneeId}
                      onChange={(e) => setEditForm((f) => ({ ...f, agentAssigneeId: e.target.value, assigneeName: '' }))}
                      className="w-full px-3 py-2 text-sm border rounded-md bg-background"
                    >
                      <option value="">不指派 AI 员工</option>
                      {agentEmployees.map((emp) => (
                        <option key={emp.id} value={emp.id}>🤖 {emp.name} · {emp.role}</option>
                      ))}
                    </select>
                  </div>
                )}
              </div>
              <div>
                <label className="text-xs text-muted-foreground">权限申请（AI 员工执行时生效）</label>
                <div className="flex flex-wrap gap-2 mt-1">
                  {PERMISSION_OPTIONS.map((perm) => (
                    <label key={perm.value} className="flex items-center gap-1.5 text-xs px-2 py-1 rounded-md border cursor-pointer hover:bg-muted/40">
                      <input
                        type="checkbox"
                        checked={editForm.permissions.includes(perm.value)}
                        onChange={(e) => setEditForm((f) => ({ ...f, permissions: e.target.checked ? [...f.permissions, perm.value] : f.permissions.filter((p) => p !== perm.value) }))}
                      />
                      {perm.label}
                    </label>
                  ))}
                </div>
              </div>
            </div>
            <div className="flex justify-end gap-2 mt-4">
              <button
                onClick={() => setShowEditModal(false)}
                className="px-4 py-2 text-sm border rounded-md"
              >
                取消
              </button>
              <button
                onClick={handleSaveEdit}
                disabled={isSavingEdit || !editForm.title.trim()}
                className="px-4 py-2 text-sm bg-primary text-primary-foreground rounded-md disabled:opacity-50"
              >
                {isSavingEdit ? '保存中...' : '保存'}
              </button>
            </div>
          </div>
        </div>
      )}

      {editingExecutionSubTask && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50" onClick={() => setEditingExecutionSubTask(null)}>
          <div className="mx-4 w-full max-w-lg rounded-lg border bg-card p-6 shadow-lg" onClick={(event) => event.stopPropagation()}>
            <h3 className="mb-4 text-lg font-semibold">编辑执行 subTask</h3>
            <div className="space-y-3">
              <div>
                <label className="text-xs text-muted-foreground">标题</label>
                <input value={executionSubTaskEdit.title} onChange={(event) => setExecutionSubTaskEdit((value) => ({ ...value, title: event.target.value }))} className="w-full rounded-md border bg-background px-3 py-2 text-sm" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs text-muted-foreground">负责人</label>
                  <ContactPicker value={executionSubTaskEdit.assigneeName} onChange={(name) => setExecutionSubTaskEdit((value) => ({ ...value, assigneeName: name }))} />
                </div>
                <div>
                  <label className="text-xs text-muted-foreground">开始日期</label>
                  <input type="date" value={executionSubTaskEdit.startDate} onChange={(event) => setExecutionSubTaskEdit((value) => ({ ...value, startDate: event.target.value }))} className="w-full rounded-md border bg-background px-3 py-2 text-sm" />
                </div>
                <div>
                  <label className="text-xs text-muted-foreground">截止日期</label>
                  <input type="date" value={executionSubTaskEdit.dueDate} onChange={(event) => setExecutionSubTaskEdit((value) => ({ ...value, dueDate: event.target.value }))} className="w-full rounded-md border bg-background px-3 py-2 text-sm" />
                </div>
              </div>
              <div>
                <label className="text-xs text-muted-foreground">完成说明</label>
                <textarea value={executionSubTaskEdit.completionNotes} onChange={(event) => setExecutionSubTaskEdit((value) => ({ ...value, completionNotes: event.target.value }))} className="h-24 w-full resize-none rounded-md border bg-background px-3 py-2 text-sm" placeholder="记录完成过程、结果或阻塞原因" />
              </div>
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button onClick={() => setEditingExecutionSubTask(null)} className="rounded-md border px-4 py-2 text-sm">取消</button>
              <button onClick={() => void saveExecutionSubTaskEdit()} disabled={isSavingExecutionSubTask || !executionSubTaskEdit.title.trim()} className="rounded-md bg-primary px-4 py-2 text-sm text-primary-foreground disabled:opacity-50">{isSavingExecutionSubTask ? '保存中...' : '保存'}</button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}

function riskLevelBadge(level: Task['riskLevel']): string {
  const map: { low: string; medium: string; high: string; critical: string } = {
    low: 'bg-gray-100 text-gray-700',
    medium: 'bg-yellow-100 text-yellow-700',
    high: 'bg-orange-100 text-orange-700',
    critical: 'bg-red-100 text-red-700',
  }
  const key = level ?? 'medium'
  return map[key as keyof typeof map] ?? map.medium
}

function riskLabel(level: Task['riskLevel']): string {
  const map: { low: string; medium: string; high: string; critical: string } = {
    low: '低',
    medium: '中',
    high: '高',
    critical: '严重',
  }
  const key = level ?? 'medium'
  return map[key as keyof typeof map] ?? '中'
}

function priorityColor(p: Task['priority']): string {
  const map = {
    critical: 'bg-red-100 text-red-700',
    high: 'bg-orange-100 text-orange-700',
    medium: 'bg-blue-100 text-blue-700',
    low: 'bg-gray-100 text-gray-700',
  } as const
  return map[p] ?? map.medium
}

export function priorityLabel(p: Task['priority']): string {
  const map: Record<string, string> = {
    critical: '严重',
    high: '高',
    medium: '中',
    low: '低',
  }
  return map[p] || '中'
}

// ===== 会议纪要面板 =====

function MeetingNotesPanel({
  projectId,
  notes,
  onNotesChange,
  onTasksChange,
}: {
  projectId: string
  notes: MeetingNote[]
  onNotesChange: (notes: MeetingNote[]) => void
  onTasksChange: (tasks: Task[]) => void
}): React.ReactElement {
  const [showImport, setShowImport] = useState(false)
  const [showFetchDoc, setShowFetchDoc] = useState(false)
  const [noteTitle, setNoteTitle] = useState('')
  const [noteContent, setNoteContent] = useState('')
  const [docUrl, setDocUrl] = useState('')
  const [fetchPlatform, setFetchPlatform] = useState<'dingtalk' | 'feishu'>('dingtalk')
  const [isExtracting, setIsExtracting] = useState(false)
  const [isFetchingDoc, setIsFetchingDoc] = useState(false)
  const [drafts, setDrafts] = useState<Task[]>([])

  const handleFetchDoc = async () => {
    if (!docUrl.trim()) return
    setIsFetchingDoc(true)
    try {
      const method = fetchPlatform === 'feishu' ? 'fetchFeishuDoc' : 'fetchDingTalkDoc'
      const result = await callProjectAPI<{ note: MeetingNote; drafts: Task[] }>(
        method,
        projectId,
        docUrl.trim()
      )
      onNotesChange([...notes, result.note])
      setDrafts(result.drafts)
      setDocUrl('')
      setShowFetchDoc(false)
    } catch (err) {
      console.error(`拉取${fetchPlatform === 'feishu' ? '飞书' : '钉钉'}文档失败:`, err)
      alert('拉取失败: ' + (err instanceof Error ? err.message : String(err)))
    } finally {
      setIsFetchingDoc(false)
    }
  }

  const handleImport = async () => {
    if (!noteTitle.trim() || !noteContent.trim()) return
    setIsExtracting(true)
    try {
      const result = await callProjectAPI<{ note: MeetingNote; drafts: Task[] }>(
        'importAndExtract',
        projectId,
        noteTitle,
        noteContent
      )
      onNotesChange([...notes, result.note])
      setDrafts(result.drafts)
      setNoteTitle('')
      setNoteContent('')
      setShowImport(false)
    } catch (err) {
      console.error('导入并提取失败:', err)
      alert('导入失败: ' + (err instanceof Error ? err.message : String(err)))
    } finally {
      setIsExtracting(false)
    }
  }

  const handleConfirmDraft = async (draftId: string) => {
    try {
      const confirmed = await callProjectAPI<Task>('confirmTaskDraft', draftId)
      if (confirmed) {
        setDrafts(drafts.filter((d) => d.id !== draftId))
        // 刷新任务列表（通过重新加载项目详情）
        onTasksChange([])
      }
    } catch (err) {
      console.error('确认草稿失败:', err)
    }
  }

  const handleRejectDraft = async (draftId: string) => {
    try {
      await callProjectAPI<boolean>('rejectTaskDraft', draftId)
      setDrafts(drafts.filter((d) => d.id !== draftId))
    } catch (err) {
      console.error('拒绝草稿失败:', err)
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-medium">会议纪要 ({notes.length})</h2>
        <div className="flex gap-2">
          <button
            onClick={() => setShowFetchDoc(true)}
            className="px-4 py-2 text-sm bg-emerald-600 text-white rounded-md hover:bg-emerald-700 transition-colors"
          >
            + 云文档拉取
          </button>
          <button
            onClick={() => setShowImport(true)}
            className="px-4 py-2 text-sm bg-primary text-primary-foreground rounded-md hover:bg-primary/90 transition-colors"
          >
            + 导入并提取
          </button>
        </div>
      </div>

      {/* 云文档拉取表单 */}
      {showFetchDoc && (
        <div className="p-4 bg-card rounded-lg border space-y-3">
          <h3 className="text-sm font-medium">从云文档拉取并提取任务</h3>
          <div className="flex gap-2">
            {(
              [
                { key: 'dingtalk', label: '钉钉', hint: '如 https://alidocs.dingtalk.com/i/nodes/xxx' },
                { key: 'feishu', label: '飞书', hint: '支持 docx / 表格 / 知识库链接（域名 feishu.cn）' },
              ] as const
            ).map((p) => (
              <button
                key={p.key}
                onClick={() => setFetchPlatform(p.key)}
                className={`px-3 py-1.5 text-sm rounded-md transition-colors ${
                  fetchPlatform === p.key
                    ? 'bg-emerald-600 text-white'
                    : 'border hover:bg-muted'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">
            粘贴{fetchPlatform === 'feishu' ? '飞书' : '钉钉'}
            在线文档链接（{fetchPlatform === 'feishu' ? '支持新版文档 docx、电子表格、知识库，域名 feishu.cn' : '如 https://alidocs.dingtalk.com/i/nodes/xxx'}
            ），Agent 将自动拉取内容并提取 Action Items 为任务草稿。
          </p>
          <input
            type="text"
            placeholder={fetchPlatform === 'feishu' ? 'https://xxx.feishu.cn/{docx|sheets|wiki}/xxx' : '钉钉在线文档链接'}
            value={docUrl}
            onChange={(e) => setDocUrl(e.target.value)}
            className="w-full px-3 py-2 text-sm border rounded-md bg-background"
          />
          <div className="flex gap-2">
            <button
              onClick={handleFetchDoc}
              disabled={isFetchingDoc || !docUrl.trim()}
              className="px-4 py-2 text-sm bg-emerald-600 text-white rounded-md hover:bg-emerald-700 disabled:opacity-50"
            >
              {isFetchingDoc ? '拉取中...' : '拉取并提取'}
            </button>
            <button
              onClick={() => setShowFetchDoc(false)}
              className="px-4 py-2 text-sm border rounded-md hover:bg-muted"
            >
              取消
            </button>
          </div>
        </div>
      )}

      {/* 导入表单 */}
      {showImport && (
        <div className="p-4 bg-card rounded-lg border space-y-3">
          <h3 className="text-sm font-medium">导入会议纪要</h3>
          <input
            type="text"
            placeholder="纪要标题（如：周会 2026-01-15）"
            value={noteTitle}
            onChange={(e) => setNoteTitle(e.target.value)}
            className="w-full px-3 py-2 text-sm border rounded-md bg-background"
          />
          <textarea
            placeholder="粘贴会议纪要内容，Agent 将自动提取 Action Items..."
            value={noteContent}
            onChange={(e) => setNoteContent(e.target.value)}
            className="w-full px-3 py-2 text-sm border rounded-md bg-background resize-none h-40"
          />
          <div className="flex gap-2">
            <button
              onClick={handleImport}
              disabled={isExtracting}
              className="px-3 py-1.5 text-sm bg-primary text-primary-foreground rounded-md disabled:opacity-50"
            >
              {isExtracting ? '提取中...' : '导入并提取任务'}
            </button>
            <button
              onClick={() => setShowImport(false)}
              className="px-3 py-1.5 text-sm border rounded-md"
            >
              取消
            </button>
          </div>
        </div>
      )}

      {/* 提取的草稿任务 */}
      {drafts.length > 0 && (
        <div className="p-4 bg-amber-50 rounded-lg border border-amber-200">
          <h3 className="text-sm font-medium text-amber-800 mb-3">
            Agent 提取了 {drafts.length} 个任务草稿，请确认是否加入项目
          </h3>
          <div className="space-y-2">
            {drafts.map((draft) => (
              <div key={draft.id} className="p-3 bg-white rounded-lg border flex items-center justify-between">
                <div>
                  <p className="text-sm font-medium">{draft.title}</p>
                  <p className="text-xs text-muted-foreground">{draft.description}</p>
                  {draft.assignee && (
                    <p className="text-xs text-muted-foreground">负责人: {draft.assignee.displayName}</p>
                  )}
                </div>
                <div className="flex gap-2">
                  <button
                    onClick={() => handleConfirmDraft(draft.id)}
                    className="px-3 py-1 text-xs bg-green-100 text-green-700 rounded-md hover:bg-green-200"
                  >
                    确认
                  </button>
                  <button
                    onClick={() => handleRejectDraft(draft.id)}
                    className="px-3 py-1 text-xs bg-red-100 text-red-700 rounded-md hover:bg-red-200"
                  >
                    拒绝
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 纪要列表 */}
      <div className="space-y-2">
        {notes.length === 0 ? (
          <div className="text-center py-12 text-muted-foreground">
            <p>暂无会议纪要</p>
          </div>
        ) : (
          notes.map((note) => (
            <div key={note.id} className="p-4 bg-card rounded-lg border">
              <div className="flex items-center justify-between mb-2">
                <h3 className="text-sm font-medium">{note.title}</h3>
                <span className="text-xs text-muted-foreground">
                  {new Date(note.createdAt).toLocaleDateString()}
                </span>
              </div>
              <div className="text-sm text-muted-foreground whitespace-pre-wrap max-h-40 overflow-y-auto">
                {note.rawContent}
              </div>
              {note.extractedTaskIds.length > 0 && (
                <p className="text-xs text-muted-foreground mt-2">
                  已提取 {note.extractedTaskIds.length} 个任务
                </p>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  )
}


// ===== 看板总览 =====

function _BoardOverview({ projects }: { projects: Project[] }): React.ReactElement {
  return (
    <div className="space-y-6">
      <h2 className="text-lg font-medium">项目看板总览</h2>
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {projects.map((project) => (
          <ProjectCardOverview key={project.id} project={project} />
        ))}
      </div>
    </div>
  )
}

function ProjectCardOverview({ project }: { project: Project }): React.ReactElement {
  const [board, setBoard] = useState<KanbanBoard | null>(null)

  useEffect(() => {
    callProjectAPI<KanbanBoard>('getKanbanBoard', project.id)
      .then(setBoard)
      .catch(() => setBoard(null))
  }, [project.id])

  if (!board) return <div className="p-4 border rounded-lg animate-pulse">加载中...</div>

  /** 跨项目卡片按语义组汇总（自定义状态不影响统计口径） */
  const countByGroup = (group: ProjectTaskStateGroup): number =>
    board.columns
      .filter((col) => col.status.stateGroup === group)
      .reduce((sum, col) => sum + col.tasks.length, 0)

  return (
    <div className="p-4 bg-card rounded-lg border">
      <div className="flex items-center justify-between mb-3">
        <h3 className="font-medium text-sm">{project.title}</h3>
        <ProjectRiskBadge projectId={project.id} />
      </div>
      <div className="grid grid-cols-3 gap-2 text-center">
        <div className="p-2 bg-gray-50 rounded">
          <div className="text-lg font-semibold">{countByGroup('unstarted')}</div>
          <div className="text-xs text-muted-foreground">待处理</div>
        </div>
        <div className="p-2 bg-blue-50 rounded">
          <div className="text-lg font-semibold">{countByGroup('started')}</div>
          <div className="text-xs text-muted-foreground">进行中</div>
        </div>
        <div className="p-2 bg-green-50 rounded">
          <div className="text-lg font-semibold">{countByGroup('completed')}</div>
          <div className="text-xs text-muted-foreground">已完成</div>
        </div>
      </div>
    </div>
  )
}

// ===== 设置 =====

// ===== Brief 回执面板 =====

interface BriefReceiptItem {
  id: string
  taskId: string
  projectId: string
  unionId: string
  brief: string
  status: 'pending' | 'responded' | 'skipped'
  content?: string
  formUrl?: string
  createdAt: number
  respondedAt?: number
}

function BriefPanel({ projectId, tasks }: { projectId: string; tasks: Task[] }): React.ReactElement {
  const [receipts, setReceipts] = useState<BriefReceiptItem[]>([])
  const [isSending, setIsSending] = useState<string | null>(null)

  const loadReceipts = useCallback(async () => {
    try {
      const data = await callProjectAPI<BriefReceiptItem[]>('listBriefReceipts', projectId)
      setReceipts(data)
    } catch (err) {
      console.error('加载 Brief 回执失败:', err)
    }
  }, [projectId])

  React.useEffect(() => {
    loadReceipts()
  }, [loadReceipts])

  const taskTitleById = new Map(tasks.map((t) => [t.id, t.title]))

  const handleSendBrief = async (taskId: string) => {
    setIsSending(taskId)
    try {
      const receipt = await callProjectAPI<BriefReceiptItem | null>('sendBrief', taskId)
      if (receipt) {
        await loadReceipts()
      } else {
        alert('该任务不是核心任务或未分配负责人（含钉钉 unionId）')
      }
    } catch (err) {
      console.error('发送 Brief 失败:', err)
      alert('发送失败: ' + (err instanceof Error ? err.message : String(err)))
    } finally {
      setIsSending(null)
    }
  }

  const formatTime = (ts?: number) => ts ? new Date(ts).toLocaleString('zh-CN') : '-'

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-medium">Brief 回执 ({receipts.length})</h2>
        <p className="text-xs text-muted-foreground">
          核心任务（高优先级/高风险）创建后自动发送 Brief，同学填写回执后自动回写。
        </p>
      </div>

      {receipts.length === 0 && (
        <div className="p-8 text-center text-muted-foreground border rounded-lg">
          <p>暂无 Brief 回执</p>
          <p className="text-sm mt-1">在下方为任意核心任务手动发送 Brief，或创建高优先级任务自动触发</p>
        </div>
      )}

      <div className="space-y-2">
        {receipts.map((receipt) => (
          <div key={receipt.id} className="p-4 rounded-lg border bg-card space-y-2">
            <div className="flex items-center justify-between">
              <div className="text-sm font-medium">
                {taskTitleById.get(receipt.taskId) ?? `任务 ${receipt.taskId}`}
              </div>
              <span className={`text-xs px-2 py-0.5 rounded-full ${
                receipt.status === 'responded'
                  ? 'bg-green-500/15 text-green-700'
                  : receipt.status === 'skipped'
                    ? 'bg-gray-500/15 text-gray-600'
                    : 'bg-amber-500/15 text-amber-700'
              }`}>
                {receipt.status === 'responded' ? '已回执' : receipt.status === 'skipped' ? '已跳过' : '待回执'}
              </span>
            </div>
            <p className="text-xs text-muted-foreground whitespace-pre-wrap">{receipt.brief}</p>
            {receipt.status === 'responded' && (
              <div className="text-sm bg-green-500/5 rounded-md p-2 border border-green-500/20">
                <div className="text-xs text-green-700 mb-1">✅ 同学回执（{formatTime(receipt.respondedAt)}）：</div>
                {receipt.content}
              </div>
            )}
            <div className="text-xs text-muted-foreground">发送于 {formatTime(receipt.createdAt)}</div>
          </div>
        ))}
      </div>

      {/* 手动发送 Brief */}
      <div className="p-4 rounded-lg border border-dashed space-y-3">
        <div className="text-sm font-medium">手动发送/补发 Brief</div>
        <div className="flex flex-wrap gap-2">
          {tasks
            .filter((t) => t.status !== 'draft' && t.assignee)
            .slice(0, 20)
            .map((task) => (
              <button
                key={task.id}
                onClick={() => handleSendBrief(task.id)}
                disabled={isSending === task.id}
                className="px-3 py-1.5 text-xs border rounded-md hover:bg-muted disabled:opacity-50"
              >
                {isSending === task.id ? '发送中...' : task.title}
              </button>
            ))}
          {tasks.filter((t) => t.status !== 'draft' && t.assignee).length === 0 && (
            <p className="text-xs text-muted-foreground">当前没有已分配负责人的任务</p>
          )}
        </div>
      </div>
    </div>
  )
}
