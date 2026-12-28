import { useEffect, useMemo, useRef } from 'react'
import { atom, useAtom, useSetAtom } from 'jotai'
import { CalendarDays, Search } from 'lucide-react'
import type { StudioDeadline, StudioPassage } from '@gravitas/shared'
import { settingsOpenAtom, settingsTabAtom } from '@/atoms/settings-tab'
import { ProjectKnowledgePanel } from '../projects/ProjectKnowledgePanel'
import {ConfigPage,ConfigRow} from './StudioConfig'
import {filename,TabIcon} from './StudioBoard'
import { studioModuleAtom } from './StudioDomains'

const link = 'rounded-lg bg-muted px-3 py-2 text-xs font-medium hover:bg-muted-foreground/15'
const hint = 'text-xs leading-5 text-muted-foreground'

export function StudioLibrary({ projectId, room, docs, failed, show, back }: {
  projectId:string; room:()=>void; docs:StudioPassage[]; failed:boolean; show:(id:string)=>void; back:()=>void
}) {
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
  return <ConfigPage path="Gravitas　 /　 个人空间" title="资料与知识库" subtitle="仅显示本项目已关联且启用的本地目录。打开索引原文后可继续提问。">
    {!manage && <form className="flex gap-2" onSubmit={e => { e.preventDefault(); void lookup() }}>
      <input type="search" aria-label="搜索项目资料" className="min-w-0 flex-1 rounded-lg border bg-background px-3 py-2 text-sm"
        value={query} maxLength={200} onChange={e => { change(e.target.value); reset() }} placeholder="搜索本项目的索引内容"/>
      <button className="gv-button gv-primary" disabled={!query.trim() || result.busy}>
        <Search className="mr-1 inline" size={14}/>检索</button>
    </form>}
    {!manage && !result.rows && !result.detail && !result.busy && !result.error && <>
      {failed ? <p role="alert">资料索引暂不可用</p> : !docs.length && <p className="gv-call gv-info">暂无可浏览的项目资料，可先管理知识库关联。</p>}
      {docs.map(doc=><ConfigRow key={doc.documentId} icon={<TabIcon doc={doc}/>} name={filename(doc)} detail={'本地文件 · 索引版本 '+doc.contentHash.slice(0,12)}>
        <button className="gv-button gv-link" aria-label={'打开 '+filename(doc)} onClick={()=>show(doc.documentId)}>打开</button>
      </ConfigRow>)}
    </>}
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
    <div className="gv-actions">
      <button className="gv-button gv-outline" onClick={back}>返回工作台</button>
      <button className={link} onClick={room}>网页、文件与快照</button>
      <button className={link} aria-expanded={manage} onClick={() => { reset(); toggle(!manage) }}>{manage ? '收起关联管理' : '管理知识库关联'}</button>
      <button className={link} onClick={() => { reset(); open({ projectId, view: 'knowledge' }) }}>全部知识库 ↗</button>
    </div>
    {manage && <div className="rounded-xl border p-4"><ProjectKnowledgePanel projectId={projectId}/></div>}
  </ConfigPage>
}

export function StudioAgenda({ projectId, go, back }: { back:()=>void; projectId: string; go: (page: 'owner' | 'tasks') => void }) {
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
  return <ConfigPage path="Gravitas　 /　 个人空间" title="日程与自动化" subtitle={'本项目的未结任务与 Owner 跟进 · '+Intl.DateTimeFormat().resolvedOptions().timeZone+'。打开此页不会触发检查。'}>
    <div className="gv-panel"><h2>项目跟进</h2>
    {state.error ? <p role="alert">{state.error}</p> : !state.rows ? <p role="status">正在读取日程…</p>
      : !state.rows.length && <p className={hint}>暂无任务期限或待处理的跟进。可在 Owner 中安排定时或文件到达后跟进。</p>}
    {state.rows?.map(item => {
      const task = item.kind === 'task'
      const time = new Date(item.dueAt)
      const late = item.dueAt < (task ? today.getTime() : Date.now())
      return <ConfigRow key={item.kind+item.id} icon={<span className="gv-tile"><CalendarDays size={18}/></span>}
        name={item.title} detail={<span className={late?'text-amber-700 dark:text-amber-300':''}>{item.label} · {late && (task?'已逾期 · ':'已到检查时间 · ')}
          {task?time.toLocaleDateString():time.toLocaleString()}</span>}>
        <button className="gv-button gv-outline" onClick={()=>go(task?'tasks':'owner')}>{task?'任务与成果':'查看跟进'}</button>
      </ConfigRow>
    })}
    <ConfigRow name="日历同步" detail="管理本机日历连接"><button className="gv-button gv-link" onClick={()=>{tab('calendar');settings(true)}}>日历同步设置</button></ConfigRow>
    </div>
    <div className="gv-actions">
      <button className="gv-button gv-outline" onClick={back}>返回工作台</button>
      <button className="gv-button gv-link" onClick={()=>go('owner')}>管理持续跟进</button>
      <button className="gv-button gv-link" onClick={()=>open({projectId,view:'calendar'})}>全部日程 ↗</button>
    </div>
  </ConfigPage>
}
