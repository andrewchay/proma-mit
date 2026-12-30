import { test } from 'bun:test'
import assert from 'node:assert/strict'
import { hasStrongSafeStorage, openSecret, sealSecret } from './strong-storage'

const fake = {
  isEncryptionAvailable: () => true,
  getSelectedStorageBackend: () => 'gnome_libsecret',
  encryptString: (value: string) => Buffer.from('fixture:' + value),
  decryptString: (bytes: Buffer) => {
    if (!bytes.toString().startsWith('fixture:')) throw new Error('模拟解密失败')
    return bytes.toString().slice(8)
  },
}

test('系统密钥服务缺失、被锁定或探测失败时不降级保存，不把旧值当作明文', () => {
  for (const storage of [undefined, null, { ...fake, isEncryptionAvailable: () => false },
    { ...fake, isEncryptionAvailable: () => { throw new Error('locked') } }]) {
    assert.throws(() => sealSecret(storage, 'fixture-key'), /未保存/)
    assert.throws(() => openSecret(storage, 'old-value'), /无法解密/)
    assert.equal(sealSecret(storage, ''), '')
    assert.equal(openSecret(storage, ''), '')
  }
  for (const backend of ['basic_text', 'unknown', '', 'unverified']) {
    assert.equal(hasStrongSafeStorage({ ...fake, getSelectedStorageBackend: () => backend }, 'linux'), false)
  }
})

test('保留旧密文封装，拒绝无效密文，底层加密错误不带出内容', () => {
  const encrypted = sealSecret(fake, 'local-only')
  assert.equal(encrypted, fake.encryptString('local-only').toString('base64'))
  assert.equal(openSecret(fake, encrypted), 'local-only')
  assert.throws(() => openSecret(fake, 'wrong'), /解密失败/)
  const broken = { ...fake, encryptString: () => { throw new Error('synthetic-secret') } }
  assert.throws(() => sealSecret(broken, 'value'), { message: '系统加密失败，未保存凭据' })
})
