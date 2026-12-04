import { createHash } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { request } from 'node:https'
import { isIP } from 'node:net'
import type { OwnerEndpointReceiptSummary } from '@gravitas/shared'

export const OWNER_ENDPOINT_CHECK_PREFIX = 'endpoint:json:'
export const OWNER_ENDPOINT_CHECK_INVALID = 'Owner 接口验证需要明确的公开 HTTPS GET 地址和 JSON 结果约定'
export class OwnerEndpointNotStartedError extends Error {}
const CHECK_TYPES = ['positive_number', 'number', 'string', 'true'] as const
const CHECK_PATH = /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+){0,5}$/
type CheckType = typeof CHECK_TYPES[number]

export interface OwnerEndpointCheck {
  url: string
  auth: 'none' | 'bearer'
  checks: Array<{ path: string; type: CheckType }>
}

function exactObject(value: unknown, keys: string[]): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key)))
}

export function parseOwnerEndpointCheck(command: string): OwnerEndpointCheck {
  const invalid = () => new Error(OWNER_ENDPOINT_CHECK_INVALID)
  if (!command.startsWith(OWNER_ENDPOINT_CHECK_PREFIX) || command.length > 1500) throw invalid()
  let value: unknown
  try { value = JSON.parse(command.slice(OWNER_ENDPOINT_CHECK_PREFIX.length)) } catch { throw invalid() }
  if (!exactObject(value, ['url', 'auth', 'checks']) || typeof value.url !== 'string'
    || (value.auth !== 'none' && value.auth !== 'bearer') || !Array.isArray(value.checks)
    || !value.checks.length || value.checks.length > 12) throw invalid()
  let url: URL
  try { url = new URL(value.url) } catch { throw invalid() }
  if (url.protocol !== 'https:' || url.port || url.username || url.password || url.hash
    || url.href.length > 360 || !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i.test(url.hostname)
    || /\.(?:local|localhost|internal|test|example|invalid|onion)$/i.test(url.hostname)
    || isIP(url.hostname) || [...url.searchParams.keys()].some(name => /(?:token|secret|pass|key|auth|credential|session)/i.test(name))) throw invalid()
  const checks = value.checks.map(check => {
    if (!exactObject(check, ['path', 'type']) || typeof check.path !== 'string'
      || !CHECK_PATH.test(check.path)
      || check.path.length > 96 || !CHECK_TYPES.includes(check.type as CheckType)) throw invalid()
    return { path: check.path, type: check.type as CheckType }
  })
  if (new Set(checks.map(check => check.path)).size !== checks.length) throw invalid()
  return { url: url.href, auth: value.auth, checks }
}

export function readOwnerEndpointCheck(commands: readonly string[] = []): OwnerEndpointCheck | undefined {
  const endpoints = commands.filter(command => command.startsWith(OWNER_ENDPOINT_CHECK_PREFIX))
  if (endpoints.length > 1) throw new Error('同一研发范围仅允许一条真实接口验证')
  return endpoints[0] ? parseOwnerEndpointCheck(endpoints[0]) : undefined
}

/** 固定连接到已验证的公开 IPv4，避免域名解析结果在校验和连接之间变化。 */
export function isOwnerPublicAddress(address: string): boolean {
  if (isIP(address) !== 4) return false
  const [a, b, c] = address.split('.').map(Number)
  return ![0, 10, 127].includes(a!) && a! < 224
    && !(a === 100 && b! >= 64 && b! <= 127)
    && !(a === 169 && b === 254) && !(a === 172 && b! >= 16 && b! <= 31)
    && !(a === 192 && (b === 0 && (c === 0 || c === 2) || b === 88 && c === 99 || b === 168))
    && !(a === 198 && (b === 18 || b === 19 || b === 51 && c === 100))
    && !(a === 203 && b === 0 && c === 113)
}

export function assertOwnerEndpointCredential(check: OwnerEndpointCheck, credential?: string): void {
  if (check.auth === 'bearer' ? !credential || !/^[!-~]{1,2048}$/.test(credential) : credential !== undefined) {
    throw new Error(check.auth === 'bearer' ? '需要通过本机审批面板输入此接口的一次性 Bearer 凭据' : '此接口验证不接收凭据')
  }
}

export interface OwnerEndpointProbeResult { status: number; body?: unknown; allowOrigin?: string }
type EndpointTransport = (url: URL, credential: string | undefined, authorize: () => void) => Promise<OwnerEndpointProbeResult>

async function requestEndpoint(url: URL, credential: string | undefined, authorize: () => void): Promise<OwnerEndpointProbeResult> {
  const signal = AbortSignal.timeout(12_000)
  const addresses = await lookup(url.hostname, { family: 4, all: true })
  signal.throwIfAborted()
  const address = addresses[0]?.address
  if (!address || addresses.some(item => !isOwnerPublicAddress(item.address))) throw new Error('接口未解析到允许的公网地址')
  authorize()
  return new Promise((resolve, reject) => {
    const outgoing = request(url, {
      method: 'GET', agent: false, family: 4, signal, rejectUnauthorized: true,
      lookup: (_hostname, _options, callback) => callback(null, address, 4),
      headers: { Accept: 'application/json', ...(credential ? { Authorization: `Bearer ${credential}` } : { Origin: 'null' }) },
    }, response => {
      const status = response.statusCode ?? 0
      if (status < 200 || status >= 300 || !/^application\/(?:json|[a-z0-9.+-]+\+json)(?:\s*;|$)/i.test(String(response.headers['content-type'] ?? ''))) {
        resolve({ status })
        response.destroy()
        return
      }
      const buffers: Buffer[] = []
      let total = 0
      response.on('data', (chunk: Buffer) => {
        total += chunk.length
        if (total > 128 * 1024) { response.destroy(new Error('接口响应超过上限')); return }
        buffers.push(chunk)
      })
      response.once('error', reject)
      response.once('end', () => {
        let body: unknown
        try { body = JSON.parse(Buffer.concat(buffers).toString('utf8')) } catch { /* 非 JSON 归入接口回执失败 */ }
        resolve({ status, body, allowOrigin: response.headers['access-control-allow-origin'] })
      })
    })
    outgoing.once('error', reject)
    outgoing.end()
  })
}

function jsonPath(value: unknown, path: string): unknown {
  for (const key of path.split('.')) {
    if (!value || typeof value !== 'object' || !Object.hasOwn(value, key)) return undefined
    value = (value as Record<string, unknown>)[key]
  }
  return value
}

/** 连接器只返回状态及字段检查摘要。响应正文和凭据不会进入模型、日志或回执。 */
export async function executeOwnerEndpointCheck(
  check: OwnerEndpointCheck, credential: string | undefined, authorize: () => void,
  transport: EndpointTransport = requestEndpoint,
) {
  assertOwnerEndpointCredential(check, credential)
  authorize()
  let status: number | null = null
  let failed: string[] = []
  let result: 'passed' | 'contract_mismatch' | 'request_failed' | 'file_origin_denied' = 'request_failed'
  try {
    const response = await transport(new URL(check.url), credential, authorize)
    status = response.status
    if (status >= 200 && status < 300) {
      failed = check.checks.filter(item => {
        const value = jsonPath(response.body, item.path)
        if (item.type === 'true') return value !== true
        if (item.type === 'string') return typeof value !== 'string' || !value.trim()
        return typeof value !== 'number' || !Number.isFinite(value) || (item.type === 'positive_number' && value <= 0)
      }).map(item => item.path)
      const fileOriginAllowed = response.allowOrigin === '*' || response.allowOrigin === 'null'
      result = failed.length ? 'contract_mismatch' : check.auth === 'none' && !fileOriginAllowed ? 'file_origin_denied' : 'passed'
    }
  } catch (error) {
    if (error instanceof OwnerEndpointNotStartedError) throw error
    // 传输异常可能包含请求详情；只记录固定结果类别。
  }
  const output = JSON.stringify({ validation: 'live_https_get', status, result, failed })
  return { exitCode: result === 'passed' ? 0 : 1, timedOut: false, output,
    rawOutputSha256: createHash('sha256').update(output).digest('hex'), rawOutputByteLength: Buffer.byteLength(output) }
}

export function readOwnerEndpointReceiptSummary(output?: string): OwnerEndpointReceiptSummary | undefined {
  if (!output || output.length > 1600) return undefined
  let value: unknown
  try { value = JSON.parse(output) } catch { return undefined }
  if (!exactObject(value, ['validation', 'status', 'result', 'failed']) || value.validation !== 'live_https_get'
    || (value.result !== 'passed' && value.result !== 'contract_mismatch' && value.result !== 'request_failed' && value.result !== 'file_origin_denied')
    || !Array.isArray(value.failed) || value.failed.length > 12
    || value.failed.some(field => typeof field !== 'string' || field.length > 96 || !CHECK_PATH.test(field))) return undefined
  return { httpStatus: typeof value.status === 'number' && Number.isInteger(value.status) && value.status >= 100 && value.status < 600 ? value.status : null,
    outcome: value.result, failedFields: value.failed }
}
