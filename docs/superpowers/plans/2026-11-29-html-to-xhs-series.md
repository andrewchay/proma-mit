# HTML 成品 → 概念单元提取器 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把长文 HTML 成品确定性地切分成互不重叠的概念单元（`ConceptUnit[]`），为后续 AI 组稿成小红书系列提供忠实、可复现的输入。

**Architecture:** 单一纯函数 `extractConceptUnits(source)`，输入 HTML 字符串、输出单元数组。内部走「解析 → 拍平成块 → 按 `<h2>` 分组 → 超长章节按段落二次切分」四步。不读写文件、不调用 AI、不依赖 Electron——纯函数便于测试，也便于以后在别的入口复用。

**Tech Stack:** TypeScript、Bun test、`htmlparser2` 10.1.0（与 `wechat-html.ts` 保持同一解析器）

**范围说明：** 本计划只覆盖 spec 的子项目一（提取器 + 组稿）。子项目二（多账号）与子项目三（Computer Use 上传）各自独立成计划，因为每个都应产出可独立验收的软件。

---

## 文件结构

| 文件 | 职责 |
|---|---|
| `apps/electron/src/main/lib/new-media/concept-units.ts` | 提取器本体：解析、拍平、分组、切分。纯函数，无 I/O |
| `apps/electron/src/main/lib/new-media/concept-units.test.ts` | 单元测试 |
| `packages/shared/src/types/work-module.ts` | 追加 `ConceptUnit` 类型（修改） |

类型放 shared 而不是模块内部：组稿层（子项目一的第二阶段）和未来的渲染进程都要引用它，放模块内部会导致循环依赖。

**已确认的代码事实**（实施时不要重新假设）：

- `htmlparser2` 通过根 `node_modules` 解析到 10.1.0，`apps/electron/package.json` 未显式声明。`wechat-html.ts:19` 已直接 import `parseDocument`，新代码沿用同样做法，本次不处理依赖声明问题。
- 测试命令：在 `apps/electron/` 目录下 `bun test src/main/lib/new-media/<file>.test.ts`
- 现有测试风格见 `wechat-html.test.ts`：`describe` + `test`，中文断言描述

---

## Task 1: 类型定义与章节边界提取

先让提取器能识别「哪里有章节」，这是切分的地基。

**Files:**
- Modify: `packages/shared/src/types/work-module.ts`（在 `NewMediaContentDraft` 定义之前插入，约 1630 行附近）
- Create: `apps/electron/src/main/lib/new-media/concept-units.ts`
- Test: `apps/electron/src/main/lib/new-media/concept-units.test.ts`

- [ ] **Step 1: 在 shared 里加类型**

在 `packages/shared/src/types/work-module.ts` 中找到 `export interface NewMediaContentDraft {`，在它**之前**插入：

```typescript
/**
 * 概念单元：从 HTML 确定性提取的语义块，是小红书系列组稿的最小单位。
 *
 * 关键约束：**单元之间不重叠**。只有 <h2> 章节是单元边界；
 * thesis 与 terms 是章节内的标注，不单独成单元——否则同一段文字会被提取两次。
 */
export interface ConceptUnit {
  /** 稳定标识：sourceAnchor + 文本 hash，重跑不变。 */
  id: string
  /** 所属章节路径，如 ['第五章', '三条成本曲线与一个四象限框架']。 */
  headingPath: string[]
  /** 原文纯文本，未改写，覆盖该章节全部正文。 */
  text: string
  charCount: number
  /** 章节内的核心论断原文（来自 blockquote.core）。 */
  thesis: string[]
  /** 章节内被 <strong> 强调的术语。 */
  terms: string[]
  /** 原 HTML 的 id 或段落序号，便于回溯定位。 */
  sourceAnchor: string
}
```

- [ ] **Step 2: 写失败测试**

创建 `apps/electron/src/main/lib/new-media/concept-units.test.ts`：

```typescript
/**
 * 概念单元提取。
 *
 * 重点覆盖：
 * - 只有 <h2> 是单元边界，blockquote.core 与 <strong> 是章节内标注；
 * - nav/header/script/style 不能混进正文；
 * - 超长章节按段落边界切分，不切断句子。
 */
import { describe, expect, test } from 'bun:test'
import { extractConceptUnits } from './concept-units'

function wrap(body: string): string {
  return `<html><body>${body}</body></html>`
}

describe('extractConceptUnits 章节边界', () => {
  test('按 h2 切成多个单元', () => {
    const units = extractConceptUnits(wrap(`
      <h2 id="ch1">第一章</h2><p>第一节正文。</p>
      <h2 id="ch2">第二章</h2><p>第二节正文。</p>
    `))
    expect(units).toHaveLength(2)
    expect(units[0]?.headingPath).toEqual(['第一章'])
    expect(units[0]?.text).toBe('第一节正文。')
  })

  test('h2 里的 span.chn 作为章节编号，其余作为标题', () => {
    const units = extractConceptUnits(wrap(`
      <h2 id="ch5"><span class="chn">第五章</span>三条成本曲线</h2><p>正文。</p>
    `))
    expect(units[0]?.headingPath).toEqual(['第五章', '三条成本曲线'])
  })

  test('首个 h2 之前的内容自成一个单元，且没有章节路径', () => {
    const units = extractConceptUnits(wrap(`
      <section id="abstract"><p class="lab">提 要</p><p>摘要正文。</p></section>
      <h2 id="ch1">第一章</h2><p>正文。</p>
    `))
    expect(units).toHaveLength(2)
    // 摘要段在第一个 h2 之前，不属于任何章节，headingPath 为空。
    expect(units[0]?.headingPath).toEqual([])
    expect(units[0]?.text).toContain('摘要正文')
    expect(units[1]?.headingPath).toEqual(['第一章'])
  })

  test('nav 与 header 整块丢弃', () => {
    const units = extractConceptUnits(wrap(`
      <header class="doc-header"><h1>标题</h1><div class="kicker">KICKER</div></header>
      <nav class="toc"><ol><li>目录项</li></ol></nav>
      <h2 id="ch1">第一章</h2><p>正文。</p>
    `))
    expect(units).toHaveLength(1)
    expect(units[0]?.text).toBe('正文。')
  })

  test('script 与 style 不进入正文', () => {
    const units = extractConceptUnits(wrap(`
      <h2 id="ch1">第一章</h2><p>正文。</p><script>alert(1)</script><style>.a{}</style>
    `))
    expect(units[0]?.text).toBe('正文。')
  })

  test('没有任何 h2 时整个正文是一个单元', () => {
    const units = extractConceptUnits(wrap('<p>只有一段。</p>'))
    expect(units).toHaveLength(1)
    expect(units[0]?.headingPath).toEqual([])
    expect(units[0]?.text).toBe('只有一段。')
  })
})
```

- [ ] **Step 3: 运行测试确认失败**

```bash
cd apps/electron && bun test src/main/lib/new-media/concept-units.test.ts
```

预期：FAIL，报错形如 `Cannot find module './concept-units'`

- [ ] **Step 4: 实现最小版本**

创建 `apps/electron/src/main/lib/new-media/concept-units.ts`：

```typescript
/**
 * 概念单元提取：把长文 HTML 切成互不重叠的语义块。
 *
 * 与 wechat-html.ts 的分工：
 * - wechat-html.ts 做「结构还原」，目标是让排版在公众号里看起来一样；
 * - 本模块做「语义切分」，目标是给 AI 组稿提供可追溯的原文片段。
 * 两者共用 htmlparser2，但规则完全不同，不合并。
 *
 * 纯函数：不读写文件、不调用 AI、不碰 Electron API。
 */
import { parseDocument } from 'htmlparser2'
import type { ConceptUnit } from '@gravitas/shared'

/** 最小化的 DOM 节点视图，与 wechat-html.ts 保持同样的结构类型声明。 */
interface DomNode {
  type: string
  name?: string
  data?: string
  attribs?: Record<string, string>
  children?: DomNode[]
}

type Element = DomNode & { type: 'tag'; name: string }

/** 整棵子树丢弃的标签（内容也不保留）。 */
const DROP_WITH_SUBTREE = new Set(['script', 'style', 'nav', 'noscript', 'iframe', 'object', 'embed', 'form', 'input', 'button', 'select', 'textarea'])

/** 版式容器：与正文重复，整块丢弃。 */
const DROP_CONTAINERS = new Set(['doc-header', 'toc'])

/** 拍平后的一行内容。 */
interface Block {
  /** heading 开启新章节；paragraph/thesis 是正文。 */
  kind: 'heading' | 'paragraph' | 'thesis'
  text: string
  /** h2 的 id，用作 sourceAnchor。 */
  anchor?: string
  /** heading 的编号部分（span.chn）。 */
  chapterNumber?: string
}

function textOf(node: DomNode): string {
  if (node.type === 'text') return node.data ?? ''
  if (Array.isArray(node.children)) return node.children.map(textOf).join('')
  return ''
}

function attrOf(element: Element, name: string): string | undefined {
  const value = element.attribs?.[name]
  return typeof value === 'string' ? value : undefined
}

function classList(element: Element): string[] {
  return (attrOf(element, 'class') ?? '').split(/\s+/).filter(Boolean)
}

/** 把 DOM 拍平成顺序的块列表，容器透明穿透。 */
function flatten(nodes: readonly DomNode[], out: Block[] = []): Block[] {
  for (const node of nodes) {
    if (node.type === 'text') continue
    if (node.type !== 'tag') continue
    const element = node as Element
    const name = element.name?.toLowerCase() ?? ''

    if (DROP_WITH_SUBTREE.has(name)) continue
    if (classList(element).some((token) => DROP_CONTAINERS.has(token))) continue

    if (name === 'h2') {
      // span.chn 是章节编号，单独取出，避免标题里混进「第五章」。
      const chn = (element.children ?? [])
        .filter((child): child is Element => child.type === 'tag' && (child.name ?? '').toLowerCase() === 'span' && classList(child as Element).includes('chn'))
        .map((child) => textOf(child).trim())
        .filter(Boolean)[0]
      const full = normalizeSpace(textOf(element))
      const title = chn && full.startsWith(chn) ? normalizeSpace(full.slice(chn.length)) : full
      out.push({ kind: 'heading', text: title, anchor: attrOf(element, 'id'), chapterNumber: chn })
      continue
    }

    if (name === 'blockquote' && classList(element).includes('core')) {
      const text = normalizeSpace(textOf(element))
      if (text) out.push({ kind: 'thesis', text })
      continue
    }

    if (name === 'p' || name === 'li' || name === 'h3' || name === 'h4') {
      const text = normalizeSpace(textOf(element))
      if (text) out.push({ kind: 'paragraph', text })
      continue
    }

    // 其余容器（section/div/article/...）透明穿透。
    if (element.children) flatten(element.children, out)
  }
  return out
}

/** 压掉多余空白，保留中文之间的原始间隔语义。 */
function normalizeSpace(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

export function extractConceptUnits(source: string): ConceptUnit[] {
  const document = parseDocument(source)
  const blocks = flatten([...((document.children ?? []) as DomNode[])])

  const sections: Section[] = []
  let current: Section = { headingPath: [], blocks: [] }

  for (const block of blocks) {
    if (block.kind === 'heading') {
      if (current.blocks.length > 0 || current.headingPath.length > 0) sections.push(current)
      current = {
        headingPath: [block.chapterNumber, block.text].filter((part): part is string => Boolean(part)),
        anchor: block.anchor,
        blocks: [],
      }
      continue
    }
    current.blocks.push(block)
  }
  if (current.blocks.length > 0 || current.headingPath.length > 0) sections.push(current)

  return sections
    .filter((section) => section.blocks.length > 0)
    .map((section, index) => {
      const text = section.blocks.map((block) => block.text).join('\n')
      const anchor = section.anchor ?? `section-${index}`
      return {
        id: `${anchor}-${hashText(text)}`,
        headingPath: section.headingPath,
        text,
        charCount: countChars(text),
        thesis: section.blocks.filter((block) => block.kind === 'thesis').map((block) => block.text),
        terms: [],
        sourceAnchor: anchor,
      }
    })
}

/** 只数可见字符（含中英文与标点），用于和小红书字数上限对齐。 */
function countChars(text: string): number {
  return [...text.replace(/\s/g, '')].length
}

/** 稳定短 hash：只用于生成 id，不用于安全用途。 */
function hashText(text: string): string {
  let hash = 0
  for (let index = 0; index < text.length; index += 1) {
    hash = (Math.imul(hash, 31) + text.charCodeAt(index)) | 0
  }
  return (hash >>> 0).toString(36).padStart(7, '0').slice(0, 7)
}
```

- [ ] **Step 5: 运行测试确认通过**

```bash
cd apps/electron && bun test src/main/lib/new-media/concept-units.test.ts
```

预期：`6 pass`（含前面写的 6 个用例）

- [ ] **Step 6: 提交**

```bash
cd /Users/chaihao/.codex/worktrees/opendesign-closure/project
git add packages/shared/src/types/work-module.ts apps/electron/src/main/lib/new-media/concept-units.ts apps/electron/src/main/lib/new-media/concept-units.test.ts
git commit -m "feat(new-media): 概念单元提取——按 h2 切分章节"
```

---

## Task 2: 术语与核心论断标注

让 `terms` 与 `thesis` 有值。这两个字段是组稿时「一句话观点」和「关键概念」的来源。

**Files:**
- Modify: `apps/electron/src/main/lib/new-media/concept-units.ts`
- Test: `apps/electron/src/main/lib/new-media/concept-units.test.ts`

- [ ] **Step 1: 写失败测试**

在 `concept-units.test.ts` 末尾追加：

```typescript
describe('extractConceptUnits 标注', () => {
  test('blockquote.core 进入 thesis，同时也算正文', () => {
    const units = extractConceptUnits(wrap(`
      <h2 id="ch1">第一章</h2>
      <p>前文。</p>
      <blockquote class="core"><p>复用 × 被避免的生成成本 ＞ 存储成本 ＋ 变质代价</p></blockquote>
      <p>后文。</p>
    `))
    expect(units[0]?.thesis).toEqual(['复用 × 被避免的生成成本 ＞ 存储成本 ＋ 变质代价'])
    expect(units[0]?.text).toContain('复用')
    expect(units[0]?.text).toContain('前文')
    expect(units[0]?.text).toContain('后文')
  })

  test('普通 blockquote 不算 thesis', () => {
    const units = extractConceptUnits(wrap(`
      <h2 id="ch1">第一章</h2><blockquote><p>普通引用</p></blockquote>
    `))
    expect(units[0]?.thesis).toEqual([])
    expect(units[0]?.text).toContain('普通引用')
  })

  test('strong 进入 terms，去重且保序', () => {
    const units = extractConceptUnits(wrap(`
      <h2 id="ch1">第一章</h2>
      <p>这叫<strong>生成成本</strong>，另一样叫<strong>存储成本</strong>。</p>
      <p>再说一次<strong>生成成本</strong>。</p>
    `))
    expect(units[0]?.terms).toEqual(['生成成本', '存储成本'])
  })

  test('terms 不跨章节串台', () => {
    const units = extractConceptUnits(wrap(`
      <h2 id="ch1">第一章</h2><p><strong>甲</strong></p>
      <h2 id="ch2">第二章</h2><p><strong>乙</strong></p>
    `))
    expect(units[0]?.terms).toEqual(['甲'])
    expect(units[1]?.terms).toEqual(['乙'])
  })

  test('空白 strong 不进入 terms', () => {
    const units = extractConceptUnits(wrap(`
      <h2 id="ch1">第一章</h2><p>正文<strong>   </strong>结束。</p>
    `))
    expect(units[0]?.terms).toEqual([])
  })
})
```

- [ ] **Step 2: 运行测试确认失败**

```bash
cd apps/electron && bun test src/main/lib/new-media/concept-units.test.ts
```

预期：FAIL，`thesis` 或 `terms` 断言不匹配（当前 `terms` 恒为 `[]`，`thesis` 已实现但需确认）

- [ ] **Step 3: 在 flatten 里收集 strong**

修改 `concept-units.ts` 的 `Block` 接口与 `flatten` 函数：

把 `Block` 改成：

```typescript
/** 拍平后的一行内容。 */
interface Block {
  /** heading 开启新章节；paragraph/thesis 是正文。 */
  kind: 'heading' | 'paragraph' | 'thesis'
  text: string
  /** h2 的 id，用作 sourceAnchor。 */
  anchor?: string
  /** heading 的编号部分（span.chn）。 */
  chapterNumber?: string
  /** 本块内被 <strong> 强调的术语（保序去重）。 */
  strongs: string[]
}
```

在 `flatten` 里 heading 分支之前加一个提取 strong 的辅助函数：

```typescript
/** 递归收集节点内所有 <strong> 的文本，保序去重。 */
function collectStrongs(nodes: readonly DomNode[], out: string[] = []): string[] {
  for (const node of nodes) {
    if (node.type !== 'tag') continue
    const element = node as Element
    const name = element.name?.toLowerCase() ?? ''
    if (name === 'strong' || name === 'b') {
      const text = normalizeSpace(textOf(element))
      if (text && !out.includes(text)) out.push(text)
      continue
    }
    if (element.children) collectStrongs(element.children, out)
  }
  return out
}
```

然后在三个 `out.push` 处补上 `strongs`：

```typescript
    if (name === 'h2') {
      // ...（heading 分支里的 out.push 补 strongs: []）
      out.push({ kind: 'heading', text: title, anchor: attrOf(element, 'id'), chapterNumber: chn, strongs: [] })
      continue
    }

    if (name === 'blockquote' && classList(element).includes('core')) {
      const text = normalizeSpace(textOf(element))
      if (text) out.push({ kind: 'thesis', text, strongs: collectStrongs(element.children ?? []) })
      continue
    }

    if (name === 'p' || name === 'li' || name === 'h3' || name === 'h4') {
      const text = normalizeSpace(textOf(element))
      if (text) out.push({ kind: 'paragraph', text, strongs: collectStrongs(element.children ?? []) })
      continue
    }
```

最后把 `terms` 从空数组改成聚合：

```typescript
        terms: [...new Set(section.blocks.flatMap((block) => block.strongs))],
```

- [ ] **Step 4: 运行测试确认通过**

```bash
cd apps/electron && bun test src/main/lib/new-media/concept-units.test.ts
```

预期：`11 pass`

- [ ] **Step 5: 提交**

```bash
cd /Users/chaihao/.codex/worktrees/opendesign-closure/project
git add apps/electron/src/main/lib/new-media/concept-units.ts apps/electron/src/main/lib/new-media/concept-units.test.ts
git commit -m "feat(new-media): 概念单元标注 thesis 与 terms"
```

---

## Task 3: 超长章节按段落切分

第四章 1655 字，超过小红书单篇 1000 字上限。必须在段落边界切开，且不能把一个句子劈成两半。

**Files:**
- Modify: `apps/electron/src/main/lib/new-media/concept-units.ts`
- Test: `apps/electron/src/main/lib/new-media/concept-units.test.ts`

- [ ] **Step 1: 写失败测试**

在 `concept-units.test.ts` 末尾追加：

```typescript
describe('extractConceptUnits 超长切分', () => {
  /** 生成恰好 n 个汉字的一段。 */
  function para(ch: string, n: number): string {
    return `<p>${ch.repeat(n)}</p>`
  }

  test('超过上限的章节被切成多个单元', () => {
    const units = extractConceptUnits(wrap(`
      <h2 id="ch4">第四章</h2>${para('甲', 600)}${para('乙', 600)}
    `), { maxChars: 900 })
    expect(units).toHaveLength(2)
    expect(units[0]?.charCount).toBeLessThanOrEqual(900)
    expect(units[1]?.charCount).toBeLessThanOrEqual(900)
  })

  test('切分点落在段落边界，不切断段落', () => {
    const units = extractConceptUnits(wrap(`
      <h2 id="ch4">第四章</h2>${para('甲', 600)}${para('乙', 600)}
    `), { maxChars: 900 })
    expect(units[0]?.text).toBe('甲'.repeat(600))
    expect(units[1]?.text).toBe('乙'.repeat(600))
  })

  test('切分出的多个单元共享同一 headingPath', () => {
    const units = extractConceptUnits(wrap(`
      <h2 id="ch4"><span class="chn">第四章</span>基础设施</h2>${para('甲', 600)}${para('乙', 600)}
    `), { maxChars: 900 })
    expect(units[0]?.headingPath).toEqual(['第四章', '基础设施'])
    expect(units[1]?.headingPath).toEqual(['第四章', '基础设施'])
  })

  test('切分出的多个单元 id 不重复', () => {
    const units = extractConceptUnits(wrap(`
      <h2 id="ch4">第四章</h2>${para('甲', 600)}${para('乙', 600)}
    `), { maxChars: 900 })
    expect(units[0]?.id).not.toBe(units[1]?.id)
  })

  test('单个段落本身超限时独占一个单元，不再硬切', () => {
    const units = extractConceptUnits(wrap(`
      <h2 id="ch4">第四章</h2>${para('甲', 1200)}
    `), { maxChars: 900 })
    expect(units).toHaveLength(1)
    expect(units[0]?.text).toBe('甲'.repeat(1200))
  })

  test('未超限的章节不切分', () => {
    const units = extractConceptUnits(wrap(`
      <h2 id="ch1">第一章</h2>${para('甲', 100)}${para('乙', 100)}
    `), { maxChars: 900 })
    expect(units).toHaveLength(1)
    expect(units[0]?.charCount).toBe(200)
  })

  test('默认上限是 900', () => {
    const units = extractConceptUnits(wrap(`
      <h2 id="ch1">第一章</h2>${para('甲', 600)}${para('乙', 600)}
    `))
    expect(units).toHaveLength(2)
  })
})
```

- [ ] **Step 2: 运行测试确认失败**

```bash
cd apps/electron && bun test src/main/lib/new-media/concept-units.test.ts
```

预期：FAIL，`expected 1 to be 2`（当前不切分）

- [ ] **Step 3: 实现切分**

在 `concept-units.ts` 中，把 `extractConceptUnits` 的签名与末尾的 `map` 改掉。

签名改为：

```typescript
export interface ExtractConceptUnitsOptions {
  /** 单单元字数上限，超过则按段落边界切分。默认 900（为小红书 1000 字上限留余量）。 */
  maxChars?: number
}

export function extractConceptUnits(source: string, options: ExtractConceptUnitsOptions = {}): ConceptUnit[] {
  const maxChars = options.maxChars ?? 900
```

把原来的 `return sections.filter(...).map(...)` 整段替换为：

```typescript
  return sections
    .filter((section) => section.blocks.length > 0)
    .flatMap((section) => splitSection(section, maxChars))
    .map((chunk, index) => ({
      id: `${chunk.anchor}-${hashText(chunk.text)}-${index}`,
      headingPath: chunk.headingPath,
      text: chunk.text,
      charCount: countChars(chunk.text),
      thesis: chunk.thesis,
      terms: chunk.terms,
      sourceAnchor: chunk.anchor,
    }))
```

并在 `extractConceptUnits` 之前加入切分函数：

```typescript
interface Section {
  headingPath: string[]
  anchor?: string
  blocks: Block[]
}

interface SectionChunk {
  headingPath: string[]
  anchor: string
  text: string
  thesis: string[]
  terms: string[]
}

/**
 * 按段落边界把超长章节切成多块。
 *
 * 单个段落本身超限时不再硬切——宁可产出一个超长单元让上层阻断，
 * 也不要在句子中间下刀，那样切出来的两半都没法用。
 */
function splitSection(section: Section, maxChars: number): SectionChunk[] {
  const anchor = section.anchor ?? 'section'
  const make = (blocks: Block[]): SectionChunk => ({
    headingPath: section.headingPath,
    anchor,
    text: blocks.map((block) => block.text).join('\n'),
    thesis: blocks.filter((block) => block.kind === 'thesis').map((block) => block.text),
    terms: [...new Set(blocks.flatMap((block) => block.strongs))],
  })

  const chunks: SectionChunk[] = []
  let buffer: Block[] = []
  let bufferChars = 0

  for (const block of section.blocks) {
    const blockChars = countChars(block.text)
    if (buffer.length > 0 && bufferChars + blockChars > maxChars) {
      chunks.push(make(buffer))
      buffer = []
      bufferChars = 0
    }
    buffer.push(block)
    bufferChars += blockChars
  }
  if (buffer.length > 0) chunks.push(make(buffer))
  return chunks
}
```

注意：Task 1 里 `Section` 是写在 `extractConceptUnits` 函数内部的局部接口，这里要把它移到模块级（与 `SectionChunk`、`splitSection` 放在一起），否则 `splitSection` 引用不到。

- [ ] **Step 4: 运行测试确认通过**

```bash
cd apps/electron && bun test src/main/lib/new-media/concept-units.test.ts
```

预期：`18 pass`

- [ ] **Step 5: 提交**

```bash
cd /Users/chaihao/.codex/worktrees/opendesign-closure/project
git add apps/electron/src/main/lib/new-media/concept-units.ts apps/electron/src/main/lib/new-media/concept-units.test.ts
git commit -m "feat(new-media): 超长章节按段落边界切分"
```

---

## Task 4: 源文件指纹

源 HTML 一旦变更，旧的组稿方案必须失效，否则会拿过期内容发布。

**Files:**
- Modify: `apps/electron/src/main/lib/new-media/concept-units.ts`
- Test: `apps/electron/src/main/lib/new-media/concept-units.test.ts`

- [ ] **Step 1: 写失败测试**

在 `concept-units.test.ts` 末尾追加：

```typescript
import { fingerprintSource } from './concept-units'

describe('fingerprintSource', () => {
  test('相同输入得到相同指纹', () => {
    expect(fingerprintSource('<p>甲</p>')).toBe(fingerprintSource('<p>甲</p>'))
  })

  test('内容不同则指纹不同', () => {
    expect(fingerprintSource('<p>甲</p>')).not.toBe(fingerprintSource('<p>乙</p>'))
  })

  test('空白差异不影响指纹', () => {
    expect(fingerprintSource('<p>甲</p>\n\n  ')).toBe(fingerprintSource('<p>甲</p>'))
  })

  test('指纹是固定长度十六进制串', () => {
    expect(fingerprintSource('<p>任意内容</p>')).toMatch(/^[0-9a-f]{16}$/)
  })
})
```

- [ ] **Step 2: 运行测试确认失败**

```bash
cd apps/electron && bun test src/main/lib/new-media/concept-units.test.ts
```

预期：FAIL，`export 'fingerprintSource' not found`

- [ ] **Step 3: 实现指纹**

在 `concept-units.ts` 顶部 import 加入 `createHash`：

```typescript
import { createHash } from 'node:crypto'
```

在文件末尾追加：

```typescript
/**
 * 源内容指纹。
 *
 * 只做去空白归一化——HTML 保存时会带出缩进和换行差异，
 * 但语义没变，不应让组稿方案失效。
 */
export function fingerprintSource(source: string): string {
  const normalized = source.replace(/\s+/g, ' ').trim()
  return createHash('sha256').update(normalized, 'utf8').digest('hex').slice(0, 16)
}
```

- [ ] **Step 4: 运行测试确认通过**

```bash
cd apps/electron && bun test src/main/lib/new-media/concept-units.test.ts
```

预期：`22 pass`

- [ ] **Step 5: 提交**

```bash
cd /Users/chaihao/.codex/worktrees/opendesign-closure/project
git add apps/electron/src/main/lib/new-media/concept-units.ts apps/electron/src/main/lib/new-media/concept-units.test.ts
git commit -m "feat(new-media): 源内容指纹，用于让组稿方案随源文件失效"
```

---

## Task 5: 空输入与异常输入

提取器会被真实文件喂，也会被误选的文件喂。必须明确失败，不能静默产出空系列。

**Files:**
- Modify: `apps/electron/src/main/lib/new-media/concept-units.ts`
- Test: `apps/electron/src/main/lib/new-media/concept-units.test.ts`

- [ ] **Step 1: 写失败测试**

在 `concept-units.test.ts` 末尾追加：

```typescript
describe('extractConceptUnits 异常输入', () => {
  test('空字符串报错而不是返回空数组', () => {
    expect(() => extractConceptUnits('')).toThrow('未找到可提取的正文结构')
  })

  test('只有空白报错', () => {
    expect(() => extractConceptUnits('   \n\t  ')).toThrow('未找到可提取的正文结构')
  })

  test('只有 script/style 报错', () => {
    expect(() => extractConceptUnits('<html><body><script>alert(1)</script></body></html>'))
      .toThrow('未找到可提取的正文结构')
  })

  test('只有 nav 报错', () => {
    expect(() => extractConceptUnits('<html><body><nav class="toc"><ol><li>目录</li></ol></nav></body></html>'))
      .toThrow('未找到可提取的正文结构')
  })

  test('正常内容不报错', () => {
    expect(() => extractConceptUnits('<html><body><p>正文</p></body></html>')).not.toThrow()
  })
})
```

- [ ] **Step 2: 运行测试确认失败**

```bash
cd apps/electron && bun test src/main/lib/new-media/concept-units.test.ts
```

预期：FAIL，`Received function did not throw`

- [ ] **Step 3: 加守卫**

在 `extractConceptUnits` 里，`return sections` 之前插入：

```typescript
  const units = sections
    .filter((section) => section.blocks.length > 0)
    .flatMap((section) => splitSection(section, maxChars))
  if (units.length === 0) {
    throw new Error('未找到可提取的正文结构：文件可能是空页、纯脚本页，或正文由前端动态渲染')
  }
  return units.map((chunk, index) => ({ ... }))
```

即把原来的 `return sections.filter(...).flatMap(...).map(...)` 改成先赋给 `units` 再判断。

- [ ] **Step 4: 运行测试确认通过**

```bash
cd apps/electron && bun test src/main/lib/new-media/concept-units.test.ts
```

预期：`27 pass`

- [ ] **Step 5: 提交**

```bash
cd /Users/chaihao/.codex/worktrees/opendesign-closure/project
git add apps/electron/src/main/lib/new-media/concept-units.ts apps/electron/src/main/lib/new-media/concept-units.test.ts
git commit -m "feat(new-media): 空输入明确失败，不静默产出空系列"
```

---

## Task 6: 真文件验证

用真实文件跑一遍，确认提取结果符合预期。这一步不是自动化测试——真实文件在用户 iCloud 目录里，不能进仓库。

**Files:**
- 无新增（只跑，不改）

- [ ] **Step 1: 写临时脚本**

创建 `/tmp/check-units.ts`（**不要**放进仓库）：

```typescript
import { readFileSync } from 'node:fs'
import { extractConceptUnits, fingerprintSource } from '/Users/chaihao/.codex/worktrees/opendesign-closure/project/apps/electron/src/main/lib/new-media/concept-units'

const path = '/Users/chaihao/Library/Mobile Documents/iCloud~md~obsidian/Documents/andrewchay/电池经济学-全文与创业推演.html'
const source = readFileSync(path, 'utf8')
const units = extractConceptUnits(source)

console.log('指纹:', fingerprintSource(source))
console.log('单元数:', units.length)
console.log('总字数:', units.reduce((sum, unit) => sum + unit.charCount, 0))
console.log('超长单元:', units.filter((unit) => unit.charCount > 1000).length)
console.log('')
for (const unit of units) {
  console.log(`${String(unit.charCount).padStart(5)}  ${unit.headingPath.join(' / ') || '(无标题)'}`)
  console.log(`       thesis=${unit.thesis.length} terms=${unit.terms.length} id=${unit.id}`)
}
```

- [ ] **Step 2: 运行并检查输出**

```bash
cd /Users/chaihao/.codex/worktrees/opendesign-closure/project/apps/electron && bun run /tmp/check-units.ts
```

预期输出（篇数以实际为准，以下是判断依据）：

- 单元数 **13 左右**（11,852 字 ÷ 900 ≈ 13.2）
- 总字数 **接近 11,852**（允许因丢弃 nav/header 而略少）
- **超长单元数 = 0**（若有，说明有单段超 900 字，需人工判断是否可接受）
- 第四章、第五章、第八章各出现两次（被切分）

**如果总字数与 11,852 差距超过 500**：说明有内容被误丢，检查 `flatten` 的容器穿透逻辑。

**如果单元数少于 10**：说明切分没生效，检查 `maxChars` 默认值。

- [ ] **Step 3: 清理临时脚本**

```bash
rm /tmp/check-units.ts
```

- [ ] **Step 4: 记录实际结果**

把实际输出贴进 `docs/superpowers/specs/2026-11-29-html-to-xhs-series-design.md` 的「预期产出」段落下方，作为实测记录。如果实际篇数与 spec 里的 13 有出入，同步修正 spec。

- [ ] **Step 5: 提交**

```bash
cd /Users/chaihao/.codex/worktrees/opendesign-closure/project
git add docs/superpowers/specs/2026-11-29-html-to-xhs-series-design.md
git commit -m "docs(new-media): 记录电池经济学的实际提取结果"
```

---

## 完成标准

全部 6 个任务完成后，应满足：

- [ ] `cd apps/electron && bun test src/main/lib/new-media/concept-units.test.ts` 全绿（27 个用例）
- [ ] 真文件跑出 13 个左右单元，总字数接近 11,852
- [ ] 无超长单元（>1000 字）
- [ ] `bun run typecheck` 通过（shared 类型改动不破坏现有引用）

验证 typecheck：

```bash
cd /Users/chaihao/.codex/worktrees/opendesign-closure/project && bun run typecheck
```

---

## 后续计划（不在本计划范围）

| 计划 | 内容 |
|---|---|
| HTML → 小红书系列（二） | 组稿服务：`SeriesPlan`、AI 编排、确认门、产出 N 个 draft |
| 小红书多账号 | `accountId` 贯穿、partition 隔离、存量迁移 |
| Computer Use 上传封面 | 受控动作接入文件选择器 |
