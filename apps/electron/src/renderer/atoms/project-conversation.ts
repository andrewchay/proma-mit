import { atom } from 'jotai'
import { projectSessionTarget } from '../components/projects/project-sessions'
import { activeViewAtom } from './active-view'
import { agentSessionsAtom, currentAgentSessionIdAtom, currentAgentWorkspaceIdAtom } from './agent-atoms'
import { appModeAtom } from './app-mode'
import { scratchPadOpenAtom } from './scratch-pad'

// 标题和返回入口共享同一份定位，切换会话、工作空间或打开便签后立即重算。
export const projectConversationAtom = atom(get => {
  if (get(activeViewAtom) !== 'conversations' || get(appModeAtom) !== 'agent' || get(scratchPadOpenAtom)) return null
  const id = get(currentAgentSessionIdAtom)
  return projectSessionTarget(get(agentSessionsAtom).find(row => row.id === id), get(currentAgentWorkspaceIdAtom))
})
