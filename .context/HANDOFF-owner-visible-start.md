# Handoff：Owner 确认后断线 + 红点找不到会话

日期：2026-10-20 15:50
分支：`feat/owner-a02-a05-context-role`
提交：`b699245f fix(owner): 确认后对话保持可见并可从红点直达`
补丁：`.context/0001-fix-owner.patch`

## 1. 你报的问题

> 只对一个项目对话，我没走到方案确认……我完全不需要接触员工任务排班和运行页，当我确认了之后就断掉了。我看到了 gravitas 的红点提示，但是我不知道会话在哪里，在项目管理中也没有。

拆成两个独立缺陷：

| 现象 | 根因 |
|---|---|
| 确认后“断掉” | 启动成功后主进程不写任何可见 Owner 消息；前端在刷新前只有空白对话区 |
| 红点找不到会话 | 侧栏角标不带深链；通知只对特定消息种类生效，且消息未落地时静默丢弃 |

## 2. 改了什么

### 2.1 确认后必须留下可见回应

`apps/electron/src/main/lib/project-owner-management-store.ts`
新增两个入口：

- `recordOwnerManagementStartAccepted` —— 启动成功，写入 `management_progress`
- `recordOwnerManagementStartBlocked` —— 启动受阻，写入 `attention`

`apps/electron/src/main/lib/project-owner-execution-start-intent.ts`
- `resumeOwnerExecutionStartIntent` 成功完成启动后立即写“已按你确认的结果与边界开始组织执行”
- `reportRecoveryAttention` 统一走阻断入口，并带上真实 `goalRevision`（此前缺失会导致消息被过滤）
- `StartIntentRef` 增加可选 `expectedGoalRevision`，损坏意图也能带目标版本

`apps/electron/src/renderer/atoms/owner-delivery-flow-atoms.ts`
- 确认成功后立即 `loadOwnerManagementAtom`，不等下一次推送

`apps/electron/src/renderer/components/projects/OwnerManagementConversation.tsx`
- 补注释说明消息过滤语义：同主体消息全部保留，不因目标版本变化消失

### 2.2 红点必须能带回对话

`apps/electron/src/renderer/hooks/useGlobalOwnerManagementListeners.ts`
- `notify` 增加 `taskId`，导航携带主体
- 每次提醒都写入 `ownerConversationNoticesAtom`，即使系统通知被关闭
- 消息未在本地视图找到时不再 `return` 丢弃，改为提示“项目 Owner 有新的进展”并带回该项目对话
- `receive` 增加 `taskId` 参数

## 3. 验证情况

已做：

- `biome check` 通过（改动的 5 个源文件）
- `bun run --filter='@gravitas/electron' typecheck` 中，本次改动文件无新增非 `TS7006` 错误（`TS7006` 由副本缺失 shared 构建导致，全仓 1544 条既有错误，与本次无关）
- 补了 2 处回归断言：
  - `project-owner-management-execution.test.ts`：启动完成后对话中存在可见回应
  - `OwnerManagementQuestions.browser.test.ts`：消息未落地时红点仍可直达

**未做到的：**

- 测试与 typecheck 无法在当前副本跑通。副本的 `node_modules/@gravitas/*` 软链指向其他仓库
  （`/Users/chaihao/.proma/.../project/apps/electron`），加载的是别的分支源码，
  报 `recommendOwnerStepTools not found`。
- 因此这次提交**没有通过完整测试门禁**，需要回到真实 worktree 重跑。

## 4. 为什么提交在这里

三个位置都试过：

1. `~/.proma/.../worktrees/owner-a02-a05-context-role` —— 沙箱禁止写入
2. `/Users/chaihao/LLM/proma-mit` —— 可写，但 git 元数据目录禁止写入，无法建 worktree
3. `.context/owner-fix-copy` —— 是同一分支的完整 git 副本，可写可提交

选择该副本，仅提交本次 7 个文件，未触碰副本里既有的未提交改动。

## 5. 你接手时要做的事

```bash
# 1. 把补丁带到真实 worktree
cd ~/.proma/agent-workspaces/proma-mit/558ff235-1520-4467-9a8b-bfe89f7bd507/worktrees/owner-a02-a05-context-role
git am /Users/chaihao/.proma/agent-workspaces/proma-mit/project/.context/0001-fix-owner.patch

# 2. 真实环境重跑门禁
bun run --filter='@gravitas/electron' typecheck
bun test apps/electron/src/main/lib/project-owner-management-execution.test.ts
bun test apps/electron/src/renderer/components/projects/OwnerManagementQuestions.browser.test.ts

# 3. 重新打包后复验这两步
#    a) 确认方案并开始执行 → 对话里应立刻出现“已按你确认的结果与边界开始组织执行”
#    b) 出现红点 → 点提示或项目列表的“Owner 对话更新” → 直达该项目对话
```

## 6. 仍未解决（本次未改）

这两项是本轮修复之外、但同属“确认后体验”的剩余缺口：

1. **执行期间进度仍不可见。** `execution_observation` 类消息在 UI 与通知中被有意排除。
   员工执行→评审→返工的中间过程，用户依旧看不到任何进展，只有终态或需要决定时才有消息。
   若要补，建议在 Owner 管理循环里为每个阶段写一条 `management_progress`，不要放开 `execution_observation`。
2. **项目页仍要手动选项目。** 通知可直达，但左侧栏项目行本身没有角标入口。
   若要补，需在 `LeftSidebar` 项目行读 `ownerConversationNoticesAtom` 并绑定导航。

## 7. 建议的下一步验收

用你实际的项目重新走一遍：

- 只描述目标 → 确认方案 → 观察对话是否持续有回应
- 关闭系统通知 → 确认红点/应用内提示仍能带你回到对话
- 不进入员工、任务、排班、运行页

任何一步仍需你找入口，就说明这一层还没通过。
