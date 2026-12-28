import {useEffect,useMemo,useRef} from 'react'
import {atom,useAtom,useAtomValue,useSetAtom} from 'jotai'
import {Activity,Boxes,FileSpreadsheet} from 'lucide-react'
import type {RoomEntry} from '@gravitas/shared'
import {settingsOpenAtom,settingsTabAtom,type SettingsTab} from '@/atoms/settings-tab'
import {currentAgentWorkspaceIdAtom} from '@/atoms/agent-atoms'
import {mcpInventory,boundedRead,probeService,type InventoryItem} from '../settings/settings-scope'
import {sources} from '../settings/SystemHealth'
import {ConfigPage,ConfigRow} from './StudioConfig'

async function inventory(id:string|null|undefined) {
  if(!id)return null
  const api=window.electronAPI
  const workspace=(await boundedRead(()=>api.listAgentWorkspaces())).find(w=>w.id===id)
  if(!workspace)throw Error('环境不可用')
  const servers=mcpInventory(await boundedRead(()=>api.getWorkspaceMcpConfig(workspace.slug))).filter(s=>s.name!=='memos-cloud')
  return {workspace,servers}
}

function Source({source,edit}:{source:typeof sources[number];edit:()=>void}) {
  const [label,id,read]=source
  const [status,set]=useAtom(useMemo(()=>atom('读取中…'),[]))
  useEffect(()=>{
    let live=true
    void boundedRead(read).catch(()=>'状态读取失败，请刷新').then(text=>{if(live)set(text)})
    return ()=>{live=false}
  },[read,set])
  return <ConfigRow icon={<span className="gv-tile"><Boxes size={18}/></span>} name={id==='channels'?'模型服务':label} detail={status}>
    <button className="gv-button gv-link" onClick={edit}>管理{label}</button>
  </ConfigRow>
}

type Report=Awaited<ReturnType<typeof probeService>>|'busy'
function Diagnostics({id,open,back,project,models}:{id?:string|null;open:(tab:SettingsTab)=>void;back:()=>void;project?:boolean;models?:()=>void}) {
  const [data,set]=useAtom(useMemo(()=>atom<Awaited<ReturnType<typeof inventory>>|'error'|undefined>(undefined),[]))
  const [results,change]=useAtom(useMemo(()=>atom(new Map<string,Report>()),[]))
  const [revision,refresh]=useAtom(useMemo(()=>atom(0),[]))
  const pending=useRef(new Set<string>())
  // biome-ignore lint/correctness/useExhaustiveDependencies: 手动刷新也需要重新加载同一环境
  useEffect(()=>{
    let live=true
    set(undefined)
    change(new Map())
    void inventory(id).then(v=>{if(live)set(v)}).catch(()=>{if(live)set('error')})
    return ()=>{live=false}
  },[id,revision,set,change])
  const update=(key:string,v:Report)=>change(old=>new Map(old).set(key,v))
  async function probe(server:InventoryItem) {
    if(!data || data==='error'||pending.current.has(server.name))return
    pending.current.add(server.name)
    update(server.name,'busy')
    const report=await probeService(data.workspace.slug,server)
    pending.current.delete(server.name)
    update(server.name,report)
  }
  const faults=[...results.values()].filter(r=>r!=='busy'&&!r.ok).length
  const busy=[...results.values()].includes('busy')
  return <ConfigPage path="全局配置　 /　 运行诊断" title="系统健康" subtitle="刷新只读取状态。单项测试不会重新发送消息或提交任务。">
    <div className="gv-box gv-summary">
      <span className={faults?"gv-tile gv-warn":"gv-tile"}><Activity size={18}/></span>
      <div className="grow"><h2>{faults?faults+' 项服务异常':data===undefined?'读取中…':data==='error'?'工具状态读取失败':data?data.workspace.name+' · '+data.servers.length+' 项服务':'未选择执行环境'}</h2>
        <small>{faults?'仅检查选定服务，项目对话仍保留':'本地仅检查命令，远程测试将使用已保存的连接信息'}</small></div>
      <button className="gv-button gv-outline" disabled={busy} onClick={()=>refresh(n=>n+1)}>重新检测</button>
    </div>
    {data && data!=='error' && data.servers.map(server=>{
      const {name,type,enabled}=server
      const result=results.get(name)
      const done=result && result!=='busy'?result:null
      return <section key={name}>
        <ConfigRow icon={<span className="gv-tile"><FileSpreadsheet size={18}/></span>} name={name+' MCP'} detail={done?.text??(type==='stdio'?'本地命令':'远程连接')}>
          <span role="status" className={'gv-pill '+(done?.ok?'gv-ok':done?'gv-warn':'')}>{done?done.ok?'检查通过':'异常':result?'检查中…':enabled?'未检查':'已停用'}</span>
        </ConfigRow>
        {done?.ok && <div className="gv-call gv-info">{type==="stdio"?"已找到本地命令，服务启动和数据读取仍需到原任务验证。":"连接测试通过，数据读取仍需到原任务验证。"}不会自动重复提交。</div>}
        {done&&!done.ok && <div className="gv-call gv-warn">请在 MCP 配置中修正当前服务，然后单独复测。其他服务不会重启。</div>}
        <div className="gv-actions">
          {enabled && <button className="gv-button gv-primary" aria-label={(done?'重新检查 ':type==='stdio'?'检查命令 ':'测试连接 ')+name} disabled={result==='busy'} onClick={()=>void probe(server)}>
            {done?'重新检查':type==='stdio'?'检查命令':'测试连接'}</button>}
          <button className="gv-button gv-link" onClick={()=>open('mcp')}>管理 MCP</button>
          {project && <button className="gv-button gv-link" onClick={back}>返回原任务</button>}
        </div>
      </section>
    })}
    <section key={revision}>{[sources[1],sources[0],...sources.slice(2)].map(source=><Source key={source[1]} source={source}
      edit={source[1]==='channels' && models?models:()=>open(source[1])}/>)}</section>
    <div className="gv-actions"><button className="gv-button gv-outline" onClick={back}>{project?'返回工作台':'返回首页'}</button>
      <button className="gv-button gv-link" onClick={()=>open('health')}>全部诊断</button>
      <button className="gv-button gv-link" onClick={()=>open('performance')}>性能监控</button></div>
  </ConfigPage>
}

export function StudioHealth({entry,project,back,models}:{entry?:RoomEntry;project?:boolean;back:()=>void;models?:()=>void}) {
  const selected=useAtomValue(currentAgentWorkspaceIdAtom)
  const id=project?entry?.workspaceId:selected
  const [overlay,show]=useAtom(settingsOpenAtom)
  const tab=useSetAtom(settingsTabAtom)
  return overlay?null:<Diagnostics key={id} id={id} open={key=>{tab(key);show(true)}} back={back} project={project} models={models}/>
}
