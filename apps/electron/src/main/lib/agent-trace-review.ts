import { randomUUID } from 'node:crypto'
import { link, lstat, readdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AgentSessionMeta, SDKAssistantMessage, SDKUserMessage } from '@gravitas/shared'
import type { TraceAssetEvidence, TraceMessageEvidence, TraceReviewEvidence, TraceReviewInput, TraceReviewReceipt, TraceToolEvidence } from '../../types/agent-trace'
import { getAgentSessionMeta, getAgentSessionTranscriptSDKMessages } from './agent-session-manager'
import { getAgentWorkspace, getAllWorkspaceSkills, readSkillFile } from './agent-workspace-manager'
import { scanSampleForSensitiveContent } from './agent-employee-sample-scan'
import { readAgentTraceLedger, traceFolder, traceHash, traceMessageText } from './agent-trace'

const SHA256 = /^[\da-f]{64}$/
const MAX_REVIEWS = 64
const MAX_RECEIPT_SIZE = 32_768
type EvidenceScope = Pick<AgentSessionMeta, 'id' | 'workspaceId' | 'projectId'>

function digest(value: unknown): string | undefined {
  return typeof value === 'string' && SHA256.test(value) ? value : undefined
}

function currentScope(session: EvidenceScope): void {
  const current = getAgentSessionMeta(session.id)
  if (!current || current.workspaceId !== session.workspaceId || current.projectId !== session.projectId) {
    throw new Error('会话已删除或范围发生变化，请重新打开 Trace')
  }
}

function observedAssets(rows: Record<string, unknown>[], workspaceId: string | undefined): TraceAssetEvidence[] {
  const workspace = workspaceId && getAgentWorkspace(workspaceId)
  const assets = rows.flatMap((row): TraceAssetEvidence[] => {
    const kind = row.assetKind
    const fingerprint = digest(row.fingerprint)
    if (row.kind !== 'asset_observed' || (kind !== 'skill' && kind !== 'knowledge' && kind !== 'artifact') || !fingerprint || typeof row.assetRef !== 'string') return []
    const idHash = row.assetRef.split(':')[1]
    if (!digest(idHash) || row.assetRef !== `${kind}:${idHash}:${fingerprint}`) return []
    return [{ ref: row.assetRef, kind, fingerprint, sourceFingerprint: digest(row.sourceFingerprint), ...(kind === 'skill' ? { sourceStatus: 'unverified' as const } : {}) }]
  })
  if (!workspace || !assets.some((asset) => asset.kind === 'skill')) return assets
  const configured = new Map(getAllWorkspaceSkills(workspace.slug).map((skill) => [traceHash(`${skill.slug}/SKILL.md`), skill.slug]))
  for (const asset of assets) {
    if (asset.kind !== 'skill') continue
    const slug = configured.get(asset.ref.split(':')[1]!)
    if (!slug) continue
    asset.workspaceSkillSlug = slug
    if (!asset.sourceFingerprint) continue
    try {
      const source = readSkillFile(workspace.slug, slug, 'SKILL.md', { allowSkillMd: true })
      asset.sourceStatus = source.content === undefined ? 'missing'
        : traceHash(source.content) === asset.sourceFingerprint ? 'matches' : 'changed'
    }
    catch { asset.sourceStatus = 'missing' }
  }
  return assets
}

function observedTools(rows: Record<string, unknown>[]): TraceToolEvidence[] {
  const tools = new Map<string, TraceToolEvidence>()
  for (const row of rows) {
    if (typeof row.toolUseId !== 'string') continue
    if (row.kind === 'tool_use') {
      tools.set(row.toolUseId, { id: row.toolUseId, name: typeof row.toolName === 'string' ? row.toolName : 'unknown',
        callId: typeof row.callId === 'string' ? row.callId : undefined, inputFingerprint: digest(row.fingerprint), outcome: 'unknown' })
    } else if (row.kind === 'tool_result') {
      const tool = tools.get(row.toolUseId)
      if (tool) {
        tool.resultFingerprint = digest(row.fingerprint)
        tool.outcome = row.isError === false ? 'ok' : row.isError === true ? 'error' : 'unknown'
      }
    }
  }
  return [...tools.values()]
}

function messageEvidence(sessionId: string, rows: Record<string, unknown>[]): TraceMessageEvidence[] {
  const anchors = new Map<string, Record<string, unknown>>()
  for (const row of rows) {
    if ((row.kind === 'user_message' || row.kind === 'assistant_message') && typeof row.messageId === 'string') anchors.set(row.messageId, row)
  }
  if (anchors.size === 0) return []
  const messages: TraceMessageEvidence[] = []
  const seen = new Set<string>()
  for (const message of getAgentSessionTranscriptSDKMessages(sessionId)) {
    if ((message.type !== 'user' && message.type !== 'assistant') || message.parent_tool_use_id || message.isReplay) continue
    const sdk = message as SDKAssistantMessage | SDKUserMessage
    if (!sdk.uuid || seen.has(sdk.uuid)) continue
    const anchor = anchors.get(sdk.uuid)
    const expectedKind = sdk.type === 'user' ? 'user_message' : 'assistant_message'
    if (!anchor || anchor.kind !== expectedKind) continue
    const text = traceMessageText(sdk)
    if (!text.trim()) continue
    const fingerprint = traceHash(text)
    messages.push({ id: sdk.uuid, role: sdk.type, preview: text.slice(0, 240), fingerprint,
      match: fingerprint === anchor.messageHash ? 'verified' : 'transcript_only' })
    seen.add(sdk.uuid)
  }
  return messages
}

interface StoredReview extends TraceReviewReceipt {
  sessionId: string
  workspaceId?: string
  projectId?: string
  review: TraceReviewInput
  outputFingerprint?: string
  correctionFingerprint?: string
  skillSourceFingerprint?: string
  skillSlug?: string
}

async function readReview(path: string): Promise<StoredReview> {
  const info = await lstat(path)
  if (!info.isFile() || info.size > MAX_RECEIPT_SIZE) throw new Error('Trace 复核回执无法核对')
  const row = JSON.parse(await readFile(path, 'utf8')) as StoredReview
  const { id, createdAt, ...facts } = row ?? {}
  if (traceHash(JSON.stringify(facts)) !== id || !Number.isFinite(createdAt)) throw new Error('Trace 复核回执指纹不匹配')
  return row
}

function receipt(row: StoredReview): TraceReviewReceipt {
  const { id, traceId, traceFingerprint, createdAt, scenario, decision, caseId, proposalId } = row
  return { id, traceId, traceFingerprint, createdAt, scenario, decision, caseId, proposalId }
}

async function listReviews(session: EvidenceScope, traceId: string): Promise<TraceReviewReceipt[]> {
  const dir = traceFolder(session.id)
  const names = (await readdir(dir)).filter((name) => name.startsWith(`review-${traceId}-`) && /^review-[\da-f-]{36}-[\da-f]{64}\.json$/.test(name))
  const records = await Promise.all(names.slice(0, MAX_REVIEWS).map((name) => readReview(join(dir, name))))
  return records.filter((row) => row.sessionId === session.id && row.workspaceId === session.workspaceId && row.projectId === session.projectId && row.traceId === traceId)
    .sort((a, b) => b.createdAt - a.createdAt).map(receipt)
}

export async function getTraceReviewEvidence(session: EvidenceScope, traceId: string): Promise<TraceReviewEvidence> {
  currentScope(session)
  const { rows, fingerprint } = await readAgentTraceLedger(session.id, traceId)
  if (rows[0]?.workspaceId !== session.workspaceId || rows[0]?.projectId !== session.projectId) throw new Error('该 Trace 的工作区或项目范围与当前会话不一致')
  const end = rows.at(-1)
  const reviews = await listReviews(session, traceId)
  currentScope(session)
  return { traceId, traceFingerprint: fingerprint, ready: end?.kind === 'run_ended' && end.truncated === false,
    messages: messageEvidence(session.id, rows), assets: observedAssets(rows, session.workspaceId), tools: observedTools(rows), reviews }
}

function reviewedText(value: unknown, label: string, maxLength: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > maxLength) throw new Error(`${label}为空或超出长度限制`)
  const text = value.trim()
  const sensitive = scanSampleForSensitiveContent(text)
  if (sensitive.length > 0) throw new Error(`${label}包含疑似敏感信息，请先脱敏`)
  return text
}

export async function saveTraceReview(session: EvidenceScope, traceId: string, input: TraceReviewInput, verifiedArtifactFingerprint?: string): Promise<TraceReviewReceipt> {
  if (!input || !['adopted', 'rejected', 'replaced', 'needs_evidence'].includes(input.decision)) throw new Error('复核结论无效')
  const evidence = await getTraceReviewEvidence(session, traceId)
  if (!evidence.ready || evidence.traceFingerprint !== input.traceFingerprint) throw new Error('Trace 尚未完成或证据已变化，请刷新后重审')
  const review: TraceReviewInput = { traceFingerprint: evidence.traceFingerprint, decision: input.decision,
    scenario: reviewedText(input.scenario, '业务场景', 100), reason: reviewedText(input.reason, '复核说明', 1500) }
  const correction = evidence.messages.find((message) => message.role === 'user' && message.id === input.correctionMessageId)
  const output = evidence.messages.find((message) => message.role === 'assistant' && message.id === input.acceptedMessageId)
  const artifact = evidence.assets.find((asset) => asset.kind === 'artifact' && asset.ref === input.acceptedArtifactRef)
  const skill = evidence.assets.find((asset) => asset.kind === 'skill' && asset.ref === input.skillRef)
  if (input.correctionMessageId && correction?.match !== 'verified') throw new Error('纠错消息未通过本次 Trace 指纹核对')
  if (input.acceptedMessageId && output?.match !== 'verified') throw new Error('输出消息未通过本次 Trace 指纹核对')
  if (input.acceptedArtifactRef && (!artifact || artifact.fingerprint !== verifiedArtifactFingerprint)) throw new Error('所选文件与本次 Trace 的产物指纹不匹配')
  if (input.skillRef && !skill) throw new Error('Skill 未在本次 Trace 中记录')
  if (output && artifact) throw new Error('请选择一个最终产物版本')
  if (review.decision === 'adopted' && !output && !artifact) throw new Error('采纳结论需要选定最终输出或产物版本')
  if (correction) review.correctionMessageId = correction.id
  if (output) review.acceptedMessageId = output.id
  if (artifact) review.acceptedArtifactRef = artifact.ref
  if (skill) review.skillRef = skill.ref
  if (input.regression) {
    if (review.decision !== 'adopted' || !session.workspaceId || skill?.sourceStatus !== 'matches' || !skill.sourceFingerprint) {
      throw new Error('冻结提案需要采纳结论和经核对的同工作区 Skill 基线')
    }
    review.regression = { statement: reviewedText(input.regression.statement, '复现输入', 3000),
      expected: reviewedText(input.regression.expected, '正确行为', 1500), excluded: reviewedText(input.regression.excluded, '不适用范围', 1500) }
  }
  const regression = review.regression
  const caseId = regression ? `case-${traceHash(JSON.stringify(regression)).slice(0, 24)}` : undefined
  const proposalId = caseId ? `proposal-${traceHash(JSON.stringify({ traceId, caseId, skillRef: skill?.ref, output: output?.fingerprint ?? artifact?.fingerprint, correction: correction?.fingerprint })).slice(0, 24)}` : undefined
  const facts = { sessionId: session.id, workspaceId: session.workspaceId, projectId: session.projectId, traceId, traceFingerprint: evidence.traceFingerprint,
    scenario: review.scenario, decision: review.decision, caseId, proposalId, review,
    outputFingerprint: output?.fingerprint ?? artifact?.fingerprint, correctionFingerprint: correction?.fingerprint,
    skillSourceFingerprint: skill?.sourceFingerprint, skillSlug: skill?.workspaceSkillSlug }
  const row: StoredReview = { ...facts, id: traceHash(JSON.stringify(facts)), createdAt: Date.now() }
  const path = join(traceFolder(session.id), `review-${traceId}-${row.id}.json`)
  const temporary = `${path}.${randomUUID()}.tmp`
  currentScope(session)
  try {
    await writeFile(temporary, JSON.stringify(row), { mode: 0o600, flag: 'wx' })
    currentScope(session)
    await link(temporary, path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return receipt(await readReview(path))
    throw error
  } finally {
    await unlink(temporary).catch(() => {})
  }
  return receipt(row)
}
