import {atom,useAtom} from 'jotai'
import {useMemo} from 'react'
import type {RoomCommand,RoomParagraph,WorkspaceSession} from '@gravitas/shared'

const btn='rounded-md bg-background px-2 py-1 text-primary shadow-sm disabled:opacity-50'
export function ParagraphVersions({room,part,currentText,disabled,act}:{
  room:WorkspaceSession;part:RoomParagraph;currentText:string;disabled:boolean;act:(cmd:RoomCommand)=>Promise<void>
}){
  const [input,setInput]=useAtom(useMemo(()=>atom<string|null>(null),[]))
  const current=room.reports.at(-1)!
  const proposal={kind:'proposeParagraph' as const,revision:room.revision,version:current.version,paragraphId:part.id}
  return <details className="space-y-2 rounded-md bg-muted p-2">
    <summary className="cursor-pointer">编辑此段 · 对比与恢复</summary>
    <p>只生成送审稿。原文与历史保留，通过另一位成员复核并采用才会生成新版。</p>
    <textarea className="min-h-24 w-full rounded bg-background p-2" aria-label="修改本段正文" maxLength={8000}
      value={input??currentText} onChange={e=>setInput(e.target.value)}/>
    <button className={btn} disabled={disabled||!input?.trim()||input.trim()===currentText}
      onClick={()=>void act({...proposal,text:input??''})}>提交本段送审稿</button>
    {room.reports.slice(0,-1).reverse().map(v=>{
      const old=v.paragraphs.find(p=>p.id===part.id)
      if (!old || old.roundId===part.roundId) return null
      const answer=room.rounds.find(r=>r.id===old.roundId)?.replies.find(m=>m.agent===old.agent)
      const review=room.rounds.find(r=>r.id===old.reviewId)?.replies[0]
      if (!answer?.message) return null
      const stale=[...answer.citations,...(review?.citations??[])].some(id=>room.outdated.includes(id))
      return <details key={v.version} className="space-y-1">
        <summary>与第 {v.version} 版比较{stale?' · 历史引用已过期':''}</summary>
        <p className="whitespace-pre-wrap">当时 · {answer.message}</p>
        <p className="whitespace-pre-wrap">现在 · {currentText}</p>
        <button className={btn} disabled={disabled||stale||answer.message===currentText}
          onClick={()=>void act({...proposal,restoreVersion:v.version})}>恢复此段为送审稿</button>
      </details>
    })}
  </details>
}
