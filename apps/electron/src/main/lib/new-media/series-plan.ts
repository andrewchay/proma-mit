/**
 * 小红书系列组稿。
 *
 * 分两阶段：
 * 1. 大纲（本文件的主体）：AI 决定哪几节成一篇、标题、切口；
 * 2. 正文（后续任务）：用户确认大纲后逐篇生成。
 *
 * 核心不信任假设：AI 返回的 unitIds 可能是编造的、重复的、遗漏的。
 * 校验层必须逐条核对，编造即报错——静默通过会一路流到发布环节。
 */
import type { ConceptUnit, NoteOutline, SeriesPlanValidation } from '@gravitas/shared'

/** 小红书正文上限（与 xiaohongshu-draft-editor.ts 的口径一致）。 */
const MAX_BODY_CHARS = 1000
/** 小红书标题上限。 */
const MAX_TITLE_CHARS = 20

/**
 * 校验大纲。
 *
 * 分三档：
 * - errors：阻断，必须修；
 * - warnings：可以继续，但需要人工看一眼；
 * - unusedUnitIds：没有被任何笔记引用的单元，单独列出来。
 */
export function validateSeriesPlan(
  units: readonly ConceptUnit[],
  notes: readonly NoteOutline[],
): SeriesPlanValidation {
  const errors: string[] = []
  const warnings: string[] = []

  if (notes.length === 0) {
    errors.push('至少需要一篇笔记')
    return { errors, warnings, unusedUnitIds: units.map((unit) => unit.id) }
  }

  const unitById = new Map(units.map((unit) => [unit.id, unit]))
  const consumed = new Set<string>()

  notes.forEach((note, index) => {
    const position = `第 ${index + 1} 篇`

    if (note.order !== index + 1) {
      errors.push(`${position}的序号应为 ${index + 1}，实际是 ${note.order}`)
    }

    if (!note.title.trim()) {
      errors.push(`${position}标题不能为空`)
    } else if ([...note.title].length > MAX_TITLE_CHARS) {
      errors.push(`${position}标题超过 ${MAX_TITLE_CHARS} 字（当前 ${[...note.title].length} 字）`)
    }

    if (note.unitIds.length === 0) {
      errors.push(`${position}没有引用任何单元`)
    }

    const seen = new Set<string>()
    for (const unitId of note.unitIds) {
      if (seen.has(unitId)) {
        errors.push(`${position}重复引用了同一单元 ${unitId}`)
        continue
      }
      seen.add(unitId)

      if (!unitById.has(unitId)) {
        errors.push(`${position}引用了不存在的单元 ${unitId}`)
        continue
      }

      if (consumed.has(unitId)) {
        errors.push(`单元 ${unitId} 被多篇笔记重复引用`)
        continue
      }
      consumed.add(unitId)
    }

    const bodyChars = note.unitIds
      .map((unitId) => unitById.get(unitId))
      .filter((unit): unit is ConceptUnit => Boolean(unit))
      .reduce((sum, unit) => sum + unit.charCount, 0)
    if (bodyChars > MAX_BODY_CHARS) {
      errors.push(`${position}正文约 ${bodyChars} 字，超过 ${MAX_BODY_CHARS} 字上限`)
    }
  })

  const unusedUnitIds = units.filter((unit) => !consumed.has(unit.id)).map((unit) => unit.id)
  if (unusedUnitIds.length > 0) {
    warnings.push(`有 ${unusedUnitIds.length} 个单元未被任何笔记引用，请确认是否遗漏`)
  }

  return { errors, warnings, unusedUnitIds }
}
