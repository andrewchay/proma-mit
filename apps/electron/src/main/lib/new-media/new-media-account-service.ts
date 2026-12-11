import { getWechatAccountRevocationVersion, withWechatAccountLock, withWechatAccountRevocation } from './wechat-account-lock'
import { randomUUID } from 'node:crypto'
import type {
  NewMediaAccountAuditEntry,
  NewMediaAuthorizationStart,
  NewMediaConnectedAccount,
  NewMediaPlatform,
  WechatDirectAccountProfile,
  WechatDirectCapabilityState,
} from '@gravitas/shared'
import {
  connectWechatDirectAccount as connectWechatDirectAccountInternal,
  configureWechatDirectAccount as persistWechatDirectAccount,
  recordWechatObservedScopes as recordWechatObservedScopesInternal,
  updateWechatDirectAccountProfile as persistWechatDirectProfile,
  type WechatDirectConfigureInput,
  type WechatDirectProfileUpdateInput,
} from './adapters/wechat-direct-account-service'
import type { WechatTokenDependencies } from './adapters/wechat-direct-token-service'
import type { AuthorizationMaterial } from './platform-adapter'
import { hasDouyinVideoScope, refreshDouyinGrant } from './adapters/douyin-open-api'
import { PlatformAdapterError } from './platform-adapter'
import { getPlatformAdapterRegistry } from './platform-adapter-registry'
import {
  getNewMediaCredentialProtection,
  loadNewMediaAccountSecret,
  removeNewMediaAccountSecret,
  saveNewMediaAccountSecret,
} from './new-media-account-secret-store'
import type { NewMediaAuditEntry } from './new-media-audit'
import { appendNewMediaAudit, createNewMediaAuditEntry, listNewMediaAudit } from './new-media-audit'
import {
  deleteNewMediaRecord,
  getNewMediaRecord,
  listNewMediaRecords,
  putNewMediaRecords,
} from './new-media-sqlite-store'

const ACCOUNT_KIND = 'connected-account'

/**
 * 账号审计统一使用 new-media-audit 信封，
 * 读取时映射回既有 NewMediaAccountAuditEntry 形状，保持 IPC 契约不变。
 */
function accountAudit(accountId: string, event: NewMediaAccountAuditEntry['event'], actor: string, detail: string, metadata?: Record<string, unknown>) {
  return createNewMediaAuditEntry({ domain: 'account', event, actor, subjectId: accountId, detail, metadata })
}

async function auditOnly(entry: Promise<NewMediaAuditEntry>): Promise<void> {
  await appendNewMediaAudit(await entry)
}

async function withAudit<T extends { id: string }>(record: T, entry: Promise<NewMediaAuditEntry>): Promise<void> {
  await appendNewMediaAudit(await entry, [{ kind: ACCOUNT_KIND, value: record }])
}

function errorCode(error: unknown): string {
  return error instanceof PlatformAdapterError ? error.code : 'temporarily_unavailable'
}

async function requireAccount(accountId: string): Promise<NewMediaConnectedAccount> {
  const account = await getNewMediaRecord<NewMediaConnectedAccount>(ACCOUNT_KIND, accountId)
  if (!account) throw new Error('新媒体账号不存在')
  return account
}

export async function createNewMediaAccount(input: { platform: NewMediaPlatform; displayName: string; douyinHandle?: string }): Promise<NewMediaConnectedAccount> {
  const displayName = input.displayName.trim()
  if (!displayName) throw new Error('账号名称不能为空')
  const adapter = getPlatformAdapterRegistry().get(input.platform)
  const handle = input.platform === 'douyin' ? input.douyinHandle?.trim() : undefined
  const now = Date.now()
  const account: NewMediaConnectedAccount = {
    id: randomUUID(),
    platform: input.platform,
    displayName,
    ...(handle ? { douyinHandle: handle } : {}),
    status: 'disconnected',
    authorizationMethod: adapter.authorization.method,
    grantedScopes: [],
    capabilities: adapter.getCapabilities(),
    credentialProtection: 'none',
    createdAt: now,
    updatedAt: now,
  }
  const detail = account.platform === 'douyin' ? '已登记抖音本地账号档案。' : `已创建${adapter.displayName}账号占位；尚未授权。`
  await withAudit(account, accountAudit(account.id, 'account_created', 'local-user', detail, {
    platform: account.platform,
    authorizationMethod: account.authorizationMethod,
  }))
  return account
}

export async function listNewMediaAccounts(): Promise<NewMediaConnectedAccount[]> {
  return listNewMediaRecords(ACCOUNT_KIND)
}

export async function updateDouyinAccount(accountId: string, input: { displayName: string; douyinHandle?: string }): Promise<NewMediaConnectedAccount> {
  return withWechatAccountLock(accountId, async () => {
    const account = await requireAccount(accountId)
    if (account.platform !== 'douyin') throw new Error('该账号不是抖音账号')
    const displayName = input.displayName.trim()
    if (!displayName) throw new Error('账号名称不能为空')
    const updated = { ...account, displayName, douyinHandle: input.douyinHandle?.trim() || undefined, updatedAt: Date.now() }
    await withAudit(updated, accountAudit(account.id, 'profile_updated', 'local-user', '已更新抖音本地账号档案。'))
    return updated
  })
}

export async function getNewMediaAccount(accountId: string): Promise<NewMediaConnectedAccount | undefined> {
  return getNewMediaRecord(ACCOUNT_KIND, accountId)
}

export async function importDouyinAuthorization(accountId: string, clientKey: string, refreshToken: string): Promise<void> {
  await withWechatAccountLock(accountId, async () => {
    const account = await requireAccount(accountId)
    if (account.platform !== 'douyin') throw new Error('该账号不是抖音账号')
    if (getNewMediaCredentialProtection() !== 'encrypted') throw new Error('请开启系统安全存储后再连接抖音')
    const { openId, material } = await refreshDouyinGrant(clientKey, refreshToken)
    if (account.externalAccountId && account.externalAccountId !== openId) throw new Error('此档案已绑定另一个抖音账号')
    const scopes = material.scopes ?? []
    const now = Date.now()
    const credentialRef = randomUUID()
    saveNewMediaAccountSecret(credentialRef, material, { requireEncryption: true })
    try {
      await withAudit<NewMediaConnectedAccount>({
        ...account, credentialRef, externalAccountId: openId, status: 'connected', authorizationMethod: 'oauth2',
        credentialProtection: 'encrypted', grantedScopes: scopes, expiresAt: material.expiresAt, updatedAt: now,
        authorizedAt: now, lastValidatedAt: now, errorCode: undefined,
        capabilities: {
          ...account.capabilities, publish: hasDouyinVideoScope(scopes, 'create'),
          readMetrics: hasDouyinVideoScope(scopes, 'data'), readEngagements: scopes.includes('item.comment'),
        },
      }, accountAudit(accountId, 'connected', 'local-user', '已校验并加密保存抖音开放平台授权。'))
    } catch (error) {
      removeNewMediaAccountSecret(credentialRef)
      throw error
    }
    if (account.credentialRef) removeNewMediaAccountSecret(account.credentialRef)
  })
}

export async function beginNewMediaAccountAuthorization(accountId: string): Promise<NewMediaAuthorizationStart> {
  return withWechatAccountLock(accountId, async () => {
    const account = await requireAccount(accountId)
    const adapter = getPlatformAdapterRegistry().get(account.platform)
    if (!adapter.authorization.available) {
      await auditOnly(accountAudit(account.id, 'validation_failed', 'local-user', adapter.authorization.description, {
        platform: account.platform,
        reason: 'authorization_unavailable',
      }))
      return {
        accountId,
        status: account.status,
        method: adapter.authorization.method,
        available: false,
        description: adapter.authorization.description,
      }
    }

    await adapter.beginAuthorization(account)
    const pending: NewMediaConnectedAccount = {
      ...account,
      status: 'authorization_pending',
      authorizationMethod: adapter.authorization.method,
      errorCode: undefined,
      updatedAt: Date.now(),
    }
    await withAudit(pending, accountAudit(account.id, 'authorization_started', 'local-user', `已启动${adapter.displayName}授权。`, {
      platform: account.platform,
      authorizationMethod: pending.authorizationMethod,
    }))
    return {
      accountId,
      status: pending.status,
      method: adapter.authorization.method,
      available: true,
      description: adapter.authorization.description,
    }
  })
}

/** 仅供受信任的主进程 Adapter 回调调用；禁止通过 IPC 暴露。 */
export async function completeNewMediaAccountAuthorization(
  accountId: string,
  material: AuthorizationMaterial,
  actor = 'system:adapter',
): Promise<NewMediaConnectedAccount> {
  return withWechatAccountLock(accountId, async () => {
    const account = await requireAccount(accountId)
    const adapter = getPlatformAdapterRegistry().get(account.platform)
    let validation
    try {
      validation = await adapter.validateAuthorization(material, account)
    } catch (error) {
      const failed: NewMediaConnectedAccount = { ...account, status: 'error', errorCode: errorCode(error), updatedAt: Date.now() }
      await withAudit(failed, accountAudit(account.id, 'validation_failed', actor, `授权校验失败：${failed.errorCode}`, {
        platform: account.platform,
        errorCode: failed.errorCode,
      }))
      throw error
    }

    const credentialRef = account.credentialRef ?? randomUUID()
    saveNewMediaAccountSecret(credentialRef, material)
    const connected: NewMediaConnectedAccount = {
      ...account,
      externalAccountId: validation.externalAccountId,
      displayName: validation.displayName?.trim() || account.displayName,
      status: 'connected',
      authorizationMethod: adapter.authorization.method,
      grantedScopes: [...validation.grantedScopes],
      capabilities: adapter.getCapabilities(account),
      credentialRef,
      credentialProtection: getNewMediaCredentialProtection(),
      authorizedAt: Date.now(),
      expiresAt: validation.expiresAt,
      lastValidatedAt: Date.now(),
      errorCode: undefined,
      updatedAt: Date.now(),
    }
    try {
      await withAudit(connected, accountAudit(account.id, 'connected', actor, `已连接${adapter.displayName}账号；授权材料未写入业务数据库。`, {
        platform: account.platform,
        authorizationMethod: connected.authorizationMethod,
        grantedScopeCount: connected.grantedScopes.length,
        credentialProtection: connected.credentialProtection,
      }))
    } catch (error) {
      removeNewMediaAccountSecret(credentialRef)
      throw error
    }
    return connected
  })
}

export async function validateNewMediaAccount(accountId: string): Promise<NewMediaConnectedAccount> {
  return withWechatAccountLock(accountId, async () => {
    const account = await requireAccount(accountId)
    if (!account.credentialRef) throw new Error('账号尚未授权')
    const material = loadNewMediaAccountSecret(account.credentialRef)
    if (!material) throw new Error('账号授权材料缺失')
    const adapter = getPlatformAdapterRegistry().get(account.platform)
    try {
      const result = await adapter.validateAuthorization(material, account)
      const validated: NewMediaConnectedAccount = {
        ...account,
        externalAccountId: result.externalAccountId,
        grantedScopes: [...result.grantedScopes],
        expiresAt: result.expiresAt,
        lastValidatedAt: Date.now(),
        status: result.expiresAt && result.expiresAt <= Date.now() ? 'expired' : 'connected',
        errorCode: undefined,
        updatedAt: Date.now(),
      }
      await withAudit(validated, accountAudit(account.id, 'connected', 'local-user', '账号校验通过，能力与授权范围已刷新。', {
        platform: account.platform,
        status: validated.status,
        grantedScopeCount: validated.grantedScopes.length,
      }))
      return validated
    } catch (error) {
      const failed: NewMediaConnectedAccount = { ...account, status: 'error', errorCode: errorCode(error), lastValidatedAt: Date.now(), updatedAt: Date.now() }
      await withAudit(failed, accountAudit(account.id, 'validation_failed', 'local-user', `账号校验失败：${failed.errorCode}`, {
        platform: account.platform,
        errorCode: failed.errorCode,
      }))
      throw error
    }
  })
}

export async function disconnectNewMediaAccount(accountId: string): Promise<NewMediaConnectedAccount> {
  return withWechatAccountRevocation(accountId, async () => {
    const account = await requireAccount(accountId)
    if (account.status === 'disconnected' && !account.credentialRef) return account
    const adapter = getPlatformAdapterRegistry().get(account.platform)
    const material = account.credentialRef ? loadNewMediaAccountSecret(account.credentialRef) : undefined
    if (material && adapter.revokeAuthorization) await adapter.revokeAuthorization(material, account)
    if (account.credentialRef) removeNewMediaAccountSecret(account.credentialRef)
    const disconnected: NewMediaConnectedAccount = {
      ...account,
      status: 'disconnected',
      externalAccountId: undefined,
      grantedScopes: [],
      credentialRef: undefined,
      credentialProtection: 'none',
      // 断开后必须清空 direct 档案与能力快照，避免残留旧权限被误判为仍可用。
      wechatDirect: undefined,
      capabilityStates: undefined,
      authorizedAt: undefined,
      expiresAt: undefined,
      lastValidatedAt: undefined,
      errorCode: undefined,
      capabilities: adapter.getCapabilities(),
      updatedAt: Date.now(),
    }
    await withAudit(disconnected, accountAudit(account.id, 'disconnected', 'local-user', '已断开账号并删除本地授权材料。', {
      platform: account.platform,
    }))
    return disconnected
  })
}

export async function removeNewMediaAccount(accountId: string): Promise<boolean> {
  return withWechatAccountRevocation(accountId, async () => {
    const account = await requireAccount(accountId)
    if (account.credentialRef) removeNewMediaAccountSecret(account.credentialRef)
    await auditOnly(accountAudit(account.id, 'removed', 'local-user', '已删除账号元数据。', { platform: account.platform }))
    return deleteNewMediaRecord(ACCOUNT_KIND, accountId)
  })
}

/**
 * 配置微信公众号 direct 凭据与账号档案。
 *
 * 凭据只写入加密 Secret Store；账号元数据里只保留 AppID 与非敏感描述符。
 * 在 P2-02 提供真实 token 校验之前，账号状态不会因为配置凭据而变成 connected。
 */
export async function configureWechatDirectAccount(
  accountId: string,
  input: WechatDirectConfigureInput,
  options: { requireEncryption?: boolean; expectedRevocationVersion?: number } = {},
): Promise<NewMediaConnectedAccount> {
  return withWechatAccountLock(accountId, async () => {
    const account = await requireAccount(accountId)
    if (options.expectedRevocationVersion !== undefined && options.expectedRevocationVersion !== getWechatAccountRevocationVersion(accountId)) throw new Error('账号状态已变更，请重新选择凭据文件')
    if (account.platform !== 'wechat-official-account') throw new Error('该账号不是微信公众号账号')
    if (account.status !== 'connected' && (input.grantedScopes?.length ?? 0) > 0) throw new Error('账号尚未通过微信侧校验，不能写入接口权限集；请先完成 token 校验')
    if (account.credentialRef) throw new Error('该账号已有凭据，请先断开后重新导入')
    return persistWechatDirectAccount(account, input, options)
  })
}

export async function updateWechatDirectAccountProfile(
  accountId: string,
  input: WechatDirectProfileUpdateInput,
): Promise<NewMediaConnectedAccount> {
  return withWechatAccountLock(accountId, async () => {
    const account = await requireAccount(accountId)
    if (account.platform !== 'wechat-official-account') throw new Error('该账号不是微信公众号账号')
    return persistWechatDirectProfile(account, input)
  })
}

/**
 * 用 stable token 校验微信公众号凭据并连接账号。仅供主进程调用，不经 IPC 暴露。
 */
export async function connectWechatDirectAccount(
  accountId: string,
  dependencies: WechatTokenDependencies = {},
): Promise<NewMediaConnectedAccount> {
  return withWechatAccountLock(accountId, async () => {
    const account = await requireAccount(accountId)
    if (account.platform !== 'wechat-official-account') throw new Error('该账号不是微信公众号账号')
    return connectWechatDirectAccountInternal(account, dependencies)
  })
}

/**
 * 记录真实接口调用观察到的微信接口权限。仅供主进程适配器在真实调用后调用。
 */
export async function recordWechatObservedScopes(
  accountId: string,
  observation: { grantedScopes?: string[]; deniedScopes?: string[] },
): Promise<NewMediaConnectedAccount> {
  return withWechatAccountLock(accountId, async () => {
    const account = await requireAccount(accountId)
    if (account.platform !== 'wechat-official-account') throw new Error('该账号不是微信公众号账号')
    return recordWechatObservedScopesInternal(account, observation)
  })
}

/** 读取账号最近一次能力协商结果；未协商时返回空数组，不猜测能力。 */
export async function getNewMediaAccountCapabilityStates(accountId: string): Promise<WechatDirectCapabilityState[]> {
  const account = await requireAccount(accountId)
  return account.capabilityStates ? [...account.capabilityStates] : []
}

export async function getNewMediaAccountProfile(accountId: string): Promise<WechatDirectAccountProfile | undefined> {
  const account = await requireAccount(accountId)
  return account.wechatDirect ? { ...account.wechatDirect, grantedScopes: [...account.wechatDirect.grantedScopes] } : undefined
}

export async function getNewMediaAccountAudit(accountId: string): Promise<NewMediaAccountAuditEntry[]> {
  const entries = await listNewMediaAudit({ domain: 'account', subjectId: accountId })
  return entries.map((entry) => ({
    id: entry.id,
    accountId: entry.subjectId,
    event: entry.event as NewMediaAccountAuditEntry['event'],
    actor: entry.actor,
    detail: entry.detail,
    createdAt: entry.createdAt,
  }))
}
