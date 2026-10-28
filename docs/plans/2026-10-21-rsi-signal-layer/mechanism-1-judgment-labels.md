# proma-mit 机制一（判定标签）最小改动字段方案

> 目标：把 owner（你）对 AI 员工产出的业务验收判断结构化采集，作为 self-evolution loop 的第一信号源。
> 设计原则：**复用现有表、不改现有流程语义、新增字段全部可空**；MVP 砍到一周内可上线。
> 依据：RSI 批次综述的 J-Zero 机制（构造性非对称：owner 修正版天然优于 agent 原版，是免费偏好信号）。

## 一、现状调研结论（2026-10-21 代码确认）

判定信号目前散在三层，互不打通：

### 层 1：AI 员工学习样本（已存在，最接近目标）

`agent_employee_learning_samples` 表（`apps/electron/src/main/lib/project-sqlite-store.ts`）：

| 字段 | 现状 |
|---|---|
| `execution_id` | UNIQUE，一次执行一条样本 |
| `outcome` | `accepted / changes_requested / failed / cancelled / manual_excluded` |
| `evidence_summary` | 执行摘要文本（≤4000 字） |
| `privacy_status` | `pending / sanitized / excluded`（人工脱敏流水线已存在） |
| `capability_version_ids` | 执行时的能力版本快照（版本化+回滚已有） |

**关键语义问题**（`agent-employee-service.ts` 第 1255 行，附原注释）：

```js
// 完成只产生待脱敏样本；业务验收仍以 project chain 的人工结果为准。
recordLearningSample(execution, 'accepted', summary)
```

即：现在的 `outcome='accepted'` 实际含义是 **"agent 执行跑完了"**，不是 **"你验收通过了"**。两者目前没有任何字段关联——这是本方案要补的核心缺口。

### 层 2：项目链人工验收（真正的 owner 判断发生处，已存在）

- **研发交付**：`development-delivery-service.ts`，员工只能交付不能验收，accept/reject 的 expectedActor 是人类 reviewer；交付 draft 绑定 `executionId`。
- **依赖交接**：`project-chain.ts` 的 offer/accept/return 三动作，退回时有 `receiptComment`（自由文本，无结构化标签）。
- DoD 逐项确认与交付版本冻结已存在。

### 层 3：能力健康观测（机制二的挂载点，已存在）

`getAgentEmployeeCapabilityObservations` / `buildCapabilityAlertsForAgent` 已有观测与告警基建——综述"机制二（噪声地板）"以后挂这里，本方案不动。

### 结论

不需要新建采集系统。**层 2 的判断结果回写到层 1 的样本上，再加原因标签，机制一就成立了。** MVP 只做到"研发交付"这一链路（因为它已经绑 executionId，改动最小）；依赖交接链路第二期做。

## 二、方案

### 改动 1：样本表加三列（migration，全部可空）

```sql
ALTER TABLE agent_employee_learning_samples ADD COLUMN owner_outcome TEXT;      -- business_accepted / changes_requested / rejected / pending
ALTER TABLE agent_employee_learning_samples ADD COLUMN owner_reason_code TEXT;  -- 五标签，见下
ALTER TABLE agent_employee_learning_samples ADD COLUMN owner_reason_detail TEXT;-- 自由文本补充
```

不改 `outcome` 列语义（保持向后兼容）：`outcome` 继续表示"执行是否跑完"，`owner_outcome` 表示"业务验收结果"。样本的完整语义 = 两列组合：

| outcome | owner_outcome | 含义 |
|---|---|---|
| accepted | business_accepted | 跑完 + 你验收通过（正样本） |
| accepted | changes_requested | 跑完 + 你要求修改（修正对候选） |
| accepted | rejected | 跑完 + 你拒收（强负样本） |
| accepted | NULL | 跑完 + 尚未验收（待判） |
| failed/cancelled | NULL | 执行本身失败（非判断信号） |

### 改动 2：五标签 taxonomy（验收动作时必选其一，仅在非通过时）

| code | 标签 | 对应 Co-Harness 归因 | 典型场景 |
|---|---|---|---|
| `wrong_direction` | 方向错了 | prompt 歧义 | 交付物做的事不是任务要的 |
| `missing_context` | 缺上下文 | 缺技能/缺信息 | 该问的没问，该查的没查 |
| `wrong_granularity` | 粒度不对 | 评测配置错 | 过粗（缺细节）或过细（迷失重点） |
| `preference_violation` | 违反偏好 | prompt 歧义 | 格式/风格/约定不符合你的习惯 |
| `execution_error` | 事实或执行错误 | 工具/MCP 错误 | 工具调错、结果算错 |

加第六个 `other`（自由文本进 `owner_reason_detail`）兜底，但 UI 上放最后且不强填。

### 改动 3：验收动作回写（打通层 2 → 层 1）

研发交付的 reviewer accept/reject 动作处理函数里（delivery 已绑 `executionId`）：

```
onReviewDecision(delivery, decision, reasonCode, reasonDetail):
  1. 现有验收逻辑不变
  2. 按 delivery.executionId 查 agent_employee_learning_samples
  3. UPDATE owner_outcome / owner_reason_code / owner_reason_detail
```

### 改动 4：验收面板 UI（最小交互）

现有验收界面上，非通过时弹出五个标签按钮（单选）+ 可选补充文本。通过时不打断（点通过即走，允许事后补标签但不在 MVP 阻塞）。

### 明确不做的（防范围蔓延）

- **修正对（agent 原版 vs owner 修正版）第二期做**：需要交付物版本 diff 引用，MVP 里用 `owner_outcome=changes_requested` 占位。
- 依赖交接链路的回写第二期做（要先解决 handoff 与 execution 的关联）。
- 不建任何自动训练/评测消费端——只采集，先攒 100 条人工看质量。
- Chat/Agent 会话内的 steer/追问信号不动（那是另一个入口，等样本质量验证后再扩）。

## 三、参数与验收标准

- **数据量目标**：4 周内 ≥100 条带 `owner_outcome` 的样本（按现有执行频率估算应可达）。
- **质量检查**（攒到 100 条时人工做一次）：
  1. 五标签分布是否合理（`other` 占比应 <20%，否则 taxonomy 有问题）；
  2. `changes_requested` 后返工交付是否最终通过（返工成功率是 agent 能力指标）；
  3. 每个 AI 员工的负样本率（关联已有 capability_health，超阈值的员工触发告警——这就是机制二的入口）。
- **隐私**：新字段走现有 privacy_status 流水线，脱敏规则不变。

## 四、与综述机制的对应

| 综述机制 | 本方案落点 |
|---|---|
| 机制一（J-Zero 构造性非对称） | owner_outcome + 五标签 = 免费偏好信号的采集端 |
| 机制二（RRSI 噪声地板） | 攒够样本后用 owner 判定率的历史波动定 δ，挂 capability_observations |
| 机制三（DarwinX 入主干契约） | 样本质量数据即 g(c) 的输入；capability 版本回滚已有 |
| 机制四（RSIAgent 因果记忆） | 第二期：修正对 + 条件化经验条目写入 agent 记忆 |

## 五、关键代码位置（实施时直接跳）

- 表定义/migration：`apps/electron/src/main/lib/project-sqlite-store.ts`（`agent_employee_learning_samples` 建表 + 既有 ALTER TABLE 迁移区块）
- 样本创建：`apps/electron/src/main/lib/agent-employee-service.ts` `recordLearningSample`（209 行；accepted 语义注释在 1255 行）
- 验收动作：`apps/electron/src/main/lib/development-delivery-service.ts`（accept/reject 入口；员工不能验收的约束在 9 行）
- 类型定义：`apps/electron/src/main/lib/project-types.ts`（`AgentEmployeeLearningOutcome` 446 行）
