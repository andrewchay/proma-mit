# 系列方案工作台视图 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在工作台里能看系列方案的大纲（每篇标题、切口、字数、引用了哪几节），并能确认方案。

**Architecture:** 服务层 (`series-plan.ts`) 已经完整，缺的是 IPC 通道和 UI。三步：加通道常量 → 加 handler + preload → 加视图组件。只读，不提供编辑。

**Tech Stack:** TypeScript、Electron IPC、React、Jotai

**范围说明：** 本计划只做只读视图 + 确认。编辑编排（拖拽调整、改标题）不在范围内——那需要把编排逻辑从 AI 独占变成人机共存，是独立的一次改造。

---

## 文件结构

| 文件 | 改动 |
|---|---|
| `packages/shared/src/types/work-module.ts` | 加两个 IPC 通道常量（修改） |
| `apps/electron/src/main/lib/new-media/new-media-ipc-handlers.ts` | 加两个 handler（修改） |
| `apps/electron/src/preload/index.ts` | 加 preload 方法（修改） |
| `apps/electron/src/renderer/components/new-media/SeriesPlanPanel.tsx` | 新建视图组件 |
| `apps/electron/src/renderer/components/new-media/NewMediaModuleView.tsx` | 加 tab 与数据加载（修改） |

**已确认的代码事实**（实施时不要重新假设）：

- `series-plan.ts` 已导出：`listSeriesPlans()`、`getSeriesPlan(id)`、`confirmSeriesPlan(id)`、`isSeriesPlanStale(plan, fingerprint)`
- `SeriesPlan` 类型：`{ id, sourceFingerprint, units, notes, status, createdAt, confirmedAt? }`
- `NoteOutline` 类型：`{ order, title, hook, unitIds, angle }`
- `ConceptUnit` 类型：`{ id, headingPath, text, charCount, thesis, terms, sourceAnchor }`
- IPC 通道常量在 `packages/shared/src/types/work-module.ts` 的 `NEW_MEDIA_IPC_CHANNELS` 里，小红书相关的现有条目形如 `LIST_XHS_HANDOFFS: 'new-media:list-xhs-handoffs'`
- handler 注册模式见 `new-media-ipc-handlers.ts` 的 `handle(...)` 调用
- 测试命令必须从仓库根目录跑

---

## Task 1: IPC 通道与服务层对接

**Files:**
- Modify: `packages/shared/src/types/work-module.ts`
- Modify: `apps/electron/src/main/lib/new-media/new-media-ipc-handlers.ts`
- Test: `apps/electron/src/main/lib/new-media/new-media-ipc-handlers.test.ts`

- [ ] **Step 1: 加通道常量**

在 `packages/shared/src/types/work-module.ts` 的 `NEW_MEDIA_IPC_CHANNELS` 对象里，找到 `LIST_XHS_HANDOFFS: 'new-media:list-xhs-handoffs',`，在它**之后**插入：

```typescript
  LIST_SERIES_PLANS: 'new-media:list-series-plans',
  CONFIRM_SERIES_PLAN: 'new-media:confirm-series-plan',
```

- [ ] **Step 2: 写失败测试**

在 `new-media-ipc-handlers.test.ts` 末尾追加：

```typescript
describe('系列方案 IPC', () => {
  test('列出方案时返回空数组而不是报错', async () => {
    // 清一次库，避免其他用例残留的 series-plan 记录污染断言。
    const { clearNewMediaRecordsForTests } = await import('./new-media-sqlite-store')
    await clearNewMediaRecordsForTests()
    await seedXhsAccount()
    expect(await invoke(NEW_MEDIA_IPC_CHANNELS.LIST_SERIES_PLANS)).toEqual([])
  })

  test('确认不存在的方案报错', async () => {
    await expect(invoke(NEW_MEDIA_IPC_CHANNELS.CONFIRM_SERIES_PLAN, 'not-exist')).rejects.toThrow('方案不存在')
  })

  test('确认后状态变为 confirmed', async () => {
    const { createSeriesPlan } = await import('./series-plan')
    const plan = await createSeriesPlan({
      sourceFingerprint: 'fp-ipc',
      units: [{
        id: 'u1', headingPath: ['第一章'], text: '正文', charCount: 2,
        thesis: [], terms: [], sourceAnchor: 'u1',
      }],
      notes: [{ order: 1, title: '标题', hook: '钩子', unitIds: ['u1'], angle: '切口' }],
    })
    const confirmed = await invoke(NEW_MEDIA_IPC_CHANNELS.CONFIRM_SERIES_PLAN, plan.id) as { status: string }
    expect(confirmed.status).toBe('confirmed')
  })
})
```

- [ ] **Step 3: 运行测试确认失败**

```bash
cd /Users/chaihao/.codex/worktrees/opendesign-closure/project
bun test apps/electron/src/main/lib/new-media/new-media-ipc-handlers.test.ts
```

预期：FAIL，`handlers.get(...)` 返回 undefined

- [ ] **Step 4: 加 handler**

在 `new-media-ipc-handlers.ts` 里，找到 `LIST_XHS_HANDOFFS` 的 handler，在它**之后**插入：

```typescript
  handle(NEW_MEDIA_IPC_CHANNELS.LIST_SERIES_PLANS, async () => (await import('./series-plan')).listSeriesPlans())
  handle(NEW_MEDIA_IPC_CHANNELS.CONFIRM_SERIES_PLAN, async (_: unknown, planId: unknown) => {
    const id = (await nmValidation()).requireId(planId, 'planId')
    return (await import('./series-plan')).confirmSeriesPlan(id)
  })
```

- [ ] **Step 5: 运行测试确认通过**

```bash
cd /Users/chaihao/.codex/worktrees/opendesign-closure/project
bun test apps/electron/src/main/lib/new-media/new-media-ipc-handlers.test.ts
```

预期：全绿

- [ ] **Step 6: 提交**

```bash
cd /Users/chaihao/.codex/worktrees/opendesign-closure/project
git add packages/shared/src/types/work-module.ts apps/electron/src/main/lib/new-media/new-media-ipc-handlers.ts apps/electron/src/main/lib/new-media/new-media-ipc-handlers.test.ts
git commit -m "feat(new-media): 系列方案的列出与确认 IPC"
```

---

## Task 2: Preload 桥接

**Files:**
- Modify: `apps/electron/src/preload/index.ts`

- [ ] **Step 1: 加类型声明**

在 `preload/index.ts` 的 `newMedia` 类型声明块里，找到 `xiaohongshuHandoff:` 之前，插入：

```typescript
      seriesPlan: {
        list: () => Promise<import('@gravitas/shared').SeriesPlan[]>
        confirm: (planId: string) => Promise<import('@gravitas/shared').SeriesPlan>
      }
```

- [ ] **Step 2: 加实现**

在同一文件的 `newMedia` 实现块里（搜 `xiaohongshuHandoff: {`），在它之前插入：

```typescript
      seriesPlan: {
        list: () => ipcRenderer.invoke('new-media:list-series-plans') as Promise<import('@gravitas/shared').SeriesPlan[]>,
        confirm: (planId: string) => ipcRenderer.invoke('new-media:confirm-series-plan', planId) as Promise<import('@gravitas/shared').SeriesPlan>,
      },
```

- [ ] **Step 3: 类型检查**

```bash
cd /Users/chaihao/.codex/worktrees/opendesign-closure/project/apps/electron && bun run typecheck
```

预期：通过

- [ ] **Step 4: 提交**

```bash
cd /Users/chaihao/.codex/worktrees/opendesign-closure/project
git add apps/electron/src/preload/index.ts
git commit -m "feat(new-media): preload 暴露系列方案接口"
```

---

## Task 3: 系列方案视图组件

**Files:**
- Create: `apps/electron/src/renderer/components/new-media/SeriesPlanPanel.tsx`

- [ ] **Step 1: 写组件**

创建 `apps/electron/src/renderer/components/new-media/SeriesPlanPanel.tsx`：

```tsx
import * as React from 'react'
import { CheckCircle2, ChevronDown, ChevronRight } from 'lucide-react'
import type { ConceptUnit, NoteOutline, SeriesPlan } from '@gravitas/shared'

const STATUS_LABEL: Record<SeriesPlan['status'], string> = {
  proposed: '待确认',
  confirmed: '已确认',
}

interface Props {
  plans: SeriesPlan[]
  onConfirm: (planId: string) => Promise<void>
}

/** 单篇大纲：标题、切口、字数、引用了哪几节。 */
function NoteRow({ note, units }: { note: NoteOutline; units: ConceptUnit[] }): React.ReactElement {
  const [expanded, setExpanded] = React.useState(false)
  const byId = React.useMemo(() => new Map(units.map((unit) => [unit.id, unit])), [units])
  const cited = note.unitIds.map((unitId) => byId.get(unitId)).filter((unit): unit is ConceptUnit => Boolean(unit))
  const chars = cited.reduce((sum, unit) => sum + unit.charCount, 0)

  return (
    <div className="rounded-xl bg-muted/45 p-3">
      <button
        type="button"
        onClick={() => setExpanded((value) => !value)}
        className="flex w-full items-start justify-between gap-3 text-left"
      >
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            <span className="text-xs text-foreground/45">第 {note.order} 篇</span>
            <strong className="text-sm">{note.title}</strong>
          </div>
          <p className="mt-1 pl-6 text-xs text-foreground/55">{note.angle}</p>
        </div>
        <span className="shrink-0 text-xs text-foreground/45">{chars} 字 · {cited.length} 节</span>
      </button>
      {expanded && (
        <div className="mt-2 space-y-1.5 border-t border-border/40 pt-2 pl-6">
          {cited.length === 0 ? (
            <p className="text-xs text-destructive">引用的单元已不存在，请回 Agent 重新组稿</p>
          ) : cited.map((unit) => (
            <div key={unit.id}>
              <div className="text-xs text-foreground/45">{unit.headingPath.join(' / ') || '(无标题)'} · {unit.charCount} 字</div>
              <p className="mt-0.5 line-clamp-2 text-xs text-foreground/65">{unit.text.slice(0, 120)}</p>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

export function SeriesPlanPanel({ plans, onConfirm }: Props): React.ReactElement {
  const [busy, setBusy] = React.useState('')

  if (plans.length === 0) {
    return (
      <div className="mx-auto max-w-5xl">
        <section className="rounded-2xl bg-background p-4 shadow-sm">
          <h2 className="font-medium">系列方案</h2>
          <p className="mt-2 text-sm text-foreground/60">
            还没有方案。在 Agent 会话里让它读一篇长文 HTML 并编排成系列，方案会出现在这里等待确认。
          </p>
        </section>
      </div>
    )
  }

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      {plans.map((plan) => {
        const totalChars = plan.notes.reduce((sum, note) => {
          const byId = new Map(plan.units.map((unit) => [unit.id, unit]))
          return sum + note.unitIds.reduce((inner, unitId) => inner + (byId.get(unitId)?.charCount ?? 0), 0)
        }, 0)
        return (
          <section key={plan.id} className="rounded-2xl bg-background p-4 shadow-sm">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="font-medium">
                  {plan.notes.length} 篇 · 共 {totalChars} 字
                </h2>
                <p className="mt-1 text-xs text-foreground/45">
                  {new Date(plan.createdAt).toLocaleString('zh-CN')}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <span className={plan.status === 'confirmed'
                  ? 'rounded-full bg-emerald-500/10 px-2 py-1 text-xs text-emerald-700 dark:text-emerald-300'
                  : 'rounded-full bg-amber-500/10 px-2 py-1 text-xs text-amber-700 dark:text-amber-300'}>
                  {STATUS_LABEL[plan.status]}
                </span>
                {plan.status === 'proposed' && (
                  <button
                    type="button"
                    disabled={busy === plan.id}
                    onClick={async () => {
                      setBusy(plan.id)
                      try { await onConfirm(plan.id) } finally { setBusy('') }
                    }}
                    className="inline-flex items-center gap-1 rounded-lg bg-primary px-3 py-1.5 text-xs text-primary-foreground disabled:opacity-50"
                  >
                    <CheckCircle2 size={13} />{busy === plan.id ? '确认中…' : '确认编排'}
                  </button>
                )}
              </div>
            </div>
            <div className="mt-3 space-y-2">
              {plan.notes.map((note) => <NoteRow key={`${plan.id}:${note.order}`} note={note} units={plan.units} />)}
            </div>
          </section>
        )
      })}
    </div>
  )
}
```

- [ ] **Step 2: 类型检查**

```bash
cd /Users/chaihao/.codex/worktrees/opendesign-closure/project/apps/electron && bun run typecheck
```

- [ ] **Step 3: 提交**

```bash
cd /Users/chaihao/.codex/worktrees/opendesign-closure/project
git add apps/electron/src/renderer/components/new-media/SeriesPlanPanel.tsx
git commit -m "feat(new-media): 系列方案视图，展开可看引用的章节"
```

---

## Task 4: 接入工作台

**Files:**
- Modify: `apps/electron/src/renderer/components/new-media/NewMediaModuleView.tsx`

- [ ] **Step 1: 加 tab 类型**

找到 `type SubView = ...`，把 `'series'` 加进去：

```typescript
type SubView = 'accounts' | 'content' | 'series' | 'community' | 'listening' | 'import' | 'insights' | 'outbound' | 'publish' | 'automation'
```

- [ ] **Step 2: 加 tab 按钮**

找到 tab 数组（`[['accounts', '账号', UserRound], ...]`），在 `['content', '内容与排程', FileText]` 之后插入：

```typescript
['series', '系列方案', Layers],
```

并在文件顶部的 lucide-react import 里加 `Layers`。

- [ ] **Step 3: 加载数据**

在 `refresh` 的 `Promise.all` 数组末尾加一项，并在解构里加 `nextSeriesPlans`：

```typescript
        window.electronAPI.paa.newMedia.seriesPlan.list(),
```

然后在 `setAccounts(nextAccounts)` 之后加：

```typescript
      setSeriesPlans(nextSeriesPlans)
```

在 state 声明区加：

```typescript
  const [seriesPlans, setSeriesPlans] = React.useState<SeriesPlan[]>([])
```

并在顶部 import 里加 `SeriesPlan` 类型。

- [ ] **Step 4: 渲染视图**

在 subView 三元链里，`subView === 'content' ? (` 之前插入分支：

```tsx
subView === 'series' ? <SeriesPlanPanel plans={seriesPlans} onConfirm={async (planId) => { await window.electronAPI.paa.newMedia.seriesPlan.confirm(planId); await refresh() }} /> :
```

并在顶部 import `SeriesPlanPanel`。

- [ ] **Step 5: 类型检查**

```bash
cd /Users/chaihao/.codex/worktrees/opendesign-closure/project/apps/electron && bun run typecheck
```

- [ ] **Step 6: 跑现有测试确认没破坏**

```bash
cd /Users/chaihao/.codex/worktrees/opendesign-closure/project
bun test apps/electron/src/main/lib/new-media/ apps/electron/src/renderer/components/new-media/NewMediaDirector.browser.test.ts
```

注意：浏览器测试的夹具缺 `seriesPlan` 字段，会失败。需要给夹具补：

```javascript
seriesPlan:{list:async()=>[],confirm:async()=>{}},
```

- [ ] **Step 7: 提交**

```bash
cd /Users/chaihao/.codex/worktrees/opendesign-closure/project
git add -A
git commit -m "feat(new-media): 工作台加系列方案页"
```

---

## 完成标准

- [ ] 工作台出现「系列方案」tab，无方案时显示引导文案
- [ ] 有方案时能展开看每篇引用了哪些章节
- [ ] 点「确认编排」后状态变为已确认
- [ ] `bun run typecheck` 通过
- [ ] 主进程测试与浏览器测试全绿

验证：

```bash
cd /Users/chaihao/.codex/worktrees/opendesign-closure/project
bun test apps/electron/src/main/lib/new-media/ && bun test apps/electron/src/renderer/components/new-media/NewMediaDirector.browser.test.ts
cd apps/electron && bun run typecheck
```

---

## 明确不做的事

- **不能编辑编排**。改「哪节分到哪篇」要回 Agent 重新提方案。理由：编排逻辑目前是 AI 独占的，让人工介入需要重算字数校验、冲突检测、单元归属，是独立一次改造。
- **不能删方案**。暂时没有这个需求，加了就要处理「删了之后草稿怎么办」。
- **没有 diff 视图**。看不出两次方案的差异。

---

## 后续

| 计划 | 内容 |
|---|---|
| Computer Use 上传封面 | 受控动作接入文件选择器 |
| 可编辑编排 | 拖拽调整、标题编辑、合并拆分 |
