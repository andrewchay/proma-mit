# 暖色出版物 Warm Editorial（奶油纸底+赤陶橙+衬线无衬线混排）
> 用户展示名：暖色 · 赤陶橙 Claude 风格页
> 静态呈现限制：禁止跑马灯、自动轮播、自动滚动内容条和循环滚动展示。

> 网页 · 中性派 `中性·还原97%`

- 参考:Anthropic / Claude（DBCo + Geist Studio，Styrene×Tiempos）；Penguin/Pelican平装书排印
- 适配:通用；适合产品、品牌、内容、报告与培训等常见页面
- 视觉DNA:配色奶油纸底#F5F0E8+赤陶橙#CC785C/#D97757点缀+近黑文字#191919，温暖低饱和。字体衬线标题（Tiempos感）×无衬线正文（Styrene感）混排。布局书籍式单栏阅读流、舒适行高、节制分隔线。标志元素：纸感暖底、赤陶橙、出版级排印节奏。
- HTML实现:Tailwind utility + 少量 CSS 100%还原，零素材。背景色变量+衬线无衬线字体栈混排+max-width限制阅读宽度+line-height 1.7舒适行高。这是Anthropic赤陶橙暖色版的安全主场。
- 字体映射：默认使用系统字体栈实现。参考气质：Fraunces / Newsreader（替Tiempos衬线）+ Inter（替Styrene）

## 起点

使用[单文件模板](../templates/web-warm-editorial.html)。保留可独立阅读的正文，替换所有占位符和示例，按材料删减模块；技术选型以主指令为准。
