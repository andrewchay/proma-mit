import { atom, useAtom } from 'jotai'
import { useMemo } from 'react'
import type { OwnerManagementDeliveryReference, OwnerPublication, ProjectOwnerGoalResult } from '@gravitas/shared'

export function OwnerPublicationPanel({ projectId, reference, initialDestination, initiallyOpen }: { projectId: string; reference: OwnerManagementDeliveryReference; initialDestination?: string; initiallyOpen?: boolean }) {
  const api = window.electronAPI.paa.project
  const panel = useMemo(() => atom({
    destinations: [] as Array<{ id: string; chatId: string }>,
    publications: [] as OwnerPublication[],
    selected: initialDestination ?? '', error: '', loading: false, loaded: false,
  }), [projectId, reference.messageId, reference.artifactHash, reference.stepKey, initialDestination])
  const [state, set] = useAtom(panel)
  const active = state.publications.find(publication => publication.destinationId === state.selected)
  async function update(action: () => Promise<void>) {
    set(previous => ({ ...previous, loading: true, error: '' }))
    try { await action() }
    catch (error) { set(previous => ({ ...previous, error: error instanceof Error ? error.message : String(error) })) }
    finally { set(previous => ({ ...previous, loading: false })) }
  }
  function value<T>(result: ProjectOwnerGoalResult<T>): T {
    if (!result.ok) throw new Error(result.error.message)
    return result.value
  }
  const load = () => update(async () => {
    const data = value(await api.listOwnerPublications({ projectId, reference }))
    set(previous => ({ ...previous, loaded: true, ...data, selected: previous.selected || data.destinations[0]?.id || '' }))
  })
  function remember(publication: OwnerPublication) {
    set(previous => ({ ...previous, publications: [publication, ...previous.publications.filter(item => item.id !== publication.id)] }))
  }
  if (!api.listOwnerPublications) return null
  return <details open={initiallyOpen || undefined} className="mt-3 rounded-lg border p-3 text-sm" onToggle={event => { if (event.currentTarget.open && !state.loaded && !state.loading) void load() }}>
    <summary className="cursor-pointer font-medium">发布成果到飞书</summary>
    {state.loading && <p role="status" className="mt-2">正在核对发布记录…</p>}
    {state.error && <p role="alert" className="mt-2 text-xs text-destructive">{state.error}</p>}
    {state.loaded && !state.destinations.length && <p className="mt-2 text-muted-foreground">请在「Owner 来源」绑定需要接收发布的飞书会话。</p>}
    {state.destinations.length > 0 && <div className="mt-3 flex flex-wrap gap-2">
      <select aria-label="飞书发布会话" disabled={state.loading} className="rounded-md border bg-background p-1" value={state.selected} onChange={event => set(previous => ({ ...previous, selected: event.target.value }))}>
        {state.destinations.map(target => <option key={target.id} value={target.id}>{target.chatId}</option>)}
      </select>
      {(!active || active.state === 'awaiting_approval') && <button type="button" disabled={state.loading} className="rounded-md border px-2" onClick={() => void update(async () => {
        remember(value(await api.prepareOwnerPublication({ projectId, reference, destinationId: state.selected })))
      })}>核对发布版本</button>}
    </div>}
    {active?.state === 'awaiting_approval' && <p className="mt-2">
      将把当前打开的成果正文发送到飞书会话 {active.chatId}。
      <button type="button" disabled={state.loading} className="ml-2 rounded-md bg-primary px-2 py-1 text-primary-foreground" onClick={() => void update(async () => {
        remember(value(await api.approveOwnerPublication({ projectId, id: active.id, approvalHash: active.approvalHash })))
      })}>确认对外发布</button>
    </p>}
    {active?.state === 'sending' && <p className="mt-2">发布请求已受理，等待回执。</p>}
    {active?.state === 'sent' && <p className="mt-2">已发布。飞书回执 {active.receipt}</p>}
    {active?.state === 'needs_confirmation' && <p className="mt-2">发布结果待确认。请先在原飞书会话核对，系统会保留这条记录。</p>}
    {state.publications.some(item => item.destinationId !== state.selected && item.state === 'needs_confirmation') && <p className="mt-2">另有发布结果待确认，请核对原会话。</p>}
  </details>
}
