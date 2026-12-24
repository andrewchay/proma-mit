import type { ProjectWorkspaceFileChangesView } from '@gravitas/shared'
import { realpathSync, statSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { getAgentWorkspace } from './agent-workspace-manager'
import { getBoundLocalWorkspaceRoot, hasProjectWorkspaceBinding } from './project-workspace-bindings'
import { readProjectFileChanges } from './project-file-changes'
import { isProjectRootWatched } from './workspace-watcher'

/** 用户主动查看时校验当前绑定；解绑后不再暴露工作区记录。 */
export async function getProjectWorkspaceFileChanges(projectId: string, workspaceId: string): Promise<ProjectWorkspaceFileChangesView> {
  if (!hasProjectWorkspaceBinding(projectId, workspaceId)) throw new Error('工作区未绑定到项目')
  const workspace = getAgentWorkspace(workspaceId)
  if (!workspace?.rootPath) throw new Error('工作区没有本地项目目录')
  const result = await readProjectFileChanges(workspaceId, workspace.rootPath)
  if (!hasProjectWorkspaceBinding(projectId, workspaceId) || getAgentWorkspace(workspaceId)?.rootPath !== workspace.rootPath) throw new Error('工作区绑定已变化，请重新查看')
  return { ...result, watching: isProjectRootWatched(workspace.rootPath) }
}

/** 只打开当前工作区内的普通文件，解析真实路径后再核对目录边界。 */
export function resolveProjectWorkspaceFilePreview(projectId: string, workspaceId: string, path: string) {
  if (typeof projectId !== 'string' || typeof workspaceId !== 'string') throw new Error('项目或工作空间无效')
  const rootPath = getBoundLocalWorkspaceRoot(projectId, workspaceId)
  if (!rootPath) throw new Error('该项目没有绑定此本地工作空间')
  if (typeof path !== 'string' || !path || path.length > 4096 || isAbsolute(path) || /[\\\0]/.test(path)
    || path.split('/').some(part => !part || part === '.' || part === '..')) throw new Error('文件路径无效')
  let dirPath: string, filePath: string, isFile: boolean
  try {
    dirPath = realpathSync(rootPath)
    filePath = realpathSync(resolve(dirPath, path))
    isFile = statSync(filePath).isFile()
  } catch {
    throw new Error('文件当前不可用，可能已被移动或删除')
  }
  const inside = relative(dirPath, filePath)
  if (!inside || isAbsolute(inside) || inside === '..' || inside.startsWith('..' + sep) || !isFile) throw new Error('只可打开本工作空间内的普通文件')
  return { filePath, dirPath }
}
