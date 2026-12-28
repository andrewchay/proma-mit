import {atom,useAtom} from 'jotai'
import {useMemo} from 'react'
import type {RoomReportView} from '@gravitas/shared'

/** 只在用户点开时取一版。换版或关闭后不在组件里保留上一份正文。 */
export function OwnerRoomNotice({projectId,messageId}:{projectId:string;messageId:string}) {
  const [view,setView]=useAtom(useMemo(()=>atom<RoomReportView|'loading'|'error'|null>(null),[projectId,messageId]))
  async function open(latest:boolean) {
    setView('loading')
    try {setView(await window.electronAPI.workbenchBrowser.reportNotice(projectId,messageId,latest))}
    catch {setView('error')}
  }
  const button='text-primary underline'
  if (!view || view==='error') return <div className="mt-2 text-sm">
    {view==='error' && <p role="alert">无法核对原版，请检查项目关联和报告引用。</p>}
    <button type="button" className={button} onClick={()=>void open(false)}>查看通知对应的报告</button>
  </div>
  if (view==='loading') return <span role="status">正在读取报告…</span>
  const history=view.version!==view.latestVersion
  return <section aria-label="通知关联报告" className="mt-2 space-y-2 rounded-lg bg-background/70 p-3 text-sm">
    <strong>第 {view.version} 版 · {history?'历史版':'当前版'} · 只读</strong>
    <p className="text-xs text-muted-foreground">显示保存时的内容。采用前请回到协同现场核对原件。</p>
    {view.paragraphs.map((part,i)=><div key={i} className="whitespace-pre-wrap break-words">
      <p>第 {i+1} 段{part.stale?' · 引用已失效，待复核':''}</p>
      <p>{part.text}</p><small>{part.references.join('，')}</small>
    </div>)}
    <div className="flex gap-3">
      {view.latestVersion!==view.notifiedVersion &&
        <button type="button" className={button} onClick={()=>void open(history)}>{history?'查看最新版':'返回通知原版'}</button>}
      <button type="button" onClick={()=>setView(null)}>收起报告</button>
    </div>
  </section>
}
