import { useEffect, useMemo, useRef } from 'react'
import { atom, useAtom, useSetAtom } from 'jotai'
import { CalendarDays, Search } from 'lucide-react'
import type { StudioDeadline, StudioPassage } from '@gravitas/shared'
import { settingsOpenAtom, settingsTabAtom } from '@/atoms/settings-tab'
import { ProjectKnowledgePanel } from '../projects/ProjectKnowledgePanel'
import { studioModuleAtom } from './StudioDomains'

const link = 'rounded-lg bg-muted px-3 py-2 text-xs font-medium hover:bg-muted-foreground/15'
const hint = 'text-xs leading-5 text-muted-foreground'

export function StudioLibrary({ projectId, room }: { projectId: string; room: () => void }) {
  const open = useSetAtom(studioModuleAtom)
  const [query, change] = useAtom(useMemo(() => atom(''), []))
  const [manage, toggle] = useAtom(useMemo(() => atom(false), []))
  const [result, set] = useAtom(useMemo(() => atom<{
    busy?: boolean; error?: string; rows?: StudioPassage[]; detail?: StudioPassage
  }>({}), []))
  const token = useRef(0)
  function reset() {
    token.current++
    set({})
  }
  useEffect(() => {
    const clear = () => { token.current++; set({}) }
    window.addEventListener('focus', clear)
    return () => { token.current++; window.removeEventListener('focus', clear) }
  }, [set])
  async function lookup(item?: StudioPassage) {
    const current = ++token.current
    set({ busy: true })
    try {
      const rows = await window.electronAPI.paa.project.studioLibrary(item
        ? { projectId, kind: 'read', documentId: item.documentId, chunkIndex: item.chunkIndex, contentHash: item.contentHash }
        : { projectId, kind: 'search', query })
      if (current === token.current) set(item ? { detail: rows[0] } : { rows })
    } catch (e) {
      if (current === token.current) set({ error: e instanceof Error ? e.message : '检索失败，请重试' })
    }
  }
  return <section className="space-y-4">
    <h2 className="text-lg font-semibold">资料与知识库</h2>
    <p className={hint}>仅检索本项目已关联并启用的本地目录。片段来自索引版本，未自动发送给 Agent。</p>
    <div className="flex flex-wrap gap-2">
      <button className={link} onClick={room}>网页、文件与快照</button>
      <button className={link} aria-expanded={manage} onClick={() => { reset(); toggle(!manage) }}>{manage ? '收起关联管理' : '管理知识库关联'}</button>
      <button className={link} onClick={() => { reset(); open({ projectId, view: 'knowledge' }) }}>全部知识库 ↗</button>
    </div>
    {manage && <div className="rounded-xl border p-4"><ProjectKnowledgePanel projectId={projectId}/></div>}
    {!manage && <form className="flex gap-2" onSubmit={e => { e.preventDefault(); void lookup() }}>
      <input aria-label="搜索项目资料" className="min-w-0 flex-1 rounded-lg border bg-background px-3 py-2 text-sm"
        value={query} maxLength={200} onChange={e => { change(e.target.value); reset() }} placeholder="搜索本项目的索引内容"/>
      <button className="rounded-lg bg-[#19614f] px-3 py-2 text-xs text-white disabled:opacity-50" disabled={!query.trim() || result.busy}>
        <Search className="mr-1 inline" size={14}/>检索</button>
    </form>}
    {result.busy && <p role="status">正在核对资料范围…</p>}
    {result.error && <p role="alert" className="text-sm text-destructive">{result.error}</p>}
    {result.rows?.length === 0 && <p className={hint}>未找到可用片段。请检查关联、来源状态和索引。</p>}
    {result.detail && <button className={link} onClick={() => void lookup()}>返回检索结果</button>}
    {(result.detail ? [result.detail] : result.rows)?.map(item =>
      <article key={JSON.stringify([item.documentId, item.chunkIndex])} className="space-y-2 break-words rounded-xl border p-4">
        <h3 className="text-sm font-semibold">{item.location}</h3>
        <p className={hint}>索引版本 {item.contentHash.slice(0, 12)} · 片段 {item.chunkIndex + 1}</p>
        <p className="whitespace-pre-wrap text-sm leading-6">{item.text}</p>
        {!result.detail && <button className={link} onClick={() => void lookup(item)}>查看索引原文</button>}
      </article>)}
  </section>
}

export function StudioAgenda({ projectId, go }: { projectId: string; go: (page: 'owner' | 'tasks') => void }) {
  const open = useSetAtom(studioModuleAtom)
  const settings = useSetAtom(settingsOpenAtom)
  const tab = useSetAtom(settingsTabAtom)
  const [state, set] = useAtom(useMemo(() => atom<{ rows?: StudioDeadline[]; error?: string }>({}), []))
  useEffect(() => {
    let revision = 0
    async function refresh() {
      const current = ++revision
      try {
        const rows = await window.electronAPI.paa.project.studioAgenda(projectId)
        if (current === revision) set({ rows })
      } catch {
        if (current === revision) set({ error: '项目日程读取失败，请检查项目状态。' })
      }
    }
    void refresh()
    const stop = window.electronAPI.paa.project.onProjectActivityChanged?.(refresh)
    const timer = setInterval(refresh, 30000)
    window.addEventListener('focus', refresh)
    return () => { revision++; stop?.(); clearInterval(timer); window.removeEventListener('focus', refresh) }
  }, [projectId, set])
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  return <section className="space-y-4">
    <h2 className="text-lg font-semibold">日程与自动化</h2>
    <p className={hint}>本项目的未结任务与 Owner 跟进 · {Intl.DateTimeFormat().resolvedOptions().timeZone}。跟进由本机执行，打开此页不会触发检查。</p>
    <div className="flex flex-wrap gap-2">
      <button className={link} onClick={() => go('owner')}>管理持续跟进</button>
      <button className={link} onClick={() => open({ projectId, view: 'calendar' })}>全部日程 ↗</button>
      <button className={link} onClick={() => { tab('calendar'); settings(true) }}>日历同步设置</button>
    </div>
    {state.error ? <p role="alert">{state.error}</p> : !state.rows ? <p role="status">正在读取日程…</p>
      : !state.rows.length && <p className={hint}>暂无任务期限或待处理的跟进。可在 Owner 中安排定时或文件到达后跟进。</p>}
    {state.rows?.map(item => {
      const task = item.kind === 'task'
      const time = new Date(item.dueAt)
      const late = item.dueAt < (task ? today.getTime() : Date.now())
      return <article key={item.kind + item.id} className="flex items-center gap-3 rounded-xl border p-4">
        <CalendarDays size={18} className="shrink-0 text-muted-foreground"/>
        <div className="min-w-0 flex-1 space-y-1">
          <p className={hint}>{item.label}</p>
          <h3 className="break-words text-sm font-semibold">{item.title}</h3>
          <p className={late ? 'text-xs text-amber-700 dark:text-amber-300' : hint}>{late && (task ? '已逾期 · ' : '已到检查时间 · ')}
            {task ? time.toLocaleDateString() : time.toLocaleString()}</p>
        </div>
        <button className={link} onClick={() => go(task ? 'tasks' : 'owner')}>{task ? '任务与成果' : '查看跟进'}</button>
      </article>
    })}
  </section>
}
