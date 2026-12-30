/**
 * DiffPanelTabBar — 右侧面板顶部 Tab 栏
 *
 * 切换「工作区文件」和「代码改动」两个视图。最右侧有关闭按钮。
 */

import * as React from 'react'
import { useAtomValue, useSetAtom } from 'jotai'
import { Columns2, Eye, PanelRightClose, SquareTerminal } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip'
import { agentDiffUnseenChangesAtom, currentAgentSessionIdAtom } from '@/atoms/agent-atoms'

export type DiffPanelTab = 'files' | 'changes' | 'preview' | 'terminal'

interface DiffPanelTabBarProps {
  activeTab: DiffPanelTab
  onTabChange: (tab: DiffPanelTab) => void
  onClose?: () => void
  onToggleSplit?: () => void
  splitActive?: boolean
}

interface PreviousTabState {
  sessionId: string | null
  activeTab: DiffPanelTab
}

export function DiffPanelTabBar({ activeTab, onTabChange, onClose, onToggleSplit, splitActive = false }: DiffPanelTabBarProps): React.ReactElement {
  const unseenMap = useAtomValue(agentDiffUnseenChangesAtom)
  const setUnseenMap = useSetAtom(agentDiffUnseenChangesAtom)
  const currentSessionId = useAtomValue(currentAgentSessionIdAtom)
  const unseenChanges = unseenMap.get(currentSessionId ?? '') ?? false
  const prevTabStateRef = React.useRef<PreviousTabState>({ sessionId: currentSessionId, activeTab })

  const clearUnseen = React.useCallback((sessionId = currentSessionId) => {
    if (!sessionId) return
    setUnseenMap((prev) => {
      if (prev.get(sessionId) === false) return prev
      const m = new Map(prev)
      m.set(sessionId, false)
      return m
    })
  }, [currentSessionId, setUnseenMap])

  // 同一会话内，从「文件改动」切走时，说明用户已经看过当前改动。
  React.useEffect(() => {
    const previous = prevTabStateRef.current
    if (previous.sessionId === currentSessionId && previous.activeTab === 'changes' && activeTab !== 'changes') {
      clearUnseen(currentSessionId)
    }
    prevTabStateRef.current = { sessionId: currentSessionId, activeTab }
  }, [activeTab, currentSessionId, clearUnseen])

  const handleChangesClick = () => {
    clearUnseen()
    if (activeTab !== 'changes') {
      onTabChange('changes')
    }
  }

  return (
    <div className="gv-file-tabs titlebar-no-drag" role="group" aria-label="文件面板">
      <button
        type="button"
        onClick={() => onTabChange('files')}
        aria-pressed={activeTab === 'files'}
      >
        工作区文件
      </button>
      <button
        type="button"
        onClick={handleChangesClick}
        aria-pressed={activeTab === 'changes'}
      >
        <span className="inline-flex items-center gap-1">
          {unseenChanges && activeTab !== 'changes' && (
            <span className="size-2 rounded-full bg-primary ring-1 ring-background shrink-0" />
          )}
          文件改动
        </span>
      </button>
      <button
        type="button"
        onClick={() => onTabChange('preview')}
        aria-label="预览"
        title="预览"
        aria-pressed={activeTab === 'preview'}
      >
        <Eye className="size-3.5" />
      </button>
      <button
        type="button"
        onClick={() => onTabChange('terminal')}
        aria-label="终端"
        title="终端"
        aria-pressed={activeTab === 'terminal'}
      >
        <SquareTerminal className="size-3.5" />
      </button>
      {onToggleSplit && (
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label={splitActive ? "关闭双窗格" : "打开双窗格"}
              onClick={onToggleSplit}
              aria-pressed={splitActive}
              className={cn(
                'flex items-center justify-center size-[28px] mb-[3px] rounded transition-colors shrink-0',
                splitActive
                  ? 'bg-primary/15 text-primary'
                  : 'text-muted-foreground hover:text-foreground hover:bg-muted/50',
              )}
            >
              <Columns2 className="size-4" />
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom">{splitActive ? '关闭双窗格' : '打开双窗格'}</TooltipContent>
        </Tooltip>
      )}
      {/* 文件面板关闭按钮常驻 */}
      {onClose && (
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label="折叠文件面板"
              onClick={onClose}
              className="flex items-center justify-center size-[28px] mr-1 mb-[3px] rounded text-muted-foreground hover:text-foreground hover:bg-muted/50 transition-colors shrink-0"
            >
              <PanelRightClose className="size-4" />
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom">折叠文件面板 ({navigator.platform.includes('Mac') ? '⌘⇧B' : 'Ctrl+Shift+B'})</TooltipContent>
        </Tooltip>
      )}
    </div>
  )
}
