import { mcpKey, mcpSnapshotCurrent } from '../capability-lease'
/**
 * MCP 客户端跨会话缓存
 *
 * Provider-Agnostic Runtime 每次会话都新建 McpClientManager 会导致：
 * 1. 每个会话都要重新建立 SSE/HTTP 连接，耗时且浪费；
 * 2. OAuth token 每次都要从磁盘读取。
 *
 * 本缓存按 workspaceSlug + 配置指纹复用已连接的 McpClientManager，
 * 最后一次使用后 5 分钟自动断开，避免长期占用。
 */

import type { McpServerEntry } from '@gravitas/shared'
import { McpClientManager, type McpAuthRequiredPayload } from './mcp-client'

interface CachedEntry {
  key: string
  manager: McpClientManager
  configsHash: string
  leases: number
  ttlTimer?: ReturnType<typeof setTimeout>
}

const cache = new Map<string, CachedEntry>()
const TTL_MS = 5 * 60 * 1000

function hashConfigs(configs: Record<string, McpServerEntry>): string {
  // 按名称排序后序列化，保证相同配置得到相同指纹
  const entries = Object.entries(configs).sort(([a], [b]) => a.localeCompare(b))
  return JSON.stringify(entries)
}

function disconnectEntry(entry: CachedEntry): void {
  void entry.manager.disconnect().catch((error: unknown) => {
    console.warn('[MCP 客户端缓存] 断开连接失败:', error)
  })
}

/** 使用期间不计空闲时间，最后一个会话归还后才开始倒计时。 */
function acquireLease(entry: CachedEntry) {
  clearTimeout(entry.ttlTimer)
  entry.leases++
  let released = false
  return {
    manager: entry.manager,
    release(options?: { disconnectIfIdle: boolean }) {
      if (released) return
      released = true
      entry.leases--
      if (entry.leases) return
      if (cache.get(entry.key) !== entry) {
        disconnectEntry(entry)
        return
      }
      // 工作台撤销资源时不保留空闲连接，普通 Agent 会话仍沿用缓存。
      if (options?.disconnectIfIdle) {
        cache.delete(entry.key)
        disconnectEntry(entry)
        return
      }
      entry.ttlTimer = setTimeout(() => {
        if (entry.leases || cache.get(entry.key) !== entry) return
        cache.delete(entry.key)
        disconnectEntry(entry)
      }, TTL_MS)
    },
  }
}

/**
 * 获取或创建 McpClientManager
 *
 * 返回 manager 与 release 函数；调用方必须在会话结束时调用 release。
 * 缓存中的 manager 不会随 session abort 断开，生命周期由缓存管理。
 */
export async function acquireMcpClientManager(
  workspaceSlug: string,
  configs: Record<string, McpServerEntry>,
  cwd: string,
  options: {
    leaseRevision?: string
    onMcpAuthRequired?: (payload: McpAuthRequiredPayload) => void
  },
): Promise<{ manager: McpClientManager; release: (options?: { disconnectIfIdle: boolean }) => void }> {
  configs = Object.fromEntries(Object.entries(configs).filter(([name, entry]) =>
    mcpSnapshotCurrent(entry, mcpKey(workspaceSlug, name))))
  // Pi 按服务并行租用，工作目录或服务集合不同的连接不能相互替换。
  const key = JSON.stringify([workspaceSlug, cwd, Object.keys(configs).sort(), options.leaseRevision !== undefined])
  const configsHash = JSON.stringify([hashConfigs(configs), options.leaseRevision])
  const existing = cache.get(key)

  if (existing && existing.configsHash === configsHash && !existing.manager.hasClosedConnection) {
    return acquireLease(existing)
  }

  // 淘汰旧连接时保留仍有会话使用的租约。
  if (existing) {
    clearTimeout(existing.ttlTimer)
    cache.delete(key)
    if (!existing.leases) disconnectEntry(existing)
  }

  let incomplete = false
  const manager = new McpClientManager(configs, cwd, {
    workspaceSlug,
    onMcpAuthRequired: (payload) => {
      incomplete = true
      options.onMcpAuthRequired?.(payload)
    },
    onConnectionError: () => { incomplete = true },
    disconnectOnAbort: false,
  })
  await manager.connectAll()
  if (incomplete || !manager.isConnected) {
    return { manager, release: () => { void manager.disconnect().catch(() => undefined) } }
  }

  // 并发初始化可能已有会话先完成，不能覆盖正在使用的管理器。
  const current = cache.get(key)
  if (current) {
    if (current.configsHash !== configsHash || current.manager.hasClosedConnection) {
      return { manager, release: () => { void manager.disconnect().catch(() => undefined) } }
    }
    void manager.disconnect().catch(() => undefined)
    return acquireLease(current)
  }
  const entry: CachedEntry = { key, manager, configsHash, leases: 0 }
  cache.set(key, entry)
  return acquireLease(entry)
}

/** 清空所有缓存并断开连接（主要用于测试或退出） */
export async function clearMcpClientCache(): Promise<void> {
  for (const [, entry] of cache) {
    clearTimeout(entry.ttlTimer)
    await entry.manager.disconnect().catch(() => { /* ignore */ })
  }
  cache.clear()
}
