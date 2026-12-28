import {useRef} from 'react'
import type {RoomCommand, RoomGuidance, WorkspaceSession} from '@gravitas/shared'

interface Props {
  room: WorkspaceSession
  disabled: boolean
  act: (command:RoomCommand) => void
}

const labels = {suggest:'备选', confirm:'确认', withdraw:'撤销'}

export function RoomGuidancePanel({room, disabled, act}:Props) {
  const text = useRef<HTMLTextAreaElement>(null)
  const reason = useRef<HTMLInputElement>(null)
  const history = room.guidance ?? []
  const decision = history.findLast(item => item.action !== 'suggest')
  const current = decision?.action === 'confirm' ? decision.text : undefined
  function save(action:RoomGuidance['action']) {
    act({kind:'guidance', revision:room.revision, action,
      text:action === 'withdraw' ? '' : text.current?.value ?? '', reason:reason.current?.value ?? ''})
  }
  return <details aria-label="协同口径" className="space-y-2 break-words rounded-lg bg-muted/50 p-2 text-xs">
    <summary className="cursor-pointer">协同口径 · {current || '未确认'}</summary>
    <p>确认后，本现场后续请求会向所选成员发送此口径。备选和理由仅留在本机。更改或撤销后，旧结论需重新核对。</p>
    <div key={history.at(-1)?.revision} className="space-y-2">
      <textarea aria-label="业务口径" className="w-full rounded bg-card p-2" ref={text} maxLength={500} placeholder="例如，按订单号去重" />
      <input aria-label="决定理由" className="w-full rounded bg-card p-2" ref={reason} maxLength={300} placeholder="确认或撤销时必填，可写明重议条件" />
      <div className="flex flex-wrap gap-3 text-primary">
        <button type="button" disabled={disabled} onClick={()=>save('suggest')}>仅记为备选</button>
        <button type="button" disabled={disabled} onClick={()=>save('confirm')}>确认并用于后续核对</button>
        {current && <button type="button" disabled={disabled} onClick={()=>save('withdraw')}>撤销当前口径</button>}
      </div>
    </div>
    {history.length>0 && <details>
      <summary>决定记录 · {history.length}</summary>
      {history.slice().reverse().map(item=><p key={item.revision} className="whitespace-pre-wrap py-1">
        {new Date(item.at).toLocaleString()} · {labels[item.action]} {item.text}
        {item.reason && <span className="block text-muted-foreground">理由 · {item.reason}</span>}
      </p>)}
    </details>}
  </details>
}
