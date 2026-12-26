import { useEffect, useState } from 'react'

/** 审核的是当前可见的文本。扫描只提示风险，不代替用户核对预期行为。 */
export function LearningSampleReview({ sample, onSaved }: {
  sample: { id: string; evidenceSummary: string; privacyStatus: string }
  onSaved: () => Promise<void>
}) {
  const [draft, setDraft] = useState(sample.evidenceSummary)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [warning, setWarning] = useState('')
  const api = window.electronAPI.paa.agentEmployees
  const pending = sample.privacyStatus === 'pending'
  const summary = draft.trim()

  useEffect(() => {
    if (!pending || !summary) return
    let active = true
    const timer = setTimeout(() => {
      void api.scanSampleContent(summary).then(findings => {
        if (active) setWarning(findings.map(item => item.message).join('、'))
      }).catch(() => { if (active) setWarning('暂时无法扫描，保存前会重新核查。') })
    }, 300)
    return () => { active = false; clearTimeout(timer) }
  }, [api, pending, summary])

  async function save(exclude: boolean) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      if (exclude) {
        if (!confirm('排除后该样本将不能进入能力候选输入，确认继续？')) return
        if (!await api.excludeLearningSample(sample.id)) throw new Error('样本不存在，请刷新后再试')
      } else {
        const findings = await api.scanSampleContent(summary)
        const risks = findings.map(item => item.message + '（' + item.excerpt + '）').join('\n')
        if (!confirm([risks, '请确认已核对预期行为，删除了身份、密钥、路径及会话原文。确认只将这份摘要用于评测？'].filter(Boolean).join('\n\n'))) return
        if (!await api.reviewLearningSample(sample.id, summary)) throw new Error('样本不存在，请刷新后再试')
      }
      await onSaved()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '无法更新学习样本')
    } finally { setBusy(false) }
  }

  if (sample.privacyStatus === 'excluded') return null
  return <>
    {pending && <>
      <label className="mt-2 block">脱敏摘要 · 写明错误、预期行为和核验依据
        <textarea className="mt-1 w-full rounded border bg-background p-2 text-xs" disabled={busy} value={draft}
          onChange={event => { setDraft(event.target.value); setWarning(''); setError('') }} />
      </label>
      {warning && <p className="text-amber-700 dark:text-amber-300">{warning}</p>}
      {summary.length > 2000 && <p role="alert">评测仅使用前 2000 字，请将预期行为和依据放在此范围内。</p>}
      <button type="button" disabled={busy || !summary}
        className="mr-2 mt-2 rounded bg-primary px-2 py-1 text-xs text-primary-foreground disabled:opacity-50"
        onClick={() => void save(false)}>标记可用于评测</button>
    </>}
    <button type="button" disabled={busy} className="mt-2 rounded px-2 py-1 text-xs text-destructive disabled:opacity-50"
      onClick={() => void save(true)}>排除样本</button>
    {error && <p role="alert" className="text-destructive">{error}</p>}
  </>
}
