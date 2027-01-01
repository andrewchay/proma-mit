import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { basename, join, relative } from 'node:path'
import { studioBoardMetrics, type StudioSourceRequest } from '@gravitas/shared'
import type { StudioAppsRequest, StudioDeadline, StudioDomain, StudioLibraryRequest, StudioPassage } from '@gravitas/shared'
import { assertCapability } from './entitlement-gate'
import { isDevUnlockEnabled } from './dev-unlock'
import { readCatalog } from './knowledge-catalog-service'
import { checkKnowledgeFiles, checkIndexedFile } from './knowledge-file-state'
import { openKnowledgeIndexStore } from './knowledge-index-service'
import { activeProjectFollowUps } from './project-owner-followups'
import { assertLocalActorEnabled } from './project-owner-plan-service'
import { createTask, getProject, getProjectDb, listTasks, listTaskStatuses } from './project-sqlite-store'
import { resolveStateGroup } from './task-status-logic'

function requireProject(id: string) {
  const project = typeof id === 'string' && id.trim() && getProject(id)
  if (!project || project.archivedAt) throw new Error('项目不存在或已归档')
}

export async function studioLibrary(request: StudioLibraryRequest): Promise<StudioPassage[]> {
  const { projectId } = request
  requireProject(projectId)
  const { knowledge } = await openKnowledgeIndexStore()
  // 索引打开可能等待初始化。之后从同一份最新目录确认项目、库和来源的对应关系。
  requireProject(projectId)
  const catalog = readCatalog()
  const { bindings, knowledgeBases, sources } = catalog
  const ids = new Set(bindings.filter(b => b.projectId === projectId).map(b => b.knowledgeBaseId))
  const bases = knowledgeBases.filter(k => k.enabled && ids.has(k.id))
  const allowed = sources.filter(s => s.type === 'vault' && s.enabled && bases.some(k => k.sourceIds.includes(s.id)))
  const checks = new Map(allowed.map(s => [s.id, checkKnowledgeFiles(s.locator)]))
  function location(doc: { knowledgeBaseId: string; sourceId: string; relativePath: string }) {
    const kb = bases.find(k => k.id === doc.knowledgeBaseId && k.sourceIds.includes(doc.sourceId))
    const source = allowed.find(s => s.id === doc.sourceId)
    if (!source || source.excludePatterns?.some(p => doc.relativePath.startsWith(p) || basename(doc.relativePath) === p)) return undefined
    if (source.scopePath) {
      const local = relative(join(source.locator, source.scopePath), join(source.locator, doc.relativePath))
      if (!local || local.startsWith('..') || checkKnowledgeFiles(join(source.locator, source.scopePath))?.(local) !== 'available') return undefined
    }
    if (kb && checks.get(doc.sourceId)?.(doc.relativePath) === 'available') return kb.name + ' / ' + doc.relativePath
    return undefined
  }
  // 导航只列索引元数据。点击后 read 仍需复验当前授权、原件和索引版本。
  if (request.kind === 'browse' || request.kind === 'catalog') {
    const rows: StudioPassage[] = []
    for (const source of allowed) {
      for (const doc of knowledge.listDocumentsBySource(source.id)) {
        const path = location(doc)
        if (path) rows.push({ documentId: doc.id, contentHash: doc.contentHash, chunkIndex: 0, location: path, text: '' })
        if (rows.length >= (request.kind === 'browse' ? 12 : 2000)) return rows
      }
    }
    return rows
  }
  if (request.kind === 'search') {
    const query = request.query.trim()
    if (!query || query.length > 200) throw new Error('请输入 1–200 个字符')
    if (!allowed.length) return []
    const result = knowledge.search(query, {
      allowedKnowledgeBaseIds: bases.map(k => k.id), sourceIds: allowed.map(s => s.id), limit: 32,
    })
    const verified = new Map<string,boolean>()
    return result.hits.flatMap(hit => {
      const path = location(hit)
      if (!path) return []
      const source = allowed.find(s => s.id === hit.sourceId)!
      if (!verified.has(hit.documentId)) verified.set(hit.documentId,
        checkIndexedFile(source,hit.relativePath,hit.contentHash)==='available')
      if (!verified.get(hit.documentId)) return []
      return [{ documentId: hit.documentId, contentHash: hit.contentHash, chunkIndex: hit.chunkIndex,
        location: path, text: hit.excerpt.slice(0, 320) }]
    }).slice(0, 12)
  }
  if (request.kind !== 'read') throw new Error('未知检索请求')
  const doc = knowledge.getDocument(request.documentId)
  const path = doc && location(doc)
  if (doc && path && request.contentHash === doc.contentHash) {
    const source = allowed.find(s => s.id === doc.sourceId)!
    const hash = createHash('sha256')
    try {
      for await (const part of createReadStream(join(source.locator, doc.relativePath), { encoding: 'utf8' })) hash.update(part)
    } catch { throw new Error('原件不可用，请检查来源') }
    requireProject(projectId)
    if (catalog.revision.revision !== readCatalog().revision.revision || !location(doc)
        || hash.digest('hex') !== doc.contentHash || knowledge.getDocument(request.documentId)?.contentHash !== doc.contentHash) {
      throw new Error('来源或原件已变化，请检查关联并重新索引')
    }
    const chunk = knowledge.listChunks(request.documentId).find(c => c.chunkIndex === request.chunkIndex)
    if (chunk) return [{ documentId: request.documentId, contentHash: doc.contentHash, chunkIndex: chunk.chunkIndex,
      location: path + ' · 字符 ' + chunk.charStart + '–' + chunk.charEnd, text: chunk.content }]
  }
  throw new Error('来源不可用、范围或索引版本已变化，请重新检索')
}

export async function readStudioSource(request: StudioSourceRequest, allowKnowledge: () => boolean) {
  const { projectId } = request
  requireProject(projectId)
  if (request.kind === 'board') {
    const { text } = studioBoardMetrics(listTasks(projectId), listTaskStatuses(projectId))
    if (text !== request.expected) throw new Error('看板已变化，请刷新项目并重新引用')
    return { text, source: '项目进度看板 · 汇总数字', version: createHash('sha256').update(text).digest('hex') }
  }
  if (request.kind !== 'passage' || !allowKnowledge()) throw new Error('项目资料不可用')
  const [passage] = await studioLibrary({ ...request, kind:'read' })
  if (!passage || !allowKnowledge()) throw new Error('未能核对资料授权')
  return { text:passage.text, source:passage.location, version:passage.contentHash }
}

export function studioAgenda(projectId: string): StudioDeadline[] {
  requireProject(projectId)
  const statuses = listTaskStatuses(projectId)
  const deadlines: StudioDeadline[] = []
  for (const task of listTasks(projectId, { includeSubTasks: true })) {
    const group = resolveStateGroup(task.status, statuses)
    if (group === 'completed' || group === 'cancelled' || !task.dueDate) continue
    deadlines.push({ kind: 'task', id: task.id, title: task.title, dueAt: task.dueDate,
      label: '任务截止 · ' + (statuses.find(s => s.id === task.status)?.name ?? task.status) })
  }
  for (const job of activeProjectFollowUps(projectId)) {
    const trigger = job.filePath ? '等待文件' : job.waitsForExecution ? '等待执行结果' : '定时检查'
    deadlines.push({ kind: 'owner', id: job.id, title: job.check, dueAt: job.dueAt,
      label: 'Owner · ' + (job.state === 'queued' ? '待核对' : trigger) })
  }
  return deadlines.sort((a, b) => a.dueAt - b.dueAt)
}

const gates: Record<StudioDomain, string | null> = {
  'new-media': null, 'paid-media': 'marketing', influencer: 'marketing', research: 'research', 'outbound-sourcing': 'outbound-sourcing',
}

// 固定仅保存导航偏好，不开通订阅、不启用工具。每次打开都重新检查。
export function studioApps(request: StudioAppsRequest, visible: (module: string) => boolean): StudioDomain[] {
  const { projectId } = request
  requireProject(projectId)
  const db = getProjectDb()
  const available = (id: StudioDomain) => Object.hasOwn(gates, id) && (!gates[id] || visible(gates[id]))
  if (request.kind === 'pin' || request.kind === 'open' || request.kind === 'note') {
    const { domain } = request
    if (typeof domain !== 'string' || !available(domain)) throw new Error('当前版本未开放此应用')
    if (request.kind === 'note') {
      assertLocalActorEnabled()
      const { text, dueDate } = request
      if (typeof text !== 'string' || !text.trim() || text.length > 2000
          || (dueDate !== undefined && (!Number.isSafeInteger(dueDate) || !Number.isFinite(new Date(dueDate).getTime())))) {
        throw new Error('请检查待办内容和截止日期')
      }
      const names = { 'new-media': '新媒体运营', 'paid-media': '广告投放', influencer: '达人', research: '研究', 'outbound-sourcing': '出海 Sourcing' }
      createTask(projectId, { title: '【' + names[domain] + '】' + text.trim().split('\n')[0]!.slice(0, 80),
        description: text.trim(), dueDate, assignee: { userId: 'local-user', displayName: '本机用户' } })
    } else if (request.kind === 'pin') {
      assertLocalActorEnabled()
      if (typeof request.pinned !== 'boolean') throw new Error('固定选项无效')
      db.prepare(request.pinned ? 'INSERT OR IGNORE INTO project_app_pins(project_id,domain) VALUES (?,?)'
        : 'DELETE FROM project_app_pins WHERE project_id=? AND domain=?').run(projectId, domain)
    } else {
      assertCapability(domain, '打开领域应用')
      const settings = (require('./settings-service') as typeof import('./settings-service')).getSettings()
      const enabled: string[] = [...(settings.marketingCapabilities ?? []), ...(settings.domainCapabilities ?? [])]
      if (!isDevUnlockEnabled() && !enabled.includes(domain)) throw new Error('请先在应用与能力中启用该领域包')
    }
  } else if (request.kind !== 'list') throw new Error('未知应用操作')
  const rows = db.prepare('SELECT domain FROM project_app_pins WHERE project_id=? ORDER BY domain').all(projectId) as { domain: StudioDomain }[]
  return rows.map(r => r.domain).filter(available)
}
