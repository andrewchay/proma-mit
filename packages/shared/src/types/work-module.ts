/**
 * 工作模块 IPC 通道常量与类型定义（项目管理 / 日程管家 / 日历同步）
 *
 * 由 ~/LLM/PAA 的 project / schedule / calendar-sync 模块迁移而来。
 */

// ============================================
// 1. 日程管家 — Schedule
// ============================================

export const SCHEDULE_IPC_CHANNELS = {
  /** 获取日程事件列表 */
  LIST_EVENTS: 'schedule:list-events',
  /** 获取单个日程事件 */
  GET_EVENT: 'schedule:get-event',
  /** 创建日程事件 */
  CREATE_EVENT: 'schedule:create-event',
  /** 更新日程事件 */
  UPDATE_EVENT: 'schedule:update-event',
  /** 删除日程事件 */
  DELETE_EVENT: 'schedule:delete-event',
  /** 批量创建日程事件 */
  BULK_CREATE_EVENTS: 'schedule:bulk-create-events',
  /** 获取即将到期的事件 */
  GET_UPCOMING_EVENTS: 'schedule:get-upcoming-events',
  /** Agent 自然语言查询日程 */
  AGENT_QUERY: 'schedule:agent-query',
  /** 获取任务列表 */
  LIST_TASKS: 'schedule:list-tasks',
  /** 获取单个任务 */
  GET_TASK: 'schedule:get-task',
  /** 创建任务 */
  CREATE_TASK: 'schedule:create-task',
  /** 更新任务 */
  UPDATE_TASK: 'schedule:update-task',
  /** 更新任务状态 */
  UPDATE_TASK_STATUS: 'schedule:update-task-status',
  /** 删除任务 */
  DELETE_TASK: 'schedule:delete-task',
  /** 检测日程冲突 */
  DETECT_CONFLICTS: 'schedule:detect-conflicts',
  /** 获取展开后的重复日程 */
  LIST_EVENTS_EXPANDED: 'schedule:list-events-expanded',
  /** 解析自然语言日程 */
  PARSE_NLP: 'schedule:parse-nlp',
  /** 从自然语言创建日程 */
  CREATE_FROM_NLP: 'schedule:create-from-nlp',
} as const

export interface ScheduleEventInput {
  title: string
  description?: string
  startTime: string
  endTime: string
  allDay?: boolean
  location?: string
  category?: string
  tags?: string[]
  reminderMinutes?: number[]
  recurrence?: {
    frequency: 'daily' | 'weekly' | 'monthly' | 'yearly'
    interval?: number
    count?: number
    until?: string
    byDay?: string[]
  }
}

export interface ScheduleEventResult {
  id: string
  title: string
  description?: string
  startTime: string
  endTime: string
  allDay?: boolean
  location?: string
  category?: string
  tags?: string[]
  reminderMinutes?: number[]
  recurrence?: unknown
  source?: 'manual' | 'calendar-sync' | 'agent'
  createdAt: string
  updatedAt: string
}

export interface ScheduleFilterInput {
  startDate?: string
  endDate?: string
  category?: string
  tags?: string[]
  source?: string
  searchQuery?: string
}

export interface ScheduleAgentQueryInput {
  query: string
  userTimezone: string
  workHoursStart?: string
  workHoursEnd?: string
}

// ============================================
// 2. 日历同步 — Calendar Sync
// ============================================

export const CALENDAR_SYNC_IPC_CHANNELS = {
  /** 获取日历源列表 */
  LIST_SOURCES: 'calendar-sync:list-sources',
  /** 获取单个日历源 */
  GET_SOURCE: 'calendar-sync:get-source',
  /** 创建日历源 */
  CREATE_SOURCE: 'calendar-sync:create-source',
  /** 更新日历源 */
  UPDATE_SOURCE: 'calendar-sync:update-source',
  /** 删除日历源 */
  DELETE_SOURCE: 'calendar-sync:delete-source',
  /** 同步单个日历源 */
  SYNC_SOURCE: 'calendar-sync:sync-source',
  /** 同步所有日历源 */
  SYNC_ALL: 'calendar-sync:sync-all',
  /** 解决同步冲突 */
  RESOLVE_CONFLICT: 'calendar-sync:resolve-conflict',
  /** 获取上次同步时间 */
  GET_LAST_SYNC: 'calendar-sync:get-last-sync',
  /** 检查系统日历权限 */
  CHECK_PERMISSION: 'calendar-sync:check-permission',
  /** 请求系统日历权限 */
  REQUEST_PERMISSION: 'calendar-sync:request-permission',
  /** 读取系统日历 */
  READ_SYSTEM_CALENDAR: 'calendar-sync:read-system-calendar',
  /** 从系统日历同步 */
  SYNC_FROM_SYSTEM: 'calendar-sync:sync-from-system',
} as const

export interface CalendarSourceInput {
  name: string
  provider: 'google' | 'apple' | 'outlook' | 'local' | 'other'
  config: {
    clientId?: string
    credentialsPath: string
    calendarId?: string
    localPath?: string
  }
  enabled: boolean
  syncDirection: 'one-way-in' | 'one-way-out' | 'two-way'
}

export interface CalendarSourceResult {
  id: string
  name: string
  provider: string
  enabled: boolean
  syncDirection: string
  lastSyncAt?: string
  createdAt: string
}

export interface CalendarSyncResult {
  sourceId: string
  added: number
  updated: number
  deleted: number
  conflicts: number
  errors: string[]
  timestamp: string
}

// ============================================
// 3. 项目管理 — Project
// ============================================

export const PROJECT_IPC_CHANNELS = {
  // 项目 CRUD
  LIST_PROJECTS: 'project:list-projects',
  GET_PROJECT: 'project:get-project',
  GET_WEB_WATCH: 'project:get-web-watch',
  SAVE_WEB_WATCH: 'project:save-web-watch',
  RUN_WEB_WATCH: 'project:run-web-watch',
  LIST_WEB_WATCH_RUNS: 'project:list-web-watch-runs',
  GET_OWNER_EXTERNAL_SOURCES: 'project:get-owner-external-sources',
  GET_OWNER_EXTERNAL_OBSERVATION: 'project:get-owner-external-observation',
  ADD_OWNER_EXTERNAL_SOURCE: 'project:add-owner-external-source',
  REMOVE_OWNER_EXTERNAL_SOURCE: 'project:remove-owner-external-source',
  CHECK_OWNER_EXTERNAL_DOCUMENT: 'project:check-owner-external-document',
  SET_OWNER_DOCUMENT_WEBHOOK: 'project:set-owner-document-webhook',
  GET_WEB_CHANGE_OBSERVATION: 'project:get-web-change-observation',
  RECORD_WEB_OBSERVATION_FEEDBACK: 'project:record-web-observation-feedback',
  GET_WEB_OBSERVATION_QUALITY: 'project:get-web-observation-quality',
  /** 无费用规划草案入口：读取/保存都不创建执行授权或派发。 */
  GET_OWNER_EXECUTION_GRANT: 'project:get-owner-execution-grant',
  LIST_OWNER_EXECUTION_GRANT_HISTORY: 'project:list-owner-execution-grant-history',
  PREVIEW_OWNER_EXECUTION_GRANT_ISSUE: 'project:preview-owner-execution-grant-issue',
  CONFIRM_OWNER_EXECUTION_GRANT_ISSUE: 'project:confirm-owner-execution-grant-issue',
  PREVIEW_OWNER_EXECUTION_GRANT_REVOKE: 'project:preview-owner-execution-grant-revoke',
  CONFIRM_OWNER_EXECUTION_GRANT_REVOKE: 'project:confirm-owner-execution-grant-revoke',
  PREVIEW_OWNER_EXECUTION_GRANT_RENEWAL: 'project:preview-owner-execution-grant-renewal',
  CONFIRM_OWNER_EXECUTION_GRANT_RENEWAL: 'project:confirm-owner-execution-grant-renewal',
  GET_OWNER_EXECUTION_REVALIDATION: 'project:get-owner-execution-revalidation',
  LIST_OWNER_EXECUTION_REVALIDATION_HISTORY: 'project:list-owner-execution-revalidation-history',
  PREVIEW_OWNER_EXECUTION_REVALIDATION: 'project:preview-owner-execution-revalidation',
  SAVE_OWNER_EXECUTION_REVALIDATION: 'project:save-owner-execution-revalidation',
  GET_OWNER_TASK_MATERIALIZATION: 'project:get-owner-task-materialization',
  LIST_OWNER_TASK_MATERIALIZATION_HISTORY: 'project:list-owner-task-materialization-history',
  PREVIEW_OWNER_TASK_MATERIALIZATION: 'project:preview-owner-task-materialization',
  MATERIALIZE_OWNER_TASKS: 'project:materialize-owner-tasks',
  GET_OWNER_EXECUTION_PREPARATION: 'project:get-owner-execution-preparation',
  LIST_OWNER_EXECUTION_PREPARATION_HISTORY: 'project:list-owner-execution-preparation-history',
  LAUNCH_OWNER_PREPARED_EXECUTION: 'project:launch-owner-prepared-execution',
  SAVE_OWNER_EXECUTION_START_INTENT: 'project:save-owner-execution-start-intent',
  RESUME_OWNER_EXECUTION_START_INTENT: 'project:resume-owner-execution-start-intent',
  REFRESH_OWNER_DELIVERY_BROWSER: 'project:refresh-owner-delivery-browser',
  RETRY_OWNER_QUALITY_DECISION: 'project:retry-owner-quality-decision',
  RETRY_OWNER_MARKDOWN_REVIEW: 'project:retry-owner-markdown-review',
  SUPPLEMENT_OWNER_COUNTER_REVIEW: 'project:supplement-owner-counter-review',
  RECHECK_OWNER_DEVELOPMENT_WORKSPACE: 'project:recheck-owner-development-workspace',
  PREVIEW_OWNER_EXECUTION_PREPARATION: 'project:preview-owner-execution-preparation',
  SAVE_OWNER_EXECUTION_PREPARATION: 'project:save-owner-execution-preparation',
  PREPARE_OWNER_EXECUTION_ASSIGNMENT: 'project:prepare-owner-execution-assignment',
  LIST_OWNER_EXECUTION_ASSIGNMENT_RUNS: 'project:list-owner-execution-assignment-runs',
  GET_OWNER_AUTONOMOUS_SCHEDULE_STATUS: 'project:get-owner-autonomous-schedule-status',
  APPROVE_OWNER_ENDPOINT_CHECK: 'project:approve-owner-endpoint-check',
  GET_OWNER_DISPATCH_CONTROL: 'project:get-owner-dispatch-control',
  SET_OWNER_DISPATCH_CONTROL: 'project:set-owner-dispatch-control',
  LIST_OWNER_DISPATCH_CONTROL_EVENTS: 'project:list-owner-dispatch-control-events',
  PREVIEW_OWNER_EXECUTION_COMMAND_ACK: 'project:preview-owner-execution-command-ack',
  QUEUE_OWNER_EXECUTION_COMMAND: 'project:queue-owner-execution-command',
  LIST_OWNER_EXECUTION_COMMANDS: 'project:list-owner-execution-commands',
  DISPATCH_OWNER_EXECUTION_COMMAND: 'project:dispatch-owner-execution-command',
  CANCEL_QUEUED_OWNER_EXECUTION_COMMAND: 'project:cancel-queued-owner-execution-command',
  PREVIEW_OWNER_PREFLIGHT_RECONCILIATION: 'project:preview-owner-preflight-reconciliation',
  CONFIRM_OWNER_PREFLIGHT_RECONCILIATION: 'project:confirm-owner-preflight-reconciliation',
  GET_OWNER_RUNTIME_BINDING: 'project:get-owner-runtime-binding',
  ENSURE_OWNER_RUNTIME_BINDING: 'project:ensure-owner-runtime-binding',
  CREATE_OWNER_DEDICATED_WORKSPACE: 'project:create-owner-dedicated-workspace',
  SAVE_OWNER_RUNTIME_BINDING: 'project:save-owner-runtime-binding',
  PREPARE_OWNER_PLANNING: 'project:prepare-owner-planning',
  LIST_OWNER_PLANNING_RUNS: 'project:list-owner-planning-runs',
  GET_OWNER_PLANNING_CONTEXT: 'project:get-owner-planning-context',
  GET_OWNER_PLAN_DRAFT: 'project:get-owner-plan-draft',
  LIST_OWNER_PLAN_HISTORY: 'project:list-owner-plan-history',
  SAVE_OWNER_PLAN_DRAFT: 'project:save-owner-plan-draft',
  CONFIRM_OWNER_PLAN_DRAFT: 'project:confirm-owner-plan-draft',
  OWNER_MANAGEMENT_CHANGED: 'project:owner-management-changed',
  ANSWER_OWNER_MANAGEMENT_QUESTION: 'project:answer-owner-management-question',
  PREVIEW_OWNER_MANAGEMENT_DELEGATION: 'project:preview-owner-management-delegation',
  CONFIRM_OWNER_MANAGEMENT_DELEGATION: 'project:confirm-owner-management-delegation',
  GET_OWNER_MANAGEMENT_DELEGATION: 'project:get-owner-management-delegation',
  REVOKE_OWNER_MANAGEMENT_DELEGATION: 'project:revoke-owner-management-delegation',
  GET_OWNER_MANAGER_PROFILE: 'project:get-owner-manager-profile',
  SAVE_OWNER_MANAGER_PROFILE: 'project:save-owner-manager-profile',
  DELETE_OWNER_MANAGER_PROFILE: 'project:delete-owner-manager-profile',
  GET_OWNER_WORKBENCH: 'project:get-owner-workbench',
  GET_OWNER_AUDIT: 'project:get-owner-audit',
  SAVE_OWNER_AUDIT: 'project:save-owner-audit',
  GET_OWNER_MANAGEMENT: 'project:get-owner-management',
  LIST_OWNER_PUBLICATIONS: 'project:list-owner-publications',
  LIST_OWNER_REWORK_REPLAYS: 'project:list-owner-rework-replays',
  RUN_OWNER_REWORK_REPLAY: 'project:run-owner-rework-replay',
  DECIDE_OWNER_REWORK_REPLAY: 'project:decide-owner-rework-replay',
  PREPARE_OWNER_PUBLICATION: 'project:prepare-owner-publication',
  APPROVE_OWNER_PUBLICATION: 'project:approve-owner-publication',
  PREVIEW_OWNER_DESIGN_SYSTEM_INSTALL: 'project:preview-owner-design-system-install',
  INSTALL_OWNER_DESIGN_SYSTEM: 'project:install-owner-design-system',
  CONFIRM_OWNER_TEAM_WORKSPACE_ACCESS: 'project:confirm-owner-team-workspace-access',
  SEND_OWNER_MANAGEMENT_MESSAGE: 'project:send-owner-management-message',
  /** 用户显式要求按当前已确认方案重新安排人员；消耗既有管理额度。 */
  RETAKE_OWNER_ASSIGNMENT: 'project:retake-owner-assignment',
  DECIDE_OWNER_CONVERSATION_CHANGE: 'project:decide-owner-conversation-change',
  SET_OWNER_MANAGEMENT_STATUS: 'project:set-owner-management-status',
  CANCEL_OWNER_SCHEDULED_FOLLOW_UP: 'project:cancel-owner-scheduled-follow-up',
  SAVE_OWNER_FOLLOW_UP: 'project:save-owner-follow-up',
  OPEN_OWNER_AGENT_HANDOFF: 'project:open-owner-agent-handoff',
  GET_OWNER_AGENT_HANDOFF: 'project:get-owner-agent-handoff',
  RETURN_OWNER_AGENT_HANDOFF: 'project:return-owner-agent-handoff',
  GET_OWNER_GOAL_DRAFT: 'project:get-owner-goal-draft',
  SAVE_OWNER_GOAL_DRAFT: 'project:save-owner-goal-draft',
  CREATE_PROJECT: 'project:create-project',
  UPDATE_PROJECT: 'project:update-project',
  ARCHIVE_PROJECT: 'project:archive-project',
  RESTORE_PROJECT: 'project:restore-project',
  LIST_TASK_ARRANGEMENT_SUGGESTIONS: 'project:list-task-arrangement-suggestions',
  APPLY_TASK_ARRANGEMENT_SUGGESTION: 'project:apply-task-arrangement-suggestion',
  DELETE_PROJECT: 'project:delete-project',
  /** 项目列表手动拖拽排序：入参为按展示顺序排列的项目 id 数组 */
  REORDER_PROJECTS: 'project:reorder-projects',
  // 任务 CRUD
  LIST_TASKS: 'project:list-tasks',
  GET_TASK: 'project:get-task',
  CREATE_TASK: 'project:create-task',
  UPDATE_TASK: 'project:update-task',
  DELETE_TASK: 'project:delete-task',
  // 子任务
  CREATE_SUB_TASK: 'project:create-sub-task',
  LIST_SUB_TASKS: 'project:list-sub-tasks',
  // 独立执行 subTask（区别于 WBS 子 Task）
  CREATE_EXECUTION_SUB_TASK: 'project:create-execution-sub-task',
  LIST_EXECUTION_SUB_TASKS: 'project:list-execution-sub-tasks',
  UPDATE_EXECUTION_SUB_TASK: 'project:update-execution-sub-task',
  DELETE_EXECUTION_SUB_TASK: 'project:delete-execution-sub-task',
  LIST_DINGTALK_TODO_RETRIES: 'project:list-dingtalk-todo-retries',
  RETRY_DINGTALK_TODO: 'project:retry-dingtalk-todo',
  /** 丢弃一条孤儿/卡死的 outbox 重试（PH2 修复） */
  DISMISS_OUTBOX_EVENT: 'project:dismiss-outbox-event',
  // 任务依赖与阻塞
  LIST_TASK_DEPENDENCIES: 'project:list-task-dependencies',
  CREATE_TASK_DEPENDENCY: 'project:create-task-dependency',
  DELETE_TASK_DEPENDENCY: 'project:delete-task-dependency',
  LIST_TASK_BLOCKERS: 'project:list-task-blockers',
  /** Project Pilot 只读对账；不能据此派发员工或启动模型。 */
  OBSERVE_PILOT: 'project:observe-pilot',
  /** 同一次权威观察中的项目状态和当前候选。 */
  GET_PILOT_OVERVIEW: 'project:get-pilot-overview',
  LIST_PILOT_INBOX: 'project:list-pilot-inbox',
  RESOLVE_PILOT_APPROVAL: 'project:resolve-pilot-approval',
  /** 读取 Pilot 策略、预检和活动授权；只读。 */
  GET_PILOT_CONTROL: 'project:get-pilot-control',
  /** 保存始终 paused 的 Pilot 策略草案；不会发行授权。 */
  SAVE_PILOT_POLICY_DRAFT: 'project:save-pilot-policy-draft',
  /** 冻结待确认的活动授权影响面；只读。 */
  PREVIEW_PILOT_GRANT: 'project:preview-pilot-grant',
  /** 按已冻结指纹发行活动授权；不派发或调用模型。 */
  CONFIRM_PILOT_GRANT: 'project:confirm-pilot-grant',
  /** 冻结暂停活动授权会取消或影响的命令。 */
  PREVIEW_PILOT_GRANT_PAUSE: 'project:preview-pilot-grant-pause',
  /** 用户逐项确认后撤权并取消未启动命令。 */
  CONFIRM_PILOT_GRANT_PAUSE: 'project:confirm-pilot-grant-pause',
  LIST_PROJECT_WORK_ITEMS: 'project:list-project-work-items',
  LIST_MY_WORK: 'project:list-my-work',
  /** PH2-⑤：我发起/指派的任务 */
  LIST_TASKS_CREATED_BY: 'project:list-tasks-created-by',
  /** 日程视图：跨项目轻量任务（有 dueDate 且未完成） */
  LIST_ALL_PROJECT_TASKS_LITE: 'project:list-all-project-tasks-lite',
  /** AI 员工执行回写/活动变化 → 通知前端刷新项目数据（main→renderer） */
  TASK_ACTIVITY_CHANGED: 'project:task-activity-changed',
  LIST_PROJECT_ALERTS: 'project:list-project-alerts',
  LIST_PROJECT_ACTIVITIES: 'project:list-project-activities',
  GENERATE_PROJECT_SUMMARY: 'project:generate-summary',
  LIST_PROJECT_TEMPLATES: 'project:list-templates',
  CREATE_PROJECT_TEMPLATE: 'project:create-template',
  APPLY_PROJECT_TEMPLATE: 'project:apply-template',
  SEND_PROJECT_SUMMARY_DINGTALK: 'project:send-summary-dingtalk',
  SEND_PROJECT_SUMMARY_FEISHU: 'project:send-summary-feishu',
  // 任务草稿
  CREATE_TASK_DRAFT: 'project:create-task-draft',
  CONFIRM_TASK_DRAFT: 'project:confirm-task-draft',
  REJECT_TASK_DRAFT: 'project:reject-task-draft',
  // 会议纪要
  IMPORT_MEETING_NOTE: 'project:import-meeting-note',
  LIST_MEETING_NOTES: 'project:list-meeting-notes',
  GET_MEETING_NOTE: 'project:get-meeting-note',
  IMPORT_AND_EXTRACT: 'project:import-and-extract',
  // 钉钉文档自动拉取 → 任务提取
  FETCH_DINGTALK_DOC: 'project:fetch-dingtalk-doc',
  FETCH_FEISHU_DOC: 'project:fetch-feishu-doc',
  // Brief 回执
  LIST_BRIEF_RECEIPTS: 'project:list-brief-receipts',
  LIST_BRIEF_RECEIPTS_BY_TASK: 'project:list-brief-receipts-by-task',
  SEND_BRIEF: 'project:send-brief',
  TEST_DINGTALK_CONNECTION: 'project:test-dingtalk-connection',
  TEST_FEISHU_CONNECTION: 'project:test-feishu-connection',
  // 看板与进度
  GET_KANBAN_BOARD: 'project:get-kanban-board',
  GET_PROJECT_PROGRESS: 'project:get-project-progress',
  // 任务状态定义（State 分组，借鉴 Plane：跨状态逻辑只认语义组）
  LIST_TASK_STATUSES: 'project:list-task-statuses',
  CREATE_TASK_STATUS: 'project:create-task-status',
  UPDATE_TASK_STATUS: 'project:update-task-status',
  DELETE_TASK_STATUS: 'project:delete-task-status',
  REORDER_TASK_STATUSES: 'project:reorder-task-statuses',
  // 任务拖拽排序（中点法；一次拖拽可同时改状态与位置）
  REORDER_TASK: 'project:reorder-task',
  // 任务级 token 配额：查询任务关联执行的累计消耗（配额刹车依据）
  GET_TASK_TOKEN_USAGE: 'project:get-task-token-usage',
  // 项目级 AI 成本聚合：本项目所有 agent 执行的 token/费用（按员工分组）
  GET_PROJECT_AI_COST: 'project:get-project-ai-cost',
  // 用户映射
  SAVE_USER_MAPPING: 'project:save-user-mapping',
  GET_USER_MAPPING: 'project:get-user-mapping',
  LIST_USER_MAPPINGS: 'project:list-user-mappings',
  DELETE_USER_MAPPING: 'project:delete-user-mapping',
  // 外部同步
  SYNC_TASK: 'project:sync-task',
  GET_SYNC_STATUS: 'project:get-sync-status',
  // 风险评估
  ASSESS_TASK_RISK: 'project:assess-task-risk',
  SAVE_COMPLETION_NOTES: 'project:save-completion-notes',
  // 外部轮询
  POLL_START: 'project:poll-start',
  POLL_STOP: 'project:poll-stop',
  POLL_STATUS_CHANGED: 'project:poll-status-changed',
  // 项目风险报告
  GENERATE_RISK_REPORT: 'project:generate-risk-report',
  // 外部通讯录搜索
  SEARCH_CONTACTS_ALL: 'project:search-contacts-all',
  // 成员同步（PH1-A）
  SYNC_MEMBERS_ALL: 'project:sync-members-all',
  SYNC_MEMBERS_FEISHU: 'project:sync-members-feishu',
  SYNC_MEMBERS_DINGTALK: 'project:sync-members-dingtalk',
  LIST_MEMBERS: 'project:list-members',
  GET_MEMBER: 'project:get-member',
  /** 按名字确保成员存在（不存在则建 human 成员），供任务指派统一写 member_id */
  ENSURE_MEMBER_BY_NAME: 'project:ensure-member-by-name',
  // 成员目录聚合（PH1-B）
  LIST_MEMBER_DIRECTORY: 'project:list-member-directory',
  COUNT_MEMBER_DIRECTORY: 'project:count-member-directory',
  // Project ↔ AgentWorkspace 多对多绑定（仅授权关系，不自动共享资料）
  BIND_WORKSPACE: 'project:bind-workspace',
  UNBIND_WORKSPACE: 'project:unbind-workspace',
  LIST_PROJECT_WORKSPACES: 'project:list-project-workspaces',
  LIST_WORKSPACE_PROJECTS: 'project:list-workspace-projects',
  LIST_WORKSPACE_FILE_CHANGES: 'project:list-workspace-file-changes',
  OPEN_WORKSPACE_FILE_PREVIEW: 'project:open-workspace-file-preview',
  GET_WORKSPACE_GIT_DIFF: 'project:get-workspace-git-diff',
  LIST_WORKSPACE_COLLABORATION_RUNS: 'project:list-workspace-collaboration-runs',
  GET_FILE_CHANGE_POLICY: 'project:get-file-change-policy',
  SET_FILE_CHANGE_POLICY: 'project:set-file-change-policy',
} as const

export interface ProjectWorkspaceFileChange {
  path: string
  kind: 'added' | 'modified' | 'deleted' | 'renamed'
  observedAt: number
  previousPath?: string
  evidence?: 'content' | 'metadata' | 'matching_digest'
}

export interface ProjectFileChangePolicy { revision: string; enabledAt: number }

export type ProjectWorkspaceGitDiff = { status: 'available'; text: string } | { status: 'unavailable'; reason: string }

export interface WorkspaceCollaborationBranch {
  sessionId: string
  title: string
  goal?: string
  status: import('./agent').AgentDelegationStatus | 'blocked'
  blockers: string[]
  completedAt?: number
  output?: string
  artifacts?: string[]
}

export interface WorkspaceCollaborationRun {
  id: string
  parentSessionId: string
  title: string
  startedAt: number
  updatedAt: number
  legacy: boolean
  branches: WorkspaceCollaborationBranch[]
  artifactReadFailed?: boolean
}

export interface ProjectWorkspaceFileChangesView {
  changes: ProjectWorkspaceFileChange[]
  lastScannedAt: number | null
  baselineReset?: { at: number; reason: 'initial' | 'ignore_changed' } | null
  scanError: string | null
  watching: boolean
}

/** Project ↔ AgentWorkspace 绑定记录：正式绑定仅表示授权，不代表资料共享 */
export interface ProjectWorkspaceBinding {
  projectId: string
  workspaceId: string
  createdAt: number
}

export interface ProjectInput {
  title: string
  description: string
}

export interface ProjectUpdateInput {
  title?: string
  description?: string
  status?: 'planning' | 'active' | 'completed' | 'cancelled'
}

export interface TaskInput {
  title: string
  description: string
  assignee?: { userId: string; displayName: string }
  /** 负责人对应的统一成员目录 ID（优先于自由文本 assignee） */
  assigneeMemberId?: string
  priority?: 'low' | 'medium' | 'high' | 'critical'
  dueDate?: number
  /** 父任务 ID，存在时该任务即为子任务 */
  parentId?: string
  /** AI 员工执行 token 配额（可选）：累计消耗超限即中止执行，任务回退待处理 */
  tokenBudget?: number
}

export interface SubTaskInput {
  id: string
  title: string
  status: 'pending' | 'completed'
  createdAt: number
}

export interface TaskUpdateInput {
  title?: string
  description?: string
  assignee?: { userId: string; displayName: string }
  priority?: 'low' | 'medium' | 'high' | 'critical'
  /** 任务状态 id：预置六态（draft/pending/in_progress/paused/completed/cancelled）或项目自定义状态 id */
  status?: string
  dueDate?: number
  subTasks?: SubTaskInput[]
  /** 父任务 ID，用于建立/解除父子关联 */
  parentId?: string | null
  /** AI 员工执行 token 配额（可选）：累计消耗超限即中止执行 */
  tokenBudget?: number
}

export interface CreateSubTaskInput {
  title: string
  description?: string
  assignee?: { userId: string; displayName: string }
  priority?: 'low' | 'medium' | 'high' | 'critical'
  dueDate?: number
}

export interface ListTasksFilterInput {
  status?: string
  /** 按语义组过滤（backlog/unstarted/started/completed/cancelled/triage） */
  statusGroup?: 'backlog' | 'unstarted' | 'started' | 'completed' | 'cancelled' | 'triage'
  assigneeUserId?: string
  includeSubTasks?: boolean
  includeDrafts?: boolean
}

/** 项目级 AI 成本聚合（配额总览）：按员工分组的 token/费用消耗 */
export interface ProjectAiCostResult {
  projectId: string
  totalTokens: number
  totalCostUsd: number
  /** 有配额且已超限的任务清单（配额刹车记录） */
  overBudgetTasks: Array<{ taskId: string; title: string; budget: number; used: number }>
  /** 按员工分组的消耗 */
  byAgent: Array<{ agentId: string; agentName: string; tokens: number; costUsd: number; taskCount: number }>
}

/** 任务拖拽排序输入：位置由邻居表达（after=落点上方邻居/before=落点下方邻居，都不给=追加到列尾；两邻居分别定位，任一命中即采用），跨列时给 newStatusId */
export interface ReorderTaskInput {
  afterTaskId?: string
  beforeTaskId?: string
  newStatusId?: string
}

/** 排序结果：被移动任务 + 触发整列重编号时一并改写的任务（task 结构与主进程 Task 对齐，见 preload 泛型） */
export interface ReorderTaskResult {
  task: unknown
  rewrittenTasks: unknown[]
}

export interface MeetingNoteInput {
  title: string
  rawContent: string
}

export interface UserMappingInput {
  paaUserId: string
  feishuUserId?: string
  dingtalkUserId?: string
  displayName: string
  feishuUnionId?: string
  dingTalkUnionId?: string
}

/** 状态语义组（与主进程 project-types.TaskStateGroup 对齐） */
export type ProjectTaskStateGroup = 'backlog' | 'unstarted' | 'started' | 'completed' | 'cancelled' | 'triage'

/** 项目任务状态定义（每项目独立可自定义；预置六态 id 固定为 draft/pending/in_progress/paused/completed/cancelled） */
export interface ProjectTaskStatus {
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

export interface ProjectTaskStatusInput {
  name: string
  stateGroup: ProjectTaskStateGroup
  color?: string
  wipLimit?: number
  afterStatusId?: string
}

export interface ProjectTaskStatusUpdateInput {
  name?: string
  stateGroup?: ProjectTaskStateGroup
  color?: string
  wipLimit?: number
}

/** 看板列：一个状态 + 该状态下的任务 */
export interface KanbanColumnResult {
  status: ProjectTaskStatus
  tasks: unknown[]
}

export interface KanbanBoardResult {
  columns: KanbanColumnResult[]
}

export interface ProjectProgressResult {
  total: number
  completed: number
  percentage: number
}

// ============================================
// 4. AI 员工（Agent Employee）— P0
// ============================================

/** 非代码任务准备不是执行授权，requestId供持久化幂等。 */
export interface PrepareControlledTaskInput {
  requestId: string
  projectId: string
  employeeId: string
  workspaceId: string
  title: string
  description: string
  priority?: 'low' | 'medium' | 'high' | 'critical'
}
export interface ControlledTaskStartPreview {
  /** 仅Owner已冻结的JSON资料；无岗位全文/文件/历史/凭据。费用确认不保证金额硬上限。 */
  ownerPlanning?: { purpose: 'owner_planning' | 'owner_execution_assignment'; linkId: string; ownerName: string; bindingRevision: number; goalRevision: number; planRevision: number; contextFingerprint: string; promptHash: string; protocolVersion: import('./project-owner').OwnerPlanningLink['protocolVersion']; assignmentProtocolVersion?: '2'; reasoningEffort?: 'low'; maxRequests: 1; maxOutputTokens: 4096 | 8192 | 32768; systemPrompt: string; userPrompt: string; context: import('./project-owner').ProjectOwnerPlanningContext; assignmentContext?: import('./project-owner').OwnerExecutionAssignmentContext; managementSupported: boolean; costs: 'unknown_no_hard_cap' }
  taskId: string
  previewHash: string
  expiresAt: number
  title: string
  description: string
  requestedPermissions: string[]
  employeeName: string
  channelName: string
  modelId: string
  runtime: string
  workspaceName: string
  permissionMode: 'safe' | 'auto'
}
export interface StartControlledTaskInput {
  taskId: string
  previewHash: string
  acknowledgeModelCosts: boolean
}
export interface ControlledTaskStartResult {
  taskId: string
  executionId: string
  status: string
}
export const AGENT_EMPLOYEE_IPC_CHANNELS = {
  PREPARE_CONTROLLED_TASK: 'agent-employee:prepare-controlled-task',
  PREVIEW_CONTROLLED_TASK_START: 'agent-employee:preview-controlled-task-start',
  START_CONTROLLED_TASK: 'agent-employee:start-controlled-task',
  /** AI 员工列表 */
  LIST_EMPLOYEES: 'agent-employee:list',
  /** 获取单个 AI 员工 */
  GET_EMPLOYEE: 'agent-employee:get',
  /** 创建 AI 员工 */
  CREATE_EMPLOYEE: 'agent-employee:create',
  /** 更新 AI 员工 */
  UPDATE_EMPLOYEE: 'agent-employee:update',
  /** 删除 AI 员工 */
  DELETE_EMPLOYEE: 'agent-employee:delete',
  /** 查询某任务/子任务的执行记录 */
  LIST_EXECUTIONS_BY_ENTITY: 'agent-employee:list-executions-by-entity',
  /** 查询某 AI 员工的执行记录 */
  LIST_EXECUTIONS_BY_AGENT: 'agent-employee:list-executions-by-agent',
  /** 停止仍在排队或运行中的执行；不会删除 worktree 或交付证据。 */
  CANCEL_EXECUTION: 'agent-employee:cancel-execution',
  /** 查询员工能力版本。 */
  LIST_CAPABILITY_VERSIONS: 'agent-employee:list-capability-versions',
  /** 查询员工可审计学习样本。 */
  LIST_LEARNING_SAMPLES: 'agent-employee:list-learning-samples',
  /** 人工排除一条样本，禁止其进入演化输入。 */
  EXCLUDE_LEARNING_SAMPLE: 'agent-employee:exclude-learning-sample',
  /** 审核学习样本摘要并更新脱敏状态。 */
  REVIEW_LEARNING_SAMPLE: 'agent-employee:review-learning-sample',
  /** 查询按冻结版本归因的生产观察摘要。 */
  GET_CAPABILITY_OBSERVATIONS: 'agent-employee:get-capability-observations',
  /** 带原因人工回滚当前 active 版本。 */
  ROLLBACK_CAPABILITY_VERSION: 'agent-employee:rollback-capability-version',
  /** 查询能力版本回滚审计。 */
  LIST_CAPABILITY_ROLLBACK_AUDITS: 'agent-employee:list-capability-rollback-audits',
  /** 稳定渠道的员工能力审批读取和决定。 */
  LIST_CAPABILITY_APPROVALS: 'agent-employee:list-capability-approvals',
  RESOLVE_CAPABILITY_APPROVAL: 'agent-employee:resolve-capability-approval',
  /** 手动运行受控评测；通过门禁后只创建待审批候选。 */
  RUN_CAPABILITY_EVALUATION: 'agent-employee:run-capability-evaluation',
  /** 查询带时间窗的版本健康指标。 */
  GET_CAPABILITY_HEALTH: 'agent-employee:get-capability-health',
  /** 查询 Canary 分流配置。 */
  LIST_CAPABILITY_CANARY: 'agent-employee:list-capability-canary',
  /** 显式启用 Canary 分流（默认关闭）。 */
  ENABLE_CAPABILITY_CANARY: 'agent-employee:enable-capability-canary',
  /** 关闭或暂停 Canary 分流；不自动回滚版本。 */
  DISABLE_CAPABILITY_CANARY: 'agent-employee:disable-capability-canary',
  /** 研发任务 Review：读取任务评审汇总（任务/范围/执行/交付版本/可选决策）。 */
  GET_TASK_REVIEW: 'agent-employee:get-task-review',
  /** AI 任务前置检查：只读返回用户可读阻塞列表与阶段（R-P0-08）。 */
  GET_TASK_READINESS: 'agent-employee:get-task-readiness',
  /** 研发任务 Review：读取冻结快照中某文件的新旧内容。 */
  GET_SNAPSHOT_DIFF: 'agent-employee:get-snapshot-diff',
  /** 文件委派：新建或关联任务并写入研发范围（不派发执行）。 */
  PREPARE_FILE_DELEGATION: 'agent-employee:prepare-file-delegation',
  /** 研发返工：记录人工意见并幂等派发（沿用原会话/worktree）。 */
  REQUEST_CHANGES: 'agent-employee:request-changes',
  /** 人工验收通过：当前操作人为 local-user，必须是交付版本登记的验收人。 */
  ACCEPT_DELIVERY: 'agent-employee:accept-delivery',
  /** 人工退回交付版本（不删除历史）。 */
  REJECT_DELIVERY: 'agent-employee:reject-delivery',
  /** 运行一次受控验证（命令必须命中任务范围白名单）。 */
  RUN_VALIDATION: 'agent-employee:run-validation',
  /** 列出任务的验证记录。 */
  LIST_VALIDATIONS: 'agent-employee:list-validations',
  /** 预检并准备应用操作（不下发写入）。 */
  PREPARE_APPLY: 'agent-employee:prepare-apply',
  /** 确认应用（二次校验后写入，保留为未提交改动）。 */
  CONFIRM_APPLY: 'agent-employee:confirm-apply',
  /** 人工拒绝本次应用并持久记录；不写入仓库。 */
  REJECT_APPLY: 'agent-employee:reject-apply',
  /** 查询应用操作状态与恢复分类。 */
  GET_APPLY_STATUS: 'agent-employee:get-apply-status',
  /** 查询能力版本依赖关系（显式 ID）。 */
  GET_CAPABILITY_DEPENDENCY_GRAPH: 'agent-employee:get-capability-dependency-graph',
  /** 在保存前校验一组组合能力，不写入任何数据。 */
  PREVIEW_CAPABILITY_CONFLICTS: 'agent-employee:preview-capability-conflicts',
  /** 读取治理策略配置。 */
  GET_GOVERNANCE_POLICY: 'agent-employee:get-governance-policy',
  /** 更新治理策略配置并记录变更审计。 */
  UPDATE_GOVERNANCE_POLICY: 'agent-employee:update-governance-policy',
  /** 读取治理策略变更审计。 */
  LIST_GOVERNANCE_AUDITS: 'agent-employee:list-governance-audits',
  /** 预览样本保留期影响，不删除数据。 */
  PREVIEW_SAMPLE_RETENTION: 'agent-employee:preview-sample-retention',
  /** 显式删除指定样本；调用方需先展示预览并确认。 */
  DELETE_LEARNING_SAMPLES: 'agent-employee:delete-learning-samples',
  /** 读取能力演化运营台账。 */
  GET_EVOLUTION_LEDGER: 'agent-employee:get-evolution-ledger',
  /** 导出脱敏演化包（不含样本摘要、路径、密钥）。 */
  EXPORT_EVOLUTION_PACKAGE: 'agent-employee:export-evolution-package',
  /** 校验导入包；不自动激活任何内容。 */
  VALIDATE_EVOLUTION_PACKAGE: 'agent-employee:validate-evolution-package',
  /** 预览回滚影响，不修改数据。 */
  PREVIEW_CAPABILITY_ROLLBACK: 'agent-employee:preview-capability-rollback',
  /** 读取版本健康告警。 */
  GET_CAPABILITY_ALERTS: 'agent-employee:get-capability-alerts',
  /** 扫描样本摘要中的疑似敏感内容（只提示）。 */
  SCAN_SAMPLE_CONTENT: 'agent-employee:scan-sample-content',
  /** 读取评测定义版本历史。 */
  LIST_BENCHMARK_VERSION_HISTORY: 'agent-employee:list-benchmark-version-history',
  /** 读取或更新周期扫描调度（默认关闭）。 */
  GET_SCAN_SCHEDULE: 'agent-employee:get-scan-schedule',
  UPDATE_SCAN_SCHEDULE: 'agent-employee:update-scan-schedule',
  /** 立即运行一次到点扫描（仅本地只读）。 */
  RUN_SCAN_IF_DUE: 'agent-employee:run-scan-if-due',
} as const

export interface CreateAgentEmployeeInput {
  name: string
  role: string
  /** 由用户从岗位模板明确选择时记录；不从 role 文本推断。 */
  roleTemplateId?: string
  avatar?: string
  description: string
  runtime?: 'proma' | 'ai-sdk' | 'pi' | 'claude'
  channelId: string
  modelId?: string
  /** 兼容旧档案的单个默认工作区；新配置优先使用 workspaceIds。 */
  workspaceId?: string
  /** AI 员工作为角色可服务的工作区集合；执行任务须从中明确选择。 */
  workspaceIds?: string[]
  /** development 使用 Git worktree；controlled 为非代码受控配置；缺省兼容旧普通员工。 */
  executionProfile?: 'general' | 'development' | 'controlled'
  /** 研发/受控配置的 Runtime 权限；safe 沿用限制（研发有 worktree 写入豁免），auto 仍可能等待审批。 */
  permissionMode?: 'safe' | 'auto'
  workflowId?: string
  systemPrompt?: string
  skills?: string[]
}

export interface AgentEmployeeCapabilityObservationResult {
  versionId: string
  executionCount: number
  completedCount: number
  failedCount: number
  cancelledCount: number
  staleCount: number
  acceptedSamples: number
  changesRequestedSamples: number
  failedSamples: number
  cancelledSamples: number
  pendingSamples: number
  sanitizedSamples: number
  excludedSamples: number
  lastExecutedAt?: number
}

export interface AgentEmployeeCapabilityRollbackAuditResult {
  id: string
  agentId: string
  scope: 'role' | 'workspace'
  workspaceId?: string
  fromVersionId: string
  toVersionId?: string
  reason: string
  actorId: string
  createdAt: number
}

export interface AgentEmployeeCapabilityHealthResult {
  versionId: string
  windowDays: number
  executionCount: number
  reworkRate: number | null
  failureRate: number | null
  cancellationRate: number | null
  decidedSampleCount: number
  executionDecidedSampleCount: number
  humanJudgmentEligibleCount: number
  humanAcceptedCount: number
  humanChangesRequestedCount: number
  sampleSufficient: boolean
  executionSampleSufficient: boolean
  reworkNoiseFloor: number | null
  historicalReworkRate: number | null
  noiseFloorMode: 'historical' | 'fixed_fallback'
  noiseFloorWindowCount: number
  reworkDeltaExceedsNoiseFloor: boolean | null
  lastExecutedAt?: number
  comparisonVersionId?: string
  reworkRateDelta?: number | null
  failureRateDelta?: number | null
  comparisonComparable: boolean
}

export interface AgentEmployeeCanaryConfigResult {
  agentId: string
  scope: 'role' | 'workspace'
  workspaceId?: string
  candidateVersionId: string
  percent: number
  enabled: boolean
  maxFailureRate: number
  maxReworkRate: number
  pausedAt?: number
  pausedReason?: string
  createdAt: number
  updatedAt: number
}

export interface CapabilityConflictFindingResult {
  severity: 'blocking' | 'advisory'
  code: 'governance_override' | 'contradictory_constraint' | 'duplicate_rule'
  message: string
  evidence: string
}

export interface AgentEmployeeCapabilityDependencyGraphResult {
  nodes: Array<{ id: string; scope: string; workspaceId?: string; versionNumber: number; status: string; parentVersionId?: string }>
  blockedBy: Array<{ workspaceVersionId: string; roleVersionId: string }>
}

export interface EmployeeCapabilityGovernancePolicyResult {
  minSanitizedSamples: number
  cooldownDays: number
  dailyRecommendationBudget: number
  maxConcurrentEvaluations: number
  maxCanaryPercent: number
  defaultMaxFailureRate: number
  defaultMaxReworkRate: number
  sampleRetentionDays: number | null
  auditRetentionDays: number | null
}

export interface EmployeeCapabilityGovernanceAuditResult {
  id: string
  field: string
  previousValue: number | null
  nextValue: number | null
  actorId: string
  createdAt: number
}

export interface AgentEmployeeSampleRetentionPreviewResult {
  total: number
  expired: number
  expiredIds: string[]
  cutoff?: number
}

export interface AgentEmployeeEvolutionLedgerEntryResult {
  agentId: string
  agentName: string
  versions: { total: number; active: number; superseded: number; rolledBack: number }
  samples: { total: number; pending: number; sanitized: number; excluded: number; cancelled: number }
  decisions: { approved: number; rejected: number; pending: number }
  rollbacks: number
  observations: { executionCount: number; reworkRate: number | null; failureRate: number | null; decidedSampleCount: number; executionDecidedSampleCount: number; sampleSufficient: boolean; executionSampleSufficient: boolean; reworkNoiseFloor: number | null; historicalReworkRate: number | null; noiseFloorMode: 'historical' | 'fixed_fallback'; noiseFloorWindowCount: number }
  evaluationCostUsd: number
  reviewEffortProxy: number
}

export interface AgentEmployeeEvolutionLedgerResult {
  windowDays: number
  generatedAt: number
  entries: AgentEmployeeEvolutionLedgerEntryResult[]
  totals: { approved: number; rejected: number; pending: number; rollbacks: number; sanitizedSamples: number; evaluationCostUsd: number }
  disclaimer: string
}

export interface EvolutionPackageValidationResult {
  ok: boolean
  reason?: string
  summary?: { agentCount: number; versionCount: number; candidateCount: number; sanitizedSampleCount: number; note: string }
}

export interface AgentEmployeeCapabilityRollbackPreviewResult {
  versionId: string
  scope: 'role' | 'workspace'
  workspaceId?: string
  targetVersionId?: string
  targetVersionNumber?: number
  targetIsBaseline: boolean
  activeExecutionCount: number
  dependentWorkspaceVersionCount: number
  historicalExecutionsUnaffected: true
  note: string
}

export interface AgentEmployeeCapabilityAlertResult {
  code: 'consecutive_failures' | 'rework_spike' | 'stale_observation'
  severity: 'info' | 'warning'
  versionId: string
  message: string
  evidence: string
}

export interface SampleSensitiveFindingResult {
  kind: 'absolute_path' | 'credential' | 'email' | 'url_with_credentials' | 'session_reference' | 'long_token'
  message: string
  excerpt: string
}

export interface BenchmarkVersionHistoryEntryResult {
  snapshot: { version: number; rubricVersion: number; cases: string[]; heldOutCases: string[]; targetType: string; targetAgentId: string; targetScope?: string; targetWorkspaceId?: string }
  recordedAt: number
  driftReasons: string[]
  latestScore?: number | null
}

export interface EmployeeCapabilityScanScheduleResult {
  enabled: boolean
  intervalHours: number
  lastRunAt?: number
  updatedAt: number
}

export interface RunAgentEmployeeCapabilityEvaluationInput {
  agentId: string
  /** 用户显式选定的迁移来源。留空时运行普通能力评测。 */
  sourceAgentId?: string
  scope: 'role' | 'workspace'
  workspaceId?: string
  channelId: string
  modelId: string
  judgeChannelId?: string
  judgeModelId?: string
  maxRounds?: number
}

export interface AgentEmployeeCapabilityEvaluationResult {
  benchmarkId: string
  benchmarkSplitHash: string
  baselineScore: number
  finalScore: number
  heldOutBaselineScore: number | null
  heldOutFinalScore: number | null
  judgeIndependent: boolean
  judgeKind: 'rule' | 'llm' | 'injected'
  acceptedRounds: number
  trainingSampleCount: number
  heldOutSampleCount: number
  approvalId?: string
  status: 'candidate_created' | 'no_accepted_candidate' | 'judge_not_independent' | 'held_out_unavailable' | 'held_out_regression'
  message: string
}

export interface CancelAgentExecutionResult {
  id: string
  status: AgentExecutionResult['status']
  /** 仅明确取消排队或核验终止时为true；请求已接受不能冒充停止。 */
  stopped: boolean
  stopRequested?: boolean
  processTermination: 'VERIFIED' | 'NOT_VERIFIED'
}

export interface UpdateAgentEmployeeInput {
  name?: string
  role?: string
  avatar?: string | null
  description?: string
  runtime?: 'proma' | 'ai-sdk' | 'pi' | 'claude'
  channelId?: string
  modelId?: string | null
  /** 兼容旧档案的单个默认工作区；新配置优先使用 workspaceIds。 */
  workspaceId?: string | null
  /** AI 员工作为角色可服务的工作区集合；传入时整体替换。 */
  workspaceIds?: string[]
  /** development 使用 Git worktree；controlled 为非代码受控配置；缺省兼容旧普通员工。 */
  executionProfile?: 'general' | 'development' | 'controlled'
  /** 研发/受控配置的 Runtime 权限；safe 沿用限制（研发有 worktree 写入豁免），auto 仍可能等待审批。 */
  permissionMode?: 'safe' | 'auto'
  workflowId?: string | null
  systemPrompt?: string | null
  skills?: string[]
  enabled?: boolean
}

export interface AgentEmployeeResult {
  id: string
  name: string
  role: string
  /** 稳定岗位模板 ID；旧员工可能缺失。 */
  roleTemplateId?: string
  avatar?: string
  description: string
  runtime: string
  channelId: string
  modelId?: string
  /** 兼容旧档案的首选工作区。 */
  workspaceId?: string
  /** AI 员工作为角色可服务的工作区集合。 */
  workspaceIds?: string[]
  /** development 使用 Git worktree；controlled 为非代码受控配置；缺省兼容旧普通员工。 */
  executionProfile?: 'general' | 'development' | 'controlled'
  /** 研发/受控配置的 Runtime 权限；safe 沿用限制（研发有 worktree 写入豁免），auto 仍可能等待审批。 */
  permissionMode?: 'safe' | 'auto'
  workflowId?: string
  systemPrompt?: string
  skills: string[]
  enabled: boolean
  totalTasks: number
  completedTasks: number
  avgDurationMs?: number
  failureCount: number
  createdAt: number
  updatedAt: number
}

export interface AgentExecutionResult {
  id: string
  projectId: string
  entityType: 'task' | 'subTask'
  entityId: string
  agentId: string
  sessionId: string
  status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled' | 'stale'
  prompt: string
  resultSummary?: string
  outputFiles: string[]
  riskLevel?: string
  error?: string
  requestedPermissions: string[]
  lastHeartbeatAt?: number
  startedAt: number
  completedAt?: number
  /** 调度时冻结的能力版本；旧执行记录可能缺失。 */
  capabilityVersionIds?: string[]
  capabilityContentHash?: string
  /** 研发执行采用的共享标准版本；旧记录缺失时不得推断为当前版本。 */
  developmentStandardId?: string
  developmentStandardVersion?: string
  developmentStandardHash?: string
}

// ===== 成员（PH1-A） =====

export interface MemberResult {
  memberId: string
  kind: 'human' | 'agent' | 'bot'
  displayName: string
  /** 角色/描述（AI 员工 role / bot 平台等） */
  role?: string
  /** 来源平台标识（bot 用） */
  platform?: 'feishu' | 'dingtalk' | 'wechat'
  feishuUserId?: string
  feishuUnionId?: string
  dingtalkUserId?: string
  dingtalkUnionId?: string
  department?: string
  source: 'sync' | 'manual'
  active: boolean
  lastSyncedAt?: number
  createdAt: number
}

export interface MemberSyncResult {
  platform: 'feishu' | 'dingtalk'
  pulled: number
  inserted: number
  merged: number
  failed: number
  error?: string
}

export interface MemberSyncAllResult {
  feishu: MemberSyncResult
  dingtalk: MemberSyncResult
  startedAt: number
  finishedAt: number
}


// ============================================
// 新媒体运营本地工作台
// ============================================

export const NEW_MEDIA_IPC_CHANNELS = {
  LIST_DRAFTS: 'new-media:list-drafts',
  CREATE_EDITORIAL_VIDEO_SAMPLE: 'new-media:create-editorial-video-sample',
  CREATE_EDITORIAL_TOPIC: 'new-media:create-editorial-topic',
  LIST_EDITORIAL_TOPICS: 'new-media:list-editorial-topics',
  GET_EDITORIAL_TOPIC: 'new-media:get-editorial-topic',
  START_EDITORIAL_PRODUCTION: 'new-media:start-editorial-production',
  REVIEW_EDITORIAL_COPY: 'new-media:review-editorial-copy',
  GENERATE_EDITORIAL_IMAGE: 'new-media:generate-editorial-image',
  GET_EDITORIAL_SEEDANCE_BUDGET: 'new-media:get-editorial-seedance-budget',
  SAVE_EDITORIAL_SEEDANCE_BUDGET: 'new-media:save-editorial-seedance-budget',
  LIST_EDITORIAL_VIDEO_TASKS: 'new-media:list-editorial-video-tasks',
  QUERY_EDITORIAL_VIDEO_TASK: 'new-media:query-editorial-video-task',
  LIST_EDITORIAL_VIDEO_OPTIONS: 'new-media:list-editorial-video-options',
  GENERATE_EDITORIAL_VIDEO: 'new-media:generate-editorial-video',
  REVOKE_EDITORIAL_SEEDANCE: 'new-media:revoke-editorial-seedance',
  GET_EDITORIAL_ASSET_URL: 'new-media:get-editorial-asset-url',
  EXPORT_EDITORIAL_VIDEO: 'new-media:export-editorial-video',
  PREPARE_EDITORIAL_VIDEO_OWNER_REVIEW: 'new-media:prepare-editorial-video-owner-review',
  GET_EDITORIAL_VIDEO_OWNER_REVIEWS: 'new-media:get-editorial-video-owner-reviews',
  DECIDE_EDITORIAL_VIDEO_OWNER_REVIEW: 'new-media:decide-editorial-video-owner-review',
  REPLACE_EDITORIAL_VIDEO_NARRATION: 'new-media:replace-editorial-video-narration',
  PUBLISH_EDITORIAL_WECHAT: 'new-media:publish-editorial-wechat',
  REFRESH_EDITORIAL_WECHAT: 'new-media:refresh-editorial-wechat',
  PUBLISH_EDITORIAL_DOUYIN: 'new-media:publish-editorial-douyin',
  RECONCILE_EDITORIAL_DOUYIN: 'new-media:reconcile-editorial-douyin',
  IMPORT_EDITORIAL_DOUYIN_AUTH: 'new-media:import-editorial-douyin-auth',
  REFRESH_EDITORIAL_FEEDBACK: 'new-media:refresh-editorial-feedback',
  RECORD_EDITORIAL_XHS_FEEDBACK: 'new-media:record-editorial-xhs-feedback',
  PREPARE_EDITORIAL_XHS: 'new-media:prepare-editorial-xhs',
  CREATE_DRAFT: 'new-media:create-draft',
  SAVE_DOUYIN_DRAFT: 'new-media:save-douyin-draft',
  LIST_DOUYIN_PUBLICATIONS: 'new-media:list-douyin-publications',
  PLAN_DOUYIN_PUBLICATION: 'new-media:plan-douyin-publication',
  RECORD_DOUYIN_PUBLICATION: 'new-media:record-douyin-publication',
  RECORD_DOUYIN_METRICS: 'new-media:record-douyin-metrics',
  EXPORT_DOUYIN_COVER: 'new-media:export-douyin-cover',
  UPDATE_DOUYIN_ACCOUNT: 'new-media:update-douyin-account',
  GET_DIRECTOR_DESIGN_PREVIEW: 'new-media:get-director-design-preview',
  LIST_PUBLICATION_JOBS: 'new-media:list-publication-jobs',
  SCHEDULE_PUBLICATION: 'new-media:schedule-publication',
  LIST_ENGAGEMENTS: 'new-media:list-engagements',
  INGEST_ENGAGEMENT: 'new-media:ingest-engagement',
  CREATE_REPLY_DRAFT: 'new-media:create-reply-draft',
  LIST_LISTENING_QUERIES: 'new-media:list-listening-queries',
  CREATE_LISTENING_QUERY: 'new-media:create-listening-query',
  LIST_MENTIONS: 'new-media:list-mentions',
  INGEST_MENTION: 'new-media:ingest-mention',
  GET_LISTENING_DIGEST: 'new-media:get-listening-digest',
  LIST_METRIC_SNAPSHOTS: 'new-media:list-metric-snapshots',
  INGEST_METRIC_SNAPSHOT: 'new-media:ingest-metric-snapshot',
  GET_SOCIAL_REPORT: 'new-media:get-social-report',
  LIST_TRENDS: 'new-media:list-trends',
  INGEST_TREND: 'new-media:ingest-trend',
  GET_TREND_OPPORTUNITIES: 'new-media:get-trend-opportunities',
  LIST_CONTROLLED_ACTIONS: 'new-media:list-controlled-actions',
  REQUEST_CONTROLLED_ACTION: 'new-media:request-controlled-action',
  APPROVE_CONTROLLED_ACTION: 'new-media:approve-controlled-action',
  REJECT_CONTROLLED_ACTION: 'new-media:reject-controlled-action',
  SIMULATE_CONTROLLED_ACTION: 'new-media:simulate-controlled-action',
  EXECUTE_CONTROLLED_ACTION: 'new-media:execute-controlled-action',
  RECONCILE_CONTROLLED_EXECUTION: 'new-media:reconcile-controlled-execution',
  RETRY_CONTROLLED_EXECUTION: 'new-media:retry-controlled-execution',
  LIST_CONTROLLED_EXECUTORS: 'new-media:list-controlled-executors',
  LIST_WECHAT_PUBLISHES: 'new-media:list-wechat-publishes',
  POLL_WECHAT_PUBLISH: 'new-media:poll-wechat-publish',
  RECONCILE_WECHAT_SUBMIT: 'new-media:reconcile-wechat-submit',
  SYNC_WECHAT_USER_METRICS: 'new-media:sync-wechat-user-metrics',
  SYNC_WECHAT_ARTICLE_METRICS: 'new-media:sync-wechat-article-metrics',
  GET_WECHAT_ANALYTICS_OVERVIEW: 'new-media:get-wechat-analytics-overview',
  SYNC_WECHAT_COMMENTS: 'new-media:sync-wechat-comments',
  LIST_AUTOMATION_RULES: 'new-media:list-automation-rules',
  CREATE_AUTOMATION_RULE: 'new-media:create-automation-rule',
  SET_AUTOMATION_RULE_ENABLED: 'new-media:set-automation-rule-enabled',
  DELETE_AUTOMATION_RULE: 'new-media:delete-automation-rule',
  LIST_AUTOMATION_RUNS: 'new-media:list-automation-runs',
  TICK_AUTOMATIONS: 'new-media:tick-automations',
  LIST_WECHAT_COMMENTS: 'new-media:list-wechat-comments',
  GET_CONTROLLED_ACTION_AUDIT: 'new-media:get-controlled-action-audit',
  LIST_ACCOUNTS: 'new-media:list-accounts',
  CREATE_ACCOUNT: 'new-media:create-account',
  BEGIN_ACCOUNT_AUTHORIZATION: 'new-media:begin-account-authorization',
  VALIDATE_ACCOUNT: 'new-media:validate-account',
  DISCONNECT_ACCOUNT: 'new-media:disconnect-account',
  REMOVE_ACCOUNT: 'new-media:remove-account',
  GET_ACCOUNT_AUDIT: 'new-media:get-account-audit',
  GET_ADAPTER_INFO: 'new-media:get-adapter-info',
  GET_SCHEMA_INFO: 'new-media:get-schema-info',
  GET_ACCOUNT_CAPABILITIES: 'new-media:get-account-capabilities',
  CONNECT_WECHAT_DIRECT: 'new-media:connect-wechat-direct',
  IMPORT_WECHAT_CREDENTIAL: 'new-media:import-wechat-credential',
  SYNC_DIRECTOR_WECHAT_DRAFT: 'new-media:sync-director-wechat-draft',
  GET_DIRECTOR_WECHAT_SYNC_STATUS: 'new-media:get-director-wechat-sync-status',
  GET_DIRECTOR_WECHAT_SYNC_DETAIL: 'new-media:get-director-wechat-sync-detail',
  CONFIRM_DIRECTOR_WECHAT_NOT_CREATED: 'new-media:confirm-director-wechat-not-created',
  LIST_XHS_HANDOFFS: 'new-media:list-xhs-handoffs',
  LIST_SERIES_PLANS: 'new-media:list-series-plans',
  UPLOAD_XHS_COVER: 'new-media:upload-xhs-cover',
  CONFIRM_SERIES_PLAN: 'new-media:confirm-series-plan',
  PREPARE_XHS_HANDOFF: 'new-media:prepare-xhs-handoff',
  OPEN_XHS_DRAFT_BROWSER: 'new-media:open-xhs-draft-browser',
  FILL_XHS_DRAFT_BROWSER: 'new-media:fill-xhs-draft-browser',
  VERIFY_XHS_DRAFT_BROWSER: 'new-media:verify-xhs-draft-browser',
  EXPORT_XHS_COVER: 'new-media:export-xhs-cover',
  EXPORT_XHS_HANDOFF: 'new-media:export-xhs-handoff',
  CONFIRM_XHS_PUBLISHED: 'new-media:confirm-xhs-published',
  GET_XHS_HANDOFF_AUDIT: 'new-media:get-xhs-handoff-audit',
  LIST_IMPORT_CONTRACTS: 'new-media:list-import-contracts',
  PICK_REPORT_FILE: 'new-media:pick-report-file',
  CANCEL_IMPORT_PREVIEW: 'new-media:cancel-import-preview',
  COMMIT_REPORT_IMPORT: 'new-media:commit-report-import',
  LIST_IMPORT_BATCHES: 'new-media:list-import-batches',
  LIST_IMPORTED_ROWS: 'new-media:list-imported-rows',
  GET_INSIGHT_REPORT: 'new-media:get-insight-report',
} as const

export const NEW_MEDIA_PLATFORMS = ['xiaohongshu', 'wechat-official-account', 'douyin'] as const
export type NewMediaPlatform = (typeof NEW_MEDIA_PLATFORMS)[number]
export const DOUYIN_CREATOR_CENTER_URL = 'https://creator.douyin.com/'
export type NewMediaAuthorizationMethod = 'unavailable' | 'oauth2' | 'api_key' | 'managed_browser' | 'wechat_direct'
export type NewMediaAccountStatus = 'disconnected' | 'authorization_pending' | 'connected' | 'expired' | 'revoked' | 'error'
export type NewMediaCredentialProtection = 'encrypted' | 'degraded' | 'none'

export interface NewMediaPlatformCapabilities {
  localDraft: boolean
  remoteDraft: boolean
  publish: boolean
  readEngagements: boolean
  sendReply: boolean
  readMetrics: boolean
}

export interface NewMediaAdapterInfo {
  platform: NewMediaPlatform
  displayName: string
  authorizationMethod: NewMediaAuthorizationMethod
  authorizationAvailable: boolean
  authorizationDescription: string
  requestedScopes: string[]
  capabilities: NewMediaPlatformCapabilities
}

// ===== 微信公众号 direct 账号模型 =====

export type WechatAccountType = 'subscription' | 'service' | 'test'
export type WechatVerificationStatus = 'verified' | 'unverified'

export interface WechatDirectAccountProfile {
  appId: string
  accountType: WechatAccountType
  verificationStatus: WechatVerificationStatus
  /** 平台实际返回的接口权限名；本地不推断、不补全。 */
  grantedScopes: string[]
  /** 用户是否已在微信后台配置当前出口 IP 白名单。 */
  ipWhitelistConfigured: boolean
  stableTokenExpiresAt?: number
  lastTokenRefreshedAt?: number
}

export type WechatDirectCapabilityReason =
  | 'enabled'
  | 'no_credential'
  | 'not_connected'
  | 'account_type_not_allowed'
  | 'verification_required'
  | 'scope_not_granted'
  | 'ip_whitelist_required'

export interface WechatDirectCapabilityState {
  capability: string
  label: string
  enabled: boolean
  reason: WechatDirectCapabilityReason
  explanation: string
  requiredScopes: readonly string[]
  externalSideEffect: boolean
}

// ===== 微信公众号素材 =====

export type WechatMediaType = 'image' | 'thumb'
export type WechatMediaMode = 'temporary' | 'permanent' | 'inline'
export type WechatMediaUploadStatus = 'uploaded' | 'failed'

export interface WechatMediaUploadAttempt {
  mediaId?: string
  url?: string
  uploadedAt: number
  expiresAt?: number
  status: WechatMediaUploadStatus
  /** 失败原因码（平台 errcode 或本地预检码），不含凭据。 */
  errorCode?: string
}

export interface WechatMediaAsset {
  id: string
  accountId: string
  type: WechatMediaType
  mode: WechatMediaMode
  /** 内容 SHA-256：同账号同类型同模式同内容即复用。 */
  sha256: string
  byteLength: number
  format: string
  /** 仅保存文件名，不保存本地绝对路径。 */
  sourceFileName: string
  currentMediaId?: string
  currentUrl?: string
  currentExpiresAt?: number
  /** 上传历史，最新的在前，用于追溯平台下发过的 media_id。 */
  uploads: WechatMediaUploadAttempt[]
  createdAt: number
  updatedAt: number
}

// ===== 微信公众号草稿 =====

export interface WechatDraftArticle {
  title: string
  author?: string
  digest?: string
  /** 正文 HTML。 */
  content: string
  contentSourceUrl?: string
  /** 封面素材：优先使用已上传素材的 media_id。 */
  thumbMediaId?: string
  needOpenComment?: boolean
  onlyFansCanComment?: boolean
}

export type WechatDraftSyncStatus =
  | 'local_only'
  | 'synced'
  | 'update_conflict'
  | 'delete_failed'
  | 'deleted'

export interface WechatDraftRecord {
  id: string
  accountId: string
  /** 关联的新媒体本地内容草稿；可为空表示仅在微信侧维护。 */
  localDraftId?: string
  /** 平台返回的草稿 media_id；未同步时为空。 */
  platformMediaId?: string
  articles: WechatDraftArticle[]
  /** 本地修订号，每次本地修改 +1。 */
  localRevision: number
  status: WechatDraftSyncStatus
  /** 最近一次成功同步时平台返回的更新时间，用于检测他人修改。 */
  platformSyncTime?: number
  lastSyncedAt?: number
  /** 最近一次失败的本地原因码，用于恢复而不是静默重试。 */
  lastErrorCode?: string
  createdAt: number
  updatedAt: number
}

// ===== 微信公众号发布（freepublish） =====

export type WechatPublishStatus =
  | 'submit_requested'
  | 'publishing'
  | 'published'
  | 'rejected'
  | 'failed'
  | 'deleted'
  | 'unknown'

export interface WechatPublishTransition {
  from: WechatPublishStatus | null
  to: WechatPublishStatus
  platformStatus?: number
  at: number
  note: string
}

export interface WechatPublishRecord {
  id: string
  accountId: string
  /** 本地微信草稿记录 id。 */
  draftId: string
  platformMediaId: string
  /** 平台返回的 publish_id；提交成功即保存，用于后续查询与对账。 */
  publishId?: string
  /** 发布提交返回，支持独立于文章短链匹配留言与数据。 */
  msgDataId?: string
  status: WechatPublishStatus
  /** 平台原始 publish_status 数值，保留以便核对映射是否准确。 */
  platformStatus?: number
  articleId?: string
  articleUrl?: string
  failIndices?: number[]
  submittedAt: number
  lastPolledAt?: number
  publishedAt?: number
  /** 提交结果未知时禁止再次提交，必须先对账。 */
  submitOutcomeUnknown?: boolean
  failureCode?: string
  transitions: WechatPublishTransition[]
  createdAt: number
  updatedAt: number
}

// ===== 微信分析数据（本地快照口径） =====

export type WechatAnalyticsSource = 'usersummary' | 'usercumulate' | 'articletotal' | 'articlesummary'

export interface WechatUserMetricRecord {
  id: string
  accountId: string
  source: 'usersummary' | 'usercumulate'
  date: string
  metrics: Record<string, number>
  capturedAt: number
  updatedAt: number
}

export interface WechatArticleMetricRecord {
  id: string
  accountId: string
  source: 'articletotal' | 'articlesummary'
  date: string
  msgid: string
  title: string
  metrics: Record<string, number>
  capturedAt: number
  updatedAt: number
}

export interface WechatAnalyticsSyncResult {
  source: WechatAnalyticsSource
  requestedRange: { beginDate: string; endDate: string }
  effectiveRange: { beginDate: string; endDate: string }
  rows: number
  latencyDays: number
}

export interface WechatAnalyticsOverview {
  accountId: string
  sources: Array<{
    source: WechatAnalyticsSource
    label: string
    latestDate?: string
    lagDays?: number
    rowCount: number
    definition: string
  }>
  limits: { verifiedAt: string; source: string }
}

// ===== 商业能力授权证明（P4-01） =====

/** 商业授权证明类型：平台 scope 书面授权 / 白名单 / 数据供应商许可。 */
export type NewMediaCommercialProofType = 'scope_grant' | 'whitelist' | 'vendor_license'

export interface NewMediaCommercialProof {
  id: string
  type: NewMediaCommercialProofType
  /** 证明指向的商业能力，例如 pugongying-data、juguang-ads、licensed-listening。 */
  capability: string
  /** 平台或供应商出具的可核查凭据（合同号、后台截图编号、工单号等）。 */
  reference: string
  grantedAt: number
  expiresAt?: number
  /** 由谁核验：必须是显式的人或流程，不接受「默认有权限」。 */
  verifiedBy: string
  note?: string
}

/** 商业能力门控结果：无证明、过期或未核验都不得启用。 */
export interface NewMediaCommercialGateState {
  capability: string
  enabled: boolean
  reason: 'enabled' | 'no_proof' | 'proof_expired' | 'proof_not_verified'
  explanation: string
  proofId?: string
  expiresAt?: number
}

// ===== 素材来源与 AIGC 标识链（P4-09） =====

export type NewMediaAssetSourceKind = 'uploaded' | 'generated' | 'licensed' | 'unknown'

export interface NewMediaAssetProvenance {
  id: string
  /** 素材标识：可指向微信素材、本地附件或交付包内文件。 */
  assetKey: string
  accountId: string
  source: {
    kind: NewMediaAssetSourceKind
    /** 原始来源（URL 或文件名），不保存本地绝对路径。 */
    origin?: string
    uploadedBy?: string
    /** 生成素材时记录模型与提示词引用。 */
    generatedByModel?: string
    promptRef?: string
  }
  license: {
    status: 'granted' | 'missing' | 'unknown'
    licenseRef?: string
    grantedBy?: string
    expiresAt?: number
  }
  /** AIGC 标识：平台要求标识时，未标识的素材不得外发。 */
  aigc: {
    isAigc: boolean
    model?: string
    labelApplied?: boolean
  }
  createdAt: number
  updatedAt: number
}

export type NewMediaAssetPublishBlockReason =
  | 'no_provenance'
  | 'license_missing'
  | 'license_unknown'
  | 'license_expired'
  | 'aigc_unlabeled'

export interface NewMediaAssetPublishCheck {
  assetKey: string
  publishable: boolean
  reason?: NewMediaAssetPublishBlockReason
  explanation: string
}

// ===== 能力开关与灰度（P4-13） =====

/** 灰度阶段：off 全关；allowlist 仅名单内账号；all 全量。 */
export type NewMediaRolloutStage = 'off' | 'allowlist' | 'all'

export interface NewMediaCapabilityFlag {
  id: string
  capability: string
  /** 作用域：platform 全平台；accountId 限定单个账号（本地形态下即租户）。 */
  scope: { platform?: NewMediaPlatform; accountId?: string }
  stage: NewMediaRolloutStage
  /** allowlist 阶段的账号名单。 */
  allowlist: string[]
  note?: string
  updatedBy: string
  updatedAt: number
}

export interface NewMediaCapabilityFlagDecision {
  capability: string
  platform?: NewMediaPlatform
  accountId?: string
  active: boolean
  /** 命中的开关；无覆盖时为 enabled 默认。 */
  matchedFlagId?: string
  reason: string
}

// ===== 合规守卫（P4-08） =====

export type NewMediaComplianceCategory = 'advertising-law' | 'platform-rule' | 'copyright' | 'crisis'
export type NewMediaComplianceSeverity = 'suggest' | 'high-risk'

export interface NewMediaComplianceRule {
  id: string
  category: NewMediaComplianceCategory
  severity: NewMediaComplianceSeverity
  /** 匹配方式：正则来源串（大小写不敏感）。 */
  pattern: string
  label: string
  message: string
  suggestion: string
}

export interface NewMediaComplianceFinding {
  ruleId: string
  category: NewMediaComplianceCategory
  severity: NewMediaComplianceSeverity
  label: string
  matchedText: string
  message: string
  suggestion: string
}

export interface NewMediaComplianceReview {
  platform: NewMediaPlatform
  findings: NewMediaComplianceFinding[]
  /** 高风险发现存在时为 true：升级人工，本地不做法律判定。 */
  requiresHumanReview: boolean
  reviewedAt: number
  disclaimer: string
}

// ===== 自动化排程（P4-10） =====

export type NewMediaAutomationCadence =
  | { type: 'daily'; timeOfDay: string }
  | { type: 'intervalHours'; hours: number }

export interface NewMediaAutomationRule {
  id: string
  accountId: string
  platform: NewMediaPlatform
  kind: 'publish' | 'send-reply'
  /** 目标内容（如微信草稿记录 id）。 */
  targetId: string
  /** 摘要模板，支持 {{date}} 占位。 */
  summaryTemplate: string
  cadence: NewMediaAutomationCadence
  enabled: boolean
  nextRunAt: number
  lastRunAt?: number
  consecutiveFailures: number
  autoDisabledAt?: number
  autoDisabledReason?: string
  createdAt: number
  updatedAt: number
}

export type NewMediaAutomationRunOutcome = 'created' | 'skipped' | 'failed'

export interface NewMediaAutomationRun {
  id: string
  ruleId: string
  /** 本次触发对应的计划时间，用于幂等去重。 */
  occurrenceAt: number
  outcome: NewMediaAutomationRunOutcome
  actionId?: string
  detail: string
  errorCode?: string
  ranAt: number
}

export interface WechatCommentRecord {
  id: string
  accountId: string
  /** 群发/图文消息 id（平台要求的数据标识）。 */
  msgDataId: string
  /** 多图文消息中的第几篇，从 0 开始。 */
  articleIndex: number
  /** 平台侧留言唯一标识，来源追溯的关键字段。 */
  userCommentId: string
  content: string
  createTime?: number
  /** 平台返回的作者回复（只读展示，不在本地发起回复）。 */
  replies: Array<{ content: string; createTime?: number }>
  syncedAt: number
}

export interface WechatCommentSyncResult {
  msgDataId: string
  articleIndex: number
  fetched: number
  stored: number
  total: number
  pages: number
}

export interface NewMediaConnectedAccount {
  id: string
  platform: NewMediaPlatform
  displayName: string
  /** 用户手动登记的抖音号，未经平台校验。 */
  douyinHandle?: string
  externalAccountId?: string
  status: NewMediaAccountStatus
  authorizationMethod: NewMediaAuthorizationMethod
  grantedScopes: string[]
  capabilities: NewMediaPlatformCapabilities
  credentialRef?: string
  credentialProtection: NewMediaCredentialProtection
  /** 微信公众号 direct 账号档案；其它平台或未配置时为空。 */
  wechatDirect?: WechatDirectAccountProfile
  /** 最近一次能力协商结果；UI 只能展示，不得自行推断能力。 */
  capabilityStates?: WechatDirectCapabilityState[]
  authorizedAt?: number
  expiresAt?: number
  lastValidatedAt?: number
  errorCode?: string
  createdAt: number
  updatedAt: number
}

export interface NewMediaAuthorizationStart {
  accountId: string
  status: NewMediaAccountStatus
  method: NewMediaAuthorizationMethod
  available: boolean
  description: string
}

export type NewMediaAccountAuditEvent = 'account_created' | 'profile_updated' | 'authorization_started' | 'connected' | 'validation_failed' | 'disconnected' | 'revoked' | 'removed'
export interface NewMediaAccountAuditEntry {
  id: string
  accountId: string
  event: NewMediaAccountAuditEvent
  actor: string
  detail: string
  createdAt: number
}

/**
 * 概念单元：从 HTML 确定性提取的语义块，是小红书系列组稿的最小单位。
 *
 * 关键约束：**单元之间不重叠**。只有 <h2> 章节是单元边界；
 * thesis 与 terms 是章节内的标注，不单独成单元——否则同一段文字会被提取两次。
 */
export interface ConceptUnit {
  /** 稳定标识：sourceAnchor + 文本 hash，重跑不变。 */
  id: string
  /** 所属章节路径，如 ['第五章', '三条成本曲线与一个四象限框架']。 */
  headingPath: string[]
  /** 原文纯文本，未改写，覆盖该章节全部正文。 */
  text: string
  charCount: number
  /** 章节内的核心论断原文（来自 blockquote.core）。 */
  thesis: string[]
  /** 章节内被 <strong> 强调的术语。 */
  terms: string[]
  /** 原 HTML 的 id 或段落序号，便于回溯定位。 */
  sourceAnchor: string
}

export interface NewMediaContentDraft {
  id: string
  directorPlanId?: string
  sourceText: string
  platformCopies: Partial<Record<NewMediaPlatform, { title: string; body: string; hashtags: string[] }>>
  /** 抖音拍摄脚本与发布文案分别保存。 */
  douyinScript?: string
  douyinRevision?: string
  /** 公众号正文图片清单；正文里以 nm-img:N 占位，同步时替换为平台 URL。 */
  bodyImages?: WechatBodyImage[]
  createdAt: number
}

export interface EditorialTopic {
  id: string
  title: string
  brief: string
  autoProduce?: boolean
  planIds: Record<NewMediaPlatform, string>
  createdAt: number
}

export interface EditorialTopicInput {
  title: string
  brief: string
  autoProduce?: boolean
}

export interface EditorialCopyReference {
  topicId: string
  platform: NewMediaPlatform
  fingerprint: string
}

export interface EditorialReview {
  fingerprint: string
  verdict: 'approved' | 'changes-requested'
  note?: string
  reviewedAt: number
}

export interface EditorialPublication {
  accountId: string
  draftId: string
  fingerprint: string
  actionId?: string
  status: 'preparing' | 'submitted' | 'published' | 'failed'
  message?: string
  url?: string
  updatedAt: number
  report?: { capturedAt: number; metrics: Record<string, number> }
  lastFeedbackError?: string
  needsReconciliation?: boolean
}

export interface EditorialFeedbackComment {
  id: string
  text: string
  createdAt?: number
}

export interface EditorialFeedbackSnapshot {
  id: string
  platform: NewMediaPlatform
  capturedAt: number
  source: 'platform' | 'creator-input'
  metricDate?: string
  metrics: Record<string, number>
  comments: EditorialFeedbackComment[]
  metricError?: string
  commentError?: string
}

export interface EditorialRecap {
  observations: string[]
  nextActions: string[]
}

export interface EditorialXhsFeedbackInput extends EditorialCopyReference {
  accountId: string
  url: string
  metrics: Record<string, number>
  commentTexts: string[]
}

export interface EditorialVideoOwnerAcceptance {
  topicId: string
  assetId: string
  sha256: string
  projectId: string
  messageId: string
  evidenceSha256: string
  verdict: 'approved' | 'changes-requested'
  note?: string
  reviewedAt: number
}

export interface EditorialVideoOwnerReviewMessage {
  projectId: string
  messageId: string
}

export interface EditorialVideoOwnerReviewDecision extends EditorialVideoOwnerReviewMessage {
  assetId: string
  verdict: EditorialVideoOwnerAcceptance['verdict']
  note?: string
}

export interface EditorialVideoOwnerReviewView {
  assetId: string
  sha256: string
  reference?: EditorialCopyReference
  current: boolean
  decided: boolean
  acceptance?: EditorialVideoOwnerAcceptance
}

export interface EditorialVideoVersion {
  assetId: string
  createdAt?: number
  revisedShotIndex?: number
  hasAudio?: boolean
  hasNarration?: boolean
  ownerAcceptance?: EditorialVideoOwnerAcceptance
}

export interface EditorialShotEvidence {
  sourceId: string
  snapshotId: string
  version: string
  capturedAt: number
  label: string
  location: string
  quote: string
  rowDigest: string
  timeRange: string
  missingReasons: string[]
}

export interface EditorialCopy {
  shotEvidence?: EditorialShotEvidence[]
  platform: NewMediaPlatform
  draftId?: string
  title?: string
  body?: string
  hashtags?: string[]
  script?: string
  coverAssetId?: string
  illustrationAssetIds: string[]
  videoAssetId?: string
  videoShotCount?: number
  storyboardShotCount?: number
  videoVersions?: EditorialVideoVersion[]
  videoOwnerAcceptance?: EditorialVideoOwnerAcceptance
  videoRecovery?: 'needs-reconciliation' | 'resumable' | 'unavailable'
  hasStoryboard: boolean
  fingerprint?: string
  review?: EditorialReview
  publication?: EditorialPublication
  feedback?: EditorialFeedbackSnapshot
  missing: string[]
}

export interface EditorialProduction {
  status: 'running' | 'ready' | 'needs-attention' | 'interrupted'
  message: string
  errors: string[]
  updatedAt: number
}

export interface EditorialTopicView {
  topic: EditorialTopic
  copies: EditorialCopy[]
  production?: EditorialProduction
  recap?: EditorialRecap
}

export interface EditorialImageInput extends EditorialCopyReference {
  prompt: string
  slot: 'cover' | 'illustration'
  illustrationIndex?: number
}

export type EditorialVideoEngine = 'seedance' | 'minimax-h3'

export interface EditorialVideoSelection {
  engine: EditorialVideoEngine
  model: string
  channelId?: string
  channelUpdatedAt?: number
}

export interface EditorialVideoOption extends EditorialVideoSelection {
  label: string
  availability: 'configured' | 'environment'
  operations: readonly string[]
}

export interface EditorialVideoTaskSpecs {
  resolution?: string
  ratio?: string
  duration?: number
  fps?: number
}

export interface EditorialVideoProviderStatus extends EditorialVideoTaskSpecs {
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'expired' | 'unknown'
  completionTokens?: number
  checkedAt: number
}

export interface EditorialVideoFirstFrame {
  sha256: string
  width: number
  height: number
}

export interface EditorialVideoTask {
  id: string
  shotId?: string
  taskId?: string
  submission?: 'dispatching' | 'unreconciled'
  submittedAt?: number
  model?: string
  channelLabel?: string
  requested?: EditorialVideoTaskSpecs
  firstFrame?: EditorialVideoFirstFrame
  estimatedFen?: number
  actualFen?: number
  provider?: EditorialVideoProviderStatus
  versions: Array<{ assetId: string; association: 'recorded' | 'historical' | 'reused' }>
  canQuery: boolean
}

export type EditorialSeedanceBudgetMode = 'text' | 'first-frame'

export interface EditorialSeedanceBudgetInput {
  perShotFen: number
  operationLimitFen: number
}

export type EditorialSeedanceBudgetStatus =
  | { status: 'missing' | 'needs-review' }
  | ({ status: 'ready'; expiresAt: number } & EditorialSeedanceBudgetInput)

export interface EditorialVideoShotRevision {
  index: number
  visual?: string
  subtitle?: string
}

export interface EditorialReviewInput extends EditorialCopyReference {
  verdict: EditorialReview['verdict']
  note?: string
}

export interface EditorialPublishInput extends EditorialCopyReference {
  accountId: string
}

export interface DouyinDraftInput {
  draftId?: string
  title: string
  caption: string
  script: string
  hashtags: string[]
}

export interface DouyinPublicationPlanInput {
  draftRevision?: string
  draftId: string
  accountId: string
  scheduledAt?: number
}

export interface DouyinMetricsInput {
  draftId: string
  views: number
  likes: number
  comments: number
  shares: number
}

export interface DouyinPublication {
  /** 旧版已登记记录只读保留，未登记计划须重新核对。 */
  draftRevision?: string
  accountUpdatedAt?: number
  planDigest?: string
  /** 使用草稿 ID，避免对同一草稿重复创建发布记录。 */
  id: string
  accountId: string
  accountName: string
  scheduledAt?: number
  /** 用户在创作者中心发布后手动填写；时间是登记时间。 */
  reported?: { url: string; recordedAt: number }
  /** 创作者中心的累计值，保留每次录入以供复盘。 */
  metrics: Array<Omit<DouyinMetricsInput, 'draftId'> & { recordedAt: number }>
}

/**
 * 公众号正文图片。
 *
 * 三种来源共用同一结构：
 * - imported：从 Markdown 引用的本地文件
 * - generated：设计角色生成的图片（由 SVG 渲染）
 * - uploaded：用户单独提供的图片
 */
export interface WechatBodyImage {
  /** 与正文里 nm-img:N 的 N 对应。 */
  index: number
  source: 'imported' | 'generated' | 'uploaded'
  alt: string
  /** imported/uploaded 的本地绝对路径；generated 为渲染产物路径。 */
  localPath?: string
  /** 生成来源的模型标识（provenance 用）。 */
  generatedByModel?: string
  /** 图片尺寸，便于前端预览排版。 */
  width?: number
  height?: number
}

export type XiaohongshuHandoffStatus = 'draft_ready' | 'handed_off' | 'user_confirmed_published'
export interface XiaohongshuHandoff {
  id: string
  draftId: string
  /**
   * 绑定的新媒体账号 id。
   *
   * 历史记录（多账号改造之前创建）没有这个字段，读取时统一回填
   * `LEGACY_XHS_ACCOUNT_ID`，并在 UI 显示为「默认账号（历史）」。
   * 不猜测归属——猜错会导致两个号互相顶号，比留空更危险。
   */
  accountId: string
  status: XiaohongshuHandoffStatus
  packageVersion: 1
  packageFileName: string
  designAssetId?: string
  packageSha256?: string
  /** 官方创作窗口的草稿页文案核对时间。 */
  draftReadbackAt?: number
  warnings: string[]
  handedOffAt?: number
  handedOffBy?: string
  confirmedAt?: number
  confirmedBy?: string
  createdAt: number
  updatedAt: number
}
/** 单篇笔记大纲：AI 组稿的产出单位。 */
export interface NoteOutline {
  /** 在系列中的序号，从 1 开始。 */
  order: number
  /** 标题，≤20 字（小红书上限）。 */
  title: string
  /** 前 3 行的钩子，用于抓注意力。 */
  hook: string
  /** 本篇引用哪些概念单元（ConceptUnit.id）。 */
  unitIds: string[]
  /** 本篇的切入角度，供人工审阅。 */
  angle: string
}

/** 系列方案：从一份长文拆出的一组笔记。 */
export interface SeriesPlan {
  id: string
  /** 源 HTML 内容指纹；源文件变化时方案失效。 */
  sourceFingerprint: string
  /** 新建方案记录源文件，用于确认和生成前复核；旧方案可能没有此字段。 */
  sourcePath?: string
  /** 提取时的单元快照，保证可复现。 */
  units: ConceptUnit[]
  notes: NoteOutline[]
  status: 'proposed' | 'confirmed'
  createdAt: number
  confirmedAt?: number
}

/** 大纲校验结果：错误阻断，警告只提醒。 */
export interface SeriesPlanValidation {
  /** 阻断性问题：必须修掉才能继续。 */
  errors: string[]
  /** 提醒性问题：可以继续，但需要人工确认。 */
  warnings: string[]
  /** 没有被任何笔记引用的单元 id。 */
  unusedUnitIds: string[]
}

export type XiaohongshuHandoffAuditEvent = 'prepared' | 'exported' | 'draft_readback_verified' | 'user_confirmed_published'
export interface XiaohongshuHandoffAuditEntry {
  id: string
  handoffId: string
  event: XiaohongshuHandoffAuditEvent
  actor: string
  detail: string
  createdAt: number
}
export interface XiaohongshuHandoffExportResult {
  canceled: boolean
  fileName?: string
  sha256?: string
}

// ===== 小红书报表导入 =====

export type NewMediaImportSourceKind =
  | 'xiaohongshu-professional'
  | 'xiaohongshu-pugongying'
  | 'xiaohongshu-juguang'

export type NewMediaImportMetricKind = 'date' | 'text' | 'count' | 'currency' | 'ratio'

export interface NewMediaImportColumn {
  field: string
  label: string
  kind: NewMediaImportMetricKind
  definition: string
  required: boolean
  aliases: readonly string[]
}

export interface NewMediaImportContract {
  sourceKind: NewMediaImportSourceKind
  label: string
  origin: string
  commercial: boolean
  requiresCommercialAuthorization: boolean
  boundary: string
  columns: readonly NewMediaImportColumn[]
}

export interface NewMediaImportInvalidRow {
  rowNumber: number
  reason: string
}

export interface NewMediaImportPreviewRow {
  rowNumber: number
  date: string
  contentTitle?: string
  metrics: Record<string, number>
}

export interface NewMediaImportPreview {
  sourceKind: NewMediaImportSourceKind
  fileName: string
  fileSha256: string
  sheetName?: string
  headers: string[]
  mapping: Record<string, number>
  matchedFields: string[]
  missingRequired: string[]
  unmappedHeaders: string[]
  totalRows: number
  validRows: number
  invalidRows: NewMediaImportInvalidRow[]
  existingBatchId?: string
  previewRows: NewMediaImportPreviewRow[]
  boundary: string
  commercial: boolean
  /** 本次预览的短期凭据；提交时用它引用主进程已读取的文件，渲染进程无需接触文件内容。 */
  pendingToken: string
}

export type NewMediaImportPickResult =
  | { canceled: true }
  | { canceled: false; preview: NewMediaImportPreview }

export interface NewMediaReportImportBatch {
  id: string
  sourceKind: NewMediaImportSourceKind
  platform: NewMediaPlatform
  accountId: string
  fileName: string
  fileSha256: string
  totalRows: number
  importedRows: number
  skippedDuplicateRows: number
  invalidRows: NewMediaImportInvalidRow[]
  mapping: Record<string, number>
  commercial: boolean
  importedAt: number
  importedBy: string
  duplicateOfBatchId?: string
}

export interface NewMediaImportedReportRow {
  id: string
  batchId: string
  sourceKind: NewMediaImportSourceKind
  commercial: boolean
  platform: NewMediaPlatform
  accountId: string
  capturedAt: number
  contentId?: string
  contentTitle?: string
  brand?: string
  planName?: string
  metrics: Record<string, number>
  rowNumber: number
  rowHash: string
  createdAt: number
}

export interface NewMediaInsightSourceSummary {
  sourceKind: NewMediaImportSourceKind
  label: string
  commercial: boolean
  rowCount: number
  batchCount: number
  lastCapturedAt?: number
  boundary: string
}

export interface NewMediaInsightSection {
  scope: 'account' | 'commercial'
  totals: Record<string, number>
  measuredMetrics: string[]
  sources: NewMediaInsightSourceSummary[]
  coveredDays: string[]
  missingDays: string[]
  lastCapturedAt?: number
  freshnessLagDays?: number
}

export interface NewMediaInsightReport {
  periodStart: number
  periodEnd: number
  generatedAt: number
  account: NewMediaInsightSection
  commercial: NewMediaInsightSection
  manualSnapshotCount: number
  disclaimers: string[]
}

export interface NewMediaSchemaInfo {
  version: number
  currentVersion: number
  rollbackAvailable: boolean
  appliedMigrations: Array<{ version: number; direction: string; description: string; appliedAt: number }>
  registeredKinds: Array<{ kind: string; domain: string; description: string }>
  unknownKinds: string[]
}

export interface NewMediaPublicationJob {
  id: string
  draftId: string
  platform: NewMediaPlatform
  accountId: string
  scheduledAt: number
  status: 'draft' | 'scheduled' | 'pending_approval' | 'published' | 'failed'
  approvalRequired: true
  createdAt: number
}

export interface NewMediaEngagementItem {
  id: string
  platform: NewMediaPlatform
  channel: 'comment' | 'direct-message'
  author: string
  text: string
  intent: 'praise' | 'question' | 'complaint' | 'cooperation' | 'spam' | 'other'
  sentiment: 'positive' | 'neutral' | 'negative'
  priority: 'low' | 'normal' | 'high' | 'urgent'
  requiresHumanReview: boolean
  createdAt: number
}
export interface NewMediaReplyDraft { id: string; engagementId: string; text: string; status: 'draft'; createdAt: number }
export interface NewMediaListeningQuery { id: string; keywords: string[]; createdAt: number }
export interface NewMediaMention { id: string; queryId: string; platform: NewMediaPlatform; sourceUrl: string; text: string; sentiment: 'positive' | 'neutral' | 'negative'; risk: 'none' | 'watch' | 'high'; createdAt: number }
export interface NewMediaListeningDigest { query: NewMediaListeningQuery; total: number; sentiment: Record<'positive' | 'neutral' | 'negative', number>; highRiskMentions: NewMediaMention[] }
export interface NewMediaMetricSnapshot { id: string; platform: NewMediaPlatform; contentId: string; capturedAt: number; impressions: number; engagements: number; followersGained: number }
export interface NewMediaSocialReport { periodStart: number; periodEnd: number; totalImpressions: number; totalEngagements: number; engagementRate: number; followersGained: number; byPlatform: Partial<Record<NewMediaPlatform, { impressions: number; engagements: number; followersGained: number }>> }
export interface NewMediaTrendItem { id: string; title: string; summary: string; source: string; observedAt: number; heat: number; relatedKeywords: string[]; risk: 'low' | 'medium' | 'high' }
export interface NewMediaTrendOpportunity { trend: NewMediaTrendItem; relevanceScore: number; recommendation: 'act' | 'monitor' | 'avoid'; rationale: string }

export type NewMediaControlledActionStatus =
  | 'pending_approval'
  | 'approved'
  | 'rejected'
  | 'executing'
  | 'executed'
  | 'failed'
  | 'simulated'

/** 执行失败的结果分类：unknown 表示请求可能已被平台接受，重试前必须对账。 */
export type NewMediaExecutionOutcome = 'not_started' | 'unknown' | 'confirmed_failure'

export interface NewMediaExecutionReceipt {
  platform: NewMediaPlatform
  externalId?: string
  platformStatus?: string
  summary: string
  receivedAt: number
  details?: Record<string, string | number | boolean>
}

export interface NewMediaControlledAction {
  id: string
  kind: 'publish' | 'send-reply'
  platform: NewMediaPlatform
  targetId: string
  /** 目标账号；真实执行器必须据此解析凭据，缺失时拒绝执行。 */
  accountId?: string
  summary: string
  status: NewMediaControlledActionStatus
  requestedAt: number
  approvedAt?: number
  approvedBy?: string
  /** 审批时冻结的动作载荷摘要；执行前必须重验，旧记录缺失时不得产生新副作用。 */
  /** 申请时冻结的本地发布内容，防同一草稿标识下的内容替换。 */
  targetVersionHash?: string
  approvalPayloadHash?: string
  /** 审批绑定的请求版本；当前新请求从 1 开始。 */
  approvalRevision?: number
  /** 动作请求版本。修改目标、账号或摘要时必须递增并重新审批。 */
  revision?: number
  executedAt?: number
  /** 仅本地模拟路径产生；与真实执行回执分开保存，避免混淆。 */
  simulationReceipt?: string
  /** 本次执行使用的路径，缺省表示尚未执行。 */
  executionMode?: 'simulated' | 'live'
  /** 当前（或最近一次）执行尝试标识，用于与平台回执对账。 */
  executionAttemptId?: string
  executionStartedAt?: number
  receipt?: NewMediaExecutionReceipt
  failureCode?: string
  failureOutcome?: NewMediaExecutionOutcome
  /** true 表示失败结果不确定，必须人工对账后才允许重试。 */
  retryRequiresReconciliation?: boolean
  reconciledAt?: number
  reconciledBy?: string
  attempts: number
}

export interface NewMediaAuditEntry {
  id: string
  actionId: string
  event: 'requested' | 'approved' | 'simulated' | 'rejected'
  actor: string
  createdAt: number
  detail: string
}

// ============================================
// 营销能力 — Influencer（达人）包
// ============================================

export const INFLUENCER_IPC_CHANNELS = {
  /** 获取订阅状态 */
  GET_SUBSCRIBED: 'influencer:get-subscribed',
  /** 了解达人库 */
  LIST_TALENTS: 'influencer:list-talents',
  GET_TALENT: 'influencer:get-talent',
  CREATE_TALENT: 'influencer:create-talent',
  UPDATE_TALENT: 'influencer:update-talent',
  DELETE_TALENT: 'influencer:delete-talent',
  /** brief */
  LIST_BRIEFS: 'influencer:list-briefs',
  CREATE_BRIEF: 'influencer:create-brief',
  /** 达人稿件审核 */
  LIST_DRAFTS: 'influencer:list-drafts',
  GET_DRAFT: 'influencer:get-draft',
  CREATE_DRAFT: 'influencer:create-draft',
  UPDATE_DRAFT: 'influencer:update-draft',
  DELETE_DRAFT: 'influencer:delete-draft',
} as const

export interface InfluencerTalent {
  id: string
  name: string
  platform: string
  handle?: string
  region?: string
  tags?: string[]
  status: 'active' | 'paused' | 'blacklist'
  createdAt: string
  updatedAt: string
}

export interface InfluencerBrief {
  id: string
  talentId: string
  version?: string
  product: string
  direction?: unknown
  accept: 'pending' | 'accepted' | 'rejected'
  createdAt: string
  updatedAt: string
}

/** 达人稿件（含三态审核卡） */
export interface InfluencerDraft {
  id: string
  briefId: string
  talentId: string
  source: string
  sourceRef?: string
  draftType: string
  reviewCard: 'red' | 'yellow' | 'green'
  reviewDetail?: unknown
  status: 'submitted' | 'reviewing' | 'approved' | 'rejected' | 'rework'
  reviewer?: string
  createdAt: string
  updatedAt: string
}

// ============================================
// 营销能力 — Paid Media（广告投放）包
// ============================================

export const PAID_MEDIA_IPC_CHANNELS = {
  /** 获取订阅状态 */
  GET_SUBSCRIBED: 'paid-media:get-subscribed',
  /** 投放 Campaign */
  LIST_CAMPAIGNS: 'paid-media:list-campaigns',
  GET_CAMPAIGN: 'paid-media:get-campaign',
  CREATE_CAMPAIGN: 'paid-media:create-campaign',
  UPDATE_CAMPAIGN: 'paid-media:update-campaign',
  DELETE_CAMPAIGN: 'paid-media:delete-campaign',
  /** 调控建议 + 审批 */
  LIST_CONTROL_ACTIONS: 'paid-media:list-control-actions',
  CREATE_CONTROL_ACTION: 'paid-media:create-control-action',
  UPDATE_CONTROL_ACTION: 'paid-media:update-control-action',
  /** 调控规则 */
  LIST_RULES: 'paid-media:list-rules',
  CREATE_RULE: 'paid-media:create-rule',
  UPDATE_RULE: 'paid-media:update-rule',
} as const

export interface PaidCampaign {
  id: string
  name: string
  channel?: string
  region?: string
  platform?: string
  adType?: string
  deliverTarget?: string
  budgetDay?: number
  budgetStatus: 'pending' | 'approved' | 'rejected'
  status: 'draft' | 'active' | 'paused' | 'archived'
  goalRoi?: number
  createdAt: string
  updatedAt: string
}

export interface PaidControlAction {
  id: string
  campaignId: string
  actionType: string
  detail?: unknown
  status: 'pending' | 'approved' | 'rejected' | 'executed'
  reviewer?: string
  createdAt: string
  updatedAt: string
}

export interface PaidRule {
  id: string
  channel?: string
  kind: 'redline' | 'business' | 'hint'
  name: string
  params?: unknown
  enabled: boolean
  updatedAt: string
}

// ============================================
// 营销能力 — 共享素材生产
// ============================================

export const CREATIVE_IPC_CHANNELS = {
  /** 素材项目 */
  LIST_PROJECTS: 'creative:list-projects',
  CREATE_PROJECT: 'creative:create-project',
  /** 素材成品 */
  LIST_ASSETS: 'creative:list-assets',
  DELETE_ASSET: 'creative:delete-asset',
  RENAME_ASSET: 'creative:rename-asset',
  /** 生成任务 */
  LIST_TASKS: 'creative:list-tasks',
  CREATE_TASK: 'creative:create-task',
  GET_TASK: 'creative:get-task',
  /** 视频：分镜生成 */
  GEN_STORYBOARD: 'creative:gen-storyboard',
  /** 视频：运行生成流水线 */
  RUN_PIPELINE: 'creative:run-pipeline',
  /** 视频：探测元数据 */
  PROBE_ASSET: 'creative:probe-asset',
  /** 视频：校验引擎凭据 */
  CHECK_CREDENTIAL: 'creative:check-credential',
} as const

export interface CreativeProject {
  id: string
  name: string
  client: 'influencer' | 'paid' | 'general'
  version?: string
  tags?: string[]
  createdAt: string
  updatedAt: string
}

export interface CreativeAsset {
  id: string
  projectId?: string
  media: 'image' | 'video'
  platform?: string
  resolution?: string
  status: 'ready' | 'processing' | 'failed'
  createdAt: string
}

/** AI 任务推进阶段（只读投影，不构成派发授权；R-P0-08） */
export type ProjectTaskReadinessPhase =
  | 'closed'
  | 'blocked'
  | 'ready'
  | 'running'
  | 'awaiting_review'
  | 'completed'

export interface ProjectTaskReadinessBlocker {
  /** 稳定诊断码 */
  code: string
  /** 用户可读原因与下一步 */
  message: string
}

/** 统一前置检查结果：renderer 只做解释；主进程各门禁仍是最终权威 */
export interface ProjectTaskReadiness {
  taskId: string
  phase: ProjectTaskReadinessPhase
  blockers: ProjectTaskReadinessBlocker[]
  /** 面向高级详情的内部事实说明 */
  diagnostics: string[]
}
export type OwnerExternalPlatform = 'feishu' | 'dingtalk'

export type OwnerExternalSourceInput = { platform: OwnerExternalPlatform; botId: string } & (
  { kind: 'document'; url: string; operatorId?: string } | { kind: 'chat'; chatId: string; senderId: string }
)

export type OwnerExternalObservation = {
  id: string
  projectId: string
  sourceId: string
  goalRevision: number
  platform: OwnerExternalPlatform
  kind: 'document' | 'chat'
  label: string
  url?: string
  previousText?: string
  text: string
  truncated: boolean
  observedAt: number
}

export type OwnerExternalSourcesView = {
  bots: Array<{ id: string; name: string; platform: OwnerExternalPlatform }>
  sources: Array<OwnerExternalSourceInput & {
    id: string
    title: string | null
    checkedAt: number | null
    error: string | null
    webhookEnabled: boolean
  }>
  observations: Array<Pick<OwnerExternalObservation, 'id' | 'sourceId' | 'kind' | 'label' | 'observedAt'> & {
    state: 'queued' | 'waiting' | 'unavailable' | 'processing' | 'reviewed' | 'failed'
  }>
}
