# Gravitas 2.0 媒体专项台账

> 2026-12-22 · [联合 PRD](Gravitas-2.0-PRD.md) 覆盖信息工作台与视频生成。本文末节记录本轮增量。

2026-12-20 · 基线 0b5a6e61 · 独立分支 codex/gravitas-media-foundation

本表只维护 G29–G42。共 14 项，按下表区分独立实现和集成缺口。真实供应商与安装版验收均为 0。G01–G28 以修复分支的主台账为准，本表不修改其状态或放行标准。

## 最新验证

Core 0.2.37。11 个媒体测试文件逐个独立运行，58 项通过。Core 类型检查及媒体目录 Biome lint 通过。旧 Provider 回归 19 项通过，1 项在本机回环监听处报 EADDRINUSE。以下早期批次数字仅代表当时快照。

独立测试使用本机临时目录和合成素材。云端及 ComfyUI 响应是模拟数据，FFmpeg 合成、ffprobe 探测、文件校验均实际执行。未接入产品入口，未调用真实模型，未做发布。分支与修复线 3370621b 已做 Git 预合并检查，未更改修复工作树。

## 进度与交接

| ID | 范围 | 当前证据 | 下一步与前置 |
|---|---|---|---|
| G29 | 能力目录 | 统一渠道目录与本地筛选待复核，按启用型号列出操作，重复 ID 拒绝。 | G01/G02 后对接实际渠道和模型启用状态，复测旧配置与 UI |
| G30 | 任务与费用 | 只读费用试算及查询协议已测。不持久化，不扣费；报价缺失、过期时显示未知。 | 复用 G05/G06/G10 的授权、占额、持久化、未知结果对账及取消策略，禁止另建账本 |
| G31 | 素材与版本 | 下载、摘要和合成来源清单已离线验证。核验返回独立快照，校验版本变化与成片篡改。 | G07 后从授权记录取来源，外发前检查范围；临时 URL 不算交付 |
| G32 | HappyWan | 协议待复核。标准版与 Token Plan 分离，支持文生、首尾帧、多参考、编辑与延长 | 分账户核对套餐权益和自动化限制，验证 45 秒边界、音画及费用 |
| G33 | Seedance 2.5 | 协议待复核。文生、首帧、首尾帧、图音视频参考 | 保留旧引擎，复测旧渠道、真实素材、音轨与历史任务 |
| G34 | MiniMax H3 | 协议待复核。沿用仓库 V2 文生和首帧，5/10 秒、768P | 核实账户端点、规格、回执 ID 和无 ID 的关联策略 |
| G35 | Kling 2.6 与 3.0 | 2.6 文生、首帧、原生音频、动作参考与 3.0 多镜头、元素引用已模拟验证。 | 核验地区、已有元素权限、动作参考素材限制与真实多镜头输出 |
| G36 | Agent 与工作台 | 独立能力列表、旧引擎别名和费用查询已实现。未注册 IPC 和 Agent 工具。 | G11/G16 后统一工具和选模入口，保留现有双引擎兼容映射和回滚 |
| G37 | Owner 交付 | 独立镜头换版及成片检查已实测。仅处理已明确选择的镜头和独立配音，未触发 Owner。 | G08/G10/G11 后验证单镜返工、取消迟到、硬要求与人工审核，发布另走 G22 |
| G38 | Google | 双渠道协议待复核。Omni 生成、续改与恢复，Veo 3.1 文生长任务和内嵌结果解析。 | Gemini Omni 对话式编辑需保存交互标识。Google Cloud Veo 另核账户、区域和长任务权限 |
| G39 | Runway | 已实现 Runway 文生、图生、重绘、超分与任务查询，待真实账户验证 | 单列 API 版本、视频转视频任务、查询和积分消耗，先以同源片对照 |
| G40 | 图片与音频 | Runway 四类素材协议已模拟。本地合成两版 30 秒竖屏片并验证音轨、画幅和时长。 | 实际账户验证生成图和配音，再复跑合成 |
| G41 | 实测选模 | 按同简报、同单位汇总成功数、耗时与人工时间。拒绝混合模拟样本，缺费保留未知。无真实排名。 | G18/G19/G25 后比较可用率、总成本和人工返工。样本不足不排名 |
| G42 | 本地推理 | 已实现本机 ComfyUI 的 Wan、LTX 工作流配置、排队、受信恢复、撤销排队项及取回。未装载真实权重。 | ComfyUI 用 /prompt 与 /history 关联任务，Wan、LTX 分别验证许可、硬件与离线运行，失败不转云 |

## 协议边界

从 @gravitas/core/media 导入 catalog、videoOptions、validateVideo。createVideoProvider 只接收注入的传输，createHttpVideoProvider 为可选的 HTTP 实现。当前没有应用入口、启动任务或后台定时器。仅在主进程执行授权、外发和费用检查后才可以接线。Token Plan 不默认启用无人值守调用。固定端点禁止重定向，凭据不写入任务引用。

提交只调用一次。保留 channelId、endpoint、model、taskId 供恢复，凭据轮换或身份变更需由渠道层复核。提交结果未知时保留占额并对账，不能重新创建。取消后收到创建回执仍保留 ID，取消后迟到的查询不交付。MiniMax 缺少回传 ID 时标注 request-only，不能当作已独立核实身份。视频地址只代表供应商输出，下载前还需检查来源、重定向、大小与文件内容。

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

## 分批交付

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
