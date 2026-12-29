import { bindMcpSnapshot, mcpKey, revokeCapability } from './capability-lease'
/**
 * Agent 工作区管理器
 *
 * 负责 Agent 工作区的 CRUD 操作。
 * - 工作区索引：~/.gravitas/agent-workspaces.json（轻量元数据）
 * - 工作区目录：~/.gravitas/agent-workspaces/{slug}/（Agent 的 cwd）
 */

import { readFileSync, writeFileSync, existsSync, readdirSync, cpSync, rmSync, mkdirSync, statSync, renameSync, openSync, readSync, closeSync, realpathSync } from 'node:fs'
import { assertComponent, checkSkillOrigin, installSkillFiles } from './skill-files'
import { recoverResource } from './resource-install'
import { resolveDevelopmentWorktree } from './agent-development-worktree'
import { writeJsonFileAtomic, readJsonFileSafe } from './safe-file'
import { safeParseJSON } from './safe-json'
import { createHash, randomUUID } from 'node:crypto'
import { join, resolve, relative, isAbsolute, dirname, basename } from 'node:path'
import {
  getConfigDir,
  getAgentWorkspacesIndexPath,
  getAgentWorkspacePath,
  getAgentSessionWorkspacePath,
  getWorkspaceMcpPath,
  getWorkspaceSkillsDir,
  getInactiveSkillsDir,
  getDefaultSkillsDir,
  parseSkillVersion,
} from './config-paths'
import { getMcpClientSecret, setMcpClientSecret, removeMcpClientSecret } from './agent-runtime/mcp-client-secret-store'
import type { AgentWorkspace, WorkspaceMcpConfig, SkillMeta, SkillImportSource, OtherWorkspaceSkillsGroup, WorkspaceCapabilities, SkillFileNode, SkillFileContent } from '@gravitas/shared'

import { appendConfigAudit, redactSensitive } from './config-audit-service'
import { autoSnapshotBeforeUpdate, createWorkspaceSnapshot } from './workspace-config-version-service'

interface AgentWorkspacesIndex {
  version: number
  workspaces: AgentWorkspace[]
}

const INDEX_VERSION = 2

/** 新工作区只启用运行与发现所需的核心 Skills；其余内置项留在集市按需安装。 */
export const DEFAULT_WORKSPACE_SKILL_SLUGS = new Set([
  'find-skills',
  'proma-coach',
  'skill-creator',
])

/** 读取工作区索引文件，自动执行版本迁移 */
function readIndex(): AgentWorkspacesIndex {
  const indexPath = getAgentWorkspacesIndexPath()
  const data = readJsonFileSafe<AgentWorkspacesIndex>(indexPath)

  if (data) {
    // 版本迁移
    if ((data.version ?? 1) < INDEX_VERSION) {
      migrateIndex(data)
    }
    return data
  }

  return { version: INDEX_VERSION, workspaces: [] }
}

function migrateIndex(index: AgentWorkspacesIndex): void {
  const oldVersion = index.version ?? 1

  // v1 → v2: 为所有工作区默认启用 skill-creator
  if (oldVersion < 2) {
    activateSkillCreatorInAllWorkspaces(index)
  }

  index.version = INDEX_VERSION
  writeIndex(index)
  console.log(`[Agent 工作区] 索引已迁移: v${oldVersion} → v${INDEX_VERSION}`)
}

/** v1→v2 迁移：将 skills-inactive/skill-creator 移到 skills/ */
function activateSkillCreatorInAllWorkspaces(index: AgentWorkspacesIndex): void {
  for (const workspace of index.workspaces) {
    const activeDir = getWorkspaceSkillsDir(workspace.slug)
    const inactiveDir = getInactiveSkillsDir(workspace.slug)

    const inactivePath = join(inactiveDir, 'skill-creator')
    const activePath = join(activeDir, 'skill-creator')

    if (existsSync(activePath) || !existsSync(inactivePath)) continue

    try {
      if (!existsSync(activeDir)) {
        mkdirSync(activeDir, { recursive: true })
      }
      renameSync(inactivePath, activePath)
      console.log(`[Agent 工作区] 已为 ${workspace.slug} 启用 skill-creator`)
    } catch (err) {
      console.warn(`[Agent 工作区] 启用 skill-creator 失败 (${workspace.slug}):`, err)
    }
  }
}

function writeIndex(index: AgentWorkspacesIndex): void {
  const indexPath = getAgentWorkspacesIndexPath()

  try {
    writeJsonFileAtomic(indexPath, index)
  } catch (error) {
    console.error('[Agent 工作区] 写入索引文件失败:', error)
    throw new Error('写入 Agent 工作区索引失败')
  }
}

/** 名称转 URL-safe slug，非 ASCII 名称 fallback 为 workspace-{timestamp} */
function slugify(name: string, existingSlugs: Set<string>): string {
  let base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')

  if (!base) {
    base = `workspace-${Date.now()}`
  }

  let slug = base
  let counter = 1
  while (existingSlugs.has(slug)) {
    slug = `${base}-${counter}`
    counter++
  }

  return slug
}

/** 返回索引中的存储顺序（与 UI 拖拽顺序一致）；返回副本，避免调用方 sort 等操作误改索引数组 */

export function listAgentWorkspaces(): AgentWorkspace[] {
  const index = readIndex()
  return index.workspaces.slice()
}

/** 按 updatedAt 降序（桥接/飞书列表等与旧版内联 sort 一致；渲染进程仍用 listAgentWorkspaces） */
export function listAgentWorkspacesByUpdatedAt(): AgentWorkspace[] {
  const index = readIndex()
  return index.workspaces.slice().sort((a, b) => b.updatedAt - a.updatedAt)
}

/** 按指定 ID 顺序重排工作区，未列出的追加到末尾 */
export function reorderAgentWorkspaces(orderedIds: string[]): AgentWorkspace[] {
  const index = readIndex()
  const byId = new Map(index.workspaces.map((w) => [w.id, w]))
  const reordered: AgentWorkspace[] = []
  for (const id of orderedIds) {
    const ws = byId.get(id)
    if (ws) {
      reordered.push(ws)
      byId.delete(id)
    }
  }
  for (const ws of byId.values()) reordered.push(ws)
  index.workspaces = reordered
  writeIndex(index)
  return reordered
}

export function getAgentWorkspace(id: string): AgentWorkspace | undefined {
  const index = readIndex()
  return index.workspaces.find((w) => w.id === id)
}

/** 将 ~/.gravitas/default-skills/ 中的核心集合复制到工作区 skills/ 目录 */
function copyDefaultSkills(workspaceSlug: string): void {
  const defaultDir = getDefaultSkillsDir()
  const targetDir = getWorkspaceSkillsDir(workspaceSlug)

  try {
    const entries = readdirSync(defaultDir, { withFileTypes: true })
    if (entries.length === 0) {
      console.warn(`[Agent 工作区] 默认 Skills 模板为空，工作区 Skills 未初始化: ${workspaceSlug}`)
      return
    }

    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      if (!DEFAULT_WORKSPACE_SKILL_SLUGS.has(entry.name)) continue
      const source = join(defaultDir, entry.name)
      const target = join(targetDir, entry.name)
      installSkillFiles(source, target, 'builtin:' + entry.name, { filter: skillCopyFilter })
    }
    console.log(`[Agent 工作区] 已复制默认 Skills 到: ${workspaceSlug}`)
  } catch (err) {
    console.error(`[Agent 工作区] 复制默认 Skills 失败 (${workspaceSlug}):`, err)
  }
}

export function createAgentWorkspace(name: string, rootPath?: string, slugOverride?: string): AgentWorkspace {
  const index = readIndex()

  const duplicate = index.workspaces.find((w) => w.name === name)
  if (duplicate) {
    throw new Error(`工作区名称「${name}」已存在`)
  }

  const existingSlugs = new Set(index.workspaces.map((w) => w.slug))
  const slug = slugOverride ?? slugify(name, existingSlugs)
  const now = Date.now()

  const resolvedRootPath = rootPath ? realpathSync(resolve(rootPath)) : undefined
  if (resolvedRootPath && !statSync(resolvedRootPath).isDirectory()) {
    throw new Error('所选路径不是文件夹')
  }
  if (resolvedRootPath && index.workspaces.some((w) => w.rootPath === resolvedRootPath)) {
    throw new Error('该本地文件夹已关联到其他工作区')
  }

  const workspace: AgentWorkspace = {
    id: randomUUID(),
    name,
    slug,
    ...(resolvedRootPath && { rootPath: resolvedRootPath }),
    createdAt: now,
    updatedAt: now,
  }

  getAgentWorkspacePath(slug)
  ensurePluginManifest(slug, name)
  copyDefaultSkills(slug)

  index.workspaces.unshift(workspace)
  writeIndex(index)

  // 审计：工作区创建
  void appendConfigAudit({
    category: 'workspace',
    action: 'create',
    targetId: workspace.id,
    targetName: workspace.name,
    afterSnapshot: { slug: workspace.slug, rootPath: workspace.rootPath },
  })

  console.log(`[Agent 工作区] 已创建工作区: ${name} (slug: ${slug})`)
  return workspace
}

/** 返回 Agent 实际运行目录；已有项目工作区直接在项目根目录运行。 */
export function getAgentWorkspaceCwd(workspace: AgentWorkspace, sessionId: string, { create = true } = {}): string {
  const sessionPath = () => create
    ? getAgentSessionWorkspacePath(workspace.slug, sessionId)
    : join(getConfigDir(), 'agent-workspaces', workspace.slug, sessionId)
  if (workspace.rootPath) {
    if (!existsSync(workspace.rootPath) || !statSync(workspace.rootPath).isDirectory()) {
      throw new Error(`本地项目文件夹不可用: ${workspace.rootPath}`)
    }
    return resolveDevelopmentWorktree(workspace.rootPath, sessionPath()) ?? workspace.rootPath
  }
  return sessionPath()
}

/** 更新工作区名称（slug 和目录不变） */
export function updateAgentWorkspace(
  id: string,
  updates: { name: string; pinned?: boolean },
): AgentWorkspace {
  const index = readIndex()
  const idx = index.workspaces.findIndex((w) => w.id === id)

  if (idx === -1) {
    throw new Error(`Agent 工作区不存在: ${id}`)
  }

  const existing = index.workspaces[idx]!

  // 自动快照：更新工作区前备份配置
  autoSnapshotBeforeUpdate(existing.slug, '更新工作区前')

  const name = updates.name
  if (typeof name === 'string' && name.length > 0) {
    const duplicate = index.workspaces.find((w) => w.id !== id && w.name === name)
    if (duplicate) {
      throw new Error(`工作区名称「${name}」已存在`)
    }
  }

  const updated: AgentWorkspace = {
    ...existing,
    ...(typeof name === 'string' && name.length > 0 ? { name } : {}),
    ...(typeof updates.pinned === 'boolean' ? { pinned: updates.pinned } : {}),
    updatedAt: Date.now(),
  }

  index.workspaces[idx] = updated
  writeIndex(index)

  // 审计：工作区更新
  void appendConfigAudit({
    category: 'workspace',
    action: 'update',
    targetId: updated.id,
    targetName: updated.name,
    beforeSnapshot: { name: existing.name, pinned: existing.pinned },
    afterSnapshot: { name: updated.name, pinned: updated.pinned },
  })

  console.log(`[Agent 工作区] 已更新工作区: ${updated.name} (${updated.id})`)
  return updated
}

/** 切换工作区星标状态 */
export function togglePinAgentWorkspace(id: string): AgentWorkspace {
  const index = readIndex()
  const idx = index.workspaces.findIndex((w) => w.id === id)

  if (idx === -1) {
    throw new Error(`Agent 工作区不存在: ${id}`)
  }

  const existing = index.workspaces[idx]!
  const updated: AgentWorkspace = {
    ...existing,
    pinned: !existing.pinned,
    updatedAt: Date.now(),
  }

  index.workspaces[idx] = updated
  writeIndex(index)

  console.log(`[Agent 工作区] 已${updated.pinned ? '星标' : '取消星标'}工作区: ${updated.name} (${updated.id})`)
  return updated
}

/** 删除工作区索引条目，保留目录避免误删用户文件 */
export function deleteAgentWorkspace(id: string): void {
  const index = readIndex()
  const idx = index.workspaces.findIndex((w) => w.id === id)

  if (idx === -1) {
    throw new Error(`Agent 工作区不存在: ${id}`)
  }

  const removed = index.workspaces.splice(idx, 1)[0]!

  // 自动快照：删除工作区前备份配置
  autoSnapshotBeforeUpdate(removed.slug, `删除工作区 ${removed.name} 前`)

  writeIndex(index)

  // 审计：工作区删除
  void appendConfigAudit({
    category: 'workspace',
    action: 'delete',
    targetId: removed.id,
    targetName: removed.name,
    beforeSnapshot: { slug: removed.slug, rootPath: removed.rootPath },
  })

  console.log(`[Agent 工作区] 已删除工作区索引: ${removed.name} (slug: ${removed.slug}，目录已保留)`)
}

/** 确保默认工作区存在，首次启动时自动创建（slug: default） */
export function ensureDefaultWorkspace(): AgentWorkspace {
  const index = readIndex()
  let defaultWs = index.workspaces.find((w) => w.slug === 'default')

  if (!defaultWs) {
    const now = Date.now()
    defaultWs = {
      id: randomUUID(),
      name: '默认工作区',
      slug: 'default',
      createdAt: now,
      updatedAt: now,
    }

    getAgentWorkspacePath('default')
    ensurePluginManifest('default', '默认工作区')
    copyDefaultSkills('default')

    index.workspaces.push(defaultWs)
    writeIndex(index)

    console.log('[Agent 工作区] 已创建默认工作区')
  } else {
    // 迁移兼容：确保已有默认工作区包含 plugin manifest
    ensurePluginManifest(defaultWs.slug, defaultWs.name)
  }

  return defaultWs
}

// ===== 默认 Skills 自动升级 =====

/**
 * 同步默认 Skills 到所有工作区。规则：
 * - 核心 Skill 缺失：注入到 skills/（active）；其他内置 Skill 留在集市按需安装
 * - 已存在（active 或 inactive）：比较 SKILL.md 的 version，bundled 更新时才覆盖
 *   （保留用户停用决定 — 在 inactive 的依然在 inactive；同时避免每次启动
 *    全量 cpSync 4MB+ 文件阻塞主进程）
 */
export function upgradeDefaultSkillsInWorkspaces(): void {
  const defaultDir = getDefaultSkillsDir()

  interface DefaultSkillInfo {
    version: string
    sourcePath: string
  }
  const defaultSkills = new Map<string, DefaultSkillInfo>()

  try {
    const entries = readdirSync(defaultDir, { withFileTypes: true })
    for (const entry of entries) {
      if (entry.name.startsWith('.') || !entry.isDirectory()) continue
      const sourcePath = join(defaultDir, entry.name)
      defaultSkills.set(entry.name, {
        version: parseSkillVersion(sourcePath),
        sourcePath,
      })
    }
  } catch {
    return
  }

  if (defaultSkills.size === 0) return

  const index = readIndex()

  for (const workspace of index.workspaces) {
    const activeDir = getWorkspaceSkillsDir(workspace.slug)
    const inactiveDir = getInactiveSkillsDir(workspace.slug)

    for (const [slug, info] of defaultSkills) {
      const activePath = join(activeDir, slug)
      const inactivePath = join(inactiveDir, slug)

      recoverResource(activePath)
      recoverResource(inactivePath)
      if (existsSync(activePath) && existsSync(inactivePath)) continue
      if (existsSync(activePath)) {
        const currentVer = parseSkillVersion(activePath)
        if (compareSemver(info.version, currentVer) > 0) {
          if (safeReplaceSkillDir(info.sourcePath, activePath)) {
            console.log(
              `[Agent 工作区] 已升级默认 Skill: ${workspace.slug}/${slug} (active, ${currentVer} → ${info.version})`,
            )
          } else {
            console.warn(
              `[Agent 工作区] 升级默认 Skill 失败 (${workspace.slug}/${slug}, active)，跳过`,
            )
          }
        }
        continue
      }

      if (existsSync(inactivePath)) {
        const currentVer = parseSkillVersion(inactivePath)
        if (compareSemver(info.version, currentVer) > 0) {
          if (safeReplaceSkillDir(info.sourcePath, inactivePath)) {
            console.log(
              `[Agent 工作区] 已升级默认 Skill: ${workspace.slug}/${slug} (inactive, ${currentVer} → ${info.version})`,
            )
          } else {
            console.warn(
              `[Agent 工作区] 升级默认 Skill 失败 (${workspace.slug}/${slug}, inactive)，跳过`,
            )
          }
        }
        continue
      }

      if (!DEFAULT_WORKSPACE_SKILL_SLUGS.has(slug)) continue
      try {
        if (!existsSync(activeDir)) mkdirSync(activeDir, { recursive: true })
        installSkillFiles(info.sourcePath, activePath, 'builtin:' + slug, { filter: skillCopyFilter })
        console.log(`[Agent 工作区] 已注入新默认 Skill: ${workspace.slug}/${slug} → active`)
      } catch (err) {
        console.warn(`[Agent 工作区] 注入默认 Skill 失败 (${workspace.slug}/${slug}):`, err)
      }
    }
  }
}

// 旧版没有来源回执时保留用户文件，禁止仅凭文件夹同名自动升级。
export function safeReplaceSkillDir(sourcePath: string, targetPath: string): boolean {
  try {
    installSkillFiles(sourcePath, targetPath, 'builtin:' + basename(sourcePath), { filter: skillCopyFilter })
    return true
  } catch (err) {
    console.warn(`[Agent 工作区] safeReplaceSkillDir 失败 (${targetPath}):`, err)
    return false
  }
}

/** 防御性目录基名集合：复制 skill 时永远跳过这些目录，避免 .git 0444 文件、
 *  node_modules 文件爆炸等场景把启动期同步链路炸掉。 */
const SKILL_COPY_BLOCKLIST = new Set([
  '.git',
  '.DS_Store',
  'node_modules',
  'dist',
  '.next',
  '.cache',
  '.turbo',
  '__pycache__',
])

export function skillCopyFilter(src: string): boolean {
  return !SKILL_COPY_BLOCKLIST.has(basename(src))
}

/** 比较两个 semver 版本字符串，返回值 >0 表示 a 更新 */
function compareSemver(a: string, b: string): number {
  const pa = a.split('.').map(Number)
  const pb = b.split('.').map(Number)
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (diff !== 0) return diff
  }
  return 0
}

// ===== Plugin Manifest（SDK 插件发现） =====

/** 确保工作区包含 .claude-plugin/plugin.json，SDK 需要此文件发现 skills */
export function ensurePluginManifest(workspaceSlug: string, workspaceName: string): void {
  const wsPath = getAgentWorkspacePath(workspaceSlug)
  const pluginDir = join(wsPath, '.claude-plugin')
  const manifestPath = join(pluginDir, 'plugin.json')

  if (existsSync(manifestPath)) return

  if (!existsSync(pluginDir)) {
    mkdirSync(pluginDir, { recursive: true })
  }

  const manifest = {
    name: `proma-workspace-${workspaceSlug}`,
    version: '1.0.0',
  }

  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf-8')
  console.log(`[Agent 工作区] 已创建 plugin manifest: ${workspaceSlug}`)
}

/**
 * 为 Workflow 运行生成隔离的 Skill Plugin 目录。
 *
 * 仅拷贝 capabilityPolicy 声明的 Skill slug，并生成 .claude-plugin/plugin.json
 * 供 SDK 发现；不会把整个工作区 Skills 注入执行上下文。
 */
export function prepareWorkflowSkillPlugin(
  workspaceSlug: string,
  sessionId: string,
  skillSlugs: readonly string[],
): string {
  const sessionDir = getAgentSessionWorkspacePath(workspaceSlug, sessionId)
  const pluginDir = join(sessionDir, '.workflow-plugin')
  const pluginSkillsDir = join(pluginDir, 'skills')
  rmSync(pluginDir, { recursive: true, force: true })
  mkdirSync(pluginSkillsDir, { recursive: true })

  const sourceSkillsDir = getWorkspaceSkillsDir(workspaceSlug)
  for (const slug of skillSlugs) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(slug)) {
      throw new Error(`Workflow Skill slug 非法: ${slug}`)
    }
    const source = join(sourceSkillsDir, slug)
    if (!existsSync(source)) throw new Error(`Workflow Skill 不存在: ${slug}`)
    cpSync(source, join(pluginSkillsDir, slug), { recursive: true, filter: skillCopyFilter })
  }

  const manifestDir = join(pluginDir, '.claude-plugin')
  mkdirSync(manifestDir, { recursive: true })
  writeFileSync(join(manifestDir, 'plugin.json'), JSON.stringify({
    name: `proma-workflow-${workspaceSlug}-${sessionId}`,
    version: '1.0.0',
  }, null, 2), 'utf-8')
  return pluginDir
}

// ===== MCP 配置管理 =====

export function getWorkspaceMcpConfig(workspaceSlug: string, strict = false): WorkspaceMcpConfig {
  const mcpPath = getWorkspaceMcpPath(workspaceSlug)

  if (!existsSync(mcpPath)) {
    return { servers: {} }
  }

  try {
    const raw = readFileSync(mcpPath, 'utf-8')
    const parsed = safeParseJSON<Partial<WorkspaceMcpConfig> | null>(raw, null)
    if (strict && (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) ||
      (!parsed.servers && Object.keys(parsed).length > 0) ||
      (parsed.servers && (typeof parsed.servers !== 'object' || Array.isArray(parsed.servers) ||
        Object.values(parsed.servers).some(entry => !entry || typeof entry !== 'object' || Array.isArray(entry)))))) {
      throw new Error('MCP 配置文件格式错误')
    }
    const servers = parsed?.servers ?? {}
    // 将加密存储的 client_secret 注入到内存对象，避免明文落盘
    for (const [name, entry] of Object.entries(servers)) {
      bindMcpSnapshot(entry, mcpKey(workspaceSlug, name))
      if (entry.auth && !entry.auth.clientSecret) {
        const secret = getMcpClientSecret(workspaceSlug, name)
        if (secret) {
          entry.auth.clientSecret = secret
        }
      }
    }
    return { servers }
  } catch (error) {
    if (strict) throw new Error('无法读取 MCP 配置，请检查文件格式与权限')
    console.error('[Agent 工作区] 读取 MCP 配置失败:', error)
    return { servers: {} }
  }
}

export function saveWorkspaceMcpConfig(workspaceSlug: string, config: WorkspaceMcpConfig): void {
  const previous = getWorkspaceMcpConfig(workspaceSlug).servers
  // 自动快照：保存 MCP 配置前备份当前配置
  autoSnapshotBeforeUpdate(workspaceSlug, '保存 MCP 配置前')

  const mcpPath = getWorkspaceMcpPath(workspaceSlug)

  try {
    // client_secret 单独加密存储，不写入 mcp.json
    const toSave: WorkspaceMcpConfig = { servers: {} }
    for (const [name, entry] of Object.entries(config.servers ?? {})) {
      const cloned = { ...entry }
      if (cloned.auth?.clientSecret) {
        setMcpClientSecret(workspaceSlug, name, cloned.auth.clientSecret)
        cloned.auth = { ...cloned.auth, clientSecret: '' }
      } else if (cloned.auth?.clientSecret === '') {
        // 用户清空 secret 时同步删除加密存储
        removeMcpClientSecret(workspaceSlug, name)
        cloned.auth = { ...cloned.auth, clientSecret: '' }
      }
      toSave.servers[name] = cloned
    }
    writeFileSync(mcpPath, JSON.stringify(toSave, null, 2), 'utf-8')
    for (const name of new Set([...Object.keys(previous), ...Object.keys(toSave.servers)])) {
      if (JSON.stringify(previous[name]) !== JSON.stringify(config.servers[name])) revokeCapability(mcpKey(workspaceSlug, name))
    }
    console.log(`[Agent 工作区] 已保存 MCP 配置: ${workspaceSlug}`)

    // 审计：MCP 配置保存
    void appendConfigAudit({
      category: 'mcp',
      action: 'save',
      targetId: workspaceSlug,
      targetName: workspaceSlug,
      afterSnapshot: { serverNames: Object.keys(toSave.servers) },
      metadata: { serverCount: Object.keys(toSave.servers).length },
    })
  } catch (error) {
    console.error('[Agent 工作区] 保存 MCP 配置失败:', error)
    throw new Error('保存 MCP 配置失败')
  }
}

// ===== Skill 目录扫描 =====

/** 扫描工作区活跃 Skills，仅返回 skills/ 下的 Skill */
export function getWorkspaceSkills(workspaceSlug: string): SkillMeta[] {
  return scanSkillsInDir(getWorkspaceSkillsDir(workspaceSlug), true)
}

/** 解析 SKILL.md 的 YAML frontmatter，支持单行值、block scalar（`|` / `>`）和多行缩进 */
function parseSkillFrontmatter(content: string, slug: string, enabled: boolean): SkillMeta {
  const meta: SkillMeta = { slug, name: slug, enabled }

  const fmMatch = content.match(/^---\s*\n([\s\S]*?)\n---/)
  if (!fmMatch) return meta

  const yaml = fmMatch[1]
  if (!yaml) return meta

  const validKeys = new Set(['name', 'description', 'icon', 'version'])
  const entries: Record<string, string> = {}
  let currentKey = ''
  let isFolded = false

  for (const line of yaml.split('\n')) {
    const indented = /^\s/.test(line)

    if (!indented) {
      const colonIdx = line.indexOf(':')
      if (colonIdx === -1) { currentKey = ''; continue }

      const key = line.slice(0, colonIdx).trim()
      const raw = line.slice(colonIdx + 1).trim()

      if (!validKeys.has(key)) { currentKey = ''; isFolded = false; continue }

      if (raw === '|' || raw === '>') {
        currentKey = key
        isFolded = raw === '>'
        entries[key] = ''
        continue
      }

      currentKey = key
      isFolded = false
      entries[key] = raw.replace(/^["']|["']$/g, '')
    } else if (currentKey) {
      const text = line.trim()
      if (!text) { if (entries[currentKey]) entries[currentKey] += '\n'; continue }
      const sep = isFolded ? ' ' : '\n'
      entries[currentKey] = entries[currentKey] ? entries[currentKey] + sep + text : text
    }
  }

  if (entries.name) meta.name = entries.name.trim()
  if (entries.description) meta.description = entries.description.trim()
  if (entries.icon) meta.icon = entries.icon.trim()
  if (entries.version) meta.version = entries.version.trim()

  return meta
}

// ===== 工作区能力摘要 =====

export function getWorkspaceCapabilities(workspaceSlug: string): WorkspaceCapabilities {
  const mcpConfig = getWorkspaceMcpConfig(workspaceSlug)
  const skills = getWorkspaceSkills(workspaceSlug)

  const mcpServers = Object.entries(mcpConfig.servers ?? {}).map(([name, entry]) => ({
    name,
    enabled: entry.enabled,
    type: entry.type,
  }))

  return { mcpServers, skills }
}

export function deleteWorkspaceSkill(workspaceSlug: string, skillSlug: string): void {
  // 自动快照：删除 Skill 前备份
  createWorkspaceSnapshot(workspaceSlug, {
    triggeredBy: 'pre-update', description: `自动快照: 删除 Skill ${skillSlug} 前`,
  }, { deleting: skillSlug })

  const skillsDir = getWorkspaceSkillsDir(workspaceSlug)
  const skillPath = join(skillsDir, skillSlug)

  if (!existsSync(skillPath)) {
    throw new Error(`Skill 不存在: ${skillSlug}`)
  }

  rmSync(skillPath, { recursive: true, force: true })
  console.log(`[Agent 工作区] 已删除 Skill: ${workspaceSlug}/${skillSlug}`)

  // 审计：Skill 删除
  void appendConfigAudit({
    category: 'skill',
    action: 'delete',
    targetId: `${workspaceSlug}/${skillSlug}`,
    targetName: skillSlug,
  })
}

/**
 * 在指定工作区创建由用户确认的本地 Skill。
 *
 * 仅接受工作区 ID，不接受任意文件路径；新建操作禁止覆盖 active / inactive
 * 中的同名 Skill，避免 Approval 执行越过既有工作区边界或意外替换内容。
 */
export function createApprovedWorkspaceSkill(workspaceId: string, name: string, content: string): SkillMeta {
  const workspace = getAgentWorkspace(workspaceId)
  if (!workspace) throw new Error('目标工作区不存在')
  if (!name.trim()) throw new Error('Skill 名称不能为空')
  if (!content.trim()) throw new Error('Skill 内容不能为空')
  if (content.length > 200_000) throw new Error('Skill 内容超过 200 KB 限制')

  const skillSlug = createApprovedSkillSlug(name)
  const activeDir = getWorkspaceSkillsDir(workspace.slug)
  const inactiveDir = getInactiveSkillsDir(workspace.slug)
  const targetPath = join(activeDir, skillSlug)
  if (existsSync(targetPath) || existsSync(join(inactiveDir, skillSlug))) {
    throw new Error(`目标工作区已存在同名 Skill: ${skillSlug}`)
  }

  autoSnapshotBeforeUpdate(workspace.slug, `创建 Skill ${skillSlug} 前`)
  const stagingPath = join(activeDir, `.${skillSlug}.approval-creating`)
  rmSync(stagingPath, { recursive: true, force: true })
  try {
    mkdirSync(stagingPath, { recursive: true })
    writeFileSync(join(stagingPath, 'SKILL.md'), formatApprovedSkillContent(name, content), 'utf-8')
    renameSync(stagingPath, targetPath)
  } catch (error) {
    rmSync(stagingPath, { recursive: true, force: true })
    throw error
  }

  const meta = parseSkillFrontmatter(readFileSync(join(targetPath, 'SKILL.md'), 'utf-8'), skillSlug, true)
  console.log(`[Agent 工作区] 已通过审批创建 Skill: ${workspace.slug}/${skillSlug}`)
  void appendConfigAudit({
    category: 'skill',
    action: 'create',
    targetId: `${workspace.slug}/${skillSlug}`,
    targetName: skillSlug,
    afterSnapshot: { workspaceId, generatedBy: 'proactive-approval' },
  })
  return meta
}

function createApprovedSkillSlug(name: string): string {
  const slug = name.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '')
  return slug || `proactive-skill-${createHash('sha256').update(name.trim()).digest('hex').slice(0, 12)}`
}

function formatApprovedSkillContent(name: string, content: string): string {
  const body = content.trim().replace(/^---\s*[\r\n][\s\S]*?[\r\n]---\s*[\r\n]?/, '')
  const safeName = name.trim().replace(/[\r\n]/g, ' ').replace(/"/g, "'")
  return [
    '---',
    `name: "${safeName}"`,
    'version: 1.0.0',
    'generated_by: proactive-approval',
    '---',
    '',
    body,
    '',
  ].join('\n')
}

/** 扫描指定目录下的 Skills，供 getWorkspaceSkills 和 getAllWorkspaceSkills 复用 */
function scanSkillsInDir(dir: string, enabled: boolean): SkillMeta[] {
  const skills: SkillMeta[] = []

  try {
    const prefix = '.gravitas-previous-'
    for (const name of readdirSync(dir)) {
      if (!name.startsWith(prefix)) continue
      const slug = name.slice(prefix.length)
      if (slug && !slug.startsWith('.') && existsSync(join(dir, name, '.gravitas-origin.json'))) {
        recoverResource(join(dir, slug))
      }
    }
    const entries = readdirSync(dir, { withFileTypes: true })

    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      const isDir = entry.isDirectory() || (entry.isSymbolicLink() && statSync(join(dir, entry.name)).isDirectory())
      if (!isDir) continue

      const skillMdPath = join(dir, entry.name, 'SKILL.md')
      if (!existsSync(skillMdPath)) continue

      try {
        const content = readFileSync(skillMdPath, 'utf-8')
        const meta = parseSkillFrontmatter(content, entry.name, enabled)

        // 如果是导入的 Skill，读取来源信息并检测更新
        const importSource = readSkillImportSource(join(dir, entry.name))
        if (importSource) {
          meta.importSource = importSource
          const sourceSkillDir = resolveSkillDir(importSource.sourceWorkspaceSlug, entry.name)
          if (sourceSkillDir) {
            const currentSourceVersion = parseSkillVersion(sourceSkillDir)
            if (isNewerVersion(currentSourceVersion, importSource.sourceVersion)) {
              try {
                checkSkillOrigin(join(dir, entry.name), workspaceOrigin(importSource.sourceWorkspaceSlug, entry.name))
                meta.hasUpdate = true
              } catch { meta.hasUpdate = false }
            }
          }
        }

        skills.push(meta)
      } catch {
        console.warn(`[Agent 工作区] 解析 Skill 失败: ${entry.name}`)
      }
    }
  } catch {
    // 目录可能不存在
  }

  return skills
}

/** 获取工作区所有 Skills（含活跃和不活跃），用于设置页 UI */
export function getAllWorkspaceSkills(workspaceSlug: string): SkillMeta[] {
  const activeSkills = scanSkillsInDir(getWorkspaceSkillsDir(workspaceSlug), true)
  const inactiveSkills = scanSkillsInDir(getInactiveSkillsDir(workspaceSlug), false)
  return [...activeSkills, ...inactiveSkills]
}

/**
 * 切换一组明确的 Skills。
 * UI 传入当前可见分组的 slug，避免把展示分类错误地当成文件名前缀。
 */
export function toggleSkillSet(workspaceSlug: string, skillSlugs: string[], enabled: boolean): string[] {
  const requestedSlugs = new Set(skillSlugs)
  if (requestedSlugs.size === 0) return []

  autoSnapshotBeforeUpdate(workspaceSlug, `${enabled ? "启用" : "禁用"} Skill Set 前`)

  const activeDir = getWorkspaceSkillsDir(workspaceSlug)
  const inactiveDir = getInactiveSkillsDir(workspaceSlug)
  const srcDir = enabled ? inactiveDir : activeDir
  const destDir = enabled ? activeDir : inactiveDir
  const changed: string[] = []

  try {
    const entries = readdirSync(srcDir, { withFileTypes: true })
    for (const entry of entries) {
      if (!entry.isDirectory() || !requestedSlugs.has(entry.name)) continue

      const srcPath = join(srcDir, entry.name)
      const destPath = join(destDir, entry.name)
      if (existsSync(destPath)) {
        console.warn(`[Agent 工作区] Skill Set 切换跳过: ${entry.name} 目标已存在`)
        continue
      }

      renameSync(srcPath, destPath)
      changed.push(entry.name)
    }
  } catch {
    // 目录可能不存在，忽略
  }

  console.log(`[Agent 工作区] Skill Set ${enabled ? "启用" : "禁用"}: ${workspaceSlug} (${changed.length} 个)`)
  void appendConfigAudit({
    category: "skill",
    action: enabled ? "enable_set" : "disable_set",
    targetId: workspaceSlug,
    targetName: "skill-set",
    metadata: { count: changed.length, requestedSkills: [...requestedSlugs], skills: changed },
  })

  return changed
}

/** 在 skills/ 和 skills-inactive/ 之间移动来切换启用/禁用 */
export function toggleWorkspaceSkill(workspaceSlug: string, skillSlug: string, enabled: boolean): void {
  // 自动快照：切换 Skill 状态前备份
  autoSnapshotBeforeUpdate(workspaceSlug, `${enabled ? '启用' : '禁用'} Skill ${skillSlug} 前`)

  const activeDir = getWorkspaceSkillsDir(workspaceSlug)
  const inactiveDir = getInactiveSkillsDir(workspaceSlug)

  const srcDir = enabled ? inactiveDir : activeDir
  const destDir = enabled ? activeDir : inactiveDir

  const srcPath = join(srcDir, skillSlug)
  const destPath = join(destDir, skillSlug)

  if (!existsSync(srcPath)) {
    throw new Error(`Skill 不存在: ${skillSlug}`)
  }

  if (existsSync(destPath)) {
    throw new Error(`目标目录已存在同名 Skill: ${skillSlug}`)
  }

  renameSync(srcPath, destPath)
  console.log(`[Agent 工作区] Skill ${enabled ? '启用' : '禁用'}: ${workspaceSlug}/${skillSlug}`)

  // 审计：Skill 启用/禁用
  void appendConfigAudit({
    category: 'skill',
    action: enabled ? 'enable' : 'disable',
    targetId: `${workspaceSlug}/${skillSlug}`,
    targetName: skillSlug,
  })
}

/**
 * 获取其他工作区的 Skill 列表，按工作区分组返回。
 */
export function getOtherWorkspaceSkills(currentSlug: string): OtherWorkspaceSkillsGroup[] {
  const workspaces = listAgentWorkspaces()
  const result: OtherWorkspaceSkillsGroup[] = []

  for (const workspace of workspaces) {
    if (workspace.slug === currentSlug) continue

    const skills = getAllWorkspaceSkills(workspace.slug)
    if (skills.length === 0) continue

    result.push({
      workspaceName: workspace.name,
      workspaceSlug: workspace.slug,
      skills,
    })
  }

  return result
}

/**
 * 从其他工作区导入 Skill 到当前工作区。
 *
 * 复制目录并记录来源元数据（.source.json），支持后续版本检测和同步更新。
 */
export function importSkillFromWorkspace(
  targetSlug: string,
  sourceSlug: string,
  skillSlug: string,
): SkillMeta {
  assertComponent(sourceSlug)
  assertComponent(targetSlug)
  assertComponent(skillSlug)
  // 自动快照：导入 Skill 前备份
  autoSnapshotBeforeUpdate(targetSlug, `导入 Skill ${skillSlug} 前`)

  const sourcePath = resolveSkillDir(sourceSlug, skillSlug)

  if (!sourcePath) {
    throw new Error(`源工作区中不存在 Skill: ${skillSlug}`)
  }

  // P0 修复：复制前校验源 SKILL.md 存在，避免产生孤立目录
  const sourceSkillMdPath = join(sourcePath, 'SKILL.md')
  if (!existsSync(sourceSkillMdPath)) {
    throw new Error(`源 Skill 缺少 SKILL.md: ${skillSlug}`)
  }

  const targetPath = join(getWorkspaceSkillsDir(targetSlug), skillSlug)
  const targetInactivePath = join(getInactiveSkillsDir(targetSlug), skillSlug)

  if (existsSync(targetPath) || existsSync(targetInactivePath)) {
    throw new Error(`当前工作区已存在同名 Skill: ${skillSlug}`)
  }


  // 写入来源元数据
  const sourceWorkspace = listAgentWorkspaces().find((w) => w.slug === sourceSlug)
  const importSource: SkillImportSource = {
    sourceWorkspaceSlug: sourceSlug,
    sourceWorkspaceName: sourceWorkspace?.name ?? sourceSlug,
    importedAt: new Date().toISOString(),
    sourceVersion: parseSkillVersion(sourcePath),
  }
  installSkillFiles(sourcePath, targetPath, workspaceOrigin(sourceSlug, skillSlug), {
    prepare: dir => writeSkillImportSource(dir, importSource),
  })

  console.log(`[Agent 工作区] 已从 ${sourceSlug} 导入 Skill: ${targetSlug}/${skillSlug}`)

  // 审计：Skill 导入
  void appendConfigAudit({
    category: 'skill',
    action: 'import',
    targetId: `${targetSlug}/${skillSlug}`,
    targetName: skillSlug,
    afterSnapshot: { sourceWorkspace: sourceSlug, targetWorkspace: targetSlug },
    metadata: { sourceVersion: importSource.sourceVersion },
  })

  const content = readFileSync(join(targetPath, 'SKILL.md'), 'utf-8')
  const meta = parseSkillFrontmatter(content, skillSlug, true)
  meta.importSource = importSource
  return meta
}

/**
 * 从源工作区同步更新已导入的 Skill（覆盖更新）。
 *
 * - 源不存在：抛出错误，不修改目标
 * - 本地已禁用（skills-inactive）：在 inactive 目录中原地更新，保留 enabled 状态
 */
export function updateSkillFromSource(
  targetSlug: string,
  skillSlug: string,
): SkillMeta {
  assertComponent(targetSlug)
  assertComponent(skillSlug)
  // 自动快照：更新 Skill 前备份
  autoSnapshotBeforeUpdate(targetSlug, `更新 Skill ${skillSlug} 前`)

  const activeDir = getWorkspaceSkillsDir(targetSlug)
  const inactiveDir = getInactiveSkillsDir(targetSlug)

  recoverResource(join(activeDir, skillSlug))
  recoverResource(join(inactiveDir, skillSlug))
  if (existsSync(join(activeDir, skillSlug)) && existsSync(join(inactiveDir, skillSlug))) throw new Error('Skill 启用状态冲突')
  const targetPath = existsSync(join(activeDir, skillSlug))
    ? join(activeDir, skillSlug)
    : existsSync(join(inactiveDir, skillSlug))
      ? join(inactiveDir, skillSlug)
      : null

  if (!targetPath) {
    throw new Error(`当前工作区中不存在 Skill: ${skillSlug}`)
  }

  const existingSource = readSkillImportSource(targetPath)
  if (!existingSource) {
    throw new Error(`Skill ${skillSlug} 不是从其他工作区导入的，无法从源更新`)
  }

  assertComponent(existingSource.sourceWorkspaceSlug)
  const sourcePath = resolveSkillDir(existingSource.sourceWorkspaceSlug, skillSlug)
  if (!sourcePath) {
    throw new Error(`源工作区中不再存在 Skill: ${skillSlug}（来源: ${existingSource.sourceWorkspaceName}）`)
  }

  if (!existsSync(join(sourcePath, 'SKILL.md'))) {
    throw new Error(`源 Skill 缺少 SKILL.md: ${skillSlug}`)
  }

  // 更新来源元数据（保留原始 importedAt）
  const sourceWorkspace = listAgentWorkspaces().find((w) => w.slug === existingSource.sourceWorkspaceSlug)
  const updatedSource: SkillImportSource = {
    sourceWorkspaceSlug: existingSource.sourceWorkspaceSlug,
    sourceWorkspaceName: sourceWorkspace?.name ?? existingSource.sourceWorkspaceName,
    importedAt: existingSource.importedAt,
    sourceVersion: parseSkillVersion(sourcePath),
  }
  installSkillFiles(sourcePath, targetPath, workspaceOrigin(existingSource.sourceWorkspaceSlug, skillSlug), {
    prepare: dir => writeSkillImportSource(dir, updatedSource),
  })

  const enabled = targetPath === join(activeDir, skillSlug)
  const content = readFileSync(join(targetPath, 'SKILL.md'), 'utf-8')
  const meta = parseSkillFrontmatter(content, skillSlug, enabled)
  meta.importSource = updatedSource
  meta.hasUpdate = false

  console.log(`[Agent 工作区] 已从源更新 Skill: ${targetSlug}/${skillSlug}`)

  // 审计：Skill 更新
  void appendConfigAudit({
    category: 'skill',
    action: 'update',
    targetId: `${targetSlug}/${skillSlug}`,
    targetName: skillSlug,
    afterSnapshot: { sourceWorkspace: existingSource.sourceWorkspaceSlug, sourceVersion: updatedSource.sourceVersion },
    metadata: { enabled, previousVersion: existingSource.sourceVersion },
  })

  return meta
}

// ===== Skill 来源追踪 helpers =====

export function workspaceOrigin(slug: string, skill: string): string {
  assertComponent(slug)
  const source = listAgentWorkspaces().find(w => w.slug === slug)
  if (!source) throw new Error('Skill 来源工作区不存在')
  return 'workspace:' + source.id + ':' + skill
}

const SOURCE_META_FILE = '.source.json'

function readSkillImportSource(skillDir: string): SkillImportSource | undefined {
  const p = join(skillDir, SOURCE_META_FILE)
  if (!existsSync(p)) return undefined
  const info = safeParseJSON<SkillImportSource | undefined>(readFileSync(p, 'utf-8'), undefined)
  if (!info?.sourceWorkspaceSlug) return undefined
  assertComponent(info.sourceWorkspaceSlug)
  return info
}

function writeSkillImportSource(skillDir: string, source: SkillImportSource): void {
  writeFileSync(join(skillDir, SOURCE_META_FILE), JSON.stringify(source, null, 2), 'utf-8')
}

/** 解析 Skill 所在目录（active 或 inactive），不存在则返回 null */
function resolveSkillDir(workspaceSlug: string, skillSlug: string): string | null {
  const active = join(getWorkspaceSkillsDir(workspaceSlug), skillSlug)
  if (existsSync(active)) return active
  const inactive = join(getInactiveSkillsDir(workspaceSlug), skillSlug)
  if (existsSync(inactive)) return inactive
  return null
}

export function readWorkspaceSkillContent(workspaceSlug: string, skillSlug: string): string {
  const dir = resolveSkillDir(workspaceSlug, skillSlug)
  if (!dir) throw new Error(`Skill 不存在: ${workspaceSlug}/${skillSlug}`)
  const mdPath = join(dir, 'SKILL.md')
  if (!existsSync(mdPath)) throw new Error(`SKILL.md 不存在: ${mdPath}`)
  return readFileSync(mdPath, 'utf-8')
}

export function writeWorkspaceSkillContent(workspaceSlug: string, skillSlug: string, content: string): void {
  const dir = resolveSkillDir(workspaceSlug, skillSlug)
  if (!dir) throw new Error(`Skill 不存在: ${workspaceSlug}/${skillSlug}`)
  writeFileSync(join(dir, 'SKILL.md'), content, 'utf-8')
  console.log(`[Agent 工作区] 已更新 SKILL.md: ${workspaceSlug}/${skillSlug}`)
}

// ===== Skill 子文件管理 =====

/** 单个子文件大小上限（10 MB），超过则拒绝读入到编辑器 */
const SKILL_FILE_SIZE_LIMIT = 10 * 1024 * 1024
/** 文件树递归深度上限，防止异常深嵌套 */
const SKILL_TREE_MAX_DEPTH = 8

/** 把相对路径限制在 Skill 根目录内，并拒绝直接覆盖 SKILL.md */
function resolveSkillChildPath(skillDir: string, relativePath: string, opts: { allowSkillMd?: boolean } = {}): string {
  if (typeof relativePath !== 'string' || relativePath.length === 0) {
    throw new Error('相对路径不能为空')
  }
  if (isAbsolute(relativePath)) {
    throw new Error('禁止传入绝对路径')
  }
  const normalized = relativePath.replace(/\\/g, '/')
  const resolved = resolve(skillDir, normalized)
  const rel = relative(skillDir, resolved)
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error('非法路径：禁止访问 Skill 目录外')
  }
  // 用 lowercase 比较，避免 macOS/Windows 的大小写不敏感文件系统上 skill.md/Skill.MD 绕过保护
  if (!opts.allowSkillMd && rel.split(/[\\/]/).join('/').toLowerCase() === 'skill.md') {
    throw new Error('SKILL.md 由专用接口管理，请通过 readWorkspaceSkillContent / writeWorkspaceSkillContent')
  }
  return resolved
}

/** 用文件头判断是否为二进制文件（粗略：含 NUL 字节即视为二进制）。只读前 8KB，避免把大文件全量读入内存 */
function isLikelyBinaryFile(absPath: string, size: number): boolean {
  if (size === 0) return false
  let fd: number | undefined
  try {
    fd = openSync(absPath, 'r')
    const buf = Buffer.alloc(Math.min(size, 8192))
    const n = readSync(fd, buf, 0, buf.length, 0)
    return buf.subarray(0, n).includes(0)
  } catch {
    return true
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

function buildSkillFileTree(rootDir: string, currentDir: string, depth: number): SkillFileNode[] {
  if (depth > SKILL_TREE_MAX_DEPTH) return []
  let entries: import('node:fs').Dirent[]
  try {
    entries = readdirSync(currentDir, { withFileTypes: true })
  } catch {
    return []
  }

  const nodes: SkillFileNode[] = []
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue // 跳过隐藏文件，如 .source.json
    const absPath = join(currentDir, entry.name)
    const rel = relative(rootDir, absPath).split(/[\\/]/).join('/')

    if (rel === 'SKILL.md') continue // SKILL.md 由主编辑器管理

    const isDir = entry.isDirectory()
    if (isDir) {
      nodes.push({
        relativePath: rel,
        name: entry.name,
        type: 'directory',
        children: buildSkillFileTree(rootDir, absPath, depth + 1),
      })
    } else if (entry.isFile()) {
      let size = 0
      try {
        size = statSync(absPath).size
      } catch {
        // ignore
      }
      nodes.push({
        relativePath: rel,
        name: entry.name,
        type: 'file',
        size,
        isText: !isLikelyBinaryFile(absPath, size),
      })
    }
  }

  // 目录优先 + 名称升序
  nodes.sort((a, b) => {
    if (a.type !== b.type) return a.type === 'directory' ? -1 : 1
    return a.name.localeCompare(b.name)
  })
  return nodes
}

export function listSkillFiles(workspaceSlug: string, skillSlug: string): SkillFileNode[] {
  const dir = resolveSkillDir(workspaceSlug, skillSlug)
  if (!dir) throw new Error(`Skill 不存在: ${workspaceSlug}/${skillSlug}`)
  return buildSkillFileTree(dir, dir, 0)
}

export function readSkillFile(workspaceSlug: string, skillSlug: string, relativePath: string, opts: { allowSkillMd?: boolean } = {}): SkillFileContent {
  const dir = resolveSkillDir(workspaceSlug, skillSlug)
  if (!dir) throw new Error(`Skill 不存在: ${workspaceSlug}/${skillSlug}`)
  const abs = resolveSkillChildPath(dir, relativePath, opts)
  if (!existsSync(abs)) throw new Error(`文件不存在: ${relativePath}`)

  const st = statSync(abs)
  if (!st.isFile()) throw new Error(`目标不是文件: ${relativePath}`)
  if (st.size > SKILL_FILE_SIZE_LIMIT) {
    throw new Error(`文件过大（${(st.size / 1024 / 1024).toFixed(2)} MB），超过 10 MB 限制`)
  }

  const binary = isLikelyBinaryFile(abs, st.size)
  return {
    relativePath: relative(dir, abs).split(/[\\/]/).join('/'),
    isText: !binary,
    size: st.size,
    content: binary ? undefined : readFileSync(abs, 'utf-8'),
  }
}

export function writeSkillFile(workspaceSlug: string, skillSlug: string, relativePath: string, content: string): void {
  const dir = resolveSkillDir(workspaceSlug, skillSlug)
  if (!dir) throw new Error(`Skill 不存在: ${workspaceSlug}/${skillSlug}`)
  const abs = resolveSkillChildPath(dir, relativePath)

  const byteLen = Buffer.byteLength(content, 'utf-8')
  if (byteLen > SKILL_FILE_SIZE_LIMIT) {
    throw new Error(`内容过大（${(byteLen / 1024 / 1024).toFixed(2)} MB），超过 10 MB 限制`)
  }

  if (existsSync(abs) && statSync(abs).isDirectory()) {
    throw new Error(`目标是目录，无法写入文件内容: ${relativePath}`)
  }

  // 自动创建父目录
  const parent = dirname(abs)
  if (!existsSync(parent)) {
    mkdirSync(parent, { recursive: true })
  }

  writeFileSync(abs, content, 'utf-8')
  console.log(`[Agent 工作区] 已更新 Skill 子文件: ${workspaceSlug}/${skillSlug}/${relativePath}`)
}

export function createSkillEntry(
  workspaceSlug: string,
  skillSlug: string,
  relativePath: string,
  type: 'file' | 'directory',
): void {
  const dir = resolveSkillDir(workspaceSlug, skillSlug)
  if (!dir) throw new Error(`Skill 不存在: ${workspaceSlug}/${skillSlug}`)
  const abs = resolveSkillChildPath(dir, relativePath)

  if (existsSync(abs)) {
    throw new Error(`目标已存在: ${relativePath}`)
  }

  if (type === 'directory') {
    mkdirSync(abs, { recursive: true })
  } else {
    const parent = dirname(abs)
    if (!existsSync(parent)) {
      mkdirSync(parent, { recursive: true })
    }
    writeFileSync(abs, '', 'utf-8')
  }
  console.log(`[Agent 工作区] 已创建 Skill 子${type === 'directory' ? '目录' : '文件'}: ${workspaceSlug}/${skillSlug}/${relativePath}`)
}

export function deleteSkillEntry(workspaceSlug: string, skillSlug: string, relativePath: string): void {
  const dir = resolveSkillDir(workspaceSlug, skillSlug)
  if (!dir) throw new Error(`Skill 不存在: ${workspaceSlug}/${skillSlug}`)
  const abs = resolveSkillChildPath(dir, relativePath)
  if (!existsSync(abs)) {
    throw new Error(`目标不存在: ${relativePath}`)
  }
  rmSync(abs, { recursive: true, force: true })
  console.log(`[Agent 工作区] 已删除 Skill 子项: ${workspaceSlug}/${skillSlug}/${relativePath}`)
}

export function renameSkillEntry(
  workspaceSlug: string,
  skillSlug: string,
  fromRelative: string,
  toRelative: string,
): void {
  const dir = resolveSkillDir(workspaceSlug, skillSlug)
  if (!dir) throw new Error(`Skill 不存在: ${workspaceSlug}/${skillSlug}`)
  const fromAbs = resolveSkillChildPath(dir, fromRelative)
  const toAbs = resolveSkillChildPath(dir, toRelative)
  if (!existsSync(fromAbs)) {
    throw new Error(`源不存在: ${fromRelative}`)
  }
  if (existsSync(toAbs)) {
    throw new Error(`目标已存在: ${toRelative}`)
  }
  const parent = dirname(toAbs)
  if (!existsSync(parent)) {
    mkdirSync(parent, { recursive: true })
  }
  renameSync(fromAbs, toAbs)
  console.log(`[Agent 工作区] Skill 子项重命名: ${workspaceSlug}/${skillSlug}: ${fromRelative} → ${toRelative}`)
}

/** 简单 semver 比较：a 是否比 b 更新 */
function isNewerVersion(a: string, b: string): boolean {
  const pa = a.split('.').map(Number)
  const pb = b.split('.').map(Number)
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (diff !== 0) return diff > 0
  }
  return false
}

// ===== 工作区配置管理 =====

interface WorkspaceConfig {
  attachedDirectories?: string[]
  attachedFiles?: string[]
  /** Typed Context Compiler 的工作区默认开关；缺省保持关闭。 */
  typedContextCompiler?: boolean
}

function getWorkspaceConfigPath(workspaceSlug: string): string {
  return join(getAgentWorkspacePath(workspaceSlug), 'config.json')
}

function readWorkspaceConfig(workspaceSlug: string): WorkspaceConfig {
  const configPath = getWorkspaceConfigPath(workspaceSlug)

  if (!existsSync(configPath)) {
    return {}
  }

  const raw = readFileSync(configPath, 'utf-8')
  const data = safeParseJSON<Partial<WorkspaceConfig>>(raw, {})
  return {
    ...data,
    attachedDirectories: Array.isArray(data.attachedDirectories)
      ? data.attachedDirectories.filter((dir): dir is string => typeof dir === 'string')
      : undefined,
    attachedFiles: Array.isArray(data.attachedFiles)
      ? data.attachedFiles.filter((file): file is string => typeof file === 'string')
      : undefined,
    typedContextCompiler: typeof data.typedContextCompiler === 'boolean'
      ? data.typedContextCompiler
      : undefined,
  }
}

function writeWorkspaceConfig(workspaceSlug: string, config: WorkspaceConfig): void {
  // 自动快照：工作区配置变更前备份
  autoSnapshotBeforeUpdate(workspaceSlug, '工作区配置变更前')

  const configPath = getWorkspaceConfigPath(workspaceSlug)
  writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf-8')
}

/** 获取 Typed Context Compiler 的工作区默认开关；缺省表示 fail-closed。 */
export function getWorkspaceTypedContextCompilerEnabled(workspaceSlug: string): boolean | undefined {
  return readWorkspaceConfig(workspaceSlug).typedContextCompiler
}

/** 设置 Typed Context Compiler 工作区默认开关；会话可通过自身元数据显式覆盖。 */
export function setWorkspaceTypedContextCompilerEnabled(workspaceSlug: string, enabled: boolean): void {
  const config = readWorkspaceConfig(workspaceSlug)
  writeWorkspaceConfig(workspaceSlug, { ...config, typedContextCompiler: enabled })
}

// ===== 工作区级附加目录管理 =====

export function getWorkspaceAttachedDirectories(workspaceSlug: string): string[] {
  const config = readWorkspaceConfig(workspaceSlug)
  return config.attachedDirectories ?? []
}

export function attachWorkspaceDirectory(workspaceSlug: string, directoryPath: string): string[] {
  const config = readWorkspaceConfig(workspaceSlug)
  const existing = config.attachedDirectories ?? []

  if (existing.includes(directoryPath)) {
    return existing
  }

  const updated = [...existing, directoryPath]
  writeWorkspaceConfig(workspaceSlug, { ...config, attachedDirectories: updated })
  console.log(`[Agent 工作区] 已附加工作区目录: ${directoryPath} → ${workspaceSlug}`)
  return updated
}

export function detachWorkspaceDirectory(workspaceSlug: string, directoryPath: string): string[] {
  const config = readWorkspaceConfig(workspaceSlug)
  const existing = config.attachedDirectories ?? []
  const updated = existing.filter((d) => d !== directoryPath)
  writeWorkspaceConfig(workspaceSlug, { ...config, attachedDirectories: updated })
  console.log(`[Agent 工作区] 已移除工作区目录: ${directoryPath} ← ${workspaceSlug}`)
  return updated
}

// ===== 工作区级附加文件管理 =====

export function getWorkspaceAttachedFiles(workspaceSlug: string): string[] {
  const config = readWorkspaceConfig(workspaceSlug)
  return config.attachedFiles ?? []
}

export function attachWorkspaceFile(workspaceSlug: string, filePath: string): string[] {
  const config = readWorkspaceConfig(workspaceSlug)
  const existing = config.attachedFiles ?? []

  if (existing.includes(filePath)) {
    return existing
  }

  const updated = [...existing, filePath]
  writeWorkspaceConfig(workspaceSlug, { ...config, attachedFiles: updated })
  console.log(`[Agent 工作区] 已附加工作区文件: ${filePath} → ${workspaceSlug}`)
  return updated
}

export function detachWorkspaceFile(workspaceSlug: string, filePath: string): string[] {
  const config = readWorkspaceConfig(workspaceSlug)
  const existing = config.attachedFiles ?? []
  const updated = existing.filter((f) => f !== filePath)
  writeWorkspaceConfig(workspaceSlug, { ...config, attachedFiles: updated })
  console.log(`[Agent 工作区] 已移除工作区文件: ${filePath} ← ${workspaceSlug}`)
  return updated
}
