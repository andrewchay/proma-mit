/**
 * MCP OAuth Token 安全存储
 *
 * 使用 runtime secret codec 对 token 进行加密后持久化到工作区目录。
 * 每个工作区一个加密文件，按服务器名和配置指纹索引。
 */

import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { getAgentWorkspacePath } from '../config-paths'
import { writeFileAtomic } from '@gravitas/shared/utils/node'
import { getRuntimeSecretCodec } from './runtime-secret-codec'
import type { OAuthClientInformation } from '@modelcontextprotocol/sdk/shared/auth.js'

/** 持久化的 OAuth Token 结构 */
export interface McpOAuthTokens {
  accessToken: string
  refreshToken?: string
  /** 过期时间（秒级 Unix 时间戳） */
  expiresAt?: number
  scope?: string
  clientInformation?: OAuthClientInformation
}

function getStorePath(workspaceSlug: string): string {
  return `${getAgentWorkspacePath(workspaceSlug)}/mcp-oauth-tokens.enc`
}

async function encrypt(plain: string): Promise<string> {
  return getRuntimeSecretCodec().encode(plain, 'MCP OAuth')
}

async function decrypt(encoded: string): Promise<string> {
  return getRuntimeSecretCodec().decode(encoded, 'MCP OAuth')
}

/** 读取指定工作区的所有 MCP OAuth token */
export async function loadMcpOAuthTokens(workspaceSlug: string): Promise<Record<string, McpOAuthTokens>> {
  const path = getStorePath(workspaceSlug)
  if (!existsSync(path)) return {}
  try {
    const encoded = readFileSync(path, 'utf-8')
    const plain = await decrypt(encoded)
    const tokens = JSON.parse(plain) as Record<string, McpOAuthTokens>
    if (!tokens || typeof tokens !== 'object' || Array.isArray(tokens) ||
        Object.values(tokens).some(token => typeof token?.accessToken !== 'string')) {
      throw new Error('格式无效')
    }
    return tokens
  } catch {
    throw new Error('MCP OAuth 凭据库无法读取，已保留原文件')
  }
}

/** 保存指定工作区的所有 MCP OAuth token */
export async function saveMcpOAuthTokens(workspaceSlug: string, tokens: Record<string, McpOAuthTokens>): Promise<void> {
  const path = getStorePath(workspaceSlug)
  try {
    mkdirSync(dirname(path), { recursive: true })
    const encoded = await encrypt(JSON.stringify(tokens, null, 2))
    writeFileAtomic(path, encoded)
  } catch (error) {
    console.error(`[MCP OAuth] 保存 token 失败: ${workspaceSlug}`, error)
    throw new Error('MCP OAuth token 保存失败')
  }
}

const workspaceWrites = new Map<string, Promise<void>>()

/** 同一工作区的不同 MCP 可以同时完成 OAuth，串行更新共享凭证文件。 */
export async function updateMcpOAuthToken(workspaceSlug: string, serverName: string, token?: McpOAuthTokens): Promise<void> {
  const previous = workspaceWrites.get(workspaceSlug) ?? Promise.resolve()
  const write = previous.catch(() => undefined).then(async () => {
    const tokens = await loadMcpOAuthTokens(workspaceSlug)
    if (token) {
      await saveMcpOAuthTokens(workspaceSlug, { ...tokens, [serverName]: token })
    } else if (Object.hasOwn(tokens, serverName)) {
      delete tokens[serverName]
      await saveMcpOAuthTokens(workspaceSlug, tokens)
    }
  })
  workspaceWrites.set(workspaceSlug, write)
  try {
    await write
  } finally {
    if (workspaceWrites.get(workspaceSlug) === write) workspaceWrites.delete(workspaceSlug)
  }
}

export async function removeMcpOAuthTokens(workspaceSlug: string, serverName: string): Promise<void> {
  await updateMcpOAuthToken(workspaceSlug, serverName)
}
