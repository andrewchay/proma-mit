# 小红书系列组稿（SeriesPlan）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 `ConceptUnit[]` 编排成一组小红书笔记大纲（`SeriesPlan`），经用户确认后逐篇产出可发布的 `NewMediaContentDraft`。

**Architecture:** 两阶段。阶段一：AI 只负责「哪几节成一篇、标题、切口」，产出 `SeriesPlan`（纯数据）；校验层逐条核对 `unitIds` 是否真实存在，编造即报错，漏用只提醒。阶段二：用户确认后，逐篇调 AI 生成正文，产出 `content-draft`。阶段一是纯数据操作，可完全测试；阶段二依赖 AI，只能测校验。

**Tech Stack:** TypeScript、Bun test、`@gravitas/shared` 类型、现有 `new-media-sqlite-store` 持久化

**范围说明：** 本计划覆盖 spec 的子项目一第二阶段（组稿）。多账号（子项目二）与 Computer Use 上传（子项目三）各自独立成计划。

---

## 文件结构

| 文件 | 职责 |
|---|---|
| `packages/shared/src/types/work-module.ts` | 追加 `SeriesPlan`、`NoteOutline`（修改） |
| `apps/electron/src/main/lib/new-media/series-plan.ts` | 组稿服务：校验、CRUD、阶段二编排 |
| `apps/electron/src/main/lib/new-media/series-plan.test.ts` | 单元测试 |
| `apps/electron/src/main/lib/plugins/new-media-plugin.ts` | 注册两个 Agent 工具（修改） |

**为什么校验和编排放一个文件**：它们共享同一套「什么算合法大纲」的知识，拆开会导致两处规则漂移。文件预计 250–320 行，在 400 行限制内。

**已确认的代码事实**（实施时不要重新假设）：

- `putNewMediaRecord(kind, value, beforeWrite?)` / `getNewMediaRecord<T>(kind, id)` / `listNewMediaRecords<T>(kind)` 是现有的持久化 API，见 `new-media-sqlite-store.ts`
- `NEW_MEDIA_KIND_REGISTRY` 需要登记新 kind，否则诊断会报未知域
- `createDirectorXiaohongshuDraft` 是现有的草稿创建函数，签名是 `{ planId, title, body, hashtags }`
- 测试命令：在 `apps/electron/` 下 `bun test src/main/lib/new-media/series-plan.test.ts`
- 当前 47 个 concept-units 测试全绿，不要破坏

---

## Task 1: 类型定义与大纲校验

先做纯校验层——这是整个模块的地基，不依赖 AI、不依赖存储。

**Files:**
- Modify: `packages/shared/src/types/work-module.ts`（在 `XiaohongshuHandoff` 之后插入）
- Create: `apps/electron/src/main/lib/new-media/series-plan.ts`
- Test: `apps/electron/src/main/lib/new-media/series-plan.test.ts`

- [ ] **Step 1: 在 shared 里加类型**

在 `packages/shared/src/types/work-module.ts` 中找到 `export type XiaohongshuHandoffAuditEvent`，在它**之前**插入：

```typescript
/** 单篇笔记大纲：AI 组稿的产出单位。 */
export interface NoteOutline {
  /** 在系列中的序号，从 1 开始。 */
  order: number
  /** 标题，≤20 字（小红书上限）。 */
  title: string
  /** 前 3 行的钩子，用于抓注意力。 */
  hook: string
  /** 本篇引用哪些概念单元（ConceptUnit.id）。 */
  unitIds: string[]
  /** 本篇的切入角度，供人工审阅。 */
  angle: string
}

/** 系列方案：从一份长文拆出的一组笔记。 */
export interface SeriesPlan {
  id: string
  /** 源 HTML 内容指纹；源文件变化时方案失效。 */
  sourceFingerprint: string
  /** 提取时的单元快照，保证可复现。 */
  units: ConceptUnit[]
  notes: NoteOutline[]
  status: 'proposed' | 'confirmed'
  createdAt: number
  confirmedAt?: number
}

/** 大纲校验结果：错误阻断，警告只提醒。 */
export interface SeriesPlanValidation {
  /** 阻断性问题：必须修掉才能继续。 */
  errors: string[]
  /** 提醒性问题：可以继续，但需要人工确认。 */
  warnings: string[]
  /** 没有被任何笔记引用的单元 id。 */
  unusedUnitIds: string[]
}
```

- [ ] **Step 2: 写失败测试**

创建 `apps/electron/src/main/lib/new-media/series-plan.test.ts`：

```typescript
/**
 * 系列方案校验。
 *
 * 重点覆盖：AI 输出不可信——编造 id、重复引用、字数超限、标题过长
 * 都必须被拦住，不能静默流到发布环节。
 */
import { describe, expect, test } from 'bun:test'
import type { ConceptUnit, NoteOutline } from '@gravitas/shared'
import { validateSeriesPlan } from './series-plan'

function unit(id: string, text = '正文内容'): ConceptUnit {
  return {
    id,
    headingPath: ['第一章'],
    text,
    charCount: text.length,
    thesis: [],
    terms: [],
    sourceAnchor: id,
  }
}

function note(overrides: Partial<NoteOutline> = {}): NoteOutline {
  return {
    order: 1,
    title: '标题',
    hook: '钩子',
    unitIds: ['u1'],
    angle: '切口',
    ...overrides,
  }
}

const UNITS = [unit('u1'), unit('u2'), unit('u3')]

describe('validateSeriesPlan 错误', () => {
  test('编造的 unitId 被拦住', () => {
    const result = validateSeriesPlan(UNITS, [note({ unitIds: ['u1', '不存在'] })])
    expect(result.errors).toHaveLength(1)
    expect(result.errors[0]).toContain('不存在')
  })

  test('同一单元被多篇引用是错误', () => {
    const result = validateSeriesPlan(UNITS, [
      note({ order: 1, unitIds: ['u1'] }),
      note({ order: 2, unitIds: ['u1'] }),
    ])
    expect(result.errors.some((error) => error.includes('u1'))).toBe(true)
  })

  test('单篇引用同一单元两次是错误', () => {
    const result = validateSeriesPlan(UNITS, [note({ unitIds: ['u1', 'u1'] })])
    expect(result.errors.some((error) => error.includes('重复'))).toBe(true)
  })

  test('标题超 20 字是错误', () => {
    const result = validateSeriesPlan(UNITS, [note({ title: '一'.repeat(21) })])
    expect(result.errors.some((error) => error.includes('20'))).toBe(true)
  })

  test('正文超 1000 字是错误', () => {
    const long = unit('u1', '字'.repeat(1001))
    const result = validateSeriesPlan([long], [note({ unitIds: ['u1'] })])
    expect(result.errors.some((error) => error.includes('1000'))).toBe(true)
  })

  test('空大纲是错误', () => {
    const result = validateSeriesPlan(UNITS, [])
    expect(result.errors.some((error) => error.includes('至少'))).toBe(true)
  })

  test('order 必须从 1 连续递增', () => {
    const result = validateSeriesPlan(UNITS, [
      note({ order: 1, unitIds: ['u1'] }),
      note({ order: 3, unitIds: ['u2'] }),
    ])
    expect(result.errors.some((error) => error.includes('序号'))).toBe(true)
  })

  test('标题为空是错误', () => {
    const result = validateSeriesPlan(UNITS, [note({ title: '   ' })])
    expect(result.errors.some((error) => error.includes('标题'))).toBe(true)
  })
})

describe('validateSeriesPlan 警告', () => {
  test('未使用的单元被列出但不阻断', () => {
    const result = validateSeriesPlan(UNITS, [note({ unitIds: ['u1'] })])
    expect(result.errors).toEqual([])
    expect(result.unusedUnitIds.sort()).toEqual(['u2', 'u3'])
    expect(result.warnings.some((warning) => warning.includes('2'))).toBe(true)
  })

  test('全部单元用上时没有警告', () => {
    const result = validateSeriesPlan([unit('u1')], [note({ unitIds: ['u1'] })])
    expect(result.errors).toEqual([])
    expect(result.unusedUnitIds).toEqual([])
    expect(result.warnings).toEqual([])
  })

  test('标题正好 20 字不报错', () => {
    const result = validateSeriesPlan([unit('u1')], [note({ title: '一'.repeat(20) })])
    expect(result.errors).toEqual([])
  })
})
```

- [ ] **Step 3: 运行测试确认失败**

```bash
cd apps/electron && bun test src/main/lib/new-media/series-plan.test.ts
```

预期：FAIL，`Cannot find module './series-plan'`

- [ ] **Step 4: 实现校验**

创建 `apps/electron/src/main/lib/new-media/series-plan.ts`：

```typescript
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
import type { ConceptUnit, NoteOutline, SeriesPlan, SeriesPlanValidation } from '@gravitas/shared'
import { getNewMediaRecord, listNewMediaRecords, putNewMediaRecord } from './new-media-sqlite-store'

/** 小红书正文上限（与 xiaohongshu-draft-editor.ts 的口径一致）。 */
const MAX_BODY_CHARS = 1000
/** 小红书标题上限。 */
const MAX_TITLE_CHARS = 20

const SERIES_PLAN_KIND = 'series-plan'

/**
 * 校验大纲。
 *
 * 分三档：
 * - errors：阻断，必须修；
 * - warnings：可以继续，但需要人工看一眼；
 * - unusedUnitIds：没有被任何笔记引用的单元，单独列出来。
 */
export function validateSeriesPlan(units: readonly ConceptUnit[], notes: readonly NoteOutline[]): SeriesPlanValidation {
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
```

- [ ] **Step 5: 运行测试确认通过**

```bash
cd apps/electron && bun test src/main/lib/new-media/series-plan.test.ts
```

预期：`11 pass`

- [ ] **Step 6: 提交**

```bash
cd /Users/chaihao/.codex/worktrees/opendesign-closure/project
git add packages/shared/src/types/work-module.ts apps/electron/src/main/lib/new-media/series-plan.ts apps/electron/src/main/lib/new-media/series-plan.test.ts
git commit -m "feat(new-media): 系列大纲校验——编造 id 与超限都拦住"
```

---

## Task 2: 方案持久化

把校验通过的大纲存下来，并支持读取与确认。

**Files:**
- Modify: `apps/electron/src/main/lib/new-media/series-plan.ts`
- Modify: `apps/electron/src/main/lib/new-media/new-media-sqlite-store.ts`（登记新 kind）
- Test: `apps/electron/src/main/lib/new-media/series-plan.test.ts`

- [ ] **Step 1: 登记新 kind**

在 `new-media-sqlite-store.ts` 的 `NEW_MEDIA_KIND_REGISTRY` 数组里，找到 `{ kind: 'director-plan', ... }`，在它**之后**插入：

```typescript
  { kind: 'series-plan', domain: 'content', description: '小红书系列组稿方案' },
```

- [ ] **Step 2: 写失败测试**

在 `series-plan.test.ts` 末尾追加：

```typescript
import { createSeriesPlan, getSeriesPlan, listSeriesPlans, confirmSeriesPlan } from './series-plan'
import { clearNewMediaRecordsForTests } from './new-media-sqlite-store'

describe('SeriesPlan 持久化', () => {
  test('创建后能按 id 读回', async () => {
    await clearNewMediaRecordsForTests()
    const created = await createSeriesPlan({ sourceFingerprint: 'fp1', units: UNITS, notes: [note({ unitIds: ['u1', 'u2', 'u3'] })] })
    const found = await getSeriesPlan(created.id)
    expect(found?.sourceFingerprint).toBe('fp1')
    expect(found?.status).toBe('proposed')
  })

  test('校验失败时不落库', async () => {
    await clearNewMediaRecordsForTests()
    await expect(createSeriesPlan({ sourceFingerprint: 'fp1', units: UNITS, notes: [note({ unitIds: ['编造'] })] }))
      .rejects.toThrow('不存在')
    expect(await listSeriesPlans()).toEqual([])
  })

  test('确认后状态变为 confirmed', async () => {
    await clearNewMediaRecordsForTests()
    const created = await createSeriesPlan({ sourceFingerprint: 'fp1', units: UNITS, notes: [note({ unitIds: ['u1', 'u2', 'u3'] })] })
    const confirmed = await confirmSeriesPlan(created.id)
    expect(confirmed.status).toBe('confirmed')
    expect(confirmed.confirmedAt).toBeGreaterThan(0)
  })

  test('重复确认是幂等的', async () => {
    await clearNewMediaRecordsForTests()
    const created = await createSeriesPlan({ sourceFingerprint: 'fp1', units: UNITS, notes: [note({ unitIds: ['u1', 'u2', 'u3'] })] })
    const first = await confirmSeriesPlan(created.id)
    const second = await confirmSeriesPlan(created.id)
    expect(second.confirmedAt).toBe(first.confirmedAt)
  })

  test('读取不存在的方案返回 undefined', async () => {
    await clearNewMediaRecordsForTests()
    expect(await getSeriesPlan('不存在')).toBeUndefined()
  })

  test('源指纹随方案一起保存', async () => {
    await clearNewMediaRecordsForTests()
    const created = await createSeriesPlan({ sourceFingerprint: 'abc123', units: UNITS, notes: [note({ unitIds: ['u1', 'u2', 'u3'] })] })
    expect((await getSeriesPlan(created.id))?.sourceFingerprint).toBe('abc123')
  })
})
```

- [ ] **Step 3: 运行测试确认失败**

```bash
cd apps/electron && bun test src/main/lib/new-media/series-plan.test.ts
```

预期：FAIL，`createSeriesPlan is not a function`

- [ ] **Step 4: 实现持久化**

在 `series-plan.ts` 的 `validateSeriesPlan` **之后**追加：

```typescript
export interface CreateSeriesPlanInput {
  sourceFingerprint: string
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
  if (plan.status === 'confirmed') return plan
  return putNewMediaRecord(SERIES_PLAN_KIND, { ...plan, status: 'confirmed', confirmedAt: Date.now() })
}

/** 源文件变化后方案是否已失效。 */
export function isSeriesPlanStale(plan: SeriesPlan, currentFingerprint: string): boolean {
  return plan.sourceFingerprint !== currentFingerprint
}
```

- [ ] **Step 5: 运行测试确认通过**

```bash
cd apps/electron && bun test src/main/lib/new-media/series-plan.test.ts
```

预期：`17 pass`

- [ ] **Step 6: 提交**

```bash
cd /Users/chaihao/.codex/worktrees/opendesign-closure/project
git add -A
git commit -m "feat(new-media): 系列方案持久化与确认门"
```

---

## Task 3: 阶段二——按大纲产出草稿

把已确认的方案转成 N 个 `content-draft`。这一步不调 AI（正文由调用方传入），保持可测试。

**Files:**
- Modify: `apps/electron/src/main/lib/new-media/series-plan.ts`
- Test: `apps/electron/src/main/lib/new-media/series-plan.test.ts`

- [ ] **Step 1: 写失败测试**

在 `series-plan.test.ts` 末尾追加：

```typescript
import { materializeSeriesDrafts } from './series-plan'

describe('materializeSeriesDrafts', () => {
  test('未确认的方案不能产出草稿', async () => {
    await clearNewMediaRecordsForTests()
    const created = await createSeriesPlan({ sourceFingerprint: 'fp1', units: UNITS, notes: [note({ unitIds: ['u1', 'u2', 'u3'] })] })
    await expect(materializeSeriesDrafts(created.id, {})).rejects.toThrow('确认')
  })

  test('缺少某篇正文时报错并指出是哪一篇', async () => {
    await clearNewMediaRecordsForTests()
    const created = await createSeriesPlan({ sourceFingerprint: 'fp1', units: UNITS, notes: [note({ unitIds: ['u1', 'u2', 'u3'] })] })
    await confirmSeriesPlan(created.id)
    const drafts = { 1: { title: '标题', body: '正文' } }
    await expect(materializeSeriesDrafts(created.id, drafts)).rejects.toThrow('第 1 篇')
  })

  test('正文超 1000 字被拦住', async () => {
    await clearNewMediaRecordsForTests()
    const created = await createSeriesPlan({ sourceFingerprint: 'fp1', units: UNITS, notes: [note({ unitIds: ['u1', 'u2', 'u3'] })] })
    await confirmSeriesPlan(created.id)
    await expect(materializeSeriesDrafts(created.id, { 1: { title: '标题', body: '字'.repeat(1001) } }))
      .rejects.toThrow('1000')
  })

  test('标题超 20 字被拦住', async () => {
    await clearNewMediaRecordsForTests()
    const created = await createSeriesPlan({ sourceFingerprint: 'fp1', units: UNITS, notes: [note({ unitIds: ['u1', 'u2', 'u3'] })] })
    await confirmSeriesPlan(created.id)
    await expect(materializeSeriesDrafts(created.id, { 1: { title: '一'.repeat(21), body: '正文' } }))
      .rejects.toThrow('20')
  })

  test('全部就绪时按顺序产出草稿', async () => {
    await clearNewMediaRecordsForTests()
    const created = await createSeriesPlan({
      sourceFingerprint: 'fp1',
      units: UNITS,
      notes: [note({ order: 1, unitIds: ['u1'] }), note({ order: 2, unitIds: ['u2', 'u3'] })],
    })
    await confirmSeriesPlan(created.id)
    const result = await materializeSeriesDrafts(created.id, {
      1: { title: '第一篇', body: '正文一' },
      2: { title: '第二篇', body: '正文二' },
    })
    expect(result).toHaveLength(2)
    expect(result[0]?.platformCopies.xiaohongshu?.title).toBe('第一篇')
    expect(result[1]?.platformCopies.xiaohongshu?.title).toBe('第二篇')
  })
})
```

- [ ] **Step 2: 运行测试确认失败**

```bash
cd apps/electron && bun test src/main/lib/new-media/series-plan.test.ts
```

预期：FAIL，`materializeSeriesDrafts is not a function`

- [ ] **Step 3: 实现产出**

在 `series-plan.ts` 里先补 import：

```typescript
import type { NewMediaContentDraft } from '@gravitas/shared'
```

在文件末尾追加：

```typescript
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
 * 全部校验通过才写入，避免产出「一半有一半没有」的半成品。
 */
export async function materializeSeriesDrafts(
  planId: string,
  contents: Record<number, SeriesNoteContent>,
): Promise<NewMediaContentDraft[]> {
  const plan = await getSeriesPlan(planId)
  if (!plan) throw new Error('方案不存在')
  if (plan.status !== 'confirmed') throw new Error('请先确认方案，再生成草稿')

  // 先全部校验，再统一写入。
  const prepared = plan.notes.map((note) => {
    const content = contents[note.order]
    const position = `第 ${note.order} 篇`
    if (!content) throw new Error(`${position}缺少正文`)
    if (!content.title.trim()) throw new Error(`${position}标题不能为空`)
    if ([...content.title].length > MAX_TITLE_CHARS) throw new Error(`${position}标题超过 ${MAX_TITLE_CHARS} 字`)
    if (!content.body.trim()) throw new Error(`${position}正文不能为空`)
    if ([...content.body].length > MAX_BODY_CHARS) throw new Error(`${position}正文超过 ${MAX_BODY_CHARS} 字`)
    return { note, content }
  })

  // 串行写入，不用 Promise.all：sql.js 的语句在每次 run 后会被 free，
  // 并发写同一张表会触发 "Statement closed"（见项目 CLAUDE.md 的说明）。
  const drafts: NewMediaContentDraft[] = []
  for (const { note, content } of prepared) {
    drafts.push(await createDraftForNote(plan, note, content))
  }
  return drafts
}

async function createDraftForNote(
  plan: SeriesPlan,
  note: NoteOutline,
  content: SeriesNoteContent,
): Promise<NewMediaContentDraft> {
  const draft: NewMediaContentDraft = {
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
  }
  return putNewMediaRecord('content-draft', draft)
}
```

- [ ] **Step 4: 运行测试确认通过**

```bash
cd apps/electron && bun test src/main/lib/new-media/series-plan.test.ts
```

预期：`22 pass`

- [ ] **Step 5: 提交**

```bash
cd /Users/chaihao/.codex/worktrees/opendesign-closure/project
git add -A
git commit -m "feat(new-media): 已确认方案产出草稿，全部校验通过才写入"
```

---

## Task 4: Agent 工具注册

让 Agent 能在对话里调用这条链路。

**Files:**
- Modify: `apps/electron/src/main/lib/plugins/new-media-plugin.ts`

- [ ] **Step 1: 加工具**

在 `new-media-plugin.ts` 的 `contentTools()` 返回的数组里，找到 `nm_director_list_role_results`，在它**之后**插入两个工具：

```typescript
    {
      name: 'nm_series_plan_from_html',
      description: '读取本地 HTML 长文，提取概念单元并保存为待确认的系列方案。不会生成正文，也不会发布。',
      parameters: {
        type: 'object',
        properties: {
          file_path: { type: 'string', description: '本地 .html 文件绝对路径' },
          notes: {
            type: 'array',
            description: '每篇的大纲：order 从 1 连续递增，unitIds 必须来自提取结果',
            items: {
              type: 'object',
              properties: {
                order: { type: 'number' },
                title: { type: 'string' },
                hook: { type: 'string' },
                unit_ids: { type: 'array', items: { type: 'string' } },
                angle: { type: 'string' },
              },
              required: ['order', 'title', 'hook', 'unit_ids', 'angle'],
            },
          },
        },
        required: ['file_path', 'notes'],
      },
      execute: async (input, ctx) => {
        const args = (input ?? {}) as Record<string, unknown>
        try {
          assertDirectorToolActive(ctx)
          const filePath = String(args.file_path ?? '').trim()
          if (!/\.html?$/i.test(filePath)) throw new Error('仅支持 .html 文件')
          const { readFile } = await import('node:fs/promises')
          const { extractConceptUnits, fingerprintSource } = await import('../new-media/concept-units')
          const { createSeriesPlan } = await import('../new-media/series-plan')
          const source = await readFile(filePath, 'utf8')
          const units = extractConceptUnits(source)
          const rawNotes = Array.isArray(args.notes) ? args.notes : []
          const notes = rawNotes.map((item) => {
            const record = item as Record<string, unknown>
            return {
              order: Number(record.order),
              title: String(record.title ?? ''),
              hook: String(record.hook ?? ''),
              unitIds: Array.isArray(record.unit_ids) ? record.unit_ids.map(String) : [],
              angle: String(record.angle ?? ''),
            }
          })
          const plan = await createSeriesPlan({ sourceFingerprint: fingerprintSource(source), units, notes })
          return { toolCallId: '', content: JSON.stringify({ planId: plan.id, noteCount: plan.notes.length, unitCount: plan.units.length }) }
        } catch (error) {
          return { toolCallId: '', content: error instanceof Error ? error.message : '创建系列方案失败', isError: true }
        }
      },
    },
    {
      name: 'nm_series_materialize_drafts',
      description: '把已确认的系列方案转成草稿。正文由你提供，全部校验通过才写入。不会发布。',
      parameters: {
        type: 'object',
        properties: {
          plan_id: { type: 'string' },
          contents: {
            type: 'array',
            description: '每篇的正文，order 需与大纲一致',
            items: {
              type: 'object',
              properties: {
                order: { type: 'number' },
                title: { type: 'string' },
                body: { type: 'string' },
                hashtags: { type: 'array', items: { type: 'string' } },
              },
              required: ['order', 'title', 'body'],
            },
          },
        },
        required: ['plan_id', 'contents'],
      },
      execute: async (input, ctx) => {
        const args = (input ?? {}) as Record<string, unknown>
        try {
          assertDirectorToolActive(ctx)
          const { materializeSeriesDrafts } = await import('../new-media/series-plan')
          const raw = Array.isArray(args.contents) ? args.contents : []
          const contents: Record<number, { title: string; body: string; hashtags?: string[] }> = {}
          for (const item of raw) {
            const record = item as Record<string, unknown>
            contents[Number(record.order)] = {
              title: String(record.title ?? ''),
              body: String(record.body ?? ''),
              ...(Array.isArray(record.hashtags) ? { hashtags: record.hashtags.map(String) } : {}),
            }
          }
          const drafts = await materializeSeriesDrafts(String(args.plan_id ?? ''), contents)
          return { toolCallId: '', content: JSON.stringify(drafts.map((draft) => ({ id: draft.id, title: draft.platformCopies.xiaohongshu?.title }))) }
        } catch (error) {
          return { toolCallId: '', content: error instanceof Error ? error.message : '产出草稿失败', isError: true }
        }
      },
    },
```

- [ ] **Step 2: 类型检查**

```bash
cd apps/electron && bun run typecheck
```

预期：无输出（成功）

- [ ] **Step 3: 跑全量 new-media 测试确认没破坏现有功能**

```bash
cd apps/electron && bun test src/main/lib/new-media/concept-units.test.ts src/main/lib/new-media/series-plan.test.ts
```

预期：`69 pass`（47 + 22）

- [ ] **Step 4: 提交**

```bash
cd /Users/chaihao/.codex/worktrees/opendesign-closure/project
git add -A
git commit -m "feat(new-media): 注册系列组稿的两个 Agent 工具"
```

---

## 完成标准

- [ ] `bun test src/main/lib/new-media/concept-units.test.ts src/main/lib/new-media/series-plan.test.ts` 全绿（69 个用例）
- [ ] `bun run typecheck` 通过
- [ ] 两个 Agent 工具已注册，description 明确说明「不会发布」

验证：

```bash
cd /Users/chaihao/.codex/worktrees/opendesign-closure/project/apps/electron && bun test src/main/lib/new-media/ && bun run typecheck
```

---

## 后续计划（不在本计划范围）

| 计划 | 内容 |
|---|---|
| 小红书多账号 | `accountId` 贯穿、partition 隔离、存量迁移 |
| Computer Use 上传封面 | 受控动作接入文件选择器 |
| 工作台 UI | 系列方案的大纲编辑与逐篇预览 |
