import { createHash, randomUUID } from 'node:crypto'
import { constants, existsSync, type Stats } from 'node:fs'
import * as native from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { StudioMaterial, StudioMaterialSource, StudioMaterialsRequest, StudioMaterialsResult, StudioProjectObservation } from '@gravitas/shared'
import { isProjectConversation } from '../../types/project-archive'
import { getConfigDir } from './config-paths'
import { getProject, listAgentExecutionsByProject, listTaskBlockers, listTasks, listTaskStatuses } from './project-sqlite-store'
import { listProjectWorkspaceBindings } from './project-workspace-bindings'
import { listAgentSessions } from './agent-session-manager'
import { getAgentWorkspace, getWorkspaceAttachedFiles, getWorkspaceAttachedDirectories } from './agent-workspace-manager'
import { listConfirmedSessionWriteReceipts } from './agent-runtime/file-mutation-journal'
import { readIgnorePrefixes } from './project-file-changes'
import { listGoals } from './goal-service'
import { projectHistoryCandidates } from './project-history-candidates'
import { historyWorkObservationInput, historyWorkObservationInputs, historyWorkSessions, recordHistoryVerification, registeredHistorySessions } from './project-history-work'
import { getProjectOwnerGoalDraft } from './project-owner-goal-service'
import { countObservedTasks, observeProjectGoal, observeWork, observeWorkContinuity } from './project-work-observation'
import type { AgentExecution, TaskStateGroup } from './project-types'

const fs: typeof native = process.versions.electron ? require('original-fs').promises : native
const excluded = new Set(['node_modules', 'dist', 'build', '__pycache__', 'venv', 'coverage'])
const limit = 20000
const text = /\.(md|mdx|txt|csv|tsv|json|jsonl|html?|xml|sql|ya?ml|tex|log|py|[cm]?[jt]sx?|css|toml|sh|r)$/i
const expired = '文件或项目授权已变化，请刷新项目资料'
const safeName = (s: string) => !!s && !s.startsWith('.') && !/[\\/\x00-\x1f]/.test(s) &&
  !excluded.has(s) && !/\.(asar|pem|p12|pfx|key|keystore)$/i.test(s) && !/^id_(rsa|ed25519)$/i.test(s)
const inside = (root: string, path: string) => {
  const rel = relative(root, path)
  return !!rel && rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel)
}
const stamp = (s: Stats) => [s.dev, s.ino, s.size, s.mtimeMs, s.ctimeMs].join(':')
type Source = Pick<StudioMaterial, 'workspaceId' | 'workspace' | 'sessionId' | 'archived' | 'kind'> & {
  root: string; file?: string; binding: number; managed: boolean; writers?: string[]; sessionTitle?: string
}
type Target = { source: Source; owners: Source[]; path: string; version: string }
// 只保留本次列表的临时定位信息；句柄不是授权，每次操作都重新核对。
const listings = new Map<string, Map<string, Target>>()

function sources(projectId: string) {
  const project = typeof projectId === 'string' && getProject(projectId)
  if (!project || project.archivedAt) throw Error('项目不可用')
  const sessions = listAgentSessions()
  const roots: Source[] = []
  for (const binding of listProjectWorkspaceBindings(projectId)) {
    const { workspaceId } = binding
    const w = getAgentWorkspace(workspaceId)
    if (!w || !safeName(w.slug)) continue
    const base = join(getConfigDir(), 'agent-workspaces', w.slug)
    const common = { workspaceId, workspace: w.name, binding: binding.createdAt }
    const external = (path: string) => typeof path === 'string' && isAbsolute(path) &&
      !inside(getConfigDir(), path) && resolve(path) !== resolve(getConfigDir())
    function attachments(files: string[] = [], dirs: string[] = [], session?: Source) {
      const { sessionId, archived, sessionTitle } = session ?? {}
      const meta = { ...common, sessionId, archived, sessionTitle, managed: false, kind: 'attachment' as const }
      for (const file of files.filter(external)) roots.push({ ...meta, root: dirname(file), file })
      for (const root of dirs.filter(external)) roots.push({ ...meta, root })
    }
    for (const session of sessions) {
      if (!isProjectConversation(session, { projectId, workspaceId }) || !safeName(session.id) ||
          !/^[a-f0-9-]{36}$/i.test(session.id)) continue
      const source: Source = { ...common, sessionId: session.id, archived: !!session.archived, sessionTitle: session.title,
        kind: 'session', root: join(base, session.id), managed: true,
        writers: [session.id, ...sessions.filter(child => child.parentSessionId === session.id && child.sourceDelegationId
          && child.workspaceId === workspaceId && child.projectId === projectId && (!child.collaborationRunId || child.collaborationProjectId === projectId)
          && !child.ownerReadOnly && !child.ownerHandoff && !child.sourceAutomationId).map(child => child.id)] }
      roots.push(source)
      attachments(session.attachedFiles, session.attachedDirectories, source)
    }
    roots.push({ ...common, kind: 'shared', root: join(base, 'workspace-files'), managed: true })
    if (existsSync(join(base, 'config.json'))) attachments(getWorkspaceAttachedFiles(w.slug), getWorkspaceAttachedDirectories(w.slug))
    if (w.rootPath && external(w.rootPath)) roots.push({ ...common, kind: 'local', root: w.rootPath, managed: false })
  }
  return roots
}

async function realRoot(source: Source) {
  const root = resolve(source.root)
  if (dirname(root) === root || !(await fs.lstat(root)).isDirectory()) throw Error(expired)
  const real = await fs.realpath(root)
  const config = await fs.realpath(getConfigDir())
  if (source.managed) {
    if (real !== join(config, relative(getConfigDir(), root))) throw Error(expired)
  } else if (real === config || inside(config, real) || (!source.file && inside(real, config))) throw Error(expired)
  return real
}

function permitted(root: string, path: string, ignored: string[]) {
  if (!inside(root, path)) return false
  const parts = relative(root, path).split(sep)
  const name = parts.join('/')
  return parts.every(safeName) && !ignored.some(p => p === name || name.startsWith(p + '/'))
}

function mergeRelations(relations: StudioMaterialSource[]) {
  const bySession = new Map<string, StudioMaterialSource>()
  for (const relation of relations) {
    const prior = bySession.get(relation.sessionId)
    if (!prior) {
      bySession.set(relation.sessionId, { ...relation })
      continue
    }
    prior.attached ||= relation.attached
    prior.inSessionDirectory ||= relation.inSessionDirectory
    const versions = new Map(prior.versions.map(entry => [entry.digest, entry]))
    for (const entry of relation.versions) {
      if ((versions.get(entry.digest)?.recordedAt ?? -Infinity) < entry.recordedAt) versions.set(entry.digest, entry)
    }
    prior.versions = [...versions.values()]
  }
  return [...bySession.values()]
}

type WorkMaterials = Extract<StudioMaterialsRequest, { kind: 'work' | 'observe-work' | 'observe-project' }>

async function list(projectId: string, local: boolean, historyWorkspaceId?: string, workRequest?: WorkMaterials): Promise<StudioMaterialsResult> {
  const scope = sources(projectId)
  const projectOverview = workRequest?.kind === 'observe-project'
  if (historyWorkspaceId !== undefined && !scope.some(source => source.workspaceId === historyWorkspaceId)) {
    throw Error('项目与工作空间绑定已变化')
  }
  const writerSessions = new Map(scope.flatMap(s => (s.writers ?? []).map(id => [id, s] as const)))
  const tasks = new Map(listTasks(projectId, { includeSubTasks: true }).map(task => [task.id, task]))
  const tasksBySession = new Map<string, Map<string, { id: string; title: string }>>()
  const taskExecutions = new Map<string, AgentExecution>()
  for (const execution of listAgentExecutionsByProject(projectId)) {
    const source = writerSessions.get(execution.sessionId)
    const task = execution.entityType === 'task' ? tasks.get(execution.entityId) : undefined
    if (projectOverview && task) {
      const existing = taskExecutions.get(task.id)
      if (!existing || ((execution.status === 'running' || execution.status === 'queued')
        && existing.status !== 'running' && existing.status !== 'queued')) taskExecutions.set(task.id,execution)
    }
    if (!source?.sessionId || !task || (task.workspaceId && task.workspaceId !== source.workspaceId)) continue
    const links = tasksBySession.get(source.sessionId) ?? new Map()
    links.set(task.id, { id: task.id, title: task.title })
    tasksBySession.set(source.sessionId, links)
  }
  const relation = (origin: Source, versions: StudioMaterialSource['versions'] = []): StudioMaterialSource => ({
    sessionId: origin.sessionId!, workspaceId: origin.workspaceId, sessionTitle: origin.sessionTitle || '历史会话',
    archived: !!origin.archived, attached: origin.kind === 'attachment',
    inSessionDirectory: origin.kind === 'session' && !versions.length, versions,
    tasks: [...(tasksBySession.get(origin.sessionId!)?.values() ?? [])],
  })
  const notices = new Set<string>()
  let incompleteScan = false
  const receipts = await listConfirmedSessionWriteReceipts(new Map([...writerSessions.keys()].map(id => [id, undefined]))).catch(() => {
    incompleteScan = true
    notices.add('写入记录暂不可用，仍可浏览会话目录和本地目录。')
    return []
  })
  const writesByWorkspace = new Map<string, typeof receipts>()
  const writesByOwner = new Map<Source, typeof receipts>()
  for (const receipt of receipts) {
    const owner = writerSessions.get(receipt.sessionId)!
    const { workspaceId } = owner
    const writes = writesByWorkspace.get(workspaceId) ?? []
    writes.push(receipt)
    writesByWorkspace.set(workspaceId, writes)
    const ownWrites = writesByOwner.get(owner) ?? []
    ownWrites.push(receipt)
    writesByOwner.set(owner, ownWrites)
  }
  const targets = new Map<string, Target>()
  const files = new Map<string, StudioMaterial>()
  let visited = 0
  for (const source of scope) {
    if (local && source.kind !== 'local') continue
    if (visited >= limit) break
    try {
      const root = await realRoot(source)
      const ignored = await readIgnorePrefixes(root)
      const { kind, workspace, workspaceId, sessionId } = source
      const written = new Map<string, Map<Source, Map<string, StudioMaterialSource['versions'][number]>>>()
      const relevantWrites = kind === 'local' ? writesByWorkspace.get(workspaceId) : writesByOwner.get(source)
      for (const { sessionId: writer, path, digest, recordedAt } of relevantWrites ?? []) {
        const owner = writerSessions.get(writer)!
        if (!isAbsolute(path) || !inside(source.root, path)) continue
        const full = join(root, relative(source.root, path))
        const owners = written.get(full) ?? new Map()
        const versions = owners.get(owner) ?? new Map()
        if ((versions.get(digest)?.recordedAt ?? -Infinity) < recordedAt) versions.set(digest, { digest, recordedAt })
        owners.set(owner, versions)
        written.set(full, owners)
      }
      async function add(path: string) {
        if (!permitted(root, path, ignored)) return
        const info = await fs.lstat(path)
        if (!info.isFile() || info.nlink !== 1 || await fs.realpath(path) !== path) return
        const writes = written.get(path)
        const existing = files.get(path)
        const attachment = kind === 'session' && /^clipboard-\d{8}-\d{6}\./.test(basename(path))
        const origins = [...(sessionId ? [relation(attachment ? { ...source, kind: 'attachment' } : source)] : []),
          ...[...(writes ?? [])].map(([owner, versions]) => relation(owner, [...versions.values()]))]
        const relations = mergeRelations([...(existing?.sources ?? []), ...origins])
        const unique = relations.length === 1 ? relations[0] : undefined
        const association = { sessionId: unique?.sessionId, archived: unique?.archived, sources: relations }
        if (existing && (!writes || existing.confirmedWrite)) {
          Object.assign(existing, association)
          return
        }
        const id = randomUUID()
        const row: StudioMaterial = {
          id, workspace, workspaceId, location: relative(root, path).split(sep).join('/'),
          kind: writes ? 'session' : attachment ? 'attachment' : kind,
          ...association, inLocalDirectory: kind === 'local', confirmedWrite: !!writes, bytes: info.size, modified: info.mtimeMs,
        }
        files.set(path, row)
        if (existing) targets.delete(existing.id)
        targets.set(id, { source, owners: [...(writes?.keys() ?? [])], path, version: stamp(info) })
      }
      async function visit(dir: string, depth: number) {
        if (depth > 24) { incompleteScan = true; notices.add('部分目录层级过深，未展开。'); return }
        if (await fs.realpath(dir) !== dir) throw Error(expired)
        for await (const item of await fs.opendir(dir)) {
          if (++visited > limit) return
          const path = join(dir, item.name)
          if (!permitted(root, path, ignored) || item.isSymbolicLink()) continue
          if (item.isDirectory()) await visit(path, depth + 1)
          else if (item.isFile()) await add(path).catch(() => {
            if (projectOverview) incompleteScan = true
            notices.add('部分文件已移动或不可用。')
          })
        }
      }
      if (source.file) await add(join(root, basename(source.file)))
      else if (kind === 'local' && !local) {
        for (const path of written.keys()) {
          if (++visited > limit) break
          await add(path).catch(() => {
            if (projectOverview) incompleteScan = true
            notices.add('部分历史写入文件已移动或不可用。')
          })
        }
      } else await visit(root, 0)
    } catch (error) {
      if (!source.managed || (error as NodeJS.ErrnoException).code !== 'ENOENT') {
        incompleteScan = true
        notices.add('部分来源不可用，已跳过。')
      }
    }
  }
  if (visited >= limit) {
    incompleteScan = true
    notices.add('已达到本次目录扫描上限，部分文件未列出。')
  }
  if (JSON.stringify(scope) !== JSON.stringify(sources(projectId))) throw Error(expired)
  if (historyWorkspaceId !== undefined) {
    const scopeIds = new Set(scope.filter(source => source.kind === 'session' && source.workspaceId === historyWorkspaceId).map(source => source.sessionId))
    const historyScope = { projectId, workspaceId: historyWorkspaceId }
    const eligible = listAgentSessions().filter(session => scopeIds.has(session.id) && isProjectConversation(session, historyScope))
    const history = projectHistoryCandidates(historyScope, eligible, listGoals(), tasksBySession, files.values(), incompleteScan)
    const registered = registeredHistorySessions(historyScope)
    const linkedCount = history.sessions.filter(row => registered.linked.has(row.sessionId)).length
    const rejectedCount = history.sessions.filter(row => registered.rejected.has(row.sessionId)).length
    return {
      rows: [], notices: [...notices],
      history: { sessions: history.sessions.filter(row => !registered.linked.has(row.sessionId) && !registered.rejected.has(row.sessionId)),
        registeredCount: history.registeredCount + linkedCount, rejectedCount },
    }
  }
  const key = JSON.stringify([projectId,local])
  if (workRequest?.kind !== 'observe-work' && !projectOverview) {
    listings.delete(key)
    if (listings.size >= 4) listings.delete(listings.keys().next().value!)
    listings.set(key, targets)
  }
  const rows = [...files.values()].sort((a,b) => b.modified - a.modified || a.location.localeCompare(b.location))
  if (workRequest) {
    const groups = new Map(listTaskStatuses(projectId).map(status => [status.id,status.stateGroup]))
    const observedAt = Date.now()
    const materialRows = (workspaceId: string, workId: string, ids: Set<string>) => rows.flatMap(row => {
      const sources = row.sources?.filter(source => source.workspaceId === workspaceId && ids.has(source.sessionId))
      if (!sources?.length) return []
      const target = targets.get(row.id)
      const resume = target && {
        key: createHash('sha256').update(JSON.stringify([projectId, workspaceId, workId, target.path])).digest('hex'),
        version: createHash('sha256').update(target.version).digest('hex'),
      }
      return [{ ...row, sources, resume }]
    })
    const taskStates = (workspaceId: string, work: ReturnType<typeof historyWorkObservationInput>['work'], ids: Set<string>) => {
      const relatedTaskIds = new Set([...ids].flatMap(id => [...(tasksBySession.get(id)?.keys() ?? [])]))
      for (const task of work.tasks) relatedTaskIds.add(task.id)
      return new Map([...relatedTaskIds].map(id => {
        const task = tasks.get(id)
        return [id, task && (!task.workspaceId || task.workspaceId === workspaceId) ? groups.get(task.status) : undefined]
      }))
    }
    if (workRequest.kind === 'observe-project') {
      const workspaces = listProjectWorkspaceBindings(projectId)
      const works: StudioProjectObservation['works'] = []
      const projectTasks = new Map<string, TaskStateGroup | undefined>()
      const blockers = new Set(listTaskBlockers(projectId).map(blocker => blocker.taskId))
      let uncheckedWorkspaceCount = 0
      for (const { workspaceId } of workspaces) {
        let inputs: ReturnType<typeof historyWorkObservationInputs>
        try { inputs = historyWorkObservationInputs({ projectId, workspaceId }) }
        catch {
          uncheckedWorkspaceCount++
          notices.add('部分执行环境的工作记录暂不可用。')
          continue
        }
        for (const { work, evidence } of inputs) {
          const ids = new Set(work.sources.filter(row => row.available).map(row => row.sessionId))
          const workTasks = taskStates(workspaceId,work,ids)
          if (work.status !== 'archived') {
            for (const [id,state] of workTasks) if (state !== undefined || !projectTasks.has(id)) projectTasks.set(id,state)
          }
          const source = work.sources.find(row=>row.available && !row.archived) ?? work.sources.find(row=>row.available)
          const materials = materialRows(workspaceId,work.id,ids)
          const observation = observeWork(work,materials,[...workTasks.values()],evidence,observedAt)
          works.push({ id:work.id, title:work.title,
            source:source && { projectId,workspaceId,workId:work.id,sessionId:source.sessionId,archived:source.archived },
            observation,
            continuity:observeWorkContinuity(work,materials,observation,workTasks,tasks,blockers,taskExecutions),
          })
        }
      }
      const draft = getProjectOwnerGoalDraft(projectId)
      const goal = draft && observeProjectGoal({
        id:'project-goal:' + projectId, revision:draft.revision, available:true,
        title:'项目目标', objective:draft.goal.objective, criteria:draft.goal.acceptanceCriteria,
      },works)
      const bindings = workspaces.map(({ workspaceId, createdAt }) => [workspaceId,createdAt] as const)
        .sort(([first],[second]) => first.localeCompare(second))
      return { rows:[], notices:[...notices], projectObservation:{
        observedAt, workspaceScopeKey:createHash('sha256').update(JSON.stringify(bindings)).digest('hex'),
        checkedWorkspaceCount:workspaces.length-uncheckedWorkspaceCount, uncheckedWorkspaceCount,
        incomplete:incompleteScan || uncheckedWorkspaceCount > 0, notices:[...notices],
        taskCounts:countObservedTasks([...projectTasks.values()]), goal:goal ?? undefined, works,
      } }
    }
    const { workspaceId, workId } = workRequest
    const verification = workRequest.kind === 'work' ? workRequest.verification : undefined
    const ids = historyWorkSessions(workRequest,workId)
    const workRows = materialRows(workspaceId,workId,ids)
    if (verification !== undefined) {
      const material = workRows.find(row => row.resume?.key === verification?.artifact?.key
        && row.resume?.version === verification?.artifact?.version)
      const target = material?.resume && targets.get(material.id)
      if (!target) throw Error('核验依据不可访问或已换版，请重新查看资料')
      await recheckTarget(projectId,target)
      const sourceIds = historyWorkSessions(workRequest,workId)
      if (!material?.sources.some(source => sourceIds.has(source.sessionId))) throw Error('资料已离开该工作')
      recordHistoryVerification(workRequest,workId,verification)
    }
    const { work, evidence } = historyWorkObservationInput(workRequest,workId)
    // 显式关联和执行证据可能指向同一任务。只统计一次，撤权或缺失则保留未知。
    return { rows:workRequest.kind === 'observe-work' ? [] : workRows, notices:[...notices],
      observation:observeWork(work,workRows,[...taskStates(workspaceId,work,ids).values()],evidence,observedAt) }
  }
  return { rows, notices: [...notices] }
}

async function recheckTarget(projectId: string, target: Target) {
  const { source, owners, path, version } = target
  const root = await realRoot(source)
  if (!permitted(root, path, await readIgnorePrefixes(root)) || await fs.realpath(path) !== path) throw Error(expired)
  const info = await fs.lstat(path)
  const allowed = new Set(sources(projectId).map(s => JSON.stringify(s)))
  if (!info.isFile() || info.nlink !== 1 || stamp(info) !== version ||
      !allowed.has(JSON.stringify(source)) || owners.some(owner => !allowed.has(JSON.stringify(owner)))) throw Error(expired)
}

export async function studioMaterials(request: StudioMaterialsRequest, reveal: (path: string) => void): Promise<StudioMaterialsResult> {
  const { projectId, kind } = request
  if (kind === 'list') return list(projectId, request.local === true)
  if (kind === 'history') {
    if (typeof request.workspaceId !== 'string' || !request.workspaceId) throw Error('请先选择执行环境')
    return list(projectId, false, request.workspaceId)
  }
  if (kind === 'observe-project') return list(projectId,false,undefined,request)
  if (kind === 'work' || kind === 'observe-work') {
    historyWorkSessions(request, request.workId)
    return list(projectId, false, undefined, request)
  }
  if (kind !== 'preview' && kind !== 'reveal') throw Error('未知资料操作')
  const target = listings.get(JSON.stringify([projectId,false]))?.get(request.id)
    ?? listings.get(JSON.stringify([projectId,true]))?.get(request.id)
  if (!target) throw Error(expired)
  const { path, version } = target
  try {
    await recheckTarget(projectId,target)
    const result: StudioMaterialsResult = { rows: [], notices: [] }
    if (kind === 'reveal') { reveal(path); return result }
    if (!text.test(extname(path))) return { ...result, notices: ['此格式请在文件夹中查看原件。'] }
    const file = await fs.open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    try {
      if (stamp(await file.stat()) !== version) throw Error(expired)
      const buffer = Buffer.alloc(128 * 1024)
      const { bytesRead } = await file.read(buffer, 0, buffer.length, 0)
      const after = await file.stat()
      if (stamp(after) !== version) throw Error(expired)
      await recheckTarget(projectId,target)
      if (buffer.subarray(0,bytesRead).includes(0)) return { ...result, notices: ['非纯文本，请在文件夹中查看原件。'] }
      if (after.size > bytesRead) result.notices.push('仅预览前 128 KB。')
      return { ...result, preview: buffer.toString('utf8',0,bytesRead) }
    } finally { await file.close() }
  } catch { throw Error(expired) }
}
