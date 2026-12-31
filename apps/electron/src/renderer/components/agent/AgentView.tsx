import { OwnerAgentHandoffBanner } from '../projects/OwnerAgentHandoff'
/**
 * AgentView — Agent 模式主视图容器
 *
 * 职责：
 * - 加载当前 Agent 会话消息
 * - 发送/停止/压缩 Agent 消息
 * - 附件上传处理
 * - AgentHeader 支持标题编辑 + 文件浏览器切换
 *
 * 注意：IPC 流式事件监听已提升到全局 useGlobalAgentListeners，
 * 本组件为纯展示 + 交互组件。
 *
 * 布局：AgentHeader | AgentMessages | AgentInput + 可选 FileBrowser 侧面板
 */

import * as React from 'react'
import { unstable_batchedUpdates } from 'react-dom'
import { useAtom, useAtomValue, useSetAtom, useStore } from 'jotai'
import { toast } from 'sonner'
import { Bot, CornerDownLeft, Square, Settings, Paperclip, FolderPlus, X, Copy, Check, Brain, Map as MapIcon, Sparkles, Box, ChevronDown, Target, Network, ShieldCheck, Pencil } from 'lucide-react'
import { AgentMessages } from './AgentMessages'
import {SessionCheck} from '../workbench/WorkCheck'
import { AgentRetryReviewPanel } from './AgentRetryReviewPanel'
import { OwnerEmployeeSessionReadOnly } from './OwnerEmployeeSessionReadOnly'
import { OwnerPlanningSessionNotice } from './OwnerPlanningSessionNotice'
import { ProjectCitationCard, type CitationControls } from './ProjectCitation'
import { AgentHeader } from './AgentHeader'
import { ContextUsageBadge } from './ContextUsageBadge'
import { PermissionBanner } from './PermissionBanner'
import { PermissionModeSelector } from './PermissionModeSelector'
import { AskUserBanner } from './AskUserBanner'
import { McpOAuthBanner } from './McpOAuthBanner'
import { ExitPlanModeBanner } from './ExitPlanModeBanner'
import { PlanModeDashedBorder } from './PlanModeDashedBorder'
import { resolveEditRewindAnchor, stripAttachmentBlocks } from './edit-user-message'
import { ModelSelector } from '@/components/chat/ModelSelector'
import { AttachmentPreviewItem } from '@/components/chat/AttachmentPreviewItem'
import { QuotedSelectionChip } from '@/components/diff/QuotedSelectionChip'
import { RichTextInput } from '@/components/ai-elements/rich-text-input'
import { SpeechButton } from '@/components/ai-elements/speech-button'
import { InputToolbarOverflow, type ToolbarItem } from '@/components/ai-elements/InputToolbarOverflow'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Switch } from '@/components/ui/switch'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { cn } from '@/lib/utils'
import { getActiveAccelerator, getAcceleratorDisplay } from '@/lib/shortcut-registry'
import { FeishuNotifyToggle } from '@/components/chat/FeishuNotifyToggle'
import { registerShortcut } from '@/lib/shortcut-registry'
import { previewPanelOpenMapAtom, previewFileMapAtom, quotedSelectionMapAtom, currentQuotedSelectionAtom } from '@/atoms/preview-atoms'
import {
  agentStreamingStatesAtom,
  agentSessionStreamingStateAtomFamily,
  agentChannelIdAtom,
  agentModelIdAtom,
  agentChannelIdsAtom,
  agentSessionChannelMapAtom,
  agentSessionModelMapAtom,
  currentAgentWorkspaceIdAtom,
  agentPendingPromptAtom,
  agentPendingFilesAtomFamily,
  agentWorkspacesAtom,
  agentStreamErrorsAtom,
  agentSessionDraftsAtom,
  agentSessionDraftAtomFamily,
  agentSessionDraftHtmlAtom,
  agentSessionDraftHtmlAtomFamily,
  agentPromptSuggestionsAtom,
  agentMessageRefreshAtom,
  agentDiffRefreshVersionAtom,
  agentSessionsAtom,
  agentAttachedDirectoriesMapAtom,
  agentAttachedFilesMapAtom,
  workspaceAttachedDirectoriesMapAtom,
  workspaceAttachedFilesMapAtom,
  liveMessagesMapAtom,
  agentThinkingAtom,
  stoppedByUserSessionsAtom,
  agentPlanModeSessionsAtom,
  agentPermissionModeMapAtom,
  agentDefaultPermissionModeAtom,
  sessionPersistedPermissionModeAtom,
  agentSessionPathMapAtom,
  allPendingAskUserRequestsAtom,
  allPendingExitPlanRequestsAtom,
  allPendingMcpOAuthRequestsAtom,
  queuedAgentMessagesAtom,
  editAgentUserMessageIntentAtom,
  editingAgentUserMessageAtom,
  finalizeStreamingActivities,
} from '@/atoms/agent-atoms'
import type { AgentContextStatus } from '@/atoms/agent-atoms'
import { settingsOpenAtom } from '@/atoms/settings-tab'
import { settingsTabAtom } from '@/atoms/settings-tab'
import { agentCustomCommandsAtom } from '@/atoms/shortcut-atoms'
import { channelsAtom } from '@/atoms/chat-atoms'
import { useOpenSession } from '@/hooks/useOpenSession'
import { AgentSessionProvider } from '@/contexts/session-context'
import { draftSessionIdsAtom } from '@/atoms/draft-session-atoms'
import { sendWithCmdEnterAtom } from '@/atoms/shortcut-atoms'
import { CollaborateDelegationDialog } from './CollaborateDelegationDialog'
import type { AgentGoal, AgentRuntime, AgentSendInput, AgentPendingFile, FileAttachment, FileDialogLargeFile, ModelOption, SDKMessage, SDKTextBlock, SDKUserMessage } from '@gravitas/shared'
import { resolveGoalVerificationStatus } from '../../lib/goal-verification-status'
import { DEFAULT_AGENT_RUNTIME, MAX_ATTACHMENT_SIZE, resolveKimiRequiredThinkingProfile } from '@gravitas/shared'
import { fileToBase64, formatFileNames, getFileParentPath } from '@/lib/file-utils'
import { projectSessionTarget } from '../projects/project-sessions'
import { getAgentRuntimeChannelIds, hasEnabledModel, isAgentRuntimeChannelUsable } from '../../../types/agent-runtime-channels'
import { formatAgentRuntimeDisplayLabel } from '@/lib/agent-runtime-display'

/** 稳定的空 SDKMessage 数组引用，避免 ?? [] 每次创建新引用 */
const EMPTY_SDK_MESSAGES: SDKMessage[] = []
const EMPTY_PATHS: string[] = []
const LONG_TEXT_ATTACHMENT_THRESHOLD = 2000

function userMessageText(message: SDKMessage): string | undefined {
  if (message.type !== 'user') return undefined
  const content = (message as SDKUserMessage).message?.content ?? []
  return content
    .filter((block): block is SDKTextBlock => block.type === 'text')
    .map((block) => block.text)
    .join('\n')
}

function formatClipboardTimestamp(date = new Date()): string {
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
}

function looksLikeMarkdown(text: string): boolean {
  return [
    /^#{1,6}\s+\S/m,
    /```[\s\S]*?```/,
    /^\s*\|.+\|\s*\n\s*\|[\s:-]+\|/m,
    /^---\n[\s\S]*?\n---\n/,
    /^\s*> .+/m,
    /^\s*[-*+]\s+\S/m,
    /^\s*\d+\.\s+\S/m,
    /\[[^\]]+\]\([^)]+\)/,
  ].some((pattern) => pattern.test(text))
}

function createClipboardTextFile(text: string): File {
  const isMarkdown = looksLikeMarkdown(text)
  const extension = isMarkdown ? 'md' : 'txt'
  const mediaType = isMarkdown ? 'text/markdown' : 'text/plain'
  const filename = `clipboard-${formatClipboardTimestamp()}.${extension}`
  return new File([text], filename, { type: mediaType })
}

interface SDKMessageRecord {
  type?: string
  parent_tool_use_id?: string | null
  isSynthetic?: boolean
  message?: {
    content?: unknown
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function getUserTextFromSDKMessage(message: SDKMessage): string | null {
  const sdkMessage = message as unknown as SDKMessageRecord
  if (sdkMessage.type !== 'user' || sdkMessage.parent_tool_use_id || sdkMessage.isSynthetic) {
    return null
  }

  const content = sdkMessage.message?.content
  if (!Array.isArray(content)) return null
  if (content.some((block) => isRecord(block) && block.type === 'tool_result')) return null

  const texts = content
    .filter((block) => isRecord(block) && block.type === 'text' && typeof block.text === 'string')
    .map((block) => (block as { text: string }).text)

  return texts.length > 0 ? texts.join('\n') : null
}

// ===== 思考模式 Hover Popover =====

interface AgentThinkingPopoverProps {
  agentThinking: import('@gravitas/shared').ThinkingConfig | undefined
  onToggle: () => void
  /** Pi runtime：会话级思考级别（AgentThinkingLevel），提供时显示档位选择 */
  piThinkingLevel?: import('@gravitas/shared').AgentThinkingLevel
  requiredThinkingProfile?: import('@gravitas/shared').ReasoningProfile
  onPiThinkingLevelChange?: (level: import('@gravitas/shared').AgentThinkingLevel) => void
}

const PI_THINKING_LEVEL_OPTIONS: Array<{ value: import('@gravitas/shared').AgentThinkingLevel; label: string }> = [
  { value: 'off', label: '关闭' },
  { value: 'minimal', label: '极简' },
  { value: 'low', label: '低' },
  { value: 'medium', label: '中' },
  { value: 'high', label: '高' },
  { value: 'xhigh', label: '极高' },
  { value: 'max', label: '最大' },
]

function AgentThinkingPopover({ agentThinking, onToggle, piThinkingLevel, requiredThinkingProfile, onPiThinkingLevelChange }: AgentThinkingPopoverProps): React.ReactElement {
  const [open, setOpen] = React.useState(false)
  const hoverTimeout = React.useRef<ReturnType<typeof setTimeout> | null>(null)

  const isEnabled = requiredThinkingProfile !== undefined || agentThinking?.type === 'adaptive'
  const piOptions = requiredThinkingProfile
    ? PI_THINKING_LEVEL_OPTIONS.filter(({ value }) => requiredThinkingProfile.levels.includes(value))
    : PI_THINKING_LEVEL_OPTIONS

  const handleMouseEnter = React.useCallback(() => {
    if (hoverTimeout.current) clearTimeout(hoverTimeout.current)
    setOpen(true)
  }, [])

  const handleMouseLeave = React.useCallback(() => {
    hoverTimeout.current = setTimeout(() => setOpen(false), 150)
  }, [])

  React.useEffect(() => {
    return () => {
      if (hoverTimeout.current) clearTimeout(hoverTimeout.current)
    }
  }, [])

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className={cn(
            'size-[36px] rounded-full',
            isEnabled ? 'text-green-500' : 'text-foreground/60 hover:text-foreground'
          )}
          onClick={requiredThinkingProfile ? () => setOpen(true) : onToggle}
          onMouseEnter={handleMouseEnter}
          onMouseLeave={handleMouseLeave}
        >
          <Brain className="size-5" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="center"
        sideOffset={8}
        className="w-auto min-w-[160px] p-2 px-2.5"
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
        onOpenAutoFocus={(e) => e.preventDefault()}
      >
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-4">
            <span className="text-xs text-foreground/70">思考模式</span>
            {requiredThinkingProfile ? <span className="text-xs text-muted-foreground">模型要求开启</span> : (
              <Switch
                checked={isEnabled}
                onCheckedChange={onToggle}
                className="h-4 w-7 [&>span]:size-3 [&>span]:data-[state=checked]:translate-x-3"
              />
            )}
          </div>
          {piThinkingLevel !== undefined && onPiThinkingLevelChange && (
            <div className="flex items-center justify-between gap-4">
              <span className="text-xs text-foreground/70">思考深度</span>
              <Select
                value={piThinkingLevel}
                onValueChange={(value) => onPiThinkingLevelChange(value as import('@gravitas/shared').AgentThinkingLevel)}
              >
                <SelectTrigger className="h-7 w-[110px] text-xs">
                  <SelectValue placeholder="选择" />
                </SelectTrigger>
                <SelectContent>
                  {piOptions.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}

const AGENT_RUNTIME_OPTIONS: Array<{ value: AgentRuntime; label: string; description: string }> = [
  { value: 'pi', label: 'Pi', description: '使用 Pi Agent SDK（v1 只读工具）' },
  { value: 'ai-sdk', label: 'AI SDK', description: '使用 Vercel AI SDK Runtime' },
]

interface AgentRuntimeSelectorProps {
  runtime: AgentRuntime
  disabled?: boolean
  onChange: (runtime: AgentRuntime) => void
}

function AgentRuntimeSelector({ runtime, disabled = false, onChange }: AgentRuntimeSelectorProps): React.ReactElement {
  const [open, setOpen] = React.useState(false)
  const current = AGENT_RUNTIME_OPTIONS.find((option) => option.value === runtime) ?? {
    value: runtime,
    label: formatAgentRuntimeDisplayLabel(runtime),
    description: '存量会话仍可继续运行',
  }
  const runtimeUnavailable = runtime === 'claude' || runtime === 'proma'
  const selectorDisabled = disabled || runtimeUnavailable

  const handleOpenChange = (nextOpen: boolean): void => {
    if (selectorDisabled && nextOpen) return
    setOpen(nextOpen)
  }

  const handleSelect = (nextRuntime: AgentRuntime): void => {
    onChange(nextRuntime)
    setOpen(false)
  }

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              disabled={selectorDisabled}
              aria-label={`Agent Runtime：${current.label}`}
              className={cn(
                'model-selector-trigger flex h-8 shrink-0 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground',
                selectorDisabled && 'cursor-not-allowed opacity-60 hover:bg-transparent hover:text-muted-foreground',
              )}
            >
              <Box className="size-3.5" />
              <span>{current.label}</span>
              <ChevronDown className="size-3" />
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" className="max-w-[220px]">
          <p>{runtimeUnavailable ? '此存量会话不能切换 Runtime' : '切换当前会话的 Agent Runtime'}</p>
        </TooltipContent>
      </Tooltip>

      <PopoverContent
        side="top"
        align="center"
        sideOffset={8}
        className="w-[220px] p-2"
        onOpenAutoFocus={(event) => event.preventDefault()}
      >
        <div className="flex flex-col gap-1">
          {AGENT_RUNTIME_OPTIONS.map((option) => {
            const selected = option.value === runtime
            return (
              <button
                key={option.value}
                type="button"
                onClick={() => handleSelect(option.value)}
                className={cn(
                  'flex w-full items-center gap-3 rounded-md px-3 py-2 text-left transition-colors',
                  selected ? 'bg-accent text-accent-foreground' : 'hover:bg-muted/70',
                )}
              >
                <Box className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold leading-5">{option.label}</span>
                  <span className="block truncate text-xs text-muted-foreground">{option.description}</span>
                </span>
                {selected ? <Check className="size-4 shrink-0 text-primary" /> : null}
              </button>
            )
          })}
        </div>
      </PopoverContent>
    </Popover>
  )
}

interface AttachmentMenuProps {
  onAttachFile: () => void
  onAttachFolder: () => void
}

function AttachmentMenu({ onAttachFile, onAttachFolder }: AttachmentMenuProps): React.ReactElement {
  return (
    <Popover>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-[36px] shrink-0 rounded-full text-foreground/60 hover:text-foreground"
              aria-label="添加文件或文件夹"
            >
              <Paperclip className="size-5" />
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="top"><p>添加文件或文件夹</p></TooltipContent>
      </Tooltip>
      <PopoverContent side="top" align="start" className="w-52 p-1.5" onOpenAutoFocus={(event) => event.preventDefault()}>
        <button type="button" onClick={onAttachFile} className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-sm hover:bg-accent">
          <Paperclip className="size-4 text-muted-foreground" /> 添加文件
        </button>
        <button type="button" onClick={onAttachFolder} className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-sm hover:bg-accent">
          <FolderPlus className="size-4 text-muted-foreground" /> 附加文件夹
        </button>
      </PopoverContent>
    </Popover>
  )
}

/** V05：Goal 验证状态徽章（run finished ≠ verified ≠ accepted；legacy 未验证；身份不符警告）。 */
function GoalVerificationBadge({ goal }: { goal: AgentGoal }) {
  const status = resolveGoalVerificationStatus(goal)
  const className = status.state === 'accepted'
    ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
    : status.state === 'verified'
      ? 'bg-blue-500/10 text-blue-600 dark:text-blue-400'
      : status.state === 'mismatch'
        ? 'bg-red-500/10 text-red-600 dark:text-red-400'
        : 'bg-foreground/5 text-muted-foreground'
  return (
    <span
      className={`flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-xs ${className}`}
      title={status.detail ?? status.label}
    >
      <ShieldCheck className="size-3.5" />
      {status.label}
    </span>
  )
}

interface AgentViewProps {
  projectWelcome?: React.ReactNode
  reference?: CitationControls
  sessionId: string
  /** 项目工作台发送前重新确认仍在同一项目和会话。 */
  verifyProject?: () => Promise<boolean>
}

/** 从侧边栏/历史标签进入Owner员工会话，也只允许监控。服务端状态未确认前不挂载输入。 */
export function AgentView({ sessionId, verifyProject, reference, projectWelcome }: AgentViewProps): React.ReactElement {
  const [access, setAccess] = React.useState<{ sessionId: string; readOnly: boolean; planningProjectId?: string } | null>(null)
  const [error, setError] = React.useState('')
  React.useEffect(() => {
    let disposed = false
    setAccess(null); setError('')
    window.electronAPI.listAgentSessions().then(sessions => {
      const session = sessions.find(item => item.id === sessionId)
      if (!session) throw new Error('会话身份尚不可核对')
      if (!disposed) setAccess({ sessionId, readOnly: session.ownerReadOnly === true, planningProjectId: session.ownerPlanningProjectId })
    }).catch(cause => { if (!disposed) setError(cause instanceof Error ? cause.message : '会话用途读取失败') })
    return () => { disposed = true }
  }, [sessionId])
  if (access?.sessionId !== sessionId) return <p role={error ? 'alert' : 'status'} className="p-6 text-sm">{error || '正在核对会话用途…'}</p>
  if (access.planningProjectId) return <OwnerPlanningSessionNotice projectId={access.planningProjectId} />
  return access.readOnly ? <OwnerEmployeeSessionReadOnly sessionId={sessionId} /> : <InteractiveAgentView sessionId={sessionId} verifyProject={verifyProject} reference={reference} projectWelcome={projectWelcome} />
}

function InteractiveAgentView({ sessionId, verifyProject, reference, projectWelcome }: AgentViewProps): React.ReactElement {
  const [persistedSDKMessages, setPersistedSDKMessages] = React.useState<SDKMessage[]>([])
  const [sessionGoals, setSessionGoals] = React.useState<AgentGoal[]>([])
  const [goalActionPending, setGoalActionPending] = React.useState(false)
  const setStreamingStates = useSetAtom(agentStreamingStatesAtom)
  // 按 sessionId 切片订阅：仅本 session 的 streaming state 变化才让 AgentView 重渲染。
  // 流式期间其他 session 的高频更新（每 token 一次）通过 base map atom 传播但派生
  // atom 输出引用未变，订阅者跳过通知。
  const streamState = useAtomValue(agentSessionStreamingStateAtomFamily(sessionId))
  const streaming = streamState?.running ?? false
  const stoppedByUserSessions = useAtomValue(stoppedByUserSessionsAtom)
  const sendWithCmdEnter = useAtomValue(sendWithCmdEnterAtom)
  const stoppedByUser = stoppedByUserSessions.has(sessionId)

  const refreshGoals = React.useCallback(async (): Promise<void> => {
    try {
      setSessionGoals(await window.electronAPI.listAgentGoals(sessionId))
    } catch (error) {
      console.error('[AgentView] 读取 Goal 状态失败:', error)
    }
  }, [sessionId])

  React.useEffect(() => {
    void refreshGoals()
  }, [refreshGoals])

  const activeGoal = React.useMemo(
    () => sessionGoals.find((goal) => goal.status === 'active' || goal.status === 'waiting' || goal.status === 'blocked'),
    [sessionGoals],
  )

  const updateGoalStatus = React.useCallback(async (status: 'active' | 'waiting' | 'cancelled'): Promise<void> => {
    if (!activeGoal || goalActionPending) return
    setGoalActionPending(true)
    try {
      const updated = await window.electronAPI.updateAgentGoalStatus({ goalId: activeGoal.id, status })
      setSessionGoals((previous) => previous.map((goal) => goal.id === updated.id ? updated : goal))
      toast.success(status === 'cancelled' ? 'Goal 已停止' : status === 'waiting' ? 'Goal 已暂停' : 'Goal 已恢复')
    } catch (error) {
      console.error('[AgentView] 更新 Goal 状态失败:', error)
      toast.error('更新 Goal 状态失败')
    } finally {
      setGoalActionPending(false)
    }
  }, [activeGoal, goalActionPending])

  const liveMessagesMap = useAtomValue(liveMessagesMapAtom)
  const setLiveMessagesMap = useSetAtom(liveMessagesMapAtom)
  // 稳定化空数组引用，避免 ?? [] 每次创建新引用导致下游 useMemo 链不必要重算
  const liveMessages = liveMessagesMap.get(sessionId) ?? EMPTY_SDK_MESSAGES
  const historyEntries = React.useMemo(
    () => persistedSDKMessages.map(userMessageText).filter((text): text is string => Boolean(text)),
    [persistedSDKMessages],
  )
  // Per-session 渠道/模型配置（优先读 session map，回退到全局默认值）
  const sessionChannelMap = useAtomValue(agentSessionChannelMapAtom)
  const sessionModelMap = useAtomValue(agentSessionModelMapAtom)
  const setSessionChannelMap = useSetAtom(agentSessionChannelMapAtom)
  const setSessionModelMap = useSetAtom(agentSessionModelMapAtom)
  const [defaultChannelId, setDefaultChannelId] = useAtom(agentChannelIdAtom)
  const [defaultModelId, setDefaultModelId] = useAtom(agentModelIdAtom)
  const sessions = useAtomValue(agentSessionsAtom)
  const sessionMeta = React.useMemo(
    () => sessions.find((s) => s.id === sessionId) ?? null,
    [sessions, sessionId],
  )
  const sessionAgentRuntime = sessionMeta?.agentRuntime ?? DEFAULT_AGENT_RUNTIME
  const projectTarget = React.useMemo(() => projectSessionTarget(sessionMeta ?? undefined, sessionMeta?.workspaceId ?? null), [sessionMeta])
  // 只恢复完整的渠道、模型配对，避免把历史渠道与全局默认模型拼接。
  const saved = projectTarget && sessionMeta?.channelId && sessionMeta.modelId ? sessionMeta : null
  const agentChannelId = saved?.channelId ?? sessionChannelMap.get(sessionId) ?? defaultChannelId
  const agentModelId = saved?.modelId ?? sessionModelMap.get(sessionId) ?? defaultModelId
  const requiredThinkingProfile = resolveKimiRequiredThinkingProfile(agentModelId ?? undefined)
  const agentChannelIds = useAtomValue(agentChannelIdsAtom)
  const setAgentChannelIds = useSetAtom(agentChannelIdsAtom)
  const [agentThinking, setAgentThinking] = useAtom(agentThinkingAtom)

  // Pi runtime 会话级思考级别（从全局设置读取，选择后写回）
  const [piThinkingLevel, setPiThinkingLevel] = React.useState<import('@gravitas/shared').AgentThinkingLevel | undefined>(undefined)
  React.useEffect(() => {
    let cancelled = false
    window.electronAPI.getSettings().then((settings) => {
      if (!cancelled && settings.agentThinkingLevel) setPiThinkingLevel(settings.agentThinkingLevel)
    })
    return () => { cancelled = true }
  }, [])
  const setSettingsOpen = useSetAtom(settingsOpenAtom)
  const setSettingsTab = useSetAtom(settingsTabAtom)
  const setDraftSessionIds = useSetAtom(draftSessionIdsAtom)
  const globalWorkspaceId = useAtomValue(currentAgentWorkspaceIdAtom)
  // 从会话元数据派生 workspaceId：会话数据已加载时以自身为准，未加载时回退全局 atom
  const currentWorkspaceId = React.useMemo(() => {
    if (!sessionMeta) return globalWorkspaceId // 数据未加载，回退全局
    return sessionMeta.workspaceId ?? null     // 数据已加载，以会话自身为准
  }, [sessionMeta, globalWorkspaceId])


  const [pendingPrompt, setPendingPrompt] = useAtom(agentPendingPromptAtom)
  const [pendingFiles, setPendingFiles] = useAtom(agentPendingFilesAtomFamily(sessionId))
  const workspaces = useAtomValue(agentWorkspacesAtom)
  // Goal 完成门禁：绑定固定基线验证（选择验证器 + 仓库，基线取当前 HEAD）
  const [gateOpen, setGateOpen] = React.useState(false)
  const [gateVerifiers, setGateVerifiers] = React.useState<Array<{ verifierId: string; revision: number }>>([])
  const [gateVerifierId, setGateVerifierId] = React.useState('')
  const [gateRepo, setGateRepo] = React.useState('')
  const [gatePending, setGatePending] = React.useState(false)

  const openGatePopover = React.useCallback(async () => {
    setGateOpen(true)
    try {
      const list = (await window.electronAPI.verifierList()) as Array<{ verifierId: string; revision: number }>
      setGateVerifiers(list)
      setGateVerifierId((prev) => prev || list[0]?.verifierId || '')
    } catch {
      setGateVerifiers([])
    }
    const root = workspaces.find((workspace) => workspace.id === currentWorkspaceId)?.rootPath
    setGateRepo((prev) => prev || root || '')
  }, [workspaces, currentWorkspaceId])

  const bindGate = React.useCallback(async () => {
    if (!activeGoal || gatePending) return
    setGatePending(true)
    try {
      await window.electronAPI.bindAgentGoalGate({ goalId: activeGoal.id, repoRoot: gateRepo.trim(), verifierId: gateVerifierId })
      toast.success('已绑定完成门禁：提交 complete 时将运行固定基线验证')
      setGateOpen(false)
      await refreshGoals()
    } catch (error) {
      toast.error(`绑定失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setGatePending(false)
    }
  }, [activeGoal, gatePending, gateRepo, gateVerifierId, refreshGoals])

  // 已有会话首次打开时，从会话保存的配对或全局默认值初始化 per-session map。
  // setter 内的 `prev.has(sessionId)` 守卫保证幂等，外层不再订阅 Map atom，
  // 避免 setter 写入 → atom 引用变化 → effect 重跑的自循环（React #185）。
  React.useEffect(() => {
    if (!sessionId) return
    if (agentChannelId) {
      setSessionChannelMap((prev) => {
        if (prev.has(sessionId)) return prev
        const map = new Map(prev)
        map.set(sessionId, agentChannelId)
        return map
      })
    }
    if (agentModelId) {
      setSessionModelMap((prev) => {
        if (prev.has(sessionId)) return prev
        const map = new Map(prev)
        map.set(sessionId, agentModelId)
        return map
      })
    }
  }, [sessionId, agentChannelId, agentModelId, setSessionChannelMap, setSessionModelMap])

  const contextStatus: AgentContextStatus = {
    isCompacting: streamState?.isCompacting ?? false,
    inputTokens: streamState?.inputTokens,
    outputTokens: streamState?.outputTokens,
    cacheReadTokens: streamState?.cacheReadTokens,
    cacheCreationTokens: streamState?.cacheCreationTokens,
    contextWindow: streamState?.contextWindow,
  }
  const setAgentStreamErrors = useSetAtom(agentStreamErrorsAtom)
  const planModeSessions = useAtomValue(agentPlanModeSessionsAtom)
  const isPlanMode = planModeSessions.has(sessionId)
  const permissionModeMap = useAtomValue(agentPermissionModeMapAtom)
  const defaultPermissionMode = useAtomValue(agentDefaultPermissionModeAtom)
  const persistedPermissionMode = useAtomValue(sessionPersistedPermissionModeAtom(sessionId))
  const permissionMode = permissionModeMap.get(sessionId) ?? persistedPermissionMode ?? defaultPermissionMode
  const isPermissionPlanMode = permissionMode === 'plan'
  const store = useStore()
  const currentQuotedSelection = useAtomValue(currentQuotedSelectionAtom)
  const setQuotedSelectionMap = useSetAtom(quotedSelectionMapAtom)

  /** 移除当前引用选中文本 */
  const handleRemoveQuotedSelection = React.useCallback(() => {
    setQuotedSelectionMap((prev) => {
      const m = new Map(prev)
      m.delete(sessionId)
      return m
    })
  }, [sessionId, setQuotedSelectionMap])

  const setPreviewFileMap = useSetAtom(previewFileMapAtom)
  const suggestionsMap = useAtomValue(agentPromptSuggestionsAtom)
  const suggestions = suggestionsMap.get(sessionId) ?? []
  const suggestion = suggestions[0] ?? null
  const setPromptSuggestions = useSetAtom(agentPromptSuggestionsAtom)
  const setAgentSessions = useSetAtom(agentSessionsAtom)
  const { openSession } = useOpenSession()
  const setAttachedDirsMap = useSetAtom(agentAttachedDirectoriesMapAtom)
  const attachedDirsMap = useAtomValue(agentAttachedDirectoriesMapAtom)
  const attachedDirs = attachedDirsMap.get(sessionId) ?? EMPTY_PATHS
  const setAttachedFilesMap = useSetAtom(agentAttachedFilesMapAtom)
  const attachedFilesMap = useAtomValue(agentAttachedFilesMapAtom)
  const attachedFiles = attachedFilesMap.get(sessionId) ?? EMPTY_PATHS
  const wsAttachedDirsMap = useAtomValue(workspaceAttachedDirectoriesMapAtom)
  const wsAttachedDirs = currentWorkspaceId ? (wsAttachedDirsMap.get(currentWorkspaceId) ?? EMPTY_PATHS) : EMPTY_PATHS
  const setWsAttachedFilesMap = useSetAtom(workspaceAttachedFilesMapAtom)
  const wsAttachedFilesMap = useAtomValue(workspaceAttachedFilesMapAtom)
  const wsAttachedFiles = currentWorkspaceId ? (wsAttachedFilesMap.get(currentWorkspaceId) ?? EMPTY_PATHS) : EMPTY_PATHS

  // 按 sessionId 切片订阅 drafts/draftHtml：仅本 session 草稿变化才让 AgentView 重渲染。
  // 输入框每次按键都会写整 Map atom，若直接订阅整 Map，AgentView 跟着每键重渲染。
  const inputContent = useAtomValue(agentSessionDraftAtomFamily(sessionId))
  const setDraftsMap = useSetAtom(agentSessionDraftsAtom)
  const setInputContent = React.useCallback((value: string) => {
    setDraftsMap((prev) => {
      const map = new Map(prev)
      if (value.trim() === '') {
        map.delete(sessionId)
      } else {
        map.set(sessionId, value)
      }
      return map
    })
  }, [sessionId, setDraftsMap])
  const inputHtmlContent = useAtomValue(agentSessionDraftHtmlAtomFamily(sessionId))
  const setDraftHtmlMap = useSetAtom(agentSessionDraftHtmlAtom)
  const setInputHtmlContent = React.useCallback((html: string) => {
    setDraftHtmlMap((prev) => {
      const map = new Map(prev)
      if (!html || html === '<p></p>') {
        map.delete(sessionId)
      } else {
        map.set(sessionId, html)
      }
      return map
    })
  }, [sessionId, setDraftHtmlMap])

  // 中断引导：检测到用户停止生成（含切到已中断的会话）且尚无建议时，
  // 补一条"继续"建议，复用现有建议卡片展示与发送链路，降低"接下来该说什么"的成本。
  const prevStoppedByUserRef = React.useRef(false)
  React.useEffect(() => {
    const justStopped = stoppedByUser && !prevStoppedByUserRef.current
    prevStoppedByUserRef.current = stoppedByUser
    if (!justStopped) return
    setPromptSuggestions((prev) => {
      // 不覆盖后端已推送的建议
      if (prev.has(sessionId)) return prev
      const map = new Map(prev)
      map.set(sessionId, ['继续刚才被中断的任务，从上次中断的位置接着完成剩余部分。'])
      return map
    })
  }, [stoppedByUser, sessionId, setPromptSuggestions])

  // ===== 编辑用户消息并重发 =====
  const editIntent = useAtomValue(editAgentUserMessageIntentAtom)
  const setEditIntent = useSetAtom(editAgentUserMessageIntentAtom)
  const setEditingUserMessage = useSetAtom(editingAgentUserMessageAtom)
  const editingUserMessage = useAtomValue(editingAgentUserMessageAtom).get(sessionId) ?? null
  const [editSendConfirmOpen, setEditSendConfirmOpen] = React.useState(false)
  /** 用户已确认"回退并发送"后放行 handleSend 的标记（避免再次弹确认） */
  const editSendConfirmedRef = React.useRef(false)

  // 消费编辑意图：回填输入框（剥离附件 XML 块）并进入编辑态。
  // 属于其他会话的意图留在 atom 中，等该会话的 AgentView 挂载后再消费。
  React.useEffect(() => {
    if (!editIntent || editIntent.sessionId !== sessionId) return
    setEditIntent(null)
    if (streaming) {
      toast.info('Agent 运行中，请完成后再编辑消息', {
        description: '编辑重发需要回退对话，运行中无法执行',
      })
      return
    }
    const refillText = stripAttachmentBlocks(editIntent.rawText)
    setInputContent(refillText)
    setInputHtmlContent('')
    setEditingUserMessage((prev) => {
      const map = new Map(prev)
      map.set(sessionId, { messageUuid: editIntent.messageUuid, rawText: editIntent.rawText })
      return map
    })
  }, [editIntent, sessionId, streaming, setEditIntent, setInputContent, setInputHtmlContent, setEditingUserMessage])

  /** 取消编辑：仅清除编辑目标，保留用户已修改的输入内容 */
  const handleCancelEditUserMessage = React.useCallback((): void => {
    setEditingUserMessage((prev) => {
      if (!prev.has(sessionId)) return prev
      const map = new Map(prev)
      map.delete(sessionId)
      return map
    })
  }, [sessionId, setEditingUserMessage])

  // 自定义斜杠命令：atom → ref（命令菜单以 ref 读取，避免菜单重挂载）
  const customCommands = useAtomValue(agentCustomCommandsAtom)
  const customCommandsRef = React.useRef(customCommands)
  customCommandsRef.current = customCommands

  /** 命令菜单插入自定义命令：填入提示词并聚焦输入框 */
  const handleInsertCustomCommand = React.useCallback((prompt: string): void => {
    setInputContent(prompt)
    setInputHtmlContent('')
    // 延迟聚焦，等待菜单关闭与触发符移除完成
    requestAnimationFrame(() => {
      const proseMirror = document.querySelector('[data-input-mode="agent"] .ProseMirror') as HTMLElement | null
      proseMirror?.focus()
    })
  }, [setInputContent, setInputHtmlContent])

  /** 命令菜单 → 管理自定义命令：打开设置页快捷键标签 */
  const handleManageCustomCommands = React.useCallback((): void => {
    setSettingsTab('shortcuts')
    setSettingsOpen(true)
  }, [setSettingsTab, setSettingsOpen])
  const sessionPathMap = useAtomValue(agentSessionPathMapAtom)
  const setSessionPathMap = useSetAtom(agentSessionPathMapAtom)
  const sessionPath = sessionPathMap.get(sessionId) ?? null
  const [workspaceFilesPath, setWorkspaceFilesPath] = React.useState<string | null>(null)
  const [isDragOver, setIsDragOver] = React.useState(false)

  // pendingFiles ref（供 addFilesAsAttachments 读取最新列表，避免闭包旧值）
  const pendingFilesRef = React.useRef(pendingFiles)
  React.useEffect(() => {
    pendingFilesRef.current = pendingFiles
  }, [pendingFiles])

  // 渠道已选但模型未选时，自动选择第一个可用模型
  const globalChannels = useAtomValue(channelsAtom)
  const runtimeChannelIds = React.useMemo(
    () => getAgentRuntimeChannelIds(globalChannels, agentChannelIds, sessionAgentRuntime),
    [globalChannels, agentChannelIds, sessionAgentRuntime],
  )
  const selectedChannelUsable = React.useMemo(
    () => projectTarget && agentChannelId && agentModelId
      ? hasEnabledModel(globalChannels, runtimeChannelIds, { channelId: agentChannelId, modelId: agentModelId })
      : isAgentRuntimeChannelUsable(globalChannels, agentChannelId, agentChannelIds, sessionAgentRuntime),
    [projectTarget, globalChannels, agentChannelId, agentModelId, runtimeChannelIds, agentChannelIds, sessionAgentRuntime],
  )
  // 当前选中渠道对象（用于 ContextUsageBadge 的订阅额度查询）
  const currentChannel = React.useMemo(
    () => globalChannels.find((c) => c.id === agentChannelId) ?? null,
    [globalChannels, agentChannelId],
  )

  // 检查 Agent 渠道列表中是否存在可用的模型（渠道 enabled + 模型 enabled）
  const hasAvailableModel = React.useMemo(() => {
    return runtimeChannelIds.length > 0
  }, [runtimeChannelIds])
  React.useEffect(() => {
    if (!agentChannelId || agentModelId) return
    if (!runtimeChannelIds.includes(agentChannelId)) return

    const channel = globalChannels.find((c) => c.id === agentChannelId && c.enabled)
    if (!channel) return

    const firstModel = channel.models.find((m) => m.enabled)
    if (!firstModel) return

    // 更新 per-session map（带幂等守卫，避免无意义写入导致 effect 自循环）
    setSessionModelMap((prev) => {
      if (prev.get(sessionId) === firstModel.id) return prev
      const map = new Map(prev)
      map.set(sessionId, firstModel.id)
      return map
    })
    // 全局默认值 + 持久化 IPC 也加幂等：firstModel 与当前 defaultModelId 相同时跳过，
    // 避免每次 agentChannelId / globalChannels 变化都重复写盘和触发 agentModelIdAtom 更新。
    if (!projectTarget && defaultModelId !== firstModel.id) {
      setDefaultModelId(firstModel.id)
      window.electronAPI.updateSettings({
        agentChannelId,
        agentModelId: firstModel.id,
      }).catch(console.error)
    }
  }, [agentChannelId, agentModelId, runtimeChannelIds, globalChannels, sessionId, setSessionModelMap, setDefaultModelId, defaultModelId, projectTarget])

  // 获取当前 session 的工作路径（文件浏览器需要）
  React.useEffect(() => {
    if (!currentWorkspaceId) {
      setSessionPathMap((prev) => {
        const map = new Map(prev)
        map.delete(sessionId)
        return map
      })
      return
    }

    window.electronAPI
      .getAgentSessionPath(currentWorkspaceId, sessionId)
      .then((path) => {
        if (path) {
          setSessionPathMap((prev) => {
            const map = new Map(prev)
            map.set(sessionId, path)
            return map
          })
        } else {
          setSessionPathMap((prev) => {
            const map = new Map(prev)
            map.delete(sessionId)
            return map
          })
        }
      })
      .catch(() => {
        setSessionPathMap((prev) => {
          const map = new Map(prev)
          map.delete(sessionId)
          return map
        })
      })
  }, [sessionId, currentWorkspaceId, setSessionPathMap])

  // 获取工作区共享文件目录路径（@ 引用时需要搜索）
  const workspaceSlug = workspaces.find((w) => w.id === currentWorkspaceId)?.slug ?? null
  React.useEffect(() => {
    if (!workspaceSlug) {
      setWorkspaceFilesPath(null)
      return
    }
    window.electronAPI
      .getWorkspaceFilesPath(workspaceSlug)
      .then(setWorkspaceFilesPath)
      .catch(() => setWorkspaceFilesPath(null))
  }, [workspaceSlug])

  // 获取工作区级附加文件（@ 引用和路径解析都需要）
  React.useEffect(() => {
    if (!workspaceSlug || !currentWorkspaceId) return
    window.electronAPI
      .getWorkspaceAttachedFiles(workspaceSlug)
      .then((files) => {
        setWsAttachedFilesMap((prev) => {
          const map = new Map(prev)
          map.set(currentWorkspaceId, files)
          return map
        })
      })
      .catch(console.error)
  }, [workspaceSlug, currentWorkspaceId, setWsAttachedFilesMap])

  // 工作区级目录（workspace shared files + 工作区级附加目录），@ 引用标记为工作区文件
  const workspaceDirs = React.useMemo(() => {
    const dirs: string[] = []
    if (workspaceFilesPath) dirs.push(workspaceFilesPath)
    for (const d of wsAttachedDirs) {
      if (!dirs.includes(d)) dirs.push(d)
    }
    return dirs
  }, [workspaceFilesPath, wsAttachedDirs])

  const attachedFileDirectories = React.useMemo(() => {
    const dirs: string[] = []
    for (const filePath of [...attachedFiles, ...wsAttachedFiles]) {
      const parent = getFileParentPath(filePath)
      if (parent && !dirs.includes(parent)) dirs.push(parent)
    }
    return dirs
  }, [attachedFiles, wsAttachedFiles])

  const workspaceMentionPaths = React.useMemo(() => {
    const paths = [...workspaceDirs]
    for (const filePath of wsAttachedFiles) {
      if (!paths.includes(filePath)) paths.push(filePath)
    }
    return paths
  }, [workspaceDirs, wsAttachedFiles])

  const sessionMentionPaths = React.useMemo(() => {
    const paths = [...attachedDirs]
    for (const filePath of attachedFiles) {
      if (!paths.includes(filePath)) paths.push(filePath)
    }
    return paths
  }, [attachedDirs, attachedFiles])

  // 合并会话级 + 工作区级附加目录，供消息区文件路径解析使用
  const allAttachedDirs = React.useMemo(() => {
    const dirs = [...attachedDirs]
    for (const d of workspaceDirs) {
      if (d && !dirs.includes(d)) dirs.push(d)
    }
    for (const filePath of [...attachedFiles, ...wsAttachedFiles]) {
      if (filePath && !dirs.includes(filePath)) dirs.push(filePath)
      const parent = getFileParentPath(filePath)
      if (parent && !dirs.includes(parent)) dirs.push(parent)
    }
    return dirs
  }, [attachedDirs, workspaceDirs, attachedFiles, wsAttachedFiles])

  // 监听消息刷新版本号
  const refreshMap = useAtomValue(agentMessageRefreshAtom)
  const refreshVersion = refreshMap.get(sessionId) ?? 0
  const messageLoadTarget = React.useMemo(() => ({
    sessionId,
    refreshVersion,
  }), [sessionId, refreshVersion])

  // 消息是否已完成首次加载（用于 auto-send 等待）
  const [messagesLoaded, setMessagesLoaded] = React.useState(false)
  const loadingSessionIdRef = React.useRef<string | null>(null)

  // 加载当前会话消息
  React.useEffect(() => {
    const targetSessionId = messageLoadTarget.sessionId
    // 只有切换会话时才进入 loading 态；同一会话在流式完成后的刷新要保留当前
    // persisted/live 消息，避免“助手气泡先消失、持久化消息再恢复”的空窗跳动。
    if (loadingSessionIdRef.current !== targetSessionId) {
      loadingSessionIdRef.current = targetSessionId
      setPersistedSDKMessages([])
      setMessagesLoaded(false)
    }
    let cancelled = false
    window.electronAPI.getAgentSessionTranscript(targetSessionId)
      .then((sdkMsgs) => {
        if (cancelled) return
        unstable_batchedUpdates(() => {
          setPersistedSDKMessages(sdkMsgs)
          setMessagesLoaded(true)

          // 消息加载完成后，同步清除流式展示状态和实时消息，
          // 确保 React 在一次渲染中同时显示持久化消息并移除流式气泡/实时消息，
          // 避免「实时消息已清 → 持久化消息未到」的空档闪烁
          // 注意：保留 inputTokens/contextWindow 以维持上下文用量圆环显示
          setStreamingStates((prev) => {
            const state = prev.get(targetSessionId)
            if (!state || state.running) return prev  // 仍在运行中，不清除
            const map = new Map(prev)
            if (state.inputTokens !== undefined) {
              // 保留 usage 数据，仅清除流式展示字段
              map.set(targetSessionId, {
                running: false,
                content: '',
                toolActivities: [],
                inputTokens: state.inputTokens,
                outputTokens: state.outputTokens,
                cacheReadTokens: state.cacheReadTokens,
                cacheCreationTokens: state.cacheCreationTokens,
                contextWindow: state.contextWindow,
                model: state.model,
              })
            } else {
              map.delete(targetSessionId)
            }
            return map
          })
          setLiveMessagesMap((prev) => {
            if (!prev.has(targetSessionId)) return prev
            // 仍在运行中，不清除实时消息（与 streamingStates 保护逻辑一致）
            const streamingState = store.get(agentStreamingStatesAtom).get(targetSessionId)
            if (streamingState?.running) return prev
            const map = new Map(prev)
            map.delete(targetSessionId)
            return map
          })
        })
      })
      .catch(console.error)
    return () => { cancelled = true }
  }, [messageLoadTarget, setStreamingStates, setLiveMessagesMap, store])

  // 从会话元数据初始化附加目录（仅冷启动水合，后续由 handleAttachFolder/handleDetachDirectory 实时写入）
  React.useEffect(() => {
    const meta = sessions.find((s) => s.id === sessionId)
    const dirs = meta?.attachedDirectories ?? []
    setAttachedDirsMap((prev) => {
      const existing = prev.get(sessionId)
      if (existing != null) return prev
      const map = new Map(prev)
      if (dirs.length > 0) {
        map.set(sessionId, dirs)
      }
      return map
    })
  }, [sessionId, sessions, setAttachedDirsMap])

  // 从会话元数据初始化附加文件（仅冷启动水合，后续由 attachFile/detachFile 实时写入）
  React.useEffect(() => {
    const meta = sessions.find((s) => s.id === sessionId)
    const files = meta?.attachedFiles ?? []
    setAttachedFilesMap((prev) => {
      const existing = prev.get(sessionId)
      if (existing != null) return prev
      const map = new Map(prev)
      if (files.length > 0) {
        map.set(sessionId, files)
      }
      return map
    })
  }, [sessionId, sessions, setAttachedFilesMap])

  // 自动发送 pending prompt（从快速任务窗口或设置页触发）
  // 等待 messagesLoaded 确保消息加载完成后再插入乐观消息，避免被加载结果覆盖。
  // 使用 queueMicrotask 延迟发送：避免 setState → 重渲染 → cleanup 取消 timer 的竞态。
  React.useEffect(() => {
    if (!messagesLoaded) return
    if (!pendingPrompt) return
    if (pendingPrompt.sessionId !== sessionId) return
    if (!agentChannelId || streaming) return

    // 快照当前上下文
    const snapshot = {
      message: pendingPrompt.message,
      channelId: agentChannelId,
      modelId: agentModelId || undefined,
      agentRuntime: sessionAgentRuntime,
      workspaceId: currentWorkspaceId || undefined,
      additionalDirectories: Array.from(new Set([...attachedDirs, ...attachedFileDirectories, ...(pendingPrompt.additionalDirectories ?? [])])),
    }
    setPendingPrompt(null)

    queueMicrotask(() => {
      // 初始化流式状态（startedAt 由渲染进程生成，传递给主进程原样回传，确保竞态保护使用同一个值）
      const streamStartedAt = Date.now()
      setStreamingStates((prev) => {
        const map = new Map(prev)
        const existing = prev.get(sessionId)
        map.set(sessionId, {
          running: true,
          content: '',
          toolActivities: [],
          model: snapshot.modelId,
          startedAt: streamStartedAt,
          inputTokens: existing?.inputTokens,
          contextWindow: existing?.contextWindow,
        })
        return map
      })

      // 乐观更新：SDKMessage 格式（Phase 4）
      const tempUserSDKMsg: SDKMessage = {
        type: 'user',
        message: {
          content: [{ type: 'text', text: snapshot.message }],
        },
        parent_tool_use_id: null,
        _createdAt: Date.now(),
      } as unknown as SDKMessage
      setPersistedSDKMessages((prev) => [...prev, tempUserSDKMsg])

      // 发送消息
      const input: AgentSendInput = {
        sessionId,
        userMessage: snapshot.message,
        channelId: snapshot.channelId,
        modelId: snapshot.modelId,
        agentRuntime: snapshot.agentRuntime,
        workspaceId: snapshot.workspaceId,
        startedAt: streamStartedAt,
        permissionModeOverride: permissionMode,
        ...(snapshot.additionalDirectories && snapshot.additionalDirectories.length > 0 && {
          additionalDirectories: snapshot.additionalDirectories,
        }),
      }
      window.electronAPI.sendAgentMessage(input).catch((error) => {
        console.error('[AgentView] 自动发送配置消息失败:', error)
        setStreamingStates((prev) => {
          const current = prev.get(sessionId)
          if (!current) return prev
          const map = new Map(prev)
          map.set(sessionId, { ...current, running: false })
          return map
        })
      })
    })
  }, [messagesLoaded, pendingPrompt, sessionId, agentChannelId, agentModelId, sessionAgentRuntime, currentWorkspaceId, streaming, setPendingPrompt, setStreamingStates, permissionMode, attachedDirs, attachedFileDirectories])
  // ===== 附件处理 =====

  /** 为文件生成唯一文件名（避免粘贴多张图片时文件名重复导致覆盖） */
  const makeUniqueFilename = React.useCallback((originalName: string, existingNames: string[]): string => {
    if (!existingNames.includes(originalName)) return originalName
    const dotIdx = originalName.lastIndexOf('.')
    const baseName = dotIdx > 0 ? originalName.slice(0, dotIdx) : originalName
    const ext = dotIdx > 0 ? originalName.slice(dotIdx) : ''
    let counter = 1
    while (existingNames.includes(`${baseName}-${counter}${ext}`)) {
      counter++
    }
    return `${baseName}-${counter}${ext}`
  }, [])

  const attachSessionFile = React.useCallback(async (filePath: string): Promise<void> => {
    const updated = await window.electronAPI.attachFile({ sessionId, filePath })
    setAttachedFilesMap((prev) => {
      const map = new Map(prev)
      map.set(sessionId, updated)
      return map
    })
  }, [sessionId, setAttachedFilesMap])

  /** 将 File 对象列表添加为待发送附件 */
  const addFilesAsAttachments = React.useCallback(async (files: File[], sourcePaths?: Map<File, string>): Promise<void> => {
    // 收集已有的 pending 文件名，用于去重
    const usedNames: string[] = pendingFilesRef.current.map((f) => f.filename)

    const pathBackedFiles: string[] = []
    const rejectedLargeFiles: string[] = []

    for (const file of files) {
      try {
        if (file.size > MAX_ATTACHMENT_SIZE) {
          const sourcePath = sourcePaths?.get(file)
          if (!sourcePath) {
            rejectedLargeFiles.push(file.name)
            continue
          }
          await attachSessionFile(sourcePath)

          const previewUrl = file.type.startsWith('image/') ? URL.createObjectURL(file) : undefined
          const uniqueFilename = makeUniqueFilename(file.name, usedNames)
          usedNames.push(uniqueFilename)

          const pending: AgentPendingFile = {
            id: `pending-${Date.now()}-${Math.random().toString(36).slice(2)}`,
            filename: uniqueFilename,
            mediaType: file.type || 'application/octet-stream',
            size: file.size,
            previewUrl,
            sourcePath,
          }

          setPendingFiles((prev) => [...prev, pending])
          pathBackedFiles.push(uniqueFilename)
          continue
        }

        const base64 = await fileToBase64(file)
        const previewUrl = file.type.startsWith('image/') ? URL.createObjectURL(file) : undefined
        const uniqueFilename = makeUniqueFilename(file.name, usedNames)
        usedNames.push(uniqueFilename)

        const pending: AgentPendingFile = {
          id: `pending-${Date.now()}-${Math.random().toString(36).slice(2)}`,
          filename: uniqueFilename,
          mediaType: file.type || 'application/octet-stream',
          size: file.size,
          previewUrl,
        }

        if (!window.__pendingAgentFileData) {
          window.__pendingAgentFileData = new Map<string, string>()
        }
        window.__pendingAgentFileData.set(pending.id, base64)

        setPendingFiles((prev) => [...prev, pending])
      } catch (error) {
        console.error('[AgentView] 添加附件失败:', error)
      }
    }

    if (pathBackedFiles.length > 0) {
      toast.success(`已将大文件作为附加文件引用：${formatFileNames(pathBackedFiles)}`)
    }
    if (rejectedLargeFiles.length > 0) {
      toast.error(`以下文件超过 100MB 且无法取得本地路径，已跳过：${formatFileNames(rejectedLargeFiles)}`)
    }
  }, [attachSessionFile, makeUniqueFilename, setPendingFiles])

  const addLargeDialogFilesAsReferences = React.useCallback(async (files: FileDialogLargeFile[]): Promise<void> => {
    if (files.length === 0) return
    const usedNames: string[] = pendingFilesRef.current.map((f) => f.filename)
    const added: string[] = []
    const rejected: string[] = []

    for (const file of files) {
      try {
        await attachSessionFile(file.path)
        const uniqueFilename = makeUniqueFilename(file.filename, usedNames)
        usedNames.push(uniqueFilename)

        const pending: AgentPendingFile = {
          id: `pending-${Date.now()}-${Math.random().toString(36).slice(2)}`,
          filename: uniqueFilename,
          mediaType: file.mediaType,
          size: file.size,
          sourcePath: file.path,
        }

        setPendingFiles((prev) => [...prev, pending])
        added.push(uniqueFilename)
      } catch (error) {
        console.error('[AgentView] 附加大文件失败:', error)
        rejected.push(file.filename)
      }
    }

    if (added.length > 0) {
      toast.success(`已将大文件作为附加文件引用：${formatFileNames(added)}`)
    }
    if (rejected.length > 0) {
      toast.error(`以下文件附加失败，已跳过：${formatFileNames(rejected)}`)
    }
  }, [attachSessionFile, makeUniqueFilename, setPendingFiles])

  /** 打开文件选择对话框 */
  const handleOpenFileDialog = React.useCallback(async (): Promise<void> => {
    try {
      const result = await window.electronAPI.openFileDialog()
      const largeFiles = result.largeFiles ?? []
      const skippedFiles = result.skippedFiles ?? []
      if (result.files.length === 0 && largeFiles.length === 0 && skippedFiles.length === 0) return

      const oversized: string[] = []

      for (const fileInfo of result.files) {
        if (fileInfo.size > MAX_ATTACHMENT_SIZE) {
          oversized.push(fileInfo.filename)
          continue
        }
        const previewUrl = fileInfo.mediaType.startsWith('image/')
          ? `data:${fileInfo.mediaType};base64,${fileInfo.data}`
          : undefined

        const pending: AgentPendingFile = {
          id: `pending-${Date.now()}-${Math.random().toString(36).slice(2)}`,
          filename: fileInfo.filename,
          mediaType: fileInfo.mediaType,
          size: fileInfo.size,
          previewUrl,
        }

        if (!window.__pendingAgentFileData) {
          window.__pendingAgentFileData = new Map<string, string>()
        }
        window.__pendingAgentFileData.set(pending.id, fileInfo.data)

        setPendingFiles((prev) => [...prev, pending])
      }

      if (oversized.length > 0) {
        toast.error(`以下文件超过 100MB 且无法取得本地路径，已跳过：${formatFileNames(oversized)}`)
      }
      await addLargeDialogFilesAsReferences(largeFiles)
      if (skippedFiles.length > 0) {
        toast.warning(`以下文件无法读取，已跳过：${formatFileNames(skippedFiles.map((f) => f.filename))}`)
      }
    } catch (error) {
      console.error('[AgentView] 文件选择对话框失败:', error)
    }
  }, [addLargeDialogFilesAsReferences, setPendingFiles])

  /** 附加文件夹（不复制，仅记录路径） */
  const handleAttachFolder = React.useCallback(async (): Promise<void> => {
    try {
      const result = await window.electronAPI.openFolderDialog()
      if (!result) return

      const updated = await window.electronAPI.attachDirectory({
        sessionId,
        directoryPath: result.path,
      })

      setAttachedDirsMap((prev) => {
        const map = new Map(prev)
        map.set(sessionId, updated)
        return map
      })

      toast.success(`已附加目录: ${result.name}`)
    } catch (error) {
      console.error('[AgentView] 附加文件夹失败:', error)
      toast.error('附加文件夹失败')
    }
  }, [sessionId, setAttachedDirsMap])

  /** 移除待发送文件 */
  const handleRemoveFile = React.useCallback((id: string): void => {
    setPendingFiles((prev) => {
      const file = prev.find((f) => f.id === id)
      if (file?.previewUrl?.startsWith('blob:')) {
        URL.revokeObjectURL(file.previewUrl)
      }
      window.__pendingAgentFileData?.delete(id)
      return prev.filter((f) => f.id !== id)
    })
  }, [setPendingFiles])

  /** 点击 clipboard 附件时，在右侧预览面板中显示内容 */
  const handleClipboardPreview = React.useCallback(async (file: AgentPendingFile) => {
    const base64 = window.__pendingAgentFileData?.get(file.id)
    if (!base64) return

    try {
      // atob 解码得到二进制字符串，需用 TextDecoder 正确还原 UTF-8 文本
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
      const text = new TextDecoder('utf-8').decode(bytes)
      const tmpPath = await window.electronAPI.writeClipboardPreview(file.filename, text)
      const tmpDir = tmpPath.substring(0, tmpPath.lastIndexOf('/'))
      setPreviewFileMap((prev) => {
        const m = new Map(prev)
        m.set(sessionId, { filePath: tmpPath, previewOnly: true, readOnly: true, basePaths: [tmpDir] })
        return m
      })
      store.set(previewPanelOpenMapAtom, (prev) => { const m = new Map(prev); m.set(sessionId, true); return m })
    } catch (error) {
      console.error('[AgentView] clipboard 预览写入失败:', error)
    }
  }, [sessionId, setPreviewFileMap, store])

  /** 粘贴文件处理 */
  const handlePasteFiles = React.useCallback((files: File[]): void => {
    addFilesAsAttachments(files)
  }, [addFilesAsAttachments])

  /** 粘贴超长文本时转为待发送附件，避免把大段内容直接塞进输入框 */
  const handlePasteLongText = React.useCallback((text: string): void => {
    const file = createClipboardTextFile(text)
    addFilesAsAttachments([file])
      .then(() => {
        toast.success('已将超长文本转为附件', {
          description: file.name,
        })
      })
      .catch((error) => {
        console.error('[AgentView] 超长文本转附件失败:', error)
        toast.error('超长文本转附件失败')
      })
  }, [addFilesAsAttachments])

  /** 拖放处理 */
  const handleDragOver = React.useCallback((e: React.DragEvent): void => {
    e.preventDefault()
    e.stopPropagation()
    setIsDragOver(true)
  }, [])

  const handleDragLeave = React.useCallback((e: React.DragEvent): void => {
    e.preventDefault()
    e.stopPropagation()
    setIsDragOver(false)
  }, [])

  const handleDrop = React.useCallback(async (e: React.DragEvent): Promise<void> => {
    e.preventDefault()
    e.stopPropagation()
    setIsDragOver(false)

    const droppedFiles = Array.from(e.dataTransfer.files)
    if (droppedFiles.length === 0) return

    // 通过 preload 的 webUtils.getPathForFile 获取真实路径
    const pathMap = new Map<string, File>()
    const paths: string[] = []
    for (const f of droppedFiles) {
      try {
        const p = window.electronAPI.getPathForFile(f)
        if (p) {
          paths.push(p)
          pathMap.set(p, f)
        }
      } catch { /* 无法获取路径时忽略 */ }
    }

    if (paths.length > 0) {
      try {
        // 通过主进程检测目录 vs 文件
        const { directories, files: filePaths } = await window.electronAPI.checkPathsType(paths)

        // 拖拽的文件夹直接附加
        for (const dirPath of directories) {
          try {
            const updated = await window.electronAPI.attachDirectory({
              sessionId,
              directoryPath: dirPath,
            })
            setAttachedDirsMap((prev) => {
              const map = new Map(prev)
              map.set(sessionId, updated)
              return map
            })
            const dirName = dirPath.split('/').pop() || dirPath
            toast.success(`已附加目录: ${dirName}`)
          } catch (error) {
            console.error('[AgentView] 拖拽附加文件夹失败:', error)
          }
        }

        // 普通文件作为附件
        const regularFiles = filePaths.map((p) => pathMap.get(p)!).filter(Boolean)
        if (regularFiles.length > 0) {
          const fileSourcePaths = new Map<File, string>()
          for (const path of filePaths) {
            const file = pathMap.get(path)
            if (file) fileSourcePaths.set(file, path)
          }
          addFilesAsAttachments(regularFiles, fileSourcePaths)
        }
      } catch (error) {
        console.error('[AgentView] 路径检测失败，回退处理:', error)
        addFilesAsAttachments(droppedFiles)
      }
    } else {
      // 无路径信息：回退，所有项按普通文件处理
      addFilesAsAttachments(droppedFiles)
    }
  }, [sessionId, addFilesAsAttachments, setAttachedDirsMap])

  /** ModelSelector 选择回调 */
  const handleModelSelect = React.useCallback(async (option: ModelOption): Promise<void> => {
    if (projectTarget) {
      try {
        const updated = await window.electronAPI.updateProjectSessionModel(sessionId, projectTarget, {
          channelId: option.channelId, modelId: option.modelId,
        })
        setAgentSessions(prev => prev.map(item => item.id === sessionId ? updated : item))
      } catch (error) {
        toast.error(error instanceof Error ? error.message : '切换模型失败，请重新打开项目')
        return
      }
    } else if (verifyProject) {
      toast.error('项目会话归属已变化，请重新打开项目')
      return
    }

    // 更新当前会话的 per-session 配置
    setSessionChannelMap((prev) => {
      const map = new Map(prev)
      map.set(sessionId, option.channelId)
      return map
    })
    setSessionModelMap((prev) => {
      const map = new Map(prev)
      map.set(sessionId, option.modelId)
      return map
    })

    if (projectTarget) return

    // 自动将选中的渠道加入 Agent 可用渠道白名单
    const updatedChannelIds = agentChannelIds.includes(option.channelId)
      ? agentChannelIds
      : [...agentChannelIds, option.channelId]
    if (updatedChannelIds !== agentChannelIds) {
      setAgentChannelIds(updatedChannelIds)
    }

    // 同时更新全局默认值（新会话继承）
    setDefaultChannelId(option.channelId)
    setDefaultModelId(option.modelId)

    // 持久化到设置
    window.electronAPI.updateSettings({
      agentChannelId: option.channelId,
      agentModelId: option.modelId,
      agentChannelIds: updatedChannelIds,
    }).catch(console.error)
  }, [sessionId, projectTarget, verifyProject, setAgentSessions, setSessionChannelMap, setSessionModelMap, setDefaultChannelId, setDefaultModelId, agentChannelIds, setAgentChannelIds])

  const handleAgentRuntimeChange = React.useCallback(async (runtime: AgentRuntime): Promise<void> => {
    if (runtime === sessionAgentRuntime) {
      requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-input-mode="agent"] .ProseMirror')?.focus())
      return
    }
    if (streaming) {
      toast.info('Agent 运行中，完成后再切换 Runtime')
      return
    }

    const previousSessionMeta = sessionMeta
    if (sessionMeta) {
      setAgentSessions((prev) => prev.map((item) => (
        item.id === sessionId
          ? { ...item, agentRuntime: runtime, sdkSessionId: undefined, updatedAt: Date.now() }
          : item
      )))
    }

    try {
      const updated = await window.electronAPI.updateSessionAgentRuntime(sessionId, runtime)
      setAgentSessions((prev) => prev.map((item) => item.id === sessionId ? updated : item))
      window.electronAPI.updateSettings({ agentRuntime: runtime }).catch((error) => {
        console.error('[AgentView] 保存 Agent Runtime 默认值失败:', error)
      })
    } catch (error) {
      console.error('[AgentView] 切换 Agent Runtime 失败:', error)
      if (previousSessionMeta) {
        setAgentSessions((prev) => prev.map((item) => item.id === sessionId ? previousSessionMeta : item))
      }
      toast.error('Agent Runtime 切换失败', { description: String(error) })
    } finally {
      requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-input-mode="agent"] .ProseMirror')?.focus())
    }
  }, [sessionAgentRuntime, sessionId, sessionMeta, setAgentSessions, streaming])

  /** 构建 externalSelectedModel 给 ModelSelector */
  const externalSelectedModel = React.useMemo(() => {
    if (!agentChannelId || !agentModelId) return null
    return { channelId: agentChannelId, modelId: agentModelId }
  }, [agentChannelId, agentModelId])

  const checkingProject = React.useRef(false)
  /** 发送消息 */
  const currentReference = React.useRef(reference)
  React.useLayoutEffect(() => { currentReference.current = reference }, [reference])
  const handleSend = React.useCallback(async (overrideText?: string, confirmedId?: string): Promise<void> => {
    const text = inputContent.trim()
    // 如果输入为空但有建议，使用建议内容；overrideText 用于点击指定建议条目时直接发送该条
    const effectiveText = overrideText ?? text ?? suggestion ?? ''
    if ((!effectiveText && pendingFiles.length === 0) || !agentChannelId || !selectedChannelUsable || !hasAvailableModel) return

    if (reference && !confirmedId) {
      toast.info('请在输入框上方预览并确认本轮引用')
      return
    }
    if (confirmedId && (!reference || reference.citation.invalid)) return
    if (verifyProject) {
      if (checkingProject.current) return
      checkingProject.current = true
      try {
        if (!await verifyProject()) return
      } finally {
        checkingProject.current = false
      }
    }

    if (reference?.citation !== currentReference.current?.citation) return
    if (reference) {
      if (streaming || pendingFiles.length || store.get(quotedSelectionMapAtom).has(sessionId)
        || store.get(editingAgentUserMessageAtom).has(sessionId)) {
        toast.info('只读引用需等待当前任务完成，并移除其他附件、文件选区或编辑状态')
        return
      }
      if (store.get(agentSessionDraftAtomFamily(sessionId)).trim() !== effectiveText) return
    }

    // ===== 编辑重发分支 =====
    // 处于编辑态时，发送前必须先回退到目标消息之前（复用 rewindSession 的文件恢复），
    // 因此先弹确认；用户确认后由 ref 标记放行，在下一段真正执行回退并继续发送流程。
    const editingTarget = store.get(editingAgentUserMessageAtom).get(sessionId)
    if (editingTarget && !editSendConfirmedRef.current) {
      if (streaming) {
        toast.info('Agent 运行中，请完成后再编辑重发')
        return
      }
      const plan = resolveEditRewindAnchor(persistedSDKMessages, editingTarget.messageUuid)
      if (!plan) {
        toast.error('该消息不支持编辑重发', {
          description: '该消息之前没有可回退的对话点，可复制内容后作为新消息发送',
        })
        return
      }
      setEditSendConfirmOpen(true)
      return
    }

    if (editingTarget && editSendConfirmedRef.current) {
      editSendConfirmedRef.current = false
      const plan = resolveEditRewindAnchor(persistedSDKMessages, editingTarget.messageUuid)
      if (!plan) {
        toast.error('该消息不支持编辑重发', {
          description: '该消息之前没有可回退的对话点，可复制内容后作为新消息发送',
        })
        return
      }
      try {
        await window.electronAPI.rewindSession({
          sessionId,
          assistantMessageUuid: plan.anchorAssistantUuid,
        })
      } catch (error) {
        console.error('[AgentView] 编辑重发回退失败:', error)
        toast.error('回退失败，消息未发送', {
          description: error instanceof Error ? error.message : '未知错误',
        })
        return
      }
      // 本地截断消息与实时消息状态（与后端 JSONL 截断保持一致），
      // 不走刷新重载，避免重载与本次发送的乐观更新竞态。
      setPersistedSDKMessages((prev) => prev.slice(0, plan.keptCount))
      store.set(liveMessagesMapAtom, (prev) => {
        if (!prev.has(sessionId)) return prev
        const map = new Map(prev)
        map.delete(sessionId)
        return map
      })
      // 文件已被回退，预览面板的 diff 内容已过期，触发刷新
      store.set(agentDiffRefreshVersionAtom, (prev) => {
        const map = new Map(prev)
        map.set(sessionId, (prev.get(sessionId) ?? 0) + 1)
        return map
      })
      setEditingUserMessage((prev) => {
        if (!prev.has(sessionId)) return prev
        const map = new Map(prev)
        map.delete(sessionId)
        return map
      })
    }
    const additionalDirectoriesForRun = new Set(attachedDirs)
    for (const dir of attachedFileDirectories) {
      additionalDirectoriesForRun.add(dir)
    }

    // 上一条消息仍在处理中，直接追加发送
    if (streaming) {
      // 流式追加时暂不支持附件（仅支持纯文本），排队等待处理
      if (pendingFiles.length > 0) {
        toast.info('Agent 运行中暂不支持发送附件', {
          description: '请等待完成后再发送附件，或先撤除附件仅发送文本',
        })
        return
      }

      const queueId = `aq-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`

      // 1. 入队展示（乐观），等主进程排到执行时再进入流式
      store.set(queuedAgentMessagesAtom, (prev) => {
        const map = new Map(prev)
        const cur = map.get(sessionId) ?? []
        map.set(sessionId, [...cur, { queueId, content: effectiveText }])
        return map
      })

      // 2. 清空输入框
      setInputContent('')
      setInputHtmlContent('')
      setPromptSuggestions((prev) => {
        if (!prev.has(sessionId)) return prev
        const map = new Map(prev)
        map.delete(sessionId)
        return map
      })

      // 3. 正常发送：后端 detect 会话运行中会将此消息进 FIFO 队列（clientQueueId 关联贴片）
      const queuedInput: AgentSendInput = {
        sessionId,
        userMessage: effectiveText,
        channelId: agentChannelId,
        modelId: agentModelId || undefined,
        agentRuntime: sessionAgentRuntime,
        workspaceId: currentWorkspaceId || undefined,
        startedAt: Date.now(),
        permissionModeOverride: permissionMode,
        clientQueueId: queueId,
      }
      window.electronAPI.sendAgentMessage(queuedInput).catch((error) => {
        console.error('[AgentView] 排队发送失败:', error)
        toast.error('排队发送失败', { description: String(error) })
        // 回滚：从排队贴片移除
        store.set(queuedAgentMessagesAtom, (prev) => {
          const map = new Map(prev)
          const cur = (map.get(sessionId) ?? []).filter((q) => q.queueId !== queueId)
          if (cur.length === 0) map.delete(sessionId)
          else map.set(sessionId, cur)
          return map
        })
      })
      return
    }

    // 清除当前会话的错误消息
    setAgentStreamErrors((prev) => {
      if (!prev.has(sessionId)) return prev
      const map = new Map(prev)
      map.delete(sessionId)
      return map
    })

    // 清除当前会话的提示建议
    setPromptSuggestions((prev) => {
      if (!prev.has(sessionId)) return prev
      const map = new Map(prev)
      map.delete(sessionId)
      return map
    })

    // 1. 如果有 pending 文件，先保存到 session 目录
    let fileReferences = ''
    const fileAttachments: FileAttachment[] = []
    if (pendingFiles.length > 0) {
      const workspace = workspaces.find((w) => w.id === currentWorkspaceId)
      if (!workspace) {
        toast.warning('暂时无法发送附件', {
          description: '当前 Agent 会话没有绑定有效工作区。请在顶部选择工作区，或新建 Agent 会话后重新上传。',
        })
        return
      }

      // 区分：已有 sourcePath 的文件（从侧面板添加）直接引用，其余需要保存
      const existingFiles = pendingFiles.filter((f) => f.sourcePath)
      const newFiles = pendingFiles.filter((f) => !f.sourcePath)

      const allRefs: Array<{ filename: string; targetPath: string }> = []

      // 已有路径的文件直接引用，同时构造 FileAttachment 供多模态 runtime 使用
      for (const f of existingFiles) {
        const sourcePath = f.sourcePath!
        allRefs.push({ filename: f.filename, targetPath: sourcePath })
        fileAttachments.push({
          id: f.id,
          filename: f.filename,
          mediaType: f.mediaType,
          size: f.size,
          localPath: sourcePath,
        })
        const parentPath = getFileParentPath(sourcePath)
        if (parentPath) additionalDirectoriesForRun.add(parentPath)
      }

      // 新上传的文件保存到 session 目录
      if (newFiles.length > 0) {
        const filesToSave = newFiles.map((f) => ({
          filename: f.filename,
          data: window.__pendingAgentFileData?.get(f.id) || '',
        }))
        const missingDataFiles = filesToSave.filter((f) => !f.data).map((f) => f.filename)
        if (missingDataFiles.length > 0) {
          toast.error('附件数据已失效', {
            description: `请移除后重新添加文件：${missingDataFiles.join('、')}`,
          })
          return
        }

        try {
          const saved = await window.electronAPI.saveFilesToAgentSession({
            workspaceSlug: workspace.slug,
            sessionId,
            files: filesToSave,
          })
          if (saved.length !== newFiles.length) {
            console.warn('[AgentView] 部分附件保存时被跳过', { expected: newFiles.length, actual: saved.length })
          }
          for (let i = 0; i < saved.length; i++) {
            const pending = newFiles[i]
            const result = saved[i]
            if (!pending || !result) continue
            allRefs.push({ filename: result.filename, targetPath: result.targetPath })
            fileAttachments.push({
              id: pending.id,
              filename: result.filename,
              mediaType: pending.mediaType,
              size: result.size,
              localPath: result.targetPath,
            })
          }
        } catch (error) {
          console.error('[AgentView] 保存附件到 session 失败:', error)
          toast.error('附件保存失败', {
            description: '请确认当前工作区可用，或新建 Agent 会话后重新上传。',
          })
          return
        }
      }

      if (allRefs.length === 0) {
        toast.error('附件没有成功加入消息', {
          description: '请重新上传文件，或切换到有效工作区后再试。',
        })
        return
      }

      const refs = allRefs.map((f) => `- ${f.filename}: ${f.targetPath}`).join('\n')
      fileReferences += `<attached_files>\n${refs}\n</attached_files>\n\n`

      // 清理
      for (const f of pendingFiles) {
        if (f.previewUrl?.startsWith('blob:')) URL.revokeObjectURL(f.previewUrl)
        window.__pendingAgentFileData?.delete(f.id)
      }
      setPendingFiles([])
    }

    // 构建引用选中文本：内联 XML 拼入 prompt，对话框不展示（parseAttachedFiles 剥离）
    const quotedSelection = store.get(quotedSelectionMapAtom).get(sessionId)
    if (quotedSelection) {
      const capturedAt = quotedSelection.capturedAt
      // XML 转义：path 走完整实体编码（&, <, >, "），text 仅需防误闭合外层标签
      const safePath = quotedSelection.filePath
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
      const safeText = quotedSelection.text.replace(/<\/quoted_file>/gi, '</quoted_file_>')
      const quotedBlock = `<quoted_file path="${safePath}">\n${safeText}\n</quoted_file>\n\n`
      fileReferences = fileReferences + quotedBlock

      store.set(quotedSelectionMapAtom, (prev) => {
        const m = new Map(prev)
        const current = m.get(sessionId)
        if (current && current.capturedAt === capturedAt) m.delete(sessionId)
        return m
      })
    }

    // 2. 构建最终消息
    const finalMessage = fileReferences + effectiveText

    // 清除打断状态（上一轮的打断标记不再显示）
    store.set(stoppedByUserSessionsAtom, (prev: Set<string>) => {
      if (!prev.has(sessionId)) return prev
      const next = new Set(prev)
      next.delete(sessionId)
      return next
    })

    // 取消 draft 标记，让会话出现在侧边栏
    setDraftSessionIds((prev: Set<string>) => {
      if (!prev.has(sessionId)) return prev
      const next = new Set(prev)
      next.delete(sessionId)
      return next
    })

    // 初始化流式状态（startedAt 由渲染进程生成，传递给主进程原样回传，确保竞态保护使用同一个值）
    const streamStartedAt = Date.now()
    setStreamingStates((prev) => {
      const map = new Map(prev)
      const existing = prev.get(sessionId)
      map.set(sessionId, {
        running: true,
        content: '',
        toolActivities: [],
        model: agentModelId || undefined,
        startedAt: streamStartedAt,
        inputTokens: existing?.inputTokens,
        contextWindow: existing?.contextWindow,
      })
      return map
    })

    // 乐观更新：SDKMessage 格式的用户消息（Phase 4）
    const tempUserSDKMsg: SDKMessage = {
      type: 'user',
      message: {
        content: [{ type: 'text', text: finalMessage }],
      },
      parent_tool_use_id: null,
      _createdAt: Date.now(),
    } as unknown as SDKMessage
    setPersistedSDKMessages((prev) => [...prev, tempUserSDKMsg])

    const input: AgentSendInput = {
      sessionId,
      userMessage: finalMessage,
      ...(reference && confirmedId ? {
        clientQueueId: confirmedId,
        sourceSnapshot: { sessionId: reference.citation.sessionId, snapshotId: reference.citation.snapshotId },
      } : {}),
      channelId: agentChannelId,
      modelId: agentModelId || undefined,
      agentRuntime: sessionAgentRuntime,
      workspaceId: currentWorkspaceId || undefined,
      startedAt: streamStartedAt,
      permissionModeOverride: permissionMode,
      ...(fileAttachments.length > 0 && { attachments: fileAttachments }),
      ...(additionalDirectoriesForRun.size > 0 && { additionalDirectories: Array.from(additionalDirectoriesForRun) }),
      // 解析用户消息中的 Skill/MCP/会话引用，传递结构化元数据给后端
      ...(() => {
        const skills = [...effectiveText.matchAll(/\/skill:(\S+)/g)].map(m => m[1]).filter(Boolean) as string[]
        const mcps = [...effectiveText.matchAll(/#mcp:(\S+)/g)].map(m => m[1]).filter(Boolean) as string[]
        const sessionIds = [...effectiveText.matchAll(/&session:(\S+)/g)].map(m => m[1]).filter(Boolean) as string[]
        const agentEmployees = [...effectiveText.matchAll(/@member:(\S+)/g)].map(m => m[1]).filter(Boolean) as string[]
        return {
          ...(skills.length > 0 && { mentionedSkills: skills }),
          ...(mcps.length > 0 && { mentionedMcpServers: mcps }),
          ...(sessionIds.length > 0 && { mentionedSessionIds: sessionIds }),
          ...(agentEmployees.length > 0 && { mentionedAgentEmployees: agentEmployees }),
        }
      })(),
    }

    setInputContent('')
    setInputHtmlContent('')

    // Goal 在主进程解析 @Goal 后创建。发送后主动刷新，避免只在切换会话时才看到
    // Goal 状态、暂停与停止入口；延迟一个事件循环确保 IPC 已进入主进程处理器。
    const createsGoal = /^\s*@goal\b/i.test(effectiveText)
    if (createsGoal) {
      setTimeout(() => { void refreshGoals() }, 0)
    }

    window.electronAPI.sendAgentMessage(input).then(() => reference?.remove()).catch((error) => {
      if (reference) {
        reference.invalidate()
        setPersistedSDKMessages(previous => previous.filter(message => message !== tempUserSDKMsg))
        if (!store.get(agentSessionDraftAtomFamily(sessionId))) setInputContent(effectiveText)
        toast.error('引用发送失败，请重新读取并预览', { description: String(error) })
      }
      console.error('[AgentView] 发送消息失败:', error)
      setStreamingStates((prev) => {
        const current = prev.get(sessionId)
        if (!current) return prev
        const map = new Map(prev)
        map.set(sessionId, { ...current, running: false })
        return map
      })
    }).finally(() => { void refreshGoals() })
  }, [reference, verifyProject, inputContent, pendingFiles, attachedDirs, attachedFileDirectories, sessionId, agentChannelId, agentModelId, sessionAgentRuntime, currentWorkspaceId, workspaces, streaming, suggestion, selectedChannelUsable, hasAvailableModel, store, setStreamingStates, setPendingFiles, setAgentStreamErrors, setPromptSuggestions, setInputContent, permissionMode, setInputHtmlContent, persistedSDKMessages, setEditingUserMessage, // 取消 draft 标记，让会话出现在侧边栏
    setDraftSessionIds, refreshGoals])

  /** 停止生成 */
  const handleStop = React.useCallback((): void => {
    setStreamingStates((prev) => {
      const current = prev.get(sessionId)
      if (!current || !current.running) return prev
      const map = new Map(prev)
      map.set(sessionId, {
        ...current,
        running: false,
        ...finalizeStreamingActivities(current.toolActivities),
      })
      return map
    })

    window.electronAPI.stopAgent(sessionId).catch(console.error)
  }, [sessionId, setStreamingStates])

  /** 手动发送 /compact 命令 */
  const handleCompact = React.useCallback((): void => {
    if (!agentChannelId || streaming) return

    const streamStartedAt = Date.now()
    const localUuid = crypto.randomUUID()

    // 1. 立即注入合成用户消息（/compact 气泡立刻可见，与普通发送路径一致）
    const syntheticMsg: import('@gravitas/shared').SDKMessage = {
      type: 'user',
      uuid: localUuid,
      message: {
        content: [{ type: 'text', text: '/compact' }],
      },
      parent_tool_use_id: null,
      _createdAt: streamStartedAt,
    } as unknown as import('@gravitas/shared').SDKMessage

    store.set(liveMessagesMapAtom, (prev) => {
      const map = new Map(prev)
      const current = map.get(sessionId) ?? []
      map.set(sessionId, [...current, syntheticMsg])
      return map
    })

    // 2. 初始化流式状态；压缩指示器只由后端 started/终止态驱动，避免发送失败后残留。
    setStreamingStates((prev) => {
      const map = new Map(prev)
      const current = prev.get(sessionId) ?? {
        running: true,
        content: '',
        toolActivities: [],
        model: agentModelId || undefined,
        startedAt: streamStartedAt,
      }
      map.set(sessionId, { ...current, running: true, startedAt: streamStartedAt })
      return map
    })

    window.electronAPI.sendAgentMessage({
      sessionId,
      userMessage: '/compact',
      channelId: agentChannelId,
      modelId: agentModelId || undefined,
      agentRuntime: sessionAgentRuntime,
      workspaceId: currentWorkspaceId || undefined,
      startedAt: streamStartedAt,
      permissionModeOverride: permissionMode,
    }).catch((error) => {
      console.error('[AgentView] /compact 发送失败:', error)
      // 回滚：移除合成用户消息；若后端已发 started，也显式清除压缩状态。
      store.set(liveMessagesMapAtom, (prev) => {
        const map = new Map(prev)
        const current = (map.get(sessionId) ?? []).filter(
          (m) => (m as unknown as { uuid?: string }).uuid !== localUuid,
        )
        map.set(sessionId, current)
        return map
      })
      setStreamingStates((prev) => {
        const map = new Map(prev)
        const current = prev.get(sessionId)
        if (!current) return prev
        map.set(sessionId, { ...current, isCompacting: false, compactInFlight: false })
        return map
      })
    })
  }, [sessionId, agentChannelId, agentModelId, sessionAgentRuntime, currentWorkspaceId, streaming, setStreamingStates, store, permissionMode])

  /** 重试：在当前会话中重新发送最后一条用户消息 */
  const handleRetry = React.useCallback((): void => {
    if (!agentChannelId || streaming) return

    // 找到最后一条用户消息
    const lastUserMessage = [...persistedSDKMessages]
      .reverse()
      .map(getUserTextFromSDKMessage)
      .find((text): text is string => text !== null)
    if (!lastUserMessage) return

    // 清除错误状态
    setAgentStreamErrors((prev) => {
      if (!prev.has(sessionId)) return prev
      const map = new Map(prev)
      map.delete(sessionId)
      return map
    })

    // 初始化流式状态（startedAt 由渲染进程生成，传递给主进程原样回传）
    const streamStartedAt = Date.now()
    setStreamingStates((prev) => {
      const map = new Map(prev)
      const existing = prev.get(sessionId)
      map.set(sessionId, {
        running: true,
        content: '',
        toolActivities: [],
        model: agentModelId || undefined,
        startedAt: streamStartedAt,
        inputTokens: existing?.inputTokens,
        contextWindow: existing?.contextWindow,
      })
      return map
    })

    // 和正常发送一样立即加入用户轮次，避免新工具流拼进上一轮错误气泡。
    const retryMessage = {
      type: 'user', uuid: crypto.randomUUID(), parent_tool_use_id: null,
      message: { content: [{ type: 'text', text: lastUserMessage }] },
      _createdAt: streamStartedAt,
    } as SDKMessage
    setPersistedSDKMessages(previous => [...previous, retryMessage])
    window.electronAPI.sendAgentMessage({
      sessionId,
      userMessage: lastUserMessage,
      channelId: agentChannelId,
      modelId: agentModelId || undefined,
      agentRuntime: sessionAgentRuntime,
      workspaceId: currentWorkspaceId || undefined,
      startedAt: streamStartedAt,
      permissionModeOverride: permissionMode,
    }).catch((error) => {
      console.error('[AgentView] 重试发送失败', error)
      setPersistedSDKMessages(previous => previous.filter(item => item !== retryMessage))
      setStreamingStates(previous => {
        const state = previous.get(sessionId)
        if (!state || state.startedAt !== streamStartedAt) return previous
        return new Map(previous).set(sessionId, { ...state, running: false })
      })
    })
  }, [persistedSDKMessages, sessionId, agentChannelId, agentModelId, sessionAgentRuntime, currentWorkspaceId, streaming, setAgentStreamErrors, setStreamingStates, permissionMode])

  /** 在新对话继续：创建新会话 + 切换 tab + 使用 &session 引用旧会话 */
  const handleRetryInNewSession = React.useCallback(async (): Promise<void> => {
    if (!agentChannelId) return
    if (sessionAgentRuntime === 'claude' || sessionAgentRuntime === 'proma') {
      toast.info('旧 Runtime 已停止新建会话。请先选择兼容 Pi 或 AI SDK 的渠道与模型，再新建会话引用历史。')
      return
    }

    try {
      const meta = await window.electronAPI.createAgentSession(
        undefined, agentChannelId, currentWorkspaceId || undefined, sessionAgentRuntime,
      )
      setAgentSessions((prev) => [meta, ...prev])

      // 切换到新会话 tab
      openSession('agent', meta.id, meta.title)

      // 发送引用旧会话的默认提示词，并通过 mentionedSessionIds 触发结构化会话引用注入
      const prompt = `请读取 &session:${sessionId} 的历史，然后从上个会话停止的位置继续。`
      const streamStartedAt = Date.now()

      // 初始化新会话流式状态
      setStreamingStates((prev) => {
        const map = new Map(prev)
        map.set(meta.id, {
          running: true,
          content: '',
          toolActivities: [],
          model: agentModelId || undefined,
          startedAt: streamStartedAt,
        })
        return map
      })

      window.electronAPI.sendAgentMessage({
        sessionId: meta.id,
        userMessage: prompt,
        channelId: agentChannelId,
        modelId: agentModelId || undefined,
        agentRuntime: sessionAgentRuntime,
        workspaceId: currentWorkspaceId || undefined,
        mentionedSessionIds: [sessionId],
        startedAt: streamStartedAt,
        permissionModeOverride: permissionMode,
      }).catch(console.error)
    } catch (error) {
      console.error('[AgentView] 在新会话中重试失败:', error)
    }
  }, [sessionId, agentChannelId, agentModelId, sessionAgentRuntime, currentWorkspaceId, openSession, setAgentSessions, setStreamingStates, permissionMode])

  /** 分叉会话：从指定消息处创建新会话并自动切换 */
  const handleFork = React.useCallback(async (upToMessageUuid: string): Promise<void> => {
    try {
      const meta = await window.electronAPI.forkAgentSession({
        sessionId,
        upToMessageUuid,
      })
      setAgentSessions((prev) => [meta, ...prev])

      // 切换到新会话 tab
      openSession('agent', meta.id, meta.title)

      toast.success('已创建分叉会话', {
        description: meta.title,
      })
    } catch (error) {
      console.error('[AgentView] 分叉会话失败:', error)
      const rawMsg = error instanceof Error ? error.message : '未知错误'
      // SDK 偶尔会因为 sidechain/消息归属问题抛 "not found in session"，
      // 这里给出更可操作的中文提示，而不是把 SDK 内部英文报错直接透传给用户
      const friendlyDesc = /not found in session/i.test(rawMsg)
        ? '该消息无法作为分叉起点（可能属于子代理执行过程或已被清理）。请选择主对话中的其他消息再试。'
        : rawMsg
      toast.error('分叉会话失败', {
        description: friendlyDesc,
      })
    }
  }, [sessionId, openSession, setAgentSessions])

  /** 快照回退：同一会话内回退到指定消息点，恢复文件 + 截断对话 */
  const [rewindTargetUuid, setRewindTargetUuid] = React.useState<string | null>(null)

  const handleRewindRequest = React.useCallback((assistantMessageUuid: string): void => {
    setRewindTargetUuid(assistantMessageUuid)
  }, [])

  const handleRewindConfirm = React.useCallback(async (): Promise<void> => {
    if (!rewindTargetUuid) return
    const targetUuid = rewindTargetUuid
    setRewindTargetUuid(null)

    try {
      const result = await window.electronAPI.rewindSession({
        sessionId,
        assistantMessageUuid: targetUuid,
      })

      // 刷新消息列表
      store.set(agentMessageRefreshAtom, (prev) => {
        const map = new Map(prev)
        map.set(sessionId, (prev.get(sessionId) ?? 0) + 1)
        return map
      })

      // 刷新预览面板的 diff（文件已被回退，当前显示的内容已过期）
      store.set(agentDiffRefreshVersionAtom, (prev) => {
        const m = new Map(prev); m.set(sessionId, (prev.get(sessionId) ?? 0) + 1); return m
      })

      if (result.fileRewind?.canRewind) {
        const fileCount = result.fileRewind.filesChanged?.length ?? 0
        toast.success('已回退到此处', {
          description: fileCount > 0 ? `${fileCount} 个文件已恢复` : '文件无变化',
        })
      } else if (result.fileRewind?.error) {
        toast.warning('已回退对话', {
          description: `文件恢复不可用：${result.fileRewind.error}`,
        })
      } else {
        toast.success('已回退到此处')
      }
    } catch (error) {
      console.error('[AgentView] 回退失败:', error)
      toast.error('回退失败', {
        description: error instanceof Error ? error.message : '未知错误',
      })
    }
  }, [rewindTargetUuid, sessionId, store])

  // 监听快捷键系统分发的 stop-generation 事件
  React.useEffect(() => {
    const handler = (): void => {
      if (streaming) handleStop()
    }
    window.addEventListener('proma:stop-generation', handler)
    return () => window.removeEventListener('proma:stop-generation', handler)
  }, [streaming, handleStop])

  // 监听快捷键系统分发的 focus-input 事件（Cmd+L）
  React.useEffect(() => {
    const handler = (): void => {
      const proseMirror = document.querySelector('[data-input-mode="agent"] .ProseMirror') as HTMLElement | null
      proseMirror?.focus()
    }
    window.addEventListener('proma:focus-input', handler)
    return () => window.removeEventListener('proma:focus-input', handler)
  }, [])

  const allAskUserRequests = useAtomValue(allPendingAskUserRequestsAtom)
  const allExitPlanRequests = useAtomValue(allPendingExitPlanRequestsAtom)
  const allMcpOAuthRequests = useAtomValue(allPendingMcpOAuthRequestsAtom)
  const hasBannerOverlay =
    (allAskUserRequests.get(sessionId)?.length ?? 0) > 0 ||
    (allExitPlanRequests.get(sessionId)?.length ?? 0) > 0 ||
    (allMcpOAuthRequests.get(sessionId)?.length ?? 0) > 0

  // ===== 预览面板状态（快捷键控制，自动预览已关闭） =====
  const setPreviewOpenMap = useSetAtom(previewPanelOpenMapAtom)

  const togglePreviewPanel = React.useCallback(() => {
    setPreviewOpenMap((prev) => {
      const m = new Map(prev)
      const current = m.get(sessionId) ?? false
      m.set(sessionId, !current)
      return m
    })
  }, [sessionId, setPreviewOpenMap])

  React.useEffect(() => {
    return registerShortcut('toggle-preview-panel', togglePreviewPanel)
  }, [togglePreviewPanel])

  const hasTextInput = inputContent.trim().length > 0
  const canSend = (hasTextInput || pendingFiles.length > 0 || !!suggestion) && selectedChannelUsable && hasAvailableModel && (!streaming || hasTextInput)

  // 当前会话的待发送排队消息（流式期间连续发送）
  const queuedMessages = useAtomValue(queuedAgentMessagesAtom).get(sessionId) ?? []

  /** 撤回排队中的消息（未开始执行前移除） */
  const handleWithdrawQueue = React.useCallback((queueId: string): void => {
    window.electronAPI.cancelQueuedAgentMessage(sessionId, queueId).catch(console.error)
    store.set(queuedAgentMessagesAtom, (prev) => {
      const map = new Map(prev)
      const cur = (map.get(sessionId) ?? []).filter((q) => q.queueId !== queueId)
      if (cur.length === 0) map.delete(sessionId)
      else map.set(sessionId, cur)
      return map
    })
  }, [sessionId, store])

  /** 立即执行排队中的消息（打断当前，插队执行） */
  const handleExecuteQueue = React.useCallback((queueId: string): void => {
    window.electronAPI.promoteQueuedAgentMessage(sessionId, queueId).catch(console.error)
  }, [sessionId])

  // ===== 协作子任务（并行创建，侧栏父子树面板） =====
  const [collabDialogOpen, setCollabDialogOpen] = React.useState(false)

  /** 用模型自动拆主任务为子任务并并行创建协作子会话；成功后侧栏树自动刷新 */
  const handleCreateCollabDelegations = React.useCallback(async (mainTask: string): Promise<void> => {
    if (!mainTask.trim()) {
      toast.error('请填写主任务')
      return
    }
    try {
      const result = await window.electronAPI.splitAndCreateCollabDelegations({ parentSessionId: sessionId, mainTask })
      const created = result.delegations ?? []
      if (created.length > 0) {
        toast.success(`已自动拆分并并行创建 ${created.length} 个协作子会话`, {
          description: '它们已在运行中，可在左侧栏对应项目下展开查看子任务树。',
        })
        setCollabDialogOpen(false)
        // 刷新会话列表使子树最新
        window.electronAPI.listAgentSessions().then((sessions) => store.set(agentSessionsAtom, sessions)).catch(console.error)
      } else if ((result.failures ?? []).length > 0) {
        toast.error('协子会话创建失败', { description: result.failures[0]?.error ?? '未知错误' })
      } else {
        toast.warning('未拆出子任务，可能是模型未返回有效结果', { description: '请调整主任务描述后重试' })
      }
    } catch (error) {
      toast.error('创建协作子会话失败', { description: error instanceof Error ? error.message : String(error) })
    }
  }, [sessionId, store])

  const inputToolbarItems = React.useMemo<ToolbarItem[]>(() => [
    {
      key: 'model',
      node: (
        <ModelSelector
          disabled={!!projectTarget && streaming}
          filterChannelIds={runtimeChannelIds}
          externalSelectedModel={externalSelectedModel}
          onModelSelect={handleModelSelect}
        />
      ),
    },
    {
      key: 'runtime',
      node: (
        <AgentRuntimeSelector
          runtime={sessionAgentRuntime}
          disabled={streaming}
          onChange={handleAgentRuntimeChange}
        />
      ),
    },
    { key: 'permission-mode', node: <PermissionModeSelector sessionId={sessionId} /> },
    {
      key: 'thinking',
      node: (
        <AgentThinkingPopover
          agentThinking={agentThinking}
          onToggle={() => {
            const next = agentThinking?.type === 'adaptive'
              ? { type: 'disabled' as const }
              : { type: 'adaptive' as const }
            setAgentThinking(next)
            window.electronAPI.updateSettings({ agentThinking: next })
          }}
          piThinkingLevel={sessionAgentRuntime === 'pi' ? (requiredThinkingProfile?.normalize(piThinkingLevel) ?? piThinkingLevel ?? 'off') : undefined}
          requiredThinkingProfile={sessionAgentRuntime === 'pi' ? requiredThinkingProfile : undefined}
          onPiThinkingLevelChange={(level) => {
            setPiThinkingLevel(level)
            window.electronAPI.updateSettings({ agentThinkingLevel: level })
          }}
        />
      ),
    },
    { key: 'speech', node: <SpeechButton className="size-[36px] shrink-0 rounded-full" /> },
    // [临时禁用-用户试用无协作子会话模式] 并行协作子任务按钮已注释
    // {
    //   key: 'collaboration',
    //   node: (
    //     <Tooltip>
    //       <TooltipTrigger asChild>
    //         <Button
    //           type="button"
    //           variant="ghost"
    //           size="icon"
    //           className="size-[36px] shrink-0 rounded-full text-foreground/60 hover:text-foreground"
    //           onClick={() => setCollabDialogOpen(true)}
    //           title="并行协作子任务"
    //         >
    //           <Network size={18} />
    //         </Button>
    //       </TooltipTrigger>
    //       <TooltipContent side="top">
    //         <p>并行协作子任务（创建可追踪的协作子会话树）</p>
    //       </TooltipContent>
    //     </Tooltip>
    //   ),
    // },
    {
      key: 'attachments',
      node: <AttachmentMenu onAttachFile={() => { void handleOpenFileDialog() }} onAttachFolder={() => { void handleAttachFolder() }} />,
    },
    {
      key: 'context-usage',
      node: (
        <ContextUsageBadge
          inputTokens={contextStatus.inputTokens}
          outputTokens={contextStatus.outputTokens}
          cacheReadTokens={contextStatus.cacheReadTokens}
          cacheCreationTokens={contextStatus.cacheCreationTokens}
          contextWindow={contextStatus.contextWindow}
          isCompacting={contextStatus.isCompacting}
          isProcessing={streaming}
          onCompact={handleCompact}
          channelId={currentChannel?.id}
          channelUpdatedAt={currentChannel?.updatedAt}
          channelProvider={currentChannel?.provider}
          channelBaseUrl={currentChannel?.baseUrl}
        />
      ),
    },
  ], [
    projectTarget,
    runtimeChannelIds,
    externalSelectedModel,
    handleModelSelect,
    sessionAgentRuntime,
    streaming,
    handleAgentRuntimeChange,
    sessionId,
    agentThinking,
    setAgentThinking,
    handleOpenFileDialog,
    handleAttachFolder,
    contextStatus.inputTokens,
    contextStatus.outputTokens,
    contextStatus.cacheReadTokens,
    contextStatus.cacheCreationTokens,
    contextStatus.contextWindow,
    contextStatus.isCompacting,
    handleCompact,
    piThinkingLevel,
    requiredThinkingProfile,
    currentChannel?.id,
    currentChannel?.updatedAt,
    currentChannel?.provider,
    currentChannel?.baseUrl,
  ])

  const inputTrailingNode = streaming && !hasTextInput ? (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-[36px] rounded-full text-destructive hover:!text-[hsl(0,75%,55%)] hover:!bg-[var(--stop-hover-bg)]"
          onClick={handleStop}
        >
          <Square className="size-[16px]" fill="currentColor" strokeWidth={0} />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top">
        <p>停止 Agent ({getAcceleratorDisplay(getActiveAccelerator('stop-generation'))})</p>
      </TooltipContent>
    </Tooltip>
  ) : (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className={cn(
        'size-[36px] rounded-full',
        canSend
          ? 'text-primary hover:bg-primary/10'
          : 'text-foreground/30 cursor-not-allowed'
      )}
      onClick={() => void handleSend()}
      disabled={!canSend}
    >
      <CornerDownLeft className="size-[22px]" />
    </Button>
  )

  return (
    <>
    <AgentSessionProvider sessionId={sessionId}>
      <div className="flex flex-col h-full flex-1 min-w-0 max-w-[min(72rem,100%)] mx-auto">
        {/* Agent Header */}
        {!verifyProject && <AgentHeader sessionId={sessionId} />}
        {sessionMeta?.ownerHandoff && <OwnerAgentHandoffBanner sessionId={sessionId} streaming={streaming} />}

        {activeGoal && (
          <div className="mx-3 mt-2 flex items-center gap-3 rounded-xl bg-primary/10 px-3 py-2 text-sm text-foreground shadow-sm">
            <Target className="size-4 shrink-0 text-primary" />
            <div className="min-w-0 flex-1">
              <span className="font-medium">Goal {activeGoal.status === 'active' ? '进行中' : activeGoal.status === 'waiting' ? '已暂停' : '已阻塞'}</span>
              <span className="ml-2 text-muted-foreground">{activeGoal.objective}</span>
            </div>
            {activeGoal.status === 'active' ? (
              <Button type="button" variant="ghost" size="sm" disabled={goalActionPending} onClick={() => void updateGoalStatus('waiting')}>暂停</Button>
            ) : (
              <Button type="button" variant="ghost" size="sm" disabled={goalActionPending} onClick={() => void updateGoalStatus('active')}>继续</Button>
            )}
            <Button type="button" variant="ghost" size="sm" disabled={goalActionPending} className="text-destructive hover:text-destructive" onClick={() => void updateGoalStatus('cancelled')}>停止 Goal</Button>
            <GoalVerificationBadge goal={activeGoal} />
            {activeGoal.completionGate ? (
              <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground" title="完成门禁已绑定：complete 必须经过固定基线验证">
                <ShieldCheck className="size-3.5 text-primary" />
                {activeGoal.completionGate.verifierRef.verifierId} · 基线 {activeGoal.completionGate.baselineCommitSha.slice(0, 7)}
              </span>
            ) : (
              <Popover open={gateOpen} onOpenChange={setGateOpen}>
                <PopoverTrigger asChild>
                  <Button type="button" variant="ghost" size="sm" className="shrink-0 gap-1" onClick={() => { void openGatePopover() }}>
                    <ShieldCheck className="size-3.5" /> 绑定门禁
                  </Button>
                </PopoverTrigger>
                <PopoverContent side="bottom" align="end" className="w-[320px] p-3 space-y-2" onOpenAutoFocus={(event) => event.preventDefault()}>
                  <div className="text-sm font-medium">绑定完成门禁</div>
                  <div className="text-xs text-muted-foreground">complete 将先在所选仓库的当前 HEAD（干净 checkout）上运行固定基线验证；基线之后受保护路径（测试文件）不得改动。</div>
                  <select
                    className="w-full rounded-md border border-foreground/10 bg-background px-2 py-1.5 text-sm"
                    value={gateVerifierId}
                    onChange={(event) => { setGateVerifierId(event.target.value) }}
                  >
                    {gateVerifiers.length === 0 ? <option value="">（无可用验证器，请先在设置中创建）</option> : null}
                    {gateVerifiers.map((verifier) => (
                      <option key={verifier.verifierId} value={verifier.verifierId}>{verifier.verifierId}（修订 {verifier.revision}）</option>
                    ))}
                  </select>
                  <input
                    className="w-full rounded-md border border-foreground/10 bg-background px-2 py-1.5 text-sm"
                    placeholder="Git 仓库绝对路径"
                    value={gateRepo}
                    onChange={(event) => { setGateRepo(event.target.value) }}
                  />
                  <div className="flex justify-end gap-2 pt-1">
                    <Button type="button" variant="ghost" size="sm" onClick={() => { setGateOpen(false) }}>取消</Button>
                    <Button type="button" size="sm" disabled={gatePending || !gateVerifierId || !gateRepo.trim()} onClick={() => { void bindGate() }}>
                      {gatePending ? '绑定中…' : '确认绑定'}
                    </Button>
                  </div>
                </PopoverContent>
              </Popover>
            )}
          </div>
        )}

        {/* 消息区域 */}
        {sessionMeta&&<SessionCheck key={sessionId} session={sessionMeta}/>}
        <AgentRetryReviewPanel sessionId={sessionId} />
        <AgentMessages
          projectWelcome={projectWelcome}
          sessionId={sessionId}
          sessionModelId={agentModelId || undefined}
          messagesLoaded={messagesLoaded}
          persistedSDKMessages={persistedSDKMessages}
          streaming={streaming}
          streamState={streamState}
          liveMessages={liveMessages}
          sessionPath={sessionPath}
          attachedDirs={allAttachedDirs}
          stoppedByUser={stoppedByUser}
          onRetry={handleRetry}
          onRetryInNewSession={handleRetryInNewSession}
          onFork={handleFork}
          onRewind={handleRewindRequest}
          onCompact={handleCompact}
        />

        {/* 权限请求横幅 */}
        <PermissionBanner sessionId={sessionId} />

        {/* AskUserQuestion 交互式问答横幅 */}
        <AskUserBanner sessionId={sessionId} />

        {/* MCP OAuth 授权提示横幅 */}
        <McpOAuthBanner sessionId={sessionId} />

        {/* Plan 模式指示条 */}
        {isPlanMode && (
          <div className="mx-4 mb-2 flex items-center gap-2 px-3 py-2 rounded-lg bg-primary/5 text-primary text-sm animate-in fade-in slide-in-from-bottom-1 duration-200">
            <MapIcon className="size-4 animate-pulse" />
            <span className="font-medium">Agent 正在规划中...</span>
            <span className="text-xs text-muted-foreground">完成后将请求你的审批</span>
          </div>
        )}

        {/* ExitPlanMode 计划审批横幅 */}
        <ExitPlanModeBanner sessionId={sessionId} />

        {/* 输入区域 — 交互横幅显示时隐藏，由横幅替代 */}
        {!hasBannerOverlay && (
        <div className="px-2.5 pb-2.5 md:px-[18px] md:pb-[18px]" data-input-mode="agent">
          {reference && <ProjectCitationCard {...reference} question={inputContent.trim()} agentSessionId={sessionId}
            modelId={agentModelId} channelId={agentChannelId} runtime={sessionAgentRuntime} streaming={streaming}
            confirm={id => handleSend(undefined, id)} />}
          <div
            className={cn(
              'rounded-[10px] border border-solid border-border/80 bg-muted/30 backdrop-blur-sm transition-all duration-200',
              'focus-within:border-ring focus-within:bg-muted/50',
              (isPlanMode || isPermissionPlanMode) && !isDragOver && 'plan-mode-border',
              isDragOver && 'border-[2px] border-dashed border-[#2ecc71] bg-[#2ecc71]/[0.03]'
            )}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
          >
            {(isPlanMode || isPermissionPlanMode) && !isDragOver && <PlanModeDashedBorder />}
            {/* 无 Agent 渠道或无可用模型提示 */}
            {(!agentChannelId || !selectedChannelUsable || !hasAvailableModel) && (
              <div className="flex items-center gap-2 px-4 py-2 text-sm text-amber-600 dark:text-amber-400">
                <Settings size={14} />
                <span>
                  {!agentChannelId
                    ? '请在设置中选择 Agent 供应商'
                    : !hasAvailableModel
                      ? '暂无可用模型，请在设置中启用当前 runtime 可用的 Agent 渠道并配置模型'
                      : '当前渠道不支持此 Agent runtime，请切换可用模型'}
                </span>
                <button
                  type="button"
                  className="text-xs underline underline-offset-2 hover:text-foreground transition-colors"
                  onClick={() => setSettingsOpen(true)}
                >
                  前往设置
                </button>
              </div>
            )}

            {/* 附件 + 引用选中文本 Chip（同排并排） */}
            {(pendingFiles.length > 0 || currentQuotedSelection) && (
              <div className="flex flex-wrap gap-2 px-3 pt-2.5 pb-1.5">
                {pendingFiles.map((file) => (
                  <AttachmentPreviewItem
                    key={file.id}
                    filename={file.filename}
                    mediaType={file.mediaType}
                    previewUrl={file.previewUrl}
                    onRemove={() => handleRemoveFile(file.id)}
                    onClick={file.filename.startsWith('clipboard-') ? () => handleClipboardPreview(file) : undefined}
                  />
                ))}
                {currentQuotedSelection && (
                  <QuotedSelectionChip
                    text={currentQuotedSelection.text}
                    filePath={currentQuotedSelection.filePath}
                    onRemove={handleRemoveQuotedSelection}
                  />
                )}
              </div>
            )}

            {/* Agent 建议提示（可多条，点击直接发送该条） */}
            {suggestions.length > 0 && !streaming && (
              <div className="px-3 pt-2.5 pb-1.5 space-y-1.5">
                {suggestions.slice(0, 3).map((item, idx) => (
                  <button
                    key={`${idx}:${item.slice(0, 24)}`}
                    type="button"
                    className="group flex items-start gap-2 w-full rounded-lg border border-dashed border-primary/30 bg-primary/[0.03] px-3 py-2.5 text-left text-sm transition-colors hover:border-primary/50 hover:bg-primary/[0.06]"
                    onClick={() => void handleSend(item)}
                  >
                    <Sparkles className="size-4 shrink-0 mt-0.5 text-primary/60 group-hover:text-primary/80" />
                    <span className="flex-1 min-w-0 text-foreground/80 group-hover:text-foreground line-clamp-3">{item}</span>
                    {idx === 0 && (
                      <X
                        className="size-3.5 shrink-0 mt-0.5 text-muted-foreground/40 hover:text-foreground transition-colors"
                        onClick={(e) => {
                          e.stopPropagation()
                          setPromptSuggestions((prev) => {
                            if (!prev.has(sessionId)) return prev
                            const map = new Map(prev)
                            map.delete(sessionId)
                            return map
                          })
                        }}
                      />
                    )}
                  </button>
                ))}
              </div>
            )}

            {inputContent.trimStart().toLowerCase().startsWith('@goal') && (
              <div className="mx-3 mt-2 flex items-center gap-2 rounded-lg bg-primary/8 px-3 py-2 text-xs text-primary">
                <Target className="size-3.5 shrink-0" />
                <span><code className="font-mono">@Goal</code> 将创建持续 Goal；Agent 会在每轮记录检查点，并且只有有验收证据时才能完成。</span>
              </div>
            )}

            {/* 编辑态贴片：正在编辑某条用户消息 */}
            {editingUserMessage && (
              <div className="mx-3 mb-2 flex items-center gap-2 rounded-[8px] border border-primary/30 bg-primary/[0.04] px-2.5 py-1.5 text-xs">
                <Pencil className="size-3.5 shrink-0 text-primary/70" />
                <span className="min-w-0 flex-1 truncate text-muted-foreground">
                  正在编辑消息 · 发送时将回退该消息之后的对话并恢复文件
                </span>
                <button
                  type="button"
                  className="shrink-0 rounded-md px-1.5 py-0.5 text-[10px] text-muted-foreground hover:bg-muted"
                  onClick={handleCancelEditUserMessage}
                >
                  取消编辑
                </button>
              </div>
            )}

            {/* Agent 待发送队列贴片（流式期间连续发送） */}
            {queuedMessages.length > 0 && (
              <div className="mx-3 mb-2 space-y-1">
                {queuedMessages.map((q, idx) => (
                  <div
                    key={q.queueId}
                    className="group flex items-center gap-2 rounded-[8px] border border-border/60 bg-background/60 px-2.5 py-1.5 text-xs"
                  >
                    <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-muted text-[9px] text-muted-foreground">
                      {idx + 1}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-muted-foreground">{q.content.slice(0, 60)}</span>
                    <button
                      type="button"
                      className="shrink-0 rounded-md px-1.5 py-0.5 text-[10px] text-primary hover:bg-primary/10"
                      onClick={() => handleExecuteQueue(q.queueId)}
                    >
                      立即执行
                    </button>
                    <button
                      type="button"
                      className="shrink-0 rounded-md px-1.5 py-0.5 text-[10px] text-muted-foreground hover:bg-muted"
                      onClick={() => handleWithdrawQueue(q.queueId)}
                    >
                      撤回
                    </button>
                  </div>
                ))}
              </div>
            )}

            <RichTextInput
              value={inputContent}
              onChange={setInputContent}
              onSubmit={() => void handleSend()}
              onPasteFiles={handlePasteFiles}
              onPasteLongText={handlePasteLongText}
              longTextPasteThreshold={LONG_TEXT_ATTACHMENT_THRESHOLD}
              placeholder={
                agentChannelId && selectedChannelUsable && hasAvailableModel
                  ? verifyProject
                    ? reference ? '输入问题，预览后确认发送…' : '直接提问，或用 @ 引用文件…'
                    : sendWithCmdEnter
                    ? '输入消息... (@Goal 创建持续目标；⌘/Ctrl+Enter 发送；/ 命令菜单，@ 引用文件，# MCP，& 会话)'
                    : '输入消息... (@Goal 创建持续目标；Enter 发送；/ 命令菜单，@ 引用文件，# MCP，& 会话)'
                  : !agentChannelId
                    ? '请先在设置中选择 Agent 供应商'
                    : '请先选择当前 runtime 可用的渠道'
              }
              disabled={!agentChannelId || !selectedChannelUsable || !hasAvailableModel}
              autoFocusTrigger={sessionId}
              collapsible
              enableMentions
              workspacePath={sessionPath}
              workspaceId={currentWorkspaceId}
              workspaceSlug={workspaceSlug}
              sessionId={sessionId}
              historyEntries={historyEntries}
              attachedDirs={workspaceMentionPaths}
              sessionAttachedDirs={sessionMentionPaths}
              htmlValue={inputHtmlContent}
              onHtmlChange={setInputHtmlContent}
              sendWithCmdEnter={sendWithCmdEnter}
              onAttachFile={() => { void handleOpenFileDialog() }}
              onAttachFolder={() => { void handleAttachFolder() }}
              customCommandsRef={customCommandsRef}
              onInsertCustomCommand={handleInsertCustomCommand}
              onManageCustomCommands={handleManageCustomCommands}
            />

            {/* Footer 工具栏 — 容器变窄时尾部按钮自动折叠进「更多」Popover */}
            <InputToolbarOverflow items={inputToolbarItems} trailing={inputTrailingNode} />
          </div>
        </div>
        )}
      </div>
    </AgentSessionProvider>

    {/* 编辑重发确认弹窗 */}
    <AlertDialog open={editSendConfirmOpen} onOpenChange={setEditSendConfirmOpen}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>确认编辑重发</AlertDialogTitle>
          <AlertDialogDescription>
            发送将回退该消息之后的所有对话，并恢复文件到当时状态；原消息携带的附件不会随新消息重发。此操作不可撤销，确定发送吗？
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>取消</AlertDialogCancel>
          <AlertDialogAction
            className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            onClick={() => {
              editSendConfirmedRef.current = true
              void handleSend()
            }}
          >
            回退并发送
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>

    {/* 回退确认弹窗 */}
    <AlertDialog
      open={rewindTargetUuid !== null}
      onOpenChange={(v) => { if (!v) setRewindTargetUuid(null) }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>确认回退</AlertDialogTitle>
          <AlertDialogDescription>
            回退将截断该消息之后的所有对话，并恢复文件到该时刻的状态。此操作不可撤销，确定要回退吗？
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>取消</AlertDialogCancel>
          <AlertDialogAction
            onClick={handleRewindConfirm}
            className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
          >
            回退
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>

    {/* 并行协作子任务弹窗（创建可追踪的子会话树） */}
    <CollaborateDelegationDialog
      open={collabDialogOpen}
      onOpenChange={setCollabDialogOpen}
      onSubmit={handleCreateCollabDelegations}
    />
    </>
  )
}
