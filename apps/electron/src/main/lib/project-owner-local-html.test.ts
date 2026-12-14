import { afterAll, expect, test } from 'bun:test'
import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { inspectOwnerLocalHtml } from './project-owner-local-html'

const directory = realpathSync(mkdtempSync(join(tmpdir(), 'owner-local-html-')))
const rootPath = join(directory, 'bound')
mkdirSync(rootPath)
const workspace = { id: 'workspace', rootPath }
afterAll(() => rmSync(directory, { recursive: true, force: true }))

test('Given 用户分两条提供优化目的和带空格的路径 When 读 HTML Then 支持本地路径和 file URL', () => {
  const file = join(rootPath, 'M6 Signal.html')
  writeFileSync(file, '<main>监控看板</main>')
  expect(inspectOwnerLocalHtml(file, workspace)).toBeUndefined()
  expect(inspectOwnerLocalHtml(file, workspace, '想请你帮我优化一个看板')).toMatchObject({ status: 'ready', path: 'M6 Signal.html' })
  expect(inspectOwnerLocalHtml(`帮我优化，文件地址是${file}`, workspace)).toMatchObject({ status: 'ready', path: 'M6 Signal.html' })
  expect(inspectOwnerLocalHtml(`诊断 \`${pathToFileURL(file).href}\``, workspace)).toMatchObject({ status: 'ready', path: 'M6 Signal.html' })
  expect(inspectOwnerLocalHtml('诊断 https://example.invalid/board.html', workspace)).toBeUndefined()
})

test('Given 文件在工作区外或由链接指向外部 When 诊断 Then 只返回读不到的实际原因', () => {
  const outside = join(directory, 'private.html')
  writeFileSync(outside, '<main>工作区外内容</main>')
  expect(inspectOwnerLocalHtml(`优化 \`${outside}\``, workspace)).toEqual({ status: 'outside_workspace', fileName: 'private.html' })
  symlinkSync(directory, join(rootPath, 'via-link'))
  expect(inspectOwnerLocalHtml('优化 `via-link/private.html`', workspace)).toEqual({ status: 'unsupported', fileName: 'private.html' })
  expect(inspectOwnerLocalHtml('优化 `missing.html`', workspace)).toEqual({ status: 'unreadable', fileName: 'missing.html' })
})

test('Given 大页面与凭据声明 When 取诊断片段 Then 优先保留实际交互代码并遮盖敏感内容', () => {
  writeFileSync(join(rootPath, 'dashboard.html'), [
    '<html>', '<style>', '/* padding */'.repeat(250), '</style>', '<body>', '<main>行情</main>',
    '<script>', 'const token =', '  "private-test-credential"', '//', '//', 'fetch("/quotes")', '</script>', '</body></html>',
  ].join('\n'))
  const inspection = inspectOwnerLocalHtml('优化 `dashboard.html`', workspace)
  expect(inspection).toMatchObject({ status: 'ready', complete: false })
  expect(JSON.stringify(inspection)).toContain('fetch(')
  expect(JSON.stringify(inspection)).not.toContain('private-test-credential')
})
