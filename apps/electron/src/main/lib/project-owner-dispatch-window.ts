import type { OwnerManagementDelegationInput } from '@gravitas/shared'
import { getProjectDb } from './project-sqlite-store'

type Limits = NonNullable<OwnerManagementDelegationInput['dispatchLimits']>
const DAY_MS = 24 * 60 * 60 * 1000

/** 此限制仅收紧自动员工派发，不能替代原有项目、执行授权和岗位预算。 */
export function parseOwnerDispatchLimits(raw: unknown, projectMicros: number): Limits {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)
    || Object.keys(raw).some(key => !['starts24h', 'cost24hMicros', 'perStartMicros'].includes(key))) {
    throw new Error('自动派工限制字段无效')
  }
  const { starts24h, cost24hMicros, perStartMicros } = raw as Limits
  if (![starts24h, cost24hMicros, perStartMicros].every(value => Number.isSafeInteger(value) && value > 0)
    || perStartMicros > cost24hMicros || cost24hMicros > projectMicros) {
    throw new Error('请填写正整数次数及有效的费用上限，单次不得超过 24 小时额度，24 小时额度不得超过项目总预算')
  }
  return { starts24h, cost24hMicros, perStartMicros }
}

/** 以认领时刻计算滚动窗口，未认领的排队名额持续占用。换授权或跨零点都不清账。 */
export function remainingOwnerDispatchMicros(projectId: string, limits: Limits, now: number, excludeCommandId?: string): number {
  if (!Number.isSafeInteger(now) || now < 0) throw new Error('派工时钟无效')
  const cutoff = now - DAY_MS
  const usage = getProjectDb().prepare(`SELECT
    COALESCE(SUM(CASE WHEN c.state IN ('reserved','queued') OR COALESCE(a.claimed_at,c.created_at)>? THEN 1 ELSE 0 END),0) AS starts,
    COALESCE(SUM(CASE
      WHEN c.state='settled' AND c.actual_cost_micros IS NOT NULL THEN
        CASE WHEN COALESCE(a.claimed_at,c.created_at)>? THEN c.actual_cost_micros ELSE 0 END
      ELSE MAX(c.reserved_cost_micros,COALESCE(c.actual_cost_micros,0)) END),0) AS spent
    FROM project_owner_execution_commands c
    JOIN project_owner_execution_grants g ON g.id=c.grant_id AND g.project_id=c.project_id
    LEFT JOIN project_owner_execution_start_attempts a ON a.command_id=c.id AND a.execution_id=c.execution_id
    WHERE c.project_id=? AND g.dispatch_mode='autonomous' AND c.state!='released' AND c.id<>?`)
    .get(cutoff, cutoff, projectId, excludeCommandId ?? '') as { starts: number; spent: number }
  if (![usage.starts, usage.spent].every(value => Number.isSafeInteger(value) && value >= 0)) throw new Error('自动派工用量无法核对')
  if (usage.starts >= limits.starts24h) throw new Error('过去 24 小时自动派工次数已满，排队名额已计入')
  if (usage.spent >= limits.cost24hMicros) throw new Error('过去 24 小时自动派工费用额度已用尽，待对账费用仍占用额度')
  return Math.min(limits.perStartMicros, limits.cost24hMicros - usage.spent)
}
