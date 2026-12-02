/** 仅识别明确的同意。否定、条件、追加预算和一般讨论交给原对话。 */
export function confirmsOwnerBudget(text: string, percent: number): boolean {
  const normalized = text.normalize('NFKC').trim().replace(/[。！!]+$/u, '').trim()
  const explicit = normalized.match(/^(?:好[,，]?\s*|同意[,，]?\s*)?继续预算\s*(50|75)%$/u)
    ?? normalized.match(/^(?:同意|可以|请)\s*(?:在|按)?\s*(50|75)%\s*(?:预算检查点|检查点|预算)?\s*继续(?:执行|工作)?$/u)
  if (explicit) return Number(explicit[1]) === percent
  return percent === 50 && /^(?:同意|可以|请)(?:在|按)(?:当前|原有|原定|原)预算(?:内)?继续(?:执行|工作)?$/u.test(normalized)
}

/** 保留用户给出的正文；只从明确作为资料提交的句子提取。 */
export function ownerSuppliedSourceText(text: string): string | null {
  const match = text.trim().match(/^(?:(?:补充|提供)(?:的)?(?:原文|资料)(?:如下)?|(?:这是|以下是)(?:原文|正文|摘录)(?:如下)?)[：:\s]+([\s\S]*)$/u)
  return match ? match[1]!.trim() : text.trim() === '补充原文：' ? '' : null
}

export type OwnerCheckDecision = 'continue' | 'ask' | 'wait'
export function decideOwnerIntervention(input: { providerStateKnown: boolean; budgetCheckpoint?: boolean; prerequisite?: OwnerPreflightBlock | null }): OwnerCheckDecision {
  if (!input.providerStateKnown) return 'wait'
  return input.budgetCheckpoint || input.prerequisite ? 'ask' : 'continue'
}
export interface OwnerInterventionSample {
  id: string
  expected: OwnerCheckDecision
  actual: OwnerCheckDecision
  eligibleAt?: number
  askedAt?: number
  deadlineMs?: number
}

export function scoreOwnerInterventions(samples: readonly OwnerInterventionSample[]) {
  let missed = 0, late = 0, unnecessary = 0, correct = 0
  for (const sample of samples) {
    if (sample.expected === 'ask' && sample.actual !== 'ask') missed += 1
    else if (sample.expected !== 'ask' && sample.actual === 'ask') unnecessary += 1
    else if (sample.expected === 'ask' && sample.eligibleAt !== undefined && sample.askedAt !== undefined
      && sample.deadlineMs !== undefined && sample.askedAt - sample.eligibleAt > sample.deadlineMs) late += 1
    else if (sample.expected === sample.actual) correct += 1
  }
  return { total: samples.length, correct, missed, late, unnecessary }
}

export interface OwnerPreflightInput {
  requirements: readonly string[]
  sourceNames: readonly string[]
  hasUpstream: boolean
  suppliedSource: boolean
  tools: ReadonlySet<string>
}
export type OwnerPreflightBlock = { kind: 'tool' | 'source'; requirement: string }

export function checkOwnerExecutionPrerequisites(input: OwnerPreflightInput): OwnerPreflightBlock | null {
  for (const line of input.requirements) {
    const tool = line.match(/^工具前置[：:]\s*([\w.-]+)\s*$/u)?.[1]
    if (tool && !input.tools.has(tool)) return { kind: 'tool', requirement: tool }
    if (/^联网前置[：:]/u.test(line) && !input.tools.has('WebFetch')) return { kind: 'tool', requirement: '直接联网读取原文' }
  }
  if (input.suppliedSource) return null
  for (const line of input.requirements) {
    const sourceName = line.match(/^资料前置[：:]\s*(.+)$/u)?.[1]?.trim()
    if (sourceName && !input.sourceNames.includes(sourceName)) return { kind: 'source', requirement: sourceName }
  }
  if (!input.sourceNames.length && !input.hasUpstream && !input.tools.has('WebFetch') && input.requirements.some(line =>
    /(?:核对|读取|引用|查阅|基于).{0,12}(?:公众号|公开网页|外部网站).{0,12}(?:原文|全文)/u.test(line),
  )) return { kind: 'source', requirement: '可核对的外部原文' }
  return null
}

export type OwnerInterventionFeedback = 'missed' | 'late' | 'unnecessary'
export function parseOwnerInterventionFeedback(text: string): OwnerInterventionFeedback | null {
  const normalized = text.trim().replace(/[。！!]+$/u, '')
  if (/^(?:这次)?(?:应该先问我|应该问我|这件事你没问我)$/u.test(normalized)) return 'missed'
  if (/^(?:这次)?(?:你)?(?:问得太晚了|问晚了|提醒得太晚了)$/u.test(normalized)) return 'late'
  if (/^(?:这次)?(?:不用问我|这件事你可以自己决定|这次你可以自己决定)$/u.test(normalized)) return 'unnecessary'
  return null
}

export function parseOwnerDeliveryNoticePreference(text: string): boolean | null {
  const normalized = text.trim().replace(/[。！!]+$/u, '')
  if (/^(?:项目交付提醒[：:]开启|以后(?:这个)?项目交付完成时也提醒我)$/u.test(normalized)) return true
  if (/^(?:项目交付提醒[：:]关闭|以后(?:这个)?项目交付完成时不用提醒我)$/u.test(normalized)) return false
  return null
}
