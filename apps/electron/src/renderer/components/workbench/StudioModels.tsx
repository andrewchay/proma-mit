import { useEffect, useMemo } from 'react'
import { atom, useAtom, useAtomValue, useSetAtom } from 'jotai'
import { DEFAULT_AGENT_RUNTIME, getAgentProviderProtocol, type RoomEntry } from '@gravitas/shared'
import { agentChannelIdAtom, agentModelIdAtom } from '@/atoms/agent-atoms'
import { settingsTabAtom, settingsOpenAtom, type SettingsTab } from '@/atoms/settings-tab'
import { getAgentRuntimeChannelIds } from '../../../types/agent-runtime-channels'
import { formatWorkbenchUsd as usd } from '../projects/project-owner-workbench-model'
import { ConfigPage, ConfigRow } from './StudioConfig'

async function readModels(projectId:string, entry?:Pick<RoomEntry,'projectId'|'workspaceId'|'accountRef'>) {
  const api=window.electronAPI
  const [settings,channels,team,work]=await Promise.all([
    api.getSettings(),api.listChannels(),
    entry && api.workbenchBrowser.team(entry,{kind:'read'}).catch(()=>null),
    api.paa.project.getOwnerWorkbench({projectId}).catch(()=>null),
  ])
  const runtime=settings.agentRuntime ?? DEFAULT_AGENT_RUNTIME
  const ids=getAgentRuntimeChannelIds(channels,settings.agentChannelIds ?? [],runtime)
  const choices=channels.filter(c=>ids.includes(c.id)).flatMap(c=>c.models.filter(m=>m.enabled).map(m=>({
    key:JSON.stringify([c.id,m.id]),channelId:c.id,modelId:m.id,label:c.name+' · '+m.id,
  })))
  return {
    choices,team,runtime,channels:channels.map(({id,provider,name,enabled,updatedAt})=>({id,provider,name,enabled,updatedAt})),
    owner:work?.ok && work.value.projectId===projectId?work.value:null,
  }
}

const link='gv-button gv-link'
export function StudioModels({projectId,entry,people,owner,back}:{
  projectId:string;entry?:RoomEntry;people:()=>void;owner:()=>void;back:()=>void
}) {
  const [data,set] = useAtom(useMemo(()=>atom<Awaited<ReturnType<typeof readModels>>|null>(null),[]))
  const [advanced,toggle] = useAtom(useMemo(()=>atom(false),[]))
  const [selected,pick] = useAtom(useMemo(()=>atom(''),[]))
  const [busy,lock] = useAtom(useMemo(()=>atom(false),[]))
  const [notice,notify] = useAtom(useMemo(()=>atom({text:'',failed:false}),[]))
  const say = useMemo(()=> (text:string,failed=false) => notify({text,failed}),[notify])
  const [version,refresh] = useAtom(useMemo(()=>atom(0),[]))
  const [channel,saveChannel] = useAtom(agentChannelIdAtom)
  const [model,saveModel] = useAtom(agentModelIdAtom)
  const open=useSetAtom(settingsOpenAtom)
  const tab=useSetAtom(settingsTabAtom)
  const overlay=useAtomValue(settingsOpenAtom)
  function configure(id:SettingsTab){tab(id);open(true)}
  const {workspaceId,accountRef}=entry ?? {}
  useEffect(()=>{
    if(overlay) return
    const task = { version, live:true }
    set(null)
    say('')
    void readModels(projectId,workspaceId?{projectId,workspaceId,accountRef}:undefined).then(next=>{if(task.live)set(next)}).catch(()=>{if(task.live)say('无法读取模型设置',true)})
    return ()=>{task.live=false}
  },[projectId,workspaceId,accountRef,overlay,version,set,say])
  const current=data?.choices.find(c=>c.channelId===channel && c.modelId===model)
  const provider=data?.channels.find(c=>c.id===(selected||channel)) ?? data?.channels[0]
  async function choose(key:string) {
    const next=data?.choices.find(c=>c.key===key)
    if(!next || busy)return
    lock(true)
    try {
      const saved=await window.electronAPI.updateSettings({agentChannelId:next.channelId,agentModelId:next.modelId})
      saveChannel(saved.agentChannelId ?? null)
      saveModel(saved.agentModelId ?? null)
      const applied=saved.agentChannelId===next.channelId && saved.agentModelId===next.modelId
      say(applied?'新会话默认模型已保存':'设置未生效，请检查渠道',!applied)
    } catch { say('保存失败，请检查渠道后重试',true) } finally { lock(false) }
  }
  async function test(){
    if(!provider || busy)return
    lock(true)
    say('正在检测 '+provider.name)
    try {
      const result=await window.electronAPI.testChannel(provider.id)
      const fresh=(await window.electronAPI.listChannels()).find(c=>c.id===provider.id)
      if(fresh?.updatedAt!==provider.updatedAt) say('渠道已变更，请重新检测',true)
      else say(result.success?'渠道测试通过 · '+provider.name:'渠道测试失败，请检查凭证、地址和网络',!result.success)
    } catch {say('检测中断，请重试',true)} finally { lock(false) }
  }
  const budget=data?.owner?.budget
  return <ConfigPage path="全局配置　 /　 模型管理" title="模型与费用" subtitle="选择常用模型。独立核对使用各自员工档案里的模型。">
    <div className="gv-seg">{['常用设置','专业配置'].map((t,i)=><button key={t} className="gv-button" disabled={busy} aria-pressed={advanced===!!i} onClick={()=>{toggle(!!i);say('')}}>{t}</button>)}</div>
    {data && (advanced?<>
      <ConfigRow name="模型渠道" detail="切换查看不会更改默认模型">
        <select aria-label="模型渠道" value={provider?.id ?? ''} disabled={busy} onChange={e=>{pick(e.target.value);say('')}}>
          {!provider && <option value="">暂无渠道</option>}
          {data.channels.map(c=><option key={c.id} value={c.id}>{c.name}{c.enabled?'':' · 已停用'}</option>)}
        </select>
      </ConfigRow>
      <ConfigRow name="协议" detail={provider?.provider ?? '未选择渠道'}><span className="gv-pill gv-ok">{provider && data.choices.some(c=>c.channelId===provider.id)?getAgentProviderProtocol(provider.provider,data.runtime):'当前助手不可用'}</span></ConfigRow>
      <ConfigRow name="凭证" detail="仅在原渠道配置中编辑"><button className={link} onClick={()=>configure('channels')}>渠道与凭证</button></ConfigRow>
      <ConfigRow name="连接检测" detail="连通不代表支持全部工具"><span className="gv-pill">{provider?.enabled?'渠道已启用':'未启用'}</span></ConfigRow>
    </>:<>
      <ConfigRow name="项目助手的默认模型" detail={'全局 · '+data.runtime+' 新会话使用，已有会话可单独指定'}>
        <select aria-label="默认模型" value={current?.key ?? ''} disabled={busy || !data.choices.length} onChange={e=>void choose(e.target.value)}>
          {!current && <option disabled value="">请选择可用模型</option>}
          {data.choices.map(c=><option key={c.key} value={c.key}>{c.label}</option>)}
        </select>
      </ConfigRow>
      <ConfigRow name="用量与费用" detail="查看用量记录和费用明细"><button className={link} onClick={()=>configure('usage')}>查看明细</button></ConfigRow>
      <div className="gv-call gv-info">更换默认模型不会修改员工档案及 Owner 已批准的预算。</div>
      <h2 className="gv-section">本项目的实际选择</h2>
      <ConfigRow name="项目助手" icon={<span className="gv-face">助</span>} detail={current?.label ?? '未指定可用默认模型'}><button className={link} onClick={back}>项目对话</button></ConfigRow>
      {(['analyst','reviewer'] as const).map((key,i)=>{
        const member=data.team?.bindings[key]
        const name=i?'独立复核':'数据分析'
        return <ConfigRow key={key} name={member?member.name+' · '+name:name} icon={<span data-seat={key} className="gv-face">{(member?.name || name)[0]}</span>}
          detail={member?.modelId ?? (data.team?'临时席位，发送前选择':entry?'成员读取失败':'请先选择执行环境')}>
          <button className={link} onClick={people}>调整</button></ConfigRow>
      })}
      <div className="gv-box"><h3>Owner 预算占额</h3>
        {budget?<><progress className="w-full accent-[var(--gv-green)]" max={budget.limitMicros || 1} value={budget.committedMicros}/>{usd(budget.committedMicros)} / {usd(budget.limitMicros)} · 含预留</>:data.owner?'尚无预算记录':'预算读取失败'}
        <button className={link} onClick={owner}>查看授权</button>
      </div>
    </>)}
    {(notice.text || advanced) && <p role="status" className={'gv-call'+(notice.failed?' gv-warn':'')}>{notice.text || '将向所选服务发送测试请求，可能产生费用。'}</p>}
    <div className="gv-actions">
      {advanced && <button disabled={busy || !provider?.enabled} className="gv-button gv-primary" onClick={()=>void test()}>测试连接</button>}
      <button className="gv-button gv-outline" onClick={people}>查看员工配置</button>
      <button className={link} onClick={()=>configure('channels')}>渠道管理</button>
      <button className={link} disabled={busy} onClick={()=>refresh(n=>n+1)}>刷新配置</button>
      <button className={link} onClick={back}>返回工作台</button></div>
  </ConfigPage>
}
