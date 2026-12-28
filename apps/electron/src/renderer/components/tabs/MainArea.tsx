/**
 * MainArea — 主内容区域
 *
 * 主区恒定渲染「当前激活的会话」：由 appMode + currentConversationId /
 * currentAgentSessionId 决定。没有标签栏，也没有多开模型。
 *
 * Agent 模式下若预览面板打开，则在同一个 Panel 内分屏：
 * 左侧会话内容 + 右侧预览内容。
 */

import * as React from 'react'
import { useAtomValue, useSetAtom, useAtom } from 'jotai'
import { Panel } from '@/components/app-shell/Panel'
import { cn } from '@/lib/utils'
import { SettingsDialog, SettingsModuleView } from '@/components/settings'
import { WelcomeView } from '@/components/welcome/WelcomeView'
import { previewPanelOpenMapAtom, previewSplitRatioAtom, previewUsesRightWorkspaceAtom } from '@/atoms/preview-atoms'
import { PreviewPanel } from '@/components/diff/PreviewPanel'
import { SessionErrorBoundary } from './SessionErrorBoundary'
import { ChatView } from '@/components/chat'
import { AgentView } from '@/components/agent'
import { ScratchPadView } from '@/components/scratch-pad/ScratchPadView'
import { scratchPadOpenAtom } from '@/atoms/scratch-pad'
import { activeViewAtom } from '@/atoms/active-view'
import { sidebarCollapsedAtom } from '@/atoms/sidebar'
import { appModeAtom } from '@/atoms/app-mode'
import { currentConversationIdAtom } from '@/atoms/chat-atoms'
import { currentAgentSessionIdAtom, currentSessionSidePanelOpenAtom } from '@/atoms/agent-atoms'
const WorkflowView = React.lazy(() => import('@/components/workflow/WorkflowView').then((module) => ({ default: module.WorkflowView })))
const ProactiveCenter = React.lazy(() => import('@/components/proactive/ProactiveCenter').then((module) => ({ default: module.ProactiveCenter })))
import { WORK_MODULE_VIEWS } from '@/atoms/work-module-registry'
import { enabledDevModulesAtom, isViewVisible, resolveVisibleView } from '@/atoms/dev-gate'

export function MainArea(): React.ReactElement {
  const activeView = useAtomValue(activeViewAtom)
  const enabledDevModules = useAtomValue(enabledDevModulesAtom)
  const sidebarCollapsed = useAtomValue(sidebarCollapsedAtom)
  const appMode = useAtomValue(appModeAtom)
  const currentConversationId = useAtomValue(currentConversationIdAtom)
  const currentAgentSessionId = useAtomValue(currentAgentSessionIdAtom)
  const sidePanelOpen = useAtomValue(currentSessionSidePanelOpenAtom)
  const scratchPadOpen = useAtomValue(scratchPadOpenAtom)

  // 左右两侧贴边规则：
  // - 侧边栏展开时主区左侧无间隔，不留左圆角；折叠（rail）时保留圆角
  // - 右侧文件面板打开时主区右侧无间隔，不留右圆角；否则保留圆角（窗口边缘）
  const rightPanelActive = activeView !== 'project-studio' && activeView !== 'workbench' && appMode === 'agent' && !!currentAgentSessionId && sidePanelOpen
  const mainPanelClassName = cn(
    'bg-content-area shadow-xl',
    sidebarCollapsed ? 'rounded-l-2xl' : 'rounded-l-none',
    rightPanelActive ? 'rounded-r-none' : 'rounded-r-2xl'
  )

  // 工作模块页与对话页的顶层差异：
  // 对话页顶部需要保持窗口拖拽区，交互元素各自声明 titlebar-no-drag；
  // 而 AppShell 还有一个 fixed 的全局 50px 窗口拖拽层，其 hitmask 不受
  // z-index 约束（见 AppShell.tsx 中 WindowControls 的注释），会盖住主区顶部 50px。
  // 工作模块页把「返回对话」「子视图切换」放在顶部这一带，若只逐个按钮补 titlebar-no-drag，
  // 新增模块时极易再次漏写（表现为按钮只剩贴着 50px 边界的那几个像素可点）。
  // 因此这里在模块分支整体声明 no-drag：模块页内全是交互内容，不需要从顶栏拖窗。
  const workModulePanelClassName = cn(mainPanelClassName, 'titlebar-no-drag', (activeView === 'project-studio' || activeView === 'workbench') && 'rounded-none shadow-none')

  const previewOpenMap = useAtomValue(previewPanelOpenMapAtom)
  const previewUsesRightWorkspace = useAtomValue(previewUsesRightWorkspaceAtom)
  const [splitRatio, setSplitRatio] = useAtom(previewSplitRatioAtom)
  const previewDragging = React.useRef(false)

  const previewSessionId = appMode === 'agent' ? currentAgentSessionId : null
  const previewOpen = !previewUsesRightWorkspace
    && !!previewSessionId
    && (previewOpenMap.get(previewSessionId) ?? false)

  // 关闭动画状态：当 previewOpen 从 true → false 时，播放退出动画再移除 DOM
  // 在 render 阶段同步派生 closing，避免中间帧出现 flex: 1 1 auto 导致左侧瞬间跳到 100% 宽
  // （flex-basis: auto 与 calc() 之间无法插值，transition 不生效，视觉上会被解读为"重新渲染"）
  const [closingState, setClosingState] = React.useState(false)
  const prevPreviewStateRef = React.useRef({ open: previewOpen, sessionId: previewSessionId })

  let closing = closingState
  const prev = prevPreviewStateRef.current
  if (prev.open && !previewOpen && prev.sessionId === previewSessionId) {
    closing = true
  }
  if (previewOpen || prev.sessionId !== previewSessionId) {
    closing = false
  }
  if (closing !== closingState) {
    setClosingState(closing)
  }

  React.useEffect(() => {
    prevPreviewStateRef.current = { open: previewOpen, sessionId: previewSessionId }
  }, [previewOpen, previewSessionId])

  const showPreview = (previewOpen || closing) && previewSessionId

  const handlePreviewDragStart = React.useCallback((e: React.MouseEvent) => {
    e.preventDefault()
    previewDragging.current = true
    const startX = e.clientX
    const startRatio = splitRatio
    const containerEl = (e.currentTarget as HTMLElement).closest('[data-split-container]') as HTMLElement | null
    const containerWidth = containerEl?.clientWidth ?? 1
    let rafId = 0

    document.body.style.userSelect = 'none'
    document.body.style.cursor = 'col-resize'
    document.querySelectorAll('iframe').forEach((f) => { (f as HTMLElement).style.pointerEvents = 'none' })

    const onMouseMove = (ev: MouseEvent) => {
      if (!previewDragging.current) return
      if (rafId) return
      rafId = requestAnimationFrame(() => {
        rafId = 0
        const delta = ev.clientX - startX
        const newRatio = Math.max(0.3, Math.min(0.8, startRatio + delta / containerWidth))
        setSplitRatio(newRatio)
      })
    }
    const onMouseUp = () => {
      previewDragging.current = false
      if (rafId) cancelAnimationFrame(rafId)
      document.body.style.userSelect = ''
      document.body.style.cursor = ''
      document.querySelectorAll('iframe').forEach((f) => { (f as HTMLElement).style.pointerEvents = '' })
      document.removeEventListener('mousemove', onMouseMove)
      document.removeEventListener('mouseup', onMouseUp)
    }
    document.addEventListener('mousemove', onMouseMove)
    document.addEventListener('mouseup', onMouseUp)
  }, [splitRatio, setSplitRatio])

  // 关闭动画期间右侧面板的定位样式（脱离 flex 流，保持原宽度，translateX 向右滑出）
  const closingOverlayStyle: React.CSSProperties | undefined = closing
    ? {
        position: 'absolute',
        top: 0,
        bottom: 0,
        left: `${splitRatio * 100}%`,
        width: `${(1 - splitRatio) * 100}%`,
        zIndex: 1,
        display: 'flex',
        pointerEvents: 'none',
      }
    : undefined

  // 左侧容器宽度：预览打开时固定占 splitRatio；其他情况（含 closing 动画期间）
  // 直接 1 1 auto 占满——closing 时右侧 absolute 脱离 flex 流，所以左侧自然占 100%。
  const leftFlexStyle: React.CSSProperties = (previewOpen && previewSessionId)
    ? { flex: `0 0 calc(${splitRatio * 100}% - 4px)` }
    : { flex: '1 1 auto' }

  // 工作模块视图：由模块注册表驱动（projects / calendar）
  // 开发阶段门禁：旧持久化状态若停在未发布模块，回落对话视图而不是渲染空白模块。
  const effectiveView = resolveVisibleView(activeView, enabledDevModules)
  const proactiveVisible = isViewVisible('proactive', enabledDevModules)
  const WorkModuleComponent = effectiveView in WORK_MODULE_VIEWS ? WORK_MODULE_VIEWS[effectiveView] : null

  /** 当前激活的会话内容；没有任何选中会话时回落欢迎页。 */
  const renderSession = (): React.ReactElement => {
    if (scratchPadOpen) return <ScratchPadView />
    if (appMode === 'chat' && currentConversationId) {
      return (
        <SessionErrorBoundary key={currentConversationId} sessionId={currentConversationId}>
          <ChatView conversationId={currentConversationId} />
        </SessionErrorBoundary>
      )
    }
    if (appMode === 'agent' && currentAgentSessionId) {
      return (
        <SessionErrorBoundary key={currentAgentSessionId} sessionId={currentAgentSessionId}>
          <AgentView sessionId={currentAgentSessionId} />
        </SessionErrorBoundary>
      )
    }
    return <WelcomeView />
  }

  return (
    <>
      {effectiveView === 'settings' ? (
        <Panel variant="grow" className={workModulePanelClassName}>
          <React.Suspense fallback={<div role="status" className="p-6 text-muted-foreground">加载中…</div>}><SettingsModuleView /></React.Suspense>
        </Panel>
      ) : effectiveView === 'workflow' ? (
        <Panel variant="grow" className={workModulePanelClassName}>
          <React.Suspense fallback={<div role="status" className="p-6 text-muted-foreground">加载中…</div>}><WorkflowView /></React.Suspense>
        </Panel>
      ) : effectiveView === 'proactive' && proactiveVisible ? (
        <Panel variant="grow" className={workModulePanelClassName}>
          <React.Suspense fallback={<div role="status" className="p-6 text-muted-foreground">加载中…</div>}><ProactiveCenter /></React.Suspense>
        </Panel>
      ) : WorkModuleComponent ? (
        <Panel variant="grow" className={workModulePanelClassName}>
          <React.Suspense fallback={<div role="status" className="p-6 text-muted-foreground">加载中…</div>}><WorkModuleComponent /></React.Suspense>
        </Panel>
      ) : (
      <Panel
        variant="grow"
        className={mainPanelClassName}
      >
        <div className="flex flex-1 min-h-0 relative overflow-hidden" data-split-container>
          {/* 左侧：当前会话内容。
              注：宽度变化不用 transition——文字逐帧 reflow 会导致行末字符抖动，
              视觉上像"内容从右向左推送"。让左侧瞬间变宽，由右侧 absolute 滑出动画
              覆盖期内呈现"被剥离"的视觉效果。 */}
          <div
            className="flex flex-col min-w-0 h-full"
            style={leftFlexStyle}
          >
            <div className="flex-1 min-h-0 titlebar-no-drag">
              {renderSession()}
            </div>
          </div>

          {/* 右侧：预览面板。关闭动画期间脱离 flex 流，向右滑出 */}
          {showPreview && (
            <div
              className={closing ? 'animate-preview-slide-out' : 'flex flex-1 min-w-0'}
              style={closingOverlayStyle}
              onAnimationEnd={(e) => {
                if (closing && e.target === e.currentTarget) setClosingState(false)
              }}
            >
              {!closing && (
                <div
                  className="w-[8px] cursor-col-resize bg-border/40 hover:bg-primary/30 active:bg-primary/50 transition-colors flex-shrink-0 self-stretch"
                  onMouseDown={handlePreviewDragStart}
                />
              )}
              <div className="flex-1 min-w-0 h-full overflow-hidden">
                <PreviewPanel sessionId={previewSessionId} />
              </div>
            </div>
          )}
        </div>
      </Panel>
      )}
      <SettingsDialog />
    </>
  )
}
