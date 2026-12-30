/**
 * 工作区配置版本化服务
 *
 * 负责工作区配置的快照、列出、恢复和删除。
 * 快照存储在 ~/.gravitas/agent-workspaces/{slug}/snapshots/ 下。
 */

import { readFileSync, cpSync, existsSync, readdirSync, unlinkSync, rmSync, lstatSync } from 'node:fs'
import { join } from 'node:path'
import { writeJsonFileAtomic } from './safe-file'
import { assertComponent, skillDigest } from './skill-files'
import { installResource } from './resource-install'
import { randomUUID } from 'node:crypto'
import {
  getWorkspaceSnapshotPath,
  getWorkspaceSnapshotsDir,
  getWorkspaceMcpPath, getAgentWorkspacePath, getWorkspaceSkillsDir,
} from './config-paths'
import {
  getWorkspaceMcpConfig,
  getWorkspaceAttachedDirectories,
  getWorkspaceAttachedFiles,
} from './agent-workspace-manager'
import type {
  WorkspaceConfigSnapshot,
  WorkspaceSnapshotConfig,
  CreateWorkspaceSnapshotInput,
  RestoreSnapshotResult,
} from '@gravitas/shared'

/** 单个工作区最大快照数量 */
const MAX_SNAPSHOTS_PER_WORKSPACE = 50
type LocalSnapshot = WorkspaceConfigSnapshot & { tickOrder?: number; deletedSkill?: { slug: string; digest: string } }

function readConfig(slug: string): Record<string, unknown> {
  const file = join(getAgentWorkspacePath(slug), 'config.json')
  const data = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('配置损坏，停止操作')
  return data
}

function withoutSecrets(config: WorkspaceSnapshotConfig['mcpServers']) {
  const clone = structuredClone(config)
  for (const entry of Object.values(clone.servers)) {
    if (entry.auth) delete entry.auth.clientSecret
  }
  return clone
}

/**
 * 创建配置快照
 *
 * 自动读取当前工作区的 MCP 配置、附加目录和附加文件，保存为快照。
 */
export function createWorkspaceSnapshot(
  workspaceSlug: string,
  input: CreateWorkspaceSnapshotInput = {},
  options: { deleting?: string; protect?: string } = {},
): WorkspaceConfigSnapshot {
  assertComponent(workspaceSlug)
  readConfig(workspaceSlug)
  const mcpConfig = withoutSecrets(getWorkspaceMcpConfig(workspaceSlug, true))
  const attachedDirectories = getWorkspaceAttachedDirectories(workspaceSlug)
  const attachedFiles = getWorkspaceAttachedFiles(workspaceSlug)

  const config: WorkspaceSnapshotConfig = {
    mcpServers: mcpConfig,
    attachedDirectories,
    attachedFiles,
  }

  // 同毫秒的快照不能按随机文件名决定去留。旧格式视为该毫秒的首份记录。
  const previous = listWorkspaceSnapshots(workspaceSlug)
  const timestamp = Date.now()
  const sameTick = previous.find(item => item.timestamp === timestamp) as LocalSnapshot | undefined
  const snapshot: LocalSnapshot = {
    id: randomUUID(),
    workspaceSlug,
    timestamp,
    ...(sameTick ? { tickOrder: (sameTick.tickOrder ?? 0) + 1 } : {}),
    description: input.description ?? '',
    triggeredBy: input.triggeredBy ?? 'manual',
    config,
  }

  const path = getWorkspaceSnapshotPath(workspaceSlug, snapshot.id)
  if (options.deleting) {
    assertComponent(options.deleting)
    const source = join(getWorkspaceSkillsDir(workspaceSlug), options.deleting)
    const digest = skillDigest(source)
    cpSync(source, path + '.skill', { recursive: true, force: false, errorOnExist: true })
    if (skillDigest(path + '.skill') !== digest) throw new Error('Skill 备份校验失败，已停止删除')
    snapshot.deletedSkill = { slug: options.deleting, digest }
  }
  writeJsonFileAtomic(path, snapshot, true)
  cleanupOldSnapshots(workspaceSlug, [snapshot, ...previous], snapshot.id, options.protect)

  console.log(`[配置版本化] 已创建工作区快照: ${workspaceSlug}/${snapshot.id}`)
  return snapshot
}

/**
 * 在配置更新前自动创建快照
 *
 * 用于在关键操作（保存 MCP、添加目录等）前自动备份当前配置。
 */
export function autoSnapshotBeforeUpdate(
  workspaceSlug: string,
  actionDescription: string,
): WorkspaceConfigSnapshot {
  return createWorkspaceSnapshot(workspaceSlug, {
    description: `自动快照: ${actionDescription}`,
    triggeredBy: 'pre-update',
  })
}

/**
 * 列出工作区的所有快照
 *
 * 按时间戳降序排列（最新的在前）。
 */
export function listWorkspaceSnapshots(workspaceSlug: string): WorkspaceConfigSnapshot[] {
  assertComponent(workspaceSlug)
  const dir = getWorkspaceSnapshotsDir(workspaceSlug)

  try {
    const entries = readdirSync(dir, { withFileTypes: true })
    const snapshots: LocalSnapshot[] = []

    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue

      try {
        const raw = readFileSync(`${dir}/${entry.name}`, 'utf-8')
        const parsed = JSON.parse(raw) as WorkspaceConfigSnapshot
        // 基本校验
        if (parsed.id && entry.name === parsed.id + '.json' && parsed.workspaceSlug === workspaceSlug && parsed.timestamp) {
          snapshots.push(parsed)
        }
      } catch {
        // 跳过损坏的快照文件
      }
    }

    return snapshots.sort((a, b) => b.timestamp - a.timestamp || (b.tickOrder ?? 0) - (a.tickOrder ?? 0))
  } catch {
    return []
  }
}

/**
 * 获取指定快照
 */
export function getWorkspaceSnapshot(
  workspaceSlug: string,
  snapshotId: string,
): WorkspaceConfigSnapshot | null {
  assertComponent(workspaceSlug)
  assertComponent(snapshotId)
  const path = getWorkspaceSnapshotPath(workspaceSlug, snapshotId)

  if (!existsSync(path)) {
    return null
  }

  try {
    const raw = readFileSync(path, 'utf-8')
    const snapshot = JSON.parse(raw) as LocalSnapshot
    if (snapshot.id !== snapshotId || snapshot.workspaceSlug !== workspaceSlug) return null
    return snapshot
  } catch {
    return null
  }
}

/**
 * 恢复快照
 *
 * 将工作区配置恢复到指定快照的状态。
 * 恢复前会自动创建当前配置的备份快照。
 */
export function restoreWorkspaceSnapshot(
  workspaceSlug: string,
  snapshotId: string,
): RestoreSnapshotResult {
  try {
    const snapshot = getWorkspaceSnapshot(workspaceSlug, snapshotId) as LocalSnapshot | null
    if (!snapshot) throw new Error('快照不存在或归属不匹配')
    const { attachedDirectories, attachedFiles, mcpServers } = snapshot.config
    if (![attachedDirectories, attachedFiles].every(a => Array.isArray(a) && a.every(v => typeof v === 'string'))
      || !mcpServers?.servers || typeof mcpServers.servers !== 'object' || Array.isArray(mcpServers.servers)) {
      throw new Error('快照配置不完整')
    }
    const dir = getAgentWorkspacePath(workspaceSlug)
    const configPath = join(dir, 'config.json')
    const current = readConfig(workspaceSlug)
    const skill = snapshot.deletedSkill
    const source = getWorkspaceSnapshotPath(workspaceSlug, snapshotId) + '.skill'
    let target: string | undefined
    if (skill) {
      assertComponent(skill.slug)
      if (skillDigest(source) !== skill.digest) throw new Error('Skill 备份已变化')
      const active = join(getWorkspaceSkillsDir(workspaceSlug), skill.slug)
      if (lstatSync(join(dir, 'skills-inactive', skill.slug), { throwIfNoEntry: false })
        || (lstatSync(active, { throwIfNoEntry: false }) && skillDigest(active) !== skill.digest)) {
        throw new Error('同名 Skill 已存在，拒绝覆盖')
      }
      if (!existsSync(active)) target = active
    }
    const backup = createWorkspaceSnapshot(workspaceSlug, {
      triggeredBy: 'pre-update', description: '恢复前备份 (目标: ' + snapshotId + ')',
    }, { protect: snapshotId })
    const mcpPath = getWorkspaceMcpPath(workspaceSlug)
    const priorMcp = existsSync(mcpPath) ? JSON.parse(readFileSync(mcpPath, 'utf8')) : undefined
    const hadConfig = existsSync(configPath)
    // 只恢复快照管理的字段，保留当前加密凭据和未纳入快照的扩展字段。
    writeJsonFileAtomic(configPath, { ...current, attachedDirectories, attachedFiles })
    try {
      writeJsonFileAtomic(mcpPath, withoutSecrets(mcpServers))
      if (target) installResource(source, target, () => true)
    } catch (error) {
      if (hadConfig) writeJsonFileAtomic(configPath, current, true)
      else unlinkSync(configPath)
      if (priorMcp) writeJsonFileAtomic(mcpPath, priorMcp, true)
      else rmSync(mcpPath, { force: true })
      throw error
    }
    console.log(`[配置版本化] 已恢复工作区快照: ${workspaceSlug} → ${snapshotId} (备份: ${backup.id})`)
    return {
      success: true,
      snapshotId,
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : '未知错误'
    console.error(`[配置版本化] 恢复快照失败: ${workspaceSlug}/${snapshotId}`, error)
    return {
      success: false,
      snapshotId,
      error: message,
    }
  }
}

/**
 * 删除快照
 */
export function deleteWorkspaceSnapshot(workspaceSlug: string, snapshotId: string): boolean {
  assertComponent(workspaceSlug)
  assertComponent(snapshotId)
  const path = getWorkspaceSnapshotPath(workspaceSlug, snapshotId)

  if (!existsSync(path)) {
    return false
  }

  try {
    unlinkSync(path)
    rmSync(path + '.skill', { recursive: true, force: true })
    console.log(`[配置版本化] 已删除工作区快照: ${workspaceSlug}/${snapshotId}`)
    return true
  } catch (error) {
    console.error(`[配置版本化] 删除快照失败: ${workspaceSlug}/${snapshotId}`, error)
    return false
  }
}

/**
 * 清理旧快照
 *
 * 当快照数量超过 MAX_SNAPSHOTS_PER_WORKSPACE 时，删除最旧的快照。
 * 保留所有手动创建的快照，只删除自动快照。
 */
function cleanupOldSnapshots(workspaceSlug: string, snapshots: WorkspaceConfigSnapshot[], newest: string, protect?: string): void {
  const automatic = snapshots
    .filter(s => s.triggeredBy === 'auto' || s.triggeredBy === 'pre-update')
  let excess = automatic.length - MAX_SNAPSHOTS_PER_WORKSPACE
  for (const item of automatic.reverse()) {
    if (excess <= 0) break
    if (item.id !== newest && item.id !== protect && deleteWorkspaceSnapshot(workspaceSlug, item.id)) excess--
  }
}
