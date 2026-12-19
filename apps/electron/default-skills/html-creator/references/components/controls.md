# 复用交互组件

从对应模板按需复制 HTML、局部 CSS 与脚本。先检查 ID 是否重复；多个实例用各自容器限定选择器。下面的相对路径以本文件为基准。

| 交互 | 模板与接口 | 验收 |
| --- | --- | --- |
| 章节与证据定位 | [报告](../templates/web-teal-research-report.html) 的 sidebar、sources 与 table-scroll | 目录、来源和正文编号一致，手机能横向查看整表，打印保留出处 |
| 筛选 | [明细表](../templates/web-dashboard.html) 的 search、count 和 tbody | 空条件恢复全部，无匹配显示 0，指标注明是否随筛选变化 |
| 参数联动 | [实验页](../templates/web-science-lab.html) 的 range 通过 data-check-output 绑定 output 的 id | 初值、端点、单位与解析解一致，坐标和文字同步，键盘可调。仅对端点读数不同的连续滑块启用自动检查 |
| 投屏 | [提案](../templates/deck-institutional-swiss-minimal.html) 的 data-slide、data-prev、data-next 和 nav | 检查前进、后退与边界，手机和打印显示全部页 |

科学演示应明确区分理论值、模拟值和实测值。改变分布或参数时同步调整定义域、轴范围、公式、图注和无脚本示例。随机模拟标注样本量和随机种子，验证数值误差。多组曲线除了颜色还要用线型或直接标注区分。不要仅靠悬停传递信息。
