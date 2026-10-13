# AO-06第四片Stage A：Owner执行授权账本与发行确认

Stage A授权发行契约（2026-10-09 18:35 GMT+8，Electron0.12.124/shared0.2.37）保留以下历史口径：当时发行行没有消费者。Stage B与2026-10-10自主调度增量见文末；原始阶段边界和证据不改写。

## 数据（研究§2/§9钉死）

新表`project_owner_execution_grants`：purpose CHECK单值`owner_business_execution`；state CHECK三值（Stage A可达{active,paused}；needs_reconcile仅枚举预留、全库无写路径）；上游双三元组（revalidation+materialization）+policy revision冻结引用列；executor/reviewer/workspace/channel/model/runtime；budget四字段（expiresAt原样复制不顺延）；approval_fingerprint+source_hash+request_id+input_hash+issued_at；partial UNIQUE index同项目至多一个active。新表`project_owner_execution_grant_decisions`：最小撤权决策行（actor恒local-user、impact零值快照）。迁移additive；既有pilot/owner数据零变化。

## 发行与撤权

- 指纹`hashOwnerGrantApproval`复用`ownerExecutionHash`：v2 integrityHash为根+sourceHash冗余+budget四字段+绑定身份（executor/reviewer/workspace/channel/model/runtime）+policyRevision；**不含时间戳、不含命令计划摘要**（grant指纹冻结"谁可以在什么预算边界内消费"，不是"跑哪条命令"）。grantId=owner-grant-${fingerprint.slice(0,32)}-${randomUUID.slice(0,8)}。
- 研究契约偏差（父裁决）：research原提案为确定性grantId+UNIQUE(project,revalidation,fingerprint)三元组。为支持"发行→撤权→重验证→再发行"合法循环（撤权paused后同源可再发新行），改为随机后缀+partial active唯一索引；三元组UNIQUE去除。该循环要求已写入Stage B决策点。
- 发行四前置：v2 current且record与expectedRevalidationRevision一致（1-based）；boundary idle（扩展后）；expiresAt未过期不顺延；executor/reviewer=v2冻结员工且当前启用+assertLocalActorEnabled。preview无状态双revision CAS；confirm拒外层事务→withPolicyLock内DB事务→**live policy revision CAS**→active幂等分支（input_hash校验）→idle重检→指纹三重全等（重算=confirmedFingerprint=preview）→requestId幂等→INSERT+partial UNIQUE兜底。
- 撤权两阶段：preview影响面（Stage A恒零）→confirm指纹CAS+`state='active'`条件UPDATE+决策行。只改state不删行；paused无复活（同指纹二次confirm拒）；撤权后boundary idle解除→重验证恢复→再发行新行。

## 门禁扩展

- `assertOwnerExecutionBoundaryIdle`追加1路disjunct：owner grants active/needs_reconcile→拒。active阻断新发行与v2重验证preview（fail-closed：发行后冻结源不得被改写）；paused不阻断。
- `hasOwnerExecutionPreparationEvidence`七路（新增第7路grants表任意state计入）——v2被病态删除后旧issuer仍拒。
- 七处旧AO05 guard/16入口guard/policy引用层函数零改动；pilot账本永不承载owner purpose行；policy JSON零写入（发行confirm不写policy）。

## typed API/UI

六通道（get/list/previewIssue/confirmIssue/previewRevoke/confirmRevoke）+preload六方法+Jotai atoms+`ProjectOwnerExecutionGrantPanel`挂准备面板同层。文案硬约束：发行≠派工启动、确认后无单次费用同意（第3确认在启动时另有）、active期间重验证被阻断属预期。

## 验证与已知记录

- 发行模块11test34assert（发行/撤权循环/幂等/CAS含伪造live+5/外层事务/needs_reconcile不可达/第7路病态删除兜底/重开持久）；UI/IPC 24test（三层各RED→GREEN）；全量584隔离文件0失败、typecheck/lint(2045)/docs/build通过。
- 独立审查2P1（confirm缺live policy CAS、第7路缺失）整改后复核收束（S/ao06-issuance-security-review-followup.md）。
- Native **run e950bbbc-2e2e-4f8d-9447-ace6be29b136** 16/16：Electron39.8.10/ABI140/native WAL/production preload/六IPC/UI，357源SHA绑定、tripwire全零、并发双confirm partial UNIQUE兜底、重开持久、TEMP清理、生产目录不变。已知记录F-expiry-order（时钟前移下v2先于grant显式过期分支、fail-closed方向可接受）。
- Stage B（另审另批）后已实现：命令表+reserve/queue/claim/handoff/逐请求/结算/stop/恢复/豁免收敛（R3R5R7R8）/idle的commands与escalation两路/占额派生；2026-10-10自主调度实现详见下节。真实费用/Provider请求ID/远端停止/断电多进程/完整导航/安装仍不在范围。

## 2026-10-10 自主调度模式增量（实现切片，AO-G*仍未通过）

- Grant新增默认`manual`的`dispatchMode`；旧记录迁移为manual，`autonomous`进入审批指纹。UI区分逐命令人工确认与自主授权；自主模式须由主进程重新计算摘要并走Electron原生dialog服务，取消/无可见窗口拒绝创建active grant。该信任边界只抵御Renderer单独失陷，不抵御主进程/应用被篡改或本地有权限数据库修改。
- 主进程Scheduler只消费active autonomous grant。人工IPC ack/dispatch入口均拒绝消费自主命令；Scheduler内部以确定性grant/task/link/role/source revision幂等键调用既有费用预留/command/dispatcher/settlement链。应用启动在既有Owner recovery之后执行一次reconcile；Task权威更新、已提交项目链修订、用量结算触发事件唤醒，Renderer mount不是派发源。
- Scheduler重验current revalidation、材料化Task/link集合、员工/Runtime绑定、policy revision、grant期限、预算/次数与`listTaskBlockers()`。每Task固定Executor→Reviewer串行；成功不自动完成业务Task、不自动返工/重试；只在权威Task完成或handoff接受后推进依赖。unknown/stop未核验保留`needs_reconcile`与占额，不创建新命令。
- fake-only BDD覆盖manual/autonomous隔离、unknown不重试、依赖在权威Task完成前阻塞；实际Electron/ABI140/native SQLite WAL/生产preload/React命令面板的Native run **c4fcf846-c9fe-42c7-ac4d-3a62033a5698**覆盖一次授权范围内Executor与Reviewer顺序运行、fake transport usage结算与waiting UI。证据：`owner-stage-b-native-validation/autonomous-harness-20261011/runs/c4fcf846-c9fe-42c7-ac4d-3a62033a5698/`。该Harness使用fake dialog adapter而非实际OS原生点击，且单Task无依赖；依赖Native续派随后由下条run补验。
- Native run **19617a5e-b709-4e0c-83f1-9e75e2a8f298**通过生产preload调用grant preview/confirm IPC，并以fake dialog adapter响应主进程确认；前置Task Executor/Reviewer结算后下游仍为0命令，权威`updateTask`完成前置Task后只续派下游Executor/Reviewer各一次，重复wake不增派。共4条settled命令、4次fake Runner/transport请求、fixture usage合计16微美元；tripwire全零、227个源文件SHA均匹配当前树、TEMP清理且生产工作区计数未变。证据：`owner-stage-b-native-validation/autonomous-dependency-harness-20261010/runs/19617a5e-b709-4e0c-83f1-9e75e2a8f298/`。fake dialog adapter不是OS原生对话框或物理点击；真实依赖语义测试通过，但非真实Provider/费用，也不证明完整主窗口导航与用户闭环。
- 生产Provider、真实费用、实际账单硬上限、Provider请求ID、远端停止、物理原生对话框点击、断电/跨进程/安装包仍未验证。AO-G0～G3与AO-A06完整闭环不因本增量通过。

## 2026-10-11 过期 unknown grant 归档增量

- Owner grant 增加不可复活的 `archived` 状态；旧SQLite表通过事务性重建扩展 `state` CHECK，保留既有grant字段与三个grant索引。Scheduler 将 archived 识别为终态，不恢复、不派发；未结算 command 的 `needs_reconcile` blocker 仍然阻止新授权，归档不释放其占额。
- 过期归档服务只接受已过期 `needs_reconcile` grant，拒绝排队/运行命令、未结算请求预留与未解决停止升级；预览指纹绑定当前账本、runId与本地 harness receipt SHA-256。确认在同一事务内 CAS 改grant state并追加 `grant_decisions(action='reconcile')`，审计标注 `local_fake_only_harness_receipt_not_provider_bill`；不同证据重放拒绝。
- 本次仅作用于两份隔离run：`d6378f68-b9b7-4c9d-a7e8-ac97dc0c1de3` 与 `e810032d-db91-42c9-9982-42e76ccbc61c`。每份command仍为 `needs_reconcile`，reserved=`166667` 微美元，`actual_cost_micros=null`；没有request reservation或start receipt，原execution保持failed。每份数据库均有一致性备份、归档前后SHA、receipt/manifest SHA与integrity核验；两次全库比较未发现非目标表行变化，`PRAGMA integrity_check` 均为 `ok`。详细回执分别在隔离run目录的 `ledger-archive-result.json`，原始 `acceptance-result.json` 与fixture manifest未修改。
- Fake-only回执记录Fake调用0、外网拦截0、真实Provider调用0、actual charges 0；这不是Provider账单，unknown费用仍未知，不能据此清零。
- 归档回归包含旧schema迁移/索引保留、unknown占额保留、运行/过期/停止升级拒绝及证据绑定幂等；完整586个隔离测试文件、typecheck、lint、docs:check与build通过。此维护增量不改变AO-G0～G3状态，也不证明真实Provider费用、远端停止或Owner闭环。
