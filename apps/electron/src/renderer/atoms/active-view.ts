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

export type ActiveView = 'conversations' | 'project-studio' | 'workbench' | 'settings' | 'workflow' | 'proactive' | 'knowledge' | 'analysis' | 'projects' | 'calendar' | 'influencer' | 'paid-media' | 'outbound-sourcing' | 'new-media' | 'research' | 'capabilities' | 'workspace-config'

/** 当前活跃视图（不持久化，每次启动默认显示对话） */
const viewAtom = atom<ActiveView>('conversations')
type HomePage = 'projects' | 'talk' | 'catalog' | 'health' | 'prefs' | 'ledger' | null
const pageAtom = atom<HomePage>(null)
export const sessionToolsOpenAtom = atom(false)
export const projectQuestionAtom = atom<{ projectId: string; text: string } | null>(null)

// 一次导航同时清理临时界面状态。深链和快捷键也经过同一个入口。
export const activeViewAtom = atom(
  get => get(viewAtom),
  (_get, set, view: ActiveView) => {
    set(sessionToolsOpenAtom, false)
    set(projectQuestionAtom, null)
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
