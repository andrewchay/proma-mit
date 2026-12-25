import { useEffect, useMemo } from 'react'
import { atom, useAtom } from 'jotai'
import type { EditorialVideoTask, EditorialVideoTaskSpecs } from '@gravitas/shared'

const statusLabels = {
  queued: '方舟排队中', running: '方舟生成中', succeeded: '方舟已生成',
  failed: '方舟生成失败', cancelled: '方舟已取消', expired: '方舟已过期', unknown: '方舟状态未知',
}

const associations = { recorded: '直接使用', historical: '旧版记录关联', reused: '沿用原镜头' }
const button = 'rounded-lg bg-muted px-2.5 py-1.5 text-xs font-medium hover:bg-muted/70 disabled:opacity-50'

function videoSpecs(specs?: EditorialVideoTaskSpecs): string {
  return [specs?.resolution, specs?.ratio === 'adaptive' ? '原图画幅' : specs?.ratio, specs?.duration ? specs.duration + ' 秒' : undefined, specs?.fps ? specs.fps + ' fps' : undefined]
    .filter(Boolean).join(' · ')
}

function money(fen: number): string {
  return '¥' + (fen / 100).toFixed(2)
}

export function EditorialVideoTasks({ topicId, currentAssetId }: { topicId: string; currentAssetId?: string }) {
  const [tasks, setTasks] = useAtom(useMemo(() => atom<EditorialVideoTask[]>([]), []))
  const [state, setState] = useAtom(useMemo(() => atom({ open: false, refresh: 0, busy: '', error: '' }), []))

  // biome-ignore lint/correctness/useExhaustiveDependencies: Reload local receipts after a new video version or an explicit refresh.
  useEffect(() => {
    if (!state.open) return
    let active = true
    setState(current => ({ ...current, busy: 'list', error: '' }))
    void window.electronAPI.paa.newMedia.editorial.listVideoTasks(topicId)
      .then(result => {
        if (active) setTasks(result)
      })
      .catch((error: unknown) => {
        if (active) setState(current => ({ ...current, error: error instanceof Error ? error.message : '无法读取媒体任务' }))
      })
      .finally(() => {
        if (active) setState(current => ({ ...current, busy: '' }))
      })
    return () => { active = false }
  }, [topicId, currentAssetId, state.open, state.refresh, setState, setTasks])

  async function query(id: string) {
    if (state.busy) return
    setState(current => ({ ...current, busy: id, error: '' }))
    try {
      const provider = await window.electronAPI.paa.newMedia.editorial.queryVideoTask(topicId, id)
      setTasks(current => current.map(task => task.id === id ? { ...task, provider } : task))
    } catch (error) {
      setState(current => ({ ...current, error: error instanceof Error ? error.message : '无法查询原任务' }))
    } finally {
      setState(current => current.busy === id ? { ...current, busy: '' } : current)
    }
  }

  return <details className="mt-3 rounded-lg bg-muted/40 p-3 text-sm"
    onToggle={event => {
      const open = event.currentTarget.open
      setState(current => ({ ...current, open, busy: '', error: '' }))
    }}>
    <summary className="cursor-pointer font-medium">媒体任务与对账</summary>
    {state.open && <div className="mt-3 space-y-3">
      <button className={button} type="button" disabled={Boolean(state.busy)}
        onClick={() => setState(current => ({ ...current, refresh: current.refresh + 1 }))}>刷新本机记录</button>
      {state.error && <p role="alert" className="text-xs text-destructive">{state.error}</p>}
      {state.busy === 'list' && <p role="status" className="text-xs text-muted-foreground">正在读取任务</p>}
      {!tasks.length && !state.busy && !state.error && <p className="text-xs text-muted-foreground">此选题没有 Seedance 提交记录</p>}
      {tasks.map(task => <section key={task.id} aria-label={task.taskId ? '方舟任务 ' + task.taskId : '未取得方舟任务号'}
        className="space-y-1.5 rounded-lg bg-background/80 p-3 text-xs">
        <p className="font-medium">{task.provider ? statusLabels[task.provider.status] : task.taskId ? '方舟已受理'
          : task.submission === 'dispatching' ? '等待方舟回执' : '提交结果待对账'}{task.shotId ? ' · 镜头 ' + task.shotId : ''}</p>
        {task.taskId && <p className="break-all">任务号 <code>{task.taskId}</code></p>}
        {task.model && <p className="break-all">模型 {task.model}</p>}
        {task.channelLabel && <p>原渠道 {task.channelLabel}</p>}
        {task.firstFrame && <p>首帧参考图 {task.firstFrame.width}×{task.firstFrame.height} · <code>{task.firstFrame.sha256.slice(0, 12)}</code></p>}
        {videoSpecs(task.requested) && <p>请求规格 {videoSpecs(task.requested)}</p>}
        {videoSpecs(task.provider) && <p>方舟报告规格 {videoSpecs(task.provider)}</p>}
        {task.versions.map(version => <p className="break-all" key={version.assetId}>
          {version.assetId === currentAssetId ? '当前成片' : '历史成片'} <code>{version.assetId}</code> · {associations[version.association]}
        </p>)}
        <p>预留 {task.estimatedFen === undefined ? '未知' : money(task.estimatedFen)} · 账单 {task.actualFen === undefined ? '待核对' : money(task.actualFen)}</p>
        {task.provider?.completionTokens !== undefined && <p>方舟报告用量 {task.provider.completionTokens.toLocaleString()} tokens</p>}
        {task.provider && <p className="text-muted-foreground">最近查询 {new Date(task.provider.checkedAt).toLocaleString()}</p>}
        {task.canQuery ? <button type="button" className={button} disabled={Boolean(state.busy)}
          onClick={() => void query(task.id)}>{state.busy === task.id ? '正在查询原任务' : '查询原任务'}</button>
          : <p className="text-muted-foreground">{task.taskId ? '恢复提交时的原渠道配置后可查询。' : '取得方舟任务号后可查询。'}</p>}
      </section>)}
    </div>}
  </details>
}
