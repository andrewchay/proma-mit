import {OwnerRoomNotice} from './OwnerRoomNotice'
import { deliveryAudit } from './owner-delivery-audit'
import { OwnerRunHistory } from './OwnerRunHistory'
import { OwnerDeliveryAudit } from './OwnerDeliveryAudit'
import { searchOwnerDecisions, searchOwnerPlans } from './owner-decision-search'
import { OwnerReworkReplayPanel } from './OwnerReworkReplayPanel'
import { OwnerPublicationPanel } from './OwnerPublicationPanel'
import { OwnerFollowUpEditor, readFollowUpDraft } from './OwnerFollowUpEditor'
import { OwnerAgentHandoffButton } from './OwnerAgentHandoff'
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { atom, useAtom, useAtomValue, useSetAtom } from 'jotai'
import { ownerDeliveryValidationBlocker, type OwnerManagementDeliveryReference, type OwnerManagementTraceEntry } from '@gravitas/shared'
import { confirmOwnerTeamWorkspaceAccessAtom, editOwnerMessageAtom, getOwnerManagementEditor, getOwnerMessageComposer, loadOwnerManagementAtom, ownerAttentionAlertKey, ownerAttentionAlertsAtom, ownerConversationNavigationAtom, ownerManagementEditorsAtom, ownerMessageComposersAtom, ownerTeamWorkspaceApprovalStatesAtom, sendOwnerMessageAtom } from '../../atoms/project-owner-management-atoms'
import { getOwnerDelegationEditor, ownerDelegationEditorsAtom } from '../../atoms/owner-management-delegation-atoms'
import { getOwnerPlanEditor, loadOwnerPlanAtom, loadOwnerPlanHistoryAtom, ownerPlanEditorsAtom } from '../../atoms/project-owner-plan-atoms'
import { getOwnerExecutionAssignmentEditor, ownerExecutionAssignmentEditorsAtom } from '../../atoms/project-owner-execution-assignment-atoms'
import { allPendingPermissionRequestsAtom } from '../../atoms/agent-atoms'
import { retakeOwnerAssignmentAtom } from '../../atoms/project-owner-management-atoms'
import { PermissionBanner } from '../agent/PermissionBanner'
import { Button } from '../ui/button'
import { SegmentedControl } from '../ui/segmented-control'
import { RichTextInput } from '../ai-elements/rich-text-input'
import { AttachmentMenu } from '../ai-elements/AttachmentMenu'
import { MessageResponse, remarkPreserveBreaks, StreamingIndicator } from '../ai-elements/message'
import { ownerAttachmentAnchor, OwnerDraftFiles, OwnerMessageFiles, useOwnerConversationFiles } from './OwnerConversationFiles'
import { hasOwnerMediaReviewFile, OwnerMediaAcceptance } from './OwnerMediaAcceptance'
import { cn, formatMessageTime } from '../../lib/utils'
import { OwnerConversationChanges } from './OwnerConversationChanges'
import { getOwnerConversationChangeEditor, ownerConversationChangeEditorsAtom } from '@/atoms/owner-conversation-change-atoms'
import { extractDeliveredCodeFiles, OwnerDeliveredArtifact } from './OwnerDeliveredArtifact'
import { OwnerDeliveryCatalog, ownerDeliveryItems, ownerExecutionArtifacts } from './OwnerDeliveryCatalog'
import { OwnerReworkReviewPanel, ownerReviewRoundAnchor } from './OwnerReworkReviewPanel'
import { OwnerEndpointApprovalCard } from './OwnerEndpointApprovalCard'
import { OwnerRunAudit } from './OwnerRunAudit'
import { OwnerDesignHistory, designDeliveryAnchor, revealOwnerHistoryTarget, OWNER_REVEAL_PANE } from './OwnerDesignHistory'
import { OwnerDesignBrief } from './OwnerDesignBrief'
import { findLatestDeliveryReview, findReferencedDelivery } from './owner-delivery-reference'
import { OwnerManagementQuestions } from './OwnerManagementQuestions'
import { getOwnerGoalEditor, ownerGoalEditorsAtom, saveOwnerGoalAtom } from '@/atoms/project-owner-goal-atoms'
import { OwnerAcceptanceCard } from './OwnerAcceptanceCard'
import { findOwnerAcceptanceTarget } from './owner-acceptance-target'
import { OwnerDeliveryBrowserRefresh } from './OwnerDeliveryBrowserRefresh'
import { OwnerDeliveredDecisionCard } from './OwnerDeliveredDecisionCard'
import { ownerAcceptanceChainsAtom, ownerAcceptancePendingAtom, rememberOwnerAcceptanceChainAtom } from '@/atoms/owner-acceptance-chain-atoms'
import { ownerDiscussionTimeline, type OwnerDiscussionEntry } from './owner-discussion-timeline'
import { getOwnerDispatchEditor, getOwnerDispatchEvents, loadOwnerDispatchEventsAtom, ownerDispatchControlsAtom, ownerDispatchEventsAtom } from '../../atoms/owner-dispatch-control-atoms'
import { WebChangeObservationCard } from './WebChangeObservationCard'
import { getOwnerWaitingLabel, getOwnerWaitingMessage, hasCompletedOwnerDelivery, isOwnerWaitingForUser } from './project-owner-progress-state'
import { deriveOwnerExecutionAttention } from './project-owner-execution-attention'
import { OwnerExecutionBlockerNotice } from './OwnerExecutionBlockerNotice'
import { getOwnerCommandProgress, loadOwnerCommandProgressAtom, ownerCommandProgressAtom } from '@/atoms/owner-command-progress-atoms'
import { getOwnerGrantEditor, loadOwnerGrantAtom, loadOwnerGrantHistoryAtom, ownerGrantEditorsAtom } from '@/atoms/project-owner-execution-grant-atoms'
import { CornerDownLeft } from 'lucide-react'
import { sendWithCmdEnterAtom } from '../../atoms/shortcut-atoms'

const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 6 })
const ORGANIZATION_STALL_HINT_MS = 2 * 60 * 1000
const dismissedEvidenceAlertsAtom = atom(new Set<string>())
const ownerMessagePlugins = [remarkPreserveBreaks]
function showOwnerFileMention(content: string): string {
  return content.replace(/@file:(?:"([^"\r\n]+)"|<([^<>\r\n]+)>)/gu, (raw, quoted: string | undefined, bracketed: string | undefined) => {
    try { return '`' + decodeURIComponent(quoted ?? bracketed ?? '').replaceAll('`', 'ˋ') + '`' } catch { return raw }
  })
}
function ownerFacingMessage(content: string): string {
  try {
    const value: unknown = JSON.parse(content)
    if (!value || typeof value !== 'object' || Array.isArray(value)) return content
    const result = value as { schemaVersion?: unknown; verdict?: unknown; summary?: unknown; criteria?: unknown }
    if (result.schemaVersion !== 2 || !['approved', 'changes_requested', 'blocked'].includes(String(result.verdict)) || typeof result.summary !== 'string') return content
    const verdict = result.verdict === 'approved' ? '检查通过' : result.verdict === 'changes_requested' ? '需要修改' : '暂时无法确认'
    const criteria = Array.isArray(result.criteria) ? result.criteria.flatMap(item => {
      if (!item || typeof item !== 'object') return []
      const criterion = item as { criterion?: unknown; status?: unknown }
      if (typeof criterion.criterion !== 'string' || !['met', 'not_met', 'not_verified'].includes(String(criterion.status))) return []
      const status = criterion.status === 'met' ? '符合' : criterion.status === 'not_met' ? '未符合' : '尚未核实'
      return [`• ${criterion.criterion}：${status}`]
    }) : []
    return [`独立检查：${verdict}`, result.summary, ...criteria].join('\n')
  } catch { return content }
}
function ownerTraceStatus(entry: OwnerManagementTraceEntry): string {
  if (entry.phase === 'planning_run') {
    if (entry.state === 'queued') return '规划请求已排队。'
    if (entry.state === 'started') return '正在根据项目目标制定方案。'
    if (entry.state === 'completed') return '本轮规划已完成。'
    if (entry.state === 'waiting') return '规划需要你补充信息或作出决定。'
    return '本轮规划需要核对。'
  }
  if (entry.phase === 'owner_response') return entry.state === 'queued' ? '补充或进展已排队，等待 Owner 回复。' : entry.state === 'started' ? 'Owner 正在处理你的补充或最新项目进展。' : entry.state === 'completed' ? 'Owner 已完成本轮对话跟进。' : entry.state === 'waiting' ? 'Owner 的回复需要你决定下一步。' : 'Owner 对话跟进需要核对。'
  if (entry.phase === 'assignment_preparation') return entry.state === 'blocked' ? '团队核对发现阻塞，安排未启动。' : entry.state === 'completed' ? '团队能力核对已完成。' : '正在核对项目团队能力。'
  if (entry.phase === 'assignment_run') return entry.state === 'queued' ? '安排请求已排队，等待运行开始。' : entry.state === 'started' ? '正在生成内部团队安排。' : entry.state === 'completed' ? '内部安排已生成，正在核对下一步。' : entry.state === 'waiting' ? '安排结果需要你决定。' : '安排请求未能形成可用结果，需要核对。'
  if (entry.phase === 'execution_start') return entry.state === 'started' ? '正在核验并启动已确认的工作。' : entry.state === 'completed' ? '执行启动核对已完成。' : '执行启动需要核对。'
  if (entry.phase === 'executor') return entry.state === 'queued' ? '执行已排队。' : entry.state === 'started' ? '员工正在执行已确认的任务。' : entry.state === 'stalled' ? '执行阶段较长时间没有新心跳。' : entry.state === 'expired' ? '执行授权已到期。' : entry.state === 'completed' ? '执行结果已返回，等待 Owner 检查。' : '执行未能正常完成。'
  if (entry.phase === 'reviewer') return entry.state === 'queued' ? '独立检查已排队。' : entry.state === 'started' ? '正在独立检查本轮成果。' : entry.state === 'stalled' ? '独立检查较长时间没有新心跳。' : entry.state === 'completed' ? '独立检查结果已返回。' : entry.state === 'expired' ? '检查授权已到期。' : '独立检查未能正常完成。'
  if (entry.state === 'queued' || entry.state === 'started') return 'Owner 正在核对交付质量。'
  return entry.state === 'completed' ? 'Owner 正在整理质量检查结果。' : 'Owner 质量检查需要核对。'
}
function elapsedLabel(milliseconds: number): string {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000))
  return seconds < 60 ? `已等待 ${seconds} 秒` : `已等待 ${Math.floor(seconds / 60)} 分钟`
}
/** 一个项目入口承载历史、必要卡片与同一输入框；草稿按主体保留，不随切页丢失。 */
const OWNER_PANES = [
  { id: 'progress', label: '进展' },
  { id: 'decisions', label: '待你决定' },
  { id: 'deliveries', label: '交付' },
] as const

type OwnerPane = (typeof OWNER_PANES)[number]['id']

export function OwnerManagementConversation({ projectId, taskId, children, currentFocus, progress, planDetails, planDetailsId, workspaceName, workspacePath, showProjectDetails, projectDetailsKind, onProjectDetailsHost, onShowOwner, onShowDeliveries, setupNeedsAttention, canReviewDeliveries = true }: { projectId: string; taskId?: string; children: ReactNode; currentFocus?: ReactNode; progress?: (onReply: () => void) => ReactNode; planDetails?: ReactNode; planDetailsId?: string; workspaceName?: string; workspacePath?: string; showProjectDetails?: boolean; projectDetailsKind?: 'tasks' | 'chain' | 'knowledge' | 'pilot'; onProjectDetailsHost?: React.RefCallback<HTMLDivElement>; onShowOwner?: () => void; onShowDeliveries?: () => void; setupNeedsAttention?: boolean; canReviewDeliveries?: boolean }): React.ReactElement {
  const settingsId = useId()
  const paneAtom = useMemo(() => atom<OwnerPane | null>(null), [projectId, taskId])
  const [chosenPane, setPane] = useAtom(paneAtom)
  const workbenchRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const workbench = workbenchRef.current
    const revealPane = (event: Event) => {
      const pane = OWNER_PANES.find(option => option.id === (event.target as HTMLElement).dataset.ownerPane)
      if (!pane) return
      event.preventDefault()
      setPane(pane.id)
    }
    workbench?.addEventListener(OWNER_REVEAL_PANE, revealPane)
    return () => workbench?.removeEventListener(OWNER_REVEAL_PANE, revealPane)
  }, [setPane])
  // 讨论栏展开状态随项目或任务隔离，消息草稿仍由既有 composer 管理。
  const discussionOpenAtom = useMemo(() => atom(false), [projectId, taskId])
  const wideScreenAtom = useMemo(() => atom(window.matchMedia('(min-width: 1280px)').matches), [])
  const [wideScreen, setWideScreen] = useAtom(wideScreenAtom)
  useEffect(() => { const query = window.matchMedia('(min-width: 1280px)'); const update = () => setWideScreen(query.matches); query.addEventListener('change', update); return () => query.removeEventListener('change', update) }, [setWideScreen])
  const [discussionOpen, setDiscussionOpen] = useAtom(discussionOpenAtom)
  const historyAtom = useMemo(() => atom<{ view?: import('@gravitas/shared').OwnerManagementView; loading?: boolean; error?: string }>({}), [projectId, taskId])
  const [history, setHistory] = useAtom(historyAtom)
  const decisionQueryAtom = useMemo(() => atom(''), [projectId, taskId])
  const [decisionQuery, setDecisionQuery] = useAtom(decisionQueryAtom)
  const loadHistory = () => {
    if (history.loading) return
    setHistory(previous => ({ ...previous, loading: true, error: '' }))
    void window.electronAPI.paa.project.getOwnerManagement({ projectId, detail: 'history', ...(taskId ? { taskId } : {}) }).then(result => {
      if (!result.ok) throw new Error(result.error.message)
      setHistory({ view: result.value })
    }).catch(cause => setHistory(previous => ({ ...previous, loading: false, error: cause instanceof Error ? cause.message : '历史读取失败' })))
  }
  const subject = useMemo(() => ({ projectId, ...(taskId ? { taskId } : {}) }), [projectId, taskId])
  const dispatchEvents = getOwnerDispatchEvents(useAtomValue(ownerDispatchEventsAtom), subject)
  const loadDispatchEvents = useSetAtom(loadOwnerDispatchEventsAtom)
  const view = useMemo(() => atom(get => ({ editor: getOwnerManagementEditor(get(ownerManagementEditorsAtom), projectId), composer: getOwnerMessageComposer(get(ownerMessageComposersAtom), subject), plan: getOwnerPlanEditor(get(ownerPlanEditorsAtom), subject), delegation: getOwnerDelegationEditor(get(ownerDelegationEditorsAtom), subject), usage: getOwnerCommandProgress(get(ownerCommandProgressAtom), subject) })), [projectId, subject])
  const { editor, composer, plan, delegation, usage } = useAtomValue(view)
  const attachmentInput = useOwnerConversationFiles(subject)
  const reprepareGoal = useSetAtom(saveOwnerGoalAtom)
  const currentGoal = getOwnerGoalEditor(useAtomValue(ownerGoalEditorsAtom), subject)
  useEffect(() => { if (discussionOpen && editor.view?.manager) void loadDispatchEvents(subject) }, [discussionOpen, editor.view?.manager?.conversationId, loadDispatchEvents, subject])
  const grant = getOwnerGrantEditor(useAtomValue(ownerGrantEditorsAtom), subject)
  const dispatchControls = useAtomValue(ownerDispatchControlsAtom)
  const dispatchPaused = grant.grant ? getOwnerDispatchEditor(dispatchControls, subject.projectId, grant.grant.grantId).control?.paused : false
  const loadGrant = useSetAtom(loadOwnerGrantAtom)
  const loadPlanHistory = useSetAtom(loadOwnerPlanHistoryAtom)
  const loadGrantHistory = useSetAtom(loadOwnerGrantHistoryAtom)
  const refreshCommandProgress = useSetAtom(loadOwnerCommandProgressAtom)
  const acceptanceChain = useAtomValue(ownerAcceptanceChainsAtom).get(projectId)
  const pendingAcceptance = [...useAtomValue(ownerAcceptancePendingAtom).values()].find(request => request.projectId === projectId)
  const rememberAcceptanceChain = useSetAtom(rememberOwnerAcceptanceChainAtom)
  const [acceptanceHistoryError, setAcceptanceHistoryError] = useState(false)
  useEffect(() => {
    let active = true
    const getChain = window.electronAPI?.paa?.project?.getChain
    const refresh = () => { if (getChain) void getChain(projectId).then(chain => { if (active) { rememberAcceptanceChain({ projectId, chain }); setAcceptanceHistoryError(false) } }).catch(() => { if (active) setAcceptanceHistoryError(true) }) }
    refresh()
    window.addEventListener('focus', refresh)
    return () => { active = false; window.removeEventListener('focus', refresh) }
  }, [projectId, rememberAcceptanceChain])
  useEffect(() => { if (plan.snapshot) void loadGrant(subject) }, [loadGrant, subject, plan.snapshot?.revision])
  useEffect(() => { if (discussionOpen && editor.view?.manager && !plan.historyLoaded && !plan.historyLoading && !plan.historyError) void loadPlanHistory(subject) }, [discussionOpen, editor.view?.manager?.conversationId, plan.historyLoaded, plan.historyLoading, plan.historyError, loadPlanHistory, subject])
  useEffect(() => { if (discussionOpen && editor.view?.manager && !grant.historyLoaded && !grant.historyLoading && !grant.historyError && !grant.confirming && !grant.revoking) void loadGrantHistory(subject) }, [discussionOpen, editor.view?.manager?.conversationId, grant.historyLoaded, grant.historyLoading, grant.historyError, grant.confirming, grant.revoking, loadGrantHistory, subject])
  const [attentionAlerts, setAttentionAlerts] = useAtom(ownerAttentionAlertsAtom)
  const [dismissedEvidenceAlerts, setDismissedEvidenceAlerts] = useAtom(dismissedEvidenceAlertsAtom)
  const attentionKey = ownerAttentionAlertKey(projectId, taskId)
  const alertMessageId = attentionAlerts.get(attentionKey)?.messageId
  const pendingPermissions = useAtomValue(allPendingPermissionRequestsAtom)
  const sendWithCmdEnter = useAtomValue(sendWithCmdEnterAtom)
  const pendingAction = editor.view?.actionRequests?.find(item =>
    (taskId === undefined || item.taskId === taskId) && pendingPermissions.get(item.sessionId)?.[0]?.requestId === item.requestId
    && pendingPermissions.get(item.sessionId)?.[0]?.requiresPerActionApproval,
  )
  const workspaceApprovalStates = useAtomValue(ownerTeamWorkspaceApprovalStatesAtom)
  const navigateToOwner = useSetAtom(ownerConversationNavigationAtom)
  const approveWorkspace = useSetAtom(confirmOwnerTeamWorkspaceAccessAtom)
  const retakeAssignment = useSetAtom(retakeOwnerAssignmentAtom)
  const artifactWorkspaceRef = useRef<HTMLElement>(null)
  const discussionLauncherRef = useRef<HTMLButtonElement>(null)
  const discussionCloseRef = useRef<HTMLButtonElement>(null)
  const pendingDiscussionFocus = useRef<'open' | 'close' | null>(null)
  useEffect(() => {
    if (pendingDiscussionFocus.current === 'open' && discussionOpen) discussionCloseRef.current?.focus()
    if (pendingDiscussionFocus.current === 'close' && !discussionOpen) discussionLauncherRef.current?.focus()
    pendingDiscussionFocus.current = null
  }, [discussionOpen])
  const [selectedDelivery, setSelectedDelivery] = useState<{ messageId: string; stepKey: string; artifactHash: string } | null>(null)
  const detailedValidation = useMemo(() => atom<import('@gravitas/shared').OwnerDeliveryValidationRecord[]>([]), [projectId, taskId])
  const [historicalValidations, setHistoricalValidations] = useAtom(detailedValidation)
  const [chargeResult, setChargeResult] = useAtom(useMemo(() => atom<{
    projectId: string; reference: typeof selectedDelivery; charge: import('@gravitas/shared').OwnerManagementView['decisionCharge']
  } | null>(null), []))
  const decisionCharge = chargeResult?.projectId === projectId && chargeResult.reference === selectedDelivery ? chargeResult.charge : undefined
  // biome-ignore lint/correctness/useExhaustiveDependencies: 同版本验证记录变化时也要重新读取费用和评审。
  useEffect(() => {
    if (!selectedDelivery) return
    let current = true
    const unavailable = () => [{ ...selectedDelivery, checkedAt: Date.now(), unavailable: true, validations: [] }]
    setHistoricalValidations(unavailable())
    setChargeResult(null)
    void window.electronAPI.paa.project.getOwnerManagement({ projectId, detail: 'delivery', deliveryReference: selectedDelivery })
      .then(result => {
        if (!current) return
        setHistoricalValidations(result.ok ? result.value.deliveryValidations ?? [] : unavailable())
        if (result.ok) setChargeResult({ projectId, reference: selectedDelivery, charge: result.value.decisionCharge })
      })
      .catch(() => { if (current) setHistoricalValidations(unavailable()) })
    return () => { current = false }
  }, [projectId, selectedDelivery, editor.view?.deliveryValidations, setHistoricalValidations, setChargeResult])
  useEffect(() => setSelectedDelivery(null), [projectId, taskId])
  useEffect(() => { if (selectedDelivery && artifactWorkspaceRef.current) { artifactWorkspaceRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' }); artifactWorkspaceRef.current.focus({ preventScroll: true }) } }, [selectedDelivery])
  const [retakeStatus, setRetakeStatus] = useState('')
  const [retakeRequested, setRetakeRequested] = useState(false)
  const assignmentEditors = useAtomValue(ownerExecutionAssignmentEditorsAtom)
  const assignmentRuns = getOwnerExecutionAssignmentEditor(assignmentEditors, subject).runs
  const staleAssignment = assignmentRuns[0]?.sourceStatus === 'stale'
    && !assignmentRuns.some(run => run.executions.some(execution => execution.status === 'queued' || execution.status === 'running'))
  useEffect(() => { if (subject.projectId) { setRetakeStatus(''); setRetakeRequested(false) } }, [subject])
  const load = useSetAtom(loadOwnerManagementAtom), loadPlan = useSetAtom(loadOwnerPlanAtom), edit = useSetAtom(editOwnerMessageAtom), send = useSetAtom(sendOwnerMessageAtom)
  const loadedMessage = useRef('')
  const [clock, setClock] = useState(Date.now())
  const liveReviews = editor.view?.reviewHistory ?? []
  const historicalReviews = new Map(history.view?.reviewHistory?.map(round => [round.id, round]))
  for (const round of liveReviews) {
    const audit = historicalReviews.get(round.id)
    historicalReviews.set(round.id, audit?.audit && audit.qualityState === round.qualityState && JSON.stringify(audit.steps) === JSON.stringify(round.steps)
      ? { ...round, audit: audit.audit } : round)
  }
  const liveReviewIds = new Set(liveReviews.map(round => round.id))
  const reviewHistory = [...liveReviews.map(round => historicalReviews.get(round.id)!), ...[...historicalReviews.values()].filter(round => !liveReviewIds.has(round.id))]
    .filter(round => taskId === undefined || round.taskId === taskId)
  const savedGoal = currentGoal.loaded && !currentGoal.error && !currentGoal.conflict && !currentGoal.requiresReview ? currentGoal.snapshot : null
  const savedPlan = plan.loaded && !plan.error && !plan.conflict && !plan.requiresReview ? plan.snapshot : null
  const planHits = searchOwnerPlans(subject, decisionQuery, savedGoal, savedPlan,
    plan.historyLoaded && !plan.historyError ? plan.history : [])
  const decisions = searchOwnerDecisions(reviewHistory, decisionQuery, taskId)
  const reworkReports = (history.view?.reworkReports ?? editor.view?.reworkReports)?.filter(report => taskId === undefined || report.scopeTaskId === taskId) ?? []
  const escalatedReviews = reviewHistory.filter((round, index) => round.businessTaskId && round.qualityState === 'escalated' && reviewHistory.findIndex(item => item.businessTaskId === round.businessTaskId) === index)
  const blockedReviews = reviewHistory.filter((round, index) => round.businessTaskId && round.qualityState === 'blocked' && reviewHistory.findIndex(item => item.businessTaskId === round.businessTaskId) === index)
  const interruptedReviews = reviewHistory.filter(round => round.interruptedMarkdownReview)
  const [counterSupplement, setCounterSupplement] = useState<{ projectId: string; reviewerId: string; pending: boolean; message: string }>()
  const supplementReview = async (reviewerId: string, markdown: boolean) => {
    setCounterSupplement({ projectId, reviewerId, pending: true, message: '' })
    let message: string
    try {
      const request = { projectId, reviewerCommandId: reviewerId }
      if (markdown) {
        const result = await window.electronAPI.paa.project.retryOwnerMarkdownReview(request)
        if (!result.ok) throw new Error(result.error.message)
        message = '原文件已通过文件核对，独立复核已排队，等待评审结果。'
      } else {
        const result = await window.electronAPI.paa.project.supplementOwnerCounterReview(request)
        if (!result.ok) throw new Error(result.error.message)
        message = result.value.status === 'passed' ? '补测通过，已保存原成果的验证回执。' : '补测未通过。' + (result.value.checks?.find(check => check.status !== 'passed')?.detail ?? '')
      }
      await load(projectId)
    } catch (error) {
      message = error instanceof Error ? error.message : '补测失败，请刷新项目后再试。'
    }
    setCounterSupplement({ projectId, reviewerId, pending: false, message })
  }
  const reviewRecoveryControl = (round: typeof reviewHistory[number]) => {
    const markdown = Boolean(round.markdownRetryReviewerId)
    const reviewerId = round.markdownRetryReviewerId ?? round.counterSupplementReviewerId
    const state = counterSupplement?.projectId === projectId && counterSupplement.reviewerId === reviewerId ? counterSupplement : undefined
    return reviewerId && <div className="mt-2 space-y-1">
      {markdown && <p className="text-xs text-muted-foreground">{round.interruptedMarkdownReview ? '确认后，对同一份文件补齐验证，并在现有额度内重新评审一次。上次评审已在本机停止，服务商处理情况和费用仍待核对，原请求继续占用预算。' : '对原 Markdown 文件重新验证，再在现有额度内启动一次独立评审，不重写文件。'}</p>}
      <button type="button" className="text-primary underline" disabled={state?.pending} onClick={() => void supplementReview(reviewerId, markdown)}>{state?.pending ? '正在验证…' : markdown ? round.interruptedMarkdownReview ? '确认重新评审原文件' : '保留原文件并重新评审' : '补测加一和重置'}</button>

    </div>
  }
  const counterSupplementNotice = counterSupplement?.projectId === projectId && counterSupplement.message
  const messages = editor.view?.messages.filter(message => message.taskId === taskId && message.kind !== 'goal') ?? []
  const summaryIds = new Set(messages.map(message => message.id))
  const historyMessages = history.view?.messages.filter(message => message.taskId === taskId && message.kind !== 'goal' && !summaryIds.has(message.id)) ?? []
  const timeline = ownerDiscussionTimeline([...historyMessages, ...messages], plan.history, plan.snapshot, grant.history, grant.grant, dispatchEvents.events)
  const latestUserMessage = messages.findLast(message => message.role === 'user')
  const latestUserMessageIndex = timeline.findIndex(entry => entry.kind === 'message' && entry.message.id === latestUserMessage?.id)
  const latestMessageIndex = timeline.findLastIndex(entry => entry.kind === 'message')
  const latestRoundStart = latestUserMessageIndex >= 0 ? latestUserMessageIndex : Math.max(0, latestMessageIndex)
  const olderEntries = timeline.slice(0, latestRoundStart)
  const latestEntries = timeline.slice(latestRoundStart)
  const latestAssistantMessage = messages.findLast(message => message.role === 'assistant')
  const budgetCheckpoint = messages.find(message => editor.view?.budgetCheckpointMessageIds?.includes(message.id))
  const sourcePrompt = messages.find(message => editor.view?.sourcePromptMessageIds?.includes(message.id))
  const toolPrompt = messages.find(message => editor.view?.toolPromptMessageIds?.includes(message.id))
  const isHistoricalPrompt = (eventId: string) => eventId.startsWith('owner-budget:') || eventId.startsWith('owner-source-wait:') || eventId.startsWith('owner-tool-wait:') || eventId.startsWith('owner-endpoint-approval:')
  const latestAttention = budgetCheckpoint ?? sourcePrompt ?? toolPrompt ?? (latestAssistantMessage?.kind === 'attention'
    && !isHistoricalPrompt(latestAssistantMessage.eventId) ? latestAssistantMessage : undefined)
  const priorAttention = !latestAttention ? messages.findLast(message => message.role === 'assistant' && message.kind === 'attention') : undefined
  const alertMessage = messages.find(message => message.id === alertMessageId && message.role === 'assistant' && message.kind === 'attention')
  const dismissAttention = () => setAttentionAlerts(previous => { if (previous.get(attentionKey)?.messageId !== alertMessageId) return previous; const next = new Map(previous); next.delete(attentionKey); return next })
  const workspaceProposal = messages.findLast(message => message.role === 'assistant' && message.teamWorkspaceProposal)
  const latestWorkspaceProposal = workspaceProposal
    && !workspaceApprovalStates.get(workspaceProposal.id)?.approved
    && !messages.some(message => message.teamWorkspaceApproval?.sourceMessageId === workspaceProposal.id)
    ? workspaceProposal : undefined
  const finishedAt = messages.reduce((last, message) =>
    message.kind === 'delivery' || (message.kind === 'attention' && !isHistoricalPrompt(message.eventId))
      ? Math.max(last, message.createdAt) : last, -1)
  const allTraces = editor.view?.trace ?? []
  const assignmentRunIndex = allTraces.findLastIndex(entry => entry.phase === 'assignment_run' && (taskId === undefined || entry.taskId === taskId))
  const latestAssignmentRun = assignmentRunIndex >= 0 ? allTraces[assignmentRunIndex] : undefined
  const assignmentSuperseded = latestAssignmentRun && (allTraces.slice(assignmentRunIndex + 1).some(entry => entry.createdAt >= latestAssignmentRun.createdAt
    && ['planning_run', 'execution_start', 'executor', 'reviewer', 'owner_quality', 'owner_response'].includes(entry.phase))
    || finishedAt >= latestAssignmentRun.createdAt)
  const assignmentTrace = assignmentSuperseded ? undefined : latestAssignmentRun
  const assignmentActive = assignmentTrace && ['queued', 'started'].includes(assignmentTrace.state)
  const latestTraceByPhase = new Map<OwnerManagementTraceEntry['phase'], OwnerManagementTraceEntry>()
  for (const entry of allTraces) {
    const previous = latestTraceByPhase.get(entry.phase)
    if (!previous || previous.createdAt <= entry.createdAt) latestTraceByPhase.set(entry.phase, entry)
  }
  const deliveryTimes = messages.filter(message => message.kind === 'delivery').map(message => message.createdAt)
  const phases = ['planning_run', 'assignment_preparation', 'assignment_run', 'execution_start', 'executor', 'reviewer', 'owner_quality', 'owner_response']
  const activeTraces = [...latestTraceByPhase.entries()].filter(([phase, entry]) => {
    if (entry.state !== 'queued' && entry.state !== 'started') return false
    const phaseIndex = phases.indexOf(phase)
    const supersededByLaterPhase = [...latestTraceByPhase.entries()].some(([laterPhase, laterEntry]) => phases.indexOf(laterPhase) > phaseIndex && laterEntry.createdAt >= entry.createdAt)
    const supersededByDelivery = deliveryTimes.some(createdAt => createdAt >= entry.createdAt)
    // 旧版本可能漏写回复完成的 trace；后续真实回复可阻止旧 started 一直显示为进行中。
    const supersededByReply = phase === 'owner_response' && messages.some(message => message.role === 'assistant'
      && ['reply', 'conversation', 'clarification', 'answer', 'plan_proposal', 'change_proposal', 'change_decision', 'delivery'].includes(message.kind)
      && message.createdAt >= entry.createdAt)
    return !supersededByLaterPhase && !supersededByDelivery && !supersededByReply
  })
  useEffect(() => {
    if (!assignmentActive) return
    const timer = window.setInterval(() => setClock(Date.now()), 30_000)
    return () => window.clearInterval(timer)
  }, [assignmentActive])
  const lastMessageId = editor.view?.messages.at(-1)?.id
  useEffect(() => {
    const marker = JSON.stringify([projectId, taskId, lastMessageId])
    if (!lastMessageId || plan.loading || plan.saving || loadedMessage.current === marker) return
    loadedMessage.current = marker
    void loadPlan(subject)
  }, [lastMessageId, plan.loading, plan.saving, loadPlan, projectId, taskId, subject])
  useEffect(() => {
    let disposed = false, running = false, queued = false
    const refresh = () => {
      queued = true
      if (running) return
      running = true
      void (async () => {
        try {
          while (queued && !disposed) {
            queued = false
            await load(subject)
            if (disposed) break
            await Promise.all([loadPlan(subject), loadGrant(subject), refreshCommandProgress(subject)])
            if (discussionOpen && !disposed) await Promise.all([loadPlanHistory(subject), loadGrantHistory(subject), loadDispatchEvents(subject)])
          }
        } finally { running = false }
      })()
    }
    refresh(); window.addEventListener('focus', refresh)
    const off = window.electronAPI?.paa?.project?.onOwnerManagementChanged?.(change => { if (change.projectId === projectId) refresh() })
    return () => { disposed = true; window.removeEventListener('focus', refresh); off?.() }
  }, [load, loadPlan, loadGrant, refreshCommandProgress, loadPlanHistory, loadGrantHistory, loadDispatchEvents, discussionOpen, projectId, subject])
  // 项目Owner消息属于同一段持续对话：执行、确认与交付都必须留在用户眼前，
  // 不能因为写入时的目标版本较旧就在确认后整段消失。
  const waitingForFile = !taskId ? editor.view?.waitingForFile : undefined
  const waitingForUser = Boolean(budgetCheckpoint || sourcePrompt || toolPrompt)
    || isOwnerWaitingForUser(messages.filter(message => (!waitingForFile || waitingForFile.questionId !== message.questionId)
      && (!isHistoricalPrompt(message.eventId) || message.kind !== 'attention')), taskId)
  const waitingMessage = getOwnerWaitingMessage(messages, taskId)
  const waitingForBudgetSettlement = delegation.view?.state === 'exhausted' && delegation.view.requestPending
  const decisionLabel = waitingMessage?.kind !== 'attention' && (!waitingForFile || waitingMessage?.questionId !== waitingForFile.questionId) ? getOwnerWaitingLabel(messages, taskId, waitingForBudgetSettlement ? undefined : delegation.view?.state) : null
  const waitingForDecision = decisionLabel !== null
  const authorizationDecision = Boolean(delegation.view?.initialPlanningRecovery) || (!waitingForBudgetSettlement && ['none', 'expired', 'stale', 'revoked', 'exhausted'].includes(delegation.view?.state ?? ''))
  const currentSchedule = grant.grant && usage.schedule?.grantId === grant.grant.grantId ? usage.schedule : null
  const resourceSchedule = usage.schedule?.nextAction === 'await_local_resources' ? usage.schedule : null
  const refreshResourceWait = resourceSchedule !== null
  useEffect(() => {
    if (editor.view?.manager && !usage.loaded) void refreshCommandProgress(subject)
  }, [editor.view?.manager, usage.loaded, refreshCommandProgress, subject])
  useEffect(() => {
    if (!refreshResourceWait) return
    const timer = window.setInterval(() => { void refreshCommandProgress(subject) }, 4000)
    return () => window.clearInterval(timer)
  }, [refreshResourceWait, refreshCommandProgress, subject])
  const completedDelivery = grant.grant?.dispatchMode === 'autonomous'
    && hasCompletedOwnerDelivery(messages, usage.commands, taskId, plan.snapshot?.planVersion, grant.grant.grantId)
  const originalGoalBlock = !completedDelivery && messages.findLast(message => message.kind === 'attention'
    && message.eventId === `owner-delivery-original-goal-blocked:${grant.grant?.grantId}`)
  const currentCommands = usage.commands.filter(command => command.grantId === grant.grant?.grantId)
  // 执行阻塞与执行区共用同一份推导。旧授权的调度和命令只在历史中展示。
  const executionAttention = deriveOwnerExecutionAttention({
    grantState: grant.grant?.state,
    scheduleState: currentSchedule?.state,
    nextAction: currentSchedule?.nextAction,
    commands: currentCommands,
    currentSchedule,
    completed: completedDelivery,
  })
  // 已确认方案但当前版本没有任何「提出安排」结论时，重排入口必须可达：
  // 只按最新消息是否为 attention 判断，会让后续对话回复把入口顶掉，用户看不到任何补救方式。
  // 已有排队/运行中的安排时等待结果，不提前给出重排入口。
  const arrangementInFlight = assignmentRuns.some(run => run.executions.some(execution => execution.status === 'queued' || execution.status === 'running'))
  const arrangementMissing = Boolean(plan.snapshot)
    && delegation.view?.state === 'active'
    && !arrangementInFlight
    && !assignmentRuns.some(run => run.link?.planRevision === plan.snapshot?.revision && run.outcomes?.some(outcome => outcome.state === 'proposed'))
  const needsArrangementRetry = staleAssignment || Boolean(latestAttention?.content.includes('人员安排')) || arrangementMissing
  const hasOpenQuestions = editor.view?.questions.some(question => question.state === 'open' && question.taskId === taskId && question.id !== waitingForFile?.questionId)
  const changeEditors = useAtomValue(ownerConversationChangeEditorsAtom)
  const hasPendingChange = editor.view?.changes?.some(change => change.taskId === taskId
    && (change.state === 'pending' || getOwnerConversationChangeEditor(changeEditors, projectId, change.id).pending))
  const planRisks = plan.snapshot?.proposal.risks ?? []
  const ownerBudget = delegation.view?.ownerModelBudget
  const teamUsage = usage.loaded && usage.schedule?.grantId ? usage.schedule : undefined
  const awaitingBusinessAcceptance = Boolean(grant.grant && teamUsage?.grantId === grant.grant.grantId && teamUsage.state === 'waiting' && teamUsage.nextAction === 'await_business_acceptance')
  const acceptanceSchedule = pendingAcceptance ? { projectId, state: 'waiting' as const, nextAction: 'await_business_acceptance' as const, grantId: pendingAcceptance.grantId, taskId: pendingAcceptance.taskId, reworkOrdinal: pendingAcceptance.reworkOrdinal, reservedCostMicros: 0, committedCostMicros: 0, runReservations: 0, reason: '' } : awaitingBusinessAcceptance ? teamUsage : undefined
  const acceptanceTarget = acceptanceChain && acceptanceSchedule ? findOwnerAcceptanceTarget(acceptanceChain, acceptanceSchedule, usage.commands) : undefined
  const deliveredRound = completedDelivery
    ? messages.findLast(message => message.kind === 'delivery' && message.delivery?.planVersion === plan.snapshot?.planVersion && message.eventId?.startsWith(`owner-delivery:${grant.grant!.grantId}:`)) : undefined
  const pendingDeliveredItems = deliveredRound?.delivery?.items.filter(item => !findLatestDeliveryReview(editor.view?.messages ?? [], taskId, { messageId: deliveredRound.id, stepKey: item.stepKey, artifactHash: item.artifactHash }))
  const pendingDeliveredItem = pendingDeliveredItems?.find(item => item.localTextRevision?.previousMessageId === deliveredRound?.delivery?.localTextRevisionOf && item.localTextRevision)
    ?? pendingDeliveredItems?.[0]
  const pendingDeliveredReference = deliveredRound && pendingDeliveredItem ? { messageId: deliveredRound.id, stepKey: pendingDeliveredItem.stepKey, artifactHash: pendingDeliveredItem.artifactHash } : undefined
  const validationFor = (reference: OwnerManagementDeliveryReference | null | undefined) => reference ? [...(editor.view?.deliveryValidations ?? []), ...historicalValidations].find(record => record.messageId === reference.messageId && record.artifactHash === reference.artifactHash && (!reference.stepKey || record.stepKey === reference.stepKey)) : undefined
  const acceptanceBlocker = ownerDeliveryValidationBlocker(validationFor(pendingDeliveredReference))
  const evidenceRisk = deliveredRound?.delivery?.items.map(item => {
    const reference = { messageId: deliveredRound.id, stepKey: item.stepKey, artifactHash: item.artifactHash }
    return { reference, blocker: ownerDeliveryValidationBlocker(validationFor(reference)) }
  }).find(item => item.blocker)
  const evidenceBlocker = evidenceRisk?.blocker
  const evidenceAlertKey = evidenceRisk ? JSON.stringify([projectId, taskId ?? null, evidenceRisk.reference, evidenceBlocker]) : ''
  const acceptanceHistory = (acceptanceChain?.events ?? []).filter(event => (event.action === 'accept' || event.action === 'reject') && !messages.some(message => message.chainReview?.draftId === event.entityId && message.chainReview.version === event.version && message.chainReview.choice === event.action) && [...(acceptanceChain?.draftHistory ?? []), ...(acceptanceChain?.drafts ?? [])].some(draft => draft.id === event.entityId && draft.version === event.version && (!taskId || draft.taskId === taskId) && usage.commands.some(command => command.taskId === draft.taskId && command.executionId === draft.executionId)))
  const ownerProcessing = (composer.sending || activeTraces.length > 0) && !waitingForUser
    && editor.view?.manager?.status !== 'paused' && delegation.view?.state !== 'stale' && delegation.view?.state !== 'attention'
  const planningTrace = activeTraces.find(([phase]) => phase === 'planning_run')?.[1]
  const processingDetail = assignmentActive ? ownerTraceStatus(assignmentTrace)
    : planningTrace ? ownerTraceStatus(planningTrace) : undefined
  // 普通对话不再落占位回复；当最新消息仍在等待 Owner 回应或回应运行在进行中时，像普通聊天一样显示正在处理。
  const lastTimelineEntry = timeline.at(-1)
  const lastTimelineMessage = lastTimelineEntry?.kind === 'message' ? lastTimelineEntry.message : undefined
  const ownerResponseTrace = latestTraceByPhase.get('owner_response')
  const ownerReplyRunning = Boolean(ownerResponseTrace && ['queued', 'started'].includes(ownerResponseTrace.state)
    && !messages.some(message => message.role === 'assistant'
      && ['reply', 'conversation', 'clarification', 'answer', 'plan_proposal', 'change_proposal', 'change_decision', 'delivery'].includes(message.kind)
      && message.createdAt >= ownerResponseTrace.createdAt))
  const nextFollowUp = editor.view?.followUps?.find(item => item.taskId === taskId && (item.state === 'scheduled' || item.state === 'queued'))
  const followUpEditorAtom = useMemo(() => atom<{ original?: string; current?: import('@gravitas/shared').OwnerScheduledFollowUp } | null>(null), [projectId, taskId])
  const [followUpEditor, setFollowUpEditor] = useAtom(followUpEditorAtom)
  const followUpAction = useMemo(() => atom({ busy: false, error: '' }), [projectId, taskId, nextFollowUp?.id])
  const [followUpStatus, setFollowUpStatus] = useAtom(followUpAction)
  async function cancelFollowUp() {
    if (!nextFollowUp || followUpStatus.busy) return
    setFollowUpStatus({ busy: true, error: '' })
    try {
      const response = await window.electronAPI.paa.project.cancelOwnerScheduledFollowUp({ projectId, id: nextFollowUp.id, expectedRevision: nextFollowUp.revision })
      if (!response.ok) throw new Error(response.error.message)
      await load(subject)
      setFollowUpStatus({ busy: false, error: '' })
    } catch (error) {
      setFollowUpStatus({ busy: false, error: error instanceof Error ? error.message : '取消跟进失败' })
    }
  }
  const showOwnerWorking = Boolean(editor.view?.manager && editor.view.manager.status === 'active' && !waitingForUser
    && !(lastTimelineMessage?.kind === 'attention' && (!ownerResponseTrace || lastTimelineMessage.createdAt >= ownerResponseTrace.createdAt))
    && (composer.sending || ownerReplyRunning
      || (lastTimelineMessage?.role === 'user' && lastTimelineMessage.deliveryReviewDecision !== 'deferred' && !lastTimelineMessage.teamWorkspaceApproval)))
  const revealDiscussionTarget = (target: string): void => {
    if (showProjectDetails) onShowOwner?.()
    setDiscussionOpen(true)
    requestAnimationFrame(() => revealOwnerHistoryTarget(target))
  }
  const closeDiscussion = (): void => {
    if (!wideScreen) pendingDiscussionFocus.current = 'close'
    setDiscussionOpen(false)
  }
  const openDiscussion = useCallback((): void => {
    if (discussionOpen) { discussionCloseRef.current?.focus(); return }
    pendingDiscussionFocus.current = 'open'
    setDiscussionOpen(true)
  }, [discussionOpen, setDiscussionOpen])
  const runningCommand = currentCommands.find(command => command.state === 'running' && command.executionStatus === 'running')
  const queued = currentCommands.some(command => !command.reviewReplaced && command.state === 'queued')
  const waitingOnSchedule = currentSchedule?.nextAction === 'human_decision' && !waitingForFile && !waitingForDecision && !executionAttention
    && !originalGoalBlock && !hasOpenQuestions && !hasPendingChange && escalatedReviews.length === 0
  const needsDecision = Boolean(pendingAction || latestWorkspaceProposal || needsArrangementRetry || authorizationDecision
    || waitingForDecision || hasOpenQuestions || hasPendingChange || acceptanceSchedule
    || executionAttention || originalGoalBlock || waitingOnSchedule || currentSchedule?.endpointApproval || budgetCheckpoint
    || sourcePrompt || toolPrompt || escalatedReviews.length || interruptedReviews.length)
  const decisionNavigation = useAtomValue(ownerConversationNavigationAtom)
  const lastDecisionNavigation = useRef<typeof decisionNavigation>(null)
  const noticeTarget = !showProjectDetails && decisionNavigation?.projectId === projectId && decisionNavigation.taskId === taskId
    ? decisionNavigation.decision?.target : undefined
  const requestedDelivery = noticeTarget?.kind === 'message' ? decisionNavigation?.delivery : undefined
  const noticeStateAtom = useMemo(() => atom<{ message?: import('@gravitas/shared').OwnerManagementMessage; error?: string }>({}), [projectId, taskId])
  const [noticeState, setNoticeState] = useAtom(noticeStateAtom)
  useEffect(() => {
    if (!noticeTarget) { setNoticeState({}); return }
    if (noticeTarget.kind === 'question') { setPane('decisions'); return }
    if (noticeTarget.kind !== 'message') { setPane('progress'); return }
    let active = true
    setNoticeState({})
    setPane('progress')
    void window.electronAPI.paa.project.getOwnerManagement({ projectId, detail: 'notification', messageId: noticeTarget.id }).then(result => {
      if (!active) return
      if (!result.ok) throw new Error(result.error.message)
      const message = result.value.messages.find(item => item.id === noticeTarget.id && item.taskId === taskId)
      if (!message) throw new Error('原通知内容已不可用')
      setNoticeState({ message })
      if (requestedDelivery) {
        if (requestedDelivery.messageId !== message.id || !findReferencedDelivery([message], taskId, requestedDelivery)) {
          throw new Error('无法定位指定的交付版本，请核对原记录')
        }
        setPane('deliveries')
        setSelectedDelivery(requestedDelivery)
      } else if (message.delivery?.items.length === 1) {
        const item = message.delivery.items[0]!
        setPane('deliveries')
        setSelectedDelivery({ messageId: message.id, stepKey: item.stepKey, artifactHash: item.artifactHash })
      }
    }).catch(cause => { if (active) setNoticeState({ error: cause instanceof Error ? cause.message : '无法读取原通知' }) })
    return () => { active = false }
  }, [noticeTarget, requestedDelivery, projectId, taskId, setNoticeState, setPane])
  useEffect(() => {
    if (noticeTarget?.kind === 'question') {
      setPane(editor.view?.waitingForFile?.questionId === noticeTarget.id ? 'progress' : 'decisions')
      revealOwnerHistoryTarget(`owner-question-${noticeTarget.id}`)
    }
    if (noticeTarget?.kind === 'followup') revealOwnerHistoryTarget(`owner-followup-${noticeTarget.id}`)
    if (noticeTarget?.kind === 'review') revealOwnerHistoryTarget(ownerReviewRoundAnchor(noticeTarget.id))
    if (!requestedDelivery && noticeTarget?.kind === 'message' && noticeState.message && noticeState.message.delivery?.items.length !== 1) {
      revealOwnerHistoryTarget('owner-notification-source')
    }
  }, [noticeTarget, requestedDelivery, noticeState.message, editor.view?.questions, editor.view?.followUps, editor.view?.waitingForFile, editor.view?.reviewHistory, setPane])
  useEffect(() => {
    if (noticeTarget || !decisionNavigation?.focus || showProjectDetails
      || decisionNavigation.projectId !== projectId || decisionNavigation.taskId !== taskId
      || lastDecisionNavigation.current === decisionNavigation) return
    if (decisionNavigation.focus === 'discussion') {
      lastDecisionNavigation.current = decisionNavigation
      openDiscussion()
      return
    }
    if (!needsDecision) return
    lastDecisionNavigation.current = decisionNavigation
    revealOwnerHistoryTarget('owner-project-decisions')
  }, [decisionNavigation, needsDecision, noticeTarget, openDiscussion, projectId, showProjectDetails, taskId])
  const proposedPlan = plan.snapshot?.state === 'proposed' ? planDetails : undefined
  const activePane = chosenPane ?? (needsDecision || proposedPlan ? 'decisions' : 'progress')
  const deliverySummary = taskId ? messages : editor.view?.messages ?? []
  const deliverySummaryIds = new Set(deliverySummary.map(message => message.id))
  const deliveryMessages = [...(history.view?.messages ?? []).filter(message => (!taskId || message.taskId === taskId)
    && !deliverySummaryIds.has(message.id) && (message.kind === 'delivery' || message.deliveryReference)), ...deliverySummary]
  if (noticeState.message?.delivery && !deliveryMessages.some(message => message.id === noticeState.message!.id)) {
    deliveryMessages.push(noticeState.message)
  }
  const deliveryItems = ownerDeliveryItems(deliveryMessages)
  const executionArtifacts = ownerExecutionArtifacts(currentCommands, deliveryItems.filter(({ message }) => message.taskId === taskId))
  const budget = delegation.view?.delegation
  const budgetLabel = budget && delegation.view ? dollars.format(delegation.view.reservedCostMicros / 1_000_000) : '—'
  const catalogProps = { messages: deliveryMessages, deliveries: deliveryItems, artifacts: executionArtifacts, acceptanceTarget, loading: editor.loading || usage.loading, error: editor.error }
  const authorizationTarget = authorizationDecision ? 'owner-project-decisions' : settingsId
  const lastRequest = delegation.view?.state === 'attention' ? delegation.view.attentionCheck : undefined
  const truncatedFinalReview = lastRequest?.phase === 'quality_decision' && lastRequest.finishReason === 'length'
  const qualityFailure = currentSchedule?.nextAction === 'await_owner_quality' && latestAttention?.runEvidence
    && latestAttention.content.startsWith('成果验收没有得到可使用的结论')
    && latestAttention.createdAt >= (latestTraceByPhase.get('owner_response')?.createdAt ?? 0)
  const needsAttention = Boolean(needsDecision || blockedReviews.length || evidenceBlocker
    || !completedDelivery && (truncatedFinalReview || qualityFailure))
  const currentStatus: { title?: string; detail?: string; action?: string; target?: string } = [
    { active: editor.loading && !editor.view, title: '正在读取项目状态' },
    { active: editor.error, title: '项目状态读取失败，需要重新读取' },
    { active: pendingAction, title: '员工操作等待你的逐次确认', action: '查看待确认操作' },
    { active: truncatedFinalReview && !completedDelivery, title: '成果验收中断，原成果已保留',
      detail: '可核对原请求、费用及续验条件。', action: '查看验收记录', target: settingsId },
    { active: qualityFailure && !completedDelivery, title: '成果验收中断，原成果已保留', detail: '独立评审记录已保留，可查看本次验收失败的原因。',
      action: '查看失败原因', target: 'owner-project-risks' },
    { active: originalGoalBlock, title: '整体交付尚未满足原目标',
      detail: '原稿和已完成的评审均已保留。', action: '查看哪些要求需要补齐' },
    { active: executionAttention, title: executionAttention?.title, action: '查看恢复入口', target: currentSchedule?.state === 'expired' ? planDetailsId : undefined },
    { active: interruptedReviews.length > 0, title: '独立评审中断，原成果已保留', action: '查看恢复入口' },
    { active: blockedReviews.length > 0, title: '成果质量决定被阻断，需要核对', action: '查看恢复入口', target: 'owner-project-risks' },
    { active: delegation.view?.state === 'stale' || authorizationDecision && editor.view?.manager, title: '项目管理授权需要确认', action: children ? '查看授权设置' : undefined, target: authorizationTarget },
    { active: evidenceBlocker, title: '成果验证证据需要核对', action: '查看成果验证', target: 'owner-project-risks' },
    { active: dispatchPaused, title: '后续自主派工已暂停',
      detail: runningCommand ? '正在运行的工作会继续。' : '恢复派工后，Owner 会按原授权核对待办。',
      action: '查看派工控制', target: 'owner-project-progress' },
    { active: currentSchedule?.endpointApproval, title: '运行验证需要确认访问范围', action: '查看待确认操作' },
    { active: acceptanceSchedule, title: '成果等待人工业务验收', action: '查看成果和验收' },
    { active: Boolean(budgetCheckpoint || sourcePrompt || toolPrompt), title: 'Owner正在等你处理一项待确认内容。', action: '查看待决定事项', target: 'owner-project-decisions' },
    { active: waitingForDecision || escalatedReviews.length > 0 || hasOpenQuestions || hasPendingChange || waitingOnSchedule,
      title: 'Owner 正在等待你的决定', action: '查看待决定事项' },
    { active: editor.view?.manager?.status === 'paused', title: '项目管理已暂停', action: children ? '查看授权设置' : undefined, target: authorizationTarget },
    { active: runningCommand, title: runningCommand?.role === 'reviewer' ? '独立评审正在检查成果' : '团队正在处理项目工作', detail: runningCommand?.snapshotReading || runningCommand?.taskTitle,
      action: '查看工作记录', target: 'owner-project-progress' },
    { active: resourceSchedule, title: '等待本地资源',
      detail: resourceSchedule?.reason, action: '查看工作记录', target: 'owner-project-progress' },
    { active: currentSchedule?.nextAction === 'await_owner_quality', title: '成果等待 Owner 验收',
      detail: '独立评审已返回，成果仍待 Owner 核对。', action: '查看工作记录', target: 'owner-project-progress' },
    { active: ownerProcessing, title: 'Owner 正在处理项目工作', detail: processingDetail },
    { active: completedDelivery, title: '本轮成果已交付' },
    { active: currentSchedule?.state === 'ready' || currentSchedule?.state === 'running', title: queued ? '工作已进入队列，等待启动' : '等待 Owner 安排下一步',
      action: '查看工作记录', target: 'owner-project-progress' },
    { active: latestAttention || delegation.view?.state === 'attention', title: 'Owner 提出需要关注的事项', detail: latestAttention ? ownerFacingMessage(latestAttention.content) : undefined, action: '查看最新说明', target: 'owner-project-risks' },
    { active: assignmentTrace, title: assignmentTrace ? ownerTraceStatus(assignmentTrace) : undefined },
  ].find(status => status.active) ?? { title: editor.view?.manager ? '等待下一步项目进展' : 'Owner 尚未完成准备' }
  const updatedAt = Math.max(lastTimelineEntry?.at ?? 0, runningCommand?.updatedAt ?? 0)
  const focusReplyComposer = (): void => {
    if (showProjectDetails) onShowOwner?.()
    setDiscussionOpen(true)
    requestAnimationFrame(() => {
      const reply = document.querySelector<HTMLElement>('form[aria-label="向Owner发送消息"] [contenteditable="true"][aria-label="给项目 Owner 的消息"]')
      reply?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      reply?.focus()
    })
  }
  const prepareDecisionReply = (): void => {
    const budgetReply = budgetCheckpoint?.content.match(/继续预算 (?:50|75)%/)?.[0]
    if (!composer.text.trim() && !composer.sending && !composer.pending && !composer.deliveryReference) {
      const text = budgetReply ?? (sourcePrompt ? '补充原文：' : '')
      if (text) edit({ subject, text })
    }
    focusReplyComposer()
  }
  const submitDiscussion = () => {
    if (composer.sending) return
    if (composer.pending) { void send(subject); return }
    if (!taskId && !composer.deliveryReference && !composer.fileInputs?.length && readFollowUpDraft(composer.text)) {
      const original = composer.text
      setFollowUpEditor({ original, current: nextFollowUp?.state === 'scheduled' ? nextFollowUp : undefined })
      return
    }
    void send(subject)
  }
  const referencedDelivery = composer.deliveryReference
    ? findReferencedDelivery(editor.view?.messages ?? [], taskId, composer.deliveryReference)
    : undefined
  const composerBlocker = composer.deliveryReviewDecision === 'accepted' ? ownerDeliveryValidationBlocker(validationFor(composer.deliveryReference)) : null
  const canSendMessage = !attachmentInput.busy && !composer.sending && Boolean(composer.pending || composer.text.trim() || composer.fileInputs?.length || composer.deliveryReviewDecision === 'accepted') && composer.text.trim().length + (composer.deliveryReviewDecision ? 18 : 0) <= 4000 && (!composerBlocker || Boolean(composer.pending))
    && !(composer.deliveryReference && !referencedDelivery)
  const selectDelivery = (reference: { messageId: string; stepKey: string; artifactHash: string }): void => {
    setPane('deliveries')
    setSelectedDelivery(reference)
    if (!wideScreen) setDiscussionOpen(false)
  }
  const resolveLocalFileAction = (path: string) => {
    const attachments = messages.flatMap(message => (message.files ?? []).filter(file => file.filename === path))
    const delivered = deliveryMessages.flatMap(message => (message.delivery?.items ?? [])
      .filter(item => extractDeliveredCodeFiles(item.content, item.artifactHash)?.some(file => file.path === path && file.content !== null))
      .map(item => ({ messageId: message.id, stepKey: item.stepKey, artifactHash: item.artifactHash })))
    if (attachments.length + delivered.length !== 1) return
    if (attachments[0]) return () => revealOwnerHistoryTarget(ownerAttachmentAnchor(attachments[0]!.attachment.id))
    return () => selectDelivery(delivered[0]!)
  }
  const selectedTaskId = selectedDelivery ? deliveryMessages.find(message => message.id === selectedDelivery.messageId)?.taskId : undefined
  const canReviewSelected = canReviewDeliveries && selectedTaskId === taskId
  const selectedArtifact = selectedDelivery ? findReferencedDelivery(deliveryMessages, selectedTaskId, selectedDelivery) : undefined
  const selectedBlocker = ownerDeliveryValidationBlocker(validationFor(selectedDelivery))
  const selectedReview = selectedDelivery ? findLatestDeliveryReview(deliveryMessages, selectedTaskId, selectedDelivery) : undefined
  const renderMessage = (message: (typeof messages)[number]) => (
    <article key={message.id} id={`owner-message-${message.id}`} tabIndex={-1} className={`max-w-3xl rounded-2xl px-4 py-3 text-sm leading-6 shadow-sm ${message.role === 'user' ? 'ml-6 rounded-tr-sm bg-primary/10' : 'mr-6 rounded-tl-sm bg-muted/60'}`}>
        <header className="mb-1 flex flex-wrap items-baseline justify-between gap-x-3 text-xs text-muted-foreground">
          <span className="font-medium">{message.role === 'user' ? '你' : '项目 Owner'}</span>
          <time dateTime={new Date(message.createdAt).toISOString()}>{formatMessageTime(message.createdAt)}</time>
        </header>
        {message.kind === 'employee_interaction' && message.employeeInteraction && <section className="mb-3 rounded-xl bg-amber-500/10 p-3" aria-label="员工待决事项">
          <div className="flex items-center justify-between gap-3"><p className="font-medium">员工需要 Owner 判断</p><span className="rounded-full bg-background/70 px-2 py-1 text-xs">{({ pending_owner: '等待 Owner', discussing_user: '讨论中', decided: '已决定', delivering: '回传中', resolved: '已回传', cancelled: '已取消', stale: '已失联', delivery_failed: '回传失败' } as Record<string, string>)[(editor.view?.employeeInteractions?.find(item => item.id === message.employeeInteraction?.id) ?? message.employeeInteraction).state] ?? '状态待核对'}</span></div>
          <p className="mt-2 whitespace-pre-wrap break-words text-sm">{message.employeeInteraction.summary}</p>
          <p className="mt-2 text-xs leading-5 text-muted-foreground">这是员工执行中的待决事项，不是用户授权。权限、预算、访问范围和系统接管仍须由你在明确入口中确认；Owner不能代签。</p>
        </section>}
        {message.role === 'user' && message.deliveryReviewDecision && <p className="mb-2 text-xs font-medium text-primary">{message.deliveryReviewDecision === 'accepted' ? '你认可了这个成果版本' : message.deliveryReviewDecision === 'deferred' ? '你选择稍后决定' : '你要求修改这个成果版本'} · 审阅记录{message.deliveryReference && (() => { const item = findReferencedDelivery(editor.view?.messages ?? [], taskId, message.deliveryReference!); return item ? ` · ${item.title}（${message.deliveryReference!.artifactHash.slice(0, 12)}）` : ' · 成果版本待核对' })()}</p>}
        {message.chainReview && <p className="mb-2 text-xs font-medium text-primary">{message.chainReview.choice === 'accept' ? '你验收通过' : message.chainReview.choice === 'reject' ? '你要求修改' : '你选择稍后决定'} · 版本 {message.chainReview.version}</p>}
        {message.role === 'user' && message.deliveryReference && !message.deliveryReviewDecision && (() => {
          const reference = message.deliveryReference
          const item = findReferencedDelivery(editor.view?.messages ?? [], taskId, reference)
          return item ? <button type="button" className="mb-2 block text-left text-xs font-medium text-primary underline underline-offset-2" onClick={() => selectDelivery({ ...reference, stepKey: item.stepKey })}>查看关联成果：{item.title}（{reference.artifactHash.slice(0, 12)}）</button> : <p className="mb-2 text-xs text-muted-foreground">关联成果版本待核对</p>
        })()}
        {message.role === 'user' && (message.kind === 'answer' || message.kind === 'change_decision' || message.teamWorkspaceApproval) && <p className="mb-2 text-xs font-medium text-primary">{message.kind === 'answer' ? '你的已保存答复' : message.kind === 'change_decision' ? '你的变更决定' : '你的资料范围确认'}</p>}
        {message.files?.length ? <OwnerMessageFiles files={message.files} /> : null}
        {message.role === 'user' && hasOwnerMediaReviewFile(message.files) && <OwnerMediaAcceptance projectId={projectId} messageId={message.id} />}
        <MessageResponse allowLocalFiles={false} resolveLocalFileAction={resolveLocalFileAction} remarkPlugins={ownerMessagePlugins}>{showOwnerFileMention(ownerFacingMessage(message.content))}</MessageResponse>
        {message.role==='assistant' && /^room-[a-f0-9-]{36}-(watching|changed)$/.test(message.eventId) &&
          <OwnerRoomNotice key={message.id} projectId={projectId} messageId={message.id}/>}
        {message.teamWorkspaceApproval && <p className="mt-2 text-xs text-muted-foreground">工作区范围已确认。</p>}
        {message.runEvidence && <details className="mt-2 rounded-lg bg-background/70 p-3 text-xs" aria-label="本轮请求证据（只读）">
          <summary className="cursor-pointer font-medium">本轮请求证据（只读）</summary>
          <dl className="mt-2 grid gap-1 sm:grid-cols-2">
            <div><dt className="text-muted-foreground">输入 token</dt><dd>{message.runEvidence.inputTokens ?? '未知'}</dd></div>
            <div><dt className="text-muted-foreground">输出 token</dt><dd>{message.runEvidence.outputTokens ?? '未知'}</dd></div>
            <div><dt className="text-muted-foreground">费用</dt><dd>{message.runEvidence.costSource === 'runtime_reported' && message.runEvidence.costUsd !== null ? `${message.runEvidence.costUsd} 美元（服务商报告，未对账）` : '未知（保留预留，未释放）'}</dd></div>
            <div><dt className="text-muted-foreground">停止请求</dt><dd>{message.runEvidence.stopped ? '已请求停止（是否生效需原运行记录确认）' : '未请求停止'}</dd></div>
            <div className="sm:col-span-2"><dt className="text-muted-foreground">自动重试</dt><dd>没有自动重试</dd></div>
          </dl>
          <p className="mt-2 text-muted-foreground">这些是本地保存的证据摘要，不代表已确认账单，也不是执行许可。</p>
        </details>}
        {message.teamWorkspaceProposal && <section id={`owner-workspace-proposal-${message.id}`} tabIndex={-1} className="mt-3 space-y-2 rounded-xl bg-background/80 p-3 shadow-sm" aria-label="团队工作区范围建议">
          <p className="font-medium">建议扩大本项目可用资料范围</p>
          <p>允许后，“{message.teamWorkspaceProposal.workspaceName}”工作区的资料、技能和配置会纳入本项目上下文。Owner会自行选择员工并准备安排；这次授权只确认资料范围，不会提前启动员工。</p>
          <p className="text-xs text-muted-foreground">这是项目资料范围授权，会影响本项目后续规划与执行。只确认当前工作区；项目目标和员工执行权限不变。</p>
          {(() => {
            const state = workspaceApprovalStates.get(message.id)
            const approved = state?.approved || messages.some(item => item.teamWorkspaceApproval?.sourceMessageId === message.id)
            return <>
              {state?.error && <p role="alert" className="text-sm text-destructive">{state.error}</p>}
              {approved ? <p role="status" className="text-sm text-emerald-700">该工作区已获项目授权。</p> : <button type="button" className="rounded-xl bg-primary px-4 py-2 text-sm text-primary-foreground disabled:opacity-50" disabled={state?.busy} onClick={() => void approveWorkspace({ projectId, ...(message.taskId ? { taskId: message.taskId } : {}), messageId: message.id, workspaceId: message.teamWorkspaceProposal!.workspaceId, scopeFingerprint: message.teamWorkspaceProposal!.scopeFingerprint })}>{state?.busy ? '正在确认并恢复安排…' : '允许本项目使用这个团队工作区'}</button>}
            </>
          })()}
        </section>}
        {message.kind === 'web_change_observation' && message.webChangeObservationId && <WebChangeObservationCard projectId={projectId} observationId={message.webChangeObservationId} fallbackText={ownerFacingMessage(message.content)} />}
        {message.kind === 'delivery' && message.delivery && <section className="mt-3 space-y-2" aria-label="已交付成果">
          {message.delivery.items.map(item => <button type="button" key={item.stepKey} id={designDeliveryAnchor(message.id, item.stepKey, item.artifactHash)} className="block w-full rounded-lg bg-background p-3 text-left text-primary" onClick={() => selectDelivery({ messageId: message.id, stepKey: item.stepKey, artifactHash: item.artifactHash })}>查看成果：{item.title}</button>)}
        </section>}
      </article>
  )
  const renderTimelineEntry = (entry: OwnerDiscussionEntry): ReactNode => {
    if (entry.kind === 'message') return renderMessage(entry.message)
    if (entry.kind === 'dispatch_control') return <article key={`dispatch-${entry.event.grantId}-${entry.event.revision}`} className="rounded-xl bg-primary/5 p-3 text-sm" aria-label="派工控制记录"><p className="font-medium">{entry.event.paused ? '你暂停了后续自主派工' : '你恢复了后续自主派工'}</p><p className="mt-1 text-xs text-muted-foreground">{new Date(entry.at).toLocaleString('zh-CN')} · {entry.event.paused ? '在途执行和已保留的队列不因此停止。' : '后续工作仍须通过当前授权与来源检查。'}</p></article>
    if (entry.kind === 'plan') return <article key={`plan-${entry.plan.revision}`} className="rounded-xl bg-primary/5 p-3 text-sm" aria-label="方案确认记录"><p className="font-medium">{entry.plan.actor === 'local-user' ? '你确认了方案' : 'Owner 确认了方案'} · v{entry.plan.planVersion}</p><p className="mt-1 whitespace-pre-wrap break-words">{entry.plan.proposal.summary}</p><p className="mt-1 text-xs text-muted-foreground">{new Date(entry.at).toLocaleString('zh-CN')} · 方案确认不等于执行授权。</p></article>
    if (entry.kind === 'grant_revoked') return <article key={`grant-revoked-${entry.grant.grantId}`} className="rounded-xl bg-primary/5 p-3 text-sm" aria-label="执行撤权记录"><p className="font-medium">你撤销了执行授权</p><p className="mt-1 text-xs text-muted-foreground">{new Date(entry.at).toLocaleString('zh-CN')} · 对应 {new Date(entry.grant.issuedAt).toLocaleString('zh-CN')} 确认的授权；当前状态请查看授权设置。</p></article>
    return <article key={`grant-${entry.grant.grantId}`} className="rounded-xl bg-primary/5 p-3 text-sm" aria-label="执行授权记录"><p className="font-medium">执行授权记录</p><p className="mt-1 text-xs text-muted-foreground">{new Date(entry.at).toLocaleString('zh-CN')} · {entry.grant.dispatchMode === 'autonomous' ? '自主调度' : '逐次启动'} · 上限 {dollars.format(entry.grant.budget.maxCostMicros / 1_000_000)}。授权不代表完成或验收；当前状态请查看授权设置。</p></article>
  }
  const artifactWorkspace = <>
      {selectedDelivery && selectedArtifact && <section ref={artifactWorkspaceRef} tabIndex={-1} className="rounded-xl bg-muted/40 p-4" aria-label="成果工作区">
        <div className="mb-3 flex items-center justify-between gap-3"><h3 className="font-semibold">成果工作区</h3><button type="button" className="text-sm text-primary underline" onClick={() => setSelectedDelivery(null)}>关闭成果</button></div>
        <OwnerAgentHandoffButton request={{ projectId, taskId: selectedTaskId, deliveryReference: selectedDelivery }} />
        {selectedTaskId && selectedTaskId !== taskId && <button type="button" className="mb-3 text-sm text-primary underline" onClick={() => navigateToOwner({ projectId, taskId: selectedTaskId, at: Date.now() })}>在任务 Owner 中审阅</button>}
        {canReviewSelected && <div className="mb-4 rounded-lg bg-background/70 p-3" aria-label="审阅这个成果版本">
          <p className="text-sm font-medium">记录你的审阅决定</p><p className="mt-1 text-xs text-muted-foreground">决定只关联当前成果版本，发送后进入 Owner 对话；不会自动完成任务或批准发布。</p>
          {selectedDelivery.messageId === deliveredRound?.id && <OwnerDeliveryBrowserRefresh key={`${selectedDelivery.messageId}:${selectedDelivery.stepKey}`}
            subject={subject} record={validationFor(selectedDelivery)} onChanged={() => load(projectId)} />}
          {selectedBlocker && <p role="alert" className="mt-2 text-sm text-amber-700">{selectedBlocker}</p>}
          {selectedReview && <p role="status" className="mt-2 text-sm">{selectedReview.deliveryReviewDecision === 'accepted' ? '你已认可这个成果版本' : '你已提出这个成果版本需要修改'} · {new Date(selectedReview.createdAt).toLocaleString('zh-CN')}</p>}
          <OwnerPublicationPanel key={`publication:${selectedDelivery.messageId}:${selectedDelivery.stepKey}`} projectId={projectId} reference={selectedDelivery} />
          <div className="mt-3 flex flex-wrap gap-2">{([{ value: 'accepted', label: '认可这个版本' }, { value: 'changes_requested', label: '需要修改' }] as const).map(choice => <button type="button" key={choice.value} disabled={composer.sending || Boolean(composer.pending) || !editor.view?.manager || (choice.value === 'accepted' && Boolean(selectedBlocker))} aria-pressed={composer.deliveryReviewDecision === choice.value && composer.deliveryReference?.messageId === selectedDelivery.messageId && composer.deliveryReference?.artifactHash === selectedDelivery.artifactHash && composer.deliveryReference?.stepKey === selectedDelivery.stepKey} className="rounded-lg bg-primary/10 px-3 py-2 text-sm text-primary disabled:opacity-50 aria-pressed:bg-primary aria-pressed:text-primary-foreground" onClick={() => { edit({ subject, text: composer.text, deliveryReference: selectedDelivery, deliveryReviewDecision: choice.value }); focusReplyComposer() }}>{choice.label}</button>)}</div>
        </div>}
        <OwnerDeliveryAudit decisionCharge={decisionCharge} report={deliveryAudit(projectId, selectedDelivery, deliveryMessages, usage.commands)}
          historyLoading={history.loading} onLoadHistory={editor.view?.olderMessagesAvailable && !history.view ? loadHistory : undefined} />
        <OwnerDeliveredArtifact item={selectedArtifact} validation={validationFor(selectedDelivery)} feedbackCapacity={4000 - composer.text.length} feedbackDisabled={composer.sending || Boolean(composer.pending) || !editor.view?.manager} onRequestChanges={canReviewSelected ? (excerpt, intent) => { const text = excerpt ? `${composer.text}${composer.text.trim() ? '\n\n' : ''}${intent === 'question' ? '针对这段内容提问' : '针对这段内容提出修改'}：\n“${excerpt}”\n` : composer.text; if (text.length > 4000) return; edit({ subject, text, deliveryReference: selectedDelivery, deliveryReviewDecision: null }); focusReplyComposer() } : undefined} />
      </section>}
      {selectedDelivery && !selectedArtifact && <p role="alert" className="text-sm text-destructive">所选成果版本已无法核对，请重新选择。</p>}
  </>
  return <div className="space-y-5" aria-label="项目Owner持续对话">
    {editor.loading && <p role="status" className="text-sm text-muted-foreground">正在读取 Owner 对话…</p>}
    {editor.error && <div className="space-y-2"><p role="alert" className="text-sm text-destructive">Owner对话读取失败：{editor.error}</p><button type="button" className="text-xs text-primary underline" disabled={editor.loading} onClick={() => void load(projectId)}>重新读取 Owner 对话</button></div>}
    {!showProjectDetails && !editor.view?.manager && delegation.view?.state === 'none' && !plan.snapshot && <p role="status" className="rounded-xl bg-primary/5 px-4 py-3 text-sm leading-6">确认项目模型预算与有效期后，Owner 会开始整理方案。</p>}
    <div className={cn('grid min-w-0 items-start', !showProjectDetails && (discussionOpen ? 'xl:grid-cols-[minmax(0,1fr)_minmax(20rem,24rem)]' : 'xl:grid-cols-[minmax(0,1fr)_auto]'))}><section className={cn('min-w-0', !showProjectDetails && 'xl:pr-5')} aria-label="Owner当前工作台"><div ref={workbenchRef} hidden={showProjectDetails} className="space-y-4">
      <section className="overflow-hidden rounded-2xl bg-primary/5 ring-1 ring-border/60" aria-label="Owner当前状态">
        <div className="px-4 py-4 sm:px-6 sm:py-5">
          <div role="status" className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1"><h3 className="text-xl font-semibold tracking-tight sm:text-2xl">{currentStatus.title}</h3>
            {updatedAt > 0 && <time className="text-xs text-muted-foreground" dateTime={new Date(updatedAt).toISOString()}>更新于 {formatMessageTime(updatedAt)}</time>}
            {currentStatus.detail && <p className="line-clamp-2 basis-full break-words text-sm leading-5 text-muted-foreground">{currentStatus.detail}</p>}</div>
          {currentStatus.action && <button type="button" className="mt-2 text-sm font-medium text-primary underline underline-offset-4" onClick={() => revealOwnerHistoryTarget(currentStatus.target ?? 'owner-project-decisions')}>{currentStatus.action}</button>}
        </div>
        {waitingForFile && <p className="break-words border-t border-border/60 px-4 py-3 text-sm sm:px-6">等待工作区文件 {waitingForFile.path}。到达后 Owner 会按现有授权继续。</p>}
        {nextFollowUp && <div id={`owner-followup-${nextFollowUp.id}`} tabIndex={-1} className="flex flex-wrap items-start justify-between gap-2 border-t border-border/60 px-4 py-3 text-sm sm:px-6">
          <div className="min-w-0 space-y-1">
            <p className="font-medium">{nextFollowUp.waitsForExecution ? '最晚核对时间' : '下一次跟进'} <time dateTime={new Date(nextFollowUp.dueAt).toISOString()}>{formatMessageTime(nextFollowUp.dueAt)}</time></p>
            <p className="break-words text-muted-foreground">{nextFollowUp.check}</p>
            {nextFollowUp.filePath && <p className="break-all text-xs text-muted-foreground">等待文件 {nextFollowUp.filePath} · 收到后在原授权内续跑</p>}
            {nextFollowUp.state === 'scheduled' && nextFollowUp.waitsForExecution && <p className="text-xs text-muted-foreground">运行返回结果后提前核对</p>}
            {nextFollowUp.state === 'queued' && <p className="text-xs text-muted-foreground">{nextFollowUp.wake?.reason === 'execution_terminal' ? '运行已结束，等待 Owner 核对' : '已到期，等待 Owner 核对'}</p>}
            {editor.view?.manager?.status === 'paused' && <p className="text-xs text-muted-foreground">恢复 Owner 后检查这条跟进。</p>}
            {followUpStatus.error && <p role="alert" className="text-xs text-destructive">{followUpStatus.error}</p>}
          </div>
          <div className="flex gap-3">
            {nextFollowUp.state === 'scheduled' && <button type="button" className="text-xs text-primary underline" onClick={() => setFollowUpEditor({ current: nextFollowUp })}>修改跟进</button>}
            <button type="button" className="text-xs text-primary underline" disabled={followUpStatus.busy} onClick={() => void cancelFollowUp()}>取消跟进</button>
          </div>
        </div>}
        <dl className="grid grid-cols-2 gap-px border-t border-border/60 bg-border/50 sm:grid-cols-3">
          <div className="bg-card px-4 py-3 sm:px-6"><dt className="text-xs text-muted-foreground">已交付版本</dt><dd className="mt-1 text-2xl font-semibold tabular-nums">{editor.error || !editor.view ? '—' : deliveryItems.length}</dd></div>
          <div className="bg-card px-4 py-3 sm:px-6"><dt className="text-xs text-muted-foreground">需要你处理</dt><dd className={cn('mt-1 text-2xl font-semibold', needsAttention && 'text-primary')}>{editor.error || !editor.view ? '—' : needsAttention ? '待处理' : '暂无'}</dd></div>
          <div className="col-span-2 bg-card px-4 py-3 sm:col-span-1 sm:px-6"><dt className="text-xs text-muted-foreground">预算占用</dt><dd className="mt-1 flex flex-wrap items-baseline gap-x-1.5 text-2xl font-semibold tabular-nums">{budgetLabel}{budget && <span className="text-xs font-normal text-muted-foreground">/ {dollars.format(budget.maxCostMicros / 1_000_000)}</span>}</dd></div>
        </dl>
      </section>
      {counterSupplementNotice && <p role="status" className="rounded-xl bg-muted/40 p-3 text-sm">{counterSupplementNotice}</p>}
      {editor.view?.manager && !nextFollowUp && !followUpEditor && <button type="button" className="text-sm text-primary underline" onClick={() => setFollowUpEditor({})}>安排持续跟进</button>}
      {followUpEditor && <OwnerFollowUpEditor projectId={projectId} taskId={taskId} original={followUpEditor.original} current={followUpEditor.current}
        preferredTime={editor.view?.preferredFollowUpTime} onClose={() => setFollowUpEditor(null)} onSaved={() => {
          if (followUpEditor.original && composer.text === followUpEditor.original) edit({ subject, text: '' })
          setFollowUpEditor(null)
          void load(subject)
        }} />}
      <SegmentedControl label="Owner 工作台视图" options={OWNER_PANES} value={activePane} onChange={setPane} />
      {noticeTarget?.kind === 'message' && noticeState.error && <p role="alert" className="text-sm text-destructive">{noticeState.error}</p>}
      {noticeTarget?.kind === 'question' && editor.view?.questions.filter(question => question.id === noticeTarget.id && question.state !== 'open').map(question =>
        <section key={question.id} id={`owner-question-${question.id}`} tabIndex={-1} aria-label="历史问题" className="space-y-1 rounded-xl bg-muted/40 p-3 text-sm">
          <p className="font-medium">{question.state === 'answered' ? '这个问题已答复' : '这个问题的原条件已变化'}</p>
          <p>{question.reason}</p>
          <ul className="list-disc pl-5">{question.questions.map(item => <li key={item.key}>{item.question}</li>)}</ul>
        </section>)}
      {noticeTarget?.kind === 'message' && noticeState.message && noticeState.message.delivery?.items.length !== 1 && <section id="owner-notification-source" tabIndex={-1} aria-label="通知原文" className="space-y-2 rounded-xl bg-card p-3 ring-1 ring-border/60">
        <h3 className="text-sm font-semibold">通知原文 · {new Date(noticeState.message.createdAt).toLocaleString('zh-CN')}</h3>
        <p className="text-xs text-muted-foreground">以下是通知发出时的记录，当前处理状态请查看项目顶部。</p>
        <p className="text-sm font-medium">{decisionNavigation?.decision?.title}</p>
        <p className="whitespace-pre-wrap break-words text-sm">{noticeState.message.content}</p>
        {noticeState.message.delivery?.items.map(item => <button className="block text-sm text-primary hover:underline" type="button" key={item.stepKey}
          onClick={() => selectDelivery({ messageId: noticeState.message!.id, stepKey: item.stepKey, artifactHash: item.artifactHash })}>{item.title}</button>)}
      </section>}
      <section aria-label="Owner 交付" data-owner-pane="deliveries" hidden={activePane !== 'deliveries'} className="space-y-4">
        {!showProjectDetails && activePane === 'deliveries' && <>
          <OwnerDeliveryCatalog {...catalogProps} compact={!history.view} onSelect={selectDelivery} onShowAll={onShowDeliveries} />
          {editor.view?.olderMessagesAvailable && !history.view && <button type="button" className="text-xs text-primary underline disabled:opacity-50" disabled={history.loading} onClick={loadHistory}>
            {history.loading ? '正在读取历史交付…' : history.error ? '历史交付读取失败，重试' : '加载历史交付'}
          </button>}
        </>}
        {!showProjectDetails && artifactWorkspace}
      </section>
      <div data-owner-pane="decisions" hidden={activePane !== 'decisions'} className="space-y-4">
      {needsDecision ? <section className="min-w-0 space-y-4 rounded-xl bg-card p-4 shadow-sm ring-1 ring-border/40 sm:p-5" id="owner-project-decisions" tabIndex={-1} aria-label="需要你决定">
          <h4 className="text-base font-semibold">需要你决定</h4>
          {acceptanceSchedule && pendingDeliveredItem && pendingDeliveredReference && <OwnerDeliveredDecisionCard subject={subject} item={pendingDeliveredItem} reference={pendingDeliveredReference} acceptanceBlocker={acceptanceBlocker}
            browserRefresh={<OwnerDeliveryBrowserRefresh key={`${pendingDeliveredReference.messageId}:${pendingDeliveredReference.stepKey}`} subject={subject}
              record={validationFor(pendingDeliveredReference)} onChanged={() => load(projectId)} />} onOpen={() => selectDelivery(pendingDeliveredReference)} />}
          {Boolean(budgetCheckpoint || sourcePrompt || toolPrompt) && <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-amber-500/10 p-3 text-sm">
            <p>查看 Owner 的最新说明后，可以直接在对话里回复。</p>
            <button type="button" className="rounded-lg bg-primary px-3 py-2 text-sm text-primary-foreground" onClick={prepareDecisionReply}>{budgetCheckpoint ? '回复预算决定' : sourcePrompt ? '补充原文' : '回复 Owner'}</button>
          </div>}
          {currentSchedule?.endpointApproval && <OwnerEndpointApprovalCard key={currentSchedule.endpointApproval.validationId} subject={subject} approval={currentSchedule.endpointApproval} onChanged={() => { void refreshCommandProgress(subject) }} />}
          {waitingOnSchedule && !currentSchedule.endpointApproval && <div className="rounded-lg bg-amber-500/10 p-3 text-sm">
            <p>{ownerFacingMessage(currentSchedule.reason || '当前工作需要先核对前置条件。')}</p>
            <button type="button" className="mt-2 text-primary underline" onClick={focusReplyComposer}>回复 Owner</button>
          </div>}
          {originalGoalBlock && <div className="rounded-lg bg-amber-500/10 p-3 text-sm"><p>{originalGoalBlock.content}</p><button type="button" className="mt-2 text-primary underline" onClick={focusReplyComposer}>回复 Owner 补齐交付</button></div>}
          {acceptanceSchedule && <OwnerAcceptanceCard projectId={projectId} schedule={acceptanceSchedule} commands={usage.commands} onChanged={() => { void refreshCommandProgress(subject) }} feedbackDisabled={composer.sending || Boolean(composer.pending || composer.deliveryReference || composer.deliveryReviewDecision) || !editor.view?.manager} feedbackCapacity={Math.max(0, 3700 - composer.text.length)} onDiscuss={(delivery, excerpt, intent) => { const context = `交付「${delivery.title}」版本 ${delivery.version}（记录 ${delivery.id}）${excerpt ? `，${intent === 'question' ? '想询问' : '希望修改'}：\n“${excerpt}”` : '：'}\n`; const text = `${composer.text}${composer.text.trim() ? '\n\n' : ''}${context}`; if (text.length > 4000) return; edit({ subject, text }); focusReplyComposer() }} />}
          {acceptanceSchedule && (composer.deliveryReference || composer.deliveryReviewDecision) && <p className="text-xs text-muted-foreground">对话草稿已关联另一成果。请先发送或取消该关联，再对这个交付点选反馈。</p>}
          {escalatedReviews.map(round => <div key={round.id} className="space-y-2 rounded-lg bg-amber-500/10 p-3 text-sm" aria-label="质量决定需协商"><p className="font-medium">{round.title} · 需要你决定</p><p className="whitespace-pre-wrap break-words">{round.steps.find(step => step.label === 'Owner 决定')?.detail ?? '请与 Owner 协商未解决的质量事项。'}</p><button type="button" className="text-primary underline" onClick={focusReplyComposer}>回复 Owner</button>{reviewRecoveryControl(round)}</div>)}
          {waitingForDecision && <div className="flex flex-wrap items-center gap-3 rounded-lg bg-amber-500/10 p-3 text-sm">
            <p>{decisionLabel}</p>
            {waitingMessage?.kind === 'clarification' && !hasOpenQuestions && <button type="button" className="text-primary underline underline-offset-4" onClick={focusReplyComposer}>回复 Owner</button>}
            {planDetails && planDetailsId && waitingMessage && ['plan_proposal', 'planning_confirmation', 'execution_arranged'].includes(waitingMessage.kind)
              && <button type="button" onClick={() => revealOwnerHistoryTarget(planDetailsId)} className="text-primary underline underline-offset-4">查看方案与确认项</button>}
            {waitingMessage?.kind === 'configuration_required' && children && <button type="button" onClick={() => revealOwnerHistoryTarget(settingsId)} className="text-primary underline underline-offset-4">查看项目配置</button>}
          </div>}
          {interruptedReviews.map(round => <div key={round.id} className="space-y-2 rounded-lg bg-amber-500/10 p-3 text-sm" aria-label="恢复独立评审"><p className="font-medium">{round.title} · 可以重新评审原文件</p>{reviewRecoveryControl(round)}</div>)}
          {executionAttention && <OwnerExecutionBlockerNotice
            key={executionAttention.recheckExecutionId}
            attention={executionAttention}
            subject={subject}
            onOpenEvidence={() => revealOwnerHistoryTarget('owner-project-progress')}
            onWorkspaceCleared={() => {
              void load(projectId)
              void refreshCommandProgress(subject)
            }}
          />}
          {authorizationDecision && children && <div id={settingsId} tabIndex={-1} className="space-y-2"><p className="text-sm font-medium">{delegation.view?.state === 'none' ? '确认项目预算与管理范围' : '项目管理授权需要核对'}</p>{children}</div>}
          {pendingAction && <section aria-label="员工动作需要你逐次审批" className="space-y-3 rounded-xl bg-amber-500/10 p-3">
            <p className="text-sm leading-6">员工执行已暂停，等待你核对下面的准确操作。Owner不能代签；在对话中讨论不等于批准。一次确认仅适用于本次参数，不扩大预算或范围。</p>
            <PermissionBanner key={pendingAction.requestId} sessionId={pendingAction.sessionId} keyboardShortcuts={false} />
          </section>}
          {latestWorkspaceProposal && <div className="rounded-xl bg-amber-500/10 p-3 text-sm" aria-label="待查看团队工作区建议">
            <p>Owner 建议将“{latestWorkspaceProposal.teamWorkspaceProposal?.workspaceName}”纳入项目资料范围。</p>
            <button type="button" className="mt-2 text-primary underline underline-offset-4" onClick={() => revealDiscussionTarget(`owner-workspace-proposal-${latestWorkspaceProposal.id}`)}>查看范围与确认选项</button>
          </div>}
          {needsArrangementRetry && <section className="space-y-2 rounded-xl bg-amber-500/10 p-3 text-sm" aria-label="团队安排需要重新核对">
            <p>{staleAssignment ? '项目资料或团队范围已经变化，旧安排不能继续使用。' : '人员安排需要重新核对。'}可以让 Owner 按当前已确认方案重新安排。</p>
            {delegation.view?.state !== 'active' && <p>请先重新核对项目管理授权，再重新安排。</p>}
            <button type="button" className="rounded-lg bg-primary px-3 py-2 text-primary-foreground disabled:opacity-50" disabled={delegation.view?.state !== 'active' || retakeStatus === 'sending' || retakeRequested} onClick={() => { setRetakeStatus('sending'); void retakeAssignment(subject).then(result => { setRetakeStatus(result.message); setRetakeRequested(result.ok) }) }}>{retakeStatus === 'sending' ? '正在重新安排…' : '按当前方案重新安排'}</button>
            {retakeStatus && retakeStatus !== 'sending' && <p role="status">{retakeStatus}</p>}
          </section>}
          <OwnerConversationChanges projectId={projectId} taskId={taskId} />
          <OwnerManagementQuestions projectId={projectId} taskId={taskId} authorizationState={delegation.view?.state} goalRevision={currentGoal.snapshot?.revision} onReprepare={currentGoal.dirty || currentGoal.saving ? undefined : () => void reprepareGoal(subject, undefined, true)} embedded />
        </section> : !proposedPlan && <p className="rounded-xl bg-muted/40 p-4 text-sm text-muted-foreground">暂无需要你决定的事项。</p>}
      {proposedPlan}
      </div>
      <div data-owner-pane="progress" hidden={activePane !== 'progress'} className="space-y-4">
      <details key={`${projectId}:${taskId ?? ''}`} className="min-w-0 rounded-xl bg-muted/30 p-4">
        <summary className="cursor-pointer text-sm font-semibold">项目详情</summary>
        <div className="mt-3 space-y-3">
        <details className="min-w-0 rounded-xl bg-background/70 p-3" id="owner-project-risks" tabIndex={-1} aria-label="项目风险">
          <summary className="cursor-pointer text-sm font-semibold">风险与关注事项</summary>
          {evidenceBlocker && evidenceRisk && <div className="mt-3 rounded-xl bg-amber-500/10 p-3 text-sm" role="alert"><p className="font-medium">成果验证证据需要核对</p><p className="mt-1">{evidenceBlocker}</p><button type="button" className="mt-2 text-primary underline" onClick={() => selectDelivery(evidenceRisk.reference)}>查看成果和证据</button></div>}
          {planRisks.length > 0 && <details className="mt-2 text-sm"><summary className="cursor-pointer">方案风险</summary><ul className="mt-2 list-disc space-y-1 pl-5 [overflow-wrap:anywhere]">{planRisks.map((risk, index) => <li key={index}>{risk}</li>)}</ul></details>}
          {blockedReviews.map(round => <div key={round.id} className="mt-3 rounded-xl bg-amber-500/10 p-3 text-sm" aria-label="质量阻断"><p className="font-medium">{round.title} · 质量决定被阻断</p><p className="mt-1 whitespace-pre-wrap break-words">{round.steps.find(step => step.label === 'Owner 决定')?.detail ?? '请核对当前质量决定和恢复条件。'}</p>{reviewRecoveryControl(round)}</div>)}
          {delegation.view?.state === 'attention' && !authorizationDecision && children && <button type="button" onClick={() => revealOwnerHistoryTarget(settingsId)} className="mt-2 block text-sm text-primary underline underline-offset-4">上次请求待核对，查看请求记录</button>}
          {priorAttention && <p className="mt-2 text-xs text-muted-foreground">此前 Owner 曾提出关注事项；后续进展是否解决该事项，请查看 <button type="button" className="text-primary underline" onClick={() => revealDiscussionTarget(`owner-message-${priorAttention.id}`)}>历史记录</button>核对。</p>}
          {latestAttention && <section className="mt-3 space-y-2 rounded-lg bg-amber-500/10 px-3 py-2" role="alert" aria-label="Owner最新处理结果">
            <div className="flex flex-wrap items-center justify-between gap-2"><h4 className="font-semibold">Owner 最新处理结果</h4><time className="text-xs text-muted-foreground">{new Date(latestAttention.createdAt).toLocaleString('zh-CN')}</time></div>
            <p className="whitespace-pre-wrap break-words text-sm leading-6">{ownerFacingMessage(latestAttention.content)}</p>
            <div className="flex flex-wrap items-center gap-3">
              <button type="button" className="text-xs text-primary underline underline-offset-4" onClick={() => revealDiscussionTarget(`owner-message-${latestAttention.id}`)}>查看 Owner 历史记录</button>
            </div>
          </section>}
        </details>
        <details onToggle={event => { if (event.currentTarget.open) loadHistory() }} className="min-w-0 rounded-xl bg-background/70 p-3" aria-label="项目进展" id={progress ? undefined : 'owner-project-progress'} tabIndex={-1}>
          <summary className="cursor-pointer text-sm font-semibold">项目进展</summary>
          {(assignmentTrace || ownerProcessing) && <div className="mt-3 rounded-xl bg-primary/5 px-4 py-3 text-sm" role="status" aria-label="Owner组织进度">
          <div className="flex items-center gap-2">
            {ownerProcessing && <span className="sidebar-breathe-dot sidebar-breathe-running size-2 flex-shrink-0 bg-current text-blue-500" aria-label="Owner正在处理" />}
            <p>{processingDetail ?? (assignmentTrace ? ownerTraceStatus(assignmentTrace) : '正在处理对话消息')}</p>
          </div>
          {assignmentActive && !waitingForUser && <p className="mt-1 text-xs text-muted-foreground">{elapsedLabel(clock - assignmentTrace.createdAt)}；这类安排没有可靠的固定预计时长。{clock - assignmentTrace.createdAt >= ORGANIZATION_STALL_HINT_MS ? '暂时还没有新进展；Owner会继续检查处理状态，你不必重复发送。收到结果或需要你决定的事项时，我会在这里更新。' : ''}</p>}
          </div>}
          {progress && <details id="owner-project-progress" key={projectId} tabIndex={-1} className="mt-3 rounded-xl bg-muted/40 p-4">
            <summary className="cursor-pointer text-sm font-medium">员工进展与运行记录</summary>
            {progress(focusReplyComposer)}
          </details>}
          {history.loading && <p role="status" className="text-xs text-muted-foreground">正在读取历史…</p>}
          {history.error && <button type="button" className="text-xs text-primary underline" onClick={loadHistory}>历史读取失败，重试</button>}
          {history.view?.runHistory && <OwnerRunHistory projectId={projectId} report={history.view.runHistory} messages={history.view.messages} />}
          <OwnerReworkReviewPanel reports={reworkReports} />
          <OwnerReworkReplayPanel projectId={projectId} taskId={taskId} observations={reworkReports} historical={history.view?.historicalPolicyReplay ?? editor.view?.historicalPolicyReplay} />
          {(reviewHistory.length > 0 || savedGoal) && <details data-owner-review-history className="mt-3 rounded-xl bg-muted/40 p-4">
            <summary className="cursor-pointer text-sm font-medium">查看进展与决策依据</summary>
            <label className="mt-2 block text-xs">查找已加载的目标、方案和决定
              <input className="mt-1 w-full rounded border bg-background px-2 py-1" type="search" value={decisionQuery}
                onFocus={() => { if (!plan.historyLoaded && !plan.historyLoading) void loadPlanHistory(subject) }}
                onChange={event => setDecisionQuery(event.target.value)} />
            </label>
            {decisionQuery.trim() && <div className="mt-2 space-y-1 text-xs">
              {plan.historyLoading && <p role="status">正在加载方案历史…</p>}
              {plan.historyError && <p>方案历史暂不可用。</p>}
              {!decisions.length && !planHits.length && !plan.historyLoading && <p>已加载的记录中没有匹配项。</p>}
              {planHits.map(hit => <div key={hit.title} className="rounded border p-2">
                {hit.title} · {hit.status} · {new Date(hit.at).toLocaleString()}
                <p className="whitespace-pre-wrap break-words">{hit.text}</p>
              </div>)}
              {decisions.map(item => <button key={item.id} type="button" className="block w-full rounded border p-2 text-left"
                onClick={() => document.getElementById(ownerReviewRoundAnchor(item.id))?.focus()}>
                {item.title} · {new Date(item.at).toLocaleString()} · {item.newer ? '已有后续轮次' : '所载历史中的最近轮次'}
                <span className="block whitespace-pre-wrap break-words">{item.reason}</span>
              </button>)}
            </div>}
            {reviewHistory.map(round => <section key={round.id} id={ownerReviewRoundAnchor(round.id)} tabIndex={-1} className="mt-3 rounded-lg bg-background/70 p-3">
              <h4 className="text-sm font-medium">{round.title}{round.reworkOrdinal > 0 ? ` · 返工第 ${round.reworkOrdinal} 轮` : ''}</h4>
              <ol className="mt-2 space-y-2 text-sm">
                {round.steps.map(step => <li key={step.label}><div className="flex flex-wrap items-center gap-x-2"><span className="font-medium">{step.label}</span>{step.at !== undefined && <time className="text-xs text-muted-foreground" dateTime={new Date(step.at).toISOString()}>{new Date(step.at).toLocaleString('zh-CN')}</time>}</div><p className="whitespace-pre-wrap break-words text-muted-foreground">{step.detail}</p></li>)}
              </ol>
              {round.audit && <OwnerRunAudit audit={round.audit} />}
            </section>)}
          </details>}
        </details>
        {currentFocus && <details className="min-w-0 rounded-xl bg-muted/30 p-3"><summary className="cursor-pointer text-sm font-semibold">目标与方案</summary><div className="mt-3 space-y-3">{currentFocus}</div></details>}
        <details className="min-w-0 rounded-xl bg-muted/30 p-3" aria-label="资源消耗">
          <summary className="cursor-pointer text-sm font-semibold">资源消耗</summary>
          {delegation.view?.delegation ? <dl className="mt-2 grid grid-cols-2 gap-3 text-sm tabular-nums">
            <div><dt className="text-xs text-muted-foreground">项目模型预算上限</dt><dd>{dollars.format(delegation.view.delegation.maxCostMicros / 1_000_000)}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Owner 请求次数</dt><dd>{delegation.view.usedRequests}</dd></div>
            <div><dt className="text-xs text-muted-foreground">项目预算占用</dt><dd>{dollars.format(delegation.view.reservedCostMicros / 1_000_000)}</dd></div>
            {ownerBudget && <div><dt className="text-xs text-muted-foreground">Owner 已结算 / 用量上界 / 保留占额</dt><dd>{dollars.format(ownerBudget.settledMicros / 1_000_000)} / {dollars.format((ownerBudget.ratedUsageMicros ?? 0) / 1_000_000)} / {dollars.format(ownerBudget.inFlightMicros / 1_000_000)}</dd></div>}
            {teamUsage && <div><dt className="text-xs text-muted-foreground">执行已记账 / 预留</dt><dd>{dollars.format(teamUsage.committedCostMicros / 1_000_000)} / {dollars.format(teamUsage.reservedCostMicros / 1_000_000)}</dd></div>}
          </dl> : <p className="mt-2 text-sm text-muted-foreground">{delegation.view ? '尚未确认项目模型预算。' : '暂无预算数据。'}</p>}
          <p className="mt-2 text-xs text-muted-foreground">预算占用含预留，实际费用以服务商账单为准。{workspaceName && `资料工作区：${workspaceName}。`}</p>
        </details>
        {planDetails && plan.snapshot?.state !== 'proposed' && <details className="min-w-0 rounded-xl bg-muted/30 p-3"><summary className="cursor-pointer text-sm font-semibold">方案与执行授权</summary>{planDetails}</details>}
        {children && !authorizationDecision && !setupNeedsAttention && <details id={settingsId} tabIndex={-1} className="min-w-0 rounded-xl bg-muted/30 p-3"><summary className="cursor-pointer text-sm font-semibold">Owner 配置</summary><div className="mt-3 space-y-3">{children}</div></details>}
        {!needsDecision && <>
          <OwnerConversationChanges projectId={projectId} taskId={taskId} />
          <OwnerManagementQuestions projectId={projectId} taskId={taskId} authorizationState={delegation.view?.state} goalRevision={currentGoal.snapshot?.revision} onReprepare={currentGoal.dirty || currentGoal.saving ? undefined : () => void reprepareGoal(subject, undefined, true)} embedded />
        </>}
        </div>
      </details>
      {children && !authorizationDecision && setupNeedsAttention && <div id={settingsId} tabIndex={-1} className="space-y-3">{children}</div>}
      </div>
      </div>{showProjectDetails && projectDetailsKind === 'chain' && <>
        <OwnerDeliveryCatalog {...catalogProps} onSelect={selectDelivery} />
        <div className="mt-4">{artifactWorkspace}</div>
        {acceptanceSchedule && canReviewDeliveries && <button type="button" className="mt-3 text-sm font-medium text-primary underline" onClick={() => { setPane('decisions'); onShowOwner?.(); requestAnimationFrame(() => revealOwnerHistoryTarget('owner-project-decisions')) }}>{acceptanceTarget ? `待验收 · ${acceptanceTarget.title}` : '查看待验收成果'}</button>}
      </>}<div ref={onProjectDetailsHost} hidden={!showProjectDetails} />
    </section>
    <aside hidden={showProjectDetails || !wideScreen && !discussionOpen} onKeyDown={event => { if (!wideScreen && event.key === 'Escape') closeDiscussion() }} className={cn('fixed inset-x-0 bottom-0 top-[12vh] z-40 flex min-w-0 flex-col overflow-hidden rounded-t-2xl bg-background shadow-2xl sm:left-auto sm:w-[min(26rem,100vw)] xl:sticky xl:top-4 xl:z-auto xl:w-auto xl:rounded-none xl:border-l xl:border-border/40 xl:bg-muted/20 xl:shadow-none', discussionOpen && 'xl:h-[max(22rem,calc(100vh-15rem))]', (showProjectDetails || !wideScreen && !discussionOpen) && '!hidden')} aria-label="与项目Owner讨论"><div className="flex items-center justify-between gap-2 px-4 py-3"><h3 className="text-sm font-semibold">与项目 Owner 讨论</h3><button ref={discussionCloseRef} type="button" className="rounded-lg px-2 py-1 text-xs text-primary hover:bg-muted" aria-expanded={discussionOpen} onClick={() => discussionOpen ? closeDiscussion() : openDiscussion()}>{discussionOpen ? '收起讨论' : '展开讨论'}</button></div><div hidden={!discussionOpen} className={discussionOpen ? 'flex min-h-0 flex-1 flex-col' : undefined}><section className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 sm:p-5" aria-label="项目历史与事实">
      {(plan.historyError || grant.historyError || dispatchEvents.error) && <div role="alert" className="rounded-lg bg-destructive/10 p-3 text-xs">方案、授权或派工历史读取失败，讨论中可能缺少记录。<button type="button" className="ml-2 text-primary underline" onClick={() => { if (plan.historyError) void loadPlanHistory(subject); if (grant.historyError) void loadGrantHistory(subject); if (dispatchEvents.error) void loadDispatchEvents(subject) }}>重新读取</button></div>}
      <OwnerDesignHistory messages={messages} onSelect={(messageId, stepKey, artifactHash) => selectDelivery({ messageId, stepKey, artifactHash })} />
      {acceptanceHistoryError && <p role="alert" className="text-xs text-destructive">业务验收记录读取失败，当前对话可能不完整。</p>}
      {acceptanceHistory.length > 0 && <section aria-label="业务验收记录" className="space-y-2">{acceptanceHistory.map(event => <article key={event.id} className="rounded-xl bg-primary/5 p-3 text-sm"><p className="font-medium">{event.actor === 'local-user' ? '你' : event.actor} {event.action === 'accept' ? '验收通过' : '要求修改'} · 版本 {event.version}</p><p className="mt-1 whitespace-pre-wrap break-words">{event.comment}</p><p className="mt-1 text-xs text-muted-foreground">{new Date(event.at).toLocaleString('zh-CN')} · 项目交付记录</p></article>)}</section>}
      {(timeline.length > 0 || editor.view?.olderMessagesAvailable) && <div className="space-y-3" role="log" aria-label="Owner历史对话" aria-live="polite" aria-relevant="additions">
        {(olderEntries.length > 0 || editor.view?.olderMessagesAvailable) && <details onToggle={event => { if (event.currentTarget.open) loadHistory() }} key={JSON.stringify([projectId, taskId])} data-owner-earlier-messages className="rounded-xl bg-background/70 p-3">
          <summary className="cursor-pointer text-sm font-medium">展开更早的对话{history.view || !editor.view?.olderMessagesAvailable ? ` · ${olderEntries.length} 条` : ''}</summary>
          {history.loading && <p role="status" className="text-xs text-muted-foreground">正在读取历史…</p>}
          {history.error && <button type="button" className="text-xs text-primary underline" onClick={loadHistory}>历史读取失败，重试</button>}
          <div className="mt-3 space-y-3">{olderEntries.map(renderTimelineEntry)}</div>
        </details>}
        <div className="space-y-3" aria-label="最新一轮对话">{latestEntries.map(renderTimelineEntry)}</div>
      </div>}
      {showOwnerWorking && <div role="status" aria-label="Owner正在回复" className="mr-6 flex max-w-3xl items-start gap-2 rounded-2xl rounded-tl-sm bg-muted/60 px-4 py-3 text-sm"><StreamingIndicator className="mt-1" /><div><p>Owner 正在处理你的消息…</p><div className="text-xs text-muted-foreground">{activeTraces.map(([phase, trace]) => <p key={phase}>{ownerTraceStatus(trace)}</p>)}</div></div></div>}
      {(editor.view?.manager || messages.some(message => message.kind === 'delivery' && message.delivery)) && <details className="rounded-xl bg-background/70 p-3"><summary className="cursor-pointer text-xs font-medium text-muted-foreground">设计任务草稿与交付记录</summary><div className="mt-3 space-y-3">{editor.view?.manager && <OwnerDesignBrief key={JSON.stringify([projectId, taskId ?? null])} projectId={projectId} disabled={composer.sending || Boolean(composer.pending)} onAdd={text => {
        const next = composer.text.trim() ? `${composer.text}\n\n${text}` : text
        if (next.length > 4000) return false
        edit({ subject, text: next }); focusReplyComposer(); return true
      }} />}
      {(deliveryItems.length > 0 || editor.view?.olderMessagesAvailable) && <details onToggle={event => { if (event.currentTarget.open) loadHistory() }} className="rounded-xl bg-background/70 p-3" aria-label="交付成果记录">
        <summary className="cursor-pointer text-sm font-medium">查看交付成果与评审</summary>
        <div className="mt-3 space-y-3 text-sm">{deliveryMessages.filter(message => message.kind === 'delivery' && message.delivery).map(message => <section key={message.id} className="rounded-lg bg-muted/40 p-3"><p className="font-medium">Owner 质量检查后的交付 · 方案 v{message.delivery?.planVersion}</p><p className="mt-1 text-xs text-muted-foreground">{message.delivery?.items.map(item => item.title).join('、')}。Owner 质量检查不等于人类业务认可或发布批准。</p><button type="button" className="mt-2 text-xs text-primary underline" onClick={() => revealOwnerHistoryTarget(`owner-message-${message.id}`)}>查看准确成果与评审</button></section>)}</div>
      </details>}</div></details>}
    </section>
    {editor.view?.manager && <form className="sticky bottom-0 z-10 px-2.5 pb-2.5 md:px-[18px] md:pb-[18px]" aria-label="向Owner发送消息" onSubmit={event => { event.preventDefault(); if (canSendMessage) submitDiscussion() }}
      onDragOver={event => { if (event.dataTransfer.types.includes('Files')) event.preventDefault() }}
      onDrop={event => { if (!event.dataTransfer.files.length) return; event.preventDefault(); if (!composer.sending && !composer.pending) void attachmentInput.add(Array.from(event.dataTransfer.files)) }}>
      <div className="rounded-[10px] border border-solid border-border/80 bg-muted/30 backdrop-blur-sm transition-all duration-200 focus-within:border-ring focus-within:bg-muted/50" data-input-mode="chat">
        {composer.fileInputs?.length ? <OwnerDraftFiles files={composer.fileInputs} disabled={composer.sending || Boolean(composer.pending)} onRemove={attachmentInput.remove} /> : null}
        <RichTextInput ariaLabel="给项目 Owner 的消息" autoFocus={false} value={composer.text} onChange={text => edit({ subject, text: text.slice(0, 4000) })} onSubmit={() => { if (canSendMessage) submitDiscussion() }} placeholder={workspacePath ? '给 Owner 发消息，输入 @ 引用工作区文件…' : '给 Owner 发消息，或拖入文件…'} disabled={composer.sending || Boolean(composer.pending)} sendWithCmdEnter={sendWithCmdEnter}
          enableMentions fileMentionsOnly workspacePath={workspacePath} onPasteFiles={files => { void attachmentInput.add(files) }} />
        {composerBlocker && !composer.pending && <p role="alert" className="px-[15px] pb-2 text-xs text-destructive">{composerBlocker}可取消认可选择或先核对证据。</p>}
        {composer.deliveryReference && <div className={`flex items-center gap-2 px-[15px] pb-2 text-xs ${referencedDelivery ? 'text-muted-foreground' : 'text-destructive'}`}><p role={referencedDelivery ? 'status' : 'alert'}>{referencedDelivery ? `本条意见将关联已交付成果《${referencedDelivery.title}》及其准确版本。${composer.deliveryReviewDecision ? composer.deliveryReviewDecision === 'accepted' ? ' 审阅决定：认可。' : ' 审阅决定：需要修改。' : ''}` : '关联成果版本已无法核对；这条消息不会发送，请从当前交付卡重新选择成果。'}</p><button type="button" className="shrink-0 text-primary underline disabled:opacity-50" disabled={composer.sending || Boolean(composer.pending)} onClick={() => edit({ subject, text: composer.text, deliveryReference: null })}>取消关联</button></div>}
        {composer.error && <p role="alert" className="px-[15px] pb-2 text-sm text-destructive">{composer.error}。原消息已保留。</p>}
        <div className="flex items-center justify-between gap-3 border-t border-border/40 px-2.5 py-2">
          <AttachmentMenu disabled={attachmentInput.busy || composer.sending || Boolean(composer.pending)} onAttachFile={() => { void attachmentInput.pick() }} />
          <p role={delegation.view?.state === 'stale' ? 'alert' : undefined} className="min-w-0 flex-1 text-xs leading-5 text-muted-foreground">{editor.view.manager.status === 'paused' ? '管理已暂停，消息会保留，恢复后再处理。' : delegation.view?.state === 'stale' ? '管理授权因项目目标、配置、资料或费用依据变化而暂停。消息会保留且不会发送；请在授权设置中重新核对并确认当前范围，Owner随后会继续处理。' : delegation.view?.initialPlanningRecovery ? '上次规划未完成，可在授权设置中确认重新规划。' : delegation.view?.state === 'attention' ? '你的消息会保存，但 Owner 正暂停在上次请求核对；当前不会发送新模型请求。请勿重复提交，先在授权设置中核对原请求状态。' : '讨论会保留在项目记录中，不直接改变目标或授权。'}</p>
          <Button type="submit" variant="ghost" size="icon" className={cn('size-[36px] rounded-full', canSendMessage ? 'text-primary hover:bg-primary/10' : 'cursor-not-allowed text-foreground/30')} disabled={!canSendMessage} aria-label={composer.pending ? '重新确认原消息已保存' : '发送给 Owner'} title={composer.pending ? '重新确认原消息已保存' : '发送给 Owner'}><CornerDownLeft className="size-[22px]" /></Button>
        </div>
      </div>
    </form>}
    </div></aside></div>
    {!showProjectDetails && !discussionOpen && <button ref={discussionLauncherRef} type="button" className="fixed bottom-4 right-4 z-30 rounded-full bg-primary px-4 py-3 text-sm font-medium text-primary-foreground shadow-lg xl:hidden" onClick={openDiscussion}>与 Owner 讨论</button>}
    {evidenceBlocker && evidenceAlertKey && evidenceRisk && !alertMessage && !dismissedEvidenceAlerts.has(evidenceAlertKey) && <aside role="alert" aria-label="成果验证风险提醒" className="fixed bottom-20 right-4 z-40 w-[min(24rem,calc(100vw-2rem))] rounded-2xl bg-background p-4 shadow-xl ring-1 ring-border"><div className="flex justify-between gap-3"><h3 className="font-semibold">成果验证证据需要核对</h3><button type="button" className="text-xs underline" onClick={() => setDismissedEvidenceAlerts(previous => new Set(previous).add(evidenceAlertKey))}>收起提醒</button></div><p className="mt-2 text-sm">{evidenceBlocker}</p><p className="mt-2 text-xs text-muted-foreground">收起提醒不会解决问题，也不会批准当前版本。</p><button type="button" className="mt-3 text-sm text-primary underline" onClick={() => { setDismissedEvidenceAlerts(previous => new Set(previous).add(evidenceAlertKey)); selectDelivery(evidenceRisk.reference) }}>查看成果和证据</button></aside>}
    {alertMessage && <aside role="alert" aria-label="Owner 新的关注事项" className="fixed bottom-20 right-4 z-40 w-[min(24rem,calc(100vw-2rem))] rounded-2xl bg-background p-4 shadow-xl ring-1 ring-border">
      <div className="flex items-start justify-between gap-3"><h3 className="font-semibold">Owner 发现需要关注的事项</h3><button type="button" className="text-xs text-muted-foreground underline" onClick={dismissAttention}>收起提醒</button></div>
      <p className="mt-2 max-h-40 overflow-y-auto whitespace-pre-wrap break-words text-sm">{ownerFacingMessage(alertMessage.content)}</p>
      <p className="mt-2 text-xs text-muted-foreground">{new Date(alertMessage.createdAt).toLocaleString('zh-CN')} · 收起仅隐藏提醒，不表示问题已解决。</p>
      <button type="button" className="mt-3 text-sm text-primary underline" onClick={() => { dismissAttention(); revealDiscussionTarget(`owner-message-${alertMessage.id}`) }}>查看记录与上下文</button>
    </aside>}
  </div>
}
