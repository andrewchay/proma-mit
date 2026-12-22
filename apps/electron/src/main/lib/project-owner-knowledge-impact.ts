import type { OwnerManagementDeliveryItem, ProjectOwnerPlanStep } from '@gravitas/shared'
import { getStoreHandle } from './knowledge-index-service'
import { listProjectKnowledgeBases, listRetrievableSources } from './knowledge-catalog-service'
import { ownerExecutionHash } from './project-owner-execution-hash'
import { getProjectDb } from './project-sqlite-store'

interface KnowledgeReceipt {
  sourceId: string
  documentId: string
  contentHash: string
  stepKey: string
}
type Step = Pick<ProjectOwnerPlanStep, 'key' | 'dependencies'>
type SourceChange = { path: string; original: string[]; current?: string }

/** 同一版本的副本和所有下游共享风险，按步骤键核对。 */
export function knowledgeVersionChanges(receipts: readonly KnowledgeReceipt[], steps: readonly Step[],
  readCurrent: (receipt: KnowledgeReceipt) => string | undefined): Map<string, SourceChange[]> {
  const references = new Map<string, Set<string>>()
  const documents = new Map<string, { receipt: KnowledgeReceipt; hashes: Set<string> }>()
  for (const receipt of receipts) {
    const stepsForVersion = references.get(receipt.contentHash) ?? new Set<string>()
    stepsForVersion.add(receipt.stepKey)
    references.set(receipt.contentHash, stepsForVersion)
    const id = ownerExecutionHash([receipt.sourceId, receipt.documentId])
    const document = documents.get(id) ?? { receipt, hashes: new Set<string>() }
    document.hashes.add(receipt.contentHash)
    documents.set(id, document)
  }
  const affected = new Map<string, SourceChange[]>()
  for (const [id, { receipt, hashes }] of documents) {
    const current = readCurrent(receipt)
    if (current && hashes.size === 1 && hashes.has(current)) continue
    const keys = new Set([...hashes].flatMap(hash => [...(references.get(hash) ?? [])]))
    let before = 0
    while (before !== keys.size) {
      before = keys.size
      for (const step of steps) if (step.dependencies.some(key => keys.has(key))) keys.add(step.key)
    }
    const change = { path: 'knowledge:' + id, original: [...hashes].sort(), current }
    for (const step of keys) {
      const list = affected.get(step) ?? []
      list.push(change)
      affected.set(step, list)
    }
  }
  return affected
}

export function readOwnerKnowledgeImpact(projectId: string, items: ReadonlyArray<Pick<OwnerManagementDeliveryItem, 'stepKey' | 'reviewBinding'>>, steps: readonly Step[]) {
  const db = getProjectDb()
  const receipts = items.flatMap(item => {
    const binding = item.reviewBinding
    if (!binding) return []
    const rows = db.prepare(`SELECT DISTINCT r.source_id AS sourceId, r.document_id AS documentId, r.content_hash AS contentHash
      FROM project_owner_execution_commands c
      JOIN agent_executions e ON e.id=c.execution_id AND e.owner_command_id=c.id AND e.project_id=c.project_id AND e.status='completed'
      JOIN project_owner_execution_gate_sessions g ON g.execution_id=e.id AND g.session_id=e.session_id AND g.provider_admitted_at IS NOT NULL
      JOIN project_owner_execution_knowledge_reads r ON r.session_id=g.session_id AND r.execution_id=g.execution_id
        AND r.revalidation_id=g.revalidation_id AND r.read_at<=e.completed_at
      WHERE c.project_id=? AND c.id IN (?,?) AND r.document_id IS NOT NULL AND r.content_hash IS NOT NULL AND r.char_end>r.char_start`)
      .all(projectId, binding.executorCommandId, binding.reviewerCommandId) as Omit<KnowledgeReceipt, 'stepKey'>[]
    return rows.filter(row => /^[a-f0-9]{64}$/.test(row.contentHash)).map(row => ({ ...row, stepKey: item.stepKey }))
  })
  if (!receipts.length) return new Map<string, SourceChange[]>()
  const handle = getStoreHandle()
  let allowed = new Set<string>()
  try {
    allowed = new Set(listProjectKnowledgeBases(projectId).flatMap(base => listRetrievableSources(base.id).map(source => source.id)))
  } catch { /* 目录不可用时把已登记出处标为待核对。 */ }
  return knowledgeVersionChanges(receipts, steps, receipt => {
    if (!handle || !allowed.has(receipt.sourceId)) return undefined
    try {
      const doc = handle.knowledge.getDocument(receipt.documentId)
      return doc?.sourceId === receipt.sourceId ? doc.contentHash : undefined
    } catch { return undefined }
  })
}
