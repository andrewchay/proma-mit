# Gravitas

> Gravitas 是开源 AI 桌面应用 **Proma**（github.com/ErlichLiu/Proma）的改造衍生版本。除特别注明外，内容表述为本项目视角。

Gravitas 是一个本地优先的 AI 工作台：把多模型 Chat、通用 Agent、可视化 Workflow、项目管理与 AI 员工、领域能力包、订阅商业化、企业版与私有化部署放在同一个客户端里，数据和配置尽量留在本地。

它不只是聊天框，而是一个可以长期沉淀个人与团队工作流的 Agent 操作系统：简单问题用 Chat，复杂任务交给 Agent，反复执行的流程固化为 Workflow，管理性工作交给项目看板与 AI 员工，垂直领域（营销、出海 sourcing）通过领域能力包按需订阅启用。

在首页选择「对话」可起草临时问题。选择「带入项目对话」后先指定目标项目，再在项目里确认发送。原稿保留在本次应用会话中。「最近对话」按更新时间列出最多五条 Chat 记录。打开完整会话后，可在顶部切换 Chat 和 Agent，点左箭头返回对话列表。「会话与工具」可访问历史、搜索、Agent 工作区和原有模块。

在「项目」中选择项目后，可以直接查看 Owner、进入工作台、查看任务与成果或调整项目设置。「返回全部项目」回到项目列表。列表顶部的「项目管理与新建」保留创建、归档和恢复入口。

![Gravitas 品牌海报](<./generated-images/gravitas-brand-doc-v2.png>)

<video width="560" controls>

<source src="https://img.erlich.fun/personal-blog/uPic/%E7%AE%80%E5%8D%95%E4%BB%8B%E7%BB%8D%20Proma.mp4" type="video/mp4">
</video>

## 产品模块总览

| 模块 | 一句话说明 |
| --- | --- |
| Chat / Agent / Workflow | 三种基础工作模式：回答、行动交付、流程固化复用 |
| 项目管理与 AI 员工 | 看板 / 甘特 / 飞书钉钉同步 / 决策协作治理 / 每日公开网络扫描，AI 员工无人值守执行任务 |
| 团队协作（AgentIC OS） | 成员同步（真人 ↔ AI 员工 ↔ Bot）、团队收件箱 Mailbox、Run Center 归属过滤、成员互调与远程触发 |
| 领域能力包 | 营销（达人营销 / Campaign / 投放）与出海 sourcing，按插件订阅分发 |
| 订阅与权益 | 微信 / 支付宝下单、验签回调、订阅生命周期、权益门禁 |
| 企业版与私有化部署 | 账号打通、工作区权限、审计合规、成员管理；登录 / 一键部署 / 仪表盘 |
| 可观测与评测 | 会话 span 瀑布图、Token 统计、服务端运行档案 / Signals / 评估数据集飞轮 |
| 桌面体验 | 灵动岛、语音输入、远程机器人、记忆、Goal、自动更新 |

## 现在能做什么

### 基础工作模式

- **Chat 模式**：多模型对话、附件解析、图片输入、Markdown / Mermaid / KaTeX / 代码高亮、并排对话、系统提示词、上下文管理。
- **知识库阅读**：索引本地 Markdown / HTML 笔记；支持同一知识库内的双链、相对 Markdown 链接、标题锚点及返回上一笔记。Markdown 正文中的 `$…$`、`$$…$$`、`\(...\)`、`\[...\]` 公式由 KaTeX 渲染。
- **Agent 模式**：支持 Pi、AI SDK、Claude、Proma 等 runtime（默认 **Pi**，推荐 **Pi** 与 **AI SDK**），提供隔离工作区或直接打开本地项目、权限模式、文件操作、长任务流式输出、计划确认和用户追问；流式期间可追加输入（steer / 软中断），Pi runtime 恢复历史会话前按模型窗口与 usage 自动压缩上下文。
- **Workflow 模式**：把反复要做的流程在画布上编排成可视化执行链（start / end、agent、tool、skill、transform、condition、approval 等节点），发布后可手动、定时或事件触发；支持节点能力白名单发布冻结、失败重试与错误路由、人工审批、无凭证模板的分发 / 升级 / 回滚。
- **Skills & MCP**：每个工作区独立配置 Skills、MCP Server 和工作区文件；内置 Skill 集市与 Skill Set 分组开关，支持外部 Skill 导入并附带启发式安全审计。
- **TypeSafe 判断服务（可选，P0）**：固定使用 `jev-1.13.0`；可对 Skill 路由做不改变实际行为的 shadow 观测，并增强 Chat → Agent 推荐。服务不可用时自动回退现有推荐工具，不参与权限放行或交付物自动验收。

### AI 员工与项目治理

Owner 规划要求模型为新步骤区分文本与研发交付。确认项目目标、范围和预算后，Owner 自行组织团队、检查成果及安排授权内返工。普通对话可提出对已交付成果的修改，Owner 会核对准确版本与完成标准，同范围修订可自动续跑，新增范围进入必要协商。自动恢复仍受来源、预算与授权校验约束。

Owner 执行在重启后出现未知状态时，可对迟到终态和逐请求费用证据进行核对。只有来源、费用结算和授权条件满足要求时，才可经过受限验证继续；证据不足或状态变化时保持暂停，不重发未知请求。该恢复链尚未完成真实项目端到端验收。

- **AI 员工（Agent Employee）**：在项目管理中定义 AI 员工，指派任务后由 Agent 无人值守执行并回写结果——默认安全模式、按任务申请 Bash / 写文件 / 联网权限、同项目并发排队、60s 心跳保活、可绑定 Workflow SOP 作为执行器；支持 `@AI员工` 提及直接派发子任务。执行护栏包括**任务级 Token 配额**（UI 入口 + 消耗可见 + 用量查询）、**卡点 elicitation**（需要用户确认时外推通知）、乐观锁防并发冲突，以及**项目级 AI 成本面板**。
- **Project Pilot（研发托管准备中）**：项目概览现可只读汇总任务、依赖、执行与待人工处理事项，并展示同一次权威观察得到的当前候选线索；任务和决策/交付线索可回到权威入口。携带任务身份的项目服务事件和已提交的项目链修订会立即唤醒后台权威对账；项目链通知会回读精确 revision/payload，外层事务回滚不会触发。主进程每 30 秒的全项目扫描继续补偿删除等缺身份事件。概览中的「活动授权」控制面允许项目经理选择两名安全研发员工及共同 Git 工作区，明确渠道/模型、费用、次数、返工和有效期，保存始终暂停的策略草案；通过预检后必须先预览完整影响面，再明确确认才会发行活动 grant。后台只对当前 `ready_candidate` 重新读取权威任务并复核授权、readiness、策略指纹、角色、工作区和预算，随后以确定性命令/执行 ID 原子排队并复用既有启动门禁；活动 Pilot 项目的普通员工派发和普通排队启动会失败关闭，不能绕过命令账本。暂停同样先预览，将立即撤权、释放预留、取消未启动执行，运行中执行必须逐项选择完成本轮或记录停止请求。策略文件锁与 SQLite 事务拒绝旧确认和并发漂移；受控命令在预算预留与启动前重新核对当前策略、员工绑定及发行指纹。命令预留金额由账本按剩余授权费用和剩余次数派生，调用方不能低报；该预留额已可作为调用级 USD 超额停止阈值传给 Runtime，并与应用级阈值取更严格值。SDK 会在超过阈值后停止，最终费用仍可能超出预留，超额结果继续撤权并进入对账。不支持停止阈值的 Runtime 会在创建会话和调用 Provider 前拒绝执行；目前首版安全研发白名单内的 `proma` / `ai-sdk` 均不具备该能力，而支持 `maxBudgetUsd` 的 Claude 尚未纳入该白名单，因此生产 Pilot 仍会在受控派发前被 readiness 阻塞。启动前 command 与 execution 在同一 SQLite 事务从 queued 认领为 running，失败不会留下半启动状态；未启动执行取消时也在同一事务释放费用和次数预留。应用重启发现遗留 running Pilot 时转为 stale，以未知费用撤权停等，不自动重派。Runtime 终态 result 会经 headless 完成回调原样写入不可覆盖的 SQLite 回执，并绑定 execution/session/channel/model、Runtime、原文哈希、token 与费用；带 `total_cost_usd` 的结果按 `runtime_reported` 结算，没有费用的 token 结果仍按 `unknown` 撤权停等，不使用本地估价冒充实际费用。该记录是 Runtime 转述证据，不宣称具有 Provider 请求 ID；Provider 直接回执与版本化价格快照尚未接入。确定性测试已覆盖受控派发与旧入口阻断，但尚无通过 readiness 的真实 Runtime，因此没有真实 Provider 启动证据；真实停止证明、技术评审返工和审批续跑仍未完成。详见 [Project Pilot 台账](docs/plans/2026-09-26-project-pilot/ledger.md) 与 [G0 命令契约草案](docs/plans/2026-09-26-project-pilot/g0-command-contract.md)。
- **看板与状态管理**：拖拽排序与跨列改状态一次落库、自定义状态列（按 backlog / unstarted / started / completed / cancelled / triage 六个语义组归类，可设颜色与 WIP 上限）、失败自动回滚；飞书 / 钉钉同步按语义组双向映射，外部轮询不会打回本地进行中状态，拖拽排序不触发外部 API。甘特图任务状态标注与优先级排序、项目级 high-level 风险徽标。
- **项目外网扫描**：每个项目可配置每日扫描时间与主题，复用 Tavily / 秘塔 WebSearch 搜索公开网页，再结合项目说明和未完成任务生成带来源链接的变化分析与建议。配置、来源和结果保存在本机；应用离线错过计划时，启动后补扫一次，覆盖上次成功时间至本次扫描。发现新且相关的信息或扫描失败时可发系统通知；需要配置 WebSearch 凭据及一个已启用的 AI 渠道，不会自动修改项目任务。
- **项目决策与协作链路（本地治理闭环）**：决策链覆盖候选、证据与假设、DACI 拍板、影响任务、执行验证及替代版本（关键决策保存结构化来源定位与校验值，修订显式关联被替代版本）；协作链覆盖项目、Task、责任人、Agent Run / Session、版本化交付物与验收交接——负责人提交、验收人逐项确认 DoD、负责人发起交接、接收人确认或退回。项目与任务 DoD 冻结到交付版本，管理员可为低风险任务配置"成果引用存在 / 权威执行已完成"自动验收器；依赖交接契约绑定真实依赖边，逐项确认后才解除阻塞；流动健康展示 WIP、等待、30 天吞吐、平均周期与 SLE 超时。当前仍是本地单操作身份，远端多人身份认证与外部证据自动对账尚未接入。

### 团队协作（AgentIC OS，v0.11.x）

- **成员体系**：飞书 / 钉钉成员同步与双向 mapping（真人 ↔ AI 员工 ↔ Bot），统一成员视图与负责人选择器（真人和 AI 员工同处可选可指派）；事件流与审计记录均带成员归属。
- **协作面**：团队 Skills 目录视图、工作区文件共享事件流、Todo 事件流化（Agent 侧 InspectTodo 解压缩工具）、团队级 Profile。
- **Run Center**：运行记录按成员归属过滤与展示，支持导出。
- **团队收件箱 Mailbox**：首版收件箱 + 待办 / 看板并入；Proactive 动作可回放，自动服务器 / 费用 Audit。
- **上下文 / 成本 / 资产 / 安全**：本地 Context Hub / Work Graph、Token 成本记账收敛、成功输出转可复用资产提案、凭据统一治理 + 审批门收敛。
- **远程与开放**：Bridge 即远程入口（`/workflow` 与 `/proactive` 远程触发）；成员间 Agent 互调协议、插件 / SDK 开放 + 多租户精细化。

### 领域能力包（按订阅分发）

- **营销能力包（ma-*）**：26 个达人营销 Skills（品牌 DNA、品牌屋、消费者洞察、KOL 金字塔、内容日历、脚本工坊、内容审核等）经营销 plugin 以订阅方式分发；配套**营销应用中心**（顶部菜单栏独立视图）、达人库 / 稿件审核 / 内容追踪 UI、Campaign 子系统（campaign-manager + 工具）、广告投放包（投放计划 / 调控审批 / 调控规则引擎）与共享素材层（广告视频生成的分镜 / 引擎 / 合成、视频创意管线）。
- **新媒体运营插件**：与新媒体总监对话，维护品牌简报并确认每次运营方案；总监在确认后协调文案和设计角色，设计可使用工作区 OpenDesign 参考。首个渠道为小红书：工作台预览文案和封面，交接包包含正文、PNG 与可编辑 SVG，由用户在官方端手动发布。其他渠道可策划与创作，尚未接通同等发布交接。
- 共享工作空间的定向追问和讨论保留成员异议。明显矛盾的复核意见需重新核对，不能沿用旧批准交付。
- 抖音分镜可按方舟渠道和模型分别设置文生、首帧预算。已有成片可从「只重做一个镜头」复制 Agent 单镜返工指令，核对原版、镜号、新画面与预留费用后确认。 超长配音会提示裁剪，原始镜头或配音变更时须恢复原件或重新制作后再验收。
- **出海 sourcing 能力包**：面向出海业务的检索核验、画像构建、邮件收发与漏斗指标，检索核验补齐后可完整走通 sourcing 工作流。

### 订阅与权益（商业化）

- **权益是付费能力的唯一权威**：本地开关不能解锁付费能力，领域包与高级能力由服务端下发的权益（entitlement）门禁。
- **真实下单链路**：微信 Native 下单、支付宝 precreate、主动查单兜底；支付回调使用**真实验签**，堵住伪造开通的漏洞。
- **订阅生命周期**：到期降级、退款收回、状态推导；桌面端提供订阅管理 UI、签名权益 API 验证与订阅引导页。
- **账号登录**：邮箱验证码与 OAuth 登录（已替换早期手机号无验证登录），并补齐公网安全边界。

### 企业版与私有化部署

- **企业能力四阶段**：账号打通（服务端 none auth + Electron 连接 + 迁移向导）、工作区级权限落地（含开源版权限适配）、审计合规（完整性校验 + hash 链 + 法律保全）、成员管理（邀请 + 角色分配）；本地租户映射与数据迁移工具、配置版本化与审计日志。
- **私有部署 minimal set**：local / OIDC / both 登录闭环、一键部署 + 部署烟测、健康与注册表仪表盘（成本 / 速度 / 容量 / 准确率）、子 Agent 父子树视图与会话管理。
- **服务端 Web 路线（P0–P5 基础能力）**：独立 Bun server、Postgres 多租户 store、Redis Stream replay、S3-compatible workspace 文件、跨 worker task lease、预算 / 限速、追加式审计、运行指标与僵尸任务诊断；OIDC/JWT、KMS 和管理员审计已有实现与离线测试。生产身份源、真实云 KMS 和真实 Provider 仍需按部署环境验收。

### 可观测与评测

- **本机卡顿诊断**：设置 → 数据与用量 → 卡顿诊断可保存最近约 30 秒的输入至下一帧、渲染长任务、慢帧、流式状态和进程资源指标；渲染长任务或主进程延迟达到 200 毫秒时自动记录，最多保留 10 份。记录不包含输入文字或对话正文，仅保存在本机。
- **会话运行瀑布图**：Pi runtime 采集 tool / task span，JSONL 按月存储，会话面板可视化 span 瀑布图；任务卡点与 AI 成本进入项目级面板。
- **Token 统计**：按会话 / 轮 / 工具 / Skill / MCP / 模型维度统计 token 消耗与费用（设置 → Token 统计）。
- **服务端可观测闭环（P-I～P-IV）**：运行档案 trace_id 闭环 + span 每层 cost、基于 span 树的自然语言 Signals、Agent 自查运行档案、真实 input / output 采样生成评估数据集，形成"追踪 → 评估 → 再追踪"飞轮。
- **评测与自演化**：能力 benchmark、toolset benchmark 与真实运行反馈、定时评测调度，支撑 self-evolution loop 与 agent-as-directory。

### 安全与信任

- **Web Bridge（P0）**：Proma / AI SDK runtime 打开独立、可见且隔离的受管浏览器（多标签 Electron CDP 引擎），按逐次确认执行导航、Chrome CDP 接入、点击和输入；上传只经系统文件选择器，最多 10 个文件 / 50MB，绝对路径不进入工具结果。
- **Computer Use（macOS P0）**：用户授权后列出显示器、读取截图、识别前台应用 / 窗口并控制鼠标键盘滚动；敏感步骤进入专用"用户接管"状态，Agent 暂停直至用户完成。
- **操作审计**：本机 JSONL 记录 Web Bridge 与 Computer Use 操作摘要，可按来源 / 会话 / 操作类型筛选与导出，不含页面正文、截图、敏感输入或本地绝对路径。
- **权限体系**：safe / ask / allow-all 模式、计划确认、AskUser 追问、子 Agent 不能自动批准高风险操作。

### 桌面体验与连接

- **灵动岛（macOS）**：仅在需要用户关注时（权限审批 / 计划确认 / 用户提问、任务失败、完成未读）触发浮层，支持点击导航、项目级静音与总开关。
- **远程机器人**：飞书 / Lark 桥接（消息同步、任务通知、OAuth），钉钉、微信桥接入口；外部 IM 统一 auto 权限模式并包装不可信群聊消息。
- **记忆与工具**：Chat 和 Agent 共享跨会话记忆；联网搜索、内置 Chat 工具。
- **目标管理（Goal，借鉴 LoopX）**：长生命周期目标跨会话追踪，todos（所有权 / 声明）、用户门控（Gate）、证据沉淀与配额上限；会话一键绑定目标，Agent 运行中主动读取 / 领取 / 完成 todo，自动化不可推进时自动阻断。
- **外观主题**：亮色、暗色、跟随系统与 15 款特殊风格；夜间艺术主题包括千里江山、维米尔、卡拉瓦乔、梵高和合成波配色。
- **其他**：文件预览工作台（文档双击独立窗口预览）、语音流式输入（应用内外 Ctrl + `）、全局快捷键、快速任务窗口、自动更新、代理设置。
- **本地优先**：会话、工作区、附件、配置、Skills 默认存储在 `~/.gravitas/`；核心数据 JSON / JSONL，项目、营销与 Campaign 使用本地 SQLite，Context Store 为可重建索引。

## 快速开始

### 下载安装

从 [GitHub Releases](https://github.com/andrewchay/proma-mit/releases) 下载。可用平台以对应发布页的实际附件为准；本地构建成功不等于该版本已发布。

### 首次配置

1. 打开 Gravitas，先完成环境检查。Agent 模式依赖本机基础环境，尤其是 Git、Node.js / Bun 以及可用的 Shell。
2. 进入 **设置 > 渠道**，添加至少一个 AI 供应商渠道：填写 Base URL、API Key 和模型列表；也可使用订阅制端点（GitHub Copilot 设备流登录、ChatGPT Codex OAuth 等，登录后自动写入凭据并在模型选择处显示额度余额）。
3. Agent 模式默认使用 **Pi Runtime**，推荐同时使用 **Pi** 与 **AI SDK** 两种 runtime。Pi 对多种渠道协议（Anthropic、OpenAI 兼容、Google 等）兼容，开箱即用；AI SDK 支持 OpenAI-compatible 与 Anthropic、Google provider，也是后续服务端 Web 化的优先路径。Claude / Gravitas runtime 已软下线（保留历史会话回看，停止新建与切入）。
4. 进入 **设置 > Agent**，选择默认 Agent 渠道、模型和工作区。新工作区只默认启用 `find-skills`、`proma-coach`、`skill-creator` 三个核心 Skills，其余内置能力保留在 Skill 集市按需安装；思考模式按模型推理等级矩阵分级。
5. 如需记忆、联网搜索、飞书 / 钉钉 / 微信桥接、订阅与领域包，在设置页对应 Tab 中继续配置。
6. 如需 TypeSafe 判断，在 **设置 > 工具 > TypeSafe 判断服务** 中保存 API Key 并显式开启。该功能默认关闭；请求只包含当前用户消息的截断文本、通用附件类别，以及 shadow 判断所需的已启用 Skill 名称与简介，不发送历史对话、附件内容、工具结果或本地路径。API Key 仅在主进程使用 `safeStorage` 加密保存；系统加密不可用时只在当前进程内存中保留。

### 使用已有本地项目

在 Agent 左侧的"工作区"栏点击文件夹加号，选择已有项目目录。Gravitas 会把该目录作为 Agent 的实际工作目录（cwd）：文件浏览、`@` 文件引用和变更检测都会指向该项目，Agent 可以直接读写项目文件。

本地项目目录的文件变化会刷新文件浏览器，并在本机保存文件元数据快照和最近的增删改记录；每次扫描最多对 64MB 内容计算摘要，单文件上限 1MB，仅处理 UTF-8 文本；其他文件依据大小、修改时间与状态变更时间判断。唯一相同摘要的新增与删除会提示疑似重命名；摘要相同不证明操作确为重命名；首次扫描建立基线，应用启动和系统唤醒后会补扫。扫描忽略常见依赖、缓存和构建目录及符号链接，最多处理 20,000 个文件；项目根目录可用 `.gravitasignore` 按行配置额外忽略的相对路径（支持 `#` 注释，不支持通配符，最多 256 条），规则变化时重新建立基线并在面板提示可能漏记，且自动分析授权失效，需重新开启；规则或项目目录无法核对、目录被替换时也会停用授权；无法取得稳定目录身份时不能开启，升级后已有授权需重新确认。扫描失败时保留旧基线并在 30 秒后重试，面板显示最近成功扫描时间、本次运行中的扫描错误以及目录监听是否运行。扫描会在本地读取符合条件的文本以计算摘要，但快照不保存文件正文。用户可在项目的工作空间面板主动查看绑定工作区最近的记录；用户可按需查看当前文件相对 Git HEAD 的差异（不代表历史事件的精确差异，不自动发送给 Owner）；用户可将最近 20 条加入 Owner 消息草稿并手动发送，也可在项目工作空间面板明确开启后续变化的自动分析。自动分析将路径和变化摘要作为系统观察，须有有效的 Owner 管理授权与预算；默认关闭，关闭或解绑后旧观察不能启动新请求，不会自动修改任务或派工。已发出的请求可能继续完成。

选择本地项目不会把会话记录、MCP 配置或 Skills 写入项目根目录；这些仍保存在 Gravitas 的私有配置目录。普通"+"按钮则继续创建原有的隔离工作区。删除本地项目工作区只会移除 Gravitas 中的关联，不会删除项目文件夹。

### 使用 Web Bridge

在 Gravitas 或 AI SDK runtime 中，Agent 可通过 `WebBridgeNavigate` 打开网页，并用 `WebBridgeSnapshot`、`WebBridgeScreenshot`、`WebBridgeScroll` 查看页面。`WebBridgeNavigate`、`WebBridgeClick`、`WebBridgeType`、`WebBridgeDownload` 和 `WebBridgeUpload` 均需逐次经过 Agent 权限流程，不能"始终允许"。上传时会额外弹出系统文件选择器：Agent 不能传入或读取本地路径，最多选择 10 个文件、总计 50MB，且绝对路径不会返回给模型。登录凭据、敏感信息、提交表单、支付、删除或授权等操作应由用户在最后一步确认或接管。

如需复用已有 Chrome 的登录态，可由用户自行以 `--remote-debugging-port=9222` 启动 Chrome，然后让 Agent 使用 `WebBridgeChromeTargets` 和 `WebBridgeConnectChrome` 连接指定页面。该 Bridge 仅连接 `127.0.0.1` 的调试端口，不会启动或关闭 Chrome。

在 **设置 > 操作审计** 可查看本机 Web Bridge 与 Computer Use 的 JSONL 操作摘要，按来源、会话 ID、操作类型筛选，并导出当前筛选结果为 JSONL。

### 使用 Computer Use（macOS）

Computer Use 的正式支持范围为 Proma runtime 与 AI SDK runtime；Claude runtime 和 Pi runtime 仅做工具发现、权限拒绝与文本降级的兼容性验证。

macOS 提供状态 / 能力查询、显示器枚举、前台应用和窗口识别、授权请求、截图、移动、点击、双击、拖拽、受限快捷键、输入与滚动。`ComputerUseScreenshot` 返回 `display_id` 和 `coordinateScale`，后续操作带回该缩放值即可自动换算坐标，适用于 Retina 和多显示器布局。密码、验证码、密钥、支付和最终提交等敏感步骤必须由用户接管。

首次使用时，Agent 会通过 `ComputerUseRequestPermissions` 请求系统授权；在 macOS **系统设置 > 隐私与安全性** 中为 Gravitas 打开：

1. **辅助功能**：允许鼠标点击、键盘输入和滚动；
2. **屏幕与系统音频录制**：允许读取屏幕画面。

无需管理员密码、完全磁盘访问或输入监控权限。Windows 与 Linux 安装包保留能力查询，但在完成原生输入实现和真机权限验收前会明确显示"控制不可用"。

### 订阅与领域包

订阅管理与支付入口在应用内：选择订阅方案后经微信 / 支付宝完成支付，权益生效后对应领域包（营销、出海 sourcing 等）解锁；订阅到期或退款后权益自动收回。企业批量开通与私有化部署的授权发放请联系许可方。

### 服务端 Web 本地验收

服务端应用位于 `apps/server/`。本地 P2 验收会启动临时 Postgres 与 Redis，然后验证跨 worker lease、Redis event replay 及两个独立应用实例之间的 Web session/run/workspace/SSE 路径：

```bash
docker compose -f apps/server/docker-compose.p2-test.yml up -d

export PROMA_P2_TEST_DATABASE_URL='postgres://proma:proma@127.0.0.1:55432/proma'
export PROMA_P2_TEST_REDIS_URL='redis://127.0.0.1:56379'

bun run --filter='@gravitas/server' test:p2-live
bun run --filter='@gravitas/server' test:web-e2e

docker compose -f apps/server/docker-compose.p2-test.yml down
```

这套环境只用于本地验收；正式部署需提供 `PROMA_WEB_DATABASE_URL`、`PROMA_WEB_REDIS_URL`、S3-compatible storage 配置与 envelope key。生产环境设置 `PROMA_WEB_OIDC_ISSUER`、`PROMA_WEB_OIDC_AUDIENCE`、`PROMA_WEB_OIDC_JWKS_URL` 后，服务会校验 RS256 Bearer JWT 并建立租户 scope。

可选项：

- 月度成本预检：`PROMA_WEB_MONTHLY_BUDGET_MICROUSD`（租户/用户总额）与 `PROMA_WEB_MODEL_MONTHLY_BUDGET_MICROUSD`（单模型额度，微美元整数）。
- Redis 固定窗口限速：`PROMA_WEB_RATE_LIMIT_TASKS` 与 `PROMA_WEB_RATE_LIMIT_WINDOW_MS`。
- 评估数据集采样飞轮：`PROMA_WEB_SPAN_SAMPLING=1`（可选 `PROMA_WEB_SPAN_SAMPLE_RATE` 采样率，默认 0.1；默认关闭且不采集内容快照）。

运行指标可通过 `GET /agent/metrics` 查询；Agent 运行时可观测 API（运行档案 span 树、Signals、评估数据集）及 `/agent/ui` 工作台见 [docs/server-observability-api.md](./docs/server-observability-api.md)。

私有部署（M1–M4：登录闭环、一键部署 + 烟测、健康仪表盘、子 Agent 树视图）的部署方式与验收清单见 `.context` 交接文档与 `apps/server/` 内说明。

## 模式选择

### Chat 适合

- 日常问答、解释、翻译、润色、轻量代码讨论。
- 读取附件内容后做总结、改写、比较。
- 同时对比多个模型输出，或用不同系统提示词做探索。

### Agent 适合

- 修改、创建、整理本地文件。
- 调研、编写报告、处理多步骤任务。
- 使用 MCP、Skills、Shell、Git、项目文件等外部上下文。
- 需要权限确认、计划模式、后台任务或远程机器人持续跟进的工作。

### Workflow 适合

- 把反复要做的流程一次性编排成可视化流程，以后按设定触发。
- 定时、事件驱动或需要人工审批流转的业务。
- 需要沉淀、复用到多个工作区并保证执行一致的流程。

### AI 员工适合

- 管理性、可拆解、可验收的重复任务：指派给 AI 员工后无人值守执行并回写到看板。
- 需要配额护栏、卡点确认与执行留痕的团队协作场景。

简单说：**只需要回答时用 Chat，需要行动和交付结果时用 Agent，需要把流程固化下来反复执行时用 Workflow，需要把任务交给"数字同事"时用 AI 员工。**

## 截图

### Chat 快速分析

![Gravitas Chat 快速分析](<./docs/assets/screenshots/proma-chat-demo.png>)

### Agent 工作台

![Gravitas Agent 工作台](<./docs/assets/screenshots/proma-agent-demo.png>)

### Skills

每个工作区都可以沉淀专属 Skills。

![Gravitas 工作区 Skills](<./docs/assets/screenshots/proma-skills-demo.png>)

### Skills & MCP

同一个工作区可以管理 stdio / HTTP MCP Server，按需启用或关闭。

![Gravitas MCP 配置](<./docs/assets/screenshots/proma-mcp-demo.png>)

### 流式语音输入（支持全局输入）

- Gravitas 内部使用：Ctrl + \` 触发识别，再次按下结束自动输入到 Gravitas 内对应的输入框
- Gravitas 外部使用：Ctrl + \` 触发识别，再次按下结束自动输入到当前光标所在处，如无光标则默认写入剪贴板

![Gravitas 语音输入](<./docs/assets/screenshots/proma-typeless-input.png>)

## 支持的模型渠道

| 供应商 | Chat | Agent | 协议说明 |
| --- | --- | --- | --- |
| Anthropic | 支持 | 支持 | Anthropic Messages API |
| DeepSeek | 支持 | 支持 | Anthropic 兼容协议 |
| Kimi API | 支持 | 支持 | Anthropic 兼容协议 |
| Kimi Coding Plan | 支持 | 支持 | Anthropic 兼容协议，使用专用认证头 |
| OpenAI | 支持 | 支持 | Chat Completions / AI SDK runtime |
| Google | 支持 | 支持 | Gemini Generative Language API / AI SDK runtime |
| 智谱 AI | 支持 | 支持 | Anthropic 兼容协议 |
| MiniMax | 支持 | 支持 | Anthropic 兼容协议 |
| 豆包 | 支持 | 支持 | Anthropic 兼容协议 |
| 通义千问 | 支持 | 支持 | Anthropic 兼容协议 |
| GitHub Copilot | — | 支持 | 设备流 OAuth 登录，额度面板 |
| ChatGPT (Codex) | — | 支持 | OAuth 登录 + 自动刷新，额度面板 |
| 自定义端点 | 支持 | 支持 | OpenAI 兼容协议 / AI SDK runtime |

**推荐使用 Pi 和 AI SDK**。Pi 是当前默认 runtime，支持工具调用、MCP、Plan、AskUser、子 Agent 与流式输出，对多种渠道协议兼容；AI SDK 能力相近，也是后续服务端 Web 化优先路径。Claude runtime 已软下线（保留历史会话回看，停止新建与切入），仍保留 SDK 原生 session / snapshot 能力（fork / rewind 最接近完整时间线恢复）；Proma 作为较早的 provider-agnostic runtime 仍可用但能力相对有限。

订阅制端点（Copilot / Codex 等）通过预设清单做动态模型发现，登录后自动刷新凭据；思考模式按模型推理等级矩阵分级，而非简单布尔开关。

模型上下文窗口按「手动设置 → API 返回值 → 厂商精确型号目录 → 未识别回退值」解析。设置 > 渠道的已启用模型可填写窗口大小（tokens），点击「自动」恢复识别；刷新模型列表更新 API 元数据并保留手动值。Google 的 `inputTokenLimit`、Anthropic 的 `max_input_tokens` 和兼容端点的 `context_window` 会被保留；中转渠道按模型厂商和精确型号识别，未知型号会明确显示回退状态。Gemini 4 Argon 的内置窗口为 1,048,576 tokens。配置用于 Pi、Gravitas 和 AI SDK 的压缩预算与用量显示；Claude SDK 的自动压缩仍由 SDK 管理，Codex 订阅继续使用其内置模型配置。

## 本地数据

Gravitas 采用本地文件存储，方便备份、迁移和排查问题。

```
~/.gravitas/
├── channels.json
├── conversations.json
├── conversations/
│   └── {conversation-id}.jsonl
├── agent-sessions.json
├── agent-sessions/
│   └── {session-id}.jsonl
├── agent-workspaces/
│   └── {workspace-slug}/
│       ├── {session-id}/       # 隔离工作区的会话目录和私有运行状态
│       ├── workspace-files/
│       ├── mcp.json
│       └── skills/
├── attachments/
├── user-profile.json
├── settings.json
├── calendar/                    # 日程管家：events.jsonl / tasks.jsonl
├── new-media/                  # 新媒体数据库及 director-assets（设计 PNG / SVG，须一起备份）
├── projects/                    # 项目管理：paa.db（SQLite；生产 better-sqlite3 直写 WAL，bun test 用 sql.js）
├── goals/                       # Goal 状态层：{goalId}.json + index.json
├── token-usage/                 # Token 统计：{YYYY-MM}.jsonl
└── sdk-config/
```

API Key 会通过 Electron `safeStorage` 加密后写入 `channels.json`。核心数据结构以 JSON 配置和 JSONL 追加日志为主；已有业务数据库保留原路径，sql.js 导出采用原子替换，Campaign/KOL 使用 Electron 内置 node:sqlite。备份和恢复要求见 [存储合同](docs/storage-contract.md)。

## 开发

Gravitas 是 Bun workspace monorepo。

```
gravitas/
├── packages/
│   ├── shared/         # 共享类型、IPC 常量、配置、工具函数
│   ├── core/           # Provider Adapter、SSE、代码高亮
│   ├── ui/             # 共享 React UI 组件
│   └── context-store/  # 本地上下文图存储（实体-边-事实 + 全文检索）
└── apps/
    ├── electron/              # Electron 桌面应用（主形态）
    ├── server/                # Web Agent 运行时（多租户）
    ├── web/                   # Web 前端
    ├── executor/              # 隔离执行 worker（高危命令边界）
    └── subscription-service/  # 订阅与权益服务
```

当前主要包版本：

| 包 | 版本 | 职责 |
| --- | --- | --- |
| `@gravitas/electron` | `0.14.8` | Electron 桌面应用 |
| `@gravitas/shared` | `0.2.29` | 共享类型、IPC 常量、配置和工具 |
| `@gravitas/core` | `0.2.24` | Provider Adapter、SSE、Shiki 高亮 |
| `@gravitas/ui` | `0.1.4` | 共享 React UI 组件 |
| `@gravitas/context-store` | `0.1.3` | 本地上下文图存储与检索 |
| `@gravitas/server` | `0.1.15` | Web Agent 运行时（多租户） |
| `@gravitas/web` | `0.1.2` | Web 前端 |
| `@gravitas/executor` | `0.1.2` | 隔离执行 worker |
| `@gravitas/subscription-service` | `0.1.0` | 订阅与权益服务 |

常用命令：

```bash
# 安装依赖
bun install

# 开发模式：自动启动 Vite + Electron + 热重载
bun run dev

# 构建 Electron 应用
bun run electron:build

# 构建并运行
bun run electron:start

# 类型检查
bun run typecheck

# 测试（逐文件独立进程；全量不要用裸 bun test）
# Owner 质量动作与交付集成测试分别分为互补的隔离批次
bun run test

# 跨 worktree 本地验证（临时副本合并最新基线后验证，不改动当前工作区）
gravitas-verify --dir <worktree路径> --json
```

本机跨 worktree 验证也可统一使用 `gravitas-verify`（绝对路径 `/Users/chaihao/.local/bin/gravitas-verify`）：在临时 detached worktree 中合并最新 `origin/main`（`--base local` 使用本地 main）后跑 lint、docs:check、typecheck 与自动挑选的相关测试（`--full-tests` 为全量），支持未 push 提交，输出 `--json` 结构化结果。默认纯验证；显式加 `--promote-local` 才会在验证通过后以 `--ff-only` 合入本地 main，再加 `--push` 才会推送远端。

Electron 子应用内也提供更细的脚本：

```bash
cd apps/electron

bun run dev:vite
bun run dev:electron
bun run build:main
bun run build:preload
bun run build:renderer
bun run dist:fast
```

## 技术栈

| 层级 | 技术 |
| --- | --- |
| 运行时 | Bun |
| 桌面框架 | Electron 39 |
| 前端 | React 18 + TypeScript |
| 状态管理 | Jotai |
| 样式 | Tailwind CSS + Radix UI |
| 富文本输入 | TipTap |
| Markdown / 图表 / 公式 | React Markdown + Beautiful Mermaid + KaTeX |
| 代码高亮 | Shiki |
| 构建 | Vite + esbuild |
| 分发 | electron-builder |
| Agent SDK | `@anthropic-ai/claude-agent-sdk@0.3.143` |

## 架构概览

Gravitas 的核心通信路径是：

```
shared 类型和 IPC 常量
  -> main/ipc.ts 注册处理器
  -> preload/index.ts 暴露 window.electronAPI
  -> renderer Jotai atoms 和 React 组件调用
```

主进程服务集中在 `apps/electron/src/main/lib/`：

- `agent-orchestrator.ts`：Agent 编排、环境变量、SDK 调用、事件流、错误处理。
- `agent-session-manager.ts`：Agent 会话索引和 JSONL 消息持久化。
- `agent-workspace-manager.ts`：工作区、MCP、Skills 和工作区文件管理。
- `project-chain.ts` / `project-chain-service.ts`：版本化决策与协作链、交付物验收交接状态机。
- `chat-service.ts`：Chat 流式调用、Provider Adapter、工具活动。
- `typesafe-judgment-service.ts`：可选的 TypeSafe 路由判断、保守阈值、代理、超时/重试与熔断；审计不保存用户消息正文。
- `conversation-manager.ts`：Chat 会话索引和消息存储。
- `channel-manager.ts`：渠道 CRUD、API Key 加密、连接测试、模型获取。
- `feishu-bridge.ts` / `dingtalk-bridge.ts` / `wechat-bridge.ts`：远程机器人桥接。
- `adapters/pi-agent-adapter.ts` 系列：Pi runtime 主力接入（模型注册、请求预算门、工具桥、流控）；Claude / Gravitas runtime 已软下线。
- `project-pilot-*`：项目执行控制面——授权 grant、预算台账、派发、暂停恢复、终局门禁、人工对账。
- `agent-employee-*`：AI 员工能力账本、评测门与灰度；`agent-runtime/eval/`：评测与自演化闭环。
- `agent-collaboration-*`：协作子会话（委派、配额、交接预算）。
- `plugins/`：内置插件（灵动岛 / Computer Use / 营销 / 新媒体 / 学术 / 出海 sourcing）与插件市场。
- `memory-service.ts`、`chat-tool-*`、`document-parser.ts`、`workspace-watcher.ts`：记忆、工具、文档解析和文件监听。

渲染进程以 Jotai 管理状态，关键 atoms 位于 `apps/electron/src/renderer/atoms/`。Agent IPC 监听器在应用顶层全局挂载，避免切换页面时丢失流式事件、权限请求或后台任务状态。

## 打包注意事项

开发版 **Gravitas Dev** 使用 `com.gravitas.app.dev`、`~/.gravitas-dev/`、独立 Electron userData 和 `gravitas-dev://`；正式版 **Gravitas** 保留 `com.gravitas.app`、`~/.gravitas/` 与原 userData。两版使用同一套源码，可以并存；不要手动复制生产配置到 Dev，也不要同时授权两版写同一外部工作目录。Dev 导入备份时，外部附件路径需要显式重新映射。

在 `apps/electron` 下执行：

```bash
bun run dist:dev       # 当前 macOS 架构的开发 DMG，输出 out-dev/
bun run dist:stable    # 本地渠道检查 + 类型/定向测试 + 正式身份 DMG，输出 out/
bun run release:check  # 渠道契约与定向门禁；不发布
```

源码开发运行也使用 Dev 数据目录。Dev 默认停用启动时的自动调度、IM 桥接、Brief/Companion 监听和全局快捷键，不使用正式更新渠道；手动操作仍保留原审批流程，Dev 不是网络沙箱。`--dev-unlock` 始终生成 Dev 身份包，不可对外分发。生产发布仍需全量 CI 门禁，以及升级、恢复和真实并存验收；构建成功不等于生产可用。验收清单见 [双版本发布验收](docs/dev-stable-release.md)。

目录打包后运行 `bun scripts/package-smoke.ts <Gravitas可执行文件>`；烟测使用临时配置，不覆盖用户应用。默认离线烟测会验证打包资源、SQLite 重开、工作流模板、新工作区的三个默认 Skills，以及 Skill 分组批量停用落盘。

如需验证真实 Kimi 自动压缩，可显式提供已有 Kimi Coding 渠道和加密渠道配置文件：

```bash
GRAVITAS_PACKAGE_SMOKE_KIMI_CHANNEL_ID=<channel-id> GRAVITAS_PACKAGE_SMOKE_CHANNELS_PATH=<channels.json> bun scripts/package-smoke.ts <Gravitas可执行文件>
```

该模式把加密渠道配置复制到临时配置目录，构造接近 256K 阈值的持久化历史，验证自动压缩审计、`compact_boundary`、最近 20 条历史保留和压缩后继续完成当前回合；结束后删除临时目录。它会产生一次真实 Provider 调用，应只在明确授权的验收环境运行。

`@anthropic-ai/claude-agent-sdk` 在 `0.2.113+` 后改为平台 native binary 分发。Gravitas 的 esbuild 配置会把 SDK 标记为 external，`electron-builder.yml` 会把 SDK 主包和平台子包一起打进安装包。

修改打包配置时请特别确认：

- 主进程 esbuild 保持 `--external:@anthropic-ai/claude-agent-sdk`。
- `apps/electron/package.json` 的 `optionalDependencies` 包含目标平台的 SDK 子包。
- `apps/electron/electron-builder.yml` 的 `files` 包含 SDK 主包和平台子包。
- 其它普通 npm 依赖通常应由 esbuild 打包进 `main.cjs`，不要随意 external。

更完整的工程约定见 [AGENTS.md](./AGENTS.md)。

## 贡献

欢迎修 Bug、补文档、加测试、完善体验，也欢迎围绕真实场景提交新的 Skills、MCP 配置或 Agent 工作流。

提交 PR 前建议先确认：

- 使用 Bun 运行脚本，不混用 npm / pnpm lockfile。
- 状态管理使用 Jotai。
- 尽量保持本地优先，优先使用配置文件和 JSON / JSONL。
- TypeScript 不使用 `any`，对象结构优先使用 `interface`。
- 新增 IPC 时同步修改 shared 类型、main handler、preload bridge 和 renderer 调用。
- 影响包行为时递增对应 package 的 patch 版本。
- 能用测试覆盖的行为尽量补上测试，尤其是共享逻辑、IPC 契约和持久化格式。

Gravitas 目前设有 PR 赠金计划。提交 PR 时可以在描述中留下邮箱，方便后续发放。

![Proma PR Bounty](<https://img.erlich.fun/personal-blog/uPic/PR%20%E8%B5%A0%E9%87%91%201.png>)

## Star History

<a href="https://www.star-history.com/?repos=ErlichLiu%2FProma&type=date&legend=top-left">
 <picture>
   <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=ErlichLiu/Proma&type=date&theme=dark&legend=top-left" />
   <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/chart?repos=ErlichLiu/Proma&type=date&legend=top-left" />
   <img alt="Star History Chart" src="https://api.star-history.com/chart?repos=ErlichLiu/Proma&type=date&legend=top-left" />

</picture>
</a>

## 致谢

- [Shiki](https://shiki.style/)：代码高亮。
- [Beautiful Mermaid](https://github.com/lukilabs/beautiful-mermaid)：Mermaid 图表渲染。
- [Cherry Studio](https://github.com/CherryHQ/cherry-studio)：多供应商桌面 AI 产品启发。
- [Lobe Icons](https://github.com/lobehub/lobe-icons)：AI / LLM 品牌图标。
- [Craft Agents OSS](https://github.com/lukilabs/craft-agents-oss)：Agent SDK 集成模式参考。
- [MemOS](https://memos.openmem.net)：记忆能力参考与集成。

## 许可证

本项目采用 **Business Source License 1.1 (BSL-1.1)**，详见根目录 `LICENSE`。

- 在 **Change Date（2030-06-22）** 之前，除非获得附加使用许可，源码及派生作品仅限非生产用途（详见 LICENSE 中的 Additional Use Grant）；
- 到达 **Change Date** 后，自动转为 **Apache License, Version 2.0**（见根目录 `LICENSE-APACHE` / [https://www.apache.org/licenses/LICENSE-2.0）。](https://www.apache.org/licenses/LICENSE-2.0%EF%BC%89%E3%80%82)

如需商业/生产授权，请联系许可方。


### 项目 Owner

项目管理提供目标与版本化计划、受控团队执行、独立评审、质量决定和原项目持续对话交付。资料、费用、文件写入和对外动作仍按当前授权边界检查；历史失败与未知费用保留，不将员工完成等同于业务验收。

- **2048 项目验收基准**：`project-2048` 冒烟由真实 Owner 规划、安排研发员工、处理独立检查与有限返工，并在原项目对话交付。加载、棋盘、开局、合并计分、最高分刷新恢复、死局结束与重开行为七项检查及 Owner 验收均完成后才算通过；2026-10-26 的固定版本以空白隔离项目完成一次真实 GLM-5.3-Flash 全链路（7/7、approved、accepted、delivered），运行中无改代码、改目标、人工审批或恢复；未触发返工，尚未验证自主多轮返工，用户试玩验收未做。GLM 管理请求以发送前强制执行的 64KiB 字节包络计算保守预留，超限拒绝且不截断成果。Reviewer 输出不合规时最多补正一次，原回答保留，补正仍受原授权与费用门禁约束。
- **成果查看与追问**：已验收成果在项目对话中直接显示正文，可下载原文；唯一完整 HTML 代码块可下载为 HTML。Owner 追问上下文保留整轮交付目录及所选成果版本，目录不代表已读取文件或完成运行验证。
- 普通对话中的成果修改会绑定准确交付版本及原完成标准。文本执行员工和独立 Reviewer 均接收所需上游依赖的完整正文，修订任务同时取得原交付全文。代码成果按冻结代码快照核验，成功且完整的受管浏览器回执可作为对应运行标准的引用依据。
- 项目预算耗尽时保留当前方案与累计占额。用户确认提高总上限后，Owner 可从原方案继续安排团队。Owner 管理请求仍受项目预算的 20% 上限约束，未知费用按保守预留累计核算。
- 完整成功终态的 Owner 质量判断若仅因响应中的项目、目标版本或上下文绑定不匹配而被拒绝，可在有效自主授权和剩余额度内补判一次。补判重新核对完整成果、独立评审和当前许可，原失败与费用记录保留。再次拒绝时停止补判。
- 2026-11-18 的 Dev 候选实现使用真实 GLM-5.3-Flash 完成离线文本计数器与社区换书活动手册的修订、独立复核及 Owner 正式交付。计数器另经 Chromium 验证 Unicode、换行、末尾空行和清空行为，手册另经候补时序推演和耗材复算。测试过程中修复了协议与恢复问题并重启 Dev，修复加载后从原账本自主续接。该证据覆盖这两个 Dev 测试项目，手册的现场排演与实际采购仍列为待核验项。
