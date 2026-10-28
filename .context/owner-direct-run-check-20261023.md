# 2026-10-23 项目管理直接跑通核查

## 结论
当前不能判断项目管理已可直接完整跑通。用户实际 .251 2048 项目仍未启动员工；核心阻断代码未修复。本次仅只读核查源码、台账和实际 profile 数据库，没有启动新的模型请求、修改源码或用户数据库，也没有重新执行完整 UI 旅程。

## 代码身份
- worktree：/Users/chaihao/.proma/agent-workspaces/proma-mit/558ff235-1520-4467-9a8b-bfe89f7bd507/worktrees/owner-a02-a05-context-role
- 分支：feat/owner-a02-a05-context-role
- HEAD：c78d6f75e9ca5c37980e2f788e94a18a1c753c06
- Electron：0.13.251
- 最新功能提交：a55ebe33，补充 scoped default execution team。
- 工作树9个未提交修改，包括 stream-timeouts.ts、runtime-binding、owner-setup和6个项目UI组件。未覆盖或改写这些修改。

## 实际运行证据
使用 SQLite mode=ro 读取真实数据库（没有使用忽略 WAL 的 immutable 模式）：
/Users/chaihao/Library/Application Support/Gravitas Owner Test 0.13.251/owner-config/projects/paa.db

项目5ece73b4-fbcc-42d0-ad21-44d589f657a4「制作2048游戏」：
- agent_executions共3条，均为Owner规划、安排或聊天；owner_command_id均空。
- project_owner_execution_commands：0条。
- project_owner_execution_start_intents：0条。
- 管理授权从累计$3更新为累计$10；最新回复仍要求重新核对授权。
- 没有员工执行或Reviewer命令，未形成完整交付。
- .250实际profile中的2048项目也没有execution command。

## 源码仍存在的阻断
以下行号相对worktree/apps/electron/src/main/lib：
1. project-owner-management-delegation.ts:1、109起：管理调用永久按保守上界占额；210按能否再预留一次管理请求决定exhausted。
2. project-owner-management-assignment.ts:199-207：自主员工启动仍依赖delegationView.state===active；201-205仅为startApproval处理明确阻塞，autonomousExecution可落入245旧的再次确认开始文案。
3. project-owner-management-loop.ts:92-97：重授权遇未处理聊天，准备聊天后return。
4. project-owner-management-assignment.ts:142-144：重授权遇历史execution_arranged直接return；消息不代表员工已启动。
5. project-owner-default-team.ts:30-31：新增团队保持controlled/safe，没有自动获得工作区写入能力。岗位补齐不能替代Coding执行与权限验收。

## 已通过的准确范围
ledger.md记录固定.248基础短文本旅程：14个真实AI SDK Run，3步员工执行、3独立Review、3次Owner接受和原对话交付。只证明该文字任务，不证明2048/FDE、当前.251用户直接启动包或Pi链路。

## 待修复与验收（未执行）
- 管理调用可信费用结算；未知证据保持占额。
- 区分下一管理调用预算与员工启动预算，继续保留授权/来源/逐请求预算检查。
- 重授权按真实启动意图、grant、command幂等恢复，不让聊天和历史消息吞掉派工。
- Coding实现岗位及受限交付路径，不能绕过权限门禁。
- 回归覆盖$3预算受阻、增额、待回复聊天、已有安排但未启动、重复/并发恢复和未知费用。
- 固定包在用户实际profile完成2048可运行文件、行为验证、独立Reviewer及原对话交付后，才宣告直接跑通。
