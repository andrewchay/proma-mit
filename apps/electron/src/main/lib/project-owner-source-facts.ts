import type { ProjectOwnerGoalBrief } from '@gravitas/shared'

const SOURCE_FACTS_ONLY = /(?:只|仅)(?:能|可)?(?:使用|用|依据|基于)(?:以上|上述|这些|用户)?(?:明确)?(?:给定|提供)?(?:的)?(?:事实|资料|材料)|\b(?:use only|only use) (?:the )?(?:given|provided) (?:facts|sources|materials)\b/i
const SOURCE_RECORD_ID = String.raw`[a-z]{1,8}[-_]?\d{1,7}`
const RECORD_ID = new RegExp(`^${SOURCE_RECORD_ID}$`, 'i')
const INLINE_RECORD = new RegExp(String.raw`(?:^|[。；;、\n])\s*(?:[-*+]\s+)?(${SOURCE_RECORD_ID})(?=[\s:：])\s*(?:[:：]\s*)?([^。；;\n]+?)(?=、\s*${SOURCE_RECORD_ID}(?=[\s:：])|[。；;\n]|$)`, 'gi')
const ID_HEADER = /^(?:编号|id|(?:反馈|原始|证据|记录|来源|文献|条目)(?:编号|号|id)|记录)$|^record id$/i
const SOURCE_HEADER = /^(?:(?:客户|信息|证据|反馈|记录|报告|资料)?来源|来源客户|报告方|提交方|提交者|source|reported by)$/i
const UNSPECIFIED_SOURCE = /^(?:(?:客户|来源|客户身份|身份)?(?:未知|不明|未提供|未披露|不详|未注明|无记录|未确认|未指定)(?:，.*|,.*)?|未提供(?:具体)?(?:来源|客户|客户身份)|待澄清|待核实|[-—–]+|unknown|unspecified|not provided|n\/?a)$/i
const RELATIVE_SOURCE = /^(?:来自)?(?:另一(?:位|家|名)?|不同|其他)(?:的)?(?:客户|用户|机构|来源)$/i
const LABELED_ATTRIBUTION = /(?:来源|报告方|提交方)\s*[:：]\s*([^，,、。；;]+)/

const plain = (value: string) => value.trim().replace(/[*`]/g, '').replace(/^_+|_+$/g, '').trim()
const sourceKey = (value: string) => plain(value).normalize('NFKC').replace(/\s+/g, '').toLowerCase()
const recordKey = (value: string) => value.toUpperCase()

function goalSources(goal: ProjectOwnerGoalBrief): string[] {
  return [goal.objective, ...goal.constraints, ...goal.acceptanceCriteria]
}

export function ownerRequiresSourceFactsOnly(goal: ProjectOwnerGoalBrief): boolean {
  return goalSources(goal).some(isOwnerSourceFactsCriterion)
}

export function isOwnerSourceFactsCriterion(text: string): boolean {
  return SOURCE_FACTS_ONLY.test(text)
}

export function isOwnerSourceAttributionCriterion(text: string): boolean {
  return isOwnerSourceFactsCriterion(text)
    || /(?:来源|归因).{0,20}(?:逐条|可追溯|保留|核对)|(?:逐条|登记|追溯|核对|保留).{0,20}(?:来源|归因)|\b(?:source attribution|traceable sources)\b/i.test(text)
}

/** 用原目标核对日期旁新增的星期，日期的星期不能从月日单独确定。 */
export function findOwnerUnstatedWeekday(goal: ProjectOwnerGoalBrief, content: string): string | null {
  if (!ownerRequiresSourceFactsOnly(goal)) return null
  const weekdaysWithDate = (text: string) => Array.from(text.replace(/[*_`]/g, '')
    .matchAll(/(?<!\d)(?:(\d{4})\s*年\s*)?(\d{1,2})\s*月\s*(\d{1,2})\s*(?:日|号)\s*[（(，,]?\s*(?:星期|周|礼拜)([一二三四五六日天])/g))
  const weekdayKey = ([, , month, day, weekday]: RegExpMatchArray) =>
    `${Number(month)}-${Number(day)}-${weekday === '天' ? '日' : weekday}`
  const sourceDates = goalSources(goal).flatMap(weekdaysWithDate)
  const extra = weekdaysWithDate(content).find(match => !sourceDates.some(source =>
    weekdayKey(source) === weekdayKey(match) && (!match[1] || source[1] === match[1])))
  return extra ? `正文中的「${extra[0]}」补入了原目标未明确给出的星期。请保留给定日期并删除补入的星期。` : null
}

function readSourceTable(text: string): Array<{ ids: string[]; source: string }> {
  const rows: Array<{ ids: string[]; source: string }> = []
  let columns: { id: number; source: number } | undefined
  for (const line of text.split(/\r?\n/)) {
    if (!line.includes('|')) { columns = undefined; continue }
    const cells = line.trim().replace(/^\||\|$/g, '').split('|').map(plain)
    const id = cells.findIndex(cell => ID_HEADER.test(cell.replace(/\s+/g, ' ').trim()))
    const source = cells.findIndex(cell => SOURCE_HEADER.test(cell))
    if (id >= 0 && source >= 0) { columns = { id, source }; continue }
    if (!columns) continue
    const ids = (cells[columns.id] ?? '').split(/\s*[/／、,，+＋]\s*/)
    if (ids.every(value => RECORD_ID.test(value))) rows.push({ ids: ids.map(recordKey), source: cells[columns.source] ?? '' })
  }
  return rows
}

function readRecordSources(goal: ProjectOwnerGoalBrief): Map<string, Set<string>> {
  const records = new Map<string, Set<string>>()
  const add = (id: string, label?: string) => {
    const key = recordKey(id)
    const labels = records.get(key) ?? new Set()
    if (label) labels.add(sourceKey(label))
    records.set(key, labels)
  }
  for (const text of goalSources(goal)) {
    for (const match of text.replace(/[*`]/g, '').matchAll(INLINE_RECORD)) {
      const attribution = LABELED_ATTRIBUTION.exec(match[2]!)?.[1] ?? /来自\s*([^，,、。；;]+)/.exec(match[2]!)?.[1]
      add(match[1]!, attribution?.trim())
    }
    for (const { ids, source } of readSourceTable(text)) {
      if (ids.length === 1) add(ids[0]!, source)
    }
  }
  return records
}

/** 只核对原材料中可按编号绑定的来源声明；主题、优先级和建议不属于事实归因。 */
export function findOwnerUnsupportedSourceAttribution(goal: ProjectOwnerGoalBrief, content: string): string | null {
  if (!ownerRequiresSourceFactsOnly(goal)) return null
  const records = readRecordSources(goal)
  if (!records.size) return null
  const rows = readSourceTable(content)
  for (const match of content.replace(/[*`]/g, '').matchAll(INLINE_RECORD)) {
    const attribution = LABELED_ATTRIBUTION.exec(match[2]!)?.[1] ?? /^来自\s*([^，,、。；;]+)/u.exec(match[2]!)?.[1]
    if (attribution) rows.push({ ids: [recordKey(match[1]!)], source: attribution })
  }
  // 对可定位到同一条记录的简短报告方声明也检查来源，避免把语序变化当作新事实。
  const reported = new RegExp(String.raw`(?:^|[。；;\n])\s*(?:[-*+]\s+)?([^，,。；;\n（(]{1,40}?)\s*(?:反映|报告|提交了?|反馈|指出)(?:了)?[^。；;\n]{0,120}?[（(]\s*(${SOURCE_RECORD_ID})\s*[）)]`, 'giu')
  for (const match of content.replace(/[*`]/g, '').matchAll(reported)) rows.push({ ids: [recordKey(match[2]!)], source: match[1]! })
  const issues = new Set<string>()
  for (const { ids, source } of rows) {
    const label = source.trim()
    if (!label || UNSPECIFIED_SOURCE.test(label)) continue
    for (const id of ids) {
      const expected = records.get(id)
      if (!expected) {
        // 只检查与材料使用相同编号前缀的断言。
        const family = id.replace(/\d+$/u, '')
        if ([...records.keys()].some(key => key.replace(/\d+$/u, '') === family)) issues.add(id)
        continue
      }
      const isRecordReference = new RegExp(String.raw`^(?:(?:原始)?(?:记录|反馈|条目|来源)\s*)?${id}$`, 'i').test(label)
      const isDocumentedRelativeSource = RELATIVE_SOURCE.test(label) && [...expected].some(value => RELATIVE_SOURCE.test(value))
      if (!isRecordReference && !isDocumentedRelativeSource && !expected.has(sourceKey(label))) issues.add(id)
    }
  }
  if (!issues.size) return null
  return `${[...issues].join('、')} 的来源声明包含原材料未归属于相应编号的身份或来源。请逐条引用原始编号；未给身份处标为「未提供」，保留原文明确的不同来源关系。`
}

export function findOwnerSourceFactIssue(goal: ProjectOwnerGoalBrief, content: string): string | null {
  return findOwnerUnstatedWeekday(goal, content) ?? findOwnerUnsupportedSourceAttribution(goal, content)
}
