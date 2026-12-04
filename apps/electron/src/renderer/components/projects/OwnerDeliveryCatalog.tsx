import type { OwnerExecutionCommandView, OwnerManagementDeliveryItem, OwnerManagementMessage, ProjectDeliverable } from '@gravitas/shared'
import { atom, useAtom } from 'jotai'
import { useMemo, type ReactNode } from 'react'
import { ArrowUpRight } from 'lucide-react'
import { OwnerDeliveredArtifact } from './OwnerDeliveredArtifact'
import { findLatestDeliveryReview } from './owner-delivery-reference'

type DeliveryReference = { messageId: string; stepKey: string; artifactHash: string }

export function ownerDeliveryItems(messages: readonly OwnerManagementMessage[]) {
  return messages.flatMap(message => message.role === 'assistant' && message.kind === 'delivery'
    ? (message.delivery?.items ?? []).map(item => ({ message, item })) : [])
}

/** 仅展示每个当前执行步骤最近的完整产物；同一版本正式交付后，改用交付记录。 */
export function ownerExecutionArtifacts(commands: readonly OwnerExecutionCommandView[], deliveries: ReturnType<typeof ownerDeliveryItems>) {
  const seen = new Set<string>()
  return commands.filter(command => command.role === 'executor' && command.state === 'settled' && command.executionStatus === 'completed')
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .flatMap(command => {
      const artifact = command.textDelivery?.artifact
      if (!artifact?.content) return []
      const step = command.stepKey ?? command.taskId
      if (seen.has(step)) return []
      seen.add(step)
      if (deliveries.some(({ item }) => item.stepKey === step && item.artifactHash === artifact.contentSha256)) return []
      const item: OwnerManagementDeliveryItem = { stepKey: step, title: command.taskTitle, artifactHash: artifact.contentSha256, content: artifact.content, acceptanceCriteria: command.acceptanceCriteria, reviewerSummary: '', ownerDecision: '' }
      return [{ commandId: command.commandId, updatedAt: command.updatedAt, item }]
    })
}

const rowClass = 'flex w-full cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 text-left hover:bg-muted/50 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring'

function ExecutionArtifactRow({ item, children }: { item: OwnerManagementDeliveryItem; children: ReactNode }): React.ReactElement {
  const openAtom = useMemo(() => atom(false), [])
  const [open, setOpen] = useAtom(openAtom)
  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className={rowClass}>{children}</summary>
    {open && <div className="p-3"><OwnerDeliveredArtifact source="execution" item={item} /></div>}
  </details>
}

export function OwnerDeliveryCatalog({ messages, deliveries, artifacts, acceptanceTarget, loading, error, compact, onSelect, onShowAll }: {
  messages: readonly OwnerManagementMessage[]
  deliveries: ReturnType<typeof ownerDeliveryItems>
  artifacts: ReturnType<typeof ownerExecutionArtifacts>
  acceptanceTarget?: ProjectDeliverable
  loading: boolean
  error: string
  compact?: boolean
  onSelect: (reference: DeliveryReference) => void
  onShowAll?: () => void
}): React.ReactElement {
  const rows = [
    ...deliveries.map(({ message, item }) => {
      const reference = { messageId: message.id, stepKey: item.stepKey, artifactHash: item.artifactHash }
      const review = findLatestDeliveryReview(messages, message.taskId, reference)
      const status = review?.deliveryReviewDecision === 'accepted' ? '已认可版本' : review?.deliveryReviewDecision === 'changes_requested' ? '已提出修改' : 'Owner 已交付'
      return { key: JSON.stringify([message.id, item.stepKey, item.artifactHash]), date: message.createdAt, item, status, reference }
    }),
    ...artifacts.filter(({ item }) => item.content !== acceptanceTarget?.content).map(({ commandId, updatedAt, item }) => ({ key: commandId, date: updatedAt, item, status: '执行产物 · 待核对', reference: undefined })),
    ...(acceptanceTarget ? [{
      key: `${acceptanceTarget.id}:${acceptanceTarget.version}`,
      date: acceptanceTarget.at,
      item: { stepKey: acceptanceTarget.id, title: acceptanceTarget.title, artifactHash: `${acceptanceTarget.id}:${acceptanceTarget.version}`, content: acceptanceTarget.content, acceptanceCriteria: acceptanceTarget.definitionOfDone, ownerDecision: '', reviewerSummary: '' },
      status: '待业务验收',
      reference: undefined,
    }] : []),
  ].sort((a, b) => b.date - a.date)
  const visibleRows = compact ? rows.slice(0, 3) : rows

  return <section aria-label={compact ? '近期交付物' : '项目交付物'} className="min-w-0 space-y-2">
    <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-base font-semibold">{compact ? '近期交付物' : '交付物'}</h3>
      {onShowAll && <button type="button" className="inline-flex items-center gap-1 rounded text-xs font-medium text-primary hover:underline focus-visible:ring-2 focus-visible:ring-ring" onClick={onShowAll}>全部成果 <ArrowUpRight className="size-3.5" aria-hidden="true" /></button>}
    </div>
    {error ? <p role="alert" className="text-sm text-destructive">成果读取失败，请重新读取 Owner 对话。</p> : loading && !rows.length ? <p className="text-sm text-muted-foreground">正在读取成果…</p> : !rows.length ? <p className="rounded-xl bg-muted/40 p-4 text-sm text-muted-foreground">当前没有可查看的交付物。</p> : <ul className="divide-y divide-border/60 overflow-hidden rounded-xl bg-card shadow-sm ring-1 ring-border/40">
      {visibleRows.map(({ key, date, item, status, reference }) => {
        const label = <><span className="min-w-0 flex-1 truncate text-sm font-medium" title={item.title}>{item.title}</span><span className="text-xs text-muted-foreground">{status}</span><time className="whitespace-nowrap text-xs tabular-nums text-muted-foreground" dateTime={new Date(date).toISOString()}>{new Date(date).toLocaleDateString('zh-CN')}</time><ArrowUpRight className="size-4 text-primary" aria-hidden="true" /></>
        return <li key={key}>{reference
          ? <button type="button" className={rowClass} onClick={() => onSelect(reference)}>{label}</button>
          : <ExecutionArtifactRow item={item}>{label}</ExecutionArtifactRow>}</li>
      })}
    </ul>}
  </section>
}
