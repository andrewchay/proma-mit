# Gravitas 2.0 媒体专项台账

> 2026-12-22 · [联合 PRD](Gravitas-2.0-PRD.md) 覆盖信息工作台与视频生成。本文末节记录本轮增量。

2026-12-20 · 基线 0b5a6e61 · 独立分支 codex/gravitas-media-foundation

本表只维护 G29–G42。共 14 项，按下表区分独立实现和集成缺口。真实供应商与安装版验收均为 0。G01–G28 以修复分支的主台账为准，本表不修改其状态或放行标准。

## 最新验证

第一批产品接线覆盖 G29 与 G36 的只读视频选模。新媒体工作台的成片和单镜重做，以及普通 Agent 的视频选项查询，共用主进程的同一份渠道目录。现有 Seedance 与 MiniMax 仍通过原生成管线执行，选中的渠道、模型和配置版本在生成前核对。真实供应商与安装版仍待验收。

第二批覆盖 G31 与 G37 的本地部分。成片历史保存在现有新媒体 SQLite，工作台可预览和导出旧版。单镜返工保存新成片和镜头摘要，并记录未改镜头沿用的来源版本。新版记录当前成片是否含音轨。旧版记录缺失的时间和音轨信息保留未知。

以下是 Core 0.2.37 的基础批次记录。11 个媒体测试文件逐个独立运行，58 项通过。Core 类型检查及媒体目录 Biome lint 通过。旧 Provider 回归 19 项通过，1 项在本机回环监听处报 EADDRINUSE。以下早期批次数字仅代表当时快照。

独立测试使用本机临时目录和合成素材。云端及 ComfyUI 响应是模拟数据，FFmpeg 合成、ffprobe 探测、文件校验均实际执行。该基础批次未调用真实模型，也未做发布。分支与修复线 3370621b 已做 Git 预合并检查，未更改修复工作树。

## 进度与交接

| ID | 范围 | 当前证据 | 下一步与前置 |
|---|---|---|---|
| G29 | 能力目录 | Seedance、MiniMax 渠道及兼容凭据已投影到工作台。禁用渠道、明确禁用的所选模型和缺凭据选项被排除，旧选择在提交时重新校验。 | 继续补供应商能力、地域及账户权益映射 |
| G30 | 任务与费用 | 抖音工作台的 Seedance 文生视频已接入提示词外发确认、按作业限额、派发前预留及撤权。未知提交保留原占额，已受理任务重启后仅查询原任务。两个模拟强杀路径各一次 POST。 | 接实际供应商账单、远端取消和安装版。带素材的外发与其他生成入口分别接授权 |
| G31 | 素材与版本 | Core 下载和清单已验证，工作台成片历史、镜头复用摘要与按选题核验已接入。旧数据首次被换版时保留此前当前成片。 | 由授权记录补齐真实任务、供应商回执与独立配音来源 |
| G32 | HappyWan | 核对标准版与 Token Plan，新增自适应时长和画幅的模拟回归，端点隔离及读回原任务通过。 | 分账户核对套餐权益和自动化限制，验证 45 秒边界、音画及费用 |
| G33 | Seedance 2.5 | 方舟文生、首尾帧、图音视频参考和音轨选项回归通过。旧任务按原模型查询，显式超时保留终态。 | 保留旧引擎，复测旧渠道、真实素材、音轨与历史任务 |
| G34 | MiniMax H3 | 核对国内 V2 文生与首帧路径，并覆盖旧回执、业务错误、错模型及错任务类型。 | 核实账户端点、规格、回执 ID 和无 ID 的关联策略 |
| G35 | Kling 2.6 与 3.0 | 2.6 文生、首帧、原生音频、动作参考与 3.0 多镜头、元素引用已模拟验证。恢复时拒绝错型号与不明确的多输出。 | 核验地区、已有元素权限、动作参考素材限制与真实多镜头输出 |
| G36 | Agent 与工作台 | 工作台可复制精确成稿引用。交互式 Gravitas、Pi、AI SDK 会话可调用 Seedance 文生视频工具，复用 G30 的外发确认、预算预留与重启对账。产物回到选题工作台审阅。 | Claude SDK、Owner 委托、Agent 单镜返工、其他供应商及安装版待验 |
| G37 | Owner 交付 | 工作台可按指定当前或历史成片生成技术审阅清单，加入指定 Owner 项目的对话草稿。清单核对成片 SHA-256、画幅、时长、音轨，并对照返工前后的镜头摘要。现有单镜返工、配音快照与历史预览继续可用。 | 人工发送草稿及预览视听内容后完成审阅。Owner 自主制作授权、正式版本验收和安装版试点待做 |
| G38 | Google | Omni 交互恢复与按旧 ID 续改通过；Veo 3.1 新增首帧内嵌图，格式检查及同项目长任务恢复通过。 | Gemini Omni 对话式编辑需保存交互标识。Google Cloud Veo 另核账户、区域和长任务权限 |
| G39 | Runway | 文生、图生、重绘、显式超分规格与任务查询按模型回归，保留供应商估计积分。 | 单列 API 版本、视频转视频任务、查询和积分消耗，先以同源片对照 |
| G40 | 图片与音频 | Runway 按任务类型下载唯一结果，模拟过期与多产物；使用真实 PNG、MP4、WAV 完成竖屏合成及摘要复核。 | 实际账户验证生成图和配音，再复跑合成 |
| G41 | 实测选模 | 按同简报、同单位汇总成功数、耗时与人工时间。拒绝混合模拟样本，缺费保留未知。无真实排名。 | G18/G19/G25 后比较可用率、总成本和人工返工。样本不足不排名 |
| G42 | 本地推理 | Wan、LTX 冻结工作流支持节点、明确指定的权重输入及主设备可用显存预检。覆盖排队、恢复、撤销与离线模拟。 | localhost 默认端口无服务。仍需以选定权重实测断网生成、资源不足及重启恢复 |

## 协议边界

从 @gravitas/core/media 导入 catalog、videoOptions、validateVideo。createVideoProvider 只接收注入的传输，createHttpVideoProvider 为可选的 HTTP 实现。应用已使用 Core 目录读取旧引擎可用操作。新协议适配器的实际调用仍需接入主进程授权、外发和费用检查。Token Plan 不默认启用无人值守调用。固定端点禁止重定向，凭据不写入任务引用。

提交只调用一次。保留 channelId、endpoint、model、taskId 供恢复，凭据轮换或身份变更需由渠道层复核。提交结果未知时保留占额并对账，不能重新创建。取消后收到创建回执仍保留 ID，取消后迟到的查询不交付。MiniMax 缺少回传 ID 时标注 request-only，不能当作已独立核实身份。视频地址只代表供应商输出，下载前还需检查来源、重定向、大小与文件内容。

## G30 Seedance 本机费用配置

在当前应用配置目录放置 `editorial-seedance-budget.json`。配置绑定渠道的 `channelId`、`channelUpdatedAt`、模型 ID `model` 和规范化的 HTTPS API 根地址 `baseUrl`。记录审核版本 `version` 和 Unix 毫秒到期时间 `expiresAt`。以整数人民币分填入已审核的每镜头估算预留 `perShotFen` 与单作业上限 `operationLimitFen`。配置中只需渠道元数据和费用参数。

作业由成稿、分镜和返工选择绑定。首次派发或续做剩余镜头前，系统弹窗显示渠道、待提交镜头数、已有与新增占额及上限。授权最长一小时，可在工作台撤销。缺少有效配置或确认时停止新提交；已有受理回执仍可用原渠道和请求查询。授权覆盖镜头提示词，生成走文生视频。批量制作和旧引擎字符串调用可读取已有任务，新付费任务从工作台显式选择渠道发起。

提交意图与预留一并写入 G10 记录，有任务号后转入现有回执。重启时费用仍按原预留计入，供应商账单未知时实扣保持空值。撤销授权停止后续提交，已经发送的请求可继续核对。早期回执保留原请求校验，首帧不同或无法重建时提示核对原任务。

## 首批验证记录（0.2.27）

- d7d5fd5d 建立视频目录及参数校验。c0287c75 加入四家协议与传输。Core 0.2.27，无新增依赖。
- 在 packages/core 下分别执行 bun test ./src/media/catalog.test.ts、bun test ./src/media/provider.test.ts、bun test ./src/media/http.test.ts。7 + 15 + 3 项通过，共 102 条断言。覆盖 70 份参考上限、跨渠道错配、回执缺片、断网与取消。所有供应商请求均使用模拟传输。
- packages/core 的 bun run typecheck、仓库根目录的 node_modules/.bin/biome lint packages/core/src/media 通过，包自引用导入通过。
- 额外回归 src/providers 的三个测试文件共 19 通过、1 未通过。ai-sdk-bridge.test.ts:39 的 Bun.serve 在 127.0.0.1 动态端口返回 EADDRINUSE，单独启动最小服务器同样失败。旧 Provider 代码无改动，需在可监听环境复测。
- 真实验收仍需分渠道授权。用同一授权简报对比整片和分镜，覆盖重启、错版、预算不足、取消、单镜返工，核对最终文件、费用与人工审阅。真实结果与模拟记录分列。

## 接口依据

- [HappyWan](https://help.aliyun.com/zh/model-studio/happywan-video-generation-api-reference)、[Token Plan](https://help.aliyun.com/zh/model-studio/token-plan-video-generation)、[Seedance](https://docs.volcengine.com/docs/ark/create-video-generation-task-api)、[MiniMax 控制台](https://solutions.minimaxi.com/debug/video)
- [Kling 文生](https://kling.ai/document-api/api/video/2-6/text-to-video)、[首帧](https://kling.ai/document-api/api/video/2-6/image-to-video)、[任务查询](https://kling.ai/document-api/apiReference/model/textToVideo)
- [Gemini Omni](https://aistudio.google.com/docs/omni)、[Veo](https://docs.cloud.google.com/gemini/platform/models/veo/3-1-generate)、[Runway](https://docs.dev.runwayml.com/api/)
- [ComfyUI](https://docs.comfy.org/development/comfyui-server/comms_routes)、[Wan](https://github.com/Wan-Video/Wan2.2)、[LTX](https://github.com/Lightricks/LTX-2)

## 本地 ComfyUI 预检

```bash
bun scripts/check-local-video.ts /绝对路径/已审阅配置.json
```

配置 JSON 的 `profile` 使用审阅后的 `LocalProfile`，包含 `family`、API 格式 `graph`、`promptNode`、`outputNode`、可选 `port` 和由 `workflowDigest` 计算的 `digest`。可通过 `requirements.minimumFreeVramBytes` 指定主设备最低剩余显存，并在 `requirements.modelInputs` 填入要核对的 `{nodeId, input}`；权重名读取自冻结图。预检只读固定回环上的系统信息和节点元数据，检查已声明的远端 API 节点。实际离线生成仍需切断自定义节点的外网访问。

Wan 验收应锁定所选 checkpoint 和工作流。官方对其中一个 TI2V-5B 命令示例给出 24 GB 显存条件，其余组合须单独测量。LTX 的仓库代码采用 Apache-2.0，模型权重采用各版本自己的许可，安装前核对所选模型卡。按同一份 5 秒合成简报分别记运行设备、图摘要、权重版本、峰值内存、耗时、输出摘要和音轨，并在恢复时复核原任务 ID。[ComfyUI 路由](https://docs.comfy.org/development/comfyui-server/comms_routes) · [Wan2.2](https://github.com/Wan-Video/Wan2.2) · [LTX-2](https://github.com/Lightricks/LTX-2)

## 分批交付

- 2026-12-23 · G37 成片审阅交接，Electron 0.14.138 / Shared 0.2.218。专项 19 个文件共 108 项通过。工作台对选定版本的本地视频核验摘要，并使用 FFprobe 读取真实媒体指标。审阅清单附到选定 Owner 项目的对话草稿，保留普通草稿文本，重复添加同版时复用附件。测试覆盖历史版、单镜返工差异、跨选题、成稿换版、文件篡改及 Owner 附件读回。成片视听与人物一致性需人工预览。

- 2026-12-23 · G36 首条 Agent 制作链路，基于 G30，Electron 0.14.137。25 个专项文件共 250 项通过。工作台复制选题与成稿版本，Agent 使用同一渠道目录选择 Seedance，复用生成服务。人工确认绑定该作业、渠道和估算预留，安全及计划模式、缺少人工确认的会话无法发起制作。模拟覆盖拒绝、过期引用、错渠道、撤权和原任务恢复。同一作业重入只提交一次。真实供应商与安装版待验证。

- 2026-12-23 · G30 Seedance 授权与占额，基于 #250，Electron 0.14.136 / Shared 0.2.217。19 个专项文件共 159 项通过。模拟覆盖缺授权、拒绝、超额、过期、撤权、禁止图像外发、部分续作累计及错凭据。两条强杀恢复路径各只提交一次，另验证已核对旧回执后可明确授权新作业。未知提交保留占额，重启查询已受理任务没有新增占额。真实账单与安装版待验。

- 2026-12-23 · G30 Seedance 单渠道，基于 #248 合并后的 `344f7a28`。同一稿件版本、同一镜头、同一请求的已受理回执保存在现有新媒体 SQLite，未知派发复用 G10 的动作记录。运行子进程模拟 Seedance 后，以真实 SIGKILL 分别中断「供应商已受理、本机未写回执」和「本机已写任务号、GET 尚未完成」。前者在新进程显示待对账，换凭据也不会重发。后者校验原渠道、凭据与请求后只发送 GET，换渠道或凭据拒绝恢复。两条路径各一次 POST，测试通过 19 个文件共 154 项。本批覆盖抖音工作台的 Seedance，真实 API、预算占额与安装版强杀待验。

- 2026-12-23 · G37 本地配音，Electron 0.14.134 / Shared 0.2.215。选题工作台为已有成片打开系统文件选择器，保存音频快照、新 MP4 及版本关系。音频过短补静音，过长按视频轨时长截断。保留原成片与画面数据，原批准随版本变化失效。17 个专项测试文件共 120 项通过。FFmpeg 7.1 与 9.1 用合成 WAV 验证配音、重开数据库、单镜沿用和被篡改配音拦截。全片重新生成沿用原生成管线的音轨行为，Owner 与安装版仍待接线和验收。

- 2026-12-23 · G30 与 G37 合并验证，Electron 0.14.135 / Shared 0.2.216。19 个专项测试文件共 155 项通过，包含两个 SIGKILL 时点的 Seedance 恢复、工作台交互及本地配音的单镜返工。成片历史测试在 FFmpeg 7.1 和 9.1 均通过。

- 2026-12-22 · Core 0.2.41 · G42，11 个 Core 媒体测试文件共 71 项通过，含 Wan/LTX 两套节点架构模拟、缺权重、声明为 API 的节点、主设备显存不足、取消和离线。实际调用本机预检命令返回 `unavailable`，未运行模型。

- 2026-12-22 · Core 0.2.40 · G38–G40，11 个 Core 媒体测试文件共 67 项通过。根据 [Gemini Omni REST](https://aistudio.google.com/docs/omni)、[Veo 首帧接口](https://docs.cloud.google.com/gemini/platform/models/video/generate-videos-from-an-image) 和 [Runway API](https://docs.dev.runwayml.com/api/) 校验请求契约。用真实 FFmpeg 合成模拟下载的图片、视频与语音。扩展新媒体回归运行了 63 个文件，其中三个既有 Chromium 套件在 macOS Mach 端口预检失败。真实渠道和账单待验。

- 2026-12-22 · Core 0.2.39 · G32–G35，7 个测试文件共 66 项通过。模拟历史请求独立恢复后仅查询，并覆盖自适应参数、超时终态、错型号、业务错误、不同任务类型和不明确的多输出。核对 [HappyWan 标准接口](https://help.aliyun.com/en/model-studio/happywan-video-generation-api-reference)、[Token Plan](https://help.aliyun.com/en/model-studio/token-plan-video-generation)、[Seedance 查询](https://docs.volcengine.com/docs/ark/get-video-generation-task-api)、[MiniMax H3 国内 V2 查询](https://platform.minimax.cn/docs/api-reference/video-generation-v2-query) 与 [Kling 2.6 图生](https://kling.ai/document-api/api/video/2-6/image-to-video)。账户权益、费用与真实素材待验。

- 2026-12-22 · G31/G37 第二批，Electron 0.14.133 / Shared 0.2.214。7 个回归文件共 54 项通过。真实 FFmpeg 7.1 与 9.1 软编解码合成镜头和嵌入式合成音轨，镜头生成和字幕栅格化由测试夹具提供。验证单镜变更、未改镜头摘要一致、重开数据库、旧记录归档、跨选题拒绝、文件篡改与 Chromium 中历史版预览和导出参数。成片与镜头文件须与 SQLite 一起备份。真实生成、独立配音产品接线及 Owner 最终交付待验。

- 2026-12-22 · G29/G36 第一批产品接线，Electron 0.14.132 / Shared 0.2.213。7 个回归文件共 68 项通过，包括 Chromium 中旧抖音草稿的成片与单镜头表单、渠道撤下后重新选择，以及工作台 IPC 与 Agent 工具结果一致、凭据不外露和过期选择拒绝。供应商 API 与安装版尚未验收。

- Core 0.2.28 · G31 新增 2 项离线测试，覆盖截断、越界、取消和历史版本。文件头只能作初筛，解码验证单列。

- Core 0.2.29 · G31 补测中断流和提前拒收，确保删除临时文件且不回传签名地址。

Runway 依据 [官方请求与任务协议](https://docs.dev.runwayml.com/api/)，固定 X-Runway-Version 2024-11-06。生成能力按接口区分，账户、计费、地区、超分默认参数与输出格式须逐个实测。

- Core 0.2.30 · G39/G40 共 10 项模拟测试。包括串号、缺画幅、限流和成功缺片。

Google 核对 [Omni REST](https://aistudio.google.com/docs/omni) 和 [Cloud 长任务](https://docs.cloud.google.com/gemini/platform/models/video/generate-videos-from-an-image)。当前仅支持内嵌 MP4，Omni 使用 API Key，Veo 固定 us-central1 并使用调用方提供的 OAuth 访问令牌。跨项目、无结果及未识别的存储引用不作成功。

- Core 0.2.31 · G38 三项模拟测试，验证交互归属、输出来源和跨项目拒绝。

- Core 0.2.32 · G31/G38 统一 MP4 首部检查，补测本地取消与迟到回执，未确认的远端终态保留未知。

- Core 0.2.33 · G37/G40 在本机以 MEDIA_LONG_TEST=1 执行 studio.test.ts。两张合成色卡、合成音调、两段各 15 秒，720×1280，换一镜重制，原文件摘要仍有效。无模型质量结论。

- Core 0.2.33 · FFmpeg 7.1 的两秒样本出现短帧，改为逐镜头按帧裁切并指定恒定 24 fps。7.1 与 9.1 均通过 30 秒换版实测。

- Core 0.2.34 · G42 四项离线模拟。固定回环地址，失败不切云，不调用全局中断。仅接受已审阅的 API 工作流，端口、模型族和节点绑定摘要。节点自身是否联网须在实际部署中验证。

可灵专项参考 [2.6 动作控制](https://kling.ai/document-api/api/video/2-6/motion-control) 和 [3.0 多镜头](https://kling.ai/document-api/api/video/3-0-omni)。仅引用已存在的元素 ID，未创建远端人物库。动作源时长由上游探测后提供。

- Core 0.2.35 · G35 四项测试验证角色、镜头、源视频时长记录和任务查询。未核实的动作输入在提交前拒绝。

- Core 0.2.36 · G29/G30/G36/G41 五项离线测试。费率为调用方按单一规格提供的最小单位整数，时长为毫秒，按单次向上取整，实际供应商计费规则须核实。

- Core 0.2.37 · G31/G37 新增一条离线串联测试，模拟两次创建与查询，下载真实格式视频与音频，合成并验证来源缺失、摘要篡改、异步替换和成片损坏。来源记录须由可信任务层提供，清单只验证绑定及完整性。

## 工作台接线与真实验收 · 2026-12-22

[联合 PRD](Gravitas-2.0-PRD.md) · [主台账与批次](Gravitas-2.0-Ledger.md)。本表继续维护 G29–G42。G53、G54 只记录跨模块接线，避免对相同 Provider 重复立项。

d12adbc3 逐文件复跑 11 个媒体测试文件，58 通过、0 失败、0 跳过，包含 studio 与 lineage 的真实本地合成。协议响应仍为模拟。工作台入口、真实供应商、真实权重和安装版尚未验收。

| 批次及责任 | 对接内容 | 通过条件 | 未通过时 |
|---|---|---|---|
| B0 主进程 | G29–G31，G05/G06/G07/G10 | 旧渠道启用项和历史别名可读。模拟占额、未知创建与撤销，双击仅一次逻辑提交 | 只开放目录、报价预览和历史读取 |
| B1 新媒体 | G31/G36/G37/G40 本地部分 | 从工作台导入三镜素材和音轨，输出 30 秒竖屏 MP4、检查结果与来源清单。缺工具、短帧和损坏有原因 | 保留原片与简报，关闭合成 |
| B2 Agent | G30/G36 与 G53，先选 G33 或 G32 标准渠道 | 真账号单镜创建、查询、下载、播放、账单核对。覆盖重启恢复和无授权零提交。新旧入口关联同一作业 | 关闭该渠道新增提交，未决任务继续对账 |
| B2 评审 | G37/G40 与 G54 | 本地数字图层可逐项核对，替换单镜后只更新相关版本，旧文件和旧决定可追溯 | 禁止自动交付，保留人工检查 |
| B3 渠道 | G32–G35/G38–G40/G42 | 每一端点和操作各有独立记录。覆盖套餐差异、音轨、角色与素材权限、请求关联、本地队列和离线失败 | 默认只启用已验证组合，本地失败留在本地 |
| B4 Owner / 内观 | G37/G41、G22 与 G55/G56 | 取消迟到不交付，输入变更不重复扣费。实验有同简报配对，人工审阅与真实发布分列 | 关闭自动路由与发布，保留导出和历史 |

单渠道证据表逐次追加账户类型与地区、端点身份、模型及操作、输入摘要、授权版本、预计与实际费用及单位、回执关联强度、耗时、输出摘要、音视频检查、人工结论、失败原因和支持范围。账号仅记录脱敏标识。上线判断以验证过的具体组合为准。
