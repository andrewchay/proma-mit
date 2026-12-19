# 研报密集图表 / Dense Research Report (Meeker式)
> 用户展示名：浅色 · 亮蓝重点的高密度研究报告
> 静态呈现限制：禁止跑马灯、自动轮播、自动滚动内容条和循环滚动展示。


> 演示 deck · 安静派 `安静·还原92%`

- 参考:Mary Meeker《Internet Trends》(BOND)、CB Insights《State of AI》、McKinsey Global Institute《Year in Charts》、FT/Bloomberg数据新闻
- 适配:趋势研报、行业数据复盘、密集数据汇报、市场地图
- 视觉DNA:配色=白底+品牌色(BOND/CB Insights亮蓝#0066FF)阶梯单色高亮其余灰化，几乎零留白。字体=结论式句子标题，每页1图密度，极小来源脚注。母版=①结论句标题+满页单图②logo网格market map③大数字KPI卡④密集多图网格+脚注。标志=结论句标题、零留白研报感、单色阶梯高亮、logo市场地图、来源脚注规范
- HTML实现:密集数值图表全用 Chart.js canvas 画（柱/折线/堆叠/散点）；logo market map用Grid+文字/SVG占位格；KPI卡CSS；脚注小字。极致信息密度正是HTML擅长，零素材
- 字体映射：默认使用系统字体栈实现。参考气质：Inter + IBM Plex Sans + 数字tabular Geist Mono

## 起点

使用[单文件模板](../templates/deck-dense-research-report.html)。保留可独立阅读的正文，替换所有占位符和示例，按材料删减模块；技术选型以主指令为准。
