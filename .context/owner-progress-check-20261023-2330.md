# 2026-10-23 23:30 AI 项目 Owner 进度核查（基于 0.13.260）

## 结论
不能证明真实案例可以完整跑完。fake 全流程回归通过；用户真实 Dev 项目「写一个2048网页小游戏」停在“团队不足，未派工”，最后一次活动早于 .260 修复，修复尚未在真实环境验证。

## 代码身份
- worktree: ~/.codex/worktrees/owner-main-integration/project
- 分支 codex/owner-main-integration，HEAD 0b019ac1，Electron 0.13.260，工作树干净
- 构建包：apps/electron/out-dev/Gravitas Dev-0.13.260-arm64-mac.zip（ZIP SHA-256 7d7338bc…）

## 自 c78d6f75 后的修复
- 58be8d63/a568f768/f314ee42：显式模型选择不被静默替换；编辑模型时停用旧预算卡
- c578463d：同目标澄清确认后可以继续规划
- 2342e4fe：空 API Key 提前拦截；已确认未发送的配置失败可以重新授权
- fe4db5b6：历史 Owner 载体不再被当成业务员工；后台为缺员项目补齐默认团队并续接派工

## 本次复跑（只读，无真实 Provider）
- 5 个 owner 主进程测试文件：114 pass / 0 fail
- ProjectOwnerRealCaseJourney（2048 + FDE fake 旅程）：1 pass

## 真实 Dev 数据（~/.gravitas-dev/projects/paa.db，mode=ro）
- 项目 a34b6935；18:46 Run 失败（AI SDK 缺少 apiKey 等配置）
- 23:02 规划成功并产出方案，随后 attention：团队不足，无法同时执行和独立检查
- execution_commands=0，start_intents=0，technical_reviews=0；员工 3 名，均为 Owner 载体或规划载体
- 修复 fe4db5b6 提交于 23:18，晚于最后一次活动，尚未在真实环境验证

## 仍然开放
1. 管理调用仍按保守上界永久占额，没有可信费用核销；外部账单回写没有入口（delegation.ts:1、218）
2. 重授权遇到未处理聊天时，先处理聊天后 return（loop.ts delegation_confirmed 分支）
3. 历史 execution_arranged 消息仍可能短路重授权（assignment.ts:143）
4. 默认团队为 controlled/safe，受控员工能否在 2048 工作区写入可运行文件，尚无真实证据
5. 没有真实 Provider + 员工执行 + 独立 Review + 原对话交付的固定包证据（.248 只证明了一个短文本任务）
6. 研发员工标准 6909916e 尚未集成；分支尚未推送，也没有 PR
