import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { closeProjectDb, createProject, initProjectDb } from './project-sqlite-store'
import { createAgentWorkspace } from './agent-workspace-manager'
import { bindWorkspaceToProject, unbindWorkspaceFromProject } from './project-workspace-bindings'
import { scanProjectFileChanges } from './project-file-changes'
import { getProjectWorkspaceFileChanges, resolveProjectWorkspaceFilePreview } from './project-file-changes-access'

const temp = mkdtempSync(join(tmpdir(), 'gravitas-change-access-'))
const root = join(temp, 'project')
beforeAll(async () => { process.env.PROMA_TEST_CONFIG_DIR = join(temp, 'config'); mkdirSync(root); await initProjectDb() })
afterAll(() => { closeProjectDb(); rmSync(temp, { recursive: true, force: true }); delete process.env.PROMA_TEST_CONFIG_DIR })

test('Given 项目与工作区解绑 When 查看文件变化 Then 拒绝读取，重新绑定后可见', async () => {
  const project = createProject({ title: '项目', description: '' })
  const other = createProject({ title: '其他项目', description: '' })
  const workspace = createAgentWorkspace('文件变化测试', root)
  await scanProjectFileChanges(workspace.id, workspace.rootPath!)
  writeFileSync(join(root, 'new.txt'), 'new')
  await scanProjectFileChanges(workspace.id, workspace.rootPath!)
  await expect(getProjectWorkspaceFileChanges(project.id, workspace.id)).rejects.toThrow('未绑定')
  bindWorkspaceToProject(project.id, workspace.id)
  expect((await getProjectWorkspaceFileChanges(project.id, workspace.id)).changes[0]?.path).toBe('new.txt')
  await expect(getProjectWorkspaceFileChanges(other.id, workspace.id)).rejects.toThrow('未绑定')
  unbindWorkspaceFromProject(project.id, workspace.id)
  await expect(getProjectWorkspaceFileChanges(project.id, workspace.id)).rejects.toThrow('未绑定')
})

test('Given 绑定的本地目录 When 打开变化文件 Then 使用原路径并即时核验绑定和目录边界', () => {
  const project = createProject({ title: '打开成果的项目', description: '' })
  const other = createProject({ title: '无权打开的项目', description: '' })
  const previewRoot = join(temp, 'preview-project')
  mkdirSync(previewRoot)
  const workspace = createAgentWorkspace('成果预览', previewRoot)
  bindWorkspaceToProject(project.id, workspace.id)
  const file = join(previewRoot, '研发计划.md')
  writeFileSync(file, '# 本机工作成果')
  const resolvePreview = (path: string) => resolveProjectWorkspaceFilePreview(project.id, workspace.id, path)
  expect(resolvePreview('研发计划.md')).toEqual({ filePath: realpathSync(file), dirPath: realpathSync(previewRoot) })
  expect(() => resolveProjectWorkspaceFilePreview(other.id, workspace.id, '研发计划.md')).toThrow('没有绑定')
  expect(() => resolvePreview(file)).toThrow('路径无效')
  expect(() => resolvePreview('../outside.md')).toThrow('路径无效')
  expect(() => resolvePreview('moved.md')).toThrow('文件当前不可用')
  if (process.platform !== 'win32') {
    const outside = join(temp, 'outside.md')
    writeFileSync(outside, '项目以外的文件')
    symlinkSync(outside, join(previewRoot, 'outside-link.md'))
    expect(() => resolvePreview('outside-link.md')).toThrow('本工作空间内')
  }
  unbindWorkspaceFromProject(project.id, workspace.id)
  expect(() => resolvePreview('研发计划.md')).toThrow('没有绑定')
})
