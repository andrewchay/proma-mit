import { useMemo, useEffect, useRef } from 'react'
import { atom, useAtom } from 'jotai'
import type { OwnerScheduledFollowUp, SaveOwnerFollowUpRequest } from '@gravitas/shared'

export function localFollowUpTime(at: number): string {
  const local = new Date(at)
  return new Date(at - local.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
}

/** 只预填明确写出的条件，保存前由用户核对路径和本地时间。 */
export function readFollowUpDraft(text: string, now = Date.now()): { path: string; due: string } | undefined {
  if (!/(?:跟进|提醒)/u.test(text) || !/(?:文件|资料|表格|报告|\.[a-z\d]{2,8}\b)/iu.test(text)
    || !/(?:到了|到达|收到|没到|没有|未到|等到|等候)/u.test(text)) return
  // 富文本编辑器会转义行内反引号；@ 文件引用可携带 URI 编码路径。
  const normalized = text.replaceAll('\\`', '`')
  const mention = /@file:(?:"([^"\n]+)"|<([^>\n]+)>|([^\s，。；]+))/u.exec(normalized)
  let mentionedPath = mention?.[1] ?? mention?.[2] ?? mention?.[3]
  if (mentionedPath) {
    try { mentionedPath = decodeURIComponent(mentionedPath) } catch { mentionedPath = undefined }
  }
  const path = /(?:`([^`\n]+)`|[「“]([^」”\n]+)[」”]|@([^\s，。；]+)|(?<![\w./-])([\p{L}\d_./-]+\.[a-z\d]{2,8}))(?=$|[^\w./-])/iu.exec(normalized)
  const weekday = /(?:周|星期)([一二三四五六日天])\s*前/u.exec(text)
  let due = ''
  if (weekday) {
    const date = new Date(now)
    const day = '日一二三四五六'.indexOf(weekday[1] === '天' ? '日' : weekday[1]!)
    date.setDate(date.getDate() + (day - date.getDay() + 7) % 7)
    date.setHours(0, 0, 0, 0)
    if (date.getTime() <= now) date.setDate(date.getDate() + 7)
    due = localFollowUpTime(date.getTime())
  }
  return { path: mentionedPath ?? path?.[1] ?? path?.[2] ?? path?.[3] ?? path?.[4] ?? '', due }
}

export function OwnerFollowUpEditor({ projectId, taskId, original, current, preferredTime, suggestedAt, checkSlot, onSaved, onClose }: {
  projectId: string
  taskId?: string
  original?: string
  current?: OwnerScheduledFollowUp
  preferredTime?: string
  suggestedAt?: number
  checkSlot?: (dueAt: number) => Promise<void>
  onSaved: () => void
  onClose: () => void
}) {
  const editorAtom = useMemo(() => {
    const parsed = original ? readFollowUpDraft(original) : undefined
    const tomorrow = new Date(Date.now() + 24 * 60 * 60_000)
    if (preferredTime) {
      const [hours, minutes] = preferredTime.split(':').map(Number)
      tomorrow.setHours(hours!, minutes!, 0, 0)
    }
    return atom({ check: original ?? current?.check ?? '', path: parsed?.path || current?.filePath || '',
      due: parsed?.due || localFollowUpTime(suggestedAt ?? current?.dueAt ?? tomorrow.getTime()),
      file: Boolean(current?.filePath || parsed), remember: false, busy: false, error: '', requestId: crypto.randomUUID() })
  }, [current, original, preferredTime, suggestedAt])
  const [draft, setDraft] = useAtom(editorAtom)
  const active = useRef(false)
  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])
  const update = (values: Partial<typeof draft>) => setDraft({ ...draft, ...values, requestId: crypto.randomUUID(), error: '' })
  const save = async () => {
    if (draft.busy || !draft.check.trim() || !draft.due || (draft.file && !draft.path.trim())) return
    const input: SaveOwnerFollowUpRequest = {
      projectId, taskId, id: current?.id, expectedRevision: current ? current.revision ?? 1 : undefined, requestId: draft.requestId,
      dueAt: new Date(draft.due).getTime(), check: draft.check.trim(), filePath: draft.file ? draft.path.trim() : undefined, rememberTime: draft.remember,
    }
    setDraft({ ...draft, busy: true, error: '' })
    try {
      if (checkSlot) {
        await checkSlot(input.dueAt)
        if (!active.current) return
        input.avoidOverlap = true
      }
      const response = await window.electronAPI.paa.project.saveOwnerFollowUp(input)
      if (!response.ok) throw new Error(response.error.message)
      onSaved()
    } catch (error) {
      setDraft({ ...draft, busy: false, error: error instanceof Error ? error.message : '持续跟进保存失败' })
    }
  }
  return <form aria-label="持续跟进" className="space-y-3 rounded-xl bg-card p-4 text-sm shadow-sm ring-1 ring-border/60"
    onSubmit={event => { event.preventDefault(); void save() }}>
    <h3 className="font-semibold">{current ? '修改持续跟进' : '确认持续跟进'}</h3>
    <fieldset disabled={draft.busy} className="space-y-2">
      {!taskId && <label className="flex items-center gap-2"><input type="checkbox" checked={draft.file} onChange={event => update({ file: event.target.checked })} />等待工作区文件，收到后继续</label>}
      {draft.file && <label className="block space-y-1"><span>工作区相对路径</span>
        <input required className="block w-full rounded-md border bg-background p-2" value={draft.path} onChange={event => update({ path: event.target.value })} />
      </label>}
      <label className="block space-y-1"><span>{draft.file ? '未收到文件时的提醒时间' : '核对时间'}（本地）</span>
        <input required type="datetime-local" value={draft.due} className="block rounded-md border bg-background p-2" onChange={event => update({ due: event.target.value })} />
      </label>
      <label className="block space-y-1"><span>跟进内容</span>
        <textarea required maxLength={4000} className="block w-full rounded-md border bg-background p-2" value={draft.check} onChange={event => update({ check: event.target.value })} />
      </label>
      <label className="flex items-center gap-2"><input type="checkbox" checked={draft.remember} onChange={event => update({ remember: event.target.checked })} />记住这个提醒时刻，供其他项目使用</label>
    </fieldset>
    <p className="text-xs text-muted-foreground">文件只从项目已授权的工作区读取。续跑沿用本项目的目标、预算和验收要求。变更目标、追加预算或对外发布仍需批准。</p>
    {draft.error && <p role="alert" className="text-destructive">{draft.error}</p>}
    <div className="flex gap-3">
      <button type="submit" disabled={draft.busy} className="rounded-md bg-primary px-3 py-1.5 font-medium text-primary-foreground">{draft.busy ? '正在保存…' : '保存跟进'}</button>
      <button type="button" disabled={draft.busy} className="text-muted-foreground hover:text-foreground" onClick={onClose}>关闭</button>
    </div>
  </form>
}
