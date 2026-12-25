import { useMemo } from 'react'
import { atom, useAtom } from 'jotai'
import type { ProactiveApproval } from '@gravitas/shared'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog'
import { Button } from '../ui/button'
import { EmployeeCapabilityApprovalDetails } from '../proactive/EmployeeCapabilityApprovalDetails'

export function WorkbenchCapabilityApproval({ approval, onClose, onResolved }: {
  approval: ProactiveApproval
  onClose: () => void
  onResolved: () => void
}): React.ReactElement {
  const [reason, setReason] = useAtom(useMemo(() => atom(''), []))
  const [busy, setBusy] = useAtom(useMemo(() => atom(false), []))
  const [result, setResult] = useAtom(useMemo(() => atom<ProactiveApproval | null>(null), []))
  const [error, setError] = useAtom(useMemo(() => atom(''), []))

  async function resolve(decision: 'approve' | 'reject') {
    setBusy(true)
    setError('')
    try {
      const updated = await window.electronAPI.paa.agentEmployees.resolveCapabilityApproval(approval.id, decision, reason.trim())
      if (!updated) throw new Error('审批已不可用，请刷新工作台')
      setResult(updated)
      onResolved()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '员工能力审批失败')
    } finally {
      setBusy(false)
    }
  }

  return <Dialog open onOpenChange={open => { if (!open && !busy) onClose() }}>
    <DialogContent className="max-h-[85vh] overflow-y-auto">
      <DialogHeader>
        <DialogTitle>{approval.title}</DialogTitle>
        <DialogDescription>{approval.summary}</DialogDescription>
      </DialogHeader>
      <EmployeeCapabilityApprovalDetails approval={approval} />
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {result?.executionStatus === 'failed' && <p role="alert" className="text-sm text-destructive">{result.executionError ?? '批准后执行失败，能力未激活。'}</p>}
      {result?.executionStatus === 'succeeded' && <p role="status" className="text-sm text-primary">已批准并激活能力版本。</p>}
      {result?.executionStatus === 'pending' && <p role="status" className="text-sm text-muted-foreground">已记录批准，等待执行结果。</p>}
      {result?.status === 'rejected' && <p role="status" className="text-sm text-muted-foreground">已拒绝该候选。</p>}
      {!result && <label className="block text-sm">审批理由（同意时必填）
        <textarea className="mt-1 min-h-16 w-full rounded-md border bg-background p-2" value={reason}
          maxLength={1000} disabled={busy} onChange={event => setReason(event.target.value)} />
      </label>}
      <DialogFooter>
        <Button variant="outline" disabled={busy} onClick={onClose}>关闭</Button>
        {!result && <>
          <Button variant="outline" disabled={busy} onClick={() => void resolve('reject')}>拒绝</Button>
          <Button disabled={busy || !reason.trim()} onClick={() => void resolve('approve')}>同意并激活</Button>
        </>}
      </DialogFooter>
    </DialogContent>
  </Dialog>
}
