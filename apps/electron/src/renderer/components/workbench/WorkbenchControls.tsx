import * as React from 'react'
import { atom, useAtom } from 'jotai'
import { toast } from 'sonner'
import type { WorkbenchWatch, WorkbenchWatchAction } from '@gravitas/shared'

const heldAtom = atom<boolean | null>(null)

export function WorkbenchControl() {
  const [held, setHeld] = useAtom(heldAtom)
  const api = window.electronAPI.workbenchBrowser
  React.useEffect(() => {
    if (!api?.control) return
    let disposed = false
    void api.control('status').then(value => { if (!disposed) setHeld(value) }).catch(() => toast.error('无法确认接管状态'))
    return () => { disposed = true }
  }, [api, setHeld])
  if (held === null || !api?.control) return null
  return <div className="flex flex-col items-start gap-1"><button type="button" aria-pressed={held} title="暂停所有 Agent 的桌面和网页操作，保留待核对动作"
    className="rounded-md px-2 py-1 text-xs text-primary hover:bg-muted aria-pressed:bg-amber-500/15"
    onClick={async () => {
      try {
        const current = await api.control(held ? 'return' : 'take')
        setHeld(current)
        toast.success(current ? '已接管。网页与桌面工具暂停，重启后仍生效。' : '已交还控制。结果未知的操作仍需核对。')
      } catch { toast.error('切换失败，请核对接管状态') }
    }}>{held ? '我正在操作 · 交还控制' : '暂停 Agent 操作网页与桌面'}</button>
    {held && <span role="status" className="max-w-72 text-xs text-amber-700 dark:text-amber-300">请直接操作原网页或桌面。交还后才允许 Agent 操作，旧动作不会自动重试。</span>}
  </div>
}

interface Target { snapshotId: string; row: number; label: string }
const timestamp = (value: number) => new Date(value).toLocaleString()
export function PageWatch({ id, targets }: { id: string; targets: Target[] }) {
  const api = window.electronAPI.workbenchBrowser
  const [plan, setPlan] = useAtom(React.useMemo(() => atom<WorkbenchWatch | null>(null), []))
  const [busy, setBusy] = useAtom(React.useMemo(() => atom(false), []))
  const counter = React.useRef(0)
  const execute = React.useCallback(async (action: WorkbenchWatchAction) => {
    const request = ++counter.current
    try {
      const result = await api.watch(id, action)
      if (counter.current === request) setPlan(result)
    } catch (cause) {
      if (counter.current === request) toast.error(cause instanceof Error ? cause.message : '检查跟进失败')
    }
  }, [api, id, setPlan])
  React.useEffect(() => {
    if (!api.watch || busy) return
    const refresh = () => void execute({ kind: 'status' })
    refresh()
    const t = setInterval(refresh, 15000)
    return () => { clearInterval(t) }
  }, [execute, api, busy])
  const send = async (action: WorkbenchWatchAction) => {
    setBusy(true)
    try { await execute(action) } finally { setBusy(false) }
  }
  if (!api.watch) return null
  const ended = plan?.state === 'expired'
  return <details className="rounded-lg bg-card p-2">
    <summary className="cursor-pointer font-medium">Owner 指标跟进 · {plan ? ended ? '已到期' : plan.state === 'paused' ? '已暂停'
      : plan.problem ? '需要处理' : '跟进中' : '仅本机提醒'}</summary>
    <p className="my-2 leading-5 text-muted-foreground">每个项目与浏览身份保留一项。仅检查当前打开的同页、同筛选指标，不刷新页面、不调用模型。重开后合并补查。</p>
    {plan && <div className="mb-2 space-y-1">
      <p>{plan.location} · 变化 {plan.changes} 次 · 最近成功 {timestamp(plan.lastSuccess)}</p>
      {plan.state === 'active' && <p>下次 {timestamp(plan.next)} · 每 {plan.minutes} 分钟</p>}
      <p>截止 {timestamp(plan.until)}</p>
      {plan.problem && <p role="status" className="text-amber-700 dark:text-amber-400">{plan.problem}</p>}
      {plan.lastChange && <p>最近变化 {timestamp(plan.lastChange)}，请核对原结论。</p>}
      {plan.impacts.map(item => <p key={item.assetId}>《{item.title}》 · {item.assetId.slice(0, 8)} · 复核镜头 {item.shots.map(s => s.index + 1).join('、')}</p>)}
    </div>}
    <fieldset disabled={busy} className="space-y-2">
      {!ended && (plan || targets.length ? <form key={plan?.revision ?? 'new'} className="space-y-2" onSubmit={e => {
        e.preventDefault()
        const values = new FormData(e.currentTarget)
        const minutes = Number(values.get('interval'))
        const until = Date.now() + Number(values.get('days')) * 86400000
        if (plan) void send({ kind: 'edit', revision: plan.revision, minutes, until })
        else {
          const target = targets.find(t => t.snapshotId === values.get('target'))
          if (target) void send({ kind: 'start', snapshotId: target.snapshotId, row: target.row, minutes, until })
        }
      }}>
        {!plan && <select className="w-full bg-background" aria-label="跟进指标" name="target">{targets.map(t => <option key={t.snapshotId} value={t.snapshotId}>{t.label}</option>)}</select>}
        <div className="flex flex-wrap items-center gap-2">
          <label>每 <input className="w-14 rounded bg-background px-1" type="number" name="interval" min={1} max={1440} required defaultValue={plan?.minutes ?? 30} /> 分钟</label>
          <label>从现在起 <input className="w-10 rounded bg-background px-1" type="number" name="days" min={1} max={90} required defaultValue={7} /> 天</label>
          <button type="submit" className="text-primary">{plan ? '更新频率与期限' : '确认跟进'}</button>
        </div>
      </form> : <p>绑定项目后，加入完整网页并在资料卡选择含名称和数值的指标行。</p>)}
      {plan && <div className="flex gap-3 text-primary">
        {plan.state === 'active' && <button type="button" onClick={() => void send({ kind: 'check', revision: plan.revision })}>立即检查</button>}
        {!ended && <button type="button" onClick={() => void send({ kind: plan.state === 'paused' ? 'resume' : 'pause', revision: plan.revision })}>{plan.state === 'paused' ? '恢复跟进' : '暂停跟进'}</button>}
        <button type="button" onClick={() => void send({ kind: 'cancel', revision: plan.revision })}>取消跟进</button>
      </div>}
    </fieldset>
  </details>
}
