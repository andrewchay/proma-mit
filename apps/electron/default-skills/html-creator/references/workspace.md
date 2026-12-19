# HTML Creator 2.0 制作与验证

在调用项目目录运行，SKILL 指向安装的 html-creator 目录。所有文件都在本地处理。只将生成脚本用于可信的本地输入，不执行参考页的任何代码。

## 生成契约

参考 [workspace.json](../examples/workspace.json)。用用户的材料新建 spec.json。version 为 2；title、source、unit 必填，source 说明数据来源、快照与重复计数规则。periods 是按顺序排列的至少两个不同期间。每条 rows 需要唯一 label、分类 group、详情 note 以及与 periods 等长的非负安全整数 values。只适合能够跨项目、跨期累加的计数，缺失值不能补零。其他口径沿用独立模板，或按任务写专用计算组件并给出数值测试。

pages 按顺序给出不同标题和 blocks 列表。每页按需组合 kpi、compass（带刻度的构成环）、trend、matrix、bars、table、timeline、flow（项目流向分期）、scatter（首末期）。流向和散点搭配明细表，不能把构成关系解释为转化。大数据先按授权口径聚合，所有分组都嵌入成品，隐藏不提供访问控制。

mode 选 workspace（侧栏）、document（连续章节）、presentation（宽屏方向键，手机连续）或 interactive（顶部视图切换）。URL 片段记录视图、分类、详情序号，刷新和历史导航复用。改变项目顺序后旧链接需要重建。禁脚本和打印展示所有页全量结果。

## 参考和偏好

有 HTML 参考时先用 extract。它读取 style 的白名单 CSS 变量和常见组件特征，也支持单行 JSON 的 const screens 内嵌页。features 仅提示人工选用相应组件。未识别或冲突部分由设计者核对，不能推定精确复刻。仅在用户要求记住时运行 remember，写入用户指定项目内的 JSON，不写到技能安装目录。以后在该项目按需显式传 --prefs。优先级为契约 tokens、偏好、内置雾蓝配色。可配 bg、ink、blue、violet、green、amber、cyan、rose、glass、radius、sidebar、blur、gap、font、number，具体范围见 [design.js](../scripts/v2/design.js)。

```bash
bun "$SKILL/scripts/creator.js" extract reference.html design.json
bun "$SKILL/scripts/creator.js" remember design.json preferences.json
bun "$SKILL/scripts/creator.js" build spec.json preview.html --prefs=preferences.json
```

## 交付门槛

```bash
bun "$SKILL/scripts/creator.js" build spec.json preview.html
bun "$SKILL/scripts/creator.js" build spec.json verified.html --browser
bun "$SKILL/scripts/creator.js" build spec.json accepted.html --baseline=visual.json
bun "$SKILL/scripts/creator.js" build spec.json candidate.html --compare=visual.json
```

静态构建校验契约、占位、锚点与疑似凭据。仍需人工检查来源、敏感文本和用户授权。browser 需要调用项目已有 playwright-core 和 Chromium，失败不发布新文件。仅对横向与图形溢出尝试最多两次 CSS 修复；其他问题修正契约或组件后重跑。无浏览器时只能标记静态验收通过。

确认参考版后再生成独立基准。基准保留六种宽度下首屏所在视图与禁脚本全页截图的精确摘要，不存图片。比较时固定数据、偏好、浏览器、系统和字体。差异需人工检查，不能自动覆盖基准。每次对比前核对受影响视图和详情弹窗。
