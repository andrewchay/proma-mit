import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import type { OwnerExternalObservation, OwnerExternalPlatform, OwnerExternalSourceInput, OwnerExternalSourcesView } from '@gravitas/shared'
import { getProjectOwnerGoalDraft } from './project-owner-goal-service'
import { getOwnerManager, recordOwnerConversationMessage } from './project-owner-management-store'
import { getProjectDb, getProject } from './project-sqlite-store'

const CHECK_INTERVAL = 5 * 60_000
const MAX_DOCUMENT_SIZE = 262_144
const MAX_EXCERPT = 2400
const MAX_SOURCES = 20
const hash = (value: string) => createHash('sha256').update(value).digest('hex')
const pendingChecks = new Map<string, Promise<void>>()
let wakeDueDocuments: (() => void) | undefined

interface SourceRow {
  id: string
  project_id: string
  platform: OwnerExternalPlatform
  bot_id: string
  kind: 'document' | 'chat'
  target: string
  sender_id: string
  operator_id: string | null
  webhook_enabled?: number
  webhook_triggered_at: number | null
  url: string | null
  title: string | null
  content_hash: string | null
  snapshot: string | null
  checked_at: number | null
  error: string | null
}

function requireProject(projectId: string) {
  const project = getProject(projectId)
  if (!project || project.archivedAt != null) throw new Error('项目不存在或已归档')
  return project
}

function activeGoal(projectId: string) {
  const project = getProject(projectId)
  if (!project || project.archivedAt != null || getOwnerManager(projectId)?.status !== 'active') return null
  return getProjectOwnerGoalDraft(projectId)
}

function readSource(projectId: string, id: string): SourceRow | undefined {
  return getProjectDb().prepare('SELECT * FROM project_owner_external_sources WHERE project_id = ? AND id = ?').get(projectId, id) as SourceRow | undefined
}

function listBots(): OwnerExternalSourcesView['bots'] {
  const { getFeishuMultiBotConfig } = require('./feishu-config') as typeof import('./feishu-config')
  const { getDingTalkMultiBotConfig } = require('./dingtalk-config') as typeof import('./dingtalk-config')
  return [
    ...getFeishuMultiBotConfig().bots.filter(bot => bot.enabled).map(({ id, name }) => ({ id, name, platform: 'feishu' as const })),
    ...getDingTalkMultiBotConfig().bots.filter(bot => bot.enabled).map(({ id, name }) => ({ id, name, platform: 'dingtalk' as const })),
  ]
}

function isEnabledBot(platform: OwnerExternalPlatform, botId: string): boolean {
  if (platform === 'feishu') {
    const { getFeishuBotById } = require('./feishu-config') as typeof import('./feishu-config')
    return getFeishuBotById(botId)?.enabled === true
  }
  if (platform === 'dingtalk') {
    const { getDingTalkBotById } = require('./dingtalk-config') as typeof import('./dingtalk-config')
    return getDingTalkBotById(botId)?.enabled === true
  }
  return false
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_+\/=$.:-]{1,256}$/.test(value)
}

function documentReference(platform: OwnerExternalPlatform, value: string): { url: string; target: string } {
  if (typeof value !== 'string' || value.length > 2000) throw new Error('文档链接无效')
  let url: URL
  try { url = new URL(value.trim()) } catch { throw new Error('请输入有效的文档链接') }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) throw new Error('文档链接必须是平台的 HTTPS 链接')
  if (platform === 'feishu' && (url.hostname === 'feishu.cn' || url.hostname.endsWith('.feishu.cn'))) {
    const path = url.pathname.match(/^\/(docx|wiki)\/([A-Za-z0-9_-]{1,128})\/?$/)
    if (path) return { url: url.origin + '/' + path[1] + '/' + path[2], target: path[1] + ':' + path[2] }
  }
  if (platform === 'dingtalk' && url.hostname === 'alidocs.dingtalk.com') {
    const path = url.pathname.match(/^\/i\/nodes\/([A-Za-z0-9_-]{1,128})\/?$/)
    if (path) return { url: url.origin + '/i/nodes/' + path[1], target: path[1]! }
  }
  throw new Error(platform === 'feishu' ? '请输入飞书新版文档或指向该文档的知识库链接' : '请输入钉钉在线文档链接')
}

export function addOwnerExternalSource(projectId: string, input: OwnerExternalSourceInput): string {
  requireProject(projectId)
  if (!input || !validId(input.botId) || !isEnabledBot(input.platform, input.botId)) throw new Error('请选择已启用的平台 Bot')
  const db = getProjectDb()
  const count = db.prepare('SELECT COUNT(*) AS total FROM project_owner_external_sources WHERE project_id = ?').get(projectId) as { total: number }
  if (count.total >= MAX_SOURCES) throw new Error('项目外部来源已达到上限')
  const id = randomUUID()
  if (input.kind === 'document') {
    const { target, url } = documentReference(input.platform, input.url)
    const operatorId = input.platform === 'dingtalk' ? input.operatorId : undefined
    if (input.platform === 'dingtalk' && !validId(operatorId)) throw new Error('请输入有权读取该文档的钉钉操作人 Union ID')
    if (db.prepare('SELECT 1 FROM project_owner_external_sources WHERE project_id = ? AND platform = ? AND bot_id = ? AND kind = ? AND target = ?').get(projectId, input.platform, input.botId, 'document', target)) throw new Error('该文档已绑定')
    db.prepare("INSERT INTO project_owner_external_sources(id, project_id, platform, bot_id, kind, target, url, operator_id, due_at) VALUES (?,?,?,?,'document',?,?,?,?)")
      .run(id, projectId, input.platform, input.botId, target, url, operatorId ?? null, Date.now())
    return id
  }
  if (input.kind !== 'chat' || !validId(input.chatId) || !validId(input.senderId) || input.senderId === 'unknown') throw new Error('请填入 Bot 返回的会话和发送者 ID')
  if (db.prepare("SELECT 1 FROM project_owner_external_sources WHERE platform = ? AND bot_id = ? AND kind = 'chat' AND target = ? AND sender_id = ?").get(input.platform, input.botId, input.chatId, input.senderId)) throw new Error('该 Bot、会话和发送者已绑定项目')
  db.prepare("INSERT INTO project_owner_external_sources(id, project_id, platform, bot_id, kind, target, sender_id) VALUES (?,?,?,?,'chat',?,?)")
    .run(id, projectId, input.platform, input.botId, input.chatId, input.senderId)
  return id
}

export function removeOwnerExternalSource(projectId: string, id: string): void {
  requireProject(projectId)
  getProjectDb().prepare('DELETE FROM project_owner_external_sources WHERE project_id = ? AND id = ?').run(projectId, id)
}

export async function setOwnerDocumentWebhook(projectId: string, id: string, enabled: boolean): Promise<{ url: string; token: string } | null> {
  requireProject(projectId)
  if (readSource(projectId, id)?.kind !== 'document') throw new Error('文档来源不存在')
  const db = getProjectDb()
  if (!enabled) {
    db.prepare('UPDATE project_owner_external_sources SET webhook_token_hash = NULL, webhook_triggered_at = NULL WHERE id = ?').run(id)
    return null
  }
  const { getBriefCallbackBaseUrl } = await import('./brief-callback-server')
  const base = getBriefCallbackBaseUrl()
  if (!base) throw new Error('本机回调服务不可用')
  const url = new URL('/owner-document-hook/' + id, base).toString()
  const token = randomBytes(32).toString('hex')
  const changed = db.prepare('UPDATE project_owner_external_sources SET webhook_token_hash = ?, webhook_triggered_at = NULL WHERE id = ?').run(hash(token), id)
  if (!changed.changes) throw new Error('文档来源已解绑')
  return { url, token }
}

/** 回调仅安排一次已绑定文档的重新读取，忽略外部请求正文。 */
export function acceptOwnerDocumentWebhook(id: string, authorization: string | undefined): boolean {
  const token = authorization?.match(/^Bearer ([a-f0-9]{64})$/i)?.[1]
  if (!token) return false
  const db = getProjectDb()
  const row = db.prepare(`
    SELECT s.project_id, s.webhook_token_hash FROM project_owner_external_sources s JOIN projects p ON p.id = s.project_id
    WHERE s.id = ? AND s.kind = 'document' AND p.archived_at IS NULL
  `).get(id) as { project_id: string; webhook_token_hash: string | null } | undefined
  if (!row?.webhook_token_hash || !/^[a-f0-9]{64}$/.test(row.webhook_token_hash) || !timingSafeEqual(Buffer.from(row.webhook_token_hash, 'hex'), Buffer.from(hash(token), 'hex')) || !activeGoal(row.project_id)) return false
  const now = Date.now()
  const updated = db.prepare(`
    UPDATE project_owner_external_sources SET due_at = MIN(due_at, ?), webhook_triggered_at = ?
    WHERE id = ? AND (webhook_triggered_at IS NULL OR webhook_triggered_at <= ?)
  `).run(now, now, id, now - 30_000)
  if (updated.changes) queueMicrotask(() => wakeDueDocuments?.())
  return true
}

function recordObservation(source: SourceRow, observation: OwnerExternalObservation) {
  const db = getProjectDb()
  if (db.prepare('SELECT 1 FROM project_owner_external_observations WHERE id = ?').get(observation.id)) return
  const message = recordOwnerConversationMessage({
    projectId: source.project_id,
    eventId: 'external-source:' + observation.id,
    role: 'assistant',
    kind: 'external_source_observation',
    externalSourceObservationId: observation.id,
    goalRevision: observation.goalRevision,
    content: observation.kind === 'document'
      ? `检测到项目文档更新：${observation.label}。已保存有界的前后变化，等待 Owner 判断项目影响。`
      : `已收到来自${observation.platform === 'feishu' ? '飞书' : '钉钉'}的项目消息，等待 Owner 分析。`,
  })
  const payload = JSON.stringify(observation)
  db.prepare('INSERT INTO project_owner_external_observations(id, project_id, source_id, message_id, observed_at, payload, integrity_hash) VALUES (?,?,?,?,?,?,?)')
    .run(observation.id, source.project_id, source.id, message.id, observation.observedAt, payload, hash(payload))
}

export function readOwnerExternalObservation(projectId: string, id: string): OwnerExternalObservation | null {
  const row = getProjectDb().prepare(
    'SELECT payload, integrity_hash FROM project_owner_external_observations WHERE project_id = ? AND id = ?',
  ).get(projectId, id) as { payload: string; integrity_hash: string } | undefined
  if (!row || hash(row.payload) !== row.integrity_hash) return null
  const item = JSON.parse(row.payload) as OwnerExternalObservation
  return item.id === id && item.projectId === projectId ? item : null
}

export function getAuthorizedOwnerExternalObservation(projectId: string, id: string): OwnerExternalObservation | null {
  const goal = activeGoal(projectId)
  if (!goal) return null
  const item = readOwnerExternalObservation(projectId, id)
  if (!item || item.goalRevision !== goal.revision) return null
  const source = readSource(projectId, item.sourceId)
  return source && isEnabledBot(source.platform, source.bot_id) ? item : null
}

/** 仅接收由平台长连接传来的身份和项目命令。正文只作观察资料。 */
export function acceptOwnerExternalChat(input: {
  platform: OwnerExternalPlatform; botId: string; chatId: string; senderId: string; messageId: string; text: string
}): 'accepted' | 'unbound' | 'unavailable' {
  if (!validId(input.chatId) || !validId(input.senderId) || !validId(input.messageId) || !input.text.trim()) return 'unbound'
  const db = getProjectDb()
  const source = db.prepare(`
    SELECT * FROM project_owner_external_sources WHERE platform = ? AND bot_id = ? AND kind = 'chat' AND target = ? AND sender_id = ?
  `).get(input.platform, input.botId, input.chatId, input.senderId) as SourceRow | undefined
  if (!source) return 'unbound'
  const goal = activeGoal(source.project_id)
  if (!goal) return 'unavailable'
  const text = input.text.trim()
  db.transaction(() => recordObservation(source, {
    id: hash(source.id + ':chat:' + input.messageId), projectId: source.project_id, sourceId: source.id, goalRevision: goal.revision,
    platform: source.platform, kind: 'chat', label: source.platform === 'feishu' ? '飞书项目消息' : '钉钉项目消息',
    text: text.slice(0, MAX_EXCERPT), truncated: text.length > MAX_EXCERPT, observedAt: Date.now(),
  }))()
  return 'accepted'
}

export function parseOwnerExternalChatCommand(text: string) {
  const value = text.trim()
  if (value === '/owner-id') return { kind: 'identity' as const }
  const match = value.match(/^\/owner(?:\s+([\s\S]+))?$/)
  return match ? { kind: 'observation' as const, text: match[1] ?? '' } : undefined
}

export function submitOwnerExternalChatCommand(input: Parameters<typeof acceptOwnerExternalChat>[0]): string {
  if (!input.text.trim()) return '请发送「/owner 项目消息」。'
  switch (acceptOwnerExternalChat(input)) {
    case 'accepted': return '已保存到项目 Owner。分析结果会显示在项目对话。'
    case 'unbound': return '此会话和发送者尚未绑定项目。发送 /owner-id 查看绑定信息。'
    case 'unavailable': return '项目 Owner 当前不可用，请在 Gravitas 检查项目状态。'
  }
}

function documentDelta(before: string, after: string) {
  let start = 0
  while (start < before.length && start < after.length && before[start] === after[start]) start++
  let suffix = 0
  while (suffix < before.length - start && suffix < after.length - start && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) suffix++
  const previousText = before.slice(Math.max(0, start - 100), before.length - suffix + 100)
  const text = after.slice(Math.max(0, start - 100), after.length - suffix + 100)
  return { previousText: previousText.slice(0, MAX_EXCERPT), text: text.slice(0, MAX_EXCERPT), truncated: Math.max(previousText.length, text.length) > MAX_EXCERPT }
}

async function fetchDocument(source: SourceRow) {
  if (!source.url) throw new Error('缺少文档地址')
  if (source.platform === 'feishu') {
    const { getFeishuBotById, getDecryptedBotAppSecret } = await import('./feishu-config')
    const { FeishuDocFetcher } = await import('./feishu-doc-fetcher')
    const bot = getFeishuBotById(source.bot_id)
    if (!bot?.enabled) throw new Error('飞书 Bot 未启用')
    return new FeishuDocFetcher({ appId: bot.appId, appSecret: getDecryptedBotAppSecret(bot.id) }).fetchDoc(source.url, 'docx')
  }
  const { getDingTalkBotById, getDecryptedBotClientSecret } = await import('./dingtalk-config')
  const { DingTalkDocFetcher } = await import('./dingtalk-doc-fetcher')
  const bot = getDingTalkBotById(source.bot_id)
  if (!bot?.enabled) throw new Error('钉钉 Bot 未启用')
  return new DingTalkDocFetcher({ appKey: bot.clientId, appSecret: getDecryptedBotClientSecret(bot.id) }).fetchDoc(source.url, source.operator_id ?? undefined)
}

async function checkDocument(source: SourceRow) {
  const goal = activeGoal(source.project_id)
  const db = getProjectDb()
  if (!goal) {
    db.prepare('UPDATE project_owner_external_sources SET due_at = ?, error = ? WHERE id = ?')
      .run(Date.now() + CHECK_INTERVAL, '请先启用项目 Owner 并确认项目目标', source.id)
    return
  }
  try {
    const document = await fetchDocument(source)
    if (typeof document.content !== 'string' || document.content.length > MAX_DOCUMENT_SIZE) throw new Error('文档正文超出可跟踪范围')
    const content = document.content.replace(/\r\n?/g, '\n')
    const digest = hash(content)
    const title = document.title.trim().slice(0, 160) || (source.platform === 'feishu' ? '飞书文档' : '钉钉文档')
    db.transaction(() => {
      const liveGoal = activeGoal(source.project_id)
      const current = readSource(source.project_id, source.id)
      if (!current || liveGoal?.revision !== goal.revision) return
      const checkedAt = Math.max(Date.now(), (source.checked_at ?? 0) + 1)
      const nextCheck = current.webhook_triggered_at === source.webhook_triggered_at ? checkedAt + CHECK_INTERVAL : checkedAt
      if (source.snapshot !== null && source.content_hash !== digest) {
        recordObservation(source, {
          id: hash(`${source.id}:doc:${source.checked_at}:${source.content_hash}:${digest}`),
          projectId: source.project_id, sourceId: source.id, goalRevision: goal.revision, platform: source.platform,
          kind: 'document', label: title, ...(source.url ? { url: source.url } : {}), observedAt: checkedAt,
          ...documentDelta(source.snapshot, content),
        })
      }
      if (source.content_hash === digest && source.title === title) {
        db.prepare('UPDATE project_owner_external_sources SET checked_at = ?, due_at = ?, error = NULL WHERE id = ?')
          .run(checkedAt, nextCheck, source.id)
        return
      }
      db.prepare(`
        UPDATE project_owner_external_sources SET content_hash = ?, snapshot = ?, title = ?,
          checked_at = ?, due_at = ?, error = NULL WHERE id = ?
      `).run(digest, content, title, checkedAt, nextCheck, source.id)
    })()
  } catch {
    const checkedAt = Date.now()
    db.prepare(`
      UPDATE project_owner_external_sources SET checked_at = ?, error = ?,
        due_at = CASE WHEN webhook_triggered_at IS ? THEN ? ELSE due_at END WHERE id = ?
    `).run(checkedAt, '读取文档失败，请核对文档类型、Bot 连接与读取权限后重试。上次基线已保留。',
      source.webhook_triggered_at, checkedAt + CHECK_INTERVAL, source.id)
  }
}

export async function checkOwnerExternalDocument(projectId: string, id: string): Promise<void> {
  requireProject(projectId)
  const source = readSource(projectId, id)
  if (!source || source.kind !== 'document') throw new Error('文档来源不存在')
  const running = pendingChecks.get(id)
  if (running) return running
  const check = checkDocument(source).finally(() => pendingChecks.delete(id))
  pendingChecks.set(id, check)
  return check
}

export async function checkDueOwnerExternalDocuments(): Promise<void> {
  const rows = getProjectDb().prepare(`
    SELECT s.id, s.project_id FROM project_owner_external_sources s JOIN projects p ON p.id = s.project_id
    WHERE s.kind = 'document' AND s.due_at <= ? AND p.archived_at IS NULL
    ORDER BY (s.webhook_triggered_at IS NOT NULL AND (s.checked_at IS NULL OR s.webhook_triggered_at > s.checked_at)) DESC, s.due_at LIMIT 4
  `).all(Date.now()) as Array<{ id: string; project_id: string }>
  for (const row of rows) {
    const project = getProject(row.project_id)
    if (!project || project.archivedAt != null || !readSource(row.project_id, row.id)) continue
    const joinedEarlierRead = pendingChecks.has(row.id)
    await checkOwnerExternalDocument(row.project_id, row.id)
    // 如果回调等的是更早开始的手动读取，完成后立即补一次仍待处理的回调。
    if (joinedEarlierRead && getProjectDb().prepare(`
      SELECT 1 FROM project_owner_external_sources WHERE id=? AND project_id=? AND due_at<=?
    `).get(row.id, row.project_id, Date.now())) await checkOwnerExternalDocument(row.project_id, row.id)
  }
}

export function startOwnerExternalSourceScheduler(): () => void {
  let busy = false
  let stopped = false
  let needsAnotherCheck = false
  const tick = () => {
    if (stopped || busy) return
    busy = true
    void checkDueOwnerExternalDocuments().catch(() => console.warn('[项目 Owner] 外部文档轮询未完成，将在下轮重试'))
      .finally(() => {
        busy = false
        if (needsAnotherCheck) {
          needsAnotherCheck = false
          tick()
        }
      })
  }
  const wake = () => { if (busy) needsAnotherCheck = true; else tick() }
  wakeDueDocuments = wake
  const timer = setInterval(tick, 30_000)
  timer.unref?.()
  tick()
  return () => {
    stopped = true
    if (wakeDueDocuments === wake) wakeDueDocuments = undefined
    clearInterval(timer)
  }
}

export function getOwnerExternalSources(projectId: string): OwnerExternalSourcesView {
  requireProject(projectId)
  const db = getProjectDb()
  const sources = db.prepare('SELECT id, platform, bot_id, kind, target, sender_id, operator_id, url, title, checked_at, error, (webhook_token_hash IS NOT NULL) AS webhook_enabled FROM project_owner_external_sources WHERE project_id = ? ORDER BY rowid')
    .all(projectId) as SourceRow[]
  const rows = db.prepare(`
    SELECT o.id, o.source_id, o.observed_at, json_extract(o.payload, '$.kind') AS kind,
      json_extract(o.payload, '$.label') AS label, (s.id IS NOT NULL) AS bound, EXISTS(
      SELECT 1 FROM project_owner_management_messages m WHERE m.project_id = o.project_id
        AND m.event_id LIKE 'conversation-blocked:' || o.message_id || ':%'
    ) AS blocked, EXISTS(
      SELECT 1 FROM project_owner_management_messages m WHERE m.project_id = o.project_id AND m.event_id = 'conversation-stale:' || o.message_id
    ) AS stale, a.status AS run_status, json_extract(r.payload, '$.state') AS outcome
    FROM project_owner_external_observations o LEFT JOIN project_owner_external_sources s ON s.id = o.source_id
    LEFT JOIN agent_executions a ON a.id = (
      SELECT e.id FROM project_owner_planning_links l
      JOIN agent_executions e ON e.entity_type = 'task' AND e.entity_id = l.planning_task_id
      WHERE l.project_id = o.project_id AND json_extract(l.payload, '$.conversationMessageId') = o.message_id
      ORDER BY e.rowid DESC LIMIT 1
    )
    LEFT JOIN project_owner_planning_run_outcomes r ON r.execution_id = a.id
    WHERE o.project_id = ? ORDER BY o.observed_at DESC LIMIT 20
  `).all(projectId) as Array<{
    id: string; source_id: string; observed_at: number; kind: SourceRow['kind']; label: string
    bound: number; blocked: number; stale: number; run_status: string | null; outcome: string | null
  }>
  return {
    bots: listBots(),
    sources: sources.map(source => ({
      id: source.id, platform: source.platform, botId: source.bot_id, title: source.title, checkedAt: source.checked_at, error: source.error, webhookEnabled: Boolean(source.webhook_enabled),
      ...(source.kind === 'document' ? { kind: 'document' as const, url: source.url!, ...(source.operator_id ? { operatorId: source.operator_id } : {}) } :
        { kind: 'chat' as const, chatId: source.target, senderId: source.sender_id }),
    })),
    observations: rows.map(row => {
      const { id, source_id: sourceId, kind, label, observed_at: observedAt } = row
      const state = row.outcome === 'replied' ? 'reviewed' : row.outcome || row.run_status === 'failed' || row.run_status === 'cancelled' ? 'failed'
        : !row.bound || row.stale ? 'unavailable' : row.run_status ? 'processing' : row.blocked ? 'waiting' : 'queued'
      return { id, sourceId, kind, label, observedAt, state }
    }),
  }
}
