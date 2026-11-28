# HTML 成品文章 → 小红书系列笔记

**日期**：2026-11-29
**状态**：设计已确认，待拆分实施计划
**驱动场景**：把《电池经济学 · 全文与创业推演》这类长文 HTML 成品，拆成一组可直接发布的小红书图文笔记；并支持多账号运营。

---

## 1. 问题与约束

### 1.1 硬约束

| 约束 | 来源 | 影响 |
|---|---|---|
| 小红书正文上限 1000 字 | `xiaohongshu-draft-editor.ts:36` 硬编码 `copy.body.length > 1000` | 11,852 字的原文必须拆成多篇，单篇不可能承载 |
| 标题上限约 20 字 | `content-operations.ts` 中 `titleLimit = 20` | 标题必须重写，不能直接截断 |
| 无官方发布 API | 平台能力 | 只能走「本地草稿 → 人工确认 → 人工发布」 |
| 单账号单窗口 | `xiaohongshu-draft-browser.ts:6` 模块级单例 + 固定 partition | 多账号会互相顶号，必须先改 |

### 1.2 目标输入

`电池经济学-全文与创业推演.html`（63,555 字节，11,852 汉字）：

- 14 个 `<h2>` 章节，章节字数 338（第十章）~ 1655（第四章）
- 4 个 `blockquote.core` 核心论断
- 81 处 `<strong>` 术语强调
- 1 个内联 `<svg>`，**0 个 `<img>`**
- 带 `<nav class="toc">` 目录（与正文重复，需丢弃）

### 1.3 非目标

- 不做自动发布（发布按钮由用户点击）
- 不做无人值守批量发布
- 不模拟人类操作规避平台风控
- 不复用公众号的 `wechat-html.ts`（它做「结构还原」，这里做「语义切分」，两者目标不同）

---

## 2. 总体拆分

三个独立子系统，各自可独立验收：

| # | 子项目 | 核心问题 | 依赖 |
|---|---|---|---|
| 一 | HTML → 概念单元 → 系列笔记 | 如何确定性地把长文切成可复现的语义单元，再由 AI 编排成 N 篇 | 无 |
| 二 | 小红书多账号 | `accountId` 贯穿 handoff、浏览器 profile 隔离、存量迁移 | 无 |
| 三 | Computer Use 上传封面 | 系统文件选择器无法用 JS 注入，需桌面自动化 | 二 |

**建议顺序：一 → 二 → 三**。一产出内容，二让内容能发到多个号，三才需要前两者都在位。

---

## 3. 子项目一：HTML → 概念单元 → 系列笔记

### 3.1 架构

```
HTML 文件
   ↓  规则层（确定性、纯函数、可复现）
ConceptUnit[]
   ↓  AI 层（可重跑，只做编排与表达重写）
SeriesPlan { notes: NoteOutline[] }
   ↓  用户确认门
N × (content-draft + xiaohongshu-handoff)
```

**为什么分两层**：规则层保证「忠实」——单元文本直接截取自原文，AI 无法编造；AI 层只决定编排与措辞，出错范围被限定在表达层。这也让「重写程度」成为可独立调整的参数。

### 3.2 核心数据结构

```typescript
/**
 * 概念单元：从 HTML 确定性提取，一个单元 = 一个可独立成篇的语义块。
 *
 * 关键设计：**单元之间不重叠**。只有 section 是单元，
 * thesis 与 terms 是 section 上的标注，不单独成单元——
 * 否则同一段文字会被提取两次（blockquote.core 和 <strong> 都在章节内部）。
 */
export interface ConceptUnit {
  /** 稳定标识：sourceAnchor + 文本 hash，重跑不变。 */
  id: string
  /** 所属章节路径，如 ['第五章', '三条成本曲线与一个四象限框架']。 */
  headingPath: string[]
  /** 原文文本，未改写，覆盖该章节全部正文。 */
  text: string
  charCount: number
  /** 本单元内的核心论断原文（来自 blockquote.core），供组稿时作「一句话观点」。 */
  thesis: string[]
  /** 本单元内被 <strong> 强调的术语。 */
  terms: string[]
  /** 原 HTML 的 id 或段落序号，便于回溯定位。 */
  sourceAnchor: string
}

/** 系列方案：AI 产出的编排结果。 */
export interface SeriesPlan {
  id: string
  /** 源 HTML 内容 hash；源文件变化时方案失效。 */
  sourceFingerprint: string
  /** 提取时的单元快照，保证可复现。 */
  units: ConceptUnit[]
  notes: NoteOutline[]
  status: 'proposed' | 'confirmed'
  createdAt: number
}

/** 单篇笔记大纲。 */
export interface NoteOutline {
  order: number
  /** ≤20 字。 */
  title: string
  /** 前 3 行钩子。 */
  hook: string
  /** 本篇引用的概念单元。 */
  unitIds: string[]
  /** 本篇切口说明，供人工审阅。 */
  angle: string
}
```

### 3.3 提取规则（确定性）

**切分单位只有一个：`<h2>` 章节。** 章节是唯一的单元边界；`blockquote.core` 与 `<strong>` 是章节内的标注（分别落到 `thesis` 与 `terms` 字段），不单独成单元。

| HTML 结构 | 处理 | 说明 |
|---|---|---|
| `<h2>` 下的段落组 | 切分为一个 `ConceptUnit` | 14 章 → 14 个基础单元 |
| 章节超 900 字 | 按段落边界二次切分 | 为 1000 字上限留余量；切分点取最近的段落边界，不切断句子 |
| `blockquote.core` | 记录到所属单元的 `thesis[]` | 4 处核心论断，是笔记「一句话观点」的最佳来源 |
| `<strong>` | 记录到所属单元的 `terms[]` | 81 处，标注单元内的关键术语 |

**丢弃规则**（复用现有语义）：

- `<nav class="toc">`、`.doc-header` —— 与正文重复（对齐 `wechat-html.ts:51` 的 `DROP_DOC_HEADER`）
- `<script>`、`<style>`、`<noscript>` —— 非正文
- 内联 `<svg>` —— 提取为独立素材，不进正文（小红书正文是纯文本）

**预期产出**：11,852 字 ÷ 每篇约 900 字 ≈ **13 篇**。第四章（1655 字）拆 2 篇、第五章（1490 字）拆 2 篇、第八章（1354 字）拆 2 篇；第十章（338 字）与第九章（802 字）合并为 1 篇。实际篇数以提取结果为准，13 是下限而非目标——不丢内容优先于控制篇数。

#### 实测结果（2026-11-29）

源文件指纹 `bb9cd4183b5736cd`，**18 个单元，13,316 个可见字符**：

| # | 字数 | 章节 |
|---|---|---|
| 1 | 301 | (无标题，提要) |
| 2 | 855 | 第一章 / 引言：凌晨三时的电网 |
| 3 | 609 | 第二章 / 单向门：从热力学第二定律到信息经济学 |
| 4 | 1031 | 第三章 / 电力的价格结构：时间套利与"最后的买家" |
| 5–7 | 860 / 631 / 431 | 第四章 / 作为基础设施的"电池"：人类文明中的预计算 |
| 8–9 | 818 / 895 | 第五章 / 三条成本曲线与一个四象限框架 |
| 10 | 1128 | 第六章 / 两种电池，两种保质期物理 |
| 11 | 924 | 第七章 / 范式转移：从枚举到参数化 |
| 12–13 | 867 / 782 | 第八章 / 交界处的战争 |
| 14 | 967 | 第九章 / X 光机：读 AI 版图 |
| 15 | 396 | 第十章 / 收尾：回到那条电线 |
| 16 | 665 | 后记 / 一张比喻的质检报告 |
| 17 | 595 | 推演 / 未来五年最值钱 |
| 18 | 590 | 附录 / 修订说明（学术改写版相对口语原版） |

关键指标：**碎片单元（<300 字）= 0**，**超长单元（>1000 字）= 2**（第三章 1031、第六章 1128，均为尾块合并所致，组稿时可再拆）。

正文覆盖率 100%——与原文的差值全部是 `<h2>` 标题（被正确拆进 `headingPath`）与 `<title>`（不属于正文）。

**实施中发现并修复的两个真问题**（原设计未预见）：

1. **容器内行内内容被静默丢弃**。`<div class="neg"><strong>反向清单（慎入）</strong>：纯生成应用——…</div>` 里的 `<strong>` 与裸文本都不是块级标签，`flatten` 递归时既没进段落也没被收集。修复方式是按「行内白名单」聚合，未知标签默认交给 `flatten` 走统一的丢弃与穿透规则。

2. **贪心打包产生孤儿尾块**。第七章切出 893 + 31，那 31 字独立成篇毫无意义。修复方式是尾块低于 300 字时并回前一块，代价是合并后的块可能略微超限。

**已知遗留**：源文件里 `blockquote.core` 存在重复（同一句论断在第一、四章各出现一次），`thesis` 会有两条相同文本。这是源文件本身的重复，组稿选「一句话观点」时需要去重。

### 3.4 关键设计决策

1. **单元文本永不改写**。AI 只能引用 `unitIds`；生成的正文必须能从引用的单元追溯来源。这是「概念忠实」的机制保证。

2. **`sourceFingerprint` 是防呆装置**。源 HTML 变更后旧方案标记失效，避免拿过期内容发布。

3. **不解析目录**。`<nav class="toc">` 与正文重复，直接丢弃。

4. **SVG 独立提取**。1 个内联 SVG 作为候选封面素材，不进正文。

### 3.5 错误处理

| 情况 | 处理 |
|---|---|
| HTML > 5MB | 拒绝，复用 `assertHtmlSize`（`wechat-html.ts:303`） |
| 提取出 0 个单元 | 明确报错「未找到可提取的正文结构」，不静默产出空系列 |
| AI 组稿漏用单元 | 警告不阻断，UI 列出「未使用单元」供人工判断 |
| 单篇超 1000 字 | 阻断该篇，要求重新拆分 |
| 源文件变更 | 旧 `SeriesPlan` 标记失效，需重新提取 |

### 3.6 新增文件

```
apps/electron/src/main/lib/new-media/
├── concept-units.ts          # 提取器（纯函数，约 300 行）
├── concept-units.test.ts
├── series-plan.ts            # 组稿服务（约 200 行）
└── series-plan.test.ts
```

类型定义追加到 `packages/shared/src/types/work-module.ts`。

---

## 4. 子项目二：小红书多账号

### 4.1 改动清单

| 文件 | 改动 |
|---|---|
| `packages/shared/src/types/work-module.ts:1661` | `XiaohongshuHandoff` 增加 `accountId: string` |
| `xiaohongshu-draft-browser.ts:6` | `active` 单例 → `Map<accountId, { handoffId, window }>` |
| `xiaohongshu-draft-browser.ts:33` | partition → `persist:gravitas-xiaohongshu-creator-${accountId}` |
| `xiaohongshu-handoff.ts` | `prepareXiaohongshuHandoff(draftId, accountId, expectedDesignAssetId?)` |
| `adapters/xiaohongshu-local-adapter.ts:10` | 描述改为「账号隔离的本地草稿」，`available` 保持 `false` |
| `AccountsPanel.tsx` | 小红书账号展示「打开创作窗口」入口 |
| `XiaohongshuHandoffPanel.tsx` | 增加账号选择器 |

### 4.2 存量迁移

现有 handoff 无 `accountId`。迁移策略：

- 写入哨兵值 `'legacy-default'`
- UI 显示为「默认账号（历史）」
- 允许用户重新绑定到具体账号

**不猜、不自动分配**——猜错会导致串号，比留空更危险。

### 4.3 明确的安全边界

`persist:` 分区隔离的是**登录态**，不是**设备指纹**。同一出口 IP 登录多个小红书号，平台侧仍会做关联判定。

这是运营策略问题，代码无法解决。设计文档与 UI 文案都必须如实说明，不假装能绕过。

---

## 5. 子项目三：Computer Use 上传封面

### 5.1 为什么只有这一步需要 Computer Use

现有 `operateXiaohongshuDraftBrowser` 用隔离世界 JS 注入填文案——确定性、可校验、不会点错。

但 `xiaohongshu-draft-editor.ts` 在拿不到编辑器时返回 `editor_unavailable`，提示「请先上传图片进入编辑器」。**上传封面要过系统文件选择器**，JS 注入无法操作。这是 Computer Use 唯一的必要环节。

### 5.2 流程

```
1. 用户点「打开创作窗口」→ 官方创作页
2. 用户点「上传封面」→ 系统文件选择器弹出
3. 触发受控动作 → Computer Use 输入封面路径 → 确认
4. 回到 JS 注入 → 填文案（现有逻辑不变）
5. 用户手动点「发布」
```

### 5.3 不做的部分

- 不点「发布」按钮
- 不做无人值守批量发布
- 不规避平台风控

复用现有 `controlled-actions` 状态机与 `computer-use-tools`，不新增自动化框架。

---

## 6. 验收标准

| 子项目 | 验收 |
|---|---|
| 一 | 拿《电池经济学》跑通，产出 13 篇左右；每篇 ≤1000 字；**全部原文均被单元覆盖，无遗漏**；单元提取同输入同输出；漏用单元有列表 |
| 二 | 建 2 个小红书账号，各自打开创作窗口互不干扰；存量 handoff 正确标记为 legacy |
| 三 | 封面经 Computer Use 成功上传；文案经 JS 注入；发布由人点击 |

---

## 7. 实施顺序与建议

**先只做提取器**（`concept-units.ts`），拿这份 HTML 跑一遍看产出质量。提取器是纯函数，易测，且是整个方案的地基——如果它切得不对，后面全歪。

提取结果确认合理后，再做组稿、多账号、Computer Use。

| 阶段 | 内容 | 预估 |
|---|---|---|
| 1 | 提取器 + 测试 | 约 300 行 |
| 2 | 组稿服务 + 确认门 | 约 200 行 |
| 3 | 多账号改造 + 迁移 | 约 200 行改动 |
| 4 | Computer Use 上传 | 约 150 行 |
