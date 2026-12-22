import { expect, test } from 'bun:test'
import type { OwnerExecutionAssignmentCandidate, OwnerExecutionAssignmentProposal } from '@gravitas/shared'
import { parseOwnerExecutionAssignmentProposal } from './project-owner-execution-assignment-protocol'
import { BROWSER_CASE_PREFIX } from './owner-runtime-browser-case'

const executor: OwnerExecutionAssignmentCandidate = { id: 'researcher', name: '研究员甲', role: '研究', roleTemplateId: 'research', description: '资料研究与证据整理', skills: ['竞品研究'], totalTasks: 8, completedTasks: 7, failureCount: 1, avgDurationMs: 1000, executionProfile: 'controlled', workspaceIds: ['workspace'], channelId: 'channel', modelId: 'model', runtime: 'ai-sdk' }
const executor2: OwnerExecutionAssignmentCandidate = { ...executor, id: 'researcher2', name: '研究员乙', description: '用户研究' }
const designer: OwnerExecutionAssignmentCandidate = { ...executor, id: 'designer', roleTemplateId: 'design', role: '设计', skills: ['视觉设计'] }
const reviewer: OwnerExecutionAssignmentCandidate = { ...executor, id: 'reviewer', name: '评审员', role: '交付核验', roleTemplateId: 'reviewer', skills: ['独立核验'] }
const context = { contextFingerprint: 'a'.repeat(64), workspaces: [{ id: 'workspace', name: '项目工作区' }], executionKinds: ['controlled', 'development'] as const, ownerCarrierId: 'owner', steps: [{ key: 's1', dependencies: [], roleKey: 'research' }, { key: 's2', dependencies: ['s1'], roleKey: 'design' }], candidates: [executor, executor2, designer, reviewer] }
const response: OwnerExecutionAssignmentProposal = {
  schemaVersion: 1, contextFingerprint: context.contextFingerprint, selectedStepKeys: ['s1', 's2'], scopeReason: '步骤存在依赖，需一并安排。', workspaceId: 'workspace', workspaceReason: '该项目工作区和团队配置满足此次任务。', executionKind: 'controlled', executionKindReason: '计划不包含代码修改。',
  assignments: [{ roleKey: 'research', employeeId: 'researcher2', reason: '其用户研究技能与调研步骤更匹配。' }, { roleKey: 'design', employeeId: 'designer', reason: '其岗位与视觉成果要求一致。' }], reviewerEmployeeId: 'reviewer', reviewerReason: '评审岗位独立于执行岗位。',
}

test('Given 当前项目计划与候选 When Owner提案合法安排 Then 返回严格规范化安排与理由', () => {
  expect(parseOwnerExecutionAssignmentProposal(response, context)).toEqual(response)
})
test('Given 输出带有额外字段/未知岗位/候选外人员 When 解析 Then fail closed', () => {
  expect(() => parseOwnerExecutionAssignmentProposal({ ...response, budget: 100 }, context)).toThrow('格式')
  expect(() => parseOwnerExecutionAssignmentProposal({ ...response, assignments: [...response.assignments, { roleKey: 'unknown', employeeId: 'researcher', reason: 'x' }] }, context)).toThrow('岗位')
  expect(() => parseOwnerExecutionAssignmentProposal({ ...response, assignments: [{ ...response.assignments[0], employeeId: 'foreign' }, response.assignments[1]] }, context)).toThrow('候选')
  expect(() => parseOwnerExecutionAssignmentProposal({ ...response, contextFingerprint: 'b'.repeat(64) }, context)).toThrow('来源')
})
test('Given 计划外步骤/缺依赖/重复步骤 When 解析 Then 拒绝非法范围', () => {
  expect(() => parseOwnerExecutionAssignmentProposal({ ...response, selectedStepKeys: ['missing'] }, context)).toThrow('计划之外')
  expect(() => parseOwnerExecutionAssignmentProposal({ ...response, selectedStepKeys: ['s2'] }, context)).toThrow('依赖')
  expect(() => parseOwnerExecutionAssignmentProposal({ ...response, selectedStepKeys: ['s1', 's1'] }, context)).toThrow('步骤范围')
})
test('Given 工作区或执行方式不在候选 When 解析 Then fail closed', () => {
  expect(() => parseOwnerExecutionAssignmentProposal({ ...response, workspaceId: 'other' }, context)).toThrow('工作区')
  expect(() => parseOwnerExecutionAssignmentProposal({ ...response, executionKind: 'general' }, context)).toThrow('执行方式')
})
test('Given 岗位覆盖重复或缺失 When 解析 Then 拒绝不完整提案', () => {
  expect(() => parseOwnerExecutionAssignmentProposal({ ...response, assignments: [response.assignments[0], response.assignments[0]] }, context)).toThrow('岗位')
  expect(() => parseOwnerExecutionAssignmentProposal({ ...response, assignments: [response.assignments[0]] }, context)).toThrow('岗位')
})
test('Given 评审人与执行人相同或评审身份不符合 Then 拒绝自评或越权', () => {
  expect(() => parseOwnerExecutionAssignmentProposal({ ...response, reviewerEmployeeId: 'designer' }, context)).toThrow('独立评审')
  expect(() => parseOwnerExecutionAssignmentProposal({ ...response, reviewerEmployeeId: 'owner' }, context)).toThrow('候选')
})
test('Given 候选不满足工作区、执行方式或统一配置 When 解析 Then 拒绝跨配置安排', () => {
  const wrongWorkspace = { ...context, candidates: context.candidates.map(candidate => candidate.id === 'reviewer' ? { ...candidate, workspaceIds: ['other'] } : candidate) }
  expect(() => parseOwnerExecutionAssignmentProposal(response, wrongWorkspace)).toThrow('工作区')
  const wrongMode = { ...context, candidates: context.candidates.map(candidate => candidate.id === 'designer' ? { ...candidate, executionProfile: 'development' } : candidate) }
  expect(() => parseOwnerExecutionAssignmentProposal(response, wrongMode)).toThrow('执行方式')
  const mismatched = { ...context, candidates: context.candidates.map(candidate => candidate.id === 'designer' ? { ...candidate, modelId: 'other-model' } : candidate) }
  expect(() => parseOwnerExecutionAssignmentProposal(response, mismatched)).toThrow('一致渠道')
  const wrongRole = { ...context, candidates: context.candidates.map(candidate => candidate.id === 'researcher2' ? { ...candidate, roleTemplateId: 'design' } : candidate) }
  expect(() => parseOwnerExecutionAssignmentProposal(response, wrongRole)).toThrow('岗位不匹配')
})
test('Given Owner载体被选为执行或评审 When 解析 Then 拒绝使用规划载体承担业务人员职责', () => {
  const withOwner = { ...context, candidates: [...context.candidates, { ...reviewer, id: 'owner', isOwnerCarrier: true, roleTemplateId: 'research' }] }
  const assignedOwner = { ...response, assignments: [{ ...response.assignments[0], employeeId: 'owner' }, response.assignments[1]] }
  expect(() => parseOwnerExecutionAssignmentProposal(assignedOwner, withOwner)).toThrow('Owner载体')
})


test('Givenv2冻结能力资料而模板不同 WhenOwner给出岗位理由 Then可用现有员工但旧协议仍拒绝模板不匹配', () => {
  const candidates = context.candidates.map(employee => ({ ...employee, executionProfile: 'general', ownerControlledCompatible: true as const, roleTemplateId: undefined }))
  const current = { ...context, candidates, teamContractVersion: 2 as const }
  expect(parseOwnerExecutionAssignmentProposal(response, current)).toEqual(response)
  expect(() => parseOwnerExecutionAssignmentProposal(response, { ...context, candidates })).toThrow()
  expect(() => parseOwnerExecutionAssignmentProposal(response, { ...current, candidates: candidates.map(item => ({ ...item, ownerControlledCompatible: undefined })) })).toThrow('执行方式')
  expect(() => parseOwnerExecutionAssignmentProposal({ ...response, reviewerEmployeeId: 'designer' }, current)).toThrow('独立')
  expect(() => parseOwnerExecutionAssignmentProposal({ ...response, assignments: response.assignments.map(item => ({ ...item, employeeId: 'outside' })) }, current)).toThrow('候选之外')
})


test('Givenv3审核能力与不同执行评审模型 When安排 Then不要求统一模型但旧v2与缺价格适配仍拒绝', () => {
  const candidates = context.candidates.map(item => ({ ...item, ownerMixedRuntimeCompatible: true as const, ...(item.id === 'reviewer' ? { channelId: 'review-channel', modelId: 'review-model' } : {}) }))
  expect(parseOwnerExecutionAssignmentProposal(response, { ...context, candidates, teamContractVersion: 3 })).toEqual(response)
  expect(() => parseOwnerExecutionAssignmentProposal(response, { ...context, candidates, teamContractVersion: 2 })).toThrow('一致渠道')
  expect(() => parseOwnerExecutionAssignmentProposal(response, { ...context, teamContractVersion: 3, candidates: candidates.map(item => ({ ...item, ownerMixedRuntimeCompatible: undefined })) })).toThrow('价格适配')
})

test('Given controlled安排附空developmentScope When解析 Then视为未填写且非空研发范围仍拒绝', () => {
  expect(parseOwnerExecutionAssignmentProposal({ ...response, developmentScope: null }, context)).toEqual(response)
  expect(() => parseOwnerExecutionAssignmentProposal({ ...response, developmentScope: {} }, context)).toThrow('不得包含代码范围')
  expect(() => parseOwnerExecutionAssignmentProposal({ ...response, executionKind: 'development', developmentScope: null }, context)).toThrow()
})


test('Given controlled安排有全空范围占位 When解析 Then无损省略且任何非空路径命令或未知字段拒绝', () => {
  const empty = { targetPaths: [], allowedPaths: [], verificationCommands: [], reason: '受控文案任务不适用代码范围' }
  expect(parseOwnerExecutionAssignmentProposal({ ...response, developmentScope: empty }, context)).toEqual(response)
  for (const field of ['targetPaths', 'allowedPaths', 'verificationCommands']) {
    expect(() => parseOwnerExecutionAssignmentProposal({ ...response, developmentScope: { ...empty, [field]: ['nonempty'] } }, context)).toThrow('不得包含代码范围')
  }
  expect(() => parseOwnerExecutionAssignmentProposal({ ...response, developmentScope: { ...empty, write: true } }, context)).toThrow('未授权字段')
})

// 绿地研发需要 development 档案的执行员工（评审员可以是 controlled）。
const greenfieldContext = {
  ...context,
  greenfieldDevelopment: true as const,
  candidates: [
    { ...executor, executionProfile: 'development' as const },
    { ...executor2, executionProfile: 'development' as const },
    { ...designer, executionProfile: 'development' as const },
    // 旧契约（无 teamContractVersion）要求评审员同为 development 档案。
    { ...reviewer, executionProfile: 'development' as const },
  ],
}
const greenfieldResponse: OwnerExecutionAssignmentProposal = {
  ...response, executionKind: 'development', executionKindReason: '需要从零生成页面文件',
  developmentScope: { targetPaths: ['index.html'], allowedPaths: ['index.html'], verificationCommands: ['browser:html.loads+dom.board+behavior.merge'], reason: '本次只新建一个页面文件' },
}

test('Given 绿地项目无代码候选 When Owner声明新建文件与内置断言 Then 接受', () => {
  expect(parseOwnerExecutionAssignmentProposal(greenfieldResponse, greenfieldContext)).toEqual(greenfieldResponse)
  const incomplete = { ...greenfieldResponse, developmentScope: { ...greenfieldResponse.developmentScope!, targetPaths: ['index.html', 'README-verification.md'], allowedPaths: ['index.html'] } }
  expect(() => parseOwnerExecutionAssignmentProposal(incomplete, greenfieldContext)).toThrow('允许范围必须覆盖全部目标文件')
  expect(parseOwnerExecutionAssignmentProposal(incomplete, greenfieldContext, false, false)).toEqual(incomplete)
})
test('Given纯 Markdown 文件 When生成新安排 Then拒绝浏览器验证并保留历史安排解码', () => {
  const scope = { targetPaths: ['manual/handbook.md'], allowedPaths: ['manual/handbook.md'], verificationCommands: ['browser:html.loads'], reason: '交付活动手册' }
  const proposal = { ...greenfieldResponse, developmentScope: scope }
  expect(() => parseOwnerExecutionAssignmentProposal(proposal, greenfieldContext, true, true, { enforceVerificationTargets: true })).toThrow('纯 Markdown 目标无法执行 HTML 验证')
  expect(parseOwnerExecutionAssignmentProposal(proposal, greenfieldContext)).toEqual(proposal)
  const corrected = { ...proposal, developmentScope: { ...scope, verificationCommands: ['document:markdown'] } }
  expect(parseOwnerExecutionAssignmentProposal(corrected, greenfieldContext, true, true, { enforceVerificationTargets: true })).toEqual(corrected)
})
test('Given两份Markdown交付 When模型逐文件声明内置验证 Then仅在准确覆盖全部目标时归一为整批验证', () => {
  const targetPaths = ['notice.md', 'notice-verification.md']
  const scope = { targetPaths, allowedPaths: targetPaths, verificationCommands: targetPaths.map(path => `document:markdown:${path}`), reason: '交付通知及核对表' }
  const proposal = { ...greenfieldResponse, developmentScope: scope }
  const expected = { ...proposal, developmentScope: { ...scope, verificationCommands: ['document:markdown'] } }
  expect(parseOwnerExecutionAssignmentProposal(proposal, greenfieldContext, true, true, { enforceVerificationTargets: true })).toEqual(expected)
  expect(parseOwnerExecutionAssignmentProposal(proposal, greenfieldContext)).toEqual(expected)
  const duplicate = { ...proposal, developmentScope: { ...scope, verificationCommands: ['document:markdown', 'document:markdown'] } }
  expect(parseOwnerExecutionAssignmentProposal(duplicate, greenfieldContext, true, true, { enforceVerificationTargets: true })).toEqual(expected)
  const multilinePath = 'notice\nextra.md'
  const multiline = { ...proposal, developmentScope: { ...scope, targetPaths: [multilinePath], allowedPaths: [multilinePath], verificationCommands: [`document:markdown:${multilinePath}`] } }
  expect(() => parseOwnerExecutionAssignmentProposal(multiline, greenfieldContext)).toThrow('验证命令重复或格式无效')
  const duplicateBrowser = { ...greenfieldResponse, developmentScope: { ...greenfieldResponse.developmentScope!, verificationCommands: ['browser:html.loads', 'browser:html.loads'] } }
  expect(() => parseOwnerExecutionAssignmentProposal(duplicateBrowser, greenfieldContext)).toThrow('验证命令重复')
  const codeFiles = [{ path: 'notice.md', line: 1, matchedTerms: [], sha256: 'a'.repeat(64) }]
  const existing = { ...greenfieldContext, greenfieldDevelopment: false, codeFiles, steps: greenfieldContext.steps.map(step => ({ ...step, sourceReferences: codeFiles })) }
  const historical = { ...proposal, developmentScope: { ...scope, targetPaths: ['notice.md'], allowedPaths: ['notice.md'], verificationCommands: ['document:markdown:notice.md'] } }
  expect(parseOwnerExecutionAssignmentProposal(historical, existing)).toEqual(historical)
  for (const verificationCommands of [
    ['document:markdown:notice.md'],
    ['document:markdown:notice.md', 'document:markdown:outside.md'],
    ['document:markdown:notice.md', 'bun test'],
  ]) {
    expect(() => parseOwnerExecutionAssignmentProposal({ ...proposal, developmentScope: { ...scope, verificationCommands } }, greenfieldContext)).toThrow('Owner绿地研发只能使用内置')
  }
})
test('Given冻结验收要求键盘操作 When只安排加载网页 Then拒绝证据缺口并接受完整断言', () => {
  const scope = { ...greenfieldResponse.developmentScope!, verificationCommands: ['browser:html.loads'] }
  const proposal = { ...greenfieldResponse, developmentScope: scope }
  const frozen = { ...greenfieldContext, steps: greenfieldContext.steps.map(step => ({
    ...step, acceptanceCriteria: ['鼠标加一两次后重置归零', '键盘聚焦后 Enter 只加一'],
  })) }
  expect(parseOwnerExecutionAssignmentProposal(proposal, frozen)).toEqual(proposal)
  expect(() => parseOwnerExecutionAssignmentProposal(proposal, frozen, true, true, { enforceVerificationTargets: true })).toThrow('计数器验收包含键盘')
  const corrected = { ...proposal, developmentScope: { ...scope, verificationCommands: ['browser:html.loads+counter.mouse-keyboard'] } }
  expect(parseOwnerExecutionAssignmentProposal(corrected, frozen, true, true, { enforceVerificationTargets: true })).toEqual(corrected)
})

test('Given计划区分文本与代码 When安排混合步骤 Then选择研发批次并拒绝错误的执行类型', () => {
  const steps = [{ ...context.steps[0]!, deliveryKind: 'text' as const }, { ...context.steps[1]!, deliveryKind: 'development' as const }]
  const mixed = { ...greenfieldContext, steps }
  expect(parseOwnerExecutionAssignmentProposal(greenfieldResponse, mixed)).toEqual(greenfieldResponse)
  expect(() => parseOwnerExecutionAssignmentProposal(response, { ...context, steps })).toThrow('研发步骤不能使用受控文本执行方式')
  expect(() => parseOwnerExecutionAssignmentProposal(greenfieldResponse, { ...greenfieldContext, steps: steps.map(step => ({ ...step, deliveryKind: 'text' as const })) })).toThrow('仅有文本成果')
})
test('Given文本与代码使用不同岗位 When安排混合团队 Then各岗位只需具备所承担步骤的能力', () => {
  const steps = [{ ...context.steps[0]!, deliveryKind: 'text' as const }, { ...context.steps[1]!, deliveryKind: 'development' as const }]
  const candidates = greenfieldContext.candidates.map(candidate => candidate.id === 'researcher2'
    ? { ...candidate, executionProfile: 'general' as const, ownerControlledCompatible: true as const }
    : { ...candidate, ownerControlledCompatible: true as const })
  const mixed = { ...greenfieldContext, steps, candidates, teamContractVersion: 2 as const }
  expect(parseOwnerExecutionAssignmentProposal(greenfieldResponse, mixed)).toEqual(greenfieldResponse)
  const incapable = { ...mixed, candidates: candidates.map(candidate => candidate.id === 'researcher2' ? { ...candidate, ownerControlledCompatible: undefined } : candidate) }
  expect(() => parseOwnerExecutionAssignmentProposal(greenfieldResponse, incapable)).toThrow('执行方式')
  const wrongReviewer = { ...mixed, candidates: candidates.map(candidate => candidate.id === 'reviewer' ? { ...candidate, ownerControlledCompatible: undefined } : candidate) }
  expect(() => parseOwnerExecutionAssignmentProposal(greenfieldResponse, wrongReviewer)).toThrow('独立评审')
})

test('Given 绿地项目 When 验证命令要求执行仓库脚本 Then 拒绝', () => {
  for (const command of ['bun test', 'node verify.cjs', 'npm run check']) {
    expect(() => parseOwnerExecutionAssignmentProposal({
      ...greenfieldResponse,
      developmentScope: { ...greenfieldResponse.developmentScope!, verificationCommands: [command] },
    }, greenfieldContext)).toThrow('只能使用内置浏览器断言或内置构建命令验证')
  }
})

test('Given 绿地项目 When 断言标识未知 Then 拒绝', () => {
  expect(() => parseOwnerExecutionAssignmentProposal({
    ...greenfieldResponse,
    developmentScope: { ...greenfieldResponse.developmentScope!, verificationCommands: ['browser:not.exists'] },
  }, greenfieldContext)).toThrow('验证命令无效')
})

test('Given 绿地项目 When 允许范围不覆盖目标或路径越界 Then 拒绝', () => {
  expect(() => parseOwnerExecutionAssignmentProposal({
    ...greenfieldResponse,
    developmentScope: { ...greenfieldResponse.developmentScope!, targetPaths: ['src/game.html'], allowedPaths: ['index.html'] },
  }, greenfieldContext)).toThrow('子集')
  expect(() => parseOwnerExecutionAssignmentProposal({
    ...greenfieldResponse,
    developmentScope: { ...greenfieldResponse.developmentScope!, targetPaths: ['../escape.html'], allowedPaths: ['../escape.html'] },
  }, greenfieldContext)).toThrow()
  expect(() => parseOwnerExecutionAssignmentProposal({
    ...greenfieldResponse,
    developmentScope: { ...greenfieldResponse.developmentScope!, targetPaths: ['/abs.html'], allowedPaths: ['/abs.html'] },
  }, greenfieldContext)).toThrow()
  expect(() => parseOwnerExecutionAssignmentProposal({
    ...greenfieldResponse,
    developmentScope: { ...greenfieldResponse.developmentScope!, targetPaths: ['.env'], allowedPaths: ['.env'] },
  }, greenfieldContext)).toThrow('受保护')
})

test('Given 有代码候选 When 目标路径不在源码引用内 Then 仍按原有规则拒绝', () => {
  const withCode = { ...greenfieldContext, codeFiles: [{ path: 'src/a.ts', sha256: 'b'.repeat(64), matchedTerms: ['a'] }] }
  expect(() => parseOwnerExecutionAssignmentProposal({
    ...greenfieldResponse,
    developmentScope: { ...greenfieldResponse.developmentScope!, targetPaths: ['index.html'], allowedPaths: ['index.html'] },
  }, withCode)).toThrow('源码引用')
})

// 原生/命令行绿地项目没有网页可断言，必须能用内置构建命令产出真实进程证据。
const swiftResponse: OwnerExecutionAssignmentProposal = {
  ...greenfieldResponse,
  developmentScope: {
    targetPaths: ['Package.swift', 'Sources/SleepBar/MenuBarApp.swift', 'Tests/SleepBarTests/PowerAssertionTests.swift'],
    allowedPaths: ['Package.swift', 'Sources/SleepBar/MenuBarApp.swift', 'Tests/SleepBarTests/PowerAssertionTests.swift'],
    verificationCommands: ['build:swift', 'build:swift-test'],
    reason: '原生 Swift 菜单栏工具，用 Swift Package 构建与测试验证',
  },
}

test('Given 绿地原生项目 When 用内置构建命令验证 Then 接受', () => {
  expect(parseOwnerExecutionAssignmentProposal(swiftResponse, greenfieldContext)).toEqual(swiftResponse)
})

test('Given Swift 目标缺少 Package.swift When 安排构建 Then 提示补齐包结构', () => {
  const previous = { ...swiftResponse, developmentScope: { ...swiftResponse.developmentScope!, targetPaths: ['Sources/App.swift'], allowedPaths: ['Sources/App.swift'] } }
  expect(() => parseOwnerExecutionAssignmentProposal(previous, greenfieldContext, true)).toThrow('需要根目录 Package.swift')
  expect(parseOwnerExecutionAssignmentProposal(previous, greenfieldContext)).toEqual(previous)
})

test('Given 绿地原生项目 When 构建命令与目标扩展名不匹配 Then 拒绝', () => {
  expect(() => parseOwnerExecutionAssignmentProposal({
    ...swiftResponse,
    developmentScope: { ...swiftResponse.developmentScope!, targetPaths: ['index.html'], allowedPaths: ['index.html'] },
  }, greenfieldContext)).toThrow('与目标文件不匹配')
})

test('Given 绿地原生项目 When 构建命令标识未知或自带参数 Then 拒绝', () => {
  for (const command of ['build:unknown', 'build:', 'build:swift build --verbose']) {
    expect(() => parseOwnerExecutionAssignmentProposal({
      ...swiftResponse,
      developmentScope: { ...swiftResponse.developmentScope!, verificationCommands: [command] },
    }, greenfieldContext)).toThrow(/验证命令无效|构建命令验证/)
  }
})

test('Given 绿地原生项目 When 用任意 shell 命令冒充验证 Then 仍拒绝', () => {
  for (const command of ['swift build', 'xcodebuild -scheme App', 'sh build.sh']) {
    expect(() => parseOwnerExecutionAssignmentProposal({
      ...swiftResponse,
      developmentScope: { ...swiftResponse.developmentScope!, verificationCommands: [command] },
    }, greenfieldContext)).toThrow('只能使用内置浏览器断言或内置构建命令验证')
  }
})

test('Given 绿地原生项目 When 验证命令为空 Then 仍拒绝而不是放行', () => {
  expect(() => parseOwnerExecutionAssignmentProposal({
    ...swiftResponse,
    developmentScope: { ...swiftResponse.developmentScope!, verificationCommands: [] },
  }, greenfieldContext)).toThrow('验证命令无效')
})

test('Given英里换算要求四项行为 When安排网页验证 Then仅有加载回执的旧安排可读且新安排须覆盖四项', () => {
  const proposal = { ...greenfieldResponse, developmentScope: { ...greenfieldResponse.developmentScope!, verificationCommands: ['browser:html.loads'] } }
  const frozen = { ...greenfieldContext, steps: greenfieldContext.steps.map(step => ({
    ...step, acceptanceCriteria: ['系数 1.609344', '1 显示 1.61 公里，0 显示 0.00 公里', '空输入或负数给出提示'],
  })) }
  expect(parseOwnerExecutionAssignmentProposal(proposal, frozen)).toEqual(proposal)
  expect(() => parseOwnerExecutionAssignmentProposal(proposal, frozen, true, true, { enforceMilesConversion: true })).toThrow('英里换算验收包含具体输入')
  const corrected = { ...proposal, developmentScope: { ...proposal.developmentScope, verificationCommands: ['browser:html.loads+conversion.miles-km'] } }
  expect(parseOwnerExecutionAssignmentProposal(corrected, frozen, true, true, { enforceMilesConversion: true })).toEqual(corrected)
})

test('Given冻结网页标准明确英里换算 When模型抄错内置断言或只填页面加载 Then按同一行为补齐真实验证', () => {
  const context = { ...greenfieldContext, objective: '按 1.609344 换算并显示两位小数，使用 #miles 和 #convert-btn，拒绝空输入或负数。', steps: greenfieldContext.steps.map(step => ({
    ...step, acceptanceCriteria: ['含 input#miles、button#convert-btn、#result、#error', '浏览器实测 0/1/1000/空/负数：两位小数和公里单位'],
  })) }
  for (const command of ['browser:html.loads+conversion.miles-kb', 'browser:html.loads']) {
    const proposal = { ...greenfieldResponse, developmentScope: { ...greenfieldResponse.developmentScope!, verificationCommands: [command] } }
    expect(parseOwnerExecutionAssignmentProposal(proposal, context, true, true, { enforceMilesConversion: true,
      completeRequiredBrowserChecks: true }).developmentScope?.verificationCommands).toEqual(['browser:html.loads+conversion.miles-km'])
  }
  const wrong = { ...greenfieldResponse, developmentScope: { ...greenfieldResponse.developmentScope!, verificationCommands: ['browser:html.loads+conversion.miles-kb'] } }
  expect(() => parseOwnerExecutionAssignmentProposal(wrong, greenfieldContext)).toThrow(/未知/)
})

test('Given汇率兑换器的冻结标准 When团队仅安排加载或成功路径 Then在派工前拒绝，原记录仍能回读', () => {
  const frozen = {
    ...greenfieldContext,
    steps: greenfieldContext.steps.map(step => ({
      ...step, acceptanceCriteria: ['CNY/HKD/USD换算结果正确可复算', '按日期拉取汇率并有失败提示与缓存'],
    })),
  }
  const scope = { ...greenfieldResponse.developmentScope!, targetPaths: ['index.html', 'README.md'], allowedPaths: ['index.html', 'README.md'] }
  const withCommands = (...verificationCommands: string[]) => ({ ...greenfieldResponse, developmentScope: { ...scope, verificationCommands } })
  const loadOnly = withCommands('browser:html.loads')
  expect(parseOwnerExecutionAssignmentProposal(loadOnly, frozen)).toEqual(loadOnly)
  const options = { enforceBrowserCases: true }
  expect(() => parseOwnerExecutionAssignmentProposal(loadOnly, frozen, true, true, options)).toThrow('先安排可运行的交互验证')
  const fixture = { url: 'https://rates.example.com/2026-01-15', body: { rates: { USD: 1, CNY: 7.2, HKD: 7.8 } } }
  const steps = [['set', 'from', 'CNY'], ['set', 'to', 'HKD'], ['set', 'amount', '100'], ['eq', 'result', '108.33 HKD']]
  const success = BROWSER_CASE_PREFIX + JSON.stringify({ id: 'rates', steps, fixture })
  expect(() => parseOwnerExecutionAssignmentProposal(withCommands(success), frozen, true, true, options)).toThrow('成功及网络故障')
  const cached = BROWSER_CASE_PREFIX + JSON.stringify({
    id: 'rates', fixture, steps: [...steps, ['reload', 'failure'], ['has', 'alertBox', '缓存'], ...steps],
  })
  const proposal = withCommands('browser:html.loads', cached)
  expect(parseOwnerExecutionAssignmentProposal(proposal, frozen, true, true, options)).toEqual(proposal)
  const liveOptions = { ...options, enforceEndpointChecks: true }
  expect(() => parseOwnerExecutionAssignmentProposal(proposal, frozen, true, true, liveOptions)).toThrow('网页需要真实数据源')
  const endpoint = { url: fixture.url, auth: 'none', checks: [{ path: 'rates.USD', type: 'positive_number' }] }
  const withEndpoint = (url: string) => withCommands('browser:html.loads', cached, 'endpoint:json:' + JSON.stringify({ ...endpoint, url }))
  expect(() => parseOwnerExecutionAssignmentProposal(withEndpoint('https://rates.example.com/wrong'), frozen, true, true, liveOptions)).toThrow('绑定同一数据来源')
  expect(parseOwnerExecutionAssignmentProposal(withEndpoint(endpoint.url), frozen, true, true, liveOptions)).toEqual(withEndpoint(endpoint.url))
})
