# AO-06第四片Stage A：Owner执行授权账本与发行确认

截至2026-10-09 18:35 GMT+8，Electron0.12.124/shared0.2.37。本片交付"允许按账本消费"的许可动作能力。Stage A结束时账本行存在但没有任何代码能消费它——0命令/0执行/0会话/0请求/0 Provider；第一次消费（reserve/claim/逐请求）属Stage B另行审批。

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
- Stage B（另审另批）：命令表+reserve/queue/claim/handoff/逐请求/结算/stop/恢复/豁免收敛（R3R5R7R8）/Pi切换/idle的commands与escalation两路/占额派生。真实费用/远端停止/断电多进程/完整导航/安装仍不在范围。
