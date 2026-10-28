# 2026-10-26 10:40 进展理解与缺口核对（只读）

代码：codex/owner-main-integration HEAD d84508f8（0.13.332）
工作树：owner-real-chain-smoke.ts 有未提交修改（冒烟报告加 reviewEvidence/summary 字段 + developmentScope 补 verificationCommands）
打包：0.13.331（10:11）、0.13.332（10:28）out-owner-test；.332 SHA-256 87724c42…

## 自 10-25 08:50 以来的进展（24 个提交）
- 员工等待：加期限与超时收尾（d7f55301）、超时只作废等待自动答复（14a16f83）、失联说明核对执行终态（bdaf9d2e）
- 预算：Owner 模型开销≤项目预算两成（0f25d28b）、失败说明附用量与费用证据、员工问题稳定标识（4cca5bc8）、对话与员工事项按轮次交替（2d8bfa70）
- 真实链路：受控员工执行冒烟（8f01ba22）、独立评审段真实跑通（b17ded16）、规划截断+命令额度修复后纯文本全链路 approved（552373e1）、研发型 4 次真实运行（d84508f8）
- 说法与事实一致性不变量（80fc19d1/5439ecab/53ed9419）

## 三个缺口核对
1. 员工无法自证运行 —— 确认。员工 safe 工具集 = Read/Glob/Grep/Web*/ComputerUse 只读/Todo*/Bash(只读)/Write/Edit/MultiEdit；无浏览器验证、无写命令。研发验证记录 validations 全空。
2. 评审缺证据仍 completed —— 机制确认：verificationCommands 必填且 evidence 逐条绑定校验（technical-review.ts:292-300），approved 需全部 passed+fresh（58-66）。但员工产不出证据 → attemptState=missing → 评审只能给 non-approved；4 次 completed 应为 non-approved 结论。冒烟未跑 DoD 验收，缺口 2 的“completed 放行”实际发生在验收门禁（delivery.ts:96-97 同样校验），尚未被真实触发。
3. 成果在 worktree —— 确认。UI（ProjectOwnerExecutionCommandPanel/DeliveryConversation/ConversationProgress）无任何 worktree 指向；delivery.ts 也未提 worktree 路径。

## 其他观察
- 冒烟 worktree 已 prunable，产物目录已清理，真实证据只剩 ledger 记录
- 评审提示词上限 512KB 快照；浏览器断言有效抓到真 bug（dataset TypeError）
- 同提示同模型产出质量波动（一次失败一次通过）
- 累计真实花费 < ¥0.2 / ¥10 额度
