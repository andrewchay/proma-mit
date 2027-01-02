import type { StudioOwnerWatch, StudioOwnerWatchReceipt, StudioOwnerWatchRequest, StudioProjectObservation } from '@gravitas/shared'
import { z } from 'zod'
import { studioMaterials } from './project-materials'
import { getProjectOwnerPlanDraft } from './project-owner-plan-service'
import { getProjectOwnerGoalDraft } from './project-owner-goal-service'
import { OWNER_PENDING_SWEEP_MS } from './project-owner-management-events'
import { getProject, getProjectDb } from './project-sqlite-store'
import { listProjectWorkspaceBindings, projectWorkspaceScopeKey } from './project-workspace-bindings'

// W00.08 活跃 Work 的默认审视周期。实际唤醒沿用 Owner 主进程恢复扫描。
const intervalMs = 15 * 60_000
// 允许正常排队，连续错过两个短扫描机会再标记逾期。
const overdueGraceMs = 2 * OWNER_PENDING_SWEEP_MS
const inFlight = new Set<string>()

type WatchRow = {
  project_id: string; enabled: number; revision: number; next_at: number
  last_success_at: number | null; receipt: string | null; last_gap: string | null
}

const count = z.number().int().nonnegative()
const positive = count.positive()
const reviewTrigger = z.enum(['gap','uncovered','stall'])
const observationBasisSchema = z.object({
  checkedAt:positive, workspaceScopeKey:z.string().min(1), workIds:z.array(z.string()),
  openIssues:z.array(z.object({ workId:z.string(), changeRevision:count })),
  goalRevision:positive.optional(),
  criteria:z.array(z.enum(['missing','supported','gap','stale','conflict','uncovered'])),
})
const receiptSchema = z.object({
  scheduledAt:positive, checkedAt:positive, activationRevision:positive.optional(),
  previousReceiptUnavailable:z.boolean().optional(), missedChecks:count,
  coverage:z.enum(['observed','partial','unavailable']),
  workspaceCount:count, workCount:count, openIssues:count, unresolvedCriteria:count,
  missingGoal:z.boolean(), goalRevision:positive.optional(),
  nextStep:z.enum(['sources','register-work','goal','conflict','gap','stale','uncovered','evidence','issue','stall','none']).optional(),
  planReview:z.discriminatedUnion('kind',[
    z.object({ kind:z.literal('review'), trigger:reviewTrigger, planVersion:positive, planRevision:positive }),
    z.object({ kind:z.literal('hold'), reason:z.enum(['no-current-confirmed-plan','plan-unavailable']) }),
  ]).optional(),
  comparison:z.union([
    z.object({ kind:z.enum(['baseline','scope-changed','incomplete']) }),
    z.object({
      kind:z.literal('compared'), previousAt:positive, interrupted:z.boolean(), addedWork:count, removedWork:count,
      newIssues:count, clearedIssues:count, revisedIssues:count, goalChanged:z.boolean(), criteriaChanged:count, criteriaRegressed:count,
    }),
  ]).optional(),
  lastComplete:observationBasisSchema.optional(),
  continuity:z.object({
    waiting:count, inFlight:count.optional(), unavailable:count, unconfirmed:count, stalled:count,
    overdue:z.array(z.object({ workId:z.string().min(1), progressKey:z.string().min(1), dueAt:positive, observedSince:positive })),
  }).optional(),
}) satisfies z.ZodType<StudioOwnerWatchReceipt>
const gapSchema = z.object({ since:positive, missedChecks:positive })
type StoredWatchReceipt = z.infer<typeof receiptSchema>

function visibleReceipt({ lastComplete: _basis,...visible }: StoredWatchReceipt, historical: boolean): StudioOwnerWatchReceipt {
  if (historical) {
    const { nextStep: _next, planReview: _plan, comparison: _comparison, continuity: _continuity,...history } = visible
    return history
  }
  return visible
}

function readSaved<T>(raw: string | null, schema: z.ZodType<T>): T | undefined {
  if (raw === null) return
  try {
    const result = schema.safeParse(JSON.parse(raw))
    return result.success ? result.data : undefined
  } catch {
    // 此处只降级派生回执；下次成功观察会以原始事实重新取证。
    return undefined
  }
}

function watchRow(projectId: string): WatchRow | undefined {
  return getProjectDb().prepare('SELECT * FROM project_owner_work_watch WHERE project_id=?').get(projectId) as WatchRow | undefined
}

function checkGoalBasis(projectId: string, revision: number | undefined): StudioOwnerWatch['goalBasisIssue'] {
  try {
    if (getProjectOwnerGoalDraft(projectId)?.revision !== revision) return 'changed'
  } catch {
    // 当前目标不可读取时，上一轮判断只保留为历史。
    return 'unavailable'
  }
}

function watchView(row?: WatchRow): StudioOwnerWatch {
  if (!row) return { enabled:false, status:'inactive' }
  const enabled = row.enabled === 1
  const latest = readSaved(row.receipt,receiptSchema)
  const lastGap = readSaved(row.last_gap,gapSchema)
  const checkedScope = latest?.coverage === 'observed' ? latest.lastComplete?.workspaceScopeKey : undefined
  const sourceScopeChanged = checkedScope !== undefined &&
    checkedScope !== projectWorkspaceScopeKey(listProjectWorkspaceBindings(row.project_id))
  const goalBasisIssue = latest?.coverage === 'observed' ? checkGoalBasis(row.project_id,latest.goalRevision) : undefined
  const historical = sourceScopeChanged || goalBasisIssue !== undefined
  const now = Date.now()
  let status: StudioOwnerWatch['status'] = 'paused'
  if (enabled) {
    if (now >= row.next_at + overdueGraceMs) status = 'overdue'
    else if (row.receipt === null || row.next_at <= now) status = 'checking'
    else status = latest?.coverage === 'observed' && !historical ? 'covered' : 'limited'
  }
  return {
    enabled, status, nextAt:enabled ? row.next_at : undefined,
    lastSuccessAt:row.last_success_at ?? undefined,
    latest:latest && visibleReceipt(latest,historical),
    lastGap,
    sourceScopeChanged:sourceScopeChanged || undefined,
    goalBasisIssue,
    historyUnavailable:((row.receipt !== null && !latest) || (row.last_gap !== null && !lastGap)) || undefined,
  }
}

function compareObservations(
  receipt: StudioOwnerWatchReceipt,
  previous: StoredWatchReceipt | undefined,
  summary: StudioProjectObservation | undefined,
  works: StudioProjectObservation['works'],
): Pick<StoredWatchReceipt,'comparison' | 'lastComplete'> {
  const prior = previous?.activationRevision === receipt.activationRevision ? previous?.lastComplete : undefined
  if (!summary || receipt.coverage !== 'observed') {
    return { comparison:{ kind:'incomplete' }, lastComplete:prior }
  }
  const current = {
    checkedAt:receipt.checkedAt, workspaceScopeKey:summary.workspaceScopeKey,
    workIds:works.map(work=>work.id),
    openIssues:works.flatMap(({ id,observation })=>observation.issue
      ? [{ workId:id, changeRevision:observation.issueChange?.workRevision ?? 0 }] : []),
    goalRevision:summary.goal?.revision,
    criteria:summary.goal?.criteria.map(item=>item.state) ?? [],
  }
  if (!prior) return { comparison:{ kind:'baseline' }, lastComplete:current }
  if (prior.workspaceScopeKey !== current.workspaceScopeKey) {
    return { comparison:{ kind:'scope-changed' }, lastComplete:current }
  }
  const oldWork = new Set(prior.workIds)
  const newWork = new Set(current.workIds)
  const oldIssues = new Map(prior.openIssues.map(item=>[item.workId,item.changeRevision]))
  const newIssues = new Map(current.openIssues.map(item=>[item.workId,item.changeRevision]))
  const goalChanged = current.goalRevision !== prior.goalRevision
  const changedCriteria = goalChanged ? [] : current.criteria.flatMap((state,index)=>state !== prior.criteria[index] ? [index] : [])
  return { lastComplete:current, comparison:{
    kind:'compared',
    previousAt:prior.checkedAt, interrupted:receipt.missedChecks > 0 || previous?.coverage !== 'observed',
    addedWork:current.workIds.filter(id=>!oldWork.has(id)).length,
    removedWork:prior.workIds.filter(id=>!newWork.has(id)).length,
    newIssues:current.openIssues.filter(item=>!oldIssues.has(item.workId)).length,
    clearedIssues:prior.openIssues.filter(item=>newWork.has(item.workId) && !newIssues.has(item.workId)).length,
    revisedIssues:current.openIssues.filter(item=>oldIssues.has(item.workId) && oldIssues.get(item.workId) !== item.changeRevision).length,
    goalChanged, criteriaChanged:changedCriteria.length,
    criteriaRegressed:changedCriteria.filter(index=>prior.criteria[index] === 'supported').length,
  } }
}

function suggestedNextStep(
  receipt: StudioOwnerWatchReceipt,
  criteria: NonNullable<StudioProjectObservation['goal']>['criteria'],
): NonNullable<StudioOwnerWatchReceipt['nextStep']> {
  if (receipt.coverage !== 'observed') return 'sources'
  if (!receipt.workCount) return 'register-work'
  if (receipt.missingGoal) return 'goal'
  const states = new Set(criteria.map(criterion => criterion.state))
  if (states.has('conflict')) return 'conflict'
  if (states.has('gap')) return 'gap'
  if (receipt.continuity?.stalled) return 'stall'
  if (states.has('stale')) return 'stale'
  if (states.has('uncovered')) return 'uncovered'
  if (states.has('missing')) return 'evidence'
  return receipt.openIssues ? 'issue' : 'none'
}

function suggestPlanReview(projectId: string, receipt: StudioOwnerWatchReceipt): StudioOwnerWatchReceipt['planReview'] {
  const trigger = receipt.nextStep
  if (trigger !== 'gap' && trigger !== 'uncovered' && trigger !== 'stall') return
  try {
    const plan = getProjectOwnerPlanDraft(projectId)
    if (plan?.state === 'confirmed' && plan.goalRevision === receipt.goalRevision) {
      return { kind:'review', trigger, planVersion:plan.planVersion, planRevision:plan.revision }
    }
    return { kind:'hold', reason:'no-current-confirmed-plan' }
  } catch (cause) {
    console.warn('[Owner 工作观察] 本次计划来源核对失败', projectId, cause)
    return { kind:'hold', reason:'plan-unavailable' }
  }
}

function recordContinuity(
  works: StudioProjectObservation['works'],
  checkedAt: number,
  incomplete: boolean,
  prior?: StudioOwnerWatchReceipt['continuity'],
): NonNullable<StudioOwnerWatchReceipt['continuity']> {
  const previous = new Map(prior?.overdue.map(item => [item.workId,item]))
  const status = { waiting:0, inFlight:0, unavailable:0, unconfirmed:0, stalled:0, overdue:[] as NonNullable<StudioOwnerWatchReceipt['continuity']>['overdue'] }
  for (const { id, continuity } of works) {
    if (incomplete || continuity?.state === 'unavailable') { status.unavailable++; continue }
    if (continuity?.state === 'waiting') { status.waiting++; continue }
    if (continuity?.state === 'in-flight') { status.inFlight++; continue }
    if (continuity?.state !== 'overdue') { status.unconfirmed++; continue }
    const { progressKey, dueAt } = continuity
    const old = previous.get(id)
    const observedSince = old?.progressKey === progressKey && old.dueAt === dueAt && old.observedSince <= checkedAt
      ? old.observedSince : checkedAt
    status.overdue.push({ workId:id, progressKey, dueAt, observedSince })
    if (checkedAt - observedSince >= intervalMs) status.stalled++
    else status.unconfirmed++
  }
  return status
}

async function inspect(row: WatchRow, now: number) {
  const projectId = row.project_id
  if (inFlight.has(projectId)) return
  inFlight.add(projectId)
  try {
    let summary: StudioProjectObservation | undefined
    try {
      summary = (await studioMaterials({ projectId, kind:'observe-project' },()=>{})).projectObservation
    } catch (cause) {
      console.warn('[Owner 工作观察] 本次来源核对失败', projectId, cause)
    }
    const checkedAt = Math.max(now,Date.now())
    const missedChecks = Math.floor((now-row.next_at)/intervalMs)
    const works = summary?.works.filter(item=>item.observation.workStatus !== 'archived') ?? []
    const previousReceipt = readSaved(row.receipt,receiptSchema)
    // 重新绑定同一执行环境也要重建停滞基线，不能跨越已撤回的观察范围。
    const prior = summary && missedChecks === 0 && previousReceipt?.activationRevision === row.revision &&
      previousReceipt.lastComplete?.workspaceScopeKey === summary.workspaceScopeKey ? previousReceipt.continuity : undefined
    const continuity = recordContinuity(works,checkedAt,summary?.incomplete === true,prior)
    const coverage = !summary?.checkedWorkspaceCount ? 'unavailable' : summary.incomplete || continuity.unavailable ? 'partial' : 'observed'
    const criteria = summary?.goal?.criteria ?? []
    const receipt: StudioOwnerWatchReceipt = {
      scheduledAt:row.next_at, checkedAt, activationRevision:row.revision, missedChecks, coverage,
      previousReceiptUnavailable:row.receipt !== null && !previousReceipt || undefined,
      workspaceCount:summary?.checkedWorkspaceCount ?? 0, workCount:works.length,
      openIssues:works.filter(item=>!!item.observation.issue).length,
      unresolvedCriteria:criteria.filter(criterion=>criterion.state !== 'supported').length,
      missingGoal:!criteria.length,
      goalRevision:summary?.goal?.revision,
      continuity,
    }
    receipt.nextStep = suggestedNextStep(receipt,criteria)
    receipt.planReview = suggestPlanReview(projectId,receipt)
    const comparison = compareObservations(receipt,previousReceipt,summary,works)
    // 暂停、重新启用、项目归档或同一到期时点已结算时，丢弃当前结果。
    getProjectDb().prepare(`UPDATE project_owner_work_watch SET next_at=?, receipt=?,
      last_success_at=COALESCE(?,last_success_at), last_gap=COALESCE(?,last_gap)
      WHERE project_id=? AND enabled=1 AND revision=? AND next_at=?
        AND EXISTS (SELECT 1 FROM projects WHERE id=? AND archived_at IS NULL)`)
      .run(checkedAt+intervalMs,JSON.stringify({ ...receipt,...comparison }),coverage==='observed' ? checkedAt : null,
        missedChecks ? JSON.stringify({ since:row.next_at,missedChecks }) : null,
        projectId,row.revision,row.next_at,projectId)
  } finally { inFlight.delete(projectId) }
}

export async function observeDueOwnerWork(now = Date.now()) {
  const rows = getProjectDb().prepare(`SELECT watch.* FROM project_owner_work_watch watch
    JOIN projects project ON project.id=watch.project_id AND project.archived_at IS NULL
    WHERE watch.enabled=1 AND watch.next_at<=? ORDER BY watch.next_at`).all(now) as WatchRow[]
  for (const row of rows) {
    try {
      const current = watchRow(row.project_id)
      if (current?.enabled !== 1 || current.revision !== row.revision || current.next_at !== row.next_at) continue
      await inspect(current,now)
    } catch (cause) {
      console.warn('[Owner 工作观察] 项目检查未写入回执，保留到期待补查',row.project_id,cause)
    }
  }
}

export async function studioOwnerWatch(request: StudioOwnerWatchRequest): Promise<StudioOwnerWatch> {
  const { projectId,kind } = request
  const project = typeof projectId === 'string' && getProject(projectId)
  if (!project || project.archivedAt) throw Error('项目不可用')
  if (kind === 'read') return watchView(watchRow(projectId))
  if (kind !== 'set' || typeof request.enabled !== 'boolean') throw Error('观察设置无效')
  const now = Date.now()
  getProjectDb().prepare(`INSERT INTO project_owner_work_watch(project_id,enabled,revision,next_at) VALUES (?,?,1,?)
    ON CONFLICT(project_id) DO UPDATE SET enabled=excluded.enabled, next_at=excluded.next_at, revision=revision+1
    WHERE enabled<>excluded.enabled`).run(projectId,Number(request.enabled),now)
  const row = watchRow(projectId)
  if (row?.enabled === 1 && row.next_at <= now) await inspect(row,now)
  return watchView(watchRow(projectId))
}
