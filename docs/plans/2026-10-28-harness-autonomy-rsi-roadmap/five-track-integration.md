# 五条路线一起看：Gravitas 设计工作台、执行治理与企业部署

日期：2026-10-28（Asia/Shanghai）。关联：[三路线核验与规划](assessment-and-roadmap.md)、[真实数据复核](local-data-verification.md)。

## 1. 判断

建议形成一套“项目组织工作→专用工作台生产成果→可验证交付→人工判断→持续改进”的产品。五条路线各自承担职责：

| 路线 | 产品职责 | 当前应投入的部分 |
|---|---|---|
| Harness | 工具执行、隔离、调度、产物验证与运行证据 | 补已有机制的接线、边界与当前构建验收 |
| Controlled autonomy | 在授权范围内持续推进，维护动作/标准/版本与完成之间的关系 | 复用最新Owner，补版本漂移、停止/撤权、证据关联 |
| RSI | 用事实、人类判断和版本对比产生可审阅的改进建议 | 先消费历史数据，再补标签/关联；不从零建采集 |
| OpenDesign 融合 | 让用户生产和修改看得见、能交付的设计成果 | 内容已接入，下一步做原生设计工作台组件 |
| Enterprise | 让同一能力在企业身份、组织权限、策略和部署边界下运行 | 身份/成员/鉴权/审计/部署安全优先，按合同选产品能力 |

产品结构应明确：Gravitas的项目与Owner负责组织工作，设计工作台是项目内一种生产与审阅成果的能力；企业部署负责把这些能力提供给获授权的人。企业管理员、人工验收人、AI Owner和AI Reviewer是不同主体。

“统一”应发生在身份引用、策略、证据和反馈契约上。桌面本地模式与企业服务端模式仍有不同的权威存储、鉴权、执行器与验收环境，不能强塞成一个运行进程或一个全局数据库。

## 2. 本轮核验基线

- Gravitas主干：此前本会话已fetch确认的`d2e1b20968eff9a34ff3061ba3e1ccd1b6019f5d`，Electron0.13.342；当前物理目录仍为旧功能分支304ce0e6/0.13.10。本轮用git show/grep核对主干，未切分支。
- OpenDesign本地克隆：`/Users/chaihao/LLM/open-design`，HEAD `e03d5c23f308c39f4de7c057568df66c29a84385`，对应0.26.1内容基线，工作树干净；本轮没有刷新其远端，因此不宣称是上游最新版本。
- Enterprise私有部署方案和台账仍是当前工作树未跟踪文件，基线为8a1a2c0a；介绍页已存在。主干server/web相关文件与本地对应文件未见差异，下面关键缺口已重读主干确认。
- 本轮为源码/文档/已有本地文件核验，没有运行产品、Provider、部署、测试或构建；没有修改OpenDesign、真实用户数据或根README/AGENTS。

## 3. OpenDesign已经融入到什么程度

### 3.1 内容和上下文不是待开始

主干提交`bc1da1d2`（2026-10-27，PR #45）已合入OpenDesign内容包及运行时上下文。本机`~/.gravitas/default-skills`也能找到25个对应SKILL.md。这证明源码与种子内容已落地，尚不等于25个Skill都经过真实任务验收。

已有内容包括design-brief、frontend-design、工艺规则、品牌索引、deck/card/report/article/poster及动效相关Skill。主干`design-context.ts`及相应runtime消费者已接入：

- Skill声明`od.craft.requires`按需注入工艺规则。
- `od.design_system.requires`注入工作区`DESIGN.md`和`tokens.css`。
- AI SDK、Pi、Claude对应路径有消费者；不因历史代码存在而恢复已退役Runtime。
- 设计系统库目前是152个系统的索引/获取说明，并非152套完整品牌资产都已离线打包。

因此下一步应交付“设计交互与成果管理”，不再次搬25个Skill或宣称首次支持设计。

### 3.2 OpenDesign本身不是一个现成的完整React组件

当前源码职责：

- `packages/components`只导出Button、Dialog、Input、Select、Textarea等基础UI。
- `packages/host`是renderer/desktop host bridge契约，不是模型/授权/预算托管接口。
- `packages/contracts`有纯TS业务DTO与运行时预览桥接契约，可作为适配参考。
- 完整FileViewer、设计系统选择、inspect/comment/edit/palette/deck等在`apps/web`中；FileViewer还依赖i18n、分享、导出、API和应用状态。
- daemon拥有项目文件、SQLite、Agent CLI启动、MCP、凭据、插件、自动化等权限；web使用Next.js16，运行目标Node24/pnpm；与Gravitas的Vite/Bun/主进程边界不同。

直接导入FileViewer会带入较大的应用依赖；把整套应用嵌入则会同时引入另一套运行控制、凭据、记忆和调度。两者都需要明确的适配工作。

### 3.3 有利于集成的实际接缝

OpenDesign的`docs/orchestrator-workspaces.md`和源码已提供：

1. folder-backed的`orchestratorWorkspace`元数据，支持scratch来源、baseRevision、writeback=external；元数据不是授权。
2. `POST /api/import/folder`与working-dir入口解析、保留来源契约。
3. `GET /api/runs/:id/result-package`与CLI `od run result-package`，返回run状态、workspace来源、artifact manifest、错误/退出/取消状态等。
4. URL/srcDoc预览模式和inspect/comment等桥接机制。

这说明未来可以作为受控外部设计执行单元接入，结果由Gravitas收回验证/应用。但result-package描述产出，不天然提供Gravitas所需的完整可信不可变快照，也不自动继承Gravitas授权。

OpenDesign自身的creative-memory-integration-shape仍明确是doc-only；chat-artifact-versioning-design也标为设计审计稿。它们可供借鉴，不能作为现成功能复制后的完成证明。

## 4. 推荐的组件边界

### 4.1 首选：Gravitas原生设计工作台

在现有项目/任务/会话内提供设计视图，生成仍经Gravitas现有Runtime，结果进入现有交付与人工验收。首片复用右侧预览、文件能力、Jotai和已合入设计上下文，只移植必要的领域交互与纯契约。

建议薄组件职责如下，名称为拟议，不宣称已经存在：

| 模块 | 职责 | 不能自行决定的事 |
|---|---|---|
| DesignWorkbench | brief、模板/品牌选择、预览、反馈、版本选择 | 不直接读取凭据、批准执行或改任务完成状态 |
| ArtifactPreview | HTML/deck渲染、视口、元素选取、标注；脚本在受控预览上下文 | 不访问主进程通用API，不自由读取本机文件 |
| DesignTaskAdapter | 将用户修改请求与选取上下文转为现有会话/任务输入 | 不创建第二套Agent循环或绕过权限 |
| DesignArtifactAdapter | 相对文件清单、摘要、hash/版本、依赖与导出引用 | 不把“文件存在”判为设计验收通过 |
| DesignFeedbackAdapter | 按版本记录明确采纳、退回、局部反馈和手工修改 | 不把打开预览、停留、导出默认为业务接受 |

新增业务状态仍采用Jotai；权威设计brief/品牌配置优先版本化JSON；反馈事件按原业务事务或JSONL/引用落地，不用localStorage存业务真相。

### 4.2 预览组件仍可使用隔离iframe

“原生工作台”并不排斥iframe：生成HTML需要受控iframe或等价隔离容器。必须区分“仅渲染产物的隔离frame”和“嵌入整个第二套应用”。

元素选取/标注桥须校验frame来源、artifact revision、session/run、消息schema与大小；frame只能发领域事件，不能任意触发Shell/文件读取/上传/发布。外部字体、CDN、图片、脚本按策略加载，企业离线模式提供可见降级或离线资源。srcDoc允许脚本也不代表可授予宿主权限。

品牌切换/模板更新要产生新修订并刷新上下文，不能因“每会话只注入一次”而悄悄沿用旧品牌；本轮不宣称现有代码存在此缺陷，实施时应把它列为回归场景。必要设计资源缺失时显示缺项，不把普通Skill的静默跳过行为直接当企业品牌合规通过。

### 4.3 后续可选：受控OpenDesign sidecar

只有原生组件首片无法覆盖且确有价值的功能，才考虑完整daemon/web托管。使用固定OpenDesign版本、显式隔离数据根、独立生命周期和受控scratch输入；遵循其根AGENTS的OD_DATA_DIR/RUNTIME_DATA_DIR单一数据根契约，不在此另定数据路径约定。

前置检查：

- 能否把每次模型请求/工具调用送到Gravitas权威准入，而不是只在启动前批一次总授权。
- CLI/子进程、MCP、网络与文件边界是否可限制；不支持时缩成只读/预览/导出服务，不开放自治生成。
- 费用是否逐调用归账、撤权是否阻断下一动作、停止是否有真实终止/unknown凭据。
- 本地API认证、origin/路由scope、生命周期、崩溃恢复和打包闭包是否可验证。
- 结果包经Gravitas重新捕获不可变产物/依赖hash；source writeback继续由原有应用与批准服务决定。

现成`@open-design/host`或result-package均不等于上述前置已经满足。不得仅映射succeeded为Gravitas业务完成。

### 4.4 集成方式取舍

| 方式 | 适用 | 代价/结论 |
|---|---|---|
| 当前Skill/工艺上下文 | 已实现；任意Agent设计任务 | 继续复用，但没有完整可视化编辑体验 |
| 原生工作台＋选取/预览/导出移植 | 首片推荐 | 与现有Owner、权限、RSI最容易共用；需要收敛领域依赖 |
| 完整OD sidecar＋host adapter | 后续验证 | 保留更多上游能力，但需解决第二控制面的预算/权限/终止及跨端部署 |
| 独立OD入口/外链 | 短期演示或独立工具使用 | 可以保留为辅助入口，不能作为统一项目交付闭环验收 |

## 5. enterprise应该如何融入

### 5.1 现有底座与真实缺口

已有Server/Web、Postgres/Redis/S3、SSE/任务、审批、受控文件工具、隔离Executor、登录和审计代码。下列缺口在本轮主干静态核验中仍可见：

| 领域 | 当前事实 | 对五路线的影响 |
|---|---|---|
| 成员/工作区 | team-collaboration仍使用全局membersStore/invitationsStore；若干方法忽略scope | 不能直接提供企业共享设计空间、品牌库或组织记忆 |
| 身份会话 | Cookie无Secure；logout只清Cookie未调用sessionStore.destroy；流程未见PKCE/nonce | “有OIDC代码”不能归类为只差客户接线；需要先实现修复 |
| 审计 | append读链尾再insert，未见同事务链头序列化 | 高并发共享审计与外部副作用对账有缺口；不能把桌面日志直接上传当企业审计 |
| 部署 | Compose仍有固定数据库示例口令、直接暴露server端口及HTTP默认入口 | “一键部署可演示”不能成为生产交付承诺 |
| Web能力 | web仍是main.tsx/styles.css为主；针对server/web的Owner类型/实现名搜索未见桌面Owner的同类接线 | 桌面Owner/设计上下文不会自动出现在Web；需独立迁移/适配验收，不能只共用一个页面 |

上述为静态缺口确认，不是完整安全渗透结果。

### 5.2 企业路线分成两个范围

**企业必需底座：** E01基线、E02成员持久化、E03集中授权、E04会话撤权、E06审计一致性、E09部署加固、E12真实业务终态。围绕一个选定客户的单租户试点收口，仍保留workspace边界。IdP/KMS/SIEM等真实外部端点按合同选用。

**可选产品能力：** 原P01套餐、P02用量、P03工作回顾、P04浏览器Workflow、P05Awareness。它们不是同等优先级的“企业必做五件套”。先交付客户真正购买的任务环；套餐计费、复杂Browser Workflow可以后置。

### 5.3 五路线之间的去重

| 共用能力 | 复用关系 | 权威边界 |
|---|---|---|
| 产物与版本 | 设计工作台→Harness验证→Owner交付→人工验收 | 设计预览latest与交付冻结revision分开；依赖文件一并绑定 |
| 反馈事件 | RSI判断标签＋OpenDesign局部修改/采纳＋P05Awareness输入 | 人工明确行为是原始事件，偏好/质量是带版本派生；AI评审另记来源 |
| 记忆 | 现有memory审批＋RSI条件化候选＋P05用户控制 | 先个人/项目scope，组织推广另审批；删除/缓存失效共用 |
| 用量 | 已有span/token/运行数据＋P02归因 | 桌面默认本地；企业只采集获授权组织数据；shared/unknown不可重复计费 |
| 授权/撤权 | CA动作重验＋enterprise成员/策略 | 共享契约与规则语义；不同host由各自权威服务执行 |
| 审计 | CA执行意图/回执＋企业事务审计/outbox | 桌面JSONL与企业Postgres职责不同，事件DTO可共用 |
| 工作回顾 | P03消费项目成果/事实/成本摘要 | 不等于RSI训练；外发需要独立投递授权与回执 |
| 品牌/设计资源 | OpenDesign设计系统＋企业批准资源版本 | 组织资源访问与项目选择分开；不能以品牌库内容提升执行权限 |

P04浏览器Workflow与设计产物iframe预览是两种能力，不能因为都“在浏览器里”而合并权限和执行规则。

### 5.4 对企业介绍页的意见

介绍页的财税法、调度、CRM/ERP、工业视觉可以保留为长期场景地图。当前首发建议聚焦“企业可控的项目与内容交付工作台”，先用营销/方案/运营报告一类低外部副作用场景做完整交付。

当前页将企业身份、成员/权限、审计归为“已有实现、待真实环境验收”，会掩盖上述仍需产品实现的缺口。建议对外明确拆成“已有可演示”“实现待补齐”“外部环境待验收”“方向规划”；当前未修改介绍页、README或宣传承诺。

企业品牌资料、源文件、截图和反馈不能默认进入个人全局记忆、外部模型、遥测或公开分享。离线模式也不能仅靠“自带API Key”命名成立，需验证字体/CDN、模型、导出、更新和插件等实际出站路径。

## 6. 首个共同验收场景

建议选择一个真实项目内的“企业品牌方案/运营汇报”任务，冻结一套批准品牌规范、授权源材料与验收标准：

1. Owner组织任务，用户确认目标/范围，绑定现有执行身份。
2. Agent使用已合入设计Skill，生成一个HTML汇报或deck；工作台展示预览、品牌版本和源材料引用。
3. 用户选取局部元素或页面提出修改，生成新revision，保留旧版；旧反馈不误作用于新版。
4. Harness做结构/资源/链接/固定规则检查；视觉质量和业务内容由Reviewer与人验收分层处理。
5. 用户明确接受/要求修改，记录actor、execution、artifact revision与reason；历史判断不覆盖。
6. 既有span/token参与本地用量分析；人工反馈进入RSI，符合条件才生成待审批偏好/纠错候选。
7. 通过后导出选定revision。若涉及共享、发布、飞书外发，另走现有批准和回执，不把导出默认为发布。
8. 企业阶段在另一授权用户/工作区验证隔离、撤权、审计与恢复；在客户端成功不等于服务端通过。

该场景可同时检验五个方向，却不要求先完成CRM、ERP、工业视觉、自动训练或整套SaaS商业系统。

## 7. 调整后的实施节奏

不将三路线24～36工作日、企业99～153人日与OpenDesign简单相加；它们存在大量复用，也有目前尚未证明的跨host适配成本。

| 里程碑 | 必做交付 | 与其他项的并行/依赖 | 验收结果 |
|---|---|---|---|
| F0：2～3工作日调查时间盒 | 复用历史数据；固定五路线基线；设计组件依赖清单；企业API权限矩阵；冻结首个真实任务 | 不启动付费实验或部署 | 一份可执行契约与拆包清单，重新估算 |
| F1：桌面可用切片 | J1人工判断/历史关联＋设计工作台的品牌选择、预览、局部反馈、版本/导出 | S1执行边界同步修复；企业E02/E03/E04可由另一工程流推进 | 真实任务可产出、修改和明确接收；不足项可读 |
| F2：受控连续交付 | E1证据/新鲜度、S2停止/恢复、原生设计组件接项目交付 | Q1执行观测立即复用已有数据；人验收质量不虚报 | 修改标准/伪造回执/越权/撤权测试与真实路径通过 |
| F3：单客户企业试点 | 身份、成员、scope、审计、部署加固；选择的设计/任务环做Server/Web适配 | 不等待复杂套餐、全目录联邦、浏览器Workflow | Linux目标环境任务终态、产物与客户签收 |
| F4：数据驱动增强 | 人验收指标、采纳证据、条件化记忆候选；按价值评估OD sidecar | 数据来源/标签/版本可比性先成立 | 证据充分才报告改善；小样本保持不足 |
| 后续合同范围 | 企业P01/P03/P04、完整离线资源、外部KMS/SIEM/目录、更多设计类型 | 独立选型和验收 | 每项明确范围与费用，不继承其他门禁PASS |

对OpenDesign原生工作台建议先按10～18人日做小范围估算，包含预览/桥接、版本反馈、导出与现有链集成；这是未做原型验证的工程假设。完整sidecar/第二运行时不计入。企业E/P原估算保留作原范围参考，F0确定首客户/部署/资源后才能形成可靠总排期。

若当前只有一名主力工程人员：先F0与桌面共同切片，企业先完成阻断缺口清单和身份/授权契约，避免同时改两套runtime。若已有明确企业合同和客户环境，可把E02/E03/E04/E09提到F1并行或优先，业务工作台按合同范围缩小。

## 8. BDD与验收重点

- 同一个旧版标注不能对新版文件直接执行；同名文件不能串项目、串workspace或串租户。
- 模型产生的HTML、iframe消息、设计资源和记忆都不能修改grant、verifier或业务验收。
- 品牌/token缺失、外部资源不可达、导出失败显示真实状态；不静默宣布符合规范。
- 修改后的成果需要新验证；打开预览、点击导出、AI自评均不自动生成business_accepted。
- 个人记忆/反馈默认私人；组织管理员身份不自动授予读取所有个人内容的权利。
- 企业用户停用或降权后，旧会话、后台任务、SSE/导出与下一工具调用的权限都要复核。
- 发布/外发响应丢失保留unknown，不自动重试重复发布；停止不能声称撤回已发生的外部效果。
- 桌面、企业API和可选sidecar分别验收；源码存在、mock测试、安装包和真实用户接受分开记录。

## 9. 源码复查位置

| 范围 | 定位 |
|---|---|
| Gravitas内容已合入 | `apps/electron/default-skills/NOTICE-OPENDESIGN.md`、`design-context.ts`、`adapters/pi-skill-loader.ts`、`agent-runtime/tool-impls/skill-tool.ts`、`agent-prompt-builder.ts`；主干PR #45提交bc1da1d2 |
| Gravitas预览 | `apps/electron/src/renderer/components/diff/DiffTabContent.tsx`、`PreviewPanel.tsx`、`atoms/preview-atoms.ts`；`main/lib/file-preview-service.ts` |
| OD组件边界 | `packages/components/src/index.ts`、`packages/host/src/index.ts`、`apps/web/src/components/FileViewer.tsx`、`file-viewer-render-mode.ts` |
| OD外部编排接缝 | `docs/orchestrator-workspaces.md`、`packages/contracts/src/api/workspaces.ts`、`apps/daemon/src/workspace-contract.ts`、`import-export-routes.ts`、`routes/runs.ts` |
| OD数据/安全边界 | 根`AGENTS.md`的Daemon data directory contract、`docs/architecture.md`、`docs/deployment/docker.md`；不以旧architecture-boundaries的延期鉴权描述取代当前实现 |
| OD待实施设计 | `specs/current/creative-memory-integration-shape.md`、`chat-artifact-versioning-design.md` |
| 企业真实缺口 | 主干`apps/server/src/team-collaboration.ts`、`auth-routes.ts`、`audit.ts`、`docker-compose.production.yml`；`apps/web/src/main.tsx` |
| 企业计划/对外口径 | `docs/enterprise/private-deployment-plan.md`、`private-deployment-ledger.md`、`index.html`、`README.md` |

本轮仅新增本综合意见并补充原规划入口；其他项目与治理文档未改。
