/**
 * MainArea — 主内容区域
 *
 * 主区恒定渲染「当前激活的会话」：由 appMode + currentConversationId /
 * currentAgentSessionId 决定。没有标签栏，也没有多开模型。
 *
 * 文件预览由右侧工作区统一承载。
 */

import * as React from 'react'
import { useAtomValue } from 'jotai'
import { Panel } from '@/components/app-shell/Panel'
import { SettingsDialog, SettingsModuleView } from '@/components/settings'
import { WelcomeView } from '@/components/welcome/WelcomeView'
import { SessionErrorBoundary } from './SessionErrorBoundary'
import { ChatView } from '@/components/chat'
import { AgentView } from '@/components/agent'
import { ScratchPadView } from '@/components/scratch-pad/ScratchPadView'
import { scratchPadOpenAtom } from '@/atoms/scratch-pad'
import { activeViewAtom } from '@/atoms/active-view'
import { appModeAtom } from '@/atoms/app-mode'
import { currentConversationIdAtom } from '@/atoms/chat-atoms'
import { currentAgentSessionIdAtom } from '@/atoms/agent-atoms'
const WorkflowView = React.lazy(() => import('@/components/workflow/WorkflowView').then((module) => ({ default: module.WorkflowView })))
const ProactiveCenter = React.lazy(() => import('@/components/proactive/ProactiveCenter').then((module) => ({ default: module.ProactiveCenter })))
import { WORK_MODULE_VIEWS } from '@/atoms/work-module-registry'
import { enabledDevModulesAtom, isViewVisible, resolveVisibleView } from '@/atoms/dev-gate'

export function MainArea(): React.ReactElement {
  const activeView = useAtomValue(activeViewAtom)
  const enabledDevModules = useAtomValue(enabledDevModulesAtom)
  const appMode = useAtomValue(appModeAtom)
  const currentConversationId = useAtomValue(currentConversationIdAtom)
  const currentAgentSessionId = useAtomValue(currentAgentSessionIdAtom)
  const scratchPadOpen = useAtomValue(scratchPadOpenAtom)

  const mainPanelClassName = 'bg-content-area rounded-none shadow-none titlebar-no-drag'
  const workModulePanelClassName = mainPanelClassName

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
        <div className="flex-1 min-h-0 min-w-0 overflow-hidden titlebar-no-drag">
          {renderSession()}
        </div>
      </Panel>
      )}
      <SettingsDialog />
    </>
  )
}
