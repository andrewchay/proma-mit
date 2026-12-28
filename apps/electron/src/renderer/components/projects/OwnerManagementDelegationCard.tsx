import { useEffect, useMemo, useState } from 'react'
import { atom, useAtomValue, useSetAtom } from 'jotai'
import type { OwnerManagementAttentionCheck, OwnerManagementDelegationInput } from '@gravitas/shared'
import { actOwnerDelegationAtom, editOwnerDelegationAtom, getOwnerDelegationEditor, loadOwnerDelegationAtom, ownerDelegationEditorsAtom } from '../../atoms/owner-management-delegation-atoms'
const usd = (micros: number): string => `$${(micros / 1000000).toFixed(2)}`
function DispatchSummary({ limits }: { limits: OwnerManagementDelegationInput['dispatchLimits'] }) {
  if (!limits) return null
  return <span className="text-xs">自动派工每 24 小时最多 {limits.starts24h} 次、{limits.cost24hMicros / 1e6} 美元，单次最多 {limits.perStartMicros / 1e6} 美元。</span>
}
const attentionReason: Record<OwnerManagementAttentionCheck['reason'], string> = {
  missing_execution: '找不到对应的执行记录', missing_outcome: '原请求没有保存可验证的处理结论',
  non_continueable_outcome: '原请求结论不是可继续的回应/澄清/提案', missing_receipt: '缺少原请求运行回执',
  missing_usage: '运行回执没有可验证的模型用量', invalid_usage: '运行回执中的模型用量不完整或格式无效', output_limit: '本次模型输出达到或超过授权上限',
}
const phaseLabel: Record<NonNullable<OwnerManagementAttentionCheck['phase']>, string> = {
  planning: '制定方案', assignment: '安排团队', conversation: '项目对话', quality_decision: '成果验收',
}
const executionLabel: Record<OwnerManagementAttentionCheck['executionStatus'], string> = {
  queued: '排队中', running: '运行中', completed: '已结束', failed: '失败', cancelled: '已取消', stale: '状态过期', missing: '记录缺失',
}
const outcomeLabel: Record<OwnerManagementAttentionCheck['outcomeState'], string> = {
  proposed: '已生成提案', needs_clarification: '等待澄清', replied: '已回应', stale: '来源过期', failed: '处理失败', unknown: '结果未知', stopped: '已停止', missing: '结论缺失',
}
function LateUsage({ usage }: { usage: NonNullable<OwnerManagementAttentionCheck['lateUsage']> }): React.ReactElement {
  return <div className="space-y-1 border-t pt-2">
    <p className="font-medium">迟到回执 · {new Date(usage.capturedAt).toLocaleString()}</p>
    <p>输入 {usage.inputTokens} / 输出 {usage.outputTokens} tokens</p>
    {usage.providerRequestId && <p>请求编号：{usage.providerRequestId}</p>}
    {usage.providerResponseId && <p>响应编号：{usage.providerResponseId}</p>}
    <p>仅供核对账单。原请求仍暂停，费用预留不变，不会重发。</p>
  </div>
}

/** 当前许可卡仅管理推理；执行许可与项目敏感审批继续沿用权威链。 */
export function OwnerManagementDelegationCard({ projectId, taskId }: { projectId: string; taskId?: string }): React.ReactElement | null {
  const subject = useMemo(() => ({ projectId, ...(taskId ? { taskId } : {}) }), [projectId, taskId])
  const subjectKey = JSON.stringify([projectId, taskId ?? null])
  const view = useMemo(() => atom(get => getOwnerDelegationEditor(get(ownerDelegationEditorsAtom), subject)), [subject])
  const editor = useAtomValue(view), load = useSetAtom(loadOwnerDelegationAtom), edit = useSetAtom(editOwnerDelegationAtom), act = useSetAtom(actOwnerDelegationAtom)
  const [runCheck, setRunCheck] = useState<{ subjectKey: string; status: 'checking' | 'done' } | null>(null)
  const [retryStatus, setRetryStatus] = useState<{ subjectKey: string; executionId: string; busy: boolean; submitted?: boolean; message?: string; failedValidationId?: string } | null>(null)
  const checkingRun = runCheck?.subjectKey === subjectKey && runCheck.status === 'checking'
  const runCheckDone = runCheck?.subjectKey === subjectKey && runCheck.status === 'done'
  useEffect(() => {
    void load(subject)
    const refresh = () => { void load(subject) }
    window.addEventListener('focus', refresh)
    const off = window.electronAPI?.paa?.project?.onOwnerManagementChanged?.(change => { if (change.projectId === projectId) refresh() })
    return () => { window.removeEventListener('focus', refresh); off?.() }
  }, [load, subject, projectId])
  const current = editor.view?.delegation
  const scope = taskId ? '本任务范围' : '本项目范围'
  const needsRunReconciliation = editor.view?.state === 'attention'
  const stale = editor.view?.state === 'stale'
  const reserving = editor.view?.state === 'exhausted' && editor.view.requestPending
  const exhausted = editor.view?.state === 'exhausted' && !reserving
  const budgetIncreaseEntered = !exhausted || (current && Math.round(Number(editor.budgetUsd) * 1_000_000) > current.maxCostMicros)
  const attention = editor.view?.attentionCheck
  const retryExecutionId = attention?.retryExecutionId
  const currentRetry = retryStatus?.subjectKey === subjectKey && retryStatus.executionId === retryExecutionId ? retryStatus : null
  const retryMessage = currentRetry?.message ?? (retryStatus?.subjectKey === subjectKey && retryStatus.submitted && !retryExecutionId ? retryStatus.message : undefined)
  const recovery = editor.view?.initialPlanningRecovery
  const canOffer = Boolean(recovery) || !current || editor.view?.state === 'revoked' || editor.view?.state === 'expired' || stale || exhausted
  const active = Boolean(current && editor.view?.state === 'active')
  const title = recovery ? '恢复项目规划' : needsRunReconciliation ? attention?.phase ? `需要核对${phaseLabel[attention.phase]}` : 'Owner 已暂停：需要核对上次请求' : stale ? 'Owner 已暂停：授权范围需要重新确认' : exhausted ? 'Owner 已暂停，等待项目预算决定' : '让 Owner 在对话中持续推进'
  const description = attention?.phase === 'quality_decision' && attention.finishReason === 'length'
    ? '成果验收达到输出上限，未能形成完整结论。原成果和独立评审记录仍可查阅。请核对下方的验收请求及费用记录。'
    : recovery
    ? '上次规划没有生成方案，费用还未确认。可按已保存的项目目标授权重新规划一次，原请求的费用预留仍会计入预算。'
    : needsRunReconciliation
    ? '上一条模型请求尚未核对完成，Owner 已暂停并保留你的新消息。重新确认授权范围不会解除这次暂停，也不会重发请求；请先核对下方的原请求证据。'
    : stale
      ? '确认时使用的项目配置、资料范围或费用依据已有变化，因此 Owner 暂停后续模型请求，不会沿用旧授权。请重新核对当前预算和期限，再确认新范围；确认后 Owner 会从当前进度继续。'
      : exhausted ? '可在这里确认新的项目费用上限。原方案、已交付成果和历史占额会保留。' : '确认后，Owner会在项目总预算、目标和资料范围内自行规划、安排并启动团队，跟进进度、独立检查成果和组织返工。研发任务可在隔离工作树内自主新建和修改授权范围中的普通文件；敏感文件仍需确认。只有需要业务决定、扩大范围或触及外部敏感动作时才会回来商量；发布和外发不包含在内。'
  useEffect(() => {
    if (!editor.view || !canOffer || !budgetIncreaseEntered || editor.preview || editor.busy || editor.error) return
    const timer = window.setTimeout(() => { void act({ subject, action: 'preview' }) }, 250)
    return () => window.clearTimeout(timer)
  }, [act, budgetIncreaseEntered, canOffer, editor.busy, editor.error, editor.preview, editor.view, subject])
  if (typeof window === 'undefined' || !window.electronAPI?.paa?.project?.previewOwnerManagementDelegation) return null
  if ((active || reserving) && current) return <p role="status" className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
    <span>{reserving ? 'Owner 请求已预留额度，完成后会重新核对可用预算。' : '项目管理授权有效。实际进度及需要处理的事项见项目概览。'}</span><span>Owner模型：{current.modelId}</span>
    <DispatchSummary limits={current.dispatchLimits} />
    <button type="button" className="underline underline-offset-2" disabled={editor.busy} onClick={() => void act({ subject, action: 'revoke' })}>撤销授权</button>
  </p>
  return <section aria-label="Owner管理委托" className="space-y-3 rounded-2xl bg-primary/5 p-4 shadow-sm">
    <div><h3 className="text-sm font-medium">{title}</h3><p role={stale ? 'alert' : undefined} className="mt-1 text-xs leading-5 text-muted-foreground">{description}</p></div>
    {editor.error && <p role="alert" className="text-sm text-destructive">{editor.error}</p>}
    {current && <div className="space-y-2 rounded-xl bg-background/70 p-3 text-sm">
      <p>{editor.view?.detail}</p>
      {(editor.view?.ownerModelBudget ?? null) && <p className="text-xs text-muted-foreground">Owner已结算 {usd(editor.view!.ownerModelBudget!.settledMicros)}、按用量计入上界 {usd(editor.view!.ownerModelBudget!.ratedUsageMicros ?? 0)}、未知费用保守占额 {usd(editor.view!.ownerModelBudget!.inFlightMicros)}；当前项目预算的 {Math.round(editor.view!.ownerModelBudget!.ratio * 100)}% 上限为 {usd(editor.view!.ownerModelBudget!.limitMicros)}。占额可能超过旧授权上限；不会自动放宽预算。</p>}
      <p className="text-xs text-muted-foreground">模型 {current.modelId} · 预算上限 {usd(current.maxCostMicros)} · 已预留 {usd(editor.view?.reservedCostMicros ?? 0)} · 有效至 {new Date(current.expiresAt).toLocaleString()}</p>
      <p className="text-xs text-muted-foreground">预留金额按保守上界计算，不是实际账单；预算用尽或请求/费用状态不明时会暂停核对，不自动重试。</p>
      <DispatchSummary limits={current.dispatchLimits} />
      {stale && <button type="button" className="rounded-lg bg-background px-3 py-2 text-sm shadow-sm" disabled={editor.busy} onClick={() => void act({ subject, action: 'preview' })}>重新核对当前授权</button>}
      {needsRunReconciliation && <div className="space-y-3 rounded-lg bg-amber-500/10 p-3" role="alert"><p className="text-sm">{recovery ? '核对原请求后，可在下方确认新的规划请求。' : '当前不会处理新消息或重发模型请求。请先核对原请求是否已产生用量；刷新只读取本地最新状态，不会发送请求、释放预留或更改授权。'}</p>{attention && <div className="space-y-1 rounded-md bg-background/70 p-3 text-xs"><p className="font-medium">原请求核对信息</p>{attention.phase && <p>发生阶段：{phaseLabel[attention.phase]}</p>}<p>暂停原因：{attention.finishReason === 'length' ? '模型输出达到本次请求上限，未形成完整结果' : attentionReason[attention.reason]}</p><p>本地执行：{executionLabel[attention.executionStatus]} · Owner结论：{outcomeLabel[attention.outcomeState]}</p>{attention.outcomeDetail && <p>处理详情：{attention.outcomeDetail}</p>}<p>请求时间：{attention.requestStartedAt ? new Date(attention.requestStartedAt).toLocaleString() : '未知'}{attention.receiptCapturedAt ? ` · 回执时间：${new Date(attention.receiptCapturedAt).toLocaleString()}` : ''}</p>{attention.modelId && <p>模型：{attention.modelId}</p>}<p>模型用量：{attention.inputTokens !== null && attention.outputTokens !== null ? `输入 ${attention.inputTokens} / 输出 ${attention.outputTokens} tokens` : '未知或未报告'}</p><p>费用证据：{attention.costSource === 'runtime_reported' && attention.costUsd !== null ? `Runtime报告 ${usd(Math.round(attention.costUsd * 1000000))}（不是服务商账单核验）` : attention.costSource === 'unknown' ? '未知，尚无可信成本回执' : '没有成本回执'}</p><p>服务商请求编号：{attention.providerRequestId ?? '本地没有保存服务商请求编号'}{attention.providerResponseId ? ` · 响应编号：${attention.providerResponseId}` : ''}</p>{attention.lateUsage && <LateUsage usage={attention.lateUsage} />}<p>这些是应用本地保存的证据，不代表已确认账单。若要核对实际用量，可在服务商账单中按请求编号（如有）、模型与时间查找；{recovery ? '外部账单的核对结果可留作对照。' : '当前界面没有将外部账单核对结果写回并恢复授权的操作。'}</p></div>}<button type="button" className="rounded-lg bg-background px-3 py-2 text-sm shadow-sm" disabled={editor.busy || checkingRun} onClick={() => { setRunCheck({ subjectKey, status: 'checking' }); void load(subject).finally(() => setRunCheck({ subjectKey, status: 'done' })) }}>{checkingRun ? '正在读取本地状态…' : '重新读取上次请求状态'}</button>{checkingRun && <p role="status" aria-live="polite" className="text-xs">正在读取已保存的请求记录；不会联系模型或服务商。</p>}{runCheckDone && !checkingRun && !editor.error && <p role="status" aria-live="polite" className="text-xs">已重新读取本地状态；以上为当前保存的原请求证据，不会查询账单或解除暂停。</p>}</div>}
      {retryExecutionId && window.electronAPI.paa.project.retryOwnerQualityDecision && <section className="space-y-2" aria-label="继续成果验收">
        <p className="text-xs text-muted-foreground">确认后，在现有项目额度内预留最多 {usd(current.perRequestCeilingMicros)}，沿用原成果和独立评审。原浏览器验证过期时，先对同一成果补跑已授权的加载检查，再验收一次。原费用预留继续计入预算。</p>
        <button type="button" className="rounded-lg bg-background px-3 py-2 shadow-sm" disabled={currentRetry?.busy || currentRetry?.submitted}
          onClick={() => {
            const failedValidationId = currentRetry?.failedValidationId
            const pending = { subjectKey, executionId: retryExecutionId, busy: true, failedValidationId }
            setRetryStatus(pending)
            const settle = (result: { message: string; submitted?: boolean; failedValidationId?: string }) => {
              setRetryStatus(current => current === pending ? { ...pending, ...result, busy: false } : current)
            }
            void window.electronAPI.paa.project.retryOwnerQualityDecision({ ...subject, executionId: retryExecutionId, ...(failedValidationId ? { failedValidationId } : {}) })
              .then(response => {
                if (!response.ok) settle({ message: response.error.message })
                else if ('failedValidationId' in response.value) settle({
                  failedValidationId: response.value.failedValidationId,
                  message: '浏览器检查已结束且失败。可明确确认重试这项检查一次。',
                })
                else settle({ submitted: true, failedValidationId: undefined, message: '已保存续验请求，等待处理。' })
              })
              .catch(() => settle({ message: '续验请求保存失败，请重新核对项目状态。' }))
              .finally(() => void load(subject))
          }}>{currentRetry?.failedValidationId ? '确认重试浏览器检查' : '确认并继续成果验收'}</button>
      </section>}
      {retryMessage && <p role="status">{retryMessage}</p>}
      {(!current.conversationEnabled || !current.qualityDecisionEnabled || !current.fullDeliveryReviewEnabled || !current.executionFollowupEnabled) && <p className="text-xs">当前委托不包含所有持续对话、完整成果检查和主动跟进能力；启用缺少的范围需要重新确认。</p>}
      {editor.view?.revokedAt != null || editor.view?.state === 'revoked' ? <p role="status">后续管理授权已撤销。</p> : <button type="button" className="text-xs underline" disabled={editor.busy} onClick={() => void act({ subject, action: 'revoke' })}>撤销后续管理授权</button>}
    </div>}
    {canOffer && <fieldset disabled={editor.busy} className="space-y-3 rounded-xl bg-background/70 p-3">
      <legend className="px-1 text-xs font-medium">项目总预算与管理范围</legend>
      <p className="text-xs leading-5 text-muted-foreground">这是{scope}Owner与团队共用的项目总模型费用上限，覆盖规划、员工执行、独立检查和后续跟进。确认一次后，Owner会在该额度内自主推进，不会逐步要求你批准普通计划或员工启动。</p>
      <div className="grid gap-3 sm:grid-cols-2">{([{ key: 'budgetUsd', label: '项目总模型费用上限（美元）', min: 0.01, max: 100, step: 0.01 }, { key: 'hours', label: '授权有效时间（小时）', min: 1, max: 168, step: 1 }] as const).map(item => <label key={item.key} className="block text-xs">{item.label}<input aria-label={item.label} className="mt-1 w-full rounded-lg bg-muted/50 p-2 text-sm" type="number" min={item.min} max={item.max} step={item.step} value={editor[item.key]} onChange={event => edit({ subject, patch: { [item.key]: event.target.value } })} /></label>)}</div>
      <details className="space-y-2 text-xs">
        <summary className="cursor-pointer">限制员工自动派工（可选）</summary>
        <p>按项目滚动统计，跨午夜和重新授权都不清零。排队占用名额，未知费用保留预留。三项留空时仅沿用已有预算。</p>
        <div className="grid gap-3 sm:grid-cols-3">
          {([{ key: 'starts24h', label: '24 小时次数' }, { key: 'cost24hUsd', label: '24 小时费用（美元）' },
            { key: 'perStartUsd', label: '单次费用（美元）' }] as const).map(({ key, label }) =>
            <label key={key}>{label}<input className="mt-1 w-full rounded-lg bg-muted/50 p-2 text-sm" type="text"
              inputMode={key === 'starts24h' ? 'numeric' : 'decimal'} value={editor[key] ?? ''} disabled={editor.busy}
              onChange={event => edit({ subject, patch: { [key]: event.target.value } })} /></label>)}
        </div>
      </details>
      {!editor.preview && editor.error && <button type="button" className="rounded-xl bg-background px-4 py-2 text-sm shadow-sm" disabled={editor.busy} onClick={() => void act({ subject, action: 'preview' })}>重新核对授权范围</button>}
      {exhausted && !budgetIncreaseEntered && <p className="text-xs text-muted-foreground">输入高于当前授权的项目费用上限后可预览。</p>}
      {budgetIncreaseEntered && editor.preview && <div className="space-y-3 rounded-xl bg-background p-3 text-sm">
        <p className="text-xs text-muted-foreground">本次Owner模型：{editor.preview.modelId}</p>
        <p>你授权 Owner 在{scope}内按目标规划、组织团队、跟进进度并检查成果。项目总模型费用上限为 {usd(editor.preview.maxCostMicros)}，有效至 {new Date(editor.preview.expiresAt).toLocaleString()}。授权内的计划、派工、执行、独立检查和返工由 Owner 自主决定。</p>
        <p className="text-sm">该总额同时覆盖Owner规划、员工执行和独立检查；系统会持续核算已预留金额与可用余额。确认此授权后，Owner会自动继续，不需要你再批准普通方案或逐项启动员工。</p>
        <details className="rounded-lg bg-muted/30 p-3 text-xs leading-5">
          <summary className="cursor-pointer">查看数据与费用范围</summary>
          <div className="mt-2 space-y-2">
            <p>为完成规划和跟进，Owner会读取{taskId ? '本任务及关联项目' : '本项目'}目标、约束、任务、对话、团队候选及员工进展/完整成果，并据此作质量判断。只有你已授权的资料与源码才会用于模型分析。</p>
            <p>Owner会读取本项目已授权上下文并组织现有员工。员工执行、验收和授权内返工由Owner自主组织；本授权不包含发布或外发。扩大资料范围或作重大业务决定前，Owner会暂停受影响部分并征求你的意见。</p>
            <p>系统在项目总额下按单次费用上界做内部预留；每次管理请求最多预留 {usd(editor.preview.perRequestCeilingMicros)}。预留不是实际账单。额度用尽、余额不足或请求/费用状态不明时会暂停核对，不自动重试；只有确实需要扩大额度或资料范围时才回来询问。</p>
          </div>
        </details>
        <DispatchSummary limits={editor.preview.dispatchLimits} />
        {!editor.preview.dispatchLimits && current?.dispatchLimits && <p role="alert">本次确认将移除原有的自动派工限制，项目总预算仍有效。</p>}
        {editor.preview.recoveryBudget && <p>历史预留 {usd(editor.preview.recoveryBudget.reservedMicros)} · 本次最多预留 {usd(editor.preview.perRequestCeilingMicros)} · 预留后项目预算余额 {usd(editor.preview.recoveryBudget.remainingMicros)}</p>}
        <button type="button" className="rounded-xl bg-primary px-4 py-2 text-sm text-primary-foreground" onClick={() => void act({ subject, action: 'confirm' })}>{editor.preview.initialPlanningRecovery ? '授权并重新规划一次' : '确认范围，让 Owner 自主推进'}</button>
      </div>}
    </fieldset>}
    {editor.busy && <p role="status" className="text-xs">正在核对授权范围…</p>}
  </section>
}
