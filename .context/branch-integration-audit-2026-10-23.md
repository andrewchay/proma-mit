# 分支集成核查 · 2026-10-23

## 核查范围与结论

已完成 origin fetch、GitHub PR 状态查询、本地提交关系检查和 git merge-tree 三方预演。没有切换分支、提交、实际合并、推送或清理工作树。预演只覆盖已提交版本，不包含 Owner 的 9 个未提交文件。

应以远端 main 为发布基线，在独立集成分支分批整合；不要将各 feature 的完整目录覆盖到 main。当前 main 与 Owner、输入体验/设计内容分支均已分叉，存在共同基础功能的重复实现和发布隔离修复差异。

## 当前分支

| 分支 | HEAD | 相对 origin/main 的独有提交数 | 处理 |
|---|---|---:|---|
| origin/main | d1620241 | 0 | 远端发布基线 |
| main | 32c21bb7 | 1 | 本地客户支持/升级员工模板已集成，但尚未推送 |
| origin/feat/agent-input-ux | 7dbb15eb | 27，缺 main 39 | 含设计内容包；大量历史功能已在 main 以其他提交整合，提取新增功能 |
| feat/design-content-pack | 98d88a3b | 26，缺 main 39 | PR #35 已合到 agent-input-ux，未合到 main；无需再单独合整个分支 |
| feat/owner-a02-a05-context-role | c78d6f75 | 464，缺 main 41 | Owner 当前实现主线；另外有 9 文件未提交 |
| codex/development-employee-standard | 6909916e | 4，缺 main 39 | 研发员工标准尚未进入 Owner，单独评估/回补功能提交 |

提交数包括历史文档与构建证据，不等于新增功能数或剩余工作量。输入体验分支若干功能已通过 squash/其他修复进入 main，不能按提交数量机械重复摘取。git cherry 未识别出这些部分改写的功能等价关系，仍需逐模块比较。

PR #35: https://github.com/andrewchay/proma-mit/pull/35

## 最新 Owner 内容

- 已提交：默认按项目方案创建 AI SDK 受控执行员工与独立 Reviewer（a55ebe33）；按测试包版本隔离数据（843483dc）；成果定位与评审可读展示（32ab0a01）；前序安排、知识读取、协议和质量回执修复。
- 未提交：三部分 Owner 页面、目标编辑入口与工作区会话进度入口，以及上一轮模型选择与流超时调整，共 9 文件、105 行新增/37 行删除（本轮读取时）。
- 当前 Ledger 仍没有证明 .251 默认团队的固定 Electron 连续真实交付及用户验收；历史真实任务证据不能替代新默认团队路径的验证。
- 上一轮测试包复用了 0.13.251 文件名，当前包与 Ledger 原记录 hash 不应被视为同一固定构建；集成候选需新版本与新构建证据。

## 三方合并预演

| 组合 | 冲突文件数 | 关键冲突 |
|---|---:|---|
| 本地 main + origin/feat/agent-input-ux | 11 | index.ts、ipc.ts、app-channel/app-identity/app-temp-paths、release-channel 检查、构建脚本、版本与生成文档 |
| 本地 main + Owner | 10 | index.ts、Pi adapter、development-validation-service、PermissionBanner、useGlobalAgentListeners、dev 打包配置、shared 导出、版本与生成文档 |
| origin/feat/agent-input-ux + Owner | 8 | index.ts、useGlobalAgentListeners、Owner Ledger、dev 打包配置、shared 导出、版本与生成文档 |
| 本地 main + development-employee-standard | 2 | Electron 版本、agent-command-suggestion |

无文本冲突不代表语义兼容。资料/工具权限、运行结束回调、费用预留、持久化 schema 与启动恢复都需按功能验证。

## 建议顺序

1. 收口 Owner 未提交工作，分别形成“界面与会话进度”和“模型/超时策略”提交。先修下节问题，再更新版本、生成文档和构建身份。
2. 从 origin/main 建立干净的集成候选分支，纳入本地 main 的 32c21bb7。codex/employee-support-escalation 的改动已经被该本地提交集成，不再次整分支合入。
3. 将输入体验/设计分支的真正新增功能逐项整合：fc2ba89c（技能集市扩充）、8a1a2c0a（html-creator）、451940e1（OpenDesign 内容和解析）、09c9d4af（三 runtime 设计上下文）、cab1f9ae（lint 收口）。逐个检查提交涉及的历史版本/文档字段；生成事实统一重建。另核对 c4b97708 的 Codex context 用量修复是否缺失，需要则按当前代码适配。main 已有的 composer、红绿灯、trace 折叠与 Dev/Stable 不整批重复引入。
4. 将已收口 Owner 整合到同一候选，进行三方语义解冲突。保留 main 的发布通道、权限 UI/监听修复，同时接上 Owner 执行/评审/通知与恢复。Owner Test 配置独立放入专用 builder，恢复 dev builder 的 Dev 用途；保留明确的测试数据隔离。
5. 研发员工标准 6909916e 单独集成并检查 SQLite 字段迁移、员工创建/评审链路和资源打包；不是 Owner 合入的隐式附带项。
6. 候选上运行类型、定向行为/运行时回归、生成文档检查和 Dev/Stable/Owner Test 身份核查；打唯一版本候选，再走固定 Electron 基础任务。审阅候选 diff/CI 后再发起目标 main 的 PR。

优先交付若只需要 Owner，可先做第 1、2、4 步，让设计内容与研发标准保持后续独立 PR；无需让三个功能共享一个不可拆分的大 PR。

## Owner 合入前已发现的问题

1. 手选非默认模型的 UI 已增加，但 owner-setup-atoms.ts:252 仍拒绝与已有 defaultModelKey 不同的新选择；:162-165 的刷新还可能将手选模型重置为默认值。必须统一“默认建议”与“用户明确选择”的语义，再验证保存与回读。
2. stream-timeouts.ts 将共用 idle 常量改为 480000 后，首响应公式的下限与上限相等，所有上下文首响应都固定 8 分钟；影响共用该工具的运行时。应把首响应下限、流中空闲门限、Owner/Provider 策略分开决定，不能把延长等待当作已解决用量丢失。
3. 本轮定向现有测试：stream-timeouts 2 pass / 1 fail；owner-setup-atoms 8 pass / 10 fail。模型相关失败有一部分源于旧测试仍要求自动回退，需按新契约调整夹具并保留幂等、丢回包恢复等原行为覆盖；不能仅改断言消红。
4. 外部账单/用量回写仍没有入口；“约 48,869 tokens”不是已知金额，也不能用延长超时或重新授权解除原未知费用暂停。上一轮尚未实现这项恢复能力。

## 旧分支处理

- feat/owner-a07-background-review、codex/owner-code-location、codex/owner-a07-integrated、fix/owner-visible-start 的 tip 已可达当前 Owner，保留为历史，不再重复合入。
- feat/ai-project-owner 仅有 39752929 不可达 Owner，但其 expiry archive 文件与当前 Owner 完全一致；不因 SHA 不同而重复回补。
- codex/owner-stage1-vertical-slice 含独立的 Owner 入口/团队工具设计，不能整体并入现有受控 Owner 管理链；若需要某项体验，仅按具体缺口审阅移植。
- .context/owner-fix-copy 与临时克隆属于旧副本，不作为集成来源。
- 本轮未删除任何分支或副本。
