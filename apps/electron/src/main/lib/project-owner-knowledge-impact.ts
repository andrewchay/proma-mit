import {checkIndexedFile} from './knowledge-file-state'
import type { KnowledgeSource, OwnerManagementDeliveryItem, ProjectOwnerPlanStep } from '@gravitas/shared'
import { getStoreHandle } from './knowledge-index-service'
import { listProjectKnowledgeBases, listRetrievableSources } from './knowledge-catalog-service'
import { ownerExecutionHash } from './project-owner-execution-hash'
import { getProjectDb } from './project-sqlite-store'

interface KnowledgeReceipt {
  sourceId: string
  documentId: string
  contentHash: string
  stepKey: string
  incomplete?: boolean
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
    if (receipt.incomplete) document.receipt = receipt
    document.hashes.add(receipt.contentHash)
    documents.set(id, document)
  }
  const affected = new Map<string, SourceChange[]>()
  for (const [id, { receipt, hashes }] of documents) {
    const current = receipt.incomplete ? undefined : readCurrent(receipt)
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
    // 字符范围均为空的是许可记录。已有正文范围但缺版本的回执必须单独复核。
    const rows = db.prepare(`SELECT r.id, r.source_id AS sourceId, r.document_id AS documentId, r.content_hash AS contentHash,
      r.char_start AS start, r.char_end AS end
      FROM project_owner_execution_commands c
      JOIN agent_executions e ON e.id=c.execution_id AND e.owner_command_id=c.id AND e.project_id=c.project_id AND e.status='completed'
      JOIN project_owner_execution_gate_sessions g ON g.execution_id=e.id AND g.session_id=e.session_id AND g.provider_admitted_at IS NOT NULL
      JOIN project_owner_execution_knowledge_reads r ON r.session_id=g.session_id AND r.execution_id=g.execution_id
        AND r.revalidation_id=g.revalidation_id AND r.read_at<=e.completed_at
      WHERE c.project_id=? AND c.id IN (?,?) AND (r.char_start IS NOT NULL OR r.char_end IS NOT NULL)`)
      .all(projectId, binding.executorCommandId, binding.reviewerCommandId) as Array<{
        id: string; sourceId: string; documentId: string | null; contentHash: string | null; start: number | null; end: number | null
      }>
    return rows.map(row => {
      const hash = row.contentHash && /^[a-f0-9]{64}$/.test(row.contentHash) ? row.contentHash : undefined
      const incomplete = !hash || !row.documentId || row.start == null || row.end == null || row.start < 0 || row.end <= row.start
      const missing = 'unknown:' + ownerExecutionHash([row.id])
      return { stepKey: item.stepKey, sourceId: row.sourceId, documentId: row.documentId || missing, contentHash: hash ?? missing, incomplete }
    })
  })
  if (!receipts.length) return new Map<string, SourceChange[]>()
  return knowledgeVersionChanges(receipts, steps, currentKnowledgeVersion(projectId))
}

/** 冻结回执、现行授权、索引以及原件必须同时一致。重扫之前也能识别同名换版。 */
export function currentKnowledgeVersion(projectId:string) {
  const handle = getStoreHandle()
  const allowed = new Map<string,Map<string,KnowledgeSource>>()
  try {
    for (const base of listProjectKnowledgeBases(projectId)) {
      if (base.enabled) allowed.set(base.id,new Map(listRetrievableSources(base.id).map(source => [source.id,source])))
    }
  } catch { allowed.clear() }
  return (receipt: Pick<KnowledgeReceipt,'sourceId'|'documentId'>) => {
    try {
      const doc = handle?.knowledge.getDocument(receipt.documentId)
      if (!doc || doc.sourceId !== receipt.sourceId) return undefined
      const source = allowed.get(doc.knowledgeBaseId)?.get(doc.sourceId)
      if (!source || checkIndexedFile(source,doc.relativePath,doc.contentHash)!=='available') return undefined
      return doc.contentHash
    } catch { return undefined }
  }
}
