import { atom } from 'jotai'
import type { SettingsTab } from './settings-directory'
export type { SettingsTab } from './settings-directory'

/** 项目内没有明确选择执行环境时禁止回退到上一次会话的工作区。 */
export const studioSettingsScopeAtom = atom<{ projectId: string; workspaceId: string } | null>(null)

/** 当前设置标签页（不持久化，每次打开设置默认显示渠道） */
export const settingsTabAtom = atom<SettingsTab>('channels')

/** 设置浮窗是否打开 */
export const settingsOpenAtom = atom(false)

/** 渠道创建表单是否有未保存内容（用于拦截导航离开） */
export const channelFormDirtyAtom = atom(false)

/** 外部请求关闭设置面板（如 Cmd+W），SettingsPanel 监听后弹出确认对话框 */
export const settingsCloseRequestedAtom = atom(false)
