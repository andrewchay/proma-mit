/**
 * MCP OAuth Client Provider
 *
 * 为 @modelcontextprotocol/sdk 的 http/sse transport 提供 OAuthClientProvider 实现，
 * 支持 authorization_code 与 client_credentials 两种 grant type。
 *
 * - token 通过 mcp-oauth-store 加密持久化。
 * - authorization_code 模式将授权链接交给设置或会话界面。
 * - client_credentials 模式无用户交互，直接换取 access token。
 *
 * 通过动态导入 electron，避免在测试环境静态引入 electron 导致模块解析失败。
 */

import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { discoverOAuthServerInfo, type OAuthClientProvider, type OAuthDiscoveryState } from '@modelcontextprotocol/sdk/client/auth.js'
import type {
  OAuthClientInformation,
  OAuthClientMetadata,
  OAuthTokens,
} from '@modelcontextprotocol/sdk/shared/auth.js'
import type { McpServerAuthConfig, McpServerEntry } from '@gravitas/shared'
import { loadMcpOAuthTokens, updateMcpOAuthToken } from './mcp-oauth-store'
import { APP_DEEP_LINK_PROTOCOL, APP_DISPLAY_NAME } from '../app-identity'

export interface McpOAuthProviderOptions {
  workspaceSlug: string
  serverName: string
  auth: McpServerAuthConfig
  serverUrl?: string
  configKey?: string
}

export function createMcpOAuthProvider(workspaceSlug: string, serverName: string, entry: McpServerEntry): McpOAuthProvider | undefined {
  if (entry.type === 'stdio' || !entry.url) return undefined
  let auth = entry.auth
  if (!auth || auth.type === 'none') {
    if (Object.keys(entry.headers ?? {}).some((name) => /^(authorization|proxy-authorization)$/i.test(name))) return undefined
    auth = { type: 'oauthAuthorizationCode' }
  }
  if (auth.type === 'bearer') return undefined
  const identity = [entry.type, entry.url, Object.entries(auth).sort(([a], [b]) => a.localeCompare(b))]
  const configKey = createHash('sha256').update(JSON.stringify(identity)).digest('hex')
  return new McpOAuthProvider({ workspaceSlug, serverName, auth, configKey, serverUrl: entry.url })
}

export class McpOAuthProvider implements OAuthClientProvider {
  private readonly stateValue: string
  private codeVerifierValue: string
  private registeredClient?: OAuthClientInformation
  private discovery?: OAuthDiscoveryState
  authorizationUrl?: string

  constructor(private readonly options: McpOAuthProviderOptions) {
    this.stateValue = randomUUID()
    this.codeVerifierValue = generateCodeVerifier()
  }

  get configKey(): string | undefined {
    return this.options.configKey
  }

  get redirectUrl(): string | URL | undefined {
    if (this.options.auth.type === 'oauthClientCredentials') return undefined
    if (this.options.auth.redirectUri) {
      const url = new URL(this.options.auth.redirectUri)
      if (url.protocol !== `${APP_DEEP_LINK_PROTOCOL}:` || url.hostname !== 'mcp-auth') {
        throw new Error(`此版本的 MCP 回调地址须使用 ${APP_DEEP_LINK_PROTOCOL}://mcp-auth`)
      }
      return this.options.auth.redirectUri
    }
    // 使用应用专属自定义协议回调，URL 中携带 workspace/server 便于主进程路由
    return `${APP_DEEP_LINK_PROTOCOL}://mcp-auth?workspace=${encodeURIComponent(this.options.workspaceSlug)}&server=${encodeURIComponent(this.options.serverName)}`
  }

  get clientMetadata(): OAuthClientMetadata {
    return {
      redirect_uris: this.redirectUrl ? [String(this.redirectUrl)] : [],
      grant_types: this.grantTypes(),
      token_endpoint_auth_method: this.options.auth.clientSecret ? 'client_secret_basic' : 'none',
      client_name: APP_DISPLAY_NAME,
      scope: this.options.auth.scope,
    }
  }

  async clientInformation(): Promise<OAuthClientInformation | undefined> {
    if (!this.options.auth.clientId) return this.registeredClient ?? (await this.storedToken())?.clientInformation
    const info: OAuthClientInformation = { client_id: this.options.auth.clientId }
    if (this.options.auth.clientSecret) {
      info.client_secret = this.options.auth.clientSecret
    }
    return info
  }

  saveClientInformation(client: OAuthClientInformation): void {
    this.registeredClient = client
  }

  async discoveryState(): Promise<OAuthDiscoveryState | undefined> {
    if (this.discovery) return this.discovery
    const { authorizationEndpoint, tokenEndpoint, resourceMetadataUrl } = this.options.auth
    if (!this.options.serverUrl || (!authorizationEndpoint && !tokenEndpoint && !resourceMetadataUrl)) return undefined
    const complete = tokenEndpoint && (authorizationEndpoint || this.options.auth.type === 'oauthClientCredentials')
    if (complete && !resourceMetadataUrl) {
      const issuer = new URL(tokenEndpoint).origin
      return {
        authorizationServerUrl: issuer,
        authorizationServerMetadata: {
          issuer,
          authorization_endpoint: authorizationEndpoint ?? tokenEndpoint,
          token_endpoint: tokenEndpoint,
          response_types_supported: ['code'],
          code_challenge_methods_supported: ['S256'],
        },
      }
    }
    const timeout = AbortSignal.timeout(12_000)
    const discovered = await discoverOAuthServerInfo(this.options.serverUrl, {
      resourceMetadataUrl: resourceMetadataUrl ? new URL(resourceMetadataUrl) : undefined,
      fetchFn: (input, init) => fetch(input, {
        ...init,
        signal: init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout,
      }),
    })
    if (discovered.authorizationServerMetadata) {
      const metadata = discovered.authorizationServerMetadata
      discovered.authorizationServerMetadata = {
        ...metadata,
        authorization_endpoint: authorizationEndpoint ?? metadata.authorization_endpoint,
        token_endpoint: tokenEndpoint ?? metadata.token_endpoint,
      }
    }
    return { ...discovered, resourceMetadataUrl }
  }

  saveDiscoveryState(state: OAuthDiscoveryState): void {
    this.discovery = state
  }

  private async storedToken() {
    const all = await loadMcpOAuthTokens(this.options.workspaceSlug)
    return Object.hasOwn(all, this.storageKey) ? all[this.storageKey] : undefined
  }

  private get storageKey(): string {
    const { serverName, configKey } = this.options
    return configKey ? `${serverName}:${configKey}` : serverName
  }

  async tokens(): Promise<OAuthTokens | undefined> {
    const stored = await this.storedToken()
    if (!stored) return undefined
    const nowSeconds = Math.floor(Date.now() / 1000)
    const expiresIn = stored.expiresAt === undefined ? undefined : Math.max(0, stored.expiresAt - nowSeconds)
    return {
      access_token: stored.accessToken,
      token_type: 'Bearer',
      refresh_token: stored.refreshToken,
      expires_in: expiresIn,
      scope: stored.scope,
    }
  }

  async saveTokens(tokens: OAuthTokens): Promise<void> {
    const expiresIn = typeof tokens.expires_in === 'number' ? tokens.expires_in : undefined
    const previous = await this.storedToken()
    await updateMcpOAuthToken(this.options.workspaceSlug, this.storageKey, {
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token ?? previous?.refreshToken,
      expiresAt: expiresIn ? Math.floor(Date.now() / 1000) + expiresIn : undefined,
      scope: tokens.scope,
      clientInformation: this.registeredClient ?? previous?.clientInformation,
    })
    console.log(`[MCP OAuth] token 已保存: ${this.options.workspaceSlug}/${this.options.serverName}`)
  }

  redirectToAuthorization(authorizationUrl: URL): void {
    if (authorizationUrl.protocol !== 'https:' && authorizationUrl.protocol !== 'http:') {
      throw new Error('MCP OAuth 授权页必须使用 HTTP(S)')
    }
    this.authorizationUrl = authorizationUrl.toString()
  }

  async saveCodeVerifier(codeVerifier: string): Promise<void> {
    this.codeVerifierValue = codeVerifier
  }

  async codeVerifier(): Promise<string> {
    return this.codeVerifierValue
  }

  state(): string {
    return this.stateValue
  }

  prepareTokenRequest(scope?: string): URLSearchParams | undefined {
    if (this.options.auth.type === 'oauthClientCredentials') {
      const params = new URLSearchParams()
      params.set('grant_type', 'client_credentials')
      const scopeValue = scope || this.options.auth.scope
      if (scopeValue) params.set('scope', scopeValue)
      return params
    }
    // authorization_code 走 SDK 默认逻辑（code + code_verifier + redirect_uri）
    return undefined
  }

  private grantTypes(): string[] {
    switch (this.options.auth.type) {
      case 'oauthClientCredentials':
        return ['client_credentials']
      case 'oauthAuthorizationCode':
        return ['authorization_code']
      default:
        return []
    }
  }
}

function generateCodeVerifier(): string {
  return randomBytes(32).toString('base64url')
}
