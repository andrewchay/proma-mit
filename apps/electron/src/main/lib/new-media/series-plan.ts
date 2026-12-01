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
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type {
  ConceptUnit,
  NewMediaContentDraft,
  NoteOutline,
  SeriesPlan,
  SeriesPlanValidation,
} from '@gravitas/shared'
import { getNewMediaRecord, listNewMediaRecords, putNewMediaRecord, putNewMediaRecords } from './new-media-sqlite-store'
import { extractConceptUnits, fingerprintSource } from './concept-units'
import type { RuntimeToolDefinition, ToolContext } from '../agent-runtime/types'
import { assertDirectorToolActive } from './director-tool-gate'

/** 小红书正文上限。 */
const MAX_BODY_CHARS = 1000
/** 小红书标题上限。 */
const MAX_TITLE_CHARS = 20

/**
 * 按发布编辑器的口径数长度。
 *
 * 必须用 UTF-16 编码单元（`String.prototype.length`），不能用 code point：
 * `xiaohongshu-draft-editor.ts` 判的是 `copy.body.length`，emoji 占 2。
 * 若这里按 code point 算，600 个 emoji 能通过组稿校验，却会在发布时
 * 因 1200 > 1000 被判超限——用户已经在组稿阶段被告知「没问题」了。
 */
export function countForPublish(text: string): number {
  return text.length
}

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
    } else if (countForPublish(note.title) > MAX_TITLE_CHARS) {
      errors.push(`${position}标题超过 ${MAX_TITLE_CHARS} 字（当前 ${countForPublish(note.title)} 字）`)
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

const SERIES_PLAN_KIND = 'series-plan'

export interface CreateSeriesPlanInput {
  sourceFingerprint: string
  sourcePath?: string
  units: ConceptUnit[]
  notes: NoteOutline[]
}

/**
 * 创建方案。
 *
 * 校验不通过直接抛错，不落库——半成品方案比没有方案更危险，
 * 因为 UI 会把它当成可确认的对象。
 */
export async function createSeriesPlan(input: CreateSeriesPlanInput): Promise<SeriesPlan> {
  if (!input.sourceFingerprint.trim()) throw new Error('源内容指纹不能为空')
  const validation = validateSeriesPlan(input.units, input.notes)
  if (validation.errors.length > 0) {
    throw new Error(`大纲校验未通过：\n${validation.errors.join('\n')}`)
  }
  const plan: SeriesPlan = {
    id: randomUUID(),
    sourceFingerprint: input.sourceFingerprint,
    ...(input.sourcePath ? { sourcePath: input.sourcePath } : {}),
    units: input.units,
    notes: input.notes,
    status: 'proposed',
    createdAt: Date.now(),
  }
  return putNewMediaRecord(SERIES_PLAN_KIND, plan)
}

export async function getSeriesPlan(planId: string): Promise<SeriesPlan | undefined> {
  if (!planId.trim()) throw new Error('方案 ID 不能为空')
  return getNewMediaRecord<SeriesPlan>(SERIES_PLAN_KIND, planId)
}

export async function listSeriesPlans(): Promise<SeriesPlan[]> {
  return listNewMediaRecords<SeriesPlan>(SERIES_PLAN_KIND)
}

/** 确认方案。幂等：已确认的直接返回，不刷新时间戳。 */
export async function confirmSeriesPlan(planId: string): Promise<SeriesPlan> {
  const plan = await getSeriesPlan(planId)
  if (!plan) throw new Error('方案不存在')
  await assertSeriesSourceCurrent(plan)
  if (plan.status === 'confirmed') return plan
  return putNewMediaRecord(SERIES_PLAN_KIND, { ...plan, status: 'confirmed', confirmedAt: Date.now() })
}

/** 源文件变化后方案是否已失效。 */
export function isSeriesPlanStale(plan: SeriesPlan, currentFingerprint: string): boolean {
  return plan.sourceFingerprint !== currentFingerprint
}

/** 旧方案没有保存路径，继续使用创建时的内容快照。 */
async function assertSeriesSourceCurrent(plan: SeriesPlan): Promise<void> {
  if (!plan.sourcePath) return
  let source: string
  try {
    source = await readFile(plan.sourcePath, 'utf8')
  } catch {
    throw new Error('无法读取系列方案的源文件，请恢复文件或重新创建方案')
  }
  if (isSeriesPlanStale(plan, fingerprintSource(source))) {
    throw new Error('源文件已变化，请重新创建并确认系列方案')
  }
}

/** 单篇正文。 */
export interface SeriesNoteContent {
  title: string
  body: string
  hashtags?: string[]
}

/**
 * 把已确认的方案转成草稿。
 *
 * 正文由调用方（AI 或人工）提供，本函数只做校验与落库——
 * 这样它可以被完整测试，不需要模拟 AI。
 *
 * 分两轮：先全部校验，再统一写入。避免产出「一半有一半没有」的半成品。
 */
export async function materializeSeriesDrafts(
  planId: string,
  contents: Record<number, SeriesNoteContent>,
): Promise<NewMediaContentDraft[]> {
  const plan = await getSeriesPlan(planId)
  if (!plan) throw new Error('方案不存在')
  if (plan.status !== 'confirmed') throw new Error('请先确认方案，再生成草稿')
  await assertSeriesSourceCurrent(plan)

  const prepared = plan.notes.map((note) => {
    const content = contents[note.order]
    const position = `第 ${note.order} 篇`
    if (!content) throw new Error(`${position}缺少正文`)
    if (!content.title.trim()) throw new Error(`${position}标题不能为空`)
    if (countForPublish(content.title) > MAX_TITLE_CHARS) throw new Error(`${position}标题超过 ${MAX_TITLE_CHARS} 字`)
    if (!content.body.trim()) throw new Error(`${position}正文不能为空`)
    if (countForPublish(content.body) > MAX_BODY_CHARS) throw new Error(`${position}正文超过 ${MAX_BODY_CHARS} 字`)
    return content
  })

  const drafts: NewMediaContentDraft[] = prepared.map((content) => ({
    id: randomUUID(),
    sourceText: content.body,
    platformCopies: {
      xiaohongshu: {
        title: content.title,
        body: content.body,
        hashtags: content.hashtags ?? [],
      },
    },
    createdAt: Date.now(),
  }))

  // 一次性事务写入。逐条 putNewMediaRecord 会在第 N 条失败时留下前 N-1 条，
  // 用户面对「不知道哪几篇成功了」的状态——这正是要避免的。
  // 顺带避免 N 次全库导出（每次 export + 原子写文件）。
  await putNewMediaRecords(drafts.map((draft) => ({ kind: 'content-draft', value: draft })))
  return drafts
}

/** 给模型看的单元摘要：只保留编排需要的信息，不塞全文。 */
export interface PlanningUnitSummary {
  id: string
  label: string
  charCount: number
  /** 正文开头，供模型判断这一节讲什么。 */
  preview: string
}

export interface PlanningUnits {
  sourceFingerprint: string
  units: PlanningUnitSummary[]
}

/** 预览长度：够模型判断内容，又不至于把整篇塞进上下文。 */
const PREVIEW_CHARS = 80

/**
 * 提取单元并转成模型可用的摘要。
 *
 * 为什么需要这个：`extractConceptUnits` 产出的 id 是内容 hash（如
 * `section-0-13sen8f-0`），模型无法从 HTML 推导出来。没有这个出口，
 * 模型就只能编造 id，而编造会被校验层拒绝——整条链路不可用。
 */
/**
 * 组稿层唯一的提取入口。
 *
 * 所有涉及单元 id 的路径都必须走这里——`nm_series_list_units` 列出的 id
 * 与 `nm_series_plan_from_html` 校验时的 id 必须来自同一次提取。
 * 曾经两边各用不同选项，hardSplit 改变了 hash 与全局序号，
 * 结果列出的 id 全被判为编造，模型陷入死循环。
 */
export function extractSeriesUnits(source: string): { sourceFingerprint: string; units: ConceptUnit[] } {
  // 硬切是必须的：组稿层强制每篇 ≤1000 字，而原文有 1031 / 1128 字的单段。
  // 不硬切的话那些段落永远编排不进任何一篇。
  return {
    sourceFingerprint: fingerprintSource(source),
    units: extractConceptUnits(source, {
      maxChars: 900,
      // 硬切阈值用发布上限，不是打包粒度：950 字的段落装得进一篇，
      // 切一刀只会把句子劈开。
      hardSplit: true,
      hardSplitMaxChars: MAX_BODY_CHARS,
    }),
  }
}

export function extractUnitsForPlanning(source: string): PlanningUnits {
  const { sourceFingerprint, units } = extractSeriesUnits(source)
  return {
    sourceFingerprint,
    units: units.map((unit) => ({
      id: unit.id,
      label: unit.headingPath.join(' / ') || '(无标题)',
      charCount: unit.charCount,
      preview: [...unit.text].slice(0, PREVIEW_CHARS).join(''),
    })),
  }
}

/**
 * 等待用户确认系列方案。
 *
 * 与总监链路的 nm_director_confirm_plan 同构：不占用共享资源锁，
 * 确认后单独串行化写入。没有这个入口，materializeSeriesDrafts 的
 * 「必须先确认」永远无法满足——阶段二不可达。
 */
export async function executeSeriesConfirm(input: unknown, ctx: ToolContext) {
  try {
    assertDirectorToolActive(ctx)
    const planId = String((input as Record<string, unknown> | undefined)?.plan_id ?? '')
    const plan = await getSeriesPlan(planId)
    if (!plan) throw new Error('方案不存在')
    if (plan.status === 'confirmed') {
      await assertSeriesSourceCurrent(plan)
      return { toolCallId: '', content: JSON.stringify(plan) }
    }
    if (!ctx.onAskUser || !ctx.abortSignal) throw new Error('当前会话无法请求用户确认，方案仍未确认')

    const lines = plan.notes.map((note) => {
      const chars = note.unitIds
        .map((unitId) => plan.units.find((unit) => unit.id === unitId)?.charCount ?? 0)
        .reduce((sum, value) => sum + value, 0)
      return `${note.order}. ${note.title}（约 ${chars} 字）\n   ${note.angle}`
    })
    const question = [
      `请确认这 ${plan.notes.length} 篇的编排，确认后才开始生成草稿：`,
      '',
      ...lines,
    ].join('\n')

    const answer = await ctx.onAskUser(
      { questions: [{ question, header: '确认系列编排', options: [{ label: '确认并生成草稿' }, { label: '需要修改' }] }] },
      ctx.abortSignal,
    )
    const accepted = answer.behavior === 'allow' && (answer.answers[question] ?? answer.answers['0']) === '确认并生成草稿'
    if (!accepted || ctx.abortSignal.aborted) throw new Error('方案尚未确认，请根据用户反馈调整编排')

    const { runGuardedToolCall } = await import('../agent-runtime/tool-scheduler-service')
    const saved = await runGuardedToolCall({
      tool: seriesConfirmWrite,
      args: { planId: plan.id },
      ctx,
      signal: ctx.abortSignal,
      execute: () => { assertDirectorToolActive(ctx); return confirmSeriesPlan(plan.id) },
    })
    return { toolCallId: '', content: JSON.stringify(saved) }
  } catch (error) {
    return { toolCallId: '', content: error instanceof Error ? error.message : '确认方案失败', isError: true }
  }
}

const seriesConfirmWrite: RuntimeToolDefinition = {
  name: 'nm_internal_series_confirm_write',
  description: '保存用户对系列方案的确认',
  parameters: { type: 'object', properties: {} },
  execute: async () => ({ toolCallId: '', content: '' }),
}
