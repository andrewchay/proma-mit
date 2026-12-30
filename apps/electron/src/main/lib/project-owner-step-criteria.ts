import type { DevelopmentTaskScope, OwnerExecutionPreparationSource, ProjectOwnerCriterionTrace, ProjectOwnerPlanStep } from '@gravitas/shared'
import { isBrowserVerificationCommand, MARKDOWN_VERIFICATION_COMMAND, STAGED_FILES_VERIFICATION_COMMAND } from './owner-runtime-verification-command'
import { OWNER_ENDPOINT_CHECK_PREFIX } from './owner-runtime-endpoint-check'
import { projectOwnerStepCriterion } from './project-owner-criteria-trace'

/**
 * 把目标硬要求中由该步骤承接的部分并入验收标准。
 *
 * 为什么必须在材料化时并入：Reviewer 的检查清单来自 task 的 `acceptanceCriteria`。
 * 如果「打印后为一页」只写在目标里、没进任何步骤的标准，整条验收链都不会检查它——
 * 这正是「原需求写了一页、原验收数组漏了它、交付成了两页」的成因。
 *
 * 只并入关键项：advisory 项留给评审自行判断，避免把提示性要求变成硬门槛。
 * 用原文而非改写：验收标准必须能从目标逐字追溯，改述会掩盖偏差。
 */
function withTracedCriteria(
  step: { key: string; acceptanceCriteria: string[] },
  trace: readonly ProjectOwnerCriterionTrace[] | undefined,
): string[] {
  if (!trace?.length) return step.acceptanceCriteria
  const bound = trace.filter((item) => item.stepKey === step.key && item.criticality === 'critical')
  const scoped = new Set(bound.filter(item => item.verificationScope === 'own_text').map(item => item.sourceText.trim()))
  const original = step.acceptanceCriteria.filter(criterion => !scoped.has(criterion.trim()))
  const traced = bound
    .map(projectOwnerStepCriterion)
    .filter((text) => text && !original.includes(text))
  // 去重后保持「步骤原有标准在前、目标硬要求在后」，评审按原顺序逐项判断。
  return traced.length ? [...original, ...new Set(traced)] : original
}

// 需要真正加载页面才可核验的标准，必须跟随最终浏览器回执。
const browserRuntimeCriterion = /浏览器|渲染|加载|(?:样式|CSS).{0,24}生效|(?:Tab|Enter).{0,24}(?:焦点|触发|通过)|\bbrowser\b|\brender(?:ing|ed)?\b/i
const interactivePageCriterion = /(?:点击|按下|click|press).{0,40}(?:递增|加一|归零|重置|计数|清空|increment|reset|clear)|(?:控制台|console).{0,20}(?:无报错|无错误|no errors?)/i

function needsBrowserRuntime(criterion: string): boolean {
  // 控件存在可看源码，输出数值、归零及随输入刷新需要运行回执。
  if (/(?:本阶段|第一步|前置步骤).{0,20}(?:源码|源文件|静态引用)/.test(criterion)) return false
  return browserRuntimeCriterion.test(criterion) || interactivePageCriterion.test(criterion)
    || /(?:#(?:codepoints|words|lines)|码点|词数|行数).{0,40}(?:显示|统计|归零)|输入后.{0,30}(?:统计|更新|刷新)|清空并归零/i.test(criterion)
}

function requiresFullDevelopmentDelivery(criterion: string, targetPaths: readonly string[]): boolean {
  if (/完整成果|全部(?:目标)?文件|三文件|(?:三个|3\s*个)(?:页面|目标)?文件/.test(criterion)) return true
  if (targetPaths.length < 2 || !/交付|提交|提供文件/.test(criterion)) return false
  const mentioned = new Set(criterion.match(/[a-zA-Z0-9_./-]+\.[a-zA-Z0-9]+/g))
  return targetPaths.every(path => mentioned.has(path) || mentioned.has(`./${path}`))
}

function stepDevelopmentTargets(scope: DevelopmentTaskScope, step: ProjectOwnerPlanStep): string[] {
  const filenames = /[a-zA-Z0-9_./-]+\.[a-zA-Z0-9]+/g
  const titlePaths = new Set(step.title.match(filenames))
  const outcomePaths = new Set(step.outcome.match(filenames))
  const fromTitle = scope.targetPaths.filter(path => titlePaths.has(path))
  return fromTitle.length ? fromTitle : scope.targetPaths.filter(path => outcomePaths.has(path))
}

/** 仅在全部 Markdown 成果明确且唯一地归属各步骤时，分配每步的文件核验范围。 */
function partitionMarkdownDevelopment(scope: DevelopmentTaskScope | undefined, steps: readonly ProjectOwnerPlanStep[]) {
  if (scope?.verificationCommands?.length !== 1 || scope.verificationCommands[0] !== MARKDOWN_VERIFICATION_COMMAND
    || !scope.targetPaths.every(path => /\.md$/i.test(path))) return null
  const development = steps.filter(step => step.deliveryKind === 'development')
  if (development.length < 2) return null
  const scopes = new Map<string, DevelopmentTaskScope>()
  const assigned = new Set<string>()
  for (const step of development) {
    const targets = stepDevelopmentTargets(scope, step)
    if (!targets.length || targets.some(path => assigned.has(path))) return null
    for (const path of targets) assigned.add(path)
    scopes.set(step.key, { ...scope, targetPaths: targets, ownerWritePaths: targets })
  }
  return assigned.size === scope.targetPaths.length ? scopes : null
}

/** 只有最终浏览器验收的依赖闭合、早期步骤具体写入文件可确定时才分配分步范围。 */
function stagedBrowserDevelopment(scope: DevelopmentTaskScope | undefined, steps: readonly ProjectOwnerPlanStep[]) {
  if (!scope?.verificationCommands?.some(isBrowserVerificationCommand)
    || !scope.verificationCommands.every(command => isBrowserVerificationCommand(command) || command.startsWith(OWNER_ENDPOINT_CHECK_PREFIX))) return null
  const development = steps.filter(step => step.deliveryKind === 'development')
  if (development.length < 2) return null
  const integration = development.filter(step => !development.some(other => other.dependencies.includes(step.key))
    && /浏览器|\bbrowser\b/i.test([step.title, step.outcome, ...step.acceptanceCriteria].join('\n')))
  if (integration.length !== 1) return null
  const final = integration[0]!
  const byKey = new Map(steps.map(step => [step.key, step]))
  const pending = [...final.dependencies]
  const upstream = new Set<string>()
  while (pending.length) {
    const key = pending.pop()!
    if (upstream.has(key)) continue
    upstream.add(key)
    pending.push(...(byKey.get(key)?.dependencies ?? []))
  }
  const scopes = new Map<string, DevelopmentTaskScope>()
  const used = new Set<string>()
  for (const step of development) {
    if (step === final) continue
    if (!upstream.has(step.key)) return null
    const targets = stepDevelopmentTargets(scope, step)
    if (!targets.length || targets.some(path => used.has(path))) return null
    for (const path of targets) used.add(path)
    scopes.set(step.key, { ...scope, targetPaths: targets, verificationCommands: [STAGED_FILES_VERIFICATION_COMMAND] })
  }
  return { finalKey: final.key, scopes }
}

/** 按冻结的依赖和文件范围分配要求。验收时重放同一规则，不能根据答卷反推分工。 */
export function ownerStepCriteria(selectedSteps: readonly ProjectOwnerPlanStep[], scope?: DevelopmentTaskScope,
  original: readonly ProjectOwnerCriterionTrace[] = []) {
  const staged = stagedBrowserDevelopment(scope, selectedSteps)
  const markdownScopes = partitionMarkdownDevelopment(scope, selectedSteps)
  const stepScopes = staged?.scopes ?? markdownScopes
  const requiresFinalEvidence = (criterion: string) => needsBrowserRuntime(criterion)
    || requiresFullDevelopmentDelivery(criterion, scope?.targetPaths ?? [])
  const trace = original.map(item => staged?.scopes.has(item.stepKey)
    && requiresFinalEvidence(item.sourceText) ? { ...item, stepKey: staged.finalKey } : item)
  const finalCriteria = selectedSteps.filter(step => staged?.scopes.has(step.key))
    .flatMap(step => step.acceptanceCriteria.filter(requiresFinalEvidence))
  const projectedCriteria = new Map(selectedSteps.map(step => {
    const criteria = withTracedCriteria(step, trace)
    if (staged?.scopes.has(step.key)) {
      const staticCriteria = criteria.filter(criterion => !requiresFinalEvidence(criterion))
      return [step.key, staticCriteria.length ? staticCriteria : ['本阶段目标文件已生成并通过文件快照核验']]
    }
    return [step.key, step.key === staged?.finalKey ? [...new Set([...criteria, ...finalCriteria])] : criteria]
  }))
  return { staged, markdownScopes, stepScopes, trace, projectedCriteria }
}

export function frozenOwnerTrace(source: OwnerExecutionPreparationSource) {
  const { steps, criteriaTrace } = source.plan.proposal
  if (!criteriaTrace?.length) return []
  const selected = steps.filter(step => source.selectedStepKeys.includes(step.key))
  return ownerStepCriteria(selected, source.developmentScope, criteriaTrace).trace
}
