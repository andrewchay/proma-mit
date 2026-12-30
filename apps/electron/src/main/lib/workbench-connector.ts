import { statSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import type { WorkbenchReading, WorkbenchResource, WorkbenchScope } from '@gravitas/shared'
import { getAgentWorkspace, getWorkspaceMcpConfig } from './agent-workspace-manager'
import { getAgentWorkspacePath, getWorkspaceMcpPath } from './config-paths'
import { acquireMcpClientManager } from './agent-runtime/mcp-client-cache'
import { listMcpResourcesForServer, registerMcpResourceSource, readMcpResourceSource, forgetMcpResourceSource } from './mcp-resource-source-service'
import { digest, readingRows } from './workbench-file-source'

function settings(workspaceId: string) {
  const workspace = getAgentWorkspace(workspaceId)
  if (!workspace) throw new Error('工作区已不可用')
  return { slug: workspace.slug, servers: getWorkspaceMcpConfig(workspace.slug).servers }
}

export function enabledResourceServers(workspaceId: string): WorkbenchResource[] {
  return Object.entries(settings(workspaceId).servers)
    .filter(([, server]) => server.enabled)
    .map(([id]) => ({ id, label: id }))
}

// 配置撤销后即使逐字恢复，也必须重新选择资源，不能复活旧快照。
function resourceRevision(slug: string, config: unknown) {
  const stat = statSync(getWorkspaceMcpPath(slug), { bigint: true })
  return digest(JSON.stringify([config, String(stat.ino), String(stat.ctimeNs)]))
}

/** 仅为用户点选的一台服务租用连接。URI、配置和连接身份不跨 IPC。 */
export async function connectResourceList(scope: WorkbenchScope, server: string) {
  const { slug, servers } = settings(scope.workspaceId)
  const config = Object.hasOwn(servers, server) && servers[server]
  if (!config || !config.enabled) throw new Error('连接器尚未启用')
  const revision = resourceRevision(slug, config)
  const { manager, release: releaseLease } = await acquireMcpClientManager(slug, { [server]: config }, getAgentWorkspacePath(slug), { leaseRevision: revision })
  let state: 'active' | 'handoff' | 'closed' = 'active'
  const release = (mode: 'handoff' | 'closed' = 'closed') => {
    if (state !== 'active') return
    state = mode
    releaseLease({ disconnectIfIdle: mode === 'closed' })
  }
  try {
    const identity = manager.getConnectionIdentity(server)
    const check = () => {
      if (state === 'closed') throw new Error('资源连接已断开，请重新选择')
      const current = settings(scope.workspaceId)
      const active = current.servers[server]
      if (current.slug !== slug || !active?.enabled || resourceRevision(slug, active) !== revision
        || !identity || manager.hasClosedConnection || manager.getConnectionIdentity(server) !== identity) {
        throw new Error('连接或授权已变化，请刷新资源列表')
      }
    }
    check()
    const entries = (await listMcpResourcesForServer(manager, server)).slice(0, 100)
    check()
    const choices = entries.map((item, index) => ({
      id: randomUUID(),
      label: item.name && item.name !== item.uri && !item.name.includes('://') ? item.name.slice(0, 120) : `资源 ${index + 1}`,
    }))
    // 切换到 Agent 时可继续核验冻结正文，但不得再发起或接收资源读取。
    const checkRead = () => {
      if (state !== 'active') throw new Error('资源连接已断开，请重新选择')
      check()
    }
    async function read(id: string): Promise<WorkbenchReading> {
      checkRead()
      const index = choices.findIndex(c => c.id === id)
      if (index < 0) throw new Error('请选择列表中的资源')
      const uri = entries[index]!.uri
      const sourceId = randomUUID()
      try {
        await registerMcpResourceSource(manager, {
          sourceId, server, uri, workspaceId: scope.workspaceId, projectId: scope.projectId, policyRevision: revision,
        })
        checkRead()
        const result = await readMcpResourceSource(manager, sourceId)
        checkRead()
        if (result.mimeType && !/^(text\/|application\/(?:json|xml|[\w-]+\+json)\b)/i.test(result.mimeType)) throw new Error('当前仅支持文本资源')
        if (result.content.length > 2_000_000) throw new Error('资源过大，请在来源中缩小范围')
        const parsed = readingRows()
        parsed.lines(result.content)
        if (!parsed.rows.length) throw new Error('没有可读正文')
        return {
          kind: 'connector', label: server + ' · ' + choices[index]!.label, rows: parsed.rows,
          snapshot: { ...result.snapshot, sourceId: digest(JSON.stringify([server, uri, revision])),
            coverage: 'partial', missingReasons: ['仅包含资源文字', ...parsed.gaps] },
        }
      } finally { forgetMcpResourceSource(sourceId) }
    }
    return { choices, read, check, release }
  } catch (error) {
    release()
    throw error
  }
}
