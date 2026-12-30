type StorageProbe = { isEncryptionAvailable(): boolean; getSelectedStorageBackend?: () => string }
type SecretStorage = StorageProbe & { encryptString(value: string): Buffer; decryptString(value: Buffer): string }

/** 不可探测、未知后端或 Linux basic_text 均不得处理凭据。 */
export function hasStrongSafeStorage(storage?: StorageProbe, platform = process.platform): boolean {
  try {
    if (!storage?.isEncryptionAvailable()) return false
    if (platform !== 'linux') return true
    const backend = storage.getSelectedStorageBackend?.()
    return !!backend && ['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6'].includes(backend)
  } catch {
    return false
  }
}

export function sealSecret(storage: SecretStorage | undefined | null, value: string): string {
  if (!value) return ''
  if (!storage || !hasStrongSafeStorage(storage)) throw new Error('系统安全存储不可用，未保存凭据')
  try {
    return storage.encryptString(value).toString('base64')
  } catch {
    throw new Error('系统加密失败，未保存凭据')
  }
}

export function openSecret(storage: SecretStorage | undefined | null, value: string): string {
  if (!value) return ''
  if (!storage || !hasStrongSafeStorage(storage)) throw new Error('系统安全存储不可用，无法解密凭据')
  try {
    return storage.decryptString(Buffer.from(value, 'base64'))
  } catch {
    throw new Error('凭据解密失败，请解锁系统密钥库或重新配置')
  }
}

/** 主进程以 CommonJS 打包，惰性加载也适用于不提供 Electron 的宿主。 */
export function getElectronSafeStorage(): typeof import('electron').safeStorage | undefined {
  try {
    return (require('electron') as typeof import('electron')).safeStorage
  } catch {
    return undefined
  }
}
