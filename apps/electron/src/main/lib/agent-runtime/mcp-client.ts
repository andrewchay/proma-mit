import { mcpKey, leaseCurrent, mcpSnapshotCurrent } from '../capability-lease'
/**
 * MCP 客户端管理器（Provider-Agnostic Runtime）
 *
 * 负责为工作区中启用的 MCP 服务器建立连接、列出工具并执行工具调用。
 * 每个服务器独立一个 Client + Transport，工具名按 `${serverName}__${toolName}`
 * 命名空间化，避免不同服务器之间重名。
 */

import { randomUUID } from 'node:crypto'
import type { McpConnectionResult, McpServerEntry } from '@gravitas/shared'
import type { ToolResult } from '@gravitas/core'
import type { RuntimeToolDefinition, ToolContext } from './types'
import { createMcpOAuthProvider, type McpOAuthProvider } from './mcp-oauth-provider'
import { getPendingMcpOAuth, registerPendingMcpOAuth } from './mcp-oauth-pending'
import { readTransportPid, snapshotProcessTree, type ReapEvidence } from './mcp-process-reaper'
import { describeMcpToolFailure } from './mcp-tool-outcome'
import {
  beginTrackedAction,
  finishTrackedAction,
  blockIfUnknownAction,
  buildActionKey,
  hashDetail,
  operationDigest,
  listPendingUnknownActions,
  resolveUnknownAction,
} from './unknown-action-store'

// 原指纹仍供历史记录与人工核账使用。服务名和工具名均可改，另按实际目标拦截。
function operationKeys(entry: McpServerEntry | undefined, args: unknown, cwd: string): string[] {
  if (!entry) return []
  let target: unknown
  if (entry.type === 'stdio') {
    target = ['stdio', cwd, entry.command, entry.args ?? []]
  } else {
    if (!entry.url) return []
    const url = new URL(entry.url)
    url.hash = url.username = url.password = ''
    url.searchParams.sort()
    target = url.href
  }
  const keys: string[] = []
  let payload = args ?? {}
  if (args && typeof args === 'object' && !Array.isArray(args)) {
    const { idempotencyKey, idempotency_key, ...fields } = args as Record<string, unknown>
    payload = fields
    for (const id of [idempotencyKey, idempotency_key]) {
      if (typeof id === 'string' && id.trim()) keys.push('mcp-id:' + operationDigest([target, id.trim()]))
    }
  }
  keys.push('mcp-target:' + operationDigest([target, payload]))
  return keys
}

interface ConnectedServer {
  name: string
  closed?: boolean
  client: import('@modelcontextprotocol/sdk/client/index.js').Client
  transport: import('@modelcontextprotocol/sdk/shared/transport.js').Transport
}

const connectionIdentities = new WeakMap<object, string>()

/** MCP 工具执行结果 */
export interface McpToolResult extends ToolResult {}

export interface McpAuthRequiredPayload {
  workspaceSlug: string
  serverName: string
  authorizationUrl?: string
}

export function buildMcpRequestHeaders(entry: McpServerEntry, oauthToken?: string): Record<string, string> {
  const headers = { ...entry.headers }
  const token = entry.auth?.type === 'bearer' ? entry.auth.bearerToken : oauthToken
  if (token) {
    for (const name of Object.keys(headers)) {
      if (name.toLowerCase() === 'authorization') delete headers[name]
    }
    headers.Authorization = `Bearer ${token}`
  }
  return headers
}

/** 设置页只对指定的远端 MCP 做初始化探测，不调用工具。 */
export async function connectRemoteMcpServer(workspaceSlug: string, name: string, entry: McpServerEntry, cwd: string): Promise<McpConnectionResult> {
  const key = mcpKey(workspaceSlug, name)
  const current = leaseCurrent(key)
  const { validateMcpServer } = await import('../mcp-validator')
  const validation = await validateMcpServer(name, entry)
  if (!validation.valid) return { status: 'failed', message: validation.reason ?? 'MCP 配置有误' }
  if (!current() || !mcpSnapshotCurrent(entry, key)) return { status: 'failed', message: 'MCP 授权已变化' }
  let authorizationUrl: string | undefined
  let connectionError: string | undefined
  const manager = new McpClientManager({ [name]: { ...entry, enabled: true } }, cwd, {
    workspaceSlug,
    abortSignal: AbortSignal.timeout(12_000),
    requestTimeoutMs: 12_000,
    onMcpAuthRequired: (payload) => { authorizationUrl = payload.authorizationUrl },
    onConnectionError: (message) => { connectionError = message },
  })
  try {
    await manager.connectAll()
    if (!current()) return { status: 'failed', message: 'MCP 授权已变化' }
    if (manager.isConnected) return { status: 'connected' }
    if (authorizationUrl) return { status: 'authorization_required', authorizationUrl }
    return { status: 'failed', message: connectionError ?? '未能连接 MCP 服务器' }
  } finally {
    await manager.disconnect()
  }
}

/** 把回收证据翻译成日志里能看懂的一句话。 */
function describeReapStatus(evidence: ReapEvidence): string {
  if (evidence.status === 'unavailable') return '无法核验（进程表不可用）'
  if (evidence.status === 'unknown') return `后代退出状态未知，未额外发送终止信号（${evidence.unverified.length} 个进程待核对）`
  if (evidence.skippedReused.length > 0) {
    return `未确认，仍有 ${evidence.survivors.length} 个进程存活（已跳过 ${evidence.skippedReused.length} 个 PID 被复用的目标）`
  }
  return `未确认，仍有 ${evidence.survivors.length} 个进程存活`
}

export class McpClientManager {
  private servers: ConnectedServer[] = []
  private readonly leases = new Map<string, () => boolean>()
  private available(name: string) {
    return !this.disconnected && (this.leases.get(name)?.() ?? true)
  }
  private abortSignal?: AbortSignal
  private disconnected = false
  /** 最近一次 disconnect 的进程树回收证据，供审计与测试读取。 */
  private reapEvidence: ReapEvidence[] = []

  constructor(
    private readonly configs: Record<string, McpServerEntry>,
    private readonly cwd: string,
    private readonly options?: {
      abortSignal?: AbortSignal
      requestTimeoutMs?: number
      workspaceSlug?: string
      onMcpAuthRequired?: (payload: McpAuthRequiredPayload) => void
      onConnectionError?: (message: string) => void
      /** 是否在 session abort 时自动断开连接（跨 session 缓存时应设为 false） */
      disconnectOnAbort?: boolean
    },
  ) {
    if (options?.workspaceSlug) for (const name of Object.keys(configs)) {
      const key = mcpKey(options.workspaceSlug, name)
      this.leases.set(name, mcpSnapshotCurrent(configs[name]!, key) ? leaseCurrent(key) : () => false)
    }
    this.abortSignal = options?.abortSignal
    if (options?.disconnectOnAbort !== false) {
      this.abortSignal?.addEventListener('abort', () => {
        void this.disconnect().catch((error: unknown) => console.warn('[MCP 客户端] 中止后清理失败:', error))
      }, { once: true })
    }
  }

  /**
   * 连接所有启用的 MCP 服务器
   *
   * 单个服务器连接失败不会影响其他服务器，失败信息会打印到日志。
   * 已连接过的实例会跳过，支持跨 session 缓存复用。
   */
  async connectAll(): Promise<void> {
    const entries = Object.entries(this.configs).filter(([, entry]) => entry.enabled)
    if (entries.length === 0) return
    if (this.servers.length > 0) {
      // 已连接，仅检查配置是否变化；简单复用当前连接
      return
    }

    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')

    for (const [name, entry] of entries) {
      if (this.abortSignal?.aborted) break
      if (!this.available(name)) continue
      let transport: import('@modelcontextprotocol/sdk/shared/transport.js').Transport | undefined
      const workspaceSlug = this.options?.workspaceSlug
      const authProvider = workspaceSlug ? createMcpOAuthProvider(workspaceSlug, name, entry) : undefined
      const configKey = authProvider?.configKey
      const pending = authProvider && workspaceSlug ? getPendingMcpOAuth(workspaceSlug, name) : undefined
      if (workspaceSlug && configKey && pending?.authorizationUrl && pending.configKey === configKey) {
        this.options?.onMcpAuthRequired?.({ workspaceSlug, serverName: name, authorizationUrl: pending.authorizationUrl })
        continue
      }
      try {
        transport = await this.createTransport(name, entry, authProvider)
        if (!this.available(name)) throw new Error('MCP 授权已变化')
        const client = new Client(
          { name: `proma-runtime-${sanitizeMcpToolName(name)}`, version: '0.1.0' },
          { capabilities: {} },
        )
        const server: ConnectedServer = { name, client, transport }
        client.onclose = () => { server.closed = true }
        client.onerror = (error) => console.warn(`[MCP 客户端] 服务器 ${name} 连接错误:`, error.message)
        await client.connect(transport, { signal: this.abortSignal })
        this.abortSignal?.throwIfAborted()
        if (!this.available(name)) throw new Error('MCP 授权已变化')
        this.servers.push(server)
        console.log(`[MCP 客户端] 已连接服务器: ${name}`)
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        await transport?.close().catch(() => undefined)
        const authorizationUrl = authProvider?.authorizationUrl
        if (authorizationUrl && workspaceSlug && configKey && transport && 'finishAuth' in transport && typeof transport.finishAuth === 'function') {
          const active = getPendingMcpOAuth(workspaceSlug, name)
          if (active?.configKey === configKey && active.authorizationUrl) {
            this.options?.onMcpAuthRequired?.({ workspaceSlug, serverName: name, authorizationUrl: active.authorizationUrl })
            continue
          }
          const finishAuth = transport.finishAuth.bind(transport) as (code: string) => Promise<void>
          registerPendingMcpOAuth(workspaceSlug, name, authProvider.state(), finishAuth, { authorizationUrl, configKey })
          this.options?.onMcpAuthRequired?.({ workspaceSlug, serverName: name, authorizationUrl })
          continue
        }
        this.options?.onConnectionError?.(message)
        console.error(`[MCP 客户端] 连接服务器 ${name} 失败:`, message)
      }
    }
  }

  /**
   * 列出所有已连接服务器的工具，并转换为 RuntimeToolDefinition
   */
  async listAllTools(abortSignal?: AbortSignal): Promise<RuntimeToolDefinition[]> {
    const tools: RuntimeToolDefinition[] = []
    const owners = new Map<RuntimeToolDefinition, string>()
    for (const server of this.servers) {
      if ((abortSignal ?? this.abortSignal)?.aborted) break
      if (server.closed || !this.available(server.name)) continue
      try {
        const result = await server.client.listTools(undefined, { signal: abortSignal ?? this.abortSignal })
        if (!this.available(server.name)) continue
        for (const tool of result.tools) {
          const namespacedName = sanitizeMcpToolName(`mcp__${server.name}__${tool.name}`)
          const definition: RuntimeToolDefinition = {
            name: namespacedName,
            description: tool.description ?? `${server.name} 的 ${tool.name} 工具`,
            parameters: (tool.inputSchema as RuntimeToolDefinition['parameters']) ?? {
              type: 'object',
              properties: {},
            },
            execute: async (input: unknown, ctx: ToolContext): Promise<ToolResult> => {
              return this.executeTool(server.name, tool.name, input, ctx)
            },
          }
          owners.set(definition, server.name)
          tools.push(definition)
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        console.error(`[MCP 客户端] 列出服务器 ${server.name} 工具失败:`, message)
      }
    }
    // 规范化后重名时两端都不暴露，禁止按连接顺序选择目标。
    const names = new Map<string, number>()
    for (const tool of tools) names.set(tool.name, (names.get(tool.name) ?? 0) + 1)
    return tools.filter(tool => names.get(tool.name) === 1 && this.available(owners.get(tool)!))
  }

  /**
   * 执行指定 MCP 工具
   *
   * @param serverName 服务器名称（命名空间前缀）
   * @param toolName 原始工具名
   * @param args 工具参数
   * @param ctx 工具执行上下文
   */
  async executeTool(
    serverName: string,
    toolName: string,
    args: unknown,
    ctx: ToolContext,
  ): Promise<ToolResult> {
    if (ctx.abortSignal?.aborted) {
      return { content: '操作已中止', isError: true, toolCallId: '' }
    }

    const server = this.servers.find((s) => s.name === serverName && !s.closed && this.available(s.name))
    if (!server) {
      return { content: `MCP 服务器未连接: ${serverName}`, isError: true, toolCallId: '' }
    }

    // 同一个工具 + 同一组参数在结果确认前不允许重复调用。
    const argumentHash = hashDetail(args ?? {})
    const actionKey = buildActionKey(`mcp:${serverName}__${toolName}`, argumentHash)
    // 旧版只有参数摘要和服务别名，无法证明换名后目标不同，先要求核实旧记录。
    const legacy = this.configs[serverName] && (await listPendingUnknownActions(ctx.sessionId)).find(record =>
      !record.detail.operationKeys && record.actionKey.startsWith('mcp:') && record.actionKey.endsWith(':' + argumentHash))
    const blocked = await blockIfUnknownAction({
      sessionId: ctx.sessionId,
      tool: `MCP 工具 ${serverName}__${toolName}`,
      actionKey: legacy?.actionKey ?? actionKey,
      confirmHint: '请先核对目标系统的实际状态，并由用户决定是否继续。',
    })
    if (blocked) {
      return { content: blocked, isError: true, toolCallId: '' }
    }

    // SDK 会在 callTool 发送请求前执行同一只读守卫；提前复用可避免产生假的未知动作。
    // 该运行时方法在 SDK 类型中标为 private，因此这里只声明实际读取的最小接口。
    const clientTaskGuard = server.client as unknown as { isToolTaskRequired?: (name: string) => boolean }
    if (clientTaskGuard.isToolTaskRequired?.(toolName) === true) {
      return {
        content: `MCP 工具 ${serverName}__${toolName} 未执行：该工具要求任务式执行，本次未发送请求；请改用支持任务的 MCP 调用方式。`,
        isError: true,
        toolCallId: '',
      }
    }

    const tracked = await beginTrackedAction({
      sessionId: ctx.sessionId,
      tool: `MCP 工具 ${serverName}__${toolName}`,
      actionKey,
      operationKeys: operationKeys(this.configs[serverName], args, this.cwd),
      detail: { server: serverName, tool: toolName },
      reason: '动作已登记，结果待确认',
    })
    if (!tracked) return { content: '同一动作正在执行或等待核对，禁止重复派发', isError: true, toolCallId: '' }

    if (!this.available(serverName) || ctx.abortSignal?.aborted) {
      const reason = '发送前权限已撤回或执行已停止，未发送请求'
      await finishTrackedAction(tracked, false, reason)
      await resolveUnknownAction({ sessionId: ctx.sessionId, id: tracked.id, resolution: reason })
      return { content: reason, isError: true, toolCallId: '' }
    }
    try {
      const result = await server.client.callTool(
        { name: toolName, arguments: args as Record<string, unknown> },
        undefined,
        { signal: ctx.abortSignal },
      )
      if (!this.available(serverName)) throw new Error('MCP 授权已变化')
      if (result.isError === true) throw new Error(`MCP 服务报告工具执行错误：${this.serializeResult(result)}`)
      await finishTrackedAction(tracked, true)
      if (!this.available(serverName)) return { content: 'MCP 授权已变化，已丢弃响应', isError: true, toolCallId: '' }
      return { content: this.serializeResult(result), isError: false, toolCallId: '' }
    } catch (thrown) {
      // 除明确的 Method not found 外，派发后的异常都不能证明没有副作用。
      const failure = describeMcpToolFailure(`${serverName}__${toolName}`, this.available(serverName) ? thrown : new Error('MCP 授权已变化，结果待核对'))
      console.warn(`[MCP 客户端] 工具调用${failure.outcome === 'unknown' ? '结果未知' : '未执行'}: ${failure.reason}`)
      await finishTrackedAction(tracked, false, failure.reason)
      if (failure.outcome === 'not_applied') {
        await resolveUnknownAction({
          sessionId: ctx.sessionId,
          id: tracked.id,
          resolution: `MCP 服务端明确返回 Method not found，本次未执行：${failure.reason}`,
        })
      }
      return { content: this.available(serverName) ? failure.message : 'MCP 授权已变化，结果待核对', isError: true, toolCallId: '' }
    }
  }

  /** 断开所有 MCP 服务器连接；stdio 服务端额外回收其进程树。 */
  async disconnect(): Promise<void> {
    if (this.disconnected) return
    this.disconnected = true
    for (const server of this.servers) {
      // 顺序关键：先在父进程仍存活时快照后代，再 close()。
      // 父进程一旦死掉，后代会被 reparent 到 pid 1，ppid 链断裂后再枚举就找不到了。
      const pid = readTransportPid(server.transport)
      // 仅用于提示待核对的后代；快照本身不能证明关闭后的归属或退出。
      const snapshot = pid ? await snapshotProcessTree(pid) : undefined
      try {
        await server.client.close()
      } catch (err) {
        console.warn(`[MCP 客户端] 断开服务器 ${server.name} 时出错:`, err)
      }
      if (pid) {
        // 仅凭 PID 和秒级启动时间无法安全确认进程身份；不向快照进程额外发信号。
        // close() 由 SDK 处理直接子进程，后代可能已重挂载或在快照后派生，不能声称已清理。
        const evidence: ReapEvidence = {
          rootPid: pid,
          targeted: [],
          signals: [],
          survivors: [],
          skippedReused: [],
          unverified: snapshot ? [...snapshot.descendants, pid] : [],
          status: snapshot ? 'unknown' : 'unavailable',
          identity: 'unverified',
        }
        this.reapEvidence.push(evidence)
        console.warn(`[MCP 客户端] 服务器 ${server.name} 进程树回收${describeReapStatus(evidence)}，pid=${pid}`)
      }
    }
    this.servers = []
  }

  /** 读取最近一次断开的进程树回收证据（只读快照）。 */
  getReapEvidence(): ReapEvidence[] {
    return [...this.reapEvidence]
  }

  /**
   * 列出所有已连接服务器提供的资源
   */
  async listAllResources(abortSignal?: AbortSignal): Promise<Array<{ server: string; resources: unknown[] }>> {
    const result: Array<{ server: string; resources: unknown[] }> = []
    for (const server of this.servers) {
      if ((abortSignal ?? this.abortSignal)?.aborted) break
      if (server.closed || !this.available(server.name)) continue
      try {
        const response = await server.client.listResources()
        if (!this.available(server.name)) continue
        result.push({ server: server.name, resources: response.resources as unknown[] })
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        console.error(`[MCP 客户端] 列出服务器 ${server.name} 资源失败:`, message)
      }
    }
    return result.filter(item => this.available(item.server))
  }

  /** 连接代次绑定具体 transport；重连后旧来源必须重新注册。 */
  getConnectionIdentity(serverName: string): string | undefined {
    const server = this.servers.find(item => item.name === serverName && this.available(item.name))
    if (!server) return undefined
    let identity = connectionIdentities.get(server.transport)
    if (!identity) {
      identity = randomUUID()
      connectionIdentities.set(server.transport, identity)
    }
    return identity
  }

  /** 只从指定服务器读取，供工作台连接器避免同 URI 跨账户串用。 */
  async readResourceFromServer(serverName: string, uri: string, abortSignal?: AbortSignal, strictText = false): Promise<{ server: string; content: string; mimeType?: string } | undefined> {
    const server = this.servers.find(item => item.name === serverName && this.available(item.name))
    if (!server || server.closed || (abortSignal ?? this.abortSignal)?.aborted) return undefined
    try {
      const response = await server.client.readResource({ uri })
      if (!this.available(serverName)) return undefined
      if (strictText) {
        const contents = response.contents
        const item = contents?.[0]
        if (!Array.isArray(contents) || contents.length !== 1 || !item || item.uri !== uri
          || 'blob' in item || typeof item.text !== 'string') return undefined
      }
      for (const item of (response.contents ?? []) as Array<unknown>) {
        if (!item || typeof item !== 'object') continue
        const obj = item as Record<string, unknown>
        if (typeof obj.text === 'string') {
          return { server: server.name, content: obj.text, mimeType: typeof obj.mimeType === 'string' ? obj.mimeType : undefined }
        }
        if (typeof obj.blob === 'string') {
          return { server: server.name, content: obj.blob, mimeType: typeof obj.mimeType === 'string' ? obj.mimeType : 'application/octet-stream' }
        }
      }
    } catch (err) {
      if (strictText) return undefined // 资源地址或错误中可能包含凭证
      const message = err instanceof Error ? err.message : String(err)
      console.warn(`[MCP 客户端] 从服务器 ${server.name} 读取资源 ${uri} 失败:`, message)
    }
    return undefined
  }

  /** 旧 Agent 工具保留按服务器顺序尝试；新工作台来源使用 readResourceFromServer。 */
  async readResource(uri: string, abortSignal?: AbortSignal): Promise<{ server: string; content: string; mimeType?: string } | undefined> {
    for (const server of this.servers) {
      const result = await this.readResourceFromServer(server.name, uri, abortSignal)
      if (result) return result
      if ((abortSignal ?? this.abortSignal)?.aborted) break
    }
    return undefined
  }

  /** 失效连接不再提供给新会话；已有会话仍可使用其余连接。 */
  get hasClosedConnection(): boolean {
    return this.disconnected || this.servers.some(server => server.closed || !this.available(server.name))
  }

  /** 当前是否已连接任意服务器 */
  get isConnected(): boolean {
    return this.servers.some(server => !server.closed && this.available(server.name))
  }

  /** 根据配置创建对应传输层 */
  private async createTransport(
    name: string,
    entry: McpServerEntry,
    authProvider?: McpOAuthProvider,
  ): Promise<import('@modelcontextprotocol/sdk/shared/transport.js').Transport> {
    if (entry.type === 'stdio') {
      if (!entry.command) throw new Error(`MCP 服务器 ${name} 缺少 command`)
      const { StdioClientTransport, getDefaultEnvironment } = await import('@modelcontextprotocol/sdk/client/stdio.js')
      if (process.platform === 'darwin') {
        const { ManagedMcpStdioTransport } = await import('./mcp-managed-transport')
        return new ManagedMcpStdioTransport({
          command: entry.command,
          args: entry.args,
          cwd: this.cwd,
          env: { ...getDefaultEnvironment(), ...entry.env },
        })
      }
      return new StdioClientTransport({
        command: entry.command,
        args: entry.args,
        env: entry.env,
        cwd: this.cwd,
        stderr: 'pipe',
      })
    }

    const headers = buildMcpRequestHeaders(entry)
    // SDK 将 requestInit 用于 OAuth discovery。配置头仅发送给 MCP 服务本身。
    const request = (url: URL) => (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const target = new URL(input instanceof Request ? input.url : input)
      const merged = new Headers(input instanceof Request ? input.headers : undefined)
      new Headers(init?.headers).forEach((value, name) => merged.set(name, value))
      const isSseMessage = entry.type === 'sse' && target.origin === url.origin
        && init?.method === 'POST' && merged.get('content-type') === 'application/json'
        && typeof init.body === 'string' && init.body.includes('"jsonrpc":"2.0"')
      const isMcpRequest = target.href === url.href || isSseMessage
      if (isMcpRequest) {
        for (const [name, value] of Object.entries(headers)) merged.set(name, value)
      }
      const signals = [init?.signal, isMcpRequest ? this.abortSignal : undefined,
        this.options?.requestTimeoutMs ? AbortSignal.timeout(this.options.requestTimeoutMs) : undefined]
        .filter((signal): signal is AbortSignal => Boolean(signal))
      return fetch(input, { ...init, headers: merged, ...(signals.length ? { signal: AbortSignal.any(signals) } : {}) })
    }

    if (entry.type === 'sse') {
      if (!entry.url) throw new Error(`MCP 服务器 ${name} 缺少 url`)
      const { SSEClientTransport } = await import('@modelcontextprotocol/sdk/client/sse.js')
      const url = new URL(entry.url)
      return new SSEClientTransport(url, {
        authProvider,
        fetch: request(url),
      })
    }

    if (entry.type === 'http') {
      if (!entry.url) throw new Error(`MCP 服务器 ${name} 缺少 url`)
      const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js')
      const url = new URL(entry.url)
      return new StreamableHTTPClientTransport(url, {
        authProvider,
        fetch: request(url),
      })
    }

    throw new Error(`不支持的 MCP 传输类型: ${(entry as { type: string }).type}`)
  }

  /** 将 MCP 工具结果序列化为文本 */
  private serializeResult(result: unknown): string {
    if (!result || typeof result !== 'object') return String(result ?? '')
    const content = (result as { content?: unknown }).content
    if (!content) return JSON.stringify(result, null, 2)

    if (Array.isArray(content)) {
      return content
        .map((item) => {
          if (item && typeof item === 'object' && 'text' in item) return String((item as { text: unknown }).text)
          return JSON.stringify(item)
        })
        .join('\n')
    }

    return JSON.stringify(content, null, 2)
  }
}

/**
 * 规范化 MCP 工具名，使其符合 OpenAI function name 规则。
 *
 * OpenAI/DeepSeek 要求 function name 只能包含 [a-zA-Z0-9_-]，且长度不超过 64。
 * 这里把非法字符替换为下划线，并截断超长部分。
 *
 * 注意：不合并连续下划线，以保证 `mcp__${server}__${tool}` 命名空间前缀
 * （`mcp__`）在清洗后仍然可被识别。
 */
export function sanitizeMcpToolName(name: string): string {
  const sanitized = name.replace(/[^a-zA-Z0-9_-]/g, '_')
  if (sanitized.length <= 64) return sanitized
  // 超长时保留前缀和尾部，中间用哈希摘要避免碰撞
  const hash = Array.from(name)
    .reduce((acc, c) => ((acc << 5) - acc + c.charCodeAt(0)) | 0, 0)
    .toString(36)
    .replace(/-/g, '0')
  const suffix = `_${hash}`
  return sanitized.slice(0, 64 - suffix.length) + suffix
}
