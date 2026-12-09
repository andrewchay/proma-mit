import { createHash } from 'node:crypto'
import { ownerDeliveryValidationBlocker, type OwnerManagementDeliveryReference, type OwnerPublication, type OwnerWorkbenchDecision } from '@gravitas/shared'
import { getProjectOwnerGoalDraft } from './project-owner-goal-service'
import { getProjectOwnerPlanDraft } from './project-owner-plan-service'
import { getLatestOwnerDeliveryMessageId, getOwnerManagementMessage, getOwnerManager, appendOwnerManagementMessage } from './project-owner-management-store'
import { getOwnerManagementDeliveryDetails } from './project-owner-management-questions'
import { requestOwnerManagementChanged } from './project-owner-management-events'
import { getProject, getProjectDb } from './project-sqlite-store'

const digest = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex')

interface Destination { id: string; botId: string; chatId: string }
interface PublicationRow {
  id: string; project_id: string; goal_revision: number; plan_revision: number; approval_hash: string
  destination_json: string; reference_json: string; state: OwnerPublication['state']; receipt: string | null
  created_at: number
}

function destinations(projectId: string): Destination[] {
  return getProjectDb().prepare(`SELECT MIN(id) AS id, bot_id AS botId, target AS chatId
    FROM project_owner_external_sources WHERE project_id=? AND platform='feishu' AND kind='chat'
    GROUP BY bot_id, target ORDER BY MIN(rowid)`).all(projectId) as Destination[]
}

function transaction<T>(fn: () => T): T {
  let result!: T
  getProjectDb().transaction(() => { result = fn() })()
  return result
}

function read(id: string, projectId: string): PublicationRow | undefined {
  return getProjectDb().prepare('SELECT * FROM project_owner_publications WHERE id=? AND project_id=?').get(id, projectId) as PublicationRow | undefined
}

function view(row: PublicationRow): OwnerPublication {
  const target = JSON.parse(row.destination_json) as Destination
  return { id: row.id, destinationId: target.id, chatId: target.chatId, state: row.state, approvalHash: row.approval_hash,
    ...(row.receipt ? { receipt: row.receipt } : {}) }
}

function currentDelivery(projectId: string, reference: OwnerManagementDeliveryReference) {
  const project = getProject(projectId)
  if (!project || project.archivedAt != null || getOwnerManager(projectId)?.status !== 'active') throw new Error('项目 Owner 已暂停或项目不可用')
  const message = getOwnerManagementMessage(projectId, reference.messageId)
  const item = message?.kind === 'delivery' && message.delivery?.items.find(value => value.stepKey === reference.stepKey && value.artifactHash === reference.artifactHash)
  if (!item || !message?.delivery || getLatestOwnerDeliveryMessageId(projectId, message.taskId) !== message.id) throw new Error('待发布成果已更新，请重新核对最新版本')
  const goal = getProjectOwnerGoalDraft(projectId, message.taskId)
  const plan = getProjectOwnerPlanDraft(projectId, message.taskId)
  if (!goal || !plan || plan.state !== 'confirmed' || plan.goalRevision !== goal.revision || plan.planVersion !== message.delivery.planVersion) throw new Error('目标或方案已变化，请在当前版本重新确认发布')
  const evidence = getOwnerManagementDeliveryDetails(projectId, reference).deliveryValidations?.[0]
  const blocked = ownerDeliveryValidationBlocker(evidence)
  if (blocked) throw new Error(blocked)
  return { item, goalRevision: goal.revision, planRevision: plan.revision, taskId: message.taskId }
}

export function listOwnerPublications(projectId: string, reference: OwnerManagementDeliveryReference) {
  const rows = getProjectDb().prepare(`SELECT * FROM project_owner_publications
    WHERE project_id=? AND json_extract(reference_json,'$.artifactHash')=? AND json_extract(reference_json,'$.stepKey')=?
    ORDER BY created_at DESC LIMIT 20`).all(projectId, reference.artifactHash, reference.stepKey ?? '') as PublicationRow[]
  return { destinations: destinations(projectId).map(({ id, chatId }) => ({ id, chatId })), publications: rows.map(view) }
}

export function listPendingOwnerPublications(projectId: string): OwnerWorkbenchDecision[] {
  const rows = getProjectDb().prepare(`SELECT * FROM project_owner_publications WHERE project_id=?
    AND state IN ('awaiting_approval','needs_confirmation') ORDER BY created_at DESC`).all(projectId) as PublicationRow[]
  const available = new Set(destinations(projectId).map(target => target.id))
  return rows.flatMap(row => {
    const reference = JSON.parse(row.reference_json) as OwnerManagementDeliveryReference
    const publication = view(row)
    const message = getOwnerManagementMessage(projectId, reference.messageId)
    if (row.state === 'awaiting_approval') {
      if (!message || !available.has(publication.destinationId) || getLatestOwnerDeliveryMessageId(projectId, message.taskId) !== message.id) return []
      const goal = getProjectOwnerGoalDraft(projectId, message.taskId)
      const plan = getProjectOwnerPlanDraft(projectId, message.taskId)
      if (goal?.revision !== row.goal_revision || plan?.revision !== row.plan_revision || plan.state !== 'confirmed') return []
    }
    return [{ id: row.id, taskId: message?.taskId, destination: 'deliveries',
      title: row.state === 'awaiting_approval' ? '确认对外发布' : '核对对外发布回执',
      publication: { reference, destinationId: publication.destinationId } }]
  })
}

export function prepareOwnerPublication(projectId: string, reference: OwnerManagementDeliveryReference, destinationId: string): OwnerPublication {
  return transaction(() => {
    const target = destinations(projectId).find(item => item.id === destinationId)
    if (!target) throw new Error('发布目标未绑定到此项目')
    const approval = currentDelivery(projectId, reference)
    const id = digest({ projectId, botId: target.botId, chatId: target.chatId, stepKey: reference.stepKey, artifactHash: reference.artifactHash })
    const existing = read(id, projectId)
    if (existing && existing.state !== 'awaiting_approval') return view(existing)
    const approvalHash = digest({ id, reference, target, goalRevision: approval.goalRevision, planRevision: approval.planRevision })
    getProjectDb().prepare(`INSERT INTO project_owner_publications
      (id,project_id,reference_json,destination_json,goal_revision,plan_revision,approval_hash,state,created_at)
      VALUES (?,?,?,?,?,?,?,'awaiting_approval',?) ON CONFLICT(id) DO UPDATE SET
      reference_json=excluded.reference_json,destination_json=excluded.destination_json,goal_revision=excluded.goal_revision,
      plan_revision=excluded.plan_revision,approval_hash=excluded.approval_hash WHERE state='awaiting_approval'`)
      .run(id, projectId, JSON.stringify(reference), JSON.stringify(target), approval.goalRevision, approval.planRevision, approvalHash, Date.now())
    requestOwnerManagementChanged({ projectId }, () => read(id, projectId)?.approval_hash === approvalHash)
    return view(read(id, projectId)!)
  })
}

type SendPublication = (target: Destination, key: string, content: string) => Promise<string>

async function getFeishuPublisher(target: Destination): Promise<SendPublication> {
  const { feishuBridgeManager } = await import('./feishu-bridge-manager')
  const bridge = feishuBridgeManager.getBridge(target.botId)
  if (bridge?.getStatus().status !== 'connected') throw new Error('飞书 Bot 当前未连接')
  return (destination, key, content) => bridge.publishOwnerText(destination.chatId, content, key)
}

export async function approveOwnerPublication(projectId: string, id: string, approvalHash: string, send?: SendPublication): Promise<OwnerPublication> {
  const db = getProjectDb()
  const pending = read(id, projectId)
  if (!pending || pending.approval_hash !== approvalHash) throw new Error('发布确认与当前预览不一致')
  if (pending.state !== 'awaiting_approval') return view(pending)
  const sender = send ?? await getFeishuPublisher(JSON.parse(pending.destination_json) as Destination)
  const admission = transaction(() => {
    const row = read(id, projectId)
    if (!row || row.approval_hash !== approvalHash) throw new Error('发布确认与当前预览不一致')
    if (row.state !== 'awaiting_approval') return { existing: view(row) }
    const reference = JSON.parse(row.reference_json) as OwnerManagementDeliveryReference
    const target = JSON.parse(row.destination_json) as Destination
    const current = currentDelivery(projectId, reference)
    if (current.goalRevision !== row.goal_revision || current.planRevision !== row.plan_revision
      || !destinations(projectId).some(item => JSON.stringify(item) === JSON.stringify(target))) throw new Error('目标、方案或发布会话已变化，请重新准备发布')
    if (db.prepare("UPDATE project_owner_publications SET state='sending',approved_at=? WHERE id=? AND state='awaiting_approval'")
      .run(Date.now(), id).changes !== 1) throw new Error('发布状态已变化')
    return { target, content: current.item.content, title: current.item.title, taskId: current.taskId }
  })
  if ('existing' in admission) return admission.existing!
  // 一旦记录发送意图，任何断线或未知结局均等待核对，避免重发。
  let receipt: string | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const deadline = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('飞书发布回执超时')), 25_000) })
    const result = await Promise.race([sender(admission.target, id.slice(0, 48), admission.content), deadline])
    if (typeof result === 'string' && /^[A-Za-z0-9_-]{1,160}$/.test(result)) receipt = result
  } catch { /* 已开始发送且无可靠回执，保留待确认。 */ }
  finally { if (timer) clearTimeout(timer) }
  return transaction(() => {
    const changed = db.prepare("UPDATE project_owner_publications SET state=?,receipt=? WHERE project_id=? AND id=? AND state='sending'")
      .run(receipt ? 'sent' : 'needs_confirmation', receipt, projectId, id)
    if (changed.changes && getOwnerManager(projectId)) appendOwnerManagementMessage({
      projectId, taskId: admission.taskId, eventId: 'owner-publication:' + id, role: 'assistant', kind: 'attention',
      content: receipt ? `《${admission.title}》已发布到你确认的飞书会话，回执已保存。`
        : `《${admission.title}》的发布结果待确认。请先在目标飞书会话核对是否已收到，Gravitas 不会自动重发。`,
    })
    return view(read(id, projectId)!)
  })
}

/** 进程中断后不能证明发送未发生。等待审批的记录保留，已发送意图转为人工核对。 */
export function recoverOwnerPublications(): void {
  const db = getProjectDb()
  db.transaction(() => {
    const rows = db.prepare("SELECT id,project_id FROM project_owner_publications WHERE state='sending'").all() as Array<{ id: string; project_id: string }>
    for (const row of rows) {
      db.prepare("UPDATE project_owner_publications SET state='needs_confirmation' WHERE id=? AND state='sending'").run(row.id)
      const project = getProject(row.project_id)
      if (!project || project.archivedAt != null || !getOwnerManager(row.project_id)) continue
      appendOwnerManagementMessage({ projectId: row.project_id, eventId: 'owner-publication:' + row.id, role: 'assistant', kind: 'attention',
        content: '退出前发往飞书的发布缺少可核验回执。请先在目标会话核对结果，Gravitas 已保留发布记录并停止重发。' })
    }
  })()
}
