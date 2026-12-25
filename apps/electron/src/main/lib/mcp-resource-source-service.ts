/**
 * G50 MCP 只读资源来源。
 * 服务器、账号、工作区和授权记录共同约束 list/read；旧客户端的跨服务器 URI 猜测不进入此路径。
 */
import { createHash, randomUUID } from 'node:crypto'
import type { Snapshot, SourceRef } from '@gravitas/shared'
import { resolveSourceContract, type SourceContractScope } from './source-contract-service'

export interface McpResourceDescriptor {
  uri: string
  name?: string
  mimeType?: string
}

export interface McpResourceManager {
  listAllResources(signal?: AbortSignal): Promise<Array<{ server: string; resources: unknown[] }>>
  readResourceFromServer?(server: string, uri: string, signal?: AbortSignal, strictText?: boolean): Promise<{ content: string; mimeType?: string } | undefined>
  /** 可选但实际客户端应实现：同一服务器重连后必须得到新的连接代次。 */
  getConnectionIdentity?(server: string): string | undefined
}

export interface RegisterMcpResourceSourceInput {
  sourceId: string
  server: string
  uri: string
  workspaceId: string
  projectId?: string
  accountRef?: string
  policyRevision: string
}

interface RegisteredSource {
  source: SourceRef
  server: string
  uri: string
  scope: SourceContractScope
  active: boolean
  manager: McpResourceManager
  connectionIdentity?: string
}

export interface McpResourceReadResult {
  source: SourceRef
  snapshot: Snapshot
  content: string
  mimeType?: string
}

const registrations = new Map<string, RegisteredSource>()

function descriptor(value: unknown): McpResourceDescriptor | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const item = value as Record<string, unknown>
  if (typeof item.uri !== 'string' || !item.uri) return null
  return {
    uri: item.uri,
    name: typeof item.name === 'string' ? item.name : undefined,
    mimeType: typeof item.mimeType === 'string' ? item.mimeType : undefined,
  }
}

export async function listMcpResourcesForServer(
  manager: McpResourceManager,
  server: string,
): Promise<McpResourceDescriptor[]> {
  const groups = await manager.listAllResources()
  return (groups.find(group => group.server === server)?.resources ?? [])
    .map(descriptor)
    .filter((item): item is McpResourceDescriptor => item !== null)
}

function assertRegistered(sourceId: string): RegisteredSource {
  const registration = registrations.get(sourceId)
  if (!registration) throw new Error('MCP 资源来源未注册')
  if (!registration.active) throw new Error('MCP 来源授权已撤销')
  // 每次新读取都重查项目与工作区绑定，旧授权记录不覆盖实时撤权。
  resolveSourceContract(
    { source: registration.source }, registration.scope,
    { state: 'active', currentPolicyRevision: registration.source.policyRevision },
  )
  return registration
}

function assertConnection(registration: RegisteredSource, manager: McpResourceManager): void {
  if (registration.manager !== manager) throw new Error('MCP 连接实例与注册来源不一致')
  const currentIdentity = manager.getConnectionIdentity?.(registration.server)
  if (currentIdentity !== registration.connectionIdentity) throw new Error('MCP 连接已更换，请重新注册来源')
}

export async function registerMcpResourceSource(
  manager: McpResourceManager,
  input: RegisterMcpResourceSourceInput,
): Promise<SourceRef> {
  if (!input.sourceId.trim() || !input.server.trim() || !input.uri.trim()) throw new Error('MCP 来源、服务器和 URI 不能为空')
  const source: SourceRef = {
    sourceId: input.sourceId, kind: 'connector', workspaceId: input.workspaceId,
    projectId: input.projectId, accountRef: input.accountRef,
    capabilities: ['describe', 'read'], policyRevision: input.policyRevision,
  }
  const scope = { workspaceId: input.workspaceId, projectId: input.projectId }
  resolveSourceContract({ source }, scope, { state: 'active', currentPolicyRevision: input.policyRevision })
  const connectionIdentity = manager.getConnectionIdentity?.(input.server)
  const previous = registrations.get(input.sourceId)
  const wasActive = previous?.active
  const resources = await listMcpResourcesForServer(manager, input.server)
  if (manager.getConnectionIdentity?.(input.server) !== connectionIdentity) throw new Error('MCP 连接已更换，请重新注册来源')
  if (registrations.get(input.sourceId) !== previous || previous?.active !== wasActive) throw new Error('MCP 来源注册已变化，请重新确认')
  resolveSourceContract({ source }, scope, { state: 'active', currentPolicyRevision: source.policyRevision })
  if (!resources.some(resource => resource.uri === input.uri)) throw new Error('指定服务器没有声明该资源 URI')
  registrations.set(input.sourceId, {
    source, server: input.server, uri: input.uri, scope, active: true,
    manager, connectionIdentity,
  })
  return source
}

export async function readMcpResourceSource(
  manager: McpResourceManager,
  sourceId: string,
): Promise<McpResourceReadResult> {
  const registration = assertRegistered(sourceId)
  assertConnection(registration, manager)
  if (!manager.readResourceFromServer) throw new Error('当前 MCP 客户端不支持按服务器隔离读取')
  const result = await manager.readResourceFromServer(registration.server, registration.uri, undefined, true)
  // 在途请求可能跨越撤权、解绑或重连；返回正文前必须再次验权。
  if (assertRegistered(sourceId) !== registration) throw new Error('MCP 来源已更换，请重新读取')
  assertConnection(registration, manager)
  if (!result) throw new Error('MCP 资源当前不可读取')
  const capturedAt = Date.now()
  const contentDigest = createHash('sha256').update(result.content).digest('hex')
  const version = createHash('sha256').update(JSON.stringify([registration.server, registration.uri, contentDigest, result.mimeType])).digest('hex')
  return {
    source: registration.source,
    snapshot: {
      snapshotId: randomUUID(), sourceId, capturedAt, version,
      filterDigest: createHash('sha256').update(`${registration.server}:${registration.uri}`).digest('hex'),
      contentDigest, coverage: 'complete', missingReasons: [],
    },
    content: result.content,
    mimeType: result.mimeType,
  }
}

export function revokeMcpResourceSource(sourceId: string): boolean {
  const registration = registrations.get(sourceId)
  if (!registration) return false
  registration.active = false
  return true
}

/** 一次性工作台读取结束时释放 URI 与客户端引用。 */
export function forgetMcpResourceSource(sourceId: string): void {
  registrations.delete(sourceId)
}
