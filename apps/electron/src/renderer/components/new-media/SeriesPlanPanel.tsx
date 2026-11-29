import * as React from 'react'
import { CheckCircle2, ChevronDown, ChevronRight } from 'lucide-react'
import type { ConceptUnit, NoteOutline, SeriesPlan } from '@gravitas/shared'

const STATUS_LABEL: Record<SeriesPlan['status'], string> = {
  proposed: '待确认',
  confirmed: '已确认',
}

interface Props {
  plans: SeriesPlan[]
  onConfirm: (planId: string) => Promise<void>
}

/** 单篇大纲：标题、切口、字数、引用了哪几节。 */
function NoteRow({ note, units }: { note: NoteOutline; units: ConceptUnit[] }): React.ReactElement {
  const [expanded, setExpanded] = React.useState(false)
  const byId = React.useMemo(() => new Map(units.map((unit) => [unit.id, unit])), [units])
  const cited = note.unitIds.map((unitId) => byId.get(unitId)).filter((unit): unit is ConceptUnit => Boolean(unit))
  const chars = cited.reduce((sum, unit) => sum + unit.charCount, 0)

  return (
    <div className="rounded-xl bg-muted/45 p-3">
      <button
        type="button"
        onClick={() => setExpanded((value) => !value)}
        className="flex w-full items-start justify-between gap-3 text-left"
      >
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            <span className="text-xs text-foreground/45">第 {note.order} 篇</span>
            <strong className="text-sm">{note.title}</strong>
          </div>
          <p className="mt-1 pl-6 text-xs text-foreground/55">{note.angle}</p>
        </div>
        <span className="shrink-0 text-xs text-foreground/45">{chars} 字 · {cited.length} 节</span>
      </button>
      {expanded && (
        <div className="mt-2 space-y-1.5 border-t border-border/40 pt-2 pl-6">
          {cited.length === 0 ? (
            <p className="text-xs text-destructive">引用的单元已不存在，请回 Agent 重新组稿</p>
          ) : cited.map((unit) => (
            <div key={unit.id}>
              <div className="text-xs text-foreground/45">{unit.headingPath.join(' / ') || '(无标题)'} · {unit.charCount} 字</div>
              <p className="mt-0.5 line-clamp-2 text-xs text-foreground/65">{unit.text.slice(0, 120)}</p>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

export function SeriesPlanPanel({ plans, onConfirm }: Props): React.ReactElement {
  const [busy, setBusy] = React.useState('')
  const [error, setError] = React.useState('')

  /** 确认失败必须让用户看见——否则点了没反应，会以为按钮坏了。 */
  const confirm = async (planId: string): Promise<void> => {
    setBusy(planId)
    setError('')
    try {
      await onConfirm(planId)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '确认失败，请重试')
    } finally {
      setBusy('')
    }
  }

  if (plans.length === 0) {
    return (
      <div className="mx-auto max-w-5xl">
        <section className="rounded-2xl bg-background p-4 shadow-sm">
          <h2 className="font-medium">系列方案</h2>
          <p className="mt-2 text-sm text-foreground/60">
            还没有方案。在 Agent 会话里让它读一篇长文 HTML 并编排成系列，方案会出现在这里等待确认。
          </p>
        </section>
      </div>
    )
  }

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      {error && (
        <p role="alert" className="rounded-xl bg-destructive/10 p-3 text-sm text-destructive">{error}</p>
      )}
      {plans.map((plan) => {
        const byId = new Map(plan.units.map((unit) => [unit.id, unit]))
        const totalChars = plan.notes.reduce((sum, note) =>
          sum + note.unitIds.reduce((inner, unitId) => inner + (byId.get(unitId)?.charCount ?? 0), 0), 0)
        return (
          <section key={plan.id} className="rounded-2xl bg-background p-4 shadow-sm">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="font-medium">{plan.notes.length} 篇 · 共 {totalChars} 字</h2>
                <p className="mt-1 text-xs text-foreground/45">{new Date(plan.createdAt).toLocaleString('zh-CN')}</p>
              </div>
              <div className="flex items-center gap-2">
                <span className={plan.status === 'confirmed'
                  ? 'rounded-full bg-emerald-500/10 px-2 py-1 text-xs text-emerald-700 dark:text-emerald-300'
                  : 'rounded-full bg-amber-500/10 px-2 py-1 text-xs text-amber-700 dark:text-amber-300'}>
                  {STATUS_LABEL[plan.status]}
                </span>
                {plan.status === 'proposed' && (
                  <button
                    type="button"
                    disabled={busy === plan.id}
                    onClick={() => void confirm(plan.id)}
                    className="inline-flex items-center gap-1 rounded-lg bg-primary px-3 py-1.5 text-xs text-primary-foreground disabled:opacity-50"
                  >
                    <CheckCircle2 size={13} />{busy === plan.id ? '确认中…' : '确认编排'}
                  </button>
                )}
              </div>
            </div>
            <div className="mt-3 space-y-2">
              {plan.notes.map((note) => <NoteRow key={`${plan.id}:${note.order}`} note={note} units={plan.units} />)}
            </div>
          </section>
        )
      })}
    </div>
  )
}
