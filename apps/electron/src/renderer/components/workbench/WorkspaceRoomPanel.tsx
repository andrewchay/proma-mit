import * as React from 'react'
import { atom, useAtom } from 'jotai'
import type { RoomAudience, RoomCommand, RoomResult, Snapshot } from '@gravitas/shared'

export const labels = { user: '我', analyst: '分析员', reviewer: '复核员', system: '系统', independent: '独立分析与复核', discussion: '全体讨论' }
const status = { working: '核对中', interrupted: '已中断', done: '已交卷', failed: '调用失败或引文无效' }
const operationStatus = { pending: '待批准', dispatched: '已派发', unknown: '结果未知，请核对页面', reconciled: '已人工核对', verified: '已核对控件，请重新读取指标', cancelled: '已取消' }
const btn = 'rounded-md bg-background px-2 py-1 text-primary shadow-sm disabled:opacity-50'
export function useRoomField<T>(initial: T) {
  const source = React.useRef(initial)
  return useAtom(React.useMemo(() => atom<T>(source.current), []))
}

interface Props {
  active: boolean
  sessionId: string
  snapshot: Snapshot | null
  channelId?: string | null
  modelId?: string | null
}

export function WorkspaceRoomPanel({ active, sessionId, snapshot, channelId, modelId }: Props) {
  const [result, setResult] = useRoomField<RoomResult | null>(null)
  const [audience, setAudience] = useRoomField<RoomAudience>('independent')
  const [question, setQuestion] = useRoomField('')
  const [busy, setBusy] = useRoomField(false)
  const [error, setError] = useRoomField('')
  const [previewKey, setPreviewKey] = useRoomField('')
  const room = result?.room
  const key = JSON.stringify([question, audience, snapshot?.snapshotId, channelId, modelId])
  const preview = key === previewKey ? result?.preview : undefined
  const api = window.electronAPI.workbenchBrowser
  const running = room?.rounds.at(-1)?.replies.some(reply => reply.state === 'working')
  React.useEffect(() => {
    if (!active) return
    let live = true
    const read = async () => {
      try {
        const next = await api.room(sessionId, { kind: 'read' })
        if (live) setResult(old => !old || old.room.revision < next.room.revision ? next : old)
      } catch (cause) {
        if (live) { setError(String(cause)); setResult(null) }
      }
    }
    void read()
    const timer = setInterval(() => void read(), running ? 600 : 3500)
    return () => { live = false; clearInterval(timer) }
  }, [active, sessionId, api, running, setError, setResult])

  async function act(command: RoomCommand) {
    setBusy(true)
    setError('')
    try {
      const next = await api.room(sessionId, command)
      setResult(old => old && old.room.revision > next.room.revision ? old : next)
      setPreviewKey(next.preview ? key : '')
      if (command.kind === 'submit') setQuestion('')
    } catch (cause) { setError(String(cause)); setPreviewKey('') }
    finally { setBusy(false) }
  }

  return <aside aria-label="双人协同" className="h-[560px] space-y-3 overflow-auto bg-muted/35 p-3 text-xs">
    {error && <p role="alert" className="break-words text-destructive">{error}</p>}
    {room && <>
      <div className="flex items-center gap-2">
        <strong className="mr-auto text-sm">协同工作空间</strong>
        <span className="text-muted-foreground">修订 {room.revision}</span>
        <button className={btn} onClick={() => void act(room.paused ? {kind:'resume', revision:room.revision} : {kind:'pause'})}>
          {room.paused ? '恢复协同' : '我来接管'}
        </button>
      </div>
      <div className="flex flex-wrap gap-2">{room.members.map(member => {
        const reply = room.rounds.at(-1)?.replies.find(m => m.agent === member)
        return <span key={member} className="rounded-full bg-card px-2 py-1 shadow-sm">{labels[member]} · {room.paused ? '暂停' : reply ? status[reply.state] : '就绪'}</span>
      })}</div>
      <div className="space-y-2 rounded-xl bg-card p-3 shadow-sm">
        <p className="text-muted-foreground">{snapshot ? '共享当前引用 · ' + snapshot.version.slice(0, 10) : '请读取当前页、选中文字，或在资料对照中选择「引用到提问」。'}</p>
        <select aria-label="参与成员" className="w-full rounded-md bg-muted px-2 py-1.5" value={audience}
          onChange={e => { setAudience(e.target.value as RoomAudience); setPreviewKey('') }}>
          <option value="independent">分析员 + 复核员 · 独立交卷</option>
          <option value="discussion">全体讨论 · 共享本版已发表结论</option>
          <option value="analyst">只问分析员</option>
          <option value="reviewer">只问复核员</option>
        </select>
        <textarea aria-label="协同问题" rows={2} className="w-full resize-y rounded-md bg-muted/50 p-2" value={question} maxLength={4000}
          placeholder="请核对这两个指标的统计口径和分母" onChange={e => { setQuestion(e.target.value); setPreviewKey('') }}/>
        {preview && <>
          <p className="break-words">{preview.destination} · {preview.agents.length} 次只读调用</p>
          <pre aria-label="协同发送内容" className="max-h-40 overflow-auto whitespace-pre-wrap break-words font-sans">{preview.prompt}</pre>
          <p>确认后本机保存本轮资料、引用和结论。各成员分别调用模型，可能产生费用。</p>
        </>}
        <div className="flex items-center gap-2">
          <button className="rounded-md bg-primary px-3 py-1.5 text-primary-foreground disabled:opacity-40"
            disabled={busy || running || room.paused || !snapshot || !question.trim()}
            onClick={() => {
              if (!snapshot || !modelId || !channelId) return setError('请先选用 Agent 渠道和模型，并读取资料')
              void act(preview ? {kind:'submit',revision:room.revision,token:preview.token} :
                {kind:'preview',revision:room.revision,ask:{snapshotId:snapshot.snapshotId,channelId,modelId,question:question.trim(),audience}})
            }}>{preview ? '确认发给成员' : '预览协同请求'}</button>
          {preview && <button className={btn} onClick={() => setPreviewKey('')}>取消</button>}
        </div>
      </div>
      {[...room.operations].reverse().map(op => <div key={op.id} className="space-y-2 rounded-xl bg-card p-3 shadow-sm">
        <p className="break-words">{labels[op.actor]}申请切换{op.filter}到「<bdi>{op.value}</bdi>」 · {operationStatus[op.state]}</p>
        {op.state === 'pending' && <>
          <p>会触发当前网页的筛选事件。仅批准本次操作。</p>
          <button className={btn} disabled={busy || running || room.paused || room.operations.some(o => o.state === 'unknown')}
            onClick={() => void act({kind:'approve',operationId:op.id,revision:room.revision})}>批准切换</button>
          <button className={btn} disabled={busy} onClick={() => void act({kind:'reject',operationId:op.id,revision:room.revision})}>拒绝</button>
        </>}
        {op.state === 'unknown' && <button className={btn} disabled={busy}
          onClick={() => void act({kind:'reconcile',operationId:op.id,revision:room.revision})}>已人工核对，不重发</button>}
      </div>)}
      {[...room.rounds].reverse().map(round => <section key={round.id} className="space-y-2">
        <p className="text-muted-foreground">{labels[round.audience]} · {new Date(round.at).toLocaleString()}</p>
        <p className="break-words font-medium">{round.question}</p>
        {round.replies.map(m => <div key={m.agent} className="space-y-2 rounded-xl bg-card p-3 shadow-sm">
          <strong>{labels[m.agent]} · {status[m.state]}</strong>
          {m.dissent && <span className="ml-2 text-amber-600">有异议</span>}
          <p className="whitespace-pre-wrap break-words">{m.message}</p>
          {m.citations.map(id => {
            const item = room.evidence.find(s => s.id === id)
            return item && <details key={id}>
              <summary className="cursor-pointer break-words text-primary">{room.outdated.includes(id) && '已换版 · '}{item.title} · {item.location} · {item.version.slice(0, 10)}</summary>
              <p className="max-h-40 overflow-auto whitespace-pre-wrap break-words">{item.text}</p>
            </details>
          })}
        </div>)}
      </section>)}
      <details><summary className="cursor-pointer">协同时间线 · {room.timeline.length}</summary>
        {[...room.timeline].reverse().map((event, i) => <p className="mt-2 break-words" key={i}>{new Date(event.at).toLocaleTimeString()} · {labels[event.actor]} · {event.text}</p>)}
      </details>
    </>}
  </aside>
}
