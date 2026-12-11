import { afterEach, beforeEach, expect, mock, test } from 'bun:test'
import { createStore } from 'jotai'
import { agentDiffPanelTabAtom, currentAgentSessionIdAtom } from './agent-atoms'
import { openMessageFilePreviewAtom, previewFileMapAtom } from './preview-atoms'
import type { FileAccessOptions, ResolvedFileUrl } from '@gravitas/shared'

const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
let resolveFilePath: ReturnType<typeof mock<(path: string, access: FileAccessOptions) => Promise<ResolvedFileUrl | null>>>
let openDetachedPreview: ReturnType<typeof mock<(input: { sessionId: string }) => Promise<string | null>>>

beforeEach(() => {
  resolveFilePath = mock(async () => ({ url: 'proma-file://approved' }))
  openDetachedPreview = mock(async () => 'preview-window')
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { electronAPI: { resolveFilePath, openDetachedPreview } },
  })
})

afterEach(() => {
  if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow)
  else Reflect.deleteProperty(globalThis, 'window')
})

test('Given 消息链接指向会话内文档 When 点击 Then 按会话和目录验证并打开右侧预览', async () => {
  const store = createStore()
  store.set(currentAgentSessionIdAtom, 'child')
  resolveFilePath.mockResolvedValueOnce({ url: 'proma-file://report', resolvedPath: '/workspace/output/报告.docx' })
  const request = { sessionId: 'child', filePath: 'output/报告.docx', basePaths: ['/workspace'], readOnly: true, exactPath: true }
  expect(await store.set(openMessageFilePreviewAtom, request)).toBe(true)
  expect(resolveFilePath).toHaveBeenCalledWith('output/报告.docx', { sessionId: 'child', candidateBasePaths: ['/workspace'], exactPath: true })
  expect(store.get(previewFileMapAtom).get('child')).toMatchObject({ filePath: '/workspace/output/报告.docx', previewOnly: true, readOnly: true, exactPath: true })
  expect(store.get(agentDiffPanelTabAtom).get('child')).toBe('preview')
})

test('Given 旧会话中的文件可访问 When 在别的标签查看其消息 Then 用原会话权限打开独立预览', async () => {
  const store = createStore()
  store.set(currentAgentSessionIdAtom, 'parent')
  expect(await store.set(openMessageFilePreviewAtom, { sessionId: 'child', filePath: '/workspace/summary.pdf' })).toBe(true)
  expect(openDetachedPreview).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'child', dirPath: '/workspace/' }))
  expect(store.get(previewFileMapAtom).size).toBe(0)
})

test('Given 用户连续点击文件 When 较早的验证最后返回 Then 仍显示最近点击的文件', async () => {
  const deferred = Promise.withResolvers<ResolvedFileUrl | null>()
  resolveFilePath.mockImplementationOnce(() => deferred.promise)
  const store = createStore()
  store.set(currentAgentSessionIdAtom, 's')
  const earlier = store.set(openMessageFilePreviewAtom, { filePath: '/workspace/earlier.pdf' })
  expect(await store.set(openMessageFilePreviewAtom, { filePath: '/workspace/latest.pdf' })).toBe(true)
  deferred.resolve({ url: 'proma-file://earlier' })
  expect(await earlier).toBeUndefined()
  expect(store.get(previewFileMapAtom).get('s')?.filePath).toBe('/workspace/latest.pdf')
  resolveFilePath.mockResolvedValueOnce(null)
  expect(await store.set(openMessageFilePreviewAtom, { filePath: '/outside/private.pdf' })).toBe(false)
  expect(store.get(previewFileMapAtom).get('s')?.filePath).toBe('/workspace/latest.pdf')
})
