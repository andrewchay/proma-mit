# proma-mit RSI 改造台账

> 建立：2026-10-21 GMT+8。依据：知识库（Obsidian Second Brain）《RSI 近期工作综述 2026-10 - 面向 OptiMed·proma-mit·brando 的 harness 改进》中面向 proma-mit 的迁移矩阵 + 当日代码调研。
> 定位：**不是新规划，而是给 controlled-autonomy（2026-10-12，暂缓中）准备的数据面与信号面**——那套规划定了治理原则（"模型提议，外部控制面决定"、"不能自行改写验收标准"），本台账回答"控制面依据什么信号做决定、判断数据存在哪"。
> 调研范围：`apps/electron/src/main/lib/` 只读，未改任何代码。

## 0. 一句话结论

**四个机制的架子在 proma-mit 里已经全部存在**（学习样本、健康告警、proactive 审批、记忆六类），缺的是同一件事：**owner 的业务判断没有被结构化地写进这些数据结构**。所以整个改造 = 一次字段级打通 + 两个 UI 触点，没有新系统。

## 1. 调研结论：现状与缺口矩阵

| 机制（综述来源） | 已有基建（代码确认） | 核心缺口 |
|---|---|---|
| 一：判定标签（J-Zero 构造性非对称） | `agent_employee_learning_samples` 表：每执行一条样本 + outcome + evidence_summary + 隐私脱敏流水线（pending→sanitized）+ 能力版本快照 | `outcome='accepted'` 实际含义是"跑完了"（`agent-employee-service.ts:1255` 原注释：业务验收以 project chain 人工结果为准）；**owner 验收结果无字段、无原因标签、样本与验收动作未打通** |
| 二：噪声地板（RRSI） | `getAgentEmployeeCapabilityHealth`：按版本算 reworkRate/failureRate/cancellationRate，样本不足（<5 条）时返回 null 不声称趋势；`buildCapabilityAlerts`：连续失败/返工尖刺/观测 stale 三类告警，哲学注释"只根据本地记录生成提醒，不自动判罪、不自动回滚、不调用模型" | 健康指标基于**执行 outcome 而非 owner 判断**（且 `changes_requested` 枚举值存在但**全代码库无任何写入点**）；阈值固定（0.5/3 次/21 天），无按员工历史波动估计的 δ；观察视图无"变化 vs 噪声"标记 |
| 三：入主干契约（DarwinX g>0 且 R≤δ） | **proactive 审批系统已完整**：agent 提案五类变更（memory_write/schedule_create/monitor_create/employee_capability_adopt/skill_create）→ owner 审批 → `proactive-approved-change-executor.ts` 执行（sha256 校验 + CAS 冲突检查 + 事务）；能力版本有 role/workspace 双 scope、父链、依赖图、回滚预览、审计表 | 审批是**无数据门禁的纯人工判断**：审批界面不展示该版本的健康指标，无最小样本量要求（role 级推广零门槛），无审批理由记录。达尔文契约的"证据面"缺失——权限结构已正确，缺的只是 g(c)/R(c) 数字 |
| 四：因果记忆（RSIAgent 条件-动作-结果） | 记忆系统：六类 kind（preference/correction/sop/diary/fact/unknown）+ confidence + sourceRunId/sourceSessionId + tags + 搜索召回；`asset-proposal-service`：成功运行 → workflow/skill 资产提案（纯本地结构化生成，人确认后入库） | 记忆写入只有两条路（agent 主动提案+审批、人工手建），**owner 验收判断不会自动沉淀为 correction/preference 记忆**；无"情境"字段（三元组的 condition 缺位）；负样本无标记机制（correction kind 有了但没有与 owner_outcome 的联动） |

### 与既有规划的关系（对齐，不另起炉灶）

- `docs/plans/2026-10-12-controlled-autonomy/`（暂缓中）：治理原则与本台账完全同构（模型提议/控制面决定、人工批准绑定版本、验收标准不可由 Agent 改写）。**本台账的四个机制就是该规划恢复实施时的信号层**；恢复时建议把本台账作为其"证据边界"章节的输入。
- `docs/plans/2026-10-07-ai-project-owner/`（AO-02 进行中）：owner planning 的 proposal_only 契约与本台账机制一共享同一数据源（项目链验收结果），不冲突。
- `docs/plans/2026-09-25-task-review-loop/`：验收环是其既有范围，机制一在其上加字段而非新流程。

## 2. 改造项分期

### P0 — 机制一：判定标签打通（设计已完成，见 [mechanism-1-judgment-labels.md](./mechanism-1-judgment-labels.md)）

**范围**：`agent_employee_learning_samples` 加三列（`owner_outcome`/`owner_reason_code`/`owner_reason_detail`）；研发交付验收动作回写样本；验收面板非通过时弹五标签单选（方向错了/缺上下文/粒度不对/违反偏好/事实或执行错误/other）。

**验收标准**：
1. 每条研发交付验收动作产生对应样本的 owner_outcome 写入（对账查询：验收记录数 = owner_outcome 非空样本数）；
2. 4 周 ≥100 条带标签样本；
3. 100 条时人工质检：`other` 占比 <20%，五标签分布无单一标签 >60%。

**不做**：修正对（P1）、交接链回写（P1）、Chat/Agent 会话信号（P2）、任何消费端。

### P1 — 机制三：审批证据面（依赖 P0 的数据积累，但 UI 可先行）

**范围**：
1. `employee_capability_adopt` 审批界面展示该员工对应 scope 的 capability health（已有函数，纯前端取值）：版本号、已判定样本数、返工率、失败率；
2. role 级推广加软门槛：已判定样本 <5 时界面显著提示"证据不足"（不阻塞，与既有 sampleSufficient 语义一致）；
3. 审批动作记录 `reason` 到既有 `agent_employee_capability_audits` 表（表已有 reason/actor 列，只需在审批流写入）。

**验收标准**：role 级 adoption 的审计记录 100% 带 reason；审批界面 health 数据与 `getAgentEmployeeCapabilityHealth` 输出一致（无第二套计算）。

### P1 — 机制二：健康指标换信号源 + 噪声标记

**范围**：
1. `getAgentEmployeeCapabilityHealth` 的 rework/failure 计算从"执行 outcome"切换到 P0 的 `owner_outcome`（rework = owner_outcome='changes_requested'，failure = 'rejected'）；执行失败单独保留为 executionFailureRate；
2. 告警阈值从固定值改为按员工历史波动估计（δ = 近 90 天已判定样本中通过率的滚动标准差；样本不足时回退固定阈值并标注）；
3. 观察面板在 capability health 卡片上加"变化是否超过噪声地板"标记。

**验收标准**：同一批历史样本，新旧指标并跑 2 周，输出差异报告（预期：owner_outcome 版本的告警更晚触发但更准——这是好事，写成验收预期而非 bug）。

### P2 — 机制四：验收判断自动沉淀记忆

**范围**：owner_outcome 落定后，自动生成记忆草稿（kind='correction'，负样本；'business_accepted' 且带 preference 类 reason 时 kind='preference'），带三要素：情境（project/task 上下文摘要）、动作（agent 产出摘要）、结果（owner_outcome + reason_code），confidence 初始 0.5，走既有 memory 审批入库；agent 执行时的记忆召回加入 owner 负样本过滤（被标记为错误的经验不召回）。

**验收标准**：记忆的 sourceRunId 可回溯到 learning sample；负样本记忆有明确的禁用标记且召回时被过滤。

### P2 — 修正对采集（机制一补齐）

**范围**：owner_outcome='changes_requested' 时，引导上传/指认修正版交付物，存修正对引用（agent 原版快照 + owner 修正版快照）。这是未来一切偏好训练/自动评审的最贵资产， intentionally 放最后——先有判断标签的量，再收修正对的质。

## 3. 依赖与顺序

```
P0 机制一（字段+回写+标签 UI）
 ├─→ P1 机制三（审批证据面；UI 部分不依赖 P0 数据量）
 ├─→ P1 机制二（换信号源，需 P0 数据；阈值估计需 ≥5 条/员工）
 └─→ P2 机制四（记忆沉淀，需 P0 标签质量稳定）
      └─→ P2 修正对（需 changes_requested 量足够）
```

关键路径是 P0 的数据积累速度——它只取决于你日常使用 AI 员工的频率，不取决于工程进度。工程侧 P0 约一周内可完成。

## 4. 风险与开放问题

1. **标签taxonomy 可能不准**：五标签是从 Co-Harness 归因树改造的，未经真实数据验证。缓解：P0 验收标准第 3 条（other<20% 且分布不畸）；必要时跑两周后改版，owner_reason_code 是可空 TEXT 列，改版成本低。
2. **样本量不足的员工**：多员工 × 多版本下，小样本员工的告警和门槛语义要靠"证据不足"状态显式表达，不能静默当作通过或失败（与 capability-alerts 既有哲学一致）。
3. ** owner_outcome 与 privacy 流水线的交互**：脱敏流程（reviewAgentEmployeeLearningSample）目前只碰 evidence_summary；新字段含 owner 自由文本（owner_reason_detail），须纳入同一脱敏检查面。实施时确认。
4. **controlled-autonomy 恢复时的归属**：本台账 P1 的审批证据面与该规划"受保护验证配置"章节有交叠，恢复实施时需做一次范围对账，避免双写。
5. **信号被博弈**：一旦 agent 知道自己的产出会被打标签，可能在产出文案上讨好标签（reward hacking 的微观版）。AIDE² 的告诫是监控分差趋势；这里对应的做法是定期人工抽检标签与产出的一致性（已列入 P0 质检）。

## 5. 关键代码位置索引（实施跳转用）

| 内容 | 位置 |
|---|---|
| 学习样本表 + 迁移区块 | `apps/electron/src/main/lib/project-sqlite-store.ts`（`agent_employee_learning_samples`，949 行起） |
| 样本创建 / outcome 语义注释 | `apps/electron/src/main/lib/agent-employee-service.ts`（`recordLearningSample` 209 行；1255 行注释） |
| 健康指标计算 | `apps/electron/src/main/lib/project-sqlite-store.ts:3327` `getAgentEmployeeCapabilityHealth` |
| 告警规则 | `apps/electron/src/main/lib/agent-employee-capability-alerts.ts` |
| 版本创建/采纳/CAS | `apps/electron/src/main/lib/project-sqlite-store.ts:3215/3239` |
| 审批执行器（五类变更） | `apps/electron/src/main/lib/proactive-approved-change-executor.ts` |
| 研发交付验收链 | `apps/electron/src/main/lib/development-delivery-service.ts` |
| 记忆服务 | `apps/electron/src/main/lib/memory-plugin-service.ts` |
| 资产提案 | `apps/electron/src/main/lib/asset-proposal-service.ts` |

## 6. 变更日志

- 2026-10-21：建立。完成四机制代码调研，结论"架子全在、缺 owner 判断结构化写入"；P0 设计定稿（mechanism-1-judgment-labels.md）。
