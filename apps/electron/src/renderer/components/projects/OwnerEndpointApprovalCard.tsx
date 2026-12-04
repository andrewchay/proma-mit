import { useId, useMemo, useRef, type FormEvent } from 'react'
import { atom, useAtom } from 'jotai'
import type { OwnerEndpointApproval, ProjectOwnerGoalSubject } from '@gravitas/shared'
import { Button } from '../ui/button'

const fieldLabels = {
  positive_number: '正数',
  number: '数字',
  string: '非空文字',
  true: '为真',
}

export function OwnerEndpointApprovalCard({ subject, approval, onChanged }: {
  subject: ProjectOwnerGoalSubject
  approval: OwnerEndpointApproval
  onChanged: () => void
}) {
  const credentialId = useId()
  const credentialInput = useRef<HTMLInputElement>(null)
  const state = useMemo(() => atom({ busy: false, error: '' }), [])
  const [{ busy, error }, setState] = useAtom(state)
  async function approve(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    const credential = credentialInput.current?.value
    if (credentialInput.current) credentialInput.current.value = ''
    setState({ busy: true, error: '' })
    let error = ''
    try {
      const result = await window.electronAPI.paa.project.approveOwnerEndpointCheck({ ...subject, validationId: approval.validationId, credential })
      if (!result.ok) error = result.error.message
    } catch {
      error = '暂时无法启动接口验证，请刷新项目后重试。'
    } finally {
      setState({ busy: false, error })
      onChanged()
    }
  }
  return (
    <form onSubmit={approve} className="space-y-3 rounded-lg bg-amber-500/10 p-3 text-sm" aria-label="确认真实接口验证">
      <p className="font-medium">允许本机访问数据接口一次</p>
      <p className="break-all font-mono text-xs">GET {approval.url}</p>
      <p className="text-muted-foreground">绑定成果 {approval.snapshotHash.slice(0, 12)}，只保存请求状态和字段检查结果。</p>
      <p className="text-muted-foreground">{approval.auth === 'none' ? '同时检查本地文件页面需要的跨域响应。' : '仅检查带凭据的服务端请求。'}</p>
      <ul className="list-inside list-disc break-all text-xs">
        {approval.checks.map(check => <li key={check.path}>{check.path} · {fieldLabels[check.type]}</li>)}
      </ul>
      {approval.auth === 'bearer' && <div className="space-y-1">
        <label htmlFor={credentialId} className="block">本次请求的 Bearer 令牌</label>
        <input ref={credentialInput} id={credentialId} type="password" required maxLength={2048} autoComplete="off" disabled={busy} className="w-full rounded-md border border-input bg-background px-3 py-2" />
      </div>}
      {error && <p role="alert" className="text-destructive">{error}</p>}
      <Button size="sm" type="submit" disabled={busy}>{busy ? '正在本机验证…' : '允许并验证'}</Button>
    </form>
  )
}
