import {useEffect,useMemo} from 'react'
import {atom,useAtom,useAtomValue,useSetAtom} from 'jotai'
import {Blocks, FileSpreadsheet, Plane, Puzzle} from 'lucide-react'
import type {RoomEntry} from '@gravitas/shared'
import {settingsOpenAtom,settingsTabAtom,type SettingsTab} from '@/atoms/settings-tab'
import {currentAgentWorkspaceIdAtom} from '@/atoms/agent-atoms'
import {mcpInventory,boundedRead} from '../settings/settings-scope'
import {StudioDomains} from './StudioDomains'
import {ConfigPage, ConfigRow} from './StudioConfig'

const filters=['全部','外部应用','MCP','Skill']
type Item={name:string;detail:string;state:string;tab:SettingsTab;kind:number;active?:boolean}
async function catalog(id?:string|null) {
  const api=window.electronAPI
  const readBots=async(name:string,tab:'feishu'|'dingtalk'):Promise<Item>=>{
    const item={name,tab,kind:1,detail:'消息与机器人'}
    try {
      const {bots}=await boundedRead<{bots:Record<string,{status:string}>}>(()=>tab==='feishu'?api.getFeishuMultiStatus():api.getDingTalkMultiStatus())
      const all=Object.values(bots)
      const count=all.filter(b=>b.status==='connected').length
      return {...item,state:all.some(b=>b.status==='error')?'连接异常':count?'已连接 '+count+'/'+all.length:all.length?'未连接':'未配置',active:count>0 && count===all.length}
    } catch {return {...item,state:'状态读取失败'}}
  }
  const workspace=id?await boundedRead(()=>api.listAgentWorkspaces()).then(rows=>rows.find(w=>w.id===id)).catch(()=>null):null
  const tools=async(kind:2|3):Promise<Item[]>=>{
    const name=filters[kind]!
    const tab=kind===2?'mcp':'agent'
    const fallback={kind,name,tab,detail:'执行环境配置'} as const
    if(!workspace)return [{...fallback,state:id?'环境不可用':'未选择环境'}]
    try {
      const rows:Item[]=kind===2
        ?mcpInventory(await boundedRead(()=>api.getWorkspaceMcpConfig(workspace.slug))).filter(s=>s.name!=='memos-cloud').map(s=>({
          kind,name:s.name,tab,detail:'MCP · '+s.type,state:s.enabled?'已启用 · 未检测':'已停用',
        }))
        :(await boundedRead(()=>api.getWorkspaceSkills(workspace.slug))).map(s=>({
          kind,name:s.name,tab,detail:'Skill · '+s.slug,state:s.enabled?'已启用':'已停用',active:s.enabled,
        }))
      return rows.length?rows:[{...fallback,state:'未配置'}]
    } catch {return [{...fallback,state:'状态读取失败'}]}
  }
  const [feishu,ding,mcp,skills]=await Promise.all([readBots('飞书','feishu'),readBots('钉钉','dingtalk'),tools(2),tools(3)])
  return {items:[feishu,ding,...mcp,...skills],name:workspace?.name}
}

export function StudioCatalog({entry,project,permissions,back,health,domains}:{domains?:()=>void;health:()=>void;entry?:RoomEntry;project?:boolean;permissions?:()=>void;back:()=>void}) {
  const selected=useAtomValue(currentAgentWorkspaceIdAtom)
  const id=project?entry?.workspaceId:selected
  const [filter,choose]=useAtom(useMemo(()=>atom(0),[]))
  const [data,set]=useAtom(useMemo(()=>atom<Awaited<ReturnType<typeof catalog>>|null>(null),[]))
  const [overlay,show]=useAtom(settingsOpenAtom)
  const tab=useSetAtom(settingsTabAtom)
  const open=(key:SettingsTab)=>{tab(key);show(true)}
  useEffect(()=>{
    if(overlay)return
    let live=true
    set(null)
    void catalog(id).then(next=>{if(live)set(next)})
    return ()=>{live=false}
  },[id,overlay,set])
  const rows=data?.items.filter(row=>!filter||row.kind===filter)
  return <ConfigPage path="全局配置　 /　 连接与工具" title="应用与能力" subtitle="在这里管理连接，在项目中限定用途。">
    <div className="gv-seg">{filters.map((t,i)=><button key={t} className="gv-button" aria-pressed={i===filter} onClick={()=>choose(i)}>{t}</button>)}</div>
    {!rows && <p role="status">正在读取连接和工具…</p>}
    {rows?.filter((row,i)=>filter||i<2||rows.findIndex(r=>r.kind===row.kind)===i).map((row,i)=>{
      const Icon=row.kind===1?Plane:row.kind===2?FileSpreadsheet:Puzzle
      return <ConfigRow key={row.tab+i} name={row.name} detail={row.detail} icon={<span className={'gv-tile '+(row.kind===1?'gv-blue':'')}><Icon size={18}/></span>}>
        <span className={'gv-pill '+(row.active?'gv-ok':'')}>{row.state}</span>
        <button className="gv-button gv-link" aria-label={'管理 '+row.name} onClick={()=>open(row.tab)}>管理</button>
      </ConfigRow>
    })}
    {rows && !filter && rows.length>4 && <small className="gv-caption">另有 {rows.length-4} 项，请切换 MCP 或 Skill 查看全部。</small>}
    <h2 className="gv-section">{project?'本项目可用范围':'当前执行环境'}</h2>
    <div className="gv-call gv-info">{data?.name ?? '未选择执行环境'} · 同一环境的项目共用工具配置。启用连接不会授予操作权限。</div>
    <div className="gv-actions">
      {permissions && <button className="gv-button gv-outline" onClick={permissions}>管理项目权限</button>}
      <button className="gv-button gv-link" onClick={health}>查看系统健康</button>
      <button className="gv-button gv-link" onClick={()=>open('apps')}><Blocks size={15}/>全部工具配置</button>
      <button className="gv-button gv-link" onClick={back}>{project?'返回工作台':'返回首页'}</button>
    </div>
    {!filter && (domains?<ConfigRow name="领域应用" detail="固定到项目、起草待办或打开已有应用"><button className="gv-button gv-link" onClick={domains}>查看领域应用</button></ConfigRow>:<StudioDomains/>)}
  </ConfigPage>
}
