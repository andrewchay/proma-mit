# 调研笔记：NewMax（newmax.cc）与 Cola（colaos.ai）可借鉴到 Gravitas 的点

调研时间：2026-10-22。来源为两家官网公开页面（newmax.cc 首页 + /enterprise；colaos.ai 首页 + /skills/ + /cola-crew + /download.html），未做源码逆向。前序相关调研：`penguin-hermes-borrowing.md`（自演化/编排方向）。

## 一、总览判断

| 维度 | NewMax | Cola | Gravitas 现状 |
| --- | --- | --- | --- |
| 形态 | 桌面 Agent（macOS/Win/Linux），移动端内测 | 桌面（macOS Intel/AS + Win x64/ARM64）+ iOS/Android 移动端 | 桌面（Electron），无移动端 |
| 定位 | 本地优先 AI Agent 工作台，「重复工作交给 NewMax」 | AI Sidekick / 伴侣（She/她），情感化 + 个性化 | 通用 AI Agent 工作台 |
| 与 Gravitas 重叠 | **极高**（工作区/Skill/多模型/定时任务/权限审批/浏览器自动化/项目看板几乎一一对应） | 中（多模型、Skill、记忆重叠；情感路线不同） | — |
| 商业模式 | 个人免费 BYOK → 企业席位年费 → 私有化定制 | 订阅 + Credits（托管模型，50+ 预置，无 BYOK 主打） | BSL 1.1 开源，免费 BYOK，未商业化 |
| 团队/公司 | 独立站 + 公众号社群，面向国内为主 | MARSWAVE PTE. LTD.（新加坡），Discord/X/飞书/微信全渠道 | — |

两家共同验证的市场信号：**本地优先（数据不出边界）、Skills 生态、多模型接入、定时自动化、权限审批、IM（飞书）集成、移动端接力**都是标配方向；其中「本地优先」和「Skill 生态」被两家同时重仓，直接验证了 Gravitas 的定位选择。

## 二、NewMax（newmax.cc）详情

Slogan：「让时间，重新属于你。重复工作，交给 NewMax。」

### 1. 个人版功能（免费，BYOK）
- 本地优先工作区：每工作区绑定本地文件夹，独立保存对话、项目、定时任务和 Skill 配置。
- 文件能力：拖拽/@ 引用；PDF、Office、Markdown、代码、SQLite、图片、音视频；改文件有 diff 预览。
- 多媒体生成流水线：切图、压缩、转格式、配音、字幕、BGM、视频合成、批量导出。
- Agentic：文件工具、终端命令、联网搜索、网页读取、子代理；权限模式 + 命令白名单 + 审批条（本次批准/本会话允许/拒绝）。
- **浏览器自动化用「本机 Chrome」**：点击/填写/发布/跨页操作；**常用流程保存成浏览器 Workflow 一键复用**；失败保留页面状态继续接管。
- 长期项目与记忆：计划文档、任务看板、排期、依赖、产出文件；**长期记忆 + 按日记忆；项目/任务结束自动提取偏好、决策和进展**。
- Skill 系统：按消息启用、斜杠命令、绑定项目与定时任务自动注入；社区技能安装 + 本地 ZIP/文件夹安装。
- 多模型路由：二级模型菜单、按对话记住模型、订阅账号、**智能路由与失败无感切换**。
- **快速唤起小窗（默认 Command+W）**：小窗内切模型/Skill/思考预算/联网，发送后跳回主窗口。
- **本地语音输入**：下载本地语音模型，按住说话松开转文字。
- **AI 洞察**：每日回顾（会话摘要、未回复消息、使用统计、代码生成统计）；深度洞察按周/双周/月分析路线图、趋势、研究主题，**推送到已配置的 IM 渠道**。
- 数据导出 JSON/Excel，本地自动备份目录与频率可配。
- 官网配置：安全白皮书页、AI 学院（内容营销）、分享页、产品故事/团队页。

### 2. 企业版（商业化核心参照）
- 基础版 **¥12,999/年**（≤30 人，约 ¥36/人/月）：仅一级 Skill 分类、仅所有者管理员、无用量统计。
- 专业版 **¥49,999/年**（≤150 人，约 ¥28/人/月，标「推荐」）：二级 Skill 分类、多管理员、AI/Skill 用量统计。
- 定制版：联系销售，私有化部署（Docker/K8s 一键部署）、SSO/LDAP/OIDC、审计日志、模型白名单与用量配额、等保/SOC2 合规、专属客户成功经理 + SLA、业务流程定制。
- 行业话术：金融保险、法律咨询、医疗、制造、政府（全部围绕「数据敏感」叙事）。
- 交付流程页面化：需求沟通 → 环境评估 → 部署交付 → 培训上线。
- 开通方式：先创建组织（组织名/公司全称/规模/联系人）再微信扫码购买，仅年付。

**关键观察：付费点设计**。企业版功能分层不是加功能，而是把「Skill 分类层级、管理员数量、用量统计可见性」做成档位——Skill 生态治理本身就是企业价值，且边际成本极低。

## 三、Cola（colaos.ai，MARSWAVE PTE. LTD.）详情

Slogan：「An AI partner that lives on your computer. It understands you, remembers you, and gets the work done.」产品人格化（She），主打「懂你」而非「能干」。

### 1. 产品核心
- **Awareness**：从用户反复确认的选择中学习「偏好、边界、工作方式」，逐次校准对话与任务。示例对话：用户说周五下午没电 → Cola 记住并主动建议把评审约到上午；用户说最近睡不好 → Cola 调整提醒节奏。
- **Imprints（印记）**：把对话中「触动的时刻与想法」沉淀为可打开的记忆卡片，文案是第二人称洞察（例：「你不怕复杂，让你疲惫的是方向未明时被推着走……」）。
- **Cozy**：每日推荐（recommendations）+ whispers（个人笔记与 check-in）。
- **Awareness Tree**：跨对话的模式与连接可视化。
- 长期记忆、Auto model（每个任务自动选最合适模型）、50+ 预置模型/工具/Skill（「No Setup, Just Start」）。
- 实用面：桌面/文件整理（含重复文件进 Review、承诺不删）、周报生成 + 行动项 + 日历事件、幻灯片、视频发布元数据、夜间自动任务、面试陪练、图像/播客生成。
- 模型：OpenAI、Claude、Kimi、DeepSeek、智谱、Seedance（视频）。

### 2. 定价（订阅 + Credits 双池）
- Basic $10/月：15,000 Auto credits（仅 Auto 模型）+ 0 general credits。
- Plus $30/月：15,000 Auto + 22,000 general credits。
- Pro $99/月：15,000 Auto + 108,000 general credits。
- 双池设计：Auto credits 只能用于自动路由的 Auto 模型（成本可控），general credits 任意模型；按月重置不滚存；credits 可消费图片/视频/音频生成。
- 新用户 3 天会员试用（价值 ¥20）。

### 3. Cola Skill 集市
- 分类：Creative & Design、Growth & Marketing、Product & Tech、Solo Business、Workplace & Office、Self-improvement、Teaching、Research & Analysis、E-commerce Operations。
- **创作者生态**：每技能有作者署名 + 头像 + 累计使用量（humanizer-zh 17K、ego-lite 10K、webnovel-writer 7.1K）；有 Creators 页面。
- 热门技能画像偏中文创作者市场：去 AI 味写作、百万字网文、小说→短剧全流程、投资分析框架、浏览器自动化（保留登录态、并行不干扰日常浏览）。

### 4. Cola Crew（注意：不是多 Agent 编组）
是**共创推荐计划**（ambassador/affiliate）：无限邀请码；$2/有效注册（credits）；首月付费 5%（邀请型 10%）佣金无上限；可升级「Cola Friends」——内容型（$10/天 credits + $100/月里程碑，要求真实教程/案例输出）、邀请型（$5/天 credits，要求每月 ≥2 有效付费用户）；飞书表单申请。增长端参考价值大于产品端。

## 四、与 Gravitas 现状对照与借鉴点

Gravitas 已有：多 Provider 渠道（AES 加密）、4 runtime adapter、多工作区、MCP、Skills 集市 + default-skills semver 同步、权限三态 + 跨会话 allowlist、审计 JSONL + 审计 UI、usage/cost ledger、Automation 定时任务、sub-agent + 协作子会话、项目协作链（决策/DACI/交付/验收/交接）、灵动岛、proma-memory、Web Bridge（受管浏览器 + CDP Bridge）、Computer Use、goal-runtime、飞书集成。**上表功能两家没有任何一家在 Agent 编排深度、权限安全、项目治理上超过 Gravitas；差距集中在商业化包装、增长生态与「用户理解的温度」上。**

### 从 NewMax 借鉴（按建议优先级）

1. **企业版分层 + 付费点设计（P0，商业化直接参照）**：免费个人 → 席位年费（30/150 人两档）→ 私有化定制。付费点 = Skill 分类层级、管理员数量、用量统计可见性、SSO/审计/白名单。Gravitas 的 workspace/审计/usage ledger 架构已就绪，缺的只是组织层（组织、成员、角色、配额下发）与定价页。建议产出企业版草案页验证定价话术。
2. **用量统计面板（P0）**：把已有 usage/cost ledger 渲染为「AI 用量 / Skill 用量」可视面板（按成员/工作区/技能维度），这既是个人版价值也是企业版卖点。
3. **AI 洞察每日/每周回顾（P1）**：每日回顾（会话摘要、使用统计）+ 周/月深度洞察（趋势、主题），推送到飞书。Gravitas 的 Automation + 飞书 + usage ledger 三件套已齐，做一个「每日回顾」自动化模板即可低成本落地。
4. **浏览器 Workflow 保存复用（P1）**：Web Bridge 审计 JSONL 已记录操作序列；增加「把一次成功的浏览器操作序列固化为一键 Workflow、失败保留页面状态接管」的用户面。注意与 NewMax 的差异点：Gravitas 是受管浏览器优先 + CDP 连本机 Chrome，可宣传「两种模式都支持」。
5. **数据导出与自动备份用户面（P2）**：storage-contract 已有边界，补「导出全部/当前工作区（JSON/Excel）+ 自动备份目录与频率」设置页。
6. **本地语音输入（P2）**：按住说话松开转文字；差异化需求，可后置。
7. **信任营销物（P2）**：安全白皮书页（Gravitas 有真实审计/加密/本地存储可写）；「AI 学院」式内容营销；产品故事页。

### 从 Cola 借鉴

1. **Awareness——「偏好/边界/工作方式」结构化认知（P1，产品温度最大差距）**：proma-memory 目前偏事实记忆；增加「用户偏好/边界/工作方式」专用维度（如：沟通语气偏好、会议时间偏好、报告格式偏好、明确禁止事项），并在 UI 上让用户可见可编辑可删除（信任面）。这是 Cola 的「懂你」叙事内核，Gravitas 用现有记忆架构即可承接。
2. **Imprints / Awareness Tree——记忆产品化呈现（P2）**：把记忆从配置文件变成「可打开的卡片 + 关系图」。灵动岛是现成入口：每日一条 imprint 式回顾从灵动岛浮出，情绪价值高。
3. **Auto model 自动选模型（P1）**：Gravitas 多渠道多模型能力强但选择负担在用户；增加「Auto」档，按任务类型/成本/历史成功率自动路由（与渠道健康检查、故障转移打通）。Cola 用 Auto credits 双池把「自动选模型」做成了**成本控制手段**（限定低成本模型池）兼**卖点**，这个设计值得抄。
4. **订阅 + Credits 双池计费（P2，若走托管计费）**：Auto credits（低成本模型池专用）+ general credits（任意模型）+ 月度重置 + 多媒体消费。与 NewMax 席位制是两条路线：Cola 适合 C 端轻订阅，NewMax 适合 B 端席位。Gravitas 可先用 BYOK 免费 + 未来二选一。
5. **Skill 集市创作者生态（P1）**：Gravitas skills 已有集市，补「作者署名 + 使用量 + 分类目录 + 创作者页」。技能是获客漏斗（humanizer-zh 单技能 17K 使用的证据），创作者需要身份感与数据反馈。default-skills 的 semver 机制不受影响。
6. **Cola Crew 返佣体系（P3，增长期再做）**：$2/注册 + 首月佣金 + Friends 分级 + 内容型/邀请型双轨；开源项目可结合「贡献者 → 布道者」路径设计。
7. **移动端接力（P3）**：两家的移动叙事一致（「离开电脑，继续在干」/内测）；Gravitas 短期可不做，长期把「任务在桌面跑、手机收结果/批准」作为方向（飞书通知 → 飞书批准是低成本中间态）。

### Gravitas 应守住的差异化（两家都没有）

1. **评测/自演化闭环**（penguin 调研确认的蓝海）：两家均无 benchmark/评分/回归体系。
2. **项目协作治理深度**：决策版本化、DACI、DoD、依赖交接、验收链——NewMax 只有轻量看板，Cola 没有。
3. **权限与审计深度**：Web Bridge/Computer Use 逐项确认、审计 UI、fail-closed 设计远超两家的宣传颗粒度。
4. **多 runtime（claude/proma/pi/ai-sdk）与开源 BSL**：技术纵深 + 可自托管是私有化市场的天然门票——NewMax 靠私有化收费，Gravitas 开源可自部署本身即是竞争武器。

## 五、建议的最小动作清单

1. 企业版定价与分层草案页（对齐 NewMax 三档结构，付费点用 Skill 治理/用量/管理员/SSO），不写代码，先验证话术。
2. usage ledger → 用量统计面板（个人版可见，企业版按成员）。
3. 「每日回顾」自动化模板（Automation + 飞书推送 + usage 数据）。
4. proma-memory 增加「偏好/边界/工作方式」维度 + 用户可见可编辑面板（Awareness 对标）。
5. Auto 模型档（自动路由 + 低成本池），评估与渠道故障转移合并实现。
6. Skill 集市补作者与使用量展示。
