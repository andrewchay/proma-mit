import * as React from 'react'
import { atom, useAtom } from 'jotai'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import type { TraceReviewDecision, TraceReviewEvidence, TraceReviewInput } from '../../../types/agent-trace'

const DECISION: Record<TraceReviewDecision, string> = {
  needs_evidence: '待补证', adopted: '已采纳', rejected: '已否定', replaced: '已被替换',
}

const SOURCE: Record<string, string> = {
  matches: '源版本一致', changed: '源版本已变化', missing: '源文件无法读取', unverified: '源版本未核验',
}

const fieldClass = 'h-8 w-full rounded-md border border-input bg-background px-2'

export function AgentTraceReview({ sessionId, traceId }: { sessionId: string; traceId: string }): React.ReactElement {
  const state = React.useMemo(() => atom<{ evidence?: TraceReviewEvidence; busy: boolean }>({ busy: false }), [sessionId, traceId])
  const [{ evidence, busy }, setState] = useAtom(state)

  const load = async (): Promise<void> => {
    setState((current) => ({ ...current, busy: true }))
    try { setState({ evidence: await window.electronAPI.getAgentTraceReview(sessionId, traceId), busy: false }) }
    catch (error) {
      toast.error(error instanceof Error ? error.message.replace(/^.*?Error: /, '') : '无法读取 Trace 证据')
      setState({ busy: false })
    }
  }

  const submit = async (event: React.FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (!evidence || busy) return
    const fields = new FormData(event.currentTarget)
    const value = (name: string): string => String(fields.get(name) ?? '').trim()
    const output = value('output')
    const input: TraceReviewInput = {
      traceFingerprint: evidence.traceFingerprint, scenario: value('scenario'), reason: value('reason'), decision: value('decision') as TraceReviewDecision,
      correctionMessageId: value('correction') || undefined,
      acceptedMessageId: output.startsWith('message:') ? output.slice(8) : undefined,
      acceptedArtifactRef: output.startsWith('artifact:') ? output.slice(9) : undefined,
      skillRef: value('skill') || undefined,
    }
    const regression = { statement: value('statement'), expected: value('expected'), excluded: value('excluded') }
    if (Object.values(regression).some(Boolean)) input.regression = regression
    setState((current) => ({ ...current, busy: true }))
    try {
      const receipt = await window.electronAPI.saveAgentTraceReview(sessionId, traceId, input)
      if (!receipt) {
        setState((current) => ({ ...current, busy: false }))
        return
      }
      toast.success(receipt.proposalId ? '复核和回归提案已冻结' : '已保存复核结论')
      await load()
    } catch (error) {
      toast.error(error instanceof Error ? error.message.replace(/^.*?Error: /, '') : '无法保存复核结论')
      setState((current) => ({ ...current, busy: false }))
    }
  }

  if (!evidence) return <Button className="mt-3" variant="outline" size="sm" disabled={busy} onClick={() => void load()}>{busy ? '正在核对…' : '复核这条 Trace'}</Button>

  const messages = evidence.messages.filter((message) => message.match === 'verified')
  const skills = evidence.assets.filter((asset) => asset.kind === 'skill')
  const artifacts = evidence.assets.filter((asset) => asset.kind === 'artifact')

  return (
    <section className="mt-3 space-y-3 rounded-lg bg-muted/40 p-3" aria-label="Trace 证据复核">
      <div className="flex items-center justify-between gap-2">
        <h4 className="font-medium">Trace 证据复核</h4>
        <Button variant="ghost" size="sm" disabled={busy} onClick={() => void load()}>重新核对</Button>
      </div>
      {skills.some((skill) => skill.sourceStatus === 'changed' || skill.sourceStatus === 'missing') && (
        <p role="alert" className="rounded-md bg-destructive/10 px-2 py-1.5 text-destructive">部分本地 Skill 与运行时记录的源版本不一致。</p>
      )}
      {(evidence.assets.length > 0 || evidence.tools.length > 0) && (
        <details>
          <summary className="cursor-pointer">核对资产和工具指纹</summary>
          <ul className="mt-2 max-h-36 space-y-1 overflow-auto break-all text-muted-foreground">
            {evidence.assets.map((asset) => (
              <li key={asset.ref}>{asset.workspaceSkillSlug ?? asset.kind} · {asset.sourceStatus && SOURCE[asset.sourceStatus]} · {asset.sourceFingerprint ?? asset.fingerprint}</li>
            ))}
            {evidence.tools.map((tool) => (
              <li key={tool.id}>{tool.name} · {tool.outcome === 'ok' ? '成功' : tool.outcome === 'error' ? '失败' : '状态不明'}
                {tool.inputFingerprint && ` · 输入 ${tool.inputFingerprint}`}{tool.resultFingerprint && ` · 结果 ${tool.resultFingerprint}`}</li>
            ))}
          </ul>
        </details>
      )}
      {!evidence.ready && <p className="text-muted-foreground">此 Trace 尚在写入或采集被截断，现有记录可供回看。</p>}
      {evidence.ready && (
        <form className="grid gap-2" onSubmit={(event) => void submit(event)}>
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="grid gap-1">业务场景<Input name="scenario" required maxLength={100} /></label>
            <label className="grid gap-1">复核结论
              <select name="decision" className={fieldClass}>{Object.entries(DECISION).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select>
            </label>
            <label className="grid min-w-0 gap-1">纠错消息
              <select name="correction" className={fieldClass}>
                <option value="">未选择</option>
                {messages.filter((message) => message.role === 'user').map((message) => <option key={message.id} value={message.id}>{message.preview}</option>)}
              </select>
            </label>
            <label className="grid min-w-0 gap-1">最终输出或产物
              <select name="output" className={fieldClass}>
                <option value="">未选择</option>
                {messages.filter((message) => message.role === 'assistant').map((message) => <option key={message.id} value={`message:${message.id}`}>{message.preview}</option>)}
                {artifacts.map((asset) => <option key={asset.ref} value={`artifact:${asset.ref}`}>产物 · {asset.fingerprint.slice(0, 20)}</option>)}
              </select>
            </label>
          </div>
          <label className="grid gap-1">复核说明<Textarea name="reason" required maxLength={1500} rows={2} /></label>
          <details>
            <summary className="cursor-pointer">为现有 Skill 冻结回归提案</summary>
            <div className="mt-2 grid gap-2">
              <label className="grid gap-1">拟更新的 Skill
                <select name="skill" className={fieldClass}>
                  <option value="">未选择</option>
                  {skills.filter((skill) => skill.sourceStatus === 'matches').map((skill) => <option key={skill.ref} value={skill.ref}>{skill.workspaceSkillSlug}</option>)}
                </select>
              </label>
              <label className="grid gap-1">脱敏后的复现输入<Textarea name="statement" maxLength={3000} rows={2} /></label>
              <label className="grid gap-1">正确行为<Textarea name="expected" maxLength={1500} rows={2} /></label>
              <label className="grid gap-1">不适用范围<Textarea name="excluded" maxLength={1500} rows={2} /></label>
            </div>
          </details>
          <Button className="justify-self-start" size="sm" disabled={busy}>保存复核</Button>
        </form>
      )}
      {evidence.reviews.length > 0 && (
        <ul className="space-y-1 break-all text-muted-foreground" aria-label="复核回执">
          {evidence.reviews.map((review) => (
            <li key={review.id}>{new Date(review.createdAt).toLocaleString()} · {review.scenario} · {DECISION[review.decision]}
              {review.proposalId && ` · 待评测 ${review.proposalId} · ${review.caseId}`}</li>
          ))}
        </ul>
      )}
    </section>
  )
}
