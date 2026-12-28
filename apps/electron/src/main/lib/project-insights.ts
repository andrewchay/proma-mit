import type { InsightEvent, InsightPeriod, ProjectChain, ProjectInsightRequest, ProjectInsights, WorkSummary } from '@gravitas/shared'
import { getProjectChain } from './project-chain-service'
import { inspectionSamples, missingDenominator, replayInspection } from './project-inspections'
import { assertLocalActorEnabled } from './project-owner-plan-service'
import { readOwnerRunHistory } from './project-owner-planning-run-service'
import { getProject, getProjectDb } from './project-sqlite-store'

function summarize(projectId: string, chain: ProjectChain, period: InsightPeriod, end: number, details = false) {
  const date = new Date(end)
  date.setHours(0, 0, 0, 0)
  const start = date.setDate(date.getDate() - (period === 'week' ? (date.getDay() + 6) % 7 : 2))
  const within = (e: { at: number }) => e.at >= start && e.at <= end
  const events = chain.events.filter(within)
  const { durationMs, executions } = getProjectDb().prepare(
    'SELECT COUNT(*) executions, COALESCE(SUM(completed_at-started_at),0) durationMs FROM agent_executions WHERE project_id=? AND completed_at BETWEEN ? AND ? AND started_at > 0 AND started_at <= completed_at',
  ).get(projectId, start, end) as { durationMs: number; executions: number }
  const history = readOwnerRunHistory(projectId)
  const entries = history.entries.filter(within)
  const amounts = entries.flatMap(e => e.verified && e.route?.reportedUsd != null ? [e.route.reportedUsd] : [])
  const summary: WorkSummary = {
    start, end, durationMs, executions,
    accepted: events.filter(e => e.action === 'accept' && e.actor === 'local-user').length,
    rejected: events.filter(e => e.action === 'reject' && e.actor === 'local-user').length,
    ownerUsd: amounts.length ? amounts.reduce((a, b) => a + b, 0) : null,
    known: amounts.length, receipts: entries.length,
    incomplete: history.truncated || history.invalid > 0 || amounts.length !== entries.length,
  }
  // 明细只供当前项目下钻，不把任务名、执行标识或回执写入复盘。
  const runs = details ? getProjectDb().prepare(`
    SELECT e.id, t.title, e.completed_at AS at, e.completed_at - e.started_at AS durationMs
    FROM agent_executions e
    LEFT JOIN tasks t ON e.entity_type='task' AND t.id=e.entity_id AND t.project_id=e.project_id
    WHERE e.project_id=? AND e.completed_at BETWEEN ? AND ? AND e.started_at>0 AND e.started_at<=e.completed_at
    ORDER BY e.completed_at DESC, e.id LIMIT 100
  `).all(projectId, start, end) as NonNullable<ProjectInsights['review']>['runs'] : []
  const receipts = entries.map(e => ({
    at: e.at, verified: e.verified, purpose: e.route?.purpose,
    amount: e.verified ? e.route?.reportedUsd ?? null : null,
  }))
  return { summary, runs, receipts }
}

function record(request: Exclude<ProjectInsightRequest, { kind: 'status' | 'read' }>, state: ProjectInsights, chain: ProjectChain): InsightEvent {
  assertLocalActorEnabled()
  const { revision, chainRevision, projectId, active, events } = state
  if (request.revision !== revision || request.chainRevision !== chainRevision) throw new Error('记录已更新，请刷新后重试')
  const base = { revision: revision + 1, chainRevision, at: Date.now() }
  const { kind } = request
  switch (kind) {
    case 'archive':
      return { ...base, kind, summary: summarize(projectId, chain, request.period, base.at).summary }
    case 'rollback':
      if (!active || active.revision !== request.target) throw new Error('指定版本未生效')
      return { ...base, kind, target: request.target }
    case 'replay':
      if (active) throw new Error('请先回滚当前版本，再与关闭提示的基线对比')
      return { ...base, kind, result: replayInspection(chain, request.source, request.rule) }
    case 'adopt': {
      const last = events.findLast(e => e.kind !== 'archive')
      if (active || last?.kind !== 'replay' || last.revision !== request.target || last.chainRevision !== chainRevision) throw new Error('请使用最新交付记录重新回放')
      const result = replayInspection(chain, last.result.source, last.result.rule)
      if (result.blockers.length || result.fingerprint !== last.result.fingerprint) throw new Error('回放未通过或样本已变化')
      return { ...base, kind, target: request.target, rule: result.rule, eventCount: chain.events.length }
    }
    default: throw new Error('未知内观操作')
  }
}

export function projectInsights(request: ProjectInsightRequest): ProjectInsights {
  const db = getProjectDb()
  let result: ProjectInsights | undefined
  db.transaction(() => {
    const { projectId, kind } = request
    if (typeof projectId !== 'string' || !projectId.trim()) throw new Error('项目无效')
    const project = getProject(projectId)
    if (!project || project.archivedAt) throw new Error('项目不存在或已归档')
    if (kind !== 'status' && request.period !== 'week' && request.period !== 'three') throw new Error('统计范围无效')
    const chain = getProjectChain(projectId)
    const rows = db.prepare('SELECT revision, payload FROM project_insight_events WHERE project_id=? ORDER BY revision')
      .all(projectId) as { revision: number; payload: string }[]
    const events: InsightEvent[] = rows.map(({ revision, payload }, index) => {
      const event: InsightEvent = JSON.parse(payload)
      if (revision !== index + 1 || event.revision !== revision) throw new Error('内观记录版本异常')
      return event
    })
    const state: ProjectInsights = { projectId, revision: events.length, chainRevision: chain.revision, events, warnings: [] }
    const last = events.findLast(e => e.kind === 'adopt' || e.kind === 'rollback')
    if (last?.kind === 'adopt') state.active = last
    if (kind !== 'status') {
      if (kind !== 'read') {
        const event = record(request, state, chain)
        db.prepare('INSERT INTO project_insight_events(project_id,revision,payload) VALUES(?,?,?)')
          .run(projectId, event.revision, JSON.stringify(event))
        events.push(event)
        state.revision = event.revision
        if (event.kind === 'adopt') state.active = event
        if (event.kind === 'rollback') state.active = undefined
      }
      state.review = { chain, ...summarize(projectId, chain, request.period, Date.now(), true), pairs: inspectionSamples(chain).pairs }
    } else {
      state.events = []
    }
    const active = state.active
    if (active) {
      const later = chain.events.slice(active.eventCount).filter(e => e.action === 'draft')
      for (const draft of chain.drafts) {
        if ((draft.status === 'draft' || draft.status === 'submitted') &&
          later.some(e => e.entityId === draft.id && e.version === draft.version) && missingDenominator(active.rule, draft)) {
          state.warnings.push({ id: draft.id, version: draft.version })
        }
      }
    }
    result = state
  })()
  if (!result) throw new Error('项目记录不可用')
  return result
}
