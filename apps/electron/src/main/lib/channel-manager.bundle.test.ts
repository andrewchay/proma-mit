import { expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from 'esbuild'

test('给定 CommonJS 主进程包，读取已加密的渠道凭据时使用 Electron safeStorage 解密', async () => {
  const root = mkdtempSync(join(tmpdir(), 'gravitas-channel-bundle-'))
  try {
    const electron = join(root, 'node_modules', 'electron')
    mkdirSync(electron, { recursive: true })
    writeFileSync(join(electron, 'index.js'), `
      exports.app = { isPackaged: false, getPath: () => __dirname };
      exports.safeStorage = {
        getSelectedStorageBackend: () => 'gnome_libsecret', isEncryptionAvailable: () => true,
        encryptString: (value) => Buffer.from(value),
        decryptString: (value) => 'decrypted:' + value.toString('utf8'),
      };
    `)
    writeFileSync(join(root, 'channels.json'), JSON.stringify({
      version: 1,
      channels: [{ id: 'fixture', provider: 'zhipu', apiKey: Buffer.from('fixture-ciphertext').toString('base64') }],
    }))

    const outfile = join(root, 'channel.cjs')
    await build({
      bundle: true,
      platform: 'node',
      format: 'cjs',
      outfile,
      external: ['electron', 'original-fs'],
      logLevel: 'silent',
      stdin: {
        resolveDir: import.meta.dir,
        contents: `
          import { decryptApiKey } from './channel-manager';
          import { getRuntimeSecretCodec } from './agent-runtime/runtime-secret-codec';
          import { getNewMediaCredentialProtection } from './new-media/new-media-account-secret-store';
          import { strictEqual } from 'node:assert';
          strictEqual(decryptApiKey('fixture'), 'decrypted:fixture-ciphertext');
          const codec = getRuntimeSecretCodec();
          strictEqual(codec.decode(codec.encode('fixture', 'test'), 'test'), 'decrypted:fixture');
          strictEqual(getNewMediaCredentialProtection(), 'encrypted');
          console.log('FIXTURE_DECRYPT_OK');
        `,
      },
    })
    const result = execFileSync('node', [outfile], {
      encoding: 'utf8',
      env: { ...process.env, PROMA_TEST_CONFIG_DIR: root },
      timeout: 10_000,
    })
    expect(result.trim().split(/\r?\n/)).toContain('FIXTURE_DECRYPT_OK')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
