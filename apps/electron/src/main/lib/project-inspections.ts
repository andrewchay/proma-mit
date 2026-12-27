import { createHash } from 'node:crypto'
import type { InspectionReplay, InspectionRule, ProjectChain, ProjectChainEvent, ProjectDeliverable } from '@gravitas/shared'

const denominator = /分母|样本量|基数|总数/
const percent = /\d\s*[%％]/
const normalize = (text: string) => text.normalize('NFKC').replace(/\s+/g, '')
const key = (id: string, version: number) => JSON.stringify([id, version])

/** 仅检查书写形式，无法验证数字是否真实或同口径。 */
export function missingDenominator(rule: InspectionRule, draft: ProjectDeliverable): boolean {
  if (rule === 'scoped' && !denominator.test([draft.criteria, ...draft.definitionOfDone].join('\n'))) return false
  const content = draft.content.normalize('NFKC')
  return percent.test(content)
    && !/(?:\d\s*\/\s*|(?:分母|样本量|基数|总数|[nN]\b)\s*(?:为|是|:|=)?\s*)0*[1-9]\d*(?![\d%])/.test(content)
}

/** 只使用交付时冻结的版本，通过事件与版本号关联，禁止用最新版补缺。 */
export function inspectionSamples(chain: ProjectChain) {
  const versions = new Map<string, ProjectDeliverable | null>()
  for (const item of chain.draftHistory) {
    const id = key(item.id, item.version)
    versions.set(id, versions.has(id) ? null : item)
  }
  const resolve = (event: ProjectChainEvent) => versions.get(key(event.entityId, event.version))
  const accepted = chain.events.filter(e => e.action === 'accept' && e.actor === 'local-user' && e.evidence?.trim() && resolve(e))
  const pairs = chain.events.filter(e => e.action === 'reject' && e.actor === 'local-user').map(source => {
    const before = resolve(source)
    const after = before && accepted.find(e => e.entityId === source.entityId && e.version > source.version &&
      resolve(e)?.taskId === before.taskId && chain.events.indexOf(e) > chain.events.indexOf(source))
    return { source: source.id, accepted: after?.id }
  })
  return { pairs, accepted, resolve }
}

export function replayInspection(chain: ProjectChain, source: string, rule: InspectionRule): InspectionReplay {
  if (rule !== 'scoped' && rule !== 'broad') throw new Error('未知检查规则')
  const { pairs, accepted, resolve } = inspectionSamples(chain)
  const pair = pairs.find(p => p.source === source)
  const reject = chain.events.find(e => e.id === pair?.source)
  const accept = accepted.find(e => e.id === pair?.accepted)
  const before = reject && resolve(reject)
  const after = accept && resolve(accept)
  if (!reject || !accept || !before || !after) throw new Error('缺少同一交付物的退回稿或已人工验收的修订稿')
  const rows: InspectionReplay['rows'] = []
  const blockers: string[] = []
  const digest = createHash('sha256').update(JSON.stringify(['denominator-v1', rule, chain.revision]))
  function check(event: ProjectChainEvent, draft: ProjectDeliverable, sample: InspectionReplay['rows'][number]['sample']) {
    const flagged = missingDenominator(rule, draft)
    rows.push({ eventId: event.id, sample, flagged })
    digest.update(JSON.stringify([event, draft, sample, flagged]))
    return flagged
  }
  if (!denominator.test(reject.comment ?? '')) blockers.push('退回意见未明确指出分母或样本量问题')
  if (!check(reject, before, 'before')) blockers.push('未能提示原稿问题')
  if (check(accept, after, 'after')) blockers.push('修订稿出现误报')
  if (normalize(before.content) === normalize(after.content)) blockers.push('修订正文没有变化')
  // 基线为未启用提示。所有其他任务的人工通过稿都要检查，另需至少一份不同的百分比正文。
  const texts = new Set([normalize(before.content), normalize(after.content)])
  let independent = false
  let regressions = 0
  for (const event of accepted) {
    const item = resolve(event)
    if (!item || item.taskId === before.taskId) continue
    if (check(event, item, 'control')) regressions++
    const text = normalize(item.content)
    if (percent.test(text) && !texts.has(text)) independent = true
  }
  if (!independent) blockers.push('缺少其他任务独立验收的不同百分比正文')
  if (regressions) blockers.push('留出样本新增误报 ' + regressions + ' 条')
  return { source, rule, rows, blockers, fingerprint: digest.digest('hex') }
}
