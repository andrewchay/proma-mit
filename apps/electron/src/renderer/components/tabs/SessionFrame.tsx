import { createContext, useContext, type ReactNode } from 'react'
import { useAtom, useAtomValue, useSetAtom } from 'jotai'
import { ArrowLeft, Bot, MessageSquare } from 'lucide-react'
import { appModeAtom } from '@/atoms/app-mode'
import { projectConversationAtom } from '@/atoms/project-conversation'
import { homePageAtom, resumeProjectSessionAtom } from '@/atoms/active-view'

// 只装饰独立会话。项目工作台和活动页内嵌的 Agent 继续由宿主控制其导航。
const Standalone = createContext(false)
export const useStandaloneSession = () => useContext(Standalone)

export function SessionFrame({ children }: { children: ReactNode }) {
  return <Standalone.Provider value>
    <div className="gv-session flex-1 min-h-0 min-w-0 overflow-hidden titlebar-no-drag">{children}</div>
  </Standalone.Provider>
}

function SessionModes() {
  const [mode, setMode] = useAtom(appModeAtom)
  const home = useSetAtom(homePageAtom)
  const target = useAtomValue(projectConversationAtom)
  const resume = useSetAtom(resumeProjectSessionAtom)
  const label = target ? '返回项目工作台' : '返回对话列表'
  function back() {
    if (!target) return home('talk')
    resume(target)
  }
  return <nav className="gv-tabs" aria-label="会话模式">
    <button className="gv-button" aria-label={label} title={label} onClick={back}>
      <ArrowLeft size={16}/>
    </button>
    <button className="gv-button" aria-pressed={mode === 'chat'} onClick={() => setMode('chat')}>
      <MessageSquare size={15}/>Chat
    </button>
    <button className="gv-button" aria-pressed={mode === 'agent'} onClick={() => setMode('agent')}>
      <Bot size={16}/>Agent
    </button>
  </nav>
}

export function SessionHeader({ children }: { children: ReactNode }) {
  const standalone = useStandaloneSession()
  return <div className={standalone ? 'gv-session-head' : 'flex items-center gap-2 px-4 h-12'}>
    {standalone && <SessionModes/>}
    {children}
  </div>
}
