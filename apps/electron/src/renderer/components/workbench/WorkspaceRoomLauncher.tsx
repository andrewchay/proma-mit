import { useEffect, useRef } from 'react'
import type { RoomEntry } from '@gravitas/shared'
import { useRoomField } from './WorkspaceRoomPanel'

const label = (item: RoomEntry) => item.project + ' · ' + item.workspace + (item.accountRef ? ' · 第二身份' : '')

export function WorkspaceRoomLauncher({onStart, onProjects}: {
  onStart: (entry:RoomEntry)=>void
  onProjects: ()=>void
}) {
  const [options,setOptions] = useRoomField<RoomEntry[]>([])
  const [expanded,setExpanded] = useRoomField(false)
  const [error,setError] = useRoomField(false)
  const requested = useRef(false)
  const list = window.electronAPI?.workbenchBrowser?.rooms
  useEffect(()=>{
    if (!list || (!expanded && requested.current)) return
    let live = true
    void list().then(entries=>{
      if (live) {requested.current=true; setOptions(entries);setError(false)}
    }).catch(()=>{if(live){setOptions([]);setError(true)}})
    return ()=>{live=false}
  },[list,expanded,setOptions,setError])
  if (!list) return null
  const recent = options[0]
  return <div className="relative flex gap-1 text-xs">
    {recent?.updatedAt && <button className="max-w-44 truncate rounded-lg bg-primary px-3 py-1.5 text-primary-foreground"
      aria-label="继续协同" title={label(recent)} onClick={()=>onStart(recent)}>继续协同 · {recent.project}</button>}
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
        className="block w-full break-words rounded-lg p-2 text-left hover:bg-muted" onClick={()=>onStart(item)}>
        <span className="font-medium">{item.project}</span>
        <span className="block text-muted-foreground">{item.workspace} · {item.accountRef?'第二身份':'默认身份'}
          {item.updatedAt ? ' · '+new Date(item.updatedAt).toLocaleDateString() : ' · 新协同'}</span>
      </button>)}
      <button className="p-2 text-primary" onClick={onProjects}>管理项目与工作区</button>
    </section>}
  </div>
}
