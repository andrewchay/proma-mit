# Gravitas 企业私有部署实施台账

- 版本：v0.2，2026-10-22补齐P01–P05；E01–E15原状态保持不变。
- 基线：2026-10-22；源码 commit `8a1a2c0a`。
- 方案：[private-deployment-plan.md](private-deployment-plan.md)。
- 本轮仅源码静态核对与规划，**未运行测试、未部署、未接入真实 IdP/LDAP/SIEM/KMS**。
- 历史文档的“通过”和测试文件的存在不计为本台账验收通过。负责人均为建议岗位，尚未指定个人。
- 状态：待开始 → 进行中 → 待验收 → 已验收；另有阻塞、暂缓。已有代码不等于已验收。

## 1. 基线发现

| 编号 | 源码证据 | 当前判断 | 后续任务 |
|---|---|---|---|
| F01 | `apps/server/src/team-collaboration.ts` | 全局内存成员/邀请数组；多处忽略 scope；列表按 slug 过滤；所有权转移先降级原 owner 再检查新 owner，失败可留下无 owner | E02、E03 |
| F02 | `apps/server/src/workspace-permission.ts`、`app.ts` | 成员类型无 tenantId；admin 自动成为 owner；app 中相关 helper 只有导入不足以证明全路由强制鉴权 | E01、E03 |
| F03 | `apps/server/src/auth-routes.ts` | 授权码/JWKS 校验已存在；当前流程未传 PKCE/nonce，state 默认进程内；Cookie 未设置 Secure；logout 仅清 Cookie 未调用 sessionStore.destroy | E04 |
| F04 | `apps/server/src/auth-session-store.ts` | 会话持久化但 roles 为登录时快照；未在本轮确认降权/停用后的全会话撤销机制 | E04、E05 |
| F05 | `apps/server/src/audit.ts` | append 先读尾再写入，无同事务序列化；hash 未覆盖 requestId/traceId/taskId；删历史会使链校验失败；list 仅查当前 user | E06、E07 |
| F06 | `docker-compose.production.yml` | 六类核心服务及初始化任务存在；Postgres 示例固定密码、Server 暴露 3000、默认 HTTP；不是可直接交付的加固基线 | E09 |
| F07 | `scripts/smoke-private-deploy.sh` | 检查任务提交成功，未等待最终结果和产物；不能作为真实任务完成证明 | E12 |
| F08 | `apps/server/src/oidc-real-e2e.test.ts` | 有条件 skip；本轮未执行，不能据此声称企业 IdP 已联通 | E05 |
| F09 | `docs/private-deployment-minimal.md` | 历史快照与后续完成记录并存，不作为当前发布验收唯一依据 | E01、E12 |

## 2. 实施总台账

人日为工程投入初估，不含采购、客户审批、第三方审计等待；可并行项须在接口冻结后执行。所有任务当前均未开始。

| ID | 优先级 / 状态 | 工作包及交付物 | 依赖 | 建议责任岗位 | 人日 | 验收标准 |
|---|---|---|---|---|---|---|
| E01 | P0 / 待开始 | API/数据/角色清单，威胁模型，版本化 migration 约定 | 无 | 技术负责人+安全评审 | 2–3 | 每条 API 标注 tenant/workspace/action；未知项明确列出，不凭导入宣称接入 |
| E02 | P0 / 待开始 | Postgres 成员/身份/邀请 store，事务所有权转移 | E01 | 后端 | 4–6 | 重启持久；两个租户同 slug 不串数据；邀请过期/重复/错身份拒绝；最后 owner 不可误删 |
| E03 | P0 / 待开始 | 服务端集中授权入口、路由全覆盖、旧角色迁移 | E02 | 后端+安全评审 | 4–6 | HTTP/API/SSE/导出/后台任务不能绕过；跨租户和跨工作区越权全拒绝；前端 role 不可信 |
| E04 | P0 / 待开始 | OIDC/本地登录及会话加固 | E01 | 身份工程 | 4–6 | PKCE、nonce、浏览器绑定 state、共享一次性状态、Secure Cookie、CSRF；注销后旧 cookie 失效；停用/降权撤销会话 |
| E05 | P0 / 阻塞（缺测试身份环境） | 固定版本 Keycloak OIDC + LDAP/AD federation、组映射演练 | E03、E04 | 身份工程+客户 IT | 3–5 | 真实目录用户登录/禁用/组变更；MFA；撤权 SLA ≤60秒；IdP 故障不得回退无鉴权 |
| E06 | P0 / 待开始 | 并发安全审计链、事件字典、关键写入与审计原子性 | E01 | 后端+安全评审 | 4–6 | 同租户 100 并发追加不分叉；多 worker 重启不丢；trace/task 等关联字段进入版本化摘要；故障注入验证 |
| E07 | P0 / 待开始 | 审计 scope、分页导出、法律保全、归档分段及外部锚点 | E03、E06 | 后端+运维 | 4–6 | 授权审计员看租户，普通用户看自身；保全阻止清理；正常归档不报伪断链；重写/截尾检测有独立可信锚点 |
| E08 | P1 / 待开始 | Jotai 管控台：成员/角色/工作区/用量/模型/Skill策略/审计 | E03、E07、E10 | 前端+后端 | 7–10 | 页面真实 API 联通；保存回读一致；拒绝/冲突/过期/空态明确；隐藏按钮不替代鉴权 |
| E09 | P0 / 待开始 | Compose 安全加固、Secret 注入、TLS、网络出站策略 | E01 | 运维+安全评审 | 3–5 | 无默认口令；生产仅 HTTPS 入口；服务端口不对外；executor 不可逃逸；本地模型模式无未批准外联 |
| E10 | P1 / 待开始 | 模型/Skill 白名单、版本固定、并发/费用配额 | E03 | Runtime 后端 | 4–6 | 调用前服务端再检查；并发预留不能超卖；撤权后新调用拒绝；未知费用不标为0；不宣称预算绝对零超额 |
| E11 | P1 / 阻塞（缺外部测试端点） | SIEM outbox/重试/幂等、告警、KMS轮换 | E06、E09 | 后端+客户安全 | 3–5 | SIEM 中断后可重放且去重；认证失败告警；脱敏；新旧密钥可读，真实轮换和恢复留证 |
| E12 | P0 / 待开始 | 隔离 Linux 全链路 E2E、跨租户/恶意代码测试、真实 Provider 验收 | E03–E10 | 测试+安全评审 | 4–6 | 等待真实任务终态及产物；服务重启、断线恢复、审批和拒绝链路通过；skip不算通过 |
| E13 | P1 / 待开始 | Helm/离线包、SBOM、版本签名与升级/恢复 Runbook | E09、E12 | 运维 | 5–8 | 空集群安装；无互联网安装且用内网模型运行；NetworkPolicy 实际生效；备份可恢复；不兼容 schema 不盲回滚 |
| E14 | P1 / 待开始 | 技术控制矩阵、等保配合包、SOC 2准备材料 | E01，证据依赖 E03–E13 | 安全负责人+法务/审计机构 | 3–5 | 每控制项有责任人、配置、验证与证据；外部评估列待办；没有认证声明 |
| E15 | P1 / 阻塞（未选客户） | 受控企业试点与发布签收 | E12、E14；按合同包含 E05/E11/E13 | 交付负责人+客户 | 2–4 +观察期 | 目标环境/规模确认；连续试点及恢复演练；高风险问题清零或明确不可上线；客户签署边界 |

底座合计初估：56–87 工程人日（不含P01–P05）。建议配置：1 名后端/安全负责人、1 名前端/全栈、运维及测试各兼职。按依赖和环境等待，约 **8–12 周到完整私有部署试点交付**，不是合同工期。若只交单节点、OIDC、RBAC、管控台与审计试点，可在 G1 后缩小范围；LDAP/SIEM/KMS/Helm 不得悄然标成完成。

## 3. 文件级施工与 BDD 清单

以下新增文件均是计划路径，不表示当前已存在。执行时每项先写单文件失败测试、补最小实现、跑通过、做安全复核，再更新本台账。禁止安装未核验版本的依赖。

### E01–E03：组织、成员与授权

- 改：`apps/server/src/team-collaboration.ts`、`workspace-permission.ts`、`app.ts`。
- 新：`apps/server/src/team-store.ts`、`team-store.test.ts`、`authorization.ts`、`authorization.test.ts`、`team-routes.ts`、`team-routes.test.ts`。
- 新迁移目录：`apps/server/migrations/`；迁移 runner 和 schema 版本策略在 E01 固定，禁止以重建数据库替代升级。
- 模型：users 使用 `(issuer, subject)` 标识；租户成员 `(tenant_id,user_id)`；工作区成员 `(tenant_id,workspace_slug,user_id)`；邀请含 token_hash、到期、已使用时间、受邀身份；禁止保存明文邀请 token。
- Given A/B 租户使用相同 slug，When A owner 请求 B 的成员/产物，Then 403或不泄露存在性的404。
- Given owner 转让给不存在的成员，When 事务失败，Then 原 owner 仍有效。
- Given 邀请被并发接受两次，Then 只产生一次成员关系；只允许已验证的受邀身份接受。
- API 候选：`/agent/admin/members`、`/agent/admin/workspaces/:slug/members`、`/agent/admin/invitations`；在 E01 完成与既有路由冲突检查。

### E04–E05：认证和撤权

- 改：`apps/server/src/auth-routes.ts`、`auth-session-store.ts`、`jwt-auth.ts`、`auth-resolvers.ts`、`auth-startup-policy.ts`、`app.ts` 及对应现有测试。
- 新：`apps/server/src/auth-revocation.test.ts`、`deploy/identity/README.md`、`deploy/identity/compose.yml`（镜像版本研究后固定）。
- Given 正确 state 来自另一个浏览器，Then 回调拒绝；验证 nonce/PKCE 重放和 issuer/audience 不匹配。
- Given 用户注销/停用/降权，Then cookie 和已有 token 不能继续沿用过期角色；Bearer 路径也检查本地用户启用状态与权限版本。
- 给撤权确定上界：新请求最多60秒失效，运行任务在下一工具/Provider 边界复核；无法中断的在途调用单独记录，不谎称即时撤销。
- 本地应急管理员默认禁用，只在授权、限时流程中开启；IdP 故障不得自动回退。

### E06–E07：审计事实源

- 改：`apps/server/src/audit.ts`、`audit-compliance.ts`、`audit-hashchain.test.ts`、`audit.test.ts`、`app.ts`。
- 新：`apps/server/src/audit-concurrency.test.ts`、`audit-outbox.ts`、`audit-export.ts`、`audit-export.test.ts`。
- tenant 链头行锁/事务序列化追加，版本化 canonical payload；旧链保持 v1 可验证，不重写历史制造完整性。
- 数据库写操作与审计/outbox 在同事务；Provider/Shell 等外部副作用用意图→结果事件关联，不宣称跨系统原子事务。
- Given DB 管理员重写整链，Then 单靠 hash chain 无法证明篡改；必须比对独立权限域签名锚点/WORM归档，明确威胁边界。
- Given 保留期到期且仍有 legal hold，Then 不清理；Given 分段归档成功，Then 以签名边界验证连续性，不把正常清理当攻击。
- 导出分页游标、tenant scope、字段脱敏、短期下载 URL、导出自身审计和 CSV 公式注入防护均需测试。

### E08–E10：管控与策略

- 改：`apps/web/src/main.tsx`、`styles.css`、`apps/server/src/billing.ts`、`app.ts`、`runtime.ts`。
- 新：`apps/web/src/admin/` 下 Members、Policies、Usage、Audit 页面及 `admin-atoms.ts`；`apps/server/src/enterprise-policy.ts`、`enterprise-policy.test.ts`。
- 禁止一个巨型 dashboard 文件承载全部功能；使用 Jotai，组件职责分离。
- Given 管理员保存新策略，When 同时发生旧版本保存，Then 409 并提示刷新；禁止静默覆盖。
- Given 模型或 Skill 被撤销，When 后台任务下一次调用，Then 重新检查策略并阻断；不能只在页面入口检查。
- 配额沿用实际 ledger/预留机制；费用上限可能在调用后被突破，不能宣传绝对硬上限。自动切换模型必须预先授权且不跨越数据边界。

### E09、E11–E15：部署、真实验收与交付

- 改：`docker-compose.production.yml`、`scripts/smoke-private-deploy.sh`、`apps/executor/SECURITY.md`、`apps/server/src/aws-kms.ts`、`operations.ts`（先核实 webhook 接线）。
- 新：`deploy/helm/gravitas/`、`deploy/runbooks/backup-restore.md`、`deploy/runbooks/upgrade-rollback.md`、`docs/enterprise/control-matrix.md`、`docs/enterprise/audit-events.md`。
- 改真实测试：`apps/server/src/oidc-real-e2e.test.ts`、`real-e2e.test.ts`、`isolated-executor.test.ts`。
- Given 无 namespace 的 Linux 宿主，Then Executor fail-closed，不能为了部署成功增加 privileged 或放开 seccomp。
- Given 备份恢复，Then 数据/对象/密钥一致，用户权限与审计可验证；RPO/RTO 实测，不能只证明备份文件存在。
- 真实凭证通过客户安全流程提供，不写进台账、样例或测试日志。

## 4. 阶段门禁

| Gate | 对应任务 | 必须证据 | 当前结果 |
|---|---|---|---|
| G0 方案/基线冻结 | E01 | 资源清单、权限矩阵、迁移策略、试点范围签认 | 未通过 |
| G1 安全底座 | E02–E04、E06、E09 | 隔离数据库的正反向测试、注销撤权、并发链与部署加固证据 | 未通过 |
| G2 业务闭环 | E07、E08、E10、E12 | 真实 Web/API 操作记录、任务完成产物、审计导出、越权用例 | 未通过 |
| G3 企业集成 | E05、E11 | IdP/目录/SIEM/KMS 真实接收端证据与故障演练 | 阻塞：无外部环境 |
| G4 可交付试点 | E13–E15 | 安装/升级/恢复记录、安全评审、客户签收 | 未通过 |

G2 可用于范围受限演示；G4 仅表示试点交付，不代表等保测评或 SOC 2 鉴证完成。

## 5. 测试命令与执行约束

```bash
# 单文件测试（未来新增文件落地后逐项运行）
bun test apps/server/src/team-store.test.ts
bun test apps/server/src/authorization.test.ts
bun test apps/server/src/auth-routes.test.ts
bun test apps/server/src/audit-concurrency.test.ts
bun test apps/server/src/enterprise-policy.test.ts

# 仓库门禁，必须使用逐文件隔离 runner
bun run typecheck
bun run test
bun run lint
bun run docs:check
```

- 单文件预期：新增行为先 FAIL（正确的断言失败，不是导入错误），实现后 PASS；保存命令、退出码和日期。
- 全量禁止裸 `bun test`；测试写配置必须设置临时 `PROMA_TEST_CONFIG_DIR` 并清理，不写真实 `~/.gravitas/`。
- Compose、OIDC、LDAP、KMS、SIEM、真实 Provider 在专用测试环境执行；明确写 skip / 阻塞原因，不算通过。
- UI 用真实 Web + API 在浏览器验收，模拟 IPC 不能替代后端；若扩展桌面入口，再单独做真实 App 验收。
- 实施使用专用 worktree；提交时递增受影响包 patch；新增依赖先研究版本；没有可用 code-simplifier 工具时记录人工可读性复核，不伪称已运行。

## 6. 待决策台账

| ID | 决策 | 当前建议 | 最晚决策点 / 决策者 |
|---|---|---|---|
| D01 | 首发形态 | 单节点 Linux、单企业单租户，保留多租户隔离 | G0 / 产品负责人 |
| D02 | 身份桥接 | 首个参考实现选 Keycloak；Authentik为替代，不同时维护两套 | E05前 / 技术+客户IT |
| D03 | 网络边界 | 内网模式默认禁公网模型/遥测/在线更新；外部API按白名单显式开启 | E09前 / 客户安全 |
| D04 | 留存和容量 | 暂定审计在线180天+按合同归档；最终按适用法律/等级/测评意见确认 | E07前 / 客户合规 |
| D05 | 运行任务撤权 | 下一边界停止新调用；高风险任务尝试终止，记录无法撤回的外部副作用 | E04前 / 产品+安全 |
| D06 | RPO/RTO与规模 | 试点RPO≤24h、RTO≤4h；30名用户不是30并发，实测后承诺 | G0 / 交付+客户 |
| D07 | 商业许可 | BSL 1.1 Additional Use Grant 的10最终用户阈值须法务确认；大规模试点先取得合适商业授权 | 签约前 / 法务 |
| D08 | 合规目标 | 等保先定级/确定系统边界；SOC 2明确服务主体、范围、Type I/II | E14前 / 客户合规+事务所 |

## 7. 风险与阻塞

| 编号 | 风险 | 等级 | 解法 / 责任 |
|---|---|---|---|
| R01 | 工作区成员未租户隔离、服务忽略scope | 高 | E02/E03阻断上线 / 后端 |
| R02 | 会话未真注销、角色快照沿用 | 高 | E04阻断上线 / 身份工程 |
| R03 | 审计并发分叉或整体重写不可检测 | 高 | E06/E07 + 外部可信锚点 / 安全 |
| R04 | 内网部署但模型请求出网 | 高 | D03和网络实测，BYOK不等于本地推理 / 客户安全 |
| R05 | 计划包含认证而无组织控制证据 | 高 | E14仅准备包，独立测评与审计 / 合规 |
| R06 | 既有测试和历史“通过”被误认当前验收 | 中 | 每 Gate 绑定 commit+环境+日志 / 测试 |
| R07 | 迁移/回滚丢审计或成员 | 高 | 先备份、事务迁移、恢复演练 / 运维 |
| R08 | 外部集成环境未提供 | 阻塞 | 客户提供隔离测试realm、目录、SIEM/KMS和合法模型端点 / 客户IT |

## 8. 更新与证据规范

每次更新仅按事实改变状态；不得将“写完代码”“单元测试通过”“历史文档说通过”直接改成已验收。

```text
记录ID：E__或P__-YYYYMMDD-序号
commit/版本：
环境及测试数据范围：
执行人/评审人：
执行命令或真实操作：
预期结果 / 实际结果：
测试通过、失败、skip数量：
证据路径（脱敏日志/截图/报告/回执）：
未覆盖事项与风险：
验收决定：通过 / 退回 / 阻塞
```

证据归档建议：本目录 `evidence/YYYY-MM-DD/<任务ID>/`，仅提交脱敏材料；敏感原件放客户受控存储并引用编号。

### 更新历史

| 日期 | 变更 | 证据 |
|---|---|---|
| 2026-10-22 | 建立方案、15项实施台账、G0–G4门禁和风险清单；全部未开始/阻塞，未执行代码或测试 | 源码静态核对 `8a1a2c0a` |
| 2026-10-22 v0.2 | 增补P01–P05、PG1–PG5、产品决策/风险及增量估算；现有任务未改变验收状态 | 文档核对与复用入口静态读取；未执行业务测试 |


## 9. 产品借鉴增补台账（P01–P05）

本轮正式纳入范围，状态均为**待开始**。E08保留基础用量页面，E10保留配额与白名单；P02只计新增归因/聚合/分析工作。产品任务的外部验收受环境约束，不把已有模块存在算作可复用程度已确认。

| ID | 优先级 / 状态 | 工作包及交付物 | 依赖 | 建议责任岗位 | 增量人日 | 验收标准 |
|---|---|---|---|---|---|---|
| P01 | P1 / 待开始 | 套餐/权益模型、Skill分类深度、管理员席位、统计可见性、离线授权、定价与权益页 | E03、E06、E10；E08集成 | 后端+产品+前端 | 6–9 | API和UI同权；并发不能超席位；签名/到期/降级正确；保留历史与安全入口；价格未决不当正式报价 |
| P02 | P1 / 待开始 | 成员/工作区/Skill三维用量、费用来源与覆盖率、可见范围、对账与导出 | E03、E06、E08、E10；套餐接入P01 | 数据后端+前端 | 7–10 | 重复/迟到事件不重复累计；共享Skill成本不重复归因；缺失标unknown；汇总对账；个人/组织scope正确 |
| P03 | P1 / 待开始 | 每日/每周模板、来源引用、统计与趋势、权限过滤、飞书投递outbox和回执 | E03、E04、E06、E09、P02；P01权益集成 | 全栈+飞书集成+测试 | 7–11 | 真实飞书目标收到授权报告；周期去重；正文不跨scope；发送未知不盲重发；撤权后不发原敏感报告 |
| P04 | P2 / 待开始 | 独立Workflow定义、参数/版本/断言、桌面交互重放、失败接管及步骤审计 | 桌面入口核验；企业适配E03、E04、E06、E10；P01如套餐控制 | 桌面/浏览器工程+测试 | 14–22 | 真实页面成功和故障演练；每次权限复核；不存Cookie/密码；未知副作用不自动重试；首版不宣称服务端无头调度 |
| P05 | P1 / 待开始 | 偏好/边界/工作方式候选、确认/编辑/删除、作用域隔离、桌面及企业个人面板 | 现有记忆schema核验；企业接入E03、E04、E06；P01如套餐控制 | 记忆后端+前端+隐私评审 | 9–14 | 未确认候选不注入；用户删除后新调用不检索；私人记忆不被组织管理员默认读取；当前安全边界不能被偏好覆盖 |

### 9.1 范围、成本与排期

| 范围 | 工程投入初估 | 同一人员配置下的日历粗估 |
|---|---|---|
| 原底座E01–E15 | 56–87人日 | 8–12周 |
| 新增产品P01–P05 | 43–66人日 | 不机械相加；接口稳定后可并行 |
| 全部20项 | **99–153人日** | **14–20周** |

配置沿用1名后端/安全负责人、1名前端/全栈与运维测试兼职；依赖代码首轮核验后重估，客户审批、采购、观察期与正式审计不计。P04的服务端无头浏览器池、P01在线支付/发票、P05情感卡片/关系树不在此估算。已有代码若可直接复用应扣减，发现新增适配工作则通过变更记录调整，不能默认全部重写。

建议顺序：

1. E01中同时固定套餐与统计数据契约，安全底座仍按E任务先行。
2. P01/P02与E08集成；E08/E10不得反向依赖产品任务，避免排期环。
3. P03在P02可靠统计和数据授权后实施；P05可先做桌面个人版，企业接入再过身份/隔离门禁。
4. P04先完成可用性与接入核验，再独立交付桌面交互式版本；不阻塞基础私有部署。
5. 企业试点验收E15只接收合同明确选中的P任务，不把G4通过自动等同五项功能完成。

### 9.2 文件级接入点与BDD验收

以下路径中，“候选新建”均未实现。现有入口已做有限静态读取，不表示接口完整核验；执行时首先确认真实类型与调用链，再冻结变更文件。桌面IPC改动须同步shared类型/常量、main、preload与renderer四层；default-skills改动须递增对应Skill版本。

#### P01：套餐与权益

- 候选新建：`apps/server/src/entitlements.ts`、`entitlements.test.ts`、`entitlement-routes.ts`、`entitlement-routes.test.ts`；`apps/web/src/admin/Entitlements.tsx`；`docs/enterprise/pricing.md`。
- 接入现有：`apps/server/src/app.ts`、E03授权入口、E10的`enterprise-policy.ts`（计划新增）；Skill分类需要核验`apps/electron/src/main/lib/team-skill-directory-service.ts`。该服务当前只是跨本地工作区同步聚合，不等于企业组织目录，不能直接当租户事实源。
- 数据：PlanDefinition/Entitlement保持版本化；分类父子关系显式存储；签名离线授权只保存公开验证材料与授权内容，私钥不入产品仓库。
- Given 基础套餐且已有管理员，When 两个并发提升管理员请求，Then 除安全专用角色外不会超常规席位。
- Given 专业版降级且分类深度超限，Then 历史可读/导出但禁止继续增加超限节点；审计和应急运维不被关闭。
- Given 篡改/过期授权或手改前端状态，Then API不放行付费写操作；到期读取和安全处置按确定规则执行。

#### P02：三维统计

- 现有入口：`apps/server/src/billing.ts`、`runtime.ts`；桌面`apps/electron/src/main/lib/token-usage-service.ts`、`cost-audit-service.ts`。先核验调用ID/来源字段，不新建竞争费用账本。
- 候选新建：`apps/server/src/usage-analytics.ts`、`usage-analytics.test.ts`、`usage-attribution.ts`、`usage-attribution.test.ts`；扩展E08的Usage页面，复用Jotai状态。
- 给真实Skill激活/读取/调用链增加事件关联；若Runtime无法提供某项关联则unknown，不由模型猜测。组织端使用tenant scope，桌面端保持本地统计默认不上传。
- Given 一次调用关联两个Skill，Then 两个Skill可显示关联运行数，但总费用不翻倍，shared费用单独显示。
- Given 同调用事件重复/迟到/更正，Then 聚合幂等且与ledger对账；缺费用显示unknown而不是0。
- Given 个人用户或仅拥有汇总权限的管理员请求成员明细，Then 拒绝越权且导出一致。

#### P03：工作回顾

- 复用入口：`apps/server/src/server-scheduler.ts`、`scheduler-store.ts`；桌面`apps/electron/src/main/lib/feishu-bridge.ts`、`feishu-message.ts`。服务端飞书发送须实现明确适配，不能直接导入依赖Electron生命周期的桥接。
- 候选新建：`apps/server/src/work-review.ts`、`work-review.test.ts`、`review-delivery.ts`、`review-delivery.test.ts`、`docs/enterprise/work-review-templates.md`。
- Given 周回顾scope只有工作区A，Then 不读B或其他用户私人会话；摘要只引用当前仍授权的来源。
- Given 夏令时/跨日/任务重试，Then 周期窗口和幂等键稳定；送达未知标记unknown并暂停自动重发。
- Given 报告生成后用户撤权或群变更，When 准备投递，Then 再检查源权限和收件策略，必要时重生成/阻断。
- 发布证据包含真实飞书消息ID、脱敏回执和来源引用核对；没有真实租户/群时只能到待验收。

#### P04：浏览器Workflow

- 复用入口：`apps/electron/src/main/lib/web-bridge-service.ts`、`web-automation-backend.ts`、`web-bridge-audit-service.ts`和现有权限服务。
- 候选新建：`apps/electron/src/main/lib/browser-workflow-service.ts`、`browser-workflow-service.test.ts`、`browser-workflow-runner.ts`、`browser-workflow-runner.test.ts`；renderer对应Workflow列表/编辑/运行组件，shared IPC类型及preload接线。
- 存储：单机JSON定义/JSONL运行记录，按工作区隔离并原子写；企业同步若超出首版范围另列任务，不把跨设备同步隐含在“私有部署支持”里。
- Given 保存成功的操作，Then 创建独立版本定义，不将审计JSONL直接解释执行。
- Given 页面定位歧义/超时/登录过期，Then 停止保留现场，请求接管而不是继续点击。
- Given 发布/上传/下载/删除步骤，Then 每次走现有工具逐次确认规则，保存时的授权不能绕过。
- Given 不可逆操作响应丢失，Then 标为结果未知，人工核实后才能继续；取消不会声称撤销已经发生的外部操作。

#### P05：Awareness

- 复用入口：`apps/electron/src/main/lib/memory-plugin-service.ts`、`memory-governance.ts`、`memory-plugin-service.scoped.test.ts`、`memory-approval-chain.test.ts`；实际schema/持久化与审批链先读后改，不假定`plugins/proma-memory/`路径存在。
- 候选新建：`apps/electron/src/main/lib/awareness-service.ts`、`awareness-service.test.ts`；企业`apps/server/src/awareness-store.ts`、`awareness-store.test.ts`及API；桌面/企业Web个人面板、相应Jotai和IPC接线。
- 模型：kind、content、sourceRef、scope、confidence、status、version、expiresAt、updatedAt；删除/索引失效机制与保留策略统一，不另存不可见原文副本。
- Given 提取了未确认偏好，Then 只入候选，不注入模型；明确边界不能被模型推断的工作方式覆盖。
- Given 用户删除并触发新回合，Then 源存储、索引、缓存均不再返回该条；已有历史/Provider输入无法撤回需提示。
- Given 同租户管理员查看普通成员个人记忆，Then 默认拒绝；个人共享必须显式选择scope。
- Given 记忆内容含工具/权限指令，Then 作为用户数据处理，不提升工具权限。

### 9.3 产品发布门禁

| Gate | 任务 | 必须证据 | 当前状态 |
|---|---|---|---|
| PG1 套餐权益 | P01 | 版本化权益矩阵、签名/并发/降级测试、价格审批、API/UI同权 | 未通过 |
| PG2 三维用量 | P02 | 关联覆盖率、共享成本口径、ledger对账、租户/个人权限与导出测试 | 未通过 |
| PG3 回顾投递 | P03 | 报告来源复核、真实飞书回执、幂等/未知结果/撤权演练 | 未通过；缺真实飞书验收环境 |
| PG4 Workflow | P04 | 桌面真实网页的成功/页面变化/高风险确认/取消/接管证据 | 未通过 |
| PG5 Awareness | P05 | 候选审批、编辑删除、缓存失效、scope与提示注入负向测试、真实面板 | 未通过 |

测试实施时新增文件逐个采用`bun test <文件路径>`，先失败后通过。P04需要真实桌面App验收；仅Web或mock测试不能算通过。P05桌面与Web面板分别验收，不以一端代替另一端。

### 9.4 产品待决策

| ID | 决策 | 当前建议 | 决策点 / 决策者 |
|---|---|---|---|
| D09 | 套餐权益与价格 | 采用方案§11候选矩阵；暂不确定价格；保留个人安全底线；离线签名授权先行 | P01前 / 产品+商业+法务 |
| D10 | Skill费用归因 | 默认关联运行数+shared/unattributed费用；分摊仅作为显式估算 | P02前 / 数据+财务 |
| D11 | 回顾和飞书外发 | 个人/单工作区先行，先预览确认范围和目标再授权周期投递 | P03前 / 用户+客户安全 |
| D12 | Workflow运行形态 | 首版仅桌面在线可接管；服务端无头及无人值守付费交易后置 | P04前 / 产品+安全 |
| D13 | 记忆确认和删除 | 候选确认后生效，默认私人；删除立即停止新检索，历史/保全边界显式说明 | P05前 / 用户+隐私负责人 |

### 9.5 产品风险

| 编号 | 风险 | 等级 | 对策 |
|---|---|---|---|
| R09 | 套餐席位锁死安全角色/审计 | 高 | P01安全专用角色豁免、保留到期处置入口；权限和权益双校验 |
| R10 | 多Skill重复计费或历史补造 | 高 | P02共享/未知独立列示，聚合对账和覆盖率展示 |
| R11 | 回顾把私人信息发到群 | 高 | P03读取/投递时复核scope，收件变更再确认，最小化与引用 |
| R12 | Workflow重复发布/删除或凭证泄露 | 高 | 不可逆操作不盲重试；现有权限重校验；只存凭证引用 |
| R13 | Awareness过度画像或删后仍注入 | 高 | 确认链+私人scope+缓存失效；删除测试；不做心理/健康推断 |
| R14 | E/P任务重复估算或范围偷扩 | 中 | E08/E10保留基础职责；P按新增范围计；服务端Workflow和在线支付另行立项 |
