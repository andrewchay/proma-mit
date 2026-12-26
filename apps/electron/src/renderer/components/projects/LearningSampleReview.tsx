import { useEffect, useMemo, useState } from 'react'
import { atom, useAtom } from 'jotai'
import { formatCorrection, mistakeTypes, parseCorrection, reviewLimit, type MistakeType } from '../../../types/learning-review'

export function LearningSampleText({ text }: { text: string }) {
  try {
    const item = parseCorrection(text)
    if (item) return <>{item.category} · {item.input}<br />预期行为 · {item.expected}<br />核验依据 · {item.evidence}</>
  } catch { /* 原始或旧版摘要仍可查看。 */ }
  return <>{text}</>
}

export function LearningCoverage({ samples }: {
  samples: Array<{ projectId?: string; privacyStatus: string; outcome: string; evidenceSummary: string }>
}) {
  const projects = new Set<string>()
  const categories = new Set<MistakeType>()
  let reviewed = 0
  let pending = 0
  for (const sample of samples) {
    if (sample.outcome === 'manual_excluded' || !sample.projectId?.trim()) continue
    if (sample.privacyStatus === 'pending') pending++
    if (sample.privacyStatus !== 'sanitized' || !sample.evidenceSummary.trim()) continue
    try {
      const item = parseCorrection(sample.evidenceSummary.trim())
      if (item) categories.add(item.category)
    } catch { continue }
    projects.add(sample.projectId)
    reviewed++
  }
  const missing = mistakeTypes.filter(type => !categories.has(type))
  return <div className="mb-2 space-y-1 text-muted-foreground">
    <p>员工范围 · 已审核 {reviewed} 条，覆盖 {projects.size} 个项目，待审核 {pending} 条。</p>
    <p>{reviewed < 3 || projects.size < 2 ? '按项目留出至少需要 3 条已审核样本，来自至少 2 个项目。' : '已满足数量门槛，启动时还需按作用域核对重复案例。'}</p>
    {!!missing.length && <p>尚无已审核的纠错类型 · {missing.join('、')}</p>}
  </div>
}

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
  const [review, setReview] = useAtom(useMemo(() => atom({
    category: '' as MistakeType | '', expected: '', evidence: '',
  }), []))
  const { category, expected, evidence } = review
  const summary = category ? formatCorrection(category, draft, expected, evidence) : draft.trim()
  const incomplete = !draft.trim() || summary.length > reviewLimit || (category && (!expected.trim() || !evidence.trim()))
  const scanText = category ? [draft.trim(), expected.trim(), evidence.trim()].join('\n') : summary

  useEffect(() => {
    if (!pending || !scanText) return
    let active = true
    const timer = setTimeout(() => {
      void api.scanSampleContent(scanText).then(findings => {
        if (active) setWarning(findings.map(item => item.message).join('、'))
      }).catch(() => { if (active) setWarning('暂时无法扫描，保存前会重新核查。') })
    }, 300)
    return () => { active = false; clearTimeout(timer) }
  }, [api, pending, scanText])

  async function save(exclude: boolean) {
    if (busy || (!exclude && incomplete)) return
    setBusy(true)
    setError('')
    try {
      if (exclude) {
        if (!confirm('排除后该样本将不能进入能力候选输入，确认继续？')) return
        if (!await api.excludeLearningSample(sample.id)) throw new Error('样本不存在，请刷新后再试')
      } else {
        const findings = await api.scanSampleContent(scanText)
        const risks = findings.map(item => item.message + '（' + item.excerpt + '）').join('\n')
        const preview = category ? '仅任务材料给被测模型，预期行为和依据用于评分，可能提供给独立评判模型。' : '普通摘要全部提供给被测模型，请勿写入评分答案。'
        if (!confirm([risks, preview, '请确认已核对预期行为，删除了身份、密钥、路径及会话原文。确认只将这份摘要用于评测？'].filter(Boolean).join('\n\n'))) return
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
      <label className="mt-2 block">评测类型
        <select className="ml-2 rounded border bg-background p-1" disabled={busy} value={category} onChange={e => {
          setReview({ ...review, category: e.target.value as typeof category })
          setError(''); setWarning('')
        }}>
          <option value="">普通摘要</option>
          {mistakeTypes.map(type => <option key={type} value={type}>纠错 · {type}</option>)}
        </select>
      </label>
      <label className="mt-2 block">{category ? '脱敏任务材料 · 不要包含答案' : '脱敏摘要 · 被测模型可见，需要隐藏答案时请选择纠错类型'}
        <textarea className="mt-1 w-full rounded border bg-background p-2 text-xs" disabled={busy} value={draft}
          onChange={event => { setDraft(event.target.value); setWarning(''); setError('') }} />
      </label>
      {category && <>
        <p className="mt-1 text-muted-foreground">以下两项只用于评分，独立评判模型可见。请先脱敏。</p>
        {(['expected', 'evidence'] as const).map(key => <label key={key} className="mt-2 block">
          {key === 'expected' ? '预期行为' : '核验依据'}
          <textarea disabled={busy} className="mt-1 w-full rounded border bg-background p-2 text-xs"
            value={review[key]} onChange={e => { setReview({ ...review, [key]: e.target.value }); setWarning(''); setError('') }} />
        </label>)}
      </>}
      {warning && <p className="text-amber-700 dark:text-amber-300">{warning}</p>}
      {summary.length > reviewLimit && <p role="alert">请将评测内容缩短 {summary.length - reviewLimit} 个字符，避免截断。</p>}
      <button type="button" disabled={busy || Boolean(incomplete)}
        className="mr-2 mt-2 rounded bg-primary px-2 py-1 text-xs text-primary-foreground disabled:opacity-50"
        onClick={() => void save(false)}>标记可用于评测</button>
    </>}
    <button type="button" disabled={busy} className="mt-2 rounded px-2 py-1 text-xs text-destructive disabled:opacity-50"
      onClick={() => void save(true)}>排除样本</button>
    {error && <p role="alert" className="text-destructive">{error}</p>}
  </>
}
