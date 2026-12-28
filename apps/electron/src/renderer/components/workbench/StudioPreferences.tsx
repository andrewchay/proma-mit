import {useMemo} from 'react'
import {atom,useAtom,useSetAtom} from 'jotai'
import {directory,preferences,searchSettings,type SettingsTab} from '@/atoms/settings-directory'
import {settingsOpenAtom,settingsTabAtom} from '@/atoms/settings-tab'
import {ConfigPage,ConfigRow} from './StudioConfig'

type Group=typeof preferences[number]
export function StudioPreferences({project,back,go}:{project?:boolean;back:()=>void;go:(page:'health'|'catalog'|'ledger')=>void}) {
  const [group,choose]=useAtom(useMemo(()=>atom<Group>(preferences[0]),[]))
  const [query,search]=useAtom(useMemo(()=>atom(''),[]))
  const tab=useSetAtom(settingsTabAtom)
  const show=useSetAtom(settingsOpenAtom)
  const open=(id:SettingsTab)=>{tab(id);show(true)}
  const rows=searchSettings(query)
  const link=(id:SettingsTab,name:string)=> <button className="gv-button gv-link" aria-label={'打开 '+name} onClick={()=>open(id)}>打开 →</button>
  return <ConfigPage path="Gravitas　 /　 个人空间" title="设置与账户" subtitle="搜索新旧名称，或从七组偏好中调整。">
    <input type="search" aria-label="搜索设置" placeholder="搜索设置、Skill、MCP、飞书或内观…" value={query} onChange={e=>search(e.target.value)}/>
    {query.trim() && <div aria-label="搜索结果">{rows.length?rows.map(([id,category,name])=>
      <ConfigRow key={id} name={name} detail={category}>{link(id,name)}</ConfigRow>
    ):<div role="status" className="gv-call gv-info">没有匹配项。可尝试 MCP、飞书、内观。</div>}</div>}
    <div className="gv-insight">
      <div className="gv-topic">{preferences.map(label=><button className="gv-button" key={label} aria-pressed={group===label} onClick={()=>{search('');choose(label)}}>{label}</button>)}</div>
      <section className="gv-panel"><h2>{group}</h2>
        {directory.filter(([,category])=>category===group).map(([id,,name,description])=>
          <ConfigRow key={id} name={name} detail={description}>{link(id,name)}</ConfigRow>)}
        {group==='高级与关于' && <ConfigRow name="旧功能去哪了" detail="查阅逐项迁移台账"><button className="gv-button gv-link" onClick={()=>go('ledger')}>查阅台账</button></ConfigRow>}
      </section>
    </div>
    <div className="gv-actions">
      <button className="gv-button gv-outline" onClick={back}>{project?'返回工作台':'返回首页'}</button>
      <button className="gv-button gv-link" onClick={()=>go('catalog')}>管理应用与能力</button>
      <button className="gv-button gv-link" onClick={()=>go('health')}>查看系统健康</button>
    </div>
  </ConfigPage>
}
