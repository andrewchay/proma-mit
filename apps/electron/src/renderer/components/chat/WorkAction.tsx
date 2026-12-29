import * as React from 'react'
import type { ChatMessage, Goal } from '@gravitas/shared'
import { Target } from 'lucide-react'
import { MessageAction } from '@/components/ai-elements/message'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { GoalDetail } from '../settings/GoalsSettings'

export function WorkAction({ conversationId, message }: { conversationId: string; message: ChatMessage }): React.ReactElement {
  const [open, setOpen] = React.useState(false)
  const [goal, setGoal] = React.useState<Goal>()
  const [projects, setProjects] = React.useState<Array<{ id: string; title: string }>>([])
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState('')
  const run = async (projectId?: string): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      const updated = await window.electronAPI.applyWorkCommand(goal?.work && projectId !== undefined
        ? { kind: 'associate', workId: goal.id, revision: goal.work.revision, projectId: projectId || null }
        : { kind: 'delegate', conversationId, messageId: message.id, expectedText: message.content })
      setGoal(updated)
      setProjects(await window.electronAPI.paa.project.listProjects(false) as typeof projects)
    } catch (e) {
      setError(e instanceof Error ? e.message : '委托读取失败')
    } finally {
      setBusy(false)
    }
  }

  return <>
    <MessageAction tooltip="转为或查看持续委托" onClick={() => { setError(''); setGoal(undefined); setOpen(true) }}>
      <Target className="size-4" />
    </MessageAction>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-h-[80vh] overflow-y-auto">
        <DialogTitle>持续委托</DialogTitle>
        <DialogDescription>仅以这条消息的文字建立目标和待办。保留原对话，重复打开沿用同一委托。关联项目不会自动派发、付费或授予权限。</DialogDescription>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {!goal ? <>
          <p className="whitespace-pre-wrap text-sm">{message.content}</p>
          <Button disabled={busy} onClick={() => void run()}>确认委托或打开已有记录</Button>
        </> : <>
          <label className="text-sm">关联项目
            <select className="ml-2 rounded border bg-background p-1" disabled={busy} value={goal.work?.projectId ?? ''}
              onChange={e => void run(e.target.value)}>
              <option value="">独立委托</option>
              {goal.work?.projectId && !projects.some(p => p.id === goal.work?.projectId) &&
                <option value={goal.work.projectId} disabled>原项目不可用</option>}
              {projects.map(p => <option key={p.id} value={p.id}>{p.title}</option>)}
            </select>
          </label>
          <GoalDetail key={goal.id} goal={goal} onChange={setGoal} />
        </>}
      </DialogContent>
    </Dialog>
  </>
}
