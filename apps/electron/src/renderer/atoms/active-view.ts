/**
 * Active View Atom - 主内容区视图状态
 *
 * 控制 MainArea 显示的内容：
 * - conversations: 对话视图（Chat/Agent 模式内容）
 * - workbench: 工作台
 * - workflow: Workflow 工作台
 * - knowledge: 知识库（免费版基础能力，索引模式）
 * - analysis: 分析引擎（免费版基础能力）
 * - projects / calendar / automation: 工作模块（由工作模块注册表驱动，见 atoms/work-module-registry.ts）
 * - workspace-config: 工作空间配置（Agent 工作区能力：Skills / MCP / 内置工具等），
 *   与其它工作模块一致以右侧主区独立页面呈现，不再走设置弹窗
 * - settings: 应用设置（头像入口），与 workspace-config 同模式在主内容区呈现完整交互页
 */

import { atom } from 'jotai'
import type { StudioWorkSourceTarget } from '@gravitas/shared'

export type ActiveView = 'conversations' | 'project-studio' | 'workbench' | 'settings' | 'workflow' | 'proactive' | 'knowledge' | 'analysis' | 'projects' | 'calendar' | 'influencer' | 'paid-media' | 'outbound-sourcing' | 'new-media' | 'research' | 'capabilities' | 'workspace-config'

/** 当前活跃视图（不持久化，每次启动默认显示对话） */
const viewAtom = atom<ActiveView>('conversations')
type HomePage = 'projects' | 'talk' | 'catalog' | 'health' | 'prefs' | 'ledger' | null
const pageAtom = atom<HomePage>(null)
const drawerOpenAtom = atom(false)
export const sessionManagementAtom = atom(false)
export const sessionToolsOpenAtom = atom(get => get(drawerOpenAtom), (_get, set, open: boolean) => {
  set(sessionManagementAtom, false)
  set(drawerOpenAtom, open)
})
type StudioSession = { projectId: string; workspaceId: string; sessionId: string; archived?: boolean }
export const studioSessionAtom = atom<StudioSession | null>(null)
export const studioWorkOriginAtom = atom<StudioWorkSourceTarget | null>(null)
export const studioWorkIntentAtom = atom<StudioWorkSourceTarget | null>(null)
export const projectQuestionAtom = atom<{ projectId: string; text: string } | null>(null)

// 二级模块只保留最近的主入口。返回时复用正常导航，避免历史页直接打开旧会话。
type Origin = { view: 'workbench'; page: HomePage } | { view: 'project-studio' } | { view: 'conversations' }
const originAtom = atom<Origin>({ view: 'workbench', page: null })

// 一次导航同时清理临时界面状态。深链和快捷键也经过同一个入口。
export const activeViewAtom = atom(
  get => get(viewAtom),
  (get, set, view: ActiveView) => {
    const from = get(viewAtom)
    if (from === 'workbench') set(originAtom, { view: from, page: get(pageAtom) })
    else if (from === 'project-studio' || from === 'conversations') set(originAtom, { view: from })
    set(sessionToolsOpenAtom, false)
    set(projectQuestionAtom, null)
    set(studioSessionAtom, null)
    set(studioWorkIntentAtom, null)
    set(pageAtom, null)
    set(viewAtom, view)
  },
)
export const homePageAtom = atom(
  get => get(pageAtom),
  (_get, set, page: HomePage) => {
    set(activeViewAtom, 'workbench')
    set(pageAtom, page)
  },
)

/** 只保留定位 ID。进入时重新验证项目与执行环境。 */
export const studioProjectIdAtom = atom<string | null>(null)
type StudioStart = 'people' | 'overview' | 'insights' | 'owner' | 'knowledge' | 'agenda' | 'bindings' | 'tasks' | 'room' | 'domains'
export const studioStartAtom = atom<StudioStart>('overview')
export const enterStudioAtom = atom(null, (_get, set, id: string, start: StudioStart = 'overview', question?: string) => {
  set(studioStartAtom, start)
  set(studioProjectIdAtom, id)
  set(activeViewAtom, 'project-studio')
  if (question?.trim()) set(projectQuestionAtom, { projectId: id, text: question })
})

// 仅传递定位信息，项目工作台重新核验绑定及会话后再打开。
export const resumeProjectSessionAtom = atom(null, (_get, set, target: StudioSession) => {
  set(enterStudioAtom, target.projectId)
  set(studioSessionAtom, target)
})

export const resumeStudioWorkAtom = atom(null, (get, set, target: StudioWorkSourceTarget) => {
  if (get(viewAtom) !== 'project-studio' || get(studioProjectIdAtom) !== target.projectId) {
    set(enterStudioAtom, target.projectId)
  }
  set(studioWorkIntentAtom, target)
})

const backLabels = {
  projects: '全部项目', talk: '对话列表', catalog: '应用与能力',
  health: '系统健康', prefs: '设置与账户', ledger: '迁移台账',
}
export const moduleBackAtom = atom(
  get => {
    const origin = get(originAtom)
    if (origin.view === 'project-studio') return '返回项目工作台'
    if (origin.view === 'conversations') return '返回对话'
    return origin.page ? '返回' + backLabels[origin.page] : '返回首页'
  },
  (get, set) => {
    const origin = get(originAtom)
    if (origin.view === 'workbench') set(homePageAtom, origin.page)
    else if (origin.view === 'project-studio' && !get(studioProjectIdAtom)) set(homePageAtom, 'projects')
    else set(activeViewAtom, origin.view)
  },
)
