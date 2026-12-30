/**
 * MCP OAuth 支持单元测试
 *
 * 覆盖 token 存储、OAuth provider 元数据、pending 注册表。
 */

process.env.PROMA_DEV = '1'

import { describe, test, expect, beforeEach, afterEach, spyOn } from 'bun:test'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { APP_DEEP_LINK_PROTOCOL, APP_DISPLAY_NAME } from '../app-identity'
import { loadMcpOAuthTokens, saveMcpOAuthTokens, updateMcpOAuthToken, removeMcpOAuthTokens } from './mcp-oauth-store'
import { connectRemoteMcpServer } from './mcp-client'
import { acquireMcpClientManager, clearMcpClientCache } from './mcp-client-cache'
import { createMcpOAuthProvider, McpOAuthProvider } from './mcp-oauth-provider'
import { completeMcpOAuthCallback, registerPendingMcpOAuth, takePendingMcpOAuth, getPendingMcpOAuth } from './mcp-oauth-pending'
import { setRuntimeSecretCodecForTesting, type RuntimeSecretCodec } from './runtime-secret-codec'

let tempDir: string
let originalTestConfigDir: string | undefined

beforeEach(() => {
  originalTestConfigDir = process.env.PROMA_TEST_CONFIG_DIR
  tempDir = mkdtempSync(join(tmpdir(), 'proma-mcp-oauth-test-'))
  process.env.PROMA_TEST_CONFIG_DIR = tempDir
  setRuntimeSecretCodecForTesting()
})

afterEach(() => {
  setRuntimeSecretCodecForTesting()
  if (originalTestConfigDir === undefined) {
    delete process.env.PROMA_TEST_CONFIG_DIR
  } else {
    process.env.PROMA_TEST_CONFIG_DIR = originalTestConfigDir
  }
  rmSync(tempDir, { recursive: true, force: true })
})

class PrefixRuntimeSecretCodec implements RuntimeSecretCodec {
  encode(plain: string, scope: string): string {
    return Buffer.from(`${scope}:${plain}`).toString('base64')
  }

  decode(encoded: string, scope: string): string {
    const decoded = Buffer.from(encoded, 'base64').toString('utf-8')
    const prefix = `${scope}:`
    if (!decoded.startsWith(prefix)) {
      throw new Error(`scope mismatch: ${scope}`)
    }
    return decoded.slice(prefix.length)
  }
}

describe('MCP OAuth token 存储', () => {
  test('保存并读取 token', async () => {
    await saveMcpOAuthTokens('ws1', {
      github: { accessToken: 'gh_token', refreshToken: 'refresh', expiresAt: 1_000_000_000, scope: 'read' },
    })

    const tokens = await loadMcpOAuthTokens('ws1')
    expect(tokens.github).toEqual({
      accessToken: 'gh_token',
      refreshToken: 'refresh',
      expiresAt: 1_000_000_000,
      scope: 'read',
    })
  })

  test('损坏的 OAuth 凭据库禁止追加或删除，恢复后可继续串行写入', async () => {
    const codec = new PrefixRuntimeSecretCodec()
    setRuntimeSecretCodecForTesting(codec)
    await saveMcpOAuthTokens('guard', { a: { accessToken: 'a' } })
    const file = join(tempDir, 'agent-workspaces', 'guard', 'mcp-oauth-tokens.enc')
    const valid = readFileSync(file, 'utf8')
    for (const broken of ['invalid', codec.encode('{"a":{}}', 'MCP OAuth')]) {
      writeFileSync(file, broken)
      await expect(updateMcpOAuthToken('guard', 'b', { accessToken: 'b' })).rejects.toThrow('已保留原文件')
      await expect(removeMcpOAuthTokens('guard', 'a')).rejects.toThrow('已保留原文件')
      expect(readFileSync(file, 'utf8')).toBe(broken)
    }
    writeFileSync(file, valid)
    await updateMcpOAuthToken('guard', 'b', { accessToken: 'b' })
    expect(Object.keys(await loadMcpOAuthTokens('guard')).sort()).toEqual(['a', 'b'])
  })

  test('读取不存在的工作区返回空对象', async () => {
    const tokens = await loadMcpOAuthTokens('non-existent-workspace')
    expect(tokens).toEqual({})
  })

  test('删除指定服务器的 token', async () => {
    await saveMcpOAuthTokens('ws2', {
      a: { accessToken: 'a' },
      b: { accessToken: 'b' },
    })
    await removeMcpOAuthTokens('ws2', 'a')
    const tokens = await loadMcpOAuthTokens('ws2')
    expect(tokens).toEqual({ b: { accessToken: 'b' } })
  })

  test('可注入 runtime secret codec，服务端 Web 可替换 Electron safeStorage', async () => {
    setRuntimeSecretCodecForTesting(new PrefixRuntimeSecretCodec())
    await saveMcpOAuthTokens('ws-codec', {
      github: { accessToken: 'secret-token' },
    })

    const encoded = readFileSync(join(tempDir, 'agent-workspaces', 'ws-codec', 'mcp-oauth-tokens.enc'), 'utf-8')
    expect(Buffer.from(encoded, 'base64').toString('utf-8').startsWith('MCP OAuth:')).toBe(true)
    expect(encoded).not.toContain('secret-token')

    const tokens = await loadMcpOAuthTokens('ws-codec')
    expect(tokens.github?.accessToken).toBe('secret-token')
  })
})

describe('MCP OAuth Provider', () => {
  test('client_credentials 元数据正确', async () => {
    const provider = new McpOAuthProvider({
      workspaceSlug: 'ws',
      serverName: 'srv',
      auth: { type: 'oauthClientCredentials', clientId: 'id', clientSecret: 'secret', scope: 'read' },
    })

    expect(provider.clientMetadata.client_name).toBe(APP_DISPLAY_NAME)
    expect(provider.clientMetadata.grant_types).toEqual(['client_credentials'])
    expect(provider.clientMetadata.token_endpoint_auth_method).toBe('client_secret_basic')
    expect(await provider.clientInformation()).toEqual({ client_id: 'id', client_secret: 'secret' })
    expect(provider.redirectUrl).toBeUndefined()
    expect(provider.clientMetadata.redirect_uris).toEqual([])
  })

  test('authorization_code 元数据正确', async () => {
    const provider = new McpOAuthProvider({
      workspaceSlug: 'ws',
      serverName: 'srv',
      auth: { type: 'oauthAuthorizationCode', clientId: 'id', scope: 'read write' },
    })

    expect(provider.clientMetadata.grant_types).toEqual(['authorization_code'])
    expect(provider.clientMetadata.token_endpoint_auth_method).toBe('none')
    expect(await provider.clientInformation()).toEqual({ client_id: 'id' })
  })

  test('prepareTokenRequest 为 client_credentials 设置 grant_type', async () => {
    const provider = new McpOAuthProvider({
      workspaceSlug: 'ws',
      serverName: 'srv',
      auth: { type: 'oauthClientCredentials', clientId: 'id', clientSecret: 'secret', scope: 'read' },
    })

    const params = await provider.prepareTokenRequest()
    expect(params).toBeInstanceOf(URLSearchParams)
    expect(params?.get('grant_type')).toBe('client_credentials')
    expect(params?.get('scope')).toBe('read')
  })

  test('prepareTokenRequest 对 authorization_code 返回 undefined', () => {
    const provider = new McpOAuthProvider({
      workspaceSlug: 'ws',
      serverName: 'srv',
      auth: { type: 'oauthAuthorizationCode', clientId: 'id' },
    })

    expect(provider.prepareTokenRequest()).toBeUndefined()
  })

  test('保存和加载 OAuthTokens', async () => {
    const provider = new McpOAuthProvider({
      workspaceSlug: 'ws3',
      serverName: 'srv',
      auth: { type: 'oauthClientCredentials', clientId: 'id', clientSecret: 'secret' },
    })

    await provider.saveTokens({
      access_token: 'access',
      token_type: 'Bearer',
      refresh_token: 'refresh',
      expires_in: 3600,
      scope: 'read',
    })

    const loaded = await provider.tokens()
    expect(loaded?.access_token).toBe('access')
    expect(loaded?.refresh_token).toBe('refresh')
    expect(loaded?.token_type).toBe('Bearer')
    expect(loaded?.scope).toBe('read')
    expect(typeof loaded?.expires_in).toBe('number')
  })

  test('准备授权时提供浏览器链接和应用回调', () => {
    const provider = new McpOAuthProvider({
      workspaceSlug: 'ws',
      serverName: 'srv',
      auth: { type: 'oauthAuthorizationCode', clientId: 'id' },
    })

    provider.redirectToAuthorization(new URL('https://example.com/authorize?client_id=id'))
    expect(provider.authorizationUrl).toBe('https://example.com/authorize?client_id=id')
    expect(String(provider.redirectUrl)).toBe(`${APP_DEEP_LINK_PROTOCOL}://mcp-auth?workspace=ws&server=srv`)
  })

  test('Given 同名 MCP 更换连接地址 When 两次 OAuth 写入交错 Then 每份凭证只属于自己的连接配置', async () => {
    const older = createMcpOAuthProvider('ws', 'same', { type: 'http', url: 'https://old.fixture.test/mcp', enabled: true })
    const newer = createMcpOAuthProvider('ws', 'same', { type: 'http', url: 'https://new.fixture.test/mcp', enabled: true })
    if (!older || !newer) throw new Error('fixture 未创建 OAuth provider')
    await Promise.all([
      newer.saveTokens({ access_token: 'new-token', token_type: 'Bearer' }),
      older.saveTokens({ access_token: 'old-token', token_type: 'Bearer' }),
    ])
    expect((await older.tokens())?.access_token).toBe('old-token')
    expect((await newer.tokens())?.access_token).toBe('new-token')
  })
})

describe('MCP OAuth pending 注册表', () => {
  test('注册、查询、取出 pending 会话', () => {
    registerPendingMcpOAuth('ws', 'srv', 'state-123', async (code: string) => {
      expect(code).toBe('authcode')
    })

    expect(takePendingMcpOAuth('wrong-state')).toBeUndefined()
    expect(getPendingMcpOAuth('ws', 'srv')).toBeDefined()
    const pending = takePendingMcpOAuth('state-123')
    expect(pending).toBeDefined()
    expect(pending?.workspaceSlug).toBe('ws')
    expect(pending?.serverName).toBe('srv')
    expect(pending?.expectedState).toBe('state-123')
    expect(getPendingMcpOAuth('ws', 'srv')).toBeUndefined()
  })
})

test('Given 远端 MCP 返回 401 When 设置页连接并完成 OAuth Then 授权页、回调和 Agent 重连使用同一客户端', async () => {
  const resource = 'https://mcp.fixture.test/mcp'
  const resourceMetadata = 'https://mcp.fixture.test/.well-known/oauth-protected-resource/mcp'
  const issuer = 'https://auth.fixture.test'
  let registrationCount = 0
  let exchanged: URLSearchParams | undefined
  setRuntimeSecretCodecForTesting(new PrefixRuntimeSecretCodec())
  const request = spyOn(globalThis, 'fetch').mockImplementation(Object.assign(async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = String(input)
    if (url === resourceMetadata) return Response.json({ resource, authorization_servers: [issuer] })
    if (url === issuer + '/.well-known/oauth-authorization-server') {
      return Response.json({
        issuer,
        authorization_endpoint: issuer + '/authorize',
        token_endpoint: issuer + '/token',
        registration_endpoint: issuer + '/register',
        response_types_supported: ['code'],
        code_challenge_methods_supported: ['S256'],
      })
    }
    if (url === issuer + '/register') {
      registrationCount++
      return Response.json({ ...JSON.parse(String(init?.body)), client_id: 'registered-client' })
    }
    if (url === issuer + '/token') {
      exchanged = new URLSearchParams(String(init?.body))
      return Response.json({ access_token: 'fixture-access', token_type: 'Bearer' })
    }
    if (url === resource) {
      if (new Headers(init?.headers).get('Authorization') !== 'Bearer fixture-access') {
        return new Response(null, { status: 401, headers: { 'WWW-Authenticate': `Bearer resource_metadata="${resourceMetadata}"` } })
      }
      const message = JSON.parse(String(init?.body)) as { id?: number; method: string; params?: { protocolVersion: string } }
      if (message.method !== 'initialize') return new Response(null, { status: 202 })
      return Response.json({
        jsonrpc: '2.0', id: message.id,
        result: { protocolVersion: message.params?.protocolVersion, capabilities: {}, serverInfo: { name: 'fixture', version: '1.0.0' } },
      })
    }
    throw new Error(`请求了未知 fixture URL：${url}`)
  }, { preconnect: () => {} }))
  try {
    const entry = { type: 'http', enabled: true, url: resource } as const
    const lease = await acquireMcpClientManager('workspace', { protected: entry }, tempDir, {})
    expect(lease.manager.isConnected).toBe(false)
    lease.release()
    const probe = await connectRemoteMcpServer('workspace', 'protected', entry, tempDir)
    expect(probe.status).toBe('authorization_required')
    if (probe.status !== 'authorization_required') throw new Error(JSON.stringify(probe))
    const authorization = new URL(probe.authorizationUrl)
    expect(authorization.origin + authorization.pathname).toBe(issuer + '/authorize')
    expect(authorization.searchParams.get('client_id')).toBe('registered-client')
    expect(authorization.searchParams.get('code_challenge_method')).toBe('S256')
    expect(takePendingMcpOAuth('wrong')).toBeUndefined()
    const callback = new URL(authorization.searchParams.get('redirect_uri') ?? '')
    callback.searchParams.set('code', 'fixture-code')
    callback.searchParams.set('state', 'wrong')
    expect(await completeMcpOAuthCallback(callback.href, APP_DEEP_LINK_PROTOCOL)).toBeUndefined()
    callback.searchParams.set('state', authorization.searchParams.get('state') ?? '')
    expect(await completeMcpOAuthCallback(callback.href, APP_DEEP_LINK_PROTOCOL)).toEqual({ workspaceSlug: 'workspace', serverName: 'protected' })
    expect(await completeMcpOAuthCallback(callback.href, APP_DEEP_LINK_PROTOCOL)).toBeUndefined()
    expect(exchanged?.get('code')).toBe('fixture-code')
    expect(exchanged?.get('client_id')).toBe('registered-client')
    const challenge = createHash('sha256').update(exchanged?.get('code_verifier') ?? '').digest('base64url')
    expect(challenge).toBe(authorization.searchParams.get('code_challenge') ?? '')
    expect(registrationCount).toBe(1)
    expect(await connectRemoteMcpServer('workspace', 'protected', entry, tempDir)).toEqual({ status: 'connected' })
    const next = await acquireMcpClientManager('workspace', { protected: entry }, tempDir, {})
    expect(next.manager.isConnected).toBe(true)
    next.release()
  } finally {
    await clearMcpClientCache()
    request.mockRestore()
  }
})
