import { createHash } from 'node:crypto'

export interface CorrectionSample {
  id: string
  project: string
  source: string
  authorized: boolean
  difficulty: 'routine' | 'complex'
  read: () => { task: string; original: string; accepted?: string; correction: boolean }
}

type Report = ReturnType<CorrectionSample['read']>
export function missingDenominator(task: string, text: string): boolean {
  return task === 'monthly-rate' && /\d+(?:\.\d+)?\s*[%％]/u.test(text)
    && !/\d+\s*[/／]\s*[1-9]\d*\b/u.test(text)
}

type Check = typeof missingDenominator
const digest = (input: unknown) => createHash('sha256').update(JSON.stringify(input)).digest('hex')

/** 授权由读取端提供。只留存配对摘要和计数，不归档正文。项目外样本只用于留出检验。 */
export function replayDenominator(project: string, samples: CorrectionSample[], check: Check = missingDenominator) {
  const seen = new Set<string>()
  const ids = new Set<string>()
  const rows: Array<{
    id: string; holdout: boolean; difficulty: CorrectionSample['difficulty']; binding: string
    correction: boolean; detected: boolean; falseAlarm: boolean; missed: boolean
  }> = []
  const skipped = { revoked: 0, duplicate: 0, incomplete: 0 }
  // 优先开发项目，防止副本在留出集占位。
  const ordered = samples.slice().sort((a,b) => Number(b.project === project) - Number(a.project === project))
  for (const s of ordered) {
    if (s.authorized !== true) { skipped.revoked++; continue }
    if (!project || !s.project || !s.source || !s.id || ids.has(s.id)) throw Error('样本缺少来源或编号冲突')
    ids.add(s.id)
    if (seen.has(s.source)) { skipped.duplicate++; continue }
    const pair: Report = s.read()
    if (!pair.original.trim() || !pair.accepted?.trim()) { skipped.incomplete++; continue }
    seen.add(s.source)
    const holdout = s.project !== project
    const detected = check(pair.task, pair.original)
    const falseAlarm = check(pair.task, pair.accepted) || (!pair.correction && detected)
    const missed = pair.correction && !detected
    rows.push({ id:s.id, holdout, difficulty:s.difficulty, binding:digest([s.project,s.source,pair]),
      correction:pair.correction, detected, falseAlarm, missed })
  }
  const groups = ['routine','complex'].map(difficulty => {
    const group = rows.filter(row=>row.difficulty===difficulty)
    return { difficulty, n:group.length, baselineMisses:group.filter(r=>r.correction).length,
      candidateMisses:group.filter(r=>r.missed).length, falseAlarms:group.filter(r=>r.falseAlarm).length }
  })
  const eligible = rows.filter(r=>!r.holdout && r.correction).length >= 2
    && rows.some(r=>r.holdout && r.correction) && rows.some(r=>r.holdout && !r.correction)
    && rows.every(r=>!r.missed && !r.falseAlarm)
  return { project, binding:digest(['monthly-rate-v1',project,rows]), eligible, rows, groups, skipped }
}

type Trial = ReturnType<typeof replayDenominator>
export interface TrialDecision {
  project: string
  binding: string
  action: 'adopt' | 'reject' | 'rollback'
  version: number
}

export function decideTrial(history: readonly TrialDecision[], next: TrialDecision, current?: Trial) {
  const previous = history.filter(d=>d.project===next.project).at(-1)
  if (!Number.isSafeInteger(next.version) || next.version < (previous?.version ?? 0)) throw Error('版本无效')
  if (next.action === 'rollback') {
    if (previous?.action !== 'adopt' || previous.binding !== next.binding) throw Error('没有对应的生效决定')
  } else {
    if (previous?.action === 'adopt') throw Error('请先撤回当前规则')
    if (!current || current.project !== next.project || current.binding !== next.binding) throw Error('样本已变化')
    if (next.action === 'adopt' && !current.eligible) throw Error('缺乏对照或出现退化')
  }
  return [...history, { ...next }]
}

export function denominatorReminder(history: readonly TrialDecision[], current: Trial, version: number, task: string, text: string) {
  const last = history.filter(d=>d.project===current.project).at(-1)
  return last?.action === 'adopt' && last.binding === current.binding && current.eligible
    && version > last.version && missingDenominator(task,text) ? '请核对月度成功率的分子和分母' : undefined
}
