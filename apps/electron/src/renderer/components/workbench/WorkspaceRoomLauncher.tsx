import { useEffect } from 'react'
import type { RoomEntry } from '@gravitas/shared'
import { useSetAtom } from 'jotai'
import { roomWatchTarget, useRoomField } from './WorkspaceRoomPanel'

const label = (item: RoomEntry) => item.project + ' · ' + item.workspace + (item.accountRef ? ' · 第二身份' : '')

export function WorkspaceRoomLauncher({onStart, onProjects, onIssues}: {
  onIssues?:(entries:RoomEntry[])=>void
  onStart: (entry:RoomEntry)=>void
  onProjects: ()=>void
}) {
  const setTarget=useSetAtom(roomWatchTarget)
  const [options,setOptions] = useRoomField<RoomEntry[]>([])
  const [expanded,setExpanded] = useRoomField(false)
  const [error,setError] = useRoomField(false)
  const list = window.electronAPI?.workbenchBrowser?.rooms
  useEffect(()=>{
    if (!list) return
    let live = true
    let generation=0
    const refresh=()=>{
      const request=++generation
      void list().then(entries=>{
        if (live && request===generation) {setOptions(entries);onIssues?.(entries.filter(item=>item.watchIssue));setError(false)}
      }).catch(()=>{if(live && request===generation){setOptions([]);onIssues?.([]);setError(true)}})
    }
    refresh()
    const timer=setInterval(refresh,expanded?15_000:60_000)
    window.addEventListener('focus',refresh)
    return ()=>{live=false;clearInterval(timer);window.removeEventListener('focus',refresh)}
  },[list,expanded,setOptions,setError,onIssues])
  if (!list) return null
  const recent = options[0]
  const issues=options.filter(item=>item.watchIssue)
  const open=(item:RoomEntry)=>{setTarget(item.watchIssue??null);onStart(item)}
  const pending = options.filter(item=>item.needsReview)
  return <div className="relative flex gap-1 text-xs">
    {recent?.updatedAt && <button className="max-w-44 truncate rounded-lg bg-primary px-3 py-1.5 text-primary-foreground"
      aria-label="继续协同" title={label(recent)} onClick={()=>open(recent)}>继续协同 · {recent.project}</button>}
    {!!issues.length && <button className="rounded-lg border border-amber-600 px-2 py-1.5"
      title={label(issues[0]!)} onClick={()=>issues.length===1?open(issues[0]!):setExpanded(true)}>
      检查中断 · {issues.length}</button>}
    {!!pending.length && <button className="rounded-lg border border-amber-600/50 px-2 py-1.5"
      title={label(pending[0]!)} onClick={()=>pending.length===1 ? open(pending[0]!) : setExpanded(true)}>
      报告待复核 · {pending.length}</button>}
    <button className="rounded-lg bg-muted px-2.5 py-1.5 text-foreground" aria-expanded={expanded}
      onClick={()=>setExpanded(!expanded)}>项目协同</button>
    {expanded && <section aria-label="选择协同项目"
      className="absolute right-0 top-full z-20 mt-1 max-h-72 w-72 max-w-[80vw] space-y-1 overflow-auto rounded-xl bg-card p-2 shadow-lg ring-1 ring-border">
      <div className="flex justify-between p-2"><strong>选择项目和执行环境</strong>
        <button onClick={()=>setExpanded(false)}>关闭</button>
      </div>
      {error && <p role="alert">无法加载项目绑定，请重试</p>}
      {!error && !options.length && <p className="p-2 text-muted-foreground">先创建项目并绑定一个工作区，即可邀请成员。</p>}
      {options.map(item=><button key={JSON.stringify([item.projectId,item.workspaceId,item.accountRef])}
        className="block w-full break-words rounded-lg p-2 text-left hover:bg-muted" onClick={()=>open(item)}>
        <span className="font-medium">{item.project}{item.watchIssue && ' · 检查中断'}{item.needsReview && ' · 报告待复核'}</span>
        <span className="block text-muted-foreground">{item.workspace} · {item.accountRef?'第二身份':'默认身份'}
          {item.updatedAt ? ' · '+new Date(item.updatedAt).toLocaleDateString() : ' · 新协同'}</span>
      </button>)}
      <button className="p-2 text-primary" onClick={onProjects}>管理项目与工作区</button>
    </section>}
  </div>
}
