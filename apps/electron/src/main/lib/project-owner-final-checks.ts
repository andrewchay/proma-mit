import type { ProjectOwnerCriterionTrace, ProjectOwnerGoalBrief } from '@gravitas/shared'
import { projectOwnerStepCriterion } from './project-owner-criteria-trace'
import { findOwnerClosedWorklistConflict } from './project-owner-delivery-content'
import { findOwnerSourceFactIssue } from './project-owner-source-facts'
import { findOwnerDeliveredBudgetIssue, type OwnerDocumentEvidenceItem } from './project-owner-budget-deliverable'
import { findOwnerDeliveredRosterConflict } from './project-owner-roster-scenario'

/** 正式交付与局部修订共用整组原件。文件快照由各自的专用读取器核对。 */
export function ownerDocumentIssue(goal: ProjectOwnerGoalBrief, evidence: OwnerDocumentEvidenceItem[]): string | null {
  const issue = findOwnerDeliveredBudgetIssue(goal, evidence) ?? findOwnerDeliveredRosterConflict(goal, evidence)
  if (issue) return issue
  for (const item of evidence) {
    if (item.fileSnapshot) continue
    const conflict = findOwnerClosedWorklistConflict(goal, item.content) ?? findOwnerSourceFactIssue(goal, item.content)
    if (conflict) return conflict
  }
  return null
}

type Finding = { criterion: string; status: 'met' | 'not_met' | 'not_verified' }
export type FinalCheckStatus = '通过' | '不符合' | '未检查' | '待人工裁定'
export interface OwnerFinalCheck { criterion: string; status: FinalCheckStatus }

/** 旧批次批准不能代替新方案中的人工裁定或缺失的验证。 */
export function ownerRetainedCheckIssue(stepKey: string, trace: readonly ProjectOwnerCriterionTrace[]): string | undefined {
  const pending = trace.find(item => item.stepKey === stepKey && item.criticality === 'critical'
    && (item.verification === 'user_decision' || item.verification === 'unverified'))
  if (pending) return `旧批准无法覆盖当前要求（${pending.verification === 'user_decision' ? '待人工裁定' : '未检查'}）：${projectOwnerStepCriterion(pending)}`
}

/** 冻结清单决定数量和顺序，不能以两份答卷的交集作为验收范围。 */
export function ownerFinalChecks(criteria: readonly string[], reviewer: readonly Finding[], owner: readonly Finding[],
  trace: readonly ProjectOwnerCriterionTrace[] = []): OwnerFinalCheck[] {
  const rows = criteria.map((criterion, index): OwnerFinalCheck => {
    const pair = [reviewer[index], owner[index]]
    const sources = trace.filter(item => item.criticality === 'critical' && projectOwnerStepCriterion(item) === criterion)
    let status: FinalCheckStatus
    if (pair.some(row => row?.criterion === criterion && row.status === 'not_met')) status = '不符合'
    else if (sources.some(item => item.verification === 'user_decision')) status = '待人工裁定'
    else if (sources.some(item => item.verification === 'unverified')
      || pair.some(row => row?.criterion !== criterion || row.status !== 'met')) status = '未检查'
    else status = '通过'
    return { criterion, status }
  })
  for (const item of trace) {
    if (item.criticality !== 'critical') continue
    const criterion = projectOwnerStepCriterion(item)
    if (!criteria.includes(criterion)) {
      rows.push({ criterion, status: item.verification === 'user_decision' ? '待人工裁定' : '未检查' })
    }
  }
  if (!criteria.length || reviewer.length > criteria.length || owner.length > criteria.length) {
    rows.push({ criterion: '核对冻结清单与评审条数', status: '未检查' })
  }
  return rows
}

export function ownerFinalCheckIssue(rows: readonly OwnerFinalCheck[]): string | undefined {
  const open = rows.filter(row => row.status !== '通过')
  if (!open.length) return undefined
  const detail = (rows.length <= 6 ? rows : open.slice(0, 6)).map(row => row.status + ' · ' + row.criterion.slice(0, 110))
  return [`通过 ${rows.length - open.length}/${rows.length} 项`, ...detail,
    ...(open.length > detail.length ? [`另有 ${open.length - detail.length} 项尚未通过`] : [])].join('\n')
}

export function ownerCheckAttention(title: string, reason: string): string {
  return [`「${title}」暂缓交付。`, reason.slice(0, 900), '请复核当前版本。采纳不授权发布。'].join('\n')
}
