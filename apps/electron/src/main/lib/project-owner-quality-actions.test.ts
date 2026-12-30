import { afterAll, beforeAll, expect, mock, spyOn, test } from 'bun:test'
import { createHash, randomUUID } from 'node:crypto'
import { createStore } from 'jotai'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync, spawn } from 'node:child_process'
import { buildSync } from 'esbuild'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { OwnerExecutionPreparationInput, ProjectOwnerExecutionLaunchApi, ProjectOwnerPlanDraft } from '@gravitas/shared'
import type { OwnerDevelopmentSnapshotContent } from './project-owner-development-handoff'
import type { OwnerQualityAction } from './project-owner-quality-actions'
import { PROJECT_IPC_CHANNELS } from '@gravitas/shared'
import './testing/mock-owner-host-resources'
const directory = mkdtempSync(join(tmpdir(), 'owner-quality-')), previous = process.env.PROMA_TEST_CONFIG_DIR
process.env.PROMA_TEST_CONFIG_DIR = directory
mock.module('./agent-service', () => ({ isAgentSessionActive: () => false }))
const store = await import('./project-sqlite-store'), employees = await import('./agent-employee-service')
const workspaces = await import('./agent-workspace-manager'), channels = await import('./channel-manager')
const goals = await import('./project-owner-goal-service'), plans = await import('./project-owner-plan-service')
const binding = await import('./project-owner-runtime-binding'), prep = await import('./project-owner-execution-preparation')
const material = await import('./project-owner-task-materialization'), delegation = await import('./project-owner-management-delegation')
const management = await import('./project-owner-management-loop'), source = await import('./project-owner-planning-source')
const actions = await import('./project-owner-quality-actions'), scheduler = await import('./project-owner-autonomous-scheduler')
const runs = await import('./project-owner-planning-run-service')
const boundary = await import('./controlled-provider-boundary'), registry = await import('./agent-headless-runner-registry')
const { claimOwnerPlanningProviderRequest } = await import('./project-owner-planning-provider')
const { onOwnerAutonomousScheduleWake } = await import('./project-owner-autonomous-scheduler-events')
const executionLaunch = await import('./project-owner-execution-launch')
const executionGrants = await import('./project-owner-execution-grant-issue')
const { registerProjectOwnerGoalIpcHandlers } = await import('./project-owner-goal-ipc')
const { registerProjectOwnerExecutionIpcHandlers } = await import('./project-owner-execution-ipc')
const { sendOwnerManagementMessage } = await import('./project-owner-management-conversation')
const managementConversation = await import('./project-owner-management-questions')
const rendererDeliveryFlow = await import('../../renderer/atoms/owner-delivery-flow-atoms')
const rendererExecution = await import('../../renderer/atoms/project-owner-execution-atoms')
const rendererPlan = await import('../../renderer/atoms/project-owner-plan-atoms')
const rendererGoal = await import('../../renderer/atoms/project-owner-goal-atoms')
const ipcHandlers = new Map<string, (event: unknown, request: unknown) => unknown>()
registerProjectOwnerExecutionIpcHandlers({ handle: (channel, handler) => { ipcHandlers.set(channel, handler) } })
registerProjectOwnerGoalIpcHandlers({ handle: (channel, handler) => { ipcHandlers.set(channel, handler) } })
interface Scenario { exactLineLayout?: boolean; pagedSnapshot?: 'read' | 'unread'; externalSourceBlocked?: boolean; sourceFactsOnly?: boolean; citeValidationId?: boolean; truncatedQualityDecision?: boolean; boundFeedbackFault?: 'once' | 'always' | 'late'; boundedText?: boolean; stagedBrowser?: boolean; hostBoundDecisions?: boolean | 'numbered'; incompleteQualityCriteria?: true | 'unknown_field'; useSharedReview?: boolean; singleTextGoal?: boolean; invalidEvidenceReference?: boolean; budgetGoalOnly?: boolean; rosterScenario?: 'final_gate' | 'auto_rework' | 'timing_rework' | 'deadline_rework'; documentRetry?: boolean | 'conflict' | 'provider_stop'; unverifiedReviewerStop?: boolean; counterSupplement?: boolean | 'keyboard'; exactInsertion?: boolean; verificationHandoff?: boolean; developmentRevision?: boolean; acceptWithFindings?: boolean; invalidQualityBinding?: boolean; ordinaryFeedback?: boolean; feedbackOutOfScope?: boolean; answerBlockedQuestion?: boolean; escalate?: boolean; blockedContinuation?: boolean; fencedReview?: boolean; missingReviewQuote?: 'verbatim' | 'paraphrase'; invalidReviewQuote?: boolean; rejectReworkReview?: boolean; queueOnly?: boolean; extraQualityCriteria?: boolean; omitQualityKind?: boolean; invalidQualityQuote?: boolean; indentedQualityQuote?: boolean; rework?: boolean | 'repeat' | 'trial'; trialDifferentOutcome?: boolean; evidenceGap?: boolean; ownerDefect?: boolean; dependent?: boolean; transitiveText?: boolean; hold?: boolean; maxRework?: number; legacy?: boolean; development?: boolean; nestedCode?: boolean; mixedDelivery?: boolean; separateRoles?: boolean; forkedCode?: boolean; checkInherited?: boolean; browserValidation?: boolean; browserWithoutHtml?: boolean; validationFails?: boolean; durableStartIntent?: boolean; emptyReview?: boolean; localConfigurationError?: string; localConfigurationRuntimeResult?: boolean; localConfigurationNonZeroUsage?: boolean }
const sourceFactsCriterion = '只使用以上事实，不写名额或收费'
const rosterCriterion = '候补示例与人数一致'
const boundedTextCriterion = '控制在 120 字内'
const threeLineCriterion = '三行结构正确且保留原事实'
const readingNotice = '松塔读书会\n12月20日14:00，青竹厅\n限12人，回复姓名报名。'
const borrowerNotice = '请于周六 16:30 前将器材归还到北门服务台。请逐项核对编号，缺件请联系值班员。'
const noticeWithReport = '```text\n' + borrowerNotice + '\n```\n\n## 核对记录\n' + '已核对编号、时间、地点和联系流程。'.repeat(12)
interface Trace { role: string; taskId: string; round: number; prompt: string }
const scenarios = new Map<string, Scenario>(), traces = new Map<string, Trace[]>()
const pendingBoundRevisionReplies = new Map<string, () => void>()
const rotationConflict = [
  '每桌留原组 2 人当桌主。',
  '| 原桌位 | 第二轮去向 |',
  '|---|---|',
  '| 1 桌 A/B | 2 桌 |',
  '| 1 桌 C/D | 2 桌 |',
  '| 2 桌 A/B | 1 桌 |',
  '| 2 桌 C/D | 1 桌 |',
].join('\n')
const counterCriteria = ['打开文件后初值显示0', '点击加一后为1，再点重置后为0']
const counterKeyboardCriteria = ['鼠标点击两次加重置显示 0→1→2→0', 'Tab 与 Enter 走同样序列并保留浏览器回执']
const oldKeyboardOutput = '鼠标：0 → 1 → 2 → 0；Enter：0 → 1 → 2 → 0'
const newKeyboardOutput = oldKeyboardOutput + '；Tab 焦点：#increment（1 次 Tab） → #increment（0 次 Tab） → #reset（1 次 Tab）'
const counterSource = '<!doctype html><span id="count">0</span><button id="increment">加一</button><button id="reset">重置</button>'
const largeSnapshotPadding = '// 快照填充 ' + 'x'.repeat(840_000) + '\n'
const pending = new Map<string, { finish: () => void; executionId: string }>()
beforeAll(async () => {
  await store.initProjectDb()
  registry.setHeadlessAgentRunner(async (input, callbacks) => {
    callbacks.onRuntimeStarted?.()
    const execution = store.getAgentExecutionBySessionId(input.sessionId)!, scenario = scenarios.get(execution.projectId)!
    const log = traces.get(execution.projectId)!
    if (scenario.localConfigurationError) {
      if (scenario.localConfigurationRuntimeResult) {
        const inputTokens = scenario.localConfigurationNonZeroUsage ? 1 : 0
        callbacks.onComplete([], { runtimeResult: { type: 'result', subtype: 'error_during_execution', session_id: execution.sessionId, result: '', finish_reason: 'error', errors: [scenario.localConfigurationError], usage: { input_tokens: inputTokens, output_tokens: 0 }, owner_planning_usage: { inputTokens: scenario.localConfigurationNonZeroUsage ? 1 : null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null } } })
        return
      }
      throw new Error(scenario.localConfigurationError)
    }
    if (execution.ownerCommandId) {
      const command = store.getProjectDb().prepare('SELECT role,rework_ordinal FROM project_owner_execution_commands WHERE id=?').get(execution.ownerCommandId) as { role: string; rework_ordinal: number }
      const runtime = await import('./project-owner-employee-runtime')
      const frozen = runtime.readOwnerCommandFrozenSource(execution.ownerCommandId)
      const development = runtime.ownerTaskDeliveryKind(frozen.source, frozen.taskId) === 'development'
      log.push({ role: command.role, taskId: execution.entityId, round: command.rework_ordinal, prompt: input.userMessage })
      const workspace = workspaces.getAgentWorkspace(store.getTask(execution.entityId)!.workspaceId!)!
      if (development && command.role === 'executor' && command.rework_ordinal > 0) expect(readFileSync(join(workspaces.getAgentWorkspaceCwd(workspace,input.sessionId),'src/solution.cjs'),'utf8')).toContain('answer: 42')
      const solutionPath = scenario.developmentRevision ? 'src/solution.js' : 'src/solution.cjs'
      if (scenario.checkInherited && development && command.role === 'executor' && log.filter(item => item.role === 'executor').length > 1) expect(readFileSync(join(workspaces.getAgentWorkspaceCwd(workspace,input.sessionId),solutionPath),'utf8')).toContain('answer: 42')
      if (scenario.forkedCode && command.role === 'executor') {
        const cwd = workspaces.getAgentWorkspaceCwd(workspace, input.sessionId), title = store.getTask(execution.entityId)!.title
        if (title === '分支甲') writeFileSync(join(cwd, 'src/branch-a.cjs'), '甲成果\n')
        if (title === '分支乙') writeFileSync(join(cwd, 'src/branch-b.cjs'), '乙成果\n')
        if (title === '合并实现') {
          expect(readFileSync(join(cwd, 'src/branch-a.cjs'), 'utf8')).toBe('甲成果\n')
          expect(readFileSync(join(cwd, 'src/branch-b.cjs'), 'utf8')).toBe('乙成果\n')
        }
      }
      if (scenario.stagedBrowser && command.role === 'executor') {
        const task = store.getTask(execution.entityId)!
        const cwd = workspaces.getAgentWorkspaceCwd(workspace, input.sessionId)
        if (task.title === '创建页面结构与样式') {
          writeFileSync(join(cwd, 'src/index.html'), '<link rel="stylesheet" href="styles.css"><button id="increment">加一</button><script src="counter.js"></script>')
          writeFileSync(join(cwd, 'src/styles.css'), 'button:focus-visible { outline: 2px solid; }')
        } else if (task.title.includes('counter.js')) {
          expect(readFileSync(join(cwd, 'src/index.html'), 'utf8')).toContain('styles.css')
          writeFileSync(join(cwd, 'src/counter.js'), 'document.querySelector("#increment").addEventListener("click", () => {})')
        } else {
          expect(readFileSync(join(cwd, 'src/styles.css'), 'utf8')).toContain('focus-visible')
          expect(readFileSync(join(cwd, 'src/counter.js'), 'utf8')).toContain('addEventListener')
        }
      }
      if (scenario.documentRetry && command.role === 'executor') writeFileSync(join(workspaces.getAgentWorkspaceCwd(workspace, input.sessionId), 'src/handbook.md'), '# 执行手册\n主持人负责签到，志愿者负责换桌。\n' + (scenario.documentRetry === 'conflict' ? rotationConflict : ''))
      if (development && !scenario.stagedBrowser && !scenario.documentRetry && !scenario.counterSupplement && command.role === 'executor' && !(scenario.developmentRevision && input.userMessage.includes('<untrusted-prior-delivery>'))) writeFileSync(join(workspaces.getAgentWorkspaceCwd(workspace, input.sessionId), solutionPath), `module.exports = { answer: ${scenario.validationFails ? 0 : 42} }\n`)
      if (scenario.pagedSnapshot && command.role === 'executor') {
        writeFileSync(join(workspaces.getAgentWorkspaceCwd(workspace, input.sessionId), solutionPath),
          largeSnapshotPadding + 'module.exports = { answer: 42 }\n')
      }
      if (scenario.browserValidation && command.role === 'executor') {
        const path = join(workspaces.getAgentWorkspaceCwd(workspace, input.sessionId), 'src/index.html')
        if (scenario.developmentRevision && input.userMessage.includes('<untrusted-prior-delivery>')) {
          expect(frozen.source.tasks.find(task => task.taskId === frozen.taskId)?.developmentScope?.allowedPaths).toEqual(['src/index.html'])
          const delivered = readFileSync(path, 'utf8')
          expect(delivered).toContain('<h1>已交付页面</h1>')
          writeFileSync(path, delivered.replace('<body>', '<body data-revised="true">'))
        } else if (scenario.counterSupplement === 'keyboard') {
          writeFileSync(path, counterSource + '<link rel="stylesheet" href="styles.css"><script src="counter.js"></script>')
          writeFileSync(join(path, '..', 'styles.css'), 'button:focus-visible { outline: 2px solid; }')
          writeFileSync(join(path, '..', 'counter.js'), 'increment.onclick=()=>count.textContent=Number(count.textContent)+1;reset.onclick=()=>count.textContent=0')
        } else writeFileSync(path, scenario.counterSupplement ? counterSource : '<!doctype html><html><body><h1>已交付页面</h1></body></html>')
      }
      const transport = Object.assign(async () => new Response(JSON.stringify({ choices: [], usage: { prompt_tokens: 2, completion_tokens: 3 } }), { headers: { 'content-type': 'application/json' } }), { preconnect: () => {} }) as typeof globalThis.fetch
      const fetch = boundary.createControlledProviderFetch(input.sessionId, () => ({ runtime: 'ai-sdk', cwd: workspaces.getAgentWorkspaceCwd(workspace, input.sessionId), modelId: input.modelId!, permissionMode: 'safe' }), transport)
      await fetch('https://example.invalid/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model: input.modelId, max_tokens: 100, messages: [{ role: 'user', content: input.userMessage }] }) })
      if (scenario.documentRetry === 'provider_stop' && command.role === 'reviewer' && log.filter(item => item.role === 'reviewer').length === 1) {
        const noUsage = Object.assign(async () => new Response(JSON.stringify({ error: 'generation failed' }), {
          status: 500, headers: { 'content-type': 'application/json' },
        }), { preconnect: () => {} }) as typeof globalThis.fetch
        const retryFetch = boundary.createControlledProviderFetch(input.sessionId, () => ({ runtime: 'ai-sdk', cwd: workspaces.getAgentWorkspaceCwd(workspace, input.sessionId), modelId: input.modelId!, permissionMode: 'safe' }), noUsage)
        await retryFetch('https://example.invalid/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model: input.modelId, max_tokens: 101, messages: [{ role: 'user', content: input.userMessage }] }) })
        const runtimeResult = { type: 'result' as const, subtype: 'error_during_execution', session_id: input.sessionId,
          finish_reason: 'error', result: '', usage: { input_tokens: 0, output_tokens: 0 },
          errors: [scenario.unverifiedReviewerStop ? 'Reviewer补正未完成：Error: fetch failed'
            : 'Reviewer补正未完成：AbortError: AI SDK 模型流空闲超时 (no model activity for 120000ms): stream ended without data'] }
        const { appendSDKMessages } = await import('./agent-session-manager')
        appendSDKMessages(input.sessionId, [runtimeResult])
        callbacks.onComplete([], { runtimeResult })
        return
      }

      if (scenario.developmentRevision && command.role === 'executor' && input.userMessage.includes('<untrusted-prior-delivery>')) {
        const { isOwnerWorkspaceFileActionCandidate } = await import('./project-owner-execution-gates')
        expect(isOwnerWorkspaceFileActionCandidate(input.sessionId, 'Edit', { file_path: solutionPath })).toBe(false)
        expect(isOwnerWorkspaceFileActionCandidate(input.sessionId, 'Edit', { file_path: 'src/index.html' })).toBe(true)
      }
      if (scenario.nestedCode && command.role === 'executor') {
        const cwd = workspaces.getAgentWorkspaceCwd(workspace, input.sessionId)
        const { bindTestToolContext } = await import('./testing/bound-tool-context')
        const { executeWriteTool } = await import('./agent-runtime/tool-impls/write-tool')
        const result = await executeWriteTool({ file_path: 'diary/index.html', content: '<!doctype html><html><body>日记</body></html>' }, bindTestToolContext({ cwd, sessionId: input.sessionId, ownerWorkspaceWrite: true }))
        expect(result.isError).not.toBe(true)
        expect(readFileSync(join(cwd, 'diary/index.html'), 'utf8')).toContain('日记')
      }
      if (scenario.mixedDelivery) {
        const gates = await import('./project-owner-execution-gates')
        const names = gates.getOwnerExecutionToolNames(input.sessionId)
        const fileAccess = development && command.role === 'executor'
        expect(names?.has('Read')).toBe(fileAccess)
        expect(names?.has('Write')).toBe(fileAccess)
        expect(names?.has('Edit')).toBe(fileAccess)
        if (development && command.role === 'reviewer') {
          expect(() => gates.assertToolAllowedForSessionPurpose(input.sessionId, 'Read', { file_path: 'src/solution.cjs' })).toThrow('冻结的成果和验证回执')
          expect(() => gates.assertToolAllowedForSessionPurpose(input.sessionId, 'Edit', { file_path: 'src/solution.cjs' })).toThrow('冻结的成果和验证回执')
        }
      }
      const simulatedTrialPass = scenario.rework === 'trial' && execution.prompt.includes('<owner-preflight-trial>')
      let content = simulatedTrialPass || !scenario.rework || (command.rework_ordinal > 0 && scenario.rework === true) ? '目标范围：面向已访谈的现有用户，建议有据可查。' : '目标范围：面向用户，尚未说明受众依据。'
      const publicSourceStep = scenario.externalSourceBlocked && store.getTask(execution.entityId)?.title.includes('公众号竞品分析')
      if (publicSourceStep) content = '原文样本甲：目标读者注重工具可靠性。'
      if (scenario.rosterScenario === 'deadline_rework') {
        content += '\n## 14:01 后处理规则\n丁 13:58 到场，14:01 完成确认。14:00 名单为甲、丙两人。'
        content += command.rework_ordinal
          ? '\n丁未在截止前完成确认，不能正式补位，仅保留候补确认记录。'
          : '\n确认完成后，丁于完成时点正式补位，名单更新为甲、丙、丁。'
      } else if (scenario.rosterScenario === 'timing_rework') {
        content += '\n## 迟到与候补情境走查\n2. 14:05：联系候补 1 号，用时 2 分钟确认入场。'
        content += `\n3. ${command.rework_ordinal ? '14:07' : '14:06'}：名单已满（原到场 10 + 迟到者 1 + 候补 1）。`
      } else if (scenario.rosterScenario) content += `\n## 迟到与候补情境走查\n已报名者「甲」14:06 到场。截至 14:05 到场 11 人，缺席 1 人（「${command.rework_ordinal ? '甲' : '乙'}」未到场）。`
      if (scenario.sourceFactsOnly && command.role === 'executor') {
        content = command.rework_ordinal ? '读书活动定于12月3日18:30举行。' : '读书活动定于12月3日（星期四）18:30举行。'
      }
      if (scenario.exactLineLayout && command.role === 'executor') content = command.rework_ordinal ? readingNotice : readingNotice + '\n\n🟢'
      if (scenario.boundedText && command.role === 'executor') content = command.rework_ordinal === 0 ? noticeWithReport : borrowerNotice
      if (scenario.exactInsertion && command.role === 'executor') content = '# 活动信息\n' + content
      if (scenario.exactInsertion && command.role === 'executor' && input.userMessage.includes('<untrusted-prior-delivery>')) {
        const block = input.userMessage.split('<untrusted-prior-delivery>')[1]!.split('</untrusted-prior-delivery>')[0]!
        const original = (JSON.parse(block) as { content: string }).content
        content = command.rework_ordinal === 0
          ? original.replace('建议', '手册') + '\n签到桌 13:45 开放'
          : JSON.stringify({ insertAfter: '# 活动信息' })
      }
      if (scenario.singleTextGoal && command.role === 'executor' && input.userMessage.includes('任务：整理最终建议')) {
        content += '\n名额有限。'
      }
      if (scenario.invalidReviewQuote) content = '目标范围：面向"已访谈"的现有用户，建议有据可查。'
      if (command.role === 'reviewer') {
        if (development) {
          const artifact = (await import('./project-owner-development-artifact')).ownerDevelopmentArtifactFromPrompt(input.userMessage)!
          if (scenario.pagedSnapshot) {
            expect(artifact.snapshotBodySha256).toMatch(/^[a-f0-9]{64}$/)
            expect(input.userMessage).not.toContain(largeSnapshotPadding.slice(0, 5000))
            const { getOwnerExecutionToolNames } = await import('./project-owner-execution-gates')
            const { ownerSnapshotTool } = await import('./agent-runtime/tool-impls/owner-snapshot-tool')
            const { bindTestToolContext } = await import('./testing/bound-tool-context')
            expect(getOwnerExecutionToolNames(input.sessionId)?.has('ReadOwnerSnapshot')).toBe(true)
            expect(getOwnerExecutionToolNames(input.sessionId)?.has('Read')).toBe(false)
            const ctx = bindTestToolContext({ cwd: workspaces.getAgentWorkspaceCwd(workspace, input.sessionId), sessionId: input.sessionId })
            const search = await ownerSnapshotTool.execute({ fileId: 'F1', query: 'module.exports' }, ctx)
            expect(search.isError).not.toBe(true)
            expect(JSON.parse(search.content).matches).toEqual([{ fileId: 'F1', side: 'after', line: 2, column: 1 }])
            let toolEvidence = search.content
            if (scenario.pagedSnapshot === 'read') {
              const page = await ownerSnapshotTool.execute({ fileId: 'F1', line: 2 }, ctx)
              expect(page.isError).not.toBe(true)
              expect(JSON.parse(page.content).text).toBe('module.exports = { answer: 42 }\n')
              expect(JSON.parse(page.content).snapshotHash).toBe(artifact.contentHash)
              toolEvidence = page.content
            }
            await fetch('https://example.invalid/v1/chat/completions', { method: 'POST', body: JSON.stringify({
              model: input.modelId, max_tokens: 100, messages: [{ role: 'user', content: input.userMessage },
                { role: 'tool', tool_call_id: 'snapshot-read', content: toolEvidence }],
            }) })
          }
          if (scenario.stagedBrowser) {
            const criteriaLine = input.userMessage.split('\n').find(line => line.startsWith('冻结验收标准（原序）：'))!
            const criteria = JSON.parse(criteriaLine.slice('冻结验收标准（原序）：'.length)) as string[]
            const passed = artifact.validationEvidence?.length === 1 && artifact.validationEvidence[0]!.status === 'passed'
            const files = JSON.parse(artifact.content).files as OwnerDevelopmentSnapshotContent[]
            const file = files.find(entry => entry.newContent)?.newContent
            content = JSON.stringify({ schemaVersion: 3, artifactHash: artifact.contentHash, verdict: passed ? 'approved' : 'blocked',
              summary: passed ? '冻结文件与对应验证已核对' : '冻结验证未通过',
              blockerReason: passed ? null : '缺少验证', findings: [],
              criteria: criteria.map(criterion => ({ criterion, status: passed ? 'met' : 'not_verified',
                evidence: '检查实际文件和验证输出', quote: passed ? file : null })),
            })
          } else if (scenario.documentRetry) {
            const verified = artifact.validationEvidence?.[0]?.command === 'document:markdown'
            if (verified) expect(input.userMessage).toContain('发现正文与表格的安排矛盾')
            content = JSON.stringify({ schemaVersion: 3, artifactHash: artifact.contentHash,
              verdict: verified ? 'approved' : 'blocked', summary: verified ? '内容在冻结标准内符合要求' : '误用了网页验证',
              blockerReason: verified ? null : '缺少适用于文档的文件验证', findings: [],
              criteria: [{ criterion: '包含分工', status: verified ? 'met' : 'not_verified', evidence: '原文有主持人与志愿者分工', quote: '主持人负责签到，志愿者负责换桌。' }],
            })
          } else if (scenario.counterSupplement === 'keyboard') content = JSON.stringify({
            schemaVersion: 3, artifactHash: artifact.contentHash, verdict: 'blocked', summary: '鼠标通过，缺少 Tab 焦点回执',
            blockerReason: '无法从旧回执确认 Tab 焦点', findings: [],
            criteria: [{ criterion: counterKeyboardCriteria[0], status: 'met', evidence: '实际鼠标序列', quote: '鼠标：0 → 1 → 2 → 0' },
              { criterion: counterKeyboardCriteria[1], status: 'not_verified', evidence: '缺少 Tab 焦点顺序', quote: null }],
          })
          else if (scenario.counterSupplement) content = JSON.stringify({
            schemaVersion: 3, artifactHash: artifact.contentHash, verdict: 'blocked', summary: '交互未验证', blockerReason: '只有页面加载验证', findings: [],
            criteria: [{ criterion: counterCriteria[0], status: 'met', evidence: '源码与加载证据', quote: '<span id="count">0</span>' },
              { criterion: counterCriteria[1], status: 'not_verified', evidence: '缺少运行证据', quote: null }],
          })
          else content = JSON.stringify({ schemaVersion: 3, artifactHash: artifact.contentHash, verdict: scenario.evidenceGap ? 'blocked' : 'approved', summary: scenario.evidenceGap ? '缺少运行验证。' : '代码快照及成功验证符合范围。', criteria: [{ criterion: '代码输出固定42', status: scenario.evidenceGap ? 'not_verified' : 'met', evidence: scenario.evidenceGap ? '缺少运行验证' : '冻结快照包含实现，白名单验证成功', quote: scenario.evidenceGap ? '仅通过页面加载检查，未执行交互验证' : scenario.validationFails ? 'answer: 0' : scenario.citeValidationId ? `"validationId":${JSON.stringify(artifact.validationEvidence?.[0]?.validationId)}` : 'answer: 42' }], findings: [], blockerReason: scenario.evidenceGap ? '缺少运行验证' : null })
        } else {
          const artifact = (await import('./project-owner-text-delivery')).assertOwnerReviewerTextDelivery(execution.ownerCommandId)!
          const change = scenario.rework === 'trial' ? artifact.content.includes('尚未说明受众依据')
            : scenario.rework && !scenario.ownerDefect && (command.rework_ordinal === 0 || scenario.rework === 'repeat')
          content = JSON.stringify({ schemaVersion: 2, artifactHash: artifact.contentSha256, verdict: change ? 'changes_requested' : 'approved', summary: change ? '缺少受众依据' : '范围清楚', criteria: [{ criterion: scenario.exactLineLayout ? threeLineCriterion : scenario.boundedText ? boundedTextCriterion : scenario.sourceFactsOnly ? sourceFactsCriterion : scenario.rosterScenario && scenario.rosterScenario !== 'final_gate' ? rosterCriterion : publicSourceStep ? '核对公众号文章原文' : '明确目标范围与受众依据', status: change ? 'not_met' : 'met', evidence: change ? '未说明受众依据' : '有明确范围', quote: change ? null : scenario.boundedText ? borrowerNotice : artifact.content }], findings: change ? [{ severity: 'high', description: '未说明受众依据', requestedChange: '补充依据与适用范围' }] : [], blockerReason: null })
        }
      }
      if (scenario.missingReviewQuote && command.role === 'reviewer') {
        const receipt = JSON.parse(content) as { criteria: Array<{ quote?: string; evidence: string }> }
        for (const criterion of receipt.criteria) {
          if (scenario.missingReviewQuote === 'verbatim' && criterion.quote) criterion.evidence = criterion.quote
          delete criterion.quote
        }
        content = JSON.stringify(receipt)
      }
      if ((scenario.invalidReviewQuote || scenario.rejectReworkReview && command.rework_ordinal === 1) && command.role === 'reviewer') {
        const receipt = JSON.parse(content) as { criteria: Array<{ quote: string }> }
        receipt.criteria[0]!.quote = '不存在的原文'
        content = JSON.stringify(receipt)
      }
      if (scenario.hostBoundDecisions && command.role === 'reviewer') {
        const parsed = JSON.parse(content) as { artifactHash?: string; criteria: unknown[] }
        if (scenario.hostBoundDecisions === 'numbered') {
          parsed.criteria = [{ criterionId: 'C1', status: 'met', evidence: '独立核对原件', evidenceId: development ? 'V1' : 'T1' }]
          if (scenario.incompleteQualityCriteria) parsed.criteria.push({ criterionId: 'C2', status: 'met', evidence: '核对内容依据', evidenceId: 'T1' })

        }
        delete parsed.artifactHash
        content = JSON.stringify(parsed)
        expect(input.userMessage).toContain('主进程已绑定成果版本')
        const { awaitOwnerExecutionRequestsSettled } = await import('./project-owner-execution-request-exit')
        const { ownerReviewerProtocolCorrection } = await import('./project-owner-reviewer-protocol-repair')
        await awaitOwnerExecutionRequestsSettled(input.sessionId)
        const correction = ownerReviewerProtocolCorrection(input.sessionId, content)
        expect(correction).toBeNull()
        expect(ownerReviewerProtocolCorrection(input.sessionId, JSON.stringify({ ...parsed, artifactHash: 'e'.repeat(64) }))).toContain('准确成果版本')
      }
      if (scenario.fencedReview && command.role === 'reviewer') content = '```json\n' + content + '\n```'
      callbacks.onComplete(scenario.emptyReview && command.role === 'reviewer' ? [] : [{ id: randomUUID(), role: 'assistant', content, createdAt: Date.now() }])
      return
    }
    const current = source.resolveOwnerPlanningSession(input.sessionId)!, conversation = current.context.conversation!
    claimOwnerPlanningProviderRequest(input.sessionId, JSON.stringify({ model: current.binding.modelId, stream: true, max_tokens: current.link.maxOutputTokens, response_format: { type: 'json_object' }, messages: [{ role: 'system', content: current.request.systemPrompt }, { role: 'user', content: current.request.userPrompt }] }), new URL('https://example.invalid/v1/chat/completions'))
    if (current.link.purpose === 'owner_execution_assignment') {
      const context = current.assignmentContext!
      const reviewers = context.candidates.filter(item => item.id !== context.candidates[0]?.id)
      const reviewer = reviewers.find(item => ['reviewer', 'delivery-verifier'].includes(item.roleTemplateId ?? '')) ?? reviewers[0]
      if (!reviewer) throw new Error('反馈续做场景缺少独立评审候选')
      const assignments = [...new Set(context.steps.map(step => step.roleKey))].map(roleKey => ({
        roleKey,
        employeeId: context.candidates.find(item => item.id !== reviewer.id && (item.roleTemplateId === roleKey || item.roleTemplateId === undefined))!.id,
        reason: '符合当前岗位能力与项目范围',
      }))
      const response = { schemaVersion: 1, contextFingerprint: context.contextFingerprint, selectedStepKeys: context.steps.map(step => step.key), scopeReason: '按已确认目标继续修订成果', workspaceId: context.workspaces[0]!.id, workspaceReason: '沿用本项目授权资料空间', executionKind: scenario.developmentRevision ? 'development' : 'controlled', executionKindReason: '沿用原交付方式', ...(scenario.developmentRevision ? { developmentScope: { targetPaths: ['src/index.html', 'src/solution.js'], allowedPaths: ['src/index.html', 'src/solution.js'], verificationCommands: ['browser:html.loads'], reason: '把原范围误写为本次修改范围' } } : {}), assignments, reviewerEmployeeId: reviewer.id, reviewerReason: '独立检查修订后的成果' }
      log.push({ role: 'owner_arrangement', taskId: execution.entityId, round: 0, prompt: current.request.userPrompt })
      callbacks.onComplete([], { runtimeResult: { type: 'result', subtype: 'success', session_id: execution.sessionId, finish_reason: 'stop', result: JSON.stringify(response), owner_planning_usage: { inputTokens: 10, outputTokens: 20, cacheReadTokens: null, cacheWriteTokens: null }, usage: { input_tokens: 10, output_tokens: 20 } } })
      return
    }
    const delivery = conversation.deliveryReview
    const catalog = scenario.ordinaryFeedback ? conversation.deliveredArtifacts : undefined
    const catalogItem = catalog?.items[0]
    const ordinaryFeedback = catalog?.version === 2 && catalogItem?.acceptanceCriteria ? { ...catalogItem, messageId: catalog.messageId, acceptanceCriteria: catalogItem.acceptanceCriteria } : undefined
    if (conversation.deliveryFeedback || ordinaryFeedback || ((scenario.counterSupplement || scenario.escalate || scenario.blockedContinuation || scenario.rejectReworkReview) && !conversation.executionObservation)) {
      const feedback = conversation.deliveryFeedback ?? ordinaryFeedback
      const retry = current.link.requestId.startsWith('owner-bound-revision-retry:')
      const omitAssessment = scenario.boundFeedbackFault === 'always' || Boolean(scenario.boundFeedbackFault && !retry)
      const roleKey = current.context.sources.roles[0]!.key
      const response = { schemaVersion: 1, kind: 'plan_proposal', binding: { projectId: execution.projectId, goalVersion: current.context.goal.goal.goalVersion, contextFingerprint: current.context.fingerprint }, proposal: {
        summary: '在原交付基础上补充用户指定的目标用户分析，并保留原有结论依据', assumptions: [], risks: [],
        steps: [{ key: 'revise-delivery', title: '按反馈修订定位建议', outcome: '交付补充目标用户分析的新版建议', acceptanceCriteria: feedback?.acceptanceCriteria ?? ['明确目标范围与受众依据'], dependencies: scenario.exactInsertion && scenario.transitiveText ? ['brief', 'delivery'] : [], roleKey, deliveryKind: scenario.developmentRevision ? 'development' : 'text' }],
        ...(feedback && !omitAssessment ? { deliveryFeedbackAssessment: { ...(conversation.deliveryFeedbackBindingVersion === 1 ? {} : { messageId: feedback.messageId, artifactHash: feedback.artifactHash, ...(feedback.stepKey ? { stepKey: feedback.stepKey } : {}) }), summary: '本次修改针对已验收成果的目标用户分析补充', changes: feedback.acceptanceCriteria.map(criterion => ({ criterion, disposition: 'addressed', proposedChange: '在新版中补充对应分析并保留可核对依据' })), authorizationImpact: scenario.feedbackOutOfScope || scenario.developmentRevision ? 'additional_confirmation' : 'within_confirmed_boundary', authorizationRationale: scenario.developmentRevision ? '允许修改路径收窄为 src/index.html' : scenario.feedbackOutOfScope ? '需要新增资料范围' : '修改仍在原目标和交付边界内；旧执行许可不会沿用' } } : {}),
      } }
      log.push({ role: 'owner_feedback', taskId: current.context.conversation?.tasks[0]?.id ?? '', round: 0, prompt: current.request.userPrompt })
      if (retry && scenario.boundFeedbackFault === 'late') {
        await new Promise<void>(resolve => pendingBoundRevisionReplies.set(execution.projectId, resolve))
        pendingBoundRevisionReplies.delete(execution.projectId)
      }
      callbacks.onComplete([], { runtimeResult: { type: 'result', subtype: 'success', session_id: execution.sessionId, finish_reason: 'stop', ...(scenario.boundFeedbackFault ? { total_cost_usd: 0.00001 } : {}), result: JSON.stringify(response), owner_planning_usage: { inputTokens: 10, outputTokens: 20, cacheReadTokens: null, cacheWriteTokens: null }, usage: { input_tokens: 10, output_tokens: 20 } } })
      return
    }
    if (scenario.answerBlockedQuestion && !conversation.executionObservation) {
      const response = { schemaVersion: 1, kind: 'conversation_reply', binding: { projectId: execution.projectId, goalVersion: current.context.goal.goal.goalVersion, contextFingerprint: current.context.fingerprint }, messageId: conversation.throughMessageId, message: '原质量决定仍被阻断，请先核对返工额度。' }
      callbacks.onComplete([], { runtimeResult: { type: 'result', subtype: 'success', session_id: execution.sessionId, finish_reason: 'stop', result: JSON.stringify(response), owner_planning_usage: { inputTokens: 10, outputTokens: 20, cacheReadTokens: null, cacheWriteTokens: null }, usage: { input_tokens: 10, output_tokens: 20 } } })
      return
    }
    const observed = conversation.executionObservation!
    const artifactHash = delivery?.developmentArtifact?.contentHash ?? delivery?.artifact?.contentSha256
    const artifactContent = delivery?.developmentArtifact?.content ?? delivery?.artifact?.content
    const artifactRound = delivery?.developmentArtifact?.reworkOrdinal ?? delivery?.artifact?.reworkOrdinal ?? 0
    log.push({ role: delivery?.qualityDecisionVersion ? 'owner_quality' : 'owner_analysis', taskId: observed.businessTaskId, round: artifactRound, prompt: current.request.userPrompt })
    if (scenario.truncatedQualityDecision && delivery?.qualityDecisionVersion === 1 && log.filter(item => item.role === 'owner_quality').length === 1) {
      callbacks.onComplete([], { runtimeResult: {
        type: 'result', subtype: 'error_during_execution', session_id: execution.sessionId,
        finish_reason: 'length', result: '{"kind":"quality_decision","decision":',
        usage: { input_tokens: 10, output_tokens: current.link.maxOutputTokens },
      } })
      return
    }
    const responseBinding = { projectId: scenario.invalidQualityBinding ? 'incorrect-project-id' : execution.projectId, goalVersion: current.context.goal.goal.goalVersion, contextFingerprint: current.context.fingerprint }
    const defect = scenario.rework === 'trial' ? Boolean(artifactContent?.includes('尚未说明受众依据'))
      : Boolean(scenario.rework && (artifactRound === 0 || scenario.rework === 'repeat'))
    const qualityQuote = scenario.invalidQualityQuote ? "var bestKey = 'best-score-2048';"
      : scenario.indentedQualityQuote ? '    answer: 42' : delivery?.developmentArtifact ? 'answer: 42' : artifactContent
    const decision = { reviewerCommandId: observed.commandId, artifactHash, verdict: scenario.escalate && !log.some(item => item.role === 'owner_feedback') ? 'escalate' : defect ? 'rework' : 'accept', reason: defect ? '受众依据仍缺，不能只看格式通过' : '已按准确范围标准核对完整成果与独立检查', criteria: [{ criterion: delivery?.developmentArtifact ? '代码输出固定42' : delivery?.review?.criteria[0]?.criterion ?? '明确目标范围与受众依据', status: defect ? 'not_met' : 'met', evidence: defect ? '正文未说明受众依据' : '范围与依据对应', quote: qualityQuote as string | null | undefined }], findings: defect ? [{ severity: 'high', description: '受众依据未交代', requestedChange: '补充受众依据并保留明确范围' }] : [] }
    if ((scenario.boundedText || scenario.counterSupplement || scenario.documentRetry || scenario.stagedBrowser || scenario.citeValidationId) && delivery?.review) {
      const review = delivery.review
      decision.verdict = review.verdict === 'approved' ? 'accept' : 'escalate'
      decision.criteria = review.criteria.map(item => ({ ...item, evidence: item.evidence }))
      if (scenario.documentRetry === 'provider_stop' && scenario.rework) {
        decision.verdict = 'rework'
        decision.criteria[0] = { ...decision.criteria[0]!, status: 'not_met', evidence: '缺少签到交接负责人', quote: null }
        decision.findings = [{ severity: 'high', description: '缺少签到交接负责人', requestedChange: '明确活动结束时谁接手签到资料' }]
      }
    }
    if ((scenario.exactLineLayout || scenario.sourceFactsOnly || (scenario.rosterScenario && scenario.rosterScenario !== 'final_gate')) && delivery?.review) {
      const review = delivery.review
      decision.verdict = review.verdict === 'approved' ? 'accept' : 'rework'
      decision.reason = review.criteria[0]!.evidence
      decision.criteria = review.criteria.map(item => ({ ...item, evidence: item.evidence }))
      decision.findings = [...review.findings]
    }
    if (scenario.acceptWithFindings) decision.findings = [{ severity: 'low', description: '可选的行文调整', requestedChange: '下次可调整标点' }]
    if (scenario.evidenceGap) {
      decision.verdict = 'rework'
      decision.criteria[0] = { criterion: '代码输出固定42', status: 'not_verified', evidence: '缺少运行验证', quote: null }
      decision.findings = [{ severity: 'medium', description: '验证证据不足', requestedChange: '补充运行验证' }]
    }
    if (scenario.extraQualityCriteria && delivery?.qualityDecisionVersion === 1) decision.criteria.push({ criterion: '明确范围', status: 'met', evidence: '额外已满足项目标准', quote: artifactContent })
    const response = delivery?.qualityDecisionVersion === 1 ? { schemaVersion: 1, kind: 'quality_decision', binding: responseBinding, messageId: conversation.throughMessageId, message: '已按完整成果逐项判断，待服务核验决定。', decision } : { schemaVersion: 1, kind: 'conversation_reply', binding: responseBinding, messageId: conversation.throughMessageId, message: '成果已收到，等待独立检查和质量判断。' }
    const { kind: _kind, ...withoutKind } = response
    const wireResponse = scenario.hostBoundDecisions && response.kind === 'quality_decision'
      ? { schemaVersion: response.schemaVersion, kind: response.kind, message: response.message,
        qualityLimits: delivery!.qualityLimits,
        decision: { verdict: decision.verdict, reason: decision.reason, criteria: scenario.useSharedReview ? 'reviewer' : scenario.hostBoundDecisions === 'numbered'
          ? [{ criterionId: 'C1', status: 'met', evidence: '对照原件核对了适用范围', evidenceId: scenario.invalidEvidenceReference ? 'R9' : 'R1' }]
          : decision.criteria, findings: decision.findings } }
      : scenario.omitQualityKind && delivery?.qualityDecisionVersion === 1 ? withoutKind : response
    const malformedDecision = scenario.incompleteQualityCriteria === 'unknown_field' && wireResponse.decision
      ? { ...wireResponse, decision: { ...wireResponse.decision, extraField: '多余字段' } } : wireResponse
    const finish = () => callbacks.onComplete([], { runtimeResult: { type: 'result', subtype: 'success', session_id: execution.sessionId, finish_reason: 'stop', result: JSON.stringify(malformedDecision), ...(scenario.incompleteQualityCriteria ? { total_cost_usd: 0.0003 } : {}), owner_planning_usage: { inputTokens: 10, outputTokens: 20, cacheReadTokens: null, cacheWriteTokens: null }, usage: { input_tokens: 10, output_tokens: 20 } } })
    if (scenario.hold && delivery?.qualityDecisionVersion) pending.set(execution.projectId, { finish, executionId: execution.id })
    else finish()
  })
})
afterAll(() => { employees.stopAgentEmployeeHeartbeat(); store.closeProjectDb(); if (previous === undefined) delete process.env.PROMA_TEST_CONFIG_DIR; else process.env.PROMA_TEST_CONFIG_DIR = previous; rmSync(directory, { recursive: true, force: true }) })
// 每组都重新创建项目和授权。隔离后半组，避免 sql.js 反复导出累计历史造成 I/O 错误。
async function useFreshTestProfile(name: string): Promise<void> {
  store.closeProjectDb()
  process.env.PROMA_TEST_CONFIG_DIR = join(directory, name)
  await store.initProjectDb()
}
async function until(predicate: () => boolean, projectId?: string, maxPolls = 300) {
  for (let i = 0; i < maxPolls; i++) {
    if (predicate()) return
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  const tasks = projectId ? store.listTasks(projectId).filter(item => item.ownerStepLinkId) : []
  const commands = projectId ? store.getProjectDb().prepare('SELECT role,state FROM project_owner_execution_commands WHERE project_id=? ORDER BY created_at').all(projectId) : []
  const actions = projectId ? actionRows(projectId).map(action => ({ taskId: action.taskId, state: action.state, detail: action.detail })) : []
  const schedule = projectId ? scheduler.getOwnerAutonomousScheduleStatus(projectId) : null
  throw new Error(`等待Owner质量管理闭环超时：${JSON.stringify({ tasks: tasks.map(item => ({ id: item.id, status: item.status })), commands, actions, schedule,
    management: projectId ? delegation.getOwnerManagementDelegation(projectId) : null,
    failures: projectId ? store.listAgentExecutionsByProject(projectId).filter(item => item.status === 'failed').map(item => item.error) : [] })}`)
}
async function fixture(scenario: Scenario = {}) {
  const repo = scenario.development ? join(directory, `repo-${randomUUID()}`) : undefined
  if (repo) {
    mkdirSync(join(repo, 'src'), { recursive: true })
    writeFileSync(join(repo, 'src/solution.cjs'), 'module.exports = { answer: -1 }\n')
    writeFileSync(join(repo, 'src/verify.cjs'), "const { answer } = require('./solution.cjs'); if (answer !== 42) process.exit(1)\n")
    if (scenario.browserValidation) writeFileSync(join(repo, 'src/index.html'), '<!doctype html><html><body>初始页面</body></html>')
    for (const args of [['init'], ['config', 'user.name', 'Test'], ['config', 'user.email', 'test@example.invalid'], ['add', '.'], ['commit', '-m', 'baseline']]) execFileSync('git', ['-C', repo, ...args], { stdio: 'ignore' })
  }
  const project = store.createProject({ title: '定位建议质量闭环', description: '' }), workspace = workspaces.createAgentWorkspace(`质量-${randomUUID()}`, repo)
  scenarios.set(project.id, scenario); traces.set(project.id, [])
  ;(await import('./project-workspace-bindings')).bindWorkspaceToProject(project.id, workspace.id)
  const channel = channels.createChannel({ name: 'fake', provider: 'openai', baseUrl: 'https://example.invalid/v1', apiKey: 'fake', enabled: true, models: [{ id: 'deepseek-flash', name: 'fake', enabled: true }] })
  const employee = (name: string, profile: 'general' | 'controlled' | 'development') => employees.createAgentEmployee({ name, role: '定位研究与检查', description: '', executionProfile: profile, permissionMode: profile === 'controlled' ? 'safe' : 'auto', runtime: 'ai-sdk', channelId: channel.id, modelId: 'deepseek-flash', workspaceIds: [workspace.id] })
  const owner = employee('Owner', 'controlled'), executor = employee('已有调研员', scenario.development ? 'development' : 'general'), reviewer = employee('已有独立检查员', scenario.development ? 'development' : 'general')
  const writer = scenario.separateRoles ? employee('文字员工', 'controlled') : undefined
  const objective = scenario.exactLineLayout ? '读书会通知为三行，保留给定名称、时间、地点、人数和报名方法。' : scenario.sourceFactsOnly ? `12月3日18:30举行读书活动。${sourceFactsCriterion}。` : scenario.boundedText ? '只给借用者写一段可复制的归还通知，控制在 120 字内。' : scenario.stagedBrowser ? '交付根目录下相互引用的三个页面文件并在浏览器检查。第一阶段 HTML 引用本地样式。HTML按相对路径加载两个文件，禁止远程依赖。' : scenario.rosterScenario === 'deadline_rework' ? '交付活动手册。候补丁13:58到场，确认耗时3分钟，14:00前完成才能正式补位。写清14:01后的处理。' : scenario.rosterScenario ? '交付社区活动手册，包含迟到与候补同到的示例并核对人数。'
    : scenario.budgetGoalOnly ? '形成定位建议，并写出逐项预算和合计。总预算不超过 240 元。'
    : scenario.singleTextGoal ? '形成定位建议，只交付一份正文。' : '形成定位建议'
  goals.saveProjectOwnerGoalDraft(project.id, 0, { objective, ...(scenario.exactInsertion ? { constraints: ['只使用给定事实。'] } : {}), ...(scenario.extraQualityCriteria ? { acceptanceCriteria: ['明确范围'] } : {}) })
  binding.saveOwnerRuntimeBinding(project.id, 0, { ownerName: 'Owner', carrierId: owner.id, workspaceId: workspace.id, changeReason: '测试' })
  const context = plans.getProjectOwnerPlanningContext(project.id), roleKey = context.sources.roles[0]!.key
  const textRoleKey = scenario.separateRoles ? context.sources.roles[1]!.key : roleKey
  const criterion = scenario.exactLineLayout ? threeLineCriterion : scenario.sourceFactsOnly ? sourceFactsCriterion : scenario.boundedText ? boundedTextCriterion : scenario.documentRetry ? '包含分工' : scenario.development ? '代码输出固定42'
    : scenario.rosterScenario && scenario.rosterScenario !== 'final_gate' ? rosterCriterion : '明确目标范围与受众依据'
  const steps = scenario.stagedBrowser
    ? [{ key: 'view', title: '创建页面结构与样式', outcome: '交付 src/index.html 与 src/styles.css', acceptanceCriteria: ['页面有按钮并引用本地样式', '样式渲染正常', '无任何远程依赖，样式生效', '交付 src/index.html、src/styles.css、src/counter.js', '本阶段源码只允许加载本地样式'], dependencies: [] as string[], roleKey, deliveryKind: 'development' as const }, { key: 'logic', title: '写入 src/counter.js', outcome: '计数按钮脚本', acceptanceCriteria: ['脚本绑定按钮事件', '点击 increment 计数递增、reset 归零', '脚本通过相对路径正确加载无报错'], dependencies: ['view'], roleKey, deliveryKind: 'development' as const }, { key: 'final', title: '集成与浏览器验证', outcome: '浏览器回执和完整原件', acceptanceCriteria: ['浏览器真实加载三文件'], dependencies: ['logic'], roleKey, deliveryKind: 'development' as const }]
    : scenario.forkedCode && scenario.mixedDelivery
    ? [{ key: 'brief', title: '形成建议', outcome: '定位材料', acceptanceCriteria: ['明确目标范围与受众依据'], dependencies: [] as string[], roleKey, deliveryKind: 'text' as const }, { key: 'a', title: '分支甲', outcome: '代码甲', acceptanceCriteria: [criterion], dependencies: ['brief'], roleKey, deliveryKind: 'development' as const }, { key: 'b', title: '分支乙', outcome: '代码乙', acceptanceCriteria: [criterion], dependencies: ['brief'], roleKey, deliveryKind: 'development' as const }, { key: 'merge', title: '合并实现', outcome: '完整代码', acceptanceCriteria: [criterion], dependencies: ['a', 'b'], roleKey, deliveryKind: 'development' as const }]
    : scenario.forkedCode
    ? [{ key: 'a', title: '分支甲', outcome: '代码甲', acceptanceCriteria: [criterion], dependencies: [] as string[], roleKey, deliveryKind: 'development' as const }, { key: 'b', title: '分支乙', outcome: '代码乙', acceptanceCriteria: [criterion], dependencies: [] as string[], roleKey, deliveryKind: 'development' as const }, { key: 'merge', title: '合并实现', outcome: '完整代码', acceptanceCriteria: [criterion], dependencies: ['a', 'b'], roleKey, deliveryKind: 'development' as const }]
    : scenario.mixedDelivery
    ? [{ key: 'brief', title: '形成建议', outcome: '定位材料', acceptanceCriteria: ['明确目标范围与受众依据'], dependencies: [] as string[], roleKey: textRoleKey, deliveryKind: 'text' as const }, { key: 'delivery', title: '修复代码', outcome: '代码实现', acceptanceCriteria: ['代码输出固定42'], dependencies: ['brief'], roleKey, deliveryKind: 'development' as const }, ...(scenario.verificationHandoff ? [{ key: 'report', title: '编写交付验证说明', outcome: '按可信回执整理结果', acceptanceCriteria: ['明确目标范围与受众依据'], dependencies: ['delivery'], roleKey: textRoleKey, deliveryKind: 'text' as const }] : [])]
    : [{ key: 'brief', title: scenario.development ? '修复代码' : '形成建议', outcome: scenario.development ? '代码实现' : '定位材料', acceptanceCriteria: scenario.counterSupplement === 'keyboard' ? counterKeyboardCriteria : scenario.counterSupplement ? counterCriteria : [criterion, ...(scenario.incompleteQualityCriteria ? ['结论可以追溯'] : [])], dependencies: [] as string[], roleKey }, ...(scenario.dependent ? [{ key: 'delivery', title: '整理最终建议', outcome: '最终版本', acceptanceCriteria: [criterion], dependencies: ['brief'], roleKey }] : []), ...(scenario.transitiveText ? [{ key: 'final', title: '核对最终手册', outcome: '与原始资料一致的手册', acceptanceCriteria: [criterion], dependencies: ['delivery'], roleKey }] : [])]
  if (scenario.rework === 'trial') steps.push({ key: 'comparable', title: '形成另一份建议', outcome: scenario.trialDifferentOutcome ? '事实核对清单' : '定位材料', acceptanceCriteria: [criterion], dependencies: [], roleKey, deliveryKind: 'text' })
  if (scenario.externalSourceBlocked) steps.unshift({
    key: 'web', title: '公众号竞品分析', outcome: '整理可核验的竞品依据',
    acceptanceCriteria: ['核对公众号文章原文'], dependencies: [], roleKey, deliveryKind: 'text' as const,
  })

  plans.saveProjectOwnerPlanDraft(project.id, 1, 0, { expectedContextFingerprint: context.fingerprint, summary: '计划', assumptions: [], risks: [], steps, ...(scenario.stagedBrowser ? { criteriaTrace: [{
    key: 'three-files', source: 'objective', sourceIndex: 0, sourceText: '交付根目录下相互引用的三个页面文件',
    criticality: 'critical', stepKey: 'view', verification: 'manual_review', assumptions: [],
  }, {
    key: 'first-stage-css', source: 'objective', sourceIndex: 0, sourceText: '第一阶段 HTML 引用本地样式',
    criticality: 'critical', stepKey: 'view', verification: 'manual_review', assumptions: [],
  }, {
    key: 'browser-load', source: 'objective', sourceIndex: 0, sourceText: 'HTML按相对路径加载两个文件，禁止远程依赖',
    criticality: 'critical', stepKey: 'view', verification: 'automated', assumptions: [],
  }] } : {}), changeReason: '建立' }); const confirmedPlan = plans.confirmProjectOwnerPlanDraft(project.id, 1, 1)
  const roleAssignments = [{ roleKey, employeeId: executor.id }, ...(writer ? [{ roleKey: textRoleKey, employeeId: writer.id }] : [])].sort((a, b) => a.roleKey.localeCompare(b.roleKey))
  const subject = { projectId: project.id }, input = { requestId: randomUUID(), expectedPreparationRevision: 0, expectedPolicyRevision: null, expectedGoalRevision: 1, expectedPlanRevision: 2, selectedStepKeys: steps.map(item => item.key), executionKind: scenario.development ? 'development' : 'controlled', ...(!scenario.development ? { textDeliveryVersion: 1 } : { developmentScope: { workspaceId: workspace.id, targetPaths: scenario.stagedBrowser || scenario.counterSupplement === 'keyboard' ? ['src/index.html', 'src/styles.css', 'src/counter.js'] : scenario.documentRetry ? ['src/handbook.md'] : scenario.counterSupplement ? ['src/index.html'] : scenario.nestedCode ? ['src/solution.cjs', 'diary/index.html'] : scenario.browserValidation ? [scenario.developmentRevision ? 'src/solution.js' : 'src/solution.cjs', 'src/index.html'] : ['src/solution.cjs'], allowedPaths: scenario.nestedCode ? ['src', 'diary/index.html'] : ['src'], verificationCommands: scenario.documentRetry === 'provider_stop' ? ['document:markdown'] : scenario.counterSupplement === 'keyboard' ? ['browser:html.loads+counter.mouse-keyboard'] : scenario.stagedBrowser || scenario.documentRetry || scenario.browserValidation || scenario.browserWithoutHtml ? ['browser:html.loads'] : ['node src/verify.cjs'] } }), ...(!scenario.legacy ? { qualityManagementVersion: 1 } : {}), employeeRuntimeVersion: 2, executorEmployeeId: roleAssignments[0]!.employeeId, reviewerEmployeeId: reviewer.id, roleAssignments, workspaceId: workspace.id, knowledgeSourceIds: [], maxCostMicros: 1_000_000, maxRuns: 8, maxRework: scenario.maxRework ?? 1, expiresAt: Date.now() + 3600000, changeReason: '测试质量委托' }
  const pv = prep.previewOwnerExecutionPreparation(subject, input), saved = prep.saveOwnerExecutionPreparation(subject, input, pv.previewFingerprint)
  const materialInput = { requestId: randomUUID(), expectedMaterializationRevision: 0, expectedPreparationId: saved.id, expectedPreparationRevision: saved.revision, expectedPreparationHash: saved.integrityHash, expectedPolicyRevision: saved.policyRevision }
  const permissionInput = { ...subject, requestId: randomUUID(), maxRequests: 12, maxCostMicros: 15_000_000, ...(scenario.boundFeedbackFault || scenario.escalate || scenario.blockedContinuation || scenario.rejectReworkReview || scenario.ordinaryFeedback || scenario.invalidQualityBinding || scenario.developmentRevision || scenario.acceptWithFindings || scenario.invalidEvidenceReference || scenario.incompleteQualityCriteria || scenario.exactInsertion ? { autonomousExecution: true } : {}), ...(scenario.developmentRevision ? { autonomousWorkspaceEditVersion: 1 as const } : {}), expiresAt: Date.now() + 3600000 }, permissionPreview = delegation.previewOwnerManagementDelegation(permissionInput)
  delegation.confirmOwnerManagementDelegation({ input: permissionInput, previewHash: permissionPreview.previewHash })
  const consumeInitialEvents = async () => {
    const managementStore = await import('./project-owner-management-store')
    for (const event of managementStore.listPendingOwnerManagementEvents(project.id)) managementStore.consumeOwnerManagementEvent(event)
  }
  let stopLifecycle = async () => {}
  const startLifecycle = async () => {
    await consumeInitialEvents()
    const stopWake = onOwnerAutonomousScheduleWake(id => { if (id === project.id) void scheduler.runOwnerAutonomousSchedule(id) })
    const stopManagement = management.startOwnerManagementLoop()
    stopLifecycle = async () => { stopWake(); await stopManagement() }
  }
  if (scenario.durableStartIntent) await startLifecycle()
  let grant: Awaited<ReturnType<typeof executionLaunch.launchOwnerPreparedExecution>>
  if (scenario.durableStartIntent) {
    const saveResult = await ipcHandlers.get(PROJECT_IPC_CHANNELS.SAVE_OWNER_EXECUTION_START_INTENT)!(undefined, { ...subject, intentId: input.requestId, expectedGoalRevision: input.expectedGoalRevision,
      expectedPlanRevision: input.expectedPlanRevision, planFingerprint: confirmedPlan.planFingerprint, contextFingerprint: confirmedPlan.contextFingerprint, input }) as { ok: boolean; error?: { message: string } }
    if (!saveResult.ok) throw new Error(saveResult.error?.message ?? '保存启动意图失败')
    const resumeResult = await ipcHandlers.get(PROJECT_IPC_CHANNELS.RESUME_OWNER_EXECUTION_START_INTENT)!(undefined, { ...subject, intentId: input.requestId }) as { ok: boolean; error?: { message: string } }
    if (!resumeResult.ok) throw new Error(resumeResult.error?.message ?? '恢复启动意图失败')
    grant = executionGrants.getOwnerExecutionGrant(subject)!
  } else {
    const preview = material.previewOwnerTaskMaterialization(subject, materialInput)
    grant = await executionLaunch.launchOwnerPreparedExecution({ ...subject, input: materialInput, previewFingerprint: preview.previewFingerprint }, { schedule: async () => {} })
  }
  if (!scenario.durableStartIntent && !scenario.queueOnly) await startLifecycle()
  // 初始目标/计划及边界已确认；本用例仅测交付后管理，不伪造模型或业务授权。
  if (scenario.queueOnly) {
    const { reserveAndQueueAutonomousOwnerCommand } = await import('./project-owner-execution-command')
    let queued: ReturnType<typeof reserveAndQueueAutonomousOwnerCommand>
    await scheduler.runOwnerAutonomousSchedule(project.id, {
      queue: (...args) => (queued = reserveAndQueueAutonomousOwnerCommand(...args)),
      dispatch: async () => ({ ...queued, started: true }),
    })
  } else await scheduler.runOwnerAutonomousSchedule(project.id)
  return { project, grant, input, executor, writer, reviewer, owner, stop: stopLifecycle, tasks: () => store.listTasks(project.id).filter(item => item.ownerStepLinkId) }
}
function actionRows(projectId: string): OwnerQualityAction[] { return (store.getProjectDb().prepare('SELECT owner_execution_id FROM project_owner_quality_actions WHERE project_id=? ORDER BY rowid').all(projectId) as { owner_execution_id: string }[]).map(row => actions.readOwnerQualityActionByExecution(row.owner_execution_id)!) }

async function confirmFeedbackThroughRenderer(projectId: string, planDraft: ProjectOwnerPlanDraft, input: OwnerExecutionPreparationInput) {
  const subject = { projectId }, subjectKey = JSON.stringify([projectId, null]), ui = createStore()
  ui.set(rendererGoal.ownerGoalEditorsAtom, new Map([[subjectKey, { ...rendererGoal.getOwnerGoalEditor(new Map(), subject), loaded: true, snapshot: goals.getProjectOwnerGoalDraft(projectId)! }]]))
  ui.set(rendererPlan.ownerPlanEditorsAtom, new Map([[subjectKey, { ...rendererPlan.getOwnerPlanEditor(new Map(), subject), loaded: true, snapshot: planDraft, context: plans.getProjectOwnerPlanningContext(projectId) }]]))
  const date = new Date(input.expiresAt), pad = (value: number) => String(value).padStart(2, '0')
  ui.set(rendererExecution.ownerExecutionEditorsAtom, new Map([[subjectKey, {
    ...rendererExecution.getOwnerExecutionEditor(new Map(), subject), loaded: true, view: prep.getOwnerExecutionPreparation(subject), requestId: input.requestId,
    selectedStepKeys: [...input.selectedStepKeys], executionKind: input.executionKind, executorEmployeeId: input.executorEmployeeId,
    reviewerEmployeeId: input.reviewerEmployeeId, roleAssignments: Object.fromEntries((input.roleAssignments ?? []).map(item => [item.roleKey, item.employeeId])),
    workspaceId: input.workspaceId, knowledgeSourceIds: [...input.knowledgeSourceIds], maxCostMicrosText: String(input.maxCostMicros),
    maxRunsText: String(input.maxRuns), maxReworkText: String(input.maxRework), expiresAtText: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`,
    changeReason: input.changeReason,
  }]]))
  const calls: Array<{ action: 'save' | 'resume'; intentId: string }> = []
  ui.set(rendererDeliveryFlow.ownerExecutionLaunchApiAtom, {
    saveOwnerExecutionStartIntent: async request => {
      calls.push({ action: 'save', intentId: request.intentId })
      return await ipcHandlers.get(PROJECT_IPC_CHANNELS.SAVE_OWNER_EXECUTION_START_INTENT)!(undefined, request) as Awaited<ReturnType<ProjectOwnerExecutionLaunchApi['saveOwnerExecutionStartIntent']>>
    },
    resumeOwnerExecutionStartIntent: async request => {
      calls.push({ action: 'resume', intentId: request.intentId })
      return await ipcHandlers.get(PROJECT_IPC_CHANNELS.RESUME_OWNER_EXECUTION_START_INTENT)!(undefined, request) as Awaited<ReturnType<ProjectOwnerExecutionLaunchApi['resumeOwnerExecutionStartIntent']>>
    },
  })
  await ui.set(rendererDeliveryFlow.reviewOwnerManagedExecutionAtom, subject)
  return calls
}

test('Given执行和评审已完成 When最终验收被截断 Then分别保留原阶段和费用证据且不重复派工', async () => {
  const f = await fixture({ truncatedQualityDecision: true })
  try {
    await until(() => delegation.getOwnerManagementDelegation(f.project.id).state === 'attention', f.project.id)
    const first = delegation.getOwnerManagementDelegation(f.project.id)
    expect(first.attentionCheck).toMatchObject({
      phase: 'quality_decision', finishReason: 'length', executionStatus: 'failed', costSource: 'unknown',
    })
    const { readOwnerWorkbenchSnapshot } = await import('./project-owner-workbench')
    const { buildProjectViewModel } = await import('../../renderer/components/projects/project-owner-workbench-model')
    const row = buildProjectViewModel(store.getProject(f.project.id)!, { snapshot: readOwnerWorkbenchSnapshot(f.project.id) })
    expect(row).toMatchObject({ status: 'blocked', blocker: '成果验收中断，原成果已保留', next: '查看验收记录' })
    expect(first.reservedCostMicros).toBeGreaterThan(0)
    management.reconcileOwnerManagement(f.project.id)
    const view = managementConversation.getOwnerManagementConversation(f.project.id)
    expect(view.messages.find(message => message.kind === 'attention' && message.content.includes('响应被截断'))?.content)
      .toContain('成果验收没有得到可使用的结论，已有成果和独立检查记录已保留')
    expect(view.messages.some(message => message.kind === 'delivery')).toBe(false)
    expect(traces.get(f.project.id)?.map(item => item.role)).toEqual(['executor', 'reviewer', 'owner_quality'])
    expect(delegation.getOwnerManagementDelegation(f.project.id).reservedCostMicros).toBe(first.reservedCostMicros)
    const retry = ipcHandlers.get(PROJECT_IPC_CHANNELS.RETRY_OWNER_QUALITY_DECISION)!
    const request = { projectId: f.project.id, executionId: first.attentionCheck!.retryExecutionId! }
    const [a, b] = await Promise.all([retry(undefined, request), retry(undefined, request)]) as { ok: boolean; value?: unknown; error?: unknown }[]
    const planningTaskId = (a!.value as { planningTaskId: string }).planningTaskId
    expect(typeof planningTaskId).toBe('string')
    expect(a?.ok).toBe(true)
    expect(store.getProjectDb().prepare("SELECT COUNT(*) AS total FROM project_owner_planning_links WHERE project_id=? AND request_id LIKE 'owner-quality-retry:%'").get(f.project.id)).toEqual({ total: 1 })
    expect(b).toEqual(a)
    const { startControlledTask, getControlledTaskStartPreview } = await import('./controlled-project-task-service')
    const preview = getControlledTaskStartPreview(planningTaskId)
    await expect(startControlledTask({ taskId: planningTaskId, previewHash: preview.previewHash, acknowledgeModelCosts: true })).rejects.toThrow('成果续验只能使用原项目管理授权启动')
    expect(() => binding.prepareOwnerPlanning(f.project.id, { requestId: `owner-quality-retry:${request.executionId}:${first.delegation!.id}` })).toThrow('成果续验请求只能通过原验收确认准备')
    await until(() => actionRows(f.project.id).some(item => item.state === 'accepted'), f.project.id)
    expect(traces.get(f.project.id)?.map(item => item.role)).toEqual(['executor', 'reviewer', 'owner_quality', 'owner_quality'])
    expect(delegation.getOwnerManagementDelegation(f.project.id).state).toBe('active')
    expect(delegation.getOwnerManagementDelegation(f.project.id).reservedCostMicros).toBeGreaterThan(first.reservedCostMicros)

  } finally { await f.stop() }
}, 15000)

test('Given正式网页交付的验证过期 When对原成果补验 Then只更新证据并恢复人工认可', async () => {
  const browser = await import('./owner-runtime-browser-verifier')
  let checks = 0
  browser.setOwnerRuntimeBrowserRunner(async input => {
    checks++
    return { relativePath: 'src/index.html', durationMs: 1, timedOut: false,
      checks: input.templates.map(template => ({ id: template.id, title: template.title, status: 'passed', detail: '已核对浏览器结果' })) }
  })
  let f: Awaited<ReturnType<typeof fixture>> | undefined
  let clock: ReturnType<typeof spyOn> | undefined
  try {
    f = await fixture({ development: true, browserValidation: true, citeValidationId: true })
    const projectId = f.project.id
    const view = () => managementConversation.getOwnerManagementConversation(projectId)
    await until(() => view().messages.some(message => message.kind === 'delivery'), projectId)
    const original = view().messages.find(message => message.kind === 'delivery')!
    const originalCount = traces.get(projectId)!.length
    const item = original.delivery!.items[0]!
    const later = Date.now() + 31 * 60_000
    clock = spyOn(Date, 'now').mockImplementation(() => later)
    const stale = view().deliveryValidations?.[0]
    expect(stale?.validations[0]?.expired).toBe(true)
    expect(stale?.browserRefresh?.anchorId).toBeTruthy()
    const reference = { messageId: original.id, stepKey: item.stepKey, artifactHash: item.artifactHash }
    const acceptance = { projectId, conversationId: original.conversationId, requestId: randomUUID(), expectedGoalRevision: 1,
      content: '我认可这个成果版本。', deliveryReference: reference, deliveryReviewDecision: 'accepted' }
    expect(() => sendOwnerManagementMessage(acceptance)).toThrow('验证证据已过期')
    const call = ipcHandlers.get(PROJECT_IPC_CHANNELS.REFRESH_OWNER_DELIVERY_BROWSER)!
    const input = { projectId, ...reference, anchorId: stale!.browserRefresh!.anchorId }
    expect(await call(undefined, { ...input, artifactHash: 'f'.repeat(64) })).toMatchObject({ ok: false })
    expect(await call(undefined, input)).toMatchObject({ ok: true, value: { status: 'passed' } })
    expect(await call(undefined, input)).toMatchObject({ ok: false })
    expect(checks).toBe(2)
    expect(traces.get(projectId)).toHaveLength(originalCount)
    expect(view().messages.filter(message => message.kind === 'delivery')).toEqual([original])
    expect(view().deliveryValidations?.[0]?.validations[0]).toMatchObject({ expired: false, status: 'passed', freshness: 'fresh' })
    expect(sendOwnerManagementMessage(acceptance)).toMatchObject({ deliveryReviewDecision: 'accepted', deliveryReference: reference })
  } finally {
    clock?.mockRestore()
    if (f) await f.stop()
    browser.setOwnerRuntimeBrowserRunner(null)
  }
}, 30000)

test('Given成果验收截断后原授权已撤销 When提交旧卡的续验确认 Then不创建续验请求或改变费用预留', async () => {
  const f = await fixture({ truncatedQualityDecision: true })
  try {
    await until(() => delegation.getOwnerManagementDelegation(f.project.id).state === 'attention', f.project.id)
    const view = delegation.getOwnerManagementDelegation(f.project.id)
    const revoked = delegation.revokeOwnerManagementDelegation(f.project.id, view.delegation!.id)
    expect(revoked).toMatchObject({ state: 'attention', revokedAt: expect.any(Number) })
    expect(revoked.attentionCheck?.retryExecutionId).toBeUndefined()
    const retry = ipcHandlers.get(PROJECT_IPC_CHANNELS.RETRY_OWNER_QUALITY_DECISION)!
    const response = await retry(undefined, { projectId: f.project.id, executionId: view.attentionCheck!.retryExecutionId })
    expect(response).toMatchObject({ ok: false })
    expect(delegation.getOwnerManagementDelegation(f.project.id).reservedCostMicros).toBe(view.reservedCostMicros)
    expect(store.getProjectDb().prepare("SELECT COUNT(*) AS total FROM project_owner_planning_links WHERE project_id=? AND request_id LIKE 'owner-quality-retry:%'").get(f.project.id)).toEqual({ total: 0 })
    expect(traces.get(f.project.id)?.map(item => item.role)).toEqual(['executor', 'reviewer', 'owner_quality'])
  } finally { await f.stop() }
}, 15000)

async function verifyExpiredBrowserReceipt(mode: 'success' | 'failed' | 'unknown', native: boolean) {
  const browser = await import('./owner-runtime-browser-verifier')
  const nativeRunner = native
    ? (await import('./testing/owner-electron-browser-runner')).createOwnerElectronBrowserRunner(directory)
    : undefined
  // 这组用例实际启动 Electron 并落盘回执，共用 CI runner 时允许本轮浏览器验证先结束。
  const maxPolls = nativeRunner ? 1500 : 300
  let browserRuns = 0
  let nativeFailure: Error | undefined
  function assertNativeRun() {
    if (nativeFailure) throw nativeFailure
  }
  browser.setOwnerRuntimeBrowserRunner(async input => {
    browserRuns++
    if (browserRuns === 2 && mode === 'unknown') throw new Error('模拟浏览器中断且没有回执')
    if (browserRuns === 2 && mode === 'failed') return { relativePath: 'src/index.html', durationMs: 1, timedOut: false,
      checks: input.templates.map(template => ({ id: template.id, title: template.title, status: 'failed', detail: '本次断言明确未通过' })) }
    if (nativeRunner) {
      try { return await nativeRunner(input) }
      catch (cause) {
        nativeFailure = cause instanceof Error ? cause : Error(String(cause))
        throw nativeFailure
      }
    }
    return { relativePath: 'src/index.html', durationMs: 1, timedOut: false,
      checks: input.templates.map(template => ({ id: template.id, title: template.title, status: 'passed', detail: '已读取原成果' })) }
  })
  let f: Awaited<ReturnType<typeof fixture>> | undefined
  let clock: ReturnType<typeof spyOn> | undefined
  try {
    f = await fixture({ development: true, browserValidation: true, truncatedQualityDecision: true, citeValidationId: true })
    const projectId = f.project.id
    await until(() => {
      assertNativeRun()
      return delegation.getOwnerManagementDelegation(projectId).state === 'attention'
    }, projectId, maxPolls)
    const view = delegation.getOwnerManagementDelegation(projectId)
    expect(browserRuns).toBe(1)
    const later = Date.now() + 31 * 60_000
    clock = spyOn(Date, 'now').mockImplementation(() => later)
    const retry = ipcHandlers.get(PROJECT_IPC_CHANNELS.RETRY_OWNER_QUALITY_DECISION)!
    const request = { projectId, executionId: view.attentionCheck!.retryExecutionId }
    let nextRequest: typeof request & { failedValidationId?: string } = request
    if (mode !== 'success') {
      const first = await retry(undefined, request) as { ok: boolean; value?: { failedValidationId?: string } }
      expect(browserRuns).toBe(2)
      expect(traces.get(projectId)?.map(item => item.role)).toEqual(['executor', 'reviewer', 'owner_quality'])
      if (mode === 'unknown') {
        expect(first.ok).toBe(false)
        expect(await retry(undefined, request)).toMatchObject({ ok: false, error: { message: expect.stringContaining('结果无法核对') } })
        expect(browserRuns).toBe(2)
        return
      }
      expect(first.ok).toBe(true)
      expect(first.value?.failedValidationId).toMatch(/^val-/)
      expect(await retry(undefined, request)).toEqual(first)
      expect(await retry(undefined, { ...request, failedValidationId: `val-${'a'.repeat(64)}` })).toMatchObject({ ok: false })
      expect(browserRuns).toBe(2)
      nextRequest = { ...request, failedValidationId: first.value!.failedValidationId }
    }
    const results = await Promise.all([retry(undefined, nextRequest), retry(undefined, nextRequest)])
    assertNativeRun()
    expect(results[0]).toMatchObject({ ok: true })
    expect(results[0]).toEqual(results[1])
    await until(() => managementConversation.getOwnerManagementConversation(projectId).messages.some(message => message.kind === 'delivery'), projectId, maxPolls)
    expect(browserRuns).toBe(mode === 'failed' ? 3 : 2)
    expect(traces.get(projectId)?.map(item => item.role)).toEqual(['executor', 'reviewer', 'owner_quality', 'owner_quality'])
    expect(actionRows(projectId)[0]?.state).toBe('accepted')
    const validations = managementConversation.getOwnerManagementConversation(projectId).deliveryValidations
    expect(validations?.[0]?.validations[0]?.expired).toBe(false)
  } finally { clock?.mockRestore(); if (f) await f.stop(); browser.setOwnerRuntimeBrowserRunner(null) }
}

// 同一套持久化断言分别验证状态机和 Mac 原生浏览器。原生失败仍计失败。
test.each(['success', 'failed', 'unknown'] as const)('Given模拟回执 When原研发成果过期后补跑=%s Then持久终态和派发次数正确',
  mode => verifyExpiredBrowserReceipt(mode, false), 60_000)

test.each(['success', 'failed', 'unknown'] as const)('Given原研发成果的验收截断且浏览器回执过期（补跑=%s） When确认续验 Then基于持久终态恢复同一份成果',
  mode => verifyExpiredBrowserReceipt(mode, process.platform === 'darwin'), 60_000)

test('Given独立评审回执包有围栏并遗漏引用字段 When已有逐字依据可核验 Then原文留存且同一次评审进入Owner决定', async () => {
  const f = await fixture({ fencedReview: true, missingReviewQuote: 'verbatim' })
  try {
    await until(() => actionRows(f.project.id).length === 1, f.project.id)
    const action = actionRows(f.project.id)[0]!
    expect(action.state).toBe('accepted')
    const row = store.getProjectDb().prepare('SELECT response_json,original_response_text,original_response_sha256 FROM project_owner_technical_reviews WHERE reviewer_command_id=?').get(action.reviewerCommandId) as { response_json: string; original_response_text: string; original_response_sha256: string }
    expect(row.original_response_text.startsWith('```json')).toBe(true)
    expect(row.original_response_sha256).toBe(createHash('sha256').update(row.original_response_text).digest('hex'))
    expect(JSON.parse(row.response_json).criteria[0].quote).toContain('目标范围')
    expect(traces.get(f.project.id)?.filter(item => item.role === 'reviewer')).toHaveLength(1)
    const view = managementConversation.getOwnerManagementConversation(f.project.id)
    expect(view.reviewHistory?.[0]?.steps.map(step => step.label)).toEqual(['员工交付', '独立评审', 'Owner 决定'])
    expect(view.reviewHistory?.[0]?.steps[2]?.detail).toContain('权威任务状态已完成')
  } finally { await f.stop() }
}, 15000)

test('Given评审遗漏引用且只有概括 When核验回执 Then不补造证据或重派', async () => {
  const f = await fixture({ missingReviewQuote: 'paraphrase' })
  try {
    await until(() => managementConversation.getOwnerManagementConversation(f.project.id).messages.some(message => message.eventId.startsWith('owner-review-evidence-rejected:')), f.project.id)
    expect(actionRows(f.project.id)).toHaveLength(0)
    expect(traces.get(f.project.id)?.filter(item => item.role === 'reviewer')).toHaveLength(1)
    expect(managementConversation.getOwnerManagementConversation(f.project.id).reviewHistory?.[0]?.steps[1]?.detail).toContain('待核对')
  } finally { await f.stop() }
}, 15000)

test('Given已结算评审因引号排版被拒 When原会话和终态摘要完整一致 Then恢复原文并保留原记录且不重派', async () => {
  const f = await fixture({ invalidReviewQuote: true })
  try {
    await until(() => managementConversation.getOwnerManagementConversation(f.project.id).messages.some(message => message.eventId.startsWith('owner-review-evidence-rejected:')), f.project.id)
    const db = store.getProjectDb()
    const row = db.prepare("SELECT id,execution_id,grant_id,source_task_id FROM project_owner_execution_commands WHERE project_id=? AND role='reviewer'").get(f.project.id) as { id: string; execution_id: string; grant_id: string; source_task_id: string }
    const execution = store.getAgentExecution(row.execution_id)!
    const artifact = (await import('./project-owner-text-delivery')).assertOwnerReviewerTextDelivery(row.id)!
    const receipt = JSON.parse(execution.resultSummary!) as { criteria: Array<{ quote: string }> }
    receipt.criteria[0]!.quote = artifact.content.replace('"已访谈"', '“已访谈”')
    const raw = JSON.stringify(receipt)
    const path = (await import('./config-paths')).getAgentSessionMessagesPath(execution.sessionId)
    writeFileSync(path, [JSON.stringify({ type: 'assistant', session_id: execution.sessionId, message: { content: [{ type: 'text', text: raw }] } }), JSON.stringify({ type: 'result', subtype: 'success', session_id: execution.sessionId })].join('\n') + '\n')
    const recovery = await import('./project-owner-review-recovery')
    expect(recovery.recoverOwnerReviewEvidence(f.project.id, row.grant_id, row.source_task_id, 0)).toBe(false)
    db.prepare('UPDATE agent_executions SET result_summary=? WHERE id=?').run(raw, execution.id)
    await scheduler.runOwnerAutonomousSchedule(f.project.id)
    await until(() => actionRows(f.project.id).length === 1, f.project.id)
    expect(actionRows(f.project.id)[0]?.state).toBe('accepted')
    expect(recovery.recoverOwnerReviewEvidence(f.project.id, row.grant_id, row.source_task_id, 0)).toBe(false)
    const stored = db.prepare('SELECT response_json,original_response_text FROM project_owner_technical_reviews WHERE reviewer_command_id=?').get(row.id) as { response_json: string; original_response_text: string }
    expect(stored.original_response_text).toBe(raw)
    expect(JSON.parse(stored.response_json).criteria[0].quote).toBe(artifact.content)
    expect(traces.get(f.project.id)?.filter(item => item.role === 'reviewer')).toHaveLength(1)
    expect(managementConversation.getOwnerManagementConversation(f.project.id).messages.some(message => message.eventId.startsWith('owner-review-evidence-rejected:'))).toBe(true)
  } finally { await f.stop() }
}, 15000)

test('Given研发终态正在冻结成果且会话已失活 When心跳扫描 Then等待终态结算而不误标中断', async () => {
  const artifacts = await import('./project-owner-development-artifact')
  const original = artifacts.freezeOwnerDevelopmentArtifact
  let entered = false, release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const freeze = spyOn(artifacts, 'freezeOwnerDevelopmentArtifact').mockImplementation(async (...args) => {
    entered = true
    await gate
    return original(...args)
  })
  const f = await fixture({ development: true })
  try {
    await until(() => entered, f.project.id)
    const before = store.getProjectDb().prepare("SELECT state,execution_id FROM project_owner_execution_commands WHERE project_id=? AND role='executor'").get(f.project.id) as { state: string; execution_id: string }
    employees.scanAgentEmployeeHeartbeat()
    expect(store.getAgentExecution(before.execution_id)?.status).toBe('running')
    expect((store.getProjectDb().prepare('SELECT state FROM project_owner_execution_commands WHERE execution_id=?').get(before.execution_id) as { state: string }).state).toBe('running')
    release()
    await until(() => actionRows(f.project.id).length === 1, f.project.id)
    expect(actionRows(f.project.id)[0]?.state).toBe('accepted')
  } finally { release(); freeze.mockRestore(); await f.stop() }
}, 15000)

test('Given研发快照冻结后误标失联且全部费用已结算 When只读预览迟到终态 Then保留原账本并拒绝失效证据', async () => {
  const artifacts = await import('./project-owner-development-artifact')
  const original = artifacts.freezeOwnerDevelopmentArtifact
  let entered = false, release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const freeze = spyOn(artifacts, 'freezeOwnerDevelopmentArtifact').mockImplementation(async (...args) => {
    const snapshot = await original(...args)
    entered = true
    await gate
    return snapshot
  })
  const f = await fixture({ development: true })
  try {
    await until(() => entered, f.project.id)
    await f.stop()
    const db = store.getProjectDb()
    const command = db.prepare("SELECT id,execution_id FROM project_owner_execution_commands WHERE project_id=? AND role='executor'").get(f.project.id) as { id: string; execution_id: string }
    const execution = store.getAgentExecution(command.execution_id)!
    const stop = await import('./project-owner-execution-stop')
    expect(stop.recoverInterruptedOwnerRuntimeExecutions(Date.now(), execution.id)).toHaveLength(1)
    const preview = (await import('./project-owner-late-completion-preview')).previewOwnerLateCompletion
    expect(await preview(command.id, () => false)).toBeNull()
    release()
    await until(() => !employees.isOwnerCommandFinalizing(command.id), f.project.id)
    const path = (await import('./config-paths')).getAgentSessionMessagesPath(execution.sessionId)
    writeFileSync(path, [JSON.stringify({ type: 'assistant', session_id: execution.sessionId, message: { content: [{ type: 'text', text: '完成代码' }] } }), JSON.stringify({ type: 'result', subtype: 'success', finish_reason: 'stop', session_id: execution.sessionId,
      usage: { input_tokens: 10, output_tokens: 5 }, toolCallBatchIntegrity: { version: 1, complete: true, reasons: [], unexecutedMandatory: false } })].join('\n') + '\n')
    const reconcile = (await import('./project-owner-late-completion-reconcile')).reconcileOwnerLateCompletion
    const before = db.prepare('SELECT state,actual_cost_micros,usage_evidence,usage_record_key FROM project_owner_execution_commands WHERE id=?').get(command.id)
    const ready = await preview(command.id, () => false)
    expect(ready).not.toBeNull()
    expect(await preview(command.id, () => true)).toBeNull()
    const request = db.prepare('SELECT request_id,settled_cost_micros FROM project_owner_execution_request_reservations WHERE command_id=?').get(command.id) as { request_id: string; settled_cost_micros: number }
    db.prepare("UPDATE project_owner_execution_request_reservations SET state='needs_reconcile',settled_cost_micros=NULL WHERE request_id=?").run(request.request_id)
    expect(await preview(command.id, () => false)).toBeNull()
    db.prepare("UPDATE project_owner_execution_request_reservations SET state='settled',settled_cost_micros=? WHERE request_id=?").run(request.settled_cost_micros, request.request_id)
    let activeChecks = 0
    expect(await preview(command.id, () => {
      if (++activeChecks === 2) db.prepare("UPDATE project_owner_execution_request_reservations SET state='needs_reconcile',settled_cost_micros=NULL WHERE request_id=?").run(request.request_id)
      return false
    })).toBeNull()
    db.prepare("UPDATE project_owner_execution_request_reservations SET state='settled',settled_cost_micros=? WHERE request_id=?").run(request.settled_cost_micros, request.request_id)
    db.prepare('UPDATE project_owner_execution_start_receipts SET received_at=received_at+1 WHERE command_id=?').run(command.id)
    await expect(reconcile(command.id, ready!.fingerprint, () => false)).rejects.toThrow()
    db.prepare('UPDATE project_owner_execution_start_receipts SET received_at=received_at-1 WHERE command_id=?').run(command.id)
    const meta = (await import('./agent-session-manager')).getAgentSessionMeta(execution.sessionId)!
    const workspace = workspaces.getAgentWorkspace(meta.workspaceId!)!
    const file = join(workspaces.getAgentWorkspaceCwd(workspace, execution.sessionId), 'src/solution.cjs')
    const originalContent = readFileSync(file, 'utf8')
    writeFileSync(file, `${originalContent}\n// 变更后的源码\n`)
    expect(await preview(command.id, () => false)).toBeNull()
    await expect(reconcile(command.id, ready!.fingerprint, () => false)).rejects.toThrow()
    expect(db.prepare('SELECT COUNT(*) AS count FROM project_owner_late_completion_reconciliations WHERE command_id=?').get(command.id)).toEqual({ count: 0 })
    writeFileSync(file, originalContent)
    expect(db.prepare('SELECT state,actual_cost_micros,usage_evidence,usage_record_key FROM project_owner_execution_commands WHERE id=?').get(command.id)).toEqual(before)
    db.exec("CREATE TRIGGER late_completion_test_failure BEFORE UPDATE OF status ON agent_executions WHEN NEW.status='completed' BEGIN SELECT RAISE(ABORT, '模拟事务失败'); END")
    await expect(reconcile(command.id, ready!.fingerprint, () => false)).rejects.toThrow('模拟事务失败')
    db.exec('DROP TRIGGER late_completion_test_failure')
    expect(db.prepare('SELECT COUNT(*) AS count FROM project_owner_late_completion_reconciliations WHERE command_id=?').get(command.id)).toEqual({ count: 0 })
    expect(db.prepare('SELECT state,actual_cost_micros,usage_evidence,usage_record_key FROM project_owner_execution_commands WHERE id=?').get(command.id)).toEqual(before)
    const outcome = await reconcile(command.id, ready!.fingerprint, () => false)
    expect(outcome.originalCommand).toMatchObject({ state: 'needs_reconcile', actualCostMicros: null })
    expect(outcome.originalExecution.status).toBe('stale')
    expect(store.getAgentExecution(execution.id)?.status).toBe('completed')
    expect(db.prepare('SELECT state,actual_cost_micros FROM project_owner_execution_commands WHERE id=?').get(command.id)).toMatchObject({ state: 'settled', actual_cost_micros: outcome.costMicros })
    expect(db.prepare('SELECT state FROM project_owner_execution_grants WHERE id=?').get(outcome.grantId)).toEqual({ state: 'paused' })
    const audit = db.prepare('SELECT payload,integrity_hash FROM project_owner_late_completion_reconciliations WHERE command_id=?').get(command.id) as { payload: string; integrity_hash: string }
    expect(JSON.parse(audit.payload)).toEqual(outcome)
    expect(audit.integrity_hash).toBe((await import('./project-owner-execution-hash')).ownerExecutionHash(outcome))
    await expect(reconcile(command.id, ready!.fingerprint, () => false)).rejects.toThrow()
    expect(() => db.prepare('UPDATE project_owner_late_completion_reconciliations SET payload=? WHERE command_id=?').run('{}', command.id)).toThrow()
    const resume = (await import('./project-owner-late-completion-resume')).resumeOwnerLateCompletion
    await expect(resume(command.id, () => true)).rejects.toThrow()
    expect(db.prepare('SELECT state FROM project_owner_execution_grants WHERE id=?').get(outcome.grantId)).toEqual({ state: 'paused' })
    writeFileSync(file, `${originalContent}\n// 恢复期间再次修改\n`)
    await expect(resume(command.id, () => false)).rejects.toThrow()
    expect(db.prepare('SELECT state FROM project_owner_execution_grants WHERE id=?').get(outcome.grantId)).toEqual({ state: 'paused' })
    writeFileSync(file, originalContent)
    const validation = await import('./development-validation-service')
    const failure = spyOn(validation, 'runOwnerDevelopmentValidations').mockRejectedValueOnce(new Error('模拟验证中断'))
    await expect(resume(command.id, () => false)).rejects.toThrow('模拟验证中断')
    failure.mockRestore()
    expect(db.prepare('SELECT COUNT(*) AS count FROM project_owner_late_completion_resumptions WHERE command_id=?').get(command.id)).toEqual({ count: 0 })
    expect(db.prepare('SELECT state FROM project_owner_execution_grants WHERE id=?').get(outcome.grantId)).toEqual({ state: 'paused' })
    await resume(command.id, () => false)
    expect(db.prepare('SELECT state FROM project_owner_execution_grants WHERE id=?').get(outcome.grantId)).toEqual({ state: 'active' })
    const resumed = db.prepare('SELECT payload FROM project_owner_late_completion_resumptions WHERE command_id=?').get(command.id) as { payload: string }
    expect(JSON.parse(resumed.payload).validations).toHaveLength(1)
    await resume(command.id, () => false)
    expect(db.prepare('SELECT COUNT(*) AS count FROM project_owner_late_completion_resumptions WHERE command_id=?').get(command.id)).toEqual({ count: 1 })
  } finally { release(); freeze.mockRestore(); await f.stop() }
}, 15000)

test('Given 研发执行已结算但验证尚未结束 When 调度再次唤醒 Then 等待同版验证再启动评审', async () => {
  const validation = await import('./development-validation-service')
  const original = validation.runOwnerDevelopmentValidations
  let checking = false, release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const pending = spyOn(validation, 'runOwnerDevelopmentValidations').mockImplementation(async (...args) => {
    checking = true
    await gate
    return original(...args)
  })
  let f: Awaited<ReturnType<typeof fixture>> | undefined
  try {
    f = await fixture({ development: true })
    const projectId = f.project.id
    await until(() => checking, projectId)
    const db = store.getProjectDb()
    expect(db.prepare("SELECT c.state,e.status FROM project_owner_execution_commands c JOIN agent_executions e ON e.id=c.execution_id WHERE c.project_id=? AND c.role='executor'").get(projectId)).toMatchObject({ state: 'settled', status: 'completed' })
    const persistedReviewer = () => db.prepare("SELECT id FROM project_owner_execution_commands WHERE project_id=? AND role='reviewer'").get(projectId)
    for (let index = 0; index < 3; index++) {
      const waiting = await scheduler.runOwnerAutonomousSchedule(projectId)
      expect(waiting).toMatchObject({ state: 'running', nextAction: 'review' })
      expect(waiting.reason).toContain('研发验证仍在保存')
      expect(persistedReviewer()).toBeFalsy()
    }
    release()
    await until(() => Boolean(persistedReviewer()), projectId)
    await until(() => actionRows(projectId).some(row => row.state === 'accepted'), projectId)
  } finally {
    release()
    pending.mockRestore()
    await f?.stop()
  }
}, 20000)

test('Given可信迟到终态与完整结算 When自主调度恢复 Then验证后续派独立评审且不重跑执行员工', async () => {
  const artifacts = await import('./project-owner-development-artifact'), original = artifacts.freezeOwnerDevelopmentArtifact
  let entered = false, release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const freeze = spyOn(artifacts, 'freezeOwnerDevelopmentArtifact').mockImplementation(async (...args) => {
    const snapshot = await original(...args); entered = true; await gate; return snapshot
  })
  const f = await fixture({ development: true })
  try {
    await until(() => entered, f.project.id)
    await f.stop()
    const db = store.getProjectDb(), command = db.prepare("SELECT id,execution_id FROM project_owner_execution_commands WHERE project_id=? AND role='executor'").get(f.project.id) as { id: string; execution_id: string }
    const execution = store.getAgentExecution(command.execution_id)!
    ;(await import('./project-owner-execution-stop')).recoverInterruptedOwnerRuntimeExecutions(Date.now(), execution.id)
    release(); await until(() => !employees.isOwnerCommandFinalizing(command.id), f.project.id)
    const path = (await import('./config-paths')).getAgentSessionMessagesPath(execution.sessionId)
    writeFileSync(path, [JSON.stringify({ type: 'assistant', session_id: execution.sessionId, message: { content: [{ type: 'text', text: '完成代码' }] } }), JSON.stringify({ type: 'result', subtype: 'success', finish_reason: 'stop', session_id: execution.sessionId,
      usage: { input_tokens: 10, output_tokens: 5 }, toolCallBatchIntegrity: { version: 1, complete: true, reasons: [], unexecutedMandatory: false } })].join('\n') + '\n')
    const reserve = (await import('./project-owner-execution-command')).reserveAndQueueAutonomousOwnerCommand
    let queued: ReturnType<typeof reserve> | undefined
    await scheduler.runOwnerAutonomousSchedule(f.project.id, { queue: (...args) => (queued = reserve(...args)), dispatch: async () => ({ ...queued!, started: true }) })
    expect(db.prepare('SELECT state,actual_cost_micros FROM project_owner_execution_commands WHERE id=?').get(command.id)).toMatchObject({ state: 'settled' })
    expect(db.prepare('SELECT COUNT(*) AS count FROM project_owner_late_completion_resumptions WHERE command_id=?').get(command.id)).toEqual({ count: 1 })
    expect(db.prepare("SELECT role,state FROM project_owner_execution_commands WHERE project_id=? AND role='reviewer'").get(f.project.id)).toMatchObject({ role: 'reviewer', state: 'queued' })
    expect(traces.get(f.project.id)?.filter(item => item.role === 'executor')).toHaveLength(1)
  } finally { release(); freeze.mockRestore(); await f.stop() }
}, 20000)

test.skipIf(process.platform === 'win32')('Given认领已落盘或Owner决定尚未提交 When强杀原生SQLite进程并重启 Then保留一次预留和一次合法决定', async () => {
  const stage = mkdtempSync(join(tmpdir(), 'owner-quality-native-'))
  const entry = join(stage, 'recovery.cjs')
  const node = execFileSync('node', ['-p', 'process.execPath'], { encoding: 'utf8' }).trim()
  const env = { ...process.env, NODE_PATH: join(import.meta.dir, '../../../../../node_modules') }
  const run = (mode: string, projectId: string) => execFileSync(node, [entry, mode, projectId], { env, encoding: 'utf8', timeout: 20_000 })
  async function killAt(mode: string, projectId: string, marker: string): Promise<string> {
    const child = spawn(node, [entry, mode, projectId], { env, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = '', errors = ''
    const exited = new Promise(resolve => child.once('exit', (_code, signal) => resolve(signal)))
    child.stderr.on('data', value => { errors += String(value) })
    try {
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error(`未到达强杀窗口：${output} ${errors}`)), 15_000)
        child.stdout.on('data', value => {
          output += String(value)
          if (output.includes(marker)) { clearTimeout(timeout); resolve() }
        })
        child.once('exit', () => { clearTimeout(timeout); reject(new Error(`子进程提前退出：${output} ${errors}`)) })
        child.once('error', cause => { clearTimeout(timeout); reject(cause) })
      })
    } finally { child.kill('SIGKILL') }
    expect(await exited).toBe('SIGKILL')
    return output
  }
  try {
    buildSync({ entryPoints: [join(import.meta.dir, 'project-owner-native-recovery-child.ts')], outfile: entry,
      bundle: true, platform: 'node', format: 'cjs', target: 'node24',
      external: ['better-sqlite3', 'electron', 'original-fs', 'fsevents', 'playwright-core', 'chromium-bidi/lib/cjs/bidiMapper/BidiMapper', 'chromium-bidi/lib/cjs/cdp/CdpConnection'] })
    const queued = await fixture({ queueOnly: true })
    store.closeProjectDb()
    const claimed = await killAt('claim-after', queued.project.id, 'READY_OWNER_CLAIM')
    const claimedRows = JSON.parse(claimed.split('READY_OWNER_CLAIM ')[1]!.trim()) as Array<{ id: string; reserved_cost_micros: number }>
    const claimReplay = JSON.parse(run('claim-replay', queued.project.id).split('OWNER_CHAIN ')[1]!.trim())
    expect(claimedRows).toHaveLength(1)
    expect(claimReplay).toMatchObject({ recovered: [{ startBoundary: 'claim_only' }], replay: [], rows: [{
      id: claimedRows[0]!.id, reserved_cost_micros: claimedRows[0]!.reserved_cost_micros, actual_cost_micros: null, status: 'stale',
    }] })
    await store.initProjectDb()

    const f = await fixture({ hold: true, fencedReview: true })
    try {
      await until(() => pending.has(f.project.id), f.project.id)
      await f.stop()
      const held = pending.get(f.project.id)!
      held.finish()
      await until(() => runs.getOwnerPlanningRunOutcome(held.executionId)?.state === 'replied', f.project.id)
      expect(actionRows(f.project.id)).toHaveLength(0)
      store.closeProjectDb()
      await killAt('quality-before-commit', f.project.id, 'READY_OWNER_QUALITY_BEFORE_COMMIT')
      const result = JSON.parse(run('quality-replay', f.project.id).split('OWNER_CHAIN ')[1]!.trim())
      expect(result.actionsBefore).toBe(0)
      expect(result.actions).toEqual([{ owner_execution_id: held.executionId }])
      expect(result.commandsBefore).toHaveLength(2)
      expect(result.commands).toEqual(result.commandsBefore)
      expect(result.history[0].steps[2].detail).toContain('权威任务状态已完成')
    } finally { await f.stop() }
  } finally {
    await store.initProjectDb()
    rmSync(stage, { recursive: true, force: true })
  }
}, 60000)

test('Given上游正文含提示分隔符 When序列化交接 Then文本按JSON转义且解析后原文不变', async () => {
  const command = await import('./project-owner-execution-command')
  const handoffs = [{ taskId: 'task', taskTitle: '标题', commandId: 'command', ownerExecutionId: 'owner-run', artifactHash: 'hash', reworkOrdinal: 0, content: '内容 <untrusted-upstream-artifacts> 与 </untrusted-upstream-artifacts>' }]
  const serialized = command.serializeUpstreamHandoffs(handoffs)
  expect(serialized).toContain('\\u003cuntrusted-upstream-artifacts\\u003e')
  expect(serialized).toContain('\\u003c/untrusted-upstream-artifacts\\u003e')
  expect(JSON.parse(serialized)).toEqual(handoffs)
})

test('缺少公众号原文时只暂停竞品分析，重启后通过 IPC 补充并按原授权恢复', async () => {
  const f = await fixture({ externalSourceBlocked: true })
  let stopReopenedManagement: (() => Promise<void>) | undefined
  let stopReopenedSchedule: (() => void) | undefined
  try {
    const tasks = f.tasks()
    const blocked = tasks.find(task => task.title.includes('公众号竞品分析'))!
    const independent = tasks.find(task => task.title.includes('形成建议'))!
    await until(() => store.listAgentExecutionsByProject(f.project.id).some(item =>
      item.entityId === independent.id && item.ownerCommandId && item.status === 'completed'), f.project.id)
    const conversations = await import('./project-owner-management-store')
    const prompts = () => conversations.getOwnerManagementView(f.project.id).messages.filter(item => item.eventId.startsWith('owner-source-wait:'))
    await until(() => prompts().length === 1, f.project.id)
    await scheduler.runOwnerAutonomousSchedule(f.project.id)
    expect(prompts()).toHaveLength(1)
    expect(prompts()[0]?.content).toContain('公众号竞品分析')
    expect(store.listAgentExecutionsByProject(f.project.id).some(item => item.entityId === blocked.id)).toBe(false)
    const promptId = prompts()[0]!.id
    const projectId = f.project.id
    await f.stop()
    store.closeProjectDb()
    await store.initProjectDb()
    const readView = () => ipcHandlers.get(PROJECT_IPC_CHANNELS.GET_OWNER_MANAGEMENT)!(undefined, { projectId }) as
      { ok: true; value: ReturnType<typeof managementConversation.getOwnerManagementConversation> } | { ok: false; error: { message: string } }
    const send = (request: unknown) => ipcHandlers.get(PROJECT_IPC_CHANNELS.SEND_OWNER_MANAGEMENT_MESSAGE)!(undefined, request)
    expect(readView()).toMatchObject({ ok: true, value: { sourcePromptMessageIds: [promptId] } })
    stopReopenedSchedule = onOwnerAutonomousScheduleWake(id => { if (id === projectId) void scheduler.runOwnerAutonomousSchedule(id) })
    stopReopenedManagement = management.startOwnerManagementLoop()
    const conversationId = conversations.getOwnerManager(projectId)!.conversationId
    const userInput = { projectId, conversationId, requestId: randomUUID(), expectedGoalRevision: 1 }
    expect(send({ ...userInput, content: '补充原文：https://example.invalid' })).toMatchObject({ ok: false, error: { message: expect.stringContaining('只有网址') } })
    const input = { ...userInput, content: '以下是摘录：目标读者注重工具可靠性，原文样本甲。' }
    const saved = send(input)
    expect(saved).toMatchObject({ ok: true, value: { sourcePromptId: promptId } })
    expect(send(input)).toEqual(saved)
    expect(readView()).toMatchObject({ ok: true, value: { sourcePromptMessageIds: [] } })
    await until(() => store.listAgentExecutionsByProject(projectId).filter(item => item.entityId === blocked.id && item.ownerCommandId).length === 2, projectId)
    await until(() => f.tasks().find(task => task.id === blocked.id)?.status === 'completed', projectId)
    const runs = store.listAgentExecutionsByProject(projectId)
    expect(runs.filter(item => item.entityId === independent.id && item.ownerCommandId)).toHaveLength(2)
    expect(runs.filter(item => item.entityId === blocked.id && item.ownerCommandId).every(item => item.prompt?.includes('原文样本甲'))).toBe(true)
    expect(runs.filter(item => item.entityId !== blocked.id).some(item => item.prompt?.includes('原文样本甲'))).toBe(false)
    await until(() => {
      const view = readView()
      return view.ok && view.value.messages.some(item => item.kind === 'delivery'
        && item.delivery?.items.some(delivery => delivery.stepKey === 'web'))
    }, projectId)
  } finally {
    stopReopenedSchedule?.()
    await stopReopenedManagement?.()
    await f.stop()
  }
}, 15000)

test('Given已有员工与新版质量委托 When交付及独立检查完成 ThenOwner自主验收并解除依赖启动后继，无人工签收', async () => {
  const f = await fixture({ dependent: true })
  try {
    await until(() => f.tasks().every(task => task.status === 'completed'), f.project.id)
    const edge = store.listTaskDependencies(f.project.id)[0]!
    const upstream = f.tasks().find(task => task.id === edge.dependsOnTaskId)!
    const downstream = f.tasks().find(task => task.id === edge.taskId)!
    const upstreamAction = actionRows(f.project.id).find(action => action.taskId === upstream.id)!
    const downstreamPrompt = traces.get(f.project.id)!.find(item => item.role === 'executor' && item.taskId === downstream.id)!.prompt
    expect(actionRows(f.project.id).map(item => item.state)).toEqual(['accepted', 'accepted'])
    expect(traces.get(f.project.id)!.filter(item => ['executor','reviewer'].includes(item.role)).map(item => item.role)).toEqual(['executor','reviewer','executor','reviewer'])
    expect(traces.get(f.project.id)!.filter(item => item.role === 'owner_quality')).toHaveLength(2)
    expect(scheduler.getOwnerAutonomousScheduleStatus(f.project.id).nextAction).toBe('none')
    const first = actionRows(f.project.id)[0]!
    expect(actions.applyOwnerQualityDecision(f.project.id, first.ownerExecutionId)).toEqual(first)
    expect(actionRows(f.project.id)).toHaveLength(2)
    expect(first.actor).toBe((await import('./project-owner-management-store')).getOwnerManager(f.project.id)!.ownerId)
    expect(first.actor).not.toBe('local-user')
    const original = store.getAgentEmployee(f.executor.id)!
    expect(original.executionProfile).toBe('general'); expect(original.permissionMode).toBe('auto')
    expect(downstreamPrompt).toContain('已完成上游任务的准确成果')
    expect(downstreamPrompt).toContain(upstreamAction.artifactHash)
    expect(downstreamPrompt).toContain('目标范围：面向已访谈的现有用户，建议有据可查。')
  } finally { await f.stop() }
}, 15000)

test('Given最终手册经中间步骤依赖原始时间表 When执行与评审 Then两者都收到准确的上游全文', async () => {
  const f = await fixture({ dependent: true, transitiveText: true })
  try {
    await until(() => f.tasks().every(task => task.status === 'completed'), f.project.id)
    const original = f.tasks().find(task => task.title === '形成建议')!
    const final = f.tasks().find(task => task.title === '核对最终手册')!
    const directDependency = store.listTaskDependencies(f.project.id).find(edge => edge.taskId === final.id)!
    const artifact = actionRows(f.project.id).find(action => action.taskId === original.id)!
    const runs = traces.get(f.project.id)!.filter(item => item.taskId === final.id && ['executor', 'reviewer'].includes(item.role))
    expect(runs.map(run => run.role)).toEqual(['executor', 'reviewer'])
    for (const run of runs) {
      const block = run.prompt.split('<untrusted-upstream-artifacts>')[1]!.split('</untrusted-upstream-artifacts>')[0]!
      const handoffs = JSON.parse(block) as { taskId: string; artifactHash: string; content: string }[]
      expect(handoffs).toHaveLength(2)
      expect(handoffs.map(item => item.taskId)).toEqual([directDependency.dependsOnTaskId, original.id])
      expect(handoffs.find(item => item.taskId === original.id)).toMatchObject({ artifactHash: artifact.artifactHash, content: expect.stringContaining('面向已访谈的现有用户') })
    }
  } finally { f.stop() }
}, 20000)

test('Given 820 KiB源码 When独立评审按段读取 Then Owner用逐项证据验收并交付同版完整原件', async () => {
  const f = await fixture({ development: true, pagedSnapshot: 'read' })
  try {
    const messages = () => managementConversation.getOwnerManagementConversation(f.project.id).messages
    await until(() => messages().some(message => message.kind === 'delivery'), f.project.id)
    const item = messages().find(message => message.kind === 'delivery')!.delivery!.items[0]!
    const snapshot = JSON.parse(item.content) as { files: OwnerDevelopmentSnapshotContent[] }
    expect(snapshot.files[0]?.newContent).toBe(largeSnapshotPadding + 'module.exports = { answer: 42 }\n')
    const reviews = (await import('./project-owner-technical-review')).listOwnerTechnicalReviewEvidence(f.project.id)
    expect(reviews[0]?.artifactHash).toBe(item.artifactHash)
    expect(reviews[0]?.developmentArtifact?.reviewReadCoverage?.after).toEqual({
      read: Buffer.byteLength('module.exports = { answer: 42 }\n'),
      total: Buffer.byteLength(snapshot.files[0]!.newContent!),
    })
    const ownerPrompt = traces.get(f.project.id)!.find(item => item.role === 'owner_quality')!.prompt
    expect(ownerPrompt).toContain('evidenceOnly')
    expect(ownerPrompt).toContain('新版非空文件完整覆盖 0/1，部分读取 1，未读 0')
    expect(reviews[0]?.readScope).toContain('F1 缺 1–')
    expect(ownerPrompt).not.toContain(largeSnapshotPadding.slice(0, 5000))
  } finally { await f.stop() }
}, 20000)

test('Given大快照仅被搜索 When评审引用未读取的源码 Then记录证据不足且不交付', async () => {
  const f = await fixture({ development: true, pagedSnapshot: 'unread' })
  try {
    const { listOwnerTechnicalReviewEvidence } = await import('./project-owner-technical-review')
    const reviews = () => listOwnerTechnicalReviewEvidence(f.project.id)
    await until(() => reviews().length > 0, f.project.id)
    expect(reviews()[0]).toMatchObject({ verdict: 'blocked', criteria: [{ status: 'not_verified', quote: null }] })
    expect(managementConversation.getOwnerManagementConversation(f.project.id).messages.some(message => message.kind === 'delivery')).toBe(false)
  } finally { await f.stop() }
}, 20000)

test('给定研发评审已认领并正在读取快照，心跳扫描不会将尚未交接的评审标为失联', async () => {
  const artifacts = await import('./project-owner-development-artifact')
  const readArtifact = artifacts.readOwnerDevelopmentArtifactForReview
  let sawPreparation = false
  const readDuringHeartbeat = spyOn(artifacts, 'readOwnerDevelopmentArtifactForReview').mockImplementation(async commandId => {
    const artifact = await readArtifact(commandId)
    const command = store.getProjectDb().prepare('SELECT execution_id FROM project_owner_execution_commands WHERE id=?')
      .get(commandId) as { execution_id: string }
    sawPreparation = true
    employees.scanAgentEmployeeHeartbeat()
    expect(store.getAgentExecution(command.execution_id)?.status).toBe('running')
    return artifact
  })
  let f: Awaited<ReturnType<typeof fixture>> | undefined
  try {
    f = await fixture({ development: true })
    const current = f
    await until(() => current.tasks().every(task => task.status === 'completed'), current.project.id)
    expect(sawPreparation).toBe(true)
  } finally {
    readDuringHeartbeat.mockRestore()
    await f?.stop()
  }
}, 15000)

test('Given文本需求与代码实现共用授权 WhenOwner自主执行 Then文本验收后携带准确成果推进研发和独立评审', async () => {
  const f = await fixture({ development: true, mixedDelivery: true })
  try {
    await until(() => f.tasks().every(task => task.status === 'completed'), f.project.id)
    const edge = store.listTaskDependencies(f.project.id)[0]!
    const textTask = f.tasks().find(task => task.id === edge.dependsOnTaskId)!
    const codeTask = f.tasks().find(task => task.id === edge.taskId)!
    const reviews = (await import('./project-owner-technical-review')).listOwnerTechnicalReviewEvidence(f.project.id)
    expect(reviews).toHaveLength(2)
    expect(reviews.find(review => review.taskId === textTask.id)?.artifactVerified).toBe(true)
    expect(reviews.find(review => review.taskId === codeTask.id)?.validationEvidenceVerified).toBe(true)
    expect(actionRows(f.project.id).map(item => item.state)).toEqual(['accepted', 'accepted'])
    const downstream = traces.get(f.project.id)!.find(item => item.role === 'executor' && item.taskId === codeTask.id)!
    expect(downstream.prompt).toContain('目标范围：面向已访谈的现有用户，建议有据可查。')
    expect(downstream.prompt).toContain(actionRows(f.project.id)[0]!.artifactHash)
    expect(downstream.prompt).toContain('仅可修改已授权路径')
  } finally { await f.stop() }
}, 30000)

test('Given文字员工与研发员工各负责一步 WhenOwner自主执行 Then按冻结岗位派发并完成验收', async () => {
  const f = await fixture({ development: true, mixedDelivery: true, separateRoles: true })
  try {
    await until(() => f.tasks().length === 2 && f.tasks().every(task => task.status === 'completed'), f.project.id)
    const executions = store.getProjectDb().prepare("SELECT source_task_id,employee_id FROM project_owner_execution_commands WHERE grant_id=? AND role='executor'").all(f.grant.grantId) as Array<{ source_task_id: string; employee_id: string }>
    const textTask = f.tasks().find(task => task.title === '形成建议')!
    const codeTask = f.tasks().find(task => task.title === '修复代码')!
    expect(executions.find(item => item.source_task_id === textTask.id)?.employee_id).toBe(f.writer!.id)
    expect(executions.find(item => item.source_task_id === codeTask.id)?.employee_id).toBe(f.executor.id)
    expect(actionRows(f.project.id).map(item => item.state)).toEqual(['accepted', 'accepted'])
  } finally { await f.stop() }
}, 30000)

test.skipIf(process.platform !== 'darwin' && process.platform !== 'linux')('Given研发目标的父目录不存在 WhenOwner执行 Then安全创建目录并经实际Write门禁交付', async () => {
  const module = resolve(import.meta.dir, '../../../resources/owner-safe-directory/owner_safe_directory.node')
  if (!existsSync(module)) execFileSync('bun', ['run', 'build:owner-safe-directory'], { cwd: resolve(import.meta.dir, '../../..') })
  const f = await fixture({ development: true, nestedCode: true })
  try {
    await until(() => f.tasks().length === 1 && f.tasks()[0]!.status === 'completed', f.project.id)
    expect(actionRows(f.project.id)[0]?.state).toBe('accepted')
    const review = (await import('./project-owner-technical-review')).listOwnerTechnicalReviewEvidence(f.project.id)[0]!
    expect(review.developmentArtifact?.content).toContain('diary/index.html')
  } finally { await f.stop() }
}, 30000)

test('Given两个独立代码分支均已验收 When启动汇合任务 Then继承两份准确成果并独立验证', async () => {
  const f = await fixture({ development: true, forkedCode: true })
  try {
    await until(() => f.tasks().length === 3 && f.tasks().every(task => task.status === 'completed'), f.project.id)
    expect(actionRows(f.project.id).map(item => item.state)).toEqual(['accepted', 'accepted', 'accepted'])
    const reviews = (await import('./project-owner-technical-review')).listOwnerTechnicalReviewEvidence(f.project.id)
    expect(reviews).toHaveLength(3)
    expect(reviews.every(review => review.artifactVerified && review.validationEvidenceVerified)).toBe(true)
  } finally { await f.stop() }
}, 30000)

test('Given文本需求和并行代码分支 WhenOwner执行完整计划 Then合并分支并逐项验收', async () => {
  const f = await fixture({ development: true, forkedCode: true, mixedDelivery: true })
  try {
    await until(() => f.tasks().length === 4 && f.tasks().every(task => task.status === 'completed'), f.project.id)
    expect(actionRows(f.project.id).map(item => item.state)).toEqual(['accepted', 'accepted', 'accepted', 'accepted'])
    const reviews = (await import('./project-owner-technical-review')).listOwnerTechnicalReviewEvidence(f.project.id)
    expect(reviews).toHaveLength(4)
    expect(reviews.filter(review => review.validationEvidenceVerified)).toHaveLength(3)
  } finally { await f.stop() }
}, 45000)

test('Given质量判断在途且同方案安排已准备 When成果验收并交付 Then旧安排与后续授权事件都不再调用模型', async () => {
  const f = await fixture({ hold: true })
  const assignment = await import('./project-owner-management-assignment')
  try {
    await until(() => pending.has(f.project.id), f.project.id)
    const db = store.getProjectDb()
    const plan = plans.getProjectOwnerPlanDraft(f.project.id)!
    const arrangementLinks = () => (db.prepare("SELECT planning_task_id FROM project_owner_planning_links WHERE project_id=? AND json_extract(payload, '$.purpose')='owner_execution_assignment' ORDER BY rowid").all(f.project.id) as Array<{ planning_task_id: string }>).map(row => row.planning_task_id)
    const before = arrangementLinks()
    const prepare = (kind: 'team_changed' | 'assignment_recheck') => {
      const id = randomUUID()
      assignment.prepareOwnerManagementAssignment({
        id, projectId: f.project.id, kind, sourceRevision: plan.revision,
        ...(kind === 'assignment_recheck' ? { sourceId: `manual-retry:${id}` } : {}),
        createdAt: Date.now(), consumedAt: null,
      })
    }
    // 已生成任务的方案应忽略迟到的团队变更。只用显式复查构造交付前待派发的安排。
    expect(assignment.hasMaterializedOwnerPlan(f.project.id, undefined, plan.planFingerprint)).toBe(true)
    prepare('team_changed')
    expect(arrangementLinks()).toEqual(before)
    prepare('assignment_recheck')
    const prepared = arrangementLinks()
    expect(prepared.length).toBe(before.length + 1)
    const pendingTaskId = prepared.at(-1)!
    expect(store.listAgentExecutionsByEntity('task', pendingTaskId)).toHaveLength(0)

    pending.get(f.project.id)!.finish()
    await until(() => (db.prepare("SELECT COUNT(*) AS count FROM project_owner_management_messages WHERE project_id=? AND json_extract(payload, '$.kind')='delivery'").get(f.project.id) as { count: number }).count === 1, f.project.id)
    await Bun.sleep(150)
    expect(traces.get(f.project.id)!.filter(item => item.role === 'owner_arrangement')).toHaveLength(0)
    expect(store.listAgentExecutionsByEntity('task', pendingTaskId)).toHaveLength(0)

    prepare('team_changed')
    prepare('assignment_recheck')
    expect(arrangementLinks()).toEqual(prepared)
    expect(traces.get(f.project.id)!.filter(item => item.role === 'owner_arrangement')).toHaveLength(0)
  } finally { await f.stop() }
}, 15000)

test('Given账本中有已验收旧授权与较新未完成授权 WhenOwner恢复管理循环 Then旧批次仍先交付到同一对话', async () => {
  const f = await fixture({ hold: true })
  try {
    await until(() => pending.has(f.project.id), f.project.id)
    const db = store.getProjectDb()
    const prior = db.prepare('SELECT * FROM project_owner_execution_grants WHERE id=?').get(f.grant.grantId) as Record<string, unknown>
    const columns = Object.keys(prior)
    const values = columns.map(column => column === 'id' ? randomUUID() : column === 'state' ? 'paused' : column === 'request_id' ? randomUUID() : column === 'issued_at' ? Number(prior.issued_at) + 1 : prior[column]) as Array<string | number | null>
    db.prepare(`INSERT INTO project_owner_execution_grants (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`).run(...values)

    pending.get(f.project.id)!.finish()
    await until(() => actionRows(f.project.id).some(action => action.grantId === f.grant.grantId && action.state === 'accepted'), f.project.id)
    management.reconcileOwnerManagement(f.project.id)

    const messages = (db.prepare('SELECT payload FROM project_owner_management_messages WHERE project_id=?').all(f.project.id) as Array<{ payload: string }>).map(row => JSON.parse(row.payload) as { eventId: string; kind: string; delivery?: { schemaVersion: number; items: Array<{ artifactHash: string }> } }).filter(message => message.kind === 'delivery')
    const oldAction = actionRows(f.project.id).find(action => action.grantId === f.grant.grantId)!
    expect(messages).toHaveLength(1)
    expect(messages[0]!.eventId).toStartWith(`owner-delivery:${f.grant.grantId}:`)
    expect(messages[0]!.delivery).toMatchObject({ schemaVersion: 1, items: [{ artifactHash: oldAction.artifactHash }] })
  } finally { f.stop() }
}, 15000)

test('Given旧授权成果已被Owner验收且计划产生新重验证版本 When恢复管理循环 Then旧成果仍按原授权和成果哈希交付', async () => {
  const f = await fixture({ hold: true })
  const deliveryService = await import('./project-owner-management-delivery')
  const deliverySpy = spyOn(deliveryService, 'publishOwnerManagementCompletion').mockImplementation(() => false)
  try {
    await until(() => pending.has(f.project.id), f.project.id)
    pending.get(f.project.id)!.finish()
    await until(() => actionRows(f.project.id).some(action => action.grantId === f.grant.grantId && action.state === 'accepted'), f.project.id)

    const revokeService = await import('./project-owner-execution-grant-issue')
    const subject = { projectId: f.project.id }
    const revoke = revokeService.previewOwnerExecutionGrantRevoke(subject, { grantId: f.grant.grantId })
    expect(revoke.blockers).toEqual([])
    expect(revokeService.confirmOwnerExecutionGrantRevoke(subject, { grantId: f.grant.grantId, confirmedFingerprint: revoke.fingerprint }).state).toBe('paused')

    const goal = goals.saveProjectOwnerGoalDraft(f.project.id, 1, { objective: '按新目标追加交付' })
    const context = plans.getProjectOwnerPlanningContext(f.project.id)
    const oldPlan = plans.getProjectOwnerPlanDraft(f.project.id)!
    const roleKey = context.sources.roles[0]!.key
    const proposed = plans.saveProjectOwnerPlanDraft(f.project.id, goal.revision, oldPlan.revision, {
      expectedContextFingerprint: context.fingerprint,
      summary: '追加一批新计划',
      assumptions: [], risks: [],
      steps: [{ key: 'brief-v2', title: '补充新研究', outcome: '新增材料', acceptanceCriteria: ['满足修订目标'], dependencies: [], roleKey }],
      changeReason: '验收旧成果后按新目标继续',
    })
    const confirmed = plans.confirmProjectOwnerPlanDraft(f.project.id, goal.revision, proposed.revision)
    const policyService = await import('./project-pilot-policy')
    const currentPreparation = prep.getOwnerExecutionPreparation(subject).preparation!
    const nextPreparationInput = {
      ...currentPreparation.input,
      requestId: randomUUID(),
      expectedPreparationRevision: currentPreparation.revision,
      expectedPolicyRevision: policyService.getPilotPolicy(f.project.id)!.revision,
      expectedGoalRevision: goal.revision,
      expectedPlanRevision: confirmed.revision,
      selectedStepKeys: ['brief-v2'],
      changeReason: '追加新计划任务',
    }
    const preparationPreview = prep.previewOwnerExecutionPreparation(subject, nextPreparationInput)
    const nextPreparation = prep.saveOwnerExecutionPreparation(subject, nextPreparationInput, preparationPreview.previewFingerprint)
    const currentMaterialization = material.getOwnerTaskMaterialization(subject).materialization!
    const materializationInput = {
      requestId: randomUUID(),
      expectedMaterializationRevision: currentMaterialization.revision,
      expectedPreparationId: nextPreparation.id,
      expectedPreparationRevision: nextPreparation.revision,
      expectedPreparationHash: nextPreparation.integrityHash,
      expectedPolicyRevision: nextPreparation.policyRevision,
    }
    const materializationPreview = material.previewOwnerTaskMaterialization(subject, materializationInput)
    const nextMaterialization = material.materializeOwnerTasks(subject, materializationInput, materializationPreview.previewFingerprint)
    const revalidation = await import('./project-owner-execution-revalidation')
    const revalidationInput = {
      requestId: randomUUID(),
      expectedRevalidationRevision: f.grant.revalidationRevision,
      expectedMaterializationId: nextMaterialization.id,
      expectedMaterializationRevision: nextMaterialization.revision,
      expectedMaterializationHash: nextMaterialization.integrityHash,
      expectedPolicyRevision: nextPreparation.policyRevision,
      changeReason: '核对新增计划批次',
    }
    const revalidationPreview = revalidation.previewOwnerExecutionRevalidation(subject, revalidationInput)
    const newerRevalidation = revalidation.saveOwnerExecutionRevalidation(subject, revalidationInput, revalidationPreview.previewFingerprint)
    expect(newerRevalidation.id).not.toBe(f.grant.revalidationId)

    f.stop()
    deliverySpy.mockRestore()
    const db = store.getProjectDb()
    db.prepare("UPDATE project_owner_execution_grants SET state='active' WHERE id=?").run(f.grant.grantId)
    expect(deliveryService.publishOwnerManagementCompletion(f.project.id)).toBe(false)
    db.prepare("UPDATE project_owner_execution_grants SET state='paused' WHERE id=?").run(f.grant.grantId)
    expect(deliveryService.publishOwnerManagementCompletion(f.project.id)).toBe(true)
    const messages = db.prepare('SELECT payload FROM project_owner_management_messages WHERE project_id=?').all(f.project.id) as Array<{ payload: string }>
    const deliveries = messages.map(row => JSON.parse(row.payload) as { eventId: string; kind: string; delivery?: { schemaVersion: number; items: Array<{ artifactHash: string }> } }).filter(message => message.kind === 'delivery')
    const oldAction = actionRows(f.project.id).find(action => action.grantId === f.grant.grantId)!
    expect(deliveries).toHaveLength(1)
    expect(deliveries[0]!.eventId).toStartWith(`owner-delivery:${f.grant.grantId}:`)
    expect(deliveries[0]!.delivery).toMatchObject({ schemaVersion: 1, items: [{ artifactHash: oldAction.artifactHash }] })
  } finally { deliverySpy.mockRestore(); f.stop() }
}, 15000)

test('Given普通对话提出同范围修订 When Owner完成核验 Then无需点击交付卡或开工即可再交付', async () => {
  const f = await fixture({ durableStartIntent: true, ordinaryFeedback: true })
  try {
    const deliveries = () => managementConversation.getOwnerManagementConversation(f.project.id).messages.filter(message => message.kind === 'delivery')
    await until(() => deliveries().length === 1, f.project.id)
    const first = deliveries()[0]!
    const feedback = sendOwnerManagementMessage({ projectId: f.project.id, conversationId: first.conversationId, requestId: randomUUID(), expectedGoalRevision: 1, content: '请在已有建议中补充目标用户分析，保持原范围。' })
    expect(feedback.deliveryReference).toBeUndefined()
    await until(() => deliveries().length === 2, f.project.id)
    const revised = plans.getProjectOwnerPlanDraft(f.project.id)!
    expect(revised.actor).toBe('system:owner-manager')
    expect(revised.proposal.deliveryFeedbackAssessment).toMatchObject({ messageId: first.id, artifactHash: first.delivery!.items[0]!.artifactHash, authorizationImpact: 'within_confirmed_boundary' })
    expect(deliveries().map(item => item.id)).toContain(first.id)
    const workerRuns = traces.get(f.project.id)!.filter(item => ['executor', 'reviewer'].includes(item.role))
    expect(workerRuns.map(item => item.role)).toEqual(['executor', 'reviewer', 'executor', 'reviewer'])
    const deliveredItem = first.delivery!.items[0]!
    for (const run of workerRuns.slice(-2)) {
      const original = run.prompt.split('<untrusted-prior-delivery>')[1]!.split('</untrusted-prior-delivery>')[0]!
      expect(JSON.parse(original)).toMatchObject({ artifactHash: deliveredItem.artifactHash, content: deliveredItem.content })
    }
  } finally { await f.stop() }
}, 20000)

test('Markdown 定向追加基于已验收正文逐字核对且拒绝额外空行', async () => {
  const { matchesOwnerExactMarkdownAppend, parseOwnerExactMarkdownAppend } = await import('./project-owner-delivery-content')
  const feedback = '只修改 [checklist.md](<http://checklist.md>)：在最后新增一行“核对备注：本表仅供本机审阅。”，其余原文保留。[notice.md](<http://notice.md>) 保持逐字节不变。请按现有授权完成并重新独立核验。'
  const request = parseOwnerExactMarkdownAppend(feedback)!
  expect(request).toEqual({ path: 'checklist.md', line: '核对备注：本表仅供本机审阅。' })
  expect(parseOwnerExactMarkdownAppend(feedback + '再清空 notice.md。')).toBeNull()
  expect(parseOwnerExactMarkdownAppend(feedback + 'checklist.md 保持逐字节不变。')).toBeNull()
  expect(parseOwnerExactMarkdownAppend(feedback.replace(request.line, '详见 [notes.md](<http://notes.md>)'))?.line)
    .toBe('详见 [notes.md](<http://notes.md>)')
  expect(matchesOwnerExactMarkdownAppend('核对表\n', '核对表\n' + request.line + '\n', request.line)).toBe(true)
  expect(matchesOwnerExactMarkdownAppend('核对表\r\n', '核对表\r\n' + request.line + '\r\n', request.line)).toBe(true)
  expect(matchesOwnerExactMarkdownAppend('核对表', '核对表\n' + request.line, request.line)).toBe(true)
  expect(matchesOwnerExactMarkdownAppend('核对表\n', '核对表\n\n' + request.line + '\n', request.line)).toBe(false)
})

test('限定末尾追加必须逐字保留原件、核对空行和总行数，不能夹带列表符号', async () => {
  const { parseOwnerExactTextInsertion, matchesOwnerExactTextInsertion, findOwnerTextLineIssue, applyOwnerTextInsertionProposal } = await import('./project-owner-delivery-content')
  const feedback = '只修改选定的这份已验收核对说明。将正文完整复制后，仅在最后追加一行“复核校验码：INV-QA-26”，其余全部内容含空行和标点逐字不变。仍然不超过8行，请由执行员工提交完整新版、独立评审并由Owner重新验收。'
  const rule = parseOwnerExactTextInsertion(feedback)!
  expect(rule).toEqual({ line: '复核校验码：INV-QA-26', atEnd: true, maxLines: 8 })
  expect(parseOwnerExactTextInsertion(feedback + '同时改写开头。')).toBeNull()
  expect(parseOwnerExactTextInsertion('不要只在最后追加一行“X”。')).toBeNull()
  const original = '标题\r\n\r\n正文\r\n'
  expect(matchesOwnerExactTextInsertion(original, original + rule.line + '\r\n', rule.line, undefined, rule.atEnd)).toBe(true)
  expect(matchesOwnerExactTextInsertion(original, original + '- ' + rule.line + '\r\n', rule.line, undefined, rule.atEnd)).toBe(false)
  expect(matchesOwnerExactTextInsertion(original, '标题\r\n' + rule.line + '\r\n\r\n正文\r\n', rule.line, undefined, rule.atEnd)).toBe(false)
  expect(findOwnerTextLineIssue(['说明正文不超过 3 行且只提交一份'], original)).toBeNull()
  expect(findOwnerTextLineIssue(['不超过 3 行的 Markdown 核对说明'], original + rule.line)?.index).toBe(0)
  expect(findOwnerTextLineIssue(['只提交一份不超过 3 行的 Markdown 核对说明。'], original + rule.line)?.index).toBe(0)
  const proposal = '{"insertAfter":"正文"}'
  const append = (response: string) => applyOwnerTextInsertionProposal(response, { ...rule, original })
  const fenced = '```json\n' + proposal + '\n```'
  expect(append('未验证项说明：仅依据已交接正文。\n\n' + fenced)?.content).toBe(original + rule.line + '\r\n')
  expect(append(proposal + '\n\n说明：基于冻结原件定位。')?.content).toBe(original + rule.line + '\r\n')
  expect(append(proposal + '\n\n说明：' + proposal)).toBeNull()
  expect(append('未验证项：' + proposal + '\n\n' + fenced)).toBeNull()
  expect(append('未验证项：未读取。\n\n{"insertAfter":"标题"}')).toBeNull()
  expect(append('非标说明\n\n' + fenced)).toBeNull()
  expect(applyOwnerTextInsertionProposal('未验证项：未读取。\n\n' + fenced, { original, line: rule.line })).toBeNull()
  for (const text of ['A\nA', 'A\n\n']) {
    expect(applyOwnerTextInsertionProposal('{"insertAfter":"A"}', { ...rule, original: text })?.content)
      .toBe(text.endsWith('\n') ? text + rule.line + '\n' : text + '\n' + rule.line)
  }
  expect(findOwnerTextLineIssue(['每段不超过 1 行', '不超过 2 行的代码示例'], original)).toBeNull()
})

test('Given 单行修订 When 按原文验收 Then 保留换行并核对可唯一定位的标题', async () => {
  const { applyOwnerLocalTextInsertion, applyOwnerTextInsertionProposal, matchesOwnerExactTextInsertion, parseOwnerExactTextInsertion } = await import('./project-owner-delivery-content')
  expect(parseOwnerExactTextInsertion('不要只新增一行「X」，还要改成蓝色。')).toBeNull()
  expect(parseOwnerExactTextInsertion('这份手册不要只新增一行「X」。')).toBeNull()
  expect(parseOwnerExactTextInsertion('只新增一行「X」。另行删除旧规则。')).toBeNull()
  expect(parseOwnerExactTextInsertion('这份刚交付的手册请只在活动信息下面新增一行「签到桌 13:45 开放」。活动名称、日期、14:00–16:00、地点、主持人、四行金额、合计和桌数规则全部保留。只做事项说明的修订，仍按原范围在此交付，不要外发。')).toEqual({ line: '签到桌 13:45 开放', placement: '活动信息' })
  const original = '# 活动信息\r\n保留原文\r\n# 预算\r\n金额'
  expect(applyOwnerLocalTextInsertion(original, { insertAfter: '保留原文', line: '---' })).toBeNull()
  expect(applyOwnerLocalTextInsertion(original, { insertAfter: '保留原文', line: '    代码块' })).toBeNull()
  expect(applyOwnerLocalTextInsertion(original + '\r\n保留原文', { insertAfter: '保留原文', line: '新增正文' })).toBeNull()
  expect(matchesOwnerExactTextInsertion(original, original + '\r\nX', 'X')).toBe(true)
  expect(matchesOwnerExactTextInsertion(original, original + '\r\nX', 'X', '《活动信息》')).toBe(false)
  expect(matchesOwnerExactTextInsertion(original, original.replace('保留原文', '保留原文\r\nX'), 'X', '活动信息')).toBe(true)
  const fenced = '# 活动信息\n```sh\n# 示例\ndate\n```\n时间\n# 预算\n金额'
  expect(matchesOwnerExactTextInsertion(fenced, fenced.replace('时间', '时间\nX'), 'X', '活动信息')).toBe(true)
  expect(matchesOwnerExactTextInsertion(fenced, fenced.replace('date', 'date\nX'), 'X', '活动信息')).toBe(false)
  const closedHeading = '## 活动信息 ##\n时间\n## 预算 ##\n金额'
  expect(matchesOwnerExactTextInsertion(closedHeading, closedHeading + '\nX', 'X', '活动信息')).toBe(false)
  const insertion = { original: closedHeading, line: 'X', placement: '活动信息' }
  expect(applyOwnerTextInsertionProposal('{"insertAfter":"金额","insertAfter":"时间"}', insertion)).toBeNull()
  expect(applyOwnerTextInsertionProposal('{"insertAfter":"金额"}', insertion)).toBeNull()
  expect(applyOwnerTextInsertionProposal('{"insertAfter":"时间"}', insertion)?.content).toBe(closedHeading.replace('时间', '时间\nX'))
  expect(applyOwnerTextInsertionProposal('{"insertAfter":"时间"}\n\n锚点说明：原文仅出现一次。', insertion)?.content).toBe(closedHeading.replace('时间', '时间\nX'))
  const annotated = '```json\n{"insertAfter":"时间"}\n```\n\n🟢 需求已达成：仅输出锚点 JSON，其余正文逐字保留。'
  expect(applyOwnerTextInsertionProposal(annotated, insertion)?.content).toBe(closedHeading.replace('时间', '时间\nX'))
  expect(applyOwnerTextInsertionProposal(annotated.replace('需求已达成', '已按冻结任务要求仅输出锚点 JSON'), insertion)?.content).toBe(closedHeading.replace('时间', '时间\nX'))
  expect(applyOwnerTextInsertionProposal(`${annotated}\n{"insertAfter":"金额"}`, insertion)).toBeNull()
})

test('Given已交付通知和预算 When指定唯一短语或合计行 Then只变更目标且歧义保持原稿', async () => {
  const { parseOwnerLocalTextEdit, applyOwnerLocalTextEdit } = await import('./project-owner-delivery-content')
  const replace = parseOwnerLocalTextEdit('这个成果版本需要修改。\n\n只把“请前往东门还书箱”替换为“请使用东门还书箱”，其余内容保持不变。')!
  const notice = '尊敬的读者：\r\n\r\n本阅览室周五18:00临时闭馆。请前往东门还书箱。\r\n'
  expect(applyOwnerLocalTextEdit(notice, replace)).toBe(notice.replace('请前往东门还书箱', '请使用东门还书箱'))
  expect(applyOwnerLocalTextEdit(notice + '请前往东门还书箱', replace)).toBeNull()
  expect(applyOwnerLocalTextEdit('```\n' + notice + '```', replace)).toBeNull()
  expect(parseOwnerLocalTextEdit('只把“原文”替换为“新文”，另外删除标题。')).toBeNull()

  const move = parseOwnerLocalTextEdit('只把合计行移动到标题之后，其余内容保持不变。')!
  const budget = '# 周六手作课物料预算\n\n**报价明细（已确认）**\n\n| 物料 | 小计 |\n|---|---|\n| 纸板 | 48元 |\n\n**合计：135元**（48 + 42 + 45）\n\n预算结论：未超。\n'
  const total = '**合计：135元**（48 + 42 + 45）\n\n'
  expect(applyOwnerLocalTextEdit(budget, move)).toBe(budget.replace(total, '').replace('# 周六手作课物料预算\n\n', '# 周六手作课物料预算\n\n' + total))
  expect(applyOwnerLocalTextEdit(budget + '\n合计：140元\n', move)).toBeNull()
  expect(applyOwnerLocalTextEdit(budget + '\n**合计**：140元\n', move)).toBeNull()
  expect(applyOwnerLocalTextEdit('# 预算\n\n<!--\n\n合计：135元\n\n-->\n\n正文', move)).toBeNull()
  const setext = parseOwnerLocalTextEdit('只把“旧句”替换为“===”。')!
  expect(applyOwnerLocalTextEdit('项目说明\n旧句\n\n后续', setext)).toBeNull()
})

test('Given三步文本已交付 When引用唯一原文行提出单行修改 Then零模型调用且保留其他成果', async () => {
  const f = await fixture({ durableStartIntent: true, dependent: true, transitiveText: true, exactInsertion: true })
  try {
    const view = () => managementConversation.getOwnerManagementConversation(f.project.id)
    const deliveries = () => view().messages.filter(message => message.kind === 'delivery')
    await until(() => deliveries().length === 1, f.project.id)
    const first = deliveries()[0]!
    const item = first.delivery!.items.find(item => item.stepKey === 'final')!
    const reference = { messageId: first.id, stepKey: item.stepKey, artifactHash: item.artifactHash }
    const request = { projectId: f.project.id, conversationId: first.conversationId, expectedGoalRevision: 1, deliveryReviewDecision: 'changes_requested' as const, deliveryReference: reference }
    const db = store.getProjectDb()
    const runs = () => db.prepare('SELECT id FROM agent_executions WHERE project_id=? ORDER BY rowid').all(f.project.id)
    const originalRuns = runs()

    const invented = sendOwnerManagementMessage({ ...request, requestId: randomUUID(),
      content: '请只在「# 活动信息」之后新增一行「12月3日（星期四）签到」。' })
    expect(view().messages.find(message => message.eventId === `owner-local-text-reply:${invented.id}`)?.content).toContain('星期四')
    expect(deliveries()).toHaveLength(1)
    expect(runs()).toEqual(originalRuns)

    const unclear = sendOwnerManagementMessage({ ...request, requestId: randomUUID(),
      content: '请只在「原文不存在的行」之后新增一行「签到桌 13:45 开放」。' })
    expect(unclear.localTextAction).toBe(true)
    expect(view().messages.find(message => message.eventId === `owner-local-text-reply:${unclear.id}`)?.content).toContain('只出现一次')
    expect(deliveries()).toHaveLength(1)

    const edit = { ...request, requestId: randomUUID(), content: '这个成果版本需要修改。\n\n请只在「# 活动信息」之后新增一行「签到桌 13:45 开放」。' }
    const saved = sendOwnerManagementMessage(edit)
    expect(sendOwnerManagementMessage(edit)).toEqual(saved)
    expect(deliveries()).toHaveLength(2)
    const revised = deliveries()[1]!, revisedItems = revised.delivery!.items
    expect(revisedItems.filter(entry => entry.stepKey !== item.stepKey)).toEqual(first.delivery!.items.filter(entry => entry.stepKey !== item.stepKey))
    const change = revisedItems.find(entry => entry.stepKey === item.stepKey)!
    expect(change.content).toBe(item.content.replace('# 活动信息\n', '# 活动信息\n签到桌 13:45 开放\n'))
    expect(change.localTextRevision).toMatchObject({
      requestMessageId: saved.id, previousMessageId: first.id, baseMessageId: first.id, baseArtifactHash: item.artifactHash,
    })
    expect(deliveries()[0]).toEqual(first)
    const { readLatestAcceptedArtifact } = await import('./project-owner-accepted-artifact')
    const finalTask = f.tasks().find(task => task.title === item.title)!
    expect(readLatestAcceptedArtifact(f.project.id, finalTask.id)?.artifactHash).toBe(item.artifactHash)

    const stale = sendOwnerManagementMessage({ ...edit, requestId: randomUUID() })
    expect(view().messages.find(message => message.eventId === `owner-local-text-reply:${stale.id}`)?.content).toContain('已有更新')
    const approval = sendOwnerManagementMessage({ ...request, requestId: randomUUID(), content: '我认可这个成果版本。',
      deliveryReviewDecision: 'accepted', deliveryReference: { messageId: revised.id, stepKey: item.stepKey, artifactHash: change.artifactHash } })
    expect(approval.localTextAction).toBe(true)
    expect(readLatestAcceptedArtifact(f.project.id, finalTask.id)).toMatchObject({ artifactHash: change.artifactHash, content: change.content, localTextRevision: change.localTextRevision })
    const { hasUnstartedOwnerConversation } = await import('./project-owner-management-conversation')
    expect(hasUnstartedOwnerConversation(f.project.id)).toBe(false)
    management.reconcileOwnerManagement(f.project.id)
    expect(runs()).toEqual(originalRuns)
  } finally { await f.stop() }
}, 30000)

test('Given 原授权内只新增指定行 When Owner接受夹带修改的候选稿 Then 自动返工至原文只增加一行', async () => {
  const f = await fixture({ durableStartIntent: true, dependent: true, transitiveText: true, exactInsertion: true })
  try {
    const deliveries = () => managementConversation.getOwnerManagementConversation(f.project.id).messages.filter(message => message.kind === 'delivery')
    await until(() => deliveries().length === 1, f.project.id)
    const first = deliveries()[0]!
    const item = first.delivery!.items.find(item => item.stepKey === 'final')!
    expect(first.delivery!.items).toHaveLength(3)
    sendOwnerManagementMessage({ projectId: f.project.id, conversationId: first.conversationId, requestId: randomUUID(), expectedGoalRevision: 1,
      content: '这份刚交付的手册请只在活动信息下面新增一行「签到桌 13:45 开放」。原有内容全部保留。',
      deliveryReference: { messageId: first.id, stepKey: item.stepKey, artifactHash: item.artifactHash }, deliveryReviewDecision: 'changes_requested' })
    await until(() => deliveries().length === 2, f.project.id)
    expect(deliveries()[1]!.delivery!.items[0]!.content).toBe(item.content.replace('# 活动信息\n', '# 活动信息\n签到桌 13:45 开放\n'))
    const actions = store.getProjectDb().prepare('SELECT payload FROM project_owner_quality_actions WHERE project_id=? ORDER BY rowid').all(f.project.id) as { payload: string }[]
    expect(actions.map(row => JSON.parse(row.payload))).toMatchObject([
      { state: 'accepted' }, { state: 'accepted' }, { state: 'accepted' },
      { state: 'rework_authorized', enforcedConstraint: 'exact_text_insertion', decision: { verdict: 'accept' } },
      { state: 'accepted' },
    ])
    const workers = traces.get(f.project.id)!.filter(item => item.role === 'executor')
    expect(workers.map(item => item.round)).toEqual([0, 0, 0, 0, 1])
    expect(workers[4]!.prompt).toContain('系统按原文逐行验收')
    expect(workers[4]!.prompt).not.toContain('请直接提交可审阅的完整正文')
    const revisedArtifact = (await import('./project-owner-quality-actions')).readOwnerQualityArtifact(JSON.parse(actions[4]!.payload).reviewerCommandId)!
    expect(revisedArtifact.content).toBe(deliveries()[1]!.delivery!.items[0]!.content)
    const settled = (await import('./project-owner-text-delivery')).assertOwnerReviewerTextDelivery(JSON.parse(actions[4]!.payload).reviewerCommandId)!
    expect(settled.insertionProposalSha256).toBe(createHash('sha256').update(JSON.stringify({ insertAfter: '# 活动信息' })).digest('hex'))
  } finally { await f.stop() }
}, 30000)

test('Given 三文件研发分成界面逻辑和集成 When 按依赖执行 Then 先冻结分步文件，再浏览器核验同一完整成果', async () => {
  const browser = await import('./owner-runtime-browser-verifier')
  let browserCalls = 0
  browser.setOwnerRuntimeBrowserRunner(async input => {
    browserCalls += 1
    expect(input.resourcePaths?.map(path => path.split('/').at(-1)).sort()).toEqual(['counter.js', 'styles.css'])
    return { relativePath: 'src/index.html', durationMs: 1, timedOut: false,
      checks: input.templates.map(template => ({ id: template.id, title: template.title, status: 'passed', detail: '三个冻结文件齐备' })) }
  })
  let f: Awaited<ReturnType<typeof fixture>> | undefined
  try {
    f = await fixture({ development: true, stagedBrowser: true })
    const projectId = f.project.id
    const delivery = () => managementConversation.getOwnerManagementConversation(projectId).messages.find(message => message.kind === 'delivery')
    await until(() => Boolean(delivery()), projectId)
    expect(browserCalls).toBe(1)
    const { resolveAcceptedArtifact } = await import('./project-owner-accepted-artifact')
    const first = actionRows(projectId)[0]!
    expect(resolveAcceptedArtifact(first)?.taskId).toBe(first.taskId)
    // 即使状态仍为 accepted，缺少原冻结标准的答卷也不能交给下一步。
    const partial = first.decision.criteria.filter(item => item.criterion !== '第一阶段 HTML 引用本地样式')
    expect(partial.length).toBeLessThan(first.decision.criteria.length)
    expect(resolveAcceptedArtifact({ ...first, decision: { ...first.decision, criteria: partial } })).toBeNull()
    const reviews = (await import('./project-owner-technical-review')).listOwnerTechnicalReviewEvidence(projectId)
    expect(reviews.map(review => review.validationEvidence?.[0]?.command)).toEqual(['snapshot:files', 'snapshot:files', 'browser:html.loads'])
    for (const criterion of ['交付 src/index.html、src/styles.css、src/counter.js', '样式渲染正常', '点击 increment 计数递增、reset 归零', '脚本通过相对路径正确加载无报错', '无任何远程依赖，样式生效', 'HTML按相对路径加载两个文件，禁止远程依赖']) {
      expect(reviews.map(review => review.criteria.some(item => item.criterion === criterion))).toEqual([false, false, true])
    }
    expect(reviews[1]?.criteria.map(item => item.criterion)).toEqual(['脚本绑定按钮事件'])
    const reviewPrompts = traces.get(projectId)!.filter(item => item.role === 'reviewer').map(item => item.prompt)
    expect(reviewPrompts.map(prompt => prompt.includes('这是集成前的文件快照阶段'))).toEqual([true, true, false])
    expect(reviewPrompts.map(prompt => prompt.includes('上游回执只在上游交接中生效，不计入当前 V 编号'))).toEqual([false, true, true])
    expect(reviews.map(review => review.criteria.some(item => item.criterion === '第一阶段 HTML 引用本地样式'))).toEqual([true, false, false])
    expect(reviews.map(review => review.criteria.some(item => item.criterion === '本阶段源码只允许加载本地样式'))).toEqual([true, false, false])
    const items = delivery()!.delivery!.items
    const criterion = '交付根目录下相互引用的三个页面文件'
    expect(items.filter(item => item.acceptanceCriteria.includes(criterion)).map(item => item.stepKey)).toEqual(['final'])
    const files = JSON.parse(items.find(item => item.stepKey === 'final')!.content).files as OwnerDevelopmentSnapshotContent[]
    expect(files.map(item => item.file.path).sort()).toEqual(['src/counter.js', 'src/index.html', 'src/styles.css'])
  } finally {
    await f?.stop()
    browser.setOwnerRuntimeBrowserRunner(null)
  }
}, 40000)

test.each([false, true])('Given引用已验收代码成果（自然表述=%s） When原授权内修订 Then隔离工作树继承已交付的多文件版本', async natural => {
  const browser = await import('./owner-runtime-browser-verifier')
  browser.setOwnerRuntimeBrowserRunner(async input => ({
    relativePath: 'src/index.html', durationMs: 1, timedOut: false,
    checks: input.templates.map(template => ({ id: template.id, title: template.title, status: readFileSync(input.filePath, 'utf8').includes('已交付页面')
      && input.resourcePaths?.length === 1 && input.resourcePaths[0]!.endsWith('/src/solution.js')
      && readFileSync(input.resourcePaths[0]!, 'utf8').includes('answer: 42') ? 'passed' : 'failed', detail: '检查本轮冻结文件' })),
  }))
  let fixtureResult: Awaited<ReturnType<typeof fixture>> | undefined
  let oldScopeReader: { mockRestore(): void } | undefined
  try {
    const f = fixtureResult = await fixture({ development: true, browserValidation: true, developmentRevision: true, checkInherited: true, durableStartIntent: true })
    const deliveries = () => managementConversation.getOwnerManagementConversation(f.project.id).messages.filter(message => message.kind === 'delivery')
    await until(() => deliveries().length === 1, f.project.id)
    const first = deliveries()[0]!, item = first.delivery!.items[0]!
    const initialDelegation = delegation.getOwnerManagementDelegation(f.project.id).delegation?.id
    const content = natural
      ? '请在当前已交付版本上做一项修订。只把 src/index.html 中的 body 加上 data-revised 标记。保留其他原内容，src/solution.js 必须逐字节保持。最终交付原目录下两个完整文件，并对修订后的同一版本重新运行原浏览器检查。请在现有授权内推进。'
      : '请基于已验收版本，只在 src/index.html 增加 data-revised 标记。其余文件和内容逐字保留。本次目标路径和允许修改路径只能是 src/index.html。'
    if (natural) {
      // 先模拟旧版无法识别自然表述，但已在旧方案版本上取得准确团队安排。
      const development = await import('./project-owner-development-artifact')
      oldScopeReader = spyOn(development, 'readOwnerDevelopmentRevisionLimit').mockReturnValue(null)
    }
    sendOwnerManagementMessage({ projectId: f.project.id, conversationId: first.conversationId, requestId: randomUUID(), expectedGoalRevision: 1, content, deliveryReference: { messageId: first.id, artifactHash: item.artifactHash, stepKey: item.stepKey }, deliveryReviewDecision: 'changes_requested' })
    let arrangementCount: number | undefined
    if (natural) {
      await until(() => plans.getProjectOwnerPlanDraft(f.project.id)?.state === 'proposed'
        && managementConversation.getOwnerManagementConversation(f.project.id).messages.some(message => message.kind === 'execution_arranged'), f.project.id)
      arrangementCount = traces.get(f.project.id)?.filter(entry => entry.role === 'owner_arrangement').length
      oldScopeReader?.mockRestore()
      oldScopeReader = undefined
      management.reconcileOwnerManagement(f.project.id)
    }
    await until(() => deliveries().length === 2, f.project.id)
    if (natural) expect(traces.get(f.project.id)?.filter(entry => entry.role === 'owner_arrangement').length).toBe(arrangementCount)
    const original = JSON.parse(item.content).files as OwnerDevelopmentSnapshotContent[]
    const revised = JSON.parse(deliveries()[1]!.delivery!.items[0]!.content).files as OwnerDevelopmentSnapshotContent[]
    expect(revised.map(entry => entry.file.path).sort()).toEqual(['src/index.html', 'src/solution.js'])
    expect(revised.find(entry => entry.file.path === 'src/solution.js')).toEqual(original.find(entry => entry.file.path === 'src/solution.js'))
    const originalHtml = original.find(entry => entry.file.path === 'src/index.html')
    expect(revised.find(entry => entry.file.path === 'src/index.html')?.newContent).toBe(originalHtml?.newContent?.replace('<body>', '<body data-revised="true">'))
    expect(delegation.getOwnerManagementDelegation(f.project.id).delegation?.id).toBe(initialDelegation)
    const workspace = workspaces.getAgentWorkspace(f.input.workspaceId)!
    expect(readFileSync(join(workspace.rootPath!, 'src/index.html'), 'utf8')).toBe('<!doctype html><html><body>初始页面</body></html>')
  } finally {
    oldScopeReader?.mockRestore()
    await fixtureResult?.stop()
    browser.setOwnerRuntimeBrowserRunner(null)
  }
}, 75000)

test.each(['once', 'always'] as const)('Given 版本反馈评估缺失=%s When 同一原授权仍有效 Then 同一意见最多重新核对一次', async mode => {
  const f = await fixture({ boundFeedbackFault: mode })
  try {
    const deliveries = () => managementConversation.getOwnerManagementConversation(f.project.id).messages.filter(message => message.kind === 'delivery')
    await until(() => deliveries().length === 1, f.project.id)
    const original = deliveries()[0]!, artifact = original.delivery!.items[0]!
    const before = delegation.getOwnerManagementDelegation(f.project.id).delegation?.id
    const feedback = sendOwnerManagementMessage({ projectId: f.project.id, conversationId: original.conversationId,
      requestId: randomUUID(), expectedGoalRevision: 1, content: '只在原版本中补充一段目标用户分析，保持其余结论和原范围。',
      deliveryReference: { messageId: original.id, stepKey: artifact.stepKey, artifactHash: artifact.artifactHash },
      deliveryReviewDecision: 'changes_requested' })
    const planningLinks = () => store.getProjectDb().prepare("SELECT request_id, planning_task_id FROM project_owner_planning_links WHERE project_id=? AND json_extract(payload,'$.conversationMessageId')=? ORDER BY rowid")
      .all(f.project.id, feedback.id) as Array<{ request_id: string; planning_task_id: string }>
    await until(() => planningLinks().length === 2 && planningLinks().every(link =>
      store.listAgentExecutionsByEntity('task', link.planning_task_id).some(item => ['completed', 'failed'].includes(item.status))), f.project.id)
    const [first, retry] = planningLinks()
    const firstExecution = store.listAgentExecutionsByEntity('task', first!.planning_task_id)[0]!
    expect(firstExecution.status).toBe('failed')
    expect(retry!.request_id).toBe(`owner-bound-revision-retry:${firstExecution.id}`)
    if (mode === 'once') await until(() => deliveries().length === 2, f.project.id)
    for (let repeat = 0; repeat < 3; repeat++) management.reconcileOwnerManagement(f.project.id)
    expect(planningLinks()).toHaveLength(2)
    expect(deliveries().length).toBe(mode === 'once' ? 2 : 1)
    expect(delegation.getOwnerManagementDelegation(f.project.id).delegation?.id).toBe(before)
    expect(traces.get(f.project.id)!.filter(item => item.role === 'executor')).toHaveLength(mode === 'once' ? 2 : 1)
  } finally { await f.stop() }
}, 15000)

test('Given 版本反馈补做请求已发送 When 用户已有更新意见 Then 旧回执仍记账且不确认或派工', async () => {
  const f = await fixture({ boundFeedbackFault: 'late' })
  try {
    const messages = () => managementConversation.getOwnerManagementConversation(f.project.id).messages
    await until(() => messages().some(message => message.kind === 'delivery'), f.project.id)
    const original = messages().find(message => message.kind === 'delivery')!, item = original.delivery!.items[0]!
    const before = plans.getProjectOwnerPlanDraft(f.project.id)
    sendOwnerManagementMessage({ projectId: f.project.id, conversationId: original.conversationId, requestId: randomUUID(),
      expectedGoalRevision: 1, content: '按当前这版补充目标用户分析',
      deliveryReference: { messageId: original.id, stepKey: item.stepKey, artifactHash: item.artifactHash } })
    await until(() => pendingBoundRevisionReplies.has(f.project.id), f.project.id)
    const { appendOwnerManagementMessage } = await import('./project-owner-management-store')
    appendOwnerManagementMessage({ projectId: f.project.id, eventId: randomUUID(), role: 'user', kind: 'conversation',
      content: '我的意见有更新，先保留当前版本。' })
    pendingBoundRevisionReplies.get(f.project.id)!()
    await until(() => Boolean(store.getProjectDb().prepare(`SELECT 1 FROM project_owner_planning_run_outcomes o
      JOIN agent_executions e ON e.id=o.execution_id JOIN project_owner_planning_links l ON l.planning_task_id=e.entity_id
      WHERE e.project_id=? AND l.request_id LIKE 'owner-bound-revision-retry:%' AND json_extract(o.payload,'$.state')='stale'`).get(f.project.id)), f.project.id)
    expect(plans.getProjectOwnerPlanDraft(f.project.id)).toEqual(before)
    expect(messages().filter(message => message.kind === 'delivery')).toHaveLength(1)
    expect(traces.get(f.project.id)!.filter(entry => entry.role === 'executor')).toHaveLength(1)
  } finally {
    pendingBoundRevisionReplies.get(f.project.id)?.()
    await f.stop()
  }
}, 15000)

test('Given普通对话的交付修订扩大范围 When Owner生成评估 Then在告知用户后停在待确认方案', async () => {
  const f = await fixture({ durableStartIntent: true, ordinaryFeedback: true, feedbackOutOfScope: true })
  try {
    const messages = () => managementConversation.getOwnerManagementConversation(f.project.id).messages
    await until(() => messages().some(message => message.kind === 'delivery'), f.project.id)
    const first = messages().find(message => message.kind === 'delivery')!
    sendOwnerManagementMessage({ projectId: f.project.id, conversationId: first.conversationId, requestId: randomUUID(), expectedGoalRevision: 1, content: '请把新增资料也纳入已交付建议。' })
    await until(() => messages().some(message => message.kind === 'attention' && message.content.includes('这次修订涉及需要你决定的范围')), f.project.id)
    expect(plans.getProjectOwnerPlanDraft(f.project.id)?.state).toBe('proposed')
    expect(traces.get(f.project.id)!.filter(item => item.role === 'executor')).toHaveLength(1)
  } finally { await f.stop() }
}, 20000)

test('GivenOwner反馈修订方案 WhenRenderer确认Atom经正式IPC启动 Then新版自动复核并回到原对话', async () => {
  const f = await fixture({ dependent: true, durableStartIntent: true })
  try {
    await until(() => f.tasks().every(task => task.status === 'completed'), f.project.id)
    const intent = store.getProjectDb().prepare('SELECT state,grant_id FROM project_owner_execution_start_intents WHERE project_id=?').get(f.project.id) as { state: string; grant_id: string }
    const commands = store.getProjectDb().prepare('SELECT role,employee_id,state FROM project_owner_execution_commands WHERE grant_id=? ORDER BY created_at').all(f.grant.grantId) as { role: string; employee_id: string; state: string }[]
    const edge = store.listTaskDependencies(f.project.id)[0]!
    const downstreamTask = f.tasks().find(task => task.id === edge.taskId)!
    const downstreamPrompt = traces.get(f.project.id)!.find(item => item.role === 'executor' && item.taskId === downstreamTask.id)!.prompt
    expect(intent).toEqual({ state: 'completed', grant_id: f.grant.grantId })
    expect(commands.map(command => [command.role, command.employee_id, command.state])).toEqual([
      ['executor', f.executor.id, 'settled'], ['reviewer', f.reviewer.id, 'settled'],
      ['executor', f.executor.id, 'settled'], ['reviewer', f.reviewer.id, 'settled'],
    ])
    expect(actionRows(f.project.id).map(action => action.state)).toEqual(['accepted', 'accepted'])
    expect(traces.get(f.project.id)!.filter(item => item.role === 'owner_quality')).toHaveLength(2)
    await until(() => (store.getProjectDb().prepare("SELECT COUNT(*) AS count FROM project_owner_management_messages WHERE project_id=? AND json_extract(payload, '$.kind')='delivery'").get(f.project.id) as { count: number }).count === 1, f.project.id)
    const delivered = JSON.parse((store.getProjectDb().prepare("SELECT payload FROM project_owner_management_messages WHERE project_id=? AND json_extract(payload, '$.kind')='delivery'").get(f.project.id) as { payload: string }).payload) as { delivery: { items: Array<{ artifactHash: string; content: string }> } }
    const acceptedActions = actionRows(f.project.id)
    expect(delivered.delivery.items).toHaveLength(2)
    expect(delivered.delivery.items.map(item => item.artifactHash)).toEqual(acceptedActions.map(action => action.artifactHash))
    expect(delivered.delivery.items[0]?.content).toContain('目标范围：面向已访谈的现有用户')
    expect(downstreamPrompt).toContain('已完成上游任务的准确成果')
    expect(downstreamPrompt).toContain('目标范围：面向已访谈的现有用户，建议有据可查。')
    expect(scheduler.getOwnerAutonomousScheduleStatus(f.project.id)).toMatchObject({ nextAction: 'none', deliveryPublished: true })

    const priorGrantCount = (store.getProjectDb().prepare('SELECT COUNT(*) AS count FROM project_owner_execution_grants WHERE project_id=?').get(f.project.id) as { count: number }).count
    const priorCommandCount = (store.getProjectDb().prepare('SELECT COUNT(*) AS count FROM project_owner_execution_commands WHERE project_id=?').get(f.project.id) as { count: number }).count
    const priorExecutorRuns = traces.get(f.project.id)!.filter(item => item.role === 'executor').length
    const conversation = managementConversation.getOwnerManagementConversation(f.project.id)
    const deliveredMessage = conversation.messages.find(message => message.kind === 'delivery')!
    const feedbackItem = deliveredMessage.delivery!.items[0]!
    const feedback = sendOwnerManagementMessage({ projectId: f.project.id, conversationId: deliveredMessage.conversationId, requestId: randomUUID(), expectedGoalRevision: 1, content: '请在这份建议中补充目标用户分析', deliveryReference: { messageId: deliveredMessage.id, artifactHash: feedbackItem.artifactHash, stepKey: feedbackItem.stepKey } })
    let feedbackPlanningTaskId: string | undefined
    await until(() => {
      const row = store.getProjectDb().prepare("SELECT planning_task_id FROM project_owner_planning_links WHERE project_id=? AND json_extract(payload,'$.conversationMessageId')=? ORDER BY rowid DESC LIMIT 1").get(f.project.id, feedback.id) as { planning_task_id: string } | undefined
      feedbackPlanningTaskId = row?.planning_task_id
      return Boolean(row && store.listAgentExecutionsByEntity('task', row.planning_task_id).some(item => item.status === 'completed'))
    }, f.project.id)
    const feedbackSource = source.readOwnerPlanningSnapshot(feedbackPlanningTaskId!)!
    expect(feedbackSource.context.conversation?.deliveryFeedback).toMatchObject({ messageId: deliveredMessage.id, artifactHash: feedbackItem.artifactHash, stepKey: feedbackItem.stepKey, title: feedbackItem.title, content: feedbackItem.content, acceptanceCriteria: feedbackItem.acceptanceCriteria })
    await until(() => {
      const plan = plans.getProjectOwnerPlanDraft(f.project.id)
      return plan?.state === 'proposed' && plan.proposal.deliveryFeedbackAssessment?.messageId === deliveredMessage.id && plan.proposal.deliveryFeedbackAssessment.artifactHash === feedbackItem.artifactHash && plan.proposal.deliveryFeedbackAssessment.stepKey === feedbackItem.stepKey
    }, f.project.id)
    const revisedPlan = plans.getProjectOwnerPlanDraft(f.project.id)!
    expect(revisedPlan.state).toBe('proposed')
    expect(revisedPlan.proposal.deliveryFeedbackAssessment).toMatchObject({ messageId: deliveredMessage.id, artifactHash: feedbackItem.artifactHash, stepKey: feedbackItem.stepKey, authorizationImpact: 'within_confirmed_boundary' })
    expect(revisedPlan.proposal.steps.flatMap(step => step.acceptanceCriteria)).toEqual(feedbackItem.acceptanceCriteria)
    expect(traces.get(f.project.id)!.filter(item => item.role === 'owner_feedback')).toHaveLength(1)
    expect((store.getProjectDb().prepare('SELECT COUNT(*) AS count FROM project_owner_execution_grants WHERE project_id=?').get(f.project.id) as { count: number }).count).toBe(priorGrantCount)
    expect((store.getProjectDb().prepare('SELECT COUNT(*) AS count FROM project_owner_execution_commands WHERE project_id=?').get(f.project.id) as { count: number }).count).toBe(priorCommandCount)

    const currentPreparation = prep.getOwnerExecutionPreparation({ projectId: f.project.id })
    const nextInput: OwnerExecutionPreparationInput = { ...currentPreparation.preparation!.input, requestId: randomUUID(), expectedPreparationRevision: currentPreparation.revision,
      expectedPolicyRevision: currentPreparation.policyRevision, expectedGoalRevision: 1, expectedPlanRevision: revisedPlan.revision,
      selectedStepKeys: revisedPlan.proposal.steps.map(step => step.key), changeReason: '按用户反馈修订已交付成果' }
    const intentCalls = await confirmFeedbackThroughRenderer(f.project.id, revisedPlan, nextInput)
    expect(intentCalls).toEqual([{ action: 'save', intentId: nextInput.requestId }, { action: 'resume', intentId: nextInput.requestId }])
    await until(() => (store.getProjectDb().prepare("SELECT COUNT(*) AS count FROM project_owner_management_messages WHERE project_id=? AND json_extract(payload, '$.kind')='delivery'").get(f.project.id) as { count: number }).count === 2, f.project.id)
    const deliveries = (store.getProjectDb().prepare("SELECT payload FROM project_owner_management_messages WHERE project_id=? AND json_extract(payload, '$.kind')='delivery' ORDER BY rowid").all(f.project.id) as { payload: string }[])
      .map(row => JSON.parse(row.payload) as { id: string; eventId: string; delivery: { items: Array<{ stepKey: string; content: string }> } })
    const grantHistory = (await import('./project-owner-execution-grant-issue')).listOwnerExecutionGrantHistory({ projectId: f.project.id })
    expect(deliveries).toHaveLength(2)
    expect(deliveries[0]!.id).toBe(deliveredMessage.id)
    expect(deliveries[0]!.delivery.items[0]?.content).toBe(feedbackItem.content)
    expect(deliveries[1]!.eventId).toContain(grantHistory.at(-1)!.grantId)
    expect(grantHistory).toHaveLength(priorGrantCount + 1)
    expect(grantHistory.at(-1)).toMatchObject({ state: 'active', materializationId: expect.not.stringMatching(f.grant.materializationId) })
    expect(deliveries[1]!.delivery.items).toMatchObject([{ stepKey: 'revise-delivery', content: expect.stringContaining('目标范围：面向已访谈的现有用户') }])
    expect(traces.get(f.project.id)!.filter(item => item.role === 'executor')).toHaveLength(priorExecutorRuns + 1)
    expect(actionRows(f.project.id).slice(-1).map(action => action.state)).toEqual(['accepted'])
  } finally { f.stop() }
}, 15000)

test('Given质量升级待协商 When重复观察产生另一决定 Then保留升级提醒和原质量动作', async () => {
  const f = await fixture({ escalate: true })
  try {
    await until(() => actionRows(f.project.id).some(action => action.state === 'escalated'), f.project.id)
    const original = actionRows(f.project.id)[0]!
    const row = store.getProjectDb().prepare('SELECT execution_id FROM project_owner_execution_commands WHERE id=?').get(original.reviewerCommandId) as { execution_id: string }
    const observations = await import('./project-owner-management-execution')
    const { recordOwnerManagementObservation } = await import('./project-owner-management-store')
    const duplicate = observations.readOwnerExecutionObservation(f.project.id, row.execution_id, 'terminal')
    recordOwnerManagementObservation(f.project.id, goals.getProjectOwnerGoalDraft(f.project.id)!.revision, duplicate.observation, duplicate.taskId, createHash('sha256').update(randomUUID()).digest('hex'))
    await until(() => managementConversation.getOwnerManagementConversation(f.project.id).messages.filter(message => message.kind === 'attention' && message.content.includes('Owner保留成果并提出需协商事项')).length >= 2, f.project.id)
    expect(actionRows(f.project.id)).toEqual([original])
    expect(managementConversation.getOwnerManagementConversation(f.project.id).messages.at(-1)?.kind).toBe('attention')
  } finally { await f.stop() }
}, 15000)

test.each([false, true])('Given旧批次因质量问题待协商 When用户回复修订且费用待核对=%s Then依据旧账本决定是否续派', async (unsettled) => {
  const f = await fixture({ escalate: true })
  try {
    await until(() => actionRows(f.project.id).some(action => action.state === 'escalated'), f.project.id)
    expect(scheduler.getOwnerAutonomousScheduleStatus(f.project.id).nextAction).toBe('human_decision')
    const original = actionRows(f.project.id)[0]!
    const originalArtifact = actions.readOwnerQualityArtifact(original.reviewerCommandId)!
    const db = store.getProjectDb()
    if (unsettled) {
      db.prepare("UPDATE project_owner_execution_request_reservations SET state='needs_reconcile' WHERE command_id IN (SELECT id FROM project_owner_execution_commands WHERE grant_id=?)").run(f.grant.grantId)
    }
    const { getOwnerManager } = await import('./project-owner-management-store')
    const subject = { projectId: f.project.id }
    sendOwnerManagementMessage({ ...subject, conversationId: getOwnerManager(f.project.id)!.conversationId,
      requestId: randomUUID(), expectedGoalRevision: 1, content: '请按原完成标准复核已有版本，保留原成果及记录。' })
    if (unsettled) {
      await until(() => Boolean(db.prepare("SELECT id FROM project_owner_execution_start_intents WHERE project_id=? AND recovery_status='needs_attention'").get(f.project.id)), f.project.id)
      expect(executionGrants.listOwnerExecutionGrantHistory(subject).map(item => item.state)).toEqual(['active'])
      return
    }
    await until(() => executionGrants.getOwnerExecutionGrant(subject)?.grantId !== f.grant.grantId, f.project.id)
    const grant = executionGrants.getOwnerExecutionGrant(subject)!
    expect(grant.materializationId).not.toBe(f.grant.materializationId)
    expect(executionGrants.listOwnerExecutionGrantHistory(subject).map(item => item.state)).toEqual(['paused', 'active'])
    expect(actionRows(f.project.id)[0]).toMatchObject({ grantId: f.grant.grantId, state: 'escalated' })
    const intent = db.prepare("SELECT id FROM project_owner_execution_start_intents WHERE project_id=? AND grant_id=? AND state='completed'").get(f.project.id, grant.grantId) as { id: string } | undefined
    expect(intent).toBeDefined()
    const start = await import('./project-owner-execution-start-intent')
    expect((await start.resumeOwnerExecutionStartIntent(intent!.id, subject)).grantId).toBe(grant.grantId)
    await until(() => actionRows(f.project.id).some(action => action.grantId === grant.grantId && action.state === 'accepted'), f.project.id)
    await until(() => Boolean(db.prepare("SELECT id FROM project_owner_management_messages WHERE project_id=? AND event_id LIKE ? AND json_extract(payload,'$.kind')='delivery'")
      .get(f.project.id, `owner-delivery:${grant.grantId}:%`)), f.project.id)
    const log = traces.get(f.project.id)!
    expect(JSON.parse(log.find(entry => entry.role === 'owner_feedback')!.prompt).conversation.retainedDraft).toMatchObject({
      reviewerCommandId: original.reviewerCommandId, artifactHash: original.artifactHash, content: originalArtifact.content,
    })
    for (const role of ['executor', 'reviewer'] as const) {
      const prompt = log.findLast(run => run.role === role)!.prompt
      const evidence = prompt.split('<untrusted-prior-delivery>\n')[1]?.split('\n</untrusted-prior-delivery>')[0]
      expect(JSON.parse(evidence!)).toMatchObject({ state: 'retained_unaccepted', artifactHash: original.artifactHash, content: originalArtifact.content })
    }
  } finally { await f.stop() }
}, 15000)

test('手工派工后才消费授权确认与续期补排时，不再为相同方案调用安排模型', async () => {
  const f = await fixture({ queueOnly: true })
  try {
    const id = f.project.id
    const events = await import('./project-owner-management-store')
    const grant = delegation.getOwnerManagementDelegation(id)
    expect(grant.state).toBe('active')
    const confirmed = events.listPendingOwnerManagementEvents(id).find(event => event.kind === 'delegation_confirmed')
    expect(confirmed?.sourceId).toBe(grant.delegation!.id)
    const { prepareOwnerManagementAssignment } = await import('./project-owner-management-assignment')
    const { listOwnerExecutionAssignmentRuns } = await import('./project-owner-execution-assignment-service')
    prepareOwnerManagementAssignment(confirmed!)
    expect(listOwnerExecutionAssignmentRuns({ projectId: id })).toHaveLength(0)
    for (const event of events.listPendingOwnerManagementEvents(id)) events.consumeOwnerManagementEvent(event)
    const recheck = events.recordOwnerManagementRenewalRecheck(id, 2, grant.delegation!.id)
    management.reconcileOwnerManagement(id)
    expect(events.listPendingOwnerManagementEvents(id).some(event => event.id === recheck.id)).toBe(false)
    expect(listOwnerExecutionAssignmentRuns({ projectId: id })).toHaveLength(0)
  } finally { await f.stop() }
})

test('Given手册任务业务状态暂停但员工仍在运行 When准备进度对话 Then冻结后台事实且后续状态变化不改写请求', async () => {
  const f = await fixture({ queueOnly: true })
  try {
    const db = store.getProjectDb()
    const command = db.prepare("SELECT id,execution_id,source_task_id FROM project_owner_execution_commands WHERE grant_id=? AND role='executor'")
      .get(f.grant.grantId) as { id: string; execution_id: string; source_task_id: string }
    db.prepare("UPDATE project_owner_execution_commands SET state='running' WHERE id=?").run(command.id)
    store.updateAgentExecution(command.execution_id, { status: 'running' })
    const { getOwnerManager } = await import('./project-owner-management-store')
    const user = sendOwnerManagementMessage({ projectId: f.project.id, conversationId: getOwnerManager(f.project.id)!.conversationId,
      requestId: randomUUID(), expectedGoalRevision: 1, content: '现在团队在做什么？' })
    const { getOwnerRuntimeBinding, prepareOwnerPlanning } = await import('./project-owner-runtime-binding')
    const context = plans.getProjectOwnerPlanningContext(f.project.id)
    const link = prepareOwnerPlanning(f.project.id, { requestId: randomUUID(), conversationMessageId: user.id,
      expectedBindingRevision: getOwnerRuntimeBinding(f.project.id)!.revision, expectedGoalRevision: 1,
      expectedPlanRevision: plans.getProjectOwnerPlanDraft(f.project.id)!.revision, expectedContextFingerprint: context.fingerprint })
    const { resolveOwnerPlanningTask } = await import('./project-owner-planning-source')
    const prepared = resolveOwnerPlanningTask(link.planningTaskId)!
    expect(prepared.context.conversation?.activeTeamRuns).toMatchObject([{ taskId: command.source_task_id, role: 'executor', status: 'running' }])
    expect(prepared.request?.systemPrompt).toContain('询问正在运行的工作时以activeTeamRuns为准')
    store.updateAgentExecution(command.execution_id, { status: 'completed', completedAt: Date.now() })
    expect(resolveOwnerPlanningTask(link.planningTaskId)?.request).toEqual(prepared.request)
  } finally { await f.stop() }
}, 15000)

test('Given返工的独立评审原文被拒绝 When用户要求修订 Then保留旧账本并接替旧批次', async () => {
  const f = await fixture({ rework: true, rejectReworkReview: true })
  try {
    const db = store.getProjectDb()
    await until(() => Boolean(db.prepare("SELECT id FROM project_owner_management_messages WHERE project_id=? AND event_id LIKE 'owner-review-evidence-rejected:%'").get(f.project.id)), f.project.id)
    const { getOwnerManager } = await import('./project-owner-management-store')
    const subject = { projectId: f.project.id }
    sendOwnerManagementMessage({ ...subject, conversationId: getOwnerManager(f.project.id)!.conversationId,
      requestId: randomUUID(), expectedGoalRevision: 1, content: '请按原目标修正返工后发现的问题，保留原批次和记录。' })
    await until(() => executionGrants.getOwnerExecutionGrant(subject)?.grantId !== f.grant.grantId, f.project.id)
    expect(executionGrants.listOwnerExecutionGrantHistory(subject).map(item => item.state)).toEqual(['paused', 'active'])
    expect(actionRows(f.project.id)[0]).toMatchObject({ grantId: f.grant.grantId, state: 'rework_authorized' })
    expect((db.prepare("SELECT count(*) AS count FROM project_owner_execution_commands WHERE grant_id=? AND state='settled'").get(f.grant.grantId) as { count: number }).count).toBe(4)
  } finally { await f.stop() }
}, 30000)

test.each([false, true])('Given验证缺口阻断旧批次 When用户要求继续且费用待核对=%s Then保留旧记录并依据账本决定续派', async (unsettled) => {
  const f = await fixture({ development: true, evidenceGap: true, blockedContinuation: true })
  try {
    await until(() => actionRows(f.project.id).some(action => action.state === 'blocked'), f.project.id)
    const db = store.getProjectDb()
    const receipt = db.prepare('SELECT response_json, original_response_text FROM project_owner_technical_reviews WHERE project_id=?').get(f.project.id) as { response_json: string; original_response_text: string }
    expect(JSON.parse(receipt.response_json).criteria[0]).toMatchObject({ status: 'not_verified', quote: null })
    expect(JSON.parse(receipt.original_response_text).criteria[0].quote).toBe('仅通过页面加载检查，未执行交互验证')
    if (unsettled) db.prepare("UPDATE project_owner_execution_request_reservations SET state='needs_reconcile' WHERE command_id IN (SELECT id FROM project_owner_execution_commands WHERE grant_id=?)").run(f.grant.grantId)
    const { getOwnerManager } = await import('./project-owner-management-store')
    const subject = { projectId: f.project.id }
    sendOwnerManagementMessage({ ...subject, conversationId: getOwnerManager(f.project.id)!.conversationId,
      requestId: randomUUID(), expectedGoalRevision: 1, content: '请保留旧成果，并在原目标内补充核验。' })
    if (unsettled) {
      await until(() => Boolean(db.prepare("SELECT id FROM project_owner_execution_start_intents WHERE project_id=? AND recovery_status='needs_attention'").get(f.project.id)), f.project.id)
      expect(executionGrants.listOwnerExecutionGrantHistory(subject).map(item => item.state)).toEqual(['active'])
    } else {
      await until(() => executionGrants.getOwnerExecutionGrant(subject)?.grantId !== f.grant.grantId, f.project.id)
      expect(executionGrants.listOwnerExecutionGrantHistory(subject).map(item => item.state)).toEqual(['paused', 'active'])
      expect(actionRows(f.project.id)[0]).toMatchObject({ grantId: f.grant.grantId, state: 'blocked' })
    }
  } finally { await f.stop() }
}, 30000)

test('Given 已有独立验收的代码运行证据 When 交付说明续派 Then 执行与评审都收到同一冻结回执', async () => {
  const f = await fixture({ development: true, mixedDelivery: true, separateRoles: true, verificationHandoff: true })
  try {
    await until(() => f.tasks().every(task => task.status === 'completed'), f.project.id)
    const code = f.tasks().find(task => task.title === '修复代码')!
    const report = f.tasks().find(task => task.title === '编写交付验证说明')!
    const review = (await import('./project-owner-technical-review')).listOwnerTechnicalReviewEvidence(f.project.id, code.id)[0]!
    expect(review.validationEvidence?.[0]?.status).toBe('passed')
    const workers = traces.get(f.project.id)!.filter(item => item.taskId === report.id && ['executor', 'reviewer'].includes(item.role))
    expect(workers.map(item => item.role)).toEqual(['executor', 'reviewer'])
    for (const worker of workers) {
      const block = worker.prompt.split('<untrusted-upstream-artifacts>')[1]!.split('</untrusted-upstream-artifacts>')[0]!
      const handoffs = JSON.parse(block) as Array<{ taskId: string; artifactHash: string; validationEvidence?: unknown }>
      expect(handoffs.find(item => item.taskId === code.id)).toMatchObject({
        artifactHash: review.artifactHash, validationEvidence: [{
          validationId: review.validationEvidence![0]!.validationId,
          command: review.validationEvidence![0]!.command,
          status: 'passed', rawOutputSha256: review.validationEvidence![0]!.rawOutputSha256,
        }],
      })
      expect(block).not.toContain('"outputTail"')
    }
  } finally { await f.stop() }
}, 90000)

test('Given代码任务交付且白名单验证成功 WhenReviewer与Owner检查同一冻结快照 ThenOwner验收并解除依赖', async () => {
  await useFreshTestProfile('development-and-recovery')
  const f = await fixture({ development: true, dependent: true, checkInherited: true })
  try {
    await until(() => f.tasks().every(task => task.status === 'completed'), f.project.id)
    const commands = store.getProjectDb().prepare("SELECT id,role,rework_ordinal,state FROM project_owner_execution_commands WHERE grant_id=? ORDER BY created_at").all(f.grant.grantId) as { id: string; role: string; rework_ordinal: number; state: string }[]
    expect(commands.map(item => [item.role, item.rework_ordinal, item.state])).toEqual([
      ['executor', 0, 'settled'], ['reviewer', 0, 'settled'], ['executor', 0, 'settled'], ['reviewer', 0, 'settled'],
    ])
    const reviews = (await import('./project-owner-technical-review')).listOwnerTechnicalReviewEvidence(f.project.id)
    expect(reviews).toHaveLength(2)
    expect(reviews.every(item => item.verdict === 'approved' && item.artifactVerified && item.validationEvidenceVerified)).toBe(true)
    expect(reviews.every(item => item.validationEvidence?.length === 1 && item.validationEvidence[0]?.status === 'passed' && item.validationEvidence[0]?.outputTruncated === false)).toBe(true)
    const validations = await import('./development-validation-service')
    for (const review of reviews) {
      const evidence = review.validationEvidence![0]!
      const saved = validations.readDevelopmentValidationEvidence(review.taskId, review.executorExecutionId, evidence.validationId)
      expect(saved.freshness).toBe('fresh')
      if (!review.artifactHash) throw new Error('已批准评审缺少成果摘要')
      expect(saved.result.snapshotContentHash).toBe(review.artifactHash)
      expect(saved.result.rawOutputSha256).toEqual(evidence.rawOutputSha256)
    }
    const actions = actionRows(f.project.id)
    expect(actions.map(item => item.state)).toEqual(['accepted', 'accepted'])
    expect(actions.every(item => item.decision.artifactHash === reviews.find(review => review.taskId === item.taskId)?.artifactHash)).toBe(true)
    await until(() => Boolean(store.getProjectDb().prepare("SELECT id FROM project_owner_management_messages WHERE project_id=? AND json_extract(payload,'$.kind')='delivery'").get(f.project.id)), f.project.id)
    const conversation = (await import('./project-owner-management-questions')).getOwnerManagementConversation(f.project.id)
    const delivery = conversation.messages.find(message => message.kind === 'delivery')!
    expect(conversation.deliveryValidations).toHaveLength(2)
    expect(conversation.deliveryValidations!.every(record => record.messageId === delivery.id && delivery.delivery!.items.some(item => item.stepKey === record.stepKey && item.artifactHash === record.artifactHash) && record.validations[0]?.status === 'passed')).toBe(true)
    expect(conversation.deliveryValidations!.every(record => record.validations[0]?.method === 'command' && record.validations[0]?.freshness === 'fresh')).toBe(true)
    const projected = (await import('./project-owner-management-delivery')).listOwnerDeliveryValidations
    expect(projected(f.project.id, [{ ...delivery, eventId: `${delivery.eventId}0` }])).toMatchObject([{ unavailable: true }, { unavailable: true }])
    expect(projected(f.project.id, [{ ...delivery, delivery: { ...delivery.delivery!, items: delivery.delivery!.items.map(item => ({ ...item, artifactHash: 'f'.repeat(64) })) } }])).toEqual([])
    expect(traces.get(f.project.id)!.filter(item => ['executor', 'reviewer', 'owner_quality'].includes(item.role)).map(item => item.role)).toEqual([
      'executor', 'reviewer', 'owner_quality', 'executor', 'reviewer', 'owner_quality',
    ])
    const dependency = store.listTaskDependencies(f.project.id)[0]!
    const downstream = f.tasks().find(task => task.id === dependency.taskId)!
    const downstreamPrompt = traces.get(f.project.id)!.find(item => item.role === 'executor' && item.taskId === downstream.id)!.prompt
    expect(downstreamPrompt).toContain('已完成上游任务的准确成果')
    expect(downstreamPrompt).toContain(actions[0]!.artifactHash)
    expect(downstreamPrompt).toContain('module.exports = { answer: 42 }')
    expect(scheduler.getOwnerAutonomousScheduleStatus(f.project.id).nextAction).toBe('none')
    const firstReceipt = runs.getOwnerPlanningRunReceipt(actions[0]!.ownerReceiptId)!
    const item = delivery.delivery!.items[0]!
    const request = { projectId: f.project.id, conversationId: conversation.manager!.conversationId, requestId: randomUUID(), expectedGoalRevision: goals.getProjectOwnerGoalDraft(f.project.id)!.revision, content: '认可这个成果版本', deliveryReference: { messageId: delivery.id, stepKey: item.stepKey, artifactHash: item.artifactHash }, deliveryReviewDecision: 'accepted' as const }
    const conversationService = await import('./project-owner-management-conversation')
    const db = store.getProjectDb()
    const grant = db.prepare('SELECT materialization_integrity_hash FROM project_owner_execution_grants WHERE id=?').get(f.grant.grantId) as { materialization_integrity_hash: string }
    db.prepare('UPDATE project_owner_execution_grants SET materialization_integrity_hash=? WHERE id=?').run('0'.repeat(64), f.grant.grantId)
    try {
      expect(projected(f.project.id, [delivery]).find(record => record.stepKey === item.stepKey)).toMatchObject({ unavailable: true })
      expect(() => conversationService.sendOwnerManagementMessage(request)).toThrow('验证证据无法核对')
    } finally {
      db.prepare('UPDATE project_owner_execution_grants SET materialization_integrity_hash=? WHERE id=?').run(grant.materialization_integrity_hash, f.grant.grantId)
    }
    const clock = spyOn(Date, 'now').mockReturnValue(firstReceipt.capturedAt + 366 * 24 * 60 * 60 * 1000)
    try {
      expect(actionRows(f.project.id)).toEqual(actions)
      expect(() => conversationService.sendOwnerManagementMessage(request)).toThrow('验证证据已过期')
      expect(conversationService.sendOwnerManagementMessage({ ...request, requestId: randomUUID(), deliveryReviewDecision: 'deferred' }).deliveryReviewDecision).toBe('deferred')
    } finally { clock.mockRestore() }
  } finally { f.stop() }
}, 120000)

test.skipIf(process.platform !== 'darwin')('Given代码交付需要浏览器验证 When真实Electron执行断言并经Owner质量链交付 Then准确版本显示逐项证据', async () => {
  const { createOwnerElectronBrowserRunner } = await import('./testing/owner-electron-browser-runner')
  const browser = await import('./owner-runtime-browser-verifier')
  browser.setOwnerRuntimeBrowserRunner(createOwnerElectronBrowserRunner(directory))
  let f: Awaited<ReturnType<typeof fixture>> | undefined
  try {
    const assertions = await import('./owner-runtime-assertion-templates')
    const counterPath = join(directory, 'counter-keyboard.html')
    const control = '<main><output id="count">0</output><button id="increment" onclick="count.value=Number(count.value)+1">加一</button><button id="reset" onclick="count.value=0">重置</button></main>'
    for (const hasDuplicateEnter of [false, true]) {
      writeFileSync(counterPath, '<!doctype html><meta charset="utf-8">' + control + (hasDuplicateEnter
        ? "<script>document.addEventListener('keydown', event => { if (event.key === 'Enter') count.value=Number(count.value)+1 })</script>"
        : ''))
      const result = await browser.runOwnerRuntimeBrowserAssertions({
        workspaceRoot: directory, relativePath: 'counter-keyboard.html', intents: [],
        templates: assertions.resolveOwnerRuntimeAssertionTemplates(['counter.mouse-keyboard']),
      })
      expect(result.checks[0]?.detail).toMatch(/Tab 焦点：#increment（[1-9]\d* 次 Tab） → #increment（0 次 Tab） → #reset（[1-9]\d* 次 Tab）/)
      expect(result.checks[0]).toMatchObject({
        status: hasDuplicateEnter ? 'failed' : 'passed',
        detail: expect.stringContaining(hasDuplicateEnter ? 'Enter：0 → 2' : 'Enter：0 → 1 → 2 → 0'),
      })
    }
    f = await fixture({ development: true, browserValidation: true })
    await until(() => f!.tasks().every(task => task.status === 'completed'), f.project.id)
    await until(() => Boolean(store.getProjectDb().prepare("SELECT id FROM project_owner_management_messages WHERE project_id=? AND json_extract(payload,'$.kind')='delivery'").get(f!.project.id)), f.project.id)
    const view = managementConversation.getOwnerManagementConversation(f.project.id)
    const delivery = view.messages.find(message => message.kind === 'delivery')!
    const record = view.deliveryValidations?.find(item => item.messageId === delivery.id && item.artifactHash === delivery.delivery?.items[0]?.artifactHash)
    expect(record?.validations[0]).toMatchObject({ method: 'browser_assertions', status: 'passed', freshness: 'fresh', checks: [{ id: 'html.loads', status: 'passed' }] })
    const { createElement } = await import('react')
    const { renderToStaticMarkup } = await import('react-dom/server')
    const { OwnerDeliveredArtifact } = await import('../../renderer/components/projects/OwnerDeliveredArtifact')
    const markup = renderToStaticMarkup(createElement(OwnerDeliveredArtifact, { item: delivery.delivery!.items[0]!, validation: record }))
    expect(markup).toContain('浏览器断言：browser:html.loads')
    expect(markup).toContain('页面可加载且无脚本错误：通过')
    const deliveryProjection = await import('./project-owner-management-delivery')
    expect(deliveryProjection.listOwnerDeliveryValidations(f.project.id, [{ ...delivery, eventId: `${delivery.eventId}0` }])).toMatchObject([{ unavailable: true, validations: [] }])
    const review = (await import('./project-owner-technical-review')).listOwnerTechnicalReviewEvidence(f.project.id)[0]!
    const execution = store.getAgentExecution(review.executorExecutionId)!
    const workspace = workspaces.getAgentWorkspace(f.input.workspaceId!)!
    const sessionDir = (await import('./config-paths')).getAgentSessionWorkspacePath(workspace.slug, execution.sessionId)
    const evidencePath = join(sessionDir, `development-validation-${review.validationEvidence![0]!.validationId}.json`)
    const original = readFileSync(evidencePath, 'utf8')
    const altered = JSON.parse(original) as { checks: Array<{ detail: string }> }
    altered.checks[0]!.detail = '修改后的断言说明'
    writeFileSync(evidencePath, JSON.stringify(altered))
    try {
      const untrusted = managementConversation.getOwnerManagementConversation(f.project.id).deliveryValidations?.[0]?.validations[0]
      expect(untrusted?.freshness).toBe('unknown')
      expect(untrusted?.checks).toBeUndefined()
    } finally { writeFileSync(evidencePath, original) }
  } finally { if (f) await f.stop(); browser.setOwnerRuntimeBrowserRunner(null) }
}, 120000)

test('Given计数器已因交互缺口升级 When经IPC补测同一快照 Then Owner重新验收且交付绑定新回执', async () => {
  const browser = await import('./owner-runtime-browser-verifier')
  let supplementRuns = 0
  browser.setOwnerRuntimeBrowserRunner(async input => {
    const checks = input.templates!.map(template => ({ id: template.id, title: template.title, status: 'passed' as const, detail: '观察到计数：0 → 1 → 0' }))
    if (checks.some(check => check.id === 'counter.increment-reset')) supplementRuns++
    return { checks, timedOut: false, durationMs: 10, relativePath: 'src/index.html' }
  })
  let f: Awaited<ReturnType<typeof fixture>> | undefined
  try {
    f = await fixture({ development: true, browserValidation: true, counterSupplement: true })
    await until(() => actionRows(f!.project.id)[0]?.state === 'escalated', f.project.id)
    const initial = actionRows(f.project.id)[0]!
    const invoke = ipcHandlers.get(PROJECT_IPC_CHANNELS.SUPPLEMENT_OWNER_COUNTER_REVIEW)!
    const payload = { projectId: f.project.id, reviewerCommandId: initial.reviewerCommandId }
    const [first, repeat] = await Promise.all([invoke(undefined, payload), invoke(undefined, payload)])
    expect(first).toMatchObject({ ok: true, value: { status: 'passed', snapshotContentHash: initial.artifactHash } })
    expect(first).toEqual(repeat)
    expect(supplementRuns).toBe(1)
    const supplemental = await import('./project-owner-counter-supplement')
    expect(supplemental.isOwnerCounterSupplementCurrent(supplemental.readOwnerCounterSupplement(initial.reviewerCommandId)!)).toBe(true)
    expect(actions.getOwnerQualityRecovery(f.project.id, initial.reviewerCommandId)).not.toBeNull()
    const observations = await import('./project-owner-management-execution')
    const reviewerExecution = store.getProjectDb().prepare('SELECT execution_id FROM project_owner_execution_commands WHERE id=?').get(initial.reviewerCommandId) as { execution_id: string }
    expect(observations.readOwnerExecutionObservation(f.project.id, reviewerExecution.execution_id, 'terminal')?.observation.role).toBe('reviewer')
    await until(() => managementConversation.getOwnerManagementConversation(f!.project.id).messages.some(message => message.kind === 'delivery'), f.project.id)
    const decisions = actionRows(f.project.id)
    expect(decisions.map(action => action.state)).toEqual(['escalated', 'accepted'])
    expect(decisions[1]?.artifactHash).toBe(initial.artifactHash)
    expect(traces.get(f.project.id)?.filter(item => item.role === 'executor' || item.role === 'reviewer').map(item => item.role)).toEqual(['executor', 'reviewer'])
    expect(managementConversation.getOwnerManagementConversation(f.project.id).deliveryValidations?.[0]?.validations[0]).toMatchObject({
      command: 'browser:html.loads+counter.increment-reset', freshness: 'fresh', checks: [{ id: 'html.loads' }, { id: 'counter.increment-reset' }],
    })
  } finally { if (f) await f.stop(); browser.setOwnerRuntimeBrowserRunner(null) }
}, 30000)

test('Given 三文件成果仅缺旧键盘回执 When 补测中暂停再恢复 Then 复用同一浏览器回执并交付', async () => {
  const browser = await import('./owner-runtime-browser-verifier')
  const control = await import('./project-owner-dispatch-control')
  let releaseBrowser: () => void = () => {}
  const browserPaused = new Promise<void>(resolve => { releaseBrowser = resolve })
  let browserRuns = 0
  browser.setOwnerRuntimeBrowserRunner(async input => {
    const keyboard = ++browserRuns === 1 ? oldKeyboardOutput : newKeyboardOutput
    if (browserRuns === 2) await browserPaused
    return { timedOut: false, durationMs: 10, relativePath: 'src/index.html',
      checks: input.templates.map(template => ({ id: template.id, title: template.title, status: 'passed',
        detail: template.id === 'counter.mouse-keyboard' ? keyboard : '页面加载通过' })),
    }
  })
  let f: Awaited<ReturnType<typeof fixture>> | undefined
  try {
    f = await fixture({ development: true, browserValidation: true, counterSupplement: 'keyboard' })
    const projectId = f.project.id
    const grantId = f.grant.grantId
    await until(() => browserRuns === 2, projectId)
    const paused = control.setOwnerDispatchPaused({ projectId, grantId, expectedRevision: 0, paused: true })
    releaseBrowser()
    await scheduler.runOwnerAutonomousSchedule(projectId)
    expect(actionRows(projectId).map(item => item.state)).toEqual(['escalated'])
    expect(managementConversation.getOwnerManagementConversation(projectId).messages.some(message => message.kind === 'delivery')).toBe(false)
    control.setOwnerDispatchPaused({ projectId, grantId, expectedRevision: paused.revision, paused: false })
    await until(() => managementConversation.getOwnerManagementConversation(projectId).messages.some(message => message.kind === 'delivery'), projectId)
    const [original, recovered] = actionRows(projectId)
    expect(original?.state).toBe('escalated')
    expect(recovered).toMatchObject({ state: 'accepted', artifactHash: original!.artifactHash, reviewerCommandId: original!.reviewerCommandId,
      recoveredFromOwnerExecutionId: original!.ownerExecutionId })
    const originalReview = (await import('./project-owner-technical-review')).listOwnerTechnicalReviewEvidence(projectId, undefined, [original!.reviewerCommandId], false)[0]
    expect(originalReview?.verdict).toBe('blocked')
    expect(originalReview?.validationEvidence?.[0]?.outputTail).not.toContain('Tab 焦点：')
    await scheduler.runOwnerAutonomousSchedule(projectId)
    expect(browserRuns).toBe(2)
    expect(traces.get(projectId)?.filter(item => item.role === 'executor' || item.role === 'reviewer').map(item => item.role)).toEqual(['executor', 'reviewer'])
    expect(managementConversation.getOwnerManagementConversation(projectId).deliveryValidations?.[0]?.validations[0])
      .toMatchObject({ freshness: 'fresh', checks: [{ id: 'html.loads' }, { id: 'counter.mouse-keyboard', detail: newKeyboardOutput }] })
  } finally { releaseBrowser(); if (f) await f.stop(); browser.setOwnerRuntimeBrowserRunner(null) }
}, 30000)

test('Given旧Markdown文件因错误网页验证被阻塞 When用户确认复核原文件 Then另起独立评审并保持原执行与成果', async () => {
  const f = await fixture({ development: true, documentRetry: true })
  try {
    await until(() => actionRows(f.project.id)[0]?.state === 'escalated', f.project.id)
    const original = actionRows(f.project.id)[0]!
    const call = ipcHandlers.get(PROJECT_IPC_CHANNELS.RETRY_OWNER_MARKDOWN_REVIEW)!
    const request = { projectId: f.project.id, reviewerCommandId: original.reviewerCommandId }
    const [one, repeated] = await Promise.all([call(undefined, request), call(undefined, request)])
    expect(one).toMatchObject({ ok: true })
    expect(repeated).toEqual(one)
    await until(() => managementConversation.getOwnerManagementConversation(f.project.id).messages.some(message => message.kind === 'delivery'), f.project.id)
    const decisions = actionRows(f.project.id)
    expect(decisions.map(item => [item.state, item.artifactHash])).toEqual([['escalated', original.artifactHash], ['accepted', original.artifactHash]])
    expect(decisions[1]?.reviewerCommandId).not.toBe(original.reviewerCommandId)
    expect(traces.get(f.project.id)?.filter(item => item.role === 'executor' || item.role === 'reviewer').map(item => item.role)).toEqual(['executor', 'reviewer', 'reviewer'])
    const { listOwnerTechnicalReviewEvidence } = await import('./project-owner-technical-review')
    expect(listOwnerTechnicalReviewEvidence(f.project.id, undefined, [original.reviewerCommandId])[0]).toMatchObject({ verdict: 'blocked', validationEvidence: [{ command: 'browser:html.loads' }] })
    expect(managementConversation.getOwnerManagementConversation(f.project.id).deliveryValidations?.[0]?.validations[0]).toMatchObject({ command: 'document:markdown', status: 'passed', freshness: 'fresh' })
  } finally { await f.stop() }
}, 30000)

test.each(['accept', 'rework', 'unverified_stop'] as const)('Given手册独立评审中断且费用未知（%s） When确认重评 Then按终止证据保留账本并限制复评范围', async mode => {
  const rework = mode === 'rework'
  const f = await fixture({ development: true, documentRetry: 'provider_stop', rework, unverifiedReviewerStop: mode === 'unverified_stop' })
  try {
    const db = store.getProjectDb()
    const originalReview = () => db.prepare(`SELECT c.id,c.state,c.reserved_cost_micros,c.actual_cost_micros FROM project_owner_execution_commands c
      JOIN project_owner_execution_terminal_evidence e ON e.command_id=c.id WHERE c.grant_id=? AND c.role='reviewer'
      ORDER BY c.rowid LIMIT 1`).get(f.grant.grantId) as { id: string; state: string; reserved_cost_micros: number; actual_cost_micros: number | null } | undefined
    await until(() => originalReview()?.state === 'needs_reconcile', f.project.id)
    const original = originalReview()!
    const requestRows = () => db.prepare('SELECT state,request_id,reserved_cost_micros,settled_cost_micros FROM project_owner_execution_request_reservations WHERE command_id=? ORDER BY rowid').all(original.id)
    const reservations = requestRows()
    expect(reservations.map(row => (row as { state: string }).state)).toEqual(['settled', 'needs_reconcile'])
    const call = ipcHandlers.get(PROJECT_IPC_CHANNELS.RETRY_OWNER_MARKDOWN_REVIEW)!
    const request = { projectId: f.project.id, reviewerCommandId: original.id }
    const reviewRound = managementConversation.getOwnerManagementConversation(f.project.id).reviewHistory?.[0]
    if (mode === 'unverified_stop') {
      expect(reviewRound?.markdownRetryReviewerId).toBeUndefined()
      expect(await call(undefined, request)).toMatchObject({ ok: false })
      expect(originalReview()).toEqual(original)
      expect(requestRows()).toEqual(reservations)
      expect(scheduler.getOwnerAutonomousScheduleStatus(f.project.id).state).toBe('needs_reconcile')
      expect(traces.get(f.project.id)?.filter(item => item.role === 'reviewer')).toHaveLength(1)
      return
    }
    expect(reviewRound).toMatchObject({ markdownRetryReviewerId: original.id, interruptedMarkdownReview: true })
    const [one, repeated] = await Promise.all([call(undefined, request), call(undefined, request)])
    expect(one).toMatchObject({ ok: true })
    expect(repeated).toEqual(one)
    const view = () => managementConversation.getOwnerManagementConversation(f.project.id)
    if (rework) {
      await until(() => actionRows(f.project.id).some(action => action.state === 'blocked'), f.project.id)
      expect(view().reviewHistory?.[0]).toMatchObject({ qualityState: 'blocked' })
      expect(view().messages.some(message => message.kind === 'delivery')).toBe(false)
    } else {
      await until(() => view().messages.some(message => message.kind === 'delivery'), f.project.id)
      expect(view().deliveryValidations?.[0]?.validations[0]).toMatchObject({
        command: 'document:markdown', status: 'passed', freshness: 'fresh',
      })
    }
    expect(await call(undefined, request)).toEqual(one)
    const commandViews = (await import('./project-owner-execution-command')).listOwnerExecutionCommands({ projectId: f.project.id })
    expect(commandViews.find(command => command.commandId === original.id)).toMatchObject({
      reviewReplaced: true, state: 'needs_reconcile', actualCostMicros: null,
    })
    expect(commandViews.filter(command => command.reviewReplaced)).toHaveLength(1)
    expect(originalReview()).toEqual(original)
    expect(requestRows()).toEqual(reservations)
    expect(traces.get(f.project.id)?.filter(item => item.role === 'executor' || item.role === 'reviewer').map(item => item.role)).toEqual(['executor', 'reviewer', 'reviewer'])
  } finally { await f.stop() }
}, 30000)

test('Given 子任务漏写原目标的预算标准 When 子任务被验收 Then 不把缺少逐项金额的成果发布为整体完成', async () => {
  const f = await fixture({ budgetGoalOnly: true })
  try {
    await until(() => managementConversation.getOwnerManagementConversation(f.project.id).messages
      .some(message => message.eventId === `owner-delivery-original-goal-blocked:${f.grant.grantId}`), f.project.id)
    const view = managementConversation.getOwnerManagementConversation(f.project.id)
    expect(actionRows(f.project.id).map(item => item.state)).toEqual(['accepted'])
    expect(view.messages.some(message => message.kind === 'delivery')).toBe(false)
    expect(view.messages.some(message => message.kind === 'attention' && message.content.includes('逐项预算和可复算的合计'))).toBe(true)
    expect(scheduler.getOwnerAutonomousScheduleStatus(f.project.id)).toMatchObject({ nextAction: 'human_decision', reason: expect.stringContaining('整体交付缺少原目标') })
  } finally { await f.stop() }
}, 30000)

test('Given评审和Owner试图放行矛盾候补案例 When核对原稿与质量决定 Then在交付前拒绝并保留冲突依据', async () => {
  const f = await fixture({ rosterScenario: 'final_gate' })
  try {
    const projectId = f.project.id
    await until(() => store.listAgentExecutionsByProject(projectId)
      .some(run => run.status === 'failed' && run.error === 'Owner不能在独立检查未通过或标准未满足时接受成果'), projectId)
    const review = store.getProjectDb().prepare('SELECT response_json, original_response_text FROM project_owner_technical_reviews WHERE project_id=?')
      .get(projectId) as { response_json: string; original_response_text: string }
    expect(JSON.parse(review.original_response_text)).toMatchObject({ verdict: 'approved' })
    expect(JSON.parse(review.response_json)).toMatchObject({ verdict: 'blocked', blockerReason: expect.stringContaining('唯一缺席者是「乙」') })
    expect(actionRows(projectId)).toHaveLength(0)
    expect(managementConversation.getOwnerManagementConversation(projectId).messages.some(message => message.kind === 'delivery')).toBe(false)
  } finally { await f.stop() }
}, 30000)

test('Given原目标只要一份正文 When两个已通过的正文被选为最终成果 Then 暂停发布并保留质量回执', async () => {
  const f = await fixture({ dependent: true, singleTextGoal: true })
  try {
    await until(() => managementConversation.getOwnerManagementConversation(f.project.id).messages
      .some(message => message.eventId === `owner-delivery-original-goal-blocked:${f.grant.grantId}`), f.project.id)
    const { messages } = managementConversation.getOwnerManagementConversation(f.project.id)
    expect(actionRows(f.project.id).map(item => item.state)).toEqual(['accepted', 'accepted'])
    expect(messages.some(message => message.kind === 'delivery')).toBe(false)
    expect(messages.some(message => message.kind === 'attention' && message.content.includes('当前准备交付 2 份'))).toBe(true)
  } finally { await f.stop() }
}, 30000)

test.each([[false, true], [true, true], [false, 'numbered'], [true, 'numbered']] as const)('Given评审和Owner不回填内部版本字段（文件=%s，格式=%s） When正常运行 Then由宿主绑定同一产物并交付', async (development, hostBoundDecisions) => {
  const f = await fixture({ development, hostBoundDecisions, singleTextGoal: !development })
  try {
    await until(() => managementConversation.getOwnerManagementConversation(f.project.id).messages
      .some(message => message.kind === 'delivery'), f.project.id)
    const review = store.getProjectDb().prepare('SELECT response_json, original_response_text FROM project_owner_technical_reviews WHERE project_id=?').get(f.project.id) as { response_json: string; original_response_text: string }
    const raw = JSON.parse(review.original_response_text)
    expect(raw).not.toHaveProperty('artifactHash')
    if (hostBoundDecisions === 'numbered') {
      expect(raw.criteria).toEqual([{ criterionId: 'C1', status: 'met', evidence: '独立核对原件', evidenceId: development ? 'V1' : 'T1' }])
      expect(JSON.parse(review.response_json).criteria[0].quote).toContain(development ? '"validationId"' : '目标范围')
    }
    const action = actionRows(f.project.id)[0]!
    expect(action.state).toBe('accepted')
    expect(JSON.parse(review.response_json).artifactHash).toBe(action.artifactHash)
    expect(traces.get(f.project.id)!.map(trace => trace.role).filter(role => role === 'executor' || role === 'reviewer' || role === 'owner_quality')).toEqual(['executor', 'reviewer', 'owner_quality'])
  } finally { await f.stop() }
}, 30000)

test('Given Owner的证据编号不存在 When同一成果自主补判一次 Then交付并保留原拒绝且不重复派工', async () => {
  const f = await fixture({ hostBoundDecisions: 'numbered', invalidEvidenceReference: true, hold: true })
  try {
    await until(() => pending.has(f.project.id), f.project.id)
    const original = pending.get(f.project.id)!
    scenarios.set(f.project.id, { hostBoundDecisions: 'numbered' })
    original.finish()
    await until(() => managementConversation.getOwnerManagementConversation(f.project.id).messages
      .some(message => message.kind === 'delivery'), f.project.id)
    const { OWNER_INVALID_EVIDENCE_REFERENCE } = await import('./project-owner-quality-protocol')
    expect(runs.getOwnerPlanningRunOutcome(original.executionId)?.detail).toBe(OWNER_INVALID_EVIDENCE_REFERENCE)
    expect(actionRows(f.project.id)[0]).toMatchObject({ state: 'accepted', recoveredFromOwnerExecutionId: original.executionId })
    expect(traces.get(f.project.id)!.map(trace => trace.role)).toEqual(['executor', 'reviewer', 'owner_quality', 'owner_quality'])
  } finally { await f.stop() }
}, 30000)

test.each([true, 'unknown_field'] as const)('Given Owner验收格式/缺项错误 %s When原授权内补判 Then保留原拒绝且不重派执行或评审', async incompleteQualityCriteria => {
  const f = await fixture({ hostBoundDecisions: 'numbered', incompleteQualityCriteria, hold: true })
  try {
    await until(() => pending.has(f.project.id), f.project.id)
    const original = pending.get(f.project.id)!
    scenarios.set(f.project.id, { hostBoundDecisions: 'numbered', useSharedReview: true })
    original.finish()
    await until(() => managementConversation.getOwnerManagementConversation(f.project.id).messages
      .some(message => message.kind === 'delivery'), f.project.id)
    const { OWNER_INCOMPLETE_QUALITY_CRITERIA, OWNER_INVALID_QUALITY_FIELDS } = await import('./project-owner-quality-protocol')
    expect(runs.getOwnerPlanningRunOutcome(original.executionId)?.detail).toBe(incompleteQualityCriteria === true ? OWNER_INCOMPLETE_QUALITY_CRITERIA : OWNER_INVALID_QUALITY_FIELDS)
    expect(actionRows(f.project.id)[0]).toMatchObject({ state: 'accepted', recoveredFromOwnerExecutionId: original.executionId })
    expect(traces.get(f.project.id)!.map(trace => trace.role)).toEqual(['executor', 'reviewer', 'owner_quality', 'owner_quality'])
  } finally { await f.stop() }
}, 30000)

test.each(['auto_rework', 'timing_rework', 'deadline_rework'] as const)('Given候补示例的原文矛盾（%s） When独立评审误判通过 Then保留原回执并自动返工到交付', async rosterScenario => {
  const f = await fixture({ rosterScenario })
  try {
    await until(() => managementConversation.getOwnerManagementConversation(f.project.id).messages
      .some(message => message.kind === 'delivery'), f.project.id)
    const reviews = store.getProjectDb().prepare('SELECT verdict, original_response_text FROM project_owner_technical_reviews WHERE project_id=? ORDER BY rework_ordinal')
      .all(f.project.id) as Array<{ verdict: string; original_response_text: string | null }>
    expect(reviews.map(review => review.verdict)).toEqual(['changes_requested', 'approved'])
    expect(JSON.parse(reviews[0]!.original_response_text!).verdict).toBe('approved')
    if (rosterScenario === 'deadline_rework') {
      const delivery = managementConversation.getOwnerManagementConversation(f.project.id).messages.find(message => message.kind === 'delivery')
      expect(delivery?.delivery?.items[0]?.content).toContain('不能正式补位')
      expect(delivery?.delivery?.items[0]?.content).not.toContain('名单更新为甲、丙、丁')
      const executionPrompts = traces.get(f.project.id)!.filter(item => item.role === 'executor').map(item => item.prompt)
      expect(executionPrompts).toHaveLength(2)
      expect(executionPrompts.every(prompt => prompt.includes('即刻开始也最早于 14:01 完成'))).toBe(true)
    }
    expect(actionRows(f.project.id).map(item => item.state)).toEqual(['rework_authorized', 'accepted'])
    expect(traces.get(f.project.id)!.filter(item => item.role === 'executor').map(item => item.round)).toEqual([0, 1])
  } finally { await f.stop() }
}, 30000)

test('Given换桌表与手册规则冲突 When独立评审提交通过 Then保留原评审且阻止错误验收', async () => {
  const f = await fixture({ development: true, documentRetry: 'conflict' })
  try {
    await until(() => actionRows(f.project.id)[0]?.state === 'escalated', f.project.id)
    const original = actionRows(f.project.id)[0]!
    const call = ipcHandlers.get(PROJECT_IPC_CHANNELS.RETRY_OWNER_MARKDOWN_REVIEW)!
    const result = await call(undefined, { projectId: f.project.id, reviewerCommandId: original.reviewerCommandId })
    expect(result).toMatchObject({ ok: true })
    await until(() => actionRows(f.project.id).length === 2, f.project.id)
    const { listOwnerTechnicalReviewEvidence, findOwnerTableRotationConflict } = await import('./project-owner-technical-review')
    expect(listOwnerTechnicalReviewEvidence(f.project.id)[0]).toMatchObject({
      verdict: 'blocked', blockerReason: expect.stringContaining('1 桌实际保留 0 人'),
    })
    const row = store.getProjectDb().prepare('SELECT original_response_text FROM project_owner_technical_reviews WHERE project_id=? AND reviewer_command_id<>?')
      .get(f.project.id, original.reviewerCommandId) as { original_response_text: string }
    expect(JSON.parse(row.original_response_text).verdict).toBe('approved')
    expect(managementConversation.getOwnerManagementConversation(f.project.id).messages.some(message => message.kind === 'delivery')).toBe(false)
    expect(findOwnerTableRotationConflict(rotationConflict.replace('| 1 桌 A/B | 2 桌 |', '| 1 桌 A/B | 1 桌 |').replace('| 2 桌 A/B | 1 桌 |', '| 2 桌 A/B | 2 桌 |'))).toBeNull()
  } finally { await f.stop() }
}, 30000)

test('Given旧任务把浏览器验证配置给非网页成果 When验证器报错 Then失败落终态且重复核对复用原回执', async () => {
  const f = await fixture({ development: true, browserWithoutHtml: true })
  try {
    await until(() => managementConversation.getOwnerManagementConversation(f.project.id).messages
      .some(message => message.content.includes('研发范围内没有可验证的 HTML 目标文件')), f.project.id)
    const command = store.getProjectDb().prepare("SELECT id, source_task_id FROM project_owner_execution_commands WHERE grant_id=? AND role='executor'")
      .get(f.grant.grantId) as { id: string; source_task_id: string }
    const { listDevelopmentValidations, runOwnerDevelopmentValidations } = await import('./development-validation-service')
    const before = listDevelopmentValidations(command.source_task_id)
    expect(before).toHaveLength(1)
    expect(before[0]).toMatchObject({ command: 'browser:html.loads', status: 'failed', exitCode: null })
    expect((await runOwnerDevelopmentValidations(command.id))).toEqual(before)
    expect(listDevelopmentValidations(command.source_task_id)).toEqual(before)
  } finally { await f.stop() }
}, 30000)

test('Given代码白名单验证失败且Reviewer仍声称通过 WhenOwner质量链续跑 Then拒绝保存通过评审与质量验收且不启动后继', async () => {
  const f = await fixture({ development: true, dependent: true, validationFails: true })
  try {
    await until(() => {
      const reviewer = store.getProjectDb().prepare("SELECT state FROM project_owner_execution_commands WHERE grant_id=? AND role='reviewer' ORDER BY created_at LIMIT 1").get(f.grant.grantId) as { state: string } | undefined
      return Boolean(reviewer && !['reserved', 'queued', 'running'].includes(reviewer.state))
    }, f.project.id)
    const commands = store.getProjectDb().prepare('SELECT role,state FROM project_owner_execution_commands WHERE grant_id=? ORDER BY created_at').all(f.grant.grantId) as { role: string; state: string }[]
    expect(commands.map(item => item.role)).toEqual(['executor', 'reviewer'])
    expect(commands.every(item => item.state === 'settled')).toBe(true)
    const validations = await import('./development-validation-service')
    const executor = store.getProjectDb().prepare("SELECT execution_id,source_task_id FROM project_owner_execution_commands WHERE grant_id=? AND role='executor'").get(f.grant.grantId) as { execution_id: string; source_task_id: string }
    const validation = validations.listDevelopmentValidations(executor.source_task_id).find(item => item.executionId === executor.execution_id)
    expect(validation).toMatchObject({ status: 'failed', exitCode: 1 })
    expect((await import('./project-owner-technical-review')).listOwnerTechnicalReviewEvidence(f.project.id)).toHaveLength(0)
    const messages = (await import('./project-owner-management-store')).getOwnerManagementView(f.project.id).messages
    expect(messages.some(message => message.eventId.startsWith('owner-review-evidence-rejected:') && message.content.includes('没有可采信的评审结果'))).toBe(true)
    expect(messages.some(message => message.kind === 'delivery')).toBe(false)
    expect(actionRows(f.project.id)).toHaveLength(0)
    expect(f.tasks().every(task => task.status === 'paused')).toBe(true)
    expect(traces.get(f.project.id)!.filter(item => item.role === 'owner_quality')).toHaveLength(0)
    const downstreamTask = f.tasks().find(task => task.id !== executor.source_task_id)!
    expect(traces.get(f.project.id)!.filter(item => item.role === 'executor' && item.taskId === downstreamTask.id)).toHaveLength(0)
  } finally { f.stop() }
}, 120000)

test('Given后继命令已排队 When启动前预算不足或上游成果变化/提示被追加 Then拒绝使用旧冻结交接', async () => {
  const f = await fixture({ dependent: true, hold: true })
  let deliveryPath = ''
  let originalDelivery: Buffer | undefined
  try {
    await until(() => pending.has(f.project.id))
    const held = pending.get(f.project.id)!
    f.stop()
    held.finish()
    await until(() => Boolean(runs.getOwnerPlanningRunOutcome(held.executionId)?.qualityDecision))
    const accepted = actions.applyOwnerQualityDecision(f.project.id, held.executionId)
    expect(accepted.state).toBe('accepted')

    const edge = store.listTaskDependencies(f.project.id)[0]!
    const downstream = f.tasks().find(task => task.id === edge.taskId)!
    const executor = store.getProjectDb().prepare("SELECT execution_id FROM project_owner_execution_commands WHERE source_task_id=? AND role='executor' AND state='settled'").get(edge.dependsOnTaskId) as { execution_id: string }
    const textDelivery = await import('./project-owner-text-delivery')
    deliveryPath = textDelivery.ownerTextDeliveryFile(f.project.id, executor.execution_id)!
    originalDelivery = readFileSync(deliveryPath)

    const command = await import('./project-owner-execution-command')
    const queued = command.reserveAndQueueAutonomousOwnerCommand({ projectId: f.project.id }, {
      grantId: f.grant.grantId,
      taskId: downstream.id,
      role: 'executor',
      reworkOrdinal: 0,
      expectedRevalidationRevision: f.grant.revalidationRevision,
    })
    expect(queued.executionId).toBeTruthy()
    expect(() => command.assertOwnerCommandUpstreamHandoffsCurrent(queued.commandId)).not.toThrow()

    const database = store.getProjectDb()
    const budget = database.prepare('SELECT max_cost_micros, max_runs FROM project_owner_execution_grants WHERE id=?').get(f.grant.grantId) as { max_cost_micros: number; max_runs: number }
    const reservation = database.prepare('SELECT reserved_cost_micros FROM project_owner_execution_commands WHERE id=?').get(queued.commandId) as { reserved_cost_micros: number }
    const usage = database.prepare(`SELECT COALESCE(SUM(CASE WHEN state='released' THEN 0 ELSE 1 END),0) AS runs,
      COALESCE(SUM(CASE WHEN state='released' THEN 0 WHEN state='settled' AND actual_cost_micros IS NOT NULL THEN actual_cost_micros WHEN actual_cost_micros > reserved_cost_micros THEN actual_cost_micros ELSE reserved_cost_micros END),0) AS committed
      FROM project_owner_execution_commands WHERE grant_id=? AND id<>?`).get(f.grant.grantId, queued.commandId) as { runs: number; committed: number }
    const constrainedBudget = usage.committed + (reservation.reserved_cost_micros - 1) * (budget.max_runs - usage.runs)
    try {
      database.prepare('UPDATE project_owner_execution_grants SET max_cost_micros=? WHERE id=?').run(constrainedBudget, f.grant.grantId)
      expect(() => command.assertOwnerCommandUpstreamHandoffsCurrent(queued.commandId)).toThrow(/额度不足以覆盖/)
    } finally {
      database.prepare('UPDATE project_owner_execution_grants SET max_cost_micros=? WHERE id=?').run(budget.max_cost_micros, f.grant.grantId)
    }

    writeFileSync(deliveryPath, '{}')
    expect(() => command.assertOwnerCommandUpstreamHandoffsCurrent(queued.commandId)).toThrow(/成果|完整性/)
    writeFileSync(deliveryPath, originalDelivery)

    const queuedExecution = store.getAgentExecution(queued.executionId)!
    store.updateAgentExecution(queued.executionId, { prompt: `${queuedExecution.prompt}\n<untrusted-upstream-artifacts>\n[]\n</untrusted-upstream-artifacts>` })
    expect(() => command.assertOwnerCommandUpstreamHandoffsCurrent(queued.commandId)).toThrow('提示不一致')
    expect(store.getProjectDb().prepare('SELECT state FROM project_owner_execution_commands WHERE id=?').get(queued.commandId)).toEqual({ state: 'queued' })
  } finally {
    if (deliveryPath && originalDelivery) writeFileSync(deliveryPath, originalDelivery)
    f.stop()
  }
}, 15000)

test('Given独立评审只计通知片段 When完整交付超出用户字数 Then只接受授权内返工后的正文', async () => {
  const f = await fixture({ boundedText: true })
  try {
    await until(() => f.tasks()[0]?.status === 'completed')
    expect(actionRows(f.project.id).map(item => [item.state, item.decision.verdict])).toEqual([
      ['rework_authorized', 'accept'], ['accepted', 'accept'],
    ])
    const business = traces.get(f.project.id)!.filter(item => ['executor','reviewer'].includes(item.role))
    expect(business.map(item => [item.role, item.round])).toEqual([['executor', 0], ['reviewer', 0], ['executor', 1], ['reviewer', 1]])
    expect(business[2]!.prompt).toContain('完整交付正文')
    await until(() => managementConversation.getOwnerManagementConversation(f.project.id).messages.some(message => message.kind === 'delivery'))
    const delivery = managementConversation.getOwnerManagementConversation(f.project.id).messages.find(message => message.kind === 'delivery')
    expect(delivery?.delivery?.items.map(item => item.content)).toEqual([borrowerNotice])
  } finally { f.stop() }
}, 15000)

test('GivenReviewer漏检真实文本缺陷 WhenOwner独立判断返工 Then传递Owner具体发现，重新执行和复验后验收', async () => {
  const f = await fixture({ rework: true, ownerDefect: true })
  try {
    await until(() => f.tasks()[0]?.status === 'completed')
    expect(actionRows(f.project.id).map(item => item.state)).toEqual(['rework_authorized','accepted'])
    const business = traces.get(f.project.id)!.filter(item => ['executor','reviewer'].includes(item.role))
    expect(business.map(item => [item.role,item.round])).toEqual([['executor',0],['reviewer',0],['executor',1],['reviewer',1]])
    expect(business[2]!.prompt).toContain('补充受众依据并保留明确范围')
    expect(actionRows(f.project.id)[0]!.artifactHash).not.toBe(actionRows(f.project.id)[1]!.artifactHash)
    const view = managementConversation.getOwnerManagementConversation(f.project.id)
    const pattern = view.reworkReports?.[0]?.patterns[0]
    expect(pattern).toMatchObject({ firstObservedStage: 'owner', retest: {
      status: 'passed', round: { reworkOrdinal: 1, outcome: 'accepted' }, reviewer: { status: 'met' }, owner: { status: 'met' },
    } })
    expect(view.reviewHistory?.some(round => round.id === pattern?.retest?.round.roundId)).toBe(true)
  } finally { f.stop() }
}, 15000)

test('Given第二轮仍缺少相同依据 When返工额度用完 Then显示重复缺陷和两笔真实评审记录', async () => {
  const f = await fixture({ rework: 'repeat', maxRework: 1 })
  const changes: string[] = []
  const { onOwnerManagementChanged } = await import('./project-owner-management-events')
  const off = onOwnerManagementChanged(change => {
    if (change.projectId === f.project.id && change.reviewerCommandId) changes.push(change.reviewerCommandId)
  })
  try {
    await until(() => actionRows(f.project.id).length === 2, f.project.id)
    const actions = actionRows(f.project.id)
    expect(actions.map(item => item.state)).toEqual(['rework_authorized', 'blocked'])
    await until(() => changes.includes(actions[1]!.reviewerCommandId), f.project.id)
    const view = managementConversation.getOwnerManagementConversation(f.project.id)
    const report = view.reworkReports?.[0]
    expect(report).toMatchObject({ failedRounds: 2, reworkRounds: 1, patterns: [{ criterion: '明确目标范围与受众依据', firstObservedStage: 'review', requestedChange: '补充受众依据并保留明确范围' }] })
    const failures = report?.patterns[0]?.failures ?? []
    expect(failures.map(item => item.reviewerCommandId)).toEqual(actions.map(item => item.reviewerCommandId))
    expect(failures.every(item => view.reviewHistory?.some(row => row.id === item.roundId))).toBe(true)
    expect(report?.patterns[0]?.retest).toMatchObject({ status: 'failed', round: { reviewerCommandId: actions[1]!.reviewerCommandId, outcome: 'blocked' } })
    expect(report?.patterns[0]?.trials).toBeUndefined()
    expect(f.tasks()[0]!.status).toBe('paused')
  } finally { off(); f.stop() }
}, 15000)

test('Given同一标准两次未通过 When授权内返工及相似任务首派 Then记录试用和对应的独立评审', async () => {
  const f = await fixture({ rework: 'trial', maxRework: 2 })
  try {
    await until(() => f.tasks().length === 2 && f.tasks().every(task => task.status === 'completed'), f.project.id)
    const commands = traces.get(f.project.id)!.filter(item => ['executor', 'reviewer'].includes(item.role))
    expect(commands).toHaveLength(8)
    expect(commands.filter(item => item.prompt.includes('<owner-preflight-trial>')).map(item => [item.role, item.round])).toEqual([['executor', 2], ['executor', 0]])
    const view = managementConversation.getOwnerManagementConversation(f.project.id)
    const pattern = view.reworkReports?.find(report => report.failedRounds === 2)?.patterns[0]
    expect(pattern).toMatchObject({ criterion: '明确目标范围与受众依据', trials: [
      { sameTask: true, ordinal: 2, result: { status: 'passed' } },
      { sameTask: false, ordinal: 0, result: { status: 'passed' }, delivery: { firstPass: true, reworkRounds: 0 } },
    ] })
    expect(pattern?.trials?.every(trial => view.reviewHistory?.some(round => round.id === trial.result?.round.roundId))).toBe(true)
    const saved = store.getProjectDb().prepare('SELECT first_delivery FROM project_owner_rework_trials WHERE project_id=? ORDER BY first_delivery').all(f.project.id)
    expect(saved).toEqual([{ first_delivery: 0 }, { first_delivery: 1 }])
    const db = store.getProjectDb()
    const ready = db.prepare("SELECT executor_command_id FROM project_owner_rework_trials WHERE grant_id=? AND first_delivery=0").get(f.grant.grantId) as { executor_command_id: string }
    const addRecent = `INSERT INTO project_owner_execution_commands
      (id,project_id,grant_id,idempotency_key,source_task_id,source_step_link_id,source_version,source_hash,employee_id,role,rework_ordinal,reserved_cost_micros,state,ack_fingerprint,created_at,updated_at)
      SELECT ?,project_id,grant_id,?,source_task_id,source_step_link_id,source_version,source_hash,employee_id,role,99,reserved_cost_micros,'released',ack_fingerprint,?,?
      FROM project_owner_execution_commands WHERE id=?`
    for (let i = 0; i < 13; i++) db.prepare(addRecent).run(`trial-history-${i}`, `trial-key-${i}`, Date.now() + i + 1000, Date.now() + i + 1000, ready.executor_command_id)
    const retained = managementConversation.getOwnerManagementConversation(f.project.id).reworkReports?.find(report => report.failedRounds === 2)
    expect(retained?.patterns[0]?.trials).toEqual(pattern?.trials)
  } finally { f.stop() }
}, 15000)

test('Given另一任务使用相同标准但交付目标不同 When新任务首派 Then沿用原委派，不计入对照', async () => {
  const f = await fixture({ rework: 'trial', maxRework: 2, trialDifferentOutcome: true })
  try {
    await until(() => actionRows(f.project.id).length === 4, f.project.id)
    expect(actionRows(f.project.id).map(action => action.state)).toEqual(['rework_authorized', 'rework_authorized', 'accepted', 'blocked'])
    const trials = traces.get(f.project.id)!.filter(item => item.role === 'executor' && item.prompt.includes('<owner-preflight-trial>'))
    expect(trials.map(item => item.round)).toEqual([2])
    expect(managementConversation.getOwnerManagementConversation(f.project.id).reworkReports?.find(report => report.failedRounds === 2)?.patterns[0]?.trials)
      .toMatchObject([{ sameTask: true, ordinal: 2 }])
  } finally { f.stop() }
}, 15000)

test('Given返工额度为零 WhenOwner发现缺陷 Then保留决定并明确阻断，不新增员工请求或验收', async () => {
  const f = await fixture({ rework: true, maxRework: 0 })
  try {
    await until(() => actionRows(f.project.id).length === 1)
    expect(actionRows(f.project.id)[0]!.state).toBe('blocked')
    expect(actionRows(f.project.id)[0]!.detail).toContain('额度不足')
    expect(f.tasks()[0]!.status).toBe('paused')
    expect(traces.get(f.project.id)!.filter(item => ['executor','reviewer'].includes(item.role))).toHaveLength(2)
  } finally { f.stop() }
}, 15000)

test('Given质量决定被阻断且已有旧重复观察 When处理重复结果 Then保留原阻断并继续处理后续消息', async () => {
  const f = await fixture({ rework: true, maxRework: 0 })
  try {
    await until(() => actionRows(f.project.id).length === 1)
    const original = actionRows(f.project.id)[0]!
    expect(original.state).toBe('blocked')
    // 其他任务的较新轮次不能把仍阻断的任务挤出当前风险投影。
    const db = store.getProjectDb()
    const executor = db.prepare("SELECT id FROM project_owner_execution_commands WHERE grant_id=? AND role='executor' LIMIT 1").get(f.grant.grantId) as { id: string }
    for (let i = 0; i < 13; i++) db.prepare(`INSERT INTO project_owner_execution_commands
      (id,project_id,grant_id,idempotency_key,source_task_id,source_step_link_id,source_version,source_hash,employee_id,role,rework_ordinal,reserved_cost_micros,state,ack_fingerprint,created_at,updated_at)
      SELECT ?,project_id,grant_id,?,?,source_step_link_id,source_version,source_hash,employee_id,'executor',0,reserved_cost_micros,'released',ack_fingerprint,?,?
      FROM project_owner_execution_commands WHERE id=?`).run(`extra-${i}`, `extra-key-${i}`, `extra-task-${i}`, Date.now() + i + 1000, Date.now() + i + 1000, executor.id)
    expect(managementConversation.getOwnerManagementConversation(f.project.id).reviewHistory?.find(round => round.businessTaskId === original.taskId)?.qualityState).toBe('blocked')
    const row = store.getProjectDb().prepare('SELECT execution_id FROM project_owner_execution_commands WHERE id=?').get(original.reviewerCommandId) as { execution_id: string }
    const observations = await import('./project-owner-management-execution')
    const { recordOwnerManagementObservation, getOwnerManager } = await import('./project-owner-management-store')
    const duplicate = observations.readOwnerExecutionObservation(f.project.id, row.execution_id, 'terminal')
    recordOwnerManagementObservation(f.project.id, goals.getProjectOwnerGoalDraft(f.project.id)!.revision, duplicate.observation, duplicate.taskId, createHash('sha256').update(randomUUID()).digest('hex'))
    await until(() => managementConversation.getOwnerManagementConversation(f.project.id).messages.some(message => message.content.includes('重复结果未应用，原阻断和恢复条件保留')))
    expect(managementConversation.getOwnerManagementConversation(f.project.id).messages.find(message => message.content.includes('重复结果未应用，原阻断和恢复条件保留'))?.kind).toBe('attention')
    expect(actionRows(f.project.id)).toEqual([original])
    expect(store.getTask(original.taskId)?.status).toBe('paused')
    scenarios.set(f.project.id, { answerBlockedQuestion: true })
    const user = sendOwnerManagementMessage({ projectId: f.project.id, conversationId: getOwnerManager(f.project.id)!.conversationId, requestId: randomUUID(), expectedGoalRevision: 1, content: '请说明当前阻断。' })
    await until(() => Boolean(store.getProjectDb().prepare("SELECT planning_task_id FROM project_owner_planning_links WHERE project_id=? AND json_extract(payload,'$.conversationMessageId')=?").get(f.project.id, user.id)))
    await until(() => managementConversation.getOwnerManagementConversation(f.project.id).messages.some(message => message.content === '原质量决定仍被阻断，请先核对返工额度。'))
    expect(actionRows(f.project.id)).toEqual([original])
    expect(store.getTask(original.taskId)?.status).toBe('paused')
  } finally { f.stop() }
}, 15000)

test('GivenOwner决定因任务状态变化被阻断 When任务恢复等待且准确授权仍有效 Then追加新观察和新决定并保留旧阻断', async () => {
  const f = await fixture({ hold: true })
  try {
    await until(() => pending.has(f.project.id))
    const held = pending.get(f.project.id)!
    f.stop()
    held.finish()
    await until(() => Boolean(runs.getOwnerPlanningRunOutcome(held.executionId)?.qualityDecision))
    const task = f.tasks()[0]!
    store.getProjectDb().prepare("UPDATE tasks SET status='in_progress' WHERE id=?").run(task.id)
    const first = actions.applyOwnerQualityDecision(f.project.id, held.executionId)
    expect(first.state).toBe('blocked')
    expect(first.detail).toContain('目标、资料、计划')
    expect(store.getTask(task.id)?.status).toBe('in_progress')
    store.getProjectDb().prepare("UPDATE tasks SET status='paused' WHERE id=?").run(task.id)
    const recovery = actions.getOwnerQualityRecovery(f.project.id, first.reviewerCommandId)
    expect(recovery?.previousExecutionId).toBe(first.ownerExecutionId)
    scenarios.set(f.project.id, {})
    const execution = await import('./project-owner-management-execution')
    execution.scanOwnerExecutionObservations(f.project.id)
    const restartManagement = management.startOwnerManagementLoop()
    await until(() => actionRows(f.project.id).length === 2)
    restartManagement()
    expect(actionRows(f.project.id).map(item => item.state)).toEqual(['blocked', 'accepted'])
    expect(managementConversation.getOwnerManagementConversation(f.project.id).reviewHistory?.find(round => round.businessTaskId === task.id)?.qualityState).toBe('accepted')
    expect(actionRows(f.project.id)[1]!.ownerExecutionId).not.toBe(first.ownerExecutionId)
    expect(f.tasks()[0]!.status).toBe('completed')
    expect(traces.get(f.project.id)!.filter(item => ['executor','reviewer'].includes(item.role))).toHaveLength(2)
    expect(actions.applyOwnerQualityDecision(f.project.id, first.ownerExecutionId)).toEqual(first)
    expect(actionRows(f.project.id)).toHaveLength(2)
    expect(f.tasks()[0]!.status).toBe('completed')
  } finally { f.stop() }
}, 15000)

test('GivenOwner判断在途 When业务授权撤销后返回 Then决定保留但不能完成Task或续派', async () => {
  const f = await fixture({ hold: true, dependent: true })
  try {
    await until(() => pending.has(f.project.id))
    store.getProjectDb().prepare("UPDATE project_owner_execution_grants SET state='paused' WHERE id=?").run(f.grant.grantId)
    const held = pending.get(f.project.id)!; held.finish()
    await until(() => Boolean(runs.getOwnerPlanningRunOutcome(held.executionId)))
    const outcome = runs.getOwnerPlanningRunOutcome(held.executionId)!
    expect(outcome.state).toBe('stale')
    expect(runs.getOwnerPlanningRunReceipt(outcome.receiptId)!.responseText).toContain('quality_decision')
    expect(actionRows(f.project.id)).toHaveLength(0)
    expect(f.tasks().every(task => task.status === 'paused')).toBe(true)
  } finally { f.stop() }
}, 15000)


test('Given仅完整文本的旧业务许可 When独立评审通过 Then不自动授予Owner子任务验收', async () => {
  const f = await fixture({ legacy: true })
  try {
    await until(() => traces.get(f.project.id)!.filter(item => item.role === 'owner_analysis').length >= 2)
    expect(scheduler.getOwnerAutonomousScheduleStatus(f.project.id).nextAction).toBe('await_business_acceptance')
    expect(actionRows(f.project.id)).toHaveLength(0)
    expect(f.tasks()[0]!.status).toBe('paused')
  } finally { f.stop() }
}, 15000)

test('Given 旧业务许可的准确交付 When 暂缓或正式验收 Then 对话与交付链原子保存并支持同请求重试', async () => {
  const f = await fixture({ legacy: true, development: true })
  try {
    await until(() => scheduler.getOwnerAutonomousScheduleStatus(f.project.id).nextAction === 'await_business_acceptance')
    await f.stop()
    const commands = (await import('./project-owner-execution-command')).listOwnerExecutionCommands({ projectId: f.project.id })
    const executor = commands.find(command => command.role === 'executor')!
    const chainService = await import('./project-chain-service')
    const base = chainService.updateProjectChain(f.project.id, 0, { kind: 'decision', title: '修复方向', rationale: '完成修复', evidence: '测试依据' })
    const task = f.tasks()[0]!, owner = task.assignee!.userId
    const draft = chainService.updateProjectChainAsActor(f.project.id, base.revision, { kind: 'draft', taskId: task.id, title: '代码交付', content: '已修复', criteria: '验证通过', recipient: 'local-user', decisionIds: [base.decisions[0]!.id], executionId: executor.executionId!, responsibilities: { ownerId: owner, reviewerId: 'local-user', recipientId: 'local-user' } }, owner)
    const submitted = chainService.updateProjectChainAsActor(f.project.id, draft.revision, { kind: 'submit', draftId: draft.drafts[0]!.id }, owner)
    const target = submitted.drafts[0]!, status = scheduler.getOwnerAutonomousScheduleStatus(f.project.id)
    const service = await import('./project-owner-chain-decision')
    const request = { projectId: f.project.id, requestId: randomUUID(), grantId: f.grant.grantId, taskId: task.id, reworkOrdinal: status.reworkOrdinal!, revision: submitted.revision, draftId: target.id, version: target.version, choice: 'later' as const, comment: '', completedCriteria: [] }
    expect(service.decideOwnerChainDelivery(request).revision).toBe(submitted.revision)
    expect(service.decideOwnerChainDelivery(request).revision).toBe(submitted.revision)
    const laterMessages = managementConversation.getOwnerManagementConversation(f.project.id).messages.filter(message => message.chainReview?.requestHash && message.chainReview.choice === 'later')
    expect(laterMessages).toHaveLength(1)
    const pendingConversation = await import('./project-owner-management-conversation')
    pendingConversation.hasUnstartedOwnerConversation(f.project.id)
    pendingConversation.preparePendingOwnerConversation(f.project.id)
    expect(store.getProjectDb().prepare("SELECT COUNT(*) AS n FROM project_owner_planning_links WHERE project_id=? AND json_extract(payload, '$.conversationMessageId')=?").get(f.project.id, laterMessages[0]!.id)).toEqual({ n: 0 })
    expect(() => service.decideOwnerChainDelivery({ ...request, choice: 'accept', comment: '核对通过' })).toThrow('不同决定')
    const acceptance = { ...request, requestId: randomUUID(), choice: 'accept' as const, comment: '逐项核对通过', completedCriteria: target.definitionOfDone }
    expect(() => service.decideOwnerChainDelivery({ ...acceptance, version: target.version + 1 })).toThrow('交付版本')
    store.getProjectDb().prepare("CREATE TRIGGER owner_test_record_failure BEFORE INSERT ON project_owner_management_messages WHEN json_extract(NEW.payload, '$.chainReview.choice') = 'accept' BEGIN SELECT RAISE(ABORT, '模拟对话写入失败'); END").run()
    expect(() => service.decideOwnerChainDelivery(acceptance)).toThrow('模拟对话写入失败')
    store.getProjectDb().prepare('DROP TRIGGER owner_test_record_failure').run()
    expect(chainService.getProjectChain(f.project.id).revision).toBe(submitted.revision)
    expect(chainService.getProjectChain(f.project.id).drafts[0]!.status).toBe('submitted')
    const accepted = service.decideOwnerChainDelivery(acceptance)
    expect(accepted.drafts[0]!.status).toBe('accepted')
    expect(service.decideOwnerChainDelivery(acceptance).revision).toBe(accepted.revision)
    expect(managementConversation.getOwnerManagementConversation(f.project.id).messages.filter(message => message.chainReview?.choice === 'accept')).toHaveLength(1)
  } finally { await f.stop() }
}, 30000)

test('Given准确Reviewer成果 WhenOwner判定协议或内部返工入口被篡改 Then拒绝错版本、虚构依据与无决定续派', async () => {
  const f = await fixture({ hold: true })
  try {
    await until(() => pending.has(f.project.id))
    const held = pending.get(f.project.id)!, execution = store.getAgentExecution(held.executionId)!
    const snapshot = source.readOwnerPlanningSnapshot(execution.entityId)!, context = snapshot.context, delivery = context.conversation!.deliveryReview!
    const decision = { reviewerCommandId: delivery.review!.reviewerCommandId, artifactHash: delivery.artifact!.contentSha256, verdict: 'accept', reason: '根据完整正文核对', criteria: [{ criterion: '明确目标范围与受众依据', status: 'met', evidence: '逐项检查', quote: '目标范围' }], findings: [] }
    const { parseOwnerQualityDecision } = await import('./project-owner-quality-protocol')
    const { parseProjectOwnerPlanningResponse } = await import('./project-owner-planning-protocol')
    expect(parseOwnerQualityDecision(decision, context).verdict).toBe('accept')
    const echoed = { schemaVersion: 1, kind: 'quality_decision', message: '已核对', decision, qualityLimits: delivery.qualityLimits }
    expect(parseProjectOwnerPlanningResponse(echoed, context).kind).toBe('quality_decision')
    for (const changed of [{ remainingRuns: -1 }, { remainingCostMicros: 9_999_999 }, { extra: true }]) {
      expect(() => parseProjectOwnerPlanningResponse({ ...echoed, qualityLimits: { ...delivery.qualityLimits, ...changed } }, context)).toThrow('未知字段')
    }
    for (const patch of [{ artifactHash: '0'.repeat(64) }, { reviewerCommandId: randomUUID() }, { criteria: [{ ...decision.criteria[0], quote: '正文不存在的引用' }] }, { criteria: [{ ...decision.criteria[0], status: 'not_verified', quote: null }] }, { criteria: [] }]) expect(() => parseOwnerQualityDecision({ ...decision, ...patch }, context)).toThrow()
    const old = structuredClone(context); delete old.conversation!.deliveryReview!.qualityDecisionVersion
    expect(() => parseOwnerQualityDecision(decision, old)).toThrow('缺少')
    const outdated = structuredClone(context); outdated.conversation!.currentPlan!.revision++
    expect(() => parseOwnerQualityDecision(decision, outdated)).toThrow('当前方案')
    expect(() => (require('./project-owner-execution-command') as typeof import('./project-owner-execution-command')).reserveAndQueueAutonomousOwnerCommand({ projectId: f.project.id }, { grantId: f.grant.grantId, taskId: f.tasks()[0]!.id, role: 'executor', reworkOrdinal: 1, expectedRevalidationRevision: f.grant.revalidationRevision })).toThrow('返工前置')
    held.finish(); await until(() => actionRows(f.project.id).length === 1)
  } finally { f.stop() }
}, 15000)


test('GivenOwner决定已保存且未投影 When数据库重开并重放 Then只完成一次Task并保留Owner身份审计', async () => {
  const f = await fixture({ hold: true })
  await until(() => pending.has(f.project.id)); f.stop()
  const held = pending.get(f.project.id)!; held.finish()
  expect(runs.getOwnerPlanningRunOutcome(held.executionId)?.qualityDecision?.verdict).toBe('accept')
  expect(actionRows(f.project.id)).toHaveLength(0)
  store.closeProjectDb(); await store.initProjectDb()
  const action = actions.applyOwnerQualityDecision(f.project.id, held.executionId)
  expect(action.state).toBe('accepted')
  expect(f.tasks()[0]!.status).toBe('completed')
  expect(actions.applyOwnerQualityDecision(f.project.id, held.executionId)).toEqual(action)
  expect((store.getProjectDb().prepare("SELECT COUNT(*) AS count FROM project_activities WHERE project_id=? AND action='owner_quality_decision'").get(f.project.id) as { count: number }).count).toBe(1)
  expect(() => store.getProjectDb().prepare("UPDATE project_owner_quality_actions SET task_id='changed' WHERE reviewer_command_id=?").run(action.reviewerCommandId)).toThrow('immutable')
}, 15000)

test('GivenTask更新后活动写入故障 When执行Owner验收 ThenSAVEPOINT回滚Task，保留阻断而非半验收', async () => {
  const f = await fixture({ hold: true })
  await until(() => pending.has(f.project.id)); f.stop()
  const held = pending.get(f.project.id)!; held.finish()
  store.getProjectDb().exec("CREATE TRIGGER owner_quality_fail_activity BEFORE INSERT ON project_activities WHEN NEW.action='updated' BEGIN SELECT RAISE(ABORT,'合成活动写入故障'); END")
  try {
    const action = actions.applyOwnerQualityDecision(f.project.id, held.executionId)
    expect(action.state).toBe('blocked')
    expect(action.detail).toContain('合成活动写入故障')
    expect(f.tasks()[0]!.status).toBe('paused')
    expect(f.tasks()[0]!.completionNotes).toBeFalsy()
    expect(actionRows(f.project.id)).toHaveLength(1)
  } finally { store.getProjectDb().exec('DROP TRIGGER IF EXISTS owner_quality_fail_activity') }
}, 15000)

for (const compatibility of [
  { name: '缺kind', scenario: { omitQualityKind: true }, detail: 'Owner执行跟进只允许分析回应或必要协商' },
  { name: '附加已满足项目标准', scenario: { extraQualityCriteria: true }, detail: 'Owner质量决定与准确评审/成果不匹配' },
  { name: '代码引用缩进误判', scenario: { development: true, indentedQualityQuote: true }, detail: 'Owner质量决定未按准确标准逐项判断或引用不符' },
] as Array<{ name: string; scenario: Scenario; detail: string }>) test(`Given旧版本将${compatibility.name}质量决定拒绝 When本地重验完整原文 Then追加恢复记录并保持原失败和调用次数`, async () => {
  const f = await fixture(compatibility.scenario)
  try {
    await until(() => f.tasks().every(task => task.status === 'completed'), f.project.id)
    const action = actionRows(f.project.id)[0]!
    const outcome = runs.getOwnerPlanningRunOutcome(action.ownerExecutionId)!
    const before = traces.get(f.project.id)!.length
    // 仅在隔离测试库重建旧解析器的分类；原始回执与正文不变。
    const failed = { executionId: outcome.executionId, receiptId: outcome.receiptId, state: 'failed', detail: compatibility.detail }
    const integrityHash = createHash('sha256').update(JSON.stringify(failed)).digest('hex')
    store.getProjectDb().prepare('UPDATE project_owner_planning_run_outcomes SET payload=? WHERE execution_id=?').run(JSON.stringify({ ...failed, integrityHash }), outcome.executionId)
    expect(runs.recoverLegacyOwnerConversationReply(outcome.executionId)).toMatchObject({ state: 'replied', qualityDecision: { verdict: 'accept' } })
    const originalText = runs.getOwnerPlanningRunReceipt(outcome.receiptId)!.responseText
    if (compatibility.scenario.omitQualityKind) expect(originalText).not.toContain('"kind"')
    else expect(JSON.parse(originalText).decision.criteria).toHaveLength(compatibility.scenario.extraQualityCriteria ? 2 : 1)
    expect(runs.getOwnerPlanningRunOutcome(outcome.executionId)?.qualityDecision?.criteria).toHaveLength(1)
    if (compatibility.scenario.indentedQualityQuote) {
      expect(JSON.parse(originalText).decision.criteria[0].quote).toBe('    answer: 42')
      expect(runs.getOwnerPlanningRunOutcome(outcome.executionId)?.qualityDecision?.criteria[0]?.quote).toBe('answer: 42')
    }
    expect(store.getProjectDb().prepare("SELECT json_extract(payload, '$.state') AS state FROM project_owner_planning_run_outcomes WHERE execution_id=?").get(outcome.executionId)).toEqual({ state: 'failed' })
    expect(actions.applyOwnerQualityDecision(f.project.id, outcome.executionId)).toEqual(action)
    expect(runs.recoverLegacyOwnerConversationReply(outcome.executionId)).toMatchObject({ state: 'replied' })
    expect(traces.get(f.project.id)).toHaveLength(before)
  } finally { await f.stop() }
}, 60_000)

test('Given历史代码评审因未验证项引用被拒 When从同一终态恢复 Then保留未验证项且不重跑评审', async () => {
  const f = await fixture({ development: true, invalidReviewQuote: true })
  try {
    await until(() => managementConversation.getOwnerManagementConversation(f.project.id).messages.some(message => message.eventId.startsWith('owner-review-evidence-rejected:')), f.project.id)
    await f.stop()
    const db = store.getProjectDb()
    const row = db.prepare("SELECT id,execution_id,grant_id,source_task_id FROM project_owner_execution_commands WHERE project_id=? AND role='reviewer'").get(f.project.id) as { id: string; execution_id: string; grant_id: string; source_task_id: string }
    const execution = store.getAgentExecution(row.execution_id)!
    const historical = JSON.parse(execution.resultSummary!)
    historical.verdict = 'blocked'
    historical.blockerReason = '缺少交互验证'
    historical.criteria[0].status = 'not_verified'
    const raw = JSON.stringify(historical)
    const path = (await import('./config-paths')).getAgentSessionMessagesPath(execution.sessionId)
    writeFileSync(path, [JSON.stringify({ type: 'assistant', session_id: execution.sessionId, message: { content: [{ type: 'text', text: raw }] } }), JSON.stringify({ type: 'result', subtype: 'success', session_id: execution.sessionId })].join('\n') + '\n')
    db.prepare('UPDATE agent_executions SET result_summary=? WHERE id=?').run(raw, execution.id)
    const recovery = await import('./project-owner-review-recovery')
    expect(recovery.recoverOwnerReviewEvidence(f.project.id, row.grant_id, row.source_task_id, 0)).toBe(true)
    expect(recovery.recoverOwnerReviewEvidence(f.project.id, row.grant_id, row.source_task_id, 0)).toBe(false)
    const stored = db.prepare('SELECT response_json,original_response_text FROM project_owner_technical_reviews WHERE reviewer_command_id=?').get(row.id) as { response_json: string; original_response_text: string }
    expect(stored.original_response_text).toBe(raw)
    expect(JSON.parse(stored.response_json)).toMatchObject({ verdict: 'blocked', criteria: [{ status: 'not_verified', quote: null }] })
    expect(traces.get(f.project.id)?.filter(item => item.role === 'reviewer')).toHaveLength(1)
    expect(actionRows(f.project.id)).toHaveLength(0)
  } finally { await f.stop() }
}, 15000)

test('Given验证缺口的Owner原判断被旧协议拒绝 When重验原回执 Then保留阻断并且不重派或验收', async () => {
  const f = await fixture({ hold: true, development: true, evidenceGap: true })
  try {
    await until(() => pending.has(f.project.id), f.project.id)
    f.stop()
    const held = pending.get(f.project.id)!
    held.finish()
    await until(() => runs.getOwnerPlanningRunOutcome(held.executionId)?.state === 'replied', f.project.id)
    const outcome = runs.getOwnerPlanningRunOutcome(held.executionId)!
    const failed = { executionId: outcome.executionId, receiptId: outcome.receiptId, state: 'failed', detail: 'Owner返工必须指出具体不满足标准及可执行修改' }
    const integrityHash = createHash('sha256').update(JSON.stringify(failed)).digest('hex')
    store.getProjectDb().prepare('UPDATE project_owner_planning_run_outcomes SET payload=? WHERE execution_id=?').run(JSON.stringify({ ...failed, integrityHash }), outcome.executionId)
    const count = traces.get(f.project.id)!.length
    expect(runs.recoverLegacyOwnerConversationReply(outcome.executionId)?.qualityDecision?.verdict).toBe('rework')
    const action = actions.applyOwnerQualityDecision(f.project.id, outcome.executionId)
    expect(action.state).toBe('blocked')
    expect(action.detail).toContain('缺少运行验证证据')
    expect(f.tasks()[0]!.status).toBe('paused')
    expect(traces.get(f.project.id)).toHaveLength(count)
    expect(store.getProjectDb().prepare("SELECT json_extract(payload, '$.state') AS state FROM project_owner_planning_run_outcomes WHERE execution_id=?").get(outcome.executionId)).toEqual({ state: 'failed' })
  } finally { f.stop() }
}, 30000)


test('Given独立评审回调返回空文本 When收尾 Then持久说明无有效评审且不验收交付', async () => {
  const f = await fixture({ emptyReview: true })
  try {
    const records = await import('./project-owner-management-store')
    await until(() => records.getOwnerManagementView(f.project.id).messages.some(message => message.eventId.startsWith('owner-review-evidence-rejected:')), f.project.id)
    expect((await import('./project-owner-technical-review')).listOwnerTechnicalReviewEvidence(f.project.id)).toHaveLength(0)
    expect(actionRows(f.project.id)).toHaveLength(0)
    expect(records.getOwnerManagementView(f.project.id).messages.some(message => message.kind === 'delivery')).toBe(false)
    expect(store.listAgentExecutionsByProject(f.project.id).some(execution => execution.ownerCommandId && execution.status === 'completed')).toBe(true)
  } finally { f.stop() }
}, 15000)


test('Given已恢复的accept尚未执行而验证随后过期 When首次应用 Then历史仍可读但动作阻断且任务不完成', async () => {
  const f = await fixture({ hold: true, development: true })
  try {
    await until(() => pending.has(f.project.id), f.project.id)
    await f.stop()
    const held = pending.get(f.project.id)!
    held.finish()
    await until(() => Boolean(runs.getOwnerPlanningRunOutcome(held.executionId)), f.project.id)
    const outcome = runs.getOwnerPlanningRunOutcome(held.executionId)!
    expect(outcome.state).toBe('replied')
    expect(outcome.qualityDecision?.verdict).toBe('accept')
    const failed = { executionId: outcome.executionId, receiptId: outcome.receiptId, state: 'failed', detail: 'Owner质量决定未按准确标准逐项判断或引用不符' }
    const integrityHash = createHash('sha256').update(JSON.stringify(failed)).digest('hex')
    store.getProjectDb().prepare('UPDATE project_owner_planning_run_outcomes SET payload=? WHERE execution_id=?').run(JSON.stringify({ ...failed, integrityHash }), outcome.executionId)
    expect(runs.recoverLegacyOwnerConversationReply(outcome.executionId)?.qualityDecision?.verdict).toBe('accept')
    const later = Date.now() + 31 * 60_000, clock = spyOn(Date, 'now').mockReturnValue(later)
    try {
      expect(runs.getOwnerPlanningRunOutcome(outcome.executionId)?.qualityDecision?.verdict).toBe('accept')
      const action = actions.applyOwnerQualityDecision(f.project.id, outcome.executionId)
      expect(action.state).toBe('blocked')
      expect(action.detail).toContain('不能在独立检查未通过')
      expect(f.tasks()[0]!.status).toBe('paused')
    } finally { clock.mockRestore() }
  } finally { await f.stop() }
}, 15000)


test('Given Owner质量引用被协议拒绝且历史提示已升级 When烟测显式恢复原失败 Then只新增一次判断并保留追溯且不自动重试', async () => {
  const f = await fixture({ hold: true, invalidQualityQuote: true })
  const savedSmoke = process.env.GRAVITAS_PACKAGE_SMOKE, savedRecovery = process.env.GRAVITAS_OWNER_CHAIN_SMOKE_RECOVER_OWNER_EXECUTION_ID
  let restartManagement: (() => void) | undefined
  try {
    await until(() => pending.has(f.project.id), f.project.id)
    const held = pending.get(f.project.id)!
    f.stop(); held.finish()
    await until(() => runs.getOwnerPlanningRunOutcome(held.executionId)?.state === 'failed', f.project.id)
    expect(actionRows(f.project.id)).toHaveLength(0)
    const planningTaskId = store.getAgentExecution(held.executionId)!.entityId
    const linkRow = store.getProjectDb().prepare('SELECT payload FROM project_owner_planning_links WHERE planning_task_id=?').get(planningTaskId) as { payload: string }
    const historicalPayload = JSON.parse(linkRow.payload) as Record<string, unknown>
    historicalPayload.promptHash = 'f'.repeat(64)
    store.getProjectDb().prepare('UPDATE project_owner_planning_links SET payload=? WHERE planning_task_id=?').run(JSON.stringify(historicalPayload), planningTaskId)
    expect(() => source.readOwnerPlanningSnapshot(planningTaskId)).toThrow('Owner规划来源记录无效')
    const snapshot = source.readOwnerPlanningSnapshot(planningTaskId, { allowUnknownPromptForHistory: true })!
    const reviewerCommandId = snapshot.context.conversation!.executionObservation!.commandId
    expect(actions.getOwnerQualityRecovery(f.project.id, reviewerCommandId)).toBeNull()
    process.env.GRAVITAS_PACKAGE_SMOKE = '1'
    process.env.GRAVITAS_OWNER_CHAIN_SMOKE_RECOVER_OWNER_EXECUTION_ID = held.executionId
    expect(actions.getOwnerQualityRecovery(f.project.id, reviewerCommandId)?.previousExecutionId).toBe(held.executionId)
    scenarios.set(f.project.id, {})
    const recoverySmoke = await import('./owner-quality-protocol-recovery-smoke')
    recoverySmoke.resumeFailedOwnerQualityForSmoke(f.project.id, held.executionId)
    restartManagement = management.startOwnerManagementLoop()
    await until(() => actionRows(f.project.id).length === 1, f.project.id)
    const action = actionRows(f.project.id)[0]!
    expect(action.state).toBe('accepted')
    expect(action.recoveredFromOwnerExecutionId).toBe(held.executionId)
    expect(runs.getOwnerPlanningRunOutcome(held.executionId)?.state).toBe('failed')
    expect(traces.get(f.project.id)!.filter(item => ['executor', 'reviewer'].includes(item.role))).toHaveLength(2)
    expect(traces.get(f.project.id)!.filter(item => item.role === 'owner_quality')).toHaveLength(2)
    expect(() => recoverySmoke.resumeFailedOwnerQualityForSmoke(f.project.id, held.executionId)).toThrow('不允许恢复')
  } finally {
    restartManagement?.(); f.stop()
    if (savedSmoke === undefined) delete process.env.GRAVITAS_PACKAGE_SMOKE
    else process.env.GRAVITAS_PACKAGE_SMOKE = savedSmoke
    if (savedRecovery === undefined) delete process.env.GRAVITAS_OWNER_CHAIN_SMOKE_RECOVER_OWNER_EXECUTION_ID
    else process.env.GRAVITAS_OWNER_CHAIN_SMOKE_RECOVER_OWNER_EXECUTION_ID = savedRecovery
  }
}, 90000)


test('Given质量协议失败且准备与委托均到期 When按原额度及新增预算续期 Then追加继任再验证且原授权账本与员工次数不变', async () => {
  const f = await fixture({ hold: true, invalidQualityQuote: true })
  const savedSmoke = process.env.GRAVITAS_PACKAGE_SMOKE, savedRecovery = process.env.GRAVITAS_OWNER_CHAIN_SMOKE_RECOVER_OWNER_EXECUTION_ID, savedMaxRequests = process.env.GRAVITAS_OWNER_CHAIN_SMOKE_MAX_REQUESTS
  const savedMaxCost = process.env.GRAVITAS_OWNER_CHAIN_SMOKE_MAX_COST_MICROS, savedDuration = process.env.GRAVITAS_OWNER_CHAIN_SMOKE_RENEWAL_DURATION_MS
  let restartManagement: (() => void) | undefined, clock: ReturnType<typeof spyOn> | undefined
  try {
    await until(() => pending.has(f.project.id), f.project.id)
    const held = pending.get(f.project.id)!
    f.stop(); held.finish()
    await until(() => runs.getOwnerPlanningRunOutcome(held.executionId)?.state === 'failed', f.project.id)
    const planningTaskId = store.getAgentExecution(held.executionId)!.entityId
    const snapshot = source.readOwnerPlanningSnapshot(planningTaskId)!
    const reviewerCommandId = snapshot.context.conversation!.executionObservation!.commandId
    const revalidation = await import('./project-owner-execution-revalidation')
    const settlement = await import('./project-owner-execution-settlement')
    const original = revalidation.listOwnerExecutionRevalidationHistory({ projectId: f.project.id })[0]!
    const originalPayload = store.getProjectDb().prepare('SELECT payload,integrity_hash FROM project_owner_execution_revalidations WHERE id=?').get(original.id)
    const originalUsage = settlement.readOwnerGrantUsage(f.grant.grantId)
    const originalCommandCount = (store.getProjectDb().prepare('SELECT COUNT(*) AS count FROM project_owner_execution_commands WHERE grant_id=?').get(f.grant.grantId) as { count: number }).count
    const originalDelegation = delegation.getOwnerManagementDelegation(f.project.id).delegation!
    process.env.GRAVITAS_PACKAGE_SMOKE = '1'
    process.env.GRAVITAS_OWNER_CHAIN_SMOKE_RECOVER_OWNER_EXECUTION_ID = held.executionId
    process.env.GRAVITAS_OWNER_CHAIN_SMOKE_MAX_REQUESTS = String(originalDelegation.maxRequests - 1)
    clock = spyOn(Date, 'now').mockReturnValue(Math.max(f.input.expiresAt, originalDelegation.expiresAt) + 1000)
    const recoverySmoke = await import('./owner-quality-protocol-recovery-smoke')
    expect(() => recoverySmoke.renewExpiredOwnerQualityAuthorizationForSmoke(f.project.id, held.executionId)).toThrow('不得低于原额度')
    process.env.GRAVITAS_OWNER_CHAIN_SMOKE_MAX_REQUESTS = String(originalDelegation.maxRequests)
    recoverySmoke.renewExpiredOwnerQualityAuthorizationForSmoke(f.project.id, held.executionId)
    const renewed = revalidation.getOwnerExecutionRevalidation({ projectId: f.project.id })
    expect(renewed.status).toBe('current')
    expect(renewed.revalidation?.id).not.toBe(original.id)
    expect(renewed.revalidation?.previousIntegrityHash).toBe(original.integrityHash)
    expect(renewed.revalidation?.source.budget).toMatchObject({ maxCostMicros: f.input.maxCostMicros, maxRuns: f.input.maxRuns, maxRework: f.input.maxRework })
    expect(store.getProjectDb().prepare('SELECT payload,integrity_hash FROM project_owner_execution_revalidations WHERE id=?').get(original.id)).toEqual(originalPayload)
    const grant = executionGrants.getOwnerExecutionGrant({ projectId: f.project.id })!
    expect(grant.grantId).toBe(f.grant.grantId)
    expect(grant.revalidationId).toBe(renewed.revalidation!.id)
    expect(grant.budget).toMatchObject({ maxCostMicros: f.input.maxCostMicros, maxRuns: f.input.maxRuns, maxRework: f.input.maxRework, expiresAt: renewed.revalidation!.source.budget.expiresAt })
    expect(settlement.readOwnerGrantUsage(f.grant.grantId)).toEqual(originalUsage)
    expect((store.getProjectDb().prepare('SELECT COUNT(*) AS count FROM project_owner_execution_commands WHERE grant_id=?').get(f.grant.grantId) as { count: number }).count).toBe(originalCommandCount)
    expect(actions.getOwnerQualityRecovery(f.project.id, reviewerCommandId)?.previousExecutionId).toBe(held.executionId)
    const revalidationCount = revalidation.listOwnerExecutionRevalidationHistory({ projectId: f.project.id }).length
    const delegationCount = (store.getProjectDb().prepare('SELECT COUNT(*) AS count FROM project_owner_management_delegations WHERE project_id=?').get(f.project.id) as { count: number }).count
    const renewalActivityCount = (store.getProjectDb().prepare("SELECT COUNT(*) AS count FROM project_activities WHERE project_id=? AND action='owner_quality_smoke_renewed'").get(f.project.id) as { count: number }).count
    recoverySmoke.renewExpiredOwnerQualityAuthorizationForSmoke(f.project.id, held.executionId)
    expect(revalidation.listOwnerExecutionRevalidationHistory({ projectId: f.project.id })).toHaveLength(revalidationCount)
    expect((store.getProjectDb().prepare('SELECT COUNT(*) AS count FROM project_owner_management_delegations WHERE project_id=?').get(f.project.id) as { count: number }).count).toBe(delegationCount)
    expect((store.getProjectDb().prepare("SELECT COUNT(*) AS count FROM project_activities WHERE project_id=? AND action='owner_quality_smoke_renewed'").get(f.project.id) as { count: number }).count).toBe(renewalActivityCount)
    const firstDelegation = delegation.getOwnerManagementDelegation(f.project.id).delegation!
    process.env.GRAVITAS_OWNER_CHAIN_SMOKE_MAX_COST_MICROS = String(firstDelegation.maxCostMicros + 650000)
    process.env.GRAVITAS_OWNER_CHAIN_SMOKE_RENEWAL_DURATION_MS = '7200000'
    clock.mockReturnValue(firstDelegation.expiresAt + 1000)
    recoverySmoke.renewExpiredOwnerQualityAuthorizationForSmoke(f.project.id, held.executionId)
    const increased = delegation.getOwnerManagementDelegation(f.project.id).delegation!
    expect(increased.maxCostMicros).toBe(firstDelegation.maxCostMicros + 650000)
    expect(increased.expiresAt).toBe(firstDelegation.expiresAt + 1000 + 7200000)
    expect(executionGrants.getOwnerExecutionGrant({ projectId: f.project.id })!.budget).toMatchObject({ maxCostMicros: f.input.maxCostMicros, maxRuns: f.input.maxRuns, maxRework: f.input.maxRework })
    expect(settlement.readOwnerGrantUsage(f.grant.grantId)).toEqual(originalUsage)
    clock.mockRestore(); clock = undefined
    scenarios.set(f.project.id, {})
    recoverySmoke.resumeFailedOwnerQualityForSmoke(f.project.id, held.executionId)
    restartManagement = management.startOwnerManagementLoop()
    await until(() => actionRows(f.project.id).length === 1, f.project.id)
    expect(actionRows(f.project.id)[0]).toMatchObject({ state: 'accepted', recoveredFromOwnerExecutionId: held.executionId })
    expect(traces.get(f.project.id)!.filter(item => ['executor', 'reviewer'].includes(item.role))).toHaveLength(originalCommandCount)
  } finally {
    clock?.mockRestore(); restartManagement?.(); f.stop()
    if (savedSmoke === undefined) delete process.env.GRAVITAS_PACKAGE_SMOKE
    else process.env.GRAVITAS_PACKAGE_SMOKE = savedSmoke
    if (savedRecovery === undefined) delete process.env.GRAVITAS_OWNER_CHAIN_SMOKE_RECOVER_OWNER_EXECUTION_ID
    else process.env.GRAVITAS_OWNER_CHAIN_SMOKE_RECOVER_OWNER_EXECUTION_ID = savedRecovery
    if (savedMaxRequests === undefined) delete process.env.GRAVITAS_OWNER_CHAIN_SMOKE_MAX_REQUESTS
    else process.env.GRAVITAS_OWNER_CHAIN_SMOKE_MAX_REQUESTS = savedMaxRequests
    if (savedMaxCost === undefined) delete process.env.GRAVITAS_OWNER_CHAIN_SMOKE_MAX_COST_MICROS
    else process.env.GRAVITAS_OWNER_CHAIN_SMOKE_MAX_COST_MICROS = savedMaxCost
    if (savedDuration === undefined) delete process.env.GRAVITAS_OWNER_CHAIN_SMOKE_RENEWAL_DURATION_MS
    else process.env.GRAVITAS_OWNER_CHAIN_SMOKE_RENEWAL_DURATION_MS = savedDuration
  }
}, 90000)


test('Given验证过期导致准确质量失败且请求用量完整 When明确授权原成果复验 Then只追加同期限同额度委托且可幂等恢复', async () => {
  const f = await fixture({ development: true, hold: true })
  const savedSmoke = process.env.GRAVITAS_PACKAGE_SMOKE, savedRecovery = process.env.GRAVITAS_OWNER_CHAIN_SMOKE_RECOVER_OWNER_EXECUTION_ID
  const savedHash = process.env.GRAVITAS_OWNER_CHAIN_SMOKE_REVALIDATE_ARTIFACT_HASH, savedMaxRequests = process.env.GRAVITAS_OWNER_CHAIN_SMOKE_MAX_REQUESTS, savedMaxCost = process.env.GRAVITAS_OWNER_CHAIN_SMOKE_MAX_COST_MICROS
  let clock: ReturnType<typeof spyOn> | undefined
  try {
    await until(() => pending.has(f.project.id), f.project.id)
    const held = pending.get(f.project.id)!
    f.stop()
    clock = spyOn(Date, 'now').mockReturnValue(Date.now() + 31 * 60 * 1000)
    held.finish()
    await until(() => runs.getOwnerPlanningRunOutcome(held.executionId)?.state === 'failed', f.project.id)
    clock.mockRestore(); clock = undefined
    const originalOutcome = runs.getOwnerPlanningRunOutcome(held.executionId)
    expect(originalOutcome?.detail).toBe('Owner不能在独立检查未通过或标准未满足时接受成果')
    const previous = delegation.getOwnerManagementDelegation(f.project.id)
    // 协议拒绝不再把项目永久冻结在 attention：委托保持可接续，原失败记录与预留照旧保留。
    expect(previous).toMatchObject({ state: 'active' })
    expect(runs.getOwnerPlanningRunOutcome(held.executionId)).toMatchObject({ state: 'failed', protocolRejected: true })
    const planningTaskId = store.getAgentExecution(held.executionId)!.entityId
    const snapshot = source.readOwnerPlanningSnapshot(planningTaskId)!
    const artifactHash = snapshot.context.conversation!.deliveryReview!.developmentArtifact!.contentHash
    const originalGrant = executionGrants.getOwnerExecutionGrant({ projectId: f.project.id })!
    const settlement = await import('./project-owner-execution-settlement')
    const originalUsage = settlement.readOwnerGrantUsage(f.grant.grantId)
    const originalCommandCount = (store.getProjectDb().prepare('SELECT COUNT(*) AS count FROM project_owner_execution_commands WHERE grant_id=?').get(f.grant.grantId) as { count: number }).count
    process.env.GRAVITAS_PACKAGE_SMOKE = '1'
    process.env.GRAVITAS_OWNER_CHAIN_SMOKE_RECOVER_OWNER_EXECUTION_ID = held.executionId
    process.env.GRAVITAS_OWNER_CHAIN_SMOKE_REVALIDATE_ARTIFACT_HASH = artifactHash
    process.env.GRAVITAS_OWNER_CHAIN_SMOKE_MAX_REQUESTS = String(previous.delegation!.maxRequests)
    process.env.GRAVITAS_OWNER_CHAIN_SMOKE_MAX_COST_MICROS = String(previous.delegation!.maxCostMicros)
    const recoverySmoke = await import('./owner-quality-protocol-recovery-smoke')
    recoverySmoke.authorizeOwnerQualityRevalidationFromFailedRun(f.project.id, held.executionId, artifactHash)
    const renewed = delegation.getOwnerManagementDelegation(f.project.id)
    expect(renewed).toMatchObject({ state: 'active', delegation: { maxRequests: previous.delegation!.maxRequests, maxCostMicros: previous.delegation!.maxCostMicros, expiresAt: previous.delegation!.expiresAt } })
    // 委托在协议拒绝后仍可接续，复验走 reusable 分支复用原委托，不重复签发消耗额度。
    expect(renewed.delegation!.id).toBe(previous.delegation!.id)
    const migratedGrant = executionGrants.getOwnerExecutionGrant({ projectId: f.project.id })!
    expect(migratedGrant).toMatchObject({ grantId: originalGrant.grantId, revalidationId: originalGrant.revalidationId, revalidationRevision: originalGrant.revalidationRevision, ownerManagementDelegationId: renewed.delegation!.id })
    expect(migratedGrant.budget.expiresAt).toBe(originalGrant.budget.expiresAt)
    expect(settlement.readOwnerGrantUsage(f.grant.grantId)).toEqual(originalUsage)
    expect(runs.getOwnerPlanningRunOutcome(held.executionId)).toEqual(originalOutcome)
    expect((store.getProjectDb().prepare('SELECT COUNT(*) AS count FROM project_owner_execution_commands WHERE grant_id=?').get(f.grant.grantId) as { count: number }).count).toBe(originalCommandCount)
    const delegationCount = (store.getProjectDb().prepare('SELECT COUNT(*) AS count FROM project_owner_management_delegations WHERE project_id=?').get(f.project.id) as { count: number }).count
    recoverySmoke.authorizeOwnerQualityRevalidationFromFailedRun(f.project.id, held.executionId, artifactHash)
    expect((store.getProjectDb().prepare('SELECT COUNT(*) AS count FROM project_owner_management_delegations WHERE project_id=?').get(f.project.id) as { count: number }).count).toBe(delegationCount)
    expect(() => recoverySmoke.authorizeOwnerQualityRevalidationFromFailedRun(f.project.id, held.executionId, '0'.repeat(64))).toThrow('准确成果哈希')
    expect((store.getProjectDb().prepare('SELECT COUNT(*) AS count FROM project_owner_management_delegations WHERE project_id=?').get(f.project.id) as { count: number }).count).toBe(delegationCount)
  } finally {
    clock?.mockRestore(); f.stop()
    for (const [key, value] of Object.entries({ GRAVITAS_PACKAGE_SMOKE: savedSmoke, GRAVITAS_OWNER_CHAIN_SMOKE_RECOVER_OWNER_EXECUTION_ID: savedRecovery, GRAVITAS_OWNER_CHAIN_SMOKE_REVALIDATE_ARTIFACT_HASH: savedHash, GRAVITAS_OWNER_CHAIN_SMOKE_MAX_REQUESTS: savedMaxRequests, GRAVITAS_OWNER_CHAIN_SMOKE_MAX_COST_MICROS: savedMaxCost })) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}, 90000)


test('Given原成果复验许可与两项授权均已到期且同身份渠道配置已刷新 When明确续期复验 Then追加配置确认与继任许可且历史账本不变', async () => {
  const f = await fixture({ development: true, hold: true })
  const savedSmoke = process.env.GRAVITAS_PACKAGE_SMOKE, savedRecovery = process.env.GRAVITAS_OWNER_CHAIN_SMOKE_RECOVER_OWNER_EXECUTION_ID
  const savedHash = process.env.GRAVITAS_OWNER_CHAIN_SMOKE_REVALIDATE_ARTIFACT_HASH, savedMaxRequests = process.env.GRAVITAS_OWNER_CHAIN_SMOKE_MAX_REQUESTS, savedMaxCost = process.env.GRAVITAS_OWNER_CHAIN_SMOKE_MAX_COST_MICROS
  let clock: ReturnType<typeof spyOn> | undefined
  try {
    await until(() => pending.has(f.project.id), f.project.id)
    const held = pending.get(f.project.id)!
    f.stop()
    clock = spyOn(Date, 'now').mockReturnValue(Date.now() + 31 * 60 * 1000)
    held.finish()
    await until(() => runs.getOwnerPlanningRunOutcome(held.executionId)?.state === 'failed', f.project.id)
    clock.mockRestore(); clock = undefined
    const originalOutcome = runs.getOwnerPlanningRunOutcome(held.executionId)
    const planningTaskId = store.getAgentExecution(held.executionId)!.entityId
    const snapshot = source.readOwnerPlanningSnapshot(planningTaskId)!
    const artifactHash = snapshot.context.conversation!.deliveryReview!.developmentArtifact!.contentHash
    const previous = delegation.getOwnerManagementDelegation(f.project.id).delegation!
    process.env.GRAVITAS_PACKAGE_SMOKE = '1'
    process.env.GRAVITAS_OWNER_CHAIN_SMOKE_RECOVER_OWNER_EXECUTION_ID = held.executionId
    process.env.GRAVITAS_OWNER_CHAIN_SMOKE_REVALIDATE_ARTIFACT_HASH = artifactHash
    process.env.GRAVITAS_OWNER_CHAIN_SMOKE_MAX_REQUESTS = String(previous.maxRequests)
    process.env.GRAVITAS_OWNER_CHAIN_SMOKE_MAX_COST_MICROS = String(previous.maxCostMicros)
    const recoverySmoke = await import('./owner-quality-protocol-recovery-smoke')
    recoverySmoke.authorizeOwnerQualityRevalidationFromFailedRun(f.project.id, held.executionId, artifactHash)
    const firstGrant = executionGrants.getOwnerExecutionGrant({ projectId: f.project.id })!
    const firstDelegation = delegation.getOwnerManagementDelegation(f.project.id).delegation!
    const settlement = await import('./project-owner-execution-settlement')
    const originalUsage = settlement.readOwnerGrantUsage(f.grant.grantId)
    const originalCommandCount = (store.getProjectDb().prepare('SELECT COUNT(*) AS count FROM project_owner_execution_commands WHERE grant_id=?').get(f.grant.grantId) as { count: number }).count
    const permitRows = () => store.getProjectDb().prepare("SELECT payload FROM project_activities WHERE project_id=? AND action='owner_quality_revalidation_smoke_authorized' ORDER BY rowid").all(f.project.id) as Array<{ payload: string }>
    const firstPermit = permitRows()[0]!
    const staleBinding = binding.getOwnerRuntimeBinding(f.project.id)!
    // 真实配置漂移（服务地址变化）；仅改显示名不应触发重新绑定。
    channels.updateChannel(staleBinding.channelId, { baseUrl: 'https://changed.invalid/v1' })
    clock = spyOn(Date, 'now').mockReturnValue(Math.max(firstDelegation.expiresAt, firstGrant.budget.expiresAt) + 1000)
    recoverySmoke.authorizeOwnerQualityRevalidationFromFailedRun(f.project.id, held.executionId, artifactHash)
    const renewed = delegation.getOwnerManagementDelegation(f.project.id).delegation!
    const migratedGrant = executionGrants.getOwnerExecutionGrant({ projectId: f.project.id })!
    const refreshedBinding = binding.getOwnerRuntimeBinding(f.project.id)!
    expect(refreshedBinding).toMatchObject({ revision: staleBinding.revision + 1, carrierId: staleBinding.carrierId, workspaceId: staleBinding.workspaceId, channelId: staleBinding.channelId, modelId: staleBinding.modelId, actor: 'local-user' })
    const revalidationHistory = (await import('./project-owner-execution-revalidation')).listOwnerExecutionRevalidationHistory({ projectId: f.project.id })
    expect(revalidationHistory.at(-1)?.source.channelHash).not.toBe(revalidationHistory.at(-2)?.source.channelHash)
    expect(revalidationHistory.at(-1)?.source.ownerBindingProvenance).toMatchObject({ state: 'bound', bindingRevision: refreshedBinding.revision, carrierId: staleBinding.carrierId })
    expect(renewed.id).not.toBe(firstDelegation.id)
    expect(renewed).toMatchObject({ maxRequests: firstDelegation.maxRequests, maxCostMicros: firstDelegation.maxCostMicros, expiresAt: Date.now() + 3600_000 })
    expect(migratedGrant.revalidationRevision).toBe(firstGrant.revalidationRevision + 1)
    expect(migratedGrant.budget.expiresAt).toBe(renewed.expiresAt)
    const permits = permitRows()
    expect(permits).toHaveLength(2)
    expect(permits[0]).toEqual(firstPermit)
    expect(JSON.parse(permits[1]!.payload)).toMatchObject({ artifactHash, revalidationId: migratedGrant.revalidationId, revalidationRevision: migratedGrant.revalidationRevision })
    expect(settlement.readOwnerGrantUsage(f.grant.grantId)).toEqual(originalUsage)
    expect(runs.getOwnerPlanningRunOutcome(held.executionId)).toEqual(originalOutcome)
    expect((store.getProjectDb().prepare('SELECT COUNT(*) AS count FROM project_owner_execution_commands WHERE grant_id=?').get(f.grant.grantId) as { count: number }).count).toBe(originalCommandCount)
    recoverySmoke.authorizeOwnerQualityRevalidationFromFailedRun(f.project.id, held.executionId, artifactHash)
    expect(permitRows()).toHaveLength(2)
    expect(() => recoverySmoke.authorizeOwnerQualityRevalidationFromFailedRun(f.project.id, held.executionId, '0'.repeat(64))).toThrow('准确成果哈希')
    expect(permitRows()).toHaveLength(2)
  } finally {
    clock?.mockRestore(); f.stop()
    for (const [key, value] of Object.entries({ GRAVITAS_PACKAGE_SMOKE: savedSmoke, GRAVITAS_OWNER_CHAIN_SMOKE_RECOVER_OWNER_EXECUTION_ID: savedRecovery, GRAVITAS_OWNER_CHAIN_SMOKE_REVALIDATE_ARTIFACT_HASH: savedHash, GRAVITAS_OWNER_CHAIN_SMOKE_MAX_REQUESTS: savedMaxRequests, GRAVITAS_OWNER_CHAIN_SMOKE_MAX_COST_MICROS: savedMaxCost })) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}, 90000)


test('Given恢复请求因本地硬上限未发送且委托未到期 When用户明确续期 Then保留账本并允许再次恢复', async () => {
  const f = await fixture({ hold: true, invalidQualityQuote: true })
  const savedSmoke = process.env.GRAVITAS_PACKAGE_SMOKE, savedRecovery = process.env.GRAVITAS_OWNER_CHAIN_SMOKE_RECOVER_OWNER_EXECUTION_ID, savedMaxRequests = process.env.GRAVITAS_OWNER_CHAIN_SMOKE_MAX_REQUESTS
  let restartManagement: (() => void) | undefined
  try {
    await until(() => pending.has(f.project.id), f.project.id)
    const original = pending.get(f.project.id)!
    f.stop(); original.finish()
    await until(() => runs.getOwnerPlanningRunOutcome(original.executionId)?.state === 'failed', f.project.id)
    process.env.GRAVITAS_PACKAGE_SMOKE = '1'
    process.env.GRAVITAS_OWNER_CHAIN_SMOKE_RECOVER_OWNER_EXECUTION_ID = original.executionId
    const recoverySmoke = await import('./owner-quality-protocol-recovery-smoke')
    scenarios.set(f.project.id, { localConfigurationError: 'No output generated. Check the stream for errors.；流错误：Error: 真实冒烟请求次数边界无效', localConfigurationRuntimeResult: true })
    recoverySmoke.resumeFailedOwnerQualityForSmoke(f.project.id, original.executionId)
    restartManagement = management.startOwnerManagementLoop()
    await until(() => store.listAgentExecutionsByProject(f.project.id).some(item => item.id !== original.executionId && item.status === 'failed'), f.project.id)
    restartManagement(); restartManagement = undefined
    const localFailure = store.listAgentExecutionsByProject(f.project.id).find(item => item.id !== original.executionId && item.status === 'failed')!
    const previous = delegation.getOwnerManagementDelegation(f.project.id)
    expect(previous).toMatchObject({ state: 'stale', detail: expect.stringContaining('未进入模型请求发送') })
    expect(previous.delegation!.expiresAt).toBeGreaterThan(Date.now())
    expect(store.getProjectDb().prepare('SELECT COUNT(*) AS count FROM project_owner_planning_admissions WHERE execution_id=?').get(localFailure.id)).toEqual({ count: 0 })
    const settlement = await import('./project-owner-execution-settlement')
    const originalUsage = settlement.readOwnerGrantUsage(f.grant.grantId)
    process.env.GRAVITAS_OWNER_CHAIN_SMOKE_MAX_REQUESTS = String(previous.delegation!.maxRequests - 1)
    expect(() => recoverySmoke.renewExpiredOwnerQualityAuthorizationForSmoke(f.project.id, original.executionId)).toThrow('不得低于原额度')
    process.env.GRAVITAS_OWNER_CHAIN_SMOKE_MAX_REQUESTS = String(previous.delegation!.maxRequests)
    recoverySmoke.renewExpiredOwnerQualityAuthorizationForSmoke(f.project.id, original.executionId)
    const renewed = delegation.getOwnerManagementDelegation(f.project.id)
    expect(renewed).toMatchObject({ state: 'active', delegation: { maxRequests: previous.delegation!.maxRequests, maxCostMicros: previous.delegation!.maxCostMicros } })
    expect(renewed.delegation!.id).not.toBe(previous.delegation!.id)
    expect(settlement.readOwnerGrantUsage(f.grant.grantId)).toEqual(originalUsage)
    scenarios.set(f.project.id, {})
    recoverySmoke.resumeFailedOwnerQualityForSmoke(f.project.id, original.executionId)
    restartManagement = management.startOwnerManagementLoop()
    await until(() => actionRows(f.project.id).length === 1, f.project.id)
    expect(actionRows(f.project.id)[0]).toMatchObject({ state: 'accepted', recoveredFromOwnerExecutionId: original.executionId })
    expect(store.getAgentExecution(localFailure.id)?.status).toBe('failed')
    expect(store.getProjectDb().prepare('SELECT COUNT(*) AS count FROM project_owner_planning_admissions WHERE execution_id=?').get(localFailure.id)).toEqual({ count: 0 })
  } finally {
    restartManagement?.(); f.stop()
    if (savedSmoke === undefined) delete process.env.GRAVITAS_PACKAGE_SMOKE
    else process.env.GRAVITAS_PACKAGE_SMOKE = savedSmoke
    if (savedRecovery === undefined) delete process.env.GRAVITAS_OWNER_CHAIN_SMOKE_RECOVER_OWNER_EXECUTION_ID
    else process.env.GRAVITAS_OWNER_CHAIN_SMOKE_RECOVER_OWNER_EXECUTION_ID = savedRecovery
    if (savedMaxRequests === undefined) delete process.env.GRAVITAS_OWNER_CHAIN_SMOKE_MAX_REQUESTS
    else process.env.GRAVITAS_OWNER_CHAIN_SMOKE_MAX_REQUESTS = savedMaxRequests
  }
}, 90000)


test('Given相同本地错误但运行回执含非零用量 When请求续期 Then保持未知门禁且不发行继任委托', async () => {
  const f = await fixture({ hold: true, invalidQualityQuote: true })
  const savedSmoke = process.env.GRAVITAS_PACKAGE_SMOKE, savedRecovery = process.env.GRAVITAS_OWNER_CHAIN_SMOKE_RECOVER_OWNER_EXECUTION_ID, savedMaxRequests = process.env.GRAVITAS_OWNER_CHAIN_SMOKE_MAX_REQUESTS
  let restartManagement: (() => void) | undefined
  try {
    await until(() => pending.has(f.project.id), f.project.id)
    const original = pending.get(f.project.id)!
    f.stop(); original.finish()
    await until(() => runs.getOwnerPlanningRunOutcome(original.executionId)?.state === 'failed', f.project.id)
    process.env.GRAVITAS_PACKAGE_SMOKE = '1'
    process.env.GRAVITAS_OWNER_CHAIN_SMOKE_RECOVER_OWNER_EXECUTION_ID = original.executionId
    const current = delegation.getOwnerManagementDelegation(f.project.id).delegation!
    process.env.GRAVITAS_OWNER_CHAIN_SMOKE_MAX_REQUESTS = String(current.maxRequests)
    scenarios.set(f.project.id, { localConfigurationError: 'No output generated. Check the stream for errors.；流错误：Error: 真实冒烟请求次数边界无效', localConfigurationRuntimeResult: true, localConfigurationNonZeroUsage: true })
    const recoverySmoke = await import('./owner-quality-protocol-recovery-smoke')
    recoverySmoke.resumeFailedOwnerQualityForSmoke(f.project.id, original.executionId)
    restartManagement = management.startOwnerManagementLoop()
    await until(() => store.listAgentExecutionsByProject(f.project.id).some(item => item.id !== original.executionId && item.status === 'failed'), f.project.id)
    restartManagement(); restartManagement = undefined
    expect(delegation.getOwnerManagementDelegation(f.project.id).state).toBe('attention')
    const count = (store.getProjectDb().prepare('SELECT COUNT(*) AS count FROM project_owner_management_delegations WHERE project_id=?').get(f.project.id) as { count: number }).count
    expect(() => recoverySmoke.renewExpiredOwnerQualityAuthorizationForSmoke(f.project.id, original.executionId)).toThrow('已到期')
    expect((store.getProjectDb().prepare('SELECT COUNT(*) AS count FROM project_owner_management_delegations WHERE project_id=?').get(f.project.id) as { count: number }).count).toBe(count)
  } finally {
    restartManagement?.(); f.stop()
    if (savedSmoke === undefined) delete process.env.GRAVITAS_PACKAGE_SMOKE
    else process.env.GRAVITAS_PACKAGE_SMOKE = savedSmoke
    if (savedRecovery === undefined) delete process.env.GRAVITAS_OWNER_CHAIN_SMOKE_RECOVER_OWNER_EXECUTION_ID
    else process.env.GRAVITAS_OWNER_CHAIN_SMOKE_RECOVER_OWNER_EXECUTION_ID = savedRecovery
    if (savedMaxRequests === undefined) delete process.env.GRAVITAS_OWNER_CHAIN_SMOKE_MAX_REQUESTS
    else process.env.GRAVITAS_OWNER_CHAIN_SMOKE_MAX_REQUESTS = savedMaxRequests
  }
}, 90000)


test('Given质量恢复请求已在途且恢复入口随管理状态关闭 When重放冻结来源 Then恢复提示不漂移且权限仍由门禁拒绝', async () => {
  const f = await fixture({ hold: true, invalidQualityQuote: true })
  const savedSmoke = process.env.GRAVITAS_PACKAGE_SMOKE, savedRecovery = process.env.GRAVITAS_OWNER_CHAIN_SMOKE_RECOVER_OWNER_EXECUTION_ID
  let restartManagement: (() => void) | undefined
  try {
    await until(() => pending.has(f.project.id), f.project.id)
    const original = pending.get(f.project.id)!
    f.stop(); original.finish()
    await until(() => runs.getOwnerPlanningRunOutcome(original.executionId)?.state === 'failed', f.project.id)
    process.env.GRAVITAS_PACKAGE_SMOKE = '1'
    process.env.GRAVITAS_OWNER_CHAIN_SMOKE_RECOVER_OWNER_EXECUTION_ID = original.executionId
    scenarios.set(f.project.id, { hold: true })
    const recoverySmoke = await import('./owner-quality-protocol-recovery-smoke')
    recoverySmoke.resumeFailedOwnerQualityForSmoke(f.project.id, original.executionId)
    restartManagement = management.startOwnerManagementLoop()
    await until(() => pending.get(f.project.id)?.executionId !== original.executionId, f.project.id)
    const executionId = pending.get(f.project.id)!.executionId
    const planningTaskId = store.getAgentExecution(executionId)!.entityId
    const frozen = source.readOwnerPlanningSnapshot(planningTaskId)!
    expect(frozen.context.conversation?.deliveryReview?.qualityRecovery?.previousExecutionId).toBe(original.executionId)
    const reviewerCommandId = frozen.context.conversation!.executionObservation!.commandId
    delegation.revokeOwnerManagementDelegation(f.project.id, delegation.getOwnerManagementDelegation(f.project.id).delegation!.id)
    expect(actions.getOwnerQualityRecovery(f.project.id, reviewerCommandId)).toBeNull()
    const conversation = await import('./project-owner-management-conversation')
    const replay = conversation.withOwnerConversationContext(plans.getProjectOwnerPlanningContext(f.project.id), frozen.link.conversationMessageId!, frozen.context.conversation?.historyThroughMessageId,
      frozen.context.conversation?.interactionVersion ?? 1, 1, 1, frozen.context.conversation?.employeeInteractionVersion ?? 0, frozen.context.conversation?.employeeInteractions, true, frozen.context.conversation?.deliveryReview)
    expect(replay).toEqual(frozen.context)
    expect(source.resolveOwnerPlanningTask(planningTaskId)!.context).toEqual(frozen.context)
    expect(() => delegation.assertOwnerManagementTask(executionId)).toThrow('委托已撤销')
  } finally {
    restartManagement?.(); f.stop()
    // 撤权后仍须收回测试替身持有的在途运行，避免占用后续用例的本机并发名额。
    const held = pending.get(f.project.id)
    if (held && store.getAgentExecution(held.executionId)?.status === 'running') held.finish()
    if (savedSmoke === undefined) delete process.env.GRAVITAS_PACKAGE_SMOKE
    else process.env.GRAVITAS_PACKAGE_SMOKE = savedSmoke
    if (savedRecovery === undefined) delete process.env.GRAVITAS_OWNER_CHAIN_SMOKE_RECOVER_OWNER_EXECUTION_ID
    else process.env.GRAVITAS_OWNER_CHAIN_SMOKE_RECOVER_OWNER_EXECUTION_ID = savedRecovery
  }
}, 90000)


test('Given研发首轮完整冻结源码与Owner返工决定 When启动返工 Then使用新会话继承源码并保留原会话证据', async () => {
  const f = await fixture({ development: true, rework: true, ownerDefect: true })
  try {
    await until(() => f.tasks().every(task => task.status === 'completed'), f.project.id)
    const records=await import('./project-owner-management-store')
    await until(()=>records.getOwnerManagementView(f.project.id).messages.some(item=>item.kind==='delivery'),f.project.id)
    const delivered=records.getOwnerManagementView(f.project.id).messages.find(item=>item.kind==='delivery')!.delivery!
    expect(delivered.items[0]!.artifactHash).toBe(actionRows(f.project.id).at(-1)!.artifactHash)
    const damaged=structuredClone(delivered), serialized=JSON.parse(damaged.items[0]!.content)
    serialized.files[0].newContent+='tampered'
    damaged.items[0]!.content=JSON.stringify(serialized)
    expect(()=>records.appendOwnerManagementMessage({projectId:f.project.id,eventId:randomUUID(),role:'assistant',kind:'delivery',content:'invalid',delivery:damaged})).toThrow('Owner成果条目无效')
    const executions=store.listAgentExecutionsByProject(f.project.id).filter(item=>item.ownerCommandId)
    const executors=executions.filter(item=>store.getProjectDb().prepare("SELECT 1 FROM project_owner_execution_commands WHERE id=? AND role='executor'").get(item.ownerCommandId!)).sort((left,right)=>left.startedAt-right.startedAt)
    expect(executors).toHaveLength(2)
    expect(new Set(executors.map(item=>item.sessionId)).size).toBe(2)
    expect(actionRows(f.project.id).map(item=>item.state)).toEqual(['rework_authorized','accepted'])
    const first=executors[0]!, workspace=workspaces.getAgentWorkspace(store.getTask(first.entityId)!.workspaceId!)!
    const content=readFileSync(join(workspaces.getAgentWorkspaceCwd(workspace,first.sessionId),'src/solution.cjs'),'utf8')
    expect(content).toContain('answer: 42')
    expect(executors[1]!.prompt).toContain(first.id)
  } finally { f.stop() }
}, 90000)

test.each([false, true])('Given 通过判断同时填有缺陷 When 自主补判重复冲突=%s Then 保留原回执并最多补判一次', async repeat => {
  const f = await fixture({ hold: true, acceptWithFindings: true })
  try {
    const detail = (await import('./project-owner-quality-protocol')).OWNER_ACCEPT_WITH_FINDINGS
    await until(() => pending.has(f.project.id), f.project.id)
    const original = pending.get(f.project.id)!
    scenarios.set(f.project.id, { acceptWithFindings: repeat })
    original.finish()
    const failedRuns = () => store.listAgentExecutionsByProject(f.project.id).filter(item => runs.getOwnerPlanningRunOutcome(item.id)?.detail === detail)
    if (repeat) {
      await until(() => failedRuns().length === 2, f.project.id)
      const reviewer = store.getProjectDb().prepare("SELECT id FROM project_owner_execution_commands WHERE project_id=? AND role='reviewer'").get(f.project.id) as { id: string }
      expect(actions.getOwnerQualityRecovery(f.project.id, reviewer.id)).toBeNull()
      expect(actionRows(f.project.id)).toHaveLength(0)
    } else {
      await until(() => actionRows(f.project.id).length === 1, f.project.id)
      expect(actionRows(f.project.id)[0]).toMatchObject({ state: 'accepted', recoveredFromOwnerExecutionId: original.executionId })
    }
    expect(runs.getOwnerPlanningRunOutcome(original.executionId)?.detail).toBe(detail)
    expect(traces.get(f.project.id)!.filter(item => item.role === 'owner_quality')).toHaveLength(2)
    expect(traces.get(f.project.id)!.filter(item => ['executor', 'reviewer'].includes(item.role))).toHaveLength(2)
  } finally {
    pending.delete(f.project.id)
    await f.stop()
  }
}, 90000)

test('Given 自主质量判断的项目编号抄错 When 完整终态在原额度内恢复 Then 新判断一次并保留原失败', async () => {
  await useFreshTestProfile('quality-binding-recovery')
  const f = await fixture({ hold: true, invalidQualityBinding: true })
  try {
    await until(() => pending.has(f.project.id), f.project.id)
    const original = pending.get(f.project.id)!
    scenarios.set(f.project.id, {})
    original.finish()
    await until(() => actionRows(f.project.id).length === 1, f.project.id)
    expect(actionRows(f.project.id)[0]).toMatchObject({ state: 'accepted', recoveredFromOwnerExecutionId: original.executionId })
    expect(runs.getOwnerPlanningRunOutcome(original.executionId)?.detail).toBe('Owner规划响应与目标或资料版本不匹配')
    expect(traces.get(f.project.id)!.filter(item => item.role === 'owner_quality')).toHaveLength(2)
    expect(traces.get(f.project.id)!.filter(item => ['executor', 'reviewer'].includes(item.role))).toHaveLength(2)
  } finally { f.stop() }
}, 90000)

test('Given 质量信封再次抄错 When 自主补判也被拒绝 Then 保留两次费用且停止补判', async () => {
  const f = await fixture({ hold: true, invalidQualityBinding: true })
  try {
    await until(() => pending.has(f.project.id), f.project.id)
    scenarios.set(f.project.id, { invalidQualityBinding: true })
    pending.get(f.project.id)!.finish()
    await until(() => store.listAgentExecutionsByProject(f.project.id).filter(item => runs.getOwnerPlanningRunOutcome(item.id)?.detail === 'Owner规划响应与目标或资料版本不匹配').length === 2, f.project.id)
    const reviewer = store.getProjectDb().prepare("SELECT id FROM project_owner_execution_commands WHERE project_id=? AND role='reviewer'").get(f.project.id) as { id: string }
    expect(actions.getOwnerQualityRecovery(f.project.id, reviewer.id)).toBeNull()
    expect(actionRows(f.project.id)).toHaveLength(0)
    expect(traces.get(f.project.id)!.filter(item => item.role === 'owner_quality')).toHaveLength(2)
    expect(delegation.getOwnerManagementDelegation(f.project.id).usedRequests).toBe(2)
  } finally { f.stop() }
}, 90000)

test('Given 通知要求只用给定事实 When 独立评审放过未给定星期 Then 自动返工并只交付修正版本', async () => {
  const f = await fixture({ sourceFactsOnly: true })
  try {
    await until(() => managementConversation.getOwnerManagementConversation(f.project.id).messages
      .some(message => message.kind === 'delivery'), f.project.id)
    const reviews = store.getProjectDb().prepare('SELECT verdict, original_response_text FROM project_owner_technical_reviews WHERE project_id=? ORDER BY rework_ordinal')
      .all(f.project.id) as Array<{ verdict: string; original_response_text: string | null }>
    expect(reviews.map(review => review.verdict)).toEqual(['changes_requested', 'approved'])
    expect(JSON.parse(reviews[0]!.original_response_text!).verdict).toBe('approved')
    expect(actionRows(f.project.id).map(item => item.state)).toEqual(['rework_authorized', 'accepted'])
    const delivery = managementConversation.getOwnerManagementConversation(f.project.id).messages.find(message => message.kind === 'delivery')
    expect(delivery?.delivery?.items[0]?.content).toBe('读书活动定于12月3日18:30举行。')
  } finally { await f.stop() }
}, 30000)

test('Given 两个本地 Owner 名额已占用 When 第三个项目按原授权推进 Then 无费用预留地等待并在释放后自动交付', async () => {
  const { claimOwnerLocalStart } = await import('./project-owner-local-resources')
  const id = randomUUID()
  const releaseFirst = claimOwnerLocalStart(id + '-first')
  const releaseSecond = claimOwnerLocalStart(id + '-second')
  expect(releaseFirst).toBeFunction()
  expect(releaseSecond).toBeFunction()
  expect(claimOwnerLocalStart(id + '-third')).toBeNull()
  let f: Awaited<ReturnType<typeof fixture>> | undefined
  try {
    f = await fixture()
    const projectId = f.project.id
    expect(scheduler.getOwnerAutonomousScheduleStatus(projectId)).toMatchObject({
      state: 'waiting', nextAction: 'await_local_resources', reservedCostMicros: 0, runReservations: 0,
    })
    expect(store.listAgentExecutionsByProject(projectId).filter(item => item.ownerCommandId)).toHaveLength(0)
    releaseFirst!()
    const expires = Date.now() + 9000
    while (Date.now() < expires && !f.tasks().every(task => task.status === 'completed')) {
      await new Promise(resolve => setTimeout(resolve, 30))
    }
    expect(f.tasks().every(task => task.status === 'completed')).toBe(true)
    await until(() => managementConversation.getOwnerManagementConversation(projectId).messages.some(message => message.kind === 'delivery'), projectId)
    expect(scheduler.getOwnerAutonomousScheduleStatus(projectId).runReservations).toBe(2)
  } finally {
    releaseFirst?.()
    releaseSecond?.()
    await f?.stop()
  }
}, 20000)

test('Given Reviewer 将多一个状态符号的四行通知判为合格 When 按冻结标准核对 Then 原回执保留并返工到三行再交付', async () => {
  const f = await fixture({ exactLineLayout: true })
  try {
    const view = () => managementConversation.getOwnerManagementConversation(f.project.id)
    await until(() => view().messages.some(message => message.kind === 'delivery'), f.project.id)
    const review = store.getProjectDb().prepare('SELECT response_json, original_response_text FROM project_owner_technical_reviews WHERE project_id=? ORDER BY rowid').all(f.project.id) as Array<{ response_json: string; original_response_text: string }>
    expect(review).toHaveLength(2)
    expect(JSON.parse(review[0]!.original_response_text).verdict).toBe('approved')
    expect(JSON.parse(review[0]!.response_json)).toMatchObject({ verdict: 'changes_requested', summary: expect.stringContaining('4 个非空行') })
    expect(view().messages.filter(message => message.kind === 'delivery').map(message => message.delivery?.items[0]?.content)).toEqual([readingNotice])
    expect(actionRows(f.project.id).map(item => item.state)).toEqual(['rework_authorized', 'accepted'])
  } finally { await f.stop() }
}, 30000)
