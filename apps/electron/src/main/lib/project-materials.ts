import { randomUUID } from 'node:crypto'
import { constants, existsSync, type Stats } from 'node:fs'
import * as native from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { StudioMaterial, StudioMaterialsRequest, StudioMaterialsResult } from '@gravitas/shared'
import { isProjectConversation } from '../../types/project-archive'
import { getConfigDir } from './config-paths'
import { getProject } from './project-sqlite-store'
import { listProjectWorkspaceBindings } from './project-workspace-bindings'
import { listAgentSessions } from './agent-session-manager'
import { getAgentWorkspace, getWorkspaceAttachedFiles, getWorkspaceAttachedDirectories } from './agent-workspace-manager'
import { listConfirmedSessionWrites } from './agent-runtime/file-mutation-journal'
import { readIgnorePrefixes } from './project-file-changes'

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
  root: string; file?: string; binding: number; managed: boolean; writers?: string[]
}
type Target = { source: Source; owner?: Source; path: string; version: string }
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
    function attachments(files: string[] = [], dirs: string[] = [], sessionId?: string, archived?: boolean) {
      const meta = { ...common, sessionId, archived, managed: false, kind: 'attachment' as const }
      for (const file of files.filter(external)) roots.push({ ...meta, root: dirname(file), file })
      for (const root of dirs.filter(external)) roots.push({ ...meta, root })
    }
    for (const session of sessions) {
      if (!isProjectConversation(session, { projectId, workspaceId }) || !safeName(session.id) ||
          !/^[a-f0-9-]{36}$/i.test(session.id)) continue
      roots.push({ ...common, sessionId: session.id, archived: !!session.archived,
        kind: 'session', root: join(base, session.id), managed: true,
        writers: [session.id, ...sessions.filter(child => child.parentSessionId === session.id && child.sourceDelegationId
          && child.workspaceId === workspaceId && child.projectId === projectId && (!child.collaborationRunId || child.collaborationProjectId === projectId)
          && !child.ownerReadOnly && !child.ownerHandoff && !child.sourceAutomationId).map(child => child.id)] })
      attachments(session.attachedFiles, session.attachedDirectories, session.id, !!session.archived)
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

async function list(projectId: string, local: boolean): Promise<StudioMaterialsResult> {
  const scope = sources(projectId)
  const sessions = new Map(scope.flatMap(s => (s.writers ?? []).map(id => [id, undefined] as const)))
  const notices = new Set<string>()
  const writes = await listConfirmedSessionWrites(sessions).catch(() => {
    notices.add('写入记录暂不可用，仍可浏览会话目录和本地目录。')
    return new Map<string, string[]>()
  })
  const targets = new Map<string, Target>()
  const files = new Map<string, StudioMaterial>()
  let visited = 0
  for (const source of scope) {
    if (local && source.kind !== 'local') continue
    if (visited >= limit) break
    try {
      const root = await realRoot(source)
      const ignored = await readIgnorePrefixes(root)
      const { kind, workspace, workspaceId, sessionId, archived } = source
      const written = new Map<string, Source>()
      if (kind === 'local' || kind === 'session') {
        for (const owner of kind === 'session' ? [source] : scope.filter(s => s.workspaceId === workspaceId && s.kind === 'session')) {
          for (const path of (owner.writers ?? []).flatMap(id => writes.get(id) ?? [])) {
            if (isAbsolute(path) && inside(source.root, path)) {
              const full = join(root, relative(source.root, path))
              if (!written.has(full)) written.set(full, owner)
            }
          }
        }
      }
      async function add(path: string) {
        if (!permitted(root, path, ignored)) return
        const info = await fs.lstat(path)
        if (!info.isFile() || info.nlink !== 1 || await fs.realpath(path) !== path) return
        const owner = written.get(path)
        const existing = files.get(path)
        if (existing && (!owner || existing.confirmedWrite)) return
        const id = randomUUID()
        const row: StudioMaterial = {
          id, workspace, workspaceId, location: relative(root, path).split(sep).join('/'),
          kind: owner ? 'session' : kind === 'session' && /^clipboard-\d{8}-\d{6}\./.test(basename(path)) ? 'attachment' : kind,
          sessionId: owner?.sessionId ?? sessionId, archived: owner?.archived ?? archived,
          inLocalDirectory: kind === 'local', confirmedWrite: !!owner, bytes: info.size, modified: info.mtimeMs,
        }
        files.set(path, row)
        targets.set(id, { source, owner, path, version: stamp(info) })
      }
      async function visit(dir: string, depth: number) {
        if (depth > 24) { notices.add('部分目录层级过深，未展开。'); return }
        if (await fs.realpath(dir) !== dir) throw Error(expired)
        for await (const item of await fs.opendir(dir)) {
          if (++visited > limit) return
          const path = join(dir, item.name)
          if (!permitted(root, path, ignored) || item.isSymbolicLink()) continue
          if (item.isDirectory()) await visit(path, depth + 1)
          else if (item.isFile()) await add(path).catch(() => notices.add('部分文件已移动或不可用。'))
        }
      }
      if (source.file) await add(join(root, basename(source.file)))
      else if (kind === 'local' && !local) {
        for (const path of written.keys()) {
          if (++visited > limit) break
          await add(path).catch(() => notices.add('部分历史写入文件已移动或不可用。'))
        }
      } else await visit(root, 0)
    } catch (error) {
      if (!source.managed || (error as NodeJS.ErrnoException).code !== 'ENOENT') notices.add('部分来源不可用，已跳过。')
    }
  }
  if (visited >= limit) notices.add('已达到本次目录扫描上限，部分文件未列出。')
  if (JSON.stringify(scope) !== JSON.stringify(sources(projectId))) throw Error(expired)
  const key = JSON.stringify([projectId,local])
  listings.delete(key)
  if (listings.size >= 4) listings.delete(listings.keys().next().value!)
  listings.set(key, targets)
  return { rows: [...files.values()].sort((a,b) => b.modified - a.modified || a.location.localeCompare(b.location)), notices: [...notices] }
}

export async function studioMaterials(request: StudioMaterialsRequest, reveal: (path: string) => void): Promise<StudioMaterialsResult> {
  const { projectId, kind } = request
  if (kind === 'list') return list(projectId, request.local === true)
  if (kind !== 'preview' && kind !== 'reveal') throw Error('未知资料操作')
  const target = listings.get(JSON.stringify([projectId,false]))?.get(request.id)
    ?? listings.get(JSON.stringify([projectId,true]))?.get(request.id)
  if (!target) throw Error(expired)
  const { source, owner, path, version } = target
  const recheck = async () => {
    const root = await realRoot(source)
    if (!permitted(root, path, await readIgnorePrefixes(root)) || await fs.realpath(path) !== path) throw Error(expired)
    const info = await fs.lstat(path)
    const allowed = new Set(sources(projectId).map(s => JSON.stringify(s)))
    if (!info.isFile() || info.nlink !== 1 || stamp(info) !== version ||
        !allowed.has(JSON.stringify(source)) || (owner && !allowed.has(JSON.stringify(owner)))) throw Error(expired)
  }
  try {
    await recheck()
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
      await recheck()
      if (buffer.subarray(0,bytesRead).includes(0)) return { ...result, notices: ['非纯文本，请在文件夹中查看原件。'] }
      if (after.size > bytesRead) result.notices.push('仅预览前 128 KB。')
      return { ...result, preview: buffer.toString('utf8',0,bytesRead) }
    } finally { await file.close() }
  } catch { throw Error(expired) }
}
