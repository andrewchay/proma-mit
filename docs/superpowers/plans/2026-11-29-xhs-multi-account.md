# 小红书多账号 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让小红书发布交接能绑定到具体账号，每个账号有独立的登录态（partition），互不顶号。

**Architecture:** `accountId` 存在 `XiaohongshuHandoff` 上，浏览器窗口按账号索引。调用方（IPC / 工具 / 工作台）都不传账号——打开创作窗口时从 handoff 读，漏传不可能发生。

**Tech Stack:** TypeScript、Electron `BrowserWindow` + `session` partition、Bun test

**范围说明：** 本计划只覆盖 spec 的子项目二。子项目三（Computer Use 上传封面）独立成计划。

---

## 文件结构

| 文件 | 改动 |
|---|---|
| `packages/shared/src/types/work-module.ts` | `XiaohongshuHandoff` 加 `accountId`（修改） |
| `apps/electron/src/main/lib/new-media/xiaohongshu-handoff.ts` | `prepareXiaohongshuHandoff` 接受 `accountId`；迁移旧记录（修改） |
| `apps/electron/src/main/lib/new-media/xiaohongshu-draft-browser.ts` | 单例 → `Map<accountId, ...>`；partition 按账号拼（修改） |
| `apps/electron/src/main/lib/new-media/new-media-ipc-handlers.ts` | `prepare` 传 `accountId`（修改） |
| `apps/electron/src/main/lib/new-media/xiaohongshu-handoff.test.ts` | 补多账号用例（修改） |

**已确认的代码事实**（实施时不要重新假设）：

- `xiaohongshu-draft-browser.ts:6` 是 `let active: { handoffId: string; window: BrowserWindow } | undefined`
- `xiaohongshu-draft-browser.ts:33` 是 `partition: 'persist:gravitas-xiaohongshu-creator'`
- `assertActive(handoffId)` 是内部函数，四处调用
- `prepareXiaohongshuHandoff(draftId, expectedDesignAssetId?)` 有两个调用方：IPC handler 与 `package-smoke.ts`
- 测试命令：`cd apps/electron && bun test src/main/lib/new-media/xiaohongshu-handoff.test.ts`
- 现有测试已配好临时目录隔离（`PROMA_TEST_CONFIG_DIR`），直接复用

---

## Task 1: 类型与迁移

**Files:**
- Modify: `packages/shared/src/types/work-module.ts`
- Modify: `apps/electron/src/main/lib/new-media/xiaohongshu-handoff.ts`
- Test: `apps/electron/src/main/lib/new-media/xiaohongshu-handoff.test.ts`

- [ ] **Step 1: 加类型字段**

在 `packages/shared/src/types/work-module.ts` 的 `XiaohongshuHandoff` 接口里，`draftId: string` 之后插入：

```typescript
  /**
   * 绑定的新媒体账号 id。
   *
   * 历史记录（多账号改造之前创建）没有这个字段，读取时统一回填
   * `LEGACY_XHS_ACCOUNT_ID`，并在 UI 显示为「默认账号（历史）」。
   * 不猜测归属——猜错会导致两个号互相顶号，比留空更危险。
   */
  accountId: string
```

- [ ] **Step 2: 定义哨兵常量并回填**

在 `xiaohongshu-handoff.ts` 顶部（`const DRAFT_KIND` 附近）加：

```typescript
/**
 * 历史记录的账号哨兵值。
 *
 * 多账号改造之前的 handoff 没有 accountId。给它们一个固定的哨兵值，
 * 让它们继续用旧的共享 partition——这样旧交接仍然能打开，
 * 而新建的交接走账号隔离。用户可以在 UI 里把历史记录重新绑定到具体账号。
 */
export const LEGACY_XHS_ACCOUNT_ID = 'legacy-default'
```

在 `requireHandoff` 里回填：

```typescript
async function requireHandoff(handoffId: string): Promise<XiaohongshuHandoff> {
  const value = await getNewMediaRecord<XiaohongshuHandoff>(HANDOFF_KIND, handoffId)
  if (!value) throw new Error('小红书发布交接不存在')
  // 历史记录没有 accountId，统一回填哨兵值。
  return { ...value, accountId: value.accountId ?? LEGACY_XHS_ACCOUNT_ID }
}
```

- [ ] **Step 3: 写失败测试**

在 `xiaohongshu-handoff.test.ts` 末尾追加：

```typescript
describe('多账号绑定', () => {
  test('新建交接必须指定账号', async () => {
    const brand = await createDirectorBrand('测试品牌', '测试简报')
    const plan = await createDirectorPlan(brand.id, 'xiaohongshu', '测试方案')
    await confirmDirectorPlan(plan.id)
    const draft = await createDirectorXiaohongshuDraft({ planId: plan.id, title: '标题', body: '正文', hashtags: [] })
    const handoff = await prepareXiaohongshuHandoff(draft.id, undefined, 'account-a')
    expect(handoff.accountId).toBe('account-a')
  })

  test('账号 id 为空时报错', async () => {
    const brand = await createDirectorBrand('测试品牌', '测试简报')
    const plan = await createDirectorPlan(brand.id, 'xiaohongshu', '测试方案')
    await confirmDirectorPlan(plan.id)
    const draft = await createDirectorXiaohongshuDraft({ planId: plan.id, title: '标题', body: '正文', hashtags: [] })
    await expect(prepareXiaohongshuHandoff(draft.id, undefined, '  ')).rejects.toThrow('账号')
  })

  test('历史记录读取时回填哨兵值', async () => {
    const brand = await createDirectorBrand('测试品牌', '测试简报')
    const plan = await createDirectorPlan(brand.id, 'xiaohongshu', '测试方案')
    await confirmDirectorPlan(plan.id)
    const draft = await createDirectorXiaohongshuDraft({ planId: plan.id, title: '标题', body: '正文', hashtags: [] })
    const handoff = await prepareXiaohongshuHandoff(draft.id, undefined, 'account-a')
    // 模拟历史记录：直接写一条没有 accountId 的。
    const { putNewMediaRecord } = await import('./new-media-sqlite-store')
    const legacy = { ...handoff, accountId: undefined }
    await putNewMediaRecord('xiaohongshu-handoff', legacy)
    const { getPreparedXiaohongshuHandoff } = await import('./xiaohongshu-handoff')
    const loaded = await getPreparedXiaohongshuHandoff(draft.id)
    expect(loaded.accountId).toBe('legacy-default')
  })
})
```

- [ ] **Step 4: 运行测试确认失败**

```bash
cd apps/electron && bun test src/main/lib/new-media/xiaohongshu-handoff.test.ts
```

预期：FAIL，`handoff.accountId` 是 `undefined` 或签名不匹配

- [ ] **Step 5: 实现**

把 `prepareXiaohongshuHandoff` 的签名改成：

```typescript
export async function prepareXiaohongshuHandoff(draftId: string, expectedDesignAssetId?: string | null, accountId?: string): Promise<XiaohongshuHandoff> {
  return withDirectorDraftLock(draftId, () => prepareXiaohongshuHandoffLocked(draftId, expectedDesignAssetId, accountId))
}

async function prepareXiaohongshuHandoffLocked(draftId: string, expectedDesignAssetId?: string | null, accountId?: string): Promise<XiaohongshuHandoff> {
```

在函数体开头（`const draft = await requireDraft(draftId)` 之前）加校验：

```typescript
  const trimmedAccountId = (accountId ?? '').trim()
  if (!trimmedAccountId) throw new Error('必须指定发布账号')
```

在构造 `handoff` 对象时加 `accountId: trimmedAccountId`。

**注意**：`accountId` 参数是可选的（`accountId?: string`），这样现有调用方不会立刻编译失败。但运行时必须传——第一个测试会验证。这比改成必填更好，因为 `package-smoke.ts` 那类测试代码可以在 Task 3 统一更新。

- [ ] **Step 6: 运行测试确认通过**

```bash
cd apps/electron && bun test src/main/lib/new-media/xiaohongshu-handoff.test.ts
```

- [ ] **Step 7: 提交**

```bash
cd /Users/chaihao/.codex/worktrees/opendesign-closure/project
git add -A && git commit -m "feat(new-media): 小红书交接绑定账号，历史记录回填哨兵值"
```

---

## Task 2: 浏览器窗口按账号隔离

这是多账号的核心：不同账号用不同 partition，且能同时打开多个创作窗口。

**Files:**
- Modify: `apps/electron/src/main/lib/new-media/xiaohongshu-draft-browser.ts`
- Test: `apps/electron/src/main/lib/new-media/xiaohongshu-draft-browser.test.ts`（新建）

- [ ] **Step 1: 抽出可测的纯函数**

窗口管理本身依赖 Electron，但 partition 拼装和窗口查找是纯逻辑。先写测试。

创建 `apps/electron/src/main/lib/new-media/xiaohongshu-draft-browser.test.ts`：

```typescript
/**
 * 多账号窗口隔离的纯逻辑。
 *
 * 不测 BrowserWindow 本身（那需要 Electron 运行时），
 * 只测 partition 拼装与账号路由——串号正是从这两处漏的。
 */
import { describe, expect, test } from 'bun:test'
import { describePartition, resolveHandoffWindow } from './xiaohongshu-draft-browser'

describe('describePartition', () => {
  test('不同账号得到不同 partition', () => {
    expect(describePartition('account-a')).not.toBe(describePartition('account-b'))
  })

  test('partition 带账号标识，便于调试时辨认', () => {
    expect(describePartition('account-a')).toContain('account-a')
  })

  test('历史哨兵值用旧的共享 partition，保证旧交接还能打开', () => {
    expect(describePartition('legacy-default')).toBe('persist:gravitas-xiaohongshu-creator')
  })

  test('普通账号带前缀', () => {
    expect(describePartition('account-a')).toBe('persist:gravitas-xiaohongshu-creator-account-a')
  })

  test('空账号抛错，不静默退化成共享 partition', () => {
    expect(() => describePartition('  ')).toThrow('账号')
  })
})

describe('resolveHandoffWindow', () => {
  test('找不到该 handoff 的窗口时返回 undefined', () => {
    expect(resolveHandoffWindow(new Map(), 'handoff-x')).toBeUndefined()
  })

  test('按 handoffId 找到对应窗口', () => {
    const windows = new Map([['account-a', { handoffId: 'handoff-1', window: {} as never }]])
    expect(resolveHandoffWindow(windows, 'handoff-1')?.handoffId).toBe('handoff-1')
  })

  test('不同账号的窗口互不干扰', () => {
    const windows = new Map([
      ['account-a', { handoffId: 'handoff-1', window: {} as never }],
      ['account-b', { handoffId: 'handoff-2', window: {} as never }],
    ])
    expect(resolveHandoffWindow(windows, 'handoff-1')?.handoffId).toBe('handoff-1')
    expect(resolveHandoffWindow(windows, 'handoff-2')?.handoffId).toBe('handoff-2')
  })
})
```

- [ ] **Step 2: 运行测试确认失败**

```bash
cd apps/electron && bun test src/main/lib/new-media/xiaohongshu-draft-browser.test.ts
```

预期：FAIL，`Cannot find module` 或导出不存在

- [ ] **Step 3: 实现**

把 `xiaohongshu-draft-browser.ts` 开头的 `active` 单例改成：

```typescript
/** 每个账号一个创作窗口；不同账号的登录态互不影响。 */
interface ActiveDraftWindow {
  handoffId: string
  window: BrowserWindow
}

const activeByAccount = new Map<string, ActiveDraftWindow>()

/**
 * 账号对应的 Electron session partition。
 *
 * 历史记录（哨兵值）继续用旧的共享 partition——它们创建时还没有账号概念，
 * 换 partition 会让用户丢失登录态。新建的交接按账号隔离。
 */
export function describePartition(accountId: string): string {
  const trimmed = accountId.trim()
  if (!trimmed) throw new Error('账号标识不能为空')
  if (trimmed === LEGACY_XHS_ACCOUNT_ID) return 'persist:gravitas-xiaohongshu-creator'
  return `persist:gravitas-xiaohongshu-creator-${trimmed}`
}

/** 按 handoffId 找窗口。找不到返回 undefined。 */
export function resolveHandoffWindow(
  windows: ReadonlyMap<string, ActiveDraftWindow>,
  handoffId: string,
): ActiveDraftWindow | undefined {
  for (const entry of windows.values()) {
    if (entry.handoffId === handoffId) return entry
  }
  return undefined
}

function assertActive(handoffId: string): BrowserWindow {
  const entry = resolveHandoffWindow(activeByAccount, handoffId)
  if (!entry || entry.window.isDestroyed()) throw new Error('请先打开这篇草稿的小红书创作页。')
  return entry.window
}
```

`openXiaohongshuDraftBrowser` 改成：

```typescript
export async function openXiaohongshuDraftBrowser(handoffId: string): Promise<void> {
  const draft = await getXiaohongshuBrowserDraft(handoffId)
  // 账号从交接里读，不由调用方传——漏传一处就会串号。
  const { accountId } = await requireHandoffAccountId(handoffId)
  const existing = activeByAccount.get(accountId)
  if (existing && !existing.window.isDestroyed()) {
    if (existing.handoffId !== handoffId) {
      throw new Error(`账号 ${accountId} 的创作窗口正在处理另一篇草稿，请先完成并关闭。`)
    }
    existing.window.show()
    return
  }
  const window = new BrowserWindow({
    width: 1200,
    height: 820,
    title: `小红书官方创作平台 · ${accountId}`,
    autoHideMenuBar: true,
    webPreferences: {
      partition: describePartition(accountId),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  activeByAccount.set(accountId, { handoffId, window })
  window.on('closed', () => {
    if (activeByAccount.get(accountId)?.window === window) activeByAccount.delete(accountId)
  })
  // ...其余监听逻辑不变
}
```

`requireHandoffAccountId` 从 `xiaohongshu-handoff` 导出（Task 1 的 `requireHandoff` 已经是内部的，这里加一个只返回账号的轻量导出）：

```typescript
/** 读取交接绑定的账号 id；历史记录回填哨兵值。 */
export async function requireHandoffAccountId(handoffId: string): Promise<{ accountId: string }> {
  const handoff = await requireHandoff(handoffId)
  return { accountId: handoff.accountId }
}
```

- [ ] **Step 4: 运行测试确认通过**

```bash
cd apps/electron && bun test src/main/lib/new-media/xiaohongshu-draft-browser.test.ts
```

预期：`8 pass`

- [ ] **Step 5: 提交**

```bash
cd /Users/chaihao/.codex/worktrees/opendesign-closure/project
git add -A && git commit -m "feat(new-media): 创作窗口按账号隔离，不同号可同时打开"
```

---

## Task 3: 更新调用方与 IPC

**Files:**
- Modify: `apps/electron/src/main/lib/new-media/new-media-ipc-handlers.ts`
- Modify: `apps/electron/src/main/lib/package-smoke.ts`
- Modify: `apps/electron/src/preload/index.ts`（签名）
- Modify: `packages/shared/src/types/work-module.ts`（IPC 通道参数类型，如有）

- [ ] **Step 1: 改 IPC handler**

`new-media-ipc-handlers.ts:450` 附近，`PREPARE_XHS_HANDOFF` 的 handler 改成接受 `accountId`：

```typescript
  handle(NEW_MEDIA_IPC_CHANNELS.PREPARE_XHS_HANDOFF, async (_: unknown, draftId: unknown, expected: unknown, accountId: unknown) => {
    const v = await nmValidation()
    const resolvedExpected = expected === undefined || expected === null ? undefined : v.requireId(expected, 'expectedDesignAssetId')
    return (await import('./xiaohongshu-handoff')).prepareXiaohongshuHandoff(
      v.requireId(draftId, 'draftId'),
      resolvedExpected,
      v.requireId(accountId, 'accountId'),
    )
  })
```

- [ ] **Step 2: 改 preload 签名**

`preload/index.ts` 里 `xiaohongshuHandoff.prepare` 改成：

```typescript
        prepare: (draftId: string, accountId: string, expectedDesignAssetId?: string | null) => Promise<import('@gravitas/shared').XiaohongshuHandoff>
```

**注意参数顺序**：`accountId` 放第二位（必填），`expectedDesignAssetId` 放最后（可选）。这比把它放最后更安全——TypeScript 会强制调用方传。

- [ ] **Step 3: 改 package-smoke**

`package-smoke.ts:250` 改成：

```typescript
  const handoff = await prepareXiaohongshuHandoff(draft.id, undefined, 'smoke-test-account')
```

- [ ] **Step 4: 类型检查**

```bash
cd apps/electron && bun run typecheck
```

预期：通过。如果有渲染进程调用 `prepare` 的地方会报错——那是好事，说明类型系统抓到了漏改的调用点。

- [ ] **Step 5: 修渲染进程调用点**

`XiaohongshuHandoffPanel.tsx` 里的 `prepare` 调用需要传账号。**不要传占位值**——传 `'legacy-default'` 会让所有新交接都落到共享 partition，多账号隔离直接失效，且这种失效在测试里看不出来（测试只验字段，不验 partition 实际行为）。

Task 3 与 Task 4 必须一起完成才能验收。如果暂时不想改 UI，就在 `prepare` 处显式抛错并提示「请先在工作台选择账号」，让功能处于「不可用但正确」的状态，而不是「可用但会串号」。

- [ ] **Step 6: 提交**

```bash
cd /Users/chaihao/.codex/worktrees/opendesign-closure/project
git add -A && git commit -m "feat(new-media): 交接准备透传账号 id"
```

---

## Task 4: 工作台账号选择器

**Files:**
- Modify: `apps/electron/src/renderer/components/new-media/XiaohongshuHandoffPanel.tsx`

- [ ] **Step 1: 加账号选择**

`XiaohongshuHandoffPanel` 增加 `accounts` prop：

```tsx
interface Props {
  drafts: NewMediaContentDraft[]
  handoffs: XiaohongshuHandoff[]
  accounts: NewMediaConnectedAccount[]
  onRefresh: () => Promise<void>
}
```

在「准备交接」按钮旁加账号下拉：

```tsx
<select
  value={selectedAccountId}
  onChange={(event) => setSelectedAccountId(event.target.value)}
  className="rounded-lg bg-muted px-3 py-2 text-sm"
>
  <option value="">选择发布账号</option>
  {accounts.filter((account) => account.platform === 'xiaohongshu').map((account) => (
    <option key={account.id} value={account.id}>{account.displayName}</option>
  ))}
</select>
```

「准备交接」按钮在 `selectedAccountId` 为空时禁用。

- [ ] **Step 2: 已绑定账号的交接显示账号名**

在 handoff 卡片上显示：

```tsx
<span className="text-xs text-foreground/45">
  {accounts.find((account) => account.id === handoff.accountId)?.displayName
    ?? (handoff.accountId === 'legacy-default' ? '默认账号（历史）' : handoff.accountId)}
</span>
```

- [ ] **Step 3: 类型检查**

```bash
cd apps/electron && bun run typecheck
```

- [ ] **Step 4: 提交**

```bash
cd /Users/chaihao/.codex/worktrees/opendesign-closure/project
git add -A && git commit -m "feat(new-media): 工作台选择发布账号，历史交接标明来源"
```

---

## 完成标准

- [ ] `bun test src/main/lib/new-media/xiaohongshu-handoff.test.ts src/main/lib/new-media/xiaohongshu-draft-browser.test.ts` 全绿
- [ ] `bun run typecheck` 通过
- [ ] 手动验证：建 2 个小红书账号，各打开一篇草稿，两个窗口的登录态互不影响
- [ ] 历史交接显示「默认账号（历史）」且能正常打开

验证：

```bash
cd /Users/chaihao/.codex/worktrees/opendesign-closure/project/apps/electron && bun test src/main/lib/new-media/ && bun run typecheck
```

---

## 必须如实说明的限制

`persist:` 分区隔离的是**登录态**，不是**设备指纹**。同一台机器、同一个出口 IP 登录多个小红书号，平台侧仍会做关联判定。

这是运营策略问题，代码解决不了。UI 文案和文档都必须如实说明，不能假装「多账号 = 多身份」。

---

## 后续计划

| 计划 | 内容 |
|---|---|
| Computer Use 上传封面 | 受控动作接入文件选择器 |
| 工作台方案视图 | 系列大纲的编辑与逐篇预览 |
