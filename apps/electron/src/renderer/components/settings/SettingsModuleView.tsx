/**
 * SettingsModuleView — 应用设置（右侧主区独立页面）
 *
 * 与 workspace-config 同模式：点击侧边栏头像后在主内容区打开完整设置页，而不是弹出设置弹窗。
 * 主体直接复用设置弹窗的 SettingsPanel，保证所有 Tab 能力与弹窗完全一致，避免两套实现漂移；
 * 面板的关闭（X / Cmd+W / 未保存拦截确认）回到进入前的页面。
 *
 * 顶部返回栏位于全局 50px 窗口拖拽区内，MainArea 模块分支已整体声明 titlebar-no-drag，
 * 返回时沿用渠道表单的未保存确认。
 */

import type * as React from 'react'
import { ModuleBackButton } from '@/components/app-shell/ModuleBackButton'
import { useSetAtom, useAtomValue } from 'jotai'
import { Settings } from 'lucide-react'
import { moduleBackAtom } from '@/atoms/active-view'
import { channelFormDirtyAtom, settingsCloseRequestedAtom } from '@/atoms/settings-tab'
import { SettingsPanel } from './SettingsPanel'

export function SettingsModuleView(): React.ReactElement {
  const back = useSetAtom(moduleBackAtom)
  const dirty = useAtomValue(channelFormDirtyAtom)
  const requestClose = useSetAtom(settingsCloseRequestedAtom)

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center gap-2 px-4 py-2.5 border-b border-border/50 flex-shrink-0 titlebar-no-drag">
        <ModuleBackButton onBack={() => dirty ? requestClose(true) : back()} />
        <div className="flex items-center gap-1.5 text-[13px] font-medium text-foreground/75">
          <Settings size={15} className="text-foreground/45" />
          设置
        </div>
      </div>

      <div className="flex-1 min-h-0">
        <SettingsPanel onClose={back} />
      </div>
    </div>
  )
}
