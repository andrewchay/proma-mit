import {useCallback, useEffect, useMemo, useRef} from 'react'
import {atom, useAtom, useAtomValue} from 'jotai'
import type {AgentEmployeeResult, RoomAgent, RoomEntry, RoomTeam, RoomTeamCommand} from '@gravitas/shared'
import {agentModelIdAtom} from '@/atoms/agent-atoms'
import {TeamButton} from './StudioHome'
import {ConfigPage, ConfigRow} from './StudioConfig'

const seats = ['analyst','reviewer'] as const
const names = { assistant:'项目助手', analyst:'数据分析', reviewer:'独立复核' }
type Seat = keyof typeof names
const link = 'gv-button gv-link'
type TeamData = {room:RoomTeam; employees:AgentEmployeeResult[]}

export function StudioPeople({entry,title,bindings,...actions}:{
  entry?:RoomEntry; title:string; bindings:()=>void; configure:()=>void; back:()=>void; assign:()=>void
}) {
  return <ConfigPage path={'AI 员工　 /　 '+title} title="项目成员" subtitle="点击成员切换档案。席位和读取权限只对当前项目、执行环境与身份生效。">
    {entry ? <Members entry={entry} {...actions}/> : <>
      <p>请先绑定或选择一个执行环境，再分配成员。</p>
      <button className={link} onClick={bindings}>管理执行环境</button><TeamButton/>
    </>}
  </ConfigPage>
}

function Members({entry,configure,back,assign}:{entry:RoomEntry;configure:()=>void;back:()=>void;assign:()=>void}) {
  const [seat,select] = useAtom(useMemo(()=>atom<Seat>('analyst'),[]))
  const [data,set] = useAtom(useMemo(()=>atom<TeamData|null>(null),[]))
  const [busy,lock] = useAtom(useMemo(()=>atom(false),[]))
  const [error,fail] = useAtom(useMemo(()=>atom(''),[]))
  const model = useAtomValue(agentModelIdAtom)
  const inFlight = useRef(false)
  const {projectId,workspaceId,accountRef} = entry
  const update = useCallback(async (command:RoomTeamCommand={kind:'read'}) => {
    if (inFlight.current) return
    inFlight.current=true
    lock(true)
    fail('')
    try {
      const api=window.electronAPI
      const room=await api.workbenchBrowser.team({projectId,workspaceId,accountRef},command)
      const employees=(await api.paa.agentEmployees.list()).filter(e=>{
        const ids=e.workspaceIds ?? (e.workspaceId?[e.workspaceId]:[])
        return e.enabled && e.runtime==='ai-sdk' && e.modelId && (!ids.length || ids.includes(workspaceId))
      })
      set({room,employees})
    } catch (e) {
      set(null)
      fail(e instanceof Error?e.message:'读取失败，请重新核对分工')
    } finally { inFlight.current=false;lock(false) }
  },[projectId,workspaceId,accountRef,set,lock,fail])
  useEffect(()=>{void update()},[update])
  if (!data) return error ? <div role="alert">{error} <button className={link} onClick={()=>void update()}>重新读取</button></div> : <p>正在读取项目成员…</p>
  const {room,employees}=data
  const {bindings,revision}=room
  const agent=seat==='assistant'?null:seat
  const member=agent?bindings[agent]:undefined
  const other=bindings[seat==='analyst'?'reviewer':'analyst']
  const profile=employees.find(e=>e.id===member?.id)
  const stale=member && (profile?.updatedAt!==member.updatedAt || profile.modelId!==member.modelId || profile.channelId!==member.channelId)
  const display=(s:Seat)=>s==='assistant'?names.assistant:bindings[s]?.name ?? names[s]
  const avatar=(s:Seat)=><span className="gv-face" data-seat={s}>{display(s)[0]}</span>
  const bind=(agent:RoomAgent,id:string)=>void update({kind:'bind',agent,employeeId:id||null,revision})
  const {analyst,reviewer}=bindings
  return <>
    <div className="gv-seg">{(['assistant',...seats] as const).map(s=><button className="gv-button" key={s} aria-pressed={seat===s} onClick={()=>select(s)}>{avatar(s)}{display(s)}</button>)}</div>
    <div className="gv-person">{avatar(seat)}<div><h2>{display(seat)}</h2>
      <small>{names[seat]} · {profile?.description || (agent?'只使用本轮确认的资料':'项目对话与成果整理')}</small></div></div>
    {agent ? <>
      <ConfigRow name="员工与使用模型" detail="选择后立即保存。改派将撤销旧筛选授权，取消待确认操作。">
        <select aria-label="分配员工" disabled={busy} value={member?.id ?? ''} onChange={e=>bind(agent,e.target.value)}>
          <option value="">临时只读席位</option>
          {member && !profile && <option disabled value={member.id}>{member.name} · 不可用</option>}
          {employees.map(e=><option key={e.id} value={e.id} disabled={other?.id===e.id}>{e.name} · {e.modelId}</option>)}
        </select>
      </ConfigRow>
      {stale && <p role="alert">员工配置已变化，请核对后重新分配。{profile && <button disabled={busy} className={link} onClick={()=>bind(agent,profile.id)}>重新绑定</button>}</p>}
      <ConfigRow name="可读取项目资料" detail="网页和文件限已选内容。以下权限按席位保存，撤销无法收回已发内容。">
        {(['sqlite','mcp'] as const).map(resource=>{
          const denied=!!room.deniedResources?.[agent]?.includes(resource)
          return <label className="flex items-center gap-1 text-xs" key={resource}>
            <input className="gv-switch" type="checkbox" checked={!denied} disabled={busy || (denied && room.paused)} onChange={()=>void update({kind:'resourceAccess',resource,agent,allow:denied,revision})}/>
            {resource==='sqlite'?'SQLite':'MCP'}</label>
        })}
      </ConfigRow>
      <ConfigRow name="操作权限" detail="独立阶段只提交判断。切换筛选仍要逐次确认。"><span className="gv-pill">只读核对</span></ConfigRow>
      <ConfigRow name="独立核对期间" detail="不加载私人记忆、技能、MCP 工具和其他成员的判断"><span className="gv-pill gv-ok">隔离</span></ConfigRow>
    </> : <ConfigRow name="项目助手" detail="会话模型在项目对话中选择，已完成的结果不变"><button className={link} onClick={back}>{model || '返回项目对话'}</button></ConfigRow>}
    <div className="gv-box"><h3>本轮双人分工</h3>
      {seats.map(s=><ConfigRow key={s} icon={avatar(s)} name={bindings[s]?display(s)+' · '+names[s]:names[s]} detail={bindings[s]?.modelId ?? '临时只读席位'}>
        <button className={link} onClick={()=>select(s)}>选择</button></ConfigRow>)}
      {analyst && reviewer && <span className={'gv-pill '+(analyst.modelId===reviewer.modelId?'gv-amber':'gv-ok')}>{analyst.modelId===reviewer.modelId?'两人使用同一模型':'两种不同模型'}</span>}
    </div>
    {member && <ConfigRow name="绑定的能力版本" detail={member.capabilityIds.join('、') || '未绑定能力版本'}><span className="gv-pill">{member.role}</span></ConfigRow>}
    <p className="gv-caption">{entry.workspace} · {accountRef?'第二身份':'默认身份'} · 仅列出有模型的可用 AI SDK 员工。编辑全局档案会影响其他项目。</p>
    <div className="gv-actions"><button className="gv-button gv-primary" disabled={busy} onClick={assign}>确认分工并继续</button>
      <button className={link} onClick={back}>返回工作台</button>
      <button className={link} onClick={configure}>模型管理</button>
      <TeamButton afterClose={()=>void update()}/>
    </div>
  </>
}
