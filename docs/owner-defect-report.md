# Gravitas Owner 状态机缺陷报告

**测试日期**：2026-11-09 ~ 2026-11-10
**测试目标**：验证 Owner 能否自主推进项目、在需要时主动向用户提问
**结论**：未能完成一次端到端交付。共确认 9 项缺陷（1 项经复核撤回），其中 6 项已修复、3 项待处理。

---

## 一、测试目标与实际结果

### 原始意图

用「做一个 5 年日记本」项目测试 Owner 的自主性：
1. 能否自己规划、派工、评审、返工
2. 遇到歧义时会不会主动问用户

### 实际结果

| 能力 | 结果 | 证据 |
|---|---|---|
| 自主规划 | ✅ 能 | 产生 14 版方案 |
| 派工执行 | ✅ 能 | 13 条命令全部 settle |
| 独立评审 | ✅ 能 | 多轮 reviewer 运行 |
| 自动返工 | ✅ 能 | 2 次 rework_authorized |
| 费用结算 | ✅ 能 | 全部 settled，账目可核 |
| **主动提问** | ⚠️ **尝试过，被拒** | `questions` = 0，且有 1 次解析失败记录 |
| **失败后恢复** | ❌ **不能** | 见缺陷 7/8/9 |

**关于「主动提问」的精确表述**：

不是「Owner 从未提问」，而是**「零条已发布问题 + 至少一次被拒的尝试」**。

项目创建 4 分钟后（2026-11-07 15:38），Owner 确实尝试发起澄清，但模型把 `options` 写成了对象数组，被协议校验拒绝，整条响应丢弃。之后该路径再未被走过。

这个区别很重要：
- 「模型选择不问」→ 提示词或模型行为问题
- 「问了但解析器/UI 丢了」→ 产品缺陷

现有证据指向后者，但**无法排除前者**——需要在下一轮用一个明确的歧义点来区分（见第六节）。

---

## 二、缺陷清单

### 缺陷 1：澄清选项只接受字符串数组

**严重度**：高（阻断）
**状态**：✅ 已修复（历史提交 `09f1b6f8`，本次测试前已存在）

**现象**：项目创建 4 分钟后，Owner 尝试提问被拒：
```
失败原因：Owner规划澄清选项无效或长度超限
```

**根因**：模型输出了对象数组
```json
[{"key":"approve_write","label":"批准写入","description":"..."}]
```
而 `project-owner-planning-protocol.ts:463` 只接受 `string[]`。

**修复**：已拆分为可读报错，并在提示词中明确「不得使用对象」。

**遗留风险**：这只是「报错更清楚」，模型仍可能输出对象。建议协议层做无损归一化。

---

### 缺陷 2：目标修订响应漏写 `kind` 被拒

**严重度**：高（阻断）
**状态**：✅ 已修复（提交 `dc0a7187`）

**现象**：用户要求修改目标，模型输出正确内容但被拒：
```
失败原因：Owner规划响应类型不支持
```

**根因**：模型输出
```json
{"binding":{...},"change":{"kind":"goal_revision","goal":{...}},"message":"..."}
```
缺少顶层 `kind`。`project-owner-planning-protocol.ts:532` 的自动补全只对「纯对话回复」生效，带 `change` 字段时跳过。

**修复**：`project-owner-planning-protocol.ts:537-545`
```ts
// 仅当 change.kind 已是协议内可识别类型时补全
if (!('kind' in response) && context.conversation?.interactionVersion === 2 && 'change' in response
  && !['proposal', 'reason', 'questions', 'decision'].some(key => key in response)) {
  const changeKind = ...
  if (changeKind === 'goal_revision' || changeKind === 'clarification_answers')
    response = { ...response, kind: 'conversation_change' }
}
```

**测试**：`project-owner-planning-protocol.test.ts` 新增 BDD 用例，26 项通过。

---

### 缺陷 3：规划归档污染工作区仓库

**严重度**：高（阻断）
**状态**：✅ 已修复（提交 `dc0a7187`）

**现象**：Owner 写规划日志后，自己再也没法派工：
```
Owner认领前准备失败：仓库存在未提交改动，请先保存当前迭代，再派发研发任务
```

**根因**：`project-owner-planning-doc-service.ts` 把归档写到 `workspace.rootPath/docs/owner-planning-log.md`，而 `agent-development-worktree.ts:29` 要求 `git status --porcelain --untracked-files=all` 为空。**产品自己写、自己挡。**

**修复**：归档改到 `~/.gravitas/owner-planning-archives/{slug}/docs/`，配置目录而非仓库。

**测试**：新增用例把工作区初始化为真 git 仓库，归档后断言 `git status` 为空。

---

### ~~缺陷 4：`supersedeFailedBatch` 边界判断过严~~（已撤回）

**状态**：❌ **撤回——原判断错误，代码无缺陷**

我曾把 `planning.link.planRevision >= plan.revision` 改成 `>`，理由是「等于当前方案版本应该允许」。**这是错的。**

`planRevision` 是 run 的**起始版本**，不是它生成的方案版本：

| 阶段 | revision |
|---|---|
| run 起始（`link.planRevision`） | N |
| 生成提案（`plan-service.ts:415`） | `N + 1` |
| 用户确认（`plan-service.ts:388`） | `N + 2` |

`checkVersions`（`plan-service.ts:330`）用 CAS 校验 `current.revision === revision`，因此**「从 N 开始却生成 N」在正常流程里不可能发生**。`>=` 本来就是对的。

**我错在哪**：把日志里另一个项目（`357e0df4`）的 link 当成了目标项目（`e6b2d28f`）的证据。探针日志当时没带 projectId。

**已回滚**：该改动未进入任何提交。

**真正的卡点**是缺陷 7/8，与此无关。

---

### 缺陷 5：`usage_evidence` 手工写入格式不合规

**严重度**：中（仅影响人工对账）
**状态**：⚠️ 本次测试中由我引入，已修正

**现象**：手工对账时写入
```json
{"source":"request_settled","sessionId":"","requestSettlementIds":[]}
```
被 `validatePilotUsageEvidence` 拒绝，导致 `supersedeFailedBatch` 静默返回 false。

**教训**：`request_settled` 要求非空 ID 数组；零请求场景应使用 `unknown`。

---

### 缺陷 6：绿地研发只能用 `browser:*` 断言

**严重度**：设计限制（非缺陷）
**状态**：⏸️ 维持现状

**行为**：`codeFiles.size === 0` 时，`verificationCommands` 必须以 `browser:` 开头。

**评价**：**这是正确的安全边界**。绿地意味着代码即将新建，允许自写测试等于允许自证。不应放宽。

**但**：错误信息应更早暴露给用户，而不是在派工失败时才说明。

---

### 缺陷 7：协议拒绝的豁免依赖字符串前缀

**严重度**：高（阻断）
**状态**：✅ 已修复（提交 `84bbc211`）

**现象**：执行失败后，项目永久卡在 `attention`，所有后续消息被跳过。

**根因**：`project-owner-management-delegation.ts:272`
```ts
const protocolRejected = receipt.purpose === 'owner_planning'
  && value.detail.startsWith('Owner规划')   // ← 前缀匹配
```
而实际错误 `'计划步骤 存在未知字段：acceptanceCriteria ['` 来自 `project-owner-planning.ts:14`，**不以「Owner规划」开头**。

协议错误前缀有十几种：
```
Owner人员安排×17  Owner载体×2  Owner绿地×2  Owner研发×5
Owner独立×1  Owner执行×1  Owner所选×1  Owner安排×2  Owner冻结×1
```
任何一项漏掉，项目就永久卡死。

**修复**：在 outcome 写入显式标记，读取时优先用它
```ts
// project-owner-planning-run-service.ts（写入）
let responseRejected = false
try { response = parseProjectOwnerPlanningResponse(responseText, frozen.context) }
catch (cause) { responseRejected = true; throw cause }
// ...
catch (cause) {
  outcome = { ..., state: 'failed', detail: ..., ...(responseRejected ? { protocolRejected: true } : {}) }
}
// project-owner-management-delegation.ts（读取）
const protocolRejected = value.protocolRejected === true || <旧前缀匹配>
```

**关键**：`responseRejected` **只由 `parse*` 抛错时置位**。写库（`appendGeneratedOwnerPlan`）等后续步骤失败不计入——那些不是响应校验失败，不应允许静默重试。

**测试**：`management-delegation` / `conversation` / `planning-run` 三个文件全部通过。

---

### 缺陷 8：`attention` 状态无法自愈

**严重度**：高（阻断）
**状态**：✅ 已修复（提交 `84bbc211`）

**三处闸门口径不一致**：

| 位置 | 原行为 |
|---|---|
| 会话层 `conversation.ts:213` | ✅ 放行，并告知用户「将处理新消息」 |
| 调度器 `loop.ts:445` | ✅ 放行（只跳过 `stale`） |
| 认领闸门 `delegation.ts:379` | ❌ `state !== 'active'` 就抛错 |

认领抛错发生在 `transactionResult()` 内，**整个事务回滚**，`enqueueControlledPreparedTask` 创建的 execution 一并撤销。异常被 `loop.ts` 的 `catch` 吞掉，只留一条「管理调用尚未继续」的提示。

**结果**：用户看到「我会处理」，然后一条消息都没发出去。

**修复**：把判定抽成纯函数 `project-owner-attention-carryover-policy.ts`，三处静态导入同一实现。

**测试**：新增 `project-owner-attention-carryover.test.ts`，断言新消息**恰好到达上游一次**，且旧失败记录与预留不变。

---

### 缺陷 9：绑定版本无条件递增导致委托失效

**严重度**：高（阻断）
**状态**：✅ 已修复（提交 `84bbc211`）

**现象**：委托签发后，绑定被重复写入相同内容，`binding.revision` 从 1 变 2，导致
```
管理授权已失效：Owner管理委托的配置、资料或价格已变化
```

**根因**：`project-owner-runtime-binding.ts:130`
```ts
const result = { ..., revision: expectedRevision + 1, ... }
// 无条件新增版本，即使 carrierId/workspaceId/channelId/modelId 全都没变
```

**证据**：项目 `e6b2d28f` 的 revision 1 和 2 内容完全相同，只有 `savedAt` 和 `changeReason` 不同。

**修复**：
```ts
if (current && current.carrierId === carrierId && current.workspaceId === workspaceId
  && current.ownerName === ownerName
  && ownerCarrierBindingMatches(current, facts)) return current
```
`ownerCarrierBindingMatches` 比较 `carrierConfigurationFingerprint`，后者已排除 `totalTasks` 等运行统计，只认真实配置。真实变更仍新增版本。

**测试**：幂等用例覆盖「重复保存不增版本、换载体增版本」。

---

### 缺陷 10：删除绑定会破坏事件引用

**严重度**：中（影响修复路径）
**状态**：✅ 已规避（随缺陷 9 修复）

**现象**：想通过删除多余的 binding revision 修复缺陷 9，但 `project_owner_management_events` 引用了 revision 2。

**根因**：绑定版本是事件溯源的一部分，不是纯配置。

**处置**：修复缺陷 9（幂等）而非清理数据。**不要删除历史 revision**——它承载审计链。

**受影响项目的恢复路径**：重新确认管理范围（触发新委托绑定当前 revision），原始 revision 与事件引用保持不变。

---

## 三、已提交的修复

| 提交 | 内容 | 测试 |
|---|---|---|
| `d340c917` | 迟到终态对账、安全目录、研发交接（此前会话遗留） | 类型检查通过 |
| `dc0a7187` | 归档移出仓库 + 目标修订 `kind` 补全 | 26 + 7 项通过 |
| `84bbc211` | 协议拒绝后允许新消息接续 + 绑定保存幂等 | **81 文件全过** |
| `dbb909a3` | 抽出 attention 接续判定为纯函数模块 | 81 文件全过 |

### 核心改动

**缺陷 7（`protocolRejected` 标记）**

```ts
let responseRejected = false
try { response = parseProjectOwnerPlanningResponse(responseText, frozen.context) }
catch (cause) { responseRejected = true; throw cause }
// 写库等后续步骤失败不置位
```

**缺陷 8（三处闸门统一）**

新增 `project-owner-attention-carryover-policy.ts`，会话层、调度器、认领闸门都静态导入：

```ts
export function decideAttentionCarryover(view: OwnerAttentionCarryoverView): 'blocked' | 'budget_blocked' | 'proceed'
```

抽成独立模块是因为 `conversation.ts` 已导入 `delegation.ts`，反向复用会形成循环依赖。

**缺陷 9（绑定幂等）**

```ts
if (current && current.carrierId === carrierId && current.workspaceId === workspaceId
  && current.ownerName === ownerName && ownerCarrierBindingMatches(current, facts)) return current
```

### 验收

新增 `project-owner-attention-carryover.test.ts`，独立成文件（避开主套件的全局并发闸门）：

```ts
await until(() => calls > before)
expect(calls - before).toBe(1)   // 恰好一次
```

---

## 四、核心问题：状态机缺少「失败后恢复」设计

9 个缺陷里有 4 个属于同一类：**系统假设操作会成功，一旦失败就进入不可逆终态**。

```
失败 → attention / stale / needs_reconcile → 卡死
                ↓
        需要改数据才能恢复
                ↓
        改数据破坏完整性哈希
                ↓
            彻底卡死
```

### 修复前后

| 终态 | 进入条件 | 退出方式 | 修复前 | 修复后 |
|---|---|---|---|---|
| `attention` | 协议拒绝（前缀不匹配） | 新消息接续 | ❌ 卡死 | ✅ 已修 |
| `stale` | 绑定 revision 漂移 | 幂等保存 / 重新确认 | ⚠️ 需操作 | ✅ 已修（幂等） |
| `needs_reconcile` | 应用重启 + 无终态证据 | 人工对账 | ❌ 无入口 | ⏸️ 未修 |

### 三条通用原则（本次修复的依据）

1. **协议拒绝 ≠ 运行失败** —— 前者是模型输出格式问题，可安全重试；后者需要人工介入。二者必须用显式字段区分，不能靠错误文案前缀。
2. **失败不应阻断后续消息** —— 旧请求保持原记录、不重试、不补造用量；新消息作为新请求正常处理。
3. **判定必须单一来源** —— 同一语义（「这条消息能不能发」）在三处各写一遍，必然分叉。抽成纯函数后物理上不可能不一致。

### 仍未解决

`needs_reconcile` 目前只能靠人工对账清理，**没有界面入口**。本次测试中我手工清了两次，每次都要复算 `integrityHash`。建议后续补一个受控的对账 UI。

---

## 五、测试方法说明

### 有效手段

- **直接查库**：`~/.gravitas/projects/paa.db`，绕过界面看真实状态
- **诊断日志**：临时插桩后从终端启动，捕获 `console.warn`（应用默认无日志文件）
- **哈希复算**：验证修改数据时完整性校验是否会被破坏

### 教训

- `bun test <多文件>` 会因 `mock.module` 全局污染误报，必须用 `bun scripts/run-tests.ts`（每文件独立进程）
- 手工改数据前必须复算 `integrityHash`，否则读取时被拒
- `~/.proma/agent-workspaces/proma-mit/project` 有 32 万文件，超过扫描上限 20000，会持续报错刷屏

---

## 六、下一步

### 6.1 验证修复（优先）

修复尚未在真实应用里跑通。需要用「做一个 5 年日记本」作为验收案例：

1. 打包安装
2. 在项目里发「继续」
3. 确认：新消息**恰好到达上游一次**，不再卡在 `attention`

### 6.2 验证「该问就问」

这是本轮测试**始终未验证**的核心能力。

建议做法：引入一个**有后果的歧义点**，例如「日记是否允许离开设备」。然后检查三件事：

| 检查项 | 判据 |
|---|---|
| Owner 是否产出合法问题 | `project_owner_management_questions` > 0 |
| 用户是否在受影响工作开始前看到它 | 问题消息时间戳早于派工 |
| 回答是否让同一项目继续走到评审与验收 | 不新建项目、不重置目标 |

这能区分三种情况：
- 模型选择不问 → 提示词或模型能力问题
- 问了但解析器丢了 → 产品缺陷
- 问了但 UI 没展示 → 前端缺陷

### 6.3 未修复项

| 项 | 说明 |
|---|---|
| `needs_reconcile` 无界面入口 | 目前只能手工对账，每次要复算 `integrityHash` |
| 绿地研发的验证限制 | 属正确安全边界，但错误信息应更早暴露 |

### 6.4 不建议现在做的

**状态机整体重构。** 本轮 9 个缺陷中 6 个已通过局部修复解决，剩下 3 个不构成重构理由。先把验收案例跑通，再评估是否需要动结构。

---

## 附录：诊断方法

见 `~/.claude/skills/electron-runtime-probe/`。核心是：**Electron 主进程 `console.*` 默认不落盘，必须从终端二进制启动才能捕获**。探针要带对象 ID，否则多项目并行时会张冠李戴（本轮踩过）。
