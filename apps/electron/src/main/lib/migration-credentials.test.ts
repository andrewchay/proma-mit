import { expect, mock, test } from 'bun:test'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import AdmZip from 'adm-zip'
import { buildElectronMock } from './testing/electron-mock'

mock.module('electron', () => buildElectronMock())
const original = await import("./agent-workspace-manager")
const workspace = { id: 'demo', name: 'demo', slug: 'demo' }
mock.module('./agent-workspace-manager', () => ({
  ...original,
  getAgentWorkspace: () => workspace,
  listAgentWorkspaces: () => [workspace],
}))

test('个人备份遇到无法解密的渠道时停止，团队分发仍可去密导出', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gv-backup-'))
  const prior = process.env.PROMA_TEST_CONFIG_DIR
  process.env.PROMA_TEST_CONFIG_DIR = dir
  try {
    const { exportData, exportDataV2 } = await import('./migration-service')
    const outputPath = join(dir, 'test.zip')
    const options = { workspaceId: 'demo', outputPath, components: ['channels' as const] }
    writeFileSync(join(dir, 'channels.json'), JSON.stringify({
      version: 1, channels: [{ id: 'demo', baseUrl: 'https://example.invalid', provider: 'custom', models: [], apiKey: 'old-unreadable' }],
    }))
    for (const backup of [exportData, exportDataV2]) {
      await expect(backup({ ...options, mode: 'personal' })).rejects.toThrow('已取消个人备份')
      expect(existsSync(outputPath)).toBe(false)
    }
    await exportDataV2({ ...options, mode: 'share' })
    const content = new AdmZip(outputPath).readAsText('config/channels.json')
    expect(content).not.toContain('old-unreadable')
    expect(JSON.parse(content).channels[0].apiKey).toBe('')
  } finally {
    if (prior === undefined) delete process.env.PROMA_TEST_CONFIG_DIR
    else process.env.PROMA_TEST_CONFIG_DIR = prior
    rmSync(dir, { recursive: true, force: true })
  }
})
