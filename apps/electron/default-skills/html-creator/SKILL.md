---
name: html-creator
description: "将文档、数据、会议纪要或会话内容做成可预览和分享的 HTML 报告、信息图、看板、多视图交互工作台、设计参考提取、交互式科学可视化、落地页或网页版演示 deck。也用于修改、修复现有 HTML、增加图表和优化移动端。不用于纯问答、完整应用开发、视频或独立动画。"
version: 2.0.0
---

# HTML Creator

将用户材料编排成可独立阅读的 HTML。只按需读取本目录下的资源。以用户目标和原始材料为准，风格卡里的库名、还原比例与实现提示只作参考。

## 判断任务

1. **编辑**：读完整现有页面，定位受影响内容，保留已有技术栈、交互、链接和数据。按最小范围修改，不因替换次数重写整页。大改保留原件或可恢复版本。检查修改前后差异和原有功能。
2. **新建**：读取指定文档、当前材料和上下文。提炼受众、核心判断、证据、限制条件及来源。已有内容时不要重复询问。缺关键事实才澄清，无法核验处注明未知；禁止虚构数据、引用、资产或验证状态。
3. **选形态**：长文按章节跳读，决策页让主张紧邻证据，看板说明指标口径与筛选范围，科学演示把假设、公式和结果放在一起，投屏演示每页一个观点。交互只用来帮助理解，不要求后端。用户要求可编辑 PPTX 时不要把 HTML 当作 PPTX。

## 2.0 结构化制作

用户要交互工作台、联动分析或沿用已有 HTML 的设计时，先读[制作与验证](references/workspace.md)。从参考提取可复用样式，按用户要求选择组件。对于可累加的分期计数，优先写 JSON 契约并运行 scripts/creator.js build，静态通过后用 --browser 验证并自动修复溢出。避免对生成物做下一次构建会丢失的手工修改。文档、演示与科学图若不符合计数模型，使用下方对应模板和专用计算逻辑。交付前检查疑似凭据，禁止把参考里的密钥、服务地址或业务数据移植到新文件。

## 风格选择

- **参考优先**：按用户的品牌、图片、已有页面或本轮已确认偏好实现。先提取阅读顺序、构图比例、字阶、密度、颜色和标志性结构，交付前比对典型区域。只使用已授权素材，不照搬无关标识、个人信息和原文。约束明确时可跳过风格库。
- **自动选择（默认）**：从下表选择最适合内容的一项，直接制作。只读对应的一张风格卡；有模板就复制到输出位置再改，勿修改技能原件。无模板时按卡片构图自行实现。切换主题要同步替换全部「［填入：…］」占位、标题、示例、公式、图形、脚本和辅助文字；删减模块要同步更新目录与引用。
- **用户要求选风格或换风格**：给出 2–3 个布局和底色明显不同的候选，展示表内完整中文名和一句可见区别，等选择后实现。要求直接换时自行选定，不固定推荐任何品牌风格。交付不附固定话术。
- 延续当前会话确认的偏好。只有用户明确要求记住且宿主提供偏好存储时，记录风格、密度等非敏感选择，不能自行保存文档、数据或素材。

### 网页

下表“用户展示名”按“明暗分类 · 色彩角色 + 关键画面”命名；向用户推荐时直接展示该列，不展示英文风格名。

| 温度 | 用户展示名 | 适用 | 按需读取 |
| --- | --- | --- | --- |
| 大胆 | 深色 · 黑底红白报纸头条页 | 媒体、观点、发布 | [文件](references/styles/web-editorial-brutalism.md) |
| 大胆 | 深色 · 深色产品发布舞台 | 软件发布、功能概览、产品 launch | [文件](references/styles/web-product-feature-theatre.md) |
| 大胆 | 浅色 · 蓝红绿黄分区服务介绍 | 多角色协同、平台服务、能力介绍 | [文件](references/styles/web-role-color-narrative.md) |
| 大胆 | 浅色 · 黄红点缀中文内容活动页 | 内容营销、活动专题、品牌传播 | [文件](references/styles/web-chinese-content-campaign-feed.md) |
| 大胆 | 浅色 · 蓝黄红拼贴项目故事页 | 共建项目、城市计划、开放申请 | [文件](references/styles/web-project-mosaic-narrative.md) |
| 中性 | 深色 · 黑底绿字科技屏 | 技术工具、概念产品 | [文件](references/styles/web-terminal-core-soft-futurism.md) |
| 中性 | 暖色 · 赤陶橙 Claude 风格页 | 通用：产品、品牌、内容、报告与培训 | [风格与模板](references/styles/web-warm-editorial.md) |
| 中性 | 浅色 · 蓝色点缀的左右分屏产品页 | 复杂产品、功能讲解、转化页 | [文件](references/styles/web-split-screen-product-narrative.md) |
| 中性 | 浅色 · 暖白蓝企业故事长页 | 公司、业务线、品牌叙事页 | [文件](references/styles/web-narrative-brand-atlas.md) |
| 中性 | 浅色 · 黑白黄年度故事页 | 公司叙事、年度回顾、发布页 | [文件](references/styles/web-light-dark-narrative.md) |
| 中性 | 浅色 · 深蓝点缀的网格团队介绍页 | 团队、服务、能力证明 | [文件](references/styles/web-capability-proof-grid.md) |
| 中性 | 浅色 · 深绿点缀的编号服务目录 | 能力目录、服务介绍、功能集 | [文件](references/styles/web-business-specimen-index.md) |
| 中性 | 浅色 · 钴蓝点缀的方案说明页 | 方案说明、项目提案、决策预读 | [风格与模板](references/styles/web-decision-spread-proposal.md) |
| 中性 | 浅色 · 钴蓝主线的项目复盘 | 转型复盘、流程升级、系统替换 | [文件](references/styles/web-mirror-change-axis.md) |
| 中性 | 浅色 · 荧光黄点缀的经营进度看板 | 周月报、经营复盘、状态板 | [文件](references/styles/web-operating-rhythm-board.md) |
| 中性 | 浅色 · 蓝橙状态的项目进度时间线 | 路线图、项目进展、交付状态 | [文件](references/styles/web-milestone-signal-timeline.md) |
| 中性 | 浅色 · 深绿主线的服务路线长页 | 业务线、多城市服务、区域复制 | [文件](references/styles/web-service-route-scroll.md) |
| 安静 | 浅色 · 蓝色链接的实用公告板 | 社区、实用信息站 | [文件](references/styles/web-functional-brutalism.md) |
| 安静 | 浅色 · 黑白对比的锐角企业官网 | 企业产品、极简技术品牌 | [文件](references/styles/web-swiss-monochrome.md) |
| 安静 | 浅色 · 馆标红点缀的档案目录页 | 档案、文化机构、藏品与作品集 | [文件](references/styles/web-museum-index.md) |
| 安静 | 浅色 · 砖橙点缀的经营数据年鉴 | 经营年鉴、年度复盘、数据报告 | [文件](references/styles/web-operating-data-almanac.md) |
| 安静 | 深色 · 深色信任资质说明 | 专业服务、治理说明、采购预读 | [文件](references/styles/web-trust-evidence-ledger.md) |
| 安静 | 浅色 · 报告蓝点缀的数据洞察页 | 行业报告、经营分析、研究结论 | [文件](references/styles/web-chinese-data-insight-brief.md) |
| 安静 | 浅色 · 青绿侧栏研究报告 | 多章节研究综述、实验与工程复盘、带来源和待办的阶段汇总 | [风格与模板](references/styles/web-teal-research-report.md) |
| 安静 | 浅色 · 松绿文献证据表 | 文献综述、研究可比性、偏倚 | [风格与模板](references/styles/web-literature-review.md) |
| 中性 | 浅色 · 雾蓝玻璃数据工作台 | 多视图联动、分类、下钻与对照 | [风格与契约](references/styles/web-frosted-analytics.md) |
| 中性 | 浅色 · 靛蓝指标与筛选明细 | 运营看板、带筛选的数据表 | [风格与模板](references/styles/web-dashboard.md) |
| 中性 | 深色 · 薄荷绿交互曲线 | 数学、统计、参数模拟 | [风格与模板](references/styles/web-science-lab.md) |

### 演示 deck

下表“用户展示名”按“明暗分类 · 色彩角色 + 关键画面”命名；向用户推荐时直接展示该列，不展示英文风格名。

| 温度 | 用户展示名 | 适用 | 按需读取 |
| --- | --- | --- | --- |
| 大胆 | 浅色 · 蓝白网格大字发布会 | 发布、观点汇报 | [文件](references/styles/deck-neo-swiss-billboard-editorial.md) |
| 大胆 | 深色 · 黑底大数字发布会 | 业绩、里程碑 | [文件](references/styles/deck-black-big-number-stage.md) |
| 大胆 | 深色 · 黑底亮色大字开场 PPT | 品牌宣言、活动 | [文件](references/styles/deck-mono-brand-type-as-hero.md) |
| 大胆 | 深色 · 黑底糖果色课程演示 | 教学、轻量演讲 | [文件](references/styles/deck-candy-color-lecture-stage.md) |
| 大胆 | 深色 · 深色品牌高管发布会 | 公司路演、品牌开场、高管叙事 | [文件](references/styles/deck-executive-brand-theatre.md) |
| 大胆 | 深色 · 深色项目进度看板 | 周月报、项目控制、经营战报 | [文件](references/styles/deck-milestone-control-room.md) |
| 大胆 | 深色 · 深色产品发布会 | 软件发布、产品演示、launch | [文件](references/styles/deck-product-launch-choreography.md) |
| 中性 | 暖色 · 赤陶橙 Claude 风格页 | 通用：产品、品牌、内容、报告与培训 | [文件](references/styles/deck-warm-editorial.md) |
| 中性 | 浅色 · 品牌色点缀的卡片概览 PPT | 产品、经营概览 | [文件](references/styles/deck-bento-grid.md) |
| 中性 | 深色 · 黑底技术终端 PPT | 工具、工程路演 | [文件](references/styles/deck-dark-hairline-terminal.md) |
| 中性 | 浅色 · 单色点缀的几何策略图解 | 概念、战略、架构 | [文件](references/styles/deck-diagrammatic-minimalism.md) |
| 中性 | 浅色 · 信号黄标记的年度时间线汇报 | 年度会、路演、经营回顾 | [文件](references/styles/deck-time-anchor-narrative.md) |
| 中性 | 浅色 · 决策蓝点缀的方案取舍图 | 方案说明、提案、决策会 | [文件](references/styles/deck-proposal-decision-map.md) |
| 中性 | 浅色 · 深蓝绿分区的团队能力图 | 业务线、团队与能力架构 | [文件](references/styles/deck-capability-architecture.md) |
| 中性 | 浅色 · 深绿主色黄点缀的技术结构讲解 | 平台能力、系统架构、复杂交付 | [文件](references/styles/deck-mechanism-cross-section.md) |
| 中性 | 浅色 · 蓝橙分区沟通提案 | 多版本提案、多受众沟通 | [文件](references/styles/deck-multi-audience-storyline.md) |
| 安静 | 浅色 · 单色品牌点缀的正式机构汇报 | 机构、学术、正式汇报 | [风格与模板](references/styles/deck-institutional-swiss-minimal.md) |
| 安静 | 浅色 · 亮蓝重点的高密度研究报告 | 投研、市场研究 | [风格与模板](references/styles/deck-dense-research-report.md) |
| 安静 | 浅色 · 研究蓝黄点缀的科学发现海报 | 技术方案、研究结论、性能汇报 | [文件](references/styles/deck-light-science-poster.md) |

## 制作

- 默认输出带 doctype、lang、charset、viewport 和准确 title 的完整单文件。内联样式，优先原生 CSS 和语义化 HTML。正文、关键数值、图注、来源和下一步在生成时展开。长表用生成脚本展开，避免复制粘贴造成数据错行。内容转义，交互更新用 textContent。外链校验协议，新窗口隔离 opener。
- Gravitas Owner 静态选区预览会移除脚本、拦截点击并限制外部资源。保证禁用脚本仍能阅读，目录之外也有清楚的章节标题。图片用可信内嵌资源。操作区先 hidden，注册事件成功后再显示。打印、下载、筛选和翻页在独立浏览器核验；打印按钮仅在独立窗口显示。禁止为预览降低宿主安全限制。
- 默认离线可读。确需联网时说明资源、版本与影响，保留本地静态摘要、关键表格或 SVG。不得发出含用户资料的网络请求。只加载实际使用的库，核对构建格式、CSS、初始化时序和资源可用性。
- 首屏用结论和关键证据引导读者，工具页优先呈现操作对象。用字阶、留白和一个主强调色建立层次，不堆同款卡片、无关渐变、emoji 或装饰。禁用跑马灯、自动轮播和自动滚动。正文优先中文系统字体，行高 1.7–1.9，长字符串可折行，避免标点孤行。窄屏重排，宽表局部滚动并可键盘访问。检查颜色对比、可见焦点、图像替代文本、标签与键盘操作。
- 表格保留单位、分母、时间、缺失口径与出处；比较用条形图，趋势用折线，构成用堆叠。图题说明结论，刻度真实，避免伪精确。交互或多视图复用见[组件约定](references/components/controls.md)。
- 投屏按 1440×810 检查封面、密集页和结尾页。正文至少 20px、表格 18px、标签 16px；超出时拆页。原生模板使用按钮和方向键，手机连续阅读，打印展示全部页。需要高级演示功能可用 Reveal，保留窄屏及无脚本阅读路径。
- 仅在选用相应库时阅读：[Tailwind](references/libraries/tailwind.md)（预编译内联）、[Reveal.js](references/libraries/reveal.md)、[Chart.js](references/libraries/chartjs.md)、[Mermaid](references/libraries/mermaid.md)（strict）、[MindElixir](references/libraries/mindelixir.md)。定制坐标、概率区域与机制图可用原生 SVG，密集绘制可选 Canvas 并提供静态等价内容。

## 交付前验收

1. 对照来源复核数字、单位、公式、图文一致性、授权、占位和假设。检查所有链接与资源，删除无关示例。不能仅凭自动化通过断言内容正确。
2. 在工作项目目录执行 `bun "<技能目录>/scripts/check.js" "<成品路径>"`。只有可信的自包含成品才加 `--browser`，需要当前项目可解析 playwright-core 且有配套 Chromium；不自动安装。禁脚本与正常模式检查 1440、1280、768、720、390、375px，另做基础控件和静态 A4 输出检查。浏览器不可用时改用可用的预览工具，明确未测项。联网或多文件页面另在目标运行环境验收。
3. 人工检查首屏和密集区、手机阅读、实际图形和图例、打印分页与裁切、链接跳转和全部关键交互。输出非空 PDF 不代表排版正确。发现问题后修复并重跑受影响检查。
4. 返回可打开的成品链接，简述关键假设、资源依赖、实际验证范围与未解决限制。不可将未执行的检查标记为通过。
