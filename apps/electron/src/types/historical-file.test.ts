import { expect, test } from 'bun:test'
import { historicalFileOnly, isLegacyWorkspacePath } from './historical-file'

test('旧文件仅在仍绑定原根时保留精确预览，缺失根或跨目录一律只回看', () => {
  const root = '/home/test/.proma/agent-workspaces/team/project'
  const file = root + '/src/index.ts'
  expect(historicalFileOnly(file, root)).toBe(false)
  expect(historicalFileOnly(file, root + '/')).toBe(false)
  expect(historicalFileOnly(file)).toBe(true)
  expect(historicalFileOnly(file, '/home/test/current')).toBe(true)
  expect(historicalFileOnly(file, '/home/test')).toBe(true)
  expect(historicalFileOnly(root + '-other/src/index.ts', root)).toBe(true)
  expect(historicalFileOnly(root + '/../private/data.txt', root)).toBe(true)
  expect(isLegacyWorkspacePath('C:\\Users\\test\\.proma\\agent-workspaces\\w\\f')).toBe(true)
  expect(isLegacyWorkspacePath('~/.proma/agent-workspaces/w/f')).toBe(true)
  expect(historicalFileOnly('/home/test/.gravitas/agent-workspaces/team/test')).toBe(false)
  expect(historicalFileOnly('docs/test.md')).toBe(false)
})
