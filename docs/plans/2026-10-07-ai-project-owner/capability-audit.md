# AI Owner 能力核验：第一批源码入口

核验日期：2026-10-07 GMT+8；分支 `feat/ai-project-owner`，基于 `2ba5dfcd`。状态：AO-02 进行中，尚未完成全量能力映射或固定构建验收。

## 1. 结论

已有目标状态、项目任务、项目链、后台对账和受控派发，不能重新造一套平行任务系统。但现有两套 Goal 与项目 Owner 的目标/计划版本关联未接通，本轮未将它们自动合并。

首片新增 `project-owner-planning.ts` 纯输入边界，形成目标简报和计划提案规范化副本；它不是目标持久化服务、模型调用或任务派发入口。项目/任务身份存在性、最新目标版本、实际角色目录仍须由后续权威服务核验。

## 2. 来源与接入判断

| 已读来源 | 目前可确认的行为 | Owner 接入约束 / 缺口 |
|---|---|---|
| `project-types.ts` | Project 保存标题/说明/状态；Task 保存负责人、工作区、依赖关联所需身份与研发范围等 | 没有在本次检索中发现项目级版本化目标/Owner 计划契约；不能直接把 description 当作已批准计划 |
| `goal-service.ts`、shared `goal.ts` | 本地 JSON 长期 Goal，含 todos/gates/evidence/quota | 有独立 Todo 模型；需明确与权威项目任务的关系，不能双写两套任务；现有 quota 的默认语义不是 Pilot 授权 |
| `goal-runtime/goal-coordinator.ts` | 会话级 AgentGoal、检查点、有限续跑、恢复；绑定 session/Runtime | 会话级续跑不是跨任务项目编排，不能直接当项目 Owner 派发；续跑次数和模型自述检查点也不代替项目费用/验收证据 |
| `project-chain-service.ts` | SQLite 项目链追加快照、revision 校验、项目/任务/身份核验，提交后变更通知 | 可复用决策/交付证据入口；新增目标/计划模型需明确版本关系，不能让模型冒充 local-user 批准 |
| `project-pilot-background-reconcile.ts` | 任务/链路事件＋30 秒补偿扫描，活动授权下走唯一受控派发入口 | 已有后台基础；它消费 ready/review candidate，不负责目标理解或生成结构化计划 |
| `project-pilot-approval.ts` | 人工询问来源绑定执行/任务/授权，sourceVersion 防旧答复；批准写权威任务后由事件对账续跑 | 已有受限续跑链；基于说明标记，不等于通用 Owner 的澄清/变更请求；需补新计划版本关联 |
| `project-pilot-dispatch.ts` | 限定执行/评审角色，费用/次数受控；同任务有限评审/返工 | 不应绕过此出口创建另一个自由员工派发器；现有研发动作不能外推所有非代码类型 |
| `project-pilot-readiness.ts` | 明确安全研发角色、Git 工作区、渠道/模型/员工一致性、费用停止阈值门禁 | 原门禁保持；当前测试仍证明缺预算停止阈值阻塞，不能为新 Owner 清除这一阻塞 |

这张表是已读入口的能力判断，不宣称仓库全局不存在其他实现。交付服务、实际 Runtime 支持、Owner 身份、继承配置、存储事务、IPC/UI、异常收口和非代码适配器仍须逐项核验。

## 3. 本轮新增的安全契约子片

文件：`apps/electron/src/main/lib/project-owner-planning.ts`、`.test.ts`。

- 输入只有项目/可选任务身份、目标版本、目标与可选约束/标准；不要求 Git、路径、员工或预算配置。
- 模型计划必须绑定同项目、同任务粒度和目标版本，给出具体成果、非空标准、可用角色键与显式依赖。
- 校验重复节点、未知/自身/重复/循环依赖、字段/数组类型和输入上限；允许前向依赖。
- 白名单拒绝夹带 grantId、permissionMode、status、completed 等字段，输出固定为 `proposal_only`。
- 不执行 I/O、模型调用、创建任务、权限变更、费用预留或派发。模型提案通过不意味着内容质量、真实证据或授权成立。
- `roleKey` 仅为能力建议键，不是员工 ID；可用键由后续权威目录适配提供，再次派发核验不可省略。

## 4. 本批验证

- BDD：先缺模块失败，再实现通过；增加单任务绑定测试时观察到缺字段失败，再补实现。
- 新规划契约测试：16/16。
- 既有 Pilot readiness 回归：9/9。
- 既有 Pilot 后台对账回归：7/7；独立进程、临时 `PROMA_TEST_CONFIG_DIR`，测试目录清理。
- 回归前后 `~/.gravitas/agent-workspaces/` 一级目录快照一致，无新增测试工作区。
- 全 workspace typecheck、两个新增文件的 Biome、diff 格式检查：通过（最终提交前再次核对）。

上述是确定性源码证据，不是 UI、固定构建或真实 Provider 验收；未运行全量测试/全量 lint/打包/付费调用。

## 2026-10-07 第二批补充

AO-01 已产出 [离线原型 v1](prototype/index.html)，15/15 模拟状态分支测试通过，代表性路径在受管浏览器走查；原型仍待用户审查。持久化收敛提案见 [目标与计划存储设计](planning-storage-design.md)：在项目数据库保存附属版本记录，不复制两套 Goal Todo、execution 或预算权威。

该提案尚未建表或迁移，缺角色/上下文映射与服务事务完整核验，AO-02 保持进行中。原型不构成真实 Provider/UI/预算/后台能力验收。

## 2026-10-07 第三批：目标草案存储

用户 01:26 GMT+8 认可原型并要求继续。新增 `project_owner_revisions` 表与 `project-owner-goal-service.ts`：项目/单任务主体键、服务生成revision/goalVersion、同内容no-op、历史和当前读取、归属/旧版本/非法输入拒绝。目标草案修改不发送项目链或任务事件，不产生候选、任务、执行或授权。

15/15新存储测试通过；回归规划16/16、项目链5/5、后台7/7，共43项。数据库旧表加新表、重开、外层回滚、损坏记录和复合主键已验证，均为临时配置下sql.js证据；没有原生SQLite多进程并发或真实用户库验收。测试前后真实工作区目录无新增，临时目录已清理。

删除项目/任务不顺带删除Owner规划历史；服务重新检查主体，失效历史不作为可操作入口。没有修改既有删除行为或迁移两套Goal。完整计划保存、费用授权、身份/来源映射与IPC/UI仍待接，因此AO-03仅存储子片完成。

## 2026-10-07 第四批：目标草案产品入口

- 共享契约统一到 `packages/shared/src/types/project-owner.ts`；主进程服务和规划简报复用，不再维护跨进程类型副本。
- `project-owner-goal-ipc.ts` 的严格请求白名单和结构化冲突响应已注册工作模块；preload暴露 get/save，不暴露运行授权或派发工具。
- 新Jotai编辑状态按项目/任务隔离，服务器快照与本地输入分开。加载/保存晚到不会覆盖新输入；冲突必须加载最新、比较确认再保存，没有自动重试。
- 新 `ProjectOwnerGoalPanel` 位于项目概览首卡，只有目标必填；没有配置也可保存，组件明确标注未启动、不收费、模型拆解待接。单任务契约/状态已支持，任务可见入口后续再接。
- 验证共60项：IPC5（包括Jotai→处理器→真实sql.js服务的进程内保存/冲突恢复）、状态9、组件SSR3、原服务/规划/链/后台43；typecheck、定向Biome和main/preload/renderer构建通过。无全量PR门禁或真实运行授权。
- 在独立受管浏览器新标签，用真实源码组件＋生成主题CSS、内存模拟API走查填写/保存并截图。用户原型标签未导航/关闭。此烟测不验证真实Electron传输或DB；真实IPC/固定构建/重开验收仍待补。
- worktree依赖已按原bun.lock冻结安装、ignore-scripts，无新增依赖，确保引用本worktree的shared而非原项目目录旧类型。
- docs:check首次因原repository-facts摘要过期失败；运行既有生成脚本只更新 `docs/generated/repository-facts.md` 后复验通过。未修改README/AGENTS，未运行全量test/lint或打包启动。

## 2026-10-07 第五批：员工创建阻塞修复

[员工创建修复](employee-creation-repair.md)新增controlled非代码配置（真实托管/本地绑定、Pi/AI SDK、safe/auto、启动重验与无全局回退），20份岗位模板接新建表单只做预填。研发限制/Pilot准入/旧general默认存储保持，已有员工不自动迁移。工作区不再静默过滤，保存缺项和失败靠近表单显示。

100项定向测试、类型检查、定向Biome、三层构建、模板资料完整性与生成一致性验证通过。React StrictMode真实源码表单＋模拟API验证创建、托管勾选、失败输入保留及手动重试，非真实ElectronIPC。动态角色匹配、Owner授权派发、受控Workflow/子任务仍未实现；不能据此标记AO-06完成或解除原费用门禁。用户旧0.12.104尚未更新，不允许新controlled档案交旧二进制执行。

## 5. 下一批建议

1. AO-01：目标驱动原型中展示 Owner 提出的计划、必要澄清和成果标准，验证非代码项目＋代码单任务。
2. AO-02：明确 Project 与两套 Goal 的权威关系、版本化计划存储及角色/默认配置继承。优先建立显式关联，不复用宽松续跑作为授权。
3. 再接目标草案保存、受控规划费用授权、IPC/preload/UI 与模型提案输出；状态始终区分 draft/proposed、确认和执行授权。
4. 完整契约审定前不开放“确认即派发”；保持原 Pilot 门禁和独立副作用确认。


## 2026-10-08 继续开发：计划版本及调用来源断口

分支已快进合并main6c71b384，PR19普通controlled指派/queue/最终Provider保护及PR20实际提示装配/停用修复沿用，旧lint阻断已解决。本片[计划版本服务](plan-version-service.md)保存同库附属计划历史，不改旧schema1 Goal表payload；来源只有真实目标修订、项目/任务元信息和20模板能力建议摘要，角色规则版本/完整规则hash可核对，未知角色拒绝。Owner真实身份、employee/代码角色映射及配置继承仍未完成，不能把模板当实例。

`project-agent-service.ts:createLlmCaller`目前直接buildTitleRequest/fetch，仅改max_tokens，不能直接当受控Owner调用：尚未接规划费用/资料确认、最终发送前目标/来源/配置核验、明确用量/unknown费用回执与代理路由证据。Goal quota、内容confirmed、普通LLMCaller均不是授权。下一片须复用既有调用控制面并补审规划专用版本/恢复契约，不独立另造grant或绕过Pilot停止预算门禁。

单任务目标入口已接真实TaskItem，UI组件替身交互和计划服务/IPC确定性回归均通过；原生Electron/产品preload/真实数据库的证据独立记录，不把SSR或内存API当持久化验收。计划编辑UI、主动模型提案和AO-06自动组织仍未接；AO-02保持进行中。


## 2026-10-08 22:11后：协议/审阅与真实调用核验

新增[规划协议与审阅](planning-protocol-review.md)的无I/O请求/响应边界与已有计划编辑UI。生成/澄清、可信Run回执仍待接。已核验现成控制面没有项目级无工具Owner execution捷径；推荐controlled目的特化、明确Owner/carrier、同库source-link、最终单请求/无工具/无隐藏上下文约束，不使用bare LLMCaller，不新造grant。

补正早期预算能力判断：当前shared/types/agent.ts的ai-sdk supportsBudgetStopThreshold=true，Pi=false，实际费用出口却仅在真实Pilot command归属下工作。普通Owner/controlled的费用确认并非金额硬上限。文档旧结论保留历史，新判断按本次源码证据；未擅改AGENTS/README。

## 2026-10-11：同步后 AO-02 当前源码矩阵

核验基线：`feat/ai-project-owner` HEAD `b0558c30c300793927d473d99b7f29d96150b50c`，相对 `origin/main` merge-base `e2ec78f2481497986aeba27be69960c38465fbd7`。本节只更新当前源码判断；2026-10-07/08各批状态保留为历史，不倒改。

| 能力 | 当前代码/测试证据 | 结论与边界 |
|---|---|---|
| 项目/单任务 Goal 历史 | `project-owner-goal-service.ts`、`project-owner-goal-service.test.ts`；同库附属revision，项目与任务主体分开，旧目标不被改写 | 目标草案存储不是缺口；不复制权威任务、Goal Todo或执行账本 |
| Plan历史及Goal关系 | `project-owner-plan-service.ts`、`project-owner-plan-service.test.ts`、`plan-version-service.md`；Plan追加revision/version，绑定Goal revision/version、项目/任务、proposal及来源指纹，双CAS、stale派生、proposed/confirmed合法历史 | 计划版本持久化、人工内容确认与来源漂移拒绝已有证据；confirmed不是执行授权 |
| 规划输入来源 | `getProjectOwnerPlanningContext()`读取同项目Goal、项目/任务元信息和岗位建议目录；`project-owner-planning-source.ts`冻结快照、严格校验link/目的标记、发送来源和当前配置，并在漂移/停止/关联损坏时拒绝续发；对应`project-owner-planning-source.test.ts`、`project-owner-planning-admission.test.ts` | 规划来源可核对但范围有限；不包含本地文件正文、外部网页、渠道凭据或执行资料授权 |
| Owner身份与carrier | `project-owner-runtime-binding.ts`及`owner-runtime-binding.md`：项目级`project_owner`职责名绑定到明确启用的AI SDK controlled carrier，历史CAS与配置指纹；操作者固定`local-user` | 有明确的本地Owner/carrier绑定；没有远端Owner身份认证或多用户权限系统。carrier是实现载体，不等同业务Owner，也不因此获得额外权限 |
| 岗位池 | `project-owner-role-catalog.ts`、20份岗位模板、计划服务测试；计划输入校验模板key/版本与规则摘要 | 是能力建议目录，不是员工实例、员工授权或动态岗位—员工匹配；真实Executor/Reviewer仍须显式选取并重验 |
| 配置/授权继承 | `project-owner-execution-preparation.ts`与`owner-execution-preparation.md`冻结明确选择的Executor/Reviewer、共同workspace/channel/model/Runtime、员工/Skill/MCP配置摘要、项目绑定知识来源及计划版本；准备状态为`pending_task_links`，不发行grant | 有显式选择、快照与漂移拒绝，不等于从项目默认配置自动继承；准备视图只返回项目作用域候选项。AO-A04仍缺“推荐/默认值来源、冲突时如何询问”的产品契约，不能凭模板顺序或全局首项推断 |
| 项目范围候选隔离 | 新增BDD覆盖于`project-owner-execution-preparation.test.ts`：两项目独立workspace/员工/知识源及未绑定workspace，读取当前项目选项只返回当前显式关联资源，且无task/grant/command/execution/request副作用 | 当前测试命令`bun test apps/electron/src/main/lib/project-owner-execution-preparation.test.ts`：28项通过（含新增用例），101断言；只证明隔离候选列表，不证明自动推荐或默认继承 |
| 任务/步骤链接与运行时授权 | `project-owner-task-materialization.ts`、`owner-task-materialization.md`以及后续Stage A/B ledger：从已确认版本材料化暂停权威Task并绑定准确step/依赖；grant/command/请求/预算/stop/recovery另行复核 | 证明已有受控执行底座，不可把Goal/Plan/准备确认视为grant或请求许可；费用unknown仍保留占额 |
| 非代码执行与Review | `noncode-project-entry.md`记录既有人工受控非代码入口；Owner preparation支持controlled非代码模式但源码blocker仍指出非代码Pilot发行/资料适配器未接通 | 不代表Owner可自治执行任意非代码成果，也没有证明通用非代码Review/业务验收适配器完成 |

AO-02仍为进行中：目标/Plan存储及多数来源版本断口已有代码，不应再列为未实现；待补的具体项是默认/配置来源优先级与冲突问答契约、真实角色匹配及授权主体定义、非代码Review/异常能力的全仓来源核验。AO-A04仍保留未通过项；本轮新增测试只收束项目作用域候选隔离，不冒称推荐/继承/冲突询问完成。真实Provider、实际账单、运行费用与生产授权均不是本节测试的结论。
