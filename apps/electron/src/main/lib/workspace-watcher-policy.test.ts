import { afterAll, expect, mock, test } from 'bun:test'
import { EventEmitter } from 'node:events'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const temp = fs.mkdtempSync(join(tmpdir(), 'gravitas-watch-policy-'))
const root = join(temp, 'project')
const other = join(temp, 'other')
const internal = join(temp, 'internal')
for (const path of [root, other, internal]) fs.mkdirSync(path)

class TestWatcher extends EventEmitter {
  constructor(readonly listener: (event: string, filename: string) => void) { super() }
  close() {}
}

const watches = new Map<string, TestWatcher>()
const revoked: string[] = []
let failRoot = false
mock.module('node:fs', () => ({
  ...fs,
  watch: (path: string, _options: unknown, listener: TestWatcher['listener']) => {
    if (path === root && failRoot) throw new Error('watch unavailable')
    const watcher = new TestWatcher(listener)
    watches.set(path, watcher)
    return watcher
  },
}))
mock.module('./config-paths', () => ({ getAgentWorkspacesDir: () => internal }))
mock.module('./agent-workspace-manager', () => ({ listAgentWorkspaces: () => [
  { id: 'first', rootPath: root }, { id: 'second', rootPath: root }, { id: 'other', rootPath: other },
] }))
mock.module('./project-file-changes', () => ({ scanProjectFileChanges: async () => [] }))
mock.module('./project-file-change-policy', () => ({ invalidateWorkspaceFileChangePolicies: (id: string) => { revoked.push(id) } }))

const { isProjectRootWatched, startWorkspaceWatcher, stopWorkspaceWatcher, syncProjectRootWatchers } = await import('./workspace-watcher')
afterAll(() => { stopWorkspaceWatcher(); fs.rmSync(temp, { recursive: true, force: true }) })

test('项目监听改规则或失效时只撤销该目录的文件变化授权', () => {
  startWorkspaceWatcher({ isDestroyed: () => false, webContents: { send() {} } } as never)
  const watchedRoot = watches.get(root)!
  watchedRoot.listener('change', 'document.md')
  expect(revoked).toEqual([])
  watchedRoot.listener('rename', '.gravitasignore')
  expect(revoked.splice(0)).toEqual(['first', 'second'])
  watchedRoot.emit('error', new Error('watch unavailable'))
  expect(revoked.splice(0)).toEqual(['first', 'second'])
  failRoot = true
  syncProjectRootWatchers()
  expect(revoked.splice(0)).toEqual(['first', 'second'])
  failRoot = false
  syncProjectRootWatchers()
  expect(watches.get(root)).not.toBe(watchedRoot)
  watchedRoot.emit('error', new Error('late error'))
  expect(isProjectRootWatched(root)).toBe(true)
  expect(revoked).toEqual([])
  fs.rmdirSync(root)
  syncProjectRootWatchers()
  expect(isProjectRootWatched(root)).toBe(false)
  expect(revoked).toEqual(['first', 'second'])
})
