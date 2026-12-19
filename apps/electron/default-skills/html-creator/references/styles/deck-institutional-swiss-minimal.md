# 瑞士机构极简 / Institutional Swiss Minimal
> 用户展示名：浅色 · 单色品牌点缀的正式机构汇报
> 静态呈现限制：禁止跑马灯、自动轮播、自动滚动内容条和循环滚动展示。


> 演示 deck · 安静派 `安静·还原96%`

- 参考:Sequoia官方10页pitch模板、Airbnb 2009种子轮deck、Müller-Brockmann网格、Massimo Vignelli
- 适配:投资路演、标准商业提案、问题-解法叙事、品牌去装饰提案
- 视觉DNA:配色=纯白底+黑灰正文+单一品牌强调色(Airbnb珊瑚红#FF5A3C/中性蓝)。字体=Helvetica系无衬线，标题中号粗体一句话，正文短句大间距。母版=①居中logo+slogan②顶部一句话标题带+下方3栏对仗(Problem/Solution三点)③TAM大数字分层④2×2竞品矩阵。标志=顶部标题带、三栏对仗、单色强调、2×2矩阵
- HTML实现:Tailwind Flex utilities三栏对仗；2×2矩阵纯Tailwind Grid utilities+border画；TAM分层用嵌套div或同心方块；一页一信息。几乎纯排版网格，HTML理想对象
- 字体映射：默认使用系统字体栈实现。参考气质：Inter / Helvetica Now替代Helvetica；正文Inter

## 起点

使用[单文件模板](../templates/deck-institutional-swiss-minimal.html)。保留可独立阅读的正文，替换所有占位符和示例，按材料删减模块；技术选型以主指令为准。
