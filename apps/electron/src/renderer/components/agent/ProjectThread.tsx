import * as React from 'react'
import { createPortal } from 'react-dom'
import { atom, useAtomValue, useSetAtom } from 'jotai'

// 只在当前项目的渲染树中共享插入位置。协同记录从不写入普通会话的 SDK 历史。
type Slots = Map<HTMLDivElement, number>
const empty = atom<Slots>(new Map())
const Thread = React.createContext<typeof empty | null>(null)

export function ProjectThread({children}: {children: React.ReactNode}) {
  const slots = React.useMemo(() => atom<Slots>(new Map()), [])
  return <Thread.Provider value={slots}>{children}</Thread.Provider>
}

export function ThreadSlot({before}: {before?:unknown}) {
  const slots = React.useContext(Thread)
  const update = useSetAtom(slots ?? empty)
  const ref = React.useRef<HTMLDivElement>(null)
  React.useLayoutEffect(() => {
    const el = ref.current
    if (!slots || !el) return
    update(old => new Map(old).set(el, typeof before === 'number' ? before : Infinity))
    return () => update(old => {
      const next = new Map(old)
      next.delete(el)
      return next
    })
  }, [slots, update, before])
  return slots ? <div ref={ref} className="gv-thread-slot space-y-3"/> : null
}

export function useSharedThread() {
  return React.useContext(Thread) !== null
}

export function ThreadEntries({items, tail, tailAt = Infinity}: {
  tailAt?:number
  items: {id:string; at:number; content:React.ReactNode}[]
  tail: React.ReactNode
}) {
  const thread = React.useContext(Thread)
  const slots = useAtomValue(thread ?? empty)
  const positions = React.useMemo(() => Array.from(slots).sort((a,b)=>a[1]-b[1]), [slots])
  if (!thread) return <>{tail}{items.slice().reverse().map(item => item.content)}</>
  const end = positions.at(-1)
  if (!end || end[1] !== Infinity) return null
  let i = 0
  return <>
    {items.map(item => {
      while (i < positions.length-1 && positions[i]![1] <= item.at) i++
      return createPortal(item.content, positions[i]![0], item.id)
    })}
    {createPortal(tail, (positions.find(([,before])=>tailAt<before) ?? end)[0], 'project-results')}
  </>
}
