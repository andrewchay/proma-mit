import { afterEach, beforeEach, expect, mock, test } from 'bun:test'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SDKAssistantMessage, SDKUserMessage } from '@gravitas/shared'
import { buildElectronMock } from './testing/electron-mock'

mock.module('electron', () => buildElectronMock())
const { appendSDKMessages, createAgentSession } = await import('./agent-session-manager')
const { createAgentWorkspace } = await import('./agent-workspace-manager')
const { getWorkspaceSkillsDir } = await import('./config-paths')
const { getTraceReviewEvidence, saveTraceReview } = await import('./agent-trace-review')
const { runWithAgentTrace, traceFolder, traceHash } = await import('./agent-trace')

let config: string
let previousConfig: string | undefined

beforeEach(async () => {
  config = await mkdtemp(join(tmpdir(), 'gravitas-trace-review-'))
  previousConfig = process.env.PROMA_TEST_CONFIG_DIR
  process.env.PROMA_TEST_CONFIG_DIR = config
})

afterEach(async () => {
  if (previousConfig === undefined) delete process.env.PROMA_TEST_CONFIG_DIR
  else process.env.PROMA_TEST_CONFIG_DIR = previousConfig
  await rm(config, { recursive: true, force: true })
})

async function fixture() {
  const workspace = createAgentWorkspace('Trace Review')
  const session = createAgentSession('Evidence review', 'channel', workspace.id, 'fixture-model')
  const skillDir = join(getWorkspaceSkillsDir(workspace.slug), 'review-skill')
  const skillPath = join(skillDir, 'SKILL.md')
  const skill = '---\nname: review-skill\ndescription: Trace review example\n---\n校验统计口径。'
  await mkdir(skillDir)
  await writeFile(skillPath, skill)

  const input = '请修正上次结果'
  const privateOutput = '当前会话的私有输出'
  const user: SDKUserMessage = { type: 'user', uuid: 'u-1', parent_tool_use_id: null, message: { content: [{ type: 'text', text: input }] } }
  const assistant: SDKAssistantMessage = { type: 'assistant', uuid: 'a-1', parent_tool_use_id: null, message: { content: [{ type: 'text', text: privateOutput }] } }
  appendSDKMessages(session.id, [user, assistant])
  const artifactHash = traceHash('final-report')
  const traceId = await runWithAgentTrace({ sessionId: session.id, workspaceId: workspace.id, runtime: 'pi' }, async (trace) => {
    if (!trace) throw new Error('缺少测试 Trace')
    trace.userMessage(user.uuid!, input)
    trace.asset('skill', 'review-skill/SKILL.md', traceHash('injected-context'), traceHash(skill))
    trace.asset('artifact', 'mutation-1', artifactHash)
    trace.observe({ kind: 'sdk_message', message: assistant })
    trace.complete('completed')
    return trace.id
  })
  const evidence = await getTraceReviewEvidence(session, traceId)
  return { session, traceId, evidence, skillPath, artifactHash, privateOutput }
}

test('冻结复核以来源指纹和已验证的会话内容为准，并对重复提交去重', async () => {
  const { session, traceId, evidence, privateOutput } = await fixture()
  expect(evidence.messages.map((message) => message.match)).toEqual(['verified', 'verified'])
  const skill = evidence.assets.find((asset) => asset.kind === 'skill')!
  expect(skill.sourceStatus).toBe('matches')
  const input = {
    traceFingerprint: evidence.traceFingerprint, scenario: '留存口径检查', decision: 'adopted' as const, reason: '更正起算日',
    correctionMessageId: 'u-1', acceptedMessageId: 'a-1', skillRef: skill.ref,
    regression: { statement: '给出脱敏输入', expected: '使用事件日期起算', excluded: '排除测试账户' },
  }
  const [first, second] = await Promise.all([saveTraceReview(session, traceId, input), saveTraceReview(session, traceId, input)])
  expect(first.id).toBe(second.id)
  expect(first.proposalId).toStartWith('proposal-')
  expect(first.caseId).toStartWith('case-')
  const directory = traceFolder(session.id)
  const receiptFiles = (await readdir(directory)).filter((name) => name.startsWith('review-'))
  expect(receiptFiles).toHaveLength(1)
  expect(await readFile(join(directory, receiptFiles[0]!), 'utf8')).not.toContain(privateOutput)
})

test('Skill 源版本变化后拒绝冻结原提案，保留原有观察记录', async () => {
  const { session, traceId, evidence, skillPath } = await fixture()
  const skill = evidence.assets.find((asset) => asset.kind === 'skill')!
  await writeFile(skillPath, '新的源版本')
  expect((await getTraceReviewEvidence(session, traceId)).assets.find((asset) => asset.kind === 'skill')?.sourceStatus).toBe('changed')
  await expect(saveTraceReview(session, traceId, {
    traceFingerprint: evidence.traceFingerprint, scenario: '留存口径检查', decision: 'adopted', reason: '更正起算日',
    acceptedMessageId: 'a-1', skillRef: skill.ref, regression: { statement: '用例', expected: '检查', excluded: '排除' },
  })).rejects.toThrow('Skill 基线')
})

test('采纳文件产物需要匹配本轮指纹，旧版本和未核验版本均被拒绝', async () => {
  const { session, traceId, evidence, artifactHash } = await fixture()
  const artifact = evidence.assets.find((asset) => asset.kind === 'artifact')!
  const input = {
    traceFingerprint: evidence.traceFingerprint, scenario: '报告核对', decision: 'adopted' as const, reason: '文件核对通过', acceptedArtifactRef: artifact.ref,
  }
  await expect(saveTraceReview(session, traceId, input)).rejects.toThrow('产物指纹不匹配')
  await expect(saveTraceReview(session, traceId, input, traceHash('other-version'))).rejects.toThrow('产物指纹不匹配')
  expect((await saveTraceReview(session, traceId, input, artifactHash)).decision).toBe('adopted')
})
