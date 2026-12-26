import type { OwnerHistorySummary } from '@gravitas/shared'

export const kinds = { reminder: '提醒', policy: '验收策略', model: '模型配置' }
export const reasons = { none: '无干预', clarify: '澄清', approve: '审批', correction: '纠错', other: '其他或多种' }
export interface Observation {
  key: string
  count: number
  reason: keyof typeof reasons
  minutes: number
  passed: boolean
  missed: boolean
}
export interface Trial {
  kind: keyof typeof kinds
  series: number
  before: Observation
  after: Observation
  matched: true
}

type Entry = OwnerHistorySummary['entries'][number]
type Run = Entry & Required<Pick<Entry, 'trialKey' | 'route'>>

export function eligibleRun(row: Entry): row is Run {
  return row.verified && !!row.route && !!row.trialKey && /^[a-f0-9]{64}$/.test(row.trialKey)
}

function validObservation(o: Observation | undefined, run?: Run): o is Observation {
  return !!o && !!run && Number.isFinite(o.minutes) && o.minutes >= 0 && Number.isSafeInteger(o.count) && o.count >= 0
    && (o.count > 0 || o.minutes === 0)
    && typeof o.reason === 'string' && Object.hasOwn(reasons, o.reason) && (o.reason === 'none') === (o.count === 0)
    && typeof o.missed === 'boolean' && typeof o.passed === 'boolean'
    && (!o.passed || (!run.hasError && !run.stopped && ['replied', 'proposed', 'needs_clarification'].includes(run.recorded)))
}

function addCost(total: number | null, run: Run) {
  const amount = run.route.reportedUsd
  if (total === null || run.unknownCost || amount === null || !Number.isFinite(amount) || amount < 0) return null
  return Number.isFinite(total + amount) ? total + amount : null
}

function newGroup(pair: Trial, a: Run, b: Run) {
  return { kind: pair.kind, series: pair.series, purpose: a.route.purpose, from: a.route.group, to: b.route.group,
    n: 0, beforePass: 0, afterPass: 0, regressions: 0, missed: 0, minutesSaved: 0, interventionsSaved: 0,
    beforeUsd: 0 as number | null, afterUsd: 0 as number | null }
}

function recommendation(g: ReturnType<typeof newGroup>) {
  if (g.regressions || g.missed || !g.afterPass) return '保留原方案，先复核退化、漏报或未通过的任务。'
  if (g.n < 3) return '样本不足，至少需 3 对同类记录。'
  if (g.minutesSaved < 0 || g.interventionsSaved < 0) return '人工负担增加，保留原方案。'
  if (g.kind === 'model') {
    if (g.beforeUsd === null || g.afterUsd === null) return '费用未知，不作成本推荐。'
    if (g.afterUsd >= g.beforeUsd) return '未观察到费用降低。'
  } else if (g.minutesSaved === 0 && g.interventionsSaved === 0 && g.beforePass === g.afterPass) {
    return '未观察到改善。'
  }
  return '可继续复测候选，暂不更改配置或授权。'
}

/** 统计时重新关联本项目已核验的回执，不信任手填的模型、价格或身份。 */
export function compareTrials(entries: Entry[], records: unknown[]) {
  const runs = new Map(entries.filter(eligibleRun).map(row => [row.trialKey, row]))
  const groups = new Map<string, ReturnType<typeof newGroup>>()
  const used = new Set<string>()
  const included = new Set<number>()
  for (const [index, raw] of records.entries()) {
    if (!raw || typeof raw !== 'object') continue
    const pair = raw as Trial
    const { before, after, kind, series } = pair
    if (pair.matched !== true || typeof kind !== 'string' || !Object.hasOwn(kinds, kind)
      || !Number.isSafeInteger(series) || series < 1 || series > 9999) continue
    const a = runs.get(before?.key), b = runs.get(after?.key)
    if (!a || !b || a === b || used.has(a.trialKey) || used.has(b.trialKey)
      || a.route.purpose !== b.route.purpose || (kind === 'model') !== (a.route.group !== b.route.group)
      || !validObservation(before, a) || !validObservation(after, b)) continue
    const key = JSON.stringify([kind, series, a.route.purpose, a.route.group, b.route.group])
    const g = groups.get(key) ?? newGroup(pair, a, b)
    const saved = g.minutesSaved + (before.minutes - after.minutes)
    const interventions = g.interventionsSaved + (before.count - after.count)
    if (!Number.isFinite(saved) || !Number.isSafeInteger(interventions)) continue
    g.n++
    g.beforePass += Number(before.passed)
    g.afterPass += Number(after.passed)
    g.regressions += Number(before.passed && !after.passed)
    g.missed += Number(after.missed)
    g.minutesSaved = saved
    g.interventionsSaved = interventions
    g.beforeUsd = addCost(g.beforeUsd, a)
    g.afterUsd = addCost(g.afterUsd, b)
    groups.set(key, g)
    used.add(a.trialKey)
    used.add(b.trialKey)
    included.add(index)
  }
  return { included, used, excluded: records.length - included.size,
    groups: Array.from(groups.values(), raw => {
      // 费用和用时按界面精度判断，避免求和顺序制造收益。
      const g = { ...raw, minutesSaved: Number(raw.minutesSaved.toFixed(1)),
        beforeUsd: raw.beforeUsd === null ? null : Number(raw.beforeUsd.toFixed(6)),
        afterUsd: raw.afterUsd === null ? null : Number(raw.afterUsd.toFixed(6)) }
      return { ...g, note: recommendation(g) }
    }) }
}
