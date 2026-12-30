/**
 * Runtime 凭证加解密抽象。
 *
 * Electron 默认使用 safeStorage；服务端 Web 可以注入 KMS、数据库字段加密等实现。
 */

import { getElectronSafeStorage, openSecret, sealSecret } from '../strong-storage'

export interface RuntimeSecretCodec {
  encode(plain: string, scope: string): string
  decode(encoded: string, scope: string): string
}

class ElectronSafeStorageSecretCodec implements RuntimeSecretCodec {
  encode(plain: string): string {
    return sealSecret(getElectronSafeStorage(), plain)
  }

  decode(encoded: string): string {
    return openSecret(getElectronSafeStorage(), encoded)
  }
}

let runtimeSecretCodec: RuntimeSecretCodec = new ElectronSafeStorageSecretCodec()

export function getRuntimeSecretCodec(): RuntimeSecretCodec {
  return runtimeSecretCodec
}

export function setRuntimeSecretCodecForTesting(codec?: RuntimeSecretCodec): void {
  runtimeSecretCodec = codec ?? new ElectronSafeStorageSecretCodec()
}
