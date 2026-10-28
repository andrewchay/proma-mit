# 2026-10-25 08:50 「只对接 Owner」员工中介复查（只读）

代码：codex/owner-main-integration HEAD 43570e2e（0.13.308，12 个新提交 be9a0f56..HEAD，+743/-68）
验证：typecheck 通过；8 个相关测试文件 157 pass / 1 fail（tool-impls Bash 用例，疑沙盒 seatbelt 嵌套导致，非本轮引入）
真实运行：无。最新打包 0.13.298，0.13.299–308 未打包、无真实 Provider 证据

## 设计已到位
- 员工 AskUserQuestion 在 owner_business 会话被路由给 Owner，不再弹给员工会话
- 员工会话直接 sendMessage/queueMessage 被 assertNoOwnerBusinessSession 拒绝
- Owner 回答走 employee_decision 协议，主进程重验 interaction revision/执行/门禁后才投递
- Owner 不能代签权限：协议层 + deliver 层双重拒绝
- 敏感动作在 Owner 对话内嵌 PermissionBanner，逐次审批、禁快捷键、禁"总是允许"
- 内存等待丢失（重启）→ 标记 stale，不重投

## 风险
1. 员工提问期间无超时：员工 Promise 一直挂起，执行 running，占用授权；Owner 回复失败/预算耗尽时员工永远等待
2. 重启即失联：pending Promise 只在内存，重启后全部 stale，员工执行状态未同步终止（仍 running？需验证）
3. Owner 需要 LLM 调用才能回答员工 → 每个员工问题都消耗一次管理预算（保守上界 ~$0.31），预算紧时员工问题会把预算吃光
4. 员工问题与用户消息共用 preparePendingOwnerConversation 选择：user 消息优先，员工问题可能被饿死
5. permission 类在 routeOwnerEmployeeAskUser 直接抛错 → 员工收到 deny（非 question 的 AskUser 只有 computer_use_takeover，路径可达但语义为“拒绝”）
6. 监控 UI：员工会话页无“由 Owner 托管/只读”标识，AgentInput 仍可输入，发送时才被主进程拒绝（报错文案技术化）
7. Owner 可在范围内自行回答员工业务问题，用户只有事后在消息流看到；无“需我确认的问题类别”配置
8. 一个员工多问题：answers 以问题原文为 key，原文重复/超长时匹配脆弱
9. 待决事项上下文最多 100 条，全量冻结进 Owner 请求，增加 token 成本
10. 工作区仍有未提交改动：主题默认值 4 文件 + AGENTS.md 追加本机绝对路径记忆段（不应提交）
