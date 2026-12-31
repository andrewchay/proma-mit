import { displayConversationTitle } from '../../../types/conversation-title'
import { useEffect, useRef } from 'react'
import { atom, useAtom, useAtomValue, useSetAtom, useStore } from 'jotai'
import { toast } from 'sonner'
import { activeViewAtom, enterStudioAtom, homePageAtom } from '@/atoms/active-view'
import { chatPendingMessageAtom, conversationsAtom, selectedModelAtom } from '@/atoms/chat-atoms'
import { draftSessionIdsAtom } from '@/atoms/draft-session-atoms'
import { scratchPadOpenAtom } from '@/atoms/scratch-pad'
import { useOpenSession } from '@/hooks/useOpenSession'
import { MessageSquare } from 'lucide-react'
import { useCreateSession } from '@/hooks/useCreateSession'
import { ModelSelector } from '../chat/ModelSelector'
import type { WorkbenchProject } from '../projects/project-owner-workbench-model'
import { ConfigPage } from './StudioConfig'
import { SessionToolsButton } from './StudioFrame'

const personalDraftAtom = atom('')
const creatingAtom = atom(false)

function RecentChats() {
  const chats = useAtomValue(conversationsAtom)
  const drafts = useAtomValue(draftSessionIdsAtom)
  const { openSession } = useOpenSession()
  const recent = chats.filter(chat => !chat.archived && !drafts.has(chat.id))
    .sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 5)
  if (!recent.length) return null
  return <section className="gv-panel" aria-label="最近对话">
    <h2>最近对话</h2>
    {recent.map(chat => <button key={chat.id} className="gv-row w-full text-left hover:bg-muted/40"
      onClick={() => openSession('chat', chat.id, chat.title)}>
      <span className="gv-tile"><MessageSquare size={16}/></span>
      <span className="min-w-0 flex-1 truncate" title={displayConversationTitle(chat.title)}>{displayConversationTitle(chat.title)}</span>
      <small>{new Date(chat.updatedAt).toLocaleString('zh-CN', { dateStyle: 'short', timeStyle: 'short' })}</small>
    </button>)}
  </section>
}

export function StudioTalk({ projects }: { projects: WorkbenchProject[] }) {
  const [text, edit] = useAtom(personalDraftAtom)
  const [model, select] = useAtom(selectedModelAtom)
  const [busy, pending] = useAtom(creatingAtom)
  const { createChat } = useCreateSession()
  const enter = useSetAtom(enterStudioAtom)
  const view = useSetAtom(activeViewAtom)
  const pick = useRef<HTMLDialogElement>(null)
  const store = useStore()
  const mounted = useRef(false)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])

  async function send() {
    const message = text.trim()
    if (!message || !model || store.get(creatingAtom)) return
    const ready = () => mounted.current && store.get(homePageAtom) === 'talk'
      && store.get(selectedModelAtom) === model && !store.get(chatPendingMessageAtom)
    if (!ready()) return toast.error('另一条消息正在打开，请稍后再试')
    pending(true)
    try {
      const id = await createChat({ draft: true, shouldOpen: ready })
      if (!id) {
        if (mounted.current) toast.error('未创建对话，问题仍在草稿中')
        return
      }
      // 只在用户明确点发送后，将本次文字交给新建的 Chat。转入项目不走此路径。
      store.set(chatPendingMessageAtom, { conversationId: id, message })
      edit('')
    } finally { pending(false) }
  }

  return <ConfigPage path="Gravitas　 /　 个人空间" title="对话" subtitle="临时对话与项目历史分开。你可以把问题带到当前项目。">
    <section className="gv-panel">
      <h2>临时对话</h2>
      <textarea className="gv-question" aria-label="临时对话" placeholder="例如，这周为什么返工？"
        disabled={busy} value={text} onChange={e => edit(e.target.value)}/>
      <div className="gv-actions">
        <button className="gv-button gv-primary" disabled={busy || !model || !text.trim()} onClick={() => void send()}>发送</button>
        <button className="gv-button gv-outline" disabled={busy || !text.trim()} onClick={() => pick.current?.showModal()}>带入项目对话</button>
        <button className="gv-button gv-link" onClick={() => view('analysis')}>工作洞察</button>
        <div className="ml-auto min-w-0"><ModelSelector externalSelectedModel={model}
          onModelSelect={({ channelId, modelId }) => select({ channelId, modelId })}/></div>
      </div>
    </section>
    <div className="gv-actions">
      <SessionToolsButton/>
      <button className="gv-button gv-link" onClick={() => { store.set(scratchPadOpenAtom, false); view('conversations') }}>返回当前会话</button>
      <button className="gv-button gv-link" onClick={() => void createChat({ draft: true, shouldOpen: () => mounted.current })}>新建完整对话</button>
    </div>
    <RecentChats/>
    <dialog className="gv-dialog" ref={pick} aria-label="选择目标项目">
      <h2>选择目标项目</h2><p>只复制这段文字到项目草稿，原稿保留。确认后再发送。</p>
      {!projects.length && <p>没有可用项目，请先创建项目。</p>}
      {projects.map(project => <button className="gv-button gv-wide w-full flex-col items-start" key={project.id}
        onClick={() => { pick.current?.close(); enter(project.id, 'overview', text) }}>
        <b>{project.title}</b><small>{project.description || project.id}</small></button>)}
      <button className="gv-button gv-outline mt-4" onClick={() => pick.current?.close()}>取消</button>
    </dialog>
  </ConfigPage>
}
