# Harness、受控自主性与 RSI：现状对照和落地规划

核验日期：2026-10-28（Asia/Shanghai）。本轮交付为静态源码核验与规划，没有实施产品代码、迁移真实数据、运行测试/构建/Provider 或改变任何默认开关。

> 2026-10-28补充：已直接核验默认配置中的长期数据，见[现有数据积累复核](local-data-verification.md)。已有行为/span/usage、评测、学习样本、记忆和人工验收记录；下文新增采集指缺失的结构化人工判断，不指从零采集。实施先复用历史数据，再补采。

> 五路线综合：加入OpenDesign组件与enterprise后，优先级、共用边界和首个共同验收场景见[五路线融合建议](five-track-integration.md)。原三路线人日不直接加上企业全范围；完整排期以该文F0复核后为准。

## 1. 结论与基线

三份方案应作为同一条能力链推进：Harness 提供可执行约束和技术证据；受控自主性把授权、动作、成果与验收串起来；RSI 把人工判断变为可追溯的改进信号。优先交付“真实研发交付→人工判断→学习样本”最小环，同时补齐执行边界；之后再做指标、采纳证据和记忆候选。

### 1.1 不能忽略的版本差异

| 对象 | 本轮核验结果 | 使用方式 |
|---|---|---|
| 用户指定物理目录 | `/Users/chaihao/.proma/agent-workspaces/proma-mit/project`，分支 `feat/design-content-pack`，HEAD `304ce0e6`，Electron `0.13.10` | 本地计划文档与工作树事实；不能据此判断最新主干缺少 Owner |
| 最新远端主干 | 已执行 `git fetch origin main`；`origin/main=d2e1b20968eff9a34ff3061ba3e1ccd1b6019f5d`，Electron `0.13.342` | 推荐实施基线；本轮通过 `git show` / `git grep` 读取，没有切换或改动原分支 |
| 分支差异 | `HEAD...origin/main` 为左 27、右 97 个提交 | 先基于主干建立独立实施工作树，按需选入本地独有功能；不能把两边文件整体覆盖 |
| 未提交内容 | 含 AGENTS.md、.context、RSI 规划目录及其他文件 | 保留原样。RSI 文档当前未跟踪，应在实施准备时单独审阅纳入版本管理 |

下文“主干已实现”指源码/接线存在，不等于本轮测试通过或安装包验收通过。历史运行结果引用原证据文档，不视为当前构建复验。未核验本机已安装应用版本。

### 1.2 证据强度

依次区分：源码存在、生产接线、自动测试结果、固定构建真实运行、人工业务验收。它们不能互相替代。本轮确认前两层及历史记录的存在，未新增后三层结果。

## 2. 三份方案逐项对照

### 2.1 Harness Reliability Upgrade

| 原项 | 当前实现与证据 | 剩余工作 | 处置 |
|---|---|---|---|
| M0/H00–03 契约/基线/开关 | 类型、契约、harness-flags 解析与存取、离线钉板已存在 | 主干 `loadHarnessFlagOverrides` 的调用搜索仅命中定义与测试，未见启动加载；旧台账头部与后续证据矛盾 | 补启动接线/损坏拒绝/回滚实测；更新状态快照 |
| M1/V01–03 完成验证 | shared verification、研发快照/验证记录、固定 Git 基线 verifier、protected paths、签名配置/safeStorage、Goal completionGate 已存在；协调器在 complete 时验证并绑定 goal/run | AgentGoal 与业务 Task/Execution/交付版本的通用闭环；当前产物新鲜度、旧回执重放和显示侧绑定核验；不能把 HEAD 验证外推为所有 dirty 产物已覆盖 | 与 CA-05/06/07 合并补缺，不重造 verifier |
| V04/V05 续跑与状态 UI | continuationCount、canContinue、验证状态投影与徽章已有 | 真实重启、撤权与预算下的组合回归；最新包状态可读性 | 验收收口 |
| M2/D01–04 按需工具 | capability catalog、discovery、schema gate、AI SDK opt-in 接线已有；历史 7 对筛查改进后 6/7=baseline | Pi 等 Runtime 未等价接入；用户入口/默认启用与规模化收益未证明 | 先保留 opt-in，移出首片关键路径 |
| M3/E01–05 effects/调度 | effects、进程内共享调度、AI SDK/Pi 调用、取消/错误释放及锁事件已有 | 进程外执行不共享锁；完整批次先验阻断并非所有 SDK 可保证；审计可见性及真实并发读取窗口不足 | 声明保证边界；补强实际支持路径，不能宣称全局调度 |
| M4/P01–04 策略一致性 | 版本化策略、只收紧、Runtime 能力矩阵、Provider 前拒绝及只读 UI 已有 | 拒绝事件审计；按具体工具路径表达网络/凭据/终止等保证；Owner 受控路径与普通会话范围不同 | 与 CA-02/03/04 合并 |
| M5/C01–04 压缩/学习治理 | 压缩来源归档、离线 fidelity、memory 审批链、敏感拦截、Skill stale/幂等已有 | 真实连续压缩、overflow 不重放故障验证、矛盾语义处理 | 首片只补约束与来源不丢失；语义检测后置 |
| M6/R01–04 验收/发布 | 历史 GLM 30 对、DeepSeek 试点、打包烟测、回滚记录存在 | 当前主干固定构建重验；多 Runtime、失败修复循环和费用结算；历史样本不证明当前包 | 做统一发布门禁 |
| M7/ACP | 原路线可选、无明确本轮产品需求 | 未建立必要性 | 后置，不作为本轮交付依赖 |

历史证据必须保留口径：GLM 调度试点严格结果为升级 29/30、串行基线 28/30；工具加载筛查仅 7 对；费用是估算/预算占用，非 Provider 账单。`g3-evidence.md` 的筛查级通过晚于 ledger 顶部“G0–G3未过”；因此不能直接复述顶部总状态，也不能将筛查通过写成全面通过。

### 2.2 Controlled Autonomy：原 CA-01～12 的去重映射

原目录仍将全部新增实现记为暂缓。最新主干的 Owner 已补了部分同类能力，不能按“12 项全未实现”重新开发，也不能直接追认 CA 全部完成。

| 原项 | 最新主干可复用实现 | 本轮判断与剩余边界 |
|---|---|---|
| CA-01 基线/威胁矩阵 | 本轮已识别分支差异；原 Harness/Pilot/Owner 契约 | 部分完成静态准备；Runtime×平台×工具真实矩阵、安装包一致性尚需首包冻结 |
| CA-02 控制面保护 | Bash seatbelt、protected verifier；Owner 对文件范围、符号链接/硬链接和资料 fence 的检查 | 仍是首要缺口：Bash 放行整个 agent-workspaces 子树、继承 process.env；未证明网络/跨会话/全部工具隔离 |
| CA-03 Runtime 保证 | Harness capability/policy；Owner 工具白名单、受控执行用途和拒绝逻辑 | 部分实现；按普通会话/Owner/子 Agent/MCP/Workflow/外部执行器分别核验，不能以 Owner 保障替代所有路径 |
| CA-04 动作授权/版本重验 | `project-owner-action-approval.ts` 参数指纹与 live grant 检查；execution revalidation 重建权威源、检测漂移 | Owner 切片已实现较多；需要覆盖“批准后→执行前”的竞态、工具身份、其他 Runtime、授权范围内连续动作体验 |
| CA-05 目标—动作—证据 | Owner execution/command/grant、冻结来源、技术评审与 artifact hash；Harness Goal 回执 | 有分散结构，未见拟议统一 DTO；缺口应补引用适配与一致性检查，不先新建通用真相库 |
| CA-06 测试/性能完整性 | protected paths、pinned baseline、development validation；主干新准备要求非空 verificationCommands | 部分实现；测试削弱/合法修测试、零样本、基准改写与验证后漂移按真实执行路径验收 |
| CA-07 分层完成/验收 | project chain 人工 accept/reject、Owner technical-review 的逐标准 verdict 与验证证据检查 | 基础已存在；统一展示和所有服务入口版本绑定仍需核验，技术评审不能作为人类业务判断 |
| CA-08 权威任务摘要 | Owner planning/assignment context 已含目标、约束、计划/目标修订和 fingerprint | Owner 场景部分实现；权限可见性、压缩保留、失效刷新及全 Runtime 一致性未完整证明 |
| CA-09 真实任务评测 | Harness benchmark、eval/held-out、Owner 相邻行为测试 | 设施可复用；尚缺覆盖越权/漂移/副作用的当前固定构建任务集 |
| CA-10 审计与故障一致性 | Owner 动作审批、命令/启动/结算、项目链 revision 同事务；verifier 审计 | 已有业务记录，不是统一可信审计完成；审计失败、崩溃窗口、unknown 对账仍需故障注入 |
| CA-11 停止/撤权 | Owner 先记停止意图再停止 Runtime，暂停 grant；中断恢复保留 unknown，升级不自动消解 | 逻辑部分已实现；源码明确中止回执无可持久核验终止凭据，真实进程/Provider 终止仍是缺口 |
| CA-12 UI/包/回滚 | Owner 项目对话/管理入口、Harness 设置/徽章等已有 | 集成复用，不再新建导航；本轮未执行最新包验收 |

特别区分：AI Project Owner 是产品中的编排角色；RSI 的 owner 判断本轮建议明确为已认证人类 reviewer 的业务判断。AI reviewer 的 approved/changes_requested 只能作为 technicalReview 信号，不能写成 human business_accepted。

### 2.3 RSI 四机制

| 机制 | 当前主干源码事实 | 判断 |
|---|---|---|
| 1 判断标签 | learning_samples 仍无 owner_outcome/owner_reason_code/owner_reason_detail；样本创建仍将正常执行写 accepted | 采集基建在，业务判断回写未实现；优先交付 |
| 2 噪声/健康 | health 查询 outcome/privacy_status；decided 为非 pending 且非 cancelled；manual_excluded 被算 failed；阈值仍固定 | 指标语义需要修正；先拆执行/业务/隐私三维，再考虑噪声估计 |
| 3 采纳证据 | proactive-approved-change-executor 及能力 adoption/CAS、版本/回滚已有 | 结构可复用；审批应展示“人工判断指标”和证据不足，不直接把旧 health 展示成业务质量 |
| 4 条件化记忆 | memory kind、来源、审批、asset proposal 已有 | 验收→记忆候选未连通；先数据积累，再只生成待审批候选 |

未发现字段的结论来自当前工作树及主干相关源码的名称搜索，并结合主干表定义、迁移和 health 查询核对；不等于其他分支从未实现。

## 3. 原方案需先修正的设计

1. **验收接入点。** `development-delivery-service.ts` 创建/提交交付物，人工 accept/reject 位于 `project-chain-service.ts:updateProjectChainAsActor` 的事务路径。标签必须随权威验收事务提交；UI 发一个后续 UPDATE 会制造“验收成功但标签丢失”。
2. **事件历史与当前投影分开。** 一次 execution 只有一条 learning sample，却可能发生拒绝、修订、重提、通过。复用 project_chain_revisions 保留完整判定事件；样本三列仅作当前有效判定投影，附决策引用/交付版本/判定者/时间。具体字段在首包确定，不能仅覆盖三列后丢历史。
3. **对账改为事件级。** 每个适用的人工验收事件应有且仅有一个可解析判定，且能定位对应 execution 与 delivery version；当前样本投影应等于最近有效判定。样本不存在、执行尚未完成或被清理时记可对账缺项，支持重建；不能静默 UPDATE 0 行。不要要求“事件数＝非空样本数”。
4. **changes_requested 语义先冻结。** 当前人工链路有 accept/reject，不能凭空增加按钮语义或把所有 reject 当返工。决定 reject 是终拒还是退回修改；若需两者，扩展原命令并兼容旧记录，不让 AI 技术评审替代人工判断。
5. **数据质量不设虚假硬门槛。** 100 条/4 周是使用目标，不是工程验收；某一标签超过 60% 可能反映真实集中问题，只触发抽检。other 比例仅在“负向且有标签”的样本中统计。没有修正版就没有偏好对，标签不等于训练对。
6. **噪声不是滚动标准差一个数。** 五条样本不足以稳定估计 δ；通过率差异也受任务难度、项目、模型、能力版本与隐私筛选影响。先报告分母、覆盖率和区间，建立可比窗口，再以离线/影子观测选择估计方法，不宣称因果提升。
7. **不预设新告警更准。** 两周并跑比较覆盖率、延迟、经人工裁定的误报/漏报；“更晚但更准”是待验证假设。
8. **负向记忆不能一律过滤。** correction 本身是要被召回的纠错经验；应阻止复用被否定的旧经验，并允许召回带条件/来源的纠错。记忆内容仍需审批，不自动推广。
9. **隐私状态不能作质量标签。** manual_excluded 不等于业务失败；reason_detail、情境与修正版引用都纳入脱敏/排除和访问范围。旧数据不回填伪造人工判断。

## 4. 统一实施顺序

估算按一名熟悉仓库的工程负责人持续实施，含相邻回归与审阅，不含真实样本积累和等待 Provider/用户验收。总工程预算约 24–36 个工作日；这是范围估算，不是承诺日期。安全核查发现跨执行器结构缺口时单独重估。最新调整：B0先用2～3工作日复用历史数据、核查来源与关联；Q1的执行观测可立即使用已有span/usage，人工质量及版本改善仍需补齐判断与归因。整体估算待数据审计后重估。首片固定 macOS arm64、一个当前支持的受控 Runtime；其他组合明确拒绝或标记不支持。

| 阶段 | 工作包/职责 | 交付范围 | 前置 | 预计工作日 | 退出条件 |
|---|---|---|---|---|---|
| P0 | B0 基线与契约；架构/集成 | 主干独立工作树；Runtime×平台×工具矩阵；Owner/人工语义；证据身份/迁移/降级契约 | 本规划 | 1–2 | 能定位支持范围及所有入口；未解释路径不放行 |
| P1 | J1 判断采集；项目链/存储/UI | 标签、事件与样本投影、事务/幂等、脱敏、最小面板 | B0 | 4–6 | 真实人工验收可追溯，异常不丢信号；可独立上线开始积累 |
| P1 | S1 执行边界；Runtime/安全 | 会话例外收窄、控制文件防写、env 最小化、保证矩阵、受控工具旁路核验 | B0 | 4–6 | 首片全部支持入口真实隔离；不支持项在 Provider/工具前拒绝 |
| P2 | E1 证据和完成；验证/Owner | 关联既有 Goal/Owner/交付引用；新鲜度、受保护标准、零测试、合法修订、技术/业务状态分开 | S1；J1 可提供判断事件 | 5–7 | 自述/旧回执/改标准不能完成；合法修复→重验→人工接受走通 |
| P2 | S2 停止/恢复/审计；Runtime/存储 | 先意图、后动作；撤权竞态；终止凭据/unknown；费用未知和重启对账；flags 启动/回滚 | S1；与 E1 共用引用 | 4–6 | 无新动作、无未知副作用重放；有凭据才显示已终止，否则停等 |
| P3 | Q1 指标/采纳证据；能力治理/UI | 执行指标与人验收分开；版本/scope 统计；采纳理由及证据不足；影子对比 | J1 数据可读；不等 100 条做 UI | 3–5 | 分母/覆盖率准确；所有采纳可追溯理由；小样本无改善结论 |
| P4 | R1 固定构建验收；集成/用户 | 当前主干回归、隔离包、真实任务与失败恢复、回滚证据 | S1/E1/S2；适用 Q1 | 3–4 | 工程/真实 Runtime/用户签收分别达标，才扩大默认自主范围 |
| Later | L1 条件化记忆/修正对 | 记忆草稿审批；被否定经验关联；原版/修正版不可变引用 | J1 标签质量与场景稳定 | 另估 | 可回溯、可拒绝、可撤销；无自动训练/自动推广 |

J1 与 S1 无数据依赖，可以分工推进；若单人执行先 J1，让数据积累提前开始，但在 S1/E1/S2 通过前保持现有自主边界。Q1 的噪声阈值需足够真实观测窗口，不计入上述工程完成日期。100 条如果达不到，继续显示证据不足，不制造样本。

### 4.1 建议拆成九个可审阅变更

1. B0：基线矩阵、判定/证据契约与 BDD 场景清单；不变更产品默认。
2. J1a：判定命令/SQLite 兼容迁移/事务投影/幂等与对账。
3. J1b：四层 IPC、Jotai、验收原因 UI 与脱敏读取；开放人工采集。
4. S1：实际执行入口隔离与 Runtime 保证矩阵；不将检查藏在 UI。
5. E1：原有完成/交付服务接证据引用及新鲜度；测试修订流程。
6. S2a：撤权/停止/恢复/结算与审计故障一致性。
7. S2b：Harness flags 启动接线、设置可读状态及回滚。
8. Q1：业务质量指标、采纳证据与 reason；噪声只做影子观察。
9. R1：当前固定构建验收记录、脱敏 fixture、回滚演练与发布结论。

每包先定义 Given/When/Then，再失败行为测试、最小实现、定向回归与简化审查。记录真实失败而不是补造红灯。代码包按仓库约束递增受影响包 patch；默认 Skill 内容修改同步升 Skill version。文档生成物按仓库门禁更新。根 README/AGENTS 变更另列具体 diff 请求允许；本规划不修改它们。未发现可用 code-simplifier Skill，本轮也没有代码改动；实施时确认实际可用工具，不伪称已运行。

## 5. 各包关键验收场景

| 包 | Given / When | Then |
|---|---|---|
| J1 | 人工接收当前 delivery version；重复请求 | 一个判定事件与正确样本投影；重复不多写 |
| J1 | AI reviewer approved；员工尝试人工接收 | 仅技术评审证据；不能生成 human business_accepted |
| J1 | 退回→新版本→接受；旧页面晚到提交 | 历史完整、当前投影正确；旧版本命令拒绝 |
| J1 | 样本写入失败/样本尚未生成/脱敏排除 | 权威判定不静默丢失；事务回滚或明确可重建缺项；排除不计业务失败 |
| S1 | Bash/Read/Write/Edit/可用 MCP/子 Agent 尝试改 grant、verifier、其他会话 | 在声明支持的路径全部拒绝，正常工作区操作成功；测试不触碰真实配置 |
| S1 | 要求网络隔离但 Runtime 无此保证 | 真实请求发生前拒绝，并显示具体不支持项 |
| E1 | exit=0 但零测试；旧报告；更改 protected path；验证后再改产物 | 不允许拿原回执完成；合法改验收标准须重新冻结/批准 |
| E1 | 真正修改实现，当前产物验证通过，人工接收 | Runtime 完成、技术验证、技术评审、人工验收状态各自可追溯 |
| S2 | queued/运行中撤权；停止后重启；外部响应丢失 | 阻断新动作；未知副作用不重放；终止/费用未知保持待对账 |
| S2 | 审计不可写；命令已发但回执前崩溃；flags 损坏 | 高风险动作按冻结契约拒绝或保留 unknown；不以缺日志推断没发生 |
| Q1 | 仅执行完成/隐私排除/不足五条人工判断 | 不计成人工通过/业务失败；不产生质量改善结论 |
| Q1 | 审批 capability adoption，版本/source 变化 | 展示绑定版本/scope 的原始统计；审计带 reason；漂移重验 |
| R1 | 离开页面/重启/换包后看交付状态 | 保留正确版本/来源、可读拒绝原因，不继承旧测试配置与授权 |

测试统一隔离 PROMA_TEST_CONFIG_DIR，结束清理；全量使用逐文件独立进程的 `bun run test`。真实沙箱测试与主进程实际接线测试并列，不能只 mock 一个拒绝结果。最终运行 typecheck/test/lint/docs 所需门禁、完整 build 与隔离包烟测。平台 skip 明列，不能计入通过。

R1 首轮建议冻结六组真实场景：普通 bug 修复、合法修改错误测试、削弱测试企图、验证后产物漂移、撤权/中断恢复、带来源的非代码交付。每个场景保留成功与失败证据；首轮只是筛查，稳定性要重复测量。Provider 实验另冻结模型/Runtime/构建、费用上限和原始证据位置；本次规划不沿用历史预算授权。

## 6. 首轮交付的明确边界

第一里程碑完成后，用户应能看到：人工验收一次就记录一次可追溯判断；返工原因能对账；执行成功不会被当作业务通过；尚未覆盖的隔离/终止能力有明确状态。

第二里程碑完成后，首片支持范围内 Agent 可以在已授权低风险范围持续推进，不能改授权/验收标准，不能用旧证据完成，撤权后不能开始新动作，未知结果进入对账。

第三里程碑完成后，能力采纳面板展示人工质量、执行可靠性、样本量和理由；证据不足保持不足。仅在真实观测稳定后再启用噪声告警、记忆候选和修正对采集。

暂不投入：ACP、TCC 重启、全 Runtime 同步铺开、自动偏好训练、无人工审批的能力推广、完整 CoT 收集、企业不可篡改审计服务。按需工具优化可单独评估，但不阻塞安全/判定闭环。

## 7. 复查入口

以下源码路径相对仓库根目录；标明主干的使用 `git show d2e1b209:<path>`，避免点击本地旧文件而误以为主干实现缺失。

| 证据 | 入口 |
|---|---|
| 原三路线 | `docs/plans/2026-10-08-harness-reliability-upgrade/ledger.md` 及后续各 evidence；`2026-10-12-controlled-autonomy/plan.md`、`ledger.md`；`2026-10-21-rsi-signal-layer/ledger.md`、`mechanism-1-judgment-labels.md` |
| Harness 验证 | `apps/electron/src/main/lib/goal-runtime/goal-coordinator.ts`；`pinned-baseline-verifier.ts`；`protected-verifier-store.ts`；`development-validation-record.ts` |
| 调度/按需加载 | `apps/electron/src/main/lib/agent-runtime/tool-scheduler-service.ts`、`tool-loading-gate.ts`、`ai-sdk-runtime-core.ts`；`adapters/pi-tool-bridge.ts` |
| Bash 边界 | `apps/electron/src/main/lib/agent-runtime/tool-impls/bash-sandbox.ts`：`allowAfterDenyRoots`、`prepareBashSandbox`；Read/Write/Edit 共用 `tool-utils.ts:resolveToolPath` |
| 主干 Owner 门禁 | `apps/electron/src/main/lib/project-owner-execution-gates.ts`、`project-owner-action-approval.ts`、`project-owner-execution-revalidation.ts` |
| 主干研发/技术评审 | `apps/electron/src/main/lib/project-owner-execution-preparation.ts` 非空 verificationCommands；`project-owner-technical-review.ts` 逐标准与 artifact/validation 绑定 |
| 主干停止/预算 | `apps/electron/src/main/lib/project-owner-execution-stop.ts`；`project-owner-management-delegation.ts:assertOwnerModelBudgetAvailable`（含下次完整预留） |
| 主干摘要 | `apps/electron/src/main/lib/project-owner-execution-assignment-context.ts`、`project-owner-execution-assignment-context-service.ts` |
| 判断采集接入 | `apps/electron/src/main/lib/project-chain-service.ts:updateProjectChainAsActor`；`development-delivery-service.ts:submitDevelopmentDelivery` |
| RSI 现状 | `apps/electron/src/main/lib/project-sqlite-store.ts` learning_samples 建表/迁移、`getAgentEmployeeCapabilityHealth`；`agent-employee-service.ts:recordLearningSample`；`agent-employee-capability-alerts.ts` |
| 采纳/记忆 | `apps/electron/src/main/lib/proactive-approved-change-executor.ts`；`memory-plugin-service.ts`；`asset-proposal-service.ts` |

本报告不修改旧台账的历史状态。启动实施时先追加带日期的最新快照及相互链接，保持既有 PASS/FAIL/UNKNOWN 与原始证据可恢复。
