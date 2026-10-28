# 2026-10-26 Owner RFC / ledger 诊断

## 基线与边界

- 源码：`/Users/chaihao/.codex/worktrees/owner-main-integration/project`
- HEAD：`d84508f8`，Electron 0.13.332。
- 工作树仅 `owner-real-chain-smoke.ts` 有原有未提交修改：补 verificationCommands、扩大浏览器检查、补 reviewEvidence 汇总。
- 依据：`owner-shared-workspace-rfc.md`、`ledger.md`、实际源码与定向离线测试；两个协作审查交叉验证。
- 不改源码、不写真实 profile、不读取/展示凭据、不调用线上 GLM、不执行删除实验。仅写本次会话诊断文档与测试日志。
- 本轮测试：13 个文件，227 pass / 0 fail。采用 scripts/run-tests.ts 逐文件隔离运行。不是本轮全量回归，也不是实际产品闭环证据。

## 结论

纯文本真实执行与独立评审的局部段已有 ledger 证据；研发型文件写入与额外浏览器检查也有真实记录。完整产品闭环（Owner 自主推进→正式验证→准确评审→Owner accepted→原对话交付→可定位成果）仍未证明。

最重要的根因不是“员工一定要拥有 Shell/浏览器”。系统已经有 Executor 完成并可信结算后自动跑验证的能力。当前已提交研发冒烟漏填冻结 verificationCommands，直接浏览器检查又不进入正式证据链；因此空 validations 应先从冒烟输入与入口错误核对，不能直接判为能力缺失。

## 需求—实现—证据

| 要求 | 当前实现 | 证据等级 |
|---|---|---|
| 用户只对接 Owner，员工只读监控 | .309 已实现；OwnerEmployeeMonitor、ownerReadOnly、普通发送入口拦截 | 源码与浏览器 BDD；本轮相关监控测试通过，真实 UI 待证 |
| 等待 Owner 30 分钟；等待用户不因时间作废 | pending_owner 到期；discussing_user 只检查授权 | 已实现、离线测试通过；重启后用户待决对象保留语义有缺口 |
| Owner 预算已用＋预留≤总预算20% | 有20%检查，但只看旧累计，排除本次请求；unknown有usage时估价并归 settled | 与 RFC 硬公式及 unknown 保留要求不一致 |
| 系统正式研发验证 | Executor completed/settled 后调用 runOwnerDevelopmentValidations，按冻结白名单运行浏览器或argv | 已有生产入口，离线验证服务测试通过；修正输入后的真实链待证 |
| 评审基于准确成果与运行回执 | 正式保存检查验证命令、快照、validationId；approved要求 passed/fresh | 门禁实现存在；completed不代表保存成功，.332四次准确落库状态未独立取证 |
| 可重建状态投影 | 六域粗摘要，当前只观测，不控制模型调用 | 简单删除重建 hash 测试已存在；九域/CAS/乱序漏事件补偿为未完成 proposal |
| 超时与停止、重启不重放 | 超时结束AskUser；用户主动停止另有Runtime stopper；恢复保守stale/unknown | 自动超时未调用停止链；真实停止证明仍缺 |
| 最终验收、交付与文件定位 | accepted动作和delivery均有门禁 | 当前冒烟未跑；worktree定位和成果保留仍缺 |

## 主要发现

### 1. 高：研发冒烟输入漏验证白名单；不是系统没有验证能力

证据（源码路径相对 apps/electron/src/main/lib）：
- `owner-real-chain-smoke.ts:276–284`：HEAD preparation 的 developmentScope 未填 verificationCommands。
- `project-owner-execution-source.ts:121–138`：公共 preparation 入口允许该字段缺省。
- `development-validation-service.ts:179–180`：冻结命令为空即抛错。
- `agent-employee-service.ts:1438–1446`：完成后已有正式自动验证入口；错误仅warn保留。
- 未提交diff补白名单，但不能当作HEAD或固定包已验证证据。

结果：宽松准备入口接受了后续验收无法使用的研发任务。应先明确兼容无验证命令的历史路径是否必须保留；新自主研发路径应尽早说明阻断，而不是先付费执行再在评审落库拒绝。

### 2. 高：completed、评审落库与业务批准被冒烟/ledger混淆

- `agent-employee-service.ts:1416–1435`：先结算保存execution终态，后保存技术评审；保存失败只warn，不改completed。
- `project-owner-technical-review.ts:294–300`：无冻结验证命令时拒绝所有研发评审保存，包括模型的non-approved结果；并非“四次必然是不通过回执”。
- `owner-real-chain-smoke.ts:176–182,312–318`：report的status来自执行，verdict缺省允许；不等待Owner accepted/delivery。
- 本轮未取得四次历史SQLite/原始日志，不能断言每次模型verdict或评审实际落库。

正确状态至少分：Runtime completed / command settled / review_recorded / review_verdict / quality_accepted / delivered。需要持久评审拒绝原因，而不仅console.warn。

### 3. 高：手动浏览器检查是旁路，不能供正式评审/验收采信

- `owner-real-chain-smoke.ts:302–309`：直接调用runOwnerRuntimeBrowserAssertions，仅写report.browser。
- `development-validation-service.ts:123–141,188–217`：正式验证保存attempt、execution/snapshot绑定、结果和原始输出hash。
- `project-owner-development-artifact.ts:223–245`：Reviewer只读确定性validationId对应正式回执。

直接浏览器检查确实能抓bug，但该结果并未因此进入正式评审输入。扩大直接检查数量不会解决正式证据绑定。

### 4. 高：20%预算实现是“事后停止”，不是已批准硬占额上限

- RFC §7.1：spend + reserved <= floor(projectBudget*20%)。
- `project-owner-management-delegation.ts:141–151`：只看已有占额，尚有1 micros也允许发下一笔。
- `:378–393`：写新claim前检查旧总额；`:414–415`：发送前排除自身。
- 测试`:440–443`：预算2,000,000，上限400,000，已有399,999仍放行。

系统项目总预算仍另受门禁，不等于项目总额无限消费；但Owner20%可被单次请求突破。解决包络过大需要用户决策或缩小下一请求包络，不能把实现取舍解释成已批准放宽。

### 5. 高：unknown成本被估价缩减，并标记“已结算”

- RFC §3.2/7.1：未知费用不能被本地估价覆盖，保留占额。
- `project-owner-management-delegation.ts:163–185`：receipt仅JSON.parse；runtime_reported优先，否则用token与当前审价估计，min(estimate,reserved)，settled=true。
- `:189–201`：估价纳入ownerModelSettledMicros。

原始成本未知和项目保守总额未必被改写，但Owner比例账与已结算显示采用不同口径。原始回执读取路径也没有复用完整性校验读取器。建议区分reported/estimated/reserved_unknown并用冻结价格及经校验回执，不静默把estimate当settled。

### 6. 高：停止与重启等待语义仍不完整

- `project-owner-employee-interactions.ts:184–209`：到期仅deny原等待、stale、说明；没有实际调用停止链，给员工的提示反而允许继续或结束。
- `:235–250`：内存Promise丢失时，discussing_user同样变stale；历史文本仍在，但原待决状态不再可继续投递。
- RFC §6.3/13.3：停止意图不等于已停；等待用户应保留。正确方向不是重建旧Promise，而是保留用户待决对象与执行通道失联这两个独立状态。
- 用户主动取消已有持久意图与Runtime stopper，不能笼统说所有停止“只有记录”；但真实持久停止证明仍未完成。

### 7. 高：会话删除可移除研发成果与证据

- `main/ipc.ts:1873–1885`：DELETE_SESSION清理权限/AskUser后直接调用deleteAgentSession，未检查Owner业务会话/验收引用。
- `agent-session-manager.ts:468–505`：删除会话消息与整个session目录。
- 该目录包含source worktree、冻结快照、正式验证结果。

只读监控不等于删除受保护。普通会话删除入口仍可销毁Owner的唯一成果/证据；本轮只读确认代码路径，未执行删除。应先建立成果引用保护或独立交付归档与显式删除边界。

### 8. 中：worktree交付定位与保留缺失

隔离worktree是设计，路径与baseCommit有绑定，并非写入失败。Owner面板/交付内容没有明确成果目录入口；应用回仓库是另一条人类研发链，不应自动等同Owner accepted。现有冒烟脚本finally删除临时profile，worktree会成为prunable；原始证据必须在清理前导出到独立持久报告目录。

### 9. 中：投影不是完整事件增量引擎

`project-owner-state-projection.ts:48–66`只计数及MAX revision：追加交互历史pending行会累加，执行只统计终态数量，同数量事件替换不能识别；`99–110`每次覆盖dirty，无CAS。当前仅观测，所以不是现行授权漏洞。不能把它当成九域语义更新门禁或全部OI通过。

### 10. 文档：唯一当前入口同时含相互矛盾的状态

- ledger顶部仍写源码.328、员工发送前失败；§.329–332已经记录真实执行与评审。
- RFC §11/13.5仍写20%与用户等待分离未实现；后续ledger已记录.314/.315实现。
- RFC阶段表把OI10称事实/说法；不变量表OI10实际是预算。
- 顶部说缺简单删除重建hash测试，源码test:51–57已经测过；更复杂重建与乱序补偿仍缺。
- proposal整体未批准，仅若干已确认决策和分片有实施记录，不把未批准九域设计视作全部已承诺功能。

## 必须纠正的过去判断

- “员工没有工具，因此研发验收永远无法有证据”不成立：已有主进程自动验证入口。
- “4次completed应当都是non-approved”无证据：可能没有任何成功保存的评审回执。
- “缺口2优先于缺口1、研发永远死锁”表述过度：当前冒烟缺白名单会阻断；不是所有合法配置路径已证明必然失败。
- 只读监控已在.309落地，不能继续列为未实现。
- 过去猜DeepSeek输出上限导致No output generated不能作为确定根因；ledger .331已记录至少一类是命令预算无法覆盖逐请求预留。

## 下一步

先做离线正式链路对照，不增加员工Shell权限。核对带冻结命令的Executor完成→自动验证→正式回执→Reviewer快照→准确评审表行。加上失败/缺证据不能交付的反例，再准备保留原始证据的固定包GLM测试。

线上模型不能验证硬预算公式或清理生命周期风险；这些应先用确定性测试/用户决策处理。需要线上的是模型产出质量、多轮Owner/员工互动、无人追加消息下的完整交付。

后续测试授权与验收计划：`.context/plan/owner-rfc-validation-20261026.md`。
