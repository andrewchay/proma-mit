# 小红书封面上传 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把封面图自动上传到小红书创作页的图片上传控件，让「填入文案」这一步能真正执行。

**Architecture:** 用 CDP（`webContents.debugger`）的 `DOM.setFileInputFiles` 直接给 `<input type="file">` 指定路径。不弹系统对话框、不依赖 UI 坐标、不会点错。探测不到 input 就明确报错，**不降级到 Computer Use**——那是另一条需要屏幕录制权限、依赖元素位置的路径，容错反而更差。

**Tech Stack:** Electron `webContents.debugger` (CDP 1.3)、Bun test

**范围说明：** 只做封面上传。发布按钮仍然由用户点。文案填入走现有的确定性注入（`operateXiaohongshuDraftBrowser`），不改。

**为什么不用 Computer Use**：初版设计假设系统文件选择器必须靠桌面自动化。实现前调研发现 Electron 的 CDP 可以直接给 file input 赋值——比模拟点击可靠一个数量级。Computer Use 的价值在「页面结构不可用」的场景，而这里结构是明确的。

---

## 文件结构

| 文件 | 改动 |
|---|---|
| `apps/electron/src/main/lib/new-media/xiaohongshu-cover-upload.ts` | 新建：CDP 上传实现 |
| `apps/electron/src/main/lib/new-media/xiaohongshu-cover-upload.test.ts` | 新建：可测逻辑 |
| `apps/electron/src/main/lib/new-media/xiaohongshu-draft-browser.ts` | 暴露窗口句柄供上传使用（修改） |
| `apps/electron/src/main/lib/new-media/new-media-ipc-handlers.ts` | 加 IPC 通道（修改） |
| `packages/shared/src/types/work-module.ts` | 加通道常量（修改） |
| `apps/electron/src/preload/index.ts` | 加 preload 方法（修改） |
| `apps/electron/src/renderer/components/new-media/XiaohongshuHandoffPanel.tsx` | 加「上传封面」按钮（修改） |

**已确认的代码事实**（实施时不要重新假设）：

- `xiaohongshu-draft-browser.ts` 有 `assertActive(handoffId): BrowserWindow`（内部函数，需要导出）
- 封面读取用 `readXiaohongshuHandoffCover(handoffId): Promise<Buffer>`（已存在）
- IPC 模式见 `new-media-ipc-handlers.ts` 的 `handle(...)`
- 测试命令必须从仓库根目录跑
- 现有 `operateXiaohongshuDraftBrowser` 里判断编辑器的条件是 `url.pathname === XHS_IMAGE_EDITOR_PATH && url.searchParams.get('target') === 'image'`

---

## Task 1: CDP 上传核心

**Files:**
- Create: `apps/electron/src/main/lib/new-media/xiaohongshu-cover-upload.ts`
- Create: `apps/electron/src/main/lib/new-media/xiaohongshu-cover-upload.test.ts`

- [ ] **Step 1: 写失败测试**

创建 `apps/electron/src/main/lib/new-media/xiaohongshu-cover-upload.test.ts`：

```typescript
/**
 * 封面上传的纯逻辑。
 *
 * 不测 CDP 本身（需要真实 Electron），只测路径校验与错误信息——
 * 这两处错了会静默传错文件，或者报一个看不懂的错。
 */
import { describe, expect, test } from 'bun:test'
import { assertCoverPath, describeCdpFailure } from './xiaohongshu-cover-upload'

describe('assertCoverPath', () => {
  test('接受绝对路径的 PNG', () => {
    expect(() => assertCoverPath('/tmp/cover.png')).not.toThrow()
  })

  test('接受大写扩展名', () => {
    expect(() => assertCoverPath('/tmp/cover.PNG')).not.toThrow()
  })

  test('拒绝相对路径', () => {
    expect(() => assertCoverPath('cover.png')).toThrow('绝对路径')
  })

  test('拒绝非图片扩展名', () => {
    expect(() => assertCoverPath('/tmp/cover.txt')).toThrow('PNG')
    expect(() => assertCoverPath('/tmp/cover')).toThrow('PNG')
  })

  test('拒绝空路径', () => {
    expect(() => assertCoverPath('  ')).toThrow('不能为空')
  })
})

describe('describeCdpFailure', () => {
  test('找不到 file input 时给出可操作的提示', () => {
    const message = describeCdpFailure('no_file_input')
    expect(message).toContain('上传')
    // 必须告诉用户下一步做什么，而不是只说失败了。
    expect(message).toMatch(/页面|重试|手动/)
  })

  test('CDP 连接失败时给出不同提示', () => {
    const message = describeCdpFailure('debugger_unavailable')
    expect(message).toContain('调试')
    expect(message).not.toBe(describeCdpFailure('no_file_input'))
  })

  test('未知错误原样返回', () => {
    expect(describeCdpFailure('something_else', '底层错误')).toContain('底层错误')
  })
})
```

- [ ] **Step 2: 运行测试确认失败**

```bash
cd /Users/chaihao/.codex/worktrees/opendesign-closure/project
bun test apps/electron/src/main/lib/new-media/xiaohongshu-cover-upload.test.ts
```

预期：FAIL，`Cannot find module './xiaohongshu-cover-upload'`

- [ ] **Step 3: 实现**

创建 `apps/electron/src/main/lib/new-media/xiaohongshu-cover-upload.ts`：

```typescript
/**
 * 小红书封面上传。
 *
 * 走 CDP 的 DOM.setFileInputFiles：直接给页面的 <input type="file"> 赋值，
 * 不弹系统对话框、不依赖坐标。比模拟点击可靠——后者在小红书改版后会静默点错。
 *
 * 明确不降级到 Computer Use：那条路需要屏幕录制权限、依赖元素位置，
 * 容错反而更差。找不到 input 就让用户手动传，并说清楚原因。
 */
import { existsSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import type { BrowserWindow } from 'electron'

/** 封面上传截图的选择器候选。小红书换过实现，按优先级试。 */
const FILE_INPUT_SELECTORS = [
  'input[type="file"][accept*="image"]',
  'input[type="file"]',
]

/** 上传前的路径校验。错了会静默传错文件，所以单独抽出来测。 */
export function assertCoverPath(filePath: string): void {
  if (!filePath.trim()) throw new Error('封面路径不能为空')
  if (!isAbsolute(filePath)) throw new Error(`封面路径必须是绝对路径，收到 ${filePath}`)
  if (!/\.png$/i.test(filePath)) throw new Error('封面必须是 PNG 文件')
}

export type CdpFailureKind = 'no_file_input' | 'debugger_unavailable'

/** 把 CDP 的失败翻译成用户能照做的提示。 */
export function describeCdpFailure(kind: CdpFailureKind, detail?: string): string {
  if (kind === 'no_file_input') {
    return '没找到上传控件。请确认创作页已打开图片编辑模式（先手动上传一次图片进入编辑器），再重试。'
  }
  if (kind === 'debugger_unavailable') {
    return `无法连接页面调试接口${detail ? `：${detail}` : ''}。请关闭创作窗口重新打开后重试。`
  }
  return detail ?? '封面上传失败'
}

/**
 * 把封面写入临时文件并返回路径。
 *
 * CDP 的 setFileInputFiles 只认磁盘路径，不认内存 Buffer。
 * 用临时目录而不是用户目录：传完就删，不污染用户文件。
 */
export function writeCoverTempFile(png: Buffer, handoffId: string): string {
  const safeId = handoffId.replace(/[^A-Za-z0-9_-]/g, '')
  if (!safeId) throw new Error('交接标识无效')
  const path = join(tmpdir(), `gravitas-xhs-cover-${safeId}.png`)
  writeFileSync(path, png)
  return path
}

/** 确认临时文件还在且非空——CDP 报的错通常很模糊，先自己查一遍。 */
export function assertCoverFileUsable(filePath: string): void {
  if (!existsSync(filePath)) throw new Error('封面文件不存在，请重新生成')
  if (statSync(filePath).size === 0) throw new Error('封面文件为空，请重新生成')
}

/**
 * 用 CDP 把文件塞进页面的 file input。
 *
 * 返回是否成功。失败时抛错并带上可操作的提示——静默失败比报错更糟，
 * 用户会以为传上去了。
 */
export async function uploadCoverToWindow(window: BrowserWindow, coverPath: string): Promise<void> {
  assertCoverPath(coverPath)
  assertCoverFileUsable(coverPath)

  const debuggerClient = window.webContents.debugger
  let attachedHere = false
  try {
    if (!debuggerClient.isAttached()) {
      debuggerClient.attach('1.3')
      attachedHere = true
    }
  } catch (error) {
    throw new Error(describeCdpFailure('debugger_unavailable', error instanceof Error ? error.message : undefined))
  }

  try {
    await debuggerClient.sendCommand('DOM.enable')

    // 找到第一个可用的 file input。用 querySelectorAll 而不是 querySelector，
    // 因为页面上可能有隐藏的备用 input。
    const { result } = await debuggerClient.sendCommand('Runtime.evaluate', {
      expression: `(${String(findFileInputSelector)})([...${JSON.stringify(FILE_INPUT_SELECTORS)}])`,
      returnByValue: true,
    }) as { result: { value?: string | null } }

    const selector = result.value
    if (!selector) throw new Error(describeCdpFailure('no_file_input'))

    const { root } = await debuggerClient.sendCommand('DOM.getDocument') as { root: { nodeId: number } }
    const { nodeId } = await debuggerClient.sendCommand('DOM.querySelector', {
      nodeId: root.nodeId,
      selector,
    }) as { nodeId: number }
    if (!nodeId) throw new Error(describeCdpFailure('no_file_input'))

    await debuggerClient.sendCommand('DOM.setFileInputFiles', { nodeId, files: [coverPath] })
  } finally {
    // 只 detach 自己 attach 的，避免影响别处正在用的调试会话。
    if (attachedHere && debuggerClient.isAttached()) {
      try { debuggerClient.detach() } catch { /* 窗口可能已关闭 */ }
    }
  }
}

/** 在页面上下文里跑：返回第一个存在的 file input 选择器。 */
function findFileInputSelector(candidates: string[]): string | null {
  for (const selector of candidates) {
    if (document.querySelector(selector)) return selector
  }
  return null
}
```

- [ ] **Step 4: 运行测试确认通过**

```bash
cd /Users/chaihao/.codex/worktrees/opendesign-closure/project
bun test apps/electron/src/main/lib/new-media/xiaohongshu-cover-upload.test.ts
```

预期：`9 pass`

- [ ] **Step 5: 类型检查**

```bash
cd /Users/chaihao/.codex/worktrees/opendesign-closure/project/apps/electron && bun run typecheck
```

- [ ] **Step 6: 提交**

```bash
cd /Users/chaihao/.codex/worktrees/opendesign-closure/project
git add apps/electron/src/main/lib/new-media/xiaohongshu-cover-upload.ts apps/electron/src/main/lib/new-media/xiaohongshu-cover-upload.test.ts
git commit -m "feat(new-media): 封面上传走 CDP，不弹系统对话框"
```

---

## Task 2: 接进创作窗口

**Files:**
- Modify: `apps/electron/src/main/lib/new-media/xiaohongshu-draft-browser.ts`

- [ ] **Step 1: 导出窗口查找**

`xiaohongshu-draft-browser.ts` 里已有 `assertActive(handoffId): BrowserWindow`（内部函数）。把它改成导出：

```typescript
export function assertActive(handoffId: string): BrowserWindow {
```

- [ ] **Step 2: 加上传函数**

在文件末尾追加：

```typescript
/**
 * 把封面传到当前交接的创作窗口。
 *
 * 复用 assertActive 的窗口查找——账号从交接里读，调用方不传，
 * 避免传错账号把封面传到别人的窗口。
 */
export async function uploadXiaohongshuCover(handoffId: string): Promise<void> {
  const window = assertActive(handoffId)
  const { readXiaohongshuHandoffCover } = await import('./xiaohongshu-handoff')
  const png = await readXiaohongshuHandoffCover(handoffId)
  const { writeCoverTempFile, uploadCoverToWindow } = await import('./xiaohongshu-cover-upload')
  const coverPath = writeCoverTempFile(png, handoffId)
  if (window.isDestroyed()) throw new Error('创作窗口已关闭，请重新打开')
  await uploadCoverToWindow(window, coverPath)
}
```

- [ ] **Step 3: 类型检查**

```bash
cd /Users/chaihao/.codex/worktrees/opendesign-closure/project/apps/electron && bun run typecheck
```

- [ ] **Step 4: 跑现有测试确认没破坏**

```bash
cd /Users/chaihao/.codex/worktrees/opendesign-closure/project
bun test apps/electron/src/main/lib/new-media/xiaohongshu-draft-browser.test.ts
```

- [ ] **Step 5: 提交**

```bash
cd /Users/chaihao/.codex/worktrees/opendesign-closure/project
git add apps/electron/src/main/lib/new-media/xiaohongshu-draft-browser.ts
git commit -m "feat(new-media): 创作窗口支持上传封面"
```

---

## Task 3: IPC 与 preload

**Files:**
- Modify: `packages/shared/src/types/work-module.ts`
- Modify: `apps/electron/src/main/lib/new-media/new-media-ipc-handlers.ts`
- Modify: `apps/electron/src/preload/index.ts`
- Test: `apps/electron/src/main/lib/new-media/new-media-ipc-handlers.test.ts`

- [ ] **Step 1: 加通道常量**

在 `NEW_MEDIA_IPC_CHANNELS` 里，`LIST_SERIES_PLANS` 之后插入：

```typescript
  UPLOAD_XHS_COVER: 'new-media:upload-xhs-cover',
```

- [ ] **Step 2: 加 handler**

在 `new-media-ipc-handlers.ts` 里，`OPEN_XHS_DRAFT_BROWSER` 的 handler 之后插入：

```typescript
  handle(NEW_MEDIA_IPC_CHANNELS.UPLOAD_XHS_COVER, async (_: unknown, handoffId: unknown) => {
    const id = (await nmValidation()).requireId(handoffId, 'handoffId')
    await (await import('./xiaohongshu-draft-browser')).uploadXiaohongshuCover(id)
  })
```

- [ ] **Step 3: 写失败测试**

在 `new-media-ipc-handlers.test.ts` 的「系列方案 IPC」describe 之后追加：

```typescript
describe('封面上传 IPC', () => {
  test('交接不存在时报错', async () => {
    await expect(invoke(NEW_MEDIA_IPC_CHANNELS.UPLOAD_XHS_COVER, 'not-exist')).rejects.toThrow('不存在')
  })

  test('创作窗口没打开时提示先打开', async () => {
    // 建一个真实交接，但不打开创作窗口——上传应该失败在「窗口未打开」而不是
    // 「交接不存在」。用现有测试辅助建交接，与 xiaohongshu-handoff.test.ts 同法。
    const { createDirectorBrand, createDirectorPlan, confirmDirectorPlan, createDirectorXiaohongshuDraft } = await import('./director-workflow')
    const { prepareXiaohongshuHandoff } = await import('./xiaohongshu-handoff')
    const brand = await createDirectorBrand('上传测试品牌', '简报')
    const plan = await createDirectorPlan(brand.id, 'xiaohongshu', '方案')
    await confirmDirectorPlan(plan.id)
    const draft = await createDirectorXiaohongshuDraft({ planId: plan.id, title: '标题', body: '正文', hashtags: [] })
    const handoff = await prepareXiaohongshuHandoff(draft.id, 'account-a')
    await expect(invoke(NEW_MEDIA_IPC_CHANNELS.UPLOAD_XHS_COVER, handoff.id)).rejects.toThrow('创作页')
  })
})
```

**注意**：成功路径需要真实 Electron 窗口和网络，属于手动验收范围，不做自动化。如果第二条用例因为 `prepareXiaohongshuHandoff` 需要账号种子而失败，检查该测试文件是否已有 `seedXhsAccount`（`new-media-ipc-handlers.test.ts` 里应该有）。

- [ ] **Step 4: 加 preload**

在 `preload/index.ts` 的 `xiaohongshuHandoff` 类型声明里，`exportCover` 之后加：

```typescript
        uploadCover: (handoffId: string) => Promise<void>
```

在实现里加：

```typescript
        uploadCover: (handoffId: string) => ipcRenderer.invoke('new-media:upload-xhs-cover', handoffId) as Promise<void>,
```

- [ ] **Step 5: 跑测试与类型检查**

```bash
cd /Users/chaihao/.codex/worktrees/opendesign-closure/project
bun test apps/electron/src/main/lib/new-media/new-media-ipc-handlers.test.ts
cd apps/electron && bun run typecheck
```

- [ ] **Step 6: 提交**

```bash
cd /Users/chaihao/.codex/worktrees/opendesign-closure/project
git add packages/shared/src/types/work-module.ts apps/electron/src/main/lib/new-media/new-media-ipc-handlers.ts apps/electron/src/main/lib/new-media/new-media-ipc-handlers.test.ts apps/electron/src/preload/index.ts
git commit -m "feat(new-media): 封面上传 IPC 通道"
```

---

## Task 4: 工作台按钮

**Files:**
- Modify: `apps/electron/src/renderer/components/new-media/XiaohongshuHandoffPanel.tsx`

- [ ] **Step 1: 加按钮**

在「保存封面」按钮**之前**插入：

```tsx
              {handoff.designAssetId && <button disabled={browserBusy} onClick={() => void useDraftBrowser(handoff.id, 'upload')} className="rounded-lg bg-primary/10 px-3 py-1.5 text-xs text-primary disabled:opacity-50">上传封面</button>}
```

- [ ] **Step 2: 处理 action**

`useDraftBrowser` 的 `action` 参数类型加 `'upload'`：

```typescript
  const useDraftBrowser = async (handoffId: string, action: 'open' | 'fill' | 'verify' | 'cover' | 'upload'): Promise<void> => {
```

在 `else if (action === 'cover')` 分支**之前**插入：

```typescript
      } else if (action === 'upload') {
        await browser.uploadCover(handoffId)
        setNotice('封面已上传。请在小红书确认图片显示正常，再点「填入文案」。')
```

- [ ] **Step 3: 补浏览器测试夹具**

`NewMediaDirector.browser.test.ts` 的 `xiaohongshuHandoff` 对象里加：

```javascript
  uploadCover:async id=>{calls.push(['upload',id])},
```

- [ ] **Step 4: 类型检查与测试**

```bash
cd /Users/chaihao/.codex/worktrees/opendesign-closure/project/apps/electron && bun run typecheck
cd /Users/chaihao/.codex/worktrees/opendesign-closure/project
bun test apps/electron/src/renderer/components/new-media/NewMediaDirector.browser.test.ts
```

- [ ] **Step 5: 提交**

```bash
cd /Users/chaihao/.codex/worktrees/opendesign-closure/project
git add apps/electron/src/renderer/components/new-media/XiaohongshuHandoffPanel.tsx apps/electron/src/renderer/components/new-media/NewMediaDirector.browser.test.ts
git commit -m "feat(new-media): 工作台加「上传封面」按钮"
```

---

## 完成标准

- [ ] `bun test apps/electron/src/main/lib/new-media/` 全绿
- [ ] 浏览器测试全绿
- [ ] `bun run typecheck` 通过
- [ ] **手动验收**（无法自动化）：打开创作页 → 点「上传封面」→ 图片出现在小红书编辑器里 → 点「填入文案」成功

---

## 已知限制（必须如实说明）

1. **只在创作页已经进入图片编辑模式时才有效**。小红书的流程是「先传图 → 进入编辑器 → 填文案」。如果上传前页面还在草稿列表，找不到 file input，会明确报错让用户先手动传一张。

2. **不处理视频**。只支持 PNG 封面。视频笔记需要另一套逻辑。

3. **不点发布**。上传完封面、填完文案后，发布按钮由用户点击。这是有意的边界——自动发布一旦点错不可撤销。

4. **临时文件不主动清理**。写在 `os.tmpdir()`，由系统回收。想清理可以后续加。

---

## 后续

| 计划 | 内容 |
|---|---|
| 可编辑编排 | 拖拽调整、标题编辑、合并拆分 |
| 批量发布 | 一次处理多篇（需要更严格的风控策略） |
