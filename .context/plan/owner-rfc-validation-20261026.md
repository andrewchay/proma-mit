# Owner 正式验证链与 GLM 验收计划（待决定）

## 目标
证明研发任务经过正式验证、独立评审、Owner质量决定与原对话交付；保留用户只对接Owner的权限边界。

## 第一阶段：离线，不发模型请求
1. 保留他人的未提交冒烟修改，不覆盖或合并。
2. 使用临时Git仓库、隔离SQLite和确定性HTML夹具，给冻结developmentScope填完整browser白名单。
3. 走Executor完成/结算回调与runOwnerDevelopmentValidations，而非仅直接runOwnerRuntimeBrowserAssertions。
4. 验收：attempt completed；正式结果带command/execution/snapshot hash；Reviewer输入包含同一验证；无验证/失败验证的approved不能保存；成功证据可形成准确评审回执。
5. 将报告拆为executionTerminal、commandSettlement、validationState、reviewRecorded、reviewVerdict、ownerQualityState、deliveryState；不能以completed代替闭环。
6. 校验新自主研发准备缺验证白名单能否早期拒绝。历史兼容策略、预算20%硬公式和unknown估价策略须用户/实现负责人决定，不在诊断任务自行修改。

副作用：创建隔离夹具和测试报告。不写真实profile、不改产品源码；若需改冒烟/新增仓库测试文件，另行授权。

## 第二阶段：GLM真实固定包验证（必须先获明确授权）
前提：第一阶段通过，准确记录代码HEAD、dirty diff与固定包SHA；包必须包含所验证输入，不能把未提交源码当包内实现。

建议授权范围：
- 模型 glm-5.3-flash，仅使用用户指定已有渠道，不展示/复制无关凭据。
- 新隔离profile+临时Git仓库，测试内容只含人工合成2048任务；不发送真实PDF、项目源码或私密资料。
- 一个项目、最多8个模型请求（每个工具续回合也计数）；总费用建议上限0.14美元，以账本USD micros作为执行单位，人民币仅参考，不假定固定汇率。
- 发送前若请求保守预留超过剩余授权，拒绝发送；unknown保留且暂停，不自动清零/重试。
- 最多一次显式授权返工；不重复whole-run、不放开通用Bash/WebBridge，不提交、不推送、不付款、不发布、不覆盖原仓库。
- 允许创建本地工作区文件并用受限隐藏浏览器检查本地HTML；默认无外网、无登录态。
- 证据导出至本会话持久报告目录再清理临时运行目录；保留源码成果、快照、正式验证、脱敏回执、准确评审和费用来源。

验收：
1. Executor真实写文件且hash匹配。
2. 正式验证不是旁路报告，冻结断言全部passed；故障路径必须阻断approved。
3. 当前Reviewer准确回执已保存、verdict可读取。
4. Owner按质量委托accepted或明确escalated，不假报交付。
5. accepted时原Owner对话存在delivery，并能打开成果目录。
6. 无新增用户消息也能推进；用户只从Owner完成必要决定。
7. 停止请求与停止确认分开，费用reported/estimated/unknown分开。

## 能力与限制
当前冒烟不走真实GUI、手工写开发计划且未完整等待accepted/delivery；单独调用现有冒烟只能证明局部段。真实GUI/员工提问/停止场景需要单独设计入口或用户配合授权，不能混记为本轮通过。

## 决策点
建议先授权第一阶段离线正式链路测试。确认输入与门禁后，再批准第二阶段的模型、请求数、USD硬上限与本地写入范围。
