import * as React from 'react'
import {atom,useAtom,useAtomValue} from 'jotai'
function useField<T>(value:T){
  const initial=React.useRef(value)
  return useAtom(React.useMemo(()=>atom(initial.current),[]))
}
const button='rounded-md bg-muted px-3 py-1.5 text-xs font-medium hover:bg-primary/10 disabled:opacity-50'
export function Feedback({data}:{data:object}){
  const [note,setNote]=useField('')
  const [status,setStatus]=useField('')
  const json=JSON.stringify({...data,note:note.trim()||undefined},null,2)
  return <details className="space-y-2 text-xs">
    <summary className="cursor-pointer text-primary">反馈此问题 · 预览脱敏记录</summary>
    <p>不含原文、文件路径或密钥。请检查自行填写的内容，复制后由你决定发给谁。</p>
    <textarea aria-label="问题描述" placeholder="期望发生什么？实际发生了什么？" value={note} maxLength={1200}
      className="w-full rounded-lg bg-muted p-2" onChange={e=>{setNote(e.target.value);setStatus('')}}/>
    <pre className="max-h-44 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-muted p-2">{json}</pre>
    <button className={button} onClick={()=>void navigator.clipboard.writeText(json).then(()=>setStatus('已复制到本机剪贴板'),()=>setStatus('复制失败，请手动选择上方记录'))}>复制反馈包</button>
    <span role="status">{status}</span>
  </details>
}

