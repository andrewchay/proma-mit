/** 主窗口共用 Studio 导航，保留会话工具和 Agent 文件面板的真实状态。 */
import { StudioSurface } from '../workbench/StudioSurface'
import * as React from 'react'
import { useAtom, useAtomValue } from 'jotai'
import { LeftSidebar } from './LeftSidebar'
import { RightSidePanel } from './RightSidePanel'
import { MainArea } from '@/components/tabs/MainArea'
import { AppShellProvider, type AppShellContextType } from '@/contexts/AppShellContext'
import { appModeAtom } from '@/atoms/app-mode'
import { agentSidePanelWidthAtom, currentAgentSessionIdAtom, currentSessionSidePanelOpenAtom } from '@/atoms/agent-atoms'
import { activeViewAtom, sessionToolsOpenAtom } from '@/atoms/active-view'
import { sidebarCollapsedAtom } from '@/atoms/sidebar'
import { sidebarWidthAtom } from '@/atoms/sidebar-atoms'
import { WindowControls } from '@/components/WindowControls'
import { detectIsMac, detectIsWindows } from '@/lib/platform'
import { cn } from '@/lib/utils'

const MIN_RIGHT_PANEL_WIDTH = 220
const MAX_RIGHT_PANEL_WIDTH = 960

const MIN_LEFT_SIDEBAR_WIDTH = 224
const MAX_LEFT_SIDEBAR_WIDTH = 440

function clampRightPanelWidth(width: number): number {
  return Math.max(MIN_RIGHT_PANEL_WIDTH, Math.min(MAX_RIGHT_PANEL_WIDTH, width))
}

function clampLeftSidebarWidth(width: number): number {
  return Math.max(MIN_LEFT_SIDEBAR_WIDTH, Math.min(MAX_LEFT_SIDEBAR_WIDTH, width))
}

export interface AppShellProps {
  /** Context 值，用于传递给子组件 */
  contextValue: AppShellContextType
}

export function AppShell({ contextValue }: AppShellProps): React.ReactElement {
  const appMode = useAtomValue(appModeAtom)
  const activeView = useAtomValue(activeViewAtom)
  const currentSessionId = useAtomValue(currentAgentSessionIdAtom)
  const isPanelOpen = useAtomValue(currentSessionSidePanelOpenAtom)
  const [tools, showTools] = useAtom(sessionToolsOpenAtom)
  const studio = activeView === 'project-studio' || activeView === 'workbench'
  const showRightPanel = appMode === 'agent' && !!currentSessionId && activeView !== 'projects' && activeView !== 'project-studio' && activeView !== 'workbench'
  React.useEffect(() => {
    if (!tools) return
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) showTools(false)
    }
    window.addEventListener('keydown', close)
    return () => window.removeEventListener('keydown', close)
  }, [tools, showTools])
  const isWindows = React.useMemo(() => detectIsWindows(), [])
  const sidebarCollapsed = useAtomValue(sidebarCollapsedAtom)

  // 右侧面板可拖拽宽度
  const [rightPanelWidth, setRightPanelWidth] = useAtom(agentSidePanelWidthAtom)
  const draggingRight = React.useRef(false)
  const clampedRightPanelWidth = clampRightPanelWidth(rightPanelWidth)

  // 左侧边栏可拖拽宽度
  const [sidebarWidth, setSidebarWidth] = useAtom(sidebarWidthAtom)
  const [sidebarResizing, setSidebarResizing] = React.useState(false)
  const draggingLeft = React.useRef(false)
  const clampedSidebarWidth = clampLeftSidebarWidth(sidebarWidth)

  React.useEffect(() => {
    if (clampedRightPanelWidth !== rightPanelWidth) {
      setRightPanelWidth(clampedRightPanelWidth)
    }
  }, [clampedRightPanelWidth, rightPanelWidth, setRightPanelWidth])

  React.useEffect(() => {
    if (clampedSidebarWidth !== sidebarWidth) {
      setSidebarWidth(clampedSidebarWidth)
    }
  }, [clampedSidebarWidth, sidebarWidth, setSidebarWidth])

  const handleRightMouseDown = React.useCallback((e: React.MouseEvent) => {
    e.preventDefault()
    draggingRight.current = true
    const startX = e.clientX
    const startWidth = clampedRightPanelWidth
    let rafId = 0

    const onMouseMove = (ev: MouseEvent) => {
      if (!draggingRight.current) return
      if (rafId) return
      rafId = requestAnimationFrame(() => {
        rafId = 0
        const delta = startX - ev.clientX
        const newWidth = clampRightPanelWidth(startWidth + delta)
        setRightPanelWidth(newWidth)
      })
    }

    const onMouseUp = () => {
      draggingRight.current = false
      if (rafId) cancelAnimationFrame(rafId)
      document.removeEventListener('mousemove', onMouseMove)
      document.removeEventListener('mouseup', onMouseUp)
    }

    document.addEventListener('mousemove', onMouseMove)
    document.addEventListener('mouseup', onMouseUp)
  }, [clampedRightPanelWidth, setRightPanelWidth])

  const handleLeftMouseDown = React.useCallback((e: React.MouseEvent) => {
    if (sidebarCollapsed) return
    e.preventDefault()
    e.stopPropagation()
    draggingLeft.current = true
    setSidebarResizing(true)
    const startX = e.clientX
    const startWidth = clampedSidebarWidth
    let rafId = 0

    const onMouseMove = (ev: MouseEvent) => {
      if (!draggingLeft.current) return
      if (rafId) return
      rafId = requestAnimationFrame(() => {
        rafId = 0
        const delta = ev.clientX - startX
        const newWidth = clampLeftSidebarWidth(startWidth + delta)
        setSidebarWidth(newWidth)
      })
    }

    const onMouseUp = () => {
      draggingLeft.current = false
      setSidebarResizing(false)
      if (rafId) cancelAnimationFrame(rafId)
      document.removeEventListener('mousemove', onMouseMove)
      document.removeEventListener('mouseup', onMouseUp)
      document.body.style.userSelect = ''
      document.body.style.cursor = ''
    }

    document.addEventListener('mousemove', onMouseMove)
    document.addEventListener('mouseup', onMouseUp)
    document.body.style.userSelect = 'none'
    document.body.style.cursor = 'col-resize'
  }, [sidebarCollapsed, clampedSidebarWidth, setSidebarWidth])

  return (
    <AppShellProvider value={contextValue}>
      {/* 可拖动标题栏区域，用于窗口拖动。
          Windows 上必须避开右上角的 WindowControls 区域（buttons ~118px + 8px buffer = 126px），
          否则 drag-region 与按钮区的 hitmask 重叠会让 OS 把单击当成标题栏点击，
          表现为"按钮要双击才响应"。 */}
      <div
        className={cn(
          'titlebar-drag-region fixed top-0 left-0 h-[50px] z-50',
          isWindows ? 'right-[126px]' : 'right-0'
        )}
      />

      {/* Windows 自定义窗口控制按钮（最小化/最大化/关闭） */}
      <WindowControls />

      <div className={cn('gv-host relative h-screen w-screen overflow-hidden', isWindows ? 'gv-win' : detectIsMac() && 'gv-mac')}>
        {tools && <button className="absolute inset-0 z-[70] bg-black/20 titlebar-no-drag" onClick={() => showTools(false)} aria-label="关闭会话与工具" />}
        <div hidden={!tools} className="absolute inset-y-0 left-0 z-[71] titlebar-no-drag">
          <LeftSidebar width={clampedSidebarWidth} resizing={sidebarResizing} />
          {tools && !sidebarCollapsed && <div
            className="absolute inset-y-0 right-0 w-2 cursor-col-resize hover:bg-primary/30"
            onMouseDown={handleLeftMouseDown} title="拖拽调整侧边栏宽度"
          />}
        </div>
        <div className="relative h-full z-[60]">
          {studio ? <MainArea /> : <StudioSurface>
            <div className="flex-1 min-w-0 h-full overflow-hidden"><MainArea /></div>
            {showRightPanel && <div className="gv-file-slot relative flex items-stretch">
              {isPanelOpen && <div className="absolute z-10 inset-y-0 -left-1 w-2 cursor-col-resize hover:bg-primary/30" onMouseDown={handleRightMouseDown}/>}
              <RightSidePanel width={clampedRightPanelWidth}/>
            </div>}
          </StudioSurface>}
        </div>
      </div>
    </AppShellProvider>
  )
}
