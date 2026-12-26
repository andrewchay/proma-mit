/** 兼容历史纯文本。纠错案例将给被测模型的材料与仅供评分的标准分开。 */
const prefix = '【纠错评测 v1】'
export const mistakeTypes = ['原文读取', '推断过程', '执行与验收'] as const
export type MistakeType = typeof mistakeTypes[number]
export const reviewLimit = 2000

export function formatCorrection(category: MistakeType, input: string, expected: string, evidence: string) {
  return prefix + JSON.stringify([category, input.trim(), expected.trim(), evidence.trim()])
}

export function parseCorrection(text: string) {
  if (!text.startsWith(prefix)) return undefined
  const invalid = new Error('纠错案例需要完整的类型、任务材料、预期行为和核验依据')
  let fields: unknown
  try { fields = JSON.parse(text.slice(prefix.length)) } catch { throw invalid }
  if (text.length > reviewLimit || !Array.isArray(fields) || fields.length !== 4 ||
    !mistakeTypes.includes(fields[0]) || !fields.every(value => typeof value === 'string' && value.trim())) throw invalid
  const [category, input, expected, evidence] = fields as [MistakeType, string, string, string]
  return { category, input: input.trim(), expected: expected.trim(), evidence: evidence.trim() }
}
