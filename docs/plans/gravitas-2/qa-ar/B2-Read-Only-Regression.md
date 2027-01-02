# B2 只读链路回归记录

2027-01-02 · 业务候选 `369150e9f90ac97540ad4f1ed95ef47d0cc8c4b9`。仅使用隔离合成样本和本机夹具。[开发总台账](../Gravitas-2.0-Ledger.md)记录批次与验收边界。

## 本机隔离测试

23 个测试文件共 170 项通过，无跳过。包括 3 个浏览器测试文件的 25 项检查。自动审批拦截了可能触及 DeepSeek 外部 API 的本机全量命令，下表只列另行运行的本机夹具测试。远端质量流程另行核对。

| 测试文件 | 通过 |
|---|---:|
| `apps/electron/src/main/lib/project-history-work.test.ts` | 6 |
| `apps/electron/src/main/lib/project-materials.test.ts` | 4 |
| `apps/electron/src/main/lib/project-owner-load-budget.test.ts` | 1 |
| `apps/electron/src/main/lib/project-owner-management-failures.loop.test.ts` | 7 |
| `apps/electron/src/main/lib/project-owner-management-plan-update.test.ts` | 9 |
| `apps/electron/src/main/lib/project-owner-management.test.ts` | 11 |
| `apps/electron/src/main/lib/project-owner-plan-ipc.test.ts` | 5 |
| `apps/electron/src/main/lib/project-owner-plan-service.test.ts` | 25 |
| `apps/electron/src/main/lib/project-owner-planning-admission.test.ts` | 11 |
| `apps/electron/src/main/lib/project-owner-state-projection.test.ts` | 6 |
| `apps/electron/src/main/lib/project-studio-service.test.ts` | 6 |
| `apps/electron/src/main/lib/project-work.test.ts` | 2 |
| `apps/electron/src/main/lib/project-workspace-bindings.test.ts` | 8 |
| `apps/electron/src/renderer/components/projects/ProjectFileChanges.browser.test.ts` | 1 |
| `apps/electron/src/renderer/components/projects/ProjectOwnerPlanPanel.browser.test.ts` | 1 |
| `apps/electron/src/renderer/components/projects/project-sessions.test.ts` | 5 |
| `apps/electron/src/renderer/components/workbench/WorkbenchView.browser.test.ts` | 23 |
| `apps/electron/src/renderer/components/workbench/studio-owner-model.test.ts` | 6 |
| `apps/electron/src/renderer/components/workbench/workbench-model.test.ts` | 9 |
| `scripts/gravitas-m03/recovery.test.ts` | 13 |
| `scripts/gravitas-m04/pilot.test.ts` | 3 |
| `scripts/gravitas-m11/mapping.test.ts` | 3 |
| `scripts/verify-promotion.test.ts` | 5 |

## 额外安装包回归

| 路径 | 首启 | 自动重开 | 包指纹开头 |
|---|---|---|---|
| 顶栏导航（含项目、工作台与完整对话） | 5 条路径 | 5 条路径 | `c44221d00593` |
| 设置导航与主题 | 39 个入口、18 项图标颜色 | 18 项图标颜色、偏好持久化 | `bb799ee608ff` |

Mac arm64，Stable QA 0.14.322。两个包均分别核对首启和重开指纹，使用各自独立配置。

## 到期观察负载

同一业务候选中，以本机 SQLite 合成项目作为轻量夹具，每个项目关联两个 Work。仅推进测试观察机会，读取并对账实际回执。

| 到期项目 | 观察 Work | 单次扫描 |
|---:|---:|---:|
| 1 | 2 | 11 ms |
| 10 | 20 | 98 ms |
| 30 | 60 | 274 ms |

未到期重扫的回执逐项一致。没有计划、任务、执行、授权或 Work 记录变化。这组耗时用于轻量夹具对照，大文件和正式项目负载另行测量。

## 真实时钟

两轮均在 Mac 上运行已提交的管理扫描和隔离 SQLite，Electron 环境使用测试替身。没有加速时钟。时间为北京时间，[事件回执](B2-Read-Only-Clocks.jsonl)保留原始时间戳。

监督与恢复使用 `c18105b17`，从 17:11:42 起实测 76 分 34 秒。

| 操作 | 时间 | 结果 |
|---|---|---|
| 首次完整核对 | 17:11:42 | 建立 15 分钟观察周期 |
| 无变化的真实到期检查 | 17:26:42 | 成功写入完整回执，到期延迟 43 ms |
| 在线期间漏查 | 17:42:43 | 上一份完整回执保留，独立读取判断已逾期 |
| 恢复周期扫描 | 17:43:13 | 自然扫描补写新回执 |
| 停止循环并关闭数据库 | 17:43:13 | 仅在合成试点副本演练 |
| 重开数据库后补查 | 18:13:20 | 标记漏查 1 次，原项目和 Work 身份一致 |
| 重开后的下一次真实到期 | 18:28:16 | 完成新回执，旧空档记录仍可查看 |

变化摘要使用当前业务候选 `369150e9f`，从 18:15:06 起实测 15 分 1 秒。人工在两个合成 Work 之间清除一项并新增一项，问题总数始终为 1。自然到期后分别报告新增和清除各 1 项。人工操作完成后，Work、任务、执行、计划和授权记录逐项对账一致。

两轮合计仅覆盖合成试点的实际周期和恢复。2–4 小时、跨日及持续使用仍按原验收用例独立观察。
