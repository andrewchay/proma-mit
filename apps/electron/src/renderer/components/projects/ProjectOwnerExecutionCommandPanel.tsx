import { useCallback, useEffect, useMemo, useState } from 'react'
import type { OwnerExecutionCommandAckPreview, OwnerExecutionCommandRole, OwnerExecutionCommandView, OwnerExecutionRevalidationRecord, OwnerExecutionGrant, ProjectOwnerExecutionCommandApi, ProjectOwnerGoalSubject } from '@gravitas/shared'
import { AgentExecutionStopButton } from './AgentExecutionStopButton'

const button = 'rounded-md bg-muted px-3 py-2 text-sm disabled:opacity-50'
const field = 'mt-1 rounded-md border bg-background p-2 text-sm'
function api(): ProjectOwnerExecutionCommandApi {
  const value = typeof window === 'undefined' ? undefined : window.electronAPI?.paa?.project
  if (!value || typeof value.previewOwnerExecutionCommandAck !== 'function' || typeof value.queueOwnerExecutionCommand !== 'function' || typeof value.listOwnerExecutionCommands !== 'function' || typeof value.dispatchOwnerExecutionCommand !== 'function' || typeof value.cancelQueuedOwnerExecutionCommand !== 'function') throw new Error('当前版本没有Owner命令执行接口')
  return value
}

/** Owner 命令双确认面板：费用确认只排队；第二次独立确认才显式dispatch。 */
export function ProjectOwnerExecutionCommandPanel({ subject, grant, revalidation }: { subject: ProjectOwnerGoalSubject; grant: OwnerExecutionGrant | null; revalidation: OwnerExecutionRevalidationRecord | null }): React.ReactElement {
  const [commands, setCommands] = useState<OwnerExecutionCommandView[]>([])
  const [taskId, setTaskId] = useState('')
  const [role, setRole] = useState<OwnerExecutionCommandRole>('executor')
  const [preview, setPreview] = useState<OwnerExecutionCommandAckPreview | null>(null)
  const [costAcknowledged, setCostAcknowledged] = useState(false)
  const [executionConfirmation, setExecutionConfirmation] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const projectId = subject.projectId
  const subjectTaskId = subject.taskId
  const sourceTasks = useMemo(() => revalidation?.source?.tasks.filter(task => task.status === 'paused') ?? [], [revalidation])
  const refresh = useCallback(async (): Promise<void> => {
    try {
      const result = await api().listOwnerExecutionCommands({ projectId, ...(subjectTaskId === undefined ? {} : { taskId: subjectTaskId }) })
      if (!result.ok) throw new Error(result.error.message)
      setCommands(result.value)
    } catch (cause) { setError(cause instanceof Error ? cause.message : '读取Owner命令失败') }
  }, [projectId, subjectTaskId])
  useEffect(() => { setCommands([]); void refresh() }, [refresh])
  const input = taskId && grant && revalidation ? { grantId: grant.grantId, taskId, role, reworkOrdinal: 0, expectedRevalidationRevision: revalidation.revision } : null
  const onPreview = async (): Promise<void> => {
    if (!input) return
    setBusy(true); setError(''); setPreview(null); setCostAcknowledged(false)
    try {
      const result = await api().previewOwnerExecutionCommandAck({ ...subject, input })
      if (!result.ok) throw new Error(result.error.message)
      setPreview(result.value)
    } catch (cause) { setError(cause instanceof Error ? cause.message : '预览Owner命令失败') }
    finally { setBusy(false) }
  }
  const onQueue = async (): Promise<void> => {
    if (!input || !preview || !costAcknowledged) return
    setBusy(true); setError('')
    try {
      const acknowledgement = { input, preview, confirmedFingerprint: preview.ackFingerprint, acknowledgeModelCosts: true }
      const result = await api().queueOwnerExecutionCommand({ ...subject, input: { ...input, requestId: crypto.randomUUID() }, acknowledgement })
      if (!result.ok) throw new Error(result.error.message)
      setPreview(null); setCostAcknowledged(false); await refresh()
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Owner命令排队失败') }
    finally { setBusy(false) }
  }
  const cancel = async (item: OwnerExecutionCommandView): Promise<void> => {
    setBusy(true); setError('')
    try {
      const result = await api().cancelQueuedOwnerExecutionCommand({ commandId: item.commandId })
      if (!result.ok) throw new Error(result.error.message)
      await refresh()
    } catch (cause) { setError(cause instanceof Error ? cause.message : '取消Owner队列命令失败') }
    finally { setBusy(false) }
  }
  const dispatch = async (item: OwnerExecutionCommandView): Promise<void> => {
    if (executionConfirmation !== item.commandId) return
    setBusy(true); setError('')
    try {
      const result = await api().dispatchOwnerExecutionCommand({ commandId: item.commandId, ackFingerprint: item.ackFingerprint, acknowledgeExecution: true })
      if (!result.ok) throw new Error(result.error.message)
      setExecutionConfirmation(''); await refresh()
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Owner执行启动失败') }
    finally { setBusy(false) }
  }
  return <section className="mt-4 space-y-3 rounded-lg bg-muted/30 p-3" aria-label="Owner业务命令">
    <h4 className="font-medium">Owner 业务命令（费用确认与本次启动分开）</h4>
    <p className="text-xs text-muted-foreground">排队不调用模型。只有对单条排队命令再次勾选并点击“本次执行”才启动；这可能产生真实 Provider 费用。用量缺失、异常或停止未证实会保持 unknown 并占额，不自动重试。</p>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {grant?.state === 'active' && revalidation && <div className="flex flex-wrap items-end gap-2">
      <label className="text-sm">暂停任务<select className={field} value={taskId} disabled={busy} onChange={event => { setTaskId(event.target.value); setPreview(null); setCostAcknowledged(false) }}><option value="">选择当前冻结任务</option>{sourceTasks.map(task => <option key={task.taskId} value={task.taskId}>{task.stepKey} · {task.taskId}</option>)}</select></label>
      <label className="text-sm">角色<select className={field} value={role} disabled={busy} onChange={event => { setRole(event.target.value as OwnerExecutionCommandRole); setPreview(null); setCostAcknowledged(false) }}><option value="executor">执行者</option><option value="reviewer">技术评审</option></select></label>
      <button type="button" className={button} disabled={busy || !input} onClick={() => void onPreview()}>{busy ? '处理中…' : '预览单次费用与命令'}</button>
    </div>}
    {preview && <div className="space-y-2 rounded-md bg-card p-3 text-sm">
      <p>任务 {preview.taskId} · {preview.role} · 单次请求占额 {preview.derivedReservationMicros.toLocaleString()} 微美元（上限）</p>
      <p className="text-xs text-muted-foreground">授权剩余额度 {preview.remainingCostMicros.toLocaleString()} 微美元 · 剩余次数 {preview.remainingRuns} · 截止 {new Date(preview.expiresAt).toLocaleString()}。模型来自冻结版本；确认只表示接受这次预留上限，不会启动模型。</p>
      {preview.blockers.length > 0 && <ul role="alert">{preview.blockers.map(item => <li key={item}>{item}</li>)}</ul>}
      <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={costAcknowledged} disabled={busy || preview.blockers.length > 0} onChange={event => setCostAcknowledged(event.target.checked)} /><span>我确认接受本次模型费用预留上限；这只会建立命令，不会启动执行。</span></label>
      <button type="button" className={button} disabled={busy || !costAcknowledged || preview.blockers.length > 0} onClick={() => void onQueue()}>确认费用并排队（不启动）</button>
    </div>}
    <div className="space-y-2">{commands.map(item => <article key={item.commandId} className="space-y-2 rounded-md bg-card p-3 text-sm">
      <p className="break-all">{item.taskTitle} · {item.role} · {item.state}{item.executionStatus ? ` / ${item.executionStatus}` : ''}</p>
      <p className="text-xs text-muted-foreground">单次预留 {item.reservedCostMicros.toLocaleString()} 微美元 · 结算 {item.state === 'released' ? '未启动，预留已释放' : item.actualCostMicros === null ? '未知（不是零元）' : `${item.actualCostMicros.toLocaleString()} 微美元`}</p>
      {item.state === 'queued' && <div className="space-y-2"><button type="button" className={button} disabled={busy} onClick={() => void cancel(item)}>取消未启动命令并释放预留</button><label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={executionConfirmation === item.commandId} disabled={busy} onChange={event => setExecutionConfirmation(event.target.checked ? item.commandId : '')} /><span>我确认现在启动此命令；可能产生 Provider 费用，单次预留上限为 {item.reservedCostMicros.toLocaleString()} 微美元。</span></label><button type="button" className="rounded-md bg-primary px-3 py-2 text-sm text-primary-foreground disabled:opacity-50" disabled={busy || executionConfirmation !== item.commandId} onClick={() => void dispatch(item)}>本次执行</button></div>}
      {item.state === 'running' && item.executionId && <AgentExecutionStopButton execution={{ id: item.executionId, status: 'running', entityType: 'task', entityId: item.taskId }} onChanged={refresh} />}
    </article>)}{!commands.length && <p className="text-xs text-muted-foreground">暂无命令。任务准备或费用确认不会自动创建命令。</p>}</div>
  </section>
}
