# 现有数据积累复核与规划修正

核验日期：2026-10-28，时区 Asia/Shanghai。用户指出已有数据积累后，本轮直接只读检查 `~/.gravitas/` 的 SQLite、JSON、JSONL，并核对生产采集/评测/记忆源码。不调用应用初始化或迁移，不改变数据、开关或调度，不运行评测。统计是核验时点快照，应用仍可能继续追加。本文仅保留汇总，不复制会话正文、记忆内容、用户标识或凭据。

## 1. 修正结论

现有产品已积累多个月的运行/使用数据，也已有学习样本、评测成绩、审批后的记忆及人工验收事件。上一版没有检查这些真实记录，不能将“新增 owner_outcome 尚未实现”推导为“需要从零开始积累数据”。

应先复用历史观测数据，核查来源、关联、版本与质量，再增量采集缺失的人类业务判断。四周/100条只能用于新增标签质量观察，不应阻塞既有可靠性分析或采纳证据 UI。

## 2. 已确认的本地数据

| 数据源 | 本次统计 | 内容时间范围（北京时间） | 可以复用做什么 | 限制 |
|---|---|---|---|---|
| agent-sessions.json | 875 个索引项 | 2026-05-20～10-28 | 会话与 workspace/Runtime 等元数据关联 | 索引数不等于真实业务任务数；未逐条核验正文完整性 |
| telemetry/events JSONL | 24,568 条：工具调用23,551、会话结束930、笔记打开87 | 2026-09-15～10-28 | 使用分布、会话节律、工具使用基线 | best-effort 观测，不是成果质量/业务验收 |
| agent-spans 月度JSONL | 25,090 个唯一span：tool 24,167、task 923；ok 24,997、error 93 | 2026-09-10～10-28 | 工具/任务耗时、错误、父子调用关系；24,167条有parentSpanId | begin只入内存，end后落盘；崩溃可能缺未结束span；不能直接作为可靠性分母全集 |
| token-usage 月度JSONL | 32,931 条usage记录 | 2026-08-05～10-28 | 模型/Runtime/token和成本观测 | 条目不能直接加成任务数；成本来源与unknown仍需逐类核验 |
| runs 月度JSONL | 1,220,055 条事件；其中progress 1,218,254条 | 2026-08-08～10-28 | 运行过程/停等/终态关联和故障时间线 | 绝大部分是progress；有少量重复id；绝不能称为122万次任务或独立样本 |
| eval/benchmarks scoreboard | marketing-toolset 139条、computer-use 131条，共270条evaluation；810个case-run条目 | 2026-08-26～09-29 | 已有benchmark历史，支持先做来源/重复/版本审计 | 不能将270条全算真实Provider或独立有效基线，见第4节 |
| eval/traces | 45个trace文件，546条JSONL记录 | 2026-08-27 | 真实调用/评测细节的候选证据 | 时间跨度小；需逐记录辨别来源，数量不等于业务验收 |
| context-compaction-audit | 58条 | 2026-08-31～10-28 | Runtime/trigger/压缩后估计token与压缩频率基线 | 没有直接证明压缩语义保真 |
| proactive/runs.json | 66次记录：success 36、failed 30 | 2026-08～09 | 自动任务运行/失败与审批来源关联 | success是该运行状态，不等于人类业务通过 |
| proactive/approvals.json | 13条approved，全部memory_write，全部executionStatus=succeeded | 2026-09-24，同一批次 | 已有“提案→审批→记忆写入”真实落盘链 | 不证明验收自动生成记忆，也不证明持续学习质量 |
| memory items.json | 13条：fact2、diary4、sop2、preference3、correction2；全部有sourceRunId/sourceSessionId | 2026-09-24 07:10～07:11 | 现有记忆类别/来源/审批证据；无需新建记忆系统 | 全部同一个sourceRunId；useCount记录均0；不能据此声称持续使用或完全未召回 |
| learning_samples | 9条：accepted7、failed2；privacy_status全部pending；capability_version_ids全部[] | 2026-09-16～10-08 | 执行反馈样本已自动采集，可供人工补审/来源对账 | accepted不是人工通过；无版本归因；9条仅2条能关联现存agent_executions |
| 项目链 | 7个revision；最新payload内有2次local-user accept事件，当前交付物version2 accepted | 本轮核验当前数据 | 已有人类判断原始事件，可选择性重建判定信号 | 当前delivery关联sample存在，但execution记录已不存在；不能无条件回填完整可信正样本 |
| capability versions/audits | 两表当前均0条 | 核验快照 | 说明该默认profile未形成版本健康对比数据 | 不表示其他profile/分支没有能力版本 |

注意：875会话、930 session_finished、923 task span来自不同事件口径和保留周期，不能直接互算缺失率。应先定义session/turn/task/run的关联键和统计窗口，再分析覆盖。

## 3. 已经实际运行的功能与尚未接通的部分

- **已运行：被动行为采集。** telemetry-tracking已接入orchestrator的会话结束和AI SDK工具执行；AgentSpanSink按月存完整结束span；token与run日志持续到10月28日。
- **已运行：执行反馈样本采集。** agent-employee-service在完成、失败、取消路径调用recordLearningSample。本机已有9条；不能再写“学习样本从零建立”。
- **已有评测/演化机制及历史使用。** baseline、scoreboard、candidate/snapshot/accept/rollback、held-out结构均已有。历史设计文档也记载过真实模型演练；本轮仅确认本地成绩/trace存在及实现路径，未复验该历史实验。
- **已运行：审批后写记忆。** 13条memory_write批准与13条来源记忆对应同一批使用。新的工作是“人工验收→条件化记忆候选”的输入连接，而非记忆能力从零。
- **已发生：人类业务验收。** project_chain_revisions保留2次人工accept。缺的是标准标签与样本/交付版本关联消费，不能说没有业务判断数据。
- **仍缺：判断与版本健康的稳定闭环。** 学习样本全部pending且无能力版本；旧health无法从这些记录给出有效版本质量趋势。新增owner字段/标签仍未在默认数据库中出现。

## 4. 数据质量与来源缺口

### 4.1 评测有积累，但不能直接当生产质量趋势

270条evaluation包含810个case-run：只有9个case-run携带现存tracePath；另外801个没有trace引用。没有一条evaluation记录heldOut或judge身份。computer-use有116条分数60.33，marketing有110条分数21.67。重复分数可能来自固定规则、mock或相似运行，单凭重复不能断定污染。

当前主干仍有run-baseline-direct.test.ts和run-improve-direct.test.ts：使用mock delegate，通过commands写scoreboard，文件自身未设独立配置目录；标准scripts/run-tests.ts会统一注入临时目录，所以不能推断标准全量测试必然污染。按文件说明直接运行时，如果外部未隔离，则存在写入默认目录的路径。

结论：历史scoreboard需要按trace/请求记录/版本/来源分层；不能仅凭runtime.provider字段把mock delegate产生的成绩标成真实Provider结果。本轮未运行这些测试，也未删除/清洗原始数据。

本地`eval/auto-schedule.json`不存在。源码有启动时recoverAutoEvaluations接线，但该profile没有相应配置；不能说每周自动评测一直正常运行。`eval/runs`有1,852个目录却只有1个文件，也不能把目录数当已完成评测数。

### 4.2 学习样本与权威执行关联已断裂

9条样本仅2条能关联当前agent_executions；7条当前缺执行记录。源码存在删除任务时删除执行记录的路径，但本轮没有证明这就是这7条缺失的确切原因。

应在新增标签前增加“可关联/历史孤立/排除/待补证”状态或派生审计结果。禁止伪造缺失execution、补写能力版本，或把历史accepted直接改成人类通过。历史人工accept只有经actor、交付版本、snapshot/标准核验后，才能形成有来源的历史判断投影；无原因的判断保留reason unknown。

### 4.3 profile边界

上述主表统计来自默认`~/.gravitas/`，不是所有安装包profile相加。已读到的Owner Test旧profile仅有0条learning_samples、1～3条executions；部分其他隔离profile只读打开失败，未更改权限或尝试写入以解除。它们的记录未混入日常样本，也不能据此断言整个机器所有Owner记录都为0。

## 5. 落地规划调整

1. **把B0扩成历史数据复用包，预计2～3工作日。** 输出数据字典、关联覆盖率、真实/mock/unknown来源分层、旧评测trace可用率；从已有span/usage建立执行可靠性基线。原始数据不改写，不默认把个人数据提交仓库。
2. **把J1a前半改为既有判断重建与关联保全，预计1～2工作日，包含在判断采集包内。** 从项目链revision读已有人工accept/reject，保留actor/version/time；标记无法完整回连的历史记录；保证新事件不会再丢来源。人工确认后才补标签，不能让模型冒充历史判断。
3. **J1其余范围保留。** 新的人类判断标签与事务回写仍需实现；提供小批历史补审入口而非要求重新跑100次任务。4周/100条只约束未来标签质量观察，不是所有功能上线前置。
4. **Q1拆开。** 立刻消费已有span/usage作执行耗时/错误/成本观测；业务质量与能力版本改善继续以真实人验收、版本绑定、可比样本为前置。不把普通会话日志冒充能力版本样本。
5. **L1只补输入连接。** 已有审批、记忆分类和写入保留；新增验收事件→条件化候选及被否定经验关联，再核验实际召回/采用情况。
6. **安全/证据优先级不变。** 历史数据能缩短基线准备与回放设计，但不能替代当前构建隔离、撤权、终止和新鲜度验收。

修正后的首个交付是“现有数据基线与可复用样本清单＋新增人工判断链”，而不是“先新建采集，等待一个月”。整体24～36工作日估算不因日志量大自动缩短；先完成2～3日数据关联与来源审计再重估。
