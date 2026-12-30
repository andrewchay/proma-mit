import {useMemo,useRef} from 'react'
import {atom,useAtom,useAtomValue,useSetAtom} from 'jotai'
import {activeViewAtom,enterStudioAtom,homePageAtom} from '@/atoms/active-view'
import {enabledDevModulesAtom,isViewVisible} from '@/atoms/dev-gate'
import {directory} from '@/atoms/settings-directory'
import {settingsOpenAtom,settingsTabAtom} from '@/atoms/settings-tab'
import source from '../../../../../../docs/plans/gravitas-2/Gravitas-2.0-Migration.md?raw'
import {coverage,filterMigration,migrationRows,type Destination} from './studio-migration'
import {ConfigPage} from './StudioConfig'

const rows=migrationRows(source)
type Row=typeof rows[number]
type Props={back:()=>void; projects?:{id:string;title:string}[]; jump?:(page:Destination,id:number)=>void}

function Actions({row,projects,jump,close}:Omit<Props,'back'>&{row:Row;close:()=>void}) {
  const modules=useAtomValue(enabledDevModulesAtom)
  const show=useSetAtom(settingsOpenAtom)
  const tab=useSetAtom(settingsTabAtom)
  const view=useSetAtom(activeViewAtom)
  const enter=useSetAtom(enterStudioAtom)
  const landing=useSetAtom(homePageAtom)
  const route=row.route
  const button='gv-button gv-primary'
  if(!route||'hidden' in route)return <p>保留历史记录，未恢复独立入口。</p>
  if('settings' in route)return route.settings.map(key=><button className={button} key={key} onClick={()=>{close();tab(key);show(true)}}>
    打开{directory.find(([id])=>id===key)?.[2]}</button>)
  if('home' in route)return <button className={button} onClick={()=>{close();landing(route.home)}}>打开{route.home==='talk'?'对话':'项目'}</button>
  if('view' in route)return <button className={button} onClick={()=>{close();view(route.view)}}>打开{route.view==='projects'?'项目管理':'全部工作分析'}</button>
  if(!isViewVisible(route.domain??route.project,modules))return <p>当前版本未开放此功能。</p>
  if(jump)return <button className={button} onClick={()=>{close();jump(route.project,row.id)}}>在当前项目打开</button>
  if(!projects?.length)return <button className={button} onClick={()=>{close();view('projects')}}>打开项目管理</button>
  return <><p className="w-full">选择项目后前往对应页面</p>
    {projects.map(p=><button key={p.id} className="gv-button gv-outline" onClick={()=>{close();enter(p.id,route.project)}}>{p.title}</button>)}</>
}

export function StudioMigration({back,...props}:Props) {
  const [query,search]=useAtom(useMemo(()=>atom(''),[]))
  const [group,choose]=useAtom(useMemo(()=>atom<typeof coverage[number]>('全部'),[]))
  const [selected,select]=useAtom(useMemo(()=>atom<Row|null>(null),[]))
  const dialog=useRef<HTMLDialogElement>(null)
  const list=filterMigration(rows,query,group)
  const open=(row:Row)=>{select(row);dialog.current?.showModal()}
  const close=()=>dialog.current?.close()
  return <ConfigPage path="Gravitas　 /　 2.0" title="旧功能迁移台账" subtitle="点击条目查看新入口和正式验收要求。覆盖标识仅指演示原型。">
    <input type="search" aria-label="搜索旧功能" placeholder="按旧名称、去向或验收内容查找" value={query} onChange={e=>search(e.target.value)}/>
    <div className="gv-insight"><div className="gv-topic">{coverage.map(value=><button className="gv-button" key={value} aria-pressed={group===value}
      onClick={()=>choose(value)}>{value} {filterMigration(rows,'',value).length}</button>)}</div></div>
    <div className="gv-migration" key={group+query}>
      <table aria-label="旧功能迁移台账"><thead><tr>{['序号','旧功能','新位置','决策','原型','正式迁移验收'].map(label=><th key={label}>{label}</th>)}</tr></thead>
        <tbody>{list.map(row=><tr key={row.id} onClick={()=>open(row)}>
          <td>{row.id}</td><td><button className="text-left" onClick={e=>{e.stopPropagation();open(row)}}>{row.name}</button></td>
          <td>{row.path}</td><td>{row.decision}</td><td><span className={'gv-pill '+(row.level==='流程'?'gv-ok':'')}>{row.level}</span></td><td>{row.check}</td>
        </tr>)}</tbody>
      </table>
    </div>
    {!list.length && <p role="status" className="gv-call gv-info">没有匹配项，请更换筛选或搜索词。</p>}
    <button className="gv-button gv-outline mt-4" onClick={back}>{props.jump?'返回工作台':'返回首页'}</button>
    <dialog className="gv-dialog titlebar-no-drag" ref={dialog} aria-labelledby="gv-mapping">
      <button className="gv-button float-right" onClick={close}>关闭详情</button>
      {selected && <><h2 id="gv-mapping">{selected.name}</h2><p>{selected.path}</p>
        <p className="gv-caption">正式验收要求</p><p>{selected.check}</p>
        <div className="gv-actions"><Actions {...props} row={selected} close={close}/></div></>}
    </dialog>
  </ConfigPage>
}
